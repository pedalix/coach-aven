// The per-session routes of the in-process MCP servers the bot serves (hosttools.ts is the pure
// part, claudeSession.ts the framing). Built once in the composition root (chat/slack/app.ts) and
// handed to the turn engine (TurnDeps.hostRoutes); `routesFor` runs when a session opens and returns
// what that session registers with the CLI:
//   • `host`    — a project with a `messaging` block: the messaging tools (agent-messaging D9):
//                 send_message, get_task, cancel_task, agents with `send`, request_input in a shadow
//                 conversation. Nothing without the block (the dispatch primitive's propose/registry,
//                 once served here behind DISPATCH, are retired: OpenSpec `retire-agent-dispatch`).
//                 `brain_history` outside a shadow conversation, and there too `propose_change` where the
//                 installation lets the bot write its configuration (`proposals`, chat-write-path D9).
//                 Registered when the session opens: an open session gets new tools after a restart.
//   • `sources` — a project with a `sources` block: the sources tool table over the replica on this
//                 disk, answered on a worker thread (sources/worker.mjs). Bucket 2: only sources
//                 projects are affected, and no prod project has one. With `sources.daemon` the
//                 tools/calls go to the daemon that holds the data (sources/daemonclient.ts); the
//                 static answers (initialize, tools/list) stay on the worker, so a session opens
//                 even while the daemon is away.
//   • one per tool the project plugs in (its `tools` field, OpenSpec shared-tools D3), after these two,
//                 named after the tool: the handshake answered here, `tools/list` and `tools/call` by
//                 toolserve.ts, which knows the node's own tools, a project's memory and another node's.
//                 Only with the tool server (`tools`), which the composition root builds with the rules
//                 (RULES=1) and only then: the per-call seam at turn.ts' `sessionFor` decides every call
//                 before it reaches the route. The sandbox's MCP configuration does not change.
// A project that declares its own MCP server under either name keeps it; the bot registers nothing
// under that name, so the two never compete. Which names a project gets is `servedServers`, the one
// rule the inventory (inventory.ts) lists them by — the bot's own two; a plugged tool is not among them,
// since plugging writes no rule (shared-tools D4) and ruletable.ts derives `call` rules from that list.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { ProjectConfig } from './projects.js';
import { APPROVAL_MS, mcpServer, proposeChangeTool, relayServer, type HostCaller, type HostServerRoute, type JsonRpc, type Propose } from './hosttools.js';
import { DO_MS } from './messaging/link.js';
import { entryOf, type ToolServer } from './toolserve.js';
import { sourcesTimezone, SOURCES_SERVER_NAME } from './sources/mcp.js';
import { replicaDir } from './sources/paths.js';
import { forwardToDaemon } from './sources/daemonclient.js';
import type { DaemonConfig } from './sources/types.js';
import { REPLICA_FILE } from './sources/store.js';
import { log } from './log.js';
import type { Messaging } from './messaging/service.js';
import { messagingTools } from './messaging/tools.js';
import { parseShadowKey } from './chat/shadow/driver.js';
import { brainTools, type LaterTurns } from './brain/tools.js';
import { UsageLog } from './metering.js';
import { usageDir } from './paths.js';

export const HOST_SERVER_NAME = 'host';
/** tools/call limits the CLI enforces per server: host tools are small; a sources call can be a second or more. */
export const HOST_TIMEOUT_MS = 30_000;
export const SOURCES_TIMEOUT_MS = 90_000;
/** The bot gives up on a sources call a little before the CLI does, so the agent reads our error, not a bare timeout. */
export const SOURCES_CALL_MS = 85_000;
/** A plugged tool's call ends five seconds before the link's deadline (shared-tools D9), on its holder as from afar. */
export const TOOL_CALL_MS = DO_MS - 5_000;
/** The CLI's limit for a plugged tool's server: the deadline and ten seconds (D8); a risky one's adds the approval's wait. */
export const TOOL_TIMEOUT_MS = DO_MS + 10_000;

export interface HostRouter {
  routesFor(caller: HostCaller, project: ProjectConfig): HostServerRoute[];
}

/** Answers one sources JSON-RPC message against one replica (the worker in production, in-process in tests). */
export type SourcesCall = (message: JsonRpc, dbPath: string) => Promise<JsonRpc | undefined>;

export interface HostRouterDeps {
  replicaPath?: (slug: string) => string;
  sources?: SourcesCall; // default: the worker thread
  /** Forwards a tools/call to a project's daemon (default: forwardToDaemon over HTTP). */
  forward?: (cfg: DaemonConfig, slug: string, message: JsonRpc) => Promise<JsonRpc | undefined>;
  tz?: string; // default: AVEN_TZ (the zone bare dates are read in)
  /** Agent messaging (late-bound: the service is built after the engine); absent → no messaging tools. */
  messaging?: () => Messaging | undefined;
  /** How many turns a conversation had after a moment (default: the installation's usage log). */
  laterTurns?: LaterTurns;
  /** The projects' plugged tools (toolserve.ts): built with the rules only, beside the engine's authority. Absent → no plugged route. */
  tools?: ToolServer;
  /**
   * The agent's proposals (chat-write-path D9; chat/core/changecommands.ts `agentProposals`): given only where the
   * installation lets the bot write its configuration (CONFIG_WRITES in force). Absent → no `propose_change`, and
   * every session's routes are today's.
   */
  proposals?: Propose;
}

