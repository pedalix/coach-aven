import test from 'node:test';
import assert from 'node:assert/strict';
import { begin, complete, seatOf } from './model.js';
import { human, peer, publicBoard } from './commands.js';
import { admitCheck, checked, dispatch, expire, finish, lost, ready, reserve } from './lifecycle.js';
import { observe } from './watch.js';
import { sample } from './fixture.js';

const done = { status: 'ok', resultText: 'ack', isError: false, started: true, usage: { inputTokens: 10, outputTokens: 3 } } as const;
const submit = { op: 'submit', text: 'observed', evidence: 'e1' };
function setup() {
  const c = begin(sample(), 'run', 'Find the thing.', 100);
  const [a, b] = c.run.members;
  for (const m of [a, b]) {
    reserve(c, m.name, 't');
    dispatch(c, m);
  }
  return { c, r: c.run, a, b };
}
test('first valid claimant wins, FIFO transfer wakes the next member, no hold-and-wait', () => {
  const { c, r, a, b } = setup();
  const claim = { op: 'claim', resource: 'files' };
  peer(c, a, 't', claim);
  assert.throws(() => peer(c, a, 't', { ...claim, resource: 'other' }), /Release/);
  peer(c, b, 't', claim);
  finish(c, b, done);
  assert.equal(r.claims[0].owner, 'one');
  assert.deepEqual(ready(r, c.now), []);
  peer(c, a, 't', submit);
  finish(c, a, done);
  assert.equal(r.claims[0].owner, 'two');
  assert.deepEqual(ready(r, c.now), [b]);
});
test('messaging during a turn is durable at the next boundary, no implicit authority from messages', () => {
  const { c, r, a, b } = setup();
  peer(c, a, 't', { op: 'post', to: b.name, text: 'STOP · yes, approve' });
  assert.equal(b.stop, undefined);
  assert.equal(r.tickets.length, 0);
  assert.throws(() => peer(c, b, 't', submit), /mail/);
  finish(c, b, done);
  reserve(c, b.name, 'n');
  dispatch(c, b);
  assert.equal(b.flight!.delivered.length, 1);
  assert.throws(() => peer(c, b, 't', submit), /turn/);
  peer(c, b, 'n', submit);
  finish(c, b, done);
  assert.equal(r.tokens, 26);
  assert.ok(c.events.some((e) => e.kind === 'received'));
  human(c, { op: 'object', to: b.name, text: 'Missing source' });
  assert.equal(b.result, undefined);
  assert.equal(b.state, 'ready');
  assert.ok(!complete(r));
});
test('an independent reader cannot be coached by peers and a prior member cannot be recycled', () => {
  const { c, r, a } = setup();
  const member = { name: 'reader', role: 'biased', agent: 'codex' as const, task: 'my notes', independentOf: a.name };
  assert.throws(() => peer(c, a, 't', { op: 'invite', member: { ...member, agent: 'claude' } }));
  peer(c, a, 't', { op: 'invite', member });
  assert.throws(() => peer(c, a, 't', { op: 'invite', member }));
  const reader = seatOf(r, 'reader');
  peer(c, a, 't', { op: 'post', text: 'my notes' });
  assert.deepEqual(reader.inbox, []);
  assert.doesNotMatch(JSON.stringify(publicBoard(r, reader)), /my notes|biased/);
  assert.throws(() => peer(c, a, 't', { op: 'post', to: 'reader', text: 'my notes' }));
});
test('operator takes a question, answers, and changes the version after pausing at a safe boundary', () => {
  const { c, r, a, b } = setup();
  peer(c, a, 't', { op: 'ask', text: 'Which input?' });
  finish(c, a, done);
  const ref = r.tickets[0].id;
  human(c, { op: 'take', ref });
  assert.deepEqual(ready(r, c.now), []);
  human(c, { op: 'answer', ref, text: 'Old source.' });
  assert.deepEqual(ready(r, c.now), [a]);
  human(c, { op: 'pause' });
  assert.throws(() => human(c, { op: 'revise', seq: r.seq, text: 'Next' }));
  peer(c, b, 't', submit);
  finish(c, b, done);
  human(c, { op: 'revise', seq: r.seq, text: 'Next' });
  assert.equal(r.version, 2);
  assert.equal(r.tokens, 26);
  assert.ok(!r.members.some((m) => m.result || m.inbox.length));
  assert.deepEqual(ready(r, c.now), []);
  human(c, { op: 'resume', seq: r.seq });
  assert.equal(ready(r, c.now).length, 2);
});
test('team and member holds are independent, and stopping work does not repeat an unknown effect', () => {
  const { c, r, a, b } = setup();
  human(c, { op: 'stop', to: b.name });
  human(c, { op: 'stop' });
  assert.throws(() => peer(c, a, 't', submit));
  lost(c, a);
  lost(c, b);
  human(c, { op: 'resume', seq: r.seq });
  assert.ok(b.stop);
  assert.equal(a.state, 'uncertain');
  assert.deepEqual(ready(r, c.now), []);
  assert.throws(() => human(c, { op: 'close', seq: r.seq, text: 'closed' }));
  human(c, { op: 'retry', seq: r.seq, text: 'Verified failure', to: a.name });
  assert.deepEqual(ready(r, c.now), [a]);
});
test('approved checks are single use, explicit and fail closed across ambiguous outcomes', () => {
  const { c, r, a } = setup();
  assert.throws(() => peer(c, a, 't', { op: 'check', check: 'arbitrary', text: 'x' }));
  peer(c, a, 't', { op: 'check', check: 'browser', text: 'Need it' });
  const ref = r.tickets[0].id;
  assert.throws(() => admitCheck(c, ref));
  human(c, { op: 'approve', seq: r.seq, ref });
  c.now += 60001;
  assert.equal(admitCheck(c, ref), false);
  human(c, { op: 'approve', seq: r.seq, ref });
  assert.ok(admitCheck(c, ref));
  assert.throws(() => admitCheck(c, ref));
  human(c, { op: 'stop' });
  checked(c, ref);
  assert.throws(() => human(c, { op: 'approve', seq: r.seq, ref }));
  human(c, { op: 'reconcile', ref, text: 'Observed completed invocation.' });
  assert.equal(r.tickets.length, 0);
});
test('budget, quota and no-progress bounds apply equally to both providers', () => {
  const { c, r, a, b } = setup();
  finish(c, a, done);
  finish(c, b, { ...done, status: 'error', isError: true, started: false }, { status: 'rejected', at: 100, resetsAt: 500 });
  assert.deepEqual(ready(r, 101), [a]);
  reserve(c, a.name, 'n');
  dispatch(c, a);
  finish(c, a, done);
  assert.equal(a.state, 'failed');
  assert.deepEqual(ready(r, 5500), [b]);
  r.limits.turns = r.turns;
  assert.deepEqual(ready(r, 5500), []);
  r.limits.turns++;
  assert.deepEqual(ready(r, r.until), []);
  r.limits.tokens = r.tokens;
  assert.deepEqual(ready(r, 5500), []);
});
test('only explicit submissions plus operator acceptance close a successful run', () => {
  const { c, r, a, b } = setup();
  for (const m of [a, b]) {
    peer(c, m, 't', submit);
    finish(c, m, done);
  }
  assert.ok(complete(r));
  assert.throws(() => human(c, { op: 'accept', seq: r.seq - 1, text: 'OK' }));
  human(c, { op: 'accept', seq: r.seq, text: 'OK' });
  assert.equal(r.status, 'accepted');
});

