// The asking side of `node`'s question (OpenSpec `shared-tools` 3.3, 3.4): what other nodes open to this one, asked at
// start, at reload and before a change, and kept in `catalogue.json`. First over a fake question, then over nodes in
// one process on the local transport: the link's test machines (real key files, real proofs from in-memory providers),
// each node's service, the holder's real authority over its rules file and record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority, type Authority } from './authority.js';
import { createCatalogue, parseCatalogue, type CatalogueDeps } from './catalogue.js';
import { createChange } from './changeconfig.js';
import type { ConfigJson } from './changes.js';
import { configText, createConfigStore } from './confighistory.js';
import { configFingerprint } from './inventory.js';
import type { McpTool } from './mcpprobe.js';
import type { NodeTool, OpenedTool } from './nodetools.js';
import { cataloguePath } from './paths.js';
import { loadProjects, type ProjectConfig, type RegistryRef } from './projects.js';
import { RecordLog, type RecordLine } from './record.js';
import { CLI_PERSON, RuleJournal } from './ruletable.js';
import { parseRule } from './rules.js';
import { organisationsOf } from './plane.js';
import { Store } from './state.js';
import { shadowDriver } from './chat/shadow/driver.js';
import { HubClient } from './messaging/hubclient.js';
import { LocalTransport, type LocalNodes } from './messaging/local.js';
import { createNodeLink, type NodeLink } from './messaging/nodelink.js';
import { isMember } from './messaging/nodes.js';
import type { Peers } from './messaging/peers.js';
import { createMessaging, memberNodes, type Messaging, type MessagingEngine } from './messaging/service.js';
import { memoryStore, type PeerTransport } from './messaging/transport.js';
import { createToolServer, notReachable } from './toolserve.js';
import type { NodeToolDeps } from './nodetools.js';
import { groupsAt } from './fixtures/model/cast.js';
import { MIN, T0, entryFor, join as joinOrg, listing, machine, signIn, type Machine } from './fixtures/messaging/nodes.js';
import { contextsOf, machineKeys, proofOfMachine } from './fixtures/messaging/nodelinks.js';

// ── over a fake question ─────────────────────────────────────────────────────────────────────────

const AT10 = Date.UTC(2026, 11, 10, 10, 0);
const BLUEFIN_ID = 'B'.repeat(43);
const MONITORING: OpenedTool = { name: 'monitoring', risky: false, functions: [{ name: 'error_rate', description: 'Errors per minute', inputSchema: { type: 'object' } }] };
const ORDERS: OpenedTool = { name: 'orders', risky: true, functions: [{ name: 'place_order' }] };
const clientsite = (tools: string[]) => ({ slug: 'clientsite', organisation: 'bluefin', tools });

/** `vm`'s catalogue over a question that answers what `answers` says now; `asked` keeps each question. */
function vm(projects: CatalogueDeps['projects'], answers: { now?: readonly OpenedTool[] } = { now: [MONITORING] }) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-catalogue-'));
  const path = cataloguePath({ AVEN_DIR: dir });
  const asked: string[] = [];
  let now = AT10;
  const c = createCatalogue({
    path, node: 'vm', projects, orgs: () => [{ name: 'bluefin', id: BLUEFIN_ID }], clock: () => now,
    ask: async (holder, org) => (asked.push(`${holder} ${org}`), answers.now),
  });
  return { c, path, dir, asked, answers, at: (t: number) => void (now = t) };
}

test('refresh asks each holder a project plugs, once, in the project\'s organisation, and keeps each answer with its time in `catalogue.json`', async () => {
  const v = vm(() => [clientsite(['notes', 'server/monitoring', 'server/orders']), { slug: 'shop', organisation: 'bluefin', tools: ['server/monitoring'] }]);
  await v.c.refresh();
  assert.deepEqual(v.asked, ['server bluefin']);
  assert.deepEqual(JSON.parse(readFileSync(v.path, 'utf8')), { server: { [BLUEFIN_ID]: { at: '2026-12-10T10:00:00.000Z', tools: [MONITORING] } } });
  assert.deepEqual(await v.c.functions('server', 'monitoring', { organisation: 'bluefin' }), MONITORING.functions);
  assert.deepEqual(await v.c.functions('server', 'orders', { organisation: 'bluefin' }), [], 'not opened: nothing listed');
  assert.deepEqual(await v.c.functions('server', 'monitoring', { organisation: 'harbor' }), [], 'kept for Bluefin only');
  assert.deepEqual(await v.c.functions('server', 'monitoring', {}), [], 'a project of no organisation plugs no other node\'s tool');
  assert.equal(v.c.kept('server', 'bluefin')?.at, '2026-12-10T10:00:00.000Z');
});

