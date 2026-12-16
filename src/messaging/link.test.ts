// The link between nodes (OpenSpec `node-login`, tasks 5.1, 5.2, 10.7 and 10.9): the receiver's order and the sending side.
//
// Over the model's cast (src/fixtures/model/cast.ts) on nodes that seal real envelopes, show admissions their
// organisations' keys signed and carry real proofs (src/fixtures/messaging/nodes.ts): laptop holds Bluefin and Harbor,
// server holds Bluefin; Owen is signed in on laptop in both, Mira on server in Bluefin; both are listed under Bluefin's
// id, laptop under Harbor's. `init` is before the two met; after `met` each counts the other as a member node. The
// receiver verifies a person with block 2's `personBy` and decides with block 3's `allowed` and `fits`; about the asking
// node its facts hold what the ask showed and nothing more. The kernel's facts keep the model's time (rules since 0, no
// end); the link's clock is milliseconds. The stories of openspec/model/stories.qnt that the design's table names for
// the link carry their names, steps and expectations: the hub's `sent` is an envelope the sending node signed, `forged`
// one signed by any other key; a rogue node writes the asks it likes, and a session it names as its own.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { allowed, beforeAsking, fits, formatThing, stamp, type Ask, type Facts, type Rule, type Verdict } from '../rules.js';
import {
  ATool, Allow, Forever, InGroup, NodesOf, Risky, askOf, factsOf, groupsAt, hostOf, mkAsk, nodeOf, orgOf, ownerOf,
  admissions0, pins0, plugged0, projectOf, rule, ruleOf, rules0, thingOf, type ModelAction, type ModelAsk, type ModelEdit, type ModelState, type ModelThing,
} from '../fixtures/model/cast.js';
import {
  H, MIN, T0, asking, codeOf, hear, hubLists, introductionsOnly, join, listing, machine, meet, newId, orgFor, receive, sealAs, sealDo, sealReply, signIn, take, verify, type Machine,
} from '../fixtures/messaging/nodes.js';
import { testOrg } from '../fixtures/org/orgs.js';
import type { Proven } from '../org/proof.js';
import { TASK_EXPIRY_MS } from './expiry.js';
import { generateKeyFile } from './seal.js';
import { formatNodeThing, type NodeThing, type Payload, type Sealed, type WireAsk } from './protocol.js';
import { isMember } from './nodes.js';
import {
  DO_MS, MAX_CONTENT, SKEW_MS, WHY_MAX, admit, answered, decide, entryIn, introduction, linkSealed, member, opening, prepare, proven, remember, toMember,
  type Answer, type Decided, type Dropped, type Outbound, type Outgoing, type Prepared, type Seams,
} from './link.js';

const NOW = T0 + 5 * MIN;
const bare = (p: string | undefined): string | undefined => p?.split('@')[0];

interface World {
  m: Record<'laptop' | 'server' | 'vm' | 'stray', Machine>;
  ids: Record<'bluefin' | 'harbor', string>;
  /** The model's pins: what the kernel's facts call holding an organisation. */
  pins: ModelState['pins'];
  rules: Rule[];
  /** What the nodes did for asks from other nodes, with the node that did it. */
  done: (Ask & { to: string })[];
  records: { to: string; ask: Ask; verdict: Verdict; why?: string }[];
}

const bluefin = orgFor('bluefin', 'idpBluefin');
const harbor = orgFor('harbor', 'idpHarbor');

async function init(): Promise<World> {
  const m = { laptop: machine('laptop'), server: machine('server'), vm: machine('vm'), stray: machine('stray') };
  const ids = { bluefin: join(m.laptop, bluefin), harbor: join(m.laptop, harbor) };
  join(m.server, bluefin);
  await signIn(m.laptop, 'bluefin', 'owen', T0, groupsAt('idpBluefin', 'owen'));
  await signIn(m.laptop, 'harbor', 'owen', T0, groupsAt('idpHarbor', 'owen'));
  await signIn(m.server, 'bluefin', 'mira', T0, groupsAt('idpBluefin', 'mira'));
  hubLists(ids.bluefin, [listing(m.laptop, T0), listing(m.server, T0 + MIN)], m.laptop, m.server);
  hubLists(ids.harbor, [listing(m.laptop, T0)], m.laptop);
  return { m, ids, pins: structuredClone(pins0), rules: rules0.map(ruleOf), done: [], records: [] };
}

