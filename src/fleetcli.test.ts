// The part of the fleet's tools that touches the machine (fleetcli.ts): a waited command with its input, its
// environment and its time limit, and a ship started on its own that leaves its lines and its exit status behind.
// Real processes: this is where a hung pipe or a lost exit status would hide.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fleetTools } from './fleet.js';
import { fleetDeps, refusalToStart, runIn } from './fleetcli.js';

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
