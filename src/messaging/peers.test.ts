import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../state.js';
import { droppedPeers, endTasksWithPeer, loadPeers, parsePeers, peersPath, validKeys } from './peers.js';
import { ALLOW_EVERY_MS, ALLOW_MAX, allowAt, allowList, heardIn, heardListed, heldListings, openingKeys, pinnedKeys, sealBox, type AllowSent, type AllowWhy, type Known, type Peers } from './peers.js';
import { generateKeyFile } from './seal.js';
import { parseSealed, type ListedNode } from './protocol.js';
import type { InTask, OutTask } from './records.js';
import { describe } from 'node:test';
import { open, seal } from './seal.js';

const keyPair = () => {
  const f = generateKeyFile();
  return { sign: f.signing.public, box: f.encryption.public };
};
const k1 = keyPair();
const k2 = keyPair();

test('peersPath — beside the projects configuration', () => {
  assert.equal(peersPath('/srv/coach-aven/projects.config.json'), '/srv/coach-aven/hub.peers.json');
});

test('parsePeers — key lists per peer, as `orch hub keygen` prints them; a rotation keeps the old key until notAfter', () => {
  const peers = parsePeers({ bluefin: { keys: [k1] }, northwind: { keys: [{ ...k1, notAfter: '2026-10-20T00:00:00Z' }, k2] } }, 'hub.peers.json', 'home');
  assert.deepEqual(Object.keys(peers), ['bluefin', 'northwind']);
  assert.deepEqual(validKeys(peers.northwind, new Date('2026-10-17T00:00:00Z')).map((k) => k.box), [k1.box, k2.box]);
  assert.deepEqual(validKeys(peers.northwind, new Date('2026-10-21T00:00:00Z')).map((k) => k.box), [k2.box]);
  assert.deepEqual(validKeys(peers.ghost, new Date()), []);
});

test('parsePeers — a typo fails loudly, naming the peer and field', () => {
  const W = 'hub.peers.json';
  assert.throws(() => parsePeers([], W, 'home'), /must be an object/);
  assert.throws(() => parsePeers({ Bluefin: { keys: [k1] } }, W, 'home'), /"Bluefin" is not an installation id/);
  assert.throws(() => parsePeers({ home: { keys: [k1] } }, W, 'home'), /"home" is this installation/);
  assert.throws(() => parsePeers({ bluefin: { keys: [] } }, W, 'home'), /"bluefin" needs a non-empty "keys" list/);
  assert.throws(() => parsePeers({ bluefin: { keys: [{ sign: k1.sign, box: 'short' }] } }, W, 'home'), /keys\[0\]\.box is not a public key/);
  assert.throws(() => parsePeers({ bluefin: { keys: [{ ...k1, notAfter: 'soon' }] } }, W, 'home'), /notAfter is not a date/);
});

