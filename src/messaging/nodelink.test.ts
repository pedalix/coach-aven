// The link between nodes, running (OpenSpec `node-login`, tasks 6.2 and 6.3): block 2's verification plugged into
// the receiver's steps 4 and 5, block 3's check and record into its step 7, through `createNodeLink`.
//
// Everything is real but the network: each node is a fresh installation directory with its own key file, joins its
// organisation with block 2's `join` against a fake provider (src/fixtures/org/fakeprovider.ts: an HTTPS server on a
// loopback port, signing ID tokens by the test's clock), and keeps its sign-in in its files; the link reads the proof
// an envelope carries from those files (`proofFor`), and verifies proofs with `proven` over the providers' keys, read
// over HTTPS by ONE `keysOf`. `server` decides with a real authority (`createAuthority` over its own journal, record
// and state.json, RULES=1). The two links talk through a transport of this file that hands a sealed envelope from one
// to the other, as the hub would; a rogue's envelope is sealed by hand. Persons: Owen on `laptop`, Mira on `server`
// (Bluefin's provider), Eve on `stray`, which a lying directory gave an entry named `bluefin` at another provider.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { createAuthority, type Authority } from '../authority.js';
import { startFakeProvider, type FakeIdp } from '../fixtures/org/fakeprovider.js';
import { keysOf } from '../org/keys.js';
import { join, readContexts, type Context, type Redirect } from '../org/node.js';
import { organisationsOf } from '../plane.js';
import type { ProjectsRegistry } from '../projects.js';
import type { RecordLine } from '../record.js';
import { rulesAtBoot, type NodeSettings } from '../ruletable.js';
import { parseRule } from '../rules.js';
import { Store } from '../state.js';
import type { KeysOf } from '../org/proof.js';
import { TASK_EXPIRY_MS } from './expiry.js';
import { DO_MS, INTRODUCTION_MS, linkSealed, type Answer } from './link.js';
import { isMember } from './nodes.js';
import { Refused, SEEN_HELD_MAX, createNodeLink, proofOnFiles, type NodeLink, type ProofOf } from './nodelink.js';
import type { Peers } from './peers.js';
import { parseSealed, type ListedNode, type Payload, type Sealed, type WireAsk, type WireEnvelope } from './protocol.js';
import { generateKeyFile, open, seal, type KeyFile } from './seal.js';

const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
const MIN = 60_000;
const H = 60 * MIN;
let t = T0;
const now = (): number => t;
const OWEN = 'owen@bluefin.example';
const MIRA = 'mira@bluefin.example';
const EVE = 'eve@eve.example';
const quiet = { info: () => {}, warn: () => {} };

let idpBluefin: FakeIdp;
let idpEve: FakeIdp;
const scratch = mkdtempSync(pathJoin(tmpdir(), 'aven-nodelink-'));
/** The test's only `fetch`: each fake provider at its loopback origin. */
const fetchAll: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const p = [idpBluefin, idpEve].find((x) => new URL(x.issuer).origin === url.origin);
  if (!p) throw new TypeError(`no network in this test: ${url.origin}`);
  return p.fetch(input, init);
};

before(async () => {
  idpBluefin = await startFakeProvider({ name: 'bluefin', issuerPath: '/bluefin', now, people: [{ email: OWEN, groups: ['staff'] }, { email: MIRA, groups: ['staff', 'operators'] }] });
  idpEve = await startFakeProvider({ name: 'bluefin', issuerPath: '/eve', now, people: [{ email: EVE }] });
});
after(async () => {
  await Promise.all([idpBluefin.close(), idpEve.close()]);
  rmSync(scratch, { recursive: true, force: true });
});

// ── nodes: a directory, a key file, an organisation joined for real ───────────────────────────────────

interface Node {
  name: string;
  dir: string;
  keys: KeyFile;
  contexts: Context[];
}
let serial = 0;
function node(name: string): Node {
  const dir = pathJoin(scratch, `${name}-${++serial}`);
  mkdirSync(dir);
  return { name, dir, keys: generateKeyFile(), contexts: [] };
}

/**
 * `person` joins the organisation of `idp`'s entry on node `n` with block 2's `join`, from the entry's file. The code
 * comes back without a listener: the "browser" asks the provider's authorization endpoint and hands the redirect's
 * query to the waiting sign-in, as the loopback listener would.
 */
async function joinAs(n: Node, idp: FakeIdp, person: string): Promise<void> {
  idp.signInAs(person);
  const file = pathJoin(n.dir, 'entry.json');
  writeFileSync(file, JSON.stringify(idp.entry));
  let answer!: (q: URLSearchParams) => void;
  const back = new Promise<URLSearchParams>((r) => (answer = r));
  const redirect: Redirect = async () => ({ uri: 'http://localhost:9/signin', receive: () => back, close: () => {} });
  const open = (url: URL): void => void idp.fetch(url).then((res) => answer(new URL(res.headers.get('location')!).searchParams));
  const r = await join({ file }, redirect, { dir: n.dir, signingKey: n.keys.signing.public, rules: true, fetch: fetchAll, now, log: quiet, open });
  assert.ok(r.ok, r.ok ? '' : r.why);
  n.contexts = await readContexts({ dir: n.dir, rules: true, log: quiet });
}

