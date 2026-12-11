// The control plane end to end (OpenSpec `shared-tools` task 8.2, and the cross-node stories of
// openspec/model/stories.qnt): nodes in one process, each composed as the bot composes itself (src/chat/root.ts:
// `createPlane`, the messaging runtime over the LOCAL transport, the catalogue, the requests' answers, the host router,
// the turn engine), each in its own installation directory with its own key file, projects config, state.json, journal
// of rules and record. Their organisations are joined by the real `aven login` against fake providers on loopback
// ports, and every proof is verified by the node that receives it; their tools answer from a fake MCP server on another
// loopback port. What stands in for the hub, the sandbox and the command line, and why, is said at the head of
// src/fixtures/controlplane/nodes.ts.
//
// A story of the model is a test of the same name, its steps in the model's order (quoted above each step), its
// expectations asserted where the model asserts them; a scenario of a spec that no story of the model tells is a test
// named after the scenario. Each test also asserts, as the plan of the stories asks: the answer the asker gets, the
// files of the node that decides (its configuration and that configuration's history), the record lines on both nodes
// (who, what, the answer, `via`), and that no credential and no call content (a marker) reaches a file of any node, a
// log line, or the envelopes between the nodes in clear (and no credential even opened). A story that cannot pass
// because a piece is not built, or two pieces do not fit, keeps its steps and expectations as they are and is marked
// `todo` with the misfit in one sentence.
//
// The cast (openspec/model/aven.qnt): `server` is a shared node (Slack; Mira its operator, signed in at its command
// line; Bluefin's `shop`, its own `monitoring` and risky `orders`); `laptop` and `vm` are Owen's own machines (a web chat
// with one local person, who toward other nodes is whoever signed the node in at its command line: Owen); `laptop` holds
// Bluefin's `caldora` (its own `notes` and server's `monitoring` plugged in) and Harbor's `harborsite`; `vm` holds
// Bluefin's `clientsite`; `stray` is Eve's.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConfigJson } from './changes.js';
import type { LocalNodes } from './messaging/local.js';
import { formatNodeThing, type WireEnvelope } from './messaging/protocol.js';
import { signinsDir } from './org/node.js';
import { cataloguePath } from './paths.js';
import type { RecordLine } from './record.js';
import { NOT_ALLOWED, NOT_APPROVED } from './remotecall.js';
import { CLI_PERSON } from './ruletable.js';
import { orgsNamed } from './rules.js';
import {
  EVE, HUB, LOCAL_PERSON, LOCAL_USER, MARKER, MIRA, OWEN, OWEN_HARBOR, RESULT_MARKER, SAM,
  accepts, approvalWaiting, aven, avenOrg, boot, change, entryFile, everythingIn, install, listed, opened, sessionCalls, startProviders, startUpstream, tap,
  type Installed, type LoggedIn, type Node, type NodeSpec, type Providers, type Upstream,
} from './fixtures/controlplane/nodes.js';
import type { FakeIdp } from './fixtures/org/fakeprovider.js';

let p: Providers;
let up: Upstream;
const dirs: string[] = [];
before(async () => {
  p = await startProviders();
  up = await startUpstream();
});
after(async () => {
  await p.close();
  await up.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** server's credentials, in its environment only: its config names them (`${MONITORING_TOKEN}`), no file holds them. */
const TOKENS = { MONITORING_TOKEN: `tok-monitoring-${randomUUID()}`, ORDERS_TOKEN: `tok-orders-${randomUUID()}` };
/** The sessions of the model: s1 (caldora, laptop, Owen's), s2 (shop, server, Sam's), s4 (clientsite, vm, Owen's). */
const S1 = 'thread:1733832000.0001';
const S2 = 'thread:1733832000.0002';
const S4 = 'thread:1733832000.0004';
const SAM_CHAT = 'slack:U0SAM';

const serverConfig = (): ConfigJson => ({
  projects: [{ slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], tools: ['monitoring', 'orders'] }],
  tools: [
    { name: 'monitoring', url: up.url('monitoring'), headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' } },
    { name: 'orders', url: up.url('orders'), headers: { Authorization: 'Bearer ${ORDERS_TOKEN}' }, risky: true },
  ],
});
const laptopConfig = (): ConfigJson => ({
  projects: [
    { slug: 'caldora', organisation: 'bluefin', repos: ['Bluefin/caldora'], tools: ['notes', 'server/monitoring'] },
    { slug: 'harborsite', organisation: 'harbor', repos: ['Harbor/site'] },
  ],
  tools: [{ name: 'notes', url: up.url('notes') }],
});
const VM: ConfigJson = { projects: [{ slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] }] };
const STRAY: ConfigJson = { projects: [{ slug: 'eve-site', repos: ['Eve-example/site'] }] };

interface World {
  mesh: LocalNodes;
  server: Node;
  laptop: Node;
  vm: Node;
  /** Every node started in the story: what `safe` reads. */
  nodes: Node[];
  /** When the hub first listed each node. */
  since: Map<string, string>;
  /** Bluefin's id (the same on every node that pinned Bluefin's own provider). */
  bluefin: string;
  /** Every line the bots and the commands logged during the story. */
  logs: string[];
  /** Every sealed envelope that went from one node to another, as the hub would carry it. */
  wires: WireEnvelope[];
}

const quoted = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `aven login <args>` on the node's command line (avencli.ts, through a commander program), `person` signing in at
 * `idp`: through the hub's directory (`directory`: the command's HUB_URL), from the organisation's own entry file
 * (`--entry`), or a sign-in added to an organisation the node holds. It must succeed, print the result line naming
 * the organisation and the person, and say what the node's bot did: read the organisations again (`running`), or
 * that none runs yet.
 */
async function login(w: Pick<World, 'logs'>, n: Pick<Installed, 'env'>, idp: FakeIdp, person: string, args: string[], o: { running: boolean; directory?: true }): Promise<LoggedIn> {
  idp.signInAs(person);
  const r = await avenOrg(n, ['login', ...args], p, { running: o.running, log: (l) => void w.logs.push(l), ...(o.directory ? { env: { HUB_URL: HUB } } : {}) });
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, new RegExp(`^${quoted(args[0]!)}: ${quoted(person)} is signed in on this node until \\d{4}-`, 'm'));
  assert.match(r.text, o.running ? /^The running bot read the organisations again: it holds /m : /^No bot runs here: it reads the organisations when it starts\.$/m);
  return r;
}

/** `aven logout <org>` on the node's command line: its sign-ins and its pin deleted, then the running bot told. */
async function logout(w: Pick<World, 'logs'>, n: Node, org: string): Promise<LoggedIn> {
  const r = await avenOrg(n, ['logout', org], p, { running: true, log: (l) => void w.logs.push(l) });
  assert.equal(r.status, 0, r.text);
  assert.match(r.text, new RegExp(`^${quoted(org)}: this node left it; its sign-ins and its pin are deleted\\.$`, 'm'));
  assert.match(r.text, /^The running bot read the organisations again: it holds /m);
  return r;
}

