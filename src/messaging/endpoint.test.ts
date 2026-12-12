// The agents' MCP endpoint for people (OpenSpec `agent-mcp-endpoint`), over a real loopback socket: the
// real listener, tool table and service; a scripted engine stands in for the answering turn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { Store } from '../state.js';
import { shadowDriver } from '../chat/shadow/driver.js';
import { loadProjects, type ProjectConfig, type ProjectsRegistry, type RegistryRef } from '../projects.js';
import { createAuthority, type Authority } from '../authority.js';
import type { JsonRpc, SentCall } from '../hosttools.js';
import { log } from '../log.js';
import type { McpTool } from '../mcpprobe.js';
import { createNodeToolTokens, REDACTED, type NodeTool } from '../nodetools.js';
import { proofFor, signInDigest, signInsOf } from '../org/node.js';
import { signinsDir, type Context } from '../org/orgs.js';
import type { Proven } from '../org/proof.js';
import type { RecordLine } from '../record.js';
import { createRemoteCalls, notSignedIn, type RemoteCalls } from '../remotecall.js';
import { rulesAtBoot, type NodeSettings } from '../ruletable.js';
import { DEFAULT_END_MS, parseRule, type Ask, type SignIn } from '../rules.js';
import { createToolServer, notReachable, type RemoteTools, type ToolServer } from '../toolserve.js';
import { SHAPED_ENV, SHAPES } from '../fixtures/hostroutes/today.js';
import { answers, asRecorded, recordedPath } from '../fixtures/messaging/endpointtoday.js';
import { LocalTransport } from './local.js';
import type { NodeLink } from './nodelink.js';
import { parseNodeThing } from './protocol.js';
import { memoryStore } from './transport.js';
import { createMessaging, type MessagingEngine } from './service.js';
import { GROUPS_HEADER, handleEndpoint, personOf, startEndpoint, USER_HEADER, type EndpointDeps } from './endpoint.js';
import { commandLineHelps, endpointGroups, NO_IDENTITY, withEndpointPerson } from './projectpath.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const TOKEN = 'gateway-bearer';
const quiet = { info: () => {}, warn: () => {}, error: () => {} };

async function stand(answer: (question: string) => Promise<string> | string) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-endpoint-'));
  const store = new Store(join(dir, 'state.json'));
  const projects = [
    { slug: 'caldora', repos: ['Org/caldora'], messaging: { accept: ['group:support'], description: 'Orders and payments of caldora' } },
    { slug: 'bluefin-ops', repos: ['Org/ops'], messaging: { accept: ['*'] } },
  ] as unknown as ProjectConfig[];
  const turns: string[] = [];
  const engine = {
    async liveTurn(_d: Any, _c: Any, _m: Any, _t: Any, _key: string, _p: Any, question: string, _a: Any, opts: Any) {
      turns.push(question);
      opts?.onAccepted?.();
      opts?.onStart?.();
      await opts?.onAnswer?.(await answer(question), undefined);
      await opts?.onSettle?.('ok');
    },
    turnOn: () => undefined,
    noteInjection: () => {},
    liveSession: () => undefined,
    sessionFor: async () => ({}),
    isAsk: () => false,
    cancelKey: () => {},
    closeSession: async () => {},
    retireSession: async () => {},
    hasKey: () => false,
  } as unknown as MessagingEngine;
  const local = new LocalTransport(memoryStore(), { installation: 'bluefin' });
  const svc = createMessaging({ installation: 'bluefin', store, reg: { current: { projects } } as unknown as RegistryRef, home: () => undefined, peers: () => ({}), engine, local, shadow: shadowDriver({ dir: join(dir, 'shadow') }), platform: 'slack', driverFor: () => undefined });
  const server = await startEndpoint({ listen: '127.0.0.1:0', token: TOKEN }, { messaging: () => svc }, quiet);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  let id = 0;
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const as = (email: string, groups = 'support') => ({ authorization: `Bearer ${TOKEN}`, [USER_HEADER]: email, [GROUPS_HEADER]: groups });
  const call = async (who: Record<string, string>, name: string, args: Record<string, unknown> = {}) => {
    const r = (await (await post({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }, who)).json()) as Any;
    return { isError: r.result.isError as boolean, data: JSON.parse(r.result.content[0].text) as Any };
  };
  return { server, svc, store, turns, post, as, call, url };
}

test('only the gateway may call: no bearer or a wrong one is 401 with no body, and nothing starts', async () => {
  const s = await stand(() => 'x');
  try {
    for (const h of [{}, { authorization: 'Bearer nope' }, { [USER_HEADER]: 'nora@bluefin.example', [GROUPS_HEADER]: 'support' }]) {
      const r = await s.post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { target: 'caldora', text: 'q' } } }, h as Record<string, string>);
      assert.equal(r.status, 401);
      assert.equal(await r.text(), '');
    }
    assert.equal((await fetch(s.url, { headers: { authorization: `Bearer ${TOKEN}` } })).status, 405, 'no event stream');
    assert.equal(s.store.messagingTasks().in.length, 0);
    assert.equal(s.turns.length, 0);
  } finally {
    s.server.close();
  }
});

test('the handshake and the tool table: four tools, the same names as the agents’ own', async () => {
  const s = await stand(() => 'x');
  try {
    const who = s.as('nora@bluefin.example');
    const init = (await (await s.post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a-client', version: '1' } } }, who)).json()) as Any;
    assert.equal(init.result.serverInfo.name, 'coach-aven-agents');
    assert.deepEqual(init.result.capabilities, { tools: {} });
    assert.equal((await s.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, who)).status, 202);
    const list = (await (await s.post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, who)).json()) as Any;
    assert.deepEqual(list.result.tools.map((t: Any) => t.name), ['agents', 'send_message', 'get_task', 'cancel_task']);
    assert.ok(list.result.tools[1].inputSchema.properties.waitSeconds && list.result.tools[2].inputSchema.properties.waitSeconds);
  } finally {
    s.server.close();
  }
});

test('a full round: the person lists the agents that accept them, asks with waitSeconds and reads the answer; nobody else reads the task', async () => {
  const s = await stand(async () => {
    await new Promise((r) => setTimeout(r, 30));
    return '12 orders failed yesterday.';
  });
  try {
    const nora = s.as('Nora@Bluefin.example', 'Support, finance');
    const agents = await s.call(nora, 'agents');
    assert.deepEqual(agents.data.agents.map((a: Any) => a.name), ['bluefin/caldora'], 'the project that accepts only `*` is not shown to a person');
    const sent = await s.call(nora, 'send_message', { target: 'caldora', text: 'How many orders failed yesterday?', waitSeconds: 20 });
    assert.equal(sent.isError, false);
    assert.equal(sent.data.state, 'completed', 'the call was held until the answer');
    assert.equal(sent.data.last.text, '12 orders failed yesterday.');
    assert.match(s.turns[0]!, /^\[Request from a person\]\nFrom: nora@bluefin\.example, /);
    const again = await s.call(nora, 'get_task', { taskId: sent.data.taskId });
    assert.equal(again.data.last.text, '12 orders failed yesterday.');
    const other = await s.call(s.as('owen@bluefin.example'), 'get_task', { taskId: sent.data.taskId });
    assert.equal(other.isError, true);
    assert.match(other.data.error, /no task .* of yours here/);
    const outsider = await s.call(s.as('guest@elsewhere.example', 'sales'), 'send_message', { target: 'caldora', text: 'q' });
    assert.match(outsider.data.error, /no agent "caldora" here accepts tasks from you; agents that do: none/);
  } finally {
    s.server.close();
  }
});

test('the person is the one in the headers: an input naming someone else is ignored, and no identity is a tool error that creates nothing', async () => {
  const s = await stand(() => 'ok');
  try {
    const sent = await s.call(s.as('nora@bluefin.example'), 'send_message', { target: 'caldora', text: 'q', user: 'owen@bluefin.example', email: 'owen@bluefin.example', from: 'user:owen@bluefin.example', waitSeconds: 5 });
    assert.equal(s.store.messagingTasks().in[0]!.from, 'user:nora@bluefin.example');
    assert.equal(sent.data.state, 'completed');
    const none = await s.call({ authorization: `Bearer ${TOKEN}` }, 'send_message', { target: 'caldora', text: 'q' });
    assert.equal(none.isError, true);
    assert.match(none.data.error, /gateway sent no identity/);
    assert.equal(s.store.messagingTasks().in.length, 1);
    assert.deepEqual(personOf({ [USER_HEADER]: ' nora@bluefin.example ', [GROUPS_HEADER]: 'a, b,,c ' }), { email: 'nora@bluefin.example', groups: ['a', 'b', 'c'] });
  } finally {
    s.server.close();
  }
});