const listingOf = (n: Node, since: number): ListedNode => ({ name: n.name, sign: n.keys.signing.public, box: n.keys.encryption.public, since: new Date(since).toISOString() });

/**
 * A world of links that hand sealed envelopes to each other, as the hub would; every envelope kept. A `silent` node is
 * online and routed to, and hears nothing (a machine that hangs); an `offline` one the hub shows offline; `pins` are
 * each node's `hub.peers.json`.
 */
interface Mesh {
  links: Map<string, NodeLink>;
  sent: WireEnvelope[];
  silent: Set<string>;
  offline: Set<string>;
  pins: Map<string, Peers>;
  attach(n: Node, link: NodeLink): void;
}
function mesh(): Mesh {
  const links = new Map<string, NodeLink>();
  const sent: WireEnvelope[] = [];
  const silent = new Set<string>();
  const offline = new Set<string>();
  const pins = new Map<string, Peers>();
  return {
    links,
    sent,
    silent,
    offline,
    pins,
    attach(n, link) {
      links.set(n.name, link);
      link.attach({
        keys: n.keys,
        peers: () => pins.get(n.name) ?? {},
        transport: {
          sendWire: async (w) => {
            sent.push(w);
            const to = links.get(w.to);
            if (!to) return { rejected: 'unknown installation' };
            if (!silent.has(w.to)) setImmediate(() => void to.inbound(JSON.parse(JSON.stringify(w)) as WireEnvelope).catch(() => {}));
            return { routed: true };
          },
          presence: () => ({ online: [...links.keys()].filter((x) => !offline.has(x)) }),
        },
      });
    },
  };
}

/** Opens an envelope between two nodes of the world, as its receiver does: what was sealed in it. */
function opened(w: WireEnvelope, from: Node, to: Node): Sealed {
  const o = open(w, { senderKeys: [{ sign: from.keys.signing.public, box: from.keys.encryption.public }], own: to.keys });
  assert.ok(o.ok, `${from.name} → ${to.name} opens`);
  return parseSealed(o.content)!;
}

/** The world's one `keysOf` reads the providers' keys over HTTPS, unless they cannot be read (`keysDown`): a provider that is down. */
let keysDown = false;
/** While set, each read of the providers' keys waits for it: a read in progress, which holds the proof's verification. `keysAsked` counts the reads. */
let keysHeld: Promise<void> | undefined;
let keysAsked = 0;

/** Wait (real time) until `cond` holds: proofs are verified with the providers' keys, read over HTTPS. */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2_000 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), what);
}

// ── server: a real authority over its own files (RULES=1) ───────────────────────────────────────────

const SERVER: NodeSettings = { installation: 'server', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true };
const REGISTRY: ProjectsRegistry = {
  projects: [{ slug: 'shop', repos: ['Bluefin/shop'], tools: ['notes'] }],
  tools: [{ name: 'notes', url: 'https://notes.bluefin.example/mcp', risky: false }],
};

interface Server {
  n: Node;
  link: NodeLink;
  authority: Authority;
  store: Store;
  acted: { id: string; person?: string; org?: string; result: unknown }[];
  /** What the link told the operators. */
  alerts: string[];
  /** How often the link read server's sign-ins (`proofOf`). */
  proofReads: number;
  records(): RecordLine[];
}

