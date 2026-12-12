// A node's tools (shared-tools 1.1, 2.2, 7.1; chat-write-path 5.3's pure half): the registry's `tools` list and a
// project's `tools` field with every refusal the spec names, a project's memory as one more tool of the node that
// stays in its organisation, the credential resolved on the bot's machine
// only — `${NAME}` from the environment, `${secret:NAME}` from that tool's own secrets, an `oauth` tool's
// token in memory — and a result that never carries a credential back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  BOT_SERVERS,
  REDACTED,
  callNodeTool,
  createNodeToolTokens,
  inOrganisation,
  listNodeTool,
  MEMORY_PREFIX,
  nodeToolsOf,
  opens,
  parseNodeTools,
  parseOpenedTool,
  parsePluggedTools,
  redact,
  toolCredentials,
  toolTokensInSandboxes,
  type NodeTool,
  type NodeToolDeps,
  type OwnTool,
  type ProjectToolsView,
} from './nodetools.js';
import type { McpTool } from './mcpprobe.js';
import { parseRule, type Facts, type Rule } from './rules.js';
import { secretValue, setSecret, unsetSecret } from './secrets.js';
import { HOST_SERVER_NAME } from './hostrouter.js';
import { SOURCES_SERVER_NAME } from './sources/mcp.js';
import type { JsonRpc } from './hosttools.js';

