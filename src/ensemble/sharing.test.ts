import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sample } from './fixture.js';
import { checkProfile } from './profile.js';
import { Ledger } from './store.js';
import { dispatch, finish, reserve, admitCheck, checked } from './lifecycle.js';
import { begin, type Run } from './model.js';
import { prompt } from './tools.js';
import { publicBoard } from './commands.js';
import { charge, emptySpend, historicalSpend } from './spend.js';
import type { UsageRecord } from '../metering.js';

const done = {
  status: 'ok',
  resultText: '',
  isError: false,
  started: true,
  usage: { inputTokens: 10, outputTokens: 20, costUsd: 0.1 },
} as const;

test('memory crosses runs, machines and providers via the ledger only, scoped to owner and project, revocation leaves audit', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ensemble-notes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'test.sqlite');
  const db = new Ledger(path);
  const p = sample();
  const { run } = db.command(p, { op: 'start', id: 'start', text: 'Task', starters: ['one'] });
  db.update(run, (c) => {
    reserve(c, 'one', 't');
    dispatch(c, c.run.members[0]);
  });
  assert.throws(() => db.tool(run, 'one', 't', 'no', { op: 'remember', text: 'Agent demand' }));
  db.tool(run, 'one', 't', 'yes', { op: 'submit', text: 'We tested it', evidence: 'Line 6' });
  db.update(run, (c) => finish(c, c.run.members[0], done));
  const accept = {
    op: 'accept',
    run,
    id: 'accept',
    version: 1,
    seq: db.active(p.slug)!.seq,
    text: 'Private choice',
    remember: true,
    note: 'Shared observation',
  };
  assert.throws(() => db.command(p, { ...accept, note: ' ' }));
  assert.equal(db.active(p.slug)!.status, 'active');
  db.command(p, accept);
  db.command(p, accept);
  db.close();
  const next = new Ledger(path);
  t.after(() => next.close());
  const notes = next.read(p, { op: 'read' }).notes;
  assert.equal(notes.length, 1);
  assert.equal(notes[0].run, run);
  assert.equal(notes[0].revision, p.ensemble!.revision);
  assert.equal(next.mail(run, [notes[0].n])[0].kind, 'remember');
  const other = { ...p, ensemble: { ...p.ensemble!, operator: 'elsewhere' } };
  assert.deepEqual(next.read(other, { op: 'read' }).notes, []);
  assert.deepEqual(next.read({ ...p, slug: 'elsewhere' }, { op: 'read' }).notes, []);
  p.ensemble!.members.push({ ...p.ensemble!.members[1], name: 'blind', independentOf: 'one' });
  const run2 = next.command(p, { op: 'start', id: 'new', text: 'Verify', starters: ['one', 'two', 'blind'] }).run;
  const r = next.active(p.slug)!;
  for (const m of r.members) {
    const text = prompt(r, m, [], next.notes(r));
    assert.equal(text.includes('Shared observation'), !m.independentOf);
    assert.equal(JSON.stringify(publicBoard(r, m, next.notes(r))).includes('Shared observation'), !m.independentOf);
    assert.ok(!text.includes('Private choice'));
  }
  const forget = { op: 'forget', version: 1, id: 'forget', run: run2, seq: r.seq, ref: notes[0].id };
  assert.throws(() => next.command(other, forget));
  assert.throws(() => next.command(p, { ...forget, run }));
  next.command(p, forget);
  assert.deepEqual(next.notes(r), []);
  assert.equal(next.mail(run, [notes[0].n])[0].text, 'Shared observation');
});

test('project memory is bounded, revocable before another start and cannot turn an old read into a write', (t) => {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  const p = sample();
  const { run } = db.command(p, { op: 'start', id: 'start', text: 'Task', starters: ['one'] });
  const add = (i: number) =>
    db.command(p, { run, id: 'pin' + i, op: 'remember', seq: db.active(p.slug)!.seq, version: 1, text: 'Decision ' + i });
  for (let i = 0; i < 12; i++) add(i);
  assert.throws(() => add(12));
  assert.equal(db.read(p, { op: 'read' }).notes.length, 12);
  db.command(p, { run, op: 'close', id: 'close', seq: db.active(p.slug)!.seq, version: 1, text: 'Stop' });
  const before = db.read(p, { op: 'read' });
  db.command(p, { run, op: 'forget', id: 'remove', seq: before.run!.seq, version: 1, ref: before.notes[0].id });
  const after = db.read(p, { op: 'read' });
  assert.equal(after.notes.length, 11);
  assert.deepEqual(after.events, before.events);
});