test('loadPeers — no file is no peers; a broken file fails naming the path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aven-peers-'));
  const path = join(dir, 'hub.peers.json');
  assert.deepEqual(loadPeers(path, 'home'), {});
  writeFileSync(path, JSON.stringify({ bluefin: { keys: [k1] } }));
  assert.deepEqual(Object.keys(loadPeers(path, 'home')), ['bluefin']);
  writeFileSync(path, '{ "bluefin": ');
  assert.throws(() => loadPeers(path, 'home'), new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('peer removed by a reload: its open tasks end `failed: peer removed` both ways; others and ended ones stay', () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'aven-peers-')), 'state.json'));
  const base = { slug: 'owen-ops', key: 'thread:1.2', reply: { key: 'thread:1.2', driver: 'slack' as const }, question: 'q', depth: 0, rounds: 0, replies: [], seen: [], createdAt: '2026-10-17T08:00:00.000Z', updatedAt: '2026-10-17T08:00:00.000Z' };
  const out = (id: string, target: string, state: OutTask['state'] = 'working'): OutTask => ({ ...base, id: id.repeat(24), target, state });
  store.putOutTask(out('a', 'northwind/ledger'));
  store.putOutTask(out('b', 'northwind/ledger', 'completed'));
  store.putOutTask(out('c', 'bluefin/caldora'));
  const inc: InTask = { id: 'd'.repeat(24), origin: 'northwind', from: 'northwind/ledger', fromDomain: 'northwind', slug: 'caldora', key: `a2a:northwind:${'d'.repeat(24)}:caldora`, question: 'q', state: 'input-required', depth: 0, rounds: 1, seen: [], createdAt: base.createdAt, updatedAt: base.updatedAt };
  store.putInTask(inc);
  assert.deepEqual(droppedPeers({ bluefin: [k1], northwind: [k2] }, { bluefin: [k1] }), ['northwind']);
  const ended = endTasksWithPeer(store, 'northwind', 'peer removed', new Date('2026-10-18T00:00:00.000Z'));
  assert.deepEqual(ended.out.map((t) => t.id), ['a'.repeat(24)]);
  assert.deepEqual(ended.in.map((t) => t.id), ['d'.repeat(24)]);
  assert.equal(store.getOutTask('a'.repeat(24))?.state, 'failed');
  assert.equal(store.getOutTask('a'.repeat(24))?.reason, 'peer removed');
  assert.equal(store.getOutTask('b'.repeat(24))?.state, 'completed', 'an ended task keeps its end');
  assert.equal(store.getOutTask('c'.repeat(24))?.state, 'working', 'another peer’s task is untouched');
  assert.equal(store.getInTask('northwind', 'd'.repeat(24))?.state, 'failed');
});

test('lookups by own property: a peer named `constructor` is pinned only when the file pins it', async () => {
  const { isPinned, pinnedKeys, droppedPeers } = await import('./peers.js');
  assert.equal(isPinned({}, 'constructor'), false);
  assert.equal(pinnedKeys({}, 'constructor'), undefined);
  const k = [{ sign: 'A'.repeat(43), box: 'A'.repeat(43) }];
  assert.deepEqual(pinnedKeys({ constructor: k } as never, 'constructor'), k);
  assert.deepEqual(droppedPeers({ constructor: k } as never, {}), ['constructor']);
});

// ── listed nodes beside the pins (OpenSpec `node-login`, task 4.1) ──────────────────────────────────
// What a node in no organisation does here is pinned first, against today's code: the same allow list, the same
// frames, the same keys. Then the order, the cap, the coalescing, and the scenarios of *A listed node is heard only
// in its organisation*.