const MONITORING: NodeTool = { name: 'monitoring', url: 'https://grafana.example/mcp', headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' }, risky: false };
const ORDERS_OAUTH = { tokenUrl: 'https://id.example/oauth2/token', scope: 'gw/orders' };
const ORDERS: NodeTool = { name: 'orders', url: 'https://gw.example/gw/orders/mcp', oauth: ORDERS_OAUTH, risky: true };

// ── A node defines its tools once ────────────────────────────────────────────────────────────────

test('Scenario: A tool on the server — `monitoring` is one of the node\'s tools, not risky, and belongs to no project', () => {
  const tools = parseNodeTools([{ name: 'monitoring', url: 'https://grafana.example/mcp', headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' } }]);
  assert.deepEqual(tools, [MONITORING]);
  assert.equal(tools[0]!.risky, false);
  assert.ok(!('project' in tools[0]!) && !('slug' in tools[0]!));
});

test('a gateway route as a tool: an `oauth` object validated as a gateway entry\'s, `risky: true` kept', () => {
  assert.deepEqual(parseNodeTools([{ name: 'orders', url: ORDERS.url, oauth: ORDERS_OAUTH, risky: true }]), [ORDERS]);
  assert.throws(() => parseNodeTools([{ name: 'orders', url: ORDERS.url, oauth: { tokenUrl: 'http://id.example/token' } }]), /tool "orders" oauth\.tokenUrl must be an https URL/);
  assert.throws(() => parseNodeTools([{ name: 'orders', url: ORDERS.url, oauth: { ...ORDERS_OAUTH, clientSecret: 'x' } }]), /client credentials go in the env/);
});

test('Scenario: A command — the load fails naming the tool, and says a command runs only in a sandbox, as a project\'s `mcp` entry', () => {
  assert.throws(
    () => parseNodeTools([{ name: 'notes', command: 'npx', args: ['notes-mcp'] }]),
    (e: Error) => /tool "notes"/.test(e.message) && /a command runs only in a sandbox, as a project's "mcp" entry/.test(e.message),
  );
});

test('Scenario: One name twice — the load fails naming `orders`; names are unique without regard to case', () => {
  const orders = { name: 'orders', url: 'https://gw.example/a/mcp' };
  assert.throws(() => parseNodeTools([orders, MONITORING, { ...orders, url: 'https://gw.example/b/mcp' }]), /tool "orders" is defined twice/);
  assert.throws(() => parseNodeTools([orders, { ...orders, name: 'Orders' }]), /tool "Orders" is defined twice/);
});

test('the rest of a definition\'s shape: a name of letters, digits, - and _, an http(s) url, string headers, headers or oauth, a boolean risky, no other field', () => {
  const bad: [unknown, RegExp][] = [
    [{}, /"tools" must be a list/],
    [['monitoring'], /tools\[0\] must be an object/],
    [[{ name: 'two words', url: MONITORING.url }], /tools\[0\]: "name" must be letters, digits, - and _/],
    [[{ name: '../up', url: MONITORING.url }], /tools\[0\]: "name"/],
    [[{ name: 'notes' }], /tool "notes" needs a "url"/],
    [[{ name: 'notes', url: 'file:///etc/passwd' }], /tool "notes" needs a "url"/],
    [[{ name: 'notes', url: MONITORING.url, headers: { 'x-key': 7 } }], /tool "notes" headers must map header names to strings/],
    [[{ name: 'orders', url: ORDERS.url, headers: {}, oauth: ORDERS_OAUTH }], /tool "orders" takes "headers" or "oauth", not both/],
    [[{ name: 'notes', url: MONITORING.url, risky: 'yes' }], /tool "notes" risky must be true or false/],
    [[{ name: 'notes', url: MONITORING.url, auth: 'gateway-m2m' }], /tool "notes": "auth" is not a known field \(name, url, headers, oauth, risky\)/],
  ];
  for (const [raw, re] of bad) assert.throws(() => parseNodeTools(raw), re, JSON.stringify(raw));
  assert.deepEqual(parseNodeTools([{ name: 'docs_v2', url: 'http://127.0.0.1:4600/mcp' }]), [{ name: 'docs_v2', url: 'http://127.0.0.1:4600/mcp', risky: false }]);
});

test('without a `tools` field nothing is defined and nothing is plugged in', () => {
  assert.deepEqual(parseNodeTools(undefined), []);
  assert.deepEqual(parsePluggedTools(undefined, { slug: 'caldora', mcp: [] }, []), []);
});

// ── A project plugs tools in by name (the load's refusals) ───────────────────────────────────────

const NOTES: NodeTool = { name: 'notes', url: 'https://notes.example/mcp', risky: false };
const caldora = (over: Partial<ProjectToolsView> = {}): ProjectToolsView => ({ slug: 'caldora', organisation: 'bluefin', mcp: ['gw', 'github'], ...over });

test('Scenario: Its own node\'s tool and another\'s — `notes` and `server/monitoring` are served as `notes` and `monitoring`', () => {
  assert.deepEqual(parsePluggedTools(['notes', 'server/monitoring'], caldora(), [NOTES]), [{ name: 'notes' }, { name: 'monitoring', node: 'server' }]);
});

test('Scenario: One name from two nodes — the load fails naming both', () => {
  assert.throws(() => parsePluggedTools(['server/monitoring', 'vm/monitoring'], caldora(), []), (e: Error) => e.message.includes('"server/monitoring"') && e.message.includes('"vm/monitoring"'));
  assert.throws(() => parsePluggedTools(['monitoring', 'server/monitoring'], caldora(), [MONITORING]), /"monitoring" and "server\/monitoring" would both be served as "monitoring"/);
  assert.throws(() => parsePluggedTools(['notes', 'notes'], caldora(), [NOTES]), /"notes" is plugged in twice/);
});

test('Scenario: A local project — another node\'s tool in a project of no organisation fails, saying only a project of an organisation reaches it', () => {
  assert.throws(() => parsePluggedTools(['server/monitoring'], caldora({ organisation: undefined }), []), /only a project of an organisation reaches another node's tool/);
  assert.deepEqual(parsePluggedTools(['notes'], caldora({ organisation: undefined }), [NOTES]), [{ name: 'notes' }], 'its own node\'s tools need no organisation');
});

test('an own name the node does not define, a name of the project\'s `mcp` entries, `host` or `sources`: each refused, naming the project and the entry', () => {
  assert.throws(() => parsePluggedTools(['notes'], caldora(), [MONITORING]), /project "caldora" tools: "notes" is not one of this node's tools/);
  assert.throws(() => parsePluggedTools(['github'], caldora(), [{ ...NOTES, name: 'github' }]), /project "caldora" tools: "github" would be served as "github", the name of one of its "mcp" entries/);
  assert.throws(() => parsePluggedTools(['server/gw'], caldora(), []), /"server\/gw" would be served as "gw", the name of one of its "mcp" entries/);
  for (const reserved of ['host', 'sources']) {
    assert.throws(() => parsePluggedTools([reserved], caldora(), [{ ...NOTES, name: reserved }]), new RegExp(`"${reserved}" would be served as "${reserved}", a server the bot serves itself`));
    assert.throws(() => parsePluggedTools([`server/${reserved}`], caldora(), []), /a server the bot serves itself/);
  }
  assert.deepEqual(BOT_SERVERS, [HOST_SERVER_NAME, SOURCES_SERVER_NAME], 'the reserved names are the router\'s');
});

test('a project\'s `tools` field: a list of `<name>` or `<node>/<name>`, nothing else', () => {
  for (const raw of ['notes', [1], ['a/b/c'], ['Server/notes'], ['server/'], ['/notes'], ['server/two words']]) {
    assert.throws(() => parsePluggedTools(raw, caldora(), [NOTES]), /project "caldora" tools/, JSON.stringify(raw));
  }
  assert.deepEqual(parsePluggedTools([], caldora(), [NOTES]), []);
});

// ── A project's memory is a tool of its node (7.1) ───────────────────────────────────────────────

// `laptop` holds Bluefin's `caldora`, Harbor's `harborsite` and the operator's own `ops` (no organisation).
const LAPTOP = {
  tools: [NOTES],
  projects: [
    { slug: 'caldora', organisation: 'bluefin' },
    { slug: 'harborsite', organisation: 'harbor' },
    { slug: 'ops' },
  ],
};
const view = (slug: string, organisation?: string, mcp: string[] = []): ProjectToolsView => ({ slug, ...(organisation ? { organisation } : {}), mcp });

test('Scenario: A name the bot keeps — a `tools` list that defines `memory-notes` fails the load naming it, and says that names beginning with `memory-` are the bot\'s', () => {
  for (const name of ['memory-notes', 'Memory-Notes']) {
    assert.throws(
      () => parseNodeTools([NOTES, { name, url: 'https://notes.example/mcp' }]),
      (e: Error) => e.message.includes(`tool "${name}"`) && e.message.includes('names beginning with "memory-" are the bot\'s'),
      name,
    );
  }
  assert.deepEqual(parseNodeTools([{ name: 'memories', url: NOTES.url }, { name: 'notes-memory-', url: NOTES.url }]).map((t) => t.name), ['memories', 'notes-memory-'], 'only the prefix is kept');
});

test('nodeToolsOf: the defined tools, then `memory-<slug>` for each project — in-process, never risky, each with its project\'s organisation', () => {
  assert.deepEqual(nodeToolsOf({ tools: [NOTES, ORDERS], projects: LAPTOP.projects }), [
    { kind: 'defined', name: 'notes', risky: false, tool: NOTES },
    { kind: 'defined', name: 'orders', risky: true, tool: ORDERS },
    { kind: 'memory', name: 'memory-caldora', risky: false, slug: 'caldora', organisation: 'bluefin' },
    { kind: 'memory', name: 'memory-harborsite', risky: false, slug: 'harborsite', organisation: 'harbor' },
    { kind: 'memory', name: 'memory-ops', risky: false, slug: 'ops' },
  ]);
  assert.deepEqual(nodeToolsOf({ projects: [{ slug: 'shop' }] }), [{ kind: 'memory', name: 'memory-shop', risky: false, slug: 'shop' }], 'a registry without a `tools` field: the memories alone');
  assert.deepEqual(nodeToolsOf({ projects: [{ slug: 'two words' }, { slug: 'a.b' }] }), [], 'a slug outside a tool\'s alphabet gets no memory tool');
  assert.ok(nodeToolsOf(LAPTOP).every((t) => (t.kind === 'memory') === t.name.startsWith(MEMORY_PREFIX)), 'the prefix is the memory\'s alone');
});

test('a project that plugs its neighbour\'s memory loads: `ops` plugs `memory-caldora`, served as `memory-caldora`, as any tool of the node', () => {
  const own = nodeToolsOf(LAPTOP);
  assert.deepEqual(parsePluggedTools(['memory-caldora'], view('ops'), own), [{ name: 'memory-caldora' }]);
  assert.deepEqual(parsePluggedTools(['notes', 'memory-harborsite'], view('ops'), own), [{ name: 'notes' }, { name: 'memory-harborsite' }], 'a project of none plugs any organisation\'s memory');
  assert.deepEqual(parsePluggedTools(['memory-ops'], view('caldora', 'bluefin'), own), [{ name: 'memory-ops' }], 'a local project\'s memory belongs to the node, as a defined tool');
  assert.deepEqual(parsePluggedTools(['memory-caldora'], view('shop', 'bluefin'), own), [{ name: 'memory-caldora' }], 'within one organisation');
  assert.deepEqual(parsePluggedTools(['server/memory-shop'], view('caldora', 'bluefin'), own), [{ name: 'memory-shop', node: 'server' }], 'another node\'s memory, as another node\'s tool: its holder decides');
  // The load's other refusals hold for a memory as for any tool.
  assert.throws(() => parsePluggedTools(['memory-nowhere'], view('ops'), own), /project "ops" tools: "memory-nowhere" is not one of this node's tools \(the registry's "tools" list, or "memory-<slug>" of one of its projects\)/);
  assert.throws(() => parsePluggedTools(['memory-caldora'], view('ops'), [NOTES]), /"memory-caldora" is not one of this node's tools/, 'the defined tools alone, as the loader passes them before 7.1, know no memory');
  assert.throws(() => parsePluggedTools(['memory-caldora', 'memory-caldora'], view('ops'), own), /"memory-caldora" is plugged in twice/);
  assert.throws(() => parsePluggedTools(['memory-caldora', 'server/memory-caldora'], view('caldora', 'bluefin'), own), /"memory-caldora" and "server\/memory-caldora" would both be served as "memory-caldora"/);
  assert.throws(() => parsePluggedTools(['memory-caldora'], view('ops', undefined, ['memory-caldora']), own), /the name of one of its "mcp" entries/);
});

// The scenario's other parts are not this file's: the call in Bluefin's name is refused by the check (`reaches`,
// src/rules.ts), the answer to Bluefin's question is built by 3.1, `propose_change`'s list by chat-write-path. Here: the
// load's refusal, and the node's tools as seen in Bluefin's name, which those will be built from.
test('Harbor\'s memory beside a Bluefin project, the load\'s part — a `tools` field of `caldora` that names `memory-harborsite` fails the load, and the node\'s tools seen in Bluefin\'s name hold no `memory-harborsite`', () => {
  const own = nodeToolsOf(LAPTOP);
  assert.deepEqual(own.filter((t) => inOrganisation(t, 'bluefin')).map((t) => t.name), ['notes', 'memory-caldora', 'memory-ops']);
  assert.deepEqual(own.filter((t) => inOrganisation(t, 'harbor')).map((t) => t.name), ['notes', 'memory-harborsite', 'memory-ops']);
  assert.deepEqual(own.filter((t) => inOrganisation(t, undefined)).map((t) => t.name), own.map((t) => t.name), 'the node itself, and a local project, see every one');
  assert.throws(
    () => parsePluggedTools(['memory-harborsite'], view('caldora', 'bluefin'), own),
    (e: Error) =>
      e.message.includes('project "caldora" tools: "memory-harborsite"') &&
      e.message.includes('a project of the organisation "harbor"') &&
      e.message.includes('a project\'s memory stays in its organisation'),
  );
  assert.throws(() => parsePluggedTools(['memory-caldora'], view('harborsite', 'harbor'), own), /"memory-caldora" is the memory of a project of the organisation "bluefin"/);
});

test('a registry without a `tools` field and with no project plugging a memory parses as before', () => {
  assert.deepEqual(parseNodeTools(undefined), []);
  for (const p of LAPTOP.projects) assert.deepEqual(parsePluggedTools(undefined, view(p.slug, p.organisation), nodeToolsOf({ projects: LAPTOP.projects })), []);
});

// ── A holder answers what it opens to a member node (3.1) ────────────────────────────────────────
// The holder's rules as its table holds them (written by Mira at 14:00), its facts at the time of the question; the
// functions its servers last listed come from `listed`, which keeps who was asked.

const T14 = Date.UTC(2026, 11, 10, 14, 0);
const factsAt = (node: string, now: number): Facts => ({
  node, nodes: [node], now, maxGrant: 4 * 3_600_000,
  operator: () => false, sessionProject: () => '', owner: () => '', projectOrg: () => '', holds: () => true,
  member: () => true, // the holder answers a member node only: whoever asks here is one
  validSignIns: () => [], plugged: () => new Set(), risky: () => false, lastToolEdit: () => false, peer: () => false, localGroups: () => new Set(),
});
const written = (...texts: string[]): Rule[] =>
  texts.map((text) => {
    const r = parseRule(text, T14, 'UTC');
    assert.ok(!('error' in r), text);
    return { ...r, since: T14, by: 'slack:U0MIRA' };
  });
const FUNCTIONS: Record<string, McpTool[]> = {
  orders: [{ name: 'place_order', description: 'Place an order', inputSchema: { type: 'object', properties: { sku: { type: 'string' } } } }],
  monitoring: [{ name: 'error_rate' }],
  notes: [{ name: 'search' }],
};
function listed(): { asked: string[]; functions: (t: OwnTool) => Promise<readonly McpTool[]> } {
  const asked: string[] = [];
  return { asked, functions: async (t) => (asked.push(t.name), FUNCTIONS[t.name] ?? [{ name: 'records' }, { name: 'record' }]) };
}
/** `server`: Bluefin's shop; monitoring, and orders, which is risky. */
const SERVER = nodeToolsOf({ tools: [MONITORING, ORDERS], projects: [{ slug: 'shop', organisation: 'bluefin' }] });

test('Scenario: What the VM is shown — `orders`, risky, with its functions, and not `monitoring`: a rule for `server`\'s own project opens nothing to `vm`', async () => {
  const rules = written('bluefin:group:operators call tool:orders', 'project:shop call tool:monitoring');
  const l = listed();
  const shown = await opens(rules, SERVER, 'bluefin', 'vm', factsAt('server', T14 + 60_000), l.functions);
  assert.deepEqual(shown, [{ name: 'orders', risky: true, functions: FUNCTIONS.orders }]);
  assert.deepEqual(l.asked, ['orders'], 'only an opened tool\'s server is listed for another node');
  assert.deepEqual(Object.keys(shown[0]!).sort(), ['functions', 'name', 'risky'], 'no rule, nobody');
  // A rule on the tool's node opens it as a rule on the tool does; one written with the node's own prefix names the same tool.
  assert.deepEqual((await opens(written('nodes:bluefin call node'), SERVER, 'bluefin', 'vm', factsAt('server', T14), l.functions)).map((t) => t.name), ['monitoring', 'orders', 'memory-shop']);
  assert.deepEqual((await opens(written('nodes:bluefin call tool:server/monitoring'), SERVER, 'bluefin', 'vm', factsAt('server', T14), l.functions)).map((t) => t.name), ['monitoring']);
  assert.deepEqual((await opens(written('project:vm/clientsite call tool:monitoring'), SERVER, 'bluefin', 'vm', factsAt('server', T14), l.functions)).map((t) => t.name), ['monitoring'], 'a thing of the asking node');
});

test('Scenario: Another organisation\'s rule — `laptop` holds `nodes:harbor call tool:notes`, and `server` asks in Bluefin\'s name: no `notes`', async () => {
  const rules = written('nodes:harbor call tool:notes');
  const f = factsAt('laptop', T14 + 60_000);
  assert.deepEqual(await opens(rules, nodeToolsOf(LAPTOP), 'bluefin', 'server', f, listed().functions), []);
  assert.deepEqual((await opens(rules, nodeToolsOf(LAPTOP), 'harbor', 'server', f, listed().functions)).map((t) => t.name), ['notes'], 'asked in Harbor\'s name, it is');
});

test('Scenario: A grant for one session of the asker — `session:vm/thread:1733832000.1234 call tool:orders until 16:00`, asked at 15:00: `orders` is listed; at 16:00, or to another node, it is not', async () => {
  const rules = written('session:vm/thread:1733832000.1234 call tool:orders until 16:00');
  const at15 = factsAt('server', Date.UTC(2026, 11, 10, 15, 0));
  assert.deepEqual(await opens(rules, SERVER, 'bluefin', 'vm', at15, listed().functions), [{ name: 'orders', risky: true, functions: FUNCTIONS.orders }]);
  assert.deepEqual(await opens(rules, SERVER, 'bluefin', 'laptop', at15, listed().functions), [], 'a grant for a session of vm opens nothing to laptop');
  assert.deepEqual(await opens(rules, SERVER, 'bluefin', 'vm', factsAt('server', Date.UTC(2026, 11, 10, 16, 0)), listed().functions), [], 'no longer in force');
});

test('Scenario: Joining opens nothing — `vm` joined Bluefin, and no `call` rule on `server` names Bluefin or a thing of `vm`: no tool, and no server listed', async () => {
  const l = listed();
  const rules = written(
    'project:shop call tool:monitoring', // the holder's own project
    'slack:* call tool:orders', // its own chat's people
    'nodes:harbor call tool:monitoring', // another organisation's nodes
    'nodes:bluefin open project:shop', // another verb
    'bluefin:group:staff call context:bluefin', // a context holds no tool (D5)
  );
  assert.deepEqual(await opens(rules, SERVER, 'bluefin', 'vm', factsAt('server', T14 + 60_000), l.functions), []);
  assert.deepEqual(await opens([], SERVER, 'bluefin', 'vm', factsAt('server', T14), l.functions), [], 'no rule at all');
  assert.deepEqual(l.asked, []);
});

test('Harbor\'s memory beside a Bluefin project, the answer\'s part — with `bluefin:group:staff call node`, Bluefin\'s question lists `notes`, `memory-caldora` and the local `memory-ops`, never `memory-harborsite`', async () => {
  const shown = await opens(written('bluefin:group:staff call node'), nodeToolsOf(LAPTOP), 'bluefin', 'server', factsAt('laptop', T14), listed().functions);
  assert.deepEqual(shown.map((t) => [t.name, t.risky, t.functions.map((x) => x.name)]), [
    ['notes', false, ['search']],
    ['memory-caldora', false, ['records', 'record']],
    ['memory-ops', false, ['records', 'record']],
  ]);
  const harbor = await opens(written('nodes:bluefin call tool:memory-harborsite'), nodeToolsOf(LAPTOP), 'bluefin', 'server', factsAt('laptop', T14), listed().functions);
  assert.deepEqual(harbor, [], 'not even a rule that names it opens it across organisations');
});

test('parseOpenedTool: a tool\'s name, a boolean mark and its functions\' name, description and schema; a function without a name is dropped, anything else is no tool', () => {
  const fn = { name: 'error_rate', description: 'Errors per minute', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } };
  assert.deepEqual(parseOpenedTool({ name: 'monitoring', risky: false, functions: [fn, { description: 'no name' }, 'x', { name: '' }] }), {
    name: 'monitoring', risky: false, functions: [{ name: 'error_rate', description: 'Errors per minute', inputSchema: { type: 'object' } }],
  });
  for (const bad of [null, [], 'monitoring', { name: 'two words', risky: false, functions: [] }, { name: 'monitoring', risky: 'no', functions: [] }, { name: 'monitoring', risky: false }]) {
    assert.equal(parseOpenedTool(bad), undefined, JSON.stringify(bad));
  }
});

// ── The credential stays with its holder ─────────────────────────────────────────────────────────

const MARK = 'MARKER-c41f';

interface Sent {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * The tool servers and the token server, as one fake `fetch`. A tool server answers the handshake and
 * `answer` for `tools/list` and `tools/call`; by default it echoes every header it received. The headers are
 * received as `fetch` sends them: through `Headers`, names lower-cased, white space at a value's edges stripped.
 */
function world(answer?: (m: JsonRpc, h: Record<string, string>) => { status?: number; json?: unknown; text?: string }) {
  const sent: Sent[] = [];
  let mints = 0;
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const headers = Object.fromEntries(new Headers(init?.headers));
    const body = String(init?.body ?? '');
    if (u === ORDERS_OAUTH.tokenUrl) {
      sent.push({ url: u, headers, body });
      mints++;
      return Response.json({ access_token: `${MARK}/token+${mints}=`, token_type: 'Bearer', expires_in: 3600 });
    }
    const m = JSON.parse(body) as JsonRpc;
    sent.push({ url: u, method: m.method, headers, body });
    if (m.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18' } });
    if (m.method === 'notifications/initialized') return new Response('', { status: 202 });
    const echo = JSON.stringify(headers);
    const r = answer?.(m, headers) ?? { json: { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `you sent ${echo}` }], isError: true } } };
    return r.json !== undefined ? Response.json(r.json, { status: r.status ?? 200 }) : new Response(r.text ?? '', { status: r.status ?? 200 });
  }) as typeof fetch;
  return { fetchFn, sent, mints: () => mints };
}

function deps(fetchFn: typeof fetch, env: Record<string, string | undefined> = {}, secrets: Record<string, string> = {}): NodeToolDeps {
  return { env, secretValue: (tool, name) => secrets[`${tool}/${name}`], tokens: createNodeToolTokens(env, fetchFn), fetchFn };
}

const text = (r: { content: unknown[] }): string => (r.content as { text?: string }[]).map((c) => c.text ?? '').join('\n');

test('Scenario: A server that echoes its credential — the result that leaves the bot carries `[redacted]` in its place', async () => {
  const w = world();
  const r = await callNodeTool(MONITORING, 'query', { q: 'up' }, 5000, deps(w.fetchFn, { MONITORING_TOKEN: MARK }));
  const call = w.sent.find((s) => s.method === 'tools/call')!;
  assert.equal(call.headers.authorization, `Bearer ${MARK}`, 'the server got the credential');
  assert.ok(!JSON.stringify(r).includes(MARK));
  assert.ok(text(r).includes(`"authorization":"${REDACTED}"`), text(r));
  assert.equal(r.isError, true, 'the server\'s own tool error passes, redacted');
});

test('a credential written literally in a header is the tool\'s credential too: echoed whole, or a bearer token without its scheme, it comes back `[redacted]`', async () => {
  const [wiki] = parseNodeTools([{ name: 'wiki', url: 'https://wiki.example/mcp', headers: { 'x-api-key': `${MARK}-literal`, Authorization: `Bearer ${MARK}-bearer` } }]);
  const w = world((m, h) => ({ json: { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `key ${h['x-api-key']}, token ${h.authorization!.slice(7)}` }], isError: true } } }));
  const r = await callNodeTool(wiki!, 'f', {}, 5000, deps(w.fetchFn));
  assert.equal(w.sent.find((s) => s.method === 'tools/call')!.headers['x-api-key'], `${MARK}-literal`, 'the server got it');
  assert.deepEqual(r, { content: [{ type: 'text', text: `key ${REDACTED}, token ${REDACTED}` }], isError: true });
});

