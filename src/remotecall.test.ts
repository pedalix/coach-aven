// A call of another node's tool (OpenSpec `shared-tools`, tasks 4.1 to 4.4): src/remotecall.ts over real nodes in one
// process. Each node is a scratch installation directory with its state.json, journal of rules and record; its
// authority (RULES=1); its running link (`createNodeLink`) on the local transport, with real key files and real proofs
// from the in-memory providers of src/fixtures/messaging/nodes.ts, verified by `proven`; and both halves of this piece
// (`createRemoteCalls`), the holder's registered on the link as what acts on a `call tool` ask. The one fake is each
// holder's tool servers: an MCP server behind an injected `fetch`, which counts what reaches it.
//
// A session's call goes the way a turn sends it: the project's route as hostrouter.ts builds it (`relayServer` over
// toolserve.ts), behind the turn's seam as turn.ts' `checkCall` makes it for another node's tool (`sessionAsk`, then
// the checked ask handed down as `sent`; a refusal in `refusalText`'s words). A risky call's approval is given as the
// seam would after its wait: the approver named.
//
// The cast is the model's (openspec/model/aven.qnt): `server` (Mira its operator, Sam one of its people; Bluefin's
// `shop`, which plugs `laptop/notes`, and its routine `r1`; its own `monitoring` and risky `orders`), `laptop`
// (Owen's; Bluefin's `caldora`, which plugs `server/monitoring`; its own `notes`), `vm` (Owen's; Bluefin's
// `clientsite`, which plugs `server/monitoring`, `server/orders` and `server/memory-shop`) and `stray` (Eve's). Owen
// and Mira are signed in on their nodes from the chat: a chat person's sign-in proves their e-mail, as `proofFor` reads
// it. Stories of openspec/model/stories.qnt are tests of the same name; scenarios in quotes are the spec's.
import { after, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority, type Authority } from './authority.js';
import { NOT_REACHABLE, checkedRoute, relayServer, type CallContext, type CallVerdict, type HostServerRoute, type JsonRpc, type SentCall } from './hosttools.js';
import { toolError, type ToolResult } from './mcpprobe.js';
import { DO_MS, MAX_CONTENT } from './messaging/link.js';
import { LocalTransport, type LocalNodes } from './messaging/local.js';
import { createNodeLink, type NodeLink, type ProofOf, type Sent } from './messaging/nodelink.js';
import { isMember } from './messaging/nodes.js';
import { parseSealed, type ListedNode, type Sealed, type WireAsk, type WireEnvelope } from './messaging/protocol.js';
import { open } from './messaging/seal.js';
import { memoryStore } from './messaging/transport.js';
import { createNodeToolTokens, type NodeToolDeps } from './nodetools.js';
import type { Context } from './org/orgs.js';
import { organisationsOf } from './plane.js';
import type { ProjectConfig, ProjectsRegistry } from './projects.js';
import type { RecordLine } from './record.js';
import {
  CANNOT_BE_CALLED, NO_ANSWER, NOT_A_MEMBER, NOT_ALLOWED, NOT_APPROVED, OUTCOME_UNKNOWN, TOO_LARGE, createRemoteCalls, notSignedIn, reasonOf, signInEnded,
  type CarriedCall, type RemoteCalls, type RemoteCallsDeps,
} from './remotecall.js';
import { CLI_PERSON, rulesAtBoot, type NodeSettings } from './ruletable.js';
import { parseRule, type Ask } from './rules.js';
import { Store } from './state.js';
import { createToolServer, entryOf } from './toolserve.js';
import { refusalText } from './turn.js';
import { H, MIN, T0, orgFor, join as joinOrg, listing, machine, providers, sealDo, signIn, type Machine } from './fixtures/messaging/nodes.js';
import type { Held } from './messaging/link.js';
import { contextsOf, machineKeys, takeEntryOf } from './fixtures/messaging/nodelinks.js';

let t = T0 + 5 * MIN;
const OWEN = 'owen@bluefin.example';
const MIRA = 'mira@bluefin.example';
const SAM = 'sam@bluefin.example';
const OWEN_HARBOR = 'owen@harbor.example';
/** Owen, Mira and Sam in their nodes' chats. */
const OWEN_CHAT = 'slack:U0OWEN';
const MIRA_CHAT = 'slack:U0MIRA';
const SAM_CHAT = 'slack:U0SAM';
const STAFF = ['staff'];
const OPERATORS = ['staff', 'operators'];
/** Sessions: two of clientsite on vm (Owen's; the first the model's s4), one of caldora on laptop (Owen's, s1), one of shop on server (Sam's, s2), and shop's routine r1 on server. */
const S4 = 'thread:1733832000.1234';
const S4_OTHER = 'thread:1733832000.5678';
const S1 = 'thread:1733832000.0001';
const S2 = 'thread:1733832000.0002';
const R1 = 'cron:r1:shop';
/** The tools' credentials, on their holders' machines only. */
const TOKENS = { MONITORING_TOKEN: 'tok-monitoring-1f9e', ORDERS_TOKEN: 'tok-orders-77c1', NOTES_TOKEN: 'tok-notes-3a0b' };
const MARKER = 'MARKER-5d1e-what-a-call-carries';