test('Scenario: The holder does not answer — at `/aven reload` `vm` keeps the answer it had, with its time, and the file is not written', async () => {
  const v = vm(() => [clientsite(['server/monitoring'])]);
  await v.c.refresh();
  const before = readFileSync(v.path, 'utf8');
  delete v.answers.now; // server does not answer before the deadline
  v.at(AT10 + 3_600_000);
  await v.c.refresh();
  assert.deepEqual(v.asked, ['server bluefin', 'server bluefin'], 'asked again');
  assert.equal(readFileSync(v.path, 'utf8'), before);
  assert.deepEqual(v.c.kept('server', 'bluefin'), { at: '2026-12-10T10:00:00.000Z', tools: [MONITORING] }, 'what an inventory shows: the answer and when it was taken');
  assert.equal(await v.c.askCatalogue('server', 'bluefin'), undefined, 'for a change: not answered');
  assert.equal(readFileSync(v.path, 'utf8'), before);
});

test('Scenario: Taken back since — server revoked the rule, and the kept answer still lists `monitoring`: new sessions still see it until the next answer', async () => {
  const v = vm(() => [clientsite(['server/monitoring'])]);
  await v.c.refresh();
  v.answers.now = []; // server took it back; nobody asked since
  assert.deepEqual(await v.c.functions('server', 'monitoring', { organisation: 'bluefin' }), MONITORING.functions);
  assert.deepEqual(v.asked, ['server bluefin'], 'no question per session');
  // The next answer that comes says so. (Each call meanwhile is refused by server: over the link below.)
  v.at(AT10 + MIN);
  await v.c.refresh();
  assert.deepEqual(await v.c.functions('server', 'monitoring', { organisation: 'bluefin' }), []);
  assert.deepEqual(v.c.kept('server', 'bluefin'), { at: '2026-12-10T10:01:00.000Z', tools: [] });
});

test('Scenario: Nothing plugged from another node — `vm` asks no member node and writes no file: own tools, a project of no organisation, an organisation it does not hold', async () => {
  for (const projects of [
    [] as ReturnType<CatalogueDeps['projects']>,
    [clientsite(['notes', 'memory-clientsite'])],
    [{ slug: 'ops', tools: ['server/monitoring'] }], // no organisation: its load fails before this anyway
    [{ slug: 'harborsite', organisation: 'harbor', tools: ['laptop/notes'] }], // Harbor is not held here
    [clientsite(['vm/notes'])], // its own node's name
  ]) {
    const v = vm(() => projects);
    await v.c.refresh();
    assert.deepEqual(v.asked, [], JSON.stringify(projects));
    assert.equal(existsSync(v.path), false);
    assert.deepEqual(readdirSync(v.dir), []);
  }
});

test('askCatalogue asks afresh even with an answer kept, keeps the new one, and returns its tools', async () => {
  const v = vm(() => [clientsite(['server/monitoring'])]);
  await v.c.refresh();
  v.answers.now = [MONITORING, ORDERS];
  v.at(AT10 + MIN);
  assert.deepEqual(await v.c.askCatalogue('server', 'bluefin'), [MONITORING, ORDERS]);
  assert.deepEqual(v.asked, ['server bluefin', 'server bluefin']);
  assert.equal(v.c.kept('server', 'bluefin')?.at, '2026-12-10T10:01:00.000Z');
  assert.equal(v.c.risky('server', 'orders', { organisation: 'bluefin' }), true);
  assert.equal(v.c.risky('server', 'monitoring', { organisation: 'bluefin' }), false);
  assert.equal(v.c.riskyTool({ name: 'orders', node: 'server' }), true);
  assert.equal(v.c.riskyTool({ name: 'orders' }), false, 'a tool of this node is not the catalogue\'s');
  assert.equal(await v.c.askCatalogue('server', 'harbor'), undefined, 'an organisation this node does not hold: nobody asked');
  assert.equal(v.asked.length, 2);
});