test('a value with white space at its edges — a hand-written secret, a file ending in two line breaks, an environment value: fetch sends it trimmed, and the trimmed echo is `[redacted]` too; white space alone is no value', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nodetools-ws-'));
  try {
    const env = { AVEN_DIR: dir };
    mkdirSync(join(dir, 'secrets', 'tracker'), { recursive: true });
    writeFileSync(join(dir, 'secrets', 'tracker', 'FILE'), `${MARK}-file\n\n`);
    const tracker: NodeTool = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { authorization: 'Bearer ${secret:TOKEN}', 'x-file': '${secret:FILE}', 'x-env': '${LEAD}', 'x-pre': 'pre-${TRAIL}' }, risky: false };
    // Every header as received, and the reference after `pre-` alone: sent trimmed, it is no longer the value as set.
    const w = world((m, h) => ({ json: { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `${JSON.stringify(h)} ${h['x-pre']!.slice(4)}` }] } } }));
    const d: NodeToolDeps = {
      env: { LEAD: ` ${MARK}-env`, TRAIL: `${MARK}-trail `, BLANK: ' \t' },
      secretValue: (t, n) => (n === 'TOKEN' ? `${MARK}-raw ` : secretValue(t, n, env)), // a value that did not come through setSecret
      tokens: createNodeToolTokens({}, w.fetchFn),
      fetchFn: w.fetchFn,
    };
    const r = await callNodeTool(tracker, 'f', {}, 5000, d);
    const got = w.sent.find((s) => s.method === 'tools/call')!.headers;
    assert.deepEqual([got.authorization, got['x-file'], got['x-env']], [`Bearer ${MARK}-raw`, `${MARK}-file`, `${MARK}-env`], 'what fetch sends');
    assert.ok(!JSON.stringify(r).includes(MARK), text(r));
    const blank = await callNodeTool({ ...tracker, headers: { 'x-env': '${BLANK}' } }, 'f', {}, 5000, d);
    assert.equal(text(blank), 'tool "tracker" cannot be called: nothing is set on this node for ${BLANK}');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the same through the real fetch, against a server on this machine that echoes the headers it received', async () => {
  const srv = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c));
    req.on('end', () => {
      const m = JSON.parse(raw) as JsonRpc;
      if (m.method === 'notifications/initialized') return void res.writeHead(202).end();
      const result = m.method === 'initialize' ? {} : { content: [{ type: 'text', text: `you sent ${req.headers.authorization} and ${req.headers['x-key']}` }], isError: true };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`;
    const [tool] = parseNodeTools([{ name: 'tracker', url, headers: { authorization: 'Bearer ${secret:TOKEN}', 'x-key': '${KEY}' } }]);
    const d: NodeToolDeps = { env: { KEY: ` ${MARK}/env+1= ` }, secretValue: () => `${MARK}-raw\t`, tokens: createNodeToolTokens({}) };
    const r = await callNodeTool(tool!, 'f', {}, 5000, d);
    assert.equal(text(r), `you sent ${REDACTED} and ${REDACTED}`);
  } finally {
    srv.close();
  }
});

test('Scenario: A call from another node (the holder\'s part) — the server gets the credential from this machine; the result holds the function\'s answer and nothing of the credential', async () => {
  const w = world((m) => ({ json: { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'error rate 0.2%' }], structuredContent: { key: MARK, [MARK]: 1 } } } }));
  const r = await callNodeTool(MONITORING, 'error_rate', { since: '24h' }, 5000, deps(w.fetchFn, { MONITORING_TOKEN: MARK }));
  assert.deepEqual(r, { content: [{ type: 'text', text: 'error rate 0.2%' }], structuredContent: { key: REDACTED, [REDACTED]: 1 } });
  assert.deepEqual(JSON.parse(w.sent.find((s) => s.method === 'tools/call')!.body).params, { name: 'error_rate', arguments: { since: '24h' } });
});

test('Scenario: A gateway route as a tool — the bot mints the route\'s token with the installation\'s pair, keeps it in memory for the next call, and writes no file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nodetools-'));
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    const w = world();
    const d = deps(w.fetchFn, { GATEWAY_OAUTH_ID: 'bot-client', GATEWAY_OAUTH_SECRET: `${MARK}-client-secret`, AVEN_DIR: dir });
    const first = await callNodeTool(ORDERS, 'list_orders', {}, 5000, d);
    const second = await callNodeTool(ORDERS, 'list_orders', {}, 5000, d);
    assert.equal(w.mints(), 1, 'one mint, kept in memory');
    const mint = w.sent.find((s) => s.url === ORDERS_OAUTH.tokenUrl)!;
    assert.ok(mint.headers.authorization?.startsWith('Basic '), 'the installation pair authenticates the mint');
    assert.match(mint.body, /scope=gw%2Forders/);
    for (const s of w.sent.filter((x) => x.url === ORDERS.url)) assert.equal(s.headers.authorization, `Bearer ${MARK}/token+1=`);
    for (const r of [first, second]) assert.ok(!JSON.stringify(r).includes(MARK) && text(r).includes(REDACTED));
    assert.deepEqual(readdirSync(dir), [], 'no file anywhere: the token lives in the cache only');
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the call path reaches no file and no sandbox: nodetools.ts and mcpprobe.ts import neither the file system nor a sandbox driver', () => {
  const imports = (f: string) => [...readFileSync(new URL(f, import.meta.url), 'utf8').matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports('./nodetools.ts'), ['./gwtoken.js', './mcpprobe.js', './rules.js', './sources/mcp.js']);
  // The network alone: the resolver, node:http(s) and the address check of `outsideOnly`.
  assert.deepEqual(imports('./mcpprobe.ts'), ['node:dns', 'node:http', 'node:https', 'node:net', 'node:stream', './hosttools.js']);
  assert.deepEqual(imports('./rules.ts'), [], 'the kernel (what is opened to a member node) imports nothing');
  assert.ok(!/from 'node:/.test(readFileSync(new URL('./gwtoken.ts', import.meta.url), 'utf8')), 'the mint writes nothing either');
});

test('an `oauth` tool without the installation pair, and a failed mint: a tool error naming env names and the status, and nothing is sent to the tool', async () => {
  const w = world();
  const none = await callNodeTool(ORDERS, 'f', {}, 5000, deps(w.fetchFn, {}));
  assert.match(text(none), /tool "orders" cannot be called: tool "orders" is a gateway route, and the installation pair GATEWAY_OAUTH_ID and GATEWAY_OAUTH_SECRET is not set/);
  assert.equal(none.isError, true);
  const refusing = (async () => Response.json({ error: 'invalid_client', error_description: `bad secret ${MARK}` }, { status: 401 })) as typeof fetch;
  const failed = await callNodeTool(ORDERS, 'f', {}, 5000, deps(refusing, { GATEWAY_OAUTH_ID: 'bot-client', GATEWAY_OAUTH_SECRET: MARK }));
  assert.match(text(failed), /OAuth token request failed \(401 invalid_client\) for tool orders at https:\/\/id\.example/);
  assert.ok(!JSON.stringify(failed).includes(MARK));
  assert.equal(w.sent.length, 0);
});

test('a mint that fails in fetch itself: the tool error gives the error\'s class, never its message, which can quote the whole token URL', async () => {
  const throwing = (async (url: string | URL | Request) => {
    throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${String(url).replace('//', `//cid:${MARK}@`)}`);
  }) as typeof fetch;
  const r = await callNodeTool(ORDERS, 'f', {}, 5000, deps(throwing, { GATEWAY_OAUTH_ID: 'bot-client', GATEWAY_OAUTH_SECRET: MARK }));
  assert.deepEqual(r, { content: [{ type: 'text', text: 'tool "orders" cannot be called: its token could not be minted (TypeError)' }], isError: true });
});

