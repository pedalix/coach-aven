// The table of nodes (OpenSpec `node-login`, task 4.2): the rows and the introductions, then every scenario of
// *A newcomer introduces itself to the nodes listed before it*, *A node is a member node while its proof verifies*
// and *A name keeps the key it was first proved with*, over nodes that seal real envelopes and verify real proofs
// (src/fixtures/messaging/nodes.ts) through the link's receiver (`link.ts`).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyFile } from './seal.js';
import { introduceTo, isMember, kept, needsIntroduction, otherKeys, proved } from './nodes.js';
import { introduction, linkSealed, member, opening, prepare, type Decided, type LinkNode } from './link.js';
import { heldListings, openingKeys, sealBox } from './peers.js';
import {
  H, MIN, T0, entryFor, hubLists, introductionsOnly, join, leave, listing, machine, meet, newId, receive, renew,
  sealAs, sealDo, signIn, verifier, type Machine,
} from '../fixtures/messaging/nodes.js';
import type { ListedNode } from './protocol.js';

const keyPair = (): { sign: string; box: string } => {
  const f = generateKeyFile();
  return { sign: f.signing.public, box: f.encryption.public };
};
const ORG = 'xs1hTFgYFASt0qZtQzZD9d3mPKL8fXgYmhZd3goqiXQ';
const at = (name: string, minutes: number, k = keyPair()): ListedNode => ({ name, ...k, since: new Date(T0 + minutes * MIN).toISOString() });

