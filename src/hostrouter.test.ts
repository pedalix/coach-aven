import { test } from 'node:test';
import { parseRule } from './rules.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createAuthority } from './authority.js';
import { brainAfterTurn } from './brain/store.js';
import { createChange, type RemoteChanges } from './changeconfig.js';
import type { ConfigJson } from './changes.js';
import { agentProposals, type ChangesChat } from './chat/core/changecommands.js';
import type { MessageView } from './chat/views.js';
import { configText, createConfigStore } from './confighistory.js';
import { configFingerprint } from './inventory.js';
import { initializeFrame } from './claudeSession.js';
import { createHostRouter, daemonRoute, declares, servedServers, sourcesRoute, sourcesWorker, TOOL_TIMEOUT_MS, type SourcesCall } from './hostrouter.js';
import { buildMcpServers } from './mcp.js';
import { memoryRepoDir, mirrorMemory, type MirrorExec } from './memjournal.js';
import { createNodeToolTokens, parseNodeTools, REDACTED, type NodeToolDeps } from './nodetools.js';
import { loadProjects, type ProjectConfig, type ProjectsRegistry } from './projects.js';
import { rulesAtBoot, type NodeSettings } from './ruletable.js';
import { Store, type ChangeProposal } from './state.js';
import { createToolServer, type RemoteTools } from './toolserve.js';
import { APPROVAL_MS, PROPOSE_INSTRUCTIONS, type HostCaller, type HostServerRoute, type JsonRpc } from './hosttools.js';
import { asRecorded, recordedPath, sessionsOf, SHAPES } from './fixtures/hostroutes/today.js';
import { resultOf, testNode, type TestNode } from './fixtures/turn/authority.js';

const project = (slug: string, extra: Partial<ProjectConfig> = {}): ProjectConfig => ({ slug, repos: [`Org/${slug}`], ...extra });
const bluefin = project('bluefin-ops', { sources: { youtrack: { url: 'https://yt', projects: ['CG'] } } });
const own = project('owen-ops', { slackChannel: 'C1', sources: { slack: { workspaces: ['T1'] } }, mcp: [{ name: 'sources', url: 'https://daemon/mcp' }] });
const plain = project('plain');
const caller = (slug: string): HostCaller => ({ slug, conversationKey: 'thread:1' });
const missing = join(mkdtempSync(join(tmpdir(), 'hostrouter-')), 'nope.sqlite');
const noSources: SourcesCall = async () => assert.fail('no sources call expected');
const fakeMessaging = { sendMessage: () => ({ ok: true, data: {} }) } as unknown as import('./messaging/service.js').Messaging;

test('routesFor — host for every project (brain_history; messaging adds its tools), sources only for a sources project, and a project\'s own server of either name wins', () => {
  const off = createHostRouter({ replicaPath: () => missing, sources: noSources });
  assert.deepEqual(off.routesFor(caller('plain'), plain).map((r) => r.name), ['host'], 'no messaging, no sources → `host` with brain_history alone');
  assert.deepEqual(off.routesFor(caller('bluefin-ops'), bluefin).map((r) => r.name), ['host', 'sources'], 'sources needs no flag — only the project block');
  assert.deepEqual(off.routesFor(caller('owen-ops'), own).map((r) => r.name), ['host'], 'a declared `sources` server is the project\'s own; the bot registers none');
  const on = createHostRouter({ replicaPath: () => missing, sources: noSources, messaging: () => fakeMessaging });
  const both = project('bluefin-ops', { sources: { youtrack: { url: 'https://yt', projects: ['CG'] } }, messaging: { send: true } });
  assert.deepEqual(on.routesFor(caller('bluefin-ops'), both).map((r) => [r.name, r.timeoutMs]), [['host', 30_000], ['sources', 90_000]]);
  assert.deepEqual(on.routesFor(caller('plain'), project('plain', { mcp: [{ name: 'host', command: 'own' }], messaging: { send: true } })).map((r) => r.name), [], 'a declared `host` wins too');
  assert.equal(declares(own, 'sources'), true);
  assert.equal(declares(bluefin, 'sources'), false);
});

// OpenSpec agent-inventory D3 (task 1.4): the registration decision is one pure function the router and the inventory share.
test('servedServers — the one rule: `host` unless declared, `sources` only with a block and unless declared; the router registers exactly these names', () => {
  const ownHost = project('caldora', { mcp: [{ name: 'host', command: 'own-host' }], messaging: { send: true }, sources: { youtrack: { url: 'https://yt', projects: ['CD'] } } });
  assert.deepEqual(servedServers(plain), ['host']);
  assert.deepEqual(servedServers(bluefin), ['host', 'sources']);
  assert.deepEqual(servedServers(own), ['host'], 'a declared `sources` entry is the project\'s own');
  assert.deepEqual(servedServers(ownHost), ['sources'], 'a project that declares its own `host` entry gets no `host` from the bot, messaging or not');
  assert.deepEqual(servedServers(project('shop', { mcp: [{ name: 'sources', url: 'https://daemon.example/mcp' }] })), ['host'], 'a `sources` entry without a block changes nothing');
  const router = createHostRouter({ replicaPath: () => missing, sources: noSources, messaging: () => fakeMessaging });
  for (const p of [plain, bluefin, own, ownHost]) assert.deepEqual(router.routesFor(caller(p.slug), p).map((r) => r.name), servedServers(p), p.slug);
});