test('the call\'s time limit bounds the mint: a token server that never answers ends the call at the limit, with that reason, and the tool\'s server is never asked', async () => {
  const sent: string[] = [];
  const deaf = (async (url: string | URL | Request) => {
    sent.push(String(url));
    return new Promise<Response>(() => {}); // ignores its signal too
  }) as typeof fetch;
  const d = deps(deaf, { GATEWAY_OAUTH_ID: 'bot-client', GATEWAY_OAUTH_SECRET: 'pair' });
  const t0 = Date.now();
  const r = await callNodeTool(ORDERS, 'f', {}, 50, d);
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  assert.deepEqual(r, { content: [{ type: 'text', text: 'tool "orders" cannot be called: its token was not minted within 1 s' }], isError: true });
  assert.deepEqual(await listNodeTool(ORDERS, 50, d), { ok: false, reason: 'tool "orders" cannot be called: its token was not minted within 1 s' });
  assert.deepEqual([...new Set(sent)], [ORDERS_OAUTH.tokenUrl]);
});

test('a url or a token URL with a user or a password in it is refused at load, and the refusal does not repeat it', () => {
  for (const [raw, re] of [
    [{ name: 'notes', url: `https://owen:${MARK}@notes.example/mcp` }, /tool "notes" url carries a user or a password: a credential goes in "headers", never in the url/],
    [{ name: 'orders', url: ORDERS.url, oauth: { tokenUrl: `https://cid:${MARK}@id.example/token` } }, /tool "orders" oauth\.tokenUrl carries a user or a password: the client pair goes in the env \(GATEWAY_OAUTH_ID \/ GATEWAY_OAUTH_SECRET\)/],
  ] as const) {
    assert.throws(() => parseNodeTools([raw]), (e: Error) => re.test(e.message) && !e.message.includes(MARK));
  }
});

