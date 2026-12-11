// The chat's changes (OpenSpec `chat-write-path`), the parts that need no node: the four verbs, the agent's call read
// as a change (D9, D18), another node's ask as that node takes it (D10, D19), and where a session's conversation
// shows a card. The router's, the buttons' and the host router's tests (commands.test.ts, interactions.test.ts,
// src/hostrouter.test.ts) run the rest over a real node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigAsk, RemoteChanges } from '../../changeconfig.js';
import { Store } from '../../state.js';
import type { ChatDriver, ConvTarget } from '../driver.js';
import type { DriverRef } from '../surfaces.js';
import type { MessageView } from '../views.js';
import { agentChange, askThere, isChangeVerb, sessionCardPoster } from './changecommands.js';

test('the four verbs are `plug`, `unplug`, `undo` and `add`; nothing else is a change', () => {
  assert.deepEqual(['plug', 'unplug', 'undo', 'add', 'allow', 'rules', '', undefined].map(isChangeVerb), [true, true, true, true, false, false, false, false]);
});

test('agentChange — the call\'s words as a change: one edit, the project it names (none: the session\'s own), an add naming its own node', () => {
  assert.deepEqual(agentChange({ plug: 'notes' }), { edit: { plug: 'notes' } });
  assert.deepEqual(agentChange({ project: 'harborsite', unplug: 'server/orders' }), { edit: { unplug: 'server/orders' }, project: { kind: 'project', name: 'harborsite' } });
  assert.deepEqual(agentChange({ project: 'vm/clientsite', undo: true }), { edit: { undo: true }, project: { kind: 'project', name: 'clientsite', node: 'vm' } });
  assert.deepEqual(agentChange({ define: { name: 'tracker', url: 'https://tracker.example/mcp' } }), { edit: { define: { name: 'tracker', url: 'https://tracker.example/mcp' } } });
  assert.deepEqual(agentChange({ add: { node: 'vm', slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: ['server/monitoring'] } }), {
    edit: { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: ['server/monitoring'] } },
    project: { kind: 'project', name: 'clientsite', node: 'vm' },
  });
  // What the agent gives is taken as given: a slug's or a repository's form is `fits`' to judge.
  assert.deepEqual(agentChange({ add: { slug: 'Client Site', repos: 'x' } }), { edit: { add: { slug: 'Client Site', repos: 'x' as unknown as string[] } }, project: { kind: 'project', name: 'Client Site' } });
});

