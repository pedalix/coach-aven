import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ASK_DEADLINE_MAX_MS, ASK_DEADLINE_MS, ASK_TAKE_MS, NOT_RUNNING, TAKEN_LATE, askDir, consumeRunRequests, parseRequestName, request, requestPath, serve, serveAsks,
  sharedWithDataRoot, waitConsumed, writeRunRequest,
} from './control.js';
import { dataRootDefault } from './paths.js';

test('request file contract: name, atomic body, invalid ids rejected', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctl-'));
  const p = writeRunRequest(dir, 'r3', 'cli', new Date('2026-10-09T10:00:00Z'));
  assert.equal(p, join(dir, 'run-r3.json'));
  assert.deepEqual(JSON.parse(readFileSync(p, 'utf8')), { id: 'r3', requestedAt: '2026-10-09T10:00:00.000Z', by: 'cli' });
  assert.deepEqual(readdirSync(dir), ['run-r3.json'], 'no tmp file left behind');
  assert.equal(parseRequestName('run-r3.json'), 'r3');
  assert.equal(parseRequestName('run-r3.json.tmp'), undefined);
  assert.equal(parseRequestName('run-r3.json.taken'), undefined);
  assert.throws(() => requestPath(dir, '../etc'), /invalid routine id/);
});

test('consume: each request fires once, files are removed, junk is ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctl-'));
  writeRunRequest(dir, 'r1');
  writeRunRequest(dir, 'r2');
  writeFileSync(join(dir, 'notes.txt'), 'x');
  const fired: string[] = [];
  assert.deepEqual(consumeRunRequests(dir, (id) => fired.push(id)), ['r1', 'r2']);
  assert.deepEqual(fired, ['r1', 'r2']);
  assert.deepEqual(consumeRunRequests(dir, (id) => fired.push(id)), [], 'second pass finds nothing');
  assert.deepEqual(readdirSync(dir), ['notes.txt']);
  assert.deepEqual(consumeRunRequests(join(dir, 'missing'), () => undefined), []);
});

test('consume: a throwing handler still removes the request (no retry loop)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctl-'));
  writeRunRequest(dir, 'bad');
  assert.throws(() => consumeRunRequests(dir, () => { throw new Error('boom'); }), /boom/);
  assert.equal(existsSync(join(dir, 'run-bad.json')), false);
  assert.equal(existsSync(join(dir, 'run-bad.json.taken')), false);
});

test('waitConsumed: true once the bot removed the file, false on timeout', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ctl-'));
  const p = writeRunRequest(dir, 'r1');
  setTimeout(() => consumeRunRequests(dir, () => undefined), 50);
  assert.equal(await waitConsumed(p, 2000, 20), true);
  const q = writeRunRequest(dir, 'r2');
  assert.equal(await waitConsumed(q, 100, 20), false);
});

// ── requests with an answer (OpenSpec session-authority D4, task 4.6) ──────────────────────────────────────────

/** A temporary installation directory, as `AVEN_DIR` names it. */
function installation(): { dir: string; env: Record<string, string> } {
  const dir = mkdtempSync(join(tmpdir(), 'aven-control-'));
  return { dir, env: { AVEN_DIR: dir } };
}
const asks = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith('ask-')) : []);
/** A request as a command leaves it, written here by hand to choose its moments. */
function leave(dir: string, id: string, deadline: number, body: unknown = { op: 'rules' }, takeBy = Date.now() + ASK_TAKE_MS): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `ask-${id}.json`);
  writeFileSync(path, JSON.stringify({ id, takeBy, deadline, body }) + '\n');
  return path;
}

