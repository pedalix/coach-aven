import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sample } from './fixture.js';
import { Ledger } from './store.js';
import { dispatch, reserve } from './lifecycle.js';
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
