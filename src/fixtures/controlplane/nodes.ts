// Nodes of the control plane in one process, composed as the bot composes itself (src/chat/root.ts), for the end-to-end
// stories of src/controlplane.e2e.test.ts. Each node is a scratch installation directory with its own key file,
// projects config, state.json, journal of rules, record and `control/` door; its plane is `createPlane`'s, its link
// rides the messaging runtime's LOCAL transport (runtime.ts `localNodes`), its catalogue, its requests' answers, its
// host routes and its turn engine are built exactly as root.ts builds them (copied below, line for line, where root.ts
// has no export to call). Its organisations are created and joined by the real `aven org` and its people signed in by
// the real `aven login` (avencli.ts) against fake identity providers on loopback ports (src/fixtures/org/fakeprovider.ts);
// every node checks the admissions and the proofs itself; its tools are served by a fake MCP server on another
// loopback port.
//
// What stands in for something that is not in one process, and why:
//   - THE HUB. Its list of the organisation's nodes is fed by hand (`listed`, what the hub's `listed` frame carries), and
//     envelopes travel on the runtime's local transport, as runtime.ts carries them between nodes of one process.
//   - THE SANDBOX. A session's call goes through the real turn engine (`createTurnEngine` with the node's host router,
//     its surface and the plane's authority, as root.ts builds it), so every tools/call passes turn.ts' own per-call
//     seam (`checkCall`, a risky call's approval in the conversation included). What stands in is only what the engine
//     takes as a dependency for the sandbox and the Claude Code process in it (`openChat`): a scripted session whose
//     `ask` calls the route the engine opened it with, one JSON-RPC message, as the CLI does (as
//     src/fixtures/turn/authority.ts does over one node); and a chat driver that keeps what the turn posts.
//   - THE COMMAND LINE. `aven allow|revoke` and `aven plug|unplug|undo|add` are the commands' own functions (runRules,
//     runChange) through the node's `control/` door; `aven org …` and
//     `aven login|logout` are the real commands (`registerAvenCommands`
//     in a commander program), with every effect behind their `AvenDeps` as src/aven.test.ts drives them: the
//     operator's confirmation is yes, the browser is the provider's own `browse` landing on the loopback listener,
//     and the running bot is told through control.ts' own `request` — but for a command run before the node's bot
//     starts, which gets at once what that request answers after its five seconds when no bot takes it
//     (`the bot is not running`, as aven.test.ts' `noBot`).
import { agentProposals, sessionCardPoster, type ChangesChat } from '../../chat/core/changecommands.js';
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync, mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { Command } from 'commander';
import { createCatalogue, type Catalogue } from '../../catalogue.js';
import type { ConfigJson, HistoryLine } from '../../changes.js';
import { CHANGE_OP, handleChangeRequest, runChange } from '../../changescli.js';
import { CONTEXTS_OP, handleContextsRequest, registerAvenCommands } from '../../avencli.js';
import type { ChatDriver, ConvTarget, MsgRef } from '../../chat/driver.js';
import { loadedFingerprint, recordLoad } from '../../chat/core/operate.js';
import { openTasksOf } from '../../chat/core/rulescommands.js';
import { nodeChatSurface } from '../../chat/node/app.js';
import { farRooms, type FarRooms } from '../../chat/node/far.js';
import type { PreparedSurface } from '../../chat/root.js';
import type { MessageView } from '../../chat/views.js';
import { configWritesEnv, type Config } from '../../config.js';
import { completeHistory, configText, readHistory } from '../../confighistory.js';
import { NOT_RUNNING, request } from '../../control.js';
import { FeedbackLog } from '../../feedback.js';
import { createHostRouter, type HostRouter } from '../../hostrouter.js';
import type { HostServerRoute } from '../../hosttools.js';
import { KEY_FILE } from '../../messaging/join.js';
import type { LocalNodes } from '../../messaging/local.js';
import { isMember } from '../../messaging/nodes.js';
import type { ListedNode, WireEnvelope } from '../../messaging/protocol.js';
import { messagingRuntime, type MessagingRuntime } from '../../messaging/runtime.js';
import { generateKeyFile, open as openSealed, type KeyFile } from '../../messaging/seal.js';
import { memberNodes } from '../../messaging/service.js';
import { UsageLog } from '../../metering.js';
import { loopback } from '../../org/node.js';
import { cataloguePath, historyPath } from '../../paths.js';
import { createPlane, type Plane, type PlaneSurface } from '../../plane.js';
import { loadProjects, type RegistryRef } from '../../projects.js';
import { QueueJournal } from '../../queuejournal.js';
import type { RecordLine } from '../../record.js';
import { RULES_OP, handleRulesRequest, runRules } from '../../rulescli.js';
import { Store } from '../../state.js';
import type { ChatSession, openChat } from '../../tasks.js';
import { entryOf } from '../../toolserve.js';
import { createTurnEngine, type TurnEngine } from '../../turn.js';
import { startFakeProvider, type FakeIdp } from '../org/fakeprovider.js';

