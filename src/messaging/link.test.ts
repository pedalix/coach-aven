// The link between nodes (OpenSpec `node-login`, tasks 5.1 and 5.2): the receiver's order and the sending side.
//
// Over the model's cast (src/fixtures/model/cast.ts) on nodes that seal real envelopes and carry real proofs
// (src/fixtures/messaging/nodes.ts): laptop holds Bluefin and Harbor, server holds Bluefin; Owen is signed in on
// laptop in both, Mira on server in Bluefin; both are listed under Bluefin's id, laptop under Harbor's. The receiver
// verifies with block 2's `proven` and decides with block 3's `allowed` and `fits`, its facts about the asking node
// and person read from the ask's proof alone, as src/org/proof.test.ts does. The kernel's facts keep the model's time
// (rules since 0, no end); the link's clock is milliseconds. The stories of openspec/model/stories.qnt that the
// design's table names for the link carry their names, steps and expectations: the hub's `sent` is an envelope the
// sending node signed, `forged` one signed by any other key; a rogue node writes the asks it likes, and a session it
// names as its own.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { allowed, beforeAsking, fits, formatThing, stamp, type Ask, type Facts, type Rule, type Verdict } from '../rules.js';
import {
  ATool, Allow, Forever, InGroup, NodesOf, Risky, askOf, factsOf, groupsAt, hostOf, mkAsk, nodeOf, orgOf, ownerOf,
  pins0, plugged0, projectOf, realProvider, rule, ruleOf, rules0, thingOf, type ModelAction, type ModelAsk, type ModelEdit, type ModelThing,
} from '../fixtures/model/cast.js';
import {
  H, MIN, T0, entryFor, hear, hubLists, join, listing, machine, meet, newId, receive, sealAs, sealDo, sealReply, signIn, verifier, type Machine,
} from '../fixtures/messaging/nodes.js';
import { orgId } from '../org/entry.js';
import type { Proven } from '../org/proof.js';
import { TASK_EXPIRY_MS } from './expiry.js';
import { generateKeyFile } from './seal.js';
import { formatNodeThing, type NodeThing, type Payload, type Sealed, type WireAsk } from './protocol.js';
import { isMember } from './nodes.js';
import {
  DO_MS, MAX_CONTENT, SKEW_MS, WHY_MAX, admit, answered, decide, introduction, linkSealed, member, opening, prepare, remember, toMember,
  type Answer, type Decided, type Dropped, type Outbound, type Seams,
} from './link.js';

const NOW = T0 + 5 * MIN;
const bare = (p: string | undefined): string | undefined => p?.split('@')[0];

interface World {
  m: Record<'laptop' | 'server' | 'vm' | 'stray', Machine>;
  ids: Record<'bluefin' | 'harbor', string>;
  /** The model's pins: what the kernel's facts call holding an organisation. */
  pins: Record<string, Record<string, string>>;
  rules: Rule[];
  /** What the nodes did for asks from other nodes, with the node that did it. */
  done: (Ask & { to: string })[];
  records: { to: string; ask: Ask; verdict: Verdict; why?: string }[];
}

async function init(): Promise<World> {
  const m = { laptop: machine('laptop'), server: machine('server'), vm: machine('vm'), stray: machine('stray') };
  const ids = { bluefin: await join(m.laptop, entryFor('bluefin', 'idpBluefin')), harbor: await join(m.laptop, entryFor('harbor', 'idpHarbor')) };
  await join(m.server, entryFor('bluefin', 'idpBluefin'));
  await signIn(m.laptop, 'bluefin', 'owen', T0, groupsAt('idpBluefin', 'owen'));
  await signIn(m.laptop, 'harbor', 'owen', T0, groupsAt('idpHarbor', 'owen'));
  await signIn(m.server, 'bluefin', 'mira', T0, groupsAt('idpBluefin', 'mira'));
  hubLists(ids.bluefin, [listing(m.laptop, T0), listing(m.server, T0 + MIN)], m.laptop, m.server);
  hubLists(ids.harbor, [listing(m.laptop, T0)], m.laptop);
  return { m, ids, pins: structuredClone(pins0), rules: rules0.map(ruleOf), done: [], records: [] };
}

/** The deciding node's facts: the cast's, and about the asking node's sign-ins only what this ask's proof proved. */
const factsFor = (w: World, to: string, from: string, p?: Proven): Facts => ({
  ...factsOf({ now: 0, pins: w.pins, plugged: plugged0, signIns: [] }, to),
  validSignIns: (b, o, n) => (p && b === to && n === from && o === p.org ? [{ person: bare(p.signIn.person)!, groups: p.signIn.groups }] : []),
});
/** The model's `deliver` on node `to`: `allowed` and `fits`, and a risky call names its approver; persons by their names. */
function check(w: World, to: string): Seams['check'] {
  return (a, p) => {
    const k: Ask = { ...a, person: bare(a.person), speaker: bare(a.speaker), approver: bare(a.approver) };
    const f = factsFor(w, to, a.from, p);
    const v = allowed(k, w.rules, f);
    const risky = k.on.kind === 'tool' && Risky.includes(k.on.name) && !k.approver;
    return v.ok && fits(k, w.rules, f) && !risky ? v : { ok: false };
  };
}
const seamsOf = (w: World, to: keyof World['m'], result: unknown = 'done'): Seams => ({
  verify: verifier(w.m[to]),
  check: check(w, to),
  act: async (a) => {
    w.done.push({ ...a, to });
    return { ok: true, result };
  },
  record: (a, v, why) => void w.records.push({ to, ask: a, verdict: v, ...(why ? { why } : {}) }),
});
const deliver = (w: World, to: keyof World['m'], wire: ReturnType<typeof sealDo>, now = NOW, result?: unknown): Promise<Decided | Dropped> =>
  receive(w.m[to], wire, seamsOf(w, to, result), now);
const answerOf = (d: Decided | Dropped): unknown => ('reply' in d ? d.reply.sealed.payload.message : d);

/** The model's `askAs` on the node itself: decided there with its own facts, and a rule written when it allows one. */
function askAs(w: World, node: string, person: string, act: ModelAction, x: ModelThing, e: ModelEdit): boolean {
  const a = askOf(mkAsk(-1, node, '', person, '', act, x, e, person, ''));
  const f = factsFor(w, node, node);
  if (!allowed(a, w.rules, f).ok || !fits(a, w.rules, f)) return false;
  if (a.edit && 'allow' in a.edit) w.rules.push(stamp(a.edit.allow, a, f));
  return true;
}

/** The ask on the wire as the sending node writes it: its sessions are its own, so no node is named for them. */
const wireAsk = (j: ModelAsk, deadline: number): WireAsk => ({
  deadline,
  ...(j.person ? { person: j.person } : {}),
  ...(j.session ? { session: { id: j.session, project: projectOf(j.session) } } : {}),
  act: j.act.toLowerCase() as WireAsk['act'],
  on: formatNodeThing(thingOf(j.on) as NodeThing),
  ...(j.speaker ? { speaker: j.speaker } : {}),
  ...(j.approver ? { approver: j.approver } : {}),
});
/**
 * What node `j.from` sends with the ask `j`: the id of its organisation (the real entry's when it holds none of that
 * name), its box, the proof of `j.person` where they are signed in there, else of any sign-in there (D7), the ask.
 */