test('the kept file is read at start, for its shape only: a file that does not parse is none, and a tool of the wrong shape is dropped', async () => {
  const v = vm(() => []);
  writeFileSync(v.path, JSON.stringify({ server: { [BLUEFIN_ID]: { at: '2026-12-09T10:00:00.000Z', tools: [MONITORING, { name: 'bad name', risky: false, functions: [] }] }, x: 1 }, stray: 'no' }));
  const again = createCatalogue({ path: v.path, node: 'vm', projects: () => [], orgs: () => [{ name: 'bluefin', id: BLUEFIN_ID }], ask: async () => undefined });
  assert.deepEqual(again.kept('server', 'bluefin'), { at: '2026-12-09T10:00:00.000Z', tools: [MONITORING] });
  assert.deepEqual(Object.keys(parseCatalogue('{not json')), []);
  assert.deepEqual(Object.keys(parseCatalogue('[]')), []);
});

test('a holder named `constructor`, and a `__proto__` key in a hand-edited file, are keys like any other: kept, read back after a restart, and nothing reaches `Object` or its prototype', async () => {
  const v = vm(() => [clientsite(['constructor/monitoring'])]);
  await v.c.refresh();
  assert.deepEqual(v.asked, ['constructor bluefin']);
  assert.deepEqual(v.c.kept('constructor', 'bluefin'), { at: '2026-12-10T10:00:00.000Z', tools: [MONITORING] });
  assert.deepEqual(await v.c.functions('constructor', 'monitoring', { organisation: 'bluefin' }), MONITORING.functions);
  assert.equal(v.c.riskyTool({ name: 'monitoring', node: 'constructor' }), false);
  const orgs = () => [{ name: 'bluefin', id: BLUEFIN_ID }];
  const again = createCatalogue({ path: v.path, node: 'vm', projects: () => [], orgs, ask: async () => undefined });
  assert.deepEqual(again.kept('constructor', 'bluefin'), { at: '2026-12-10T10:00:00.000Z', tools: [MONITORING] }, 'after a restart');
  assert.deepEqual(again.kept('toString', 'bluefin'), undefined, 'an inherited name is no holder');
  writeFileSync(v.path, `{"__proto__": ${JSON.stringify({ [BLUEFIN_ID]: { at: '2026-12-09T10:00:00.000Z', tools: [ORDERS] } })}}`);
  const edited = createCatalogue({ path: v.path, node: 'vm', projects: () => [], orgs, ask: async () => undefined });
  assert.deepEqual(edited.kept('__proto__', 'bluefin')?.tools, [ORDERS]);
  assert.deepEqual(Object.keys(parseCatalogue(readFileSync(v.path, 'utf8'))), ['__proto__'], 'its own key');
  for (const o of [Object, Object.prototype, {}] as object[]) assert.equal(BLUEFIN_ID in o, false, 'nothing written onto Object, its prototype or a plain object');
});

test('what a new session of clientsite is shown for another node\'s tool, through the tool server: the functions and the risky mark of the kept answer, or none', async () => {
  const v = vm(() => [clientsite(['server/monitoring', 'server/orders', 'server/notes'])], { now: [MONITORING, ORDERS] });
  // As the composition root hands them to the tool server (the call half is another piece's).
  const tools = createToolServer({ registry: () => ({ projects: [] }), credentials: {} as NodeToolDeps, remote: { functions: v.c.functions, risky: v.c.risky, call: async (n, name) => notReachable(`${n}/${name}`) } });
  const project = clientsite([]) as unknown as ProjectConfig;
  assert.deepEqual(await tools.functions(project, 'server/monitoring'), [], 'nothing kept yet: none');
  await v.c.refresh();
  assert.deepEqual(await tools.functions(project, 'server/monitoring'), MONITORING.functions);
  assert.deepEqual(await tools.functions(project, 'server/orders'), ORDERS.functions);
  assert.equal(tools.risky(project, 'server/orders'), true, 'the holder\'s word');
  assert.equal(tools.risky(project, 'server/monitoring'), false);
  assert.deepEqual(await tools.functions(project, 'server/notes'), [], 'not in the answer: none');
  assert.deepEqual(v.asked, ['server bluefin'], 'no question per session');
});

