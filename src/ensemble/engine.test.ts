import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { Ledger } from './store.js';
import { Ensemble } from './engine.js';
import { sample } from './fixture.js';
import { dispatch, finish, reserve, reserveReview } from './lifecycle.js';
import { dynamicToolSpecs } from '../codex.js';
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

test('one additional review runs in a fresh session with one tool. Rework reuses the primary context and replaces the old assessment', async (t) => {
  const db = new Ledger(':memory:');
  const p = sample();
  p.ensemble!.members[1].independentOf = 'one';
  const { run } = db.command(p, { id: 'begin', op: 'start', starters: ['one', 'two'], text: 'Goal' });
  const openings: string[] = [],
    toolsSeen: string[][] = [],
    prompts: string[] = [];
  const provider: Provider = {
    acquire,
    check: async () => 0,
    open: async (_p, r, m, tools) => {
      const name = m.flight?.review ? 'review' : m.name;
      openings.push(name + ':' + (m.session ?? '-'));
      const { specs } = await dynamicToolSpecs([tools]);
      const offered = specs[0].tools;
      if (!Array.isArray(offered)) throw Error('Missing tools');
      toolsSeen.push(offered.map((t) => t.name));
      const s = fake(async (text) => {
        prompts.push(text);
        if (m.flight?.review) {
          const draft = {
            summary: 'One conclusion',
            gaps: 'Gap',
            dissent: 'None',
            next: 'Next',
            verdict: 'supported',
            refs: r.members.map((m) => m.result!.n),
          };
          await tools.handle(
            { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'report', arguments: { draft } } },
            { requestId: 'report' },
          );
        } else await call(tools, 'submit', { text: 'Evidence from ' + m.name, evidence: 'Source 2' });
        return ok;
      });
      s.sessionId = () => name + '-private';
      return s;
    },
  };
  const engine = new Ensemble(db, provider, () => [p]);
  t.after(() => engine.stop());
  engine.tick();
  await setImmediate();
  engine.tick();
  await setImmediate();
  const r = db.active(p.slug)!;
  assert.deepEqual(openings, ['one:-', 'two:-', 'review:-']);
  assert.deepEqual(toolsSeen[2], ['report']);
  assert.ok(!toolsSeen[1].includes('board'));
  assert.equal(r.draft?.source, 'reviewer');
  assert.equal(r.turns, 3);
  assert.equal(r.members[1].session, 'two-private');
  assert.match(prompts[2], /Evidence from one/);
  assert.match(prompts[2], /Evidence from two/);
  assert.doesNotMatch(prompts[1], /Evidence from one/);
  assert.doesNotMatch(JSON.stringify(db.read(p, { op: 'read' })), /-private/);
  db.command(p, { run, id: 'back', op: 'return', version: r.version, seq: r.seq, text: 'Recheck source 2.' });
  engine.tick();
  await setImmediate();
  const next = db.active(p.slug)!;
  assert.deepEqual(openings, ['one:-', 'two:-', 'review:-', 'review:-']);
  assert.equal(next.turns, 5);
  assert.match(prompts[3], /Recheck source 2/);
  assert.match(prompts[4], /Recheck source 2/);
  assert.notEqual(next.draft!.n, r.draft!.n);
  assert.notEqual(next.draft!.basis, r.draft!.basis);
  assert.equal(next.members[1].result!.n, r.members[1].result!.n);
});

test('restart adopts the isolated review coordinates once and does not expose them or resend the task', async (t) => {
  const db = new Ledger(':memory:');
  const p = sample();
  const { run } = db.command(p, { id: 'begin', op: 'start', starters: ['one', 'two'], text: 'Goal' });
  const names = ['one', 'two'];
  for (const [i, name] of names.entries()) {
    db.update(run, (c) => {
      reserve(c, name, name);
      dispatch(c, c.run.members[i]);
    });
    db.tool(run, name, name, 'result', { op: 'submit', text: 'Proof', evidence: 'Line 5' });
    db.update(run, (c) => {
      finish(c, c.run.members[i], ok);
      c.run.members[i].session = 'primary-thread';
    });
  }
  db.update(run, (c) => {
    reserveReview(c, 'one', 'pending-report');
    const m = c.run.members[0];
    dispatch(c, m);
    m.flight!.attach = { sessionKey: 'special-key', cmdId: 'special-inflight' };
    m.flight!.session = 'special-session';
  });
  assert.doesNotMatch(JSON.stringify(db.read(p, { op: 'read' })), /special-|primary-thread|pending-report/);
  let seen = '',
    adoptions = 0,
    sends = 0;
  const provider: Provider = {
    acquire,
    check: async () => 0,
    open: async (_p, _r, m, _tools, adopt) => {
      seen = [m.session, m.attach?.cmdId, adopt].join('/');
      return fake(
        async () => {
          sends++;
          return ok;
        },
        async () => {
          adoptions++;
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
  engine.tick();
  assert.equal(seen, 'special-session/special-inflight/true');
  assert.equal(adoptions, 1);
  assert.equal(sends, 0);
  assert.equal(db.active(p.slug)!.members[0].session, 'primary-thread');
  assert.equal(db.read(p, { op: 'read' }).run!.controls.review, true);
});
test('a recovered turn keeps its original baseline and a journal failure cannot replay the work', async (t) => {
  const db = new Ledger(':memory:');
  const p = sample();
  const { run } = db.command(p, { op: 'start', id: '1', text: 'Read.', to: 'one' });
  db.update(run, (c) => {
    reserve(c, 'one', 'original');
    const who = c.run.members[0];
    dispatch(c, who);
    who.flight!.memoryBase = { 'private.md': 'original-hash' };
  });
  const calls: string[] = [];
  let before;
  const provider: Provider = {
    acquire,
    check: async () => 0,
    open: async (_p, _r, _m, route) => ({
      ...fake(
        async () => {
          calls.push('resent');
          return ok;
        },
        async () => {
          calls.push('adopt');
          await call(route, 'submit', { text: 'Finished', evidence: 'Observed' });
          return ok;
        },
      ),
      journal: {
        prepare: async () => {
          calls.push('seed');
          return {};
        },
        finish: async (_s, id, _success, base) => {
          before = base;
          calls.push(id);
          throw Error('private');
        },
      },
    }),
  };
  const engine = new Ensemble(db, provider, () => [p]);
  t.after(() => engine.stop());
  engine.tick();
  await setImmediate();
  engine.tick();
  await setImmediate();
  assert.deepEqual(calls, ['adopt', 'original']);
  assert.deepEqual(before, { 'private.md': 'original-hash' });
  const view = db.read(p, { op: 'read', run });
  assert.doesNotMatch(JSON.stringify(view), /private|original-hash/);
  assert.ok(view.events.some((e) => e.kind === 'brain'));
  assert.ok(view.run?.complete);
});