test('answered: the command leaves a request in control/ of the installation directory (0700), the bot takes it, answers, and nothing is left behind', async () => {
  const { dir, env } = installation();
  const seen: unknown[] = [];
  const bot = serve((body) => {
    seen.push(body);
    return { text: 'slack:U0MIRA watch session:thread:1733832000.1234 until 16:00' };
  }, env);
  try {
    const r = await request({ op: 'allow', rule: 'slack:U0MIRA watch session:thread:1733832000.1234 for 2h' }, { env });
    assert.deepEqual(r, { ok: true, answer: { text: 'slack:U0MIRA watch session:thread:1733832000.1234 until 16:00' } });
  } finally {
    bot.stop();
  }
  assert.deepEqual(seen, [{ op: 'allow', rule: 'slack:U0MIRA watch session:thread:1733832000.1234 for 2h' }]);
  assert.equal(askDir(env), join(dir, 'control'));
  assert.equal(statSync(askDir(env)).mode & 0o777, 0o700);
  assert.deepEqual(asks(askDir(env)), []);
  assert.deepEqual(readdirSync(dir), ['control'], 'neither side writes anything else: the journal is the handler\'s, inside the bot');
});

test('a handler that throws: the command gets an answer that says the bot could not answer', async () => {
  const { env } = installation();
  const bot = serve(() => {
    throw new Error('the journal is full');
  }, env);
  try {
    assert.deepEqual(await request({ op: 'revoke' }, { env }), { ok: false, why: 'the bot could not answer: the journal is full' });
  } finally {
    bot.stop();
  }
});

test('consumed once: two passes of the bot at the same moment act on a request once', async () => {
  const { env } = installation();
  const dir = askDir(env);
  leave(dir, 'a1', Date.now() + 60_000);
  let calls = 0;
  const handler = async (): Promise<string> => {
    calls++;
    await new Promise((r) => setTimeout(r, 20));
    return 'done';
  };
  const [one, two] = await Promise.all([serveAsks(dir, handler), serveAsks(dir, handler)]);
  assert.deepEqual([...one, ...two], ['a1']);
  assert.equal(calls, 1);
  assert.deepEqual(asks(dir), ['ask-a1.answer.json'], 'only the answer, for its command to read');
  assert.deepEqual(await serveAsks(dir, handler), [], 'a later pass finds nothing to act on');
  assert.equal(calls, 1);
});

test(`Scenario: The bot is down — after ${ASK_TAKE_MS / 1000} s the command withdraws its request and says the bot is not running; nothing is written then or later`, async () => {
  const { env } = installation();
  const dir = askDir(env);
  const started = Date.now();
  const pending = request({ op: 'allow', n: 'long' }, { env, deadlineMs: 20 * 60_000 });
  const plain = request({ op: 'allow', n: 'plain' }, { env });
  await new Promise((r) => setTimeout(r, 200));
  const left = asks(dir).map((n) => {
    assert.equal(statSync(join(dir, n)).mode & 0o777, 0o600);
    return JSON.parse(readFileSync(join(dir, n), 'utf8')) as { takeBy: number; deadline: number; body: { n: string } };
  });
  const long = left.find((l) => l.body.n === 'long')!;
  const two = left.find((l) => l.body.n === 'plain')!;
  assert.ok(long.deadline <= Date.now() + ASK_DEADLINE_MAX_MS, 'never more than ten minutes, whatever the command asked');
  assert.ok(two.deadline >= started + ASK_DEADLINE_MS && two.deadline <= Date.now() + ASK_DEADLINE_MS, 'two minutes unless the command says otherwise');
  assert.ok(two.takeBy >= started + ASK_TAKE_MS && two.takeBy <= Date.now() + ASK_TAKE_MS, 'to be taken within five seconds');
  assert.deepEqual(await Promise.all([pending, plain]), [{ ok: false, why: NOT_RUNNING }, { ok: false, why: NOT_RUNNING }]);
  assert.ok(Date.now() - started >= ASK_TAKE_MS);
  assert.deepEqual(asks(dir), [], 'withdrawn');
  // the bot starts later: there is nothing to act on
  let calls = 0;
  assert.deepEqual(await serveAsks(dir, () => calls++), []);
  assert.equal(calls, 0);
});