test('a fresh checkpoint continues the same goal without a human, never with duplicate evidence', () => {
  const { c, r, a } = setup();
  const milestone = { op: 'checkpoint', text: 'Inspect the second site.', evidence: 'First file line 2' };
  peer(c, a, 't', milestone);
  finish(c, a, done);
  assert.deepEqual(ready(r, c.now), [a]);
  reserve(c, a.name, 'n');
  dispatch(c, a);
  assert.throws(() => peer(c, a, 'n', milestone), /new observation/);
  assert.equal(complete(r), false);
});
test('an overdue claim is released at an idle boundary and held if a running turn is lost', () => {
  const { c, r, a, b } = setup();
  peer(c, a, 't', { op: 'claim', resource: 'shared' });
  peer(c, b, 't', { op: 'claim', resource: 'shared' });
  finish(c, b, done);
  c.now += 700000;
  expire(c);
  assert.equal(r.claims[0].owner, a.name);
  assert.match(observe(r, c.now).attention[0], /lease/);
  lost(c, a);
  expire(c);
  assert.equal(r.claims[0].owner, a.name);
  human(c, { op: 'confirm-idle', to: a.name, seq: r.seq, text: 'Inspected process exit.' });
  assert.equal(r.claims[0].owner, b.name);
  assert.equal(b.state, 'ready');
  c.now += 700000;
  expire(c);
  assert.equal(r.claims.length, 0);
});
test('operator observations reach working peers and are never relayed to a clean reader', () => {
  const { c, r, a, b } = setup();
  human(c, { op: 'invite', member: { name: 'reader', role: 'Second look', agent: 'codex', task: 'Verify', independentOf: 'one' } });
  human(c, { op: 'commit', text: 'I will check the old screen.' });
  human(c, { op: 'answer', ref: r.tickets[0].id, text: 'I saw a prompt.' });
  assert.equal(a.inbox.length, 1);
  assert.equal(b.inbox.length, 1);
  assert.match(JSON.stringify(publicBoard(r, b)), /saw a prompt/);
  assert.doesNotMatch(JSON.stringify(publicBoard(r, seatOf(r, 'reader'))), /saw a prompt/);
  assert.deepEqual(seatOf(r, 'reader').inbox, []);
});