/** The deciding node's facts: the cast's, and about the asking node what this one ask showed. */
const factsFor = (w: World, to: string, from: string, p?: Proven): Facts => ({
  ...factsOf({ now: 0, pins: w.pins, admissions: admissions0, plugged: plugged0, signIns: [] }, to),
  member: (b, o, n) => !!p && b === to && n === from && o === p.org,
  validSignIns: (b, o, n) => (p?.signIn && b === to && n === from && o === p.org ? [{ person: bare(p.signIn.person)!, groups: p.signIn.groups }] : []),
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
  verify,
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
 * What node `j.from` sends with the ask `j`: the id of its organisation (the real one's when it holds none of that
 * name), its box, the proof of `j.person` where they are signed in there, the ask, and the admission it holds, as a node
 * that never met the other shows it (a member node's ask carries none: the table keeps it).
 */
function carried(w: World, j: ModelAsk, deadline = NOW + DO_MS): Payload {
  const f = w.m[j.from as keyof World['m']];
  const held = f.orgs[j.org];
  const org = held?.id ?? orgFor(j.org, j.org === 'harbor' ? 'idpHarbor' : 'idpBluefin').id;
  const proof = f.signIns.find((s) => s.org === org && bare(s.person) === j.person)?.proof;
  return { domain: f.name, marks: {}, depth: 0, org, box: f.keys.encryption.public, ...(held ? { admission: { ...held.admission } } : {}), ...(proof ? { proof } : {}), ask: wireAsk(j, deadline) };
}
/** The hub's `sent`: the ask `j`, sealed and signed by the node it names. */
async function send(w: World, j: ModelAsk, deadline?: number): Promise<ReturnType<typeof sealDo>> {
  const f = w.m[j.from as keyof World['m']];
  const to = w.m[nodeOf(j.on) as keyof World['m']];
  return sealDo(f, { to: to.name, box: to.keys.encryption.public, payload: carried(w, j, deadline) });
}
/** What a rogue node or the hub would write: a call for a session and a person of its choosing (stories.qnt). */
const fakeCall = (i: number, f: string, o: string, s: string, p: string, t: string): ModelAsk => mkAsk(i, f, o, p, s, 'Call', ATool(t), 'NoEdit', p, p);
const calls = (w: World): (Ask & { to: string })[] => w.done.filter((d) => d.act === 'call');

/** The model's `accepts(b, o, n)`: what `n` shows `b` in `o`'s name makes it a member node there. */
function accepts(w: World, b: keyof World['m'], o: 'bluefin' | 'harbor', n: keyof World['m']): boolean {
  const payload = carried(w, mkAsk(-1, n, o, '', '', 'See', { tag: 'ANode', value: b }, 'NoEdit', '', ''));
  const opened = opening(sealDo(w.m[n], { to: b, box: w.m[b].keys.encryption.public, payload }), w.m[b], NOW);
  return opened.ok && member(opened, w.m[b], NOW).ok;
}
/** `prepare` on a machine, as the running link calls it: with the sign-ins of the ask's person alone. */
const sends = (m: Machine, out: Outgoing, o: { online: readonly string[]; now: number }): Prepared => prepare(out, asking(m, out.ask.person, o.now), o);

// ── the model's stories ────────────────────────────────────────────────────────────────────────────

describe("the model's stories, through the link", () => {
  test('replayTest', async () => {
    const w = await init();
    // call("s1", "monitoring", "owen", "owen"): Owen's session on laptop; laptop checks it before it asks (hostAllows)
    const j = mkAsk(0, hostOf('s1'), orgOf('s1'), ownerOf('s1'), 's1', 'Call', ATool('monitoring'), 'NoEdit', 'owen', '');
    assert.ok(beforeAsking(askOf(j), w.rules, factsOf({ now: 0, pins: w.pins, admissions: admissions0, plugged: plugged0, signIns: [] }, 'laptop')));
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
    for (const payload of [carried(w, forged), { ...(carried(w, forged)), proof: undefined }]) {
      const id = newId();
      const wire = sealAs({ id, from: 'laptop', to: 'server', box: w.m.server.keys.encryption.public, signing: hub.signing, sealed: linkSealed('do', id, payload) });
      assert.deepEqual(await deliver(w, 'server', wire), { ok: false, drop: 'bad signature' });
    }
    assert.equal(w.done.length, 0);
  });

  test('notAMemberTest', async () => {
    const w = await init();
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    // join("stray", "eve", admission("keyBluefin", "stray"), bluefin1): nobody signed that admission; a rogue keeps the
    // pin anyway, and shows what it has: the admission of another node, or one it signed itself
    join(w.m.stray, bluefin, bluefin.admit(codeOf(w.m.laptop)));
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.server, T0 + MIN), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop, w.m.server, w.m.stray);
    const asks = fakeCall(1, 'stray', 'bluefin', 's1', 'owen', 'notes');
    assert.deepEqual(answerOf(await deliver(w, 'laptop', await send(w, asks))), { ok: false, refused: 'not a member' });
    w.m.stray.orgs.bluefin = { ...w.m.stray.orgs.bluefin!, admission: testOrg('bluefin').admit(codeOf(w.m.stray)) };
    assert.deepEqual(answerOf(await deliver(w, 'laptop', await send(w, asks))), { ok: false, refused: 'not a member' });
    // signIn("stray", "sam", "bluefin"): a person signed in on it does not make it a member
    await signIn(w.m.stray, 'bluefin', 'sam', T0, groupsAt('idpBluefin', 'sam'));
    const sams = await send(w, fakeCall(2, 'stray', 'bluefin', 's2', 'sam', 'monitoring'));
    assert.deepEqual(answerOf(await deliver(w, 'server', sams)), { ok: false, refused: 'not a member' });
    assert.ok(w.done.every((d) => d.act !== 'call'));
  });

  test('otherOrganisationTest', async () => {
    const w = await init();
    // admit("laptop", "owen", "harbor", "stray"), join("stray", "eve", admission("keyHarbor", "stray"), harbor1)
    join(w.m.stray, harbor);
    hubLists(w.ids.harbor, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop, w.m.stray);
    assert.ok(accepts(w, 'laptop', 'harbor', 'stray') && !accepts(w, 'laptop', 'bluefin', 'stray'));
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
    const wire = sealAs({ id, from: 'laptop', to: 'server', box: w.m.server.keys.encryption.public, signing: hub.signing, sealed: linkSealed('do', id, carried(w, s1Calls('monitoring'))) });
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

  test('Scenario: Listed but no member node — laptop lets Bluefin\'s nodes call notes; stray, listed with no admission that verifies, asks with a valid proof of Sam\'s sign-in on it: `refused: not a member` with laptop\'s entry and no admission, nothing called', async () => {
    const w = await init();
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    join(w.m.stray, bluefin, testOrg('bluefin').admit(codeOf(w.m.stray)));
    await signIn(w.m.stray, 'bluefin', 'sam', T0, groupsAt('idpBluefin', 'sam'));
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop);
    const payload = carried(w, fakeCall(1, 'stray', 'bluefin', 's2', 'sam', 'notes'));
    assert.ok(payload.proof && (await verify(payload.proof, { entry: bluefin.entry, presenterKey: w.m.stray.keys.signing.public }, NOW)), 'the proof is good');
    const d = await deliver(w, 'laptop', sealDo(w.m.stray, { to: 'laptop', box: w.m.laptop.keys.encryption.public, payload }));
    assert.deepEqual(answerOf(d), { ok: false, refused: 'not a member' });
    const said = (d as Decided).reply.sealed.payload;
    assert.deepEqual([said.admission, said.proof, said.entry], [undefined, undefined, w.m.laptop.orgs.bluefin!.entry]);
    assert.deepEqual(calls(w), []);
  });

  test('an admission is for one node: shown by another name or signed with another key it makes nobody a member node', async () => {
    const w = await init();
    const strays = bluefin.admit(codeOf(w.m.stray));
    const shown = (from: Machine, admission: typeof strays): boolean => {
      const payload: Payload = { domain: from.name, marks: {}, depth: 0, org: w.ids.bluefin, box: from.keys.encryption.public, admission: { ...admission }, message: { deadline: NOW + MIN } };
      hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(from, T0 + 2 * MIN)], w.m.laptop);
      const o = opening(sealDo(from, { to: 'laptop', box: w.m.laptop.keys.encryption.public, payload }), w.m.laptop, NOW);
      assert.ok(o.ok);
      return member(o, w.m.laptop, NOW).ok;
    };
    assert.equal(shown(w.m.stray, strays), true);
    assert.equal(shown(machine('stray'), strays), false, 'the name, and another key');
    assert.equal(shown(machine('buildbox', w.m.stray.keys), strays), false, 'the key, and another name');
    assert.equal(shown(w.m.stray, { ...strays, at: new Date(T0).toISOString() }), false, 'a changed admission');
  });

  test('Scenario: Asked in the other organisation\'s name — stray, a member node of Harbor only, asks laptop in Bluefin\'s name: `refused: not a member`', async () => {
    const w = await init();
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    join(w.m.stray, harbor);
    hubLists(w.ids.harbor, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop, w.m.stray);
    // a member node of Harbor to laptop: it introduced itself there, and laptop counted it
    await meet(w.m.stray, w.m.laptop, 'harbor', NOW - MIN);
    assert.ok(isMember(w.m.laptop.nodes, 'stray', w.m.laptop.orgs.harbor!) && !isMember(w.m.laptop.nodes, 'stray', w.m.laptop.orgs.bluefin!));
    // its Harbor admission, under Bluefin's id
    const payload = { ...(carried(w, fakeCall(2, 'stray', 'harbor', 's1', 'owen', 'notes'))), org: w.ids.bluefin };
    assert.deepEqual(answerOf(await deliver(w, 'laptop', sealDo(w.m.stray, { to: 'laptop', box: w.m.laptop.keys.encryption.public, payload }))), { ok: false, refused: 'not a member' });
    assert.deepEqual(calls(w), []);
    assert.ok(!isMember(w.m.laptop.nodes, 'stray', w.m.laptop.orgs.bluefin!));
  });

  test('heard only in its organisation: a node listed under Harbor\'s id alone, never counted, that asks laptop in Bluefin\'s name is dropped unanswered', async () => {
    const w = await init();
    assert.ok(askAs(w, 'laptop', 'owen', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    join(w.m.stray, bluefin); // admitted, even
    hubLists(w.ids.harbor, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop);
    const wire = await send(w, fakeCall(1, 'stray', 'bluefin', 's2', 'sam', 'notes'));
    assert.deepEqual(await deliver(w, 'laptop', wire), { ok: false, drop: 'not heard' });
    assert.deepEqual([w.done, w.records, w.m.laptop.seen, w.m.laptop.nodes.stray], [[], [], {}, undefined]);
  });

  test('Never under its own name: the hub lists another key as `server` to server, with a real admission for that key; its ask is dropped, nothing acted on, the table gains no row', async () => {
    const w = await init();
    const rogue = machine('server'); // a key of the hub's, under the receiver's own name
    join(rogue, bluefin);
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.server, T0 + MIN), listing(rogue, T0 + 2 * MIN)], w.m.server);
    assert.ok(askAs(w, 'server', 'mira', 'Change', ATool('orders'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('orders'), Forever))));
    const payload: Payload = { domain: 'server', marks: {}, depth: 0, org: w.ids.bluefin, box: rogue.keys.encryption.public, admission: { ...rogue.orgs.bluefin!.admission }, ask: { deadline: NOW + DO_MS, act: 'call', on: 'tool:server/orders', person: 'mira@bluefin.example', session: { id: 's5', project: 'shop' } } };
    const id = newId();
    const wire = sealAs({ id, from: 'server', to: 'server', box: w.m.server.keys.encryption.public, signing: rogue.keys.signing, sealed: linkSealed('do', id, payload) });
    assert.deepEqual(await deliver(w, 'server', wire), { ok: false, drop: 'malformed' });
    assert.deepEqual([w.done, w.records, w.m.server.seen, Object.keys(w.m.server.nodes)], [[], [], {}, []]);
    // and an envelope for another node is none of this one's
    const elsewhere = sealAs({ from: 'laptop', to: 'vm', box: w.m.server.keys.encryption.public, signing: w.m.laptop.keys.signing, sealed: linkSealed('do', newId(), carried(w, s1Calls('monitoring'))) });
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
    const payload = carried(w, mkAsk(0, 'laptop', 'harbor', 'owen', 's3', 'Call', ATool('monitoring'), 'NoEdit', 'owen', ''));
    let verified = 0;
    const seams = { ...seamsOf(w, 'server'), verify: (async () => ((verified += 1), undefined)) as Seams['verify'] };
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

  test('agent messages and answers between member nodes: `ask`, `answer`, `cancel` and `cards` carrying `org`, `box` and a proof pass step 1 with the seen ids unchanged (their task dedupes them, D10), and steps 4 and 5 count the sender and prove its person; a `done` is left to `answered`', async () => {
    const w = await met();
    const q = toMember('laptop', 'bluefin', asking(w.m.server, MIRA, NOW), NOW);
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
      const m = member(a, w.m.laptop, NOW);
      assert.ok(m.ok, method);
      assert.equal((await proven(a, m, verify, NOW)).signIn?.person, MIRA, method);
    }
    const done = sealAs({ from: 'server', to: 'laptop', box: q.box, signing: w.m.server.keys.signing, sealed: linkSealed('done', task, { domain: 'server', marks: {}, depth: 0, ...q.carry, message: { ok: true } }) });
    assert.deepEqual(admit(done, w.m.laptop, w.m.laptop.seen, NOW), { ok: false, drop: 'an answer' });
  });
});