test('Scenario: A request from yesterday — the bot removes a request past its deadline, or one claiming more than ten minutes, and acts on nothing', async () => {
  const { env } = installation();
  const dir = askDir(env);
  const now = Date.now();
  leave(dir, 'old', now - 24 * 60 * 60_000);
  leave(dir, 'far', now + ASK_DEADLINE_MAX_MS + 60_000);
  writeFileSync(join(dir, 'ask-junk.json'), 'not json');
  leave(dir, 'soon', now + 60_000, { op: 'rules' }, now + ASK_TAKE_MS + 60_000); // claims more than five seconds to be taken
  let calls = 0;
  assert.deepEqual(await serveAsks(dir, () => calls++, () => now), []);
  assert.equal(calls, 0);
  assert.deepEqual(asks(dir), [], 'removed, with no answer');
});

test('a request its command left behind — stopped before it could withdraw it — is not acted on, its deadline still ahead: the bot answers it saying so', async () => {
  const { env } = installation();
  const dir = askDir(env);
  const now = Date.now();
  leave(dir, 'k1', now + 60_000, { op: 'allow' }, now - 1); // five seconds are over, the two minutes are not
  let calls = 0;
  assert.deepEqual(await serveAsks(dir, () => calls++, () => now), []);
  assert.equal(calls, 0);
  assert.deepEqual(asks(dir), ['ask-k1.answer.json']);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'ask-k1.answer.json'), 'utf8')), { id: 'k1', deadline: now + 60_000, ok: false, error: TAKEN_LATE }, 'for a command still waiting in that moment');
});

test('each request is judged when it is taken, not when the pass began: a long handler before it leaves it late', async () => {
  const { env } = installation();
  const dir = askDir(env);
  let t = Date.now();
  leave(dir, 'a1', t + 60_000, { n: 1 }, t + ASK_TAKE_MS);
  leave(dir, 'a2', t + 60_000, { n: 2 }, t + ASK_TAKE_MS);
  const seen: unknown[] = [];
  const answered = await serveAsks(dir, (body) => {
    seen.push(body);
    t += 10_000; // the first one took ten seconds
    return 'ok';
  }, () => t);
  assert.deepEqual(answered, ['a1']);
  assert.deepEqual(seen, [{ n: 1 }]);
});

test('an answer nobody read is removed once its deadline has passed; one still awaited stays', async () => {
  const { env } = installation();
  const dir = askDir(env);
  const now = Date.now();
  leave(dir, 'a1', now + 60_000);
  await serveAsks(dir, () => 'ok', () => now);
  assert.deepEqual(asks(dir), ['ask-a1.answer.json']);
  await serveAsks(dir, () => 'ok', () => now + 30_000);
  assert.deepEqual(asks(dir), ['ask-a1.answer.json'], 'its command may still read it');
  await serveAsks(dir, () => 'ok', () => now + 61_000);
  assert.deepEqual(asks(dir), []);
});

test('Scenario: A file under the data root — AVEN_DATA_DIR naming the installation directory (`.`), or a place inside control/: neither side works at all', async () => {
  for (const data of ['.', 'control/data']) {
    const { dir, env } = installation();
    const shared = { ...env, AVEN_DATA_DIR: data };
    assert.match(sharedWithDataRoot(shared) ?? '', /AVEN_DATA_DIR puts the data root .* around or inside /, data);
    assert.equal(sharedWithDataRoot(env), undefined, 'the default layout: data/ beside control/');
    leave(askDir(shared), 'p1', Date.now() + 60_000); // what the sources daemon could leave there
    let calls = 0;
    const bot = serve(() => calls++, shared);
    try {
      await new Promise((r) => setTimeout(r, 1_200));
    } finally {
      bot.stop();
    }
    assert.equal(calls, 0, data);
    assert.ok(existsSync(join(askDir(shared), 'ask-p1.json')), 'left unread');
    const r = await request({ op: 'allow' }, { env: shared });
    assert.ok(!r.ok && /AVEN_DATA_DIR/.test(r.why), data);
    assert.deepEqual(asks(askDir(shared)), ['ask-p1.json'], 'the command wrote nothing');
    assert.ok(!existsSync(join(dir, 'rules.jsonl')));
  }
});