test('sourcesRoute — a missing replica answers a tools/call as a tool error; a failing call becomes a JSON-RPC error; notifications pass', async () => {
  assert.deepEqual(await sourcesRoute({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stats', arguments: {} } }, missing, 'bluefin-ops', noSources), { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'sources: the replica for bluefin-ops is not available yet' }], isError: true } });
  const boom: SourcesCall = async () => { throw new Error('worker exited'); };
  assert.deepEqual(await sourcesRoute({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, missing, 'bluefin-ops', boom), { jsonrpc: '2.0', id: 3, error: { code: -32603, message: 'sources: worker exited' } });
  assert.equal(await sourcesRoute({ jsonrpc: '2.0', method: 'notifications/initialized' }, missing, 'bluefin-ops', boom), undefined);
});

test('sourcesWorker — the real tool table answers on a worker thread, in the given zone; a call that outlives its limit restarts the worker', async () => {
  // a minimal store the table can open: an empty sqlite file with the schema the server checks lazily
  const dir = mkdtempSync(join(tmpdir(), 'hostrouter-db-'));
  const db = join(dir, 'store.sqlite');
  new DatabaseSync(db).close();
  const call = sourcesWorker('Europe/Zurich');
  const list = (await call({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, db)) as JsonRpc & { result: { tools: { name: string }[] } };
  assert.ok(list.result.tools.some((t) => t.name === 'unanswered') && list.result.tools.some((t) => t.name === 'search'), 'the same twelve tools');
  const init = (await call({ jsonrpc: '2.0', id: 2, method: 'initialize', params: {} }, db)) as JsonRpc & { result: { serverInfo: { name: string } } };
  assert.equal(init.result.serverInfo.name, 'sources');
  assert.ok(list.result.tools.some((t) => t.name === 'attribution' && /the project's time zone \(stats\.tz; Europe\/Zurich unless/.test((t as { description?: string }).description ?? '')), 'descriptions name the worker\'s default zone (set before the table is imported)');
  assert.equal(await call({ jsonrpc: '2.0', method: 'notifications/initialized' }, db), undefined);
  // a copy of an empty db is still a db: two calls in flight are answered in order, each with its own id
  copyFileSync(db, join(dir, 'b.sqlite'));
  const both = await Promise.all([call({ jsonrpc: '2.0', id: 3, method: 'ping' }, db), call({ jsonrpc: '2.0', id: 4, method: 'ping' }, join(dir, 'b.sqlite'))]);
  assert.deepEqual(both.map((r) => r?.id), [3, 4]);
  // a 1 ms limit cannot be met: the call fails, and the next call works on a fresh worker
  const tight = sourcesWorker('UTC', 1);
  await assert.rejects(() => tight({ jsonrpc: '2.0', id: 5, method: 'tools/list' }, db), /no answer within 0 s — the worker is restarted/);
});

test('daemonRoute — tools/call goes to the daemon; initialize and tools/list stay local; an unreachable daemon is a tool error, never a dead server', async () => {
  const cfg = { url: 'http://127.0.0.1:3416', tokenEnv: 'X_TOKEN' };
  const local: SourcesCall = async (m) => ({ jsonrpc: '2.0', id: m.id ?? null, result: { local: m.method } });
  const forwarded: JsonRpc[] = [];
  const up = async (_c: typeof cfg, slug: string, m: JsonRpc): Promise<JsonRpc> => {
    forwarded.push(m);
    return { jsonrpc: '2.0', id: m.id ?? null, result: { daemon: slug } };
  };
  assert.deepEqual(await daemonRoute({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, cfg, 'acme', local, up), { jsonrpc: '2.0', id: 1, result: { local: 'initialize' } });
  assert.deepEqual(await daemonRoute({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, cfg, 'acme', local, up), { jsonrpc: '2.0', id: 2, result: { local: 'tools/list' } });
  assert.equal(forwarded.length, 0, 'a session opens without the daemon');
  assert.deepEqual(await daemonRoute({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'stats', arguments: {} } }, cfg, 'acme', local, up), { jsonrpc: '2.0', id: 3, result: { daemon: 'acme' } });
  const down = async (): Promise<JsonRpc> => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:3416');
  };
  const r = await daemonRoute({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'stats', arguments: {} } }, cfg, 'acme', local, down);
  assert.deepEqual(r, { jsonrpc: '2.0', id: 4, result: { content: [{ type: 'text', text: 'sources: the daemon for acme is unavailable (connect ECONNREFUSED 127.0.0.1:3416)' }], isError: true } });
  // the router picks the daemon route for a project with `sources.daemon`
  const viaDaemon = project('acme', { sources: { youtrack: { url: 'https://yt', projects: ['AC'] }, daemon: cfg } });
  const router = createHostRouter({ replicaPath: () => missing, sources: local, forward: up });
  const route = router.routesFor(caller('acme'), viaDaemon).find((x) => x.name === 'sources');
  assert.deepEqual(await route!.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'stats', arguments: {} } }), { jsonrpc: '2.0', id: 5, result: { daemon: 'acme' } });
});

// ── agent messaging (OpenSpec agent-messaging, tasks 3.5 / 5.1) ─────────────────────────────────────
const sender = project('owen-ops', { messaging: { send: true } });
const answerOnly = project('caldora', { messaging: { accept: ['owen-ops'] } });
const toolNames = async (r: ReturnType<typeof createHostRouter>, c: HostCaller, p: ProjectConfig): Promise<string[] | undefined> => {
  const host = r.routesFor(c, p).find((x) => x.name === 'host');
  if (!host) return undefined;
  const list = (await host.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as { result: { tools: { name: string }[] } };
  return list.result.tools.map((t) => t.name);
};
test('a project without messaging: `host` carries brain_history alone — with or without the service', async () => {
  for (const messaging of [undefined, () => fakeMessaging]) {
    const r = createHostRouter({ replicaPath: () => missing, sources: noSources, ...(messaging ? { messaging } : {}) });
    assert.deepEqual(await toolNames(r, caller('plain'), plain), ['brain_history']);
  }
});

test('no messaging tool without the gate: a messaging project without the service started gets brain_history alone', async () => {
  const r = createHostRouter({ replicaPath: () => missing, sources: noSources, messaging: () => undefined });
  assert.deepEqual(await toolNames(r, caller('owen-ops'), sender), ['brain_history']);
});

test('messaging without dispatch: a sending project gets the messaging tools — no propose or registry exists; an answer-only project outside a task gets none', async () => {
  const r = createHostRouter({ replicaPath: () => missing, sources: noSources, messaging: () => fakeMessaging });
  assert.deepEqual(await toolNames(r, caller('owen-ops'), sender), ['send_message', 'get_task', 'cancel_task', 'agents', 'brain_history']);
  assert.deepEqual(await toolNames(r, caller('caldora'), answerOnly), ['brain_history']);
});

test('retired flag: DISPATCH=1 in the environment changes no session\'s tools (retire-agent-dispatch)', async (t) => {
  const prev = process.env.DISPATCH;
  t.after(() => (prev === undefined ? delete process.env.DISPATCH : (process.env.DISPATCH = prev)));
  const names = async () => {
    const r = createHostRouter({ replicaPath: () => missing, sources: noSources, messaging: () => fakeMessaging });
    return [await toolNames(r, caller('owen-ops'), sender), await toolNames(r, caller('plain'), plain), r.routesFor(caller('bluefin-ops'), bluefin).map((x) => x.name)];
  };
  delete process.env.DISPATCH;
  const without = await names();
  process.env.DISPATCH = '1';
  assert.deepEqual(await names(), without);
});

test('shadow conversation: request_input, and the sending tools when the project may send', async () => {
  const on = createHostRouter({ replicaPath: () => missing, sources: noSources, messaging: () => fakeMessaging });
  const shadow: HostCaller = { slug: 'caldora', conversationKey: `a2a:home:${'a'.repeat(24)}:caldora` };
  assert.deepEqual(await toolNames(on, shadow, answerOnly), ['request_input']);
  assert.deepEqual(await toolNames(on, { ...shadow, slug: 'owen-ops' }, sender), ['send_message', 'get_task', 'cancel_task', 'agents', 'request_input']);
});

test('a host tool call needs no transport: send_message is answered in-process, with the call’s control request id', async () => {
  const seen: unknown[] = [];
  const m = { sendMessage: (c: unknown, a: unknown, rid: string) => (seen.push([c, a, rid]), { ok: true, data: { taskId: 't', state: 'submitted' } }) } as unknown as import('./messaging/service.js').Messaging;
  const r = createHostRouter({ replicaPath: () => missing, sources: noSources, messaging: () => m });
  const host = r.routesFor(caller('owen-ops'), sender).find((x) => x.name === 'host')!;
  const reply = (await host.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'send_message', arguments: { target: 'caldora', text: 'q' } } }, { requestId: 'req-uuid-1' })) as { result: { content: { text: string }[] } };
  assert.deepEqual(JSON.parse(reply.result.content[0]!.text), { taskId: 't', state: 'submitted' });
  assert.deepEqual(seen, [[{ slug: 'owen-ops', conversationKey: 'thread:1' }, { target: 'caldora', text: 'q' }, 'req-uuid-1']]);
});

// Company brain: `brain_history` rides the `host` server for every project, messaging or not. The project is the
// caller's — the tool takes no project argument.
test('brain: every project gets brain_history on `host`; a shadow conversation and a project with its own `host` get none', async () => {
  const plain = { slug: 'skishop', repos: ['o/r'] } as unknown as ProjectConfig;
  const caller = { slug: 'skishop', conversationKey: 'thread:1' };
  const names = async (r: ReturnType<typeof createHostRouter>, c = caller, p = plain): Promise<string[]> => {
    const host = r.routesFor(c, p).find((x) => x.name === 'host');
    if (!host) return [];
    const list = (await host.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' })) as { result: { tools: { name: string }[] } };
    return list.result.tools.map((t) => t.name);
  };
  const later = () => ({ count: 0 });
  const on = createHostRouter({ replicaPath: () => '/nope', sources: async () => undefined, laterTurns: later });
  assert.deepEqual(await names(on), ['brain_history']);
  assert.deepEqual(await names(on, { slug: 'skishop', conversationKey: `a2a:home:${'a'.repeat(24)}:skishop` }), []);
  assert.deepEqual(await names(on, caller, { ...plain, mcp: [{ name: 'host' }] } as unknown as ProjectConfig), []);
});

test('brain_history: the caller\'s own project is answered from its log; the same ticket asked from another project finds nothing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aven-brainhist-'));
  const prev = process.env.AVEN_DIR;
  process.env.AVEN_DIR = dir;
  t.after(() => {
    if (prev === undefined) delete process.env.AVEN_DIR;
    else process.env.AVEN_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, 'brain', 'skishop'), { recursive: true });
  const entry = (at: string, key: string, answer: string) => JSON.stringify({ at, key, turnId: `t-${at}`, question: 'Why twice?', answer, records: ['glacier-12.md'], tickets: ['GLACIER-12'], link: 'https://chat.example/t/1' });
  writeFileSync(join(dir, 'brain', 'skishop', 'answers.jsonl'), `${entry('2026-05-02T08:00:00.000Z', 'thread:1', 'The export joins twice.')}\n${entry('2026-05-09T08:00:00.000Z', 'thread:2', 'Fixed in the March release.')}\n`);
  const r = createHostRouter({ replicaPath: () => '/nope', sources: async () => undefined, laterTurns: (key) => (key === 'thread:2' ? { count: 2, last: '2026-05-10T08:00:00.000Z' } : { count: 0 }) });
  const ask = async (slug: string): Promise<string> => {
    const host = r.routesFor({ slug, conversationKey: 'thread:9' }, { slug, repos: ['o/r'] } as unknown as ProjectConfig).find((x) => x.name === 'host')!;
    const res = (await host.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'brain_history', arguments: { query: 'GLACIER-12' } } })) as { result: { content: { text: string }[] } };
    return res.result.content[0].text;
  };
  const mine = await ask('skishop');
  assert.match(mine, /2 logged answers for "GLACIER-12", oldest first:/);
  assert.match(mine, /── 1\. 2026-05-02 — https:\/\/chat\.example\/t\/1 — no later turn in that conversation/);
  assert.match(mine, /── 2\. 2026-05-09 — https:\/\/chat\.example\/t\/1 — 2 later turns in that conversation \(last 2026-05-10\)/);
  assert.equal(await ask('otherproject'), 'No logged answer for "GLACIER-12" in this project.');
});