async function carried(w: World, j: ModelAsk, deadline = NOW + DO_MS): Promise<Payload> {
  const f = w.m[j.from as keyof World['m']];
  const org = f.orgs[j.org] ?? (await orgId(entryFor(j.org, realProvider[j.org] as 'idpBluefin')));
  const mine = f.signIns.filter((s) => s.org === org);
  const proof = (mine.find((s) => bare(s.person) === j.person) ?? mine.at(-1))?.proof;
  return { domain: f.name, marks: {}, depth: 0, org, box: f.keys.encryption.public, ...(proof ? { proof } : {}), ask: wireAsk(j, deadline) };
}
/** The hub's `sent`: the ask `j`, sealed and signed by the node it names. */
async function send(w: World, j: ModelAsk, deadline?: number): Promise<ReturnType<typeof sealDo>> {
  const f = w.m[j.from as keyof World['m']];
  const to = w.m[nodeOf(j.on) as keyof World['m']];
  return sealDo(f, { to: to.name, box: to.keys.encryption.public, payload: await carried(w, j, deadline) });
}
/** What a rogue node or the hub would write: a call for a session and a person of its choosing (stories.qnt). */
const fakeCall = (i: number, f: string, o: string, s: string, p: string, t: string): ModelAsk => mkAsk(i, f, o, p, s, 'Call', ATool(t), 'NoEdit', p, p);
const calls = (w: World): (Ask & { to: string })[] => w.done.filter((d) => d.act === 'call');

/** The model's `accepts(b, o, n)`: what `n` shows `b` in `o`'s name makes it a member node there. */
async function accepts(w: World, b: keyof World['m'], o: 'bluefin' | 'harbor', n: keyof World['m']): Promise<boolean> {
  const p = await carried(w, mkAsk(-1, n, o, '', '', 'See', { tag: 'ANode', value: b }, 'NoEdit', '', ''));
  const opened = opening(sealDo(w.m[n], { to: b, box: w.m[b].keys.encryption.public, payload: p }), w.m[b], NOW);
  return opened.ok && (await member(opened, w.m[b], verifier(w.m[b]), NOW)).ok;
}

// ── the model's stories ────────────────────────────────────────────────────────────────────────────

describe("the model's stories, through the link", () => {
  test('replayTest', async () => {
    const w = await init();
    // call("s1", "monitoring", "owen", "owen"): Owen's session on laptop; laptop checks it before it asks (hostAllows)
    const j = mkAsk(0, hostOf('s1'), orgOf('s1'), ownerOf('s1'), 's1', 'Call', ATool('monitoring'), 'NoEdit', 'owen', '');
    assert.ok(beforeAsking(askOf(j), w.rules, factsOf({ now: 0, pins: w.pins, plugged: plugged0, signIns: [] }, 'laptop')));
    const sent = await send(w, j);
    assert.deepEqual(answerOf(await deliver(w, 'server', sent)), { ok: true, result: 'done' });
    assert.deepEqual(await deliver(w, 'server', sent), { ok: false, drop: 'seen' });
    assert.equal(w.done.length, 1);
  });

  test('forgeryTest', async () => {
    const w = await init();
    // hubForge(mkAsk(0, "laptop", "bluefin", "owen", "s1", Call, ATool("monitoring"), NoEdit, "owen", "")): the hub
    // signs with a key of its own, and may attach Owen's real proof
    const forged = mkAsk(0, 'laptop', 'bluefin', 'owen', 's1', 'Call', ATool('monitoring'), 'NoEdit', 'owen', '');
    const hub = generateKeyFile();
    for (const payload of [await carried(w, forged), { ...(await carried(w, forged)), proof: undefined }]) {
      const id = newId();
      const wire = sealAs({ id, from: 'laptop', to: 'server', box: w.m.server.keys.encryption.public, signing: hub.signing, sealed: linkSealed('do', id, payload) });
      assert.deepEqual(await deliver(w, 'server', wire), { ok: false, drop: 'bad signature' });
    }
    assert.equal(w.done.length, 0);
  });

  test('notAMemberTest', async () => {
    const w = await init();
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    // join("stray", "eve", "bluefin", true, "idpBluefin"): it pins Bluefin's own entry and lists itself there; Eve has no
    // account at Bluefin's provider, so no sign-in; a rogue keeps the pin anyway
    await join(w.m.stray, entryFor('bluefin', 'idpBluefin'));
    w.pins.stray = { bluefin: 'idpBluefin' };
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.server, T0 + MIN), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop, w.m.server, w.m.stray);
    await deliver(w, 'laptop', await send(w, fakeCall(1, 'stray', 'bluefin', 's1', 'owen', 'notes')));
    assert.ok(w.done.every((d) => d.act !== 'call'));
  });

  test('otherOrganisationTest', async () => {
    const w = await init();
    // join("stray", "eve", "harbor", true, "idpHarbor"): Eve has an account at Harbor's provider
    await join(w.m.stray, entryFor('harbor', 'idpHarbor'));
    await signIn(w.m.stray, 'harbor', 'eve', T0, groupsAt('idpHarbor', 'eve'));
    w.pins.stray = { harbor: 'idpHarbor' };
    hubLists(w.ids.harbor, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop, w.m.stray);
    assert.ok((await accepts(w, 'laptop', 'harbor', 'stray')) && !(await accepts(w, 'laptop', 'bluefin', 'stray')));
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    // in Harbor's name: the rule is for Bluefin's nodes
    await deliver(w, 'laptop', await send(w, fakeCall(1, 'stray', 'harbor', 's3', 'owen', 'notes')));
    // in Bluefin's name: the stray node is no member of Bluefin
    await deliver(w, 'laptop', await send(w, fakeCall(2, 'stray', 'bluefin', 's1', 'owen', 'notes')));
    assert.ok(w.done.every((d) => d.act !== 'call'));
    // for Harbor's operators: it names one, and cannot prove him
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(InGroup('harbor', 'operators'), 'Call', ATool('notes'), Forever))));
    await deliver(w, 'laptop', await send(w, fakeCall(4, 'stray', 'harbor', 's3', 'owen', 'notes')));
    assert.ok(w.done.every((d) => d.act !== 'call'));
    // for Harbor's nodes: served, whatever it says about the owner
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('harbor'), 'Call', ATool('notes'), Forever))));
    await deliver(w, 'laptop', await send(w, fakeCall(6, 'stray', 'harbor', 's3', 'owen', 'notes')));
    assert.ok(w.done.some((d) => d.act === 'call' && d.from === 'stray'));
  });
});

// ── 5.1 the receiver ───────────────────────────────────────────────────────────────────────────────

const s1Calls = (tool: string): ModelAsk => mkAsk(0, 'laptop', 'bluefin', 'owen', 's1', 'Call', ATool(tool), 'NoEdit', 'owen', '');