describe('the table of nodes', () => {
  test('proved: a new name gets a row with its keys; the same key gets the newer box and the later end; another key nothing, unless it is pinned', () => {
    const k = keyPair();
    const k2 = keyPair();
    const first = proved({}, { name: 'server', sign: k.sign, box: k.box, org: ORG, until: T0 + 12 * H, now: T0 })!;
    assert.deepEqual(first, { server: { sign: k.sign, box: k.box, since: T0, orgs: { [ORG]: T0 + 12 * H } } });
    const later = proved(first, { name: 'server', sign: k.sign, box: k2.box, org: ORG, until: T0 + 13 * H, now: T0 + H })!;
    assert.deepEqual(later.server, { sign: k.sign, box: k2.box, since: T0, orgs: { [ORG]: T0 + 13 * H } }, 'since stays; box and end move');
    const shorter = proved(later, { name: 'server', sign: k.sign, box: k2.box, org: ORG, until: T0 + 2 * H, now: T0 + H })!;
    assert.equal(shorter.server!.orgs[ORG], T0 + 13 * H, 'a proof that ends sooner does not shorten what another one proved');
    assert.equal(proved(later, { name: 'server', sign: k2.sign, box: k2.box, org: ORG, until: T0 + 20 * H, now: T0 + 2 * H }), undefined, 'another key under a kept name');
    const repinned = proved(later, { name: 'server', sign: k2.sign, box: k2.box, org: ORG, until: T0 + 20 * H, now: T0 + 2 * H, pinned: true })!;
    assert.deepEqual(repinned.server, { sign: k2.sign, box: k2.box, since: T0 + 2 * H, orgs: { [ORG]: T0 + 20 * H } }, 'a pin replaces the row');
  });

  test('a member node until its proof ends, and no longer; then an introduction comes first; a name never counted needs none and is no member', () => {
    const k = keyPair();
    const t = proved({}, { name: 'vm', sign: k.sign, box: k.box, org: ORG, until: T0 + 12 * H, now: T0 })!;
    assert.equal(isMember(t, 'vm', ORG, T0 + 12 * H - 1), true);
    assert.equal(isMember(t, 'vm', ORG, T0 + 12 * H), false);
    assert.equal(needsIntroduction(t, 'vm', ORG, T0 + 12 * H - 1), false);
    assert.equal(needsIntroduction(t, 'vm', ORG, T0 + 12 * H), true);
    assert.equal(isMember(t, 'stray', ORG, T0), false);
    assert.equal(needsIntroduction(t, 'stray', ORG, T0), false);
    assert.equal(isMember(t, 'vm', 'other-organisation-id', T0), false);
    assert.equal(kept({}, 'constructor'), undefined, 'by own property only');
  });

  test('nothing about people: a row holds keys, times and organisation ids only', async () => {
    const vm = machine('vm');
    const server = machine('server');
    const id = await join(vm, entryFor('bluefin', 'idpBluefin'));
    await join(server, entryFor('bluefin', 'idpBluefin'));
    await signIn(vm, 'bluefin', 'owen', T0, ['staff', 'operators']);
    await signIn(server, 'bluefin', 'mira', T0);
    hubLists(id, [listing(server, T0), listing(vm, T0 + MIN)], vm, server);
    await meet(vm, server, id, T0 + 2 * MIN);
    const text = JSON.stringify([vm.nodes, server.nodes]);
    for (const word of ['owen', 'mira', '@', 'staff', 'operators', 'bluefin.example']) assert.equal(text.includes(word), false, word);
    assert.deepEqual(Object.keys(server.nodes.vm!).sort(), ['box', 'orgs', 'sign', 'since']);
  });

  test('otherKeys: another key a listing shows under a kept name is noted and reported once; the kept key stays', () => {
    const k = keyPair();
    const t = proved({}, { name: 'server', sign: k.sign, box: k.box, org: ORG, until: T0 + H, now: T0 })!;
    const swapped = at('server', 5);
    const once = otherKeys(t, [at('vm', 1), swapped]);
    assert.deepEqual(once.report, ['server']);
    assert.equal(once.nodes.server!.sign, k.sign);
    assert.deepEqual(otherKeys(once.nodes, [swapped]).report, [], 'told once');
    assert.deepEqual(otherKeys(once.nodes, [at('server', 9)]).report, [], 'a third key: told once is once');
    assert.deepEqual(otherKeys(t, [{ ...swapped, ...k }]).report, [], 'its own key is nothing to tell');
  });

  test('otherKeys: a hub that alternates two keys under a kept name, list after list, gets it reported once', () => {
    const k = keyPair();
    let t = proved({}, { name: 'server', sign: k.sign, box: k.box, org: ORG, until: T0 + H, now: T0 })!;
    const [a, b] = [at('server', 5), at('server', 6)];
    const told: string[] = [];
    for (const shown of [a, b, a, b, { ...a, ...k }, a]) {
      const r = otherKeys(t, [shown]);
      t = r.nodes;
      told.push(...r.report);
    }
    assert.deepEqual(told, ['server']);
    assert.equal(t.server!.sign, k.sign);
  });

  test('introduceTo: the nodes listed before this one (ties by name), online, never counted in that organisation; a node not listed introduces itself to nobody', () => {
    const listed = [at('server', 0), at('laptop', 1), at('alpha', 2), at('vm', 2), at('zulu', 2), at('stray', 3)];
    const online = ['server', 'laptop', 'alpha', 'zulu', 'stray'];
    assert.deepEqual(introduceTo({ own: 'vm', org: ORG, listed, nodes: {}, online }), ['server', 'laptop', 'alpha']);
    assert.deepEqual(introduceTo({ own: 'vm', org: ORG, listed, nodes: {}, online: ['laptop'] }), ['laptop'], 'only who is online');
    const counted = proved({}, { name: 'server', sign: 'S', box: 'B', org: ORG, until: T0 - H, now: T0 - 2 * H })!;
    assert.deepEqual(introduceTo({ own: 'vm', org: ORG, listed, nodes: counted, online }), ['laptop', 'alpha'], 'a node counted once is met again before an ask, not on presence');
    assert.deepEqual(introduceTo({ own: 'server', org: ORG, listed, nodes: {}, online }), [], 'the first listed introduces itself to nobody');
    assert.deepEqual(introduceTo({ own: 'ghost', org: ORG, listed, nodes: {}, online }), [], 'not listed itself');
  });
});

// ── the scenarios, over nodes that seal and verify ───────────────────────────────────────────────

