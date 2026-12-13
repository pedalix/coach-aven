// The link between nodes, running (OpenSpec `node-login`, tasks 6.2, 6.3, 10.8 and 10.10): block 2's admissions and
// proofs plugged into the receiver's steps 4 and 5, block 3's check and record into its step 7, through `createNodeLink`.
//
// Everything is real but the network: each node is a fresh installation directory with its own key file; `server`
// creates Bluefin and keeps its key, `laptop` joins it with the admission server's operator makes (the verbs of
// src/org/orgs.ts, over files); a person signs in with block 2's `signIn` against a fake provider
// (src/fixtures/org/fakeprovider.ts: an HTTPS server on a loopback port, signing ID tokens by the test's clock). The link
// reads a person's proof from those files (`proofFor`), and verifies proofs with `personBy` over the providers' keys,
// read over HTTPS by ONE `keysOf`. `server` decides with a real authority (`createAuthority` over its own journal, record
// and state.json, RULES=1). The links talk through a transport of this file that hands a sealed envelope from one to
// the other, as the hub would; a rogue's envelope is sealed by hand. Persons: Owen on `laptop`, Mira on `server`
// (Bluefin's provider), Eve on `stray`, which keeps the key of another organisation that calls itself `bluefin`.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { createAuthority, type Authority } from '../authority.js';
import { startFakeProvider, type FakeIdp } from '../fixtures/org/fakeprovider.js';
import { keysOf } from '../org/keys.js';
import { signIn, type Redirect } from '../org/node.js';
import { admit, create, join, readContexts, remove, setProvider, takeEntry, type Context } from '../org/orgs.js';
import { codeOf } from '../org/admission.js';
import type { OrgEntry } from '../org/entry.js';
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
import { Refused, SEEN_HELD_MAX, createNodeLink, proofOnFiles, type NodeLink } from './nodelink.js';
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

const me = (n: Node) => ({ dir: n.dir, rules: true, me: { name: n.name, key: n.keys.signing.public }, now, log: quiet });
const reread = (n: Node): void => void (n.contexts = readContexts({ dir: n.dir, rules: true, log: quiet }));
/** The organisation `bluefin` made on node `n`, its people at `idp`. */
function creates(n: Node, idp: FakeIdp): void {
  const made = create('bluefin', me(n));
  assert.ok(made.ok, made.ok ? '' : made.why);
  const named = setProvider('bluefin', idp.provider, me(n));
  assert.ok(named.ok, named.ok ? '' : named.why);
  reread(n);
}
/** `keeper`'s operator admits `n` by its code, and `n` joins with the admission. */
function joins(n: Node, keeper: Node): void {
  const a = admit('bluefin', codeOf(me(n).me), me(keeper));
  assert.ok(a.ok, a.ok ? '' : a.why);
  const j = join(a.token, me(n));
  assert.ok(j.ok, j.ok ? '' : j.why);
  for (const x of [n, keeper]) reread(x);
}
/**
 * `person` signs in on node `n` with block 2's `signIn`. The code comes back without a listener: the "browser" asks the
 * provider's authorization endpoint and hands the redirect's query to the waiting sign-in, as the loopback listener would.
 */
async function signsIn(n: Node, idp: FakeIdp, person: string): Promise<void> {
  idp.signInAs(person);
  let answer!: (q: URLSearchParams) => void;
  const back = new Promise<URLSearchParams>((r) => (answer = r));
  const redirect: Redirect = async () => ({ uri: 'http://localhost:9/signin', receive: () => back, close: () => {} });
  const open = (url: URL): void => void idp.fetch(url).then((res) => answer(new URL(res.headers.get('location')!).searchParams));
  const r = await signIn('bluefin', redirect, { dir: n.dir, signingKey: n.keys.signing.public, rules: true, fetch: fetchAll, now, log: quiet, open });
  assert.ok(r.ok, r.ok ? '' : r.why);
}
/** The plane's `takeEntry` over a node's files. */
const takes = (n: Node) => (entry: OrgEntry): Context | undefined => {
  const ctx = takeEntry(entry, { dir: n.dir, now, log: quiet });
  if (ctx) n.contexts = n.contexts.map((c) => (c.id === ctx.id ? ctx : c));
  return ctx;
};
/** What a node shows of itself in an organisation's name (`org`, its own by default): the fields of an introduction, but for its deadline. */
const shows = (n: Node, org = n.contexts[0]!.id): Payload => ({ domain: n.name, marks: {}, depth: 0, org, box: n.keys.encryption.public, admission: { ...n.contexts[0]!.admission } });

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
  records(): RecordLine[];
}