// ── over nodes in one process ────────────────────────────────────────────────────────────────────
// The model's beginning (openspec/model/aven.qnt `init`): server opens monitoring to Bluefin's staff and orders to its
// operators, and its shop plugs both; laptop and server are member nodes of each other. `vm` joins in the story.

const NOW = T0 + 5 * MIN;
const MIRA = 'slack:U0MIRA';
const SERVER_TOOLS: NodeTool[] = [
  { name: 'monitoring', url: 'https://grafana.example/mcp', risky: false },
  { name: 'orders', url: 'https://orders.example/mcp', risky: true },
];
const ERROR_RATE: McpTool[] = [{ name: 'error_rate', description: 'Errors per minute' }];

/**
 * The node's real hub client as its sending side, not connected: what it seals (to a member node through
 * `link.outbound`, to a pinned peer with its pins) waits in its outbox, and is carried from there onto the mesh as
 * the hub would route it. Its own rejection comes back at once.
 */
function viaHubClient(m: Machine, link: NodeLink, local: LocalTransport, peers: () => Peers): PeerTransport {
  const outbox = memoryStore();
  const c = new HubClient({ url: 'wss://hub.example', installation: m.name, keys: m.keys, peers, store: outbox, link });
  return {
    kind: 'hub',
    async send(env, payload) {
      const n = outbox.records.length;
      const outcome = c.send(env, payload); // sealed and kept in the outbox before it returns, or rejected
      const wire = outbox.records[n]?.wire;
      return wire ? local.sendWire(wire) : outcome;
    },
    onDeliver: () => {},
    ack: async () => {},
    presence: () => ({ online: [], removed: [] }),
  };
}

interface Node {
  m: Machine;
  dir: string;
  store: Store;
  link: NodeLink;
  local: LocalTransport;
  svc: Messaging;
  journal: RuleJournal;
  authority: Authority;
  records(): RecordLine[];
  /** The calls acted on (`call tool`), by ask id. */
  acted: string[];
}
/** A node of the mesh over the installation directory `dir`: its registry, the rules Mira wrote (since T0), its pins. */
function node(m: Machine, mesh: LocalNodes, dir: string, reg: RegistryRef, rules: string[] = [], pins: Peers = {}): Node {
  const store = new Store(join(dir, 'state.json'));
  const journal = new RuleJournal(join(dir, 'rules.jsonl'));
  for (const text of rules) {
    const r = parseRule(text, T0, 'UTC');
    assert.ok(!('error' in r), text);
    journal.allow({ ...r, since: T0, by: MIRA }, `rule-${text}`);
  }
  // As the plane builds them: the link reads the authority late, the authority the link's nodes and the node's organisations.
  const link: NodeLink = createNodeLink({ node: m.name, state: store, contexts: () => contextsOf(m), authority: () => authority, keysOf: machineKeys, proofOf: proofOfMachine(m), clock: () => NOW, alert: () => {} });
  const authority: Authority = createAuthority({
    settings: { installation: m.name, surfaces: [{ name: 'slack' }], operatorControls: false, contexts: Object.keys(m.orgs).map((org) => ({ org, operators: 'operators', since: 0 })) },
    registry: () => reg.current, state: store, journal, record: new RecordLog(join(dir, 'record')), clock: () => NOW, tz: 'UTC',
    organisations: organisationsOf(reg, m.name, () => contextsOf(m)), link,
  });
  const acted: string[] = [];
  link.onAsk('call tool', (ask) => (acted.push(ask.id), { content: [{ type: 'text', text: `${ask.on.name}: 0.2 errors per minute` }] }));
  const local = new LocalTransport(memoryStore(), { installation: m.name, nodes: mesh });
  const peers = (): Peers => pins;
  link.attach({ keys: m.keys, peers, transport: local });
  const svc = createMessaging({
    installation: m.name, store, reg, home: () => undefined, peers, engine: {} as MessagingEngine, local, hub: viaHubClient(m, link, local, peers),
    shadow: shadowDriver({ dir: join(dir, 'shadow') }), platform: 'slack', driverFor: () => undefined, now: () => new Date(NOW),
    nodes: memberNodes({ link, state: store, contexts: () => contextsOf(m), node: m.name, clock: () => NOW, functions: async (t) => (t.name === 'monitoring' ? ERROR_RATE : []) }),
  });
  local.onWire(async (wire) => {
    const r = await link.inbound(wire);
    if ('delivery' in r) await svc.onDelivery(local, { seq: 0, ...r.delivery });
  });
  const records = (): RecordLine[] => {
    const d = join(dir, 'record');
    return existsSync(d) ? readdirSync(d).flatMap((f) => readFileSync(join(d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecordLine)) : [];
  };
  return { m, dir, store, link, local, svc, journal, authority, records, acted };
}
const fresh = (name: string): string => mkdtempSync(join(tmpdir(), `aven-catalogue-${name}-`));
const registry = (projects: Partial<ProjectConfig>[], tools?: NodeTool[]): RegistryRef => ({ current: { projects, ...(tools ? { tools } : {}) } }) as unknown as RegistryRef;
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2_000 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), what);
}

