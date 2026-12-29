import test from 'node:test';
import assert from 'node:assert/strict';
import { sample } from './fixture.js';
import { begin, complete, limit, type Change, type Conclusion, type Input } from './model.js';
import { human, peer, publicBoard } from './commands.js';
import { dispatch, finish, lost, ready, recordHandover, reserve, reserveReview } from './lifecycle.js';
import { controls, decision, handover, reviewer, updateDecision } from './decision.js';
import { observe } from './watch.js';
import { prompt } from './tools.js';

const start = (starters = ['one', 'two'], budgetUsd?: number) => begin(sample(), 'test', 'Find', 10, undefined, { starters, budgetUsd });
const done = {
  status: 'ok',
  resultText: '',
  isError: false,
  started: true,
  usage: { inputTokens: 10, outputTokens: 20, costUsd: 0.1 },
} as const;
const submit = { op: 'submit', text: 'Proof', evidence: 'Line 10' };
const checkpoint = { op: 'checkpoint', text: 'Check another line.', evidence: 'Line 20' };
function turn(c: Change, i: number, input: Input = submit) {
  const m = c.run.members[i];
  reserve(c, m.name, 'turn');
  dispatch(c, m);
  const out = peer(c, m, 'turn', input);
  finish(c, m, done);
  updateDecision(c);
  return out;
}
const fields = (c: Change): Conclusion => ({
  summary: 'One finding',
  dissent: 'A discrepancy',
  gaps: 'No live tests',
  next: 'Verify fixture.',
  verdict: 'concerns',
  refs: c.run.members.map((m) => m.result!.n),
});

test('one initial member keeps recruitment capacity, dependent readers require their designated author', () => {
  const c = start(['one']);
  const r = c.run;
  assert.equal(r.limits.members, 4);
  const member = sample().ensemble!.members[1];
  turn(c, 0, { op: 'invite', member });
  assert.equal(r.members.length, 2);
  assert.equal(r.members[1].state, 'ready');
  assert.equal((publicBoard(r, r.members[0]) as { seatsLeft: number }).seatsLeft, 2);
  for (const list of [[], ['one', 'one'], ['bad']]) assert.throws(() => start(list));
  for (const bad of [0, -5, Infinity, NaN]) assert.throws(() => start(['one'], bad));
  const p = sample();
  p.ensemble!.members[1].independentOf = 'one';
  assert.throws(() => begin(p, 'r', 'Goal', 1, undefined, { starters: ['two'] }));
  assert.throws(() => begin(p, 'r', 'Goal', 1, 'one', { starters: ['one'] }));
  assert.equal(begin(p, 'r', 'Goal', 1, undefined, { starters: ['two', 'one'] }).run.members[0].name, 'one');
});

test('a single contribution is marked unverified, does not buy a second turn and is acceptable after expiry', () => {
  const c = start(['one']);
  const r = c.run;
  turn(c, 0);
  assert.equal(decision(r)!.source, 'single');
  assert.equal(decision(r)!.verdict, 'unverified');
  assert.equal(reviewer(r, c.now), undefined);
  assert.equal(r.turns, 1);
  c.now = r.until + 100;
  const can = controls(r, c.now);
  assert.ok(can.accept && can.return && !can.pause && !can.stop && !can.extend && !can.work);
  assert.equal(observe(r, c.now).elapsed, 0);
  for (const op of ['pause', 'stop', 'post', 'invite', 'extend', 'retry', 'check', 'commit'])
    assert.throws(() => human(c, { op, seq: r.seq, text: 'hello', minutes: 100 }));
  human(c, { op: 'accept', seq: r.seq, text: 'Accept the result' });
  assert.equal(r.status, 'accepted');
});