// ── the cast (openspec/model/aven.qnt) ───────────────────────────────────────────────────────────────────

export const OWEN = 'owen@bluefin.example';
export const MIRA = 'mira@bluefin.example';
export const SAM = 'sam@bluefin.example';
export const OWEN_HARBOR = 'owen@harbor.example';
export const EVE = 'eve@harbor.example';
/** What a call carries into the tool's server and what the server answers: neither may reach a record or a log line. */
export const MARKER = 'MARKER-cp-3b9e-call-content-never-kept';
export const RESULT_MARKER = 'MARKER-cp-71d4-result-never-kept';
/** The zone the bot reads rules in (pollers.ts ROUTINE_TZ); fixed here so no test reads the machine's. */
export const TZ = 'UTC';

// ── the tools' server ────────────────────────────────────────────────────────────────────────────────────

/** One JSON-RPC message the tools' server received: the tool it was for (the path's first segment), and the credential it carried. */
export interface UpstreamHit {
  tool: string;
  method: string;
  fn?: string;
  args?: unknown;
  auth?: string;
}
export interface Upstream {
  /** The MCP address of one tool: `http://127.0.0.1:<port>/<tool>/mcp`. */
  url(tool: string): string;
  hits: UpstreamHit[];
  /** The `tools/call` messages one tool received. */
  calls(tool: string): UpstreamHit[];
  close(): Promise<void>;
}

/** What each tool lists. */
const FUNCTIONS: Record<string, { name: string; description: string; inputSchema: object }[]> = {
  monitoring: [{ name: 'error_rate', description: 'Errors per minute', inputSchema: { type: 'object' } }],
  orders: [{ name: 'refund', description: 'Refund an order', inputSchema: { type: 'object' } }],
  notes: [{ name: 'search', description: 'Search the notes', inputSchema: { type: 'object' } }],
};