test('an `oauth` tool asking the token a project\'s gateway entry on the installation pair also asks: named, since that token is a file in the project\'s sandbox', () => {
  const pair = { GATEWAY_OAUTH_ID: 'bot-client', GATEWAY_OAUTH_SECRET: 'pair' };
  const gw = (slug: string, oauth: object) => ({ slug, mcp: [{ name: 'gw', auth: 'gateway-m2m', oauth: { tokenUrl: ORDERS_OAUTH.tokenUrl, ...oauth } }, { name: 'github' }] });
  const projects = [gw('shop', { scope: 'gw/orders', clientAuth: 'post' }), gw('caldora', { scope: 'gw/caldora' }), gw('harborsite', { scope: 'gw/orders' })];
  const own = { ...pair, GATEWAY_OAUTH_HARBORSITE_ID: 'own', GATEWAY_OAUTH_HARBORSITE_SECRET: 'own' }; // another client: another token
  assert.deepEqual(toolTokensInSandboxes([ORDERS, MONITORING], projects, own), [{ tool: 'orders', slug: 'shop', mcp: 'gw' }]);
  assert.deepEqual(toolTokensInSandboxes([ORDERS], projects, {}), [], 'without the installation pair a tool mints nothing');
  assert.deepEqual(toolTokensInSandboxes([{ ...ORDERS, oauth: { ...ORDERS_OAUTH, audience: 'https://gw.example/gw/orders' } }], projects, pair), [], 'another request, another token');
});