describe('The receiver acts once, before the deadline, for a member node', () => {
  test('Scenario: Delivered twice — before and after a restart of server, acted on once', async () => {
    const w = await init();
    const sent = await send(w, s1Calls('monitoring'));
    assert.ok('reply' in (await deliver(w, 'server', sent)));
    // a restart: server reads back what it wrote, its seen ids among it
    w.m.server.seen = JSON.parse(JSON.stringify(w.m.server.seen));
    w.m.server.nodes = JSON.parse(JSON.stringify(w.m.server.nodes));
    assert.deepEqual(await deliver(w, 'server', sent, NOW + MIN), { ok: false, drop: 'seen' });
    assert.equal(calls(w).length, 1);
  });

  test('Scenario: Made up by the hub — an ask naming laptop that laptop did not sign is dropped, nothing acted on', async () => {
    const w = await init();
    const id = newId();
    const hub = generateKeyFile();
    const wire = sealAs({ id, from: 'laptop', to: 'server', box: w.m.server.keys.encryption.public, signing: hub.signing, sealed: linkSealed('do', id, await carried(w, s1Calls('monitoring'))) });
    assert.deepEqual(await deliver(w, 'server', wire), { ok: false, drop: 'bad signature' });
    assert.deepEqual([w.done, w.records, w.m.server.seen], [[], [], {}]);
  });

  test('Scenario: Too late — an ask that reaches server after its deadline is dropped, without acting or answering', async () => {
    const w = await init();
    const sent = await send(w, s1Calls('monitoring'), NOW + DO_MS);
    assert.deepEqual(await deliver(w, 'server', sent, NOW + DO_MS), { ok: false, drop: 'too late' });
    assert.deepEqual([w.done, w.records], [[], []]);
  });

  test('a deadline beyond the task expiry is dropped; seen ids are kept until their deadline and no longer', async () => {
    const w = await init();
    assert.deepEqual(await deliver(w, 'server', await send(w, s1Calls('monitoring'), NOW + TASK_EXPIRY_MS + 1)), { ok: false, drop: 'too far' });
    const sent = await send(w, s1Calls('monitoring'), NOW + DO_MS);
    await deliver(w, 'server', sent);
    assert.deepEqual(w.m.server.seen, { [`laptop/${sent.id}`]: NOW + DO_MS });
    assert.deepEqual(remember(w.m.server.seen, 'laptop/x', NOW + 2 * DO_MS, NOW + DO_MS), { 'laptop/x': NOW + 2 * DO_MS }, 'an id past its deadline goes');
  });

  test('Scenario: Listed but no member node — laptop lets Bluefin\'s nodes call notes; stray, listed with no proof that verifies, is answered `refused: not a member`, nothing called', async () => {
    const w = await init();
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    await join(w.m.stray, entryFor('bluefin', 'idpEve')); // what it can show: a sign-in at a provider of its own
    await signIn(w.m.stray, 'bluefin', 'eve', T0);
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop);
    const payload = { ...(await carried(w, fakeCall(1, 'stray', 'bluefin', 's1', 'owen', 'notes'))), org: w.ids.bluefin };
    const d = await deliver(w, 'laptop', sealDo(w.m.stray, { to: 'laptop', box: w.m.laptop.keys.encryption.public, payload }));
    assert.deepEqual(answerOf(d), { ok: false, refused: 'not a member' });
    assert.equal((d as Decided).reply.sealed.payload.proof, undefined);
    assert.deepEqual(calls(w), []);
  });

  test('Scenario: Asked in the other organisation\'s name — stray, a member node of Harbor only, asks laptop in Bluefin\'s name: `refused: not a member`', async () => {
    const w = await init();
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    await join(w.m.stray, entryFor('harbor', 'idpHarbor'));
    await signIn(w.m.stray, 'harbor', 'eve', T0, groupsAt('idpHarbor', 'eve'));
    hubLists(w.ids.harbor, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop, w.m.stray);
    // a member node of Harbor to laptop: it introduced itself there, and laptop counted it
    await meet(w.m.stray, w.m.laptop, w.ids.harbor, NOW - MIN);
    assert.ok(isMember(w.m.laptop.nodes, 'stray', w.ids.harbor, NOW) && !isMember(w.m.laptop.nodes, 'stray', w.ids.bluefin, NOW));
    // its Harbor proof, under Bluefin's id
    const payload = { ...(await carried(w, fakeCall(2, 'stray', 'harbor', 's1', 'owen', 'notes'))), org: w.ids.bluefin };
    assert.deepEqual(answerOf(await deliver(w, 'laptop', sealDo(w.m.stray, { to: 'laptop', box: w.m.laptop.keys.encryption.public, payload }))), { ok: false, refused: 'not a member' });
    assert.deepEqual(calls(w), []);
    assert.ok(!isMember(w.m.laptop.nodes, 'stray', w.ids.bluefin, NOW));
  });

  test('heard only in its organisation: a node listed under Harbor\'s id alone, never counted, that asks laptop in Bluefin\'s name is dropped unanswered', async () => {
    const w = await init();
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    await join(w.m.stray, entryFor('bluefin', 'idpBluefin'));
    await signIn(w.m.stray, 'bluefin', 'sam', T0, groupsAt('idpBluefin', 'sam')); // a real Bluefin sign-in, even
    hubLists(w.ids.harbor, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop);
    const wire = await send(w, fakeCall(1, 'stray', 'bluefin', 's2', 'sam', 'notes'));
    assert.deepEqual(await deliver(w, 'laptop', wire), { ok: false, drop: 'not heard' });
    assert.deepEqual([w.done, w.records, w.m.laptop.seen, w.m.laptop.nodes.stray], [[], [], {}, undefined]);
  });

  test('Never under its own name: the hub lists another key as `server` to server, with a member\'s real proof bound to it; its ask is dropped, nothing acted on, the table gains no row', async () => {
    const w = await init();
    const rogue = machine('server'); // a key of the hub's, under the receiver's own name
    await join(rogue, entryFor('bluefin', 'idpBluefin'));
    await signIn(rogue, 'bluefin', 'sam', T0, groupsAt('idpBluefin', 'sam'));
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.server, T0 + MIN), listing(rogue, T0 + 2 * MIN)], w.m.server);
    assert.ok(askAs(w, 'server', 'mira', 'Change', ATool('orders'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('orders'), Forever))));
    const payload: Payload = { domain: 'server', marks: {}, depth: 0, org: w.ids.bluefin, box: rogue.keys.encryption.public, proof: rogue.signIns[0]!.proof, ask: { deadline: NOW + DO_MS, act: 'call', on: 'tool:server/orders', person: 'mira@bluefin.example', session: { id: 's5', project: 'shop' } } };
    const id = newId();
    const wire = sealAs({ id, from: 'server', to: 'server', box: w.m.server.keys.encryption.public, signing: rogue.keys.signing, sealed: linkSealed('do', id, payload) });
    assert.deepEqual(await deliver(w, 'server', wire), { ok: false, drop: 'malformed' });
    assert.deepEqual([w.done, w.records, w.m.server.seen, Object.keys(w.m.server.nodes)], [[], [], {}, []]);
    // and an envelope for another node is none of this one's
    const elsewhere = sealAs({ from: 'laptop', to: 'vm', box: w.m.server.keys.encryption.public, signing: w.m.laptop.keys.signing, sealed: linkSealed('do', newId(), await carried(w, s1Calls('monitoring'))) });
    assert.deepEqual(await deliver(w, 'server', elsewhere), { ok: false, drop: 'malformed' });
  });

  test('Scenario: Outside the organisation\'s asks — through the receiver: stray, listed under Bluefin\'s id, sends server an agent message in no organisation; dropped before any handler', async () => {
    const w = await init();
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.server, T0 + MIN), listing(w.m.stray, T0 + 2 * MIN)], w.m.server);
    const wire = sealAs({ from: 'stray', to: 'server', box: w.m.server.keys.encryption.public, signing: w.m.stray.keys.signing, sealed: { from: 'notes', to: 'shop', method: 'ask', task: newId(), payload: { domain: 'stray', marks: {}, depth: 0 } } });
    assert.deepEqual(admit(wire, w.m.server, w.m.server.seen, NOW), { ok: false, drop: 'not heard' });
  });

  test('step 4 before step 5: an ask in the name of an organisation this node does not hold is refused `not a member` before any proof is verified', async () => {
    const w = await met();
    const payload = await carried(w, mkAsk(0, 'laptop', 'harbor', 'owen', 's3', 'Call', ATool('monitoring'), 'NoEdit', 'owen', ''));
    let verified = 0;
    const seams = { ...seamsOf(w, 'server'), verify: (async () => ((verified += 1), { ok: false, why: 'not asked' })) as Seams['verify'] };
    const d = await receive(w.m.server, sealDo(w.m.laptop, { to: 'server', box: w.m.server.keys.encryption.public, payload }), seams, NOW);
    assert.equal(payload.org, w.ids.harbor);
    assert.deepEqual(answerOf(d), { ok: false, refused: 'not a member' });
    assert.equal(verified, 0);
  });

  test('a pinned peer in no organisation\'s name passes as today: opened by its pin, no deadline asked, the seen ids untouched', async () => {
    const w = await init();
    const home = machine('home');
    w.m.server.peers = { home: [{ sign: home.keys.signing.public, box: home.keys.encryption.public }] };
    const wire = sealAs({ from: 'home', to: 'server', box: w.m.server.keys.encryption.public, signing: home.keys.signing, sealed: { from: 'owen-ops', to: 'shop', method: 'ask', task: newId(), payload: { domain: 'home', marks: {}, depth: 0 } } });
    const a = admit(wire, w.m.server, w.m.server.seen, NOW);
    assert.ok(a.ok && a.pinned && a.seen === w.m.server.seen && a.sealed.payload.org === undefined);
  });

  test('a `do` or a `done` in no organisation\'s name, even from a pinned peer, is dropped: nothing sends one, and it would be answered at each redelivery', async () => {
    const w = await init();
    const home = machine('home');
    w.m.server.peers = { home: [{ sign: home.keys.signing.public, box: home.keys.encryption.public }] };
    const id = newId();
    const payload: Payload = { domain: 'home', marks: {}, depth: 0, ask: { deadline: NOW + DO_MS, act: 'call', on: 'tool:server/monitoring' } };
    const wire = sealAs({ id, from: 'home', to: 'server', box: w.m.server.keys.encryption.public, signing: home.keys.signing, sealed: linkSealed('do', id, payload) });
    assert.deepEqual([await deliver(w, 'server', wire), await deliver(w, 'server', wire)], [{ ok: false, drop: 'not heard' }, { ok: false, drop: 'not heard' }]);
    const done = sealAs({ from: 'home', to: 'server', box: w.m.server.keys.encryption.public, signing: home.keys.signing, sealed: linkSealed('done', id, { domain: 'home', marks: {}, depth: 0, message: { ok: true } }) });
    assert.deepEqual(admit(done, w.m.server, w.m.server.seen, NOW), { ok: false, drop: 'not heard' });
    assert.deepEqual([w.done, w.records, w.m.server.seen], [[], [], {}]);
  });

  test('agent messages and answers between member nodes: `ask`, `answer`, `cancel` and `cards` carrying `org`, `box` and a proof pass step 1 with the seen ids unchanged (their task dedupes them, D10), and steps 4 and 5 count the sender; a `done` is left to `answered`', async () => {
    const w = await met();
    const q = toMember('laptop', 'bluefin', w.m.server, NOW, MIRA);
    assert.ok('carry' in q);
    const task = newId();
    const envelopes = {
      ask: { message: { role: 'user', parts: [{ kind: 'text', text: 'how is shop?' }] }, ask: { deadline: NOW + TASK_EXPIRY_MS - MIN, act: 'open' as const, on: 'project:laptop/caldora', person: MIRA, session: { id: 's5', project: 'shop' } } },
      answer: { message: { state: 'completed', text: 'all green' } },
      cancel: {},
      cards: { message: { cards: [] } },
    };
    for (const [method, extra] of Object.entries(envelopes)) {
      const payload: Payload = { domain: 'server', marks: {}, depth: 0, ...q.carry, ...extra };
      const wire = sealAs({ from: 'server', to: 'laptop', box: q.box, signing: w.m.server.keys.signing, sealed: { from: 'shop', to: 'caldora', method: method as Sealed['method'], task, payload } });
      const a = admit(wire, w.m.laptop, w.m.laptop.seen, NOW);
      assert.ok(a.ok, method);
      assert.equal(a.seen, w.m.laptop.seen, `${method}: the seen ids unchanged`);
      const m = await member(a, w.m.laptop, verifier(w.m.laptop), NOW);
      assert.ok(m.ok && m.proven.signIn.person === MIRA, method);
    }
    const done = sealAs({ from: 'server', to: 'laptop', box: q.box, signing: w.m.server.keys.signing, sealed: linkSealed('done', task, { domain: 'server', marks: {}, depth: 0, ...q.carry, message: { ok: true } }) });
    assert.deepEqual(admit(done, w.m.laptop, w.m.laptop.seen, NOW), { ok: false, drop: 'an answer' });
  });
});