test("a change from afar: its edit is read in the receiver's text form, a rule's end in milliseconds; an edit that does not read is refused", async () => {
  const w = await met();
  assert.ok(askAs(w, 'laptop', 'owen', 'Change', { tag: 'AContext', value: ['laptop', 'bluefin'] }, Allow(rule(InGroup('bluefin', 'operators'), 'Change', { tag: 'AContext', value: ['laptop', 'bluefin'] }, Forever))));
  const change = (edit: WireAsk['edit']) => sends(w.m.server, { ask: { act: 'change', on: 'project:laptop/caldora', person: MIRA, edit } }, { online: ['laptop'], now: NOW });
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
  test('Scenario: A thing on another node — stray, a member node with Sam signed in, asks laptop to call monitoring, which is on server: refused', async () => {
    const w = await init();
    join(w.m.stray, bluefin);
    await signIn(w.m.stray, 'bluefin', 'sam', T0, groupsAt('idpBluefin', 'sam'));
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.stray, T0 + 2 * MIN)], w.m.laptop);
    const payload = carried(w, fakeCall(1, 'stray', 'bluefin', 's2', 'sam', 'monitoring'));
    const d = await deliver(w, 'laptop', sealDo(w.m.stray, { to: 'laptop', box: w.m.laptop.keys.encryption.public, payload }));
    assert.equal((payload.ask as WireAsk).on, 'tool:server/monitoring');
    assert.deepEqual(answerOf(d), { ok: false, refused: 'not allowed' });
    assert.ok(isMember(w.m.laptop.nodes, 'stray', w.m.laptop.orgs.bluefin!), 'stray is a member node, and is refused all the same');
    assert.deepEqual(w.done, []);
    assert.deepEqual(w.records.map((r) => [r.to, r.ask.from, formatThing(r.ask.on), r.ask.person, r.verdict]), [['laptop', 'stray', 'tool:server/monitoring', 'sam', { ok: false }]], 'one line: an ask refused');
  });

  test('Scenario: A session the sender does not run — laptop asks server for a call on behalf of `session:server/thread:1733832000.1234`: refused', async () => {
    const w = await init();
    const payload = carried(w, s1Calls('monitoring'));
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
  await meet(w.m.server, w.m.laptop, 'bluefin', NOW - MIN);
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
  const outcome = hear(w.m[from], sealReply(w.m[to], d), { id: wire.id, to: w.m[to].name, org: out.payload.org!, deadline: (out.payload.ask?.deadline ?? now + DO_MS) }, now);
  return { d, outcome };
}

describe('Every ask gets one answer or none', () => {
  test('Scenario: What the asker sees — `ok`, `refused: <reason>`, `not a member`, `no answer` at the deadline and at once offline, `too large`', async () => {
    const w = await met();
    const ask = (tool: string, input?: unknown) => sends(w.m.laptop, { ask: { act: 'call', on: `tool:server/${tool}`, person: OWEN, session: s1, speaker: OWEN, ...(input !== undefined ? { input } : {}) }, org: 'bluefin' }, { online: ['server'], now: NOW });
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
    assert.deepEqual(hear(w.m.laptop, sealReply(w.m.server, d), { id: wire.id, to: 'server', org: w.ids.bluefin, deadline }, deadline), { ended: 'no answer' });
    assert.deepEqual(sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, { online: [], now: NOW }), { unsent: 'no answer', why: 'server is offline' });
    assert.equal((ask('monitoring', 'x'.repeat(MAX_CONTENT)) as { unsent: string }).unsent, 'too large');
    // an answer of a node that is no member node: `not a member` (the next scenario but one)
  });

  test('Scenario: No rule and no thing look alike — Owen asks server about a project that does not exist and about one he has no rule for: the same refusal', async () => {
    const w = await met();
    const see = (project: string) => sends(w.m.laptop, { ask: { act: 'see', on: `project:server/${project}`, person: OWEN } }, { online: ['server'], now: NOW });
    const answers = [];
    for (const project of ['ghost', 'shop']) {
      const p = see(project);
      assert.ok('send' in p, project);
      answers.push(answerOf(await deliver(w, 'server', sealDo(w.m.laptop, p.send))));
    }
    assert.deepEqual(answers, [{ ok: false, refused: 'not allowed' }, { ok: false, refused: 'not allowed' }]);
  });

  test('Scenario: An answer from a node that is no member node — Mira asked stray; before its answer arrives server takes an entry that names stray\'s key as removed: `not a member`, the result unused, whatever admission the answer carries', async () => {
    const w = await init();
    const org = testOrg('bluefin');
    const [server, stray] = [machine('server'), machine('stray')];
    join(server, org);
    join(stray, org);
    hubLists(org.id, [listing(server, T0), listing(stray, T0 + MIN)], server, stray);
    await meet(stray, server, 'bluefin', NOW - MIN);
    const pending = { id: newId(), to: 'stray', org: org.id, deadline: NOW + DO_MS };
    const payload: Payload = { domain: 'stray', marks: {}, depth: 0, org: org.id, box: stray.keys.encryption.public, admission: { ...stray.orgs.bluefin!.admission }, message: { ok: true, result: 'every order is fine' } };
    const wire = sealAs({ from: 'stray', to: 'server', box: server.keys.encryption.public, signing: stray.keys.signing, sealed: linkSealed('done', pending.id, payload) });
    assert.deepEqual(answered(wire, pending, server, NOW)?.outcome, { ok: true, result: 'every order is fine' });
    assert.ok(take(server, org.remove(codeOf(stray))));
    assert.deepEqual(answered(wire, pending, server, NOW), { outcome: { ended: 'not a member' }, nodes: server.nodes });
    assert.equal(w.done.length, 0);
  });

  test('a person nobody proves is named by nobody: with the person\'s proof missing, ended or another node\'s, a rule for Bluefin\'s staff gives nothing, and the ask is refused as any other', async () => {
    const w = await met();
    const payload = carried(w, s1Calls('monitoring'));
    const good = payload.proof!;
    const ask = async (proof: Record<string, unknown> | undefined, now = NOW): Promise<unknown> => {
      const deadline = now + DO_MS;
      return answerOf(await deliver(w, 'server', sealDo(w.m.laptop, { to: 'server', box: w.m.server.keys.encryption.public, payload: { ...payload, proof, ask: { ...payload.ask!, deadline } } }), now));
    };
    assert.deepEqual(await ask(good), { ok: true, result: 'done' });
    assert.deepEqual(await ask(undefined), { ok: false, refused: 'not allowed' });
    assert.deepEqual(await ask(w.m.server.signIns[0]!.proof), { ok: false, refused: 'not allowed' }, "Mira's proof, from server's own key");
    assert.deepEqual(await ask(good, T0 + 12 * H), { ok: false, refused: 'not allowed' }, 'ended: laptop is a member node still, and Owen is nobody');
    assert.ok(isMember(w.m.server.nodes, 'laptop', w.m.server.orgs.bluefin!));
  });

  test('one answer at most: a second delivery of an answered ask gets none; an act that throws leaves it without an answer', async () => {
    const w = await met();
    const p = sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, { online: ['server'], now: NOW });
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
    const p = sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    const deadline = p.send.payload.ask!.deadline;
    const late = admit(sealDo(w.m.laptop, p.send), w.m.server, w.m.server.seen, NOW);
    assert.ok(late.ok);
    const [done, lines] = [w.done.length, w.records.length];
    await assert.rejects(decide(late, w.m.server, { ...seamsOf(w, 'server'), now: () => deadline }, NOW), /too late/);
    assert.deepEqual([w.done.length, w.records.length], [done, lines]);
    // read a moment before the deadline, the same ask is acted on and answered
    const p2 = sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('send' in p2);
    const intime = admit(sealDo(w.m.laptop, p2.send), w.m.server, late.seen, NOW);
    assert.ok(intime.ok);
    const d = await decide(intime, w.m.server, { ...seamsOf(w, 'server'), now: () => p2.send.payload.ask!.deadline - 1 }, NOW);
    assert.deepEqual(answerOf(d), { ok: true, result: 'done' });
    assert.equal(w.done.length, done + 1);
  });

  test('answers say little (D11): an act that hands back another reason is answered `not allowed`, and an `ok` carries its result and nothing beside', async () => {
    const w = await met();
    const p = sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, { online: ['server'], now: NOW });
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
    const p = sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1, input: { function: 'status', arguments: { site: 'caldora' } } }, org: 'bluefin' }, { online: ['server'], now: NOW });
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
    const outcome = hear(w.m.laptop, sealReply(w.m.server, d), { id: wire.id, to: 'server', org: p.send.payload.org!, deadline: NOW + DO_MS }, NOW);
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
    assert.deepEqual(sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1, input: big }, org: 'bluefin' }, { online: ['server'], now: NOW }), { unsent: 'too large', why: 'what the ask carries is over 256 KiB' });
    const p = sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1 }, org: 'bluefin' }, { online: ['server'], now: NOW });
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
    const id = join(vm, bluefin);
    await signIn(vm, 'bluefin', 'owen', T0);
    hubLists(id, [listing(stray, T0), listing(vm, T0 + MIN)], vm);
    assert.deepEqual(sends(vm, { ask: { act: 'open', on: 'project:stray/notes', person: OWEN, session: { id: 'thread:1', project: 'clientsite' } }, org: 'bluefin', message: true }, { online: ['stray'], now: NOW }),
      { unsent: 'not a member', why: 'stray is not a member node of bluefin' });
  });

  test('a person\'s own ask goes only while they are signed in here: after their sign-in ended nothing is sent and Owen is told to run `aven login bluefin`; his session\'s ask still goes, with no proof; in an organisation without a provider the sentence says that nobody signs in there', async () => {
    const w = await met();
    const after = T0 + 12 * H;
    assert.deepEqual(sends(w.m.laptop, { ask: { act: 'see', on: 'project:server/shop', person: OWEN } }, { online: ['server'], now: after }), { unsent: 'signed out', why: 'run `aven login bluefin`' });
    const open = sends(w.m.laptop, { ask: { act: 'open', on: 'project:server/shop', person: OWEN, session: s1 }, org: 'bluefin' }, { online: ['server'], now: after });
    assert.ok('send' in open);
    assert.equal(open.send.payload.proof, undefined);
    // the model's rule: shop's agent answers Bluefin's other nodes, whoever their people are
    assert.deepEqual((await roundTrip(w, 'laptop', 'server', open.send, after, 'a session of shop')).outcome, { ok: true, result: 'a session of shop' });
    const nodesOnly = testOrg('bluefin');
    const [one, two] = [machine('laptop'), machine('server')];
    for (const m of [one, two]) join(m, nodesOnly);
    hubLists(nodesOnly.id, [listing(one, T0), listing(two, T0 + MIN)], one, two);
    await meet(two, one, 'bluefin', NOW - MIN);
    const r = sends(one, { ask: { act: 'see', on: 'project:server/shop', person: OWEN } }, { online: ['server'], now: NOW });
    assert.ok('unsent' in r && r.unsent === 'signed out' && /names no identity provider/.test(r.why) && !/aven login/.test(r.why), JSON.stringify(r));
  });

  test("node-chat: a conversation's ask needs no sign-in — An organisation without a provider; Another command; a change is the node's word there (node-word-changes); and the name an ask gives itself is nobody's to a rule", async () => {
    const nodesOnly = testOrg('bluefin');
    const [laptop, server] = [machine('laptop'), machine('server')];
    for (const m of [laptop, server]) join(m, nodesOnly);
    hubLists(nodesOnly.id, [listing(laptop, T0), listing(server, T0 + MIN)], laptop, server);
    await meet(server, laptop, 'bluefin', NOW - MIN);
    const say = { say: { as: 'web:local', name: 'Owen', text: 'the import fails' } };
    const open = sends(laptop, { ask: { act: 'open', on: 'project:server/shop', person: 'web:local', input: say }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('send' in open);
    assert.equal(open.send.payload.proof, undefined);
    assert.equal(open.send.payload.ask!.person, 'web:local');
    assert.deepEqual(open.send.payload.ask!.input, say);
    // A change there is this node's word too (node-word-changes): sent with no proof, in the name this node gives.
    const change = sends(laptop, { ask: { act: 'change', on: 'project:server/shop', person: 'web:local', edit: { undoLast: true } } }, { online: ['server'], now: NOW });
    assert.ok('send' in change, 'no organisation named: the one the two share where nobody can sign in');
    assert.deepEqual([change.send.payload.org, change.send.payload.proof, change.send.payload.ask!.person], [nodesOnly.id, undefined, 'web:local']);
    const agents = sends(laptop, { ask: { act: 'change', on: 'project:server/shop', person: 'web:local', session: { id: 's1', project: 'caldora' }, edit: { undoLast: true } }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('send' in agents, "a session's ask goes as before: the other node's handler refuses an agent's change");
    const rule = sends(laptop, { ask: { act: 'change', on: 'project:server/shop', person: 'web:local', edit: { allow: { rule: 'nodes:bluefin open project:shop' } } }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('unsent' in rule && rule.unsent === 'signed out', "a rule of another node is not asked on a node's word");
    // Sharing an organisation with a provider too, the thing may be that one's: nothing goes on a guess.
    const harbor = orgFor('harbor', 'idpHarbor');
    const [both, other] = [machine('laptop'), machine('server')];
    for (const m of [both, other]) (join(m, nodesOnly), join(m, harbor));
    hubLists(nodesOnly.id, [listing(both, T0), listing(other, T0 + MIN)], both, other);
    hubLists(harbor.id, [listing(both, T0), listing(other, T0 + MIN)], both, other);
    const guess = sends(both, { ask: { act: 'change', on: 'project:server/shop', person: 'web:local', edit: { undoLast: true } } }, { online: ['server'], now: NOW });
    assert.ok('unsent' in guess && guess.unsent === 'signed out' && /aven login harbor/.test(guess.why), JSON.stringify(guess));
    // Every other ask of a person still needs the sign-in.
    for (const act of ['see', 'watch'] as const) {
      const r = sends(laptop, { ask: { act, on: 'project:server/shop', person: 'web:local' }, org: 'bluefin' }, { online: ['server'], now: NOW });
      assert.ok('unsent' in r && r.unsent === 'signed out', act);
    }
    const node = sends(laptop, { ask: { act: 'open', on: 'node:server', person: 'web:local' }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('unsent' in node && node.unsent === 'signed out', 'a project, and nothing wider');
  });

  test('node-chat "A rule that names a person": with no sign-in, calling oneself Mira is nothing to a rule about her; signed in, the ask carries her proof', async () => {
    const w = await met();
    const opens = (who: string): Rule => ({ who: { member: ['bluefin', who] }, may: 'open', on: { kind: 'project', name: 'shop' }, since: 0, by: '' });
    w.rules = [opens('mira')];
    const anonymous = sends(w.m.laptop, { ask: { act: 'open', on: 'project:server/shop', person: MIRA }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('send' in anonymous);
    assert.equal(anonymous.send.payload.proof, undefined);
    assert.deepEqual((await roundTrip(w, 'laptop', 'server', anonymous.send)).outcome, { ended: 'refused: not allowed' });
    const owen = sends(w.m.laptop, { ask: { act: 'open', on: 'project:server/shop', person: OWEN }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('send' in owen && owen.send.payload.proof);
    assert.deepEqual((await roundTrip(w, 'laptop', 'server', owen.send)).outcome, { ended: 'refused: not allowed' }, 'Owen is proven, and the rule is about Mira');
    w.rules = [opens('owen')];
    assert.deepEqual((await roundTrip(w, 'laptop', 'server', owen.send)).outcome, { ok: true, result: 'done' });
  });

  test('Scenario: Told it was removed — a node whose newest entry names its own key as removed sends no ask there and says why', async () => {
    const org = testOrg('bluefin');
    const [server, vm] = [machine('server'), machine('vm')];
    for (const m of [server, vm]) join(m, org);
    hubLists(org.id, [listing(server, T0), listing(vm, T0 + MIN)], server, vm);
    await meet(vm, server, 'bluefin', NOW - MIN);
    const out = { ask: { act: 'open' as const, on: 'project:server/shop', session: { id: 's4', project: 'clientsite' } }, org: 'bluefin' };
    assert.ok('send' in sends(vm, out, { online: ['server'], now: NOW }));
    take(vm, org.remove(codeOf(vm)));
    assert.deepEqual(sends(vm, out, { online: ['server'], now: NOW }), { unsent: 'not a member', why: 'this node was removed from bluefin' });
  });

  test('Scenario: The other node is offline — Mira\'s command about `project:laptop/caldora` while the hub shows laptop offline: nothing sent, told at once', async () => {
    const w = await met();
    const change = { act: 'change' as const, on: 'project:laptop/caldora', person: MIRA, edit: { removeTool: 'tool:notes' } };
    assert.deepEqual(sends(w.m.server, { ask: change }, { online: [], now: NOW }), { unsent: 'no answer', why: 'laptop is offline' });
    assert.ok('send' in sends(w.m.server, { ask: change }, { online: ['laptop'], now: NOW }), 'online, it goes');
    const message = { act: 'open' as const, on: 'project:laptop/caldora', person: MIRA, session: { id: 's5', project: 'shop' } };
    assert.ok('send' in sends(w.m.server, { ask: message, org: 'bluefin', message: true }, { online: [], now: NOW }), 'an agent message waits in the outbox');
  });

  test('Scenario: A removed node that was not told — vm asks laptop, which holds the entry that removes it: `refused: not a member` with that entry, from which vm learns of it', async () => {
    const org = testOrg('bluefin');
    const [laptop, vm] = [machine('laptop'), machine('vm')];
    for (const m of [laptop, vm]) join(m, org);
    hubLists(org.id, [listing(laptop, T0), listing(vm, T0 + MIN)], laptop, vm);
    await meet(vm, laptop, 'bluefin', NOW - MIN);
    take(laptop, org.remove(codeOf(vm)));
    const p = sends(vm, { ask: { act: 'open', on: 'project:laptop/caldora', session: { id: 's4', project: 'clientsite' } }, org: 'bluefin' }, { online: ['laptop'], now: NOW });
    assert.ok('send' in p);
    const wire = sealDo(vm, p.send);
    const d = await receive(laptop, wire, introductionsOnly(), NOW);
    assert.ok('reply' in d);
    assert.deepEqual([answerOf(d), d.reply.sealed.payload.admission], [{ ok: false, refused: 'not a member' }, undefined]);
    const back = opening(sealReply(laptop, d), vm, NOW);
    assert.ok(back.ok);
    const heard = entryIn(back);
    assert.ok(heard && take(vm, heard) && heard.removed.includes(vm.keys.signing.public));
    assert.deepEqual(hear(vm, sealReply(laptop, d), { id: wire.id, to: 'laptop', org: org.id, deadline: NOW + DO_MS }, NOW), { ended: 'refused: not a member' });
  });

  test('Scenario: A session whose owner never signed in — Sam\'s session on server asks laptop while only Mira is signed in there: the ask names Sam and carries no proof; laptop knows server by its admission and cannot prove Sam', async () => {
    const w = await met();
    const p = sends(w.m.server, { ask: { act: 'call', on: 'tool:laptop/notes', person: 'slack:U0SAM', session: { id: 's2', project: 'shop' } }, org: 'bluefin' }, { online: ['laptop'], now: NOW });
    assert.ok('send' in p);
    assert.deepEqual([p.send.payload.ask?.person, p.send.payload.proof], ['slack:U0SAM', undefined]);
    const o = opening(sealDo(w.m.server, p.send), w.m.laptop, NOW);
    assert.ok(o.ok);
    const m = member(o, w.m.laptop, NOW);
    assert.ok(m.ok);
    assert.deepEqual(await proven(o, m, verify, NOW), { org: 'bluefin' });
  });

  test("the one proof an ask carries is its person's own, and the ask names them by the e-mail it proves", async () => {
    const w = await met();
    await signIn(w.m.server, 'bluefin', 'sam', T0 + MIN, groupsAt('idpBluefin', 'sam'));
    const sam = w.m.server.signIns.find((s) => s.person === 'sam@bluefin.example')!;
    // Sam's session, known on server by his chat: the sign-in he made there is what his asks carry
    const node = { ...w.m.server, signIns: [sam] };
    const p = prepare({ ask: { act: 'call', on: 'tool:laptop/notes', person: 'slack:U0SAM', session: { id: 's2', project: 'shop' } }, org: 'bluefin' }, node, { online: ['laptop'], now: NOW });
    assert.ok('send' in p);
    assert.deepEqual([p.send.payload.ask?.person, p.send.payload.proof], ['sam@bluefin.example', sam.proof]);
  });

  test('Scenario: A tool on the session\'s own node — Sam\'s session on server calls `orders`: decided at once by server\'s own rules, which do not cover its sessions; nothing sent', async () => {
    const w = await met();
    assert.ok(askAs(w, 'server', 'mira', 'Change', ATool('orders'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('orders'), Forever))));
    assert.deepEqual(sends(w.m.server, { ask: { act: 'call', on: 'tool:server/orders', person: 'sam@bluefin.example', session: { id: 's2', project: 'shop' } }, org: 'bluefin' }, { online: ['laptop'], now: NOW }), { here: true });
    assert.deepEqual(sends(w.m.server, { ask: { act: 'call', on: 'tool:orders', person: 'sam@bluefin.example' } }, { online: [], now: NOW }), { here: true });
    const j = mkAsk(0, 'server', 'bluefin', 'sam', 's2', 'Call', ATool('orders'), 'NoEdit', 'sam', 'sam');
    assert.equal(j.org, '', 'no organisation on the node itself');
    assert.equal(allowed(askOf(j), w.rules, factsFor(w, 'server', 'server')).ok, false);
  });

  test('Scenario: Two organisations in common — Owen on laptop, in Bluefin and Harbor, asks a node in both without naming one: nothing sent, he is asked for `--org`', async () => {
    const w = await met();
    const vm = w.m.vm;
    join(vm, bluefin);
    join(vm, harbor);
    w.m.laptop.signIns = w.m.laptop.signIns.filter((s) => s.org !== w.ids.harbor);
    await signIn(w.m.laptop, 'harbor', 'owen', T0, groupsAt('idpHarbor', 'owen'), OWEN); // one address in both
    hubLists(w.ids.bluefin, [listing(w.m.laptop, T0), listing(w.m.server, T0 + MIN), listing(vm, T0 + 2 * MIN)], w.m.laptop);
    hubLists(w.ids.harbor, [listing(w.m.laptop, T0), listing(vm, T0 + 2 * MIN)], w.m.laptop);
    const see = { act: 'see' as const, on: 'node:vm', person: OWEN };
    assert.deepEqual(sends(w.m.laptop, { ask: see }, { online: ['vm'], now: NOW }), { unsent: 'which organisation', why: 'name one with --org: bluefin, harbor' });
    assert.deepEqual(sends(w.m.laptop, { ask: see, org: 'harbor' }, { online: ['vm'], now: NOW }), { unsent: 'not a member', why: 'vm is not a member node of harbor' }, 'named: it goes on, to a node that proved itself');
    const one = sends(w.m.laptop, { ask: { ...see, on: 'node:server' } }, { online: ['server'], now: NOW });
    assert.ok('send' in one && one.send.payload.org === w.ids.bluefin, 'server shares Bluefin only: no question');
  });

  test('an organisation only across nodes: a session of a project in no organisation asks no other node anything', async () => {
    const w = await met();
    assert.deepEqual(sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: { id: 'thread:9', project: 'scratch' } }, org: '' }, { online: ['server'], now: NOW }),
      { unsent: 'no organisation', why: "the session's project is in no organisation, so it asks no other node anything" });
  });

  test('Scenario: Who spoke and who approved — Mira\'s turn in Owen\'s session on laptop calls a tool of server that Owen approved: the ask names all three, and server records them', async () => {
    const w = await met();
    const p = sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1, speaker: MIRA, approver: OWEN, input: { fn: 'status' } }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    await deliver(w, 'server', sealDo(w.m.laptop, p.send));
    const line = w.records.at(-1)!;
    assert.deepEqual([line.ask.person, line.ask.speaker, line.ask.approver, line.verdict.ok], [OWEN, MIRA, OWEN, true]);
  });

  test('a question to a member node (D14, `agents`) carries `org`, `box` and its person\'s proof, is sealed to the box the table keeps, and passes the receiver\'s steps 1 to 5', async () => {
    const w = await met();
    const q = toMember('server', 'bluefin', asking(w.m.laptop, OWEN, NOW), NOW);
    assert.ok('carry' in q);
    assert.deepEqual(q.carry, { org: w.ids.bluefin, box: w.m.laptop.keys.encryption.public, proof: w.m.laptop.signIns.find((s) => s.org === w.ids.bluefin)!.proof });
    assert.equal(q.box, w.m.laptop.nodes.server!.box);
    const payload: Payload = { domain: 'laptop', marks: {}, depth: 0, ...q.carry, message: { deadline: NOW + DO_MS } };
    const wire = sealAs({ from: 'laptop', to: 'server', box: q.box, signing: w.m.laptop.keys.signing, sealed: { from: 'owen-ops', to: 'agents', method: 'agents', task: newId(), payload } });
    const a = admit(wire, w.m.server, w.m.server.seen, NOW);
    assert.ok(a.ok);
    assert.deepEqual(Object.keys(a.seen), [`laptop/${wire.id}`], 'a question is deduped by the link (steps 2 and 3)');
    const m = member(a, w.m.server, NOW);
    assert.ok(m.ok);
    assert.equal((await proven(a, m, verify, NOW)).signIn?.person, OWEN);
    assert.deepEqual(toMember('stray', 'bluefin', w.m.laptop, NOW), { unsent: 'not a member', why: 'stray is not a member node of bluefin' });
    assert.deepEqual(toMember('server', 'bluefin', asking(w.m.laptop, undefined, NOW), NOW), { box: q.box, carry: { org: w.ids.bluefin, box: w.m.laptop.keys.encryption.public } }, 'for nobody in particular: no proof');
    const noDeadline = sealAs({ from: 'laptop', to: 'server', box: q.box, signing: w.m.laptop.keys.signing, sealed: { from: 'owen-ops', to: 'agents', method: 'agents', task: newId(), payload: { ...payload, message: undefined } } });
    assert.deepEqual(admit(noDeadline, w.m.server, w.m.server.seen, NOW), { ok: false, drop: 'malformed' }, 'a question carries its deadline');
  });

  test('a deadline the sender writes stays inside the task expiry, less the clock skew it allows for: one asked as far as the expiry (an agent message\'s), by a clock 20 s ahead of the receiver\'s, is not dropped as too far', async () => {
    const w = await met();
    const message = { ask: { act: 'open' as const, on: 'project:server/shop', person: OWEN, session: s1 }, org: 'bluefin', message: true };
    const p = sends(w.m.laptop, { ...message, deadline: NOW + TASK_EXPIRY_MS }, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    assert.equal(p.send.payload.ask!.deadline, NOW + TASK_EXPIRY_MS - SKEW_MS);
    const a = admit(sealDo(w.m.laptop, p.send), w.m.server, w.m.server.seen, NOW - 20_000);
    assert.ok(a.ok);
    const short = sends(w.m.laptop, { ...message, deadline: NOW + MIN }, { online: ['server'], now: NOW });
    assert.ok('send' in short && short.send.payload.ask!.deadline === NOW + MIN, 'a nearer deadline is kept');
  });

  test('Scenario: What the hub sees — laptop asks server: the envelope shows the two names, its id and its size, as an agent message does; the ask, the organisation and the proof are sealed', async () => {
    const w = await met();
    const p = sends(w.m.laptop, { ask: { act: 'call', on: 'tool:server/monitoring', person: OWEN, session: s1, speaker: MIRA, input: { fn: 'status' } }, org: 'bluefin' }, { online: ['server'], now: NOW });
    assert.ok('send' in p);
    const wire = sealDo(w.m.laptop, p.send);
    assert.deepEqual(Object.keys(wire).sort(), ['ct', 'eph', 'from', 'id', 'sig', 'to', 'v']);
    assert.deepEqual([wire.v, wire.from, wire.to], [2, 'laptop', 'server']);
    const text = JSON.stringify(wire);
    // words a base64url value cannot hold by chance (`@`, `:`, `"`), and the keys and ids it cannot either
    for (const word of [OWEN, MIRA, 'tool:server/monitoring', '"org"', '"proof"', '"ask"', '"box"', w.ids.bluefin, w.m.laptop.keys.encryption.public]) assert.equal(text.includes(word), false, word);
  });

  test('an introduction carries this node\'s admission, the newest entry it holds and a ten-minute deadline, no ask and no proof, and is answered with the other\'s: each counts the other from then on', async () => {
    const w = await init();
    const out = introduction('laptop', 'bluefin', w.m.server, NOW);
    assert.ok(out && out.box === w.m.laptop.keys.encryption.public);
    assert.deepEqual(out.payload.message, { deadline: NOW + 10 * MIN });
    assert.deepEqual([out.payload.ask, out.payload.proof], [undefined, undefined]);
    assert.deepEqual([out.payload.admission, out.payload.entry], [w.m.server.orgs.bluefin!.admission, w.m.server.orgs.bluefin!.entry]);
    const { answer, outcome } = await meet(w.m.server, w.m.laptop, 'bluefin', NOW);
    assert.deepEqual(outcome, { ok: true });
    assert.deepEqual([answer.reply.sealed.payload.admission, answer.reply.sealed.payload.entry], [w.m.laptop.orgs.bluefin!.admission, w.m.laptop.orgs.bluefin!.entry]);
    assert.ok(isMember(w.m.laptop.nodes, 'server', w.m.laptop.orgs.bluefin!) && isMember(w.m.server.nodes, 'laptop', w.m.server.orgs.bluefin!));
    // membership has no end of its own: long after every sign-in ended, each still counts the other
    assert.ok('send' in sends(w.m.laptop, { ask: { act: 'open', on: 'project:server/shop', session: s1 }, org: 'bluefin' }, { online: ['server'], now: NOW + 1000 * H }));
    assert.equal(introduction('vm', 'bluefin', w.m.server, NOW), undefined, 'no key is known to seal to');
  });
});