// "What followed": the turns the usage log holds for that conversation after the answer. One read per call.
function laterFromUsage(): LaterTurns {
  const usage = new UsageLog(usageDir());
  return (key, afterIso, turnId) => {
    const after = Date.parse(afterIso);
    // The answering turn's own usage record is written when it settles, a moment after its log entry: not "later".
    const later = usage.read(Date.now() - after).filter((r) => r.key === key && r.turnId !== turnId && Date.parse(r.at) > after);
    return { count: later.length, ...(later.length ? { last: later.map((r) => r.at).sort().at(-1) } : {}) };
  };
}

/** Pure: does the project declare its own server under this name? Then the bot registers none (it keeps its own). */
export function declares(project: ProjectConfig, name: string): boolean {
  return (project.mcp ?? []).some((s) => s.name === name);
}

/**
 * Pure: the bot's own servers a new conversation of this project registers, by name — `host` unless the project
 * declares a server of that name, `sources` for a project with a `sources` block unless it declares one. The one
 * place this is decided: the router builds these routes, the inventory lists them (OpenSpec agent-inventory D3),
 * so the two cannot drift. What `host` carries (messaging, brain_history) depends on the caller and is the router's.
 */
export function servedServers(project: ProjectConfig): string[] {
  return [
    ...(!declares(project, HOST_SERVER_NAME) ? [HOST_SERVER_NAME] : []),
    ...(project.sources !== undefined && !declares(project, SOURCES_SERVER_NAME) ? [SOURCES_SERVER_NAME] : []),
  ];
}

export function createHostRouter(d: HostRouterDeps): HostRouter {
  const replicaPath = d.replicaPath ?? ((slug: string) => join(replicaDir(slug), REPLICA_FILE));
  const sources = d.sources ?? sourcesWorker(d.tz ?? sourcesTimezone());
  const forward = d.forward ?? ((cfg: DaemonConfig, slug: string, m: JsonRpc) => forwardToDaemon(cfg, slug, m));
  let later: LaterTurns | undefined; // built on first use
  return {
    routesFor(caller, project) {
      const routes: HostServerRoute[] = [];
      const served = servedServers(project);
      const shadow = parseShadowKey(caller.conversationKey) !== undefined;
      const m = project.messaging !== undefined ? d.messaging?.() : undefined;
      if (served.includes(HOST_SERVER_NAME)) {
        const tools = [
          ...(m ? messagingTools(caller, m, { send: project.messaging!.send === true, shadow }) : []),
          // Not in a shadow conversation: its asker is another domain's agent, and the history is this project's.
          ...(!shadow ? brainTools(caller, (later ??= d.laterTurns ?? laterFromUsage())) : []),
          // Not there either: no person reads a shadow conversation, so nobody would see the proposal (D9).
          ...(!shadow && d.proposals ? [proposeChangeTool(caller, d.proposals)] : []),
        ];
        if (tools.length) routes.push({ name: HOST_SERVER_NAME, timeoutMs: HOST_TIMEOUT_MS, handle: mcpServer(HOST_SERVER_NAME, tools) });
      }
      if (project.sources !== undefined && served.includes(SOURCES_SERVER_NAME)) {
        const db = replicaPath(project.slug);
        const daemon = project.sources.daemon;
        routes.push({
          name: SOURCES_SERVER_NAME,
          timeoutMs: SOURCES_TIMEOUT_MS,
          handle: daemon ? (m) => daemonRoute(m, daemon, project.slug, sources, forward) : (m) => sourcesRoute(m, db, project.slug, sources),
        });
      }
      if (d.tools) for (const entry of project.tools ?? []) routes.push(pluggedRoute(project, entry, d.tools));
      return routes;
    },
  };
}

/**
 * The route of one tool the project plugs in (shared-tools D3, D8): named after the tool, `node` its holder when
 * another node's, `risky` as its holder holds it (the session's seam then waits for an approval, and the CLI's limit
 * grows by that wait), `plugged` so that it is never served past the seam. What it lists and how its call runs are
 * the tool server's; a call of another node's tool carries what the seam let out to it.
 */