/** server (Mira signed in) and vm (Owen signed in), both in Bluefin; server listed first. */
async function bluefin(): Promise<{ server: Machine; vm: Machine; id: string }> {
  const server = machine('server');
  const vm = machine('vm');
  const id = await join(server, entryFor('bluefin', 'idpBluefin'));
  await join(vm, entryFor('bluefin', 'idpBluefin'));
  await signIn(server, 'bluefin', 'mira', T0);
  await signIn(vm, 'bluefin', 'owen', T0);
  hubLists(id, [listing(server, T0), listing(vm, T0 + MIN)], server, vm);
  return { server, vm, id };
}

describe('A newcomer introduces itself to the nodes listed before it', () => {
  test('Scenario: A new machine introduces itself — vm, listed after server, introduces itself when server is online; server answers with its proof; each counts the other', async () => {
    const { server, vm, id } = await bluefin();
    const now = T0 + 2 * MIN;
    assert.deepEqual(introduceTo({ own: 'vm', org: id, listed: vm.listings[id]!, nodes: vm.nodes, online: ['server'] }), ['server']);
    assert.deepEqual(introduceTo({ own: 'server', org: id, listed: server.listings[id]!, nodes: server.nodes, online: ['vm'] }), []);
    const { answer, outcome } = await meet(vm, server, id, now);
    assert.deepEqual(outcome, { ok: true });
    assert.ok(answer.reply.sealed.payload.proof, "server's answer carries its proof");
    assert.ok(isMember(server.nodes, 'vm', id, now) && isMember(vm.nodes, 'server', id, now));
    assert.deepEqual(introduceTo({ own: 'vm', org: id, listed: vm.listings[id]!, nodes: vm.nodes, online: ['server'] }), [], 'met: nothing more on presence');
  });

  test('Scenario: Listed later — stray lists itself under Bluefin\'s id after server; server never introduces itself to it, and answers its introduction without its proof', async () => {
    const { server, id } = await bluefin();
    const stray = machine('stray');
    await join(stray, entryFor('bluefin', 'idpBluefin')); // the real entry: its id; nobody signed in there
    hubLists(id, [...server.listings[id]!, listing(stray, T0 + 5 * MIN)], server, stray);
    assert.deepEqual(introduceTo({ own: 'server', org: id, listed: server.listings[id]!, nodes: server.nodes, online: ['vm', 'stray'] }), []);
    // stray introduces itself with what it can show: no sign-in of its own
    const wire = sealDo(stray, { to: 'server', box: server.keys.encryption.public, payload: { domain: 'stray', marks: {}, depth: 0, org: id, box: stray.keys.encryption.public, message: { deadline: T0 + 15 * MIN } } });
    const d = (await receive(server, wire, introductionsOnly(server), T0 + 6 * MIN)) as Decided;
    assert.deepEqual(d.reply.sealed.payload.message, { ok: false, refused: 'not a member' });
    assert.equal(d.reply.sealed.payload.proof, undefined, 'no proof to a node that is no member node');
    assert.equal(kept(server.nodes, 'stray'), undefined);
  });

  test('Scenario: An introduction that ran out at the hub — server, back online after the deadline, drops it; vm, which has not verified server, introduces itself again', async () => {
    const { server, vm, id } = await bluefin();
    const first = sealDo(vm, introduction('server', id, vm, T0 + 2 * MIN)!);
    const back = T0 + 13 * MIN; // ten minutes later and more
    assert.deepEqual(await receive(server, first, introductionsOnly(server), back), { ok: false, drop: 'too late' });
    assert.deepEqual(introduceTo({ own: 'vm', org: id, listed: vm.listings[id]!, nodes: vm.nodes, online: ['server'] }), ['server']);
    const { outcome } = await meet(vm, server, id, back);
    assert.deepEqual(outcome, { ok: true });
    assert.ok(isMember(vm.nodes, 'server', id, back) && isMember(server.nodes, 'vm', id, back));
  });

  test('Scenario: A pair that fell silent — past a sign-in\'s hours, vm introduces itself to server before Owen\'s ask, server answers with its proof, and the ask follows', async () => {
    const { server, vm, id } = await bluefin();
    await meet(vm, server, id, T0 + 2 * MIN);
    const later = T0 + 13 * H; // both proofs they verified ended at T0 + 12 h; each node signed in again since
    await signIn(vm, 'bluefin', 'owen', T0 + 12.5 * H);
    await signIn(server, 'bluefin', 'mira', T0 + 12.5 * H);
    assert.ok(needsIntroduction(vm.nodes, 'server', id, later));
    const ask = { act: 'open' as const, on: 'project:server/shop', person: 'owen@bluefin.example', session: { id: 'thread:1733832000.1234', project: 'clientsite' } };
    const first = prepare({ ask, org: 'bluefin' }, vm, { online: ['server'], now: later });
    assert.ok('introduce' in first && !('send' in first), 'an introduction first, and nothing else');
    const { outcome } = await meet(vm, server, id, later);
    assert.deepEqual(outcome, { ok: true });
    const then = prepare({ ask, org: 'bluefin' }, vm, { online: ['server'], now: later });
    assert.ok('send' in then && !('introduce' in then) && then.send.payload.ask?.on === 'project:server/shop', 'then the ask');
  });

  test('Scenario: A renewed sign-in — vm sends nothing for it; its next ask carries the renewed proof', async () => {
    const { server, vm, id } = await bluefin();
    await meet(vm, server, id, T0 + 2 * MIN);
    const before = { intro: introduceTo({ own: 'vm', org: id, listed: vm.listings[id]!, nodes: vm.nodes, online: ['server'] }), table: vm.nodes };
    const renewedAt = T0 + 6 * H;
    renew(vm, vm.signIns[0]!, renewedAt);
    assert.deepEqual(introduceTo({ own: 'vm', org: id, listed: vm.listings[id]!, nodes: vm.nodes, online: ['server'] }), before.intro);
    assert.deepEqual(before.intro, []);
    assert.equal(vm.nodes, before.table);
    const next = prepare({ ask: { act: 'open', on: 'project:server/shop', person: 'owen@bluefin.example', session: { id: 'thread:1', project: 'clientsite' } }, org: 'bluefin' }, vm, { online: ['server'], now: renewedAt + MIN });
    assert.ok('send' in next);
    assert.equal(typeof next.send.payload.proof?.newest, 'string', 'the renewed proof, its newest token beside the first');
  });
});

