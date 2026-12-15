// The fleet's tools (OpenSpec fleet-tools): the command each function runs, what it refuses before anything runs, a
// ship's run in its three files, the text that goes back, and the two servers over HTTP — with a stubbed runner, and
// once through the bot's own MCP client over a real listener.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import {
  CALL_MS, FLEET_PATH, GREP_MS, MAX_TEXT, MAX_WAIT_S, WAIT_POLL_MS, RELEASE_PATH, elapsed, fleetHttp, fleetTools, handleFleetHttp, releaseTools, runningHead, shipRuns, shown,
  type FleetDeps, type Ran, type ShipRuns, type ShipState,
} from './fleet.js';
import type { HostToolDef, ToolResult } from './hosttools.js';
import { TOOL_CALL_MS } from './hostrouter.js';
import { listenHttp } from './mcphttp.js';
import { callTool, listTools } from './mcpprobe.js';
import type { Overlay } from './ship.js';

const OVERLAYS: Overlay[] = [
  { slug: 'home', stage: 1, canary: true },
  { slug: 'pilot', stage: 2, canary: true },
  { slug: 'prod', stage: 3, canary: false },
];
const SHA = 'ab'.repeat(20);
const ran = (stdout = '', status = 0, stderr = ''): Ran => ({ status, stdout, stderr });

interface Call {
  line: string;
  timeoutMs: number;
  input?: string;
  env?: Record<string, string>;
}

function stub(answer: (line: string) => Ran = () => ran('ok')) {
  const calls: Call[] = [];
  const started: string[][] = [];
  const box: { state: ShipState; refuse?: string } = { state: { state: 'none' } };
  const ships: ShipRuns = {
    start: (args) => {
      if (box.refuse) return { ok: false, why: box.refuse };
      started.push(args);
      return { ok: true, run: { args, startedAt: '2026-11-02T10:00:00.000Z', pid: 4242 } };
    },
    state: () => box.state,
  };
  const logged: string[] = [];
  // A clock that only the pauses move: a waiting `progress` is a loop over them.
  const clock = { t: Date.parse('2026-11-02T10:01:14Z'), slept: [] as number[], onSleep: undefined as (() => void) | undefined };
  const d: FleetDeps = {
    node: 'node',
    overlays: () => OVERLAYS,
    run: async (cmd, args, o) => {
      const line = `${cmd} ${args.join(' ')}`;
      calls.push({ line, ...o });
      return answer(line);
    },
    ships,
    now: () => new Date(clock.t),
    sleep: async (ms) => {
      clock.slept.push(ms);
      clock.t += ms;
      clock.onSleep?.();
    },
    namesList: '/private/names.txt',
    log: (l) => logged.push(l),
  };
  return { d, calls, started, box, logged, clock };
}

const call = (tools: HostToolDef[], name: string, args: Record<string, unknown> = {}): Promise<ToolResult> =>
  Promise.resolve(tools.find((t) => t.name === name)!.call(args));

test('the fleet server has what reads and the canary ship; the release server has ship alone', () => {
  const { d } = stub();
  assert.deepEqual(fleetTools(d).map((t) => t.name), ['where', 'plan', 'ship', 'progress', 'status', 'logs', 'check_names']);
  assert.deepEqual(releaseTools(d).map((t) => t.name), ['ship']);
});

test("where is the checkout's own where, with a pull request or a commit when one is named", async () => {
  const s = stub(() => ran('home  sha-1  0 behind'));
  const tools = fleetTools(s.d);
  assert.deepEqual(await call(tools, 'where'), { text: 'home  sha-1  0 behind' });
  await call(tools, 'where', { ref: '#142' });
  await call(tools, 'where', { ref: SHA.slice(0, 8) });
  assert.deepEqual(s.calls.map((c) => c.line), [
    'node --import tsx src/shipcli.ts where',
    'node --import tsx src/shipcli.ts where #142',
    `node --import tsx src/shipcli.ts where ${SHA.slice(0, 8)}`,
  ]);
  assert.equal(s.calls[0]!.timeoutMs, CALL_MS);
  assert.deepEqual(s.logged, ['fleet where', 'fleet where', 'fleet where']);
});

test('a ref that is neither a pull request nor a commit is refused before anything runs', async () => {
  const s = stub();
  const r = await call(fleetTools(s.d), 'where', { ref: 'main; rm -rf /' });
  assert.equal(r.isError, true);
  assert.match(r.text, /`ref` is a pull request number or a commit hash, not "main; rm -rf \/"/);
  assert.deepEqual(s.calls, []);
});