test('fresh synthesis requires every current submission, never grants a check and preserves original results', () => {
  const c = start();
  const r = c.run;
  const [a, b] = r.members;
  b.independentOf = a.name;
  turn(c, 0);
  assert.equal(reviewer(r, c.now), undefined);
  turn(c, 1);
  assert.equal(reviewer(r, c.now), b);
  assert.throws(() => human(c, { op: 'accept', text: 'Early', seq: r.seq }));
  const original = structuredClone(b.result);
  reserveReview(c, b.name, 'review');
  assert.equal(r.turns, 3);
  assert.equal(complete(r), false);
  assert.ok(dispatch(c, b));
  const draft = fields(c);
  for (const input of [
    { op: 'invite' },
    { op: 'check', check: 'browser', text: 'Please' },
    { op: 'submit' },
    { op: 'report', draft: { ...draft, refs: [draft.refs[0], draft.refs[0]] } },
    { op: 'report', draft: { ...draft, gaps: '' } },
  ])
    assert.throws(() => peer(c, b, 'review', input));
  peer(c, b, 'review', { op: 'report', draft });
  assert.throws(() => peer(c, b, 'review', { op: 'report', draft }));
  finish(c, b, done);
  updateDecision(c);
  assert.equal(decision(r)!.source, 'reviewer');
  assert.deepEqual(decision(r)!.refs, draft.refs);
  assert.deepEqual(b.result, original);
  assert.equal(reviewer(r, c.now), undefined);
  assert.equal(complete(r), true);
  c.now = r.until + 1;
  human(c, { op: 'return', text: 'Check the second case.', seq: r.seq, minutes: 12 });
  updateDecision(c);
  assert.equal(r.until, c.now + 720000);
  assert.equal(r.draft, undefined);
  assert.equal(a.result, undefined);
  assert.deepEqual(b.result, original);
  assert.equal(a.inbox.length, 1);
  assert.equal(r.turns, 3);
  assert.equal(r.tokens, 90);
  assert.ok(c.events.some((e) => e.kind === 'superseded'));
  turn(c, 0);
  assert.equal(reviewer(r, c.now), b);
});

test('a missing report stays a handover until explicitly retried. A restart cannot discard the evidence', () => {
  for (const interrupted of [false, true]) {
    const c = start();
    const r = c.run;
    turn(c, 0);
    turn(c, 1);
    const m = reviewer(r, c.now)!;
    reserveReview(c, m.name, 'review');
    dispatch(c, m);
    if (interrupted) lost(c, m);
    else finish(c, m, done);
    assert.ok(complete(r));
    assert.equal(decision(r), undefined);
    assert.equal(reviewer(r, c.now), undefined);
    assert.equal(controls(r, c.now).accept, false);
    assert.ok(controls(r, c.now).review);
    assert.match(handover(r, c.now).next, /No joint/);
    human(c, { op: 'review', seq: r.seq });
    assert.equal(reviewer(r, c.now), m);
  }
});

test('a turn cap prevents automatic synthesis and a manual draft requires current evidence', () => {
  const c = start();
  const r = c.run;
  r.limits.turns = 2;
  turn(c, 0);
  turn(c, 1);
  assert.ok(!reviewer(r, c.now));
  const draft = fields(c);
  assert.throws(() => human(c, { op: 'draft', seq: r.seq - 1, draft }));
  assert.throws(() => human(c, { op: 'extend', seq: r.seq, minutes: 100 }));
  assert.throws(() => human(c, { op: 'draft', seq: r.seq, draft: { ...draft, refs: [1, 3] } }));
  human(c, { op: 'draft', seq: r.seq, draft });
  assert.equal(decision(r)!.source, 'editor');
  assert.throws(() => human(c, { op: 'draft', seq: r.seq, draft }));
  assert.ok(controls(r, c.now).accept);
});

test('more requests yield, extension rebases only elapsed time, preserving all other limits and holds', () => {
  const c = start();
  const r = c.run;
  const initial = r.until;
  turn(c, 0, { op: 'more', text: 'One more fixture.', minutes: 15 });
  human(c, { op: 'stop', to: 'two' });
  assert.deepEqual(ready(r, c.now), []);
  assert.equal(handover(r, c.now).requested, 15);
  for (const minutes of [0, -1, 0.5, 10081, Infinity]) assert.throws(() => human(c, { op: 'extend', seq: r.seq, minutes }));
  assert.throws(() => human(c, { op: 'extend', seq: r.seq - 1, minutes: 15 }));
  human(c, { op: 'extend', seq: r.seq, minutes: 15 });
  assert.equal(r.until, initial + 900000);
  assert.equal(r.tickets.length, 0);
  assert.ok(r.members[1].stop);
  assert.equal(r.turns, 1);
  assert.equal(r.tokens, 30);
  assert.equal(r.cost, 0.1);
  assert.deepEqual(ready(r, c.now), [r.members[0]]);
  c.now = r.until + 100;
  recordHandover(c);
  recordHandover(c);
  assert.equal(c.events.filter((e) => e.kind === 'handover').length, 1);
  assert.equal(controls(r, c.now).pause, false);
  assert.equal(controls(r, c.now).extend, true);
  human(c, { op: 'extend', seq: r.seq, minutes: 2 });
  assert.equal(r.until, c.now + 120000);
  assert.equal(r.expiredAt, undefined);
  assert.ok(r.members[1].stop);
});