describe('A node is a member node while its proof verifies', () => {
  test('Scenario: A proof under another entry — stray, listed under Bluefin\'s id, introduces itself with a proof of another provider: server does not count it, and answers without its proof', async () => {
    const { server, id } = await bluefin();
    const stray = machine('stray');
    await join(stray, entryFor('bluefin', 'idpEve'));
    await signIn(stray, 'bluefin', 'eve', T0);
    stray.orgs = { bluefin: id }; // it lists itself, and asks, under the real id, its proof relabelled to match
    stray.signIns = stray.signIns.map((s) => ({ ...s, org: id, proof: { ...s.proof, org: id } }));
    hubLists(id, [...server.listings[id]!, listing(stray, T0 + 5 * MIN)], server, stray);
    const d = (await receive(server, sealDo(stray, introduction('server', id, stray, T0 + 6 * MIN)!), introductionsOnly(server), T0 + 6 * MIN)) as Decided;
    assert.deepEqual(d.reply.sealed.payload.message, { ok: false, refused: 'not a member' });
    assert.equal(d.reply.sealed.payload.proof, undefined);
    assert.equal(isMember(server.nodes, 'stray', id, T0 + 6 * MIN), false);
  });

  test('Scenario: A proof copied from another node — stray carries a proof bound to laptop\'s key: not counted', async () => {
    const { server, id } = await bluefin();
    const laptop = machine('laptop');
    await join(laptop, entryFor('bluefin', 'idpBluefin'));
    const owens = await signIn(laptop, 'bluefin', 'owen', T0);
    const stray = machine('stray');
    hubLists(id, [...server.listings[id]!, listing(stray, T0 + 5 * MIN)], server);
    const wire = sealDo(stray, { to: 'server', box: server.keys.encryption.public, payload: { domain: 'stray', marks: {}, depth: 0, org: id, box: stray.keys.encryption.public, proof: owens.proof, message: { deadline: T0 + 15 * MIN } } });
    const d = (await receive(server, wire, introductionsOnly(server), T0 + 6 * MIN)) as Decided;
    assert.deepEqual(d.reply.sealed.payload.message, { ok: false, refused: 'not a member' });
    assert.equal(kept(server.nodes, 'stray'), undefined);
  });

  test('Scenario: A hub that swaps a member node\'s keys — vm keeps sealing to the box server proved, until an envelope signed with the kept key carries another', async () => {
    const { server, vm, id } = await bluefin();
    await meet(vm, server, id, T0 + 2 * MIN);
    const stray = machine('stray');
    hubLists(id, [listing({ ...stray, name: 'server' }, T0), listing(vm, T0 + MIN)], vm);
    assert.equal(sealBox('server', { ...vm, held: [id] }, new Date(T0 + 3 * MIN)), server.keys.encryption.public, 'the proved box, not the listed one');
    assert.deepEqual(openingKeys('server', { ...vm, held: [id] }, new Date(T0 + 3 * MIN)), [{ sign: server.keys.signing.public, box: server.keys.encryption.public }]);
    // server's box changes, in an envelope it signs with the key vm keeps
    const rotated = generateKeyFile().encryption;
    const fresh = { ...server, keys: { ...server.keys, encryption: rotated } };
    const out = introduction('vm', id, fresh, T0 + 4 * MIN)!;
    const o = opening(sealDo(server, out), vm, T0 + 4 * MIN);
    assert.ok(o.ok);
    const m = await member(o, vm, verifier(vm), T0 + 4 * MIN);
    assert.ok(m.ok);
    assert.equal(m.nodes.server!.box, rotated.public);
    assert.equal(m.nodes.server!.sign, server.keys.signing.public);
  });

  test('Scenario: A proof that ended — server no longer counts vm once the last proof it verified for vm ends', async () => {
    const { server, vm, id } = await bluefin();
    await meet(vm, server, id, T0 + 2 * MIN);
    const end = vm.signIns[0]!.until;
    assert.equal(isMember(server.nodes, 'vm', id, end - 1), true);
    assert.equal(isMember(server.nodes, 'vm', id, end), false);
    assert.equal(kept(server.nodes, 'vm')!.sign, vm.keys.signing.public, 'the key is kept beyond the proof');
  });
});