// ── a project's plugged tools (OpenSpec shared-tools 2.3, 2.4, 7.3) ─────────────────────────────────────────────
// Each tool a project plugs in is a route named after it, after `host` and `sources`, served by toolserve.ts; a call
// goes through the session's seam (session-authority D6) before it runs. Without the tool server — the rules off —
// and without a plugged tool, every session's routes and the sandbox's MCP configuration are today's, byte for byte:
// held to the snapshot recorded from the router as it was (src/fixtures/hostroutes/).

const MARK = 'MARKER-9d2c';
const NOTES = { name: 'notes', url: 'https://notes.example/mcp', headers: { authorization: 'Bearer ${NOTES_TOKEN}' }, risky: false };
const ORDERS = { name: 'orders', url: 'https://orders.example/mcp', risky: true };

/** The tool servers as one fake `fetch`; each lists `functions` and answers a call with `answer` (default: what it was sent, and how). */
function toolServers(o: { functions?: Record<string, unknown>[]; down?: () => boolean } = {}) {
  const sent: { url: string; method: string; headers: Record<string, string>; body: JsonRpc }[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers));
    const m = JSON.parse(String(init?.body)) as JsonRpc;
    sent.push({ url: String(url), method: String(m.method), headers, body: m });
    if (o.down?.()) return new Response(MARK, { status: 502 });
    if (m.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18' } });
    if (m.method === 'notifications/initialized') return new Response('', { status: 202 });
    if (m.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: m.id, result: { tools: o.functions ?? [{ name: 'search', description: 'search the notes', inputSchema: { type: 'object' } }] } });
    return Response.json({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `${String(m.params?.name)} ran; you sent ${headers.authorization}` }] } });
  }) as typeof fetch;
  return { fetchFn, sent, calls: () => sent.filter((s) => s.method === 'tools/call') };
}

const credentialsOf = (fetchFn: typeof fetch): NodeToolDeps => ({ env: { NOTES_TOKEN: MARK }, secretValue: () => undefined, tokens: createNodeToolTokens({}, fetchFn), fetchFn });
const toolRouter = (reg: { current: Pick<ProjectsRegistry, 'tools' | 'projects'> }, fetchFn: typeof fetch, remote?: RemoteTools) =>
  createHostRouter({ replicaPath: () => missing, sources: noSources, laterTurns: () => ({ count: 0 }), tools: createToolServer({ registry: () => reg.current, credentials: credentialsOf(fetchFn), ...(remote ? { remote } : {}) }) });
const ask = (route: HostServerRoute, m: Omit<JsonRpc, 'jsonrpc'>) => route.handle({ jsonrpc: '2.0', ...m }, { requestId: 'req-1' });

test('Scenario: Today\'s installation (shared-tools *Without tools nothing changes*, host-tools *Nothing is registered without the gate*) — every session of the prod- and home-shaped registries registers today\'s servers with today\'s answers, and the sandbox today\'s MCP configuration: byte for byte the recorded snapshot, with the tool server or without', async () => {
  for (const shape of SHAPES) {
    const recorded = readFileSync(recordedPath(shape), 'utf8');
    assert.equal(asRecorded(await sessionsOf(shape)), recorded, `${shape}: without the tool server`);
    const reg = { current: { projects: [], tools: [] } };
    const tools = createToolServer({ registry: () => reg.current, credentials: credentialsOf(toolServers().fetchFn) });
    assert.equal(asRecorded(await sessionsOf(shape, { tools })), recorded, `${shape}: with it, and no project plugging a tool`);
  }
});

test('Scenario: A plugged tool — `tools: ["notes"]` gets the route `notes` after `host` and `sources`, its handshake answered here and its list the server\'s own, asked with the tool\'s credential', async () => {
  const w = toolServers({ functions: [{ name: 'search', description: 'search the notes', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] });
  const ops = project('ops', { sources: { youtrack: { url: 'https://yt', projects: ['OP'] } }, tools: ['notes'] });
  const reg = { current: { projects: [ops], tools: parseNodeTools([NOTES]) } };
  const routes = toolRouter(reg, w.fetchFn).routesFor(caller('ops'), ops);
  assert.deepEqual(routes.map((r) => [r.name, r.timeoutMs, r.node ?? null, r.risky ?? false]), [['host', 30_000, null, false], ['sources', 90_000, null, false], ['notes', TOOL_TIMEOUT_MS, null, false]]);
  assert.equal(TOOL_TIMEOUT_MS, 130_000, 'the link\'s two-minute deadline and ten seconds (D8)');
  const notes = routes[2]!;
  assert.deepEqual(await ask(notes, { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }), { jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '1.0.0' } } });
  assert.equal(w.sent.length, 0, 'the handshake is answered here');
  assert.deepEqual(await ask(notes, { id: 2, method: 'tools/list' }), { jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'search', description: 'search the notes', inputSchema: { type: 'object' } }] } }, 'the server\'s own list; no hint passes');
  assert.equal(w.sent.find((s) => s.method === 'tools/list')!.headers.authorization, `Bearer ${MARK}`);
  assert.deepEqual(initializeFrame(routes, 'init-1').request, { subtype: 'initialize', sdkMcpServers: ['host', 'sources', 'notes'], sdkMcpServerConfigs: { host: { timeout: 30_000 }, sources: { timeout: 90_000 }, notes: { timeout: TOOL_TIMEOUT_MS } } });
});