test('a configured local script may be preauthorised once by the operator on exactly one revision', (t) => {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  const p = sample(),
    x = p.ensemble!;
  x.localChecks = ['bad'];
  assert.throws(() => checkProfile(p));
  x.localChecks = ['browser'];
  x.checks.push('external');
  checkProfile(p);
  const request = { op: 'start', id: 'start', text: 'Observe', starters: ['one'], permits: ['browser'], revision: x.revision };
  for (const patch of [{ permits: ['external'] }, { permits: ['browser', 'browser'] }, { revision: 'f'.repeat(40) }, { starters: undefined }])
    assert.throws(() => db.command(p, { ...request, ...patch }));
  const { run } = db.command(p, request);
  const ask = (id: string) => {
    db.update(run, (c) => {
      reserve(c, 'one', id);
      dispatch(c, c.run.members[0]);
    });
    db.tool(run, 'one', id, 'check', { op: 'check', check: 'browser', text: 'Observe' });
    db.update(run, (c) => finish(c, c.run.members[0], done));
    return db.active(p.slug)!.tickets[0];
  };
  const t1 = ask('first');
  assert.equal(t1.state, 'approved');
  assert.deepEqual(db.active(p.slug)!.permits, []);
  db.update(run, (c) => {
    assert.equal(admitCheck(c, t1.id), true);
    checked(c, t1.id, 0);
  });
  assert.equal(ask('second').state, 'open');
  assert.equal(db.active(p.slug)!.proofs![0].text, 'browser · passed');
});

test('a pause, explicit withdrawal, extension or stop cancels unused local permission', (t) => {
  for (const op of ['pause', 'withdraw', 'extend', 'stop']) {
    const db = new Ledger(':memory:');
    t.after(() => db.close());
    const p = sample(),
      x = p.ensemble!;
    x.localChecks = ['browser'];
    const { run } = db.command(p, {
      op: 'start',
      id: 'start',
      text: 'Observe',
      starters: ['one'],
      permits: x.localChecks,
      revision: x.revision,
    });
    db.update(run, (c) => {
      reserve(c, 'one', 't');
      dispatch(c, c.run.members[0]);
    });
    db.tool(run, 'one', 't', 'check', { op: 'check', check: 'browser', text: 'Observe' });
    const r = db.active(p.slug)!;
    const id = r.tickets[0].id;
    assert.equal(r.tickets[0].state, 'approved');
    db.command(p, { run, op, id: 'withdraw', seq: r.seq, minutes: 20, version: 1 });
    assert.equal(db.active(p.slug)!.tickets[0].state, 'open');
    assert.throws(() => db.update(run, (c) => admitCheck(c, id)));
    assert.deepEqual(db.active(p.slug)!.permits, []);
  }
});

test('two distinct permitted local checks serialize. Lost acknowledgement cancels remaining authorisations', (t) => {
  for (const lost of [false, true]) {
    const db = new Ledger(':memory:');
    t.after(() => db.close());
    const p = sample(),
      x = p.ensemble!;
    x.checks.push('test');
    x.localChecks = ['browser', 'test'];
    const { run } = db.command(p, {
      op: 'start',
      id: 'start',
      text: 'Check',
      starters: ['one', 'two'],
      permits: x.localChecks,
      revision: x.revision,
    });
    for (const [name, check] of [
      ['one', 'test'],
      ['two', 'browser'],
    ]) {
      db.update(run, (c) => {
        reserve(c, name, name);
        dispatch(c, c.run.members.find((m) => m.name === name)!);
      });
      db.tool(run, name, name, 'check', { op: 'check', check, text: 'Observe' });
    }
    const [a, b] = db.active(p.slug)!.tickets;
    assert.equal(a.state, 'approved');
    assert.equal(b.state, 'open');
    db.update(run, (c) => {
      admitCheck(c, a.id);
      checked(c, a.id, lost ? undefined : 0);
    });
    const r = db.active(p.slug)!;
    assert.equal(r.tickets.find((t) => t.id === b.id)!.state, lost ? 'open' : 'approved');
    assert.deepEqual(r.permits, []);
  }
});