test('before the service has started the endpoint answers 503; other paths are 404; the docs name the headers the code trusts', async () => {
  const auth = { authorization: `Bearer ${TOKEN}` };
  assert.equal((await handleEndpoint('POST', '/mcp', auth, '{}', { token: TOKEN, messaging: () => undefined })).status, 503);
  assert.equal((await handleEndpoint('POST', '/other', auth, '{}', { token: TOKEN, messaging: () => undefined })).status, 404);
  assert.equal((await handleEndpoint('POST', '/mcp', auth, '{}', { token: '', messaging: () => undefined })).status, 401, 'an empty token refuses everyone');
  const doc = readFileSync(new URL('../../docs/runtime-config.md', import.meta.url), 'utf8').toLowerCase();
  for (const h of [USER_HEADER, GROUPS_HEADER]) assert.ok(doc.includes(h), `docs/runtime-config.md names ${h}`);
});

test('a bind beyond loopback is said out loud; a loopback one is not', async () => {
  const lines: string[] = [];
  const log = { info: () => {}, warn: (l: string) => void lines.push(l), error: () => {} };
  const wide = await startEndpoint({ listen: '0.0.0.0:0', token: TOKEN }, { messaging: () => undefined }, log);
  wide.close();
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /bound to 0\.0\.0\.0, not loopback/);
  const local = await startEndpoint({ listen: '0', token: TOKEN }, { messaging: () => undefined }, log);
  local.close();
  assert.equal(lines.length, 1);
});

// ── a project's path (OpenSpec shared-tools 6.1–6.4, 6.6; agent-mcp-endpoint) ──────────────────────────────────────
// A person's own client at `/mcp/<slug>`: the real endpoint and the real tool server (toolserve.ts) over a fake tool
// server, the real authority over a scratch installation directory with its record, and the sign-ins as org/node.ts
// keeps them on disk. Owen (laptop's operator), Nora and Sam of Bluefin on `laptop`; Mira, server's operator, on
// `server`. Another node's tool reaches the tool server's injected `remote`: the kept answer, and its call — which
// records what it was asked and answers `not reachable yet`, as the plane does until the link carries calls, or goes
// to remotecall.ts' calling side over `linkTo`, a stand-in for the link and the holder where a scenario needs the
// holder's decision (those scenarios say so in their names).

const T0 = Date.parse('2026-12-10T14:00:00Z');
const HOUR = 3_600_000;
const MARK = 'MARKER-41c7';
const BLUEFIN_ID = 'bluefin-org-id';
/** What Bluefin's provider says of each person's groups, as a verified proof carries it. */
const GROUPS: Record<string, string[]> = { 'owen@bluefin.example': ['staff', 'operators'], 'nora@bluefin.example': ['staff'], 'sam@bluefin.example': ['staff'], 'mira@bluefin.example': ['staff', 'operators'] };
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a-terminal', version: '1' } } };

const NOTES: NodeTool = { name: 'notes', url: 'https://notes.example/mcp', headers: { authorization: 'Bearer ${NOTES_TOKEN}' }, risky: false };
const PAYMENTS: NodeTool = { name: 'payments', url: 'https://payments.example/mcp', risky: true };
const SEARCH: McpTool = { name: 'search', description: 'search the notes', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } };
const FUNCTIONS: Record<string, McpTool[]> = {
  'notes.example': [SEARCH],
  'payments.example': [{ name: 'charge', inputSchema: { type: 'object' } }],
  'status.example': [{ name: 'check', inputSchema: { type: 'object' } }],
};
/** What `server` answered it opens, as laptop keeps it (the catalogue). */
const KEPT: Record<string, { risky?: true; functions: McpTool[] }> = {
  'server/monitoring': { functions: [{ name: 'error_rate', description: 'errors per minute', inputSchema: { type: 'object' } }] },
  'server/orders': { risky: true, functions: [{ name: 'refund', inputSchema: { type: 'object' } }] },
  'laptop/notes': { functions: [SEARCH] },
};

/** The node's own tools' servers as one fake `fetch`, by host: each lists its functions and answers a call with what it was sent, and how. */
function toolServers(functions: Record<string, McpTool[]> = FUNCTIONS) {
  const sent: { host: string; method: string; body: JsonRpc }[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const host = new URL(String(url)).host;
    const headers = Object.fromEntries(new Headers(init?.headers));
    const m = JSON.parse(String(init?.body)) as JsonRpc;
    sent.push({ host, method: String(m.method), body: m });
    if (m.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18' } });
    if (m.method === 'notifications/initialized') return new Response('', { status: 202 });
    if (m.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: m.id, result: { tools: functions[host] ?? [] } });
    return Response.json({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `${String(m.params?.name)} ran with ${JSON.stringify(m.params?.arguments)}; you sent ${headers.authorization}` }] } });
  }) as typeof fetch;
  return { fetchFn, sent, calls: () => sent.filter((s) => s.method === 'tools/call') };
}

type Carry = RemoteTools['call'];
/** Another node's tools as this node keeps them, and their calls: each recorded, then handed to `carry`, else `not reachable yet`. */
function otherNodes(carry?: Carry) {
  const asked: { tool: string; fn: string; args: unknown; sent?: SentCall }[] = [];
  const remote: RemoteTools = {
    functions: async (node, name) => KEPT[`${node}/${name}`]?.functions ?? [],
    risky: (node, name) => KEPT[`${node}/${name}`]?.risky === true,
    call: async (node, name, fn, args, limit, project, sent) => {
      asked.push({ tool: `${node}/${name}`, fn, args, ...(sent ? { sent } : {}) });
      return carry ? carry(node, name, fn, args, limit, project, sent) : notReachable(`${node}/${name}`);
    },
  };
  return { remote, asked };
}

interface Installation {
  name: string;
  dir: string;
  reg: { current: ProjectsRegistry };
  clock: { now: number };
  authority: Authority;
  /** Whether its people's endpoint listens on loopback: what the endpoint and the node's organisations both read. */
  loopback: { on: boolean };
  bluefin: Context;
  /** The record's lines, without the rule edits a scenario's setup writes (`change`, via `cli`). */
  lines(): RecordLine[];
  allow(rule: string): void;
  revoke(rule: string): void;
  /** A sign-in kept as org/node.ts keeps one: made at the command line (`cli`) or for a chat identity. */
  signIn(forWho: string, person: string, until: number): void;
  /** The endpoint's deps over this node, with the plane's one tool server. */
  endpoint(tools: ToolServer): EndpointDeps;
}

/**
 * A node with RULES=1 that holds Bluefin: its authority over a scratch installation directory, its own tools, its
 * web chat's operator. Its organisations answer as the plane's will: a project's organisation from the registry, and
 * the sign-ins it verified for itself — each in force, a command line's by its e-mail, a chat's by its identity (the
 * part organisation-membership 5.5 builds) — with the endpoint's person where shared-tools D18 lets them count.
 */
function installation(name: string, projects: ProjectConfig[], tools: NodeTool[], operator?: string): Installation {
  const dir = mkdtempSync(join(tmpdir(), `aven-projectpath-${name}-`));
  const env = { AVEN_DIR: dir };
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {} }));
  const store = new Store(join(dir, 'state.json'));
  const settings: NodeSettings = { installation: name, surfaces: [{ name: 'web', home: name, operators: (u) => u === operator }], operatorControls: false, contexts: [{ org: 'bluefin', operators: 'operators', since: 0 }] };
  const rules = rulesAtBoot(true, store, settings, env)!;
  const reg = { current: { projects, ...(tools.length ? { tools } : {}) } as ProjectsRegistry };
  const clock = { now: T0 };
  const loopback = { on: true };
  const bluefin = { name: 'bluefin', id: BLUEFIN_ID, key: BLUEFIN_ID, entry: {}, admission: {}, at: '2026-12-01T10:00:00.000Z' } as unknown as Context;
  const kept = () => signInsOf('bluefin', { dir });
  const own = (): SignIn[] => kept().filter((s) => s.until > clock.now).map((s) => ({ person: s.for === 'cli' ? s.person : s.for, groups: GROUPS[s.person] ?? [] }));
  const authority = createAuthority({
    settings, registry: () => reg.current, state: store, journal: rules.journal, record: rules.record, clock: () => clock.now, tz: 'UTC', people: endpointGroups,
    link: { nodes: () => ['laptop', 'server'], peer: () => false }, // both proved themselves: a rule may name the other's project
    organisations: {
      holds: (o) => o === 'bluefin',
      member: () => false, // another node is a member only for the one ask whose admission the link checked (`proving`)
      projectOrg: (p) => (p.node === undefined || p.node === name ? (reg.current.projects.find((x) => x.slug === p.name)?.organisation ?? '') : ''),
      validSignIns: (b, o, n) => (b === name && n === name && o === 'bluefin' ? withEndpointPerson(own(), kept(), loopback.on, clock.now) : []),
    },
  });
  const change = (op: 'allow' | 'revoke', text: string): void => {
    const r = parseRule(text, clock.now, 'UTC');
    assert.ok(!('error' in r), text);
    const v = authority.change({ id: randomUUID(), from: name, person: 'cli', speaker: 'cli', act: 'change', on: r.on, edit: op === 'allow' ? { allow: r } : { revoke: r } }, 'cli');
    assert.ok(v.ok, `${op} ${text}: ${v.ok ? '' : v.why}`);
  };
  return {
    name, dir, reg, clock, authority, loopback, bluefin,
    lines() {
      const d = join(dir, 'record');
      const all = existsSync(d) ? readdirSync(d).sort().flatMap((f) => readFileSync(join(d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecordLine)) : [];
      return all.filter((l) => l.act !== 'change');
    },
    allow: (text) => change('allow', text),
    revoke: (text) => change('revoke', text),
    signIn(forWho, person, until) {
      const d = signinsDir(dir, 'bluefin');
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, `${signInDigest(forWho, person)}.json`), JSON.stringify({ v: 1, for: forWho, person, until, proof: { v: 1, org: BLUEFIN_ID, salt: 'salt', first: `id-token-of-${person}` } }));
    },
    endpoint: (tools) => ({
      token: TOKEN,
      messaging: () => undefined,
      get loopback() {
        return loopback.on;
      },
      projects: { registry: () => reg.current, authority, tools, signIns: (org) => signInsOf(org, { dir }), clock: () => clock.now },
    }),
  };
}