test('Scenario: A plugged tool (host-tools) — a project with no `sources` block and no `messaging` plugs in `monitoring`: `host`, listing `brain_history` alone as without the field, then `monitoring`', async () => {
  const w = toolServers({ functions: [{ name: 'error_rate', inputSchema: { type: 'object' } }] });
  const monitoring = { name: 'monitoring', url: 'https://observe.example/mcp', risky: false };
  const ops = project('ops', { tools: ['monitoring'] });
  const reg = { current: { projects: [ops], tools: parseNodeTools([monitoring]) } };
  const router = toolRouter(reg, w.fetchFn);
  const routes = router.routesFor(caller('ops'), ops);
  assert.deepEqual(routes.map((r) => r.name), ['host', 'monitoring']);
  const without = router.routesFor(caller('ops'), project('ops'));
  assert.deepEqual(without.map((r) => r.name), ['host']);
  const listOf = async (r: HostServerRoute) => JSON.stringify(await ask(r, { id: 1, method: 'tools/list' }));
  assert.equal(await listOf(routes[0]!), await listOf(without[0]!), '`host` byte for byte as without the field');
  assert.match(await listOf(routes[0]!), /"tools":\[\{"name":"brain_history"/);
  assert.equal((JSON.parse(await listOf(routes[0]!)) as { result: { tools: unknown[] } }).result.tools.length, 1);
  assert.deepEqual((await ask(routes[1]!, { id: 2, method: 'tools/list' }) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name), ['error_rate']);
});

test('Scenario: Its own node\'s tool and another\'s — `caldora` with `"tools": ["notes", "server/monitoring"]`: the agent sees the servers `notes` and `monitoring`; the sandbox\'s MCP configuration is what it was without them; another node\'s tool lists nothing and reads `not reachable yet` until calls cross nodes', async () => {
  const w = toolServers();
  const mcp = [{ name: 'calendar', url: 'https://calendar.example/mcp' }];
  const caldora = project('caldora', { organisation: 'bluefin', mcp, tools: ['notes', 'server/monitoring'] });
  const reg = { current: { projects: [caldora], tools: parseNodeTools([NOTES]) } };
  const routes = toolRouter(reg, w.fetchFn).routesFor(caller('caldora'), caldora);
  assert.deepEqual(routes.map((r) => [r.name, r.node ?? null]), [['host', null], ['notes', null], ['monitoring', 'server']]);
  assert.deepEqual(initializeFrame(routes, 'init-1').request.sdkMcpServers, ['host', 'notes', 'monitoring']);
  // A new session of caldora, through the engine, with the field and without: what the sandbox's
  // /root/.mcp-config.json is written from (`seedMcpConfig` gets the session's `mcp`) is the same, byte for byte.
  const opened = async (p: ProjectConfig) => {
    const node = testNode({ settings: LAPTOP, registry: { projects: [p], tools: parseNodeTools([NOTES]) }, state: { operators: [{ user: 'U0OWEN', by: 'U0OWEN', at }], chats: { [OWEN_S1]: chatOf(OWEN_S1, 'caldora', 'slack:U0OWEN') } }, router: (r) => toolRouter(r, w.fetchFn) });
    await node.turn(OWEN_S1, p, async () => 'Done.', { asker: 'U0OWEN', thread: OWEN_S1.slice('thread:'.length) });
    return node.opened(OWEN_S1)!;
  };
  const withTools = await opened(caldora);
  const withoutTools = await opened(project('caldora', { organisation: 'bluefin', mcp }));
  assert.deepEqual(withTools.hostServers.map((h) => h.name), ['host', 'notes', 'monitoring'], 'the agent sees `notes` and `monitoring`');
  assert.deepEqual(withoutTools.hostServers.map((h) => h.name), ['host']);
  assert.equal(JSON.stringify(withTools.mcp), JSON.stringify(withoutTools.mcp), 'the session\'s sandbox MCP entries: what they were without them');
  assert.equal(JSON.stringify({ mcpServers: buildMcpServers(withTools.mcp as typeof mcp, {}) }), JSON.stringify({ mcpServers: buildMcpServers(mcp, {}) }));
  const monitoring = routes[2]!;
  assert.deepEqual(await ask(monitoring, { id: 1, method: 'tools/list' }), { jsonrpc: '2.0', id: 1, result: { tools: [] } });
  const r = (await ask(monitoring, { id: 2, method: 'tools/call', params: { name: 'error_rate', arguments: {} } })) as { result: { content: { text: string }[]; isError: boolean } };
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0]!.text, /^not reachable yet/);
  assert.equal(w.sent.length, 0);
});

test('the route\'s timeout is raised only for a server with a risky tool, by the approval\'s wait; the mark is the holder\'s definition, whatever the server says of a function', async () => {
  const w = toolServers({ functions: [{ name: 'refund', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] });
  const shop = project('shop', { organisation: 'bluefin', tools: ['notes', 'orders'] });
  const reg = { current: { projects: [shop], tools: parseNodeTools([NOTES, ORDERS]) } };
  const routes = toolRouter(reg, w.fetchFn).routesFor(caller('shop'), shop);
  assert.deepEqual(routes.map((r) => [r.name, r.timeoutMs, r.risky ?? false]), [['host', 30_000, false], ['notes', TOOL_TIMEOUT_MS, false], ['orders', TOOL_TIMEOUT_MS + APPROVAL_MS, true]]);
  assert.deepEqual(await ask(routes[2]!, { id: 1, method: 'tools/list' }), { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'refund', inputSchema: { type: 'object' } }] } });
});

test('the server down: the call reads the D10 tool error, never the server\'s body, and is not retried', async () => {
  let down = false;
  const w = toolServers({ down: () => down });
  const caldora = project('caldora', { tools: ['notes'] });
  const reg = { current: { projects: [caldora], tools: parseNodeTools([NOTES]) } };
  const notes = toolRouter(reg, w.fetchFn).routesFor(caller('caldora'), caldora)[1]!;
  const ok = (await ask(notes, { id: 1, method: 'tools/call', params: { name: 'search', arguments: { q: 'Harbor' } } })) as { result: unknown };
  assert.deepEqual(ok.result, { content: [{ type: 'text', text: `search ran; you sent ${REDACTED}` }] }, 'the node\'s credential reached the server and comes back redacted');
  down = true;
  const before = w.sent.length;
  const r = (await ask(notes, { id: 2, method: 'tools/call', params: { name: 'search', arguments: { q: 'Harbor' } } })) as { result: { content: { text: string }[]; isError: boolean } };
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0]!.text, /HTTP 502/);
  assert.ok(!JSON.stringify(r).includes(MARK));
  assert.equal(w.sent.length - before, 1, 'sent once');
});

// Through the real turn engine and the authority of an installation shaped like the model's `laptop` / `server`
// (openspec/model/aven.qnt): Owen is laptop's operator, Mira server's; Sam owns a session on each.
const LAPTOP: NodeSettings = { installation: 'laptop', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true };
const OWEN_S1 = 'thread:1733832000.0001';
const SAM_S6 = 'thread:1733832000.0006';
const at = '2026-12-01T10:00:00.000Z';
const chatOf = (key: string, slug: string, owner: string) => ({ threadTs: key, slug, owner, updatedAt: at });

function laptop(o: { caldora?: Partial<ProjectConfig>; ops?: Partial<ProjectConfig>; fetchFn: typeof fetch; remote?: RemoteTools }) {
  const caldora = project('caldora', { organisation: 'bluefin', tools: ['notes'], ...o.caldora });
  const ops = project('ops', { organisation: 'bluefin', ...o.ops });
  const node = testNode({
    settings: LAPTOP,
    registry: { projects: [caldora, ops], tools: parseNodeTools([NOTES]) },
    state: {
      operators: [{ user: 'U0OWEN', by: 'U0OWEN', at }],
      chats: { [OWEN_S1]: chatOf(OWEN_S1, 'caldora', 'slack:U0OWEN'), [SAM_S6]: chatOf(SAM_S6, 'caldora', 'slack:U0SAM') },
    },
    router: (reg) => toolRouter(reg, o.fetchFn, o.remote),
    ...(o.remote ? { remote: { risky: (t) => o.remote!.risky(t.node ?? 'laptop', t.name, caldora) } } : {}),
  });
  return { node, caldora, ops };
}

const callIn = async (node: TestNode, key: string, p: ProjectConfig, asker: string, server: string, fn: string, args: unknown) => {
  let out!: { text: string; isError: boolean };
  await node.turn(key, p, async (a) => ((out = resultOf(await a.call(server, fn, args))), 'Done.'), { asker, thread: key.slice('thread:'.length) });
  return out;
};

test('pluggedIsNotAllowedTest — `notes` is plugged into caldora on laptop: Sam\'s session is refused by the rules and nothing is sent; Owen\'s, the operator\'s, calls it with laptop\'s credential and reads the answer redacted', async () => {
  const w = toolServers();
  const { node, caldora } = laptop({ fetchFn: w.fetchFn });
  assert.deepEqual(await callIn(node, SAM_S6, caldora, 'U0SAM', 'notes', 'search', { q: 'Harbor' }), { text: "not allowed: no rule lets this session call `tool:notes`. One of this node's operators can allow it: `allow project:caldora call tool:notes` lets every session of `caldora` call it", isError: true });
  assert.equal(w.calls().length, 0, 'nothing sent');
  assert.deepEqual(await callIn(node, OWEN_S1, caldora, 'U0OWEN', 'notes', 'search', { q: 'Harbor' }), { text: `search ran; you sent ${REDACTED}`, isError: false });
  assert.equal(w.calls().length, 1);
  assert.equal(w.calls()[0]!.headers.authorization, `Bearer ${MARK}`);
  assert.deepEqual(w.calls()[0]!.body.params, { name: 'search', arguments: { q: 'Harbor' } });
  assert.deepEqual(node.lines().filter((l) => l.act === 'call').map((l) => [l.session, l.person, l.on, l.answer]), [[SAM_S6, 'slack:U0SAM', 'tool:notes', 'refused'], [OWEN_S1, 'slack:U0OWEN', 'tool:notes', 'done']]);
});

