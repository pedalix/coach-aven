// A change of the configuration across nodes (OpenSpec `chat-write-path`, tasks 6.1, 6.2 and 6.4, and the link's half
// of 6.3 and 6.5): src/remotechange.ts over real nodes in one process. Each node is a scratch installation directory
// with its own `projects.config.json`, state.json, journal of rules and record; its authority (RULES=1), its store
// and its one way in (`createChange`); its running link (`createNodeLink`) on the local transport, with real key
// files and real proofs from the in-memory providers of src/fixtures/messaging/nodes.ts, verified by `personBy`. What a
// holder opens is the one stub (`opens`): it answers as `shared-tools`' catalogue would, the tools a `call` rule in
// force on the holder opens to the organisation, or does not answer.
//
// The cast is the model's (openspec/model/aven.qnt): `server` (Mira its operator, Sam one of its people; Bluefin's
// `shop`, its own `monitoring` and `orders`), `laptop` (Owen's; Bluefin's `caldora`, Harbor's `harborsite`, its own
// `notes`), `vm` (Owen's; its own `tracker`) and, for the stranger, `stray` (Eve's). Persons over the link are
// the e-mails their sign-ins prove; in server's own chat, Mira and Sam are chat people. Stories of
// openspec/model/stories.qnt are tests of the same name; scenarios in quotes are `config-writes`' own.
import { after, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createAuthority, type Authority } from './authority.js';
import { asksFor, createChange, type Change, type ChangeOutcome, type ConfigAsk, type Opens, type RemoteChanges } from './changeconfig.js';
import type { AddProject, ConfigEdit, ConfigJson, HistoryLine, ToolDefinition } from './changes.js';
import { configText, createConfigStore, readHistory, type ConfigStore } from './confighistory.js';
import { configFingerprint } from './inventory.js';
import { DO_MS } from './messaging/link.js';
import { LocalTransport, type LocalNodes } from './messaging/local.js';
import { Refused, createNodeLink, type AskHandler, type NodeLink } from './messaging/nodelink.js';
import { createInstallations } from './installationlink.js';
import type { Installation } from './installations.js';
import type { OrgPart } from './picture.js';
import { isMember } from './messaging/nodes.js';
import type { WireEnvelope } from './messaging/protocol.js';
import { memoryStore } from './messaging/transport.js';
import type { Context } from './org/orgs.js';
import type { Held } from './messaging/link.js';
import type { Proven } from './org/proof.js';
import { historyPath } from './paths.js';
import { organisationsOf } from './plane.js';
import { loadProjects, type ProjectsRegistry } from './projects.js';
import type { RecordLine } from './record.js';
import { DEFINED_HERE, farAsker, rulesDecide, createRemoteChanges, receiveChanges, wireOf } from './remotechange.js';
import { CLI_PERSON, rulesAtBoot, staysOf, type NodeSettings } from './ruletable.js';
import { orgsNamed, parseRule, type Ask, type Thing, type Who } from './rules.js';
import { runSecretSet } from './secretscli.js';
import { Store } from './state.js';
import { MIN, T0, orgFor, join as joinOrg, leave as leaveOrg, listing, machine, providers, signIn, take, type Machine } from './fixtures/messaging/nodes.js';
import { contextsOf, machineKeys, proofOfMachine, takeEntryOf } from './fixtures/messaging/nodelinks.js';
import { testOrg } from './fixtures/org/orgs.js';
import { hasProvider } from './org/entry.js';

let t = T0 + 5 * MIN;
const OWEN = 'owen@bluefin.example';
const MIRA = 'mira@bluefin.example';
const SAM = 'sam@bluefin.example';
const OWEN_HARBOR = 'owen@harbor.example';
const EVE = 'eve@harbor.example'; // in the `harbor` Eve made, not Harbor's
/** Mira and Sam in server's own chat (Mira is its operator, by state.json). */
const MIRA_CHAT = 'slack:U0MIRA';
const SAM_CHAT = 'slack:U0SAM';
const STAFF = ['staff'];
const OPERATORS = ['staff', 'operators'];
const MARKER = 'MARKER-7f2c-a-secret-value-never-shown';

const SERVER: ConfigJson = {
  projects: [{ slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], tools: ['monitoring', 'orders'] }],
  tools: [{ name: 'monitoring', url: 'https://monitoring.bluefin.example/mcp' }, { name: 'orders', url: 'https://orders.bluefin.example/mcp', risky: true }],
};
const LAPTOP: ConfigJson = {
  projects: [
    { slug: 'caldora', organisation: 'bluefin', repos: ['Bluefin/caldora'], tools: ['notes', 'server/monitoring'] },
    { slug: 'harborsite', organisation: 'harbor', repos: ['Harbor/site'] },
  ],
  tools: [{ name: 'notes', url: 'https://notes.bluefin.example/mcp' }, { name: 'wiki', url: 'https://wiki.harbor.example/mcp' }],
};
/** vm's own `tracker` names its secret; nobody set it there. */
const VM: ConfigJson = {
  projects: [{ slug: 'ops', repos: ['Owen-example/ops'] }],
  tools: [{ name: 'tracker', url: 'https://tracker.bluefin.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } }],
};
const STRAY: ConfigJson = { projects: [{ slug: 'eve-site', repos: ['Eve-example/site'] }] };
const TRACKER: ToolDefinition = { name: 'tracker', url: 'https://tracker.bluefin.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } };

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// ── a node ───────────────────────────────────────────────────────────────────────────────────────

interface Node {
  name: string;
  m: Machine;
  dir: string;
  path: string;
  env: Record<string, string>;
  state: Store;
  reg: { current: ProjectsRegistry };
  settings: NodeSettings;
  /** When the present stay in each organisation began (the pin's `at`). */
  since: Map<string, number>;
  rules: NonNullable<ReturnType<typeof rulesAtBoot>>;
  authority: Authority;
  store: ConfigStore;
  link: NodeLink;
  lt: LocalTransport;
  /** Every envelope this node sent. */
  wires: WireEnvelope[];
  /** The notices the link gave the node's operators. */
  alerts: string[];
  change: Change;
  remote: RemoteChanges;
  installations: ReturnType<typeof createInstallations>;
  /** What a holder answers this node's question (`opens`): by default, as its catalogue would. */
  answers: Opens;
  /** Each question this node's `opens` was asked: `<holder> <org>`. */
  asked: string[];
  records(): RecordLine[];
  history(): HistoryLine[];
  tools(slug: string): string[] | undefined;
}

/** A `call` rule's who that opens a tool to an organisation (the model's `opensTo`, for people and nodes). */
const opensTo = (w: Who, org: string): boolean => ('group' in w && w.group[0] === org) || ('member' in w && w.member[0] === org) || ('nodes' in w && w.nodes === org);
/** The holder's answer as `shared-tools`' catalogue gives it: its tools that a `call` rule in force, on the tool or the node, opens to the organisation. */
function catalogue(h: Node, org: string): { name: string }[] {
  const open = h.authority.table(t).filter((r) => r.may === 'call' && opensTo(r.who, org));
  return (h.reg.current.tools ?? []).filter((x) => open.some((r) => r.on.kind === 'node' || (r.on.kind === 'tool' && r.on.name === x.name))).map((x) => ({ name: x.name }));
}

/** A started node with RULES=1 and CONFIG_WRITES in force, its link on the shared local transport, its two sides of a change from afar registered. */
function node(name: string, config: ConfigJson, nodes: LocalNodes, operator: string, holders: Map<string, Node>): Node {
  const m = machine(name);
  const dir = mkdtempSync(join(tmpdir(), `aven-remotechange-${name}-`));
  dirs.push(dir);
  const path = join(dir, 'projects.config.json');
  writeFileSync(path, configText(config));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: operator, by: operator, at: '2026-12-01T10:00:00.000Z' }] }));
  const env = { AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1' };
  const state = new Store(join(dir, 'state.json'));
  const fingerprint = configFingerprint(path);
  const reg = { current: loadProjects(path, env) };
  state.setConfigLoaded({ fingerprint, at: new Date(T0).toISOString() });
  const since = new Map<string, number>();
  const contexts = (): Context[] => contextsOf(m).map((c) => ({ ...c, at: new Date(since.get(c.name) ?? T0).toISOString() }));
  const settings: NodeSettings = {
    installation: name, surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true,
    get contexts() {
      return contexts().map((c) => ({ org: c.name, operators: c.entry.operators, since: Date.parse(c.at) }));
    },
  };
  const rules = rulesAtBoot(true, state, settings, env)!;
  let authority: Authority | undefined;
  const alerts: string[] = [];
  const link = createNodeLink({ node: name, state, contexts, takeEntry: takeEntryOf(m), authority: () => authority, keysOf: machineKeys, proofOf: proofOfMachine(m), clock: () => t, alert: (x) => void alerts.push(x) });
  authority = createAuthority({ settings, registry: () => reg.current, state, journal: rules.journal, record: rules.record, clock: () => t, tz: 'UTC', organisations: organisationsOf(reg, name, contexts), link });
  const store = createConfigStore({ path, env, registry: reg, state });
  const lines = (p: string): string[] => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []);
  const n: Node = {
    name, m, dir, path, env, state, reg, settings, since, rules, authority, store, link,
    lt: new LocalTransport(memoryStore(), { installation: name, nodes }),
    wires: [],
    alerts,
    change: undefined as unknown as Change,
    installations: createInstallations({
      node: name, link, proofOf: proofOfMachine(m), contexts, clock: () => t, registry: () => reg.current,
      record: rules.record, version: () => store.read().ok ? state.getConfigLoaded()?.fingerprint : undefined, ready: () => true,
    }),
    remote: createRemoteChanges({ link, record: rules.record, via: 'chat', clock: () => t }),
    answers: async (holder, org) => {
      const h = holders.get(holder);
      return h ? catalogue(h, org) : undefined;
    },
    asked: [],
    records: () => {
      const d = join(dir, 'record');
      return existsSync(d) ? readdirSync(d).sort().flatMap((f) => lines(join(d, f)).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
    history: () => readHistory(historyPath(path)),
    tools: (slug) => reg.current.projects.find((p) => p.slug === slug)?.tools,
  };
  n.change = createChange({
    authority, store, env, clock: () => t,
    facts: () => ({ node: name, held: contexts().map((c) => c.name), sandboxes: state.projectSlugs() }),
    opens: (holder, org) => (n.asked.push(`${holder} ${org}`), n.answers(holder, org)),
  });
  link.onAsk('see context', n.installations.inspect);
  receiveChanges(link, { change: n.change, installation: n.installations.edit(n.change), registry: () => reg.current, env, provider: (org) => contexts().some((c) => c.name === org && hasProvider(c.entry)) });
  n.lt.onWire((w) => link.inbound(w).then(() => undefined));
  link.attach({ keys: m.keys, peers: () => ({}), transport: { sendWire: (w) => (n.wires.push(w), n.lt.sendWire(w)), presence: () => n.lt.presence() } });
  holders.set(name, n);
  return n;
}

/** The node pins `org`'s entry at `provider` (joins it), and these people sign in there. */
async function joined(n: Node, org: string, provider: keyof typeof providers, people: [string, string[]][], at: number): Promise<void> {
  joinOrg(n.m, orgFor(org, provider));
  n.since.set(org, at);
  for (const [person, groups] of people) await signIn(n.m, org, person, at, groups);
}

/** The node leaves `org`: its pin and sign-ins go, and, as the plane does at each read of the contexts, the rules that outlived the stay are taken back. */
function leave(n: Node, org: string): void {
  leaveOrg(n.m, org);
  n.since.delete(org);
  n.rules.journal.takeBack(staysOf(n.settings), n.authority.facts(t), t, randomUUID);
}

/** Wait (real time) until `cond` holds: proofs are verified, envelopes handed over on the next turn. */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), what);
}
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