function serverOf(n: Node, m: Mesh, keys: KeysOf): Server {
  writeFileSync(pathJoin(n.dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: 'U0MIRA', by: 'U0MIRA', at: '2026-12-01T10:00:00.000Z' }] }));
  const store = new Store(pathJoin(n.dir, 'state.json'));
  const rules = rulesAtBoot(true, store, SERVER, { AVEN_DIR: n.dir });
  assert.ok(rules);
  const reg = { current: REGISTRY };
  let authority: Authority | undefined;
  const alerts: string[] = [];
  const link = createNodeLink({ node: n.name, state: store, contexts: () => n.contexts, takeEntry: takes(n), authority: () => authority, dir: n.dir, keysOf: keys, clock: now, alert: (x) => alerts.push(x) });
  authority = createAuthority({
    settings: { ...SERVER, contexts: n.contexts.map((c) => ({ org: c.name, operators: c.entry.operators! })) },
    registry: () => reg.current, state: store, journal: rules.journal, record: rules.record, clock: now, tz: 'UTC',
    organisations: organisationsOf(reg, n.name, () => n.contexts), link,
  });
  m.attach(n, link);
  const acted: Server['acted'] = [];
  const s: Server = {
    n, link, authority, store, acted, alerts,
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

/** What `server` answered `to`, opened with `to`'s keys: the last `done` it sent there, and what of admission, entry and proof it carried. */
function answerTo(m: ReturnType<typeof mesh>, server: Node, to: Node): { message: Answer; shows: string[] } {
  const w = m.sent.filter((x) => x.from === server.name && x.to === to.name).at(-1);
  assert.ok(w, `${server.name} answered ${to.name}`);
  const o = open(w, { senderKeys: [{ sign: server.keys.signing.public, box: server.keys.encryption.public }], own: to.keys });
  assert.ok(o.ok);
  const s = parseSealed(o.content)!;
  assert.equal(s.method, 'done');
  return { message: s.payload.message as Answer, shows: (['admission', 'entry', 'proof'] as const).filter((k) => s.payload[k] !== undefined) };
}

/** A `do` sealed and signed by `from`, carrying what it likes: what a rogue node sends. */
function rogueDo(from: Node, to: Node, payload: Payload): WireEnvelope {
  const id = Math.floor(Math.random() * 2 ** 48).toString(16).padStart(24, '0');
  return seal({ v: 2, id, from: from.name, to: to.name }, linkSealed('do', id, payload), { signing: from.keys.signing, recipientBox: to.keys.encryption.public });
}
const callNotes = (deadline: number, person = OWEN): WireAsk => ({ deadline, person, act: 'call', on: 'tool:server/notes' });

// ── the world: server, laptop and stray, each joined for real ────────────────────────────────────────

interface World {
  m: Mesh;
  server: Server;
  laptop: { n: Node; link: NodeLink; store: Store; alerts: string[] };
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
  creates(s, idpBluefin);
  joins(l, s);
  await signsIn(s, idpBluefin, MIRA);
  await signsIn(l, idpBluefin, OWEN);
  creates(stray, idpEve); // another organisation that calls itself `bluefin`
  await signsIn(stray, idpEve, EVE);
  const bluefin = s.contexts[0]!.id;
  assert.notEqual(stray.contexts[0]!.id, bluefin, 'another key is another organisation');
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
  const alerts: string[] = [];
  const laptop = { n: l, store: laptopStore, alerts, link: createNodeLink({ node: 'laptop', state: laptopStore, contexts: () => l.contexts, takeEntry: takes(l), authority: () => undefined, dir: l.dir, keysOf: keys, clock: now, alert: (x) => void alerts.push(x) }) };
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
  if (!o.serverSilent) await until(() => isMember(laptopStore.linkNodes(), 'server', l.contexts[0]!), 'laptop counts server as a member node');
  return { m, server, laptop, stray, bluefin, list };
}

/** Whether `server`'s state.json counts `name` as a member node of Bluefin. */
const counts = (w: World, name: string): boolean => isMember(new Store(pathJoin(w.server.n.dir, 'state.json')).linkNodes(), name, w.server.n.contexts[0]!);
/** Owen's proof on laptop, as his asks carry it. */
const owens = (w: World): Record<string, unknown> => proofOnFiles(w.laptop.n.dir)(w.laptop.n.contexts[0]!, OWEN, t)!.proof as unknown as Record<string, unknown>;

/** An agent message (`ask`) or the question (`agents`) that `from` makes in `org`, sealed to `to`. */
function inOrg(from: Node, to: Node, method: 'ask' | 'agents', org: string, message: unknown): WireEnvelope {
  const id = Math.floor(Math.random() * 2 ** 48).toString(16).padStart(24, '0');
  const sealed: Sealed = { from: 'owen-ops', to: method === 'agents' ? 'agents' : 'notes', method, task: id, payload: { ...shows(from, org), message } };
  return seal({ v: 2, id, from: from.name, to: to.name }, sealed, { signing: from.keys.signing, recipientBox: to.keys.encryption.public });
}

describe('block 2 plugged into steps 4 and 5: admissions their organisation signed, and real proofs verified over the providers\' keys', () => {
  test('Scenario: A new machine introduces itself — laptop, listed after server, introduces itself, server answers with its own admission, each counts the other; Scenario: Listed later — nothing reaches stray', async () => {
    const w = await world();
    assert.ok(counts(w, 'laptop'), 'server counts laptop, from its introduction');
    assert.deepEqual(answerTo(w.m, w.server.n, w.laptop.n), { message: { ok: true }, shows: ['admission', 'entry'] }, "answered ok, with server's admission and Bluefin's entry");
    assert.deepEqual(w.server.records(), [], 'an introduction is no ask: no record line');
    // laptop does not keep Bluefin's key, so it writes to nobody listed after it
    assert.deepEqual(w.m.sent.filter((x) => x.from === 'laptop' && x.to === 'stray'), []);
  });

  test('an admission under another key: stray, listed under Bluefin\'s id, shows the one its own `bluefin` signed — not a member, answered with Bluefin\'s entry and without server\'s admission', async () => {
    const w = await world();
    await w.server.link.inbound(rogueDo(w.stray, w.server.n, { ...shows(w.stray, w.bluefin), message: { deadline: t + 10 * MIN } }));
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, shows: ['entry'] });
    assert.equal(Object.hasOwn(new Store(pathJoin(w.server.n.dir, 'state.json')).linkNodes(), 'stray'), false, 'server does not count stray');
  });

  test('an admission and a proof copied from another node: stray\'s ask carries laptop\'s — not a member, nothing acted on, no record line', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes'); // whatever the rules open to Bluefin's nodes
    await w.server.link.inbound(rogueDo(w.stray, w.server.n, { ...shows(w.laptop.n), domain: 'stray', box: w.stray.keys.encryption.public, proof: owens(w), ask: callNotes(t + DO_MS) }));
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, shows: ['entry'] });
    assert.equal(w.server.acted.length, 0, 'nothing acted on');
    assert.deepEqual(w.server.records().filter((r) => r.via === 'link'), [], 'an envelope refused `not a member` leaves no line');
  });

  test('membership has no end, a sign-in has one: past Owen\'s sign-in\'s hours laptop is a member node still, served by a rule for Bluefin\'s nodes and refused by one for its staff', async () => {
    const w = await world();
    allow(w.server, 'bluefin:group:staff call tool:notes');
    const proof = owens(w);
    const ask = async (): Promise<Answer> => {
      await w.server.link.inbound(rogueDo(w.laptop.n, w.server.n, { ...shows(w.laptop.n), proof, ask: callNotes(t + DO_MS) }));
      return answerTo(w.m, w.server.n, w.laptop.n).message;
    };
    assert.equal((await ask()).ok, true);
    t += 12 * H + 30 * MIN; // nobody renewed the sign-in
    assert.deepEqual(await ask(), { ok: false, refused: 'not allowed' });
    allow(w.server, 'nodes:bluefin call tool:notes');
    assert.equal((await ask()).ok, true);
    assert.ok(counts(w, 'laptop'));
  });

  test('A pinned peer that is no member node: stray, pinned on server, asks in Bluefin\'s name with its own admission — not a member, nothing acted on', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    w.m.pins.set('server', { stray: [{ sign: w.stray.keys.signing.public, box: w.stray.keys.encryption.public }] });
    await w.server.link.inbound(rogueDo(w.stray, w.server.n, { ...shows(w.stray, w.bluefin), ask: callNotes(t + DO_MS, EVE) }));
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, shows: ['entry'] });
    assert.equal(w.server.acted.length, 0, 'nothing acted on');
  });

  test('an organisation with a provider that cannot be reached is an organisation still: introductions, agent messages and asks that name nobody need no provider', async () => {
    const w = await world();
    keysDown = true;
    allow(w.server, 'nodes:bluefin call tool:notes');
    await w.server.link.inbound(rogueDo(w.laptop.n, w.server.n, { ...shows(w.laptop.n), message: { deadline: t + 10 * MIN } }));
    assert.deepEqual(answerTo(w.m, w.server.n, w.laptop.n).message, { ok: true });
    const taken = await w.server.link.inbound(inOrg(w.laptop.n, w.server.n, 'ask', w.bluefin, { role: 'user', parts: [{ kind: 'text', text: 'how is shop?' }] }));
    assert.ok('delivery' in taken && taken.delivery.env.method === 'ask');
    const { person: _, ...nobodys } = callNotes(t + DO_MS);
    await w.server.link.inbound(rogueDo(w.laptop.n, w.server.n, { ...shows(w.laptop.n), ask: nobodys }));
    assert.equal(answerTo(w.m, w.server.n, w.laptop.n).message.ok, true);
  });

  test('A flood from a listed stranger writes nothing: its `do`s are answered `not a member` and their ids stay out of state.json; a member node\'s id is written before its ask is acted on', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    const file = pathJoin(w.server.n.dir, 'state.json');
    const before = readFileSync(file, 'utf8');
    const flood = Array.from({ length: 30 }, () => rogueDo(w.stray, w.server.n, { ...shows(w.stray, w.bluefin), ask: callNotes(t + TASK_EXPIRY_MS - MIN, EVE) }));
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
    const ask = rogueDo(w.laptop.n, w.server.n, { ...shows(w.laptop.n), proof: owens(w), ask: callNotes(t + DO_MS) });
    await w.server.link.inbound(ask);
    assert.equal(atAct.length, 1);
    assert.ok(atAct[0]!.includes(`laptop/${ask.id}`), 'written before the act');
    assert.deepEqual(atAct[0]!.filter((k) => k.startsWith('stray/')), [], "and none of the stranger's");
  });

  test('Delivered again while it is decided: a member\'s ask whose proof waits on a read of the keys stays seen through a flood that pushes its id out of memory, and is acted on once; a stranger\'s id pushed out after its decision ended, delivered again, is answered `not a member` again, and nothing is acted on', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    const answers = (to: string) => w.m.sent.filter((x) => x.from === 'server' && x.to === to).length;
    const stranger = (): WireEnvelope => rogueDo(w.stray, w.server.n, { ...shows(w.stray, w.bluefin), ask: callNotes(t + DO_MS, EVE) });
    // A stranger's ask, decided before the rest: answered `not a member`, its id held in memory only.
    const x = stranger();
    await w.server.link.inbound(x);
    assert.equal(answers('stray'), 1);
    // Owen's ask E: admitted, its proof's verification waits on a read of the provider's keys.
    const e = rogueDo(w.laptop.n, w.server.n, { ...shows(w.laptop.n), proof: owens(w), ask: callNotes(t + DO_MS) });
    const toLaptop = answers('laptop');
    let release!: () => void;
    keysHeld = new Promise((r) => (release = r));
    const asked = keysAsked;
    const first = w.server.link.inbound(e);
    let again: ReturnType<typeof w.server.link.inbound>;
    try {
      await until(() => keysAsked > asked, "E's verification reads the keys");
      // Meanwhile SEEN_HELD_MAX + 1 strangers' asks, admitted and decided: the oldest ids held in memory, x's and E's, go.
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
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, shows: ['entry'] });
    assert.equal(w.server.acted.length, 1);
  });

  test('The providers\' keys cannot be read: nothing is refused for it — an ask that carries a proof is left without an answer and without a record line, and its id is seen', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    const answers = () => w.m.sent.filter((x) => x.from === 'server' && x.to === 'laptop').length;
    const answered = answers();
    keysDown = true;
    await w.server.link.inbound(rogueDo(w.laptop.n, w.server.n, { ...shows(w.laptop.n), proof: owens(w), ask: callNotes(t + DO_MS) }));
    assert.equal(answers(), answered, 'no refusal for want of keys');
    assert.deepEqual([w.server.acted.length, w.server.records().filter((r) => r.via === 'link').length], [0, 0]);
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
    assert.deepEqual(w.m.sent.filter((x) => x.from === 'laptop' && opened(x, w.laptop.n, w.server.n).payload.ask), [], 'introductions left laptop, and no ask');
  });

  test("A proof that holds, for another person than the ask names: a rule for that person does not cover it", async () => {
    const w = await world();
    allow(w.server, `bluefin:${MIRA} call tool:notes`);
    const asking = (person: string) => rogueDo(w.laptop.n, w.server.n, { ...shows(w.laptop.n), proof: owens(w), ask: callNotes(t + DO_MS, person) });
    await w.server.link.inbound(asking(MIRA));
    assert.deepEqual(answerTo(w.m, w.server.n, w.laptop.n).message, { ok: false, refused: 'not allowed' }, "Mira named, Owen's proof");
    assert.equal(w.server.acted.length, 0, 'nothing acted on');
  });
});