test('Scenario: Plugged is not allowed — until laptop holds `project:caldora call tool:notes`', async () => {
  const w = toolServers();
  const { node, caldora } = laptop({ fetchFn: w.fetchFn });
  node.allow('slack:U0OWEN', 'project:caldora call tool:notes');
  assert.equal((await callIn(node, SAM_S6, caldora, 'U0SAM', 'notes', 'search', {})).isError, false);
  assert.equal(node.lines().at(-1)!.by, 'project:caldora call tool:notes');
});

test('nodesRuleIsForOtherNodesTest (Scenario: A rule for the other nodes) — `server` holds `nodes:bluefin call tool:orders`; Sam\'s session of shop calls `orders`: refused at once, nothing sent', async () => {
  const w = toolServers();
  const shop = project('shop', { organisation: 'bluefin', tools: ['orders'] });
  const SAM_S2 = 'thread:1733832000.0002';
  const node = testNode({
    settings: { installation: 'server', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true, contexts: [{ org: 'bluefin', operators: 'operators' }] },
    registry: { projects: [shop], tools: parseNodeTools([ORDERS]) },
    state: { operators: [{ user: 'U0MIRA', by: 'U0MIRA', at }], chats: { [SAM_S2]: chatOf(SAM_S2, 'shop', 'slack:U0SAM') } },
    organisations: { holds: (o) => o === 'bluefin', projectOrg: (p) => (p.name === 'shop' ? 'bluefin' : ''), member: () => false, validSignIns: () => [] },
    router: (reg) => toolRouter(reg, w.fetchFn),
  });
  node.allow('slack:U0MIRA', 'nodes:bluefin call tool:orders');
  // call("s2", "orders", "sam", "sam"): nothing an approval could change lets it through, so nobody is asked
  const out = await callIn(node, SAM_S2, shop, 'U0SAM', 'orders', 'refund', { order: 'A-1001' });
  assert.deepEqual(out, { text: "not allowed: no rule lets this session call `tool:orders`. One of this node's operators can allow it: `allow project:shop call tool:orders` lets every session of `shop` call it", isError: true });
  assert.equal(w.calls().length, 0, 'nothing sent');
  assert.equal(node.posts.filter((p) => p.view.kind === 'question').length, 0, 'decided at once');
  assert.deepEqual(node.lines().filter((l) => l.act === 'call').map((l) => [l.session, l.person, l.on, l.answer]), [[SAM_S2, 'slack:U0SAM', 'tool:orders', 'refused']]);
});