/** The hub lists `ns` under the organisation with id `org`, in this order: each introduces itself to those before it, until all count each other. */
async function listed(org: Held, ns: Node[]): Promise<void> {
  const list = ns.map((n, i) => listing(n.m, T0 + i * MIN));
  for (const n of ns) n.link.listed({ org: org.id, nodes: list });
  await until(() => ns.every((a) => ns.every((b) => a === b || isMember(a.state.linkNodes(), b.name, org))), 'every listed node counts the others');
}

interface World {
  nodes: LocalNodes;
  holders: Map<string, Node>;
  server: Node;
  laptop: Node;
  vm: Node;
  bluefin: Held;
}

/** The model's beginning: server and laptop in Bluefin, laptop in Harbor too, vm in Bluefin; the rules server's owner wrote before the story (rules0). */
async function world(vmConfig: ConfigJson = VM, laptopConfig: ConfigJson = LAPTOP): Promise<World> {
  t = T0 + 5 * MIN;
  const nodes: LocalNodes = new Map();
  const holders = new Map<string, Node>();
  const server = node('server', SERVER, nodes, 'U0MIRA', holders);
  const laptop = node('laptop', laptopConfig, nodes, 'U0OWEN', holders);
  const vm = node('vm', vmConfig, nodes, 'U0OWEN', holders);
  await joined(server, 'bluefin', 'idpBluefin', [['mira', OPERATORS], ['sam', ['staff', 'support']]], T0);
  await joined(laptop, 'bluefin', 'idpBluefin', [['owen', STAFF]], T0);
  await joined(laptop, 'harbor', 'idpHarbor', [['owen', OPERATORS]], T0);
  await joined(vm, 'bluefin', 'idpBluefin', [['owen', STAFF]], T0);
  allow(server, 'bluefin:group:staff call tool:monitoring');
  allow(server, 'bluefin:group:operators call tool:orders');
  allow(server, 'bluefin:group:operators change context:bluefin'); // a managed node
  const bluefin = server.m.orgs.bluefin!;
  await listed(bluefin, [server, laptop, vm]);
  return { nodes, holders, server, laptop, vm, bluefin };
}

/** A rule the node's operator writes on its own command line. */
function allow(n: Node, text: string): void {
  const r = parseRule(text, t, 'UTC');
  assert.ok(!('error' in r), text);
  const done = n.authority.change({ id: `rule-${randomUUID()}`, from: n.name, person: CLI_PERSON, act: 'change', on: r.on, edit: { allow: r } }, 'cli');
  assert.ok(done.ok, done.ok ? '' : done.why);
}

let serial = 0;
/** The one ask a typed change makes, as the chat and the command line build it (`asksFor`). */
const asked = (from: Node, who: { person?: string; speaker?: string }, project: Thing, edit: ConfigEdit): ConfigAsk[] =>
  asksFor({ edit, project }, { from: from.name, ...who }, from.store.history(), () => `a-${++serial}`);
const project = (slug: string, on?: string): Thing => (on === undefined ? { kind: 'project', name: slug } : { kind: 'project', name: slug, node: on });
/** The model's `chat(b, asker, applier, project, edit)` on node `n`: the applier's ask, the asker as its speaker. */
const chat = (n: Node, asker: string, applier: string, slug: string, edit: ConfigEdit): Promise<ChangeOutcome> =>
  n.change(asked(n, { person: applier, speaker: asker }, project(slug), edit), 'chat');
/** The model's `askAs(b, p, "", Change, project, edit)` on the node's own command line. */
const cli = (n: Node, slug: string, edit: ConfigEdit): Promise<ChangeOutcome> => n.change(asked(n, { person: CLI_PERSON }, project(slug), edit), 'cli');
/** A person on `from` changes `slug` on node `to`: their own ask, sent over the link (a typed verb, or an Apply). */
const remote = (from: Node, person: string, to: string, slug: string, edit: ConfigEdit) => from.remote.change(to, asked(from, { person, speaker: person }, project(slug, to), edit)[0]!);
/** A person on `from` adds a project to node `to`. */
const add = (from: Node, person: string, to: string, a: AddProject) => remote(from, person, to, a.slug, { add: a });

const CLIENTSITE: AddProject = { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] };
const linkLines = (n: Node): RecordLine[] => n.records().filter((l) => l.via === 'link');
/** This node's lines for the changes it asked of `to`. */
const sentLines = (n: Node, to: string): RecordLine[] => n.records().filter((l) => l.via === 'chat' && (l.on === `node:${to}` || l.on.startsWith(`project:${to}/`)));

// ── 6.1 another node's tool: its holder is asked for this change ─────────────────────────────────