test('the bot serves only a control/ of its own at 0700: a wider one is left as it is', async () => {
  const { env } = installation();
  const dir = askDir(env);
  leave(dir, 'w1', Date.now() + 60_000);
  chmodSync(dir, 0o777);
  let calls = 0;
  assert.deepEqual(await serveAsks(dir, () => calls++), []);
  assert.equal(calls, 0);
  assert.deepEqual(asks(dir), ['ask-w1.json'], 'untouched');
  chmodSync(dir, 0o700);
  assert.deepEqual(await serveAsks(dir, () => calls++), ['w1']);
  // A control/ another user owns is refused the same way (`uid`); a test cannot chown without root.
});

test('a request is a regular file: one planted as a link is never followed, and the file it names is left as it was', async () => {
  const { dir: inst, env } = installation();
  const dir = askDir(env);
  mkdirSync(dir, { mode: 0o700 });
  const elsewhere = join(inst, 'elsewhere.json');
  writeFileSync(elsewhere, JSON.stringify({ id: 'l1', takeBy: Date.now() + ASK_TAKE_MS, deadline: Date.now() + 60_000, body: { op: 'allow', from: 'a link' } }) + '\n');
  symlinkSync(elsewhere, join(dir, 'ask-l1.json'));
  const before = readFileSync(elsewhere, 'utf8');
  let calls = 0;
  assert.deepEqual(await serveAsks(dir, () => calls++), []);
  assert.equal(calls, 0);
  assert.deepEqual(asks(dir), [], 'the link is removed');
  assert.equal(readFileSync(elsewhere, 'utf8'), before);
});

test('the answer is written through a file created afresh: a link planted where its tmp file goes is not followed', async () => {
  const { dir: inst, env } = installation();
  const dir = askDir(env);
  leave(dir, 'v1', Date.now() + 60_000);
  const victim = join(inst, 'state.json');
  writeFileSync(victim, '{"projects":{}}\n');
  symlinkSync(victim, join(dir, 'ask-v1.answer.json.tmp'));
  assert.deepEqual(await serveAsks(dir, () => 'ok'), ['v1']);
  assert.equal(readFileSync(victim, 'utf8'), '{"projects":{}}\n');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'ask-v1.answer.json'), 'utf8')).answer, 'ok');
  assert.deepEqual(asks(dir), ['ask-v1.answer.json']);
});

test('Scenario: A file under the data root — a request the sources daemon could leave there is never read', async () => {
  const { dir, env } = installation();
  const data = join(dataRootDefault(env), 'control');
  assert.equal(data, join(dir, 'data', 'control'));
  const planted = leave(data, 'p1', Date.now() + 60_000);
  let calls = 0;
  const bot = serve(() => calls++, env);
  try {
    await new Promise((r) => setTimeout(r, 1_200)); // a pass at start and one a second later
  } finally {
    bot.stop();
  }
  assert.deepEqual(await serveAsks(askDir(env), () => calls++), []);
  assert.equal(calls, 0);
  assert.ok(existsSync(planted), 'left where it is, unread');
  assert.notEqual(askDir(env), data);
});

test('today\'s run requests are untouched by requests with an answer, and the other way round', async () => {
  const { env } = installation();
  const dir = askDir(env);
  writeRunRequest(dir, 'r1');
  leave(dir, 'a1', Date.now() + 60_000);
  const fired: string[] = [];
  assert.deepEqual(await serveAsks(dir, () => 'ok'), ['a1']);
  assert.ok(existsSync(join(dir, 'run-r1.json')), 'not a request with an answer');
  assert.deepEqual(consumeRunRequests(dir, (id) => fired.push(id)), ['r1']);
  assert.deepEqual(fired, ['r1']);
  assert.deepEqual(asks(dir), ['ask-a1.answer.json']);
});