function pluggedRoute(project: ProjectConfig, entry: string, tools: ToolServer): HostServerRoute {
  const { name, node } = entryOf(entry);
  const risky = tools.risky(project, entry);
  return {
    name,
    timeoutMs: TOOL_TIMEOUT_MS + (risky ? APPROVAL_MS : 0),
    ...(node !== undefined ? { node } : {}),
    ...(risky ? { risky: true as const } : {}),
    plugged: true,
    handle: relayServer(name, () => tools.functions(project, entry), (fn, args, ctx) => tools.call(project, entry, fn, args, TOOL_CALL_MS, ctx?.sent && { ...ctx.sent, ...(ctx.requestId ? { requestId: ctx.requestId } : {}) })),
  };
}

/** A missing replica answers a tools/call as a tool error the agent reads (the prompt says what to do); everything else goes to the table. */
export async function sourcesRoute(m: JsonRpc, dbPath: string, slug: string, call: SourcesCall): Promise<JsonRpc | undefined> {
  const isRequest = m.id !== undefined && m.id !== null && typeof m.method === 'string';
  if (isRequest && m.method === 'tools/call' && !existsSync(dbPath)) {
    return { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `sources: the replica for ${slug} is not available yet` }], isError: true } };
  }
  try {
    return await call(m, dbPath);
  } catch (e) {
    if (!isRequest) return undefined;
    return { jsonrpc: '2.0', id: m.id, error: { code: -32603, message: `sources: ${e instanceof Error ? e.message : String(e)}` } };
  }
}

/**
 * A daemon project's route: tools/call goes to the daemon; everything else (initialize, tools/list, ping,
 * notifications) is answered by the local table, which needs no data. A daemon that does not answer is a
 * tool error the agent reads — the prompt tells it to say so in one line — never a dead server.
 */
export async function daemonRoute(m: JsonRpc, cfg: DaemonConfig, slug: string, local: SourcesCall, forward: (cfg: DaemonConfig, slug: string, m: JsonRpc) => Promise<JsonRpc | undefined>): Promise<JsonRpc | undefined> {
  if (m.method !== 'tools/call') return sourcesRoute(m, '', slug, local);
  const isRequest = m.id !== undefined && m.id !== null;
  const started = Date.now();
  try {
    const r = await forward(cfg, slug, m);
    log.info(`[sources:${slug}] daemon ${String((m.params as { name?: unknown } | undefined)?.name ?? '?')} ${Date.now() - started} ms`);
    return r;
  } catch (e) {
    if (!isRequest) return undefined;
    const why = e instanceof Error ? (e.name === 'TimeoutError' ? 'no answer in time' : e.message) : String(e);
    return { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `sources: the daemon for ${slug} is unavailable (${why})` }], isError: true } };
  }
}

/**
 * The production SourcesCall: one worker thread for the whole bot, started on first use and
 * restarted after it dies or a call outlives SOURCES_CALL_MS (a wedged query must not block every
 * later call). Pending calls of a dead worker reject; the route turns that into a JSON-RPC error.
 */
export function sourcesWorker(tz: string, callMs = SOURCES_CALL_MS): SourcesCall {
  type Pending = { resolve: (r: JsonRpc | undefined) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
  let worker: { w: Worker; pending: Map<number, Pending> } | undefined;
  let seq = 0;
  const start = () => {
    // execArgv []: the worker runs plain .mjs only — no tsx loader, no test-runner flags inherited.
    const w = new Worker(new URL('./sources/worker.mjs', import.meta.url), { workerData: { tz }, execArgv: [] });
    const pending = new Map<number, Pending>(); // per worker: a restart never fails the new worker's calls
    w.on('message', (msg: { seq: number; reply?: JsonRpc | null; error?: string }) => {
      const p = pending.get(msg.seq);
      if (!p) return;
      pending.delete(msg.seq);
      clearTimeout(p.timer);
      if (msg.error !== undefined) p.reject(new Error(msg.error));
      else p.resolve(msg.reply ?? undefined);
    });
    w.on('error', (e) => log.error(`sources worker: ${e.message}`));
    w.on('exit', (code) => {
      if (worker?.w === w) worker = undefined;
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error(`the sources worker exited (${code})`));
      }
      pending.clear();
    });
    // After the listeners: attaching a 'message' listener re-refs the worker's port, which would
    // undo an earlier unref and keep a finished CLI or test process alive.
    w.unref();
    return { w, pending };
  };
  return (message, dbPath) =>
    new Promise<JsonRpc | undefined>((resolve, reject) => {
      worker ??= start();
      const cur = worker;
      const id = ++seq;
      const timer = setTimeout(() => {
        cur.pending.delete(id);
        reject(new Error(`no answer within ${Math.round(callMs / 1000)} s — the worker is restarted`));
        if (worker === cur) worker = undefined;
        void cur.w.terminate(); // its other pending calls fail with the exit; the next call starts a fresh worker
      }, callMs);
      cur.pending.set(id, { resolve, reject, timer });
      cur.w.postMessage({ seq: id, message, dbPath });
    });
}