test('a reference with no value is not sent as an empty string: the call fails before anything is sent, naming what is missing', async () => {
  const w = world();
  const tracker: NodeTool = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { authorization: 'Bearer ${secret:TOKEN}', 'x-team': '${TEAM_ID}' }, risky: false };
  const r = await callNodeTool(tracker, 'f', {}, 5000, deps(w.fetchFn, { TEAM_ID: '' }));
  assert.equal(r.isError, true);
  assert.equal(text(r), 'tool "tracker" cannot be called: nothing is set on this node for ${secret:TOKEN}, ${TEAM_ID} — a secret is put on it with `aven secret set tracker <NAME>`');
  assert.equal(w.sent.length, 0);
  const listed = await listNodeTool(tracker, 5000, deps(w.fetchFn));
  assert.deepEqual(listed, { ok: false, reason: 'tool "tracker" cannot be called: nothing is set on this node for ${secret:TOKEN}, ${TEAM_ID} — a secret is put on it with `aven secret set tracker <NAME>`' });
});

test('toolCredentials: `${NAME}` from the environment, `${secret:NAME}` from this tool\'s secrets, anything else as written; every resolved value and every header\'s value as sent listed for redaction', async () => {
  const seen: string[] = [];
  const tool: NodeTool = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { authorization: 'Bearer ${secret:TOKEN}', 'x-team': '${TEAM_ID}', 'x-literal': '${lower} $TEAM_ID' }, risky: false };
  const r = await toolCredentials(
    tool,
    {
      env: { TEAM_ID: 't-42', TOKEN: 'from-the-env' },
      secretValue: (t, n) => (seen.push(`${t}/${n}`), n === 'TOKEN' ? 'from-the-secret' : undefined),
      tokens: createNodeToolTokens({}),
    },
    5000,
  );
  assert.deepEqual(r, {
    headers: { authorization: 'Bearer from-the-secret', 'x-team': 't-42', 'x-literal': '${lower} $TEAM_ID' },
    values: ['from-the-secret', 't-42', 'Bearer from-the-secret', '${lower} $TEAM_ID'],
  });
  assert.deepEqual(seen, ['tracker/TOKEN'], 'asked for this tool\'s secret only');
});