/** Start a node; it is stopped when the story ends. Its envelopes to the other nodes are kept in `wires` as they leave. */
async function started(t: TestContext, w: Pick<World, 'mesh' | 'nodes' | 'wires'>, spec: NodeSpec, pins?: (i: ReturnType<typeof install>) => Promise<void>): Promise<Node> {
  const i = install(spec);
  dirs.push(i.dir);
  await pins?.(i);
  const n = await boot(i, w.mesh, p.fetch);
  tap(w.mesh, n, w.wires);
  w.nodes.push(n);
  t.after(() => n.stop());
  return n;
}

/**
 * The model's `init`: server and laptop pinned Bluefin's own provider (Mira and Owen signed in at their command lines),
 * laptop Harbor's too; vm holds no organisation. The rules server's owner wrote before the story (the model's `rules0`
 * as far as these stories read it, on server's command line): Bluefin's staff call `monitoring` — the rule by which
 * server opens it to Bluefin's staff —, its operators call `orders`, its operators change server's context there (a
 * managed node), `shop`'s sessions call `monitoring`, Bluefin's nodes open `shop`. Then the hub lists the nodes of
 * each organisation.
 */
async function world(t: TestContext): Promise<World> {
  up.hits.length = 0;
  const logs: string[] = [];
  for (const k of ['log', 'error', 'warn', 'info'] as const) t.mock.method(console, k, (...a: unknown[]) => void logs.push(a.map(String).join(' ')));
  const w = { mesh: new Map() as LocalNodes, nodes: [] as Node[], wires: [] as WireEnvelope[], logs };
  const server = await started(t, w, { name: 'server', config: serverConfig(), chat: 'slack', operator: 'U0MIRA', env: TOKENS }, async (i) => {
    await login(w, i, p.bluefin, MIRA, ['bluefin', '--entry', entryFile(i, p.bluefin).file], { running: false });
  });
  const laptop = await started(t, w, { name: 'laptop', config: laptopConfig(), chat: 'web' }, async (i) => {
    await login(w, i, p.bluefin, OWEN, ['bluefin', '--entry', entryFile(i, p.bluefin).file], { running: false });
    await login(w, i, p.harbor, OWEN_HARBOR, ['harbor', '--entry', entryFile(i, p.harbor).file], { running: false });
  });
  const vm = await started(t, w, { name: 'vm', config: VM, chat: 'web' });
  const rules0 = [
    'bluefin:group:staff call tool:monitoring',
    'bluefin:group:operators call tool:orders',
    'bluefin:group:operators change context:bluefin',
    'project:shop call tool:monitoring',
    'nodes:bluefin open project:shop',
  ];
  for (const r of await Promise.all(rules0.map((x) => aven(server, 'allow', x)))) assert.equal(r.status, 0, r.text);
  const at = new Date().toISOString();
  laptop.store.setChat({ threadTs: S1, slug: 'caldora', owner: LOCAL_PERSON, updatedAt: at });
  server.store.setChat({ threadTs: S2, slug: 'shop', owner: SAM_CHAT, updatedAt: at });
  vm.store.setChat({ threadTs: S4, slug: 'clientsite', owner: LOCAL_PERSON, updatedAt: at });
  const since = new Map<string, string>();
  const bluefin = server.orgId('bluefin');
  assert.equal(laptop.orgId('bluefin'), bluefin, 'one organisation, one id, on every node that pinned its own provider');
  await listed(bluefin, [server, laptop], since);
  await listed(laptop.orgId('harbor'), [laptop], since);
  return { ...w, server, laptop, vm, since, bluefin };
}

/** A record line as the stories read it: who, from where, what, the answer, by what, `via`. */
const seen = (l: RecordLine) => ({
  via: l.via, from: l.from, ...(l.org ? { org: l.org } : {}), ...(l.person ? { person: l.person } : {}), ...(l.session ? { session: l.session } : {}),
  ...(l.speaker ? { speaker: l.speaker } : {}), ...(l.approver ? { approver: l.approver } : {}), act: l.act, on: l.on, answer: l.answer, ...(l.by ? { by: l.by } : {}),
});
const lines = (n: Node, f: (l: RecordLine) => boolean = () => true) => n.records().filter(f).map(seen);
const calls = (l: RecordLine): boolean => l.act === 'call';

/**
 * The model's `safe`, as far as files, logs and envelopes can show it: no credential of server's, nothing a call
 * carried and nothing its tool answered, in any file of any node (records, journals, histories, catalogues, state) or
 * any line the bots and the commands logged, or in clear in any envelope between the nodes; and no credential in what
 * any envelope holds once its node opened it (shared-tools: the envelope holds the function, its arguments and its
 * result, and nothing of the credential).
 */
function safe(w: World): void {
  const tokens = [TOKENS.MONITORING_TOKEN, TOKENS.ORDERS_TOKEN];
  const kept = [MARKER, RESULT_MARKER, ...tokens];
  for (const n of w.nodes) {
    const files = everythingIn(n.dir);
    for (const x of kept) assert.ok(!files.includes(x), `a file of ${n.name} holds ${x.startsWith('tok-') ? 'a credential' : 'call content'}`);
  }
  assert.ok(w.logs.length > 0, 'the bots logged, and every line was read here');
  const logged = w.logs.join('\n');
  for (const x of kept) assert.ok(!logged.includes(x), `a log line holds ${x.startsWith('tok-') ? 'a credential' : 'call content'}`);
  assert.ok(w.wires.length > 0, 'envelopes travelled, and every one was read here');
  for (const wire of w.wires) {
    const clear = JSON.stringify(wire);
    for (const x of kept) assert.ok(!clear.includes(x), `an envelope from ${wire.from} to ${wire.to} holds ${x.startsWith('tok-') ? 'a credential' : 'call content'} in clear`);
    const inside = JSON.stringify(opened(wire, w.nodes));
    for (const x of tokens) assert.ok(!inside.includes(x), `an envelope from ${wire.from} to ${wire.to} holds a credential`);
  }
}

/** What the envelopes from `from` to `to` hold, opened: the asks and the answers that travelled between them. */
const between = (w: World, from: string, to: string): string[] => w.wires.filter((x) => x.from === from && x.to === to).map((x) => JSON.stringify(opened(x, w.nodes)));

// ── a new machine (blocks 2, 4, 5) ───────────────────────────────────────────────────────────────────────