test('agentChange — a call that is no change is answered with what is wrong', () => {
  const wrong = (args: Record<string, unknown>): string => {
    const c = agentChange(args);
    assert.ok('error' in c, JSON.stringify(args));
    return c.error;
  };
  assert.match(wrong({}), /^propose_change takes exactly one of `plug`, `unplug`, `undo`, `define` and `add`$/);
  assert.match(wrong({ plug: 'notes', undo: true }), /exactly one of/);
  assert.match(wrong({ plug: 'bad name' }), /^`plug` is a tool as a project's `tools` write it/);
  assert.match(wrong({ unplug: 'a/b/c' }), /^`unplug` is a tool/);
  assert.match(wrong({ plug: 42 }), /^`plug` is a tool/);
  assert.match(wrong({ undo: 'yes' }), /^`undo` is `true`/);
  assert.match(wrong({ define: 'tracker' }), /^`define` is a new tool's definition/);
  assert.match(wrong({ project: 'client site', plug: 'notes' }), /^`project` names a project/);
  assert.match(wrong({ project: 7, plug: 'notes' }), /^`project` names a project/);
  assert.match(wrong({ project: 'shop', add: { slug: 'clientsite', repos: ['bluefin/clientsite'] } }), /^an add names its project in `add`/);
  assert.match(wrong({ add: ['clientsite'] }), /^`add` is the project to add/);
  assert.match(wrong({ add: { node: 3, slug: 'clientsite', repos: [] } }), /^`add\.node` names a member node/);
});

test('askThere — each ask as the deciding node takes it, its own things naming no node, until one is refused; without the seam nothing is asked', async () => {
  const ask = (id: string, edit: ConfigAsk['edit'], on: ConfigAsk['on']): ConfigAsk => ({ id, from: 'server', person: 'slack:U0OWEN', on, edit });
  const sent: [string, ConfigAsk][] = [];
  const answers = [{ ok: true as const, answer: 'one' }, { ok: false as const, why: 'not allowed' }];
  const remote: RemoteChanges = { change: async (node, a) => (sent.push([node, a]), answers.shift() ?? { ok: true, answer: 'never' }) };
  const asks = [ask('a1', { plug: 'server/orders' }, { kind: 'project', name: 'clientsite', node: 'vm' }), ask('a2', { unplug: 'notes' }, { kind: 'project', name: 'clientsite', node: 'vm' }), ask('a3', { undo: true }, { kind: 'project', name: 'clientsite', node: 'vm' })];
  assert.deepEqual(await askThere(remote, 'vm', asks), { ok: false, why: 'not allowed' });
  assert.deepEqual(sent.map(([n, a]) => [n, a.id, a.on]), [['vm', 'a1', { kind: 'project', name: 'clientsite' }], ['vm', 'a2', { kind: 'project', name: 'clientsite' }]]);
  assert.deepEqual(await askThere(undefined, 'vm', asks), { ok: false, why: 'not reachable yet: nothing was asked of `vm`' });
  assert.deepEqual(await askThere({ change: async () => ({ ok: true, answer: 'Done: added `clientsite` to `vm`.' }) }, 'vm', [ask('a4', { add: { slug: 'clientsite', repos: ['bluefin/clientsite'] } }, { kind: 'node', name: '', node: 'vm' })]), { ok: true, text: 'Done: added `clientsite` to `vm`.' });
  // The seam throwing (the transport, a bug) is no answer, said as such: the asker is never left with none.
  const broken: RemoteChanges = { change: async () => { throw new Error('boom'); } };
  assert.deepEqual(await askThere(broken, 'vm', asks.slice(0, 1)), { ok: false, why: 'no answer from `vm`: nothing was changed there that this node knows of' });
});

test('sessionCardPoster — the running turn\'s channel and thread on the key\'s own surface, a direct message\'s channel, marked where the conversation holds another domain\'s data; nowhere else', async () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'aven-cards-')), 'state.json'));
  const posted: [DriverRef, ConvTarget, MessageView][] = [];
  const driverFor = (ref: DriverRef): ChatDriver => ({ post: async (to: ConvTarget, view: MessageView) => (posted.push([ref, to, view]), { conv: to.conv, id: 'm1' }) }) as unknown as ChatDriver;
  const post = sessionCardPoster(store, driverFor);
  const view: MessageView = { kind: 'text', text: 'card' };
  const inflight = { channel: 'C0CALDORA', statusTs: '1733832000.0002', msgThreadTs: '1733832000.0001', startedAt: '2026-12-10T14:00:00.000Z' };
  store.setChat({ threadTs: 'web:thread:1733832000.0001', slug: 'caldora', updatedAt: '', inflight });
  assert.deepEqual(await post('web:thread:1733832000.0001', view), { conv: 'C0CALDORA', id: 'm1', thread: '1733832000.0001' });
  assert.deepEqual(posted.at(-1)!.slice(0, 2), [{ surface: 'web' }, { conv: 'C0CALDORA', thread: '1733832000.0001' }]);
  store.setMarks('dm:D0OWEN:caldora', { 'harbor.example': ['home'] });
  assert.deepEqual(await post('dm:D0OWEN:caldora', view), { conv: 'D0OWEN', id: 'm1' });
  assert.deepEqual(posted.at(-1)!.slice(0, 2), [{}, { conv: 'D0OWEN', marked: true }]);
  assert.equal(await post('cron:r1:caldora', view), undefined);
  assert.equal(posted.length, 2);
});
