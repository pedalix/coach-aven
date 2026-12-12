// The table of nodes (OpenSpec `node-login`, tasks 4.2, 10.8 and 10.9): the rows and the introductions, then every
// scenario of *A newcomer introduces itself to the nodes listed before it*, *A node is a member node from its admission
// until it is removed* and *A name keeps the key it was first proved with*, over nodes that seal real envelopes and show
// admissions their organisations' keys signed (src/fixtures/messaging/nodes.ts, src/fixtures/org/orgs.ts) through the
// link's receiver (`link.ts`).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyFile } from './seal.js';
import { counted, introduceTo, isMember, kept, letGo, listedBefore, otherKeys, type HeldOrg, type NodeTable } from './nodes.js';
import { introduction, linkSealed, member, opening, prepare, type Decided, type LinkNode } from './link.js';
import { heldListings, openingKeys, sealBox } from './peers.js';
import {
  H, MIN, T0, codeOf, hubLists, introductionsOnly, join, leave, listing, machine, meet, newId, receive, sealAs, sealDo, signIn, take, orgFor, type Machine,
} from '../fixtures/messaging/nodes.js';
import { testOrg, type TestOrg } from '../fixtures/org/orgs.js';
import type { ListedNode } from './protocol.js';

const keyPair = (): { sign: string; box: string } => {
  const f = generateKeyFile();
  return { sign: f.signing.public, box: f.encryption.public };
};
const ORG = 'xs1hTFgYFASt0qZtQzZD9d3mPKL8fXgYmhZd3goqiXQ';
const OTHER = '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo';
const held = (id: string, ...removed: string[]): HeldOrg => ({ id, entry: { removed } });
const at = (name: string, minutes: number, k = keyPair()): ListedNode => ({ name, ...k, since: new Date(T0 + minutes * MIN).toISOString() });