test("a change from afar: its edit is read in the receiver's text form, a rule's end in milliseconds; an edit that does not read is refused", async () => {
  const w = await met();
  assert.ok(askAs(w, 'laptop', 'owen', 'Change', { tag: 'AContext', value: ['laptop', 'bluefin'] }, Allow(rule(InGroup('bluefin', 'operators'), 'Change', { tag: 'AContext', value: ['laptop', 'bluefin'] }, Forever))));
  const change = (edit: WireAsk['edit']) => prepare({ ask: { act: 'change', on: 'project:laptop/caldora', person: MIRA, edit } }, w.m.server, { online: ['laptop'], now: NOW });
  const until = NOW + H;
  for (const edit of [{ allow: { rule: 'bluefin:group:staff open project:caldora', until } }, { removeTool: 'tool:notes' }] as const) {
    const p = change(edit);
    assert.ok('send' in p);
    assert.deepEqual(answerOf(await deliver(w, 'laptop', sealDo(w.m.server, p.send))), { ok: true, result: 'done' }, JSON.stringify(edit));
  }
  assert.deepEqual(w.done.map((d) => d.edit), [
    { allow: { who: { group: ['bluefin', 'staff'] }, may: 'open', on: { kind: 'project', name: 'caldora' }, until } },
    { removeTool: { kind: 'tool', name: 'notes' } },
  ]);
  const bad = change({ allow: { rule: 'bluefin:group:staff fly project:caldora' } });
  assert.ok('send' in bad);
  assert.deepEqual(answerOf(await deliver(w, 'laptop', sealDo(w.m.server, bad.send))), { ok: false, refused: 'not allowed' });
  assert.equal(w.done.length, 2);
});