// A project's memory (7.3): caldora's records mirrored to the host's copy as a turn's end does it (brain/store.ts),
// read by a session of ops on the same node.
const REFUNDS = '---\nname: Refunds\nkind: investigation\nstatus: answered\nticket: CAL-7\n---\nRefunds within 21 days of the order, per the shop terms.\n';
async function caldoraMemory(): Promise<{ dir: string; restore: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), 'hostrouter-mem-'));
  const prev = process.env.AVEN_DIR;
  process.env.AVEN_DIR = dir;
  const files: Record<string, string> = { 'MEMORY.md': '- [Refunds](refunds.md)\n', 'refunds.md': REFUNDS };
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const exec: MirrorExec = async (command) => {
    if (command.includes('base64 <')) {
      const names = [.../'([^']+)'/g[Symbol.matchAll](/for f in (.*?); do/.exec(command)![1]!)].map((m) => m[1]!);
      return { exitCode: 0, result: names.filter((n) => n in files).map((n) => `${n} ${Buffer.from(files[n]!).toString('base64')}\n`).join('') };
    }
    return { exitCode: 0, result: Object.entries(files).map(([n, c]) => `${sha(c)}  ${n}`).join('\n') };
  };
  await brainAfterTurn({ mirrorMemory: (m) => mirrorMemory(exec, memoryRepoDir('caldora'), '/mem', m), memoryReads: () => ['refunds.md'] }, 'caldora', {
    turnId: 't1', key: 'thread:1733832000.0900', by: 'person', question: 'refunds after 25 days?', answer: 'no', logAnswer: false,
  });
  return {
    dir,
    restore: () => {
      if (prev === undefined) delete process.env.AVEN_DIR;
      else process.env.AVEN_DIR = prev;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('Scenario: The neighbour\'s memory — ops plugs in `memory-caldora`, laptop holds `project:ops call tool:memory-caldora`: Sam\'s session of ops reads caldora\'s record `refunds.md` with its kind, its status and its provenance, and the record holds the call', async () => {
  const mem = await caldoraMemory();
  try {
    const w = toolServers();
    const { node, ops } = laptop({ fetchFn: w.fetchFn, ops: { tools: ['memory-caldora'] } });
    node.allow('slack:U0OWEN', 'project:ops call tool:memory-caldora');
    const SAM_OPS = 'thread:1733832000.0007';
    let listed: unknown;
    let out!: { text: string; isError: boolean };
    await node.turn(SAM_OPS, ops, async (a) => {
      listed = await a.list('memory-caldora');
      out = resultOf(await a.call('memory-caldora', 'record', { name: 'refunds.md' }));
      return 'Done.';
    }, { asker: 'U0SAM', thread: '1733832000.0007' });
    assert.deepEqual((listed as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name), ['records', 'record']);
    assert.equal(out.isError, false, out.text);
    const got = JSON.parse(out.text) as { index: { name: string; kind: string; status: string; provenance?: unknown }; text: string };
    assert.equal(got.text, REFUNDS);
    assert.deepEqual([got.index.name, got.index.kind, got.index.status, got.index.provenance !== undefined], ['refunds.md', 'investigation', 'answered', true]);
    assert.deepEqual(node.lines().filter((l) => l.act === 'call').map((l) => [l.session, l.person, l.on, l.answer, l.by]), [[SAM_OPS, 'slack:U0SAM', 'tool:memory-caldora', 'done', 'project:ops call tool:memory-caldora']]);
    assert.equal(w.sent.length, 0, 'no server: the host\'s copy');
  } finally {
    mem.restore();
  }
});

test('Scenario: Plugged, and no rule — `memory-caldora` plugged into ops, no rule covers Sam\'s session: refused `not allowed` and recorded, and nothing of caldora\'s memory is returned', async () => {
  const mem = await caldoraMemory();
  try {
    const { node, ops } = laptop({ fetchFn: toolServers().fetchFn, ops: { tools: ['memory-caldora'] } });
    const out = await callIn(node, 'thread:1733832000.0007', ops, 'U0SAM', 'memory-caldora', 'record', { name: 'refunds.md' });
    assert.deepEqual(out, { text: "not allowed: no rule lets this session call `tool:memory-caldora`. One of this node's operators can allow it: `allow project:ops call tool:memory-caldora` lets every session of `ops` call it", isError: true });
    assert.ok(!out.text.includes('Refunds within'));
    assert.deepEqual(node.lines().map((l) => [l.on, l.answer]), [['tool:memory-caldora', 'refused']]);
  } finally {
    mem.restore();
  }
});

// Another node's tool at the session door (shared-tools D8; session-authority: an ask is decided by the node that has
// the thing): `server` holds `monitoring` and `orders`, laptop's caldora plugs them in. Laptop checks what is its own
// to check — the speaker, plugged, the approval — and decides nothing else; the call goes out with that ask, and
// whatever carries it there writes laptop's line with the holder's answer (shared-tools 4.4). Until a carrier exists
// the call never leaves, and laptop's one line says so.
const NOT_REACHABLE_TEXT = 'not reachable yet: `server/monitoring` is another node\'s tool, and this node does not call other nodes\' tools yet';

test('another node\'s tool with nothing to carry it: Owen\'s call and Sam\'s read `not reachable yet`, nothing is sent, and laptop writes one line each — refused, not reachable — with no verdict of its own on a thing it does not hold', async () => {
  const w = toolServers();
  const { node, caldora } = laptop({ fetchFn: w.fetchFn, caldora: { tools: ['server/monitoring'] } });
  assert.deepEqual(await callIn(node, OWEN_S1, caldora, 'U0OWEN', 'monitoring', 'error_rate', {}), { text: NOT_REACHABLE_TEXT, isError: true });
  assert.deepEqual(await callIn(node, SAM_S6, caldora, 'U0SAM', 'monitoring', 'error_rate', {}), { text: NOT_REACHABLE_TEXT, isError: true });
  assert.deepEqual(node.lines().map((l) => [l.session, l.person, l.speaker, l.on, l.answer, l.why ?? null]), [
    [OWEN_S1, 'slack:U0OWEN', 'slack:U0OWEN', 'tool:server/monitoring', 'refused', 'not reachable yet'],
    [SAM_S6, 'slack:U0SAM', 'slack:U0SAM', 'tool:server/monitoring', 'refused', 'not reachable yet'],
  ]);
  assert.equal(w.sent.length, 0);
});

test('another node\'s tool with the carrier: the ask laptop checked goes out — in the owner\'s name, with the speaker; a risky one only after its approval, shown as `server/orders`, with the approver — and laptop decides and writes nothing of its own', async () => {
  const sent: { name: string; fn: string; args: unknown; project: string; ask?: unknown; org?: string }[] = [];
  const remote: RemoteTools = {
    functions: async () => [{ name: 'error_rate', inputSchema: { type: 'object' } }],
    risky: (_node, name) => name === 'orders',
    call: async (_node, name, fn, args, _limit, project, s) => (sent.push({ name, fn, args, project: project.slug, ask: s?.ask, org: s?.org }), { content: [{ type: 'text', text: `${fn} answered` }] }),
  };
  const { node, caldora } = laptop({ fetchFn: toolServers().fetchFn, remote, caldora: { tools: ['server/monitoring', 'server/orders'] } });
  assert.deepEqual(await callIn(node, SAM_S6, caldora, 'U0SAM', 'monitoring', 'error_rate', { since: '24h' }), { text: 'error_rate answered', isError: false });
  const askOf = (x: unknown) => {
    const { id: _, ...rest } = x as { id: string };
    return rest;
  };
  assert.deepEqual(sent.map((s) => [s.name, s.fn, s.args, s.project, s.org]), [['monitoring', 'error_rate', { since: '24h' }, 'caldora', '']]);
  assert.deepEqual(askOf(sent[0]!.ask), { from: 'laptop', person: 'slack:U0SAM', session: { id: SAM_S6, project: 'caldora' }, act: 'call', on: { kind: 'tool', name: 'monitoring', node: 'server' }, speaker: 'slack:U0SAM' });
  let out!: { text: string; isError: boolean };
  const turn = node.turn(OWEN_S1, caldora, async (a) => ((out = resultOf(await a.call('orders', 'refund', { order: 'A-1001' }))), 'Done.'), { asker: 'U0OWEN', thread: OWEN_S1.slice('thread:'.length) });
  const qid = await node.question();
  const shown = (node.posts.find((p) => p.view.kind === 'question')!.view as { questions: { question: string }[] }).questions[0]!.question;
  assert.ok(shown.includes('`server/orders`') && shown.includes('`{"order":"A-1001"}`'), shown);
  assert.equal(sent.length, 1, 'held until approved');
  assert.deepEqual(node.engine.questions.answerApproval!(qid, 'slack:U0OWEN', 0), { ok: true });
  await turn;
  assert.deepEqual(out, { text: 'refund answered', isError: false });
  assert.deepEqual(askOf(sent[1]!.ask), { from: 'laptop', person: 'slack:U0OWEN', session: { id: OWEN_S1, project: 'caldora' }, act: 'call', on: { kind: 'tool', name: 'orders', node: 'server' }, speaker: 'slack:U0OWEN', approver: 'slack:U0OWEN' });
  assert.deepEqual(node.lines().filter((l) => l.act === 'call'), [], 'the holder\'s answer is the carrier\'s to record');
});

test('Scenario: Taken out while a session runs — `server/monitoring` taken out of caldora by a reload while Owen\'s session is open: its call is refused as not plugged in, and nothing is sent to `server`', async () => {
  const sent: unknown[] = [];
  const remote: RemoteTools = {
    functions: async () => [{ name: 'error_rate' }],
    risky: () => false,
    call: async () => (sent.push(1), { content: [{ type: 'text', text: 'answered' }] }),
  };
  const { node, caldora } = laptop({ fetchFn: toolServers().fetchFn, remote, caldora: { tools: ['server/monitoring'] } });
  let out!: { text: string; isError: boolean };
  await node.turn(OWEN_S1, caldora, async (a) => {
    node.reg.current = { ...node.reg.current, projects: node.reg.current.projects.map((p) => (p.slug === 'caldora' ? { ...p, tools: [] } : p)) }; // `/aven reload`
    out = resultOf(await a.call('monitoring', 'error_rate', {}));
    return 'Done.';
  }, { asker: 'U0OWEN', thread: OWEN_S1.slice('thread:'.length) });
  assert.deepEqual(out, { text: 'not plugged in: `tool:server/monitoring` is not plugged into `project:caldora`', isError: true });
  assert.equal(sent.length, 0);
  assert.deepEqual(node.lines().map((l) => [l.on, l.answer]), [['tool:server/monitoring', 'refused']]);
});

test('Scenario: A running session — `server/monitoring` plugged into caldora by a reload while Owen\'s session is open: that session\'s tools stay as they were, the next new session has `monitoring`', async () => {
  const { node, caldora } = laptop({ fetchFn: toolServers().fetchFn });
  await node.turn(OWEN_S1, caldora, async () => 'Done.', { asker: 'U0OWEN', thread: OWEN_S1.slice('thread:'.length) });
  assert.deepEqual(node.routes(OWEN_S1).map((r) => r.name), ['host', 'notes']);
  const plugged = { ...caldora, tools: ['notes', 'server/monitoring'] };
  node.reg.current = { ...node.reg.current, projects: node.reg.current.projects.map((p) => (p.slug === 'caldora' ? plugged : p)) }; // `/aven reload`
  await node.turn(OWEN_S1, plugged, async () => 'Done.', { asker: 'U0OWEN', thread: OWEN_S1.slice('thread:'.length) });
  assert.deepEqual(node.routes(OWEN_S1).map((r) => r.name), ['host', 'notes'], 'the open session keeps its tools');
  const next = 'thread:1733832000.0009';
  await node.turn(next, plugged, async () => 'Done.', { asker: 'U0OWEN', thread: next.slice('thread:'.length) });
  assert.deepEqual(node.routes(next).map((r) => r.name), ['host', 'notes', 'monitoring']);
});

// ── `propose_change` (OpenSpec chat-write-path, tasks 4.6 and 4.9; host-tools) ──────────────────────────────────────
// A scratch `laptop` with CONFIG_WRITES in force: Bluefin's `caldora`, Harbor's `harborsite`, its own tools `notes` and
// `tickets`, Owen its operator; `vm` one of Bluefin's nodes. The seam is changecommands.ts' `agentProposals` over the
// node's real authority, store and one function; the card goes to whatever shows it in the session's conversation.
const LAPTOP_FILE: ConfigJson = {
  projects: [
    { slug: 'caldora', organisation: 'bluefin', repos: ['Bluefin/caldora'] },
    { slug: 'harborsite', organisation: 'harbor', repos: ['Harbor/site'], tools: ['tickets'] },
  ],
  tools: [{ name: 'notes', url: 'https://notes.example/mcp' }, { name: 'tickets', url: 'https://tickets.example/mcp' }],
};
const OWEN_THREAD = 'thread:1733832000.0001';
const ROUTINE = 'cron:r1:caldora';

function writesOn(o: { remote?: RemoteChanges; kept?: (org: string) => readonly string[]; manages?: boolean; own?: () => string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hostrouter-writes-'));
  const path = join(dir, 'projects.config.json');
  writeFileSync(path, configText(LAPTOP_FILE));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: 'U0OWEN', by: 'U0OWEN', at: '2026-12-01T10:00:00.000Z' }] }));
  const env = { AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1' };
  const state = new Store(join(dir, 'state.json'));
  const reg = { current: loadProjects(path, env) };
  state.setConfigLoaded({ fingerprint: configFingerprint(path), at: '2026-12-10T08:00:00.000Z' });
  const booted = rulesAtBoot(true, state, LAPTOP, env)!;
  const authority = createAuthority({ settings: LAPTOP, registry: () => reg.current, state, journal: booted.journal, record: booted.record, clock: Date.now, tz: 'UTC' });
  // `manages`: Owen, the operator, let caldora's sessions change the node (proposal-inbox): its agent proposes beyond caldora.
  if (o.manages) {
    const r = parseRule('project:caldora change node', Date.now(), 'UTC');
    assert.ok(!('error' in r));
    assert.ok(authority.change({ id: 'rule-manages', from: 'laptop', person: 'slack:U0OWEN', speaker: 'slack:U0OWEN', act: 'change', on: r.on, edit: { allow: r } }, 'chat').ok);
  }
  const config = createConfigStore({ path, env, registry: reg, state });
  const change = createChange({ authority, store: config, env, facts: () => ({ node: 'laptop', held: ['bluefin', 'harbor'], sandboxes: state.projectSlugs() }) });
  // `vm` is a member node: one of Bluefin's nodes, as the link knows them.
  const members = { check: authority.check, projectMay: authority.projectMay, facts: (t: number) => ({
    ...authority.facts(t), nodes: [...authority.facts(t).nodes, 'vm'], ...(o.own && { projectOrg: o.own }),
  }) };
  const changes: ChangesChat = { node: 'laptop', surface: 'slack', authority: members, change, config, proposals: state, sandboxes: () => state.projectSlugs(), secretSet: () => false, ...(o.remote ? { remote: o.remote } : {}), ...(o.kept ? { kept: o.kept } : {}) };
  const cards: { key: string; view: MessageView }[] = [];
  const proposals = agentProposals(changes, {
    needs: { project: slug => reg.current.projects.find(p => p.slug === slug), store: state },
    speaker: (key) => (key === OWEN_THREAD ? 'U0OWEN' : undefined), // a routine's session: nobody spoke
    post: async (key, view) => (cards.push({ key, view }), { conv: 'C0CALDORA', id: `m${cards.length}`, thread: key.slice('thread:'.length) }),
  });
  const router = createHostRouter({ replicaPath: () => missing, sources: noSources, laterTurns: () => ({ count: 0 }), proposals });
  const caldora = reg.current.projects.find((p) => p.slug === 'caldora')!;
  /** The agent of caldora calls `propose_change` in the session `key`: what it reads. */
  const propose = async (args: Record<string, unknown>, key = OWEN_THREAD): Promise<{ text: string; isError: boolean }> => {
    const host = router.routesFor({ slug: 'caldora', conversationKey: key }, caldora).find((r) => r.name === 'host')!;
    const r = (await host.handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'propose_change', arguments: args } })) as { result: { content: { text: string }[]; isError: boolean } };
    return { text: r.result.content[0]!.text, isError: r.result.isError };
  };
  const stored = (): ChangeProposal[] => Object.values((JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as { changeProposals?: Record<string, ChangeProposal> }).changeProposals ?? {});
  return { dir, path, router, caldora, cards, propose, stored, state };
}
const PROPOSED_ANSWER = { text: 'proposed: it waits for a person', isError: false };

