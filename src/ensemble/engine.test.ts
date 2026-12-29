import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { Ledger } from './store.js';
import { Ensemble } from './engine.js';
import { sample } from './fixture.js';
import { dispatch, reserve } from './lifecycle.js';
import type { Provider } from './provider.js';
import type { AgentSession } from '../agent.js';
import type { HostServerRoute } from '../hosttools.js';

const ok = { status: 'ok', resultText: 'Final', started: true, isError: false } as const;
const acquire: Provider['acquire'] = (_, __, fn) => fn();
const call = (t: HostServerRoute, name: string, args: Record<string, string>) =>
  t.handle({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name, arguments: args } }, { requestId: name });
function fake(send: AgentSession['send'], adopt: AgentSession['adoptInflight'] = async () => ok): AgentSession {
  return {
    send,
    adoptInflight: adopt,
    close: async () => {},
    sessionId: () => 'native',
    isDead: () => false,
    attachInfo: () => ({ sessionKey: 'key', cmdId: '1' }),
  } as unknown as AgentSession;
}
test('real scheduler binds identities to tools and retains a native session across human replies', async (t) => {
  const p = sample();
  const db = new Ledger(':memory:');
  const { run } = db.command(p, { op: 'start', id: '1', text: 'Question' });
  const opens: string[] = [];
  let received = '';
  const provider: Provider = {
    acquire,
    check: async () => 0,
    open: async (_p, _r, m, tools) => {
      opens.push(m.agent);
      let initial = true;
      return fake(async (text, step) => {
        step?.('a sensitive command fragment');
        if (initial && m.name === 'one') {
          initial = false;
          await call(tools, 'ask', { text: 'Which?', actor: 'human' });
        } else {
          if (m.name === 'one') received = text;
          await call(tools, 'submit', { text: 'Completed', evidence: 'Observed' });
        }
        return ok;
      });
    },
  };
  const engine = new Ensemble(db, provider, () => [p]);
  t.after(() => engine.stop());
  engine.tick();
  engine.tick();
  await setImmediate();
  const [q] = db.active(p.slug)!.tickets;
  assert.equal(q.asker, 'one');
  db.command(p, { op: 'answer', id: '2', run, version: 1, ref: q.id, text: 'The first.' });
  engine.tick();
  await setImmediate();
  assert.match(received, /The first/);
  const out = db.read(p, { op: 'read', run });
  assert.equal(out.run!.complete, true);
  assert.doesNotMatch(JSON.stringify(out), /sensitive command|native/);
  assert.deepEqual(opens, ['claude', 'codex']);
});
test('recovery adopts the exact turn once and quarantines a check with no receipt', async (t) => {
  const db = new Ledger(':memory:');
  const p = sample();
  const { run } = db.command(p, { op: 'start', id: '1', text: 'Read.', to: 'one' });
  db.update(run, (c) => {
    reserve(c, 'one', 'expected');
    dispatch(c, c.run.members[0]);
    c.run.tickets.push({ id: 42, asker: 'human', kind: 'check', state: 'running', text: 'test', check: 'browser' });
  });
  const calls: string[] = [];
  const provider: Provider = {
    acquire,
    check: async () => {
      calls.push('duplicate check');
      return 0;
    },
    open: async (_p, _r, _m, tools, adopt) => {
      calls.push(adopt ? 'adopt' : 'new');
      return fake(
        async () => {
          calls.push('sent');
          return ok;
        },
        async (_, __, ___, uuid) => {
          calls.push(uuid!);
          await call(tools, 'submit', { text: 'Done', evidence: 'test' });
          return ok;
        },
      );
    },
  };
  const engine = new Ensemble(db, provider, () => [p]);
  t.after(() => engine.stop());
  engine.tick();
  engine.tick();
  await setImmediate();
  assert.deepEqual(calls, ['adopt', 'expected']);
  assert.equal(db.active(p.slug)!.tickets[0].state, 'uncertain');
  assert.equal(db.active(p.slug)!.members[0].state, 'done');
});
test('a late approval cannot execute after pausing, a running check drains on stop', async (t) => {
  const db = new Ledger(':memory:');
  const p = sample();
  const { run } = db.command(p, { op: 'start', id: '1', text: 'Check.', to: 'one' });
  db.update(run, (c) => (c.run.members[0].state = 'waiting'));
  db.command(p, { op: 'check', id: '2', check: 'browser', text: 'test', run, version: 1 });
  const ref = db.active(p.slug)!.tickets[0].id;
  db.command(p, { op: 'approve', seq: db.active(p.slug)!.seq, id: '3', ref, run, version: 1 });
  let release!: () => void;
  let finish!: (code: number) => void;
  let invoked = 0;
  const provider: Provider = {
    open: async () => {
      throw Error('unreachable');
    },
    acquire: async (_, __, fn) => {
      await new Promise<void>((r) => {
        release = r;
      });
      return fn();
    },
    check: async (_p, _name, admit) => {
      if (!admit()) return;
      invoked++;
      return new Promise<number>((r) => {
        finish = r;
      });
    },
  };
  const engine = new Ensemble(db, provider, () => [p]);
  t.after(() => engine.stop());
  engine.tick();
  db.command(p, { op: 'pause', id: '4', run, version: 1 });
  release();
  await setImmediate();
  assert.equal(invoked, 0);
  db.command(p, { op: 'resume', seq: db.active(p.slug)!.seq, id: '5', run, version: 1 });
  db.command(p, { op: 'approve', seq: db.active(p.slug)!.seq, id: '6', ref, run, version: 1 });
  engine.tick();
  release();
  await setImmediate();
  assert.equal(invoked, 1);
  db.command(p, { op: 'stop', id: '7', run, version: 1 });
  engine.tick();
  finish(0);
  await setImmediate();
  assert.equal(db.active(p.slug)!.tickets.length, 0);
  assert.equal(db.active(p.slug)!.status, 'stopped');
});
test('no contact with a provider after the input revision changes', async (t) => {
  const db = new Ledger(':memory:');
  const p = sample();
  db.command(p, { op: 'start', id: '1', text: 'Check.' });
  p.ensemble!.revision = 'b'.repeat(40);
  let ran = false;
  const engine = new Ensemble(
    db,
    {
      acquire,
      check: async () => 0,
      open: async () => {
        ran = true;
        throw Error();
      },
    },
    () => [p],
  );
  t.after(() => engine.stop());
  engine.tick();
  await setImmediate();
  assert.ok(!ran);
  assert.ok(db.read(p, { op: 'read' }).run!.changed);
});