describe('A name keeps the key it was first proved with', () => {
  test('Scenario: A member under another node\'s name — the hub gives `server` stray\'s keys; stray\'s envelope with a real proof of its own is dropped, stray is not counted as server, and vm\'s operators are told once', async () => {
    const { server, vm, id } = await bluefin();
    await meet(vm, server, id, T0 + 2 * MIN);
    const stray = machine('stray');
    await join(stray, entryFor('bluefin', 'idpBluefin'));
    await signIn(stray, 'bluefin', 'sam', T0); // a real member's sign-in, bound to stray's own key
    const swapped = [{ ...listing(stray, T0), name: 'server' }, listing(vm, T0 + MIN)];
    hubLists(id, swapped, vm, stray);
    const told = otherKeys(vm.nodes, vm.listings[id]!);
    assert.deepEqual(told.report, ['server']);
    vm.nodes = told.nodes;
    assert.deepEqual(otherKeys(vm.nodes, vm.listings[id]!).report, [], 'once');
    const envId = newId();
    const asServer = sealAs({ id: envId, from: 'server', to: 'vm', box: vm.keys.encryption.public, signing: stray.keys.signing, sealed: linkSealed('do', envId, introduction('vm', id, stray, T0 + 3 * MIN)!.payload) });
    assert.deepEqual(await receive(vm, asServer, introductionsOnly(vm), T0 + 3 * MIN), { ok: false, drop: 'bad signature' });
    assert.equal(kept(vm.nodes, 'server')!.sign, server.keys.signing.public);
  });

  test('Scenario: After leaving and joining again — laptop does not count a `server` with another key, and a rule on `project:server/shop` gives it nothing', async () => {
    const laptop = machine('laptop');
    const server = machine('server');
    const id = await join(laptop, entryFor('bluefin', 'idpBluefin'));
    await join(server, entryFor('bluefin', 'idpBluefin'));
    await signIn(laptop, 'bluefin', 'owen', T0);
    await signIn(server, 'bluefin', 'mira', T0);
    hubLists(id, [listing(laptop, T0), listing(server, T0 + MIN)], laptop, server);
    await meet(server, laptop, id, T0 + 2 * MIN);
    leave(laptop, 'bluefin');
    assert.ok(kept(laptop.nodes, 'server'), 'the table stays');
    assert.equal(await join(laptop, entryFor('bluefin', 'idpBluefin')), id);
    await signIn(laptop, 'bluefin', 'owen', T0 + H);
    const other = machine('server'); // another machine under the name, a real sign-in bound to its key
    await join(other, entryFor('bluefin', 'idpBluefin'));
    await signIn(other, 'bluefin', 'sam', T0 + H);
    hubLists(id, [listing(laptop, T0), listing(other, T0 + MIN)], laptop);
    let acted = 0;
    const seams = { ...introductionsOnly(laptop), check: () => ({ ok: true as const, by: 'owner' as const }), act: async () => ((acted += 1), { ok: true as const }) };
    const ask = sealDo(other, { to: 'laptop', box: laptop.keys.encryption.public, payload: { domain: 'server', marks: {}, depth: 0, org: id, box: other.keys.encryption.public, proof: other.signIns[0]!.proof, ask: { deadline: T0 + H + 2 * MIN, act: 'call', on: 'tool:laptop/notes', session: { id: 'thread:1', project: 'shop' } } } });
    assert.deepEqual(await receive(laptop, ask, seams, T0 + H + MIN), { ok: false, drop: 'bad signature' });
    assert.equal(acted, 0);
    assert.equal(kept(laptop.nodes, 'server')!.sign, server.keys.signing.public);
    assert.equal(proved(laptop.nodes, { name: 'server', sign: other.keys.signing.public, box: other.keys.encryption.public, org: id, until: T0 + 13 * H, now: T0 + H }), undefined);
  });

  test('Scenario: A name that changed hands — once vm\'s operator pins the new machine\'s keys and reloads, vm counts it as `server` when its proof verifies', async () => {
    const { server, vm, id } = await bluefin();
    await meet(vm, server, id, T0 + 2 * MIN);
    const later = T0 + 40 * 24 * H; // the name was idle long enough to be released: every proof of the old machine ended long ago
    const fresh = machine('server');
    await join(fresh, entryFor('bluefin', 'idpBluefin'));
    await signIn(fresh, 'bluefin', 'nora', later);
    await signIn(vm, 'bluefin', 'owen', later);
    hubLists(id, [listing(vm, T0 + MIN), listing(fresh, later)], vm, fresh);
    vm.peers = { server: [{ sign: fresh.keys.signing.public, box: fresh.keys.encryption.public }] }; // the pin, and a reload
    assert.ok(needsIntroduction(vm.nodes, 'server', id, later));
    assert.equal(isMember(vm.nodes, 'server', id, later), false, 'not before its proof verifies');
    const { outcome } = await meet(vm, fresh, id, later);
    assert.deepEqual(outcome, { ok: true });
    assert.equal(kept(vm.nodes, 'server')!.sign, fresh.keys.signing.public);
    assert.ok(isMember(vm.nodes, 'server', id, later));
  });
});

test('heldListings: leaving an organisation drops its list; the table is kept (keys beyond a leave)', async () => {
  const { server, vm, id } = await bluefin();
  await meet(vm, server, id, T0 + 2 * MIN);
  assert.deepEqual(heldListings(vm.listings, []), {});
  assert.ok(kept(vm.nodes, 'server'));
  const node: LinkNode = { ...vm, orgs: {}, listings: {} };
  assert.deepEqual(openingKeys('server', { ...node, held: [] }, new Date(T0)), [], 'in no organisation: pins only');
});
