// The part of the fleet's tools that touches the machine (fleetcli.ts): a waited command with its input, its
// environment and its time limit, and a ship started on its own that leaves its lines and its exit status behind.
// Real processes: this is where a hung pipe or a lost exit status would hide.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { FLEET_PATH, fleetHttp, fleetTools, handleFleetHttp } from './fleet.js';
import { fleetDeps, refusalToStart, runIn } from './fleetcli.js';
import { listenHttp } from './mcphttp.js';
import { callTool } from './mcpprobe.js';

const textOf = (r: { content: unknown[] }): string => (r.content[0] as { text?: string } | undefined)?.text ?? '';

const root = (): string => {
  const dir = mkdtempSync(`${tmpdir()}/fleetcli-`);
  mkdirSync(`${dir}/infra`);
  return dir;
};

test('a waited command runs in the checkout with its input and what is added to the environment', async () => {
  const dir = root();
  const r = await runIn(dir)('sh', ['-c', 'cat; pwd; echo "$FLEET_PROBE" >&2; exit 3'], { timeoutMs: 5000, input: 'from stdin\n', env: { FLEET_PROBE: 'added' } });
  assert.deepEqual(r, { status: 3, stdout: `from stdin\n${dir}\n`, stderr: 'added\n' });
});

test('the time limit ends the command and what it started, so the call comes back', async () => {
  const started = Date.now();
  // The background sleep keeps the pipes open: ending the shell alone would leave the call waiting for it.
  const r = await runIn(root())('sh', ['-c', 'echo before; sleep 30 & sleep 30'], { timeoutMs: 300 });
  assert.equal(r.late, true);
  assert.equal(r.stdout, 'before\n');
  assert.ok(Date.now() - started < 5000, 'the call did not wait for the sleeps');
});

test('a command that does not exist is an answer, not a crash', async () => {
  const r = await runIn(root())('no-such-command-here', [], { timeoutMs: 5000 });
  assert.equal(r.status, 127);
  assert.match(r.stderr, /ENOENT/);
});

test('a started ship runs on its own and leaves its lines and its exit status', async () => {
  // No `src/shipcli.ts` and no tsx in this checkout: the ship ends at once with node's error, which is all this needs —
  // the lines and the status reach the files without anybody waiting for the process.
  const dir = root();
  const d = fleetDeps({ root: dir, log: () => {} });
  const first = d.ships.start(['home']);
  assert.equal(first.ok, true);
  let s = d.ships.state();
  for (let i = 0; i < 100 && s.state !== 'ended'; i++) {
    await new Promise((r) => setTimeout(r, 100));
    s = d.ships.state();
  }
  assert.equal(s.state, 'ended');
  assert.ok(s.state === 'ended' && s.exit !== undefined && s.exit !== 0, 'the exit status was written');
  assert.ok(s.state === 'ended' && s.lines.trim().length > 0, 'its lines were kept');
  assert.equal(d.ships.start(['home']).ok, true, 'an ended ship lets the next one start');
});

test('a waiting `progress` holds its own call alone: another call is answered meanwhile, and the wait ends with the ship', async () => {
  const dir = root();
  // A ship that runs: this process stands for it, and there is no exit status yet.
  writeFileSync(`${dir}/infra/.fleet-ship.json`, `${JSON.stringify({ args: ['home'], startedAt: new Date().toISOString(), pid: process.pid })}\n`);
  writeFileSync(`${dir}/infra/.fleet-ship.log`, ' bot-1 Recreated\n');
  const http = fleetHttp(fleetDeps({ root: dir, log: () => {} }), 's3cret');
  const server = await listenHttp('127.0.0.1:0', (method, url, headers, body) => handleFleetHttp(method, url, headers, body, http), (e) => assert.fail(String(e)));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${FLEET_PATH}`;
    const bearer = { authorization: 'Bearer s3cret' }, o = { timeoutMs: 20_000 };
    const started = Date.now();
    let waitedAt = 0;
    const waiting = callTool(url, bearer, 'progress', { wait: 10 }, o).then((r) => ((waitedAt = Date.now() - started), r));
    await new Promise((r) => setTimeout(r, 200));
    const meanwhile = await callTool(url, bearer, 'progress', {}, o);
    assert.equal(waitedAt, 0, 'the waiting call is still waiting');
    assert.ok(Date.now() - started < 1500, 'the other call was answered at once');
    assert.match(textOf(meanwhile), /^running since .*\nThe ship has NOT ended\./);
    // The ship ends: the waiting call answers at its next look, well before its ten seconds.
    writeFileSync(`${dir}/infra/.fleet-ship.exit`, '0\n');
    const r = await waiting;
    assert.match(textOf(r), /^ended with exit status 0 \(started .*\): `ship home`\n bot-1 Recreated$/);
    assert.ok(waitedAt < 5000, `it answered after ${waitedAt} ms`);
  } finally {
    server.close();
  }
});

test("logs' filter is the machine's own grep -E: a pattern that matches, one that matches nothing, one that is none", async () => {
  const dir = root();
  const real = fleetDeps({ root: dir, log: () => {} });
  // Only the box is faked: the log's lines come from here, and grep is the real one.
  const d = {
    ...real,
    overlays: () => [{ slug: 'home', stage: 1, canary: true }],
    run: ((cmd, args, o) => (cmd === 'grep' ? real.run(cmd, args, o) : Promise.resolve({ status: 0, stdout: 'turn started\nERROR sandbox refused\nturn ended\nWarn: slow answer\n', stderr: '' }))) as typeof real.run,
  };
  const logs = fleetTools(d).find((t) => t.name === 'logs')!;
  assert.deepEqual(await logs.call({ slug: 'home', grep: 'error|^warn' }), { text: "`home`, the bot's log: 2 lines matching `error|^warn` among the last 4\nERROR sandbox refused\nWarn: slow answer" });
  assert.deepEqual(await logs.call({ slug: 'home', grep: '-v' }), { text: "`home`, the bot's log: 0 lines matching `-v` among the last 4" }, 'a pattern is never read as an option');
  const bad = await logs.call({ slug: 'home', grep: 'a(b' });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /^`grep` is not a pattern `grep -E` reads: /);
});

test('the server does not start in a checkout without overlays, nor without a bearer', () => {
  const dir = root();
  assert.match(refusalToStart(dir, 's3cret') ?? '', /^no overlays under .*\/infra \(infra\/<slug>\/deploy\.env\): the fleet tools serve the checkout that ship and where run in$/);
  mkdirSync(`${dir}/infra/home`);
  writeFileSync(`${dir}/infra/home/deploy.env`, 'DEPLOY_HOST=localhost\nSTAGE=1\nCANARY=1\n');
  assert.match(refusalToStart(dir, '') ?? '', /^FLEET_TOKEN is not set: these tools ship installations/);
  assert.equal(refusalToStart(dir, 's3cret'), undefined);
  // The same overlays are what the functions see, at each call.
  assert.deepEqual(fleetDeps({ root: dir, log: () => {} }).overlays(), [{ slug: 'home', stage: 1, canary: true }]);
});