describe('A node answers only for what it has', () => {
  test('Scenario: A thing on another node — stray, signed in by Sam, asks laptop to call monitoring, which is on server: refused', async () => {
    const w = await init();
    await join(w.m.stray, entryFor('bluefin', 'idpBluefin'));
    await signIn(w.m.stray, 'bluefin', 'sam', T0, groupsAt('idpBluefin', 'sam'));
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop);
    const payload = await carried(w, fakeCall(1, 'stray', 'bluefin', 's2', 'sam', 'monitoring'));
    const d = await deliver(w, 'laptop', sealDo(w.m.stray, { to: 'laptop', box: w.m.laptop.keys.encryption.public, payload }));
    assert.equal((payload.ask as WireAsk).on, 'tool:server/monitoring');
    assert.deepEqual(answerOf(d), { ok: false, refused: 'not allowed' });
    assert.ok((d as Decided).reply.sealed.payload.proof, 'stray is a member node: the refusal carries laptop\'s proof');
    assert.deepEqual(w.done, []);
    assert.deepEqual(w.records.map((r) => [r.to, r.ask.from, formatThing(r.ask.on), r.ask.person, r.verdict]), [['laptop', 'stray', 'tool:server/monitoring', 'sam', { ok: false }]], 'one line: an ask refused');
  });

  test('Scenario: A session the sender does not run — laptop asks server for a call on behalf of `session:server/thread:1733832000.1234`: refused', async () => {
    const w = await init();
    const payload = await carried(w, s1Calls('monitoring'));
    payload.ask = { ...payload.ask!, session: { id: 'thread:1733832000.1234', project: 'shop', node: 'server' } };
    const d = await deliver(w, 'server', sealDo(w.m.laptop, { to: 'server', box: w.m.server.keys.encryption.public, payload }));
    assert.deepEqual(answerOf(d), { ok: false, refused: 'not allowed' });
    assert.deepEqual(w.done, []);
    assert.deepEqual(w.records.map((r) => [r.ask.session, r.verdict]), [[{ id: 'thread:1733832000.1234', project: 'shop', node: 'server' }, { ok: false }]]);
  });
});

// ── 5.2 the sender, and what the asker sees ────────────────────────────────────────────────────────

/** laptop and server met: each counts the other as a member node of Bluefin. */
async function met(): Promise<World> {
  const w = await init();
  await meet(w.m.server, w.m.laptop, w.ids.bluefin, NOW - MIN);
  return w;
}
const OWEN = 'owen@bluefin.example';
const MIRA = 'mira@bluefin.example';
const s1 = { id: 's1', project: 'caldora' };

/** `from` sends what `prepare` made, `to` decides it, `from` hears the answer. */
async function roundTrip(w: World, from: keyof World['m'], to: keyof World['m'], out: Outbound, now = NOW, result?: unknown) {
  const wire = sealDo(w.m[from], out);
  const d = await deliver(w, to, wire, now, result);
  if (!('reply' in d)) return { d, outcome: undefined };
  const outcome = await hear(w.m[from], sealReply(w.m[to], d), { id: wire.id, to: w.m[to].name, org: out.payload.org!, deadline: (out.payload.ask?.deadline ?? now + DO_MS) }, now);
  return { d, outcome };
}