describe("6.1 a plug of `<node>/<tool>` asks its holder: `laptop/notes` into Bluefin's `shop` on `server`", () => {
  test('writeAndUndoTest', async () => {
    const w = await world();
    // askAs(laptop, owen, "", Change, ATool(notes), openNotes)
    allow(w.laptop, 'bluefin:group:staff call tool:notes');
    // chat(server, sam, mira, AProject(shop), AddTool(notes)): server asks laptop for this change, and laptop opens notes to Bluefin
    const step1 = await chat(w.server, SAM_CHAT, MIRA_CHAT, 'shop', { plug: 'laptop/notes' });
    assert.ok(step1.ok, step1.ok ? '' : step1.why);
    assert.deepEqual(w.server.tools('shop'), ['monitoring', 'orders', 'laptop/notes']);
    assert.deepEqual(w.server.asked, ['laptop bluefin']);
    assert.equal(w.server.history().length, 1, 'version 1');
    // chat(server, sam, mira, AProject(shop), UndoLast)
    const step2 = await chat(w.server, SAM_CHAT, MIRA_CHAT, 'shop', { undo: true });
    assert.ok(step2.ok, step2.ok ? '' : step2.why);
    assert.deepEqual(w.server.tools('shop'), ['monitoring', 'orders']);
    assert.equal(w.server.history().length, 2, 'version 2');
    // askAs(laptop, owen, "", Change, AProject(caldora), RemoveTool(notes)): laptop's command line keeps working
    const step3 = await cli(w.laptop, 'caldora', { unplug: 'notes' });
    assert.ok(step3.ok, step3.ok ? '' : step3.why);
    assert.deepEqual(w.laptop.tools('caldora'), ['server/monitoring']);
    // safe: on each node every change is on the record, under its history line's ask id
    for (const n of [w.server, w.laptop]) {
      assert.deepEqual(n.records().filter((l) => l.on.startsWith('project:')).map((l) => [l.ask, l.answer]), n.history().map((l) => [l.ask, 'done']));
    }
  });

  test('addNeedsAnOpenToolTest — "Not opened": no rule on laptop opens notes to Bluefin, so Mira\'s Apply is refused as a tool shop cannot have, and nothing is written', async () => {
    const w = await world();
    const before = readFileSync(w.server.path);
    const r = await chat(w.server, SAM_CHAT, MIRA_CHAT, 'shop', { plug: 'laptop/notes' });
    assert.deepEqual(r, { ok: false, why: '`shop` cannot have `laptop/notes`: `laptop` does not open `notes` to bluefin' });
    assert.deepEqual(w.server.asked, ['laptop bluefin'], 'asked for this change: laptop answered, and its answer lists nothing');
    assert.deepEqual(readFileSync(w.server.path), before);
    assert.deepEqual(w.server.history(), []);
    assert.deepEqual(w.server.records().filter((l) => l.on === 'project:shop').map((l) => [l.person, l.speaker, l.answer, l.why]), [[MIRA_CHAT, SAM_CHAT, 'refused', r.ok ? '' : r.why]]);
  });

  test('addNeedsAnApplierTest', async () => {
    const w = await world();
    allow(w.laptop, 'bluefin:group:staff call tool:notes');
    // chat(server, sam, sam, AProject(shop), AddTool(notes)): Sam presses Apply on his own proposal
    const before = readFileSync(w.server.path);
    const r = await chat(w.server, SAM_CHAT, SAM_CHAT, 'shop', { plug: 'laptop/notes' });
    assert.deepEqual(r, { ok: false, why: "not allowed: you are not one of this node's operators, and no rule lets you change `project:shop`" });
    assert.deepEqual(readFileSync(w.server.path), before);
    assert.deepEqual(w.server.history(), []);
    assert.deepEqual(w.server.records().filter((l) => l.on === 'project:shop').map((l) => [l.person, l.answer, l.why]), [[SAM_CHAT, 'refused', undefined]]);
  });

  test('"One change, two lines" — Mira applies Sam\'s request to plug laptop/notes into shop: one history line with shop\'s tools before and after, one record line naming Mira and Sam, one ask id', async () => {
    const w = await world();
    allow(w.laptop, 'bluefin:group:staff call tool:notes');
    const r = await chat(w.server, SAM_CHAT, MIRA_CHAT, 'shop', { plug: 'laptop/notes' });
    assert.ok(r.ok, r.ok ? '' : r.why);
    const [line, ...more] = w.server.history();
    assert.deepEqual(more, []);
    assert.deepEqual([line!.on, line!.edit, line!.before, line!.after], ['project:shop', { plug: 'laptop/notes' }, ['monitoring', 'orders'], ['monitoring', 'orders', 'laptop/notes']]);
    const recorded = w.server.records().filter((l) => l.on === 'project:shop');
    assert.deepEqual(recorded.map((l) => [l.ask, l.via, l.person, l.speaker, l.answer]), [[line!.ask, 'chat', MIRA_CHAT, SAM_CHAT, 'done']]);
  });

  test('"Undone" — laptop/notes was plugged into shop and Mira applies undo: shop\'s tools are monitoring and orders again, and the history has two lines for shop', async () => {
    const w = await world();
    allow(w.laptop, 'bluefin:group:staff call tool:notes');
    assert.ok((await chat(w.server, SAM_CHAT, MIRA_CHAT, 'shop', { plug: 'laptop/notes' })).ok);
    const r = await chat(w.server, MIRA_CHAT, MIRA_CHAT, 'shop', { undo: true });
    assert.ok(r.ok, r.ok ? '' : r.why);
    assert.deepEqual(w.server.tools('shop'), ['monitoring', 'orders']);
    assert.deepEqual(w.server.history().map((l) => [l.on, l.edit]), [['project:shop', { plug: 'laptop/notes' }], ['project:shop', { undo: true }]]);
    assert.deepEqual(w.server.asked, ['laptop bluefin'], 'an undo asks no holder: it gives back what the history says');
  });

  test('the holder asked for each change: an answer that does not list the tool refuses it, one that lists it lets it in, and no answer by the deadline plugs nothing', async () => {
    const w = await world();
    const none = await chat(w.server, SAM_CHAT, MIRA_CHAT, 'shop', { plug: 'laptop/notes' });
    assert.deepEqual(none, { ok: false, why: '`shop` cannot have `laptop/notes`: `laptop` does not open `notes` to bluefin' });
    allow(w.laptop, 'bluefin:group:staff call tool:notes');
    const listed = await chat(w.server, SAM_CHAT, MIRA_CHAT, 'shop', { plug: 'laptop/notes' });
    assert.ok(listed.ok, listed.ok ? '' : listed.why);
    assert.ok((await chat(w.server, MIRA_CHAT, MIRA_CHAT, 'shop', { unplug: 'laptop/notes' })).ok);
    w.server.answers = async () => undefined; // laptop does not answer by the deadline
    const silent = await chat(w.server, SAM_CHAT, MIRA_CHAT, 'shop', { plug: 'laptop/notes' });
    assert.deepEqual(silent, { ok: false, why: '`laptop` did not answer whether it opens `notes` to bluefin, so nothing was plugged in' });
    assert.deepEqual(w.server.tools('shop'), ['monitoring', 'orders']);
    assert.deepEqual(w.server.asked, ['laptop bluefin', 'laptop bluefin', 'laptop bluefin'], 'asked afresh each time, never from an earlier answer');
  });

  test('newMachineTest — the plug: vm, a member node of Bluefin, plugs server\'s monitoring into clientsite once server answers that it opens it to Bluefin', async () => {
    const w = await world({ ...VM, projects: [...VM.projects, { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] }] });
    // join(vm, owen, bluefin): server and laptop count vm as a member node of Bluefin
    assert.ok(isMember(w.server.state.linkNodes(), 'vm', w.bluefin) && isMember(w.laptop.state.linkNodes(), 'vm', w.bluefin));
    // askAs(vm, owen, "", Change, AProject(clientsite), AddTool(monitoring)), on vm's command line
    const r = await cli(w.vm, 'clientsite', { plug: 'server/monitoring' });
    assert.ok(r.ok, r.ok ? '' : r.why);
    assert.deepEqual(w.vm.tools('clientsite'), ['server/monitoring']);
    assert.deepEqual(w.vm.asked, ['server bluefin']);
    // The session's call of it and its delivery are the tool's call between nodes (`shared-tools`).
  });
});

// ── 6.2 a change from another node is decided where the project is ───────────────────────────────