test(
  'newMachineTest — vm joins Bluefin and server counts it without a file edited there; vm asks server what it opens and plugs `server/monitoring` into `clientsite`; Owen\'s session on vm calls it: one request at the tool\'s server with server\'s credential, a record line on both nodes, no credential on vm',
  async (t) => {
    const w = await world(t);
    const serverFiles = (): Buffer[] => [readFileSync(w.server.path), readFileSync(join(w.server.dir, 'hub.peers.json'))];
    const before = serverFiles();
    // join("vm", "owen", "bluefin", false, "idpBluefin"): through the hub's directory, which names Bluefin's own provider
    const joinedVm = await login(w, w.vm, p.bluefin, OWEN, ['bluefin'], { running: true, directory: true });
    assert.deepEqual(joinedVm.confirmed, ['Join bluefin with this entry?'], 'the entry is shown and its operator confirms it');
    // .expect(pinOf("vm", "bluefin") == "idpBluefin" and accepts("server", "bluefin", "vm") and accepts("laptop", "bluefin", "vm"))
    assert.equal(w.vm.plane.contexts().find((c) => c.name === 'bluefin')?.entry.issuer, p.bluefin.issuer);
    assert.equal(w.vm.orgId('bluefin'), w.bluefin);
    await listed(w.bluefin, [w.server, w.laptop, w.vm], w.since);
    assert.ok(accepts(w.server, w.bluefin, 'vm') && accepts(w.laptop, w.bluefin, 'vm'));
    assert.deepEqual(serverFiles(), before, 'server counts vm with no file of its configuration edited');
    // askAs("vm", "owen", "", Change, AProject("clientsite"), AddTool("monitoring")): vm asks server what it opens to
    // Bluefin before the change is decided, and keeps the answer; the question is no ask, so server records nothing
    assert.equal(w.vm.catalogue.kept('server', 'bluefin'), undefined);
    assert.equal(existsSync(cataloguePath(w.vm.env)), false, 'nothing asked of server before the change');
    const serverDecided = lines(w.server, (l) => !calls(l));
    const plugged = await change(w.vm, 'plug tool:server/monitoring into project:clientsite');
    assert.equal(plugged.status, 0, plugged.text);
    assert.match(plugged.text, /^Done: plugged `server\/monitoring` into `clientsite`/);
    assert.ok(w.vm.catalogue.kept('server', 'bluefin')?.tools.map((x) => x.name).includes('monitoring'), 'the change read server\'s answer, which lists `monitoring`');
    assert.ok(existsSync(cataloguePath(w.vm.env)), 'and vm keeps it');
    assert.deepEqual(lines(w.server, (l) => !calls(l)), serverDecided, 'the question left no line on server');
    // the deciding node's files and record: vm's configuration, its history, its one line for its operator's change
    assert.deepEqual(w.vm.tools('clientsite'), ['server/monitoring']);
    assert.deepEqual((JSON.parse(readFileSync(w.vm.path, 'utf8')) as ConfigJson).projects.find((x) => x.slug === 'clientsite'), { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'], tools: ['server/monitoring'] });
    assert.deepEqual(w.vm.history().map((h) => [h.on, h.edit, h.before, h.after]), [['project:clientsite', { plug: 'server/monitoring' }, [], ['server/monitoring']]]);
    assert.deepEqual(lines(w.vm, (l) => l.act === 'change'), [{ via: 'cli', from: 'vm', person: CLI_PERSON, act: 'change', on: 'project:clientsite', answer: 'done', by: 'owner' }]);
    // call("s4", "monitoring", "owen", "owen"); deliverSent(1)
    const read = await sessionCalls(w.vm, S4, 'server/monitoring', 'error_rate', { filter: MARKER }, LOCAL_USER);
    assert.deepEqual(read, { text: `error_rate: ${RESULT_MARKER}`, isError: false });
    // .expect(hist.done.exists(d => d.ask.session == "s4" and d.ask.on == ATool("monitoring") and d.ask.person == "owen" and d.via == Link))
    assert.deepEqual(lines(w.server, calls), [
      { via: 'link', from: 'vm', org: 'bluefin', person: OWEN, session: S4, speaker: LOCAL_PERSON, act: 'call', on: 'tool:monitoring', answer: 'done', by: 'bluefin:group:staff call tool:monitoring' },
    ]);
    assert.deepEqual(lines(w.vm, calls), [
      { via: 'session', from: 'vm', person: LOCAL_PERSON, session: S4, speaker: LOCAL_PERSON, act: 'call', on: 'tool:server/monitoring', answer: 'done', by: 'node:server' },
    ]);
    // ONE request at the tool's server, with server's credential; vm holds none
    assert.deepEqual(up.calls('monitoring').map((h) => [h.fn, h.auth]), [['error_rate', `Bearer ${TOKENS.MONITORING_TOKEN}`]]);
    assert.ok(!everythingIn(w.vm.dir).includes(TOKENS.MONITORING_TOKEN));
    // .expect(safe)
    safe(w);
  },
);

// ── a tool that went missing (blocks 4, 5) ───────────────────────────────────────────────────────────────

test('missingToolTest — Owen\'s session s1 on laptop calls server\'s `monitoring`: served; Mira revokes the rule on server\'s command line; the next call reads `not allowed`, and the tool\'s server saw one call', async (t) => {
  const w = await world(t);
  const serverConfig = readFileSync(w.server.path);
  const call = () => sessionCalls(w.laptop, S1, 'server/monitoring', 'error_rate', { filter: MARKER }, LOCAL_USER);
  // call("s1", "monitoring", "owen", "owen"); deliverSent(0)
  assert.deepEqual(await call(), { text: `error_rate: ${RESULT_MARKER}`, isError: false });
  // shared-tools "A call from another node": the envelope holds the function, its arguments and its result (and,
  // `safe` below shows, nothing of the credential, which only server read)
  assert.ok(between(w, 'laptop', 'server').some((x) => x.includes('error_rate') && x.includes(MARKER)), 'the ask carries the function and its arguments');
  assert.ok(between(w, 'server', 'laptop').some((x) => x.includes(RESULT_MARKER)), 'the answer carries the result');
  // .expect(hist.done.exists(d => d.ask.session == "s1" and d.ask.to == "server" and d.via == Link))
  // server's line names the person its proof proved and the rule; laptop's, the session's owner and whose word it was
  const onServer = { via: 'link', from: 'laptop', org: 'bluefin', person: OWEN, session: S1, speaker: LOCAL_PERSON, act: 'call', on: 'tool:monitoring' };
  const onLaptop = { via: 'session', from: 'laptop', person: LOCAL_PERSON, session: S1, speaker: LOCAL_PERSON, act: 'call', on: 'tool:server/monitoring' };
  const servedOnServer = { ...onServer, answer: 'done', by: 'bluefin:group:staff call tool:monitoring' };
  const servedOnLaptop = { ...onLaptop, answer: 'done', by: 'node:server' };
  assert.deepEqual(lines(w.server, calls), [servedOnServer]);
  assert.deepEqual(lines(w.laptop, calls), [servedOnLaptop]);
  assert.deepEqual(up.calls('monitoring').map((h) => [h.fn, h.args, h.auth]), [['error_rate', { filter: MARKER }, `Bearer ${TOKENS.MONITORING_TOKEN}`]]);
  // askAs("server", "mira", "", Change, ATool("monitoring"), Revoke(rule(bluefinAll, Call, ATool("monitoring"), Forever)))
  const revoked = await aven(w.server, 'revoke', 'bluefin:group:staff call tool:monitoring');
  assert.equal(revoked.status, 0, revoked.text);
  assert.equal(w.server.plane.authority.table(Date.now()).some((r) => r.may === 'call' && 'group' in r.who && r.who.group[1] === 'staff'), false);
  // the revoke is Mira's ask on server's command line, with its own line there
  assert.deepEqual(lines(w.server, (l) => l.act === 'change').at(-1), { via: 'cli', from: 'server', person: CLI_PERSON, speaker: CLI_PERSON, act: 'change', on: 'tool:monitoring', answer: 'done', by: 'owner' });
  // call("s1", "monitoring", "owen", "owen"); deliverSent(2)
  assert.deepEqual(await call(), { text: NOT_ALLOWED, isError: true });
  // .expect(hist.done.filter(d => d.ask.act == Call).size() == 1)
  assert.deepEqual(lines(w.server, calls), [servedOnServer, { ...onServer, answer: 'refused' }]);
  assert.deepEqual(lines(w.laptop, calls), [servedOnLaptop, { ...onLaptop, answer: 'refused' }]);
  assert.equal(w.server.records().filter((l) => calls(l) && l.answer === 'done').length, 1);
  assert.equal(up.calls('monitoring').length, 1, 'the refused call never reached the tool');
  // the deciding node's configuration is not what changed: its rules are, by one revoke in its journal
  assert.deepEqual(readFileSync(w.server.path), serverConfig);
  assert.deepEqual(w.server.history(), []);
  assert.equal(w.server.plane.journal.read().at(-1)?.op, 'revoke');
  assert.ok(!everythingIn(w.laptop.dir).includes(TOKENS.MONITORING_TOKEN), 'the calling node holds no credential');
  // .expect(safe)
  safe(w);
});

// ── a risky call names its approver (blocks 4, 7) ────────────────────────────────────────────────────────

test('riskyCallNamesItsApproverTest — server opens `orders` to Bluefin\'s nodes; stray, a rogue node where Sam signed in, asks to call it: with no approver nothing is called; naming Sam as the approver, it is served', async (t) => {
  const w = await world(t);
  const serverConfig = readFileSync(w.server.path);
  // askAs("server", "mira", "", Change, ATool("orders"), Allow(rule(NodesOf("bluefin"), Call, ATool("orders"), Forever)))
  const allowed = await aven(w.server, 'allow', 'nodes:bluefin call tool:orders');
  assert.equal(allowed.status, 0, allowed.text);
  // join("stray", "eve", "bluefin", true, "idpBluefin"): a rogue node pins what it likes, and Eve has no account at
  // Bluefin's provider, so the pin is the rogue's own file and no sign-in comes with it
  const stray = await started(t, w, { name: 'stray', config: STRAY, chat: 'web' }, async (i) => {
    writeFileSync(join(i.dir, 'orgs.json'), JSON.stringify({ bluefin: { entry: p.bluefin.entry, from: 'file', at: new Date().toISOString(), by: EVE } }));
  });
  // signIn("stray", "sam", "bluefin"): Sam, talked into signing in on a machine that is not his
  const samIn = await login(w, stray, p.bluefin, SAM, ['bluefin'], { running: true });
  assert.deepEqual(samIn.confirmed, [], 'a sign-in to an organisation the node holds shows no entry');
  assert.equal(stray.orgId('bluefin'), w.bluefin);
  await listed(w.bluefin, [w.server, w.laptop, stray], w.since);
  // fakeCall(i, "stray", "bluefin", "s2", "sam", "orders"): the rogue's own ask, sent by its link as it is
  const fakeCall = (approver?: string) =>
    stray.plane.link.send(
      'server',
      { act: 'call', on: formatNodeThing({ kind: 'tool', name: 'orders', node: 'server' }), session: { id: S2, project: 'shop' }, input: { function: 'refund', arguments: { order: MARKER } }, speaker: SAM, ...(approver ? { approver } : {}) },
      { org: 'bluefin', person: SAM },
    );
  // rogueSend({ ...fakeCall(1, "stray", "bluefin", "s2", "sam", "orders"), approver: "" }); deliverSent(1)
  assert.deepEqual(await fakeCall(), { ended: `refused: ${NOT_APPROVED}` });
  // .expect(hist.done.forall(d => d.ask.act != Call))
  const refusedOnServer = { via: 'link', from: 'stray', org: 'bluefin', person: SAM, session: S2, speaker: SAM, act: 'call', on: 'tool:orders', answer: 'refused' };
  assert.deepEqual(lines(w.server, calls), [refusedOnServer]);
  assert.deepEqual(up.calls('orders'), [], "nothing reached the tool's server");
  // rogueSend(fakeCall(2, "stray", "bluefin", "s2", "sam", "orders")); deliverSent(2)
  assert.deepEqual(await fakeCall(SAM), { ok: true, result: { content: [{ type: 'text', text: `refund: ${RESULT_MARKER}` }] } });
  // .expect(hist.done.exists(d => d.ask.act == Call and d.ask.from == "stray" and d.ask.approver == "sam"))
  assert.deepEqual(lines(w.server, calls), [refusedOnServer, { ...refusedOnServer, approver: SAM, answer: 'done', by: 'nodes:bluefin call tool:orders' }]);
  assert.deepEqual(up.calls('orders').map((h) => [h.fn, h.auth]), [['refund', `Bearer ${TOKENS.ORDERS_TOKEN}`]]);
  // the rogue's link sent its asks as they were: nothing of its own seam ran, so it recorded nothing of them
  assert.deepEqual(lines(stray, calls), []);
  // server's configuration is untouched: a call changes none
  assert.deepEqual(readFileSync(w.server.path), serverConfig);
  assert.deepEqual(w.server.history(), []);
  safe(w);
});

/** vm joins Bluefin through the hub's directory (newMachineTest's first step), and the hub lists it with the others. */
async function vmInBluefin(w: World): Promise<void> {
  await login(w, w.vm, p.bluefin, OWEN, ['bluefin'], { running: true, directory: true });
  await listed(w.bluefin, [w.server, w.laptop, w.vm], w.since);
}

test('shared-tools "A risky call from another node" — `orders` is risky on server and Owen\'s session of `clientsite` on vm calls it: the call waits in the session\'s conversation, shown with its function and its arguments, for somebody who may approve for it, and only then goes to server', async (t) => {
  const w = await world(t);
  // Mira, on server's command line, lets Bluefin's staff call `orders`: server opens it to them
  const allowed = await aven(w.server, 'allow', 'bluefin:group:staff call tool:orders');
  assert.equal(allowed.status, 0, allowed.text);
  await vmInBluefin(w);
  const plugged = await change(w.vm, 'plug tool:server/orders into project:clientsite');
  assert.equal(plugged.status, 0, plugged.text);
  const sentBefore = w.wires.length;
  const calling = sessionCalls(w.vm, S4, 'server/orders', 'refund', { order: MARKER }, LOCAL_USER);
  // the call waits in the session's conversation, shown with its function and its arguments as they will be sent
  const approval = await approvalWaiting(w.vm);
  const shown = approval.questions[0]!.question;
  assert.ok(shown.includes('`server/orders`') && shown.includes('refund') && shown.includes(MARKER), shown);
  // ...and nothing has gone to server
  assert.equal(w.wires.length, sentBefore, 'no envelope left vm while the call waits');
  assert.deepEqual(lines(w.server, calls), []);
  assert.deepEqual(up.calls('orders'), []);
  // Owen, the session's owner, approves it in the conversation: only then is it sent, and server serves it
  assert.deepEqual(w.vm.engine.questions.answerApproval!(approval.qid, LOCAL_PERSON, 0), { ok: true });
  assert.deepEqual(await calling, { text: `refund: ${RESULT_MARKER}`, isError: false });
  assert.deepEqual(lines(w.server, calls), [
    { via: 'link', from: 'vm', org: 'bluefin', person: OWEN, session: S4, speaker: LOCAL_PERSON, approver: LOCAL_PERSON, act: 'call', on: 'tool:orders', answer: 'done', by: 'bluefin:group:staff call tool:orders' },
  ]);
  assert.deepEqual(lines(w.vm, calls), [
    { via: 'session', from: 'vm', person: LOCAL_PERSON, session: S4, speaker: LOCAL_PERSON, approver: LOCAL_PERSON, act: 'call', on: 'tool:server/orders', answer: 'done', by: 'node:server' },
  ]);
  assert.deepEqual(up.calls('orders').map((h) => [h.fn, h.args, h.auth]), [['refund', { order: MARKER }, `Bearer ${TOKENS.ORDERS_TOKEN}`]]);
  safe(w);
});

test('shared-tools "From another node" — server holds `bluefin:group:staff call tool:memory-shop`, `clientsite` on vm plugs in `server/memory-shop`, and Owen\'s session of `clientsite` lists shop\'s records: server answers from its own copy, and vm holds nothing of shop\'s memory but the result its session was given', async (t) => {
  const w = await world(t);
  // shop's memory on server: the index the company brain wrote when shop's last turn ended. The memory tool reads it
  // from the process's installation directory (brain/store.ts `brainProjectDir`, no node's own), server's for this story.
  const prev = process.env.AVEN_DIR;
  process.env.AVEN_DIR = w.server.dir;
  t.after(() => void (prev === undefined ? delete process.env.AVEN_DIR : (process.env.AVEN_DIR = prev)));
  const refunds = { name: 'refund-window.md', title: 'Refund window', kind: 'investigation', status: 'answered', ticket: 'CAL-7', hash: 'a'.repeat(64), firstSeen: '2026-12-01T09:00:00.000Z', lastChange: '2026-12-01T09:00:00.000Z' };
  mkdirSync(join(w.server.dir, 'brain', 'shop'), { recursive: true });
  writeFileSync(join(w.server.dir, 'brain', 'shop', 'index.json'), JSON.stringify({ builtAt: '2026-12-01T09:00:00.000Z', records: [refunds], linked: ['refund-window.md'] }));
  const allowed = await aven(w.server, 'allow', 'bluefin:group:staff call tool:memory-shop');
  assert.equal(allowed.status, 0, allowed.text);
  await vmInBluefin(w);
  const plugged = await change(w.vm, 'plug tool:server/memory-shop into project:clientsite');
  assert.equal(plugged.status, 0, plugged.text);
  assert.deepEqual(w.vm.tools('clientsite'), ['server/memory-shop']);
  const read = await sessionCalls(w.vm, S4, 'server/memory-shop', 'records', {}, LOCAL_USER);
  assert.equal(read.isError, false, read.text);
  assert.deepEqual(JSON.parse(read.text), [{ name: 'refund-window.md', kind: 'investigation', status: 'answered', ticket: 'CAL-7', lastChange: '2026-12-01T09:00:00.000Z' }]);
  assert.deepEqual(lines(w.server, calls), [
    { via: 'link', from: 'vm', org: 'bluefin', person: OWEN, session: S4, speaker: LOCAL_PERSON, act: 'call', on: 'tool:memory-shop', answer: 'done', by: 'bluefin:group:staff call tool:memory-shop' },
  ]);
  assert.deepEqual(lines(w.vm, calls), [
    { via: 'session', from: 'vm', person: LOCAL_PERSON, session: S4, speaker: LOCAL_PERSON, act: 'call', on: 'tool:server/memory-shop', answer: 'done', by: 'node:server' },
  ]);
  // vm holds nothing of shop's memory: no copy, and no file of it names the record or its ticket
  assert.equal(existsSync(join(w.vm.dir, 'brain')), false);
  const vmFiles = everythingIn(w.vm.dir);
  for (const x of ['refund-window.md', 'CAL-7']) assert.ok(!vmFiles.includes(x), `a file of vm holds ${x}`);
  safe(w);
});

// ── an operator of another node (blocks 4, 6, 7) ─────────────────────────────────────────────────────────

/** Mira, on server's command line, asks laptop to show a thing: no door asks another node for its picture yet, so the ask goes out on server's link as such a door would send it. */
const seeFromServer = (w: World, on: Parameters<typeof formatNodeThing>[0]) => w.server.plane.link.send('laptop', { act: 'see', on: formatNodeThing(on) }, { org: 'bluefin', person: CLI_PERSON });

test(
  'remoteOperatorTest — Mira on server sees nothing of laptop as a node, and laptop\'s Bluefin context with `caldora` only; she may change `caldora` once Owen lets Bluefin\'s operators change that context, and never `harborsite`',
  { todo: 'no node acts on a `see` ask from another node yet (node-login 7.1, 7.2): laptop answers Mira\'s `see context` with `refused: not allowed` (its record: "nothing on laptop acts on `see context` from another node"), so she is shown nothing' },
  async (t) => {
    const w = await world(t);
    // askAs("server", "mira", "bluefin", See, ANode("laptop"), NoEdit); deliverSent(0)
    const node = await seeFromServer(w, { kind: 'node', name: 'laptop', node: 'laptop' });
    // .expect(hist.done.size() == 0)
    assert.ok(!('ok' in node), JSON.stringify(node));
    assert.deepEqual(lines(w.laptop, (l) => l.answer === 'done'), []);
    // askAs("server", "mira", "bluefin", See, AContext(("laptop", "bluefin")), NoEdit); deliverSent(1)
    const context = await seeFromServer(w, { kind: 'context', name: 'bluefin', node: 'laptop' });
    // .expect(hist.done.exists(d => d.ask.to == "laptop" and d.ask.person == "mira" and d.shown == Set("caldora")))
    assert.ok('ok' in context, JSON.stringify(context));
    assert.match(JSON.stringify(context.result), /caldora/);
    assert.doesNotMatch(JSON.stringify(context.result), /harborsite/);
    assert.deepEqual(lines(w.laptop, (l) => l.act === 'see' && l.answer === 'done').map((l) => [l.person, l.on]), [[MIRA, 'context:bluefin']]);
    await remoteOperatorChanges(w);
  },
);

/** The change steps of remoteOperatorTest, from its third step: Mira on server's command line, laptop deciding. */
async function remoteOperatorChanges(w: World): Promise<void> {
  const caldoraBefore = w.laptop.tools('caldora');
  // askAs("server", "mira", "bluefin", Change, AProject("caldora"), RemoveTool("notes")); deliverSent(2)
  const first = await change(w.server, 'unplug tool:notes from project:laptop/caldora');
  assert.equal(first.status, 1, first.text);
  assert.match(first.text, /not allowed on `laptop`/);
  // .expect(plugged("caldora").contains("notes"))
  assert.deepEqual(w.laptop.tools('caldora'), caldoraBefore);
  assert.deepEqual(w.laptop.history(), []);
  // askAs("laptop", "owen", "", Change, AContext(("laptop", "bluefin")), Allow(rule(bluefinOps, Change, AContext(("laptop", "bluefin")), Forever)))
  const allowed = await aven(w.laptop, 'allow', 'bluefin:group:operators change context:bluefin');
  assert.equal(allowed.status, 0, allowed.text);
  // askAs("server", "mira", "bluefin", Change, AProject("caldora"), RemoveTool("notes")); deliverSent(4)
  const second = await change(w.server, 'unplug tool:notes from project:laptop/caldora');
  assert.equal(second.status, 0, second.text);
  assert.match(second.text, /^Done: took `notes` out of `caldora`/);
  // .expect(not(plugged("caldora").contains("notes")))
  assert.deepEqual(w.laptop.tools('caldora'), ['server/monitoring']);
  assert.deepEqual((JSON.parse(readFileSync(w.laptop.path, 'utf8')) as ConfigJson).projects.find((x) => x.slug === 'caldora')?.tools, ['server/monitoring']);
  assert.deepEqual(w.laptop.history().map((h) => [h.on, h.edit, h.before, h.after]), [['project:caldora', { unplug: 'notes' }, ['notes', 'server/monitoring'], ['server/monitoring']]]);
  // askAs("server", "mira", "bluefin", Change, AProject("harborsite"), AddTool("notes")); deliverSent(5)
  const third = await change(w.server, 'plug tool:notes into project:laptop/harborsite');
  assert.equal(third.status, 1, third.text);
  assert.match(third.text, /not allowed on `laptop`/);
  // .expect(plugged("harborsite") == Set())
  assert.deepEqual(w.laptop.tools('harborsite') ?? [], []);
  assert.equal(w.laptop.history().length, 1, 'one change on laptop, one history line');
  // the record: laptop decided each ask in Mira's name, from server; server kept one line for each ask it sent
  const onLaptop = (on: string, answer: string, by?: string) => ({ via: 'link', from: 'server', org: 'bluefin', person: MIRA, act: 'change', on, answer, ...(by ? { by } : {}) });
  assert.deepEqual(lines(w.laptop, (l) => l.via === 'link' && l.act === 'change').map(({ speaker: _, ...l }) => l), [
    onLaptop('project:caldora', 'refused'),
    onLaptop('project:caldora', 'done', 'bluefin:group:operators change context:bluefin'),
    onLaptop('project:harborsite', 'refused'),
  ]);
  assert.deepEqual(lines(w.server, (l) => l.via === 'cli' && l.on.startsWith('project:laptop/')).map((l) => [l.on, l.answer]), [
    ['project:laptop/caldora', 'refused'],
    ['project:laptop/caldora', 'done'],
    ['project:laptop/harborsite', 'refused'],
  ]);
  // .expect(safe)
  safe(w);
}

test('remoteOperatorTest, its changes (the `see` steps wait for node-login 7.2) — Mira on server may change `caldora` on laptop once Owen lets Bluefin\'s operators change that context, and never `harborsite`', async (t) => {
  await remoteOperatorChanges(await world(t));
});

// ── leaving an organisation (blocks 2, 3) ────────────────────────────────────────────────────────────────

test('leaveTakesItsRulesTest — laptop leaves Harbor: its rules about Harbor and its sign-ins there go; rejoined through a directory that names Eve\'s provider, a change of `harborsite` asked from Eve\'s node is refused', async (t) => {
  const w = await world(t);
  const harborRule = 'harbor:group:operators change context:harbor';
  // askAs("laptop", "owen", "", Change, AContext(("laptop", "harbor")), Allow(harborOpsChange))
  const allowed = await aven(w.laptop, 'allow', harborRule);
  assert.equal(allowed.status, 0, allowed.text);
  assert.ok(w.laptop.plane.authority.table(Date.now()).some((r) => r.may === 'change' && orgsNamed(r).includes('harbor')));
  // leave("laptop", "owen", "harbor")
  await logout(w, w.laptop, 'harbor');
  // .expect(not(hasCtx("laptop", "harbor")) and not(cfg.rules.exists(r => namesOrg(r.who) == "harbor")))
  assert.deepEqual(w.laptop.plane.contexts().map((c) => c.name), ['bluefin']);
  assert.deepEqual(w.laptop.plane.authority.table(Date.now()).filter((r) => orgsNamed(r).includes('harbor')), []);
  // .expect(live.signIns.forall(x => not(x.node == "laptop" and x.provider == "idpHarbor")))
  assert.equal(existsSync(signinsDir(w.laptop.dir, 'harbor')), false);
  // hubRedirect("harbor", "idpEve")
  p.directory.set('harbor', p.eve);
  try {
    // join("laptop", "owen", "harbor", false, "idpHarbor"): through the directory, which names Eve's provider now;
    // the entry is shown afresh, as at the first join
    const rejoined = await login(w, w.laptop, p.eve, OWEN_HARBOR, ['harbor'], { running: true, directory: true });
    assert.deepEqual(rejoined.confirmed, ['Join harbor with this entry?']);
    // .expect(pinOf("laptop", "harbor") == "idpEve")
    assert.equal(w.laptop.plane.contexts().find((c) => c.name === 'harbor')?.entry.issuer, p.eve.issuer);
    // the new stay starts without the rule of the old one: the journal keeps the allow and its take-back
    assert.equal(w.laptop.plane.authority.table(Date.now()).some((r) => r.may === 'change' && orgsNamed(r).includes('harbor')), false);
    assert.deepEqual(w.laptop.plane.journal.read().filter((l) => JSON.stringify(l.rule).includes('"harbor"')).map((l) => l.op), ['allow', 'revoke']);
    // join("stray", "eve", "harbor", true, "idpEve")
    const stray = await started(t, w, { name: 'stray', config: STRAY, chat: 'web' });
    await login(w, stray, p.eve, EVE, ['harbor', '--entry', entryFile(stray, p.eve).file], { running: true });
    const harbor = w.laptop.orgId('harbor');
    assert.equal(stray.orgId('harbor'), harbor, 'the same entry, the same organisation: stray is a member node of laptop\'s Harbor now');
    await listed(harbor, [w.laptop, stray], w.since);
    // rogueSend(mkAsk(1, "stray", "harbor", "eve", "", Change, AProject("harborsite"), AddTool("notes"), "eve", "")); deliverSent(1)
    const before = readFileSync(w.laptop.path);
    const asked = await change(stray, 'plug tool:notes into project:laptop/harborsite');
    assert.equal(asked.status, 1, asked.text);
    assert.match(asked.text, /not allowed on `laptop`/);
    // .expect(plugged("harborsite") == Set())
    assert.deepEqual(w.laptop.tools('harborsite') ?? [], []);
    assert.deepEqual(readFileSync(w.laptop.path), before);
    assert.deepEqual(w.laptop.history(), []);
    assert.deepEqual(lines(w.laptop, (l) => l.via === 'link' && l.act === 'change').map(({ speaker: _, ...l }) => l), [
      { via: 'link', from: 'stray', org: 'harbor', person: EVE, act: 'change', on: 'project:harborsite', answer: 'refused' },
    ]);
    assert.deepEqual(lines(stray, (l) => l.via === 'cli').map((l) => [l.on, l.answer]), [['project:laptop/harborsite', 'refused']]);
  } finally {
    p.directory.set('harbor', p.harbor);
  }
  // .expect(safe)
  safe(w);
});

test('node-login "Leaving" — Owen runs `aven logout bluefin` on vm: vm holds Bluefin no more, its rules that name Bluefin count no more, and its session\'s next call of `server/monitoring` is refused on vm and sent nowhere', async (t) => {
  const w = await world(t);
  await vmInBluefin(w);
  const plugged = await change(w.vm, 'plug tool:server/monitoring into project:clientsite');
  assert.equal(plugged.status, 0, plugged.text);
  const allowed = await aven(w.vm, 'allow', 'bluefin:group:operators change context:bluefin');
  assert.equal(allowed.status, 0, allowed.text);
  const call = () => sessionCalls(w.vm, S4, 'server/monitoring', 'error_rate', { filter: MARKER }, LOCAL_USER);
  assert.deepEqual(await call(), { text: `error_rate: ${RESULT_MARKER}`, isError: false });
  // leave("vm", "owen", "bluefin"), at vm's command line
  await logout(w, w.vm, 'bluefin');
  assert.deepEqual(w.vm.plane.contexts(), []);
  assert.deepEqual(w.vm.plane.authority.table(Date.now()).filter((r) => orgsNamed(r).includes('bluefin')), []);
  assert.equal(existsSync(signinsDir(w.vm.dir, 'bluefin')), false);
  // the project stays as it is, and its session's next call of server's tool leaves vm no more
  assert.deepEqual(w.vm.tools('clientsite'), ['server/monitoring']);
  const sent = w.wires.filter((x) => x.from === 'vm').length;
  // shared-tools: a failed call is a tool error naming one reason, here that vm is no member of Bluefin any more
  assert.deepEqual(await call(), { text: 'not a member', isError: true });
  assert.equal(w.wires.filter((x) => x.from === 'vm').length, sent, 'nothing left vm after the leave');
  assert.equal(up.calls('monitoring').length, 1);
  assert.deepEqual(lines(w.server, calls).map((l) => [l.from, l.answer]), [['vm', 'done']]);
  assert.deepEqual(w.vm.records().filter(calls).map((l) => [l.via, l.person, l.on, l.answer, l.by ?? l.why]), [
    ['session', LOCAL_PERSON, 'tool:server/monitoring', 'done', 'node:server'],
    ['session', LOCAL_PERSON, 'tool:server/monitoring', 'refused', 'not a member'],
  ]);
  // Not here: the hub's list no longer naming vm (the hub's list is fed by hand), and server refusing vm's asks once
  // the proof it last verified for vm has ended (a proof's lifetime is the provider's, in real time).
  safe(w);
});

test('config-writes "After a leave" — Harbor\'s operators changed `harborsite` from vm; laptop left Harbor and joined it again; a plug of `notes` into `harborsite` asked from vm is refused, and the earlier change is still in force and on the record', async (t) => {
  const w = await world(t);
  // Owen lets Harbor's operators change laptop's Harbor context; vm joins Harbor, where Owen is one of its operators
  const allowed = await aven(w.laptop, 'allow', 'harbor:group:operators change context:harbor');
  assert.equal(allowed.status, 0, allowed.text);
  await login(w, w.vm, p.harbor, OWEN_HARBOR, ['harbor', '--entry', entryFile(w.vm, p.harbor).file], { running: true });
  const harbor = w.laptop.orgId('harbor');
  assert.equal(w.vm.orgId('harbor'), harbor);
  await listed(harbor, [w.laptop, w.vm], w.since);
  // Harbor's operators change `harborsite` from afar
  const earlier = await change(w.vm, 'plug tool:notes into project:laptop/harborsite');
  assert.equal(earlier.status, 0, earlier.text);
  assert.deepEqual(w.laptop.tools('harborsite'), ['notes']);
  const history = w.laptop.history();
  assert.deepEqual(history.map((h) => [h.on, h.edit]), [['project:harborsite', { plug: 'notes' }]]);
  const fromVm = (l: RecordLine): boolean => l.via === 'link' && l.from === 'vm' && l.act === 'change';
  const done = { via: 'link', from: 'vm', org: 'harbor', person: OWEN_HARBOR, act: 'change', on: 'project:harborsite', answer: 'done', by: 'harbor:group:operators change context:harbor' };
  assert.deepEqual(lines(w.laptop, fromVm).map(({ speaker: _, ...l }) => l), [done]);
  // laptop leaves Harbor and joins it again, from Harbor's own entry
  await logout(w, w.laptop, 'harbor');
  await login(w, w.laptop, p.harbor, OWEN_HARBOR, ['harbor', '--entry', entryFile(w.laptop, p.harbor).file], { running: true });
  assert.equal(w.laptop.orgId('harbor'), harbor);
  await listed(harbor, [w.laptop, w.vm], w.since);
  // the ask is refused by the rules, which no longer let Harbor's operators change the context: no sentence of a misfit
  const before = readFileSync(w.laptop.path);
  const asked = await change(w.vm, 'plug tool:notes into project:laptop/harborsite');
  assert.equal(asked.status, 1, asked.text);
  assert.match(asked.text, /not allowed on `laptop`/);
  assert.doesNotMatch(asked.text, /already/);
  // the earlier change is still in force and on the record
  assert.deepEqual(readFileSync(w.laptop.path), before);
  assert.deepEqual(w.laptop.tools('harborsite'), ['notes']);
  assert.deepEqual(w.laptop.history(), history);
  const { by: _rule, ...asker } = done;
  assert.deepEqual(lines(w.laptop, fromVm).map(({ speaker: _, ...l }) => l), [done, { ...asker, answer: 'refused' }]);
  safe(w);
});

// ── a project added from afar, in one change (chat-write-path D17, D19) ──────────────────────────────────

const ADD_CALDORA = 'add project:server/caldora in context:bluefin repo:Bluefin/caldora plug tool:monitoring';

test('From laptop, Owen adds `caldora` on server with its repository and server\'s `monitoring` plugged in, in one change, once a rule of server lets him change its node; undo takes it back', async (t) => {
  const w = await world(t);
  const ADD = ADD_CALDORA;
  const before = readFileSync(w.server.path);
  // no rule of server lets Owen change its node yet: server decides, and refuses
  const refused = await change(w.laptop, ADD);
  assert.equal(refused.status, 1, refused.text);
  assert.match(refused.text, /not allowed on `server`/);
  assert.deepEqual(readFileSync(w.server.path), before);
  assert.deepEqual(w.server.history(), []);
  // Mira, on server's command line, lets him change server
  const allowed = await aven(w.server, 'allow', `bluefin:${OWEN} change node`);
  assert.equal(allowed.status, 0, allowed.text);
  // the same change again: one ask, the project and its plug together
  const added = await change(w.laptop, ADD);
  assert.equal(added.status, 0, added.text);
  assert.match(added.text, /^Done: added `caldora` to `server`\./);
  // config-writes: the answer says where the project is reached (server's chat is Slack), and that nothing was built
  assert.match(added.text, /in the Slack channel `#aven-caldora`/);
  assert.match(added.text, /Nothing was built for it/);
  assert.equal(w.server.store.projectSlugs().includes('caldora'), false, 'no sandbox, no clone: nothing of caldora in server\'s state');
  const caldora = { slug: 'caldora', organisation: 'bluefin', repos: ['Bluefin/caldora'], tools: ['monitoring'] };
  assert.deepEqual((JSON.parse(readFileSync(w.server.path, 'utf8')) as ConfigJson).projects.find((x) => x.slug === 'caldora'), caldora);
  assert.deepEqual(w.server.tools('caldora'), ['monitoring'], 'in force on server at once');
  const [h, ...more] = w.server.history();
  assert.deepEqual(more, []);
  assert.deepEqual([h!.on, h!.project, h!.edit, h!.before, h!.after], ['node', 'caldora', { add: { slug: 'caldora', organisation: 'bluefin', repos: ['Bluefin/caldora'], plug: ['monitoring'] } }, null, caldora]);
  // undo, from laptop: server takes it back by its own history
  const undone = await change(w.laptop, 'undo project:server/caldora');
  assert.equal(undone.status, 0, undone.text);
  assert.match(undone.text, /took `caldora` out of `server`/);
  assert.equal(w.server.reg.current.projects.some((x) => x.slug === 'caldora'), false);
  assert.deepEqual((JSON.parse(readFileSync(w.server.path, 'utf8')) as ConfigJson).projects, (JSON.parse(before.toString('utf8')) as ConfigJson).projects);
  assert.deepEqual(w.server.history().map((l) => [l.on, l.project, 'add' in l.edit ? 'add' : 'undo']), [['node', 'caldora', 'add'], ['node', 'caldora', 'undo']]);
  // the record: server decided each ask in Owen's name, from laptop, in Bluefin, one line under each history line's
  // ask id; laptop kept one line for each ask it sent. The add is a change of server's node on both; where the undo
  // of the add is recorded is the todo test below.
  const fromLaptop = w.server.records().filter((l) => l.via === 'link' && l.from === 'laptop' && l.act === 'change');
  const onServer = { via: 'link', from: 'laptop', org: 'bluefin', person: OWEN, act: 'change' };
  const ruled = `bluefin:${OWEN} change node`;
  assert.deepEqual(fromLaptop.map(seen).map(({ speaker: _, ...l }) => l), [
    { ...onServer, on: 'node', answer: 'refused' },
    { ...onServer, on: 'node', answer: 'done', by: ruled },
    { ...onServer, on: fromLaptop[2]!.on, answer: 'done', by: ruled },
  ]);
  assert.deepEqual(fromLaptop.slice(1).map((l) => l.ask), w.server.history().map((l) => l.ask));
  const onLaptop = { via: 'cli', from: 'laptop', org: 'bluefin', person: CLI_PERSON, act: 'change', on: 'node:server' };
  const sent = lines(w.laptop, (l) => l.via === 'cli' && l.act === 'change');
  assert.deepEqual(sent.slice(0, 2), [
    { ...onLaptop, answer: 'refused' },
    { ...onLaptop, answer: 'done', by: 'node:server' },
  ]);
  assert.deepEqual([sent.length, sent[2]?.answer, sent[2]?.by], [3, 'done', 'node:server']);
  safe(w);
});

test(
  'From laptop, Owen adds `caldora` on server and undoes it: the undo of an add is a change of server\'s node, on both records (config-writes: "`add`, and the `undo` of one, SHALL be a `change` ask on `node`")',
  { todo: 'the undo of an add from afar is recorded on `project:caldora` on server (and `project:server/caldora`, with no `org`, on laptop) while its history line is on `node`: remotechange.ts:41-45, nodelink.ts records the thing it checked' },
  async (t) => {
    const w = await world(t);
    assert.equal((await aven(w.server, 'allow', `bluefin:${OWEN} change node`)).status, 0);
    assert.equal((await change(w.laptop, ADD_CALDORA)).status, 0);
    const undone = await change(w.laptop, 'undo project:server/caldora');
    assert.equal(undone.status, 0, undone.text);
    assert.deepEqual(w.server.history().map((l) => l.on), ['node', 'node']);
    const undoOnServer = w.server.records().filter((l) => l.via === 'link' && l.from === 'laptop' && l.act === 'change').at(-1)!;
    assert.deepEqual(seen(undoOnServer), { via: 'link', from: 'laptop', org: 'bluefin', person: OWEN, ...(undoOnServer.speaker ? { speaker: undoOnServer.speaker } : {}), act: 'change', on: 'node', answer: 'done', by: `bluefin:${OWEN} change node` });
    assert.deepEqual(lines(w.laptop, (l) => l.via === 'cli' && l.act === 'change').at(-1), { via: 'cli', from: 'laptop', org: 'bluefin', person: CLI_PERSON, act: 'change', on: 'node:server', answer: 'done', by: 'node:server' });
  },
);

test('config-writes "A project added from afar" — Owen wrote on vm `bluefin:owen@bluefin.example change node`, and from laptop adds `ops` to vm with server\'s `monitoring` plugged in: vm decides with its own rules, asks server whether it opens `monitoring` to Bluefin, and holds one change on `node` from laptop in Owen\'s name (laptop\'s command line stands for Apply, which is the chat\'s)', async (t) => {
  const w = await world(t);
  await vmInBluefin(w);
  const allowed = await aven(w.vm, 'allow', `bluefin:${OWEN} change node`);
  assert.equal(allowed.status, 0, allowed.text);
  assert.equal(w.vm.catalogue.kept('server', 'bluefin'), undefined, 'vm asked server nothing yet');
  const serverDecided = lines(w.server);
  const added = await change(w.laptop, 'add project:vm/ops in context:bluefin repo:Bluefin/ops plug tool:server/monitoring');
  assert.equal(added.status, 0, added.text);
  assert.match(added.text, /^Done: added `ops` to `vm`\./);
  assert.match(added.text, /in the web room `#ops`/);
  assert.match(added.text, /Nothing was built for it/);
  assert.equal(w.vm.store.projectSlugs().includes('ops'), false, 'no sandbox, no clone: nothing of ops in vm\'s state');
  // vm asked server what it opens, and kept the answer; the question left no line on server
  assert.ok(w.vm.catalogue.kept('server', 'bluefin')?.tools.map((x) => x.name).includes('monitoring'));
  assert.deepEqual(lines(w.server), serverDecided);
  // vm's files: the project, every other field at its default, and one history line on `node`
  const ops = { slug: 'ops', organisation: 'bluefin', repos: ['Bluefin/ops'], tools: ['server/monitoring'] };
  assert.deepEqual((JSON.parse(readFileSync(w.vm.path, 'utf8')) as ConfigJson).projects.find((x) => x.slug === 'ops'), ops);
  assert.deepEqual(w.vm.tools('ops'), ['server/monitoring']);
  const [h, ...more] = w.vm.history();
  assert.deepEqual(more, []);
  assert.deepEqual([h!.on, h!.project, h!.edit, h!.before, h!.after], ['node', 'ops', { add: { slug: 'ops', organisation: 'bluefin', repos: ['Bluefin/ops'], plug: ['server/monitoring'] } }, null, ops]);
  // vm's record: one change on `node`, Owen the person, laptop the node it came from, under the history line's ask
  const fromLaptop = w.vm.records().filter((l) => l.via === 'link' && l.act === 'change');
  assert.deepEqual(fromLaptop.map(seen).map(({ speaker: _, ...l }) => l), [{ via: 'link', from: 'laptop', org: 'bluefin', person: OWEN, act: 'change', on: 'node', answer: 'done', by: `bluefin:${OWEN} change node` }]);
  assert.equal(fromLaptop[0]!.ask, h!.ask);
  assert.deepEqual(lines(w.laptop, (l) => l.via === 'cli' && l.act === 'change'), [{ via: 'cli', from: 'laptop', org: 'bluefin', person: CLI_PERSON, act: 'change', on: 'node:vm', answer: 'done', by: 'node:vm' }]);
  safe(w);
});
