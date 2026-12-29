import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sample } from './fixture.js';
import { Ledger } from './store.js';
import { dispatch, finish, reserve } from './lifecycle.js';
import { emit } from './model.js';

test('atomic event, effect and receipt survive process replacement, crossed projects and a stale tab', (t) => {
  const d = mkdtempSync(join(tmpdir(), 'ledger-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const db = join(d, 'test.sqlite');
  const p = sample();
  const cmd = { op: 'start', id: 'same', text: 'Test' };
  const old = new Ledger(db);
  const { run } = old.command(p, cmd);
  old.update(run, (c) => {
    reserve(c, 'one', 't');
    dispatch(c, c.run.members[0]);
    c.run.members[0].session = 'thread-private';
    c.run.members[0].flight!.memoryBase = { 'private.md': 'hash-private' };
    c.run.members[0].attach = { sessionKey: 'private', cmdId: 'private' };
  });
  const a = { op: 'post', to: 'two', text: 'Evidence' };
  const out = old.tool(run, 'one', 't', 'msg', a);
  old.close();
  const store = new Ledger(db);
  t.after(() => store.close());
  assert.equal(store.command(p, cmd).run, run);
  assert.throws(() => store.command(p, { ...cmd, text: 'Other' }), /identity/);
  assert.throws(() => store.command(p, { ...cmd, id: 'dup' }), /already/);
  assert.equal(store.tool(run, 'one', 't', 'msg', a), out);
  assert.equal(store.active(p.slug)!.members[1].inbox.length, 1);
  assert.throws(() => store.command(p, { run, id: 'x', op: 'pause', version: 0 }));
  assert.throws(() => store.read({ ...p, slug: 'other' }, { op: 'read', run }));
  assert.throws(() => store.read({ ...p, ensemble: { ...p.ensemble!, operator: 'other' } }, { op: 'read', run }));
  const before = store.read(p, { op: 'read', run });
  assert.doesNotMatch(JSON.stringify(before), /private/);
  assert.throws(() =>
    store.update(run, (c) => {
      emit(c, 'one', 'post', 'uncommitted');
      throw Error('crash');
    }),
  );
  assert.equal(store.active(p.slug)!.seq, before.run!.seq);
  assert.equal(store.read(p, { op: 'read', run, after: before.run!.seq }).events.length, 0);
});
test('retained, bounded history with current version controls, clean text and solo mode', (t) => {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  const p = sample();
  const { run } = db.command(p, { id: 'r', op: 'start', to: 'one', text: 'Testing' });
  assert.equal(db.active(p.slug)!.limits.members, 1);
  db.update(run, (c) => {
    for (let i = 0; i < 150; i++) emit(c, 'system', 'test', 'item ' + i);
  });
  const first = db.read(p, { op: 'read', run });
  assert.ok(first.more);
  const page = db.read(p, { op: 'read', run, after: first.events.at(-1)!.n });
  assert.equal(page.events.at(-1)!.n, first.run!.seq);
  assert.equal(page.more, false);
  db.command(p, { run, version: 1, id: 'msg', op: 'post', text: 'postgresql://test:password@example.test/db' });
  assert.doesNotMatch(JSON.stringify(db.read(p, { op: 'read', run, after: first.run!.seq })), /password/);
  db.command(p, { run, version: 1, id: 'pause', op: 'pause' });
  db.command(p, { run, version: 1, id: 'revise', op: 'revise', seq: db.active(p.slug)!.seq, text: 'Revision' });
  assert.throws(() => db.command(p, { run, version: 1, id: 'not-now', op: 'post', text: 'late' }));
  db.command(p, { run, version: 2, id: 'close', op: 'close', seq: db.active(p.slug)!.seq, text: 'Partial' });
  assert.equal(db.active(p.slug), undefined);
  assert.equal(db.read(p, { op: 'read' }).run!.status, 'closed');
});

function readyReport(db: Ledger) {
  const p = sample();
  const { run } = db.command(p, { op: 'start', id: 'start', text: 'Test', to: 'one' });
  db.update(run, (c) => {
    reserve(c, 'one', 't');
    dispatch(c, c.run.members[0]);
  });
  db.tool(run, 'one', 't', 'in', { op: 'submit', text: 'Proof', evidence: 'Observed.' });
  db.update(run, (c) =>
    finish(c, c.run.members[0], {
      status: 'ok',
      resultText: '',
      isError: false,
      started: true,
      usage: { inputTokens: 10, outputTokens: 20 },
    }),
  );
  const board = db.read(p, { op: 'read', run }).run!;
  assert.ok(board.controls.accept);
  return { p, scope: { run, seq: board.seq, version: board.version }, board };
}

test('archive and start runs once, requires the current sealed report, rolls back on any admission failure', (t) => {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  const { p, scope, board } = readyReport(db);
  const x = p.ensemble!;
  const next = {
    op: 'start-next',
    id: 'next',
    text: 'Next goal',
    revision: x.revision,
    setup: db.read(p, { op: 'read' }).profile.setup,
    starters: ['two'],
    ...scope,
  };
  for (const bad of [
    { seq: scope.seq - 1 },
    { seq: undefined },
    { setup: undefined },
    { version: 0 },
    { run: 'other' },
    { starters: ['no'] },
    { text: '' },
    { revision: 'bad' },
    { permits: ['browser'] },
  ]) {
    assert.throws(() => db.command(p, { ...next, ...bad }));
    assert.equal(db.active(p.slug)?.seq, scope.seq);
  }
  assert.throws(() => db.command({ ...p, ensemble: { ...x, operator: 'other' } }, next));
  assert.throws(() => db.command(p, { ...next, op: 'start-team' }));
  x.checks = [];
  assert.throws(() => db.command(p, next));
  assert.equal(db.active(p.slug)?.id, scope.run);
  next.setup = db.read(p, { op: 'read' }).profile.setup;
  const result = db.command(p, next);
  assert.notEqual(result.run, scope.run);
  assert.deepEqual(db.command(p, next), result);
  assert.throws(() => db.command(p, { ...next, id: 'another' }));
  const current = db.read(p, { op: 'read' });
  assert.equal(current.run?.id, result.run);
  assert.deepEqual(current.run?.checks, []);
  assert.equal(current.run?.members[0].name, 'two');
  assert.equal(current.history.length, 2);
  assert.equal(current.notes.length, 0);
  const archived = db.read(p, { op: 'read', run: scope.run });
  assert.equal(archived.run?.status, 'closed');
  assert.deepEqual(archived.run?.decision, board.decision);
  assert.equal(archived.events.at(-1)?.kind, 'close');
  assert.match(archived.events.at(-1)!.text, /without a verdict/);
  assert.throws(() => db.command(p, { ...next, id: 'busy', run: result.run, seq: current.run!.seq }));
  assert.equal(db.active(p.slug)?.id, result.run);
});

test('a settled decision survives retiring a check, never reopens work or saves an old decision as a new note', (t) => {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  const { p, scope } = readyReport(db);
  p.ensemble!.checks = [];
  const current = db.read(p, { op: 'read' }).run!;
  assert.ok(current.changed && current.controls.accept && !current.controls.return && !current.controls.work);
  const accept = { ...scope, id: 'finish', op: 'accept', text: 'Reviewed.' };
  for (const bad of [{ op: 'return' }, { op: 'post' }, { remember: true }, { seq: scope.seq - 1 }])
    assert.throws(() => db.command(p, { ...accept, ...bad }));
  db.command(p, accept);
  assert.equal(db.active(p.slug), undefined);
  assert.equal(db.read(p, { op: 'read' }).run!.status, 'accepted');
  assert.throws(() =>
    db.command(p, {
      ...scope,
      id: 'next',
      op: 'start-next',
      text: 'Other',
      revision: p.ensemble!.revision,
      setup: db.read(p, { op: 'read' }).profile.setup,
      starters: ['one'],
    }),
  );
});

test('revoking an old pin before starting a new assignment invalidates the previously seen review', (t) => {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  const { p, scope } = readyReport(db);
  db.command(p, { ...scope, op: 'remember', text: 'Earlier project decision.', id: 'pin' });
  p.ensemble!.localChecks = ['browser'];
  const view = db.read(p, { op: 'read' });
  const next = {
    ...scope,
    seq: view.run!.seq,
    op: 'start-next',
    id: 'next',
    text: 'Next',
    revision: view.profile.revision,
    setup: view.profile.setup,
    starters: ['one'],
  };
  db.command(p, { ...scope, seq: next.seq, op: 'forget', id: 'remove', ref: view.notes[0].id });
  assert.throws(() => db.command(p, next), /review changed/);
  const updated = db.read(p, { op: 'read' });
  assert.ok(updated.run!.controls.accept);
  assert.equal(updated.notes.length, 0);
  db.command(p, { ...next, seq: updated.run!.seq });
  assert.equal(db.read(p, { op: 'read' }).notes.length, 0);
});