describe('6.2 the receiving side: a plug, an unplug or an undo from another node goes through changeConfig with `via: link`', () => {
  test('remoteOperatorTest', async () => {
    // The story's `see` asks are the picture's (node-login 7.2); here its changes, as Mira sends them from server.
    const w = await world();
    // askAs(server, mira, bluefin, Change, AProject(caldora), RemoveTool(notes)), delivered: no rule lets her yet
    const first = await remote(w.server, MIRA, 'laptop', 'caldora', { unplug: 'notes' });
    assert.deepEqual(first, { ok: false, why: `not allowed on \`laptop\`${rulesDecide('laptop')}` });
    assert.deepEqual(w.laptop.tools('caldora'), ['notes', 'server/monitoring']);
    // askAs(laptop, owen, "", Change, AContext((laptop, bluefin)), Allow(bluefinOps change context:bluefin))
    allow(w.laptop, 'bluefin:group:operators change context:bluefin');
    const linesBefore = { laptop: linkLines(w.laptop).length, server: sentLines(w.server, 'laptop').length };
    const second = await remote(w.server, MIRA, 'laptop', 'caldora', { unplug: 'notes' });
    assert.ok(second.ok, second.ok ? '' : second.why);
    assert.match(second.ok ? second.answer : '', /^Done: took `notes` out of `caldora` \(its tools: `server\/monitoring`\)\./);
    assert.deepEqual(w.laptop.tools('caldora'), ['server/monitoring']);
    // ONE history line and ONE record line on laptop, by way of the link, Mira the person and server the node it came from; one line on server
    const [h, ...more] = w.laptop.history();
    assert.deepEqual(more, []);
    assert.deepEqual([h!.on, h!.edit, h!.before, h!.after], ['project:caldora', { unplug: 'notes' }, ['notes', 'server/monitoring'], ['server/monitoring']]);
    const made = linkLines(w.laptop).slice(linesBefore.laptop);
    assert.deepEqual(made.map((l) => [l.ask, l.from, l.org, l.person, l.act, l.answer, l.by]), [[h!.ask, 'server', 'bluefin', MIRA, 'change', 'done', 'bluefin:group:operators change context:bluefin']]);
    assert.deepEqual(sentLines(w.server, 'laptop').slice(linesBefore.server).map((l) => [l.on, l.person, l.answer]), [['project:laptop/caldora', MIRA, 'done']]);
    // askAs(server, mira, bluefin, Change, AProject(harborsite), AddTool(notes)), delivered: never a project of another organisation
    const third = await remote(w.server, MIRA, 'laptop', 'harborsite', { plug: 'notes' });
    assert.deepEqual(third, { ok: false, why: `not allowed on \`laptop\`${rulesDecide('laptop')}` });
    assert.equal(w.laptop.tools('harborsite'), undefined);
    // safe: laptop's history is exactly its `done` lines; every ask it decided and every ask server sent has one line
    assert.deepEqual(linkLines(w.laptop).filter((l) => l.answer === 'done').map((l) => l.ask), w.laptop.history().map((l) => l.ask));
    assert.deepEqual(linkLines(w.laptop).map((l) => l.answer), ['refused', 'done', 'refused']);
    assert.deepEqual(sentLines(w.server, 'laptop').map((l) => l.answer), ['refused', 'done', 'refused']);
    assert.deepEqual([w.server.alerts, w.laptop.alerts], [[], []]);
  });

  test('wholeNodeRuleTest', async () => {
    const w = await world();
    // askAs(laptop, owen, "", Change, ANode(laptop), Allow(bluefinOps see laptop)), and Allow(bluefinOps change laptop)
    allow(w.laptop, 'bluefin:group:operators see node');
    allow(w.laptop, 'bluefin:group:operators change node');
    // (the `see` of the node is the picture's: node-login 7.2)
    // askAs(server, mira, bluefin, Change, AProject(caldora), RemoveTool(notes)), delivered
    const out = await remote(w.server, MIRA, 'laptop', 'caldora', { unplug: 'notes' });
    assert.ok(out.ok, out.ok ? '' : out.why);
    assert.deepEqual(w.laptop.tools('caldora'), ['server/monitoring']);
    // askAs(server, mira, bluefin, Change, AProject(harborsite), AddTool(notes)), delivered: nothing of Harbor's
    const harbor = await remote(w.server, MIRA, 'laptop', 'harborsite', { plug: 'notes' });
    assert.deepEqual(harbor, { ok: false, why: `not allowed on \`laptop\`${rulesDecide('laptop')}` });
    assert.equal(w.laptop.tools('harborsite'), undefined);
    assert.deepEqual(linkLines(w.laptop).map((l) => [l.on, l.answer]), [['project:caldora', 'done'], ['project:harborsite', 'refused']]);
    assert.equal(w.laptop.history().length, 1);
  });

  test('leaveTakesItsRulesTest — the refused plug: after a leave and a join of another organisation named harbor, Eve\'s ask under that name plugs nothing into harborsite', async () => {
    const w = await world();
    // askAs(laptop, owen, "", Change, AContext((laptop, harbor)), Allow(harborOpsChange))
    allow(w.laptop, 'harbor:group:operators change context:harbor');
    const harborId = w.laptop.m.orgs.harbor!.id;
    // leave(laptop, owen, harbor)
    t += MIN;
    leave(w.laptop, 'harbor');
    assert.equal(w.laptop.m.orgs.harbor, undefined);
    assert.ok(!w.laptop.authority.table(t).some((r) => orgsNamed(r).includes('harbor')), 'no rule names harbor');
    assert.ok(w.laptop.m.signIns.every((s) => s.org === w.bluefin.id), 'its sign-ins at Harbor are gone');
    // laptop joins the `harbor` that Eve made, with her provider: not the Harbor of the rule it held
    t += MIN;
    await joined(w.laptop, 'harbor', 'idpEve', [['owen', OPERATORS]], t);
    const now = (): Held => w.laptop.m.orgs.harbor!;
    assert.equal(now().entry.issuer, providers.idpEve.issuer);
    assert.notEqual(now().id, harborId, 'another organisation of the same name: another key');
    // join(stray, eve, harbor, true, idpEve)
    const stray = node('stray', STRAY, w.nodes, 'U0EVE', w.holders);
    await joined(stray, 'harbor', 'idpEve', [['eve', ['staff', 'support', 'operators']]], t);
    await listed(now(), [w.laptop, stray]);
    // rogueSend(change project:harborsite AddTool(notes)) in Harbor's name, delivered
    const r = await remote(stray, EVE, 'laptop', 'harborsite', { plug: 'notes' });
    assert.deepEqual(r, { ok: false, why: `not allowed on \`laptop\`${rulesDecide('laptop')}` });
    assert.equal(w.laptop.tools('harborsite'), undefined, 'plugged(harborsite) == Set()');
    assert.deepEqual(w.laptop.history(), []);
    assert.deepEqual(linkLines(w.laptop).map((l) => [l.from, l.person, l.answer]), [['stray', EVE, 'refused']]);
  });

  test('"After a leave" — a leave leaves the file as it was: Harbor\'s change from afar stays in force and on the record, and the next ask under Harbor\'s name, to plug notes into harborsite, is refused once the rule went with the leave', async () => {
    const w = await world();
    allow(w.laptop, 'harbor:group:operators change context:harbor');
    // vm in Harbor too, Owen among its operators there
    await joined(w.vm, 'harbor', 'idpHarbor', [['owen', OPERATORS]], T0);
    const harbor = w.laptop.m.orgs.harbor!;
    await listed(harbor, [w.laptop, w.vm]);
    // Harbor's operators change harborsite from afar: wiki plugged in
    const plugged = await remote(w.vm, OWEN_HARBOR, 'laptop', 'harborsite', { plug: 'wiki' });
    assert.ok(plugged.ok, plugged.ok ? '' : plugged.why);
    assert.deepEqual(w.laptop.tools('harborsite'), ['wiki']);
    const file = readFileSync(w.laptop.path);
    const history = w.laptop.history();
    // laptop leaves Harbor
    t += MIN;
    leave(w.laptop, 'harbor');
    assert.deepEqual(readFileSync(w.laptop.path), file, 'the file as it was');
    assert.deepEqual(w.laptop.history(), history, 'the history as it was');
    assert.deepEqual(w.laptop.tools('harborsite'), ['wiki'], 'the change made from afar is still in force');
    // laptop joins Harbor again; vm under Harbor's name asks to plug notes into harborsite
    t += MIN;
    await joined(w.laptop, 'harbor', 'idpHarbor', [['owen', OPERATORS]], t);
    const next = await remote(w.vm, OWEN_HARBOR, 'laptop', 'harborsite', { plug: 'notes' });
    assert.deepEqual(next, { ok: false, why: `not allowed on \`laptop\`${rulesDecide('laptop')}` });
    assert.deepEqual(w.laptop.tools('harborsite'), ['wiki']);
    assert.deepEqual(w.laptop.history(), history);
    assert.deepEqual(linkLines(w.laptop).map((l) => [l.from, l.person, l.on, l.answer]), [
      ['vm', OWEN_HARBOR, 'project:harborsite', 'done'],
      ['vm', OWEN_HARBOR, 'project:harborsite', 'refused'],
    ], 'the earlier change still on the record');
  });

  test('"From afar" — a definition is refused on both sides: laptop sends none, and an ask that carries one anyway is answered `not allowed` by server, with the sentence', async () => {
    const w = await world();
    allow(w.server, `bluefin:${OWEN} change node`); // so the refusal is the definition's, not the rules'
    const before = readFileSync(w.server.path);
    const [define] = asked(w.laptop, { person: OWEN, speaker: OWEN }, project('shop', 'server'), { define: TRACKER });
    const wires = w.laptop.wires.length;
    assert.deepEqual(await w.laptop.remote.change('server', define!), { ok: false, why: DEFINED_HERE });
    assert.equal(w.laptop.wires.length, wires, 'nothing sent');
    // another node's software sends one anyway
    const raw = await w.laptop.link.send('server', { act: 'change', on: 'node:server', input: { define: TRACKER } }, { person: OWEN });
    assert.deepEqual(raw, { ended: 'refused: not allowed', why: DEFINED_HERE });
    assert.deepEqual(readFileSync(w.server.path), before);
    assert.deepEqual(w.server.history(), []);
    assert.deepEqual(linkLines(w.server).map((l) => [l.on, l.person, l.answer, l.why]), [['node', OWEN, 'refused', DEFINED_HERE]]);
  });

  test('the asker as proven — under a rule that binds no person (`nodes:bluefin`), an agent\'s ask (in a name nobody proved, or in Mira\'s own) and an ask whose person is not its proof\'s change nothing; Mira\'s own ask under the same rule does', async () => {
    const w = await world();
    allow(w.laptop, 'nodes:bluefin change context:bluefin');
    const file = readFileSync(w.laptop.path);
    // server's software sends a session's ask from afar, in the name of somebody signed in nowhere
    const agent = await w.server.link.send('laptop', { act: 'change', on: 'project:laptop/caldora', edit: { removeTool: 'tool:notes' }, session: { id: 'thread:s9', project: 'shop' } }, { person: 'ceo@bluefin.example', org: 'bluefin' });
    assert.deepEqual(agent, { ended: 'refused: not allowed' });
    // and one in Mira's name, whose proof it carries: still a session's, and an agent never applies
    const mirasAgent = await w.server.link.send('laptop', { act: 'change', on: 'project:laptop/caldora', edit: { removeTool: 'tool:notes' }, session: { id: 'thread:s9', project: 'shop' } }, { person: MIRA, org: 'bluefin' });
    assert.deepEqual(mirasAgent, { ended: 'refused: not allowed' });
    assert.deepEqual(linkLines(w.laptop).map((l) => [l.person, l.session, l.answer, l.why]), [['ceo@bluefin.example', 'thread:s9', 'refused', undefined], [MIRA, 'thread:s9', 'refused', undefined]]);
    // a person's ask whose person is not the one its proof proves (the handler as the link calls it, after its check)
    const handlers = new Map<string, AskHandler>();
    receiveChanges({ onAsk: (k, h) => void handlers.set(k, h as AskHandler) }, { change: w.laptop.change, registry: () => w.laptop.reg.current, env: w.laptop.env, provider: () => true });
    const proven: Proven = { org: 'bluefin', signIn: { person: MIRA, groups: OPERATORS } };
    const unplug: Ask = { id: 'x-1', from: 'server', org: 'bluefin', person: 'ceo@bluefin.example', act: 'change', on: { kind: 'project', name: 'caldora', node: 'laptop' }, edit: { removeTool: { kind: 'tool', name: 'notes' } } };
    assert.ok(w.laptop.authority.proving(proven, 'server').check(unplug, 'link').ok, 'the rule lets it through: the person is the handler\'s to refuse');
    await assert.rejects(
      (async () => handlers.get('change project')!(unplug, w.laptop.authority.proving(proven, 'server'), proven))(),
      (e) => e instanceof Refused && e.refused === 'not allowed' && e.why === undefined,
    );
    assert.deepEqual(readFileSync(w.laptop.path), file, 'nothing written');
    assert.deepEqual(w.laptop.history(), []);
    // Mira's own ask, which her proof proves
    const own = await remote(w.server, MIRA, 'laptop', 'caldora', { unplug: 'notes' });
    assert.ok(own.ok, own.ok ? '' : own.why);
    assert.deepEqual(w.laptop.tools('caldora'), ['server/monitoring']);
    assert.deepEqual(linkLines(w.laptop).map((l) => [l.person, l.answer, l.by]), [['ceo@bluefin.example', 'refused', undefined], [MIRA, 'refused', undefined], [MIRA, 'done', 'nodes:bluefin change context:bluefin']]);
  });

  test('a member node\'s change that names nobody and carries no proof is refused `not allowed`, under a rule for its nodes too: an ask for a person always needs that person\'s proof', async () => {
    const w = await world();
    allow(w.laptop, 'nodes:bluefin change context:bluefin');
    const file = readFileSync(w.laptop.path);
    const handlers = new Map<string, AskHandler>();
    receiveChanges({ onAsk: (k, h) => void handlers.set(k, h as AskHandler) }, { change: w.laptop.change, registry: () => w.laptop.reg.current, env: w.laptop.env, provider: () => true });
    const proven: Proven = { org: 'bluefin' }; // server is a member node, and the ask shows no sign-in
    const unplug: Ask = { id: 'x-2', from: 'server', org: 'bluefin', act: 'change', on: { kind: 'project', name: 'caldora', node: 'laptop' }, edit: { removeTool: { kind: 'tool', name: 'notes' } } };
    const view = w.laptop.authority.proving(proven, 'server');
    assert.ok(view.check(unplug, 'link').ok, 'the rule for the organisation\'s nodes lets it through: the person is the handler\'s to refuse');
    await assert.rejects(
      (async () => handlers.get('change project')!(unplug, view, proven))(),
      (e) => e instanceof Refused && e.refused === 'not allowed' && e.why === undefined,
    );
    assert.deepEqual(readFileSync(w.laptop.path), file, 'nothing written');
    assert.deepEqual(w.laptop.history(), []);
  });

  test('Apply from afar, the link\'s half — "the record SHALL name the presser and the asker": Mira presses Apply on Sam\'s request to take notes out of laptop\'s caldora; laptop\'s line and server\'s line name Mira as the person and Sam as the speaker', async () => {
    const w = await world();
    allow(w.laptop, 'bluefin:group:operators change context:bluefin');
    const [apply] = asked(w.server, { person: MIRA, speaker: SAM_CHAT }, project('caldora', 'laptop'), { unplug: 'notes' });
    const r = await w.server.remote.change('laptop', apply!);
    assert.ok(r.ok, r.ok ? '' : r.why);
    assert.deepEqual(w.laptop.tools('caldora'), ['server/monitoring']);
    assert.deepEqual(linkLines(w.laptop).map((l) => [l.ask, l.from, l.person, l.speaker, l.answer]), [[w.laptop.history()[0]!.ask, 'server', MIRA, SAM_CHAT, 'done']]);
    assert.deepEqual(sentLines(w.server, 'laptop').map((l) => [l.ask, l.person, l.speaker, l.answer]), [[apply!.id, MIRA, SAM_CHAT, 'done']]);
  });
});