test('plan is ship --plan with the installations and what narrows the version, a release stage included', async () => {
  const s = stub(() => ran('prod (stage 3) → v0.49.0 (new tag)'));
  const tools = fleetTools(s.d);
  await call(tools, 'plan', { slugs: ['home', 'prod'] });
  await call(tools, 'plan', { slugs: ['prod'], version: 'v0.48.0' });
  await call(tools, 'plan', { slugs: ['home'], version: `sha-${SHA}`, commit: SHA });
  assert.deepEqual(s.calls.map((c) => c.line), [
    'node --import tsx src/shipcli.ts ship --plan home prod',
    'node --import tsx src/shipcli.ts ship --plan prod --version v0.48.0',
    `node --import tsx src/shipcli.ts ship --plan home --version sha-${SHA} --commit ${SHA}`,
  ]);
  assert.deepEqual(s.started, [], 'a plan starts no ship');
});

test('an installation the checkout does not hold is refused, naming those it does; so are a bad version and no installation', async () => {
  const s = stub();
  const tools = fleetTools(s.d);
  const unknown = await call(tools, 'plan', { slugs: ['home', 'elsewhere'] });
  assert.equal(unknown.isError, true);
  assert.equal(unknown.text, 'no installation "elsewhere" in this checkout: it holds `home`, `pilot`, `prod`');
  assert.match((await call(tools, 'plan', { slugs: ['home'], version: 'latest' })).text, /`version` is a release such as v1\.2\.3/);
  assert.match((await call(tools, 'plan', { slugs: [] })).text, /`slugs` is a list of installations, at least one/);
  assert.match((await call(tools, 'plan', { slugs: ['home', 'home'] })).text, /`home` is named twice/);
  assert.match((await call(tools, 'status', { slug: '../home' })).text, /no installation "\.\.\/home"/);
  assert.deepEqual(s.calls, []);
});

test('the fleet ship starts a ship of canaries and answers at once', async () => {
  const s = stub();
  const r = await call(fleetTools(s.d), 'ship', { slugs: ['home', 'pilot'], version: `sha-${SHA}` });
  assert.equal(r.isError, undefined);
  assert.match(r.text, /^started at 2026-11-02T10:00:00\.000Z: `ship home pilot --version sha-(ab){20}`\. It runs on without this call: ask `progress`/);
  assert.deepEqual(s.started, [['home', 'pilot', '--version', `sha-${SHA}`]]);
  assert.deepEqual(s.calls, [], 'nothing is waited for');
  assert.deepEqual(s.logged, ['fleet ship home pilot']);
});

test('the fleet ship refuses a release stage, names it and the release server, and starts nothing', async () => {
  const s = stub();
  const r = await call(fleetTools(s.d), 'ship', { slugs: ['home', 'prod'] });
  assert.equal(r.isError, true);
  assert.match(r.text, /^`prod`: a release stage \(no CANARY=1 in its overlay\), and this tool ships canary installations only\./);
  assert.match(r.text, /\/release\/mcp.*marks risky.*Nothing was started\.$/);
  assert.deepEqual(s.started, []);
});