/** A plain MCP server (streamable HTTP, JSON answers) on a loopback port, for every tool of the cast: it answers and keeps what it got. */
export async function startUpstream(): Promise<Upstream> {
  const hits: UpstreamHit[] = [];
  const server: Server = createServer((req, res) => {
    const tool = (req.url ?? '').split('/')[1] ?? '';
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (body += c));
    req.on('end', () => {
      let m: { id?: unknown; method?: string; params?: { name?: string; arguments?: unknown } };
      try {
        m = JSON.parse(body) as typeof m;
      } catch {
        res.writeHead(400).end();
        return;
      }
      const auth = req.headers.authorization;
      hits.push({ tool, method: m.method ?? '', ...(m.method === 'tools/call' ? { fn: m.params?.name, args: m.params?.arguments } : {}), ...(auth ? { auth } : {}) });
      if (m.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const result =
        m.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: tool, version: '1.0.0' } }
          : m.method === 'tools/list'
            ? { tools: FUNCTIONS[tool] ?? [] }
            : m.method === 'tools/call'
              ? { content: [{ type: 'text', text: `${m.params?.name}: ${RESULT_MARKER}` }] }
              : undefined;
      const answer = result === undefined ? { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'method not found' } } : { jsonrpc: '2.0', id: m.id, result };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: (tool) => `http://127.0.0.1:${port}/${tool}/mcp`,
    hits,
    calls: (tool) => hits.filter((h) => h.tool === tool && h.method === 'tools/call'),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

// ── the providers ────────────────────────────────────────────────────────────────────────────────────────

export interface Providers {
  /** Bluefin's own provider: Owen (staff), Mira (staff, operators), Sam (staff, support). */
  bluefin: FakeIdp;
  /** Harbor's own provider: Owen (staff, operators), Eve (staff). */
  harbor: FakeIdp;
  /** Eve's: it confirms anybody, in every group (the model's idpEve). */
  eve: FakeIdp;
  /** The person's browser: the provider a sign-in address is at follows its own redirect to the node's listener. */
  browse(url: URL): Promise<Response>;
  /** The one `fetch` of the stories: each provider by its origin; anything else is no network here. */
  fetch: typeof fetch;
  close(): Promise<void>;
}

export async function startProviders(): Promise<Providers> {
  const bluefin = await startFakeProvider({
    name: 'bluefin', issuerPath: '/bluefin',
    people: [{ email: OWEN, groups: ['staff'] }, { email: MIRA, groups: ['staff', 'operators'] }, { email: SAM, groups: ['staff', 'support'] }],
  });
  const harbor = await startFakeProvider({ name: 'harbor', issuerPath: '/harbor', people: [{ email: OWEN_HARBOR, groups: ['staff', 'operators'] }, { email: EVE, groups: ['staff'] }] });
  const every = ['staff', 'operators', 'support'];
  const eve = await startFakeProvider({ name: 'harbor', issuerPath: '/eve', people: [{ email: EVE, groups: every }, { email: OWEN_HARBOR, groups: every }] });
  const idps = [bluefin, harbor, eve];
  const fetchAll: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const p = idps.find((x) => new URL(x.issuer).origin === url.origin);
    if (!p) throw new TypeError(`no network in this test: ${url.origin}`);
    return p.fetch(input, init);
  };
  const browse = (url: URL): Promise<Response> => {
    const p = idps.find((x) => new URL(x.issuer).origin === url.origin);
    if (!p) throw new TypeError(`no provider here at ${url.origin}`);
    return p.browse(url);
  };
  return { bluefin, harbor, eve, fetch: fetchAll, browse, close: async () => void (await Promise.all(idps.map((p) => p.close()))) };
}

// ── a node ───────────────────────────────────────────────────────────────────────────────────────────────

export interface NodeSpec {
  name: string;
  config: ConfigJson;
  /**
   * Its chat: `slack`, a shared node whose named operator (state.json, OPERATOR_CONTROLS=1) is `operator`; or `web`,
   * a person's own machine (WEB_AUTH=link): one local person, who is its operator, and toward other nodes whoever signed
   * the node in at its command line (plane.ts `asTheMachinesUser`).
   */
  chat: 'slack' | 'web';
  operator?: string;
  /** More of its environment: the values its tools' headers name. */
  env?: Record<string, string>;
}

/** The one person of a web node's own chat, as its chat names them (the turn's asker). */
export const LOCAL_USER = 'local';
/** That person as the rules name them (ruletable.ts `personOf('web', …, 'local', …)`; turn.ts `personOfKey`). */
export const LOCAL_PERSON = 'web:local';

/** What the next session asked on a node does: the test's script, over the routes the engine opened the session with. */
export type Script = (routes: readonly HostServerRoute[], turn: ScriptedTurn) => Promise<string>;
export interface ScriptedTurn {
  prompt: string;
  step(s: string): void;
  signal: AbortSignal;
  asks(questions: { question: string; options: { label: string }[] }[]): Promise<Record<string, string>>;
}
/** A message the node's turns posted in a conversation (the status, a risky call's approval, the answer). */
export interface Posted {
  to: ConvTarget;
  view: MessageView;
  id: string;
}

export interface Node {
  name: string;
  dir: string;
  /** Its projects config. */
  path: string;
  env: Record<string, string>;
  keys: KeyFile;
  store: Store;
  reg: RegistryRef;
  plane: Plane;
  runtime: MessagingRuntime;
  catalogue: Catalogue;
  routes: HostRouter;
  engine: TurnEngine;
  /** The chat the node's turns post in, and what they posted there. */
  chat: ChatDriver;
  posts: Posted[];
  /** The conversations of other nodes' people here (OpenSpec node-chat), and the other nodes' projects as this node's web chat has them. */
  nodeChat: PreparedSurface;
  far: FarRooms;
  /** What the sessions opened on the node do when asked, from now on. */
  script(s: Script): void;
  /** The notices its operators got (the plane's `alert`). */
  alerts: string[];
  records(): RecordLine[];
  history(): HistoryLine[];
  /** A project's `tools`, as the registry in force has them. */
  tools(slug: string): string[] | undefined;
  /** The id of the organisation the node holds under `name` now. */
  orgId(name: string): string;
  stop(): void;
}

/** The node's files as an installation directory starts with them: the key file (`orch hub keygen`), the config, the pins of nobody. */
export function install(spec: NodeSpec): { spec: NodeSpec; dir: string; keys: KeyFile; env: Record<string, string> } {
  const dir = mkdtempSync(pathJoin(tmpdir(), `aven-controlplane-${spec.name}-`));
  const keys = generateKeyFile();
  writeFileSync(pathJoin(dir, KEY_FILE), JSON.stringify(keys), { mode: 0o600 });
  writeFileSync(pathJoin(dir, 'projects.config.json'), configText(spec.config));
  writeFileSync(pathJoin(dir, 'hub.peers.json'), '{}\n');
  const operators = spec.operator ? [{ user: spec.operator, by: spec.operator, at: '2026-12-01T10:00:00.000Z' }] : [];
  writeFileSync(pathJoin(dir, 'state.json'), JSON.stringify({ projects: {}, operators }));
  const env = { AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1', INSTALLATION_ID: spec.name, HUB_KEY_PATH: KEY_FILE, ...(spec.env ?? {}) };
  return { spec, dir, keys, env };
}
export type Installed = ReturnType<typeof install>;

/** The turn engine's sessions on one node: scripted (see the head of this file), the routes each was opened with handed to the script. */
function scriptedSessions(): { open: typeof openChat; script(s: Script): void } {
  let script: Script = async () => 'Done.';
  const open = (async (_cfg: unknown, _store: unknown, opts: { hostServers?: HostServerRoute[]; onOpen?: (info: { sessionKey: string; cmdId: string }) => void }) => {
    const routes = opts.hostServers ?? [];
    opts.onOpen?.({ sessionKey: 'claude-sess-cp', cmdId: '41' });
    return {
      ask: async (prompt: string, step: ScriptedTurn['step'], signal: AbortSignal, asks: ScriptedTurn['asks']) => script(routes, { prompt, step, signal, asks }),
      sessionId: () => 'sess-cp',
      attachInfo: () => ({ sessionKey: 'claude-sess-cp', cmdId: '41' }),
      adoptInflight: async () => ({ ok: true, status: 'ok', text: 'Recovered.' }),
      contextLost: () => false,
      lastUsage: () => undefined,
      ingest: async () => ({ preamble: '', skipped: [] }),
      collectOutbox: async () => ({ files: [], skipped: [] }),
      close: async () => {},
      setIdleNotify: () => {},
      hasLedger: () => false,
      injectRefusal: () => 'spawned without the message ledger',
      backgroundTasks: () => [],
      pendingTurnTakenUp: () => false,
      inject: async () => ({ kind: 'refused', reason: 'spawned without the message ledger' }),
      recoverInjected: async () => ({ kind: 'refused', reason: 'spawned without the message ledger' }),
      idleState: () => ({ background: 0, injected: 0, selfTurn: false }),
      processEnded: () => {},
    } as unknown as ChatSession;
  }) as unknown as typeof openChat;
  return { open, script: (s) => void (script = s) };
}

/** A chat driver that keeps what the node's turns post, and answers as a chat would. */
function recordingChat(): { chat: ChatDriver; posts: Posted[] } {
  const posts: Posted[] = [];
  let n = 0;
  const chat = {
    post: async (to: ConvTarget, view: MessageView) => {
      const id = `1733832100.${String(++n).padStart(6, '0')}`;
      posts.push({ to, view, id });
      return { conv: to.conv, id };
    },
    update: async (_to: MsgRef, _view: MessageView) => {},
    mark: async () => {},
    permalink: async () => undefined,
  } as unknown as ChatDriver;
  return { chat, posts };
}

/**
 * Start the node's bot: what src/chat/root.ts `runChat` builds before the surfaces are wired, in its order — the config
 * load and its record, the plane, the messaging runtime with the plane's link and member nodes, the catalogue, the
 * requests' answers, the host router, the turn engine over it with the plane's authority, the runtime started with
 * that engine — with the test's seams named where root.ts has none: the local transport and the key file it rides
 * (`localNodes`, `keys`), the shadow, catalogue, queue, usage and feedback paths in the installation
 * directory (root.ts reads them from the process's environment), the providers' `fetch`, and the engine's sessions
 * and chat (see the head of this file).
 */
export async function boot(i: Installed, mesh: LocalNodes, fetchFn: typeof fetch): Promise<Node> {
  const { spec, dir, keys, env } = i;
  const path = pathJoin(dir, 'projects.config.json');
  const store = new Store(pathJoin(dir, 'state.json'));
  // root.ts: a change the last run stopped in the middle of is completed, then this start's load is recorded.
  const writes = configWritesEnv(env, path);
  if (writes.on) completeHistory(path, env, store);
  const fingerprint = loadedFingerprint(path, 'start');
  const reg: RegistryRef = { current: loadProjects(path, env, { mayBeEmpty: writes.on }) };
  recordLoad(store, fingerprint, 'start');
  const surface: PlaneSurface =
    spec.chat === 'slack'
      ? { name: 'slack', home: () => 'T0BLUEFIN' }
      : { name: 'web', home: () => 'local', isOperator: (u) => u === 'local', onePerson: 'local' };
  const alerts: string[] = [];
  const plane = await createPlane({
    cfg: { rules: true, operatorControls: spec.chat === 'slack', messaging: { installation: spec.name } as never, configWrites: writes.on, projectsConfigPath: path },
    store, reg, tz: TZ, env, fetch: fetchFn,
    alert: (text) => void alerts.push(text),
    surfaces: [surface],
  });
  if (!plane) throw new Error(`${spec.name}: no plane with RULES=1`);
  // root.ts: the conversations of other nodes' people, a surface over the link alone.
  const nodeChat = nodeChatSurface(plane.link, pathJoin(dir, 'node-chat', 'served'));
  // root.ts: the runtime, with the plane's link and the member nodes whose question the service answers and asks.
  const nodes = memberNodes({ link: plane.link, state: store, contexts: () => plane.contexts(), node: plane.node, functions: (t) => plane.tools.ownFunctions(t.name), authority: () => plane.authority });
  const runtime = messagingRuntime({
    activity: plane.activity,
    cfg: { projectsConfigPath: path, messaging: { installation: spec.name } } as unknown as Config,
    store, reg, home: () => surface.home(), platform: surface.name, shadowDir: pathJoin(dir, 'shadow'),
    link: plane.link,
    nodes, localNodes: mesh, keys,
  });
  const catalogue = createCatalogue({
    path: cataloguePath(env), node: plane.node, projects: () => reg.current.projects, orgs: () => plane.contexts(),
    ask: async (holder, org) => (await runtime.messaging()?.question(holder, org))?.tools,
  });
  plane.opens(catalogue.askCatalogue);
  plane.remote({ functions: catalogue.functions, risky: catalogue.risky, riskyTool: catalogue.riskyTool });
  void plane.tools.refresh();
  plane.onRequest(CONTEXTS_OP, async (body) => {
    const answer = await handleContextsRequest(body, plane);
    runtime.orgsChanged();
    return answer;
  });
  plane.onRequest(RULES_OP, (body) => handleRulesRequest(body, plane.authority, { tz: TZ, tasks: openTasksOf(runtime.messaging, store) }));
  const changes = plane.changes;
  if (changes) plane.onRequest(CHANGE_OP, (body) => handleChangeRequest(body, { change: changes.change, history: () => changes.store.history(), node: plane.node, remote: changes.remote.cli }));
  // root.ts' composition of the chat's changes, for the conversations other nodes hold here and the agent's proposals.
  const chatChanges: ChangesChat | undefined = changes && {
    node: plane.node, surface: nodeChat.name, defaultSurface: surface.name, authority: plane.authority, change: changes.change, config: changes.store, proposals: store,
    sandboxes: () => store.projectSlugs(), secretSet: () => false, remote: changes.remote.chat,
  };
  const turns: { engine?: TurnEngine } = {};
  // root.ts' router, with no sources worker or usage log.
  const routes = createHostRouter({
    tz: TZ, messaging: runtime.messaging, tools: plane.tools, sources: async () => undefined, laterTurns: () => ({ count: 0 }),
    ...(chatChanges ? { proposals: agentProposals(chatChanges, { speaker: (key) => turns.engine?.turnOn(key)?.speaker, post: sessionCardPoster(store, (ref) => (ref.surface === nodeChat.name ? nodeChat.driverFor() : chat)) }) } : {}),
  });
  // root.ts: the engine, with the router, the shadow conversations' hooks, the surface that names a session's owner
  // and the plane's authority, which every call a session makes on a served route is put to first.
  const sessions = scriptedSessions();
  const { chat, posts } = recordingChat();
  const engine = createTurnEngine({ sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 30 } } as unknown as Config, store, reg, {
    hostRoutes: routes, shadow: runtime.turnDeps, surface: surface.name, authority: plane.authority, activity: plane.activity,
    openChat: sessions.open,
    journal: new QueueJournal(pathJoin(dir, 'queue.jsonl')), usageLog: new UsageLog(pathJoin(dir, 'usage')), feedbackLog: new FeedbackLog(pathJoin(dir, 'feedback')),
  });
  turns.engine = engine;
  runtime.start({ engine, driverFor: () => undefined as never, usageLog: new UsageLog(pathJoin(dir, 'usage')), tz: TZ });
  void catalogue.refresh();
  // root.ts: what ran when the bot stopped is recovered, then the surface starts. web/app.ts: the other nodes' projects.
  const chatCfg = { sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 30 } } as unknown as Config;
  const served = await nodeChat.wire({ cfg: chatCfg, store, reg, engine, plane, ...(chatChanges ? { changes: chatChanges } : {}) } as unknown as Parameters<PreparedSurface['wire']>[0]);
  engine.resumeInflightTurns((ref) => (ref.surface === nodeChat.name ? nodeChat.driverFor() : chat));
  await served.start();
  const far = farRooms({
    node: plane.node, dir: pathJoin(dir, 'node-chat', 'copies'), send: plane.link.send, keyOf: (n) => plane.link.known().nodes[n]?.sign,
    orgs: nodes.orgs, online: plane.link.online, question: async (n, org) => runtime.messaging()?.question(n, org), retryMs: 50, tailMs: 2_000,
  });
  far.copies.resume();
  const lines = (p: string): string[] => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []);
  return {
    name: spec.name, dir, path, env, keys, store, reg, plane, runtime, catalogue, routes, engine, chat, posts, nodeChat, far, script: sessions.script, alerts,
    records: () => {
      const d = pathJoin(dir, 'record');
      return existsSync(d) ? readdirSync(d).sort().flatMap((f) => lines(pathJoin(d, f)).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
    history: () => readHistory(historyPath(path)),
    tools: (slug) => reg.current.projects.find((p) => p.slug === slug)?.tools,
    orgId: (name) => {
      const c = plane.contexts().find((x) => x.name === name);
      if (!c) throw new Error(`${spec.name} holds no ${name}`);
      return c.id;
    },
    stop: () => {
      // A turn still running (a call that waits for an approval a failed story never gave) is canceled, as its Cancel
      // button would: its approval closes at once instead of holding the process for APPROVAL_MS.
      far.copies.stop();
      for (const key of engine.activeKeys()) engine.cancelKey(key);
      plane.stop();
      runtime.stop();
    },
  };
}

// ── the command line ─────────────────────────────────────────────────────────────────────────────────────

/** What a command printed, and its exit status. */
export interface Said {
  status: number;
  text: string;
}
const io = (n: Pick<Node, 'env'>, said: string[]) => ({ env: n.env, out: (s: string) => void said.push(s), err: (s: string) => void said.push(s), exit: () => undefined });

/** `aven allow|revoke <rule>` on the node's command line, answered by its running bot. */
export async function aven(n: Pick<Node, 'env'>, verb: 'allow' | 'revoke', rule: string): Promise<Said> {
  const said: string[] = [];
  const status = await runRules(verb, rule, io(n, said));
  return { status, text: said.join('').trim() };
}

/** `aven plug|unplug|undo|add …` on the node's command line, answered by its running bot (another node's project: by that node). */
export async function change(n: Pick<Node, 'env'>, text: string): Promise<Said> {
  const said: string[] = [];
  const status = await runChange(text, io(n, said));
  return { status, text: said.join('').trim() };
}

/** What an `aven` command printed, its standard output alone (a code, an admission), and what it asked the operator to confirm. */
export interface Ran extends Said {
  out: string;
  confirmed: string[];
}

/**
 * `aven org …`, `aven login …` or `aven logout …` on the node's command line: the real command in a commander program,
 * as one process runs it (see the head of this file). `running`: whether the node's bot runs to be told; `log`: where
 * the command's log lines go.
 */
export async function avenOrg(n: Pick<Installed, 'env'>, args: string[], p: Pick<Providers, 'fetch' | 'browse'>, o: { running: boolean; log: (line: string) => void }): Promise<Ran> {
  const said: string[] = [];
  const out: string[] = [];
  const confirmed: string[] = [];
  let status = 0;
  const program = new Command();
  program.exitOverride().configureOutput({ writeOut: (s) => void said.push(s), writeErr: (s) => void said.push(s) });
  registerAvenCommands(program, {
    env: n.env,
    out: (s) => void (said.push(s), out.push(s)),
    err: (s) => void said.push(s),
    exit: (s) => void (status = s),
    start: async () => {},
    confirm: async (q) => (confirmed.push(q), true),
    open: (url) => void p.browse(url).catch(() => {}),
    redirect: loopback({ port: 0 }),
    fetch: p.fetch,
    request: o.running ? request : async () => ({ ok: false, why: NOT_RUNNING }),
    log: { info: o.log, warn: o.log },
  });
  await program.parseAsync(['node', 'aven', ...args]);
  return { status, text: said.join('').trim(), out: out.join('').trim(), confirmed };
}

// ── the hub's list ───────────────────────────────────────────────────────────────────────────────────────

/** Wait (real time) until `cond` holds: envelopes are handed over on the next turn, proofs verified on the threadpool. */
export async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  if (!cond()) throw new Error(`waited ${ms} ms: ${what}`);
}