/** `vm`'s files with RULES=1 and CONFIG_WRITES: Bluefin's clientsite, its load recorded; Owen is its operator. */
function vmFiles(dir: string) {
  const config: ConfigJson = { projects: [{ slug: 'ops', repos: ['Owen-example/ops'] }, { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] }] };
  const path = join(dir, 'projects.config.json');
  writeFileSync(path, configText(config));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {} }));
  const env = { AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1' };
  const reg = { current: loadProjects(path, env) };
  new Store(join(dir, 'state.json')).setConfigLoaded({ fingerprint: configFingerprint(path), at: '2026-12-10T08:00:00.000Z' });
  return { path, env, reg };
}

/**
 * The model's beginning, and `vm` joining as `join("vm", "owen", "bluefin", false, "idpBluefin")` does. `vmPinsServer`:
 * `vm` also pins `server` in hub.peers.json (two installations of one operator), with `server`'s real keys.
 */
async function story(o: { vmPinsServer?: boolean } = {}) {
  const [laptop, server, vmm] = [machine('laptop'), machine('server'), machine('vm')];
  const bluefin = await joinOrg(server, entryFor('bluefin', 'idpBluefin'));
  await joinOrg(laptop, entryFor('bluefin', 'idpBluefin'));
  await signIn(server, 'bluefin', 'mira', T0, groupsAt('idpBluefin', 'mira'));
  await signIn(laptop, 'bluefin', 'owen', T0, groupsAt('idpBluefin', 'owen'));
  const mesh: LocalNodes = new Map();
  const shop = { slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], tools: ['monitoring', 'orders'] };
  const s = node(server, mesh, fresh('server'), registry([shop], SERVER_TOOLS), [
    'bluefin:group:staff call tool:monitoring',
    'bluefin:group:operators call tool:orders',
    'nodes:bluefin open project:shop',
  ]);
  const l = node(laptop, mesh, fresh('laptop'), registry([{ slug: 'caldora', organisation: 'bluefin', repos: ['Bluefin/caldora'] }]));
  // join("vm", "owen", "bluefin", false, "idpBluefin")
  await joinOrg(vmm, entryFor('bluefin', 'idpBluefin'));
  const owen = await signIn(vmm, 'bluefin', 'owen', T0 + MIN, groupsAt('idpBluefin', 'owen'));
  const vdir = fresh('vm');
  const files = vmFiles(vdir);
  const pins: Peers = o.vmPinsServer ? { server: [{ sign: server.keys.signing.public, box: server.keys.encryption.public }] } : {};
  const v = node(vmm, mesh, vdir, files.reg, [], pins);
  const listed = [listing(laptop, T0), listing(server, T0), listing(vmm, T0 + MIN)];
  for (const n of [l, s, v]) n.link.listed({ org: bluefin, nodes: listed });
  // Each node counts each other one: vm counts server and laptop only once their answers to its introductions are back.
  const all = [l, s, v];
  await until(() => all.every((n) => all.every((x) => x === n || isMember(n.store.linkNodes(), x.m.name, bluefin, NOW))), 'every node counts every other one');
  return { bluefin, s, l, v, vdir, files, owen: owen.person, mesh };
}