/** The plane's one tool server over a node's registry: its own tools with their credential, another node's through `remote`. */
const toolServerOf = (n: Installation, fetchFn: typeof fetch, remote: RemoteTools): ToolServer =>
  createToolServer({ registry: () => n.reg.current, credentials: { env: { NOTES_TOKEN: MARK }, secretValue: () => undefined, tokens: createNodeToolTokens({}, fetchFn), fetchFn }, remote });

const caldora = (extra: Partial<ProjectConfig> = {}): ProjectConfig =>
  ({ slug: 'caldora', repos: ['Bluefin/caldora'], organisation: 'bluefin', tools: ['notes', 'server/monitoring'], messaging: { accept: ['user:owen@bluefin.example', 'user:nora@bluefin.example', 'user:eve@bluefin.example', 'group:support'] }, ...extra }) as ProjectConfig;

/** Owen's `laptop`: caldora plugs in `notes` (its own) and `server/monitoring`; `ops` accepts Nora and plugs in nothing. */
function laptop(o: { caldora?: Partial<ProjectConfig>; tools?: NodeTool[]; carry?: Carry } = {}) {
  const ops = { slug: 'ops', repos: ['Bluefin/ops'], organisation: 'bluefin', messaging: { accept: ['user:nora@bluefin.example'] } } as ProjectConfig;
  const n = installation('laptop', [caldora(o.caldora), ops], o.tools ?? [NOTES], 'owen@bluefin.example');
  const w = toolServers();
  const other = otherNodes(o.carry);
  const tools = toolServerOf(n, w.fetchFn, other.remote);
  return { n, w, other, tools, d: n.endpoint(tools) };
}

const as = (email: string, groups?: string): Record<string, string> => ({ authorization: `Bearer ${TOKEN}`, [USER_HEADER]: email, ...(groups ? { [GROUPS_HEADER]: groups } : {}) });

/** A person's own client on one project's path, through `handleEndpoint`. */
function client(d: EndpointDeps, slug: string, headers: Record<string, string>) {
  let id = 1;
  const post = (body: unknown) => handleEndpoint('POST', `/mcp/${slug}`, headers, JSON.stringify(body), d);
  const result = async (body: unknown): Promise<Any> => {
    const r = await post(body);
    assert.equal(r.status, 200, `${r.status} ${r.body}`);
    return (JSON.parse(r.body) as { result: Any }).result;
  };
  return {
    post,
    init: () => post(INIT),
    list: async (): Promise<string[]> => ((await result({ jsonrpc: '2.0', id: ++id, method: 'tools/list' })).tools as { name: string }[]).map((t) => t.name),
    call: async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> => {
      const r = await result({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });
      return { text: r.content[0].text as string, isError: r.isError === true };
    },
  };
}

const NOT_SERVED = { status: 404, body: '', headers: {} };
const line = (l: RecordLine) => [l.act, l.on, l.session ?? null, l.person ?? null, l.speaker ?? null, l.answer, l.by ?? null];

test('Scenario: Today\'s installation — no project has a `tools` field: with a project\'s path wired over the prod- and home-shaped registries, every path answers byte for byte as recorded before it existed (`/mcp/caldora` with no bearer, a wrong one, the right one with and without `x-mcp-user`: 404 with no body), and nothing of the rules or the tools is touched', async (t) => {
  t.mock.method(log, 'warn', () => {});
  t.mock.method(log, 'error', () => {});
  const recorded = readFileSync(recordedPath, 'utf8');
  assert.equal(asRecorded(await answers()), recorded, 'the endpoint as the runtime starts it today');
  for (const shape of SHAPES) {
    const reg = loadProjects(new URL(`../fixtures/projects/${shape}/registry.json`, import.meta.url).pathname, SHAPED_ENV[shape]);
    assert.equal(reg.projects.some((p) => p.tools !== undefined), false);
    const touched: string[] = [];
    const nothing = (what: string) => new Proxy({}, { get: (_t, k) => (touched.push(`${what}.${String(k)}`), () => assert.fail(`${what}.${String(k)}`)) });
    const projects = { registry: () => reg, authority: nothing('authority') as Authority, tools: nothing('tools') as ToolServer, signIns: () => (touched.push('signIns'), []) };
    for (const loopback of [true, false]) assert.equal(asRecorded(await answers({ projects, loopback })), recorded, `${shape}, loopback ${loopback}`);
    assert.deepEqual(touched, []);
  }
});

test('Scenario: Owen\'s client — `caldora` on laptop plugs in `notes` and `server/monitoring` and accepts Owen: the handshake is answered and the server lists caldora\'s functions; the handshake is the session\'s `open`, and the header\'s groups count for an accept list\'s group', async () => {
  const { n, d } = laptop();
  const owen = client(d, 'caldora', as('owen@bluefin.example'));
  const init = await owen.init();
  assert.equal(init.status, 200);
  assert.deepEqual(JSON.parse(init.body), { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'coach-aven-project', version: '1.0.0' } } });
  assert.deepEqual(await owen.list(), ['notes_search', 'monitoring_error_rate']);
  assert.deepEqual(n.lines().map(line), [['open', 'project:caldora', 'mcp:owen@bluefin.example:caldora', 'mcp:owen@bluefin.example', 'mcp:owen@bluefin.example', 'done', 'mcp:owen@bluefin.example open project:caldora']]);
  // `group:support` on the accept list: Sam, whom the gateway puts in `Support`, is accepted; in `sales` he is not.
  assert.equal((await client(d, 'caldora', as('Sam@Bluefin.example', 'Support, sales')).init()).status, 200);
  assert.deepEqual(n.lines().at(-1)!.by, 'mcp:group:support open project:caldora');
  assert.deepEqual(await client(d, 'caldora', as('sam@bluefin.example', 'sales')).init(), NOT_SERVED);
});