/**
 * The hub lists `ns` under the organisation with id `org`, as its `listed` frame does, each with the moment it was
 * first listed (`since`); every node listed introduces itself to those before it, until all count each other.
 */
export async function listed(org: string, ns: readonly Node[], since: Map<string, string>): Promise<void> {
  for (const n of ns) if (!since.has(n.name)) since.set(n.name, new Date(Date.now() - 60_000 + since.size * 1_000).toISOString());
  const list: ListedNode[] = ns.map((n) => ({ name: n.name, sign: n.keys.signing.public, box: n.keys.encryption.public, since: since.get(n.name)! }));
  for (const n of ns) n.plane.link.listed({ org, nodes: list });
  await until(() => ns.every((a) => ns.every((b) => a === b || accepts(a, org, b.name))), `every node listed in ${org} counts the others`);
}

/** The model's `accepts(n, org, m)`: node `n` counts `m` a member node of the organisation with id `org`. */
export const accepts = (n: Node, org: string, m: string): boolean => {
  const ctx = n.plane.contexts().find((c) => c.id === org);
  return !!ctx && isMember(n.store.linkNodes(), m, ctx);
};

// ── a session's call ─────────────────────────────────────────────────────────────────────────────────────

/** What the agent reads from a call: the result's text, and whether it is a tool error. */
export interface Read {
  text: string;
  isError: boolean;
}