test('expiry refuses tools and waits for interrupted work. An extension cannot replay it or revive check permission', () => {
  const c = start();
  const r = c.run;
  turn(c, 0, { op: 'check', check: 'browser', text: 'Verify.' });
  const t = r.tickets[0];
  human(c, { op: 'approve', ref: t.id, seq: r.seq });
  const b = r.members[1];
  reserve(c, b.name, 'lost');
  dispatch(c, b);
  c.now = r.until - 1000;
  assert.match(prompt(r, b, [], [], c.now), /Hand over now/);
  c.now = r.until;
  assert.throws(() => peer(c, b, 'lost', submit));
  assert.throws(() => human(c, { op: 'extend', minutes: 15, seq: r.seq }));
  recordHandover(c);
  lost(c, b);
  assert.equal(t.state, 'open');
  assert.ok(!t.until);
  assert.equal(handover(r, c.now).unknown, 1);
  human(c, { op: 'extend', minutes: 15, seq: r.seq });
  assert.equal(b.state, 'uncertain');
  assert.equal(t.state, 'open');
  assert.deepEqual(ready(r, c.now), []);
});

test('same evidence with whitespace changes or a short cycle earns one nudge, then holds instead of spending more', () => {
  const c = start(['one']);
  const m = c.run.members[0];
  turn(c, 0, checkpoint);
  turn(c, 0, { ...checkpoint, evidence: 'Line 21' });
  turn(c, 0, { ...checkpoint, evidence: 'LINE   20' });
  assert.match(prompt(c.run, m, [], [], c.now), /repeated evidence/);
  assert.equal(m.state, 'ready');
  turn(c, 0, checkpoint);
  assert.equal(m.state, 'failed');
  assert.deepEqual(ready(c.run, c.now), []);
  assert.deepEqual(
    c.events.filter((e) => ['nudge', 'hold'].includes(e.kind)).map((e) => e.kind),
    ['nudge', 'hold'],
  );
  human(c, { op: 'retry', to: m.name, seq: c.run.seq, text: 'Alternate approach.' });
  assert.equal(m.nudged, undefined);
});

test('dollar ceiling blocks reserved but not yet dispatched work on unknown prices or threshold', () => {
  for (const unknown of [false, true]) {
    const c = start(['one', 'two'], 0.1);
    const r = c.run;
    const [a, b] = r.members;
    reserve(c, a.name, 'a');
    reserve(c, b.name, 'b');
    dispatch(c, a);
    finish(c, a, unknown ? { ...done, usage: undefined } : done);
    assert.match(limit(r, c.now)!, unknown ? /Unknown/ : /USD/);
    assert.equal(dispatch(c, b), false);
    assert.equal(r.turns, 1);
    assert.equal(r.spend?.missing, unknown ? 1 : 0);
    assert.equal(controls(r, c.now).extend, false);
  }
});
test('near-deadline warning is emitted once per execution window without creating work or disturbing a blind inbox', async () => {
  const { warn } = await import('./decision.js');
  const c = start();
  const r = c.run;
  r.members[1].independentOf = 'one';
  warn(c);
  assert.equal(r.warnedUntil, undefined);
  c.now = r.until - 1000;
  warn(c);
  warn(c);
  assert.equal(c.events.filter((e) => e.kind === 'closing').length, 1);
  assert.equal(r.turns, 0);
  assert.deepEqual(r.members[1].inbox, []);
  human(c, { op: 'extend', minutes: 15, seq: r.seq });
  warn(c);
  c.now = r.until - 1000;
  warn(c);
  assert.equal(c.events.filter((e) => e.kind === 'closing').length, 2);
});
test('late operator evidence is available in the final assessment even if both peers finished already', () => {
  const c = start();
  human(c, { op: 'commit', text: 'I will check deployment' });
  const r = c.run;
  const ref = r.tickets[0].id;
  turn(c, 0);
  turn(c, 1);
  assert.ok(!reviewer(r, c.now));
  human(c, { op: 'answer', ref, text: 'Deployment failed.' });
  const m = reviewer(r, c.now)!;
  reserveReview(c, m.name, 'review');
  dispatch(c, m);
  const text = prompt(r, m, [], [], c.now);
  assert.match(text, /I will check deployment/);
  assert.match(text, /Deployment failed/);
});

test('ten equal estimates hit the dollar threshold without floating point drift', () => {
  const c = start(['one'], 1);
  const r = c.run,
    m = r.members[0];
  for (let i = 0; i < 10; i++) {
    reserve(c, 'one', 't');
    dispatch(c, m);
    peer(c, m, 't', { ...checkpoint, evidence: 'Source ' + i });
    finish(c, m, { ...done, usage: { inputTokens: 1, estimate: { usd: 0.1, upper: 0.1, date: '2026-12-29' } } });
  }
  assert.equal(limit(r, c.now), 'USD budget reached');
  assert.deepEqual(ready(r, c.now), []);
});