// ── 6.4 a project added from afar ────────────────────────────────────────────────────────────────

describe('6.4 an add, or its undo, goes through changeConfig with `via: link` on the node that will have the project', () => {
  test('"Changing a context is not adding to it" — a rule on laptop\'s Bluefin context does not let Mira add a project there: `not allowed`, nothing written', async () => {
    const w = await world();
    allow(w.laptop, 'bluefin:group:operators change context:bluefin');
    const before = readFileSync(w.laptop.path);
    const r = await add(w.server, MIRA, 'laptop', CLIENTSITE);
    assert.deepEqual(r, { ok: false, why: `not allowed on \`laptop\`${rulesDecide('laptop')}` });
    assert.deepEqual(readFileSync(w.laptop.path), before);
    assert.deepEqual(w.laptop.history(), []);
    assert.deepEqual(linkLines(w.laptop).map((l) => [l.on, l.answer, l.why]), [['node', 'refused', undefined]]);
  });

  test('"Not in another organisation\'s context" and "A slug another organisation has", on laptop, which holds Harbor — a rule lets Bluefin\'s operators change laptop\'s node: Mira\'s add in Bluefin\'s name in context:harbor, and her add of harborsite, are refused, nothing written', async () => {
    const w = await world();
    allow(w.laptop, 'bluefin:group:operators change node');
    const file = readFileSync(w.laptop.path);
    // in Bluefin's name (`--org bluefin`), in context:harbor, which laptop holds: only `reaches` stops it
    const [inHarbor] = asked(w.server, { person: MIRA, speaker: MIRA }, project('clientsite', 'laptop'), { add: { ...CLIENTSITE, organisation: 'harbor' } });
    assert.deepEqual(await w.server.remote.change('laptop', { ...inHarbor!, org: 'bluefin' }), { ok: false, why: "not allowed on `laptop`: an ask from another node made in bluefin's name adds a project of bluefin, not of `harbor`" });
    // Harbor's project's slug: the answer names no project, organisation or sandbox
    assert.deepEqual(await add(w.server, MIRA, 'laptop', { slug: 'harborsite', organisation: 'bluefin', repos: ['Bluefin/harborsite'] }), { ok: false, why: 'not allowed on `laptop`: the slug `harborsite` is not available on `laptop`' });
    assert.deepEqual(readFileSync(w.laptop.path), file);
    assert.deepEqual(w.laptop.history(), []);
    assert.deepEqual(linkLines(w.laptop).map((l) => [l.on, l.org, l.person, l.answer]), [['node', 'bluefin', MIRA, 'refused'], ['node', 'bluefin', MIRA, 'refused']]);
  });

  test('"Not another organisation\'s project" — Owen added harborsite to Harbor\'s context on laptop, a rule there lets Bluefin\'s operators change node: Mira\'s undo of that add is refused as for a project laptop does not have, and so is each change of either, nothing written', async () => {
    const w = await world(VM, { ...LAPTOP, projects: LAPTOP.projects.filter((p) => p.slug !== 'harborsite') });
    // Owen, on laptop's command line: `aven add project:harborsite in context:harbor repo:harbor/site`
    const added = await cli(w.laptop, 'harborsite', { add: { slug: 'harborsite', organisation: 'harbor', repos: ['Harbor/site'] } });
    assert.ok(added.ok, added.ok ? '' : added.why);
    allow(w.laptop, 'bluefin:group:operators change node');
    const file = readFileSync(w.laptop.path);
    const history = w.laptop.history();
    const lines = linkLines(w.laptop).length;
    // Harbor's project, then one laptop does not have: the same answer for each edit, so neither says which exists
    for (const edit of [{ undo: true }, { plug: 'notes' }, { unplug: 'notes' }] as ConfigEdit[]) {
      const harbor = await remote(w.server, MIRA, 'laptop', 'harborsite', edit);
      const none = await remote(w.server, MIRA, 'laptop', 'nosuch', edit);
      assert.deepEqual([harbor, none], [{ ok: false, why: `not allowed on \`laptop\`${rulesDecide('laptop')}` }, { ok: false, why: `not allowed on \`laptop\`${rulesDecide('laptop')}` }], JSON.stringify(edit));
    }
    assert.deepEqual(readFileSync(w.laptop.path), file);
    assert.deepEqual(w.laptop.history(), history, 'Owen\'s add, and nothing more');
    assert.deepEqual(linkLines(w.laptop).slice(lines).map((l) => [l.on, l.answer, l.why]), [
      ['project:harborsite', 'refused', undefined], ['project:nosuch', 'refused', undefined],
      ['project:harborsite', 'refused', undefined], ['project:nosuch', 'refused', undefined],
      ['project:harborsite', 'refused', undefined], ['project:nosuch', 'refused', undefined],
    ]);
  });

  test('an add made once a rule lets the asker change vm\'s node, and never in Harbor\'s context; a slug or a repository vm refuses is said to the asker who may change it, and to nobody else', async () => {
    const w = await world();
    const before = readFileSync(w.vm.path);
    assert.deepEqual(await add(w.server, MIRA, 'vm', CLIENTSITE), { ok: false, why: `not allowed on \`vm\`${rulesDecide('vm')}` });
    assert.deepEqual(readFileSync(w.vm.path), before);
    // Owen, on vm: Bluefin's operators may change the node
    allow(w.vm, 'bluefin:group:operators change node');
    const made = await add(w.server, MIRA, 'vm', CLIENTSITE);
    assert.ok(made.ok, made.ok ? '' : made.why);
    assert.match(made.ok ? made.answer : '', /^Done: added `clientsite` to `vm`\./);
    assert.deepEqual(JSON.parse(readFileSync(w.vm.path, 'utf8')).projects.at(-1), { slug: 'clientsite', repos: ['Bluefin/clientsite'], organisation: 'bluefin' }, 'its slug, repositories and organisation, and no other field');
    // in Bluefin's name, never in Harbor's context, whatever rule on the node let the ask through: server makes an add
    // in its own organisation's name, which it does not hold; an ask that names Bluefin (`--org bluefin`) is refused by vm
    const inHarbor: AddProject = { slug: 'harborsite', organisation: 'harbor', repos: ['Harbor/site'] };
    assert.deepEqual(await add(w.server, MIRA, 'vm', inHarbor), { ok: false, why: 'nothing was sent to `vm`: this node does not hold harbor' });
    const [named] = asked(w.server, { person: MIRA, speaker: MIRA }, project('harborsite', 'vm'), { add: inHarbor });
    const harbor = await w.server.remote.change('vm', { ...named!, org: 'bluefin' });
    assert.deepEqual(harbor, { ok: false, why: "not allowed on `vm`: an ask from another node made in bluefin's name adds a project of bluefin, not of `harbor`" });
    // the slug vm has: Mira is told it is not available; Sam, whom no rule lets change vm, reads `not allowed` and nothing more
    assert.deepEqual(await add(w.server, MIRA, 'vm', CLIENTSITE), { ok: false, why: 'not allowed on `vm`: the slug `clientsite` is not available on `vm`' });
    assert.deepEqual(await add(w.server, SAM, 'vm', CLIENTSITE), { ok: false, why: `not allowed on \`vm\`${rulesDecide('vm')}` });
    const repo = await add(w.server, MIRA, 'vm', { slug: 'docs', organisation: 'bluefin', repos: ['../etc'] });
    assert.match(repo.ok ? '' : repo.why, /^not allowed on `vm`: `\.\.\/etc` is not a repository/);
    assert.deepEqual(w.vm.history().map((l) => [l.on, l.project]), [['node', 'clientsite']], 'one change made');
    assert.deepEqual(linkLines(w.vm).map((l) => [l.person, l.answer]), [[MIRA, 'refused'], [MIRA, 'done'], [MIRA, 'refused'], [MIRA, 'refused'], [SAM, 'refused'], [MIRA, 'refused']]);
  });

  test('config-writes "From afar, never into the node\'s own organisation" — Mira asks from server, in Bluefin\'s name, to add clientsite naming no context: it lands in Bluefin\'s context', async () => {
    const w = await world();
    allow(w.vm, 'bluefin:group:operators change node');
    const made = await add(w.server, MIRA, 'vm', { slug: 'clientsite', repos: ['Bluefin/clientsite'] });
    assert.ok(made.ok, made.ok ? '' : made.why);
    assert.deepEqual(JSON.parse(readFileSync(w.vm.path, 'utf8')).projects.at(-1), { slug: 'clientsite', repos: ['Bluefin/clientsite'], organisation: 'bluefin' }, 'the organisation the ask was made in, written');
    assert.deepEqual(w.vm.history().map((l) => [l.on, 'add' in l.edit ? l.edit.add.organisation : undefined]), [['node', 'bluefin']]);
  });

  test('"A project added from afar" — Owen\'s rule on vm, his Apply on laptop: vm decides with its own rules and checks, asks server whether it opens monitoring to Bluefin, adds clientsite; one change on node in vm\'s history and record, one line on laptop', async () => {
    const w = await world();
    allow(w.vm, `bluefin:${OWEN} change node`);
    const vmLines = linkLines(w.vm).length;
    const r = await add(w.laptop, OWEN, 'vm', { ...CLIENTSITE, plug: ['server/monitoring'] });
    assert.ok(r.ok, r.ok ? '' : r.why);
    assert.match(r.ok ? r.answer : '', /^Done: added `clientsite` to `vm`\./);
    assert.deepEqual(w.vm.asked, ['server bluefin'], 'its plugs resolved on vm');
    assert.deepEqual(w.vm.tools('clientsite'), ['server/monitoring']);
    const [h, ...more] = w.vm.history();
    assert.deepEqual(more, []);
    assert.deepEqual([h!.on, h!.project, h!.before, h!.after], ['node', 'clientsite', null, { slug: 'clientsite', repos: ['Bluefin/clientsite'], organisation: 'bluefin', tools: ['server/monitoring'] }]);
    assert.deepEqual(linkLines(w.vm).slice(vmLines).map((l) => [l.ask, l.on, l.from, l.org, l.person, l.answer, l.by]), [[h!.ask, 'node', 'laptop', 'bluefin', OWEN, 'done', `bluefin:${OWEN} change node`]]);
    assert.deepEqual(sentLines(w.laptop, 'vm').map((l) => [l.on, l.person, l.speaker, l.answer]), [['node:vm', OWEN, OWEN, 'done']]);
    // and its undo from afar, before it has a sandbox: the project's undo, which vm routes to its node by its own history
    const undone = await remote(w.laptop, OWEN, 'vm', 'clientsite', { undo: true });
    assert.ok(undone.ok, undone.ok ? '' : undone.why);
    assert.match(undone.ok ? undone.answer : '', /took `clientsite` out of `vm`/);
    assert.equal(w.vm.tools('clientsite'), undefined);
    assert.equal(w.vm.reg.current.projects.some((p) => p.slug === 'clientsite'), false);
    assert.deepEqual(w.vm.history().map((l) => [l.on, l.project, 'add' in l.edit ? 'add' : 'undo']), [['node', 'clientsite', 'add'], ['node', 'clientsite', 'undo']]);
    assert.deepEqual(linkLines(w.vm).slice(vmLines).map((l) => l.ask), w.vm.history().map((l) => l.ask), 'one record line per change, under its history line\'s ask id');
    // The gap the link's record leaves (remotechange.ts' head): the undo's line is on the thing the link checked, the
    // project, with that check's rule, while its history line is on `node`.
    assert.deepEqual([linkLines(w.vm).at(-1)!.on, linkLines(w.vm).at(-1)!.by, w.vm.history().at(-1)!.on], ['project:clientsite', `bluefin:${OWEN} change node`, 'node']);
  });

  test('"Added from afar, its secret not set" — the answer names TOKEN as unset on vm; no ask from laptop can set it; only `aven secret set tracker TOKEN` run on vm does', async () => {
    const w = await world();
    allow(w.vm, `bluefin:${OWEN} change node`);
    const r = await add(w.laptop, OWEN, 'vm', { ...CLIENTSITE, plug: ['tracker'] });
    assert.ok(r.ok, r.ok ? '' : r.why);
    assert.match(r.ok ? r.answer : '', /\nCalls of `tracker` will fail until somebody runs `aven secret set tracker TOKEN` on `vm`\.$/);
    // an ask from laptop carrying a value: refused, and nothing is put on vm
    const carried = await w.laptop.link.send('vm', { act: 'change', on: 'node:vm', input: { secret: { tool: 'tracker', name: 'TOKEN', value: MARKER } } }, { person: OWEN });
    assert.ok('ended' in carried && carried.ended === 'refused: not allowed', JSON.stringify(carried));
    assert.equal(existsSync(join(w.vm.dir, 'secrets')), false);
    // on vm, its command line
    const stdin = new PassThrough();
    stdin.end(`${MARKER}\n`);
    const said: string[] = [];
    assert.equal(await runSecretSet('tracker', 'TOKEN', { env: w.vm.env, stdin, out: (s) => void said.push(s), err: (s) => void said.push(s), exit: () => undefined }), 0);
    const next = await add(w.laptop, OWEN, 'vm', { slug: 'docs', organisation: 'bluefin', repos: ['Bluefin/docs'], plug: ['tracker'] });
    assert.ok(next.ok, next.ok ? '' : next.why);
    assert.doesNotMatch(next.ok ? next.answer : '', /aven secret set/);
    const everywhere = [readFileSync(w.vm.path, 'utf8'), readFileSync(historyPath(w.vm.path), 'utf8'), JSON.stringify(w.vm.records()), JSON.stringify(w.laptop.records()), r.ok ? r.answer : '', next.ok ? next.answer : '', said.join('')].join('\n');
    assert.equal(everywhere.includes(MARKER), false, 'the value is in no file the bot writes, no record line and no answer');
  });
});