test('Scenario: An unknown project and a refusal look the same — Nora, whom caldora does not accept, at `/mcp/caldora` and at `/mcp/no-such-project`, and at `ops`, which accepts her and has no `tools` field: each 404 with no body, as a path the endpoint does not serve; status, headers and body byte for byte, and behind them the same work and the same refused `open`', async () => {
  const { n, tools, d } = laptop({ caldora: { messaging: { accept: ['user:owen@bluefin.example'] } } as Partial<ProjectConfig> });
  // What each request asks of the authority, the tool server, the registry and the sign-ins: the same for the three, so
  // the time to the 404 does not tell them apart either.
  const work: string[] = [];
  const spy = <T extends object>(what: string, x: T): T =>
    new Proxy(x, { get: (o, k) => (typeof Reflect.get(o, k) === 'function' ? (...a: unknown[]) => (work.push(`${what}.${String(k)}`), (Reflect.get(o, k) as (...a: unknown[]) => unknown).apply(o, a)) : Reflect.get(o, k)) });
  const p = d.projects!;
  const spied: EndpointDeps = { ...d, projects: { ...p, registry: () => (work.push('registry'), p.registry()), authority: spy('authority', n.authority), tools: spy('tools', tools), signIns: (org) => (work.push('signIns'), p.signIns(org)) } };
  const nora = as('nora@bluefin.example', 'staff');
  const paths = ['/mcp/caldora', '/mcp/no-such-project', '/mcp/ops'];
  for (const body of [INIT, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'notes_search', arguments: {} } }]) {
    const unserved = JSON.stringify(await handleEndpoint('POST', '/other', nora, JSON.stringify(body), d));
    const did: string[][] = [];
    for (const path of paths) {
      work.length = 0;
      assert.equal(JSON.stringify(await handleEndpoint('POST', path, nora, JSON.stringify(body), spied)), unserved, path);
      did.push([...work]);
    }
    assert.equal(unserved, JSON.stringify(NOT_SERVED));
    assert.ok(did[0]!.includes('authority.check') && did[0]!.includes('authority.record'), did[0]!.join(' '));
    assert.deepEqual(did, [did[0], did[0], did[0]], 'the same work at each path');
  }
  // Behind the answer, the record: each path refused her `open` at each request, the project there or not.
  const refusedOpen = (slug: string) => ['open', `project:${slug}`, `mcp:nora@bluefin.example:${slug}`, 'mcp:nora@bluefin.example', 'mcp:nora@bluefin.example', 'refused', null];
  assert.deepEqual(n.lines().map(line), Array(3).fill(['caldora', 'no-such-project', 'ops'].map(refusedOpen)).flat());
});

test('Scenario: Acceptance withdrawn — the operator takes Nora off caldora\'s accept list and reloads while her client is connected: her next request is 404; a later admission that passes leaves no line, the refused one is a refused `open`', async () => {
  const { n, d } = laptop();
  const nora = client(d, 'caldora', as('nora@bluefin.example'));
  assert.equal((await nora.init()).status, 200);
  assert.deepEqual(await nora.list(), ['notes_search', 'monitoring_error_rate']);
  n.reg.current = { ...n.reg.current, projects: n.reg.current.projects.map((p) => (p.slug === 'caldora' ? caldora({ messaging: { accept: ['user:owen@bluefin.example'] } } as Partial<ProjectConfig>) : p)) }; // `/aven reload`
  assert.deepEqual(await nora.post({ jsonrpc: '2.0', id: 9, method: 'tools/list' }), NOT_SERVED);
  assert.deepEqual(n.lines().map((l) => [l.act, l.session, l.answer]), [['open', 'mcp:nora@bluefin.example:caldora', 'done'], ['open', 'mcp:nora@bluefin.example:caldora', 'refused']]);
});

test('every request is admitted afresh, whatever it carries: a ping, a notification and an empty batch are answered while caldora accepts Nora, with no line; once it does not, each is 404 and leaves its refused `open`', async () => {
  const { n, d } = laptop();
  const nora = client(d, 'caldora', as('nora@bluefin.example'));
  const bodies = [{ jsonrpc: '2.0', id: 7, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, []];
  assert.deepEqual(await Promise.all(bodies.map(async (b) => (await nora.post(b)).status)), [200, 202, 202]);
  assert.deepEqual(n.lines(), [], 'an admission that passes, outside the handshake, leaves no line');
  n.reg.current = { ...n.reg.current, projects: n.reg.current.projects.map((p) => (p.slug === 'caldora' ? caldora({ messaging: { accept: ['user:owen@bluefin.example'] } } as Partial<ProjectConfig>) : p)) }; // `/aven reload`
  for (const b of bodies) assert.deepEqual(await nora.post(b), NOT_SERVED, JSON.stringify(b));
  assert.deepEqual(n.lines().map((l) => [l.act, l.session, l.answer]), Array(3).fill(['open', 'mcp:nora@bluefin.example:caldora', 'refused']));
});

test('Scenario: Identity missing — the right bearer and no `x-mcp-user` (or none usable): the handshake is answered, the list is empty, a call reads that the gateway sent no identity — at `/mcp/caldora` byte for byte as at `/mcp/no-such-project`; nothing is asked, listed or recorded', async () => {
  const { n, w, other, d } = laptop();
  const bearerOnly: Record<string, string> = { authorization: `Bearer ${TOKEN}` };
  for (const headers of [bearerOnly, { ...bearerOnly, [USER_HEADER]: 'nora', [GROUPS_HEADER]: 'support' }]) {
    const at = (slug: string) => client(d, slug, headers);
    for (const slug of ['caldora', 'no-such-project']) {
      assert.equal((await at(slug).init()).status, 200);
      assert.deepEqual(await at(slug).list(), []);
      assert.deepEqual(await at(slug).call('notes_search', { q: 'refunds' }), { text: NO_IDENTITY, isError: true });
    }
    for (const body of [INIT, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'notes_search', arguments: {} } }]) {
      assert.equal(JSON.stringify(await at('caldora').post(body)), JSON.stringify(await at('no-such-project').post(body)), 'nothing tells whether caldora exists');
    }
  }
  assert.match(NO_IDENTITY, /gateway sent no identity/);
  assert.deepEqual([n.lines(), w.sent, other.asked], [[], [], []]);
});

test('Scenario: Without the bearer — no bearer, or a wrong one, at `/mcp/caldora`, which has a `tools` field, and at `/mcp/no-such-project`: the same 401, and nothing of the rules, the tools or the sign-ins is read', async () => {
  const { n, tools, d } = laptop();
  const touched: string[] = [];
  const spy = <T extends object>(what: string, x: T): T => new Proxy(x, { get: (o, k) => (touched.push(`${what}.${String(k)}`), Reflect.get(o, k)) });
  const spied: EndpointDeps = { ...d, projects: { ...d.projects!, authority: spy('authority', n.authority), tools: spy('tools', tools), signIns: (org) => (touched.push('signIns'), []) } };
  for (const headers of [{}, { authorization: 'Bearer nope' }, { [USER_HEADER]: 'owen@bluefin.example' }, { authorization: 'Bearer nope', [USER_HEADER]: 'owen@bluefin.example' }]) {
    for (const method of ['POST', 'GET']) {
      const a = await handleEndpoint(method, '/mcp/caldora', headers, JSON.stringify(INIT), spied);
      assert.deepEqual(a, { status: 401, body: '', headers: { 'www-authenticate': 'Bearer' } });
      assert.equal(JSON.stringify(await handleEndpoint(method, '/mcp/no-such-project', headers, JSON.stringify(INIT), spied)), JSON.stringify(a));
    }
  }
  assert.deepEqual(touched, []);
  assert.deepEqual(n.lines(), []);
});

test('Scenario: A client that holds the bearer — the endpoint listens on 127.0.0.1 on Owen\'s own laptop and his `.mcp.json` sends the bearer and `x-mcp-user`: served as through a gateway', async () => {
  const { n, w, d } = laptop();
  n.allow('mcp:owen@bluefin.example call node');
  const server = await startEndpoint({ listen: '127.0.0.1:0', token: TOKEN }, { messaging: d.messaging, projects: d.projects! }, quiet);
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/caldora`;
    // `.mcp.json`: { "mcpServers": { "caldora": { "type": "http", "url": url, "headers": { "Authorization": "Bearer ${AGENT_MCP_TOKEN}", "x-mcp-user": "owen@bluefin.example" } } } }
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${TOKEN}`, 'x-mcp-user': 'owen@bluefin.example' };
    const post = async (body: unknown) => (await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })) as Response;
    const init = await post(INIT);
    assert.equal(init.status, 200);
    assert.equal(((await init.json()) as Any).result.serverInfo.name, 'coach-aven-project');
    assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    assert.deepEqual(((await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()) as Any).result.tools.map((t: Any) => t.name), ['notes_search', 'monitoring_error_rate']);
    const called = (await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'notes_search', arguments: { q: 'refunds' } } })).json()) as Any;
    assert.deepEqual(called.result, { content: [{ type: 'text', text: `search ran with {"q":"refunds"}; you sent ${REDACTED}` }] }, 'the node\'s credential went to the tool\'s server and comes back redacted');
    // As through a gateway: the same list at a listener the gateway calls.
    assert.deepEqual(await client({ ...d, loopback: false }, 'caldora', as('owen@bluefin.example')).list(), ['notes_search', 'monitoring_error_rate']);
    assert.equal(w.calls().length, 1);
  } finally {
    server.close();
  }
});