const SERVER: ProjectsRegistry = {
  projects: [{ slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], tools: ['laptop/notes'] }],
  tools: [
    { name: 'monitoring', url: 'https://monitoring.bluefin.example/mcp', headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' }, risky: false },
    { name: 'orders', url: 'https://orders.bluefin.example/mcp', headers: { Authorization: 'Bearer ${ORDERS_TOKEN}' }, risky: true },
  ],
};
const LAPTOP: ProjectsRegistry = {
  projects: [{ slug: 'caldora', organisation: 'bluefin', repos: ['Bluefin/caldora'], tools: ['server/monitoring'] }],
  tools: [{ name: 'notes', url: 'https://notes.bluefin.example/mcp', headers: { Authorization: 'Bearer ${NOTES_TOKEN}' }, risky: false }],
};
const VM: ProjectsRegistry = {
  projects: [{ slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'], tools: ['server/monitoring', 'server/orders', 'server/memory-shop'] }],
};
const STRAY: ProjectsRegistry = { projects: [{ slug: 'eve-site', organisation: 'harbor', repos: ['Eve-example/site'] }] };

const dirs: string[] = [];
const scratch = mkdtempSync(join(tmpdir(), 'aven-remotecall-'));
dirs.push(scratch);
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// ── a holder's tool servers: one fake MCP server per address, behind `fetch` ──────────────────────────────

interface Upstream {
  /** Each `tools/call` that reached one of the node's tool servers, with the credential it carried. */
  calls: { url: string; fn: string; args: unknown; auth?: string }[];
  /** How a server answers a call: an HTTP status, or a result. */
  answer: (fn: string, args: unknown) => { status: number } | { result: unknown };
  fetch: typeof fetch;
}

function upstream(): Upstream {
  const u: Upstream = {
    calls: [],
    answer: (fn) => ({ result: { content: [{ type: 'text', text: `${fn}: 3 errors last night` }] } }),
    fetch: async (input, init) => {
      const m = JSON.parse(String(init?.body)) as JsonRpc;
      const reply = (x: Record<string, unknown>) => new Response(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...x }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (m.id === undefined) return new Response(null, { status: 202 });
      if (m.method === 'initialize') return reply({ result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
      const fn = String(m.params?.name);
      u.calls.push({ url: String(input), fn, args: m.params?.arguments, auth: (init?.headers as Record<string, string>).Authorization });
      const a = u.answer(fn, m.params?.arguments);
      return 'status' in a ? new Response('upstream says no', { status: a.status }) : reply({ result: a.result });
    },
  };
  return u;
}

// ── a node ───────────────────────────────────────────────────────────────────────────────────────────────

interface Node {
  name: string;
  m: Machine;
  dir: string;
  state: Store;
  reg: { current: ProjectsRegistry };
  authority: Authority;
  link: NodeLink;
  lt: LocalTransport;
  /** Every envelope this node sent. */
  wires: WireEnvelope[];
  /** While set, what this node sends is kept here instead of going out (an answer late on its way). */
  held?: WireEnvelope[];
  upstream: Upstream;
  /** The kept answers' risky marks, `<holder>/<tool>`: what the catalogue's piece keeps. */
  kept: Set<string>;
  /** Each `reask` this node's calls made: `<holder> <org>`. */
  reasked: string[];
  /** A chat person → the e-mail their sign-in on this node proves. */
  chats: Record<string, string>;
  deps: RemoteCallsDeps;
  calls: RemoteCalls;
  records(): RecordLine[];
}

/** `proofFor` over the node's sign-ins: the person's own where they are signed in here (a chat person's own sign-in proves their e-mail), else none. */
const proofOfPeople =
  (m: Machine, chats: Record<string, string>): ProofOf =>
  (ctx, person, at) => {
    const email = person === undefined ? undefined : (chats[person] ?? person);
    const own = email === undefined ? undefined : m.signIns.find((s) => s.org === ctx.id && s.until > at && s.person === email);
    return own && { proof: own.proof as never, person: own.person };
  };

/** A started node with RULES=1, its link on the shared local transport, both halves of the calls in place. */
function node(name: string, reg: ProjectsRegistry, nodes: LocalNodes, operator: string, chats: Record<string, string> = {}): Node {
  const m = machine(name);
  const dir = mkdtempSync(join(tmpdir(), `aven-remotecall-${name}-`));
  dirs.push(dir);
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: operator, by: operator, at: '2026-12-01T10:00:00.000Z' }] }));
  const env = { AVEN_DIR: dir, RULES: '1' };
  const state = new Store(join(dir, 'state.json'));
  const regRef = { current: reg };
  const contexts = (): Context[] => contextsOf(m);
  const settings: NodeSettings = {
    installation: name, surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true,
    get contexts() {
      return contexts().map((c) => ({ org: c.name, operators: c.entry.operators, since: Date.parse(c.at) }));
    },
  };
  const rules = rulesAtBoot(true, state, settings, env)!;
  const kept = new Set<string>();
  const proofOf = proofOfPeople(m, chats);
  let authority: Authority | undefined;
  const link = createNodeLink({ node: name, state, contexts, takeEntry: takeEntryOf(m), authority: () => authority, keysOf: machineKeys, proofOf, clock: () => t, alert: () => {} });
  authority = createAuthority({
    settings, registry: () => regRef.current, state, journal: rules.journal, record: rules.record, clock: () => t, tz: 'UTC',
    organisations: organisationsOf(regRef, name, contexts), link, remote: { risky: (x) => kept.has(`${x.node}/${x.name}`) },
  });
  const up = upstream();
  const reasked: string[] = [];
  const deps: RemoteCallsDeps = {
    link, authority, registry: () => regRef.current,
    credentials: { env: TOKENS, secretValue: () => undefined, tokens: createNodeToolTokens({}), fetchFn: up.fetch },
    // As the plane builds it: the person's own sign-in is the proof their asks carry here.
    signedIn: (person, org) => {
      const c = contexts().find((x) => x.name === org);
      return !!c && proofOf(c, person, t)?.person !== undefined;
    },
    reask: (holder, org) => void reasked.push(`${holder} ${org}`),
    journal: join(dir, 'calls.json'),
    clock: () => t,
  };
  const n: Node = {
    name, m, dir, state, reg: regRef, authority, link,
    lt: new LocalTransport(memoryStore(), { installation: name, nodes }),
    wires: [], upstream: up, kept, reasked, chats, deps,
    calls: createRemoteCalls(deps),
    records: () => {
      const d = join(dir, 'record');
      return existsSync(d) ? readdirSync(d).sort().flatMap((f) => readFileSync(join(d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
  };
  link.onAsk('call tool', n.calls.handler);
  n.lt.onWire((w) => link.inbound(w).then(() => undefined));
  link.attach({
    keys: m.keys, peers: () => ({}),
    transport: {
      sendWire: (w) => {
        n.wires.push(w);
        if (n.held) return (n.held.push(w), Promise.resolve({ routed: true as const }));
        return n.lt.sendWire(w);
      },
      presence: () => n.lt.presence(),
    },
  });
  return n;
}

async function joined(n: Node, org: string, provider: keyof typeof providers, people: [string, string[]][], at: number): Promise<void> {
  joinOrg(n.m, orgFor(org, provider));
  for (const [person, groups] of people) await signIn(n.m, org, person, at, groups);
}

/** Wait until `cond` holds, by turns of the event loop and no timer (some tests mock them): proofs are verified, envelopes handed over. */
async function soon(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 5_000 && !cond(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(cond(), what);
}
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

/** The hub lists `ns` under the organisation with id `org`: each introduces itself to those before it, until all count each other. */
async function listed(org: Held, ns: Node[]): Promise<ListedNode[]> {
  const list = ns.map((n, i) => listing(n.m, T0 + i * MIN));
  for (const n of ns) n.link.listed({ org: org.id, nodes: list });
  await soon(() => ns.every((a) => ns.every((b) => a === b || isMember(a.state.linkNodes(), b.name, org))), 'every listed node counts the others');
  return list;
}

interface World {
  nodes: LocalNodes;
  server: Node;
  laptop: Node;
  vm: Node;
  /** Bluefin's id, and the hub's list under it. */
  bluefin: Held;
  list: ListedNode[];
}

/** The model's beginning: server, laptop and vm in Bluefin, the sessions and the routine, and the rule server's owner wrote before the story. */
async function world(): Promise<World> {
  t = T0 + 5 * MIN;
  const nodes: LocalNodes = new Map();
  const server = node('server', SERVER, nodes, 'U0MIRA', { [MIRA_CHAT]: MIRA, [SAM_CHAT]: SAM });
  const laptop = node('laptop', LAPTOP, nodes, 'U0OWEN', { [OWEN_CHAT]: OWEN });
  const vm = node('vm', VM, nodes, 'U0OWEN', { [OWEN_CHAT]: OWEN });
  await joined(server, 'bluefin', 'idpBluefin', [['mira', OPERATORS]], T0);
  await joined(laptop, 'bluefin', 'idpBluefin', [['owen', STAFF]], T0);
  await joined(vm, 'bluefin', 'idpBluefin', [['owen', STAFF]], T0);
  const bluefin = server.m.orgs.bluefin!;
  const list = await listed(bluefin, [server, laptop, vm]);
  const session = (n: Node, key: string, slug: string, owner: string): void => n.state.setChat({ threadTs: key, slug, owner, updatedAt: new Date(T0).toISOString() });
  session(vm, S4, 'clientsite', OWEN_CHAT);
  session(vm, S4_OTHER, 'clientsite', OWEN_CHAT);
  session(laptop, S1, 'caldora', OWEN_CHAT);
  session(server, S2, 'shop', SAM_CHAT);
  const r1 = server.state.addRoutine({ slug: 'shop', channel: 'C0SHOP', cron: '0 6 * * *', tz: 'UTC', spec: 'daily 6:00', prompt: 'the night in shop', enabled: true, createdBy: 'U0MIRA' });
  assert.equal(r1.id, 'r1');
  vm.kept.add('server/orders'); // vm's kept answer from server: `orders` is risky
  allow(server, 'bluefin:group:staff call tool:monitoring');
  return { nodes, server, laptop, vm, bluefin, list };
}

/** A rule the node's operator writes at its command line. */
function allow(n: Node, text: string): void {
  const r = parseRule(text, t, 'UTC');
  assert.ok(!('error' in r), text);
  const done = n.authority.change({ id: `rule-${randomUUID()}`, from: n.name, person: CLI_PERSON, act: 'change', on: r.on, edit: { allow: r } }, 'cli');
  assert.ok(done.ok, done.ok ? '' : done.why);
}
function revoke(n: Node, text: string): void {
  const r = parseRule(text, t, 'UTC');
  assert.ok(!('error' in r), text);
  const done = n.authority.change({ id: `rule-${randomUUID()}`, from: n.name, person: CLI_PERSON, act: 'change', on: r.on, edit: { revoke: r } }, 'cli');
  assert.ok(done.ok, done.ok ? '' : done.why);
}
const hhmm = (ms: number): string => new Date(ms).toISOString().slice(11, 16);

// ── a session's call, as a turn makes it ─────────────────────────────────────────────────────────────────

/**
 * The route of `entry` in `session` of node `n`, as hostrouter.ts builds a plugged tool's (relayServer over
 * toolserve.ts, this piece the call of another node's tool), behind the turn's seam as turn.ts' `checkCall` makes it
 * for another node's tool: `sessionAsk` with the turn's speaker and, for a risky call, the approver it waited for;
 * the checked ask handed down; a refusal in `refusalText`'s words; and, shown the answer, the seam's own refused line
 * for a tool error that says the call never left (`not reachable yet:`). The route passes the CLI's request id on with
 * the checked ask, as hostrouter.ts is asked to (this piece's `CarriedCall`).
 */
function routeOf(n: Node, session: string, entry: string, who: { speaker?: string; approver?: string }): HostServerRoute {
  const slug = n.authority.facts(t).sessionProject({ kind: 'session', name: session });
  const project = n.reg.current.projects.find((p) => p.slug === slug) ?? ({ slug, repos: [] } as ProjectConfig);
  const { node: holder, name } = entryOf(entry);
  const tools = createToolServer({
    registry: () => n.reg.current, credentials: n.deps.credentials,
    remote: { functions: async () => [], risky: (h, x) => n.kept.has(`${h}/${x}`), call: (...a) => n.calls.call(...a) },
  });
  const unsent = (m: JsonRpc | undefined): boolean => {
    const res = m?.result as { isError?: boolean; content?: { text?: unknown }[] } | undefined;
    const text = res?.content?.[0]?.text;
    return res?.isError === true && typeof text === 'string' && text.startsWith(`${NOT_REACHABLE}:`);
  };
  const check = (): CallVerdict => {
    const r = n.authority.sessionAsk({ id: randomUUID(), session, tool: { kind: 'tool', name, ...(holder ? { node: holder } : {}) }, ...who });
    if (!r.ok) return { ok: false, why: refusalText(r.why) };
    return { ok: true, sent: { ask: r.ask, org: r.org }, answered: (m) => void (unsent(m) && n.authority.record(r.ask, { ok: false }, 'session', NOT_REACHABLE)) };
  };
  const carried = (ctx?: CallContext): CarriedCall | undefined => ctx?.sent && { ...ctx.sent, ...(ctx.requestId ? { requestId: ctx.requestId } : {}) };
  const route: HostServerRoute = {
    name, plugged: true, ...(holder ? { node: holder } : {}),
    handle: relayServer(name, () => tools.functions(project, entry), (fn, args, ctx) => tools.call(project, entry, fn, args, DO_MS - 5_000, carried(ctx))),
  };
  return checkedRoute(route, check);
}

interface Said {
  text: string;
  isError: boolean;
}
const said = (reply: JsonRpc | undefined): Said => {
  const r = reply?.result as ToolResult;
  return { text: (r.content as { text: string }[]).map((c) => c.text).join('\n'), isError: r.isError === true };
};
/** The agent of `session` on `n` calls `fn` of the plugged `entry` (in the CLI's control request `requestId`): what it reads. */
const agentCalls = async (n: Node, session: string, entry: string, fn: string, args: unknown, who: { speaker?: string; approver?: string } = {}, requestId?: string): Promise<Said> =>
  said(await routeOf(n, session, entry, who).handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: fn, arguments: args } }, requestId ? { requestId } : undefined));

/** What `from` sealed to `to` in an envelope, opened as `to` opens it. */
function opened(w: WireEnvelope, from: Node, to: Node): Sealed {
  const o = open(w, { senderKeys: [{ sign: from.m.keys.signing.public, box: from.m.keys.encryption.public }], own: to.m.keys });
  assert.ok(o.ok, `${from.name} → ${to.name} opens`);
  return parseSealed(o.content)!;
}
/** The asks `from` sent `to`, as `to` reads them; and the proofs they carried. */
const asksTo = (from: Node, to: Node): { ask: WireAsk; proof: unknown }[] =>
  from.wires.filter((x) => x.to === to.name).map((x) => opened(x, from, to)).flatMap((s) => (s.method === 'do' && s.payload.ask ? [{ ask: s.payload.ask, proof: s.payload.proof }] : []));
const linkLines = (n: Node): RecordLine[] => n.records().filter((l) => l.via === 'link');
const sessionLines = (n: Node): RecordLine[] => n.records().filter((l) => l.via === 'session');
const proofOf = (n: Node, email: string): unknown => n.m.signIns.find((s) => s.person === email)!.proof;

// ── 4.1 the calling side ─────────────────────────────────────────────────────────────────────────────────

describe('4.1 the calling side: after the checks its node makes, one `call` ask through the link, awaited until the deadline', () => {
  test('newMachineTest — "The new machine\'s agent": Owen, signed in on vm from its chat, has clientsite\'s agent call monitoring; vm asks server in his name, carrying his proof, and the agent reads server\'s result', async () => {
    const w = await world();
    // join(vm, owen, bluefin): server and laptop count vm as a member node of Bluefin
    assert.ok(isMember(w.server.state.linkNodes(), 'vm', w.bluefin) && isMember(w.laptop.state.linkNodes(), 'vm', w.bluefin));
    // askAs(vm, owen, "", Change, AProject(clientsite), AddTool(monitoring)): clientsite plugs it in
    assert.ok(w.vm.reg.current.projects[0]!.tools!.includes('server/monitoring'));
    // call(s4, monitoring, owen, owen); deliverSent(1)
    const r = await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', { since: 'yesterday' }, { speaker: OWEN_CHAT });
    assert.deepEqual(r, { text: 'error_rate: 3 errors last night', isError: false }, "the agent reads server's result");
    const [sent, ...more] = asksTo(w.vm, w.server);
    assert.deepEqual(more, [], 'one ask');
    assert.deepEqual(sent!.ask, {
      deadline: t + DO_MS, person: OWEN, session: { id: S4, project: 'clientsite' }, act: 'call', on: 'tool:server/monitoring',
      input: { function: 'error_rate', arguments: { since: 'yesterday' } }, speaker: OWEN_CHAT,
    });
    assert.deepEqual(sent!.proof, proofOf(w.vm, OWEN), "carrying Owen's own proof");
    // the tool's server is called by server's bot, with server's credential
    assert.deepEqual(w.server.upstream.calls, [{ url: 'https://monitoring.bluefin.example/mcp', fn: 'error_rate', args: { since: 'yesterday' }, auth: `Bearer ${TOKENS.MONITORING_TOKEN}` }]);
    // hist.done.exists(d => d.ask.session == "s4" and d.ask.on == ATool("monitoring") and d.ask.person == "owen" and d.via == Link)
    assert.deepEqual(linkLines(w.server).map((l) => [l.from, l.session, l.on, l.person, l.answer, l.by]), [['vm', S4, 'tool:monitoring', OWEN, 'done', 'bluefin:group:staff call tool:monitoring']]);
  });

  test('"An owner with no sign-in": Sam\'s session of shop on server calls laptop/notes; the ask names Sam as a person of server and carries no proof, so a rule for Bluefin\'s nodes or for shop\'s sessions covers it on laptop, and a rule for a group does not', async () => {
    const w = await world();
    allow(w.laptop, 'bluefin:group:staff call tool:notes');
    const group = await agentCalls(w.server, S2, 'laptop/notes', 'search', { q: 'refunds' }, { speaker: SAM_CHAT });
    assert.equal(group.isError, true, 'a rule for a group does not cover him');
    const { ask, proof } = asksTo(w.server, w.laptop)[0]!;
    assert.equal(ask.person, SAM_CHAT, 'named as server names him');
    assert.equal(proof, undefined, 'no proof: nobody is signed in on server as Sam, and Mira\'s proves no Sam');
    allow(w.laptop, 'nodes:bluefin call tool:notes');
    assert.deepEqual(await agentCalls(w.server, S2, 'laptop/notes', 'search', { q: 'refunds' }, { speaker: SAM_CHAT }), { text: 'search: 3 errors last night', isError: false });
    revoke(w.laptop, 'nodes:bluefin call tool:notes');
    allow(w.laptop, 'project:server/shop call tool:notes');
    assert.deepEqual(await agentCalls(w.server, S2, 'laptop/notes', 'search', { q: 'refunds' }, { speaker: SAM_CHAT }), { text: 'search: 3 errors last night', isError: false });
    assert.deepEqual(linkLines(w.laptop).map((l) => [l.person, l.answer, l.by]), [
      [SAM_CHAT, 'refused', undefined],
      [SAM_CHAT, 'done', 'nodes:bluefin call tool:notes'],
      [SAM_CHAT, 'done', 'project:server/shop call tool:notes'],
    ]);
  });

  test('"A routine": the session of the routine r1 of shop on server calls laptop/notes, and the ask names no person and no speaker', async () => {
    const w = await world();
    allow(w.laptop, 'project:server/shop call tool:notes');
    assert.deepEqual(await agentCalls(w.server, R1, 'laptop/notes', 'search', { q: 'the night' }), { text: 'search: 3 errors last night', isError: false });
    const { ask } = asksTo(w.server, w.laptop)[0]!;
    assert.deepEqual([ask.person, ask.speaker, ask.session], [undefined, undefined, { id: R1, project: 'shop' }]);
  });

  test('"Taken out while a session runs": server/monitoring is taken out of clientsite at a reload, and an open session of clientsite calls it — refused as not plugged in, and nothing is sent to server', async () => {
    const w = await world();
    w.vm.reg.current = { projects: [{ ...VM.projects[0]!, tools: ['server/orders'] }] }; // /aven reload
    const wires = w.vm.wires.length;
    const r = await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT });
    assert.equal(r.isError, true);
    assert.match(r.text, /^not plugged in: `tool:server\/monitoring` is not plugged into `project:clientsite`/);
    assert.equal(w.vm.wires.length, wires, 'nothing sent');
    assert.deepEqual([w.server.upstream.calls, linkLines(w.server)], [[], []]);
    assert.deepEqual(sessionLines(w.vm).map((l) => [l.session, l.answer]), [[S4, 'refused']], 'the seam recorded its refusal');
  });

  test('a call that comes with no checked ask (a door that checked nothing) is refused, nothing is sent, and there is no ask to record', async () => {
    const w = await world();
    const wires = w.vm.wires.length;
    const r = await w.vm.calls.call('server', 'monitoring', 'error_rate', {}, DO_MS - 5_000, w.vm.reg.current.projects[0]!);
    assert.deepEqual(r, toolError(NOT_ALLOWED));
    assert.equal(w.vm.wires.length, wires);
    assert.deepEqual([w.vm.records().filter((l) => l.act === 'call'), w.server.upstream.calls], [[], []]);
  });
});

