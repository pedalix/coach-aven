// What other nodes open, asked when a page opens (OpenSpec node-chat, specs/web-chat-driver), and what the navigation
// lists of it. `laptop` asks; `server` and `vm` are in Bluefin, Harbor has nobody else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NodeAnswer } from '../../messaging/service.js';
import { farRooms, type FarNav } from './far.js';
import { ASK_AGAIN_MS, createOpened } from './opened.js';

const card = (name: string, description = ''): NodeAnswer['cards'][number] => ({ name, description, domain: name.split('/')[0]! }) as never;
function world() {
  let t = 1_000_000;
  const asked: string[] = [];
  const w = {
    orgs: [{ name: 'bluefin', id: 'id-b', nodes: ['server', 'vm'] }, { name: 'harbor', id: 'id-h', nodes: [] as string[] }],
    online: ['server', 'vm'],
    answers: { server: { cards: [card('server/shop', 'The web shop')], tools: [] }, vm: { cards: [], tools: [] } } as Record<string, NodeAnswer | undefined | 'never'>,
    asked,
    later: (ms: number) => void (t += ms),
    deps: {
      orgs: () => w.orgs, online: () => w.online, now: () => t,
      question: async (node: string, org: string): Promise<NodeAnswer | undefined> => {
        asked.push(`${org} ${node}`);
        const a = w.answers[node];
        return a === 'never' ? new Promise(() => {}) : a;
      },
    },
  };
  return w;
}

test('Each online member node is asked when a page opens, again only after a minute, and never while it is being asked', async () => {
  const w = world();
  w.online = ['server'];
  const o = createOpened(w.deps);
  await o.refresh();
  await o.refresh();
  assert.deepEqual(w.asked, ['bluefin server']);
  assert.deepEqual(o.in('bluefin'), [{ node: 'server', online: true, projects: [{ slug: 'shop', description: 'The web shop' }] }, { node: 'vm', online: false }]);
  w.later(ASK_AGAIN_MS);
  w.answers.server = { cards: [card('server/shop'), card('server/clientsite')], tools: [] };
  await o.refresh();
  assert.deepEqual(o.in('bluefin')[0]!.projects!.map((p) => p.slug), ['clientsite', 'shop'], 'A rule written a moment ago');
  w.later(ASK_AGAIN_MS);
  w.answers.server = undefined;
  await o.refresh();
  assert.equal(o.in('bluefin')[0]!.projects!.length, 2, 'no answer: what it said before');
});

test('A node that does not answer holds a page no longer than the wait, and the others are listed', async () => {
  const w = world();
  w.answers.vm = 'never';
  const o = createOpened(w.deps);
  const at = Date.now();
  await o.refresh(50);
  assert.ok(Date.now() - at < 1000);
  assert.deepEqual(o.in('bluefin').map((m) => !!m.projects), [true, false]);
  w.later(ASK_AGAIN_MS);
  await o.refresh(1);
  assert.equal(w.asked.filter((x) => x.endsWith('vm')).length, 1);
});

test('The navigation: opened, offline, no longer opened, and why there is nothing', async () => {
  const w = world();
  const far = farRooms({ ...w.deps, node: 'laptop', dir: mkdtempSync(join(tmpdir(), 'aven-far-')), send: async () => ({ unsent: 'no answer', why: 'offline' }), keyOf: (n) => (['server', 'vm'].includes(n) ? `key-${n}` : undefined) });
  const seen = (n: FarNav): unknown[] => [n.rooms.map((r) => [r.node, r.slug, r.state]), n.missing.map((m) => [m.node, m.why])];
  assert.deepEqual(seen(far.in('bluefin')), [[], [['server', 'silent'], ['vm', 'silent']]], 'nobody was asked yet');
  await far.refresh();
  assert.deepEqual(seen(far.in('bluefin')), [[['server', 'shop', undefined]], [['server', 'opens nothing'], ['vm', 'opens nothing']]]);
  assert.deepEqual(seen(far.in('harbor')), [[], [[undefined, 'alone']]]);
  const room = far.in('bluefin').rooms[0]!;
  far.copies.conversation(room.conv).take({ t: 'post', id: 'm1', at: new Date().toISOString(), seq: 1, text: 'hello' });
  w.online = ['vm'];
  assert.deepEqual(seen(far.in('bluefin')), [[['server', 'shop', 'offline']], [['server', 'offline'], ['vm', 'opens nothing']]]);
  w.online = ['server', 'vm'];
  w.answers.server = { cards: [], tools: [] };
  w.later(ASK_AGAIN_MS);
  await far.refresh();
  assert.deepEqual(seen(far.in('bluefin'))[0], [['server', 'shop', 'no longer opened']]);
  assert.equal(far.find(room.conv)?.slug, 'shop');
  w.orgs = [w.orgs[1]!];
  assert.equal(far.find(room.conv), undefined, 'an organisation the node left shows nothing');
  assert.deepEqual(far.in('bluefin'), { rooms: [], missing: [] });
  far.copies.stop();
});