function serverOf(n: Node, m: Mesh, keys: KeysOf): Server {
  writeFileSync(pathJoin(n.dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: 'U0MIRA', by: 'U0MIRA', at: '2026-12-01T10:00:00.000Z' }] }));
  const store = new Store(pathJoin(n.dir, 'state.json'));
  const rules = rulesAtBoot(true, store, SERVER, { AVEN_DIR: n.dir });
  assert.ok(rules);
  const reg = { current: REGISTRY };
  let authority: Authority | undefined;
  const onFiles = proofOnFiles(n.dir);
  const proofOf: ProofOf = (ctx, who, at) => (s.proofReads++, onFiles(ctx, who, at));
  const alerts: string[] = [];
  const link = createNodeLink({ node: n.name, state: store, contexts: () => n.contexts, authority: () => authority, dir: n.dir, keysOf: keys, clock: now, proofOf, alert: (x) => alerts.push(x) });
  authority = createAuthority({
    settings: { ...SERVER, contexts: n.contexts.map((c) => ({ org: c.name, operators: c.entry.operators })) },
    registry: () => reg.current, state: store, journal: rules.journal, record: rules.record, clock: now, tz: 'UTC',
    organisations: organisationsOf(reg, n.name, () => n.contexts), link,
  });
  m.attach(n, link);
  const acted: Server['acted'] = [];
  const s: Server = {
    n, link, authority, store, acted, alerts, proofReads: 0,
    records() {
      const d = pathJoin(n.dir, 'record');
      return existsSync(d) ? readdirSync(d).sort().flatMap((f) => readFileSync(pathJoin(d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
  };
  return s;
}

/** A rule written on `server` by Mira, its operator, at the chat. */
function allow(s: Server, text: string): void {
  const r = parseRule(text, t, 'UTC');
  assert.ok(!('error' in r), text);
  const done = s.authority.change({ id: `rule-${text}`, from: s.n.name, person: 'slack:U0MIRA', speaker: 'slack:U0MIRA', act: 'change', on: r.on, edit: { allow: r } }, 'chat');
  assert.ok(done.ok, done.ok ? '' : done.why);
}

/** What `server` answered `to`, opened with `to`'s keys: the last `done` it sent there. */
function answerTo(m: ReturnType<typeof mesh>, server: Node, to: Node): { message: Answer; proof: boolean } {
  const w = m.sent.filter((x) => x.from === server.name && x.to === to.name).at(-1);
  assert.ok(w, `${server.name} answered ${to.name}`);
  const o = open(w, { senderKeys: [{ sign: server.keys.signing.public, box: server.keys.encryption.public }], own: to.keys });
  assert.ok(o.ok);
  const s = parseSealed(o.content)!;
  assert.equal(s.method, 'done');
  return { message: s.payload.message as Answer, proof: s.payload.proof !== undefined };
}

/** A `do` sealed and signed by `from` with whatever proof it likes: what a rogue node, or a node with an old proof, sends. */
function rogueDo(from: Node, to: Node, payload: Payload): WireEnvelope {
  const id = Math.floor(Math.random() * 2 ** 48).toString(16).padStart(24, '0');
  return seal({ v: 2, id, from: from.name, to: to.name }, linkSealed('do', id, payload), { signing: from.keys.signing, recipientBox: to.keys.encryption.public });
}
const callNotes = (deadline: number, person = OWEN): WireAsk => ({ deadline, person, act: 'call', on: 'tool:server/notes' });

// ── the world: server, laptop and stray, each joined for real ────────────────────────────────────────

interface World {
  m: Mesh;
  server: Server;
  laptop: { n: Node; link: NodeLink; store: Store };
  stray: Node;
  bluefin: string;
  /** The list the hub sends under Bluefin's id. */
  list: ListedNode[];
}

/** The world, laptop having met server; with `serverSilent`, server hears nothing from the start, and laptop's introduction goes unanswered. */
async function world(o: { serverSilent?: boolean } = {}): Promise<World> {
  t = T0;
  keysDown = false;
  keysHeld = undefined;
  const [s, l, stray] = [node('server'), node('laptop'), node('stray')];
  await joinAs(s, idpBluefin, MIRA);
  await joinAs(l, idpBluefin, OWEN);
  await joinAs(stray, idpEve, EVE); // the entry a lying directory gave it: named `bluefin`, at another provider
  const bluefin = s.contexts[0]!.id;
  assert.notEqual(stray.contexts[0]!.id, bluefin, 'another entry is another organisation');
  const real = keysOf(fetchAll, now); // ONE per process: here, one for the whole world
  const keys: KeysOf = async (entry, kids) => {
    keysAsked++;
    await keysHeld;
    if (keysDown) throw new Error(`The keys of ${entry.name}'s provider cannot be read.`);
    return real(entry, kids);
  };
  const m = mesh();
  if (o.serverSilent) m.silent.add('server');
  const server = serverOf(s, m, keys);
  const laptopStore = new Store(pathJoin(l.dir, 'state.json'));
  const laptop = { n: l, store: laptopStore, link: createNodeLink({ node: 'laptop', state: laptopStore, contexts: () => l.contexts, authority: () => undefined, dir: l.dir, keysOf: keys, clock: now, alert: () => {} }) };
  m.attach(l, laptop.link);
  server.link.onAsk('call tool', (ask, _authority, proven) => {
    const result = `called ${ask.on.name} for ${ask.person}`;
    server.acted.push({ id: ask.id, person: ask.person, org: proven.org, result });
    return result;
  });
  // The hub's list for Bluefin's id: server first, laptop after it, stray last (it lists itself under Bluefin's id too).
  const list = [listingOf(s, T0), listingOf(l, T0 + MIN), listingOf(stray, T0 + 2 * MIN)];
  server.link.listed({ org: bluefin, nodes: list });
  laptop.link.listed({ org: bluefin, nodes: list }); // laptop introduces itself to server, listed before it
  if (!o.serverSilent) await until(() => isMember(laptopStore.linkNodes(), 'server', bluefin, t), 'laptop counts server as a member node');
  return { m, server, laptop, stray, bluefin, list };
}

/** Laptop's table says server's last proof in Bluefin ended a minute ago (*A pair that fell silent*): no member node, met again before an ask. */
function fellSilent(w: World): void {
  const row = w.laptop.store.linkNodes().server!;
  w.laptop.store.setLinkNodes({ ...w.laptop.store.linkNodes(), server: { ...row, orgs: { [w.bluefin]: t - MIN } } });
}

/** An agent message (`ask`) or the question (`agents`) that `from` makes in `org` with `proof`, sealed to `to`. */
function inOrg(from: Node, to: Node, method: 'ask' | 'agents', org: string, proof: unknown, message: unknown): WireEnvelope {
  const id = Math.floor(Math.random() * 2 ** 48).toString(16).padStart(24, '0');
  const sealed: Sealed = { from: 'owen-ops', to: method === 'agents' ? 'agents' : 'notes', method, task: id, payload: { domain: from.name, marks: {}, depth: 0, org, box: from.keys.encryption.public, proof: proof as Record<string, unknown>, message } };
  return seal({ v: 2, id, from: from.name, to: to.name }, sealed, { signing: from.keys.signing, recipientBox: to.keys.encryption.public });
}

describe('block 2 plugged into steps 4 and 5: real proofs, verified by `proven` over the providers\' keys', () => {
  test('A new machine introduces itself: laptop, listed after server, introduces itself, server answers with its proof, each counts the other', async () => {
    const w = await world();
    assert.ok(isMember(new Store(pathJoin(w.server.n.dir, 'state.json')).linkNodes(), 'laptop', w.bluefin, t), 'server counts laptop, from its introduction');
    const intro = answerTo(w.m, w.server.n, w.laptop.n);
    assert.deepEqual([intro.message, intro.proof], [{ ok: true }, true], "answered ok, with server's proof");
    assert.deepEqual(w.server.records(), [], 'an introduction is no ask: no record line');
    // Listed later: stray, listed after both, is sent nobody's proof.
    assert.deepEqual(w.m.sent.filter((x) => x.to === 'stray'), [], 'nothing reaches stray');
  });

  test('A proof under another entry: stray, listed under Bluefin\'s id, introduces itself with a proof from another provider — not a member, answered without server\'s proof', async () => {
    const w = await world();
    const proof = proofOnFiles(w.stray.dir)(w.stray.contexts[0]!, undefined, t)!.proof;
    w.server.link.inbound(rogueDo(w.stray, w.server.n, { domain: 'stray', marks: {}, depth: 0, org: w.bluefin, box: w.stray.keys.encryption.public, proof: proof as unknown as Record<string, unknown>, message: { deadline: t + 10 * MIN } }));
    await until(() => w.m.sent.some((x) => x.to === 'stray'), 'server answered stray');
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, proof: false });
    assert.equal(Object.hasOwn(new Store(pathJoin(w.server.n.dir, 'state.json')).linkNodes(), 'stray'), false, 'server does not count stray');
  });

  test('A proof copied from another node: stray\'s ask carries laptop\'s proof — not a member, nothing acted on, no record line', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes'); // whatever the rules open to Bluefin's nodes
    const laptops = proofOnFiles(w.laptop.n.dir)(w.laptop.n.contexts[0]!, OWEN, t)!.proof;
    await w.server.link.inbound(rogueDo(w.stray, w.server.n, { domain: 'stray', marks: {}, depth: 0, org: w.bluefin, box: w.stray.keys.encryption.public, proof: laptops as unknown as Record<string, unknown>, ask: callNotes(t + DO_MS) }));
    await until(() => w.m.sent.some((x) => x.to === 'stray'), 'server answered stray');
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, proof: false });
    assert.equal(w.server.acted.length, 0, 'nothing acted on');
    assert.deepEqual(w.server.records().filter((r) => r.via === 'link'), [], 'an envelope refused `not a member` leaves no line');
  });

  test('A proof that ended: laptop\'s own proof, past its sign-in\'s hours by server\'s clock — not a member', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    const old = proofOnFiles(w.laptop.n.dir)(w.laptop.n.contexts[0]!, OWEN, t)!;
    t = old.until + 30 * MIN; // twelve hours and a half after the sign-in: nobody renewed it
    await w.server.link.inbound(rogueDo(w.laptop.n, w.server.n, { domain: 'laptop', marks: {}, depth: 0, org: w.bluefin, box: w.laptop.n.keys.encryption.public, proof: old.proof as unknown as Record<string, unknown>, ask: callNotes(t + DO_MS) }));
    await until(() => w.m.sent.filter((x) => x.to === 'laptop').length === 2, 'server answered laptop');
    assert.deepEqual(answerTo(w.m, w.server.n, w.laptop.n), { message: { ok: false, refused: 'not a member' }, proof: false });
    assert.equal(w.server.acted.length, 0, 'nothing acted on');
    assert.equal(isMember(new Store(pathJoin(w.server.n.dir, 'state.json')).linkNodes(), 'laptop', w.bluefin, t), false, 'no member node once its last proof ended');
  });

  test('A pinned peer that is no member node: stray, pinned on server, asks in Bluefin\'s name with its own entry\'s proof — not a member, nothing acted on', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    w.m.pins.set('server', { stray: [{ sign: w.stray.keys.signing.public, box: w.stray.keys.encryption.public }] });
    const own = proofOnFiles(w.stray.dir)(w.stray.contexts[0]!, undefined, t)!.proof;
    await w.server.link.inbound(rogueDo(w.stray, w.server.n, { domain: 'stray', marks: {}, depth: 0, org: w.bluefin, box: w.stray.keys.encryption.public, proof: own as unknown as Record<string, unknown>, ask: callNotes(t + DO_MS, EVE) }));
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, proof: false });
    assert.equal(w.server.acted.length, 0, 'nothing acted on');
  });

  test('Cheap checks first: an envelope dropped on arrival, or from a node that proves nothing, never reads server\'s sign-ins; a member node\'s ask does', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    w.server.proofReads = 0;
    const forged = seal({ v: 2, id: 'f'.repeat(24), from: 'stray', to: 'server' }, linkSealed('do', 'f'.repeat(24), { domain: 'stray', marks: {}, depth: 0, org: w.bluefin, ask: callNotes(t + DO_MS) }), { signing: generateKeyFile().signing, recipientBox: w.server.n.keys.encryption.public });
    assert.deepEqual(await w.server.link.inbound(forged), { handled: true });
    const own = proofOnFiles(w.stray.dir)(w.stray.contexts[0]!, undefined, t)!.proof;
    await w.server.link.inbound(rogueDo(w.stray, w.server.n, { domain: 'stray', marks: {}, depth: 0, org: w.bluefin, box: w.stray.keys.encryption.public, proof: own as unknown as Record<string, unknown>, ask: callNotes(t + DO_MS, EVE) }));
    assert.equal(w.server.proofReads, 0, 'a bad signature and a stranger\'s ask cost no read of the sign-in files');
    const owens = proofOnFiles(w.laptop.n.dir)(w.laptop.n.contexts[0]!, OWEN, t)!.proof;
    await w.server.link.inbound(rogueDo(w.laptop.n, w.server.n, { domain: 'laptop', marks: {}, depth: 0, org: w.bluefin, box: w.laptop.n.keys.encryption.public, proof: owens as unknown as Record<string, unknown>, ask: callNotes(t + DO_MS) }));
    assert.equal(w.server.acted.length, 1);
    assert.ok(w.server.proofReads > 0, "a member node's answer carries server's proof");
  });

  test('A flood from a listed stranger writes nothing: its `do`s are answered `not a member` and their ids stay out of state.json; a member node\'s id is written before its ask is acted on', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    const file = pathJoin(w.server.n.dir, 'state.json');
    const before = readFileSync(file, 'utf8');
    const own = proofOnFiles(w.stray.dir)(w.stray.contexts[0]!, undefined, t)!.proof as unknown as Record<string, unknown>;
    const flood = Array.from({ length: 30 }, () => rogueDo(w.stray, w.server.n, { domain: 'stray', marks: {}, depth: 0, org: w.bluefin, box: w.stray.keys.encryption.public, proof: own, ask: callNotes(t + TASK_EXPIRY_MS - MIN, EVE) }));
    for (const x of flood) await w.server.link.inbound(x);
    const answered = () => w.m.sent.filter((x) => x.from === 'server' && x.to === 'stray').length;
    assert.equal(answered(), 30, 'each answered');
    assert.equal(readFileSync(file, 'utf8'), before, 'state.json untouched');
    // Delivered again in the same run: dropped as seen, not answered twice.
    await w.server.link.inbound(flood[0]!);
    assert.equal(answered(), 30);
    // A member node's ask: its id is in state.json when the act runs.
    const atAct: string[][] = [];
    w.server.link.onAsk('call tool', () => void atAct.push(Object.keys(new Store(file).linkSeen())));
    const owens = proofOnFiles(w.laptop.n.dir)(w.laptop.n.contexts[0]!, OWEN, t)!.proof;
    const ask = rogueDo(w.laptop.n, w.server.n, { domain: 'laptop', marks: {}, depth: 0, org: w.bluefin, box: w.laptop.n.keys.encryption.public, proof: owens as unknown as Record<string, unknown>, ask: callNotes(t + DO_MS) });
    await w.server.link.inbound(ask);
    assert.equal(atAct.length, 1);
    assert.ok(atAct[0]!.includes(`laptop/${ask.id}`), 'written before the act');
    assert.deepEqual(atAct[0]!.filter((k) => k.startsWith('stray/')), [], "and none of the stranger's");
  });

  test('Delivered again while it is decided: a member\'s ask whose proof waits on a read of the keys stays seen through a flood that pushes its id out of memory, and is acted on once; a stranger\'s id pushed out after its decision ended, delivered again, is answered `not a member` again, and nothing is acted on', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    const answers = (to: string) => w.m.sent.filter((x) => x.from === 'server' && x.to === to).length;
    const stranger = (): WireEnvelope => rogueDo(w.stray, w.server.n, { domain: 'stray', marks: {}, depth: 0, org: w.bluefin, box: w.stray.keys.encryption.public, ask: callNotes(t + DO_MS, EVE) });
    // A stranger's ask, decided before the rest: answered `not a member`, its id held in memory only.
    const x = stranger();
    await w.server.link.inbound(x);
    assert.equal(answers('stray'), 1);
    // Owen's ask E: admitted, its proof's verification waits on a read of the provider's keys.
    const owens = proofOnFiles(w.laptop.n.dir)(w.laptop.n.contexts[0]!, OWEN, t)!.proof as unknown as Record<string, unknown>;
    const e = rogueDo(w.laptop.n, w.server.n, { domain: 'laptop', marks: {}, depth: 0, org: w.bluefin, box: w.laptop.n.keys.encryption.public, proof: owens, ask: callNotes(t + DO_MS) });
    const toLaptop = answers('laptop');
    let release!: () => void;
    keysHeld = new Promise((r) => (release = r));
    const asked = keysAsked;
    const first = w.server.link.inbound(e);
    let again: ReturnType<typeof w.server.link.inbound>;
    try {
      await until(() => keysAsked > asked, "E's verification reads the keys");
      // Meanwhile SEEN_HELD_MAX + 1 proofless asks, admitted and decided: the oldest ids held in memory, x's and E's, go.
      await Promise.all(Array.from({ length: SEEN_HELD_MAX + 1 }, () => w.server.link.inbound(stranger())));
      assert.equal(answers('stray'), SEEN_HELD_MAX + 2);
      // The hub delivers E again while it is still decided.
      again = w.server.link.inbound(e);
    } finally {
      release(); // whatever failed above, no read of the keys stays held
      keysHeld = undefined;
    }
    await Promise.all([first, again]);
    assert.equal(w.server.acted.length, 1, 'acted on once');
    assert.equal(answers('laptop') - toLaptop, 1, 'answered once');
    assert.equal(w.server.records().filter((r) => r.via === 'link').length, 1, 'one record line');
    // E, decided, is in state.json: delivered once more, dropped as seen.
    await w.server.link.inbound(e);
    assert.equal(answers('laptop') - toLaptop, 1);
    // x, pushed out after its decision ended: decided again, `not a member`, nothing acted on.
    await w.server.link.inbound(x);
    assert.equal(answers('stray'), SEEN_HELD_MAX + 3);
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, proof: false });
    assert.equal(w.server.acted.length, 1);
  });

  test('The providers\' keys cannot be read: nothing is refused for it — an agent message from a member node is not taken (the hub delivers it again), a `do` is left without an answer and without a record line', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    const owens = proofOnFiles(w.laptop.n.dir)(w.laptop.n.contexts[0]!, OWEN, t)!.proof;
    const message = inOrg(w.laptop.n, w.server.n, 'ask', w.bluefin, owens, { role: 'user', parts: [{ kind: 'text', text: 'how is shop?' }] });
    const answers = () => w.m.sent.filter((x) => x.from === 'server' && x.to === 'laptop').length;
    const answered = answers();
    keysDown = true;
    await assert.rejects(w.server.link.inbound(message), /cannot be verified now: The keys of bluefin's provider cannot be read/);
    await w.server.link.inbound(rogueDo(w.laptop.n, w.server.n, { domain: 'laptop', marks: {}, depth: 0, org: w.bluefin, box: w.laptop.n.keys.encryption.public, proof: owens as unknown as Record<string, unknown>, ask: callNotes(t + DO_MS) }));
    assert.equal(answers(), answered, 'no `not a member` for want of keys');
    assert.deepEqual([w.server.acted.length, w.server.records().filter((r) => r.via === 'link').length], [0, 0]);
    keysDown = false;
    const again = await w.server.link.inbound(message);
    assert.ok('delivery' in again && again.delivery.env.method === 'ask', 'delivered again, it reaches the service');
  });
});