// ── 4.2 what the agent reads ─────────────────────────────────────────────────────────────────────────────

describe('4.2 what the agent reads when no result comes: one tool error per reason (D10), the sign-in hint on this node alone', () => {
  /** A call of `server/monitoring` from a session on vm, as the seam hands it down: Owen's, another person's, or (null) a routine's. */
  const SENT = (person: string | null = OWEN_CHAT): SentCall => ({
    ask: { id: `a-${randomUUID()}`, from: 'vm', ...(person ? { person } : {}), session: { id: S4, project: 'clientsite' }, act: 'call', on: { kind: 'tool', name: 'monitoring', node: 'server' }, ...(person ? { speaker: person } : {}) },
    org: 'bluefin',
  });
  const PROJECT: ProjectConfig = { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] };
  const credentials: NodeToolDeps = { env: {}, secretValue: () => undefined, tokens: createNodeToolTokens({}) };
  /** This piece over a link that answers `s`, recording into `lines`. */
  const over = (s: Sent, lines: unknown[][], o: Partial<RemoteCallsDeps> = {}): RemoteCalls =>
    createRemoteCalls({
      link: { send: async () => s },
      authority: { record: (a, v, via, why) => void lines.push([a.id, via, v.ok ? 'done' : 'refused', 'by' in v ? v.by : undefined, why]) },
      registry: () => ({ projects: [] }), credentials, signedIn: () => true, journal: join(mkdtempSync(join(scratch, 'd10-')), 'calls.json'), clock: () => t, ...o,
    });

  test("D10's table, text by text: each way a call can end without a result is one tool error, and this node's one line names the reason", async () => {
    const table: [Sent, string][] = [
      [{ ended: 'refused: not approved' }, NOT_APPROVED],
      [{ ended: 'refused: not allowed', why: 'a sentence of the holder' }, NOT_ALLOWED],
      [{ ended: 'not a member' }, NOT_A_MEMBER],
      [{ unsent: 'not a member', why: 'server is not a member node of bluefin' }, NOT_A_MEMBER],
      [{ unsent: 'no organisation', why: 'this node does not hold bluefin' }, NOT_A_MEMBER],
      [{ unsent: 'signed out', why: 'run `aven login bluefin`' }, signInEnded('bluefin')],
      [{ ended: 'no answer' }, NO_ANSWER],
      [{ unsent: 'no answer', why: 'server is offline' }, NO_ANSWER],
      [{ rejected: 'unknown installation' }, NO_ANSWER],
      [{ ended: 'refused: too large' }, TOO_LARGE],
      [{ unsent: 'too large', why: 'what the ask carries is over 256 KiB' }, TOO_LARGE],
    ];
    assert.deepEqual([NOT_APPROVED, NOT_ALLOWED, NOT_A_MEMBER, signInEnded('bluefin'), NO_ANSWER, TOO_LARGE, OUTCOME_UNKNOWN], [
      'not approved', 'not allowed', 'not a member', "this node's sign-in in `bluefin` has ended", 'no answer', 'too large', 'outcome unknown; not sent again',
    ]);
    for (const [s, text] of table) {
      const lines: unknown[][] = [];
      const sent = SENT();
      assert.equal(reasonOf(s, 'bluefin'), text, JSON.stringify(s));
      assert.deepEqual(await over(s, lines).call('server', 'monitoring', 'error_rate', {}, 1_000, PROJECT, sent), toolError(text), JSON.stringify(s));
      assert.deepEqual(lines, [[sent.ask.id, 'session', 'refused', undefined, text]], `one line: ${JSON.stringify(s)}`);
    }
    // A result: the holder's, unchanged; the line done on the holder's word.
    const lines: unknown[][] = [];
    const sent = SENT();
    const result = { content: [{ type: 'text', text: 'ok' }], structuredContent: { n: 3 } };
    assert.equal(reasonOf({ ok: true, result }, 'bluefin'), undefined);
    assert.deepEqual(await over({ ok: true, result }, lines).call('server', 'monitoring', 'error_rate', {}, 1_000, PROJECT, sent), result);
    assert.deepEqual(lines, [[sent.ask.id, 'session', 'done', 'node:server', undefined]]);
    assert.deepEqual(await over({ ok: true, result: 'text' }, []).call('server', 'monitoring', 'error_rate', {}, 1_000, PROJECT, SENT()), toolError('the answer of `server` is not a tool result'));
    // A link that throws (it resolves by contract): still one line, and `no answer`.
    const thrown: unknown[][] = [];
    const broken = SENT();
    assert.deepEqual(await over({ ok: true }, thrown, { link: { send: async () => Promise.reject(new Error('boom')) } }).call('server', 'monitoring', 'error_rate', {}, 1_000, PROJECT, broken), toolError(NO_ANSWER));
    assert.deepEqual(thrown, [[broken.ask.id, 'session', 'refused', undefined, NO_ANSWER]]);
  });

  test("D10's hint: `not allowed` says that signing in could help only where the owner has no sign-in here — `/aven login` in a chat, `aven login` at the command line for a person's own client where that counts, nothing for a routine", async () => {
    const refused: Sent = { ended: 'refused: not allowed', why: 'the holder says more' };
    const reads = async (person: string | null, o: Partial<RemoteCallsDeps>) => (await over(refused, [], o).call('server', 'monitoring', 'f', {}, 1_000, PROJECT, SENT(person))).content;
    assert.deepEqual(await reads(SAM_CHAT, { signedIn: () => false }), [{ type: 'text', text: 'not allowed; `slack:U0SAM` is not signed in to `bluefin` on this node: `/aven login bluefin`' }]);
    assert.deepEqual(await reads(SAM_CHAT, { signedIn: () => true }), [{ type: 'text', text: 'not allowed' }]);
    const nora = 'mcp:nora@bluefin.example';
    assert.deepEqual(await reads(nora, { signedIn: () => false, commandLine: () => true }), [{ type: 'text', text: "not allowed; `mcp:nora@bluefin.example` is not signed in to `bluefin` on this node: `aven login bluefin` at the node's command line" }]);
    assert.deepEqual(await reads(nora, { signedIn: () => false, commandLine: () => false }), [{ type: 'text', text: 'not allowed' }]);
    assert.deepEqual(await reads(nora, { signedIn: () => false }), [{ type: 'text', text: 'not allowed' }]);
    assert.deepEqual(await reads(null, { signedIn: () => false }),[{ type: 'text', text: 'not allowed' }], 'a routine: nobody to sign in');
    assert.equal(notSignedIn('slack:U0SAM', 'bluefin', 'chat'), 'not allowed; `slack:U0SAM` is not signed in to `bluefin` on this node: `/aven login bluefin`');
    // Only the holder's refusal by its rules: never another reason.
    assert.deepEqual(await over({ ended: 'refused: not approved' }, [], { signedIn: () => false }).call('server', 'monitoring', 'f', {}, 1_000, PROJECT, SENT(SAM_CHAT)), toolError(NOT_APPROVED));
  });

  test('"No sign-in on the node": every sign-in on vm in Bluefin is gone and a session of clientsite calls monitoring — the call is sent all the same, naming Owen with no proof: a rule for Bluefin\'s staff does not cover him, one for its nodes does', async () => {
    const w = await world();
    w.vm.m.signIns = [];
    const wires = w.vm.wires.length;
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT }), { text: notSignedIn(OWEN_CHAT, 'bluefin', 'chat'), isError: true });
    assert.equal(w.vm.wires.length, wires + 1, 'sent: vm is a member node whoever is signed in on it');
    const [sent] = asksTo(w.vm, w.server);
    assert.deepEqual([sent!.ask.person, sent!.proof], [OWEN_CHAT, undefined], 'naming him as vm does, with no proof of him');
    assert.deepEqual(sessionLines(w.vm).map((l) => [l.session, l.answer, l.why]), [[S4, 'refused', NOT_ALLOWED]]);
    allow(w.server, 'nodes:bluefin call tool:monitoring');
    assert.equal((await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT })).isError, false);
  });

  test('"No answer": server does not answer within two minutes — the agent reads `no answer`, the ask went once, and the answer that comes later is dropped', async () => {
    const w = await world();
    w.server.held = []; // server acts, and its answer is late on its way
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let settled = false;
      const pending = agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT });
      void pending.then(() => (settled = true));
      await soon(() => w.server.held!.length === 1, 'server answered, late');
      mock.timers.tick(DO_MS - 1);
      await flush();
      assert.equal(settled, false, 'awaited until the deadline');
      mock.timers.tick(1);
      assert.deepEqual(await pending, { text: 'no answer', isError: true });
      for (const late of w.server.held!.splice(0)) await w.vm.link.inbound(late);
      await flush();
    } finally {
      mock.timers.reset();
    }
    assert.equal(asksTo(w.vm, w.server).length, 1, 'sent once');
    assert.deepEqual(sessionLines(w.vm).map((l) => [l.session, l.answer, l.why]), [[S4, 'refused', 'no answer']], 'one line, and the late answer changes nothing');
    assert.deepEqual(linkLines(w.server).map((l) => l.answer), ['done'], 'server ran it, and says so');
  });

  test('"A restart": vm\'s bot restarts while a call of server/monitoring waits; served again after the reattach, the agent reads that its outcome is unknown, and vm does not send it again', async () => {
    const w = await world();
    // Before the restart: one call answered, and one sent whose answer never comes (the process stops while it waits).
    assert.equal((await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', { since: 'monday' }, { speaker: OWEN_CHAT })).isError, false);
    let left = 0;
    w.vm.calls = createRemoteCalls({ ...w.vm.deps, link: { send: () => (left++, new Promise<Sent>(() => {})) } });
    void agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', { since: 'yesterday' }, { speaker: OWEN_CHAT });
    await soon(() => left === 1, 'the call left');
    const journal = readFileSync(w.vm.deps.journal, 'utf8');
    assert.equal(JSON.parse(journal).length, 1, 'the call in flight is in the journal');
    assert.doesNotMatch(journal, /error_rate|yesterday|monitoring|thread/, 'as a digest');
    // The restart: a new process over the same files; the reattach serves the waiting call again.
    w.vm.calls = createRemoteCalls(w.vm.deps);
    const wires = w.vm.wires.length;
    const lines = sessionLines(w.vm).length;
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', { since: 'yesterday' }, { speaker: OWEN_CHAT }), { text: OUTCOME_UNKNOWN, isError: true });
    assert.equal(w.vm.wires.length, wires, 'not sent again');
    assert.deepEqual(sessionLines(w.vm).slice(lines).map((l) => [l.session, l.answer, l.why]), [[S4, 'refused', OUTCOME_UNKNOWN]], 'its one line');
    // The answered one left nothing behind, and a call made from now on goes as any.
    assert.equal((await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', { since: 'monday' }, { speaker: OWEN_CHAT })).isError, false);
    assert.equal((await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', { since: 'yesterday' }, { speaker: OWEN_CHAT })).isError, false);
    assert.equal(w.server.upstream.calls.length, 3, 'the one whose outcome is unknown never reached server');
    assert.deepEqual(JSON.parse(readFileSync(w.vm.deps.journal, 'utf8')), []);
  });

  test('"A restart", for a routine\'s call: the recovered turn names r1\'s run by its thread, and the call served again still reads that its outcome is unknown and is not sent again — keyed by the CLI\'s request id, or, where the route passes none on, by the tool, the function and the arguments', async () => {
    const w = await world();
    allow(w.laptop, 'project:server/shop call tool:notes');
    // Before the restart r1's run sends two calls whose answers never come: one in a control request whose id the route passes on, one whose id it does not.
    let left = 0;
    w.server.calls = createRemoteCalls({ ...w.server.deps, link: { send: () => (left++, new Promise<Sent>(() => {})) } });
    void agentCalls(w.server, R1, 'laptop/notes', 'search', { q: 'the night' }, {}, 'req-r1-night');
    void agentCalls(w.server, R1, 'laptop/notes', 'search', { q: 'the day' });
    await soon(() => left === 2, 'both calls left');
    // The restart. The recovered turn knows no routine (turn.ts `turnNow` reads the marker's speaker alone): the seam names the session by r1's thread.
    w.server.calls = createRemoteCalls(w.server.deps);
    const THREAD = 'thread:1733832000.0007';
    const again = (requestId?: string): CarriedCall => ({
      ask: { id: randomUUID(), from: 'server', session: { id: THREAD, project: 'shop' }, act: 'call', on: { kind: 'tool', name: 'notes', node: 'laptop' } },
      org: 'bluefin', ...(requestId ? { requestId } : {}),
    });
    const shop = w.server.reg.current.projects[0]!;
    const wires = w.server.wires.length;
    assert.deepEqual(await w.server.calls.call('laptop', 'notes', 'search', { q: 'the night' }, DO_MS - 5_000, shop, again('req-r1-night')), toolError(OUTCOME_UNKNOWN));
    assert.deepEqual(await w.server.calls.call('laptop', 'notes', 'search', { q: 'the day' }, DO_MS - 5_000, shop, again()), toolError(OUTCOME_UNKNOWN));
    assert.equal(w.server.wires.length, wires, 'neither sent again');
    assert.deepEqual(w.laptop.upstream.calls, []);
    assert.deepEqual(sessionLines(w.server).map((l) => [l.session, l.answer, l.why]), [[THREAD, 'refused', OUTCOME_UNKNOWN], [THREAD, 'refused', OUTCOME_UNKNOWN]]);
    // The request id is the key: the same function with the same arguments in a new control request goes.
    assert.deepEqual(await agentCalls(w.server, R1, 'laptop/notes', 'search', { q: 'the night' }, {}, 'req-r1-night-2'), { text: 'search: 3 errors last night', isError: false });
  });

  test("a holder's result that opens like a call that never left (`not reachable yet:`) reads with the holder's name in front: the call was sent, and keeps its one line on the calling node", async () => {
    const w = await world();
    w.server.upstream.answer = () => ({ result: { content: [{ type: 'text', text: `${NOT_REACHABLE}: the warehouse` }, { type: 'text', text: 'more' }], isError: true } });
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT }), { text: `server: ${NOT_REACHABLE}: the warehouse\nmore`, isError: true });
    assert.deepEqual(sessionLines(w.vm).map((l) => [l.answer, l.by, l.why]), [['done', 'node:server', undefined]], 'no second, refused line from the seam');
  });

  test('"An owner who never signed in": Sam\'s session of shop on server calls laptop/notes, which laptop opens to Bluefin\'s staff — the agent reads `not allowed`, and that Sam is not signed in to Bluefin on server: `/aven login bluefin`', async () => {
    const w = await world();
    allow(w.laptop, 'bluefin:group:staff call tool:notes');
    assert.deepEqual(await agentCalls(w.server, S2, 'laptop/notes', 'search', { q: 'refunds' }, { speaker: SAM_CHAT }), {
      text: 'not allowed; `slack:U0SAM` is not signed in to `bluefin` on this node: `/aven login bluefin`',
      isError: true,
    });
    assert.deepEqual(w.laptop.upstream.calls, []);
  });

  test('"An owner who signed in": Sam signed in on server, and laptop refuses his session\'s call because no rule covers him — the agent reads `not allowed` and nothing more', async () => {
    const w = await world();
    await signIn(w.server.m, 'bluefin', 'sam', t, ['staff', 'support']);
    allow(w.laptop, 'bluefin:group:operators call tool:notes');
    assert.deepEqual(await agentCalls(w.server, S2, 'laptop/notes', 'search', { q: 'refunds' }, { speaker: SAM_CHAT }), { text: 'not allowed', isError: true });
    assert.equal(asksTo(w.server, w.laptop)[0]!.ask.person, SAM, 'his own proof went, naming his e-mail');
  });

  test('`notifications/cancelled` is ignored: a sent call runs to its answer, which is recorded once and then dropped', async () => {
    const w = await world();
    w.server.held = [];
    const route = routeOf(w.vm, S4, 'server/monitoring', { speaker: OWEN_CHAT });
    const call = route.handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'error_rate', arguments: {} } });
    await soon(() => w.server.held!.length === 1, 'server ran it');
    assert.equal(await route.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9, reason: 'the person stopped the turn' } }), undefined);
    for (const x of w.server.held!.splice(0)) await w.server.lt.sendWire(x);
    w.server.held = undefined;
    assert.deepEqual(said(await call), { text: 'error_rate: 3 errors last night', isError: false });
    assert.deepEqual(sessionLines(w.vm).map((l) => [l.answer, l.by]), [['done', 'node:server']]);
    assert.equal(w.server.upstream.calls.length, 1);
  });
});