describe('the running link: introductions, deadlines, answers, the operators told', () => {
  test('Scenario: Told it was removed — server removes laptop while it is online: laptop takes the entry from server\'s introduction, tells its operators once, withdraws its listing there, and Owen\'s next ask is not sent; Scenario: The context stays', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    assert.deepEqual(w.laptop.link.listing(), [w.bluefin]);
    const gone = remove('bluefin', 'laptop', me(w.server.n));
    assert.ok(gone.ok);
    reread(w.server.n);
    w.server.link.orgsChanged();
    await until(() => w.laptop.alerts.length > 0, 'laptop read that it was removed');
    assert.match(w.laptop.alerts[0]!, /^This node \(`laptop`\) was removed from the organisation bluefin/);
    assert.deepEqual(w.laptop.link.listing(), []);
    assert.deepEqual(await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN }), { unsent: 'not a member', why: 'this node was removed from bluefin' });
    assert.equal(counts(w, 'laptop'), false);
    // told once, and whoever asks: the context stays until its own operator leaves
    await w.laptop.link.inbound(rogueDo(w.server.n, w.laptop.n, { ...shows(w.server.n), entry: { ...w.server.n.contexts[0]!.entry }, message: { deadline: t + MIN } }));
    assert.equal(w.laptop.alerts.length, 1);
    assert.equal(readContexts({ dir: w.laptop.n.dir, rules: true, log: quiet }).length, 1);
    // admitted again, with the next entry: server introduces itself, and laptop's next ask is heard
    const again = admit('bluefin', codeOf(me(w.laptop.n).me), me(w.server.n));
    assert.ok(again.ok && again.changed);
    reread(w.server.n);
    w.server.link.orgsChanged();
    await until(() => w.laptop.link.listing().length === 1, 'laptop read that it is in again');
    assert.equal((await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN }) as { ok?: boolean }).ok, true);
  });

  test('Scenario: A removed node that was not told — server offline to laptop when it removed it: laptop\'s next ask is answered `refused: not a member` with the entry, and laptop learns of it from there', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    assert.ok(remove('bluefin', 'laptop', me(w.server.n)).ok);
    reread(w.server.n); // read, and no introduction gone out yet
    assert.deepEqual(await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN }), { ended: 'refused: not a member' });
    assert.equal(w.server.acted.length, 0);
    assert.match(w.laptop.alerts[0]!, /was removed from the organisation bluefin/);
    assert.equal((await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN }) as { unsent?: string }).unsent, 'not a member');
  });

  test('a new entry goes out to every listed node until it answered, and once more after a restart; a node that does not keep the key sends nothing for it', async () => {
    const w = await world();
    const news = () => w.m.sent.filter((x) => x.from === 'server' && x.to === 'laptop' && opened(x, w.server.n, w.laptop.n).method === 'do').length;
    await until(() => news() === 1, 'entry 2, which names the provider');
    w.server.link.presence();
    assert.equal(news(), 1, 'answered: not again');
    assert.ok(setProvider('bluefin', { ...idpBluefin.provider, signInHours: 8 }, me(w.server.n)).ok);
    reread(w.server.n);
    w.m.offline.add('laptop');
    w.server.link.orgsChanged();
    assert.equal(news(), 1, 'offline: later');
    w.m.offline.delete('laptop');
    w.server.link.presence();
    await until(() => w.laptop.n.contexts[0]!.entry.number === 3, 'laptop holds entry 3');
    assert.equal(news(), 2);
    assert.equal(w.laptop.n.contexts[0]!.entry.signInHours, 8);
    // server's bot starts again, its lists anew from the hub
    const again = createNodeLink({ node: 'server', state: w.server.store, contexts: () => w.server.n.contexts, takeEntry: takes(w.server.n), authority: () => undefined, dir: w.server.n.dir, keysOf: async () => new Map(), clock: now, alert: () => {} });
    w.m.attach(w.server.n, again);
    again.listed({ org: w.bluefin, nodes: w.list });
    assert.equal(news(), 3);
    w.laptop.link.orgsChanged();
    assert.equal(w.m.sent.filter((x) => x.from === 'laptop' && x.to === 'server' && opened(x, w.laptop.n, w.server.n).method === 'do').length, 1, "laptop's introduction of the beginning, and nothing since");
  });

  test('an entry nobody signed, an older one, and one of another key change nothing', async () => {
    const w = await world();
    const held = w.laptop.n.contexts[0]!.entry;
    const forged = [{ ...held, number: 9 }, { ...w.stray.contexts[0]!.entry, number: 9 }, { ...w.stray.contexts[0]!.entry }, { ...held, number: 9, removed: [w.laptop.n.keys.signing.public] }];
    for (const entry of forged) await w.laptop.link.inbound(rogueDo(w.server.n, w.laptop.n, { ...shows(w.server.n), entry: { ...entry }, message: { deadline: t + MIN } }));
    assert.deepEqual(w.laptop.n.contexts[0]!.entry, held);
    assert.deepEqual(w.laptop.alerts, []);
  });

  test('a member node that lost its table: server\'s state.json starts empty, laptop\'s ask is answered `not a member`, laptop introduces itself again, and the next ask is heard', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    // server keeps the key and hands laptop its entry too: the answer to that would put laptop's row back by itself.
    const of = (from: string, method: string) => w.m.sent.filter((x) => x.from === from && opened(x, from === 'server' ? w.server.n : w.laptop.n, from === 'server' ? w.laptop.n : w.server.n).method === method).length;
    await until(() => of('server', 'do') > 0 && of('laptop', 'done') === of('server', 'do'), "laptop answered server's introductions");
    await new Promise((r) => setTimeout(r, 20));
    w.server.store.setLinkNodes({});
    assert.deepEqual(await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN }), { ended: 'refused: not a member' });
    await until(() => Object.hasOwn(w.server.store.linkNodes(), 'laptop'), 'server counts laptop again');
    assert.equal((await w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN }) as { ok?: boolean }).ok, true);
  });

  test('A box key nothing can be sealed to: what is sent there ends at once, and an ask that came with one is left without an answer; the link goes on', async () => {
    const w = await world();
    allow(w.server, 'nodes:bluefin call tool:notes');
    const ask = () => w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN });
    const kept = w.laptop.store.linkNodes();
    w.laptop.store.setLinkNodes({ ...kept, server: { ...kept.server!, box: 'no-key' } });
    assert.deepEqual(await ask(), { rejected: 'its key does not work' });
    // The other way round: laptop's own signature over a box key that is none.
    const bad = rogueDo(w.laptop.n, w.server.n, { ...shows(w.laptop.n), box: 'no-key', message: { act: 'call', on: 'tool:server/notes' } });
    const sent = w.m.sent.length;
    await w.server.link.inbound(bad);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(w.m.sent.length, sent, 'nothing went out');
    w.laptop.store.setLinkNodes(kept);
    assert.equal((await ask() as { ok?: boolean }).ok, true);
  });

  test('An introduction on its way is not sent again on presence; one that ran out unanswered is (D8)', async () => {
    const w = await world({ serverSilent: true });
    const intros = () => w.m.sent.filter((x) => x.from === 'laptop' && x.to === 'server').length;
    assert.equal(intros(), 1, 'introduced on the list');
    w.laptop.link.presence();
    assert.equal(intros(), 1, 'on its way: not again');
    t += INTRODUCTION_MS + 1;
    w.laptop.link.presence();
    assert.equal(intros(), 2, 'ran out at the hub: again');
  });

  test('An answer is taken only from the node asked, for the ask it names: a `done` from stray for laptop\'s ask, and server\'s for an ask never sent, change nothing; server\'s own then ends it', async () => {
    const w = await world();
    w.m.silent.add('server');
    const asked = w.laptop.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: OWEN });
    await until(() => w.m.sent.at(-1)!.from === 'laptop', 'the ask left');
    const id = w.m.sent.at(-1)!.id;
    const done = (from: Node, task: string, result: string) =>
      seal({ v: 2, id: 'e'.repeat(24), from: from.name, to: 'laptop' }, linkSealed('done', task, { ...shows(from, w.bluefin), message: { ok: true, result } }), { signing: from.keys.signing, recipientBox: w.laptop.n.keys.encryption.public });
    await w.laptop.link.inbound(done(w.stray, id, 'from stray'));
    await w.laptop.link.inbound(done(w.server.n, 'd'.repeat(24), 'for another ask'));
    await w.laptop.link.inbound(done(w.server.n, id, 'from server'));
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
    const again = createNodeLink({ node: 'server', state: w.server.store, contexts: () => w.server.n.contexts, takeEntry: takes(w.server.n), authority: () => undefined, dir: w.server.n.dir, keysOf: async () => new Map(), clock: now, alert: (x) => w.server.alerts.push(x) });
    again.attach({ keys: w.server.n.keys, peers: () => ({}), transport: { sendWire: async () => ({ routed: true }), presence: () => ({ online: [] }) } });
    again.listed({ org: w.bluefin, nodes: lying(generateKeyFile()) });
    assert.equal(w.server.alerts.length, 1, 'not told again');
    assert.equal(w.server.store.linkNodes().laptop!.sign, w.laptop.n.keys.signing.public, 'the first proved key stays');
  });

  test('The question `agents` (D14): a member node\'s is answered with the cards, sealed back with Bluefin\'s id and server\'s box, for nobody in particular; a stranger\'s `refused: not a member`; one without a deadline is dropped', async () => {
    const w = await world();
    const cards = [{ node: 'server', projects: ['shop'] }];
    const asked: { from: string; org: string; person?: string }[] = [];
    w.server.link.onAsk('agents', (q, _authority, proven) => (asked.push({ from: q.from, org: q.org, person: proven.signIn?.person }), { cards }));
    const q = inOrg(w.laptop.n, w.server.n, 'agents', w.bluefin, { deadline: t + 30_000 });
    assert.deepEqual(await w.server.link.inbound(q), { handled: true });
    const back = opened(w.m.sent.at(-1)!, w.server.n, w.laptop.n);
    assert.deepEqual([back.method, back.task, back.to, back.payload.org, back.payload.box, back.payload.proof, back.payload.message], ['cards', opened(q, w.laptop.n, w.server.n).task, 'owen-ops', w.bluefin, w.server.n.keys.encryption.public, undefined, { cards }]);
    assert.deepEqual(asked, [{ from: 'laptop', org: 'bluefin', person: undefined }]);
    await w.server.link.inbound(inOrg(w.stray, w.server.n, 'agents', w.bluefin, { deadline: t + 30_000 }));
    assert.deepEqual(answerTo(w.m, w.server.n, w.stray), { message: { ok: false, refused: 'not a member' }, shows: ['entry'] });
    const sent = w.m.sent.length;
    await w.server.link.inbound(inOrg(w.laptop.n, w.server.n, 'agents', w.bluefin, {}));
    assert.equal(w.m.sent.length, sent, 'no deadline: malformed, dropped');
    assert.equal(asked.length, 1);
  });
});