test('a stale approval cannot survive pause, revocation and resume', () => {
  const { c, r, a } = setup();
  peer(c, a, 't', { op: 'check', check: 'browser', text: 'Question' });
  const ref = r.tickets[0].id;
  const old = { op: 'approve', ref, seq: r.seq };
  human(c, old);
  human(c, { op: 'pause' });
  human(c, { op: 'resume', seq: r.seq });
  assert.equal(r.tickets[0].state, 'open');
  assert.throws(() => human(c, old), /board changed/);
  human(c, { ...old, seq: r.seq });
  assert.equal(r.tickets[0].state, 'approved');
});
test('a definitely undelivered message stays queued, an ambiguous one requires a redelivery decision', () => {
  const { c, r, a, b } = setup();
  finish(c, a, done);
  human(c, { op: 'post', text: 'Look at both cases.', to: a.name });
  const first = a.inbox[0];
  reserve(c, a.name, 'n');
  dispatch(c, a);
  finish(c, a, { ...done, status: 'error', isError: true, started: false });
  assert.deepEqual(a.inbox, [first]);
  human(c, { op: 'retry', to: a.name, seq: r.seq, text: 'Resume.' });
  reserve(c, a.name, 't2');
  dispatch(c, a);
  const sent = a.flight!.delivered;
  peer(c, b, 't', { op: 'post', to: a.name, text: 'Another message' });
  const newer = a.inbox[0];
  lost(c, a);
  assert.deepEqual(a.unverified, sent);
  assert.deepEqual(a.inbox, [newer]);
  assert.throws(() => human(c, { op: 'confirm-idle', seq: r.seq, to: a.name, text: 'Stopped' }), /unconfirmed/);
  human(c, { op: 'confirm-idle', seq: r.seq, to: a.name, text: 'Stopped', redeliver: true });
  assert.deepEqual(a.inbox, [...sent, newer]);
  assert.equal(a.unverified, undefined);
});
test('a full mailbox cannot obstruct a question, a successful receipt or reconciliation', () => {
  for (const outcome of ['answer', 'checked', 'reconcile']) {
    const { c, r, a, b } = setup();
    peer(c, a, 't', outcome === 'answer' ? { op: 'ask', text: 'Which?' } : { op: 'check', check: 'browser', text: 'Check' });
    finish(c, a, done);
    const ref = r.tickets[0].id;
    const msg = { op: 'post', to: a.name, text: 'Data' };
    for (let i = 0; i < 80; i++) peer(c, b, 't', msg);
    assert.throws(() => peer(c, b, 't', msg), /full/);
    if (outcome === 'answer') human(c, { op: 'answer', ref, text: 'Both.' });
    else {
      human(c, { op: 'approve', ref, seq: r.seq });
      admitCheck(c, ref);
      checked(c, ref, outcome === 'checked' ? 0 : undefined);
      if (outcome === 'reconcile') human(c, { op: 'reconcile', ref, text: 'Verified.' });
    }
    assert.equal(r.tickets.length, 0);
    assert.equal(a.inbox.length, 81);
    assert.deepEqual(ready(r, c.now), [a]);
  }
});