// ── 4.3 the holder's side ────────────────────────────────────────────────────────────────────────────────

describe("4.3 the holder's side: after the link's checks, its own tool with its own credential, within the deadline and the link's limits", () => {
  test('"Marked risky since": server marks monitoring risky after vm kept its answer — server answers `not approved` and calls nothing, vm asks server once again what it opens, and the next call waits for an approval', async () => {
    const w = await world();
    w.server.reg.current = { ...SERVER, tools: SERVER.tools!.map((x) => (x.name === 'monitoring' ? { ...x, risky: true } : x)) };
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT }), { text: NOT_APPROVED, isError: true });
    assert.deepEqual(w.server.upstream.calls, [], "nothing reaches the tool's server");
    assert.deepEqual(w.vm.reasked, ['server bluefin'], 'asked again, once');
    assert.deepEqual(linkLines(w.server).map((l) => [l.answer, l.why]), [['refused', 'not approved']]);
    // The catalogue's piece keeps server's new answer: monitoring is risky. The next call waits for an approval at the seam.
    w.vm.kept.add('server/monitoring');
    const wires = w.vm.wires.length;
    const waits = await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT });
    assert.match(waits.text, /^not approved: `tool:server\/monitoring` is risky, and nobody approved the call/);
    assert.equal(w.vm.wires.length, wires, 'nothing sent without the approval');
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT, approver: OWEN_CHAT }), { text: 'error_rate: 3 errors last night', isError: false });
    assert.deepEqual(w.vm.reasked, ['server bluefin']);
  });

  test('missingToolTest — "Taken back": Mira revokes `bluefin:group:staff call tool:monitoring`, and a session of caldora calls monitoring again — server answers `refused: not allowed`, and its tool\'s server receives nothing', async () => {
    const w = await world();
    // call(s1, monitoring, owen, owen); deliverSent(0)
    assert.equal((await agentCalls(w.laptop, S1, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT })).isError, false);
    assert.deepEqual(linkLines(w.server).map((l) => [l.session, l.from, l.answer]), [[S1, 'laptop', 'done']]);
    // askAs(server, mira, "", Change, ATool(monitoring), Revoke(rule(bluefinAll, Call, ATool(monitoring), Forever)))
    revoke(w.server, 'bluefin:group:staff call tool:monitoring');
    // call(s1, monitoring, owen, owen); deliverSent(2)
    assert.deepEqual(await agentCalls(w.laptop, S1, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT }), { text: NOT_ALLOWED, isError: true });
    assert.equal(w.server.upstream.calls.length, 1, "the tool's server received nothing more");
    // hist.done.filter(d => d.ask.act == Call).size() == 1
    assert.deepEqual(linkLines(w.server).filter((l) => l.act === 'call').map((l) => l.answer), ['done', 'refused']);
  });

  test('grantForAnotherNodeTest — "A grant for a session on another node": Mira lets vm\'s session s4 call orders for two hours; s4 is served for two hours, and another session on vm is refused', async () => {
    const w = await world();
    // askAs(vm, owen, "", Change, AProject(clientsite), AddTool(orders)): clientsite plugs server/orders
    assert.ok(w.vm.reg.current.projects[0]!.tools!.includes('server/orders'));
    // askAs(server, mira, "", Change, ATool(orders), Allow(rule(From(ASession(s4)), Call, ATool(orders), 2)))
    allow(w.server, `session:vm/${S4} call tool:orders until ${hhmm(t + 2 * H)}`);
    // call(s4, orders, owen, owen); deliverSent(2): approved in its conversation by Owen, its owner
    const approved = { speaker: OWEN_CHAT, approver: OWEN_CHAT };
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/orders', 'refund', { order: 'A-1' }, approved), { text: 'refund: 3 errors last night', isError: false });
    assert.deepEqual(linkLines(w.server).map((l) => [l.session, l.on, l.via, l.approver, l.answer]), [[S4, 'tool:orders', 'link', OWEN_CHAT, 'done']]);
    assert.deepEqual(await agentCalls(w.vm, S4_OTHER, 'server/orders', 'refund', { order: 'A-1' }, approved), { text: NOT_ALLOWED, isError: true }, 'another session of vm');
    t += 2 * H + MIN;
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/orders', 'refund', { order: 'A-2' }, approved), { text: NOT_ALLOWED, isError: true }, 'after the two hours');
    assert.equal(w.server.upstream.calls.length, 1);
  });

  test('otherOrganisationTest — "A rule for the organisation\'s nodes": laptop serves stray, a member node of Harbor, under `nodes:harbor call tool:notes`, whatever stray says about who asks; under a rule for Harbor\'s operators, or for Bluefin\'s nodes, it refuses', async () => {
    const w = await world();
    const stray = node('stray', STRAY, w.nodes, 'U0EVE');
    await joined(w.laptop, 'harbor', 'idpHarbor', [['owen', OPERATORS]], T0);
    // join(stray, eve, harbor, true, idpHarbor)
    await joined(stray, 'harbor', 'idpHarbor', [['eve', STAFF]], T0);
    const harbor = w.laptop.m.orgs.harbor!;
    await listed(harbor, [w.laptop, stray]);
    assert.ok(isMember(w.laptop.state.linkNodes(), 'stray', harbor) && !isMember(w.laptop.state.linkNodes(), 'stray', w.bluefin));
    /** stray's software asks for a session of its own, for Owen, in `org`'s name. */
    const fakeCall = (org: string) => stray.link.send('laptop', { act: 'call', on: 'tool:laptop/notes', session: { id: 'thread:3', project: 'eve-site' }, input: { function: 'search', arguments: {} } }, { org, person: OWEN_HARBOR });
    allow(w.laptop, 'nodes:bluefin call tool:notes');
    assert.deepEqual(await fakeCall('harbor'), { ended: 'refused: not allowed' }, 'in Harbor\'s name: the rule is for Bluefin\'s nodes');
    // in Bluefin's name: stray is no member node of Bluefin, whatever proof it carries
    await w.laptop.link.inbound(sealDo(stray.m, {
      to: 'laptop', box: w.laptop.m.keys.encryption.public,
      payload: { domain: 'stray', marks: {}, depth: 0, org: w.bluefin.id, box: stray.m.keys.encryption.public, proof: stray.m.signIns[0]!.proof, ask: { deadline: t + DO_MS, person: OWEN, session: { id: S1, project: 'caldora' }, act: 'call', on: 'tool:laptop/notes', input: { function: 'search', arguments: {} } } },
    }));
    allow(w.laptop, 'harbor:group:operators call tool:notes');
    assert.deepEqual(await fakeCall('harbor'), { ended: 'refused: not allowed' }, 'for Harbor\'s operators: it names Owen, and cannot prove him');
    assert.deepEqual(w.laptop.upstream.calls, []);
    allow(w.laptop, 'nodes:harbor call tool:notes');
    assert.deepEqual(await fakeCall('harbor'), { ok: true, result: { content: [{ type: 'text', text: 'search: 3 errors last night' }] } }, "for Harbor's nodes: served");
    assert.deepEqual(linkLines(w.laptop).filter((l) => l.answer === 'done').map((l) => [l.from, l.org, l.person, l.by]), [['stray', 'harbor', OWEN_HARBOR, 'nodes:harbor call tool:notes']]);
  });

  test('notAMemberTest — "Not a member node": laptop holds `nodes:bluefin call tool:notes`, and a node with no proof that verifies asks to call notes in Bluefin\'s name — `refused: not a member`, and nothing is called', async () => {
    const w = await world();
    // askAs(laptop, owen, "", Change, ATool(notes), Allow(rule(NodesOf(bluefin), Call, ATool(notes), Forever)))
    allow(w.laptop, 'nodes:bluefin call tool:notes');
    // join(stray, eve, bluefin, true, …): an entry named `bluefin` at another provider; the hub lists stray under Bluefin's id
    const stray = node('stray', STRAY, w.nodes, 'U0EVE');
    await joined(stray, 'bluefin', 'idpEve', [['eve', STAFF]], T0);
    // laptop's answer is read off laptop's wires: stray's link never learned laptop's keys, so it would only report a bad signature.
    stray.lt.onWire(async () => {});
    w.laptop.link.listed({ org: w.bluefin.id, nodes: [...w.list, listing(stray.m, T0 + 3 * MIN)] });
    // rogueSend(fakeCall(1, stray, bluefin, s1, owen, notes)); deliverSent(1)
    await w.laptop.link.inbound(sealDo(stray.m, {
      to: 'laptop', box: w.laptop.m.keys.encryption.public,
      payload: { domain: 'stray', marks: {}, depth: 0, org: w.bluefin.id, box: stray.m.keys.encryption.public, proof: stray.m.signIns[0]!.proof, ask: { deadline: t + DO_MS, person: OWEN, session: { id: S1, project: 'caldora' }, act: 'call', on: 'tool:laptop/notes', input: { function: 'search', arguments: {} } } },
    }));
    const reply = w.laptop.wires.filter((x) => x.to === 'stray').at(-1)!;
    assert.deepEqual(opened(reply, w.laptop, stray).payload.message, { ok: false, refused: 'not a member' });
    // hist.done.forall(d => d.ask.act != Call)
    assert.deepEqual([w.laptop.upstream.calls, linkLines(w.laptop)], [[], []]);
  });

  test('"The tool\'s server fails": monitoring\'s server answers HTTP 502 — server answers `ok` with a tool error naming the status, and the agent reads it', async () => {
    const w = await world();
    w.server.upstream.answer = () => ({ status: 502 });
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT }), { text: 'the server answered HTTP 502', isError: true });
    assert.deepEqual(linkLines(w.server).map((l) => l.answer), ['done'], 'the call ran');
    assert.deepEqual(sessionLines(w.vm).map((l) => [l.answer, l.by]), [['done', 'node:server']]);
  });

  test('"A large result": monitoring returns 400 KiB — server answers `too large`, and the agent reads that the result was too large to carry', async () => {
    const w = await world();
    w.server.upstream.answer = () => ({ result: { content: [{ type: 'text', text: 'x'.repeat(400 * 1024) }] } });
    assert.ok(400 * 1024 > MAX_CONTENT);
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT }), { text: TOO_LARGE, isError: true });
    assert.deepEqual(linkLines(w.server).map((l) => [l.answer, l.by]), [['done', 'bluefin:group:staff call tool:monitoring']], 'the tool ran: done, by the rule that allowed it');
    assert.deepEqual(sessionLines(w.vm).map((l) => [l.answer, l.why]), [['refused', 'too large']]);
  });

  test('"A call keeps to the link\'s limits": an input over 256 KiB is not sent — the agent reads `too large`, and vm keeps its one line', async () => {
    const w = await world();
    const wires = w.vm.wires.length;
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', { filter: 'x'.repeat(300 * 1024) }, { speaker: OWEN_CHAT }), { text: TOO_LARGE, isError: true });
    assert.equal(w.vm.wires.length, wires, 'nothing sent');
    assert.deepEqual([w.server.upstream.calls, linkLines(w.server)], [[], []]);
    assert.deepEqual(sessionLines(w.vm).map((l) => [l.answer, l.why]), [['refused', 'too large']]);
  });

  test("a credential the holder cannot resolve now is a tool error that names nothing of it: the environment's names stay in the holder's log", async () => {
    const w = await world();
    w.server.deps.credentials = { ...w.server.deps.credentials, env: {} };
    const logged: string[] = [];
    const m = mock.method(console, 'log', (...a: unknown[]) => void logged.push(a.map(String).join(' ')));
    let r: Said;
    try {
      r = await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT });
    } finally {
      m.mock.restore();
    }
    assert.deepEqual(r, { text: CANNOT_BE_CALLED, isError: true });
    assert.deepEqual(w.server.upstream.calls, []);
    assert.ok(logged.some((l) => l.includes('calls: a call from vm: tool "monitoring" cannot be called: nothing is set on this node for ${MONITORING_TOKEN}')), 'told in the holder\'s log');
    assert.deepEqual(linkLines(w.server).map((l) => [l.answer, l.why]), [['done', undefined]]);
  });

  test('"A tool the holder no longer has": server took monitoring out of its `tools` list, and a session on vm calls it — the agent reads `not allowed`, as for a tool it may not call, and both of server\'s lines read alike', async () => {
    const w = await world();
    revoke(w.server, 'bluefin:group:staff call tool:monitoring');
    const noRule = await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT });
    allow(w.server, 'bluefin:group:staff call tool:monitoring');
    w.server.reg.current = { ...SERVER, tools: SERVER.tools!.filter((x) => x.name !== 'monitoring') };
    const noTool = await agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', {}, { speaker: OWEN_CHAT });
    assert.deepEqual([noRule, noTool], [{ text: NOT_ALLOWED, isError: true }, { text: NOT_ALLOWED, isError: true }]);
    assert.deepEqual(w.server.upstream.calls, []);
    assert.deepEqual(linkLines(w.server).map((l) => [l.answer, l.by, l.why]), [['refused', undefined, undefined], ['refused', undefined, undefined]]);
  });

  test("the holder stops waiting for its tool five seconds before the ask's deadline, and that limit is a tool error", async () => {
    const hang: typeof fetch = (_input, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    const calls = createRemoteCalls({
      link: { send: async () => ({ ended: 'no answer' }) }, authority: { record: () => {} }, registry: () => SERVER,
      credentials: { env: TOKENS, secretValue: () => undefined, tokens: createNodeToolTokens({}), fetchFn: hang },
      signedIn: () => true, journal: join(scratch, 'limit.json'), clock: () => t,
    });
    const ask: Ask = { id: 'a-limit', from: 'vm', org: 'bluefin', person: OWEN, session: { id: S4, project: 'clientsite' }, act: 'call', on: { kind: 'tool', name: 'monitoring', node: 'server' } };
    const began = performance.now();
    const r = await calls.handler(ask, undefined as never, undefined as never, { function: 'error_rate', arguments: {} }, t + 5_000 + 200);
    assert.deepEqual(r, toolError('the server did not answer within 1 s'));
    assert.ok(performance.now() - began < 3_000, 'at 200 ms, not at the deadline');
  });

  test("over the link, the holder stops waiting for its tool five seconds before the deadline the ask carries: an ask with 5.2 s left is answered a tool error at 0.2 s", async () => {
    const w = await world();
    const hang: typeof fetch = (_input, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    w.server.deps.credentials = { ...w.server.deps.credentials, fetchFn: hang };
    const began = performance.now();
    const r = await w.vm.link.send('server', { act: 'call', on: 'tool:server/monitoring', deadline: t + 5_000 + 200, session: { id: S4, project: 'clientsite' }, input: { function: 'error_rate', arguments: {} } }, { org: 'bluefin', person: OWEN });
    assert.deepEqual(r, { ok: true, result: toolError('the server did not answer within 1 s') });
    assert.ok(performance.now() - began < 3_000, 'at 200 ms, not two minutes from receipt');
    assert.deepEqual(linkLines(w.server).map((l) => l.answer), ['done']);
  });

  test('with no deadline handed over, the holder stops waiting for its tool five seconds before two minutes from receipt', async () => {
    const hang: typeof fetch = (_input, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    const calls = createRemoteCalls({
      link: { send: async () => ({ ended: 'no answer' }) }, authority: { record: () => {} }, registry: () => SERVER,
      credentials: { env: TOKENS, secretValue: () => undefined, tokens: createNodeToolTokens({}), fetchFn: hang, now: () => t },
      signedIn: () => true, journal: join(scratch, 'limit-receipt.json'), clock: () => t,
    });
    const ask: Ask = { id: 'a-receipt', from: 'vm', org: 'bluefin', person: OWEN, session: { id: S4, project: 'clientsite' }, act: 'call', on: { kind: 'tool', name: 'monitoring', node: 'server' } };
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      let settled = false;
      const r = calls.handler(ask, undefined as never, undefined as never, { function: 'error_rate', arguments: {} });
      void r.then(() => (settled = true));
      await flush();
      mock.timers.tick(DO_MS - 5_000 - 1);
      await flush();
      assert.equal(settled, false, 'still waiting a moment before');
      mock.timers.tick(1);
      assert.deepEqual(await r, toolError('the server did not answer within 115 s'));
    } finally {
      mock.timers.reset();
    }
  });

  test("a project's memory is served the same way: vm's session lists shop's records on server, under a rule for Bluefin's staff", async () => {
    const w = await world();
    const prev = process.env.AVEN_DIR;
    process.env.AVEN_DIR = w.server.dir; // the host's copy of the memory is read from the installation directory
    try {
      assert.deepEqual(await agentCalls(w.vm, S4, 'server/memory-shop', 'records', {}, { speaker: OWEN_CHAT }), { text: NOT_ALLOWED, isError: true }, 'no rule yet');
      allow(w.server, 'bluefin:group:staff call tool:memory-shop');
      assert.deepEqual(await agentCalls(w.vm, S4, 'server/memory-shop', 'records', {}, { speaker: OWEN_CHAT }), { text: '[]', isError: false }, 'shop wrote nothing yet');
    } finally {
      if (prev === undefined) delete process.env.AVEN_DIR;
      else process.env.AVEN_DIR = prev;
    }
    assert.deepEqual(linkLines(w.server).map((l) => [l.on, l.answer, l.by]), [['tool:memory-shop', 'refused', undefined], ['tool:memory-shop', 'done', 'bluefin:group:staff call tool:memory-shop']]);
  });

  test('an ask that carries no function is refused `not allowed` with a sentence for the asker, and nothing reaches the tool\'s server', async () => {
    const w = await world();
    const r = await w.vm.link.send('server', { act: 'call', on: 'tool:server/monitoring', input: { arguments: {} } }, { person: OWEN });
    assert.deepEqual(r, { ended: 'refused: not allowed', why: 'a call carries the function it calls and its arguments: `{ "function", "arguments" }`' });
    assert.deepEqual(w.server.upstream.calls, []);
  });
  test('riskyCallNamesItsApproverTest — "A node that skips the approval": server opens orders to Bluefin\'s nodes, and stray, a member node where Sam signed in, asks to call it — with no approver nothing is called; naming Sam as the approver, it is served', async () => {
    const w = await world();
    // askAs(server, mira, "", Change, ATool(orders), Allow(rule(NodesOf(bluefin), Call, ATool(orders), Forever)))
    allow(w.server, 'nodes:bluefin call tool:orders');
    // join(stray, eve, bluefin, true, idpBluefin); signIn(stray, sam, bluefin)
    const stray = node('stray', STRAY, w.nodes, 'U0EVE');
    await joined(stray, 'bluefin', 'idpBluefin', [['eve', STAFF], ['sam', STAFF]], T0);
    await listed(w.bluefin, [w.server, w.laptop, w.vm, stray]);
    const fakeCall = (approver?: string): Promise<Sent> =>
      stray.link.send('server', { act: 'call', on: 'tool:server/orders', session: { id: S2, project: 'shop' }, input: { function: 'refund', arguments: { order: 'A-3' } }, ...(approver ? { approver } : {}) }, { org: 'bluefin', person: SAM });
    const done = (l: RecordLine): boolean => l.act === 'call' && l.answer === 'done';
    // rogueSend({ ...fakeCall(1, stray, bluefin, s2, sam, orders), approver: "" }); deliverSent(1)
    assert.deepEqual(await fakeCall(), { ended: 'refused: not approved' });
    // hist.done.forall(d => d.ask.act != Call)
    assert.deepEqual(linkLines(w.server).filter(done), []);
    assert.equal(w.server.upstream.calls.length, 0, "nothing reaches the tool's server");
    // rogueSend(fakeCall(2, stray, bluefin, s2, sam, orders)); deliverSent(2)
    assert.deepEqual(await fakeCall(SAM), { ok: true, result: { content: [{ type: 'text', text: 'refund: 3 errors last night' }] } });
    // hist.done.exists(d => d.ask.act == Call and d.ask.from == "stray" and d.ask.approver == "sam")
    assert.deepEqual(linkLines(w.server).filter(done).map((l) => [l.from, l.person, l.approver, l.by]), [['stray', SAM, SAM, 'nodes:bluefin call tool:orders']]);
  });
});