test('the fleet ship takes a commit\'s image and refuses a release version: naming one would tag and publish it', async () => {
  const s = stub();
  const tools = fleetTools(s.d);
  for (const version of ['v9.9.9', 'v0.48.0']) {
    const r = await call(tools, 'ship', { slugs: ['home'], version, commit: SHA });
    assert.equal(r.isError, true, version);
    assert.match(r.text, new RegExp(`^\`version\` "${version.replace(/\./g, '\\.')}" names a release, and a ship that names one tags and publishes it when there is no such tag yet, whatever the installation\\.`));
    assert.match(r.text, /This tool takes `sha-<commit>` only; a release version goes through this server's \/release\/mcp, where a person approves the call\. Nothing was started\.$/);
  }
  assert.deepEqual(s.started, [], 'no canary ship carries a release version');
  // The same arguments are a plan here (it changes nothing), and a ship on the release server.
  assert.equal((await call(tools, 'plan', { slugs: ['home'], version: 'v9.9.9' })).isError, undefined);
  assert.equal(s.calls.at(-1)!.line, 'node --import tsx src/shipcli.ts ship --plan home --version v9.9.9');
  assert.equal((await call(releaseTools(s.d), 'ship', { slugs: ['home'], version: 'v9.9.9', commit: SHA })).isError, undefined);
  assert.deepEqual(s.started, [['home', '--version', 'v9.9.9', '--commit', SHA]]);
});

test('the canary mark is read at each call: an overlay that lost it is refused at the next one', async () => {
  const s = stub();
  const overlays = OVERLAYS.map((o) => ({ ...o }));
  s.d.overlays = () => overlays;
  const tools = fleetTools(s.d);
  assert.equal((await call(tools, 'ship', { slugs: ['pilot'] })).isError, undefined);
  overlays[1]!.canary = false;
  const r = await call(tools, 'ship', { slugs: ['pilot'] });
  assert.equal(r.isError, true);
  assert.match(r.text, /^`pilot`: a release stage/);
  assert.deepEqual(s.started, [['pilot']]);
});

test('the release ship starts a ship of any installations; a ship that is running refuses the next', async () => {
  const s = stub();
  const tools = releaseTools(s.d);
  assert.match((await call(tools, 'ship', { slugs: ['home', 'pilot', 'prod'] })).text, /^started at .*`ship home pilot prod`/);
  assert.deepEqual(s.started, [['home', 'pilot', 'prod']]);
  assert.deepEqual(s.logged, ['release ship home pilot prod']);
  s.box.refuse = 'a ship is running since 2026-11-02T10:00:00.000Z (`ship home pilot prod`, process 4242): ask `progress` for its lines, and start the next one when it has ended';
  const second = await call(tools, 'ship', { slugs: ['prod'] });
  assert.deepEqual(second, { text: s.box.refuse, isError: true });
});

test("a ship's run: started, its lines and its exit status in three files; one at a time", () => {
  const dir = mkdtempSync(`${tmpdir()}/fleet-`);
  const spawned: { args: string[]; log: string; exit: string }[] = [];
  let livePid: number | undefined;
  const runs = shipRuns(dir, {
    spawn: (args, log, exit) => (spawned.push({ args, log, exit }), (livePid = 7001)),
    alive: (pid) => pid === livePid,
    now: () => new Date('2026-11-02T10:00:00Z'),
    bootedAt: () => new Date('2026-11-01T00:00:00Z'),
  });
  assert.deepEqual(runs.state(), { state: 'none' });

  const first = runs.start(['home']);
  assert.deepEqual(first, { ok: true, run: { args: ['home'], startedAt: '2026-11-02T10:00:00.000Z', pid: 7001 } });
  writeFileSync(spawned[0]!.log, '▶ home (stage 1) → sha-1\n');
  assert.deepEqual(runs.state(), { state: 'running', run: { args: ['home'], startedAt: '2026-11-02T10:00:00.000Z', pid: 7001 }, lines: '▶ home (stage 1) → sha-1\n' });

  const second = runs.start(['pilot']);
  assert.deepEqual(second, { ok: false, why: 'a ship is running since 2026-11-02T10:00:00.000Z (`ship home`, process 7001): ask `progress` for its lines, and start the next one when it has ended' });
  // A server started anew reads the same run: the files are the state, not the process that wrote them.
  const restarted = shipRuns(dir, { spawn: () => assert.fail('nothing is started'), alive: (pid) => pid === livePid, now: () => new Date(), bootedAt: () => new Date('2026-11-01T00:00:00Z') });
  assert.deepEqual(restarted.state(), runs.state());
  assert.equal(restarted.start(['pilot']).ok, false);
  assert.equal(spawned.length, 1, 'the running ship keeps its files');

  writeFileSync(spawned[0]!.exit, '1\n');
  livePid = undefined;
  const ended = runs.state();
  assert.equal(ended.state, 'ended');
  assert.equal(ended.state === 'ended' && ended.exit, 1);

  // The next start clears the earlier run's status and lines.
  assert.equal(runs.start(['pilot']).ok, true);
  assert.equal(existsSync(spawned[1]!.exit), false);
  assert.equal(readFileSync(spawned[1]!.log, 'utf8'), '');
  assert.equal(runs.state().state, 'running');

  // The process is gone and wrote no status: ended, and nothing is made up.
  livePid = undefined;
  const gone = runs.state();
  assert.equal(gone.state, 'ended');
  assert.equal(gone.state === 'ended' && 'exit' in gone, false);
});

test('a ship that cannot be started says so and leaves no run behind', () => {
  const dir = mkdtempSync(`${tmpdir()}/fleet-`);
  const runs = shipRuns(dir, { spawn: () => undefined, alive: () => false, now: () => new Date(), bootedAt: () => new Date('2026-11-01T00:00:00Z') });
  assert.deepEqual(runs.start(['home']), { ok: false, why: 'the ship could not be started on this machine' });
  assert.deepEqual(runs.state(), { state: 'none' });
});

test('a run from before the machine started has no process, whatever carries its number now', () => {
  const dir = mkdtempSync(`${tmpdir()}/fleet-`);
  let booted = new Date('2026-11-01T00:00:00Z');
  // `alive` always says yes: after a restart some other process has the number.
  const runs = shipRuns(dir, { spawn: () => 812, alive: () => true, now: () => new Date('2026-11-02T10:00:00Z'), bootedAt: () => booted });
  assert.equal(runs.start(['home']).ok, true);
  assert.equal(runs.state().state, 'running');
  booted = new Date('2026-11-02T10:07:00Z');
  const s = runs.state();
  assert.equal(s.state, 'ended');
  assert.equal(s.state === 'ended' && 'exit' in s, false, 'no status is made up');
  assert.equal(runs.start(['home']).ok, true, 'and the next ship starts');
  // A few seconds between the two clocks are not a restart.
  booted = new Date('2026-11-02T10:00:03Z');
  assert.equal(runs.state().state, 'running');
});

test('a run file that is not one of ours is no run, and does not stand in the way of a start', () => {
  const dir = mkdtempSync(`${tmpdir()}/fleet-`);
  const runs = shipRuns(dir, { spawn: () => 7002, alive: () => true, now: () => new Date('2026-11-02T10:00:00Z'), bootedAt: () => new Date('2026-11-01T00:00:00Z') });
  for (const junk of ['', 'null', '{"args":"home","startedAt":"x","pid":1}', '{"args":["home"],"pid":"1"}', 'not json']) {
    writeFileSync(`${dir}/.fleet-ship.json`, junk);
    assert.deepEqual(runs.state(), { state: 'none' }, JSON.stringify(junk));
  }
  assert.equal(runs.start(['home']).ok, true);
});

test('progress: nothing yet, a running ship, an ended one with its status, one that ended without', async () => {
  const s = stub();
  const tools = fleetTools(s.d);
  assert.equal((await call(tools, 'progress')).text, 'no ship was started through these tools in this checkout');
  const run = { args: ['home', 'prod'], startedAt: '2026-11-02T10:00:00.000Z', pid: 1 };
  s.box.state = { state: 'running', run, lines: '\x1b[1;36m▶ home (stage 1) → sha-1\x1b[0m\n bot-1 Recreated\n' };
  assert.equal(
    (await call(tools, 'progress')).text,
    'running since 2026-11-02T10:00:00.000Z, for 1 min 14 s so far: `ship home prod`\n' +
      'The ship has NOT ended. Its end is only `ended` with an exit status: ask `progress` again, however long it takes ' +
      '(one installation can take more than a minute between `Recreated` and `Started`). Until then the `status` and ' +
      '`logs` of the installation it is on (its last line below) prove nothing: do not call it stuck or failed.\n' +
      '▶ home (stage 1) → sha-1\n bot-1 Recreated',
  );
  s.box.state = { state: 'ended', run, exit: 0, lines: '✓ home runs sha-1\n✓ prod runs v0.49.0\n' };
  assert.equal((await call(tools, 'progress')).text, 'ended with exit status 0 (started 2026-11-02T10:00:00.000Z): `ship home prod`\n✓ home runs sha-1\n✓ prod runs v0.49.0');
  s.box.state = { state: 'ended', run, lines: '' };
  assert.match((await call(tools, 'progress')).text, /^ended without an exit status \(started 2026-11-02T10:00:00\.000Z; its process is gone: the machine or the ship was stopped\): `ship home prod`\n\(no lines yet\)$/);
});

test('a running ship says how long it has run, and that its end is still to come', () => {
  assert.deepEqual([0, 999, 52_000, 74_000, 252_000, 3_780_000, -5_000].map(elapsed), ['0 s', '0 s', '52 s', '1 min 14 s', '4 min 12 s', '1 h 3 min', '0 s']);
  const run = { args: ['home'], startedAt: '2026-11-02T10:00:00.000Z', pid: 1 };
  const head = runningHead(run, new Date('2026-11-02T10:00:52Z'));
  assert.match(head, /^running since 2026-11-02T10:00:00\.000Z, for 52 s so far: `ship home`\nThe ship has NOT ended\./);
  assert.match(head, /ask `progress` again/);
  assert.match(head, /`status` and `logs` of the installation it is on .* prove nothing/);
  // A start time the clock cannot read: no duration rather than a wrong one.
  assert.match(runningHead({ ...run, startedAt: 'soon' }, new Date()), /^running since soon: `ship home`\n/);
});

test('the description of `progress` tells the agent to wait for `ended`', () => {
  const d = fleetTools(stub().d).find((t) => t.name === 'progress')?.description ?? '';
  assert.match(d, /ask again until `ended` with an exit status, and judge nothing by the status or logs of the installation it is on/);
  assert.match(d, /pass `wait`: the call answers as soon as the ship ends, or after that many seconds \(90 at most; a larger value is cut to 90\)/);
});

test('the descriptions of both ships and of `progress` teach the order: `progress` with `wait` until `ended`', () => {
  const { d } = stub();
  const described = [fleetTools(d).find((t) => t.name === 'ship'), releaseTools(d)[0], fleetTools(d).find((t) => t.name === 'progress')].map((t) => t?.description ?? '');
  for (const text of described) {
    assert.match(text, /`progress`.*`wait`.*`ended`/, text);
    assert.match(text, /do not wait by a version you worked out yourself/, text);
    assert.match(text, /do not end your turn while the ship runs/, text);
  }
});

const RUN = { args: ['home', 'prod'], startedAt: '2026-11-02T10:00:00.000Z', pid: 1 };

test('progress with `wait` answers as soon as the ship ends, with the ended answer', async () => {
  const s = stub();
  s.box.state = { state: 'running', run: RUN, lines: ' bot-1 Recreated\n' };
  let looks = 0;
  s.clock.onSleep = () => {
    if (++looks === 3) s.box.state = { state: 'ended', run: RUN, exit: 0, lines: ' bot-1 Started\n✓ home runs sha-1\n' };
  };
  const r = await call(fleetTools(s.d), 'progress', { wait: 60 });
  assert.equal(r.text, 'ended with exit status 0 (started 2026-11-02T10:00:00.000Z): `ship home prod`\n bot-1 Started\n✓ home runs sha-1');
  assert.deepEqual(s.clock.slept, [WAIT_POLL_MS, WAIT_POLL_MS, WAIT_POLL_MS]);
});

test('progress with `wait` answers with the running answer when the time is up', async () => {
  const s = stub();
  s.box.state = { state: 'running', run: RUN, lines: ' bot-1 Recreated\n' };
  const r = await call(fleetTools(s.d), 'progress', { wait: 5 });
  assert.match(r.text, /^running since 2026-11-02T10:00:00\.000Z, for 1 min 19 s so far: `ship home prod`\nThe ship has NOT ended\./);
  assert.match(r.text, /\n bot-1 Recreated$/);
  assert.deepEqual(s.clock.slept, [2000, 2000, 1000]);
});

test('a `wait` above the ceiling is cut to it; none, 0 or no running ship answer at once', async () => {
  const s = stub();
  const tools = fleetTools(s.d);
  assert.equal((await call(tools, 'progress', { wait: 30 })).text, 'no ship was started through these tools in this checkout');
  s.box.state = { state: 'ended', run: RUN, exit: 1, lines: '✗ prod\n' };
  assert.match((await call(tools, 'progress', { wait: 30 })).text, /^ended with exit status 1/);
  s.box.state = { state: 'running', run: RUN, lines: '' };
  await call(tools, 'progress');
  await call(tools, 'progress', { wait: 0 });
  await call(tools, 'progress', { wait: null });
  assert.deepEqual(s.clock.slept, []);
  await call(tools, 'progress', { wait: 600 });
  assert.equal(s.clock.slept.reduce((x, y) => x + y, 0), MAX_WAIT_S * 1000);
});

test('a `wait` that is not a number of seconds is refused, and nothing waits', async () => {
  const s = stub();
  s.box.state = { state: 'running', run: RUN, lines: '' };
  for (const wait of ['90', -1, Number.NaN, Infinity, true]) {
    const r = await call(fleetTools(s.d), 'progress', { wait });
    assert.equal(r.isError, true, String(wait));
    assert.match(r.text, /`wait` is a number of seconds, 0 to 90/);
  }
  assert.deepEqual(s.clock.slept, []);
});

test("the ceiling of `wait` stays well under the calling node's limit for a tool's call", () => {
  // The last look and the answer still have to arrive before the node ends the call (shared-tools D9).
  assert.ok(MAX_WAIT_S * 1000 + 15_000 <= TOOL_CALL_MS, `${MAX_WAIT_S} s against ${TOOL_CALL_MS} ms`);
});

test('status and logs go through deploy.sh for the one installation', async () => {
  const s = stub(() => ran('line one\nline two\n'));
  const tools = fleetTools(s.d);
  await call(tools, 'status', { slug: 'prod' });
  const r = await call(tools, 'logs', { slug: 'home' });
  await call(tools, 'logs', { slug: 'home', since: '30m', lines: 50 });
  assert.deepEqual(s.calls.map((c) => c.line), [
    'bash infra/deploy/deploy.sh prod status',
    'bash infra/deploy/deploy.sh home logs --tail 200',
    'bash infra/deploy/deploy.sh home logs --tail 50 --since 30m',
  ]);
  assert.equal(r.text, "`home`, the bot's log: 2 lines\nline one\nline two");
  assert.deepEqual(s.logged, ['fleet status prod', 'fleet logs home', 'fleet logs home']);
});

test('logs with a pattern reads further back, and a grep of its own keeps the matching lines; of those the last ones', async () => {
  const log = ['[10:00] turn started', '\x1b[31m[10:01] ERROR sandbox refused\x1b[0m', '[10:02] turn ended', '[10:03] Error: no answer', '[10:04] error again'];
  const s = stub((line) => (line.startsWith('grep ') ? ran('[10:01] ERROR sandbox refused\n[10:03] Error: no answer\n[10:04] error again\n') : ran(log.join('\n'))));
  const r = await call(fleetTools(s.d), 'logs', { slug: 'pilot', grep: 'error|refused', lines: 2, since: '2h' });
  assert.deepEqual(s.calls.map((c) => c.line), ['bash infra/deploy/deploy.sh pilot logs --tail 20000 --since 2h', 'grep -iE -e error|refused']);
  // The pattern never runs in this process: grep gets the lines without their colour codes, under a limit of its own.
  assert.equal(s.calls[1]!.input, '[10:00] turn started\n[10:01] ERROR sandbox refused\n[10:02] turn ended\n[10:03] Error: no answer\n[10:04] error again\n');
  assert.equal(s.calls[1]!.timeoutMs, GREP_MS);
  assert.ok(CALL_MS + GREP_MS < 115_000, 'both limits together end before the calling node gives up');
  assert.equal(r.text, "`pilot`, the bot's log: 2 lines matching `error|refused` among the last 5, since 2h ago\n[10:03] Error: no answer\n[10:04] error again");
});

test('logs: no line matches, a pattern grep cannot read, a pattern that takes too long', async () => {
  const answering = (g: Ran) => stub((line) => (line.startsWith('grep ') ? g : ran('one\ntwo\n')));
  const none = await call(fleetTools(answering(ran('', 1)).d), 'logs', { slug: 'home', grep: 'absent' });
  assert.deepEqual(none, { text: "`home`, the bot's log: 0 lines matching `absent` among the last 2" });
  const bad = await call(fleetTools(answering(ran('', 2, 'grep: Unmatched ( or \\(')).d), 'logs', { slug: 'home', grep: '(' });
  assert.deepEqual(bad, { text: '`grep` is not a pattern `grep -E` reads: grep: Unmatched ( or \\(', isError: true });
  const slow = await call(fleetTools(answering({ ...ran(), late: true }).d), 'logs', { slug: 'home', grep: '(a+)+$' });
  assert.deepEqual(slow, { text: '`grep` did not get through 2 lines within 10 s: ask with a simpler pattern', isError: true });
});

test('logs refuses what it cannot read as its arguments, and says when the log could not be read', async () => {
  const s = stub(() => ran('', 255, 'ssh: connect to host box.example port 22: Connection timed out'));
  const tools = fleetTools(s.d);
  assert.match((await call(tools, 'logs', { slug: 'home', since: 'yesterday' })).text, /`since` is a duration such as 30m or 2h, not "yesterday"/);
  assert.match((await call(tools, 'logs', { slug: 'home', lines: 99999 })).text, /`lines` is a number from 1 to 2000/);
  assert.match((await call(tools, 'logs', { slug: 'home', grep: 'a\nb' })).text, /`grep` is one pattern, on one line/);
  assert.match((await call(tools, 'logs', { slug: 'home', grep: 'x'.repeat(201) })).text, /`grep` is a pattern of at most 200 characters/);
  assert.match((await call(tools, 'logs', { slug: 'home', grep: 7 })).text, /`grep` is a pattern, as text/);
  assert.deepEqual(s.calls, []);
  const unreachable = await call(tools, 'logs', { slug: 'home' });
  assert.equal(unreachable.text, 'ssh: connect to host box.example port 22: Connection timed out\n(exit status 255)');
});

test('what goes back: no colour codes, no token-shaped strings, the end of a text that is too long', () => {
  assert.equal(shown('\x1b[1;32m✓ ops repo pushed\x1b[0m\r\n'), '✓ ops repo pushed');
  const scrubbed = shown('token ghp_abcdefghijklmnopqrstuvwxyz0123456789 in a log line, commit ' + SHA);
  assert.equal(scrubbed.includes('ghp_'), false);
  assert.equal(scrubbed.includes(SHA), true, 'a commit hash is not a secret');
  const long = Array.from({ length: 3000 }, (_, i) => `line ${i} ${'x'.repeat(40)}`).join('\n');
  const cut = shown(long);
  assert.ok(cut.length <= MAX_TEXT + 100);
  assert.match(cut, /^\(\d+ earlier lines left out: the answer holds the last \d+\)\nline \d+ x/);
  assert.ok(cut.endsWith(`line 2999 ${'x'.repeat(40)}`));
  const [, left, kept] = /^\((\d+) earlier lines left out: the answer holds the last (\d+)\)/.exec(cut)!;
  assert.equal(Number(left) + Number(kept), 3000);
  // One line longer than the limit has no whole line to start from: its end is kept, and the head says so.
  const oneLine = shown(`first\n${'y'.repeat(MAX_TEXT + 500)}z`);
  assert.equal(oneLine, `(the answer holds the last ${MAX_TEXT} characters of a longer text)\n${'y'.repeat(MAX_TEXT - 1)}z`);
});

test('a command that fails is an answer with its exit status; one that outlives the limit is an error', async () => {
  const failing = stub(() => ran('', 1, '✗ PR #7 is open, not merged — it runs nowhere'));
  assert.deepEqual(await call(fleetTools(failing.d), 'where', { ref: '7' }), { text: '✗ PR #7 is open, not merged — it runs nowhere\n(exit status 1)' });
  const late = stub(() => ({ ...ran('▶ reading the pins'), late: true }));
  assert.deepEqual(await call(fleetTools(late.d), 'where'), { text: 'where did not finish within 100 s; what it printed until then:\n▶ reading the pins', isError: true });
});

test('check_names: clean, or the numbers of the matching lines and never the names; no list is not clean', async () => {
  const clean = stub(() => ran('public-guard: clean'));
  assert.deepEqual(await call(fleetTools(clean.d), 'check_names', { text: 'Bluefin ships on Tuesdays' }), { text: 'clean: no line matches the list of real names' });
  assert.equal(clean.calls[0]!.line, 'bash scripts/public-guard.sh --text line');
  assert.equal(clean.calls[0]!.input, 'Bluefin ships on Tuesdays');
  assert.deepEqual(clean.calls[0]!.env, { PUBLIC_GUARD_REQUIRE_PRIVATE: '1', PUBLIC_GUARD_LIST: '/private/names.txt' });

  const hits = stub(() => ran('line:3\nline:17\nline:3\n', 1, '\npublic-guard: 3 hit(s)\n'));
  const r = await call(fleetTools(hits.d), 'check_names', { text: 'a\nb\nc' });
  assert.equal(r.text, '2 lines of the text match the list of real names: 3, 17. Write those lines with invented names and check again; the list itself is never shown.');
  assert.equal(r.isError, undefined);

  const none = stub(() => ran('', 2, 'public-guard: no private deny-list (PUBLIC_GUARD_PATTERNS / PUBLIC_GUARD_LIST) — refusing to call this clean'));
  delete none.d.namesList;
  const n = await call(fleetTools(none.d), 'check_names', { text: 'x' });
  assert.equal(n.isError, true);
  assert.match(n.text, /no private list of real names \(PUBLIC_GUARD_LIST\), so nothing was checked: do not read this as clean/);
  assert.deepEqual(none.calls[0]!.env, { PUBLIC_GUARD_REQUIRE_PRIVATE: '1' });

  assert.match((await call(fleetTools(stub().d), 'check_names', { text: '  ' })).text, /`text` is the text to check/);
});

test('check_names: a guard that failed checked nothing, and what it printed goes to the journal, never to the caller', async () => {
  // A list that cannot be read ends the guard with status 1 and no line: the status of a match, without one.
  const unreadable = stub(() => ran('', 1, 'scripts/public-guard.sh: line 24: /private/names.txt: No such file or directory'));
  const r = await call(fleetTools(unreadable.d), 'check_names', { text: 'x' });
  assert.deepEqual(r, { text: "the names guard failed (exit status 1) before it compared anything, so nothing was checked: do not read this as clean. What it printed is in the server's journal, for the operator", isError: true });
  assert.deepEqual(unreadable.logged, ['fleet check_names', 'fleet check_names: the guard failed (exit status 1): scripts/public-guard.sh: line 24: /private/names.txt: No such file or directory']);

  // Whatever a failing guard prints may quote the list.
  const quoting = stub(() => ran('Caldora GmbH', 3, 'grep: Unmatched [ in Caldora'));
  const q = await call(fleetTools(quoting.d), 'check_names', { text: 'x' });
  assert.equal(q.isError, true);
  assert.equal(q.text.includes('Caldora'), false);

  const late = stub(() => ({ ...ran('line:1'), late: true }));
  const l = await call(fleetTools(late.d), 'check_names', { text: 'x' });
  assert.deepEqual(l, { text: "the names guard did not finish within 100 s, so nothing was checked: do not read this as clean. What it printed is in the server's journal, for the operator", isError: true });
});

// ---- over HTTP ----------------------------------------------------------------------------------------------------------

const rpc = (method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) });
const bearer = { authorization: 'Bearer s3cret' };