describe("block 3 plugged into step 7: the authority's check, the act, the one record line with `via: link`", () => {
  test('An ask covered by a rule is acted on and recorded; the same ask without the rule is `refused: not allowed`, and recorded too', async () => {
    const w = await world();
    // Without a rule: refused, nothing called, one line.
    const refused = await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN });
    assert.deepEqual(refused, { ended: 'refused: not allowed' });
    assert.equal(w.server.acted.length, 0, 'nothing acted on');
    // Mira lets Bluefin's nodes call notes; Owen asks again.
    allow(w.server, 'nodes:bluefin call tool:notes');
    const ok = await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN });
    assert.deepEqual(ok, { ok: true, result: `called notes for ${OWEN}` });
    assert.deepEqual(w.server.acted.map((a) => [a.person, a.org]), [[OWEN, 'bluefin']], "acted on once, for Owen's proven e-mail, in Bluefin");
    const lines = w.server.records().filter((r) => r.via === 'link');
    assert.equal(lines.length, 2, 'one line per ask');
    assert.deepEqual(lines.map((r) => [r.from, r.org, r.person, r.via]), [['laptop', 'bluefin', OWEN, 'link'], ['laptop', 'bluefin', OWEN, 'link']]);
    assert.equal(lines[0]!.ask === lines[1]!.ask, false);
    assert.equal(lines[1]!.ask, w.server.acted[0]!.id, 'the acted ask is the second line');
    assert.equal(JSON.stringify(lines[0]).includes('nodes:bluefin'), false, 'the refused one names no rule');
    assert.ok(JSON.stringify(lines[1]).includes('nodes:bluefin'), 'the allowed one names the rule that let it through');
  });

  test('Nothing on the node acts on that kind of ask yet: `refused: not allowed`, recorded with the reason', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin see project:shop');
    const r = await w.laptop.link.send('server', { act: 'see', on: 'project:server/shop' }, { person: OWEN });
    assert.deepEqual(r, { ended: 'refused: not allowed' });
    const line = w.server.records().find((x) => x.via === 'link')!;
    assert.match(JSON.stringify(line), /nothing on server acts on `see project` from another node/);
  });

  test('A handler that throws: recorded refused with its first line, and the ask is left without an answer', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    w.server.link.onAsk('call tool', () => {
      throw new Error('notes is down\nstack…');
    });
    const r = await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes', deadline: t + 400 }, { person: OWEN });
    assert.deepEqual(r, { ended: 'no answer' });
    const line = w.server.records().find((x) => x.via === 'link')!;
    assert.match(JSON.stringify(line), /notes is down/);
    assert.equal(JSON.stringify(line).includes('stack'), false);
  });

  test('A handler reads what the ask carried and may refuse in words the answer carries: `not allowed` with its sentence, told to the asker and recorded; `not approved` alone', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    const inputs: unknown[] = [];
    w.server.link.onAsk('call tool', (_ask, _authority, _proven, input) => {
      inputs.push(input);
      const fn = (input as { function?: string } | undefined)?.function;
      if (fn === 'wipe') throw new Refused('not approved');
      if (fn === 'gone') throw new Refused('not allowed', 'the function `gone` is not one `notes` has on `server`\nand a line nobody is told');
      return 'read';
    });
    const call = (fn: string) => w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes', input: { function: fn, arguments: { q: 'x' } } }, { person: OWEN });
    assert.deepEqual(await call('read'), { ok: true, result: 'read' });
    assert.deepEqual(await call('gone'), { ended: 'refused: not allowed', why: 'the function `gone` is not one `notes` has on `server`' });
    assert.deepEqual(await call('wipe'), { ended: 'refused: not approved' });
    assert.deepEqual(inputs, ['read', 'gone', 'wipe'].map((f) => ({ function: f, arguments: { q: 'x' } })));
    const lines = w.server.records().filter((r) => r.via === 'link');
    assert.deepEqual(lines.map((r) => [r.answer, r.why]), [['done', undefined], ['refused', 'the function `gone` is not one `notes` has on `server`'], ['refused', 'not approved']]);
    assert.equal(JSON.stringify(lines).includes('"q"'), false, 'no content of a call in the record');
  });

  test('A person not signed in on the asking node sends nothing; a thing of the asking node is decided there', async () => {
    const w = await world();
    assert.deepEqual(await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: 'slack:U0SAM' }), { unsent: 'signed out', why: 'run `aven login bluefin`' });
    assert.deepEqual(await w.laptop.link.send('laptop', { act: 'call', on: 'tool:laptop/notes' }, { person: OWEN }), { here: true });
    assert.equal(w.m.sent.filter((x) => x.from === 'laptop').length, 1, 'only the introduction ever left laptop');
  });

  test("A proof that holds, for another person than the ask names: a rule for that person does not cover it", async () => {
    const w = await world();
    allow(w.server, `bluefin:${MIRA} call tool:notes`);
    const owens = proofOnFiles(w.laptop.n.dir)(w.laptop.n.contexts[0]!, OWEN, t)!.proof as unknown as Record<string, unknown>;
    const asking = (person: string) => rogueDo(w.laptop.n, w.server.n, { domain: 'laptop', marks: {}, depth: 0, org: w.bluefin, box: w.laptop.n.keys.encryption.public, proof: owens, ask: callNotes(t + DO_MS, person) });
    await w.server.link.inbound(asking(MIRA));
    assert.deepEqual(answerTo(w.m, w.server.n, w.laptop.n).message, { ok: false, refused: 'not allowed' }, "Mira named, Owen's proof");
    assert.equal(w.server.acted.length, 0, 'nothing acted on');
  });
});