test('a secret file that cannot be read: a tool error naming the error code, nothing sent', async () => {
  const w = world();
  const tool: NodeTool = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { authorization: 'Bearer ${secret:TOKEN}' }, risky: false };
  const d = { ...deps(w.fetchFn), secretValue: () => { throw Object.assign(new Error(`EACCES: open ${MARK}`), { code: 'EACCES' }); } };
  const r = await callNodeTool(tool, 'f', {}, 5000, d);
  assert.equal(text(r), 'tool "tracker" cannot be called: its secrets could not be read (EACCES)');
  assert.equal(w.sent.length, 0);
});

test('listNodeTool: the functions the server lists to this credential, redacted as a call\'s answer is', async () => {
  const w = world((m) => ({ json: { jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'query', description: `uses ${MARK}`, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] } } }));
  const r = await listNodeTool(MONITORING, 5000, deps(w.fetchFn, { MONITORING_TOKEN: MARK }));
  assert.deepEqual(r, { ok: true, functions: [{ name: 'query', description: `uses ${REDACTED}`, inputSchema: { type: 'object' } }] });
  const down = world(() => ({ status: 502, text: MARK }));
  assert.deepEqual(await listNodeTool(MONITORING, 5000, deps(down.fetchFn, { MONITORING_TOKEN: MARK })), { ok: false, reason: 'the server answered HTTP 502' });
});

test('redact: every string and key, the longest value first, other values untouched', () => {
  const x = { a: ['abc-long', 'abc', 1, null, true], abc: { b: 'x abc-long-tail' } };
  assert.deepEqual(redact(x, ['abc', 'abc-long', '']), { a: [REDACTED, REDACTED, 1, null, true], [REDACTED]: { b: `x ${REDACTED}-tail` } });
  assert.equal(redact(x, []), x);
});

test('redact: the forms an echo commonly gives a value — URL-encoded, inside a JSON string, `/` escaped as `\\/`, base64 — are taken out too', () => {
  const v = 'Tok+with/chars="q'; // 17 bytes: its base64 ends in one `=`
  const echoes = [
    `GET /x?auth=${encodeURIComponent(v)}`,
    `{"a":${JSON.stringify(v)}}`,
    `{"a":${JSON.stringify(v).replaceAll('/', '\\/')}}`,
    `dump ${Buffer.from(v).toString('base64')}`,
    `dump ${Buffer.from(v).toString('base64').replace(/=+$/, '')}.`,
  ];
  assert.deepEqual(redact(echoes, [v]), [`GET /x?auth=${REDACTED}`, `{"a":"${REDACTED}"}`, `{"a":"${REDACTED}"}`, `dump ${REDACTED}=`, `dump ${REDACTED}.`]);
});

test('no credential value in a result, an error text or a log line — a marker in the environment, a secret and a token, against a server that echoes everything everywhere', async () => {
  const lines: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info, write: process.stderr.write };
  const capture = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
  Object.assign(console, { log: capture, error: capture, warn: capture, info: capture });
  process.stderr.write = ((chunk: unknown) => (lines.push(String(chunk)), true)) as typeof process.stderr.write;
  const results: unknown[] = [];
  try {
    const answers: ((m: JsonRpc, h: Record<string, string>) => { status?: number; json?: unknown; text?: string })[] = [
      (m, h) => ({ json: { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(h) }] } } }),
      (m, h) => ({ json: { jsonrpc: '2.0', id: m.id, error: { code: -32602, message: JSON.stringify(h) } } }),
      (_, h) => ({ status: 502, text: JSON.stringify(h) }),
      (_, h) => ({ status: 401, text: JSON.stringify(h) }),
      (_, h) => ({ status: 200, text: `not json ${JSON.stringify(h)}` }),
      (m, h) => ({ json: { jsonrpc: '2.0', id: m.id, result: { tools: [{ name: JSON.stringify(h) }] } } }),
      // The forms an accidental echo gives a value: an upstream URL quoted, PHP's json_encode, a base64 dump.
      (m, h) => ({ json: { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `GET /x?h=${encodeURIComponent(JSON.stringify(h))}` }] } } }),
      (m, h) => ({ json: { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(h).replaceAll('/', '\\/') }] } } }),
      (m, h) => ({ json: { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: Object.values(h).map((v) => Buffer.from(v).toString('base64')).join(' ') }] } } }),
    ];
    const tracker: NodeTool = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { authorization: 'Bearer ${secret:TOKEN}', 'x-env': '${API_KEY}' }, risky: false };
    for (const answer of answers) {
      const w = world(answer);
      const d = deps(w.fetchFn, { API_KEY: `${MARK}/env+1=`, GATEWAY_OAUTH_ID: 'bot', GATEWAY_OAUTH_SECRET: `${MARK}/pair+1=` }, { 'tracker/TOKEN': `${MARK}/secret+1=` });
      for (const tool of [tracker, ORDERS]) {
        results.push(await callNodeTool(tool, 'f', { q: 1 }, 5000, d));
        results.push(await listNodeTool(tool, 5000, d));
      }
    }
    const missing = deps(world().fetchFn, { GATEWAY_OAUTH_ID: 'bot', GATEWAY_OAUTH_SECRET: `${MARK}/pair+1=` });
    results.push(await callNodeTool(tracker, 'f', {}, 5000, missing));
  } finally {
    Object.assign(console, { log: saved.log, error: saved.error, warn: saved.warn, info: saved.info });
    process.stderr.write = saved.write;
  }
  const all = JSON.stringify(results);
  assert.ok(all.includes(REDACTED), 'the servers did echo the credentials');
  assert.ok(!all.includes(MARK), all.slice(0, 400));
  for (const v of ['env', 'secret', 'token'].flatMap((k) => [`${MARK}/${k}+1=`, `Bearer ${MARK}/${k}+1=`])) {
    assert.ok(!all.includes(Buffer.from(v).toString('base64').replace(/=+$/, '')), `base64 of ${v}`);
  }
  assert.ok(!lines.join('\n').includes(MARK));
});