test('Scenario: The proposal tool beside the brain\'s (host-tools) — writes let and no messaging: `host` lists `brain_history` and `propose_change` and nothing else; a shadow conversation lists no `propose_change`', async () => {
  const w = writesOn();
  assert.deepEqual(await toolNames(w.router, { slug: 'caldora', conversationKey: OWEN_THREAD }, w.caldora), ['brain_history', 'propose_change']);
  assert.deepEqual(await toolNames(w.router, { slug: 'caldora', conversationKey: ROUTINE }, w.caldora), ['brain_history', 'propose_change'], 'a routine\'s session too: its card names nobody');
  const shadow: HostCaller = { slug: 'caldora', conversationKey: `a2a:home:${'a'.repeat(24)}:caldora` };
  assert.equal(await toolNames(w.router, shadow, w.caldora), undefined, 'Scenario: Another agent\'s task — no `host` tool at all');
  const withMessaging = createHostRouter({ replicaPath: () => missing, sources: noSources, messaging: () => fakeMessaging, proposals: async () => assert.fail('never called') });
  assert.deepEqual(await toolNames(withMessaging, shadow, answerOnly), ['request_input'], 'a shadow conversation of a messaging project: no `propose_change` either');
  assert.deepEqual(await toolNames(withMessaging, { slug: 'owen-ops', conversationKey: OWEN_THREAD }, sender), ['send_message', 'get_task', 'cancel_task', 'agents', 'brain_history', 'propose_change']);
});

/** What `host` answers a session that opens: the handshake's result. */
const opened = async (r: ReturnType<typeof createHostRouter>, c: HostCaller, p: ProjectConfig): Promise<Record<string, unknown>> => {
  const host = r.routesFor(c, p).find((x) => x.name === 'host')!;
  return ((await host.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } })) as { result: Record<string, unknown> }).result;
};

test('Scenario: Nothing is registered without the gate (host-tools) — without the proposals, writes not let, `host` lists what it lists today and `propose_change` is nowhere', async () => {
  const off = createHostRouter({ replicaPath: () => missing, sources: noSources, laterTurns: () => ({ count: 0 }) });
  assert.deepEqual(await toolNames(off, caller('plain'), plain), ['brain_history']);
  assert.deepEqual(off.routesFor(caller('bluefin-ops'), bluefin).map((r) => r.name), ['host', 'sources']);
  assert.deepEqual(await opened(off, caller('plain'), plain), { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'host', version: '1.0.0' } }, 'and a session that opens is told what it is told today: no instructions');
});