test('historical projection requires exact scope, token totals and unique turn identities, with an explicit assumption', () => {
  const r: Run = begin(sample(), 'r', 'test', 1).run;
  r.turns = 2;
  r.tokens = 22;
  r.cost = 0.25;
  r.priced = 1;
  for (const m of r.members) {
    m.turns = 1;
    m.tokens = 11;
  }
  const entries: UsageRecord[] = r.members.map((m) => ({
    at: '2026-12-29',
    slug: r.slug,
    turnId: m.name,
    key: 'ensemble:r:' + m.name,
    kind: 'background',
    status: 'ok',
    elapsedMs: 1,
    usage: { inputTokens: 6, outputTokens: 4, cacheReadTokens: 1, ...(m.agent === 'claude' ? { costUsd: 0.25 } : {}) },
  }));
  const unknown = historicalSpend(r, entries);
  assert.equal(unknown.missing, 1);
  const assumed = 'gpt-6.3-astra';
  const projected = historicalSpend(r, entries, assumed);
  assert.equal(projected.assumed, assumed);
  assert.equal(projected.missing, 0);
  assert.equal(projected.reported, 0.25);
  assert.equal(projected.estimate, (6 * 8 + 0.4 + 4 * 40) / 1e6);
  for (const patch of [
    { slug: 'other' },
    { turnId: 'one' },
    { key: 'ensemble:r:two-suffix' },
    { usage: { inputTokens: 10 } },
    { turnId: undefined },
  ]) {
    const missing = historicalSpend(r, [entries[0], { ...entries[1], ...patch }], assumed);
    assert.equal(missing.missing, 1);
    assert.equal(missing.estimate, 0);
  }
  assert.equal(historicalSpend(r, [...entries, entries[1]], assumed).missing, 1);
});

test('reported dollars override any attached estimate and malformed prices are never free', () => {
  const s = emptySpend();
  charge(s, { costUsd: 0.1, estimate: { usd: 1, upper: 2, date: '2026-12-29' } });
  charge(s, { estimate: { usd: 1, upper: 0, date: '2026-12-29' } });
  charge(s, { costUsd: -1 });
  assert.equal(s.reported, 0.1);
  assert.equal(s.quoted, 0);
  assert.equal(s.missing, 2);
});
test('declining a queued script also revokes the advance grant before another member can request it', (t) => {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  const p = sample(),
    x = p.ensemble!;
  x.checks.push('lint');
  x.localChecks = ['browser', 'lint'];
  const { run } = db.command(p, {
    op: 'start-team',
    id: 'start',
    text: 'Exercise queue',
    starters: ['one', 'two'],
    revision: x.revision,
    permits: x.localChecks,
  });
  for (const [i, name] of ['one', 'two'].entries()) {
    db.update(run, (c) => {
      reserve(c, name, name);
      dispatch(c, c.run.members[i]);
    });
    db.tool(run, name, name, 'check', { op: 'check', check: x.checks[i], text: 'Observe' });
    db.update(run, (c) => finish(c, c.run.members[i], done));
  }
  const [a, b] = db.active(p.slug)!.tickets;
  assert.equal(b.state, 'open');
  db.command(p, { id: 'deny', op: 'deny', run, version: 1, ref: b.id, text: 'Do not run.' });
  db.update(run, (c) => {
    admitCheck(c, a.id);
    checked(c, a.id, 0);
    reserve(c, 'two', 'retry');
    dispatch(c, c.run.members[1]);
  });
  db.tool(run, 'two', 'retry', 'check', { op: 'check', check: 'lint', text: 'Try?' });
  const r = db.active(p.slug)!;
  assert.equal(r.tickets[0].state, 'open');
  assert.deepEqual(r.permits, []);
});

test('team start requires a compatible holder, starting set and matching input revision', (t) => {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  const p = sample();
  const view = db.read(p, { op: 'read' });
  assert.equal(view.protocol, 2);
  const a = { id: 'start', op: 'start-team', text: 'Goal', starters: ['two'], revision: view.profile.revision, budgetUsd: 1 };
  assert.throws(() => db.command(p, { ...a, starters: undefined }));
  assert.throws(() => db.command(p, { ...a, revision: 'b'.repeat(40) }));
  db.command(p, a);
  const r = db.active(p.slug)!;
  assert.equal(r.members.length, 1);
  assert.equal(r.members[0].name, 'two');
  assert.equal(r.budgetUsd, 1);
});