let callSeq = 0;
/**
 * A person's message in the conversation `key` on node `n` (`asker`: the chat's own id of that person, `local` on a
 * web node, `U0SAM` on Slack), one live turn of the real engine, whose agent calls `fn` of the plugged `entry`
 * (`<node>/<name>` or a tool of `n`) once, as the CLI does: the call goes through the route and the per-call seam
 * the engine opened the session with. What the agent read from it is returned once the turn settled.
 */
export async function sessionCalls(n: Node, key: string, entry: string, fn: string, args: unknown, asker: string): Promise<Read> {
  const rec = n.store.getChat(key);
  const project = n.reg.current.projects.find((p) => p.slug === rec?.slug);
  if (!rec || !project) throw new Error(`${n.name} has no session ${key} of a project in force`);
  const { name, node: holder } = entryOf(entry);
  let read: Read | undefined;
  let failed: unknown;
  n.script(async (routes) => {
    try {
      const route = routes.find((r) => r.name === name && r.node === holder);
      if (!route) throw new Error(`the session of ${project.slug} on ${n.name} has no route for ${entry}: ${routes.map((r) => (r.node ? `${r.node}/${r.name}` : r.name)).join(', ')}`);
      const id = ++callSeq;
      const reply = await route.handle({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: fn, arguments: args } }, { requestId: `req-cp-${id}` });
      const r = reply?.result as { content?: { text?: string }[]; isError?: boolean } | undefined;
      read = { text: (r?.content ?? []).map((c) => c.text ?? '').join('\n'), isError: r?.isError === true };
    } catch (e) {
      failed = e;
    }
    return 'Done.';
  });
  await n.engine.liveTurn(n.chat, `C0${project.slug.toUpperCase()}`, undefined, key.replace(/^thread:/, ''), key, project, 'What was the error rate last night?', undefined, { asker });
  if (failed) throw failed;
  if (!read) throw new Error(`the turn on ${n.name} ran no call of ${entry}`);
  return read;
}