describe('the running link: introductions, deadlines, answers, the operators told', () => {
  test('A pair that fell silent: laptop introduces itself first, server answers, then the ask goes — four envelopes, in that order, the ask never twice', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    fellSilent(w);
    const from = w.m.sent.length;
    assert.deepEqual(await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN }), { ok: true, result: `called notes for ${OWEN}` });
    const wires = w.m.sent.slice(from);
    assert.deepEqual(wires.map((x) => `${x.from}->${x.to}`), ['laptop->server', 'server->laptop', 'laptop->server', 'server->laptop']);
    const intro = opened(wires[0]!, w.laptop.n, w.server.n);
    const ask = opened(wires[2]!, w.laptop.n, w.server.n);
    assert.deepEqual([intro.method, intro.payload.ask, ask.method, ask.payload.ask?.on], ['do', undefined, 'do', 'tool:server/notes'], 'an introduction (a `do` without an ask), then the ask');
    assert.equal(w.server.acted.length, 1);
  });

  test('A pair that fell silent, the other node hanging: the ask ends `no answer` at ITS deadline, not the introduction\'s; only the introduction left', async () => {
    const w = await world();
    fellSilent(w);
    w.m.silent.add('server');
    const from = w.m.sent.length;
    const began = performance.now();
    assert.deepEqual(await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes', deadline: t + 300 }, { person: OWEN }), { ended: 'no answer' });
    assert.ok(performance.now() - began < 5_000, 'at the ask\'s 300 ms');
    assert.deepEqual(w.m.sent.slice(from).map((x) => opened(x, w.laptop.n, w.server.n).payload.ask), [undefined], 'the introduction, and no ask');
  });

  test('An introduction on its way is not sent again on presence; one that ran out unanswered is (D8)', async () => {
    const w = await world({ serverSilent: true });
    const intros = () => w.m.sent.filter((x) => x.from === 'laptop' && x.to === 'server').length;
    assert.equal(intros(), 1, 'introduced on the list');
    w.laptop.link.presence(['server', 'laptop']);
    assert.equal(intros(), 1, 'on its way: not again');
    t += INTRODUCTION_MS + 1;
    w.laptop.link.presence(['server', 'laptop']);
    assert.equal(intros(), 2, 'ran out at the hub: again');
  });

  test('An answer is taken only from the node asked, for the ask it names: a `done` from stray for laptop\'s ask, and server\'s for an ask never sent, change nothing; server\'s own then ends it', async () => {
    const w = await world();
    w.m.silent.add('server');
    const asked = w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN });
    await until(() => w.m.sent.at(-1)!.from === 'laptop', 'the ask left');
    const id = w.m.sent.at(-1)!.id;
    const done = (from: Node, task: string, proof: unknown, result: string) =>
      seal({ v: 2, id: 'e'.repeat(24), from: from.name, to: 'laptop' }, linkSealed('done', task, { domain: from.name, marks: {}, depth: 0, org: w.bluefin, box: from.keys.encryption.public, proof: proof as Record<string, unknown>, message: { ok: true, result } }), { signing: from.keys.signing, recipientBox: w.laptop.n.keys.encryption.public });
    const strays = proofOnFiles(w.stray.dir)(w.stray.contexts[0]!, undefined, t)!.proof;
    const miras = proofOnFiles(w.server.n.dir)(w.server.n.contexts[0]!, undefined, t)!.proof;
    await w.laptop.link.inbound(done(w.stray, id, strays, 'from stray'));
    await w.laptop.link.inbound(done(w.server.n, 'd'.repeat(24), miras, 'for another ask'));
    await w.laptop.link.inbound(done(w.server.n, id, miras, 'from server'));
    assert.deepEqual(await asked, { ok: true, result: 'from server' }, 'the first answer it took is the right one');
  });

  test("A list under an id this node does not hold is not heard; a node the hub shows offline is asked nothing (`no answer` at once)", async () => {
    const w = await world();
    w.laptop.link.listed({ org: w.stray.contexts[0]!.id, nodes: [listingOf(w.stray, T0)] });
    assert.deepEqual(Object.keys(w.laptop.link.known().listings), [w.bluefin]);
    w.m.offline.add('server');
    const from = w.m.sent.length;
    assert.deepEqual(await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN }), { unsent: 'no answer', why: 'server is offline' });
    assert.equal(w.m.sent.length, from, 'nothing sent');
  });

  test('A member under another node\'s name: lists that show laptop with other keys tell server\'s operators once, around a restart too; the kept key stays', async () => {
    const w = await world();
    const lying = (k: KeyFile): ListedNode[] => w.list.map((n) => (n.name === 'laptop' ? { ...n, sign: k.signing.public, box: k.encryption.public } : n));
    w.server.link.listed({ org: w.bluefin, nodes: lying(generateKeyFile()) });
    w.server.link.listed({ org: w.bluefin, nodes: lying(generateKeyFile()) });
    assert.equal(w.server.alerts.length, 1, 'told once');
    assert.match(w.server.alerts[0]!, /lists `laptop` with another key/);
    // A restart: a new link over the same state.json.
    const again = createNodeLink({ node: 'server', state: w.server.store, contexts: () => w.server.n.contexts, authority: () => undefined, dir: w.server.n.dir, keysOf: async () => new Map(), clock: now, alert: (x) => w.server.alerts.push(x) });
    again.attach({ keys: w.server.n.keys, peers: () => ({}), transport: { sendWire: async () => ({ routed: true }), presence: () => ({ online: [] }) } });
    again.listed({ org: w.bluefin, nodes: lying(generateKeyFile()) });
    assert.equal(w.server.alerts.length, 1, 'not told again');
    assert.equal(w.server.store.linkNodes().laptop!.sign, w.laptop.n.keys.signing.public, 'the first proved key stays');
  });

  test('The question `agents` (D14): a member node\'s is answered with the cards, sealed back with Bluefin\'s id, server\'s box and proof; a stranger\'s `refused: not a member`; one without a deadline is dropped', async () => {
    const w = await world();
    const cards = [{ node: 'server', projects: ['shop'] }];
    const asked: { from: string; org: string; person: string }[] = [];
    w.server.link.onAsk('agents', (q, _authority, proven) => (asked.push({ from: q.from, org: q.org, person: proven.signIn.person }), { cards }));
    const owens = proofOnFiles(w.laptop.n.dir)(w.laptop.n.contexts[0]!, OWEN, t)!.proof;
    const q = inOrg(w.laptop.n, w.server.n, 'agents', w.bluefin, owens, { deadline: t + 30_000 });
    assert.deepEqual(await w.server.link.inbound(q), { handled: true });
    const back = opened(w.m.sent.at(-1)!, w.server.n, w.laptop.n);
    assert.deepEqual([back.method, back.task, back.to, back.payload.org, back.payload.box, back.payload.proof !== undefined, back.payload.message], ['cards', opened(q, w.laptop.n, w.server.n).task, 'owen-ops', w.bluefin, w.server.n.keys.encryption.public, true, { cards }]);
    assert.deepEqual(asked, [{ from: 'laptop', org: 'bluefin', person: OWEN }]);
    const strays = proofOnFiles(w.stray.dir)(w.stray.contexts[0]!, undefined, t)!.proof;
    await w.server.link.inbound(inOrg(w.stray, w.server.n, 'agents', w.bluefin, strays, { deadline: t + 30_000 }));
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, proof: false });
    const sent = w.m.sent.length;
    await w.server.link.inbound(inOrg(w.laptop.n, w.server.n, 'agents', w.bluefin, owens, {}));
    assert.equal(w.m.sent.length, sent, 'no deadline: malformed, dropped');
    assert.equal(asked.length, 1);
  });
});