test('Scenario: One session for two terminals — Owen runs `allow session:mcp:nora@bluefin.example:caldora call tool:notes for 1h`: Nora\'s calls from both terminals are covered until it ends, and no other person\'s client is', async () => {
  const { n, d } = laptop();
  n.allow('session:mcp:nora@bluefin.example:caldora call tool:notes for 1h');
  const first = client(d, 'caldora', as('nora@bluefin.example'));
  const second = client(d, 'caldora', as('Nora@Bluefin.example', 'staff'));
  await first.init();
  await second.init();
  assert.equal((await first.call('notes_search', { q: 'refunds' })).isError, false);
  assert.equal((await second.call('notes_search', { q: 'invoices' })).isError, false);
  const eve = client(d, 'caldora', as('eve@bluefin.example'));
  assert.deepEqual(await eve.call('notes_search'), { text: "not allowed: no rule lets this session call `tool:notes`. One of this node's operators can allow it: `allow project:caldora call tool:notes` lets every session of `caldora` call it", isError: true });
  n.clock.now = T0 + HOUR;
  assert.equal((await second.call('notes_search')).isError, true, 'the rule ended');
  const calls = n.lines().filter((l) => l.act === 'call');
  assert.deepEqual(calls.map((l) => [l.session, l.answer, l.by ?? null]), [
    ['mcp:nora@bluefin.example:caldora', 'done', 'session:mcp:nora@bluefin.example:caldora call tool:notes'],
    ['mcp:nora@bluefin.example:caldora', 'done', 'session:mcp:nora@bluefin.example:caldora call tool:notes'],
    ['mcp:eve@bluefin.example:caldora', 'refused', null],
    ['mcp:nora@bluefin.example:caldora', 'refused', null],
  ]);
});

test('Scenario: Nothing kept but the record — Nora\'s client connects to `/mcp/caldora` and calls one function: no sandbox, chat or turn; state.json, queue.jsonl and the usage records as they were; the record holds an `open` line and a `call` line, each naming Nora as person and as speaker', async () => {
  const { n, d } = laptop();
  n.allow('project:caldora call tool:notes');
  const files = (): Record<string, string> => {
    const out: Record<string, string> = {};
    const walk = (dir: string, rel: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(join(dir, e.name), r);
        else out[r] = readFileSync(join(dir, e.name), 'utf8');
      }
    };
    walk(n.dir, '');
    return out;
  };
  const prev = process.env.AVEN_DIR;
  process.env.AVEN_DIR = n.dir; // whatever reads the installation directory by default reads this one
  try {
    const before = files();
    const nora = client(d, 'caldora', as('nora@bluefin.example'));
    assert.equal((await nora.init()).status, 200);
    assert.equal((await nora.call('notes_search', { q: 'refunds' })).isError, false);
    const after = files();
    const changed = Object.keys(after).filter((f) => after[f] !== before[f]);
    assert.equal(changed.length, 1, `one file changed: ${changed.join(', ')}`);
    assert.match(changed[0]!, /^record\//, 'the record');
    assert.ok(after[changed[0]!]!.startsWith(before[changed[0]!] ?? ''), 'only appended to');
    assert.deepEqual(Object.keys(after).filter((f) => /^(queue\.jsonl|usage\/|drafts\/|shadow\/|sandbox)/.test(f)), []);
    assert.deepEqual(n.lines().map((l) => [l.act, l.on, l.via, l.session, l.person, l.speaker, l.answer]), [
      ['open', 'project:caldora', 'session', 'mcp:nora@bluefin.example:caldora', 'mcp:nora@bluefin.example', 'mcp:nora@bluefin.example', 'done'],
      ['call', 'tool:notes', 'session', 'mcp:nora@bluefin.example:caldora', 'mcp:nora@bluefin.example', 'mcp:nora@bluefin.example', 'done'],
    ]);
    assert.ok(!JSON.stringify(n.lines()).includes('refunds'), 'no argument in the record');
  } finally {
    if (prev === undefined) delete process.env.AVEN_DIR;
    else process.env.AVEN_DIR = prev;
  }
});

test('Scenario: Never nobody\'s — Owen runs `allow session:mcp:nora@bluefin.example:caldora call tool:notes` with no end: the session is Nora\'s, so the rule lasts thirty minutes, as for any session a person owns', async () => {
  const { n, d } = laptop();
  const session = 'mcp:nora@bluefin.example:caldora';
  assert.equal(n.authority.facts(T0).owner({ kind: 'session', name: session }), 'mcp:nora@bluefin.example');
  n.allow(`session:${session} call tool:notes`);
  const rule = n.authority.table(T0).find((r) => 'from' in r.who && r.who.from.name === session);
  assert.equal(rule?.until, T0 + DEFAULT_END_MS);
  const nora = client(d, 'caldora', as('nora@bluefin.example'));
  n.clock.now = T0 + DEFAULT_END_MS - 1;
  assert.equal((await nora.call('notes_search')).isError, false);
  n.clock.now = T0 + DEFAULT_END_MS;
  assert.deepEqual(await nora.call('notes_search'), { text: "not allowed: no rule lets this session call `tool:notes`. One of this node's operators can allow it: `allow project:caldora call tool:notes` lets every session of `caldora` call it", isError: true });
});