describe('the table of nodes', () => {
  test('counted: a new name gets a row with its keys; the same key the newer box and the organisation; another key nothing, unless it is pinned', () => {
    const k = keyPair();
    const k2 = keyPair();
    const first = counted({}, { name: 'server', sign: k.sign, box: k.box, org: ORG, now: T0 })!;
    assert.deepEqual(first, { server: { sign: k.sign, box: k.box, since: T0, orgs: [ORG] } });
    assert.equal(counted(first, { name: 'server', sign: k.sign, box: k.box, org: ORG, now: T0 + H }), first, 'nothing new: the same table');
    const later = counted(first, { name: 'server', sign: k.sign, box: k2.box, org: OTHER, now: T0 + H })!;
    assert.deepEqual(later.server, { sign: k.sign, box: k2.box, since: T0, orgs: [ORG, OTHER] }, 'since stays; the box moves');
    assert.equal(counted(later, { name: 'server', sign: k2.sign, box: k2.box, org: ORG, now: T0 + 2 * H }), undefined, 'another key under a kept name');
    const repinned = counted(later, { name: 'server', sign: k2.sign, box: k2.box, org: ORG, now: T0 + 2 * H, pinned: true })!;
    assert.deepEqual(repinned.server, { sign: k2.sign, box: k2.box, since: T0 + 2 * H, orgs: [ORG] }, 'a pin replaces the row');
  });

  test('a member node of each organisation it showed an admission of, until the newest entry there names its key as removed; a name never counted is none', () => {
    const k = keyPair();
    const t = counted({}, { name: 'vm', sign: k.sign, box: k.box, org: ORG, now: T0 })!;
    assert.equal(isMember(t, 'vm', held(ORG)), true);
    assert.equal(isMember(t, 'vm', held(ORG, keyPair().sign)), true, "another node's removal");
    assert.equal(isMember(t, 'vm', held(ORG, k.sign)), false);
    assert.equal(isMember(t, 'vm', held(OTHER)), false);
    assert.equal(isMember(t, 'stray', held(ORG)), false);
    assert.equal(kept({}, 'constructor'), undefined, 'by own property only');
  });

  test('letGo: a row goes once every organisation it was counted in removed its key; one of them that did not, or was left meanwhile, keeps it', () => {
    const k = keyPair();
    const one = counted({}, { name: 'vm', sign: k.sign, box: k.box, org: ORG, now: T0 })!;
    const two = counted(one, { name: 'vm', sign: k.sign, box: k.box, org: OTHER, now: T0 })!;
    assert.deepEqual(letGo(one, [held(ORG, k.sign)]), {});
    assert.equal(letGo(one, [held(ORG)]), one);
    assert.equal(letGo(two, [held(ORG), held(OTHER, k.sign)]), two);
    assert.equal(letGo(two, [held(OTHER, k.sign)]), two, 'an organisation this node left says nothing any more');
    assert.deepEqual(letGo(two, [held(ORG, k.sign), held(OTHER, k.sign)]), {});
  });

  test('nothing about people: a row holds keys, times and organisation ids only', async () => {
    const { server, vm } = await bluefin();
    await signIn(vm, 'bluefin', 'owen', T0, ['staff', 'operators']);
    await signIn(server, 'bluefin', 'mira', T0);
    await meet(vm, server, 'bluefin', T0 + 2 * MIN);
    const text = JSON.stringify([vm.nodes, server.nodes]);
    for (const word of ['owen', 'mira', '@', 'staff', 'operators', 'bluefin.example']) assert.equal(text.includes(word), false, word);
    assert.deepEqual(Object.keys(server.nodes.vm!).sort(), ['box', 'orgs', 'sign', 'since']);
  });

  test('otherKeys: another key a listing shows under a kept name is noted and reported once; the kept key stays', () => {
    const k = keyPair();
    const t = counted({}, { name: 'server', sign: k.sign, box: k.box, org: ORG, now: T0 })!;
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
    let t: NodeTable = counted({}, { name: 'server', sign: k.sign, box: k.box, org: ORG, now: T0 })!;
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

  test('introduceTo: the nodes listed before this one (ties by name), online, never counted in that organisation and not removed from it; a node not listed introduces itself to nobody', () => {
    const listed = [at('server', 0), at('laptop', 1), at('alpha', 2), at('vm', 2), at('zulu', 2), at('stray', 3)];
    const online = ['server', 'laptop', 'alpha', 'zulu', 'stray'];
    const org = held(ORG);
    assert.deepEqual(introduceTo({ own: 'vm', org, listed, nodes: {}, online }), ['server', 'laptop', 'alpha']);
    assert.deepEqual(introduceTo({ own: 'vm', org, listed, nodes: {}, online: ['laptop'] }), ['laptop'], 'only who is online');
    const met = counted({}, { name: 'server', sign: 'S', box: 'B', org: ORG, now: T0 - 2 * H })!;
    assert.deepEqual(introduceTo({ own: 'vm', org, listed, nodes: met, online }), ['laptop', 'alpha'], 'a node counted once is met');
    assert.deepEqual(introduceTo({ own: 'vm', org: held(OTHER), listed, nodes: met, online }), ['server', 'laptop', 'alpha'], 'counted in one organisation, met anew in another');
    assert.deepEqual(introduceTo({ own: 'vm', org: held(ORG, listed[1]!.sign), listed, nodes: {}, online }), ['server', 'alpha'], 'not to a node the organisation removed');
    assert.deepEqual(introduceTo({ own: 'server', org, listed, nodes: {}, online }), [], 'the first listed introduces itself to nobody');
    assert.deepEqual(introduceTo({ own: 'ghost', org, listed, nodes: {}, online }), [], 'not listed itself');
  });

  test('introduceTo with news: the node that wrote a new entry introduces itself to every listed node that did not answer since, whoever was first, the removed one too', () => {
    const listed = [at('server', 0), at('laptop', 1), at('vm', 2), at('stray', 3)];
    const online = ['laptop', 'vm', 'stray'];
    const org = held(ORG, listed[3]!.sign);
    const answered = new Set(['laptop']);
    assert.deepEqual(introduceTo({ own: 'server', org, listed, nodes: {}, online, news: (n) => !answered.has(n) }), ['vm', 'stray']);
    assert.ok(listedBefore(listed[0]!, listed[1]!) && !listedBefore(listed[1]!, listed[0]!));
  });
});

// ── the scenarios, over nodes that seal and show admissions ──────────────────────────────────────

/** server and vm, both admitted to one Bluefin of their own; server, listed first, keeps its key. */
async function bluefin(): Promise<{ server: Machine; vm: Machine; org: TestOrg; id: string }> {
  const org = testOrg('bluefin', { issuer: 'https://id.bluefin.example', clientId: 'aven-nodes', operators: 'operators', groupsClaim: 'groups', signInHours: 12 });
  const server = machine('server');
  const vm = machine('vm');
  for (const m of [server, vm]) join(m, org);
  hubLists(org.id, [listing(server, T0), listing(vm, T0 + MIN)], server, vm);
  return { server, vm, org, id: org.id };
}
const introduces = (m: Machine, org: string, online: string[]): string[] =>
  introduceTo({ own: m.name, org: m.orgs[org]!, listed: m.listings[m.orgs[org]!.id] ?? [], nodes: m.nodes, online });
const counts = (a: Machine, b: string, org = 'bluefin'): boolean => isMember(a.nodes, b, a.orgs[org]!);

describe('A newcomer introduces itself to the nodes listed before it', () => {
  test('Scenario: A new machine introduces itself — vm, listed after server, introduces itself when server is online; server answers with its own admission; each counts the other', async () => {
    const { server, vm } = await bluefin();
    assert.deepEqual(introduces(vm, 'bluefin', ['server']), ['server']);
    assert.deepEqual(introduces(server, 'bluefin', ['vm']), []);
    const { answer, outcome } = await meet(vm, server, 'bluefin', T0 + 2 * MIN);
    assert.deepEqual(outcome, { ok: true });
    assert.deepEqual(answer.reply.sealed.payload.admission, server.orgs.bluefin!.admission);
    assert.ok(counts(server, 'vm') && counts(vm, 'server'));
    assert.deepEqual(introduces(vm, 'bluefin', ['server']), [], 'met: nothing more on presence');
  });

  test('Scenario: Listed later — stray lists itself under Bluefin\'s id after server; server never introduces itself to it, and answers its introduction with its entry and no admission', async () => {
    const { server, org, id } = await bluefin();
    const stray = machine('stray');
    join(stray, org, testOrg('bluefin').admit(codeOf(stray))); // the real entry and its id, and an admission of its own making
    hubLists(id, [...server.listings[id]!, listing(stray, T0 + 5 * MIN)], server, stray);
    assert.deepEqual(introduces(server, 'bluefin', ['vm', 'stray']), []);
    const d = (await receive(server, sealDo(stray, introduction('server', 'bluefin', stray, T0 + 6 * MIN)!), introductionsOnly(), T0 + 6 * MIN)) as Decided;
    const { message, admission, entry } = d.reply.sealed.payload;
    assert.deepEqual([message, admission, entry], [{ ok: false, refused: 'not a member' }, undefined, org.entry]);
    assert.equal(kept(server.nodes, 'stray'), undefined);
  });

  test('Scenario: An introduction that ran out at the hub — server, back online after the deadline, drops it; vm, which has not verified server, introduces itself again', async () => {
    const { server, vm } = await bluefin();
    const first = sealDo(vm, introduction('server', 'bluefin', vm, T0 + 2 * MIN)!);
    const back = T0 + 13 * MIN; // ten minutes later and more
    assert.deepEqual(await receive(server, first, introductionsOnly(), back), { ok: false, drop: 'too late' });
    assert.deepEqual(introduces(vm, 'bluefin', ['server']), ['server']);
    assert.deepEqual((await meet(vm, server, 'bluefin', back)).outcome, { ok: true });
    assert.ok(counts(vm, 'server') && counts(server, 'vm'));
  });

  test('Scenario: A member that was offline — laptop, away when server removed stray, takes the new entry from the first introduction it exchanges, and refuses stray from then on', async () => {
    const { server, vm, org, id } = await bluefin();
    const [laptop, stray] = [machine('laptop'), machine('stray')];
    for (const m of [laptop, stray]) join(m, org);
    hubLists(id, [listing(server, T0), listing(vm, T0 + MIN), listing(laptop, T0 + 2 * MIN), listing(stray, T0 + 3 * MIN)], server, vm, laptop, stray);
    await meet(stray, laptop, 'bluefin', T0 + 4 * MIN);
    assert.ok(counts(laptop, 'stray'));
    take(server, org.remove(codeOf(stray)));
    const { entry } = introduction('laptop', 'bluefin', server, T0 + H)!.payload;
    assert.ok(take(laptop, entry as never), 'the entry an introduction carries is the one the organisation signed');
    assert.equal(counts(laptop, 'stray'), false);
    const d = await meet(stray, laptop, 'bluefin', T0 + H);
    assert.deepEqual(d.answer.reply.sealed.payload.message, { ok: false, refused: 'not a member' });
  });
});

describe('A node is a member node from its admission until it is removed', () => {
  test('Scenario: A hub that swaps a member node\'s keys — vm keeps sealing to the box server proved, until an envelope signed with the kept key carries another', async () => {
    const { server, vm, id } = await bluefin();
    await meet(vm, server, 'bluefin', T0 + 2 * MIN);
    const stray = machine('stray');
    hubLists(id, [listing({ ...stray, name: 'server' }, T0), listing(vm, T0 + MIN)], vm);
    assert.equal(sealBox('server', { ...vm, held: [id] }, new Date(T0 + 3 * MIN)), server.keys.encryption.public, 'the proved box, not the listed one');
    assert.deepEqual(openingKeys('server', { ...vm, held: [id] }, new Date(T0 + 3 * MIN)), [{ sign: server.keys.signing.public, box: server.keys.encryption.public }]);
    // server's box changes, in an envelope it signs with the key vm keeps
    const rotated = generateKeyFile().encryption;
    const o = opening(sealDo(server, introduction('vm', 'bluefin', { ...server, keys: { ...server.keys, encryption: rotated } }, T0 + 4 * MIN)!), vm, T0 + 4 * MIN);
    assert.ok(o.ok);
    const m = member(o, vm, T0 + 4 * MIN);
    assert.ok(m.ok);
    assert.deepEqual([m.nodes.server!.box, m.nodes.server!.sign], [rotated.public, server.keys.signing.public]);
  });

  test('Scenario: A removed node, and: A node admitted again — laptop stops counting vm with the entry that names its key, whatever it shows, and counts it again with the next one', async () => {
    const { server, vm, org, id } = await bluefin();
    await meet(vm, server, 'bluefin', T0 + 2 * MIN);
    take(server, org.remove(codeOf(vm)));
    assert.equal(counts(server, 'vm'), false);
    const refused = await meet(vm, server, 'bluefin', T0 + 3 * MIN);
    assert.deepEqual(refused.answer.reply.sealed.payload.message, { ok: false, refused: 'not a member' });
    server.nodes = letGo(server.nodes, Object.values(server.orgs)); // as the running link reads the table
    take(server, org.next({ removed: [] }));
    assert.deepEqual((await meet(vm, server, 'bluefin', T0 + 4 * MIN)).outcome, { ok: true });
    assert.ok(counts(server, 'vm') && server.nodes.vm!.orgs.includes(id));
  });

  test('an admission copied from another node counts nobody: stray shows laptop\'s', async () => {
    const { server, org, id } = await bluefin();
    const [laptop, stray] = [machine('laptop'), machine('stray')];
    join(laptop, org);
    join(stray, org, laptop.orgs.bluefin!.admission);
    hubLists(id, [...server.listings[id]!, listing(stray, T0 + 5 * MIN)], server, stray);
    const d = await meet(stray, server, 'bluefin', T0 + 6 * MIN);
    assert.deepEqual(d.answer.reply.sealed.payload.message, { ok: false, refused: 'not a member' });
    assert.equal(kept(server.nodes, 'stray'), undefined);
  });
});

describe('A name keeps the key it was first proved with', () => {
  test('Scenario: A member under another node\'s name — the hub gives `server` stray\'s keys; stray\'s envelope with a real admission for its own key is dropped, stray is not counted as server, and vm\'s operators are told once', async () => {
    const { server, vm, org, id } = await bluefin();
    await meet(vm, server, 'bluefin', T0 + 2 * MIN);
    const stray = machine('stray');
    join(stray, org);
    hubLists(id, [{ ...listing(stray, T0), name: 'server' }, listing(vm, T0 + MIN)], vm, stray);
    const told = otherKeys(vm.nodes, vm.listings[id]!);
    assert.deepEqual(told.report, ['server']);
    vm.nodes = told.nodes;
    assert.deepEqual(otherKeys(vm.nodes, vm.listings[id]!).report, [], 'once');
    const envId = newId();
    const asServer = sealAs({ id: envId, from: 'server', to: 'vm', box: vm.keys.encryption.public, signing: stray.keys.signing, sealed: linkSealed('do', envId, { ...introduction('vm', 'bluefin', stray, T0 + 3 * MIN)!.payload, domain: 'server' }) });
    assert.deepEqual(await receive(vm, asServer, introductionsOnly(), T0 + 3 * MIN), { ok: false, drop: 'bad signature' });
    assert.equal(kept(vm.nodes, 'server')!.sign, server.keys.signing.public);
  });

  test('Scenario: After leaving and joining again — laptop does not count a `server` with another key, admitted as it may be, and a rule on `project:server/shop` gives it nothing', async () => {
    const { server, vm: laptop, org, id } = await bluefin();
    await meet(laptop, server, 'bluefin', T0 + 2 * MIN);
    leave(laptop, 'bluefin');
    assert.ok(kept(laptop.nodes, 'server'), 'the table stays');
    assert.equal(join(laptop, org), id);
    const other = machine('server'); // another machine under the name, with an admission of its own
    join(other, org);
    hubLists(id, [listing(laptop, T0), listing(other, T0 + MIN)], laptop, other);
    let acted = 0;
    const seams = { ...introductionsOnly(), check: () => ({ ok: true as const, by: 'owner' as const }), act: async () => ((acted += 1), { ok: true as const }) };
    const ask = sealDo(other, { to: laptop.name, box: laptop.keys.encryption.public, payload: { domain: 'server', marks: {}, depth: 0, org: id, box: other.keys.encryption.public, admission: { ...other.orgs.bluefin!.admission }, ask: { deadline: T0 + H + 2 * MIN, act: 'call', on: `tool:${laptop.name}/notes`, session: { id: 'thread:1', project: 'shop' } } } });
    assert.deepEqual(await receive(laptop, ask, seams, T0 + H + MIN), { ok: false, drop: 'bad signature' });
    assert.equal(acted, 0);
    assert.equal(kept(laptop.nodes, 'server')!.sign, server.keys.signing.public);
    assert.equal(counted(laptop.nodes, { name: 'server', sign: other.keys.signing.public, box: other.keys.encryption.public, org: id, now: T0 + H }), undefined);
  });

  test('Scenario: A machine set up again — vm installed anew with a new key: the entry that names the old key as removed lets the name go, and the new machine is counted as `vm` from its admission', async () => {
    const { server, vm, org, id } = await bluefin();
    await meet(vm, server, 'bluefin', T0 + 2 * MIN);
    const anew = machine('vm');
    join(anew, org);
    hubLists(id, [listing(server, T0), listing(anew, T0 + H)], server, anew);
    assert.equal('drop' in (await receive(server, sealDo(anew, introduction('server', 'bluefin', anew, T0 + H)!), introductionsOnly(), T0 + H)), true, 'its old key is kept still');
    take(server, org.remove(codeOf(vm)));
    server.nodes = letGo(server.nodes, Object.values(server.orgs));
    assert.deepEqual((await meet(anew, server, 'bluefin', T0 + 2 * H)).outcome, { ok: true });
    assert.equal(kept(server.nodes, 'vm')!.sign, anew.keys.signing.public);
    assert.ok(counts(server, 'vm'));
  });

  test('Scenario: Removed in one organisation of two — laptop counted vm in bluefin and in harbor, and only Harbor removed it: the key is kept for the name', async () => {
    const { server: laptop, vm, org } = await bluefin();
    const harbor = testOrg('harbor');
    for (const m of [laptop, vm]) join(m, harbor);
    hubLists(harbor.id, [listing(laptop, T0), listing(vm, T0 + MIN)], laptop, vm);
    await meet(vm, laptop, 'bluefin', T0 + 2 * MIN);
    await meet(vm, laptop, 'harbor', T0 + 2 * MIN);
    take(laptop, harbor.remove(codeOf(vm)));
    laptop.nodes = letGo(laptop.nodes, Object.values(laptop.orgs));
    assert.deepEqual([counts(laptop, 'vm'), counts(laptop, 'vm', 'harbor')], [true, false]);
    const other = machine('vm');
    join(other, org);
    assert.deepEqual(await receive(laptop, sealDo(other, { to: laptop.name, box: laptop.keys.encryption.public, payload: { domain: 'vm', marks: {}, depth: 0, org: org.id, admission: { ...other.orgs.bluefin!.admission }, message: { deadline: T0 + H } } }), introductionsOnly(), T0 + 3 * MIN), { ok: false, drop: 'bad signature' });
  });

  test('Scenario: A name that changed hands — once vm\'s operator pins the new machine\'s keys and reloads, vm counts it as `server` when its admission verifies', async () => {
    const { server, vm, org, id } = await bluefin();
    await meet(vm, server, 'bluefin', T0 + 2 * MIN);
    const later = T0 + 40 * 24 * H; // the name was idle long enough to be released
    const fresh = machine('server');
    join(fresh, org);
    hubLists(id, [listing(vm, T0 + MIN), listing(fresh, later)], vm, fresh);
    vm.peers = { server: [{ sign: fresh.keys.signing.public, box: fresh.keys.encryption.public }] }; // the pin, and a reload
    assert.equal(kept(vm.nodes, 'server')!.sign, server.keys.signing.public, 'the pin alone makes nobody a member node');
    assert.deepEqual((await meet(fresh, vm, 'bluefin', later)).outcome, { ok: true });
    assert.equal(kept(vm.nodes, 'server')!.sign, fresh.keys.signing.public);
    assert.ok(counts(vm, 'server'));
  });
});

test('heldListings: leaving an organisation drops its list; the table is kept (keys beyond a leave)', async () => {
  const { server, vm } = await bluefin();
  await meet(vm, server, 'bluefin', T0 + 2 * MIN);
  assert.deepEqual(heldListings(vm.listings, []), {});
  assert.ok(kept(vm.nodes, 'server'));
  const node: LinkNode = { ...vm, orgs: {}, listings: {} };
  assert.deepEqual(openingKeys('server', { ...node, held: [] }, new Date(T0)), [], 'in no organisation: pins only');
  assert.deepEqual(prepare({ ask: { act: 'open', on: 'project:server/shop', session: { id: 'thread:1', project: 'clientsite' } }, org: 'bluefin' }, node, { online: ['server'], now: T0 }), { unsent: 'no organisation', why: 'this node does not hold bluefin' });
});

test('two organisations that call themselves bluefin are two: a node of one is none of the other', async () => {
  const [real, eves] = [orgFor('bluefin', 'idpBluefin'), orgFor('bluefin', 'idpEve')];
  const [server, stray] = [machine('server'), machine('stray')];
  join(server, real);
  join(stray, eves);
  for (const id of [real.id, eves.id]) hubLists(id, [listing(server, T0), listing(stray, T0 + MIN)], server, stray);
  assert.notEqual(real.id, eves.id);
  // under the real id, with the admission Eve's key signed
  const d = (await receive(server, sealDo(stray, { to: 'server', box: server.keys.encryption.public, payload: { ...introduction('server', 'bluefin', stray, T0 + 2 * MIN)!.payload, org: real.id } }), introductionsOnly(), T0 + 2 * MIN)) as Decided;
  assert.deepEqual(d.reply.sealed.payload.message, { ok: false, refused: 'not a member' });
  assert.equal(kept(server.nodes, 'stray'), undefined);
});