test('the path picks the server, and the bearer comes before the body', async () => {
  const s = stub();
  const http = fleetHttp(s.d, 's3cret');
  assert.equal((await handleFleetHttp('POST', '/mcp', bearer, rpc('tools/list'), http)).status, 404);
  assert.equal((await handleFleetHttp('POST', FLEET_PATH, {}, rpc('tools/list'), http)).status, 401);
  assert.equal((await handleFleetHttp('POST', RELEASE_PATH, { authorization: 'Bearer other' }, rpc('tools/call', { name: 'ship', arguments: { slugs: ['prod'] } }), http)).status, 401);
  assert.equal((await handleFleetHttp('GET', FLEET_PATH, bearer, '', http)).status, 405);
  assert.deepEqual(s.started, [], 'nothing ships without the bearer');

  const names = async (path: string): Promise<string[]> => {
    const r = await handleFleetHttp('POST', path, bearer, rpc('tools/list'), http);
    assert.equal(r.status, 200);
    return (JSON.parse(r.body) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
  };
  assert.deepEqual(await names(FLEET_PATH), ['where', 'plan', 'ship', 'progress', 'status', 'logs', 'check_names']);
  assert.deepEqual(await names(RELEASE_PATH), ['ship']);

  const emptyToken = fleetHttp(s.d, '');
  assert.equal((await handleFleetHttp('POST', FLEET_PATH, { authorization: 'Bearer ' }, rpc('tools/list'), emptyToken)).status, 401, 'no token refuses every request');
});

test("the bot's own client lists and calls both servers over a real listener", async () => {
  const s = stub((line) => ran(line.endsWith('where') ? 'home  sha-1  0 behind' : 'ok'));
  const http = fleetHttp(s.d, 's3cret');
  const server = await listenHttp('127.0.0.1:0', (method, url, headers, body) => handleFleetHttp(method, url, headers, body, http), (e) => assert.fail(String(e)));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const o = { timeoutMs: 5000 };
    const listed = await listTools(`${base}${FLEET_PATH}`, bearer, o);
    assert.equal(listed.ok, true);
    assert.deepEqual(listed.ok && listed.tools.map((t) => t.name), ['where', 'plan', 'ship', 'progress', 'status', 'logs', 'check_names']);
    assert.deepEqual(await callTool(`${base}${FLEET_PATH}`, bearer, 'where', {}, o), { content: [{ type: 'text', text: 'home  sha-1  0 behind' }], isError: false });
    const refused = await callTool(`${base}${FLEET_PATH}`, bearer, 'ship', { slugs: ['prod'] }, o);
    assert.equal(refused.isError, true);
    const released = await callTool(`${base}${RELEASE_PATH}`, bearer, 'ship', { slugs: ['prod'] }, o);
    assert.equal(released.isError, false);
    assert.deepEqual(s.started, [['prod']]);
    const unauthorized = await listTools(`${base}${RELEASE_PATH}`, { authorization: 'Bearer wrong' }, o);
    assert.equal(unauthorized.ok, false);
  } finally {
    server.close();
  }
});