test('Scenario: Asked in a person\'s own words (host-tools) — where a session has `propose_change`, `host` tells it at the opening that a project or a project\'s tool is asked for with that tool, here or on another node; a shadow conversation, which has no such tool, is told nothing', async () => {
  const w = writesOn();
  const told = (await opened(w.router, { slug: 'caldora', conversationKey: OWEN_THREAD }, w.caldora)).instructions;
  assert.equal(told, PROPOSE_INSTRUCTIONS);
  assert.match(String(told), /When this project lacks a tool, or one of its tools should go/);
  assert.match(String(told), /A change beyond this project \(another project, a project to add, on this node or on another\)/);
  assert.match(String(told), /only where the node's operators let this project propose it/);
  assert.match(String(told), /`propose_change`/);
  const withMessaging = createHostRouter({ replicaPath: () => missing, sources: noSources, messaging: () => fakeMessaging, proposals: async () => PROPOSED_ANSWER });
  const shadow: HostCaller = { slug: 'caldora', conversationKey: `a2a:home:${'a'.repeat(24)}:caldora` };
  assert.equal((await opened(withMessaging, shadow, answerOnly)).instructions, undefined);
});

test('Scenario: A proposal changes nothing (host-tools) — the call puts a card in the session\'s conversation and the proposal waits in state.json; no file of the configuration, history or record is written', async () => {
  const w = writesOn();
  const before = readFileSync(w.path);
  assert.deepEqual(await w.propose({ plug: 'notes' }), PROPOSED_ANSWER);
  assert.deepEqual(readFileSync(w.path), before);
  assert.deepEqual(readdirSync(w.dir).sort(), ['projects.config.json', 'state.json']);
  const [p] = w.stored();
  assert.deepEqual([p!.project, p!.asks, p!.shown, p!.state, p!.card], ['caldora', [{ on: { kind: 'project', name: 'caldora' }, edit: { plug: 'notes' } }], { before: [], after: ['notes'] }, 'pending', { conv: 'C0CALDORA', id: 'm1', thread: '1733832000.0001' }]);
  assert.deepEqual(w.cards.map((c) => c.key), [OWEN_THREAD]);
});

test('an agent\'s proposal names the turn\'s speaker as the asker, and nobody in a routine\'s session', async () => {
  const w = writesOn();
  await w.propose({ plug: 'notes' });
  await w.propose({ plug: 'tickets' }, ROUTINE);
  assert.deepEqual(w.stored().map((p) => [p.conversation, p.asker]), [[OWEN_THREAD, 'U0OWEN'], [ROUTINE, undefined]]);
  assert.deepEqual(w.cards.map((c) => (c.view.kind === 'proposal' ? c.view.proposal.asker : '')), ['U0OWEN', undefined]);
});

test('Scenario: Another organisation\'s project on the same node — caldora\'s agent proposes plugging `notes` into Harbor\'s `harborsite`: the card shows `laptop`, `harborsite` and `plug notes`, and neither the card nor the answer names a tool harborsite has or could plug in', async () => {
  const w = writesOn({ manages: true });
  assert.deepEqual(await w.propose({ project: 'harborsite', plug: 'notes' }), PROPOSED_ANSWER);
  const card = w.cards[0]!.view;
  assert.ok(card.kind === 'proposal');
  assert.deepEqual([card.proposal.node, card.proposal.project, card.proposal.edits, card.proposal.tools], ['laptop', 'harborsite', [{ plug: 'notes' }], undefined]);
  assert.doesNotMatch(JSON.stringify(card), /tickets|memory-/);
  // An unknown name is answered only for the session's own project: for another, the proposal is made, nothing read.
  assert.deepEqual(await w.propose({ project: 'harborsite', plug: 'nope' }), PROPOSED_ANSWER);
  const own = await w.propose({ plug: 'nope' });
  assert.equal(own.isError, true);
  assert.equal(own.text, "`nope` is not one of `laptop`'s tools: a project plugs in a tool its node's `tools` list defines, the memory of one of its node's projects (`memory-<slug>`) of the same organisation or of none, or `<node>/<name>` that the tool's node opens to the project's organisation. `caldora` can plug in `notes`, `tickets`, `memory-caldora`, or `<node>/<name>`: a tool another node opens to its organisation");
  assert.equal(w.stored().length, 2, 'the refused call kept nothing');
});

test('D9 — an unknown name for the session\'s own project also lists what the kept catalogue says other nodes open to its organisation, read here with no question; another project\'s proposal reads none of it', async () => {
  const asked: string[] = [];
  const w = writesOn({ manages: true, kept: (org) => (asked.push(org), org === 'bluefin' ? ['vm/monitoring', 'server/orders'] : ['vm/secret-harbor-tool']) });
  const own = await w.propose({ plug: 'nope' });
  assert.equal(own.isError, true);
  assert.match(own.text, /`caldora` can plug in `notes`, `tickets`, `memory-caldora`, `vm\/monitoring`, `server\/orders`, or `<node>\/<name>`: a tool another node opens to its organisation$/);
  assert.deepEqual(await w.propose({ project: 'harborsite', plug: 'nope' }), PROPOSED_ANSWER);
  assert.deepEqual(asked, ['bluefin'], 'the kept answers of caldora\'s organisation alone, and only for its own project');
  assert.doesNotMatch(JSON.stringify(w.cards), /secret-harbor-tool/);
});

test('Scenario: A project on another node — Owen asks caldora\'s agent to add `clientsite` on `vm` with server\'s monitoring: the card in his thread shows `vm`, `clientsite` in Bluefin\'s context, its repository and `server/monitoring`, and nothing reaches `vm` until a person presses Apply', async () => {
  const sent: unknown[] = [];
  const w = writesOn({ manages: true, remote: { change: async (...a) => (sent.push(a), { ok: true, answer: '' }) } });
  assert.deepEqual(await w.propose({ add: { node: 'vm', slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: ['server/monitoring'] } }), PROPOSED_ANSWER);
  const [c] = w.cards;
  assert.equal(c!.key, OWEN_THREAD);
  assert.ok(c!.view.kind === 'proposal');
  assert.deepEqual([c!.view.proposal.node, c!.view.proposal.project, c!.view.proposal.edits, c!.view.proposal.asker], ['vm', 'clientsite', [{ add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: ['server/monitoring'] } }], 'U0OWEN']);
  assert.equal(sent.length, 0);
  assert.deepEqual(w.stored().map((p) => [p.node, p.project, p.shown]), [['vm', 'clientsite', undefined]]);
});

test('Scenario: Beyond its project without a rule (proposal-inbox) — caldora\'s agent, in a thread Owen the operator opened, proposes for another project, a project to add and a member node\'s: each refused naming the rule, nothing kept; its own project is always proposed', async () => {
  const w = writesOn();
  const beyond = /^not proposed: `caldora`'s agent proposes changes of `caldora` alone, and this one is a change of .*`allow project:caldora change node`/;
  for (const args of [{ project: 'harborsite', plug: 'notes' }, { project: 'harborsite', undo: true }, { add: { slug: 'clientsite', repos: ['bluefin/clientsite'] } }, { project: 'vm/clientsite', plug: 'notes' }, { add: { node: 'vm', slug: 'clientsite', repos: ['bluefin/clientsite'] } }]) {
    const r = await w.propose(args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.text, beyond, JSON.stringify(args));
  }
  assert.deepEqual([w.stored(), w.cards], [[], []]);
  assert.deepEqual(await w.propose({ plug: 'notes' }), PROPOSED_ANSWER, 'its own project: always');
  assert.equal(w.stored().length, 1);
});

test('a call wrong in itself is refused saying what is wrong, and nothing is kept: a malformed slug, a node that is no member node, a definition for another node, two edits at once', async () => {
  const w = writesOn({ manages: true });
  const add = { slug: 'Client Site', organisation: 'bluefin', repos: ['bluefin/clientsite'] };
  assert.deepEqual(await w.propose({ add }), { text: "`Client Site` is not a slug: a project's slug is 1 to 63 of a-z, 0-9 and -, the first a letter or a digit", isError: true });
  assert.deepEqual(await w.propose({ add: { ...add, node: 'vm' } }), { text: "`Client Site` is not a slug: a project's slug is 1 to 63 of a-z, 0-9 and -, the first a letter or a digit", isError: true });
  assert.deepEqual(await w.propose({ add: { ...add, slug: 'clientsite', node: 'stray' } }), { text: '`stray` is no member node: a change is proposed for this node, or for a node of the organisations it holds', isError: true });
  assert.match((await w.propose({ project: 'vm/clientsite', define: { name: 'tracker', url: 'https://tracker.example/mcp' } })).text, /^A new tool is defined on the node that will hold its credential/);
  assert.match((await w.propose({ plug: 'notes', unplug: 'notes' })).text, /^propose_change takes exactly one of/);
  assert.match((await w.propose({ add: { ...add, slug: 'clientsite', repos: ['bluefin/clientsite;rm -rf /'] } })).text, /is not a repository/);
  assert.deepEqual([w.stored(), w.cards], [[], []]);
});

test('propose_change keeps method suggestions apart across a switch of the default organisation', async () => {
  let org = 'north';
  const w = writesOn({ own: () => org });
  delete w.caldora.organisation;
  w.caldora.tools = ['notes'];
  const need = { tool: 'notes', method: 'by_topic' };
  assert.equal((await w.propose({ need, goal: 'Find the order' })).isError, false);
  w.state.decideToolNeed(w.state.listToolNeeds()[0].id, true);
  org = 'south';
  assert.equal((await w.propose({ need })).isError, false);
  const requests = w.state.listToolNeeds();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map(r => [r.org, r.count, r.goal, r.planned]).sort(), [
    ['north', 1, 'Find the order', true], ['south', 1, undefined, undefined],
  ]);
});

test('propose_change separates a missing method from a request to change a connection', async () => {
  const w = writesOn();
  const before = readFileSync(w.path, 'utf8');
  const goal = 'Search this week’s notes';
  assert.deepEqual(await w.propose({ plug: 'notes', goal }), PROPOSED_ANSWER);
  assert.equal(w.stored()[0].goal, goal);
  assert.doesNotMatch(JSON.stringify(w.cards), /Search this week/);
  const need = { tool: 'notes', method: 'by_topic' };
  assert.ok((await w.propose({ need, goal })).isError, 'this session has no notes yet');
  w.caldora.tools = ['notes'];
  assert.ok((await w.propose({ need, project: 'harborsite' })).isError);
  assert.ok((await w.propose({ need, unplug: 'notes' })).isError);
  assert.ok((await w.propose({ need, goal: 'first\nsecond' })).isError);
  assert.equal((await w.propose({ need, goal })).isError, false);
  assert.equal((await w.propose({ need })).isError, false);
  const requests = w.state.listToolNeeds();
  assert.equal(requests.length, 1);
  assert.deepEqual([requests[0].method, requests[0].goal, requests[0].slug, requests[0].count], ['by_topic', goal, 'caldora', 2]);
  assert.equal((await w.propose({ need: { tool: 'host', method: 'by_tag' } })).isError, false);
  assert.equal((await w.propose({ need: { tool: 'sources', method: 'by_tag' } })).isError, true);
  assert.equal(w.state.listToolNeeds().length, 2);
  assert.equal(w.cards.length, 1);
  assert.equal(w.stored().length, 1);
  assert.equal(readFileSync(w.path, 'utf8'), before);
});