/** `vm`'s catalogue, asking through its service; and its change, which asks the catalogue. */
function vmSide(w: Awaited<ReturnType<typeof story>>, waitMs?: number) {
  const asked: string[] = [];
  const catalogue = createCatalogue({
    path: cataloguePath(w.files.env), node: 'vm', projects: () => w.files.reg.current.projects, orgs: () => contextsOf(w.v.m),
    ask: (holder, org) => (asked.push(`${holder} ${org}`), w.v.svc.question(holder, org, waitMs).then((a) => a?.tools)), clock: () => NOW,
  });
  const store = createConfigStore({ path: w.files.path, env: w.files.env, registry: w.files.reg, state: w.v.store });
  const change = createChange({ authority: w.v.authority, store, env: w.files.env, clock: () => NOW, facts: () => ({ node: 'vm', held: ['bluefin'], sandboxes: [] }), opens: catalogue.askCatalogue });
  return { catalogue, change, asked };
}

test('newMachineTest', async () => {
  // join("vm", "owen", "bluefin", false, "idpBluefin"), and its expectation
  const w = await story();
  assert.equal(w.v.m.pins.find((e) => e.name === 'bluefin')?.issuer, entryFor('bluefin', 'idpBluefin').issuer, 'pinOf("vm", "bluefin") == "idpBluefin"');
  assert.ok(isMember(w.s.store.linkNodes(), 'vm', w.bluefin, NOW), 'accepts("server", "bluefin", "vm")');
  assert.ok(isMember(w.l.store.linkNodes(), 'vm', w.bluefin, NOW), 'accepts("laptop", "bluefin", "vm")');

  // askAs("vm", "owen", "", Change, AProject("clientsite"), AddTool("monitoring")): on vm's own command line
  const side = vmSide(w);
  const made = await side.change([{ id: 'c-1', from: 'vm', person: CLI_PERSON, on: { kind: 'project', name: 'clientsite' }, edit: { plug: 'server/monitoring' } }], 'cli');
  assert.ok(made.ok, made.ok ? '' : made.why);
  assert.deepEqual(side.asked, ['server bluefin'], 'vm asks server what it opens before the change is decided');
  assert.deepEqual(w.files.reg.current.projects.find((p) => p.slug === 'clientsite')?.tools, ['server/monitoring'], 'the change read the answer, which lists monitoring');
  const kept = side.catalogue.kept('server', 'bluefin');
  assert.deepEqual(kept?.tools.map((t) => [t.name, t.risky]), [['monitoring', false], ['orders', true]]);
  assert.deepEqual(await side.catalogue.functions('server', 'monitoring', { organisation: 'bluefin' }), ERROR_RATE, 'what a session of clientsite is shown');
  assert.deepEqual(w.s.records(), [], 'the question is no ask: server recorded nothing');

  // call("s4", "monitoring", "owen", "owen"), then deliverSent(1): the call leaves through the link
  const r = await w.v.link.send('server', { act: 'call', on: 'tool:server/monitoring', session: { id: 's4', project: 'clientsite' }, speaker: w.owen, input: { function: 'error_rate', arguments: {} } }, { person: w.owen });
  assert.ok('ok' in r && r.ok, JSON.stringify(r));
  // hist.done.exists(d => d.ask.session == "s4" and d.ask.on == ATool("monitoring") and d.ask.person == "owen" and d.via == Link)
  const done = w.s.records().filter((x) => x.answer === 'done');
  assert.deepEqual(done.map((x) => [x.session, x.on, x.person, x.via]), [['s4', 'tool:server/monitoring', w.owen, 'link']]);
  // safe: what was done, a rule in force let it through — the one that opens monitoring to Bluefin's staff
  assert.deepEqual(done.map((x) => x.by), ['bluefin:group:staff call tool:monitoring']);
  assert.equal(w.s.acted.length, 1);
});