// ── 4.4 the record on both nodes ─────────────────────────────────────────────────────────────────────────

describe('4.4 the record on both nodes: the calling node\'s line and the holder\'s, no input and no result in either', () => {
  test('"A routine\'s call": laptop holds `project:server/shop call tool:notes` and the routine r1 of shop calls notes — one line on each node, with the session and no person', async () => {
    const w = await world();
    allow(w.laptop, 'project:server/shop call tool:notes');
    assert.equal((await agentCalls(w.server, R1, 'laptop/notes', 'search', { q: 'the night' })).isError, false);
    const calls = (n: Node): RecordLine[] => n.records().filter((l) => l.act === 'call');
    assert.deepEqual(calls(w.server).map(({ at: _, ask: __, ...l }) => l), [{ via: 'session', from: 'server', session: R1, act: 'call', on: 'tool:laptop/notes', answer: 'done', by: 'node:laptop' }]);
    // laptop's line as the scenario lists it: the session, no person, the answer and the rule; its thing, the test below.
    assert.deepEqual(calls(w.laptop).map(({ at: _, ask: __, on: ___, ...l }) => l), [{ via: 'link', from: 'server', org: 'bluefin', session: R1, act: 'call', answer: 'done', by: 'project:server/shop call tool:notes' }]);
  });

  test(
    '"A routine\'s call": laptop\'s line names its own tool `tool:notes`, as the scenario writes it',
    async () => {
      const w = await world();
      allow(w.laptop, 'project:server/shop call tool:notes');
      assert.equal((await agentCalls(w.server, R1, 'laptop/notes', 'search', { q: 'the night' })).isError, false);
      assert.deepEqual(linkLines(w.laptop).map((l) => l.on), ['tool:notes']);
    },
  );

  test('"No content": a marker in a call\'s arguments and in its result reaches the agent, and no line of either record, no log line and no journal on either node — served, refused by the check, failed at the tool\'s server, too large, or not approved', async () => {
    const w = await world();
    w.server.upstream.answer = (fn, args) => ({ result: { content: [{ type: 'text', text: `${fn} saw ${JSON.stringify(args)} and ${MARKER}-result` }] } });
    const logged: string[] = [];
    const keep = (...a: unknown[]): void => void logged.push(a.map(String).join(' '));
    const methods = (['log', 'error', 'warn', 'info'] as const).map((k) => mock.method(console, k, keep));
    const call = (): Promise<Said> => agentCalls(w.vm, S4, 'server/monitoring', 'error_rate', { filter: `${MARKER}-argument` }, { speaker: OWEN_CHAT });
    const read: Said[] = [];
    try {
      read.push(await call());
      revoke(w.server, 'bluefin:group:staff call tool:monitoring');
      read.push(await call());
      allow(w.server, 'bluefin:group:staff call tool:monitoring');
      w.server.upstream.answer = () => ({ status: 502 });
      read.push(await call());
      w.server.upstream.answer = () => ({ result: { content: [{ type: 'text', text: `${MARKER}-result `.repeat(10_000) }] } });
      read.push(await call());
      w.server.reg.current = { ...SERVER, tools: SERVER.tools!.map((x) => (x.name === 'monitoring' ? { ...x, risky: true } : x)) };
      read.push(await call());
    } finally {
      for (const m of methods) m.mock.restore();
    }
    assert.match(read[0]!.text, new RegExp(`${MARKER}-argument.*${MARKER}-result`), 'the content went where it goes');
    assert.deepEqual(read.slice(1), [
      { text: NOT_ALLOWED, isError: true },
      { text: 'the server answered HTTP 502', isError: true },
      { text: TOO_LARGE, isError: true },
      { text: NOT_APPROVED, isError: true },
    ]);
    assert.equal(w.server.upstream.calls.length, 3);
    const kept = [JSON.stringify(w.vm.records()), JSON.stringify(w.server.records()), logged.join('\n'), readFileSync(w.vm.deps.journal, 'utf8')];
    assert.equal(kept.some((x) => x.includes(MARKER)), false, 'nowhere kept');
    assert.deepEqual(sessionLines(w.vm).map((l) => [l.answer, l.why]), [['done', undefined], ['refused', NOT_ALLOWED], ['done', undefined], ['refused', TOO_LARGE], ['refused', NOT_APPROVED]], 'one line per call on vm');
    assert.deepEqual(linkLines(w.server).map((l) => [l.answer, l.why]), [['done', undefined], ['refused', undefined], ['done', undefined], ['done', undefined], ['refused', NOT_APPROVED]], 'and on server');
  });

  test('"A risky call from another node": orders is risky on server — vm holds the call for an approval and sends nothing without it; a call that names no approver is answered `not approved` with nothing sent to the tool\'s server; one that names an approver is served when a rule covers the ask, and both lines name the approver', async () => {
    const w = await world();
    allow(w.server, 'bluefin:group:staff call tool:orders');
    const wires = w.vm.wires.length;
    const unapproved = await agentCalls(w.vm, S4, 'server/orders', 'refund', { order: 'A-1' }, { speaker: OWEN_CHAT });
    assert.match(unapproved.text, /^not approved: `tool:server\/orders` is risky, and nobody approved the call/);
    assert.equal(w.vm.wires.length, wires, 'the seam waits: nothing sent');
    // A node's software that skips the approval: server refuses the call that names nobody.
    assert.deepEqual(await w.vm.link.send('server', { act: 'call', on: 'tool:server/orders', session: { id: S4, project: 'clientsite' }, input: { function: 'refund', arguments: { order: 'A-1' } } }, { org: 'bluefin', person: OWEN_CHAT }), { ended: 'refused: not approved' });
    assert.equal(w.server.upstream.calls.length, 0);
    // Approved in the session's conversation by Owen, its owner.
    assert.deepEqual(await agentCalls(w.vm, S4, 'server/orders', 'refund', { order: 'A-1' }, { speaker: OWEN_CHAT, approver: OWEN_CHAT }), { text: 'refund: 3 errors last night', isError: false });
    assert.deepEqual(w.server.upstream.calls.map((c) => [c.fn, c.auth]), [['refund', `Bearer ${TOKENS.ORDERS_TOKEN}`]]);
    const done = (l: RecordLine): boolean => l.answer === 'done' && l.act === 'call';
    assert.deepEqual(sessionLines(w.vm).filter(done).map((l) => [l.session, l.speaker, l.approver, l.by]), [[S4, OWEN_CHAT, OWEN_CHAT, 'node:server']]);
    assert.deepEqual(linkLines(w.server).filter(done).map((l) => [l.session, l.person, l.speaker, l.approver, l.by]), [[S4, OWEN, OWEN_CHAT, OWEN_CHAT, 'bluefin:group:staff call tool:orders']]);
  });
});