// ── the sending side ─────────────────────────────────────────────────────────────────────────────

describe('the sending side: one `change` ask over the link, the asker\'s own', () => {
  test('wireOf: a plug, an unplug and an undo travel as the kernel\'s edits on the project, the undo of an add as the project\'s undo, an add in the input with its four fields alone; a definition never', () => {
    const clientsite = project('clientsite', 'vm');
    assert.deepEqual(wireOf('vm', { on: clientsite, edit: { plug: 'server/monitoring' } }), { on: 'project:vm/clientsite', edit: { addTool: 'tool:server/monitoring' } });
    assert.deepEqual(wireOf('vm', { on: clientsite, edit: { unplug: 'tracker' } }), { on: 'project:vm/clientsite', edit: { removeTool: 'tool:tracker' } });
    assert.deepEqual(wireOf('vm', { on: clientsite, edit: { undo: true } }), { on: 'project:vm/clientsite', edit: { undoLast: true } });
    assert.deepEqual(wireOf('vm', { on: { kind: 'node', name: '', node: 'vm' }, edit: { undo: true, project: 'clientsite' } }), { on: 'project:vm/clientsite', edit: { undoLast: true } });
    const extra = { ...CLIENTSITE, gitFlow: 'direct' } as AddProject;
    assert.deepEqual(wireOf('vm', { on: { kind: 'node', name: '', node: 'vm' }, edit: { add: extra } }), { on: 'node:vm', input: { add: CLIENTSITE } });
    assert.deepEqual(wireOf('vm', { on: { kind: 'node', name: '', node: 'vm' }, edit: { define: TRACKER } }), { why: DEFINED_HERE });
    assert.deepEqual(wireOf('vm', { on: project('shop', 'server'), edit: { plug: 'tracker' } }), { why: '`project:server/shop` is a thing of `server`, not of `vm`' });
  });

  test('a person not signed in on this node sends nothing: the answer says to sign in, and no line is written', async () => {
    const w = await world();
    allow(w.vm, 'bluefin:group:operators change node');
    const wires = w.laptop.wires.length;
    const lines = w.laptop.records().length;
    for (const person of [SAM, 'slack:U0SAM']) {
      assert.deepEqual(await add(w.laptop, person, 'vm', CLIENTSITE), { ok: false, why: 'nothing was sent to `vm`: you are not signed in on this node (run `aven login bluefin`)' });
    }
    assert.equal(w.laptop.wires.length, wires, 'nothing left laptop');
    assert.equal(w.laptop.records().length, lines);
    assert.equal(w.vm.reg.current.projects.some((p) => p.slug === 'clientsite'), false);
  });

  test('no answer by the deadline: the asker is told so, its line says so, and the ask was sent once', async () => {
    const w = await world();
    allow(w.vm, 'bluefin:group:operators change node');
    w.vm.lt.onWire(async () => {}); // the envelope reaches vm, and nothing there hears it
    const sent = w.server.wires.filter((x) => x.to === 'vm').length;
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let settled = false;
      const pending = add(w.server, MIRA, 'vm', CLIENTSITE);
      void pending.then(() => (settled = true));
      await flush();
      mock.timers.tick(DO_MS - 1);
      await flush();
      assert.equal(settled, false, 'awaited until the deadline');
      mock.timers.tick(1);
      const r = await pending;
      assert.deepEqual(r, { ok: false, why: 'no answer from `vm` by the deadline: the change may have been made there or not' });
      mock.timers.tick(10 * DO_MS);
      await flush();
    } finally {
      mock.timers.reset();
    }
    assert.equal(w.server.wires.filter((x) => x.to === 'vm').length, sent + 1, 'one envelope, never sent again');
    assert.deepEqual(sentLines(w.server, 'vm').map((l) => [l.person, l.answer, l.why]), [[MIRA, 'refused', 'no answer from `vm` by the deadline: the change may have been made there or not']]);
  });

  test('one ask is sent once: the same undo handed over again while it waits (a second press of Apply) sends nothing, and laptop undoes once', async () => {
    const w = await world();
    allow(w.laptop, 'bluefin:group:operators change context:bluefin');
    assert.ok((await cli(w.laptop, 'caldora', { unplug: 'notes' })).ok);
    const [undo] = asked(w.server, { person: MIRA, speaker: MIRA }, project('caldora', 'laptop'), { undo: true });
    const sent = w.server.wires.filter((x) => x.to === 'laptop').length;
    const [first, second] = await Promise.all([w.server.remote.change('laptop', undo!), w.server.remote.change('laptop', undo!)]);
    assert.ok(first.ok, first.ok ? '' : first.why);
    assert.deepEqual(second, { ok: false, why: 'this change is already on its way to `laptop`: nothing was sent again' });
    assert.deepEqual(w.laptop.tools('caldora'), ['notes', 'server/monitoring'], 'undone, and not redone');
    assert.deepEqual(w.laptop.history().map((l) => l.edit), [{ unplug: 'notes' }, { undo: true }]);
    assert.equal(w.server.wires.filter((x) => x.to === 'laptop').length, sent + 1, 'one envelope');
    assert.deepEqual(sentLines(w.server, 'laptop').map((l) => [l.ask, l.answer]), [[undo!.id, 'done']]);
    assert.equal(linkLines(w.laptop).length, 1);
  });

  test('Scenario: An answer from a node that is no member node — server asked vm, and before vm\'s answer arrives it takes an entry that names vm\'s key as removed: the answer is not used', async () => {
    const w = await world();
    allow(w.vm, 'bluefin:group:operators change node');
    const bluefin = orgFor('bluefin', 'idpBluefin');
    const before = bluefin.entry; // the organisation is shared by the tests of this file: put it back
    try {
      const removed = bluefin.remove({ key: w.vm.m.keys.signing.public });
      w.server.lt.onWire(async (wire) => {
        if (wire.from === 'vm') assert.ok(take(w.server.m, removed), 'the entry that removes vm is newer');
        await w.server.link.inbound(wire);
      });
      const r = await add(w.server, MIRA, 'vm', CLIENTSITE);
      assert.deepEqual(r, { ok: false, why: '`vm` is no member node of the organisation the change was asked in, so its answer is not used' });
      assert.equal(w.vm.history().length, 1, 'vm did answer, with the change made: that answer is what server does not use');
      assert.deepEqual(sentLines(w.server, 'vm').map((l) => l.answer), ['refused']);
    } finally {
      bluefin.entry = before;
    }
  });

  test('"Typed for another node", the link\'s half — Sam\'s own ask to vm, whose rules do not let him: `not allowed` reaches him, and each node keeps its line', async () => {
    const w = await world({ ...VM, projects: [...VM.projects, { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] }] });
    allow(w.laptop, 'bluefin:group:staff call tool:notes');
    const r = await remote(w.server, SAM, 'vm', 'clientsite', { plug: 'laptop/notes' });
    assert.deepEqual(r, { ok: false, why: `not allowed on \`vm\`${rulesDecide('vm')}` });
    assert.equal(w.vm.tools('clientsite'), undefined);
    assert.deepEqual(w.vm.asked, [], 'refused by the rules before anything was asked of laptop');
    assert.deepEqual(linkLines(w.vm).map((l) => [l.from, l.person, l.on, l.answer]), [['server', SAM, 'project:clientsite', 'refused']]);
    assert.deepEqual(sentLines(w.server, 'vm').map((l) => [l.person, l.answer, l.why]), [[SAM, 'refused', 'not allowed on `vm`']]);
  });

  test('Apply for another node\'s project, the link\'s half — "Another node\'s project changed in between" and "The slug taken in between": vm\'s own checks refuse, with their sentence, to the presser alone, and nothing is written', async () => {
    const w = await world({ ...VM, projects: [...VM.projects, { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] }] });
    allow(w.vm, `bluefin:${OWEN} change node`);
    // server/orders plugged into clientsite on vm meanwhile, by its own command line
    assert.ok((await cli(w.vm, 'clientsite', { plug: 'server/orders' })).ok);
    const file = readFileSync(w.vm.path);
    const plugged = await remote(w.laptop, OWEN, 'vm', 'clientsite', { plug: 'server/orders' });
    assert.deepEqual(plugged, { ok: false, why: 'not allowed on `vm`: `server/orders` is already plugged into `clientsite`' });
    assert.deepEqual(readFileSync(w.vm.path), file);
    // vm's operators add `docs` in the files and reload, while a proposal to add it waits on laptop
    const hand: ConfigJson = JSON.parse(readFileSync(w.vm.path, 'utf8'));
    writeFileSync(w.vm.path, configText({ ...hand, projects: [...hand.projects, { slug: 'docs', repos: ['Owen-example/docs'] }] }));
    w.vm.reg.current = loadProjects(w.vm.path, w.vm.env);
    w.vm.state.setConfigLoaded({ fingerprint: configFingerprint(w.vm.path), at: new Date(t).toISOString(), by: 'slack:U0OWEN' });
    const taken = await add(w.laptop, OWEN, 'vm', { slug: 'docs', organisation: 'bluefin', repos: ['Bluefin/docs'] });
    assert.deepEqual(taken, { ok: false, why: 'not allowed on `vm`: the slug `docs` is not available on `vm`' });
    assert.deepEqual(w.vm.history().map((l) => l.edit), [{ plug: 'server/orders' }], 'only the change vm\'s own command line made');
  });
});