test('Scenario: What Owen\'s agent sees — caldora says `"tools": ["notes", "server/monitoring"]` and has a `sources` block and an `mcp` entry `tracker`: Owen\'s client lists `notes_search` and `monitoring_error_rate`, and nothing of `host`, `sources` or `tracker`', async () => {
  const { d, w } = laptop({ caldora: { sources: { youtrack: { url: 'https://yt.example', projects: ['CAL'] } }, mcp: [{ name: 'tracker', url: 'https://tracker.example/mcp' }] } as Partial<ProjectConfig> });
  const r = await client(d, 'caldora', as('owen@bluefin.example')).post({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const tools = (JSON.parse(r.body) as Any).result.tools;
  assert.deepEqual(tools, [
    { name: 'notes_search', description: 'search the notes', inputSchema: SEARCH.inputSchema },
    { name: 'monitoring_error_rate', description: 'errors per minute', inputSchema: { type: 'object' } },
  ]);
  assert.ok(!/brain_history|send_message|propose_change|tracker|"sources/.test(r.body));
  assert.deepEqual(w.sent.map((s) => s.host), ['notes.example', 'notes.example', 'notes.example'], 'only the plugged tool\'s server is asked, for its list');
});

test('Scenario: A risky tool is not listed — caldora also plugs in `server/orders`, which server\'s kept answer marks risky: no function of `orders` is listed', async () => {
  const { d } = laptop({ caldora: { tools: ['notes', 'server/monitoring', 'server/orders'] } });
  assert.deepEqual(await client(d, 'caldora', as('owen@bluefin.example')).list(), ['notes_search', 'monitoring_error_rate']);
});

test('Scenario: One name from two tools — caldora plugs in `notes`, with a function `index_add`, and `notes_index`, with `add`: `notes_index_add` is listed for neither, and a call of it is refused naming neither tool; a name no client takes likewise', async () => {
  const NOTES_INDEX: NodeTool = { name: 'notes_index', url: 'https://index.example/mcp', risky: false };
  const w = toolServers({ 'notes.example': [SEARCH, { name: 'index_add' }, { name: 'export csv' }], 'index.example': [{ name: 'add' }, { name: 'rebuild' }] });
  const n = installation('laptop', [caldora({ tools: ['notes', 'notes_index'] })], [NOTES, NOTES_INDEX], 'owen@bluefin.example');
  const d = n.endpoint(toolServerOf(n, w.fetchFn, otherNodes().remote));
  n.allow('project:caldora call node');
  const owen = client(d, 'caldora', as('owen@bluefin.example'));
  assert.deepEqual(await owen.list(), ['notes_search', 'notes_index_rebuild']);
  const twice = await owen.call('notes_index_add', { text: 'a' });
  assert.equal(twice.isError, true);
  assert.match(twice.text, /^not served: two of this project's tools would serve a function under this name, so neither does$/);
  assert.ok(!twice.text.includes('notes'), 'naming neither tool');
  assert.match((await owen.call('notes_export csv')).text, /^not served: this is no name an MCP client takes/);
  assert.equal((await owen.call('notes_index_rebuild')).isError, false);
  assert.deepEqual(w.calls().map((c) => [c.host, c.body.params?.name]), [['index.example', 'rebuild']], 'nothing sent for the refused names');
});

test('Scenario: A neighbour\'s memory — `ops` on laptop says `"tools": ["memory-caldora"]` and accepts Owen: his client at `/mcp/ops` lists `memory-caldora_records` and `memory-caldora_record`, as for any tool of the node', async () => {
  const ops = { slug: 'ops', repos: ['Bluefin/ops'], organisation: 'bluefin', tools: ['memory-caldora'], messaging: { accept: ['user:owen@bluefin.example'] } } as ProjectConfig;
  const n = installation('laptop', [caldora(), ops], [NOTES], 'owen@bluefin.example');
  const w = toolServers();
  const d = n.endpoint(toolServerOf(n, w.fetchFn, otherNodes().remote));
  assert.deepEqual(await client(d, 'ops', as('owen@bluefin.example')).list(), ['memory-caldora_records', 'memory-caldora_record']);
  assert.deepEqual(w.sent, [], 'read in-process: no tool server is asked');
});

// ── the calls, on one node (shared-tools D17, D18) ──────────────────────────────────────────────────────────────

test('Scenario: A rule for the project\'s sessions (projectRuleTest) — laptop holds `project:caldora call tool:notes`, Nora\'s client calls `notes_search`: served, and one line: her session, Nora as person and speaker, `call`, `tool:notes`, `done`', async () => {
  const { n, w, d } = laptop();
  n.allow('project:caldora call tool:notes');
  const nora = client(d, 'caldora', as('nora@bluefin.example'));
  assert.deepEqual(await nora.call('notes_search', { q: 'refunds' }), { text: `search ran with {"q":"refunds"}; you sent ${REDACTED}`, isError: false });
  assert.equal(w.calls()[0]!.body.params?.name, 'search', 'the function under its own name');
  assert.deepEqual(n.lines().map(line), [['call', 'tool:notes', 'mcp:nora@bluefin.example:caldora', 'mcp:nora@bluefin.example', 'mcp:nora@bluefin.example', 'done', 'project:caldora call tool:notes']]);
});

test('Scenario: Plugged is not allowed (pluggedIsNotAllowedTest, noRuleNoCallTest) — no rule of laptop covers Nora\'s session for `notes`: her call is refused, her client reads `not allowed`, nothing is sent', async () => {
  const { n, w, d } = laptop();
  assert.deepEqual(await client(d, 'caldora', as('nora@bluefin.example')).call('notes_search'), { text: "not allowed: no rule lets this session call `tool:notes`. One of this node's operators can allow it: `allow project:caldora call tool:notes` lets every session of `caldora` call it", isError: true });
  assert.equal(w.calls().length, 0);
  assert.deepEqual(n.lines().map(line), [['call', 'tool:notes', 'mcp:nora@bluefin.example:caldora', 'mcp:nora@bluefin.example', 'mcp:nora@bluefin.example', 'refused', null]]);
  n.allow('project:caldora call tool:notes');
  n.revoke('project:caldora call tool:notes');
  assert.equal((await client(d, 'caldora', as('nora@bluefin.example')).call('notes_search')).isError, true, 'and refused again once the owner takes the rule back');
});

test('Scenario: The operator\'s own client — WEB_OPERATORS names Owen, caldora accepts him, no rule covers him or caldora\'s sessions for `notes`: his client reads `not allowed`; after `aven allow mcp:owen@bluefin.example call node` the same call is served', async () => {
  const { n, w, d } = laptop();
  const f = n.authority.facts(T0);
  assert.equal(f.operator('mcp:owen@bluefin.example'), false, 'whatever e-mail the headers name');
  const owen = client(d, 'caldora', as('owen@bluefin.example', 'operators'));
  assert.deepEqual(await owen.call('notes_search'), { text: "not allowed: no rule lets this session call `tool:notes`. One of this node's operators can allow it: `allow project:caldora call tool:notes` lets every session of `caldora` call it", isError: true });
  assert.equal(w.calls().length, 0);
  n.allow('mcp:owen@bluefin.example call node');
  assert.equal((await owen.call('notes_search')).isError, false);
  assert.equal(n.lines().at(-1)!.by, 'mcp:owen@bluefin.example call node');
});

test('Scenario: Taken out (notPluggedInTest) — `server/monitoring` is taken out of caldora and the registry reloaded; Owen\'s client, which listed `monitoring_error_rate` before, calls it: refused as not plugged in, nothing sent to server', async () => {
  const { n, other, d } = laptop();
  const owen = client(d, 'caldora', as('owen@bluefin.example'));
  assert.ok((await owen.list()).includes('monitoring_error_rate'));
  n.reg.current = { ...n.reg.current, projects: n.reg.current.projects.map((p) => (p.slug === 'caldora' ? caldora({ tools: ['notes'] }) : p)) }; // `/aven reload`
  const r = await owen.call('monitoring_error_rate');
  assert.equal(r.isError, true);
  assert.match(r.text, /^not plugged in: /);
  assert.deepEqual(other.asked, []);
});

test('Scenario: No approval in a terminal — `server/orders` is plugged into caldora and risky on server; Owen\'s client calls `orders_refund`: it reads `not approved`, nobody is asked, nothing is sent, and the refusal is recorded', async () => {
  const { n, other, d } = laptop({ caldora: { tools: ['notes', 'server/monitoring', 'server/orders'] } });
  const r = await client(d, 'caldora', as('owen@bluefin.example')).call('orders_refund', { order: 'A-1001' });
  assert.deepEqual(r, { text: 'not approved: `server/orders` waits for an approval, and this session has no conversation where somebody could give it', isError: true });
  assert.deepEqual(other.asked, []);
  assert.deepEqual(n.lines().map((l) => [...line(l), l.why ?? null]), [['call', 'tool:server/orders', 'mcp:owen@bluefin.example:caldora', 'mcp:owen@bluefin.example', 'mcp:owen@bluefin.example', 'refused', null, r.text]]);
});

test('Scenario: A grant does not make it callable — server holds `session:laptop/mcp:owen@bluefin.example:caldora call tool:orders until 16:00`, laptop a grant on its own risky `payments`: at 15:00 Owen\'s calls of `orders_refund` and `payments_charge` are refused as not approved, and nothing is sent', async () => {
  const server = installation('server', [], [{ name: 'orders', url: 'https://orders.example/mcp', risky: true }], 'mira@bluefin.example');
  server.allow('session:laptop/mcp:owen@bluefin.example:caldora call tool:orders until 16:00');
  const { n, w, other, d } = laptop({ caldora: { tools: ['notes', 'payments', 'server/orders'] }, tools: [NOTES, PAYMENTS] });
  n.allow('session:mcp:owen@bluefin.example:caldora call tool:payments until 16:00');
  n.clock.now = server.clock.now = T0 + HOUR;
  const owen = client(d, 'caldora', as('owen@bluefin.example'));
  assert.deepEqual(await owen.list(), ['notes_search'], 'neither risky tool is listed');
  for (const [name, entry] of [['orders_refund', 'server/orders'], ['payments_charge', 'payments']] as const) {
    assert.deepEqual(await owen.call(name), { text: `not approved: \`${entry}\` waits for an approval, and this session has no conversation where somebody could give it`, isError: true });
  }
  assert.deepEqual([other.asked, w.calls(), server.lines().filter((l) => l.act === 'call')], [[], [], []]);
});

test('a rule for the endpoint\'s group — `mcp:group:support call tool:notes`: Nora\'s call is served while the gateway puts her in `Support`, refused when it does not; the groups count for their own request only', async () => {
  const { n, d } = laptop();
  n.allow('mcp:group:support call tool:notes');
  assert.equal((await client(d, 'caldora', as('nora@bluefin.example', 'Support')).call('notes_search')).isError, false);
  assert.equal(n.lines().at(-1)!.by, 'mcp:group:support call tool:notes');
  assert.deepEqual(await client(d, 'caldora', as('nora@bluefin.example', 'staff')).call('notes_search'), { text: "not allowed: no rule lets this session call `tool:notes`. One of this node's operators can allow it: `allow project:caldora call tool:notes` lets every session of `caldora` call it", isError: true });
  assert.deepEqual([...endpointGroups.groups('mcp:nora@bluefin.example')], [], 'nothing of a request\'s groups is kept');
});

test('nothing of a tool\'s address, headers or credential reaches an answer, the record or the log — a handshake, a list, a call served, one refused, one whose server fails with them in its body, a risky one and one not reachable', async (t) => {
  const logged: string[] = [];
  for (const level of ['info', 'warn', 'error'] as const) t.mock.method(log, level, (l: string) => void logged.push(l));
  const n = installation('laptop', [caldora({ tools: ['notes', 'payments', 'server/monitoring'] })], [NOTES, PAYMENTS], 'owen@bluefin.example');
  const w = toolServers();
  let failed = 0;
  const failing = (async (url: string | URL | Request, init?: RequestInit) => {
    const m = JSON.parse(String(init?.body)) as JsonRpc;
    if (m.method !== 'tools/call' || (m.params?.arguments as { q?: string } | undefined)?.q !== 'boom') return w.fetchFn(url, init);
    failed++;
    return new Response(`boom ${MARK} https://notes.example/mcp NOTES_TOKEN`, { status: 500 });
  }) as typeof fetch;
  const d = n.endpoint(toolServerOf(n, failing, otherNodes().remote));
  n.allow('mcp:owen@bluefin.example call node');
  const ARG = 'ARG-9b2e';
  const bodies: string[] = [];
  const post = async (who: string, body: unknown) => {
    const r = await handleEndpoint('POST', '/mcp/caldora', as(who), JSON.stringify(body), d);
    bodies.push(JSON.stringify(r));
    return r;
  };
  const callOf = (id: number, name: string, args: unknown) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const owen = 'owen@bluefin.example';
  assert.equal((await post(owen, INIT)).status, 200);
  assert.equal((await post(owen, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).status, 200);
  assert.match((await post(owen, callOf(3, 'notes_search', { q: ARG }))).body, /search ran with/, 'served: the credential went out');
  assert.equal(w.calls().length, 1);
  assert.match((await post('nora@bluefin.example', callOf(4, 'notes_search', { q: ARG }))).body, /not allowed/);
  assert.match((await post(owen, callOf(5, 'notes_search', { q: 'boom' }))).body, /"isError":true/);
  assert.equal(failed, 1, 'the failing server was reached');
  assert.match((await post(owen, callOf(6, 'payments_charge', { q: ARG }))).body, /not approved/);
  assert.match((await post(owen, callOf(7, 'monitoring_error_rate', { q: ARG }))).body, /not reachable yet/);
  const record = JSON.stringify(n.lines());
  for (const secret of [MARK, 'notes.example', 'payments.example', 'NOTES_TOKEN']) {
    for (const b of bodies) assert.ok(!b.includes(secret), `an answer names ${secret}: ${b}`);
    assert.ok(!record.includes(secret), `the record names ${secret}`);
    for (const l of logged) assert.ok(!l.includes(secret), `a log line names ${secret}: ${l}`);
  }
  assert.ok(!record.includes(ARG) && !logged.some((l) => l.includes(ARG)), 'no argument in the record or the log');
});

// What crosses to another node. The calling side is the plane's own (remotecall.ts `createRemoteCalls`): it sends the
// ask the endpoint hands the tool server's carrier, writes the calling node's one line and adds the hint of signing in,
// with the `commandLine` the composition is asked to hand it (projectpath.ts `commandLineHelps`). The LINK is stood in
// for — the scenarios that cross are named so — until they run over the local transport (shared-tools 4.1, node-login
// 5.3): the proof it carries is read with `proofFor` over the node's sign-in files, and the holder decides as its
// receiver's order does.

/**
 * A stand-in for the link (`NodeLink.send`), here only to show what the endpoint's ask decides: the envelope carries the
 * proof `proofFor` picks for the ask's person, if any, and names their proven e-mail where that proof is theirs, else the person
 * as sent (nodelink.ts `SendOptions.person`); the holder hears the ask as its receiver's order builds it (link.ts
 * `kernelAsk`), decides it with that proof's person and groups (`authority.proving`) and writes its one line.
 */
function linkTo(from: Installation, holder: () => Installation): Pick<NodeLink, 'send'> {
  return {
    async send(_to, w, o = {}) {
      const carried = proofFor(from.bluefin, o.person, { dir: from.dir, now: () => from.clock.now });
      // The node is a member node whatever the ask carries; a proof only names the person, and without one the ask names nobody proved.
      const prover = carried?.proof.first.slice('id-token-of-'.length);
      const proven: Proven = { org: 'bluefin', ...(prover === undefined ? {} : { signIn: { person: prover, groups: GROUPS[prover] ?? [] } }) };
      const on = parseNodeThing(w.on)!;
      const person = carried?.person ?? o.person;
      const ask: Ask = {
        id: randomUUID(), from: from.name, org: 'bluefin', act: w.act, on: { kind: on.kind, name: on.name, node: on.node },
        ...(person ? { person } : {}), ...(w.session ? { session: w.session } : {}), ...(w.speaker ? { speaker: w.speaker } : {}), ...(w.approver ? { approver: w.approver } : {}),
      };
      const v = holder().authority.proving(proven, from.name).decide(ask, 'link');
      const fn = (w.input as { function: string }).function;
      return v.ok ? { ok: true, result: { content: [{ type: 'text', text: `${fn} answered by ${holder().name}` }] } } : { ended: 'refused: not allowed' };
    },
  };
}

/** The calling side of another node's tool as the plane builds it (remotecall.ts), over the stand-in link to `holder`. */
function remoteCallsOf(from: Installation, holder: () => Installation): RemoteCalls {
  return createRemoteCalls({
    link: linkTo(from, holder),
    authority: from.authority,
    registry: () => from.reg.current,
    credentials: { env: {}, secretValue: () => undefined, tokens: createNodeToolTokens({}) },
    signedIn: (person, org) => org === 'bluefin' && proofFor(from.bluefin, person, { dir: from.dir, now: () => from.clock.now })?.person !== undefined,
    commandLine: (org) => commandLineHelps(from.loopback.on, signInsOf(org, { dir: from.dir }), from.clock.now),
    journal: join(from.dir, 'calls.json'),
    clock: () => from.clock.now,
  });
}

/** laptop and server; server holds `monitoring`, laptop's caldora plugs it in. */
function twoNodes(o: { loopback?: boolean } = {}) {
  const server = installation('server', [], [{ name: 'monitoring', url: 'https://observe.example/mcp', risky: false }], 'mira@bluefin.example');
  let n!: Installation;
  let calls: RemoteCalls | undefined;
  const l = laptop({ carry: (...a) => (calls ??= remoteCallsOf(n, () => server)).call(...a) });
  n = l.n;
  n.loopback.on = o.loopback ?? true;
  return { ...l, server };
}
const ERROR_RATE = 'monitoring_error_rate';

test('Scenario: An owner signed in at the command line (newMachineTest; the link stood in for) — Owen, and nobody else, signed laptop in at its command line, its endpoint on 127.0.0.1, his client names him: the ask carries the proof of that sign-in and server serves it by `bluefin:group:staff`; on laptop too his membership counts — not behind a gateway, nor beside a second command-line sign-in', async () => {
  const { n, server, other, d } = twoNodes();
  n.signIn('cli', 'owen@bluefin.example', T0 + 8 * HOUR);
  n.signIn('slack:U0SAM', 'sam@bluefin.example', T0 + 8 * HOUR);
  server.allow('bluefin:group:staff call tool:monitoring');
  n.allow('bluefin:group:staff call tool:notes');
  const owen = client(d, 'caldora', as('owen@bluefin.example'));
  assert.deepEqual(await owen.call(ERROR_RATE, { window: '1h' }), { text: 'error_rate answered by server', isError: false });
  const sent = other.asked[0]!.sent!;
  assert.deepEqual([sent.ask.person, sent.org, sent.ask.session, sent.ask.speaker], ['owen@bluefin.example', 'bluefin', { id: 'mcp:owen@bluefin.example:caldora', project: 'caldora' }, 'mcp:owen@bluefin.example']);
  const carried = proofFor(n.bluefin, sent.ask.person, { dir: n.dir, now: () => T0 })!;
  assert.deepEqual([carried.person, carried.proof.first], ['owen@bluefin.example', 'id-token-of-owen@bluefin.example'], 'the proof of his command-line sign-in, naming him');
  assert.deepEqual(server.lines().map((l) => [l.via, l.from, l.person, l.session, l.answer, l.by]), [['link', 'laptop', 'owen@bluefin.example', 'mcp:owen@bluefin.example:caldora', 'done', 'bluefin:group:staff call tool:monitoring']]);
  assert.equal(n.lines().filter((l) => l.act === 'call').at(-1)!.person, 'mcp:owen@bluefin.example', 'laptop\'s line names the session\'s owner');
  assert.deepEqual(await owen.call('notes_search'), { text: `search ran with {}; you sent ${REDACTED}`, isError: false });
  assert.equal(n.lines().at(-1)!.by, 'bluefin:group:staff call tool:notes', 'his membership counts on laptop as well');
  // Behind a gateway, and with two people signed in at the command line, it does not.
  n.loopback.on = false;
  assert.deepEqual(await owen.call(ERROR_RATE), { text: 'not allowed', isError: true });
  assert.equal(other.asked[1]!.sent!.ask.person, 'mcp:owen@bluefin.example');
  assert.equal((await owen.call('notes_search')).isError, true);
  n.loopback.on = true;
  n.signIn('cli', 'sam@bluefin.example', T0 + 8 * HOUR);
  assert.equal((await owen.call(ERROR_RATE)).isError, true);
  assert.equal(other.asked[2]!.sent!.ask.person, 'mcp:owen@bluefin.example');
  assert.equal((await owen.call('notes_search')).isError, true);
});

test('Scenario: A chat sign-in stays with the chat (the link stood in for) — Mira signed in on server from its chat, and a request through server\'s gateway to `/mcp/shop` names her: the asks name `mcp:mira@bluefin.example`, whom no proof names, so Bluefin\'s staff rules — laptop\'s, and server\'s own — do not cover her; on loopback neither', async () => {
  const laptopNode = installation('laptop', [], [NOTES], 'owen@bluefin.example');
  const shop = { slug: 'shop', repos: ['Bluefin/shop'], organisation: 'bluefin', tools: ['status', 'laptop/notes'], messaging: { accept: ['user:mira@bluefin.example'] } } as ProjectConfig;
  const server = installation('server', [shop], [{ name: 'status', url: 'https://status.example/mcp', risky: false }], 'mira@bluefin.example');
  const other = otherNodes(remoteCallsOf(server, () => laptopNode).call);
  const d = server.endpoint(toolServerOf(server, toolServers().fetchFn, other.remote));
  server.signIn('slack:U0MIRA', 'mira@bluefin.example', T0 + 8 * HOUR);
  laptopNode.allow('bluefin:group:staff call tool:notes');
  server.allow('bluefin:group:staff call tool:status');
  const mira = client(d, 'shop', as('mira@bluefin.example', 'staff'));
  for (const loopback of [false, true]) {
    server.loopback.on = loopback;
    const r = await mira.call('notes_search');
    assert.equal(r.isError, true);
    assert.match(r.text, /^not allowed/);
    const sent = other.asked.at(-1)!.sent!;
    assert.equal(sent.ask.person, 'mcp:mira@bluefin.example');
    assert.equal(proofFor(server.bluefin, sent.ask.person, { dir: server.dir, now: () => T0 }), undefined, 'her chat sign-in is no proof of `mcp:mira@bluefin.example`: the ask carries none');
    assert.deepEqual(await mira.call('status_check'), { text: "not allowed: no rule lets this session call `tool:status`. One of this node's operators can allow it: `allow project:shop call tool:status` lets every session of `shop` call it", isError: true });
  }
  assert.deepEqual(laptopNode.lines().map((l) => [l.person, l.answer]), [['mcp:mira@bluefin.example', 'refused'], ['mcp:mira@bluefin.example', 'refused']]);
});

// ── another node's tool: the calling side is remotecall.ts; the link is stood in for until it runs over the local transport ──

test('Scenario: Another node\'s tool (missingToolTest; the link stood in for) — server holds `project:laptop/caldora call tool:monitoring`, Owen\'s client calls `monitoring_error_rate`: laptop hands over one `call` ask naming the session `mcp:owen@bluefin.example:caldora` and Owen, server decides it, both record it; once Mira revokes the rule the next call reads `not allowed`', async () => {
  const { n, server, other, d } = twoNodes();
  n.signIn('cli', 'owen@bluefin.example', T0 + 8 * HOUR);
  server.allow('project:laptop/caldora call tool:monitoring');
  const owen = client(d, 'caldora', as('owen@bluefin.example'));
  assert.deepEqual(await owen.call(ERROR_RATE, { window: '1h' }), { text: 'error_rate answered by server', isError: false });
  assert.equal(other.asked.length, 1);
  const { id: _, ...ask } = other.asked[0]!.sent!.ask;
  assert.deepEqual(ask, { from: 'laptop', person: 'owen@bluefin.example', session: { id: 'mcp:owen@bluefin.example:caldora', project: 'caldora' }, act: 'call', on: { kind: 'tool', name: 'monitoring', node: 'server' }, speaker: 'mcp:owen@bluefin.example' });
  assert.deepEqual(other.asked[0]!.args, { window: '1h' });
  assert.deepEqual(server.lines().map((l) => [l.via, l.session, l.on, l.answer, l.by ?? null]), [['link', 'mcp:owen@bluefin.example:caldora', 'tool:monitoring', 'done', 'project:laptop/caldora call tool:monitoring']]);
  // laptop's line, as remotecall.ts writes it on the holder's word.
  assert.deepEqual(n.lines().map((l) => [l.via, l.session, l.person, l.speaker, l.on, l.answer, l.by ?? null]), [['session', 'mcp:owen@bluefin.example:caldora', 'mcp:owen@bluefin.example', 'mcp:owen@bluefin.example', 'tool:server/monitoring', 'done', 'node:server']]);
  server.revoke('project:laptop/caldora call tool:monitoring');
  assert.deepEqual(await owen.call(ERROR_RATE), { text: 'not allowed', isError: true }, 'a command-line sign-in is in force: no hint');
  assert.deepEqual(server.lines().map((l) => l.answer), ['done', 'refused']);
  assert.deepEqual(n.lines().map((l) => [l.answer, l.why ?? null]), [['done', null], ['refused', 'not allowed']]);
});

test('another node\'s tool with nothing to carry it: the call reads `not reachable yet` and laptop writes its one refused line, as at a session\'s route', async () => {
  const { n, other, d } = laptop();
  const r = await client(d, 'caldora', as('owen@bluefin.example')).call(ERROR_RATE);
  assert.deepEqual(r, { text: 'not reachable yet: `server/monitoring` is another node\'s tool, and this node does not call other nodes\' tools yet', isError: true });
  assert.equal(other.asked.length, 1);
  assert.deepEqual(n.lines().map((l) => [l.session, l.person, l.speaker, l.on, l.answer, l.why ?? null]), [['mcp:owen@bluefin.example:caldora', 'mcp:owen@bluefin.example', 'mcp:owen@bluefin.example', 'tool:server/monitoring', 'refused', 'not reachable yet']]);
});

test('Scenario: An owner with no sign-in (the link stood in for) — nobody signed in on laptop proves Nora: the ask names her as a person of laptop, `mcp:nora@bluefin.example`, so on server a rule for Bluefin\'s nodes or for caldora\'s sessions covers her call, and a rule for a group does not', async () => {
  const { n, server, other, d } = twoNodes();
  const nora = client(d, 'caldora', as('nora@bluefin.example', 'staff'));
  server.allow('bluefin:group:staff call tool:monitoring');
  assert.deepEqual(await nora.call(ERROR_RATE), { text: notSignedIn('mcp:nora@bluefin.example', 'bluefin', 'command line'), isError: true }, 'refused, and told why: nobody is signed in on laptop');
  assert.equal(other.asked[0]!.sent!.ask.person, 'mcp:nora@bluefin.example');
  assert.equal(proofFor(n.bluefin, 'mcp:nora@bluefin.example', { dir: n.dir, now: () => T0 }), undefined, 'no proof of her is carried: laptop is a member node all the same');
  server.allow('nodes:bluefin call tool:monitoring');
  assert.equal((await nora.call(ERROR_RATE)).isError, false);
  server.revoke('nodes:bluefin call tool:monitoring');
  server.allow('project:laptop/caldora call tool:monitoring');
  assert.equal((await nora.call(ERROR_RATE)).isError, false);
  assert.deepEqual(server.lines().map((l) => [l.person, l.answer, l.by ?? null]), [
    ['mcp:nora@bluefin.example', 'refused', null],
    ['mcp:nora@bluefin.example', 'done', 'nodes:bluefin call tool:monitoring'],
    ['mcp:nora@bluefin.example', 'done', 'project:laptop/caldora call tool:monitoring'],
  ]);
});

test('Scenario: An owner who never signed in (the link stood in for) — server opens `monitoring` to Bluefin\'s staff only, laptop\'s endpoint on 127.0.0.1, Owen\'s command-line sign-in has ended while Sam\'s chat sign-in is in force: Owen\'s client reads `not allowed`, and that he is not signed in to Bluefin on laptop: `aven login bluefin` at its command line, in remotecall.ts\' words; no hint behind a gateway', async () => {
  const { n, server, d } = twoNodes();
  n.signIn('cli', 'owen@bluefin.example', T0 - HOUR);
  n.signIn('slack:U0SAM', 'sam@bluefin.example', T0 + 8 * HOUR);
  server.allow('bluefin:group:staff call tool:monitoring');
  const owen = client(d, 'caldora', as('owen@bluefin.example'));
  const hint = 'not allowed; `mcp:owen@bluefin.example` is not signed in to `bluefin` on this node: `aven login bluefin` at the node\'s command line';
  assert.equal(hint, notSignedIn('mcp:owen@bluefin.example', 'bluefin', 'command line'), 'the one text of that hint');
  assert.deepEqual(await owen.call(ERROR_RATE), { text: hint, isError: true });
  n.loopback.on = false;
  assert.deepEqual(await owen.call(ERROR_RATE), { text: 'not allowed', isError: true });
  assert.deepEqual(n.lines().map((l) => [l.person, l.answer, l.why ?? null]), Array(2).fill(['mcp:owen@bluefin.example', 'refused', 'not allowed']), 'laptop\'s lines, as remotecall.ts writes them');
});