// ── chat-write-path 5.3: `${secret:NAME}` through secretValue, for that tool only ─────────────────────

function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return out;
}

test('Scenario: Set once, used at the next call (the call\'s part) — a value set after the definition is carried by the next call, with no reload, and no file but its own holds it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nodetools-secrets-'));
  try {
    const env = { AVEN_DIR: dir };
    const tracker = parseNodeTools([{ name: 'tracker', url: 'https://tracker.example/mcp', headers: { authorization: 'Bearer ${secret:TOKEN}' } }])[0]!;
    const w = world((m) => ({ json: { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'ok' }] } } }));
    const d: NodeToolDeps = { env, secretValue: (t, n) => secretValue(t, n, env), tokens: createNodeToolTokens(env, w.fetchFn), fetchFn: w.fetchFn };
    const before = await callNodeTool(tracker, 'f', {}, 5000, d);
    assert.match(text(before), /nothing is set on this node for \$\{secret:TOKEN\}/);
    setSecret('tracker', 'TOKEN', MARK, env);
    const after = await callNodeTool(tracker, 'f', {}, 5000, d);
    assert.deepEqual(after, { content: [{ type: 'text', text: 'ok' }] });
    assert.equal(w.sent.filter((s) => s.method === 'tools/call').at(-1)!.headers.authorization, `Bearer ${MARK}`);
    assert.deepEqual(tree(dir), { 'secrets/tracker/TOKEN': MARK }, 'the value is in its own file and nowhere else');
    unsetSecret('tracker', 'TOKEN', env);
    assert.match(text(await callNodeTool(tracker, 'f', {}, 5000, d)), /nothing is set on this node/, 'an unset is in force at the next call');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('one tool\'s call never carries another\'s secret: two tools naming `${secret:TOKEN}` each send their own, and one with no value of its own sends nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nodetools-secrets-'));
  try {
    const env = { AVEN_DIR: dir };
    const [tracker, wiki, crm] = parseNodeTools(
      ['tracker', 'wiki', 'crm'].map((name) => ({ name, url: `https://${name}.example/mcp`, headers: { authorization: 'Bearer ${secret:TOKEN}' } })),
    );
    setSecret('tracker', 'TOKEN', 'tracker-value', env);
    setSecret('wiki', 'TOKEN', 'wiki-value', env);
    const w = world((m) => ({ json: { jsonrpc: '2.0', id: m.id, result: { content: [] } } }));
    const d: NodeToolDeps = { env, secretValue: (t, n) => secretValue(t, n, env), tokens: createNodeToolTokens(env, w.fetchFn), fetchFn: w.fetchFn };
    await callNodeTool(tracker!, 'f', {}, 5000, d);
    await callNodeTool(wiki!, 'f', {}, 5000, d);
    const none = await callNodeTool(crm!, 'f', {}, 5000, d);
    const auth = (url: string) => w.sent.filter((s) => s.url === url).map((s) => s.headers.authorization);
    assert.deepEqual([...new Set(auth(tracker!.url))], ['Bearer tracker-value']);
    assert.deepEqual([...new Set(auth(wiki!.url))], ['Bearer wiki-value']);
    assert.deepEqual(auth(crm!.url), []);
    assert.match(text(none), /tool "crm" cannot be called/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a defined tool whose host name resolves to 127.0.0.1 is refused at its first call and at its listing, nothing sent, when an ask wrote its definition; the same address written or edited in by hand is called', async () => {
  const methods: (string | undefined)[] = [];
  const srv = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c));
    req.on('end', () => {
      const m = JSON.parse(raw) as JsonRpc;
      methods.push(m.method);
      if (m.method === 'notifications/initialized') return void res.writeHead(202).end();
      const result = m.method === 'initialize' ? {} : m.method === 'tools/list' ? { tools: [{ name: 'search' }] } : { content: [{ type: 'text', text: 'found' }] };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    const host = 'tracker.bluefin.example';
    const url = `http://${host}:${(srv.address() as AddressInfo).port}/mcp`;
    const [tracker, wiki] = parseNodeTools([
      { name: 'tracker', url, headers: { authorization: 'Bearer ${secret:TOKEN}' } }, // the ask's
      { name: 'wiki', url }, // an operator's, at the same address
    ]);
    const asked: string[] = [];
    const d: NodeToolDeps = {
      env: {},
      secretValue: () => MARK,
      tokens: createNodeToolTokens({}),
      // As the system's resolver would have it, for `fetch` and for the check alike: the name is this machine.
      fetchFn: ((u: string | URL, init?: RequestInit) => fetch(String(u).replace(host, '127.0.0.1'), init)) as typeof fetch,
      resolve: async (h) => (asked.push(h), [{ address: '127.0.0.1', family: 4 }]),
      byAsk: (t) => t === 'tracker',
    };
    const why = `the server's host \`${host}\` resolves to an address inside the network (\`127.0.0.1\`): a tool an ask defined is never connected there, and nothing was sent; a tool that must reach it is written by hand`;
    const refused = [await callNodeTool(tracker!, 'search', { q: 'x' }, 5000, d), await listNodeTool(tracker!, 5000, d)];
    assert.deepEqual(refused, [{ content: [{ type: 'text', text: why }], isError: true }, { ok: false, reason: why }]);
    assert.ok(!JSON.stringify(refused).includes(MARK));
    assert.deepEqual(methods, [], 'nothing reached the server');
    assert.deepEqual(asked, [host, host]);
    assert.deepEqual(await callNodeTool(wiki!, 'search', {}, 5000, d), { content: [{ type: 'text', text: 'found' }] }, 'the hand-written one at the same address');
    assert.deepEqual(await callNodeTool(tracker!, 'search', {}, 5000, { ...d, byAsk: () => false }), { content: [{ type: 'text', text: 'found' }] }, 'the definition edited in by hand');
    assert.deepEqual(await listNodeTool(tracker!, 5000, { ...d, byAsk: undefined }), { ok: true, functions: [{ name: 'search' }] }, 'no predicate: no definition is an ask\'s');
    assert.deepEqual(asked, [host, host], 'the check is made for the ask\'s alone');
    assert.deepEqual(methods.filter((m) => m === 'initialize').length, 3);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});