describe('listed nodes beside the pins', () => {
  const ORG = 'xs1hTFgYFASt0qZtQzZD9d3mPKL8fXgYmhZd3goqiXQ';
  const HARBOR = 'L7dUvM9Sx0Wq4cR2bJ8nF3hT6yK1pA5eG0iZ9oX2wQs';
  const T = Date.UTC(2026, 11, 10, 9, 0, 0);
  const node = (name: string, minutes: number, k = keyPair()): ListedNode => ({ name, ...k, since: new Date(T + minutes * 60_000).toISOString() });
  const row = (k: { sign: string; box: string }, since: number, org = ORG) => ({ ...k, since, orgs: { [org]: T + 3_600_000 } });

  test('a node in no organisation: today\'s allow list and today\'s keys, whatever the table kept from before a leave', () => {
    const peers = { northwind: [k1], bluefin: [{ ...k2, notAfter: '2026-10-20T00:00:00Z' }, k1] };
    const nodes = { vm: row(keyPair(), T) };
    const known: Known = { peers, listings: { [ORG]: [node('vm', 0)] }, nodes, held: [] };
    assert.deepEqual(allowList('home', known), Object.keys(peers).sort(), 'what hubclient.ts sends today: Object.keys(peers).sort()');
    const now = new Date('2026-10-21T00:00:00Z');
    for (const name of ['bluefin', 'northwind', 'vm', 'ghost', 'constructor']) {
      assert.deepEqual(openingKeys(name, known, now), validKeys(pinnedKeys(peers, name), now), name);
    }
    assert.equal(sealBox('vm', known, now), undefined);
    assert.equal(sealBox('northwind', known, now), k1.box);
  });

  test('a node in no organisation sends a reload\'s allow list at once, exactly today\'s frames (hubclient.test.ts, "allow list")', () => {
    // hello with bluefin and northwind pinned; a reload that changes nothing; a reload that drops northwind; a new connection
    const frames: unknown[] = [];
    let sent: AllowSent | undefined;
    const step = (peers: Peers, why: AllowWhy, now: number): void => {
      const installations = allowList('home', { peers, listings: {}, nodes: {}, held: [] });
      const when = allowAt(installations, why, why === 'hello' ? undefined : sent, now, false);
      if (when === undefined) return;
      assert.equal(when, now, 'at once');
      sent = { json: JSON.stringify(installations), at: now };
      frames.push({ t: 'allow', installations });
    };
    step({ bluefin: [k1], northwind: [k2] }, 'hello', T);
    step({ bluefin: [k1], northwind: [k2] }, 'reload', T + 1_000);
    step({ bluefin: [k1] }, 'reload', T + 2_000);
    assert.deepEqual(frames, [
      { t: 'allow', installations: ['bluefin', 'northwind'] },
      { t: 'allow', installations: ['bluefin'] },
    ]);
    step({ bluefin: [k1] }, 'hello', T + 3_000);
    assert.deepEqual(frames.at(-1), { t: 'allow', installations: ['bluefin'] }, 'each new connection: the list once');
  });

  test('order: pins (sorted), then member nodes as first proved, then listed nodes as listed (ties by name); each name once, never its own', () => {
    const listings = {
      [ORG]: [node('server', 0), node('home', 1), node('vm', 2), node('alpha', 2), node('bluefin', 3), node('laptop', 6), node('kiosk', 7)],
      [HARBOR]: [node('stray', 1), node('server', 4)],
      'not-held-organisation-id-aaaaaaaaaaaaaaaaaaa': [node('elsewhere', 0)],
    };
    const nodes = { laptop: row(keyPair(), T + 50), kiosk: row(keyPair(), T + 10), vm: row(keyPair(), T + 20), gone: row(keyPair(), T, 'left-organisation-id') };
    const list = allowList('home', { peers: { northwind: [k1], bluefin: [k2] }, listings, nodes, held: [ORG, HARBOR] });
    assert.deepEqual(list, ['bluefin', 'northwind', 'kiosk', 'vm', 'laptop', 'server', 'stray', 'alpha']);
  });

  test('allowMax: a flood of new listings crowds out only the newest; pins and member nodes stay', () => {
    const flood = Array.from({ length: ALLOW_MAX + 200 }, (_, i) => node(`n${String(i).padStart(4, '0')}`, 10 + i));
    // vm, a member node, listed after the whole flood (it listed itself anew): still kept
    const list = allowList('home', { peers: { bluefin: [k1] }, listings: { [ORG]: [node('server', 0), ...flood, node('vm', 10 + ALLOW_MAX + 200)] }, nodes: { vm: row(keyPair(), T) }, held: [ORG] });
    assert.equal(list.length, ALLOW_MAX);
    assert.deepEqual(list.slice(0, 3), ['bluefin', 'vm', 'server']);
    assert.equal(list.at(-1), flood[ALLOW_MAX - 4]!.name, 'the oldest listed kept, the newest cut');
    const pins = Object.fromEntries(Array.from({ length: ALLOW_MAX + 5 }, (_, i) => [`p${String(i).padStart(4, '0')}`, [k1]]));
    assert.equal(allowList('home', { peers: pins, listings: { [ORG]: flood }, nodes: {}, held: [ORG] }).length, ALLOW_MAX + 5, 'pins are never cut: today sends them all');
  });

  test('coalescing: a change of listed or member nodes goes out at most once a minute, and nothing goes on a timer when nothing changed', () => {
    const a = ['bluefin', 'server'];
    const b = ['bluefin', 'server', 'vm'];
    assert.ok(ALLOW_EVERY_MS >= 60_000, 'at most once a minute');
    assert.equal(allowAt(a, 'hello', { json: JSON.stringify(a), at: T }, T, true), T, 'a new connection sends at once, even the same list');
    const sent: AllowSent = { json: JSON.stringify(a), at: T };
    assert.equal(allowAt(a, 'listed', sent, T + 5_000, true), undefined, 'the same list: nothing');
    assert.equal(allowAt(b, 'listed', sent, T + 5_000, true), T + ALLOW_EVERY_MS, 'changed within the minute: a minute after the last');
    assert.equal(allowAt(b, 'listed', sent, T + ALLOW_EVERY_MS + 1, true), T + ALLOW_EVERY_MS + 1, 'changed after the minute: at once');
    assert.equal(allowAt(a, 'listed', sent, T + ALLOW_EVERY_MS, true), undefined, 'the timer fires and the list is back to what went: nothing');
    assert.equal(allowAt(b, 'reload', sent, T + 5_000, false), T + 5_000, 'in no organisation, a reload that changes the pins: at once, as today');
  });

  test('coalescing: in an organisation, a reload within the minute after a send waits for the minute; one that changes nothing sends nothing', () => {
    const a = ['bluefin', 'server'];
    const b = ['northwind', 'server'];
    const sent: AllowSent = { json: JSON.stringify(a), at: T };
    assert.equal(allowAt(b, 'reload', sent, T + 5_000, true), T + ALLOW_EVERY_MS);
    assert.equal(allowAt(b, 'reload', sent, T + ALLOW_EVERY_MS + 7, true), T + ALLOW_EVERY_MS + 7, 'a minute after: at once');
    assert.equal(allowAt(a, 'reload', sent, T + 5_000, true), undefined);
  });

  test("the hub's budget: hello, listings that change every few seconds for an hour and a reload put no more than 10 lists in any of the hub's 10-minute windows, even a first list that arrives a minute late", () => {
    // the hub (hub/src/hub.ts `throttled`): a fixed window from a connection's first list; more than 10 in it close the connection
    const hub = (arrivals: number[]): boolean => {
      let window: number | undefined;
      let count = 0;
      for (const t of [...arrivals].sort((x, y) => x - y)) {
        const fresh = window === undefined || t - window >= 600_000;
        [window, count] = fresh ? [t, 1] : [window, count + 1];
        if (count > 10) return false;
      }
      return true;
    };
    // the caller, in an organisation: one timer for a later time, asking again with `listed` when it fires
    const sends: number[] = [];
    let sent: AllowSent | undefined;
    let timer: number | undefined;
    let list = ['bluefin', 'n0'];
    const ask = (why: AllowWhy, now: number): void => {
      const when = allowAt(list, why, sent, now, true);
      if (when === now) {
        sent = { json: JSON.stringify(list), at: now };
        sends.push(now);
        timer = undefined;
      } else if (when !== undefined && timer === undefined) timer = when;
    };
    ask('hello', 0);
    for (let t = 1_000; t <= 3_600_000; t += 1_000) {
      if (timer !== undefined && timer <= t) {
        timer = undefined;
        ask('listed', t);
      }
      if (t % 7_000 === 0) {
        list = ['bluefin', `n${t}`];
        ask('listed', t);
      }
      if (t === 310_000) {
        list = ['northwind', ...list.slice(1)];
        ask('reload', t);
      }
    }
    assert.ok(sends.length > 40, `${sends.length} lists in the hour`);
    assert.ok(sends.slice(1).every((s, i) => s - sends[i]! >= ALLOW_EVERY_MS), 'each list at least ALLOW_EVERY_MS after the one before');
    assert.ok(hub(sends), 'as sent');
    assert.ok(hub([sends[0]! + 59_000, ...sends.slice(1)]), 'the first list 59 s slower than the rest');
    // at exactly a minute apart, a first list 5 ms slower than the 11th closes the connection: why ALLOW_EVERY_MS is more
    const minute = Array.from({ length: 11 }, (_, i) => i * 60_000);
    assert.equal(hub([minute[0]! + 5, ...minute.slice(1)]), false);
  });

  test("nothing else: a row of the table that no list names any more is on no allow list; one still listed stays a member node there, whenever its proof ends; until a list has come, the table's rows stand in for it", () => {
    const ended = { ...keyPair(), since: T - 400 * 86_400_000, orgs: { [ORG]: T - 365 * 86_400_000 } };
    const inForce = row(keyPair(), T);
    const nodes = { gone: ended, vm: inForce };
    const at = (listings: Known['listings'], held = [ORG]) => allowList('home', { peers: {}, listings, nodes, held });
    assert.deepEqual(at({ [ORG]: [] }), [], 'logged out, or a name released: whatever its proof');
    assert.deepEqual(at({ [ORG]: [node('server', 0), node('gone', 9)] }), ['gone', 'server'], 'still listed: first, as a node it once proved');
    assert.deepEqual(at({ [ORG]: [node('server', 0), node('vm', 9)] }), ['vm', 'server']);
    assert.deepEqual(at({}), ['gone', 'vm'], 'a new connection, before its list came');
    assert.deepEqual(at({ [ORG]: [], [HARBOR]: [node('gone', 0)] }, [ORG, HARBOR]), ['gone'], "listed under Harbor's id alone: a listed node there, no more");
  });

  test('heardListed: the list of an organisation this node holds replaces the earlier one; a list under another id is not heard; heldListings drops a left one', () => {
    const one = heardListed({}, { org: ORG, nodes: [node('server', 0)] }, [ORG]);
    const two = heardListed(one, { org: ORG, nodes: [node('server', 0), node('vm', 1)] }, [ORG]);
    assert.deepEqual(two[ORG]!.map((n) => n.name), ['server', 'vm']);
    assert.equal(heardListed(two, { org: HARBOR, nodes: [node('stray', 0)] }, [ORG]), two);
    assert.deepEqual(heldListings({ ...two, [HARBOR]: [] }, [HARBOR]), { [HARBOR]: [] });
  });

  test('keys: a listed node opens with its listing\'s keys, a node of the table with the key it proved and no other, a pin with its pins', () => {
    const listedKey = keyPair();
    const provedKey = keyPair();
    const known: Known = { peers: { northwind: [k1] }, listings: { [ORG]: [node('vm', 0, listedKey), node('server', 1, keyPair())] }, nodes: { server: row(provedKey, T) }, held: [ORG] };
    const now = new Date(T);
    assert.deepEqual(openingKeys('vm', known, now), [listedKey]);
    assert.deepEqual(openingKeys('server', known, now), [provedKey]);
    assert.deepEqual(openingKeys('northwind', known, now), [k1]);
    assert.deepEqual(openingKeys('stray', known, now), []);
    assert.equal(sealBox('vm', known, now), listedKey.box);
    assert.equal(sealBox('server', known, now), provedKey.box);
    assert.equal(sealBox('northwind', { ...known, nodes: { northwind: row(provedKey, T) } }, now), k1.box, 'a pin replaces a kept key');
  });

  test('Scenario: Outside the organisation\'s asks — stray, listed under Bluefin\'s id, sends server an agent message made in no organisation: dropped, no turn', () => {
    const server = generateKeyFile();
    const stray = generateKeyFile();
    const known: Known = { peers: {}, listings: { [ORG]: [node('stray', 5, { sign: stray.signing.public, box: stray.encryption.public })] }, nodes: {}, held: [ORG] };
    const message = (payload: Record<string, unknown>) => seal({ v: 2, id: '5f0c1d2e3a4b59687a6b5c4d', from: 'stray', to: 'server' }, {
      from: 'notes', to: 'shop', method: 'ask', task: '0f1e2d3c4b5a69788796a5b4', payload: { domain: 'stray', marks: {}, depth: 0, ...payload },
    }, { signing: stray.signing, recipientBox: server.encryption.public });
    const heard = (wire: ReturnType<typeof message>): boolean => {
      const opened = open(wire, { senderKeys: openingKeys('stray', known, new Date(T)), own: server, now: new Date(T) });
      assert.ok(opened.ok, 'its listing\'s keys open it');
      return heardIn('stray', parseSealed(opened.content)!.payload.org, known);
    };
    assert.equal(heard(message({})), false, 'made in no organisation: dropped before any handler sees it');
    assert.equal(heard(message({ org: ORG })), true, 'in its organisation\'s name it goes on to the receiver\'s order');
    assert.equal(heardIn('northwind', undefined, { peers: { northwind: [k1] }, listings: {}, nodes: {}, held: [] }), true, 'a pinned peer is heard in no organisation, as today');
  });

  test('heard only in its organisation: a node listed under Harbor\'s id alone is not heard in Bluefin\'s name, nor in one this node does not hold; a node of the table is heard in any, for steps 4 and 5 to decide', () => {
    const known: Known = { peers: {}, listings: { [ORG]: [node('server', 0)], [HARBOR]: [node('stray', 1)] }, nodes: { vm: row(keyPair(), T, HARBOR) }, held: [ORG, HARBOR] };
    assert.equal(heardIn('stray', HARBOR, known), true);
    assert.equal(heardIn('stray', ORG, known), false, "Harbor's list does not speak for Bluefin");
    assert.equal(heardIn('stray', HARBOR, { ...known, held: [ORG] }), false, 'an id this node does not hold');
    assert.equal(heardIn('vm', ORG, known), true, 'kept in the table: heard, and refused `not a member` at step 5 unless it proves itself in Bluefin');
    assert.equal(heardIn('vm', undefined, known), false);
  });

  test('Scenario: Another key under a listed name — an envelope from vm signed with a key neither in its listing nor the one it proved is discarded as a bad signature', () => {
    const server = generateKeyFile();
    const vmListed = generateKeyFile();
    const vmProved = generateKeyFile();
    const other = generateKeyFile();
    const header = { v: 2, id: '5f0c1d2e3a4b59687a6b5c4d', from: 'vm', to: 'server' };
    const sealed = { from: 'link', to: 'link', method: 'do', task: '5f0c1d2e3a4b59687a6b5c4d', payload: { domain: 'vm', marks: {}, depth: 0, org: ORG } };
    const listed = { peers: {}, listings: { [ORG]: [node('vm', 0, { sign: vmListed.signing.public, box: vmListed.encryption.public })] }, held: [ORG] };
    const tryOpen = (signer: typeof other, nodes: Known['nodes']) =>
      open(seal(header, sealed, { signing: signer.signing, recipientBox: server.encryption.public }), { senderKeys: openingKeys('vm', { ...listed, nodes }, new Date(T)), own: server, now: new Date(T) });
    assert.deepEqual(tryOpen(other, {}), { ok: false, reason: 'bad_signature' }, 'listed only: another key');
    assert.equal(tryOpen(vmListed, {}).ok, true, 'listed only: its listing\'s key');
    const kept = { vm: row({ sign: vmProved.signing.public, box: vmProved.encryption.public }, T) };
    assert.deepEqual(tryOpen(other, kept), { ok: false, reason: 'bad_signature' }, 'proved: another key');
    assert.deepEqual(tryOpen(vmListed, kept), { ok: false, reason: 'bad_signature' }, 'proved: the listing\'s other key is not heard either');
    assert.equal(tryOpen(vmProved, kept).ok, true, 'proved: the key it proved');
  });
});