test('a holder that does not answer: `askCatalogue` returns no answer by the deadline, the change plugs nothing, and the kept answer stays as it was', async () => {
  const w = await story();
  const side = vmSide(w, 200);
  assert.deepEqual((await side.catalogue.askCatalogue('server', 'bluefin'))?.map((t) => t.name), ['monitoring', 'orders'], 'answered once');
  const file = readFileSync(cataloguePath(w.files.env), 'utf8');
  w.s.local.onWire(async () => {}); // server falls silent: it hears nothing more
  assert.equal(await side.catalogue.askCatalogue('server', 'bluefin'), undefined);
  const r = await side.change([{ id: 'c-1', from: 'vm', person: CLI_PERSON, on: { kind: 'project', name: 'clientsite' }, edit: { plug: 'server/monitoring' } }], 'cli');
  assert.deepEqual([r.ok, !r.ok && r.why], [false, '`server` did not answer whether it opens `monitoring` to bluefin, so nothing was plugged in']);
  assert.equal(readFileSync(cataloguePath(w.files.env), 'utf8'), file, 'the kept answer, untouched');
  assert.equal(side.catalogue.kept('server', 'bluefin')?.at, new Date(NOW).toISOString());
});

test('Taken back since, over the link: the kept answer still lists `monitoring`, and server refuses each call of it', async () => {
  const w = await story();
  const side = vmSide(w);
  await side.catalogue.refresh(); // nothing plugged from server yet
  assert.deepEqual(side.asked, []);
  assert.deepEqual((await side.catalogue.askCatalogue('server', 'bluefin'))?.map((t) => t.name), ['monitoring', 'orders']);
  // askAs("server", "mira", "", Change, ATool("monitoring"), Revoke(bluefinAll call monitoring))
  const r = parseRule('bluefin:group:staff call tool:monitoring', NOW, 'UTC');
  assert.ok(!('error' in r));
  w.s.journal.revoke(r, MIRA, NOW, 'revoke-1');
  assert.deepEqual(await side.catalogue.functions('server', 'monitoring', { organisation: 'bluefin' }), ERROR_RATE, 'still shown: nobody asked since');
  const call = await w.v.link.send('server', { act: 'call', on: 'tool:server/monitoring', session: { id: 's4', project: 'clientsite' }, input: { function: 'error_rate', arguments: {} } }, { person: w.owen });
  assert.ok('ended' in call && call.ended.startsWith('refused'), JSON.stringify(call));
  assert.deepEqual(w.s.acted, []);
  // The holder's next answer leaves it out: the revoked rule opens nothing any more.
  assert.deepEqual((await side.catalogue.askCatalogue('server', 'bluefin'))?.map((t) => t.name), ['orders']);
  assert.deepEqual(await side.catalogue.functions('server', 'monitoring', { organisation: 'bluefin' }), []);
});

// The hub client takes an envelope made in an organisation through the link also to a pinned peer (hubclient.ts
// `send`): sealed to its pin alone it would leave with no deadline, box or proof, and `server` would drop it as malformed.
test('A holder that is also a pinned peer is asked through the link as any member node: `askCatalogue` returns its tools, and the change plugs `monitoring` in', async () => {
  const w = await story({ vmPinsServer: true });
  const side = vmSide(w, 2_000);
  assert.deepEqual((await side.catalogue.askCatalogue('server', 'bluefin'))?.map((t) => t.name), ['monitoring', 'orders']);
  const made = await side.change([{ id: 'c-1', from: 'vm', person: CLI_PERSON, on: { kind: 'project', name: 'clientsite' }, edit: { plug: 'server/monitoring' } }], 'cli');
  assert.ok(made.ok, made.ok ? '' : made.why);
});