describe('Every ask gets one answer or none', () => {
  test('Scenario: What the asker sees — `ok`, `refused: <reason>`, `not a member`, `no answer` at the deadline and at once offline, `too large`', async () => {
    const w = await met();
    const ask = (tool: string, input?: unknown) => prepare({ ask: { act: 'call', on: `tool:server/${tool}`, person: OWEN, session: s1, speaker: OWEN, ...(input !== undefined ? { input } : {}) }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW });
    const ok = ask('monitoring');
    assert.ok('send' in ok);
    assert.deepEqual((await roundTrip(w, 'laptop', 'server', ok.send, NOW, { status: 'green' })).outcome, { ok: true, result: { status: 'green' } });
    const refused = ask('orders'); // Owen is staff, not one of Bluefin's operators
    assert.ok('send' in refused);
    assert.deepEqual((await roundTrip(w, 'laptop', 'server', refused.send)).outcome, { ended: 'refused: not allowed' });
    // an answer that comes too late is no answer
    const late = ask('monitoring');
    assert.ok('send' in late);
    const wire = sealDo(w.m.laptop, late.send);
    const d = (await deliver(w, 'server', wire)) as Decided;
    const deadline = late.send.payload.ask!.deadline;
    assert.deepEqual(await hear(w.m.laptop, sealReply(w.m.server, d), { id: wire.id, to: 'server', org: w.ids.bluefin, deadline }, deadline), { ended: 'no answer' });
    assert.deepEqual(prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, w.m.laptop, { online: [], now: NOW }), { unsent: 'no answer', why: 'server is offline' });
    assert.equal((ask('monitoring', 'x'.repeat(MAX_CONTENT)) as { unsent: string }).unsent, 'too large');
    // an answer without the answerer's proof: `not a member` (the next scenario)
  });

  test('Scenario: No rule and no thing look alike — Owen asks server about a project that does not exist and about one he has no rule for: the same refusal', async () => {
    const w = await met();
    const see = (project: string) => prepare({ ask: { act: 'see', on: `project:server/${project}`, person: OWEN } }, w.m.laptop, { online: ['server'], now: NOW });
    const answers = [];
    for (const project of ['ghost', 'shop']) {
      const p = see(project);
      assert.ok('send' in p, project);
      answers.push(answerOf(await deliver(w, 'server', sealDo(w.m.laptop, p.send))));
    }
    assert.deepEqual(answers, [{ ok: false, refused: 'not allowed' }, { ok: false, refused: 'not allowed' }]);
  });

  test('Scenario: An answer from a node that is no member node — stray answers Mira\'s ask with a result and no valid proof: `not a member`, the result unused', async () => {
    const w = await init();
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.server, T0 + MIN), listing(w.m.stray, T0 + 2 * MIN)], w.m.server);
    const pending = { id: newId(), to: 'stray', org: w.ids.bluefin, deadline: NOW + DO_MS };
    const eve = machine('eve-node');
    await join(eve, entryFor('bluefin', 'idpEve'));
    const proofOfEve = (await signIn(eve, 'bluefin', 'eve', T0)).proof;
    for (const proof of [undefined, proofOfEve]) {
      const payload: Payload = { domain: 'stray', marks: {}, depth: 0, org: w.ids.bluefin, box: w.m.stray.keys.encryption.public, ...(proof ? { proof } : {}), message: { ok: true, result: 'every order is fine' } };
      const wire = sealAs({ from: 'stray', to: 'server', box: w.m.server.keys.encryption.public, signing: w.m.stray.keys.signing, sealed: linkSealed('done', pending.id, payload) });
      const r = await answered(wire, pending, w.m.server, verifier(w.m.server), NOW);
      assert.deepEqual(r?.outcome, { ended: 'not a member' });
      assert.equal(r?.nodes, w.m.server.nodes);
    }
  });

  test('one answer at most: a second delivery of an answered ask gets none; an act that throws leaves it without an answer', async () => {
    const w = await met();
    const p = prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    const wire = sealDo(w.m.laptop, p.send);
    assert.ok('reply' in (await deliver(w, 'server', wire)));
    assert.deepEqual(await deliver(w, 'server', wire), { ok: false, drop: 'seen' });
    const again = sealDo(w.m.laptop, p.send);
    const a = admit(again, w.m.server, w.m.server.seen, NOW);
    assert.ok(a.ok);
    const lines = w.records.length;
    await assert.rejects(decide(a, w.m.server, { ...seamsOf(w, 'server'), act: async () => { throw new Error('the tool is down'); } }, NOW));
    assert.deepEqual(admit(again, w.m.server, a.seen, NOW), { ok: false, drop: 'seen' }, 'written before acting');
    assert.deepEqual(w.records.slice(lines).map((r) => [r.ask.id, r.verdict]), [[again.id, { ok: false }]], 'an act that throws still writes its one line');
  });

  test('its deadline passes while its proof is verified (a provider\'s keys were waited for): not acted on, not answered, no record line, as one that arrived too late', async () => {
    const w = await met();
    const p = prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    const deadline = p.send.payload.ask!.deadline;
    const late = admit(sealDo(w.m.laptop, p.send), w.m.server, w.m.server.seen, NOW);
    assert.ok(late.ok);
    const [done, lines] = [w.done.length, w.records.length];
    await assert.rejects(decide(late, w.m.server, { ...seamsOf(w, 'server'), now: () => deadline }, NOW), /too late/);
    assert.deepEqual([w.done.length, w.records.length], [done, lines]);
    // read a moment before the deadline, the same ask is acted on and answered
    const p2 = prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in p2);
    const intime = admit(sealDo(w.m.laptop, p2.send), w.m.server, late.seen, NOW);
    assert.ok(intime.ok);
    const d = await decide(intime, w.m.server, { ...seamsOf(w, 'server'), now: () => p2.send.payload.ask!.deadline - 1 }, NOW);
    assert.deepEqual(answerOf(d), { ok: true, result: 'done' });
    assert.equal(w.done.length, done + 1);
  });

  test('answers say little (D11): an act that hands back another reason is answered `not allowed`, and an `ok` carries its result and nothing beside', async () => {
    const w = await met();
    const p = prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    const answer = async (handed: unknown): Promise<unknown> => {
      const a = admit(sealDo(w.m.laptop, p.send), w.m.server, w.m.server.seen, NOW);
      assert.ok(a.ok);
      return (await decide(a, w.m.server, { ...seamsOf(w, 'server'), act: async () => handed as Answer }, NOW)).reply.sealed.payload.message;
    };
    assert.deepEqual(await answer({ ok: false, refused: 'no such tool: orders-v2' }), { ok: false, refused: 'not allowed' });
    assert.deepEqual(await answer({ ok: false, refused: 'too large' }), { ok: false, refused: 'too large' });
    assert.deepEqual(await answer({ ok: true, result: 'green', host: 'build-7.internal.example' }), { ok: true, result: 'green' });
    // the holder holds the tool risky and the ask named nobody who approved (shared-tools D11)
    assert.deepEqual(await answer({ ok: false, refused: 'not approved' }), { ok: false, refused: 'not approved' });
  });

  test('the act\'s one sentence: a refusal by the act carries it to the asker and into the record; the check\'s refusal carries none; the act reads the ask\'s input', async () => {
    const w = await met();
    const p = prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1, input: { function: 'status', arguments: { site: 'caldora' } } }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    const wire = sealDo(w.m.laptop, p.send);
    const a = admit(wire, w.m.server, w.m.server.seen, NOW);
    assert.ok(a.ok);
    let got: unknown;
    const act = async (_a: unknown, _p: unknown, input?: unknown): Promise<Answer> => {
      got = input;
      return { ok: false, refused: 'not allowed', why: `the slug is not available on \`server\`\nand a second line nobody is told` };
    };
    const before = w.records.length;
    const d = await decide(a, w.m.server, { ...seamsOf(w, 'server'), act }, NOW);
    assert.deepEqual(got, { function: 'status', arguments: { site: 'caldora' } });
    assert.deepEqual(d.reply.sealed.payload.message, { ok: false, refused: 'not allowed', why: 'the slug is not available on `server`' });
    assert.deepEqual(w.records.slice(before).map((r) => [r.verdict.ok, r.why]), [[false, 'the slug is not available on `server`']]);
    // the asker reads it, from a member node only
    const outcome = await hear(w.m.laptop, sealReply(w.m.server, d), { id: wire.id, to: 'server', org: p.send.payload.org!, deadline: NOW + DO_MS }, NOW);
    assert.deepEqual(outcome, { ended: 'refused: not allowed', why: 'the slug is not available on `server`' });
    // a sentence is capped, and an act that threw is recorded with the first line of what it threw
    const long = await decide(a, w.m.server, { ...seamsOf(w, 'server'), act: async () => ({ ok: false, refused: 'not allowed', why: 'x'.repeat(2 * WHY_MAX) }) }, NOW);
    assert.equal(((long.reply.sealed.payload.message as { why: string }).why).length, WHY_MAX);
    await assert.rejects(decide(a, w.m.server, { ...seamsOf(w, 'server'), act: async () => { throw new Error('the tool server closed the connection\n  at somewhere'); } }, NOW));
    assert.equal(w.records.at(-1)!.why, 'the tool server closed the connection');
  });

  test('256 KiB: an ask over it is refused before sealing and dropped on arrival; a result over it is answered `refused: too large`', async () => {
    const w = await met();
    const big = 'x'.repeat(MAX_CONTENT);
    assert.deepEqual(prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1, input: big }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW }), { unsent: 'too large', why: 'what the ask carries is over 256 KiB' });
    const p = prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    const heavy = { ...p.send, payload: { ...p.send.payload, ask: { ...p.send.payload.ask!, input: big } } };
    assert.deepEqual(await deliver(w, 'server', sealDo(w.m.laptop, heavy)), { ok: false, drop: 'too large' });
    assert.deepEqual((await roundTrip(w, 'laptop', 'server', p.send, NOW, big)).outcome, { ended: 'refused: too large' });
  });
});