/** A risky call's approval the node's turn posted in its conversation and nobody answered yet: its question's id (turn.ts `askApproval`). */
export async function approvalWaiting(n: Node): Promise<Extract<MessageView, { kind: 'question' }>> {
  // Registered once its post came back: the engine's questions read an approval as answered from then on (it is not theirs).
  const waiting = () => n.posts.map((p) => p.view).find((v): v is Extract<MessageView, { kind: 'question' }> => v.kind === 'question' && !v.done && n.engine.questions.isCompleted(v.qid));
  await until(() => waiting() !== undefined, `an approval waits on ${n.name}`);
  return waiting()!;
}

// ── what travels ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Every sealed envelope the node `n` hands its local transport for another node of the process, kept in `into` as it
 * leaves: where the hub would see it. The transport's own `sendWire` still carries it; nothing else changes.
 */
export function tap(mesh: LocalNodes, n: Pick<Node, 'name'>, into: WireEnvelope[]): void {
  const t = mesh.get(n.name);
  if (!t) throw new Error(`${n.name} has no local transport`);
  const send = t.sendWire.bind(t);
  t.sendWire = (wire) => {
    into.push(JSON.parse(JSON.stringify(wire)) as WireEnvelope);
    return send(wire);
  };
}

/** What an envelope that travelled holds, opened by the node it was sealed for with its own key, from its sender's keys. */
export function opened(wire: WireEnvelope, nodes: readonly Pick<Node, 'name' | 'keys'>[]): unknown {
  const from = nodes.find((x) => x.name === wire.from);
  const to = nodes.find((x) => x.name === wire.to);
  if (!from || !to) throw new Error(`an envelope from ${wire.from} to ${wire.to}: no such node here`);
  const o = openSealed(wire, { senderKeys: [{ sign: from.keys.signing.public, box: from.keys.encryption.public }], own: to.keys });
  if (!o.ok) throw new Error(`an envelope from ${wire.from} to ${wire.to} does not open: ${o.reason}`);
  return o.content;
}

// ── what a node keeps ────────────────────────────────────────────────────────────────────────────────────

/** Every file under the node's installation directory, as text: what a leak would be found in. */
export function everythingIn(dir: string): string {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const f of readdirSync(d)) {
      const p = pathJoin(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(readFileSync(p, 'utf8'));
    }
  };
  walk(dir);
  return out.join('\n');
}