// ── node-word-changes: an organisation that names no identity provider ───────────────────────────

describe('node-word-changes: in an organisation with no identity provider a person\'s change is their node\'s word', () => {
  const QUAYSITE: AddProject = { slug: 'quaysite', organisation: 'quay', repos: ['Quay/site'] };
  /** The world, and Quay: an organisation that names no provider, held by server and vm; nobody signs in there. */
  async function quayWorld(): Promise<World> {
    const w = await world();
    const quay = testOrg('quay');
    for (const n of [w.server, w.vm]) {
      joinOrg(n.m, quay);
      n.since.set('quay', T0);
    }
    await listed(w.server.m.orgs.quay!, [w.server, w.vm]);
    return w;
  }

  test('Scenario: No rule for the organisation\'s nodes — Mira, signed in nowhere in Quay, adds a project to vm from server: it is sent, vm\'s rules refuse it, and she reads who writes which rule', async () => {
    const w = await quayWorld();
    const out = await add(w.server, 'slack:U0MIRA', 'vm', QUAYSITE);
    assert.deepEqual(out, { ok: false, why: `not allowed on \`vm\`${rulesDecide('vm')}` });
    assert.match(rulesDecide('vm'), /One of `vm`'s operators writes the rule there; .* `allow nodes:<organisation> change node`/);
    assert.equal(w.vm.reg.current.projects.some((p) => p.slug === 'quaysite'), false);
    assert.deepEqual(linkLines(w.vm).map((l) => [l.from, l.on, l.answer]), [['server', 'node', 'refused']]);
  });

  test('Scenario: A project added on the node\'s word — with `allow nodes:quay change node` on vm, Mira\'s add from server is made: vm\'s record names server, the rule and whom server says asked; her undo takes it out again', async () => {
    const w = await quayWorld();
    allow(w.vm, 'nodes:quay change node');
    const out = await add(w.server, 'slack:U0MIRA', 'vm', QUAYSITE);
    assert.ok(out.ok, out.ok ? '' : out.why);
    assert.equal(w.vm.reg.current.projects.find((p) => p.slug === 'quaysite')?.organisation, 'quay');
    const line = linkLines(w.vm).at(-1)!;
    assert.deepEqual([line.from, line.person, line.on, line.answer], ['server', 'slack:U0MIRA', 'node', 'done']);
    assert.match(JSON.stringify(line.by), /nodes:quay/);
    assert.deepEqual(sentLines(w.server, 'vm').map((l) => [l.person, l.on, l.answer]), [['slack:U0MIRA', 'node:vm', 'done']]);
    // No organisation named, and the two share Bluefin too, which names a provider: nothing goes on a guess.
    const guess = await remote(w.server, 'slack:U0MIRA', 'vm', 'quaysite', { undo: true });
    assert.deepEqual(guess, { ok: false, why: 'nothing was sent to `vm`: you are not signed in on this node (run `aven login bluefin`)' });
    const undone = await w.server.remote.change('vm', { ...asked(w.server, { person: 'slack:U0MIRA', speaker: 'slack:U0MIRA' }, project('quaysite', 'vm'), { undo: true })[0]!, org: 'quay' });
    assert.ok(undone.ok, undone.ok ? '' : undone.why);
    assert.equal(w.vm.reg.current.projects.some((p) => p.slug === 'quaysite'), false);
  });

  test('the node\'s word is for its own organisation: the rule for Quay\'s nodes adds nothing to Bluefin, where a person signs in, and a session\'s ask is no person\'s', async () => {
    const w = await quayWorld();
    allow(w.vm, 'nodes:quay change node');
    const inBluefin = await add(w.server, 'slack:U0MIRA', 'vm', CLIENTSITE);
    assert.deepEqual(inBluefin, { ok: false, why: 'nothing was sent to `vm`: you are not signed in on this node (run `aven login bluefin`)' });
    assert.equal(farAsker({ person: 'slack:U0MIRA' }, {}, false), true);
    assert.equal(farAsker({ person: 'slack:U0MIRA' }, {}, true), false, 'with a provider, a proven person');
    assert.equal(farAsker({ person: 'slack:U0MIRA', session: { id: 's1', project: 'shop' } }, {}, false), false, 'an agent never changes another node');
    assert.equal(farAsker({ person: MIRA }, { signIn: { person: SAM } }, false), false, 'never a person named beside another\'s proof');
  });
});

describe('operator console across real node links', () => {
  function directoryOf(n: Node) {
    const organisations = contextsOf(n.m).map((ctx): OrgPart => ({
      name: ctx.name, id: ctx.id, admitted: ctx.at, entry: ctx.entry.number, key: 'elsewhere', signIns: [],
      met: Object.keys(n.link.known().nodes).filter(key => isMember(n.link.known().nodes, key, ctx)),
    }));
    return { node: n.name, organisations };
  }

  function choose(n: Node, person = MIRA, to = 'laptop', org = 'bluefin') {
    const pic = directoryOf(n);
    const binding = n.installations.list(pic, person).find(g => g.org === org)?.members.find(m => m.node === to)?.binding;
    assert.ok(binding);
    const send = (edit?: unknown) => n.installations.request(pic, person, { binding, ...(edit ? { edit } : {}) });
    const read = async (): Promise<Installation> => {
      const r = await send();
      assert.ok(r.ok && 'view' in r, JSON.stringify(r));
      return r.view;
    };
    return { binding, read, send };
  }

  test('membership, a regular sign-in with a see rule, or a session do not give operator access', async () => {
    const { server, laptop } = await world();
    allow(laptop, 'bluefin:group:staff see context:bluefin');
    const before = server.wires.length;
    const groups = server.installations.list(directoryOf(server), OWEN);
    assert.ok(groups[0]?.members.length);
    assert.ok(groups[0]?.members.every(m => !m.binding));
    const sam = choose(server, SAM);
    assert.equal(server.wires.length, before, 'a directory read sends nothing');
    assert.equal((await sam.send()).ok, false);
    const { binding, read } = choose(server);
    assert.equal((await server.installations.request(directoryOf(server), SAM, { binding })).ok, false);
    const r = await read();
    assert.deepEqual(r.projects, [{ slug: 'caldora', agent: 'claude', direct: 0, tools: ['notes', 'server/monitoring'] }]);
    assert.deepEqual(r.tools.map(t => t.name), ['notes']);
    assert.doesNotMatch(JSON.stringify(r), /harbor|wiki|Harbor|https:|systemPrompt|person|email|repo/i);
    assert.equal(laptop.records().filter(l => l.via === 'link' && l.answer === 'done').length, 1);
    const input = { installation: 1, entry: server.m.orgs.bluefin!.entry.number };
    const res = await server.link.send('laptop', { act: 'see', on: 'context:laptop/bluefin', input, session: { id: 's1', project: 'shop' } }, { org: 'bluefin', person: MIRA });
    assert.ok('ended' in res);
    const mixed = await server.link.send('laptop', { act: 'see', on: 'context:laptop/harbor', input }, { org: 'bluefin', person: MIRA });
    assert.ok('ended' in mixed);
  });

  test('a change rule, a current review and a local shared tool are all required. One history line per change', async () => {
    const { server, laptop } = await world();
    const { read, send } = choose(server);
    assert.equal((await read()).projects[0]?.edit, undefined);
    allow(laptop, 'bluefin:group:operators change project:caldora');
    const review = (await read()).projects[0]?.edit;
    assert.ok(review);
    const drop = { action: 'unplug', slug: 'caldora', entry: 'notes', revision: review.revision };
    for (const edit of [
      { ...drop, slug: 'harborsite' }, { ...drop, entry: 'server/monitoring' },
      { ...drop, entry: 'wiki', action: 'plug' }, { ...drop, revision: '0'.repeat(64) },
    ]) assert.equal((await send(edit)).ok, false);
    assert.equal(laptop.history().length, 0);
    assert.deepEqual(await send(drop), { ok: true, changed: true });
    assert.deepEqual(laptop.tools('caldora'), ['server/monitoring']);
    assert.equal((await send(drop)).ok, false, 'a repeat is stale');
    assert.equal(laptop.history().length, 1);
    const done = laptop.records().filter(l => l.act === 'change' && l.answer === 'done' && l.via === 'link');
    assert.equal(done.length, 1);
    assert.equal(done[0]?.person, MIRA);
    assert.equal(done[0]?.ask, laptop.history()[0]?.ask);
    assert.equal(sentLines(server, 'laptop').filter(l => l.answer === 'done').length, 1);
    assert.deepEqual((await read()).tools, [], 'an unused tool without a call rule stays private');
    allow(laptop, 'bluefin:group:operators call tool:notes');
    const next = (await read()).projects[0]!.edit!;
    assert.deepEqual(next.connect, ['notes']);
    assert.deepEqual(await send({ ...drop, action: 'plug', revision: next.revision }), { ok: true, changed: true });
    assert.deepEqual(laptop.tools('caldora')?.sort(), ['notes', 'server/monitoring']);
    assert.equal(laptop.history().length, 2);
    assert.deepEqual(laptop.asked, [], 'no calls to a third holder');
  });

  test('two organisations on the same pair of nodes keep separate people and projects', async () => {
    const { laptop, server } = await world();
    await joined(server, 'harbor', 'idpHarbor', [['owen', OPERATORS]], T0);
    await listed(laptop.m.orgs.harbor!, [laptop, server]);
    const one = choose(server, MIRA);
    const two = choose(server, OWEN_HARBOR, 'laptop', 'harbor');
    assert.notEqual(one.binding, two.binding);
    assert.deepEqual((await one.read()).projects.map(p => p.slug), ['caldora']);
    assert.deepEqual((await two.read()).projects.map(p => p.slug), ['harborsite']);
    assert.equal((await server.installations.request(directoryOf(server), MIRA, { binding: two.binding })).ok, false);
    assert.equal((await server.installations.request(directoryOf(server), OWEN_HARBOR, { binding: one.binding })).ok, false);
    assert.equal(laptop.history().length, 0);
  });

  test('an older receiver with only the ordinary change handler refuses a reviewed edit', async () => {
    const { laptop, server } = await world();
    allow(laptop, 'bluefin:group:operators change context:bluefin');
    const { read, send } = choose(server);
    const revision = (await read()).projects[0]!.edit!.revision;
    receiveChanges(laptop.link, { change: laptop.change, registry: () => laptop.reg.current, env: laptop.env, provider: () => true });
    assert.equal((await send({ slug: 'caldora', action: 'unplug', entry: 'notes', revision })).ok, false);
    assert.equal(laptop.history().length, 0);
  });

  for (const what of ['read', 'change', 'config', 'stay', 'account']) {
    test('a reviewed connection cannot be applied after a change of ' + what, async () => {
      const { server, laptop } = await world();
      const grant = 'bluefin:group:operators change context:bluefin';
      allow(laptop, grant);
      const { send, read } = choose(server);
      const review = (await read()).projects[0]!.edit!;
      if (what === 'config') writeFileSync(laptop.path, readFileSync(laptop.path, 'utf8') + '\n');
      else if (what === 'stay') server.since.set('bluefin', T0 + MIN);
      else if (what === 'account') server.m.signIns = server.m.signIns.filter(s => s.person !== MIRA);
      else {
        const rule = parseRule(what === 'read' ? 'bluefin:group:operators see context:bluefin' : grant, t, 'UTC');
        assert.ok(!('error' in rule));
        const revoke = laptop.authority.change({ id: randomUUID(), from: 'laptop', person: CLI_PERSON, act: 'change', on: rule.on, edit: { revoke: rule } }, 'cli');
        assert.ok(revoke.ok);
      }
      const result = await send({ slug: 'caldora', revision: review.revision, entry: 'notes', action: 'unplug' });
      assert.equal(result.ok, false);
      assert.equal(laptop.history().length, 0);
      assert.deepEqual(laptop.tools('caldora'), ['notes', 'server/monitoring']);
    });
  }
});