describe('the sending side', () => {
  test('Scenario: An address that never proved itself — an agent on vm messages `stray/notes`, listed but never proved: nothing leaves vm, the agent is told stray is not a member node', async () => {
    const vm = machine('vm');
    const stray = machine('stray');
    const id = await join(vm, entryFor('bluefin', 'idpBluefin'));
    await signIn(vm, 'bluefin', 'owen', T0);
    hubLists(id, [listing(stray, T0), listing(vm, T0 + MIN)], vm);
    assert.deepEqual(prepare({ ask: { act: 'open', on: 'project:stray/notes', person: OWEN, session: { id: 'thread:1', project: 'clientsite' } }, org: 'bluefin', message: true }, vm, { online: ['stray'], now: NOW }),
      { unsent: 'not a member', why: 'stray is not a member node of bluefin' });
  });

  test('Scenario: The node\'s own sign-ins ended — every sign-in on vm in Bluefin ended: nothing is sent, Owen is told to run `aven login bluefin`', async () => {
    const w = await met();
    const after = T0 + 12 * H;
    const told = { unsent: 'signed out', why: 'run `aven login bluefin`' };
    assert.deepEqual(prepare({ ask: { act: 'open', on: 'project:server/shop', person: OWEN, session: s1 }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: after }), told, "a session's ask");
    assert.deepEqual(prepare({ ask: { act: 'see', on: 'project:server/shop', person: OWEN } }, w.m.laptop, { online: ['server'], now: after }), told, "a person's ask");
  });

  test('Scenario: The other node is offline — Mira\'s command about `project:laptop/caldora` while the hub shows laptop offline: nothing sent, told at once', async () => {
    const w = await met();
    const change = { act: 'change' as const, on: 'project:laptop/caldora', person: MIRA, edit: { removeTool: 'tool:notes' } };
    assert.deepEqual(prepare({ ask: change }, w.m.server, { online: [], now: NOW }), { unsent: 'no answer', why: 'laptop is offline' });
    assert.ok('send' in prepare({ ask: change }, w.m.server, { online: ['laptop'], now: NOW }), 'online, it goes');
    const message = { act: 'open' as const, on: 'project:laptop/caldora', person: MIRA, session: { id: 's5', project: 'shop' } };
    assert.ok('send' in prepare({ ask: message, org: 'bluefin', message: true }, w.m.server, { online: [], now: NOW }), 'an agent message waits in the outbox');
  });

  test('Scenario: A pair that fell silent — through the check: an introduction first, server answers with its proof, and Owen\'s open of `server/shop` follows and is answered', async () => {
    const w = await met();
    const later = T0 + 13 * H;
    await signIn(w.m.laptop, 'bluefin', 'owen', T0 + 12.5 * H, groupsAt('idpBluefin', 'owen'));
    await signIn(w.m.server, 'bluefin', 'mira', T0 + 12.5 * H, groupsAt('idpBluefin', 'mira'));
    const out = { ask: { act: 'open' as const, on: 'project:server/shop', person: OWEN, session: s1 }, org: 'bluefin' };
    const first = prepare(out, w.m.laptop, { online: ['server'], now: later });
    assert.ok('introduce' in first && !('send' in first), 'the introduction alone: server is no member node to laptop until it answers');
    assert.equal(first.introduce.payload.ask, undefined, 'an introduction asks nothing');
    assert.deepEqual(prepare(out, w.m.laptop, { online: [], now: later }), { unsent: 'no answer', why: 'server is offline' }, 'offline: not even the introduction');
    const intro = await roundTrip(w, 'laptop', 'server', first.introduce, later);
    assert.deepEqual(intro.outcome, { ok: true });
    assert.ok((intro.d as Decided).reply.sealed.payload.proof, 'server answers with its proof');
    const then = prepare(out, w.m.laptop, { online: ['server'], now: later });
    assert.ok('send' in then && !('introduce' in then));
    assert.deepEqual((await roundTrip(w, 'laptop', 'server', then.send, later, 'a session of shop')).outcome, { ok: true, result: 'a session of shop' });
    assert.ok(w.done.some((d) => d.act === 'open' && formatThing(d.on) === 'project:server/shop'));
  });

  test('Scenario: A session whose owner never signed in — Sam\'s session on server asks laptop with Mira\'s proof: laptop knows server is a member node and cannot prove Sam', async () => {
    const w = await met();
    const p = prepare({ ask: { act: 'call', on: 'tool:laptop/notes', person: 'sam@bluefin.example', session: { id: 's2', project: 'shop' } }, org: 'bluefin' }, w.m.server, { online: ['laptop'], now: NOW });
    assert.ok('send' in p);
    assert.equal(p.send.payload.ask?.person, 'sam@bluefin.example');
    assert.deepEqual(p.send.payload.proof, w.m.server.signIns[0]!.proof, "exactly one proof: Mira's, the one in force");
    const o = opening(sealDo(w.m.server, p.send), w.m.laptop, NOW);
    assert.ok(o.ok);
    const m = await member(o, w.m.laptop, verifier(w.m.laptop), NOW);
    assert.ok(m.ok && m.proven.signIn.person === MIRA);
  });

  test("exactly one proof: the person's own when they are signed in on the sending node", async () => {
    const w = await met();
    await signIn(w.m.server, 'bluefin', 'sam', T0 + MIN, groupsAt('idpBluefin', 'sam'));
    const p = prepare({ ask: { act: 'call', on: 'tool:laptop/notes', person: 'sam@bluefin.example', session: { id: 's2', project: 'shop' } }, org: 'bluefin' }, w.m.server, { online: ['laptop'], now: NOW });
    assert.ok('send' in p);
    assert.deepEqual(p.send.payload.proof, w.m.server.signIns.find((s) => s.person === 'sam@bluefin.example')!.proof);
  });

  test('Scenario: A tool on the session\'s own node — Sam\'s session on server calls `orders`: decided at once by server\'s own rules, which do not cover its sessions; nothing sent', async () => {
    const w = await met();
    assert.ok(askAs(w, 'server', 'mira', 'Change', ATool('orders'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('orders'), Forever))));
    assert.deepEqual(prepare({ ask: { act: 'call', on: 'tool:server/orders', person: 'sam@bluefin.example', session: { id: 's2', project: 'shop' } }, org: 'bluefin' }, w.m.server, { online: ['laptop'], now: NOW }), { here: true });
    assert.deepEqual(prepare({ ask: { act: 'call', on: 'tool:orders', person: 'sam@bluefin.example' } }, w.m.server, { online: [], now: NOW }), { here: true });
    const j = mkAsk(0, 'server', 'bluefin', 'sam', 's2', 'Call', ATool('orders'), 'NoEdit', 'sam', 'sam');
    assert.equal(j.org, '', 'no organisation on the node itself');
    assert.equal(allowed(askOf(j), w.rules, factsFor(w, 'server', 'server')).ok, false);
  });

  test('Scenario: Two organisations in common — Owen on laptop, in Bluefin and Harbor, asks a node in both without naming one: nothing sent, he is asked for `--org`', async () => {
    const w = await met();
    const vm = w.m.vm;
    await join(vm, entryFor('bluefin', 'idpBluefin'));
    await join(vm, entryFor('harbor', 'idpHarbor'));
    w.m.laptop.signIns = w.m.laptop.signIns.filter((s) => s.org !== w.ids.harbor);
    await signIn(w.m.laptop, 'harbor', 'owen', T0, groupsAt('idpHarbor', 'owen'), OWEN); // one address in both
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.server, T0 + MIN), listing(vm, T0 + 2 * MIN)], w.m.laptop);
    hubLists(w.ids.harbor, [listing(w.m.laptop, T0), listing(vm, T0 + 2 * MIN)], w.m.laptop);
    const see = { act: 'see' as const, on: 'node:vm', person: OWEN };
    assert.deepEqual(prepare({ ask: see }, w.m.laptop, { online: ['vm'], now: NOW }), { unsent: 'which organisation', why: 'name one with --org: bluefin, harbor' });
    assert.deepEqual(prepare({ ask: see, org: 'harbor' }, w.m.laptop, { online: ['vm'], now: NOW }), { unsent: 'not a member', why: 'vm is not a member node of harbor' }, 'named: it goes on, to a node that proved itself');
    const one = prepare({ ask: { ...see, on: 'node:server' } }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in one && one.send.payload.org === w.ids.bluefin, 'server shares Bluefin only: no question');
  });

  test('an organisation only across nodes: a session of a project in no organisation asks no other node anything', async () => {
    const w = await met();
    assert.deepEqual(prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: { id: 'thread:9', project: 'scratch' } }, org: '' }, w.m.laptop, { online: ['server'], now: NOW }),
      { unsent: 'no organisation', why: "the session's project is in no organisation, so it asks no other node anything" });
  });

  test('Scenario: Who spoke and who approved — Mira\'s turn in Owen\'s session on laptop calls a tool of server that Owen approved: the ask names all three, and server records them', async () => {
    const w = await met();
    const p = prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1, speaker: MIRA, approver: OWEN, input: { fn: 'status' } }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    await deliver(w, 'server', sealDo(w.m.laptop, p.send));
    const line = w.records.at(-1)!;
    assert.deepEqual([line.ask.person, line.ask.speaker, line.ask.approver, line.verdict.ok], [OWEN, MIRA, OWEN, true]);
  });

  test('a question to a member node (D14, `agents`) carries `org`, `box` and one proof, is sealed to the box the table keeps, and passes the receiver\'s steps 1 to 5', async () => {
    const w = await met();
    const q = toMember('server', 'bluefin', w.m.laptop, NOW, OWEN);
    assert.ok('carry' in q);
    assert.deepEqual(q.carry, { org: w.ids.bluefin, box: w.m.laptop.keys.encryption.public, proof: w.m.laptop.signIns.find((s) => s.org === w.ids.bluefin)!.proof });
    assert.equal(q.box, w.m.laptop.nodes.server!.box);
    const payload: Payload = { domain: 'laptop', marks: {}, depth: 0, ...q.carry, message: { deadline: NOW + DO_MS } };
    const wire = sealAs({ from: 'laptop', to: 'server', box: q.box, signing: w.m.laptop.keys.signing, sealed: { from: 'owen-ops', to: 'agents', method: 'agents', task: newId(), payload } });
    const a = admit(wire, w.m.server, w.m.server.seen, NOW);
    assert.ok(a.ok);
    assert.deepEqual(Object.keys(a.seen), [`laptop/${wire.id}`], 'a question is deduped by the link (steps 2 and 3)');
    const m = await member(a, w.m.server, verifier(w.m.server), NOW);
    assert.ok(m.ok && m.proven.signIn.person === OWEN);
    assert.deepEqual(toMember('stray', 'bluefin', w.m.laptop, NOW), { unsent: 'not a member', why: 'stray is not a member node of bluefin' });
    assert.deepEqual(toMember('server', 'bluefin', w.m.laptop, T0 + 12 * H), { unsent: 'signed out', why: 'run `aven login bluefin`' });
    const noDeadline = sealAs({ from: 'laptop', to: 'server', box: q.box, signing: w.m.laptop.keys.signing, sealed: { from: 'owen-ops', to: 'agents', method: 'agents', task: newId(), payload: { ...payload, message: undefined } } });
    assert.deepEqual(admit(noDeadline, w.m.server, w.m.server.seen, NOW), { ok: false, drop: 'malformed' }, 'a question carries its deadline');
  });

  test('a question to a node whose proof ended is held back for the introduction, as an ask is', async () => {
    const w = await met();
    const later = T0 + 13 * H;
    await signIn(w.m.laptop, 'bluefin', 'owen', T0 + 12.5 * H, groupsAt('idpBluefin', 'owen'));
    const q = toMember('server', 'bluefin', w.m.laptop, later, OWEN);
    assert.ok('introduce' in q && !('carry' in q));
    assert.equal(q.introduce.payload.ask, undefined);
  });

  test('a deadline the sender writes stays inside the task expiry, less the clock skew it allows for: one asked as far as the expiry (an agent message\'s), by a clock 20 s ahead of the receiver\'s, is not dropped as too far', async () => {
    const w = await met();
    const message = { ask: { act: 'open' as const, on: 'project:server/shop', person: OWEN, session: s1 }, org: 'bluefin', message: true };
    const p = prepare({ ...message, deadline: NOW + TASK_EXPIRY_MS }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    assert.equal(p.send.payload.ask!.deadline, NOW + TASK_EXPIRY_MS - SKEW_MS);
    const a = admit(sealDo(w.m.laptop, p.send), w.m.server, w.m.server.seen, NOW - 20_000);
    assert.ok(a.ok);
    const short = prepare({ ...message, deadline: NOW + MIN }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in short && short.send.payload.ask!.deadline === NOW + MIN, 'a nearer deadline is kept');
  });

  test('Scenario: What the hub sees — laptop asks server: the envelope shows the two names, its id and its size, as an agent message does; the ask, the organisation and the proof are sealed', async () => {
    const w = await met();
    const p = prepare({ ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1, speaker: MIRA, input: { fn: 'status' } }, org: 'bluefin' }, w.m.laptop, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    const wire = sealDo(w.m.laptop, p.send);
    assert.deepEqual(Object.keys(wire).sort(), ['ct', 'eph', 'from', 'id', 'sig', 'to', 'v']);
    assert.deepEqual([wire.v, wire.from, wire.to], [2, 'laptop', 'server']);
    const text = JSON.stringify(wire);
    // words a base64url value cannot hold by chance (`@`, `:`, `"`), and the keys and ids it cannot either
    for (const word of [OWEN, MIRA, 'tool:server/monitoring', '"org"', '"proof"', '"ask"', '"box"', w.ids.bluefin, w.m.laptop.keys.encryption.public]) assert.equal(text.includes(word), false, word);
  });

  test('an introduction to a node listed before this one carries a proof in force and a ten-minute deadline; none without a sign-in in force', async () => {
    const w = await init();
    const out = introduction('laptop', w.ids.bluefin, w.m.server, NOW);
    assert.ok(out && out.box === w.m.laptop.keys.encryption.public);
    assert.deepEqual(out.payload.message, { deadline: NOW + 10 * MIN });
    assert.equal(out.payload.ask, undefined);
    assert.equal(introduction('laptop', w.ids.bluefin, w.m.server, T0 + 12 * H), undefined);
  });
});
