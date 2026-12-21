// Hooks: the listener and the worker (OpenSpec `hooks`). An outside system — a client installation's CI — sends a
// signed request to `POST /hooks/<slug>/<name>`; once the delivery is on disk it gets its 202, and the hook's own
// worker runs it as a one-off ask of the project's agent and posts the answer, or nothing.
//
// - `handleHook` answers a request, tested without a socket (as handleEndpoint is): the answers of design D3, the
//   checks themselves pure in hooks.ts, the journal in hookjournal.ts. A refused request is one log line, never an
//   alert (D11): a flood of bad signatures must not flood the operators.
// - `createHookWorkers`: ONE serial worker per hook, in accept order (D6). A delivery is `start` → `engine.runAsk` on
//   a fresh key (`hook:<name>:<delivery>:<slug>`; no status message, no live UI) → silence on NOTHING_TO_REPORT, or
//   one post through the pollers' `deliver` (the hook's channel or the project's, a copy per `deliverTo` surface) →
//   `done` → close the session. A failure goes to the alert channel, never to the hook's channel. At boot an
//   unfinished delivery runs again after `restartSession` (the old process may still hold the key), and one started
//   twice without an end is dropped with an alert, so a payload that kills the bot cannot loop it.
// - `startHooks`: the listener of its own (`HOOKS_LISTEN`, D1), on the shared HTTP shell with a 64 KiB byte cap. Not
//   a path of the agents' MCP endpoint: that listener counts a loopback caller as the machine itself, and a tunnel
//   daemon on the same machine connects from loopback.
import type { Server } from 'node:http';
import { HookJournal, type HookDelivery } from './hookjournal.js';
import {
  admit,
  checkHookRequest,
  cutAnswer,
  HOOK_BODY_MAX,
  HOOK_HEADERS,
  hookFrame,
  hookSecret,
  hookSecretEnv,
  isDeliveryId,
  isNothingToReport,
  type HookEntry,
} from './hooks.js';
import { isHostProject } from './hostproject.js';
import { isLoopback, listenHttp, parseListen, type Headers, type HttpReply } from './mcphttp.js';
import type { ProjectConfig } from './projects.js';
import type { TurnEngine } from './turn.js';

export interface HookLog {
  info(line: string): void;
  warn(line: string): void;
  error(line: string): void;
}

/** The path of a hook: exactly two segments under `/hooks/`, a query string ignored. */
const HOOK_PATH = /^\/hooks\/([^/]+)\/([^/]+)$/;
/** A slug or a hook name as an unknown-hook log line may repeat it; anything else is not echoed. */
const PATH_PART = /^[A-Za-z0-9._-]{1,64}$/;
const JSON_TYPE = { 'content-type': 'application/json' };
const json = (status: number, body: object, headers: Record<string, string> = {}): HttpReply => ({ status, body: JSON.stringify(body), headers: { ...JSON_TYPE, ...headers } });
const empty = (status: number, headers: Record<string, string> = {}): HttpReply => ({ status, body: '', headers });

/** The conversation key of one delivery's run: fresh per delivery; `slugOfBase` reads the project from its last segment. */
export const hookKey = (d: Pick<HookDelivery, 'slug' | 'hook' | 'delivery'>): string => `hook:${d.hook}:${d.delivery}:${d.slug}`;

/** A hook that may serve: its project lists it, the project is not on the host driver (refused at load, refused here too). */
export function findHook(projects: readonly ProjectConfig[], slug: string, name: string): { project: ProjectConfig; hook: HookEntry } | undefined {
  const project = projects.find((p) => p.slug === slug);
  const hook = project?.hooks?.find((h) => h.name === name);
  return project && hook && !isHostProject(project) ? { project, hook } : undefined;
}

export interface HandleDeps {
  /** The registry in force: read per request, so `/aven reload` adds or removes a hook at once. */
  projects: () => readonly ProjectConfig[];
  /** A hook's usable secret (32 characters or more), or undefined. */
  secret: (slug: string, name: string) => string | undefined;
  journal: Pick<HookJournal, 'load' | 'accept'>;
  /** Hand an accepted delivery to its hook's worker. */
  enqueue: (d: HookDelivery) => void;
  now?: () => number;
  log: HookLog;
}

/**
 * One request to the hooks listener, answered in the order of design D3: health, then the path, the hook and its
 * secret (404 — an anonymous caller learns nothing more), the method (405), the size, the shapes (400), the
 * signature and the window (401), the dedupe (200 `duplicate`), the caps (429), the journal (503), then 202. Nothing
 * is recorded before the journal line, and the 202 comes only after it is on disk.
 */
export function handleHook(method: string, url: string, headers: Headers, body: string, d: HandleDeps): HttpReply {
  const path = url.split('?')[0]!;
  if (path === '/health') return method === 'GET' ? json(200, { ok: true }) : empty(405, { allow: 'GET' });
  const m = HOOK_PATH.exec(path);
  if (!m) return empty(404);
  const [, slug, name] = m as unknown as [string, string, string];
  const label = `${slug}/${name}`;
  const sent = (headers[HOOK_HEADERS.delivery] ?? '').trim();
  const refuse = (r: HttpReply, why: string): HttpReply => {
    d.log.warn(`hooks: ${r.status} ${label}${isDeliveryId(sent) ? ` delivery ${sent}` : ''} — ${why}`);
    return r;
  };
  if (!findHook(d.projects(), slug, name)) {
    // Anyone can send this, before any check: the line is short and info, and names the path only in a hook's shape,
    // so an anonymous caller can neither write what it likes into the log nor flood its warnings.
    d.log.info(`hooks: 404 ${PATH_PART.test(slug) && PATH_PART.test(name) ? label : '(a path in no hook\'s shape)'} — no such hook`);
    return empty(404);
  }
  const secret = d.secret(slug, name);
  if (!secret) return refuse(empty(404), `no usable secret (${hookSecretEnv(slug, name)} missing or shorter than 32 characters)`);
  if (method !== 'POST') return refuse(empty(405, { allow: 'POST' }), `method ${method}`);
  const now = d.now?.() ?? Date.now();
  const check = checkHookRequest(headers, Buffer.from(body, 'utf8'), secret, now);
  if (!check.ok) return refuse(empty(check.status), check.reason);
  const admission = admit(d.journal.load(slug, name, check.delivery, now), now);
  if (admission.kind === 'duplicate') {
    d.log.info(`hooks: 200 ${label} delivery ${check.delivery} — a duplicate, nothing started`);
    return json(200, { delivery: check.delivery, status: 'duplicate' });
  }
  if (admission.kind === 'busy') {
    return refuse(json(429, { status: 'busy', reason: admission.why }, { 'retry-after': String(admission.retryAfter) }), admission.why === 'rate' ? 'over the hourly rate' : 'too many waiting');
  }
  const delivery: HookDelivery = { slug, hook: name, delivery: check.delivery, at: now, body };
  try {
    d.journal.accept(delivery);
  } catch (e) {
    d.log.error(`hooks: 503 ${label} delivery ${check.delivery} — the journal cannot be written: ${e instanceof Error ? e.message : String(e)}`);
    return json(503, { status: 'unavailable' }, { 'retry-after': '30' });
  }
  d.log.info(`hooks: 202 ${label} delivery ${check.delivery} — accepted (${Buffer.byteLength(body)} bytes)`);
  d.enqueue(delivery);
  return json(202, { delivery: check.delivery, status: 'queued' });
}

export interface WorkerDeps {
  journal: Pick<HookJournal, 'start' | 'done' | 'recover'>;
  projects: () => readonly ProjectConfig[];
  engine: Pick<TurnEngine, 'runAsk' | 'restartSession' | 'closeSession'>;
  /** The pollers' `deliver`: one post on the default surface (in `channel`, else the project's), a copy per `deliverTo` surface; how many went out. */
  deliver: (project: ProjectConfig, title: string, markdown: string, channel?: string) => Promise<number>;
  /** The operators' alert channel (alertOps). */
  alert: (text: string) => void;
  log: HookLog;
}

export interface HookWorkers {
  /** Queue a delivery behind its hook's earlier ones; `rerun` (boot catch-up) restarts its session first. */
  enqueue(d: HookDelivery, rerun?: boolean): void;
  /** At boot: drop what was started twice (alert), queue the rest of the unfinished deliveries again, in accept order. */
  recover(): void;
  /** Resolves once every queued run has ended (tests). */
  idle(): Promise<void>;
}

/** An answer that says nothing: empty, or the engine's stand-in for an empty one. A failed run, never a post. */
const isNoAnswer = (answer: string): boolean => answer.trim() === '' || answer.trim() === '(no output)';

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 300);

export function createHookWorkers(w: WorkerDeps): HookWorkers {
  const chains = new Map<string, Promise<void>>();

  async function run(d: HookDelivery, rerun: boolean): Promise<void> {
    const ref = { slug: d.slug, hook: d.hook, delivery: d.delivery };
    const label = `hook ${d.slug}/${d.hook} delivery ${d.delivery}`;
    const found = findHook(w.projects(), d.slug, d.hook);
    if (!found) {
      // Removed (or its project moved to the host driver) between its 202 and its run: it was accepted, so say so.
      w.alert(`${label} was accepted but not run: the hook is no longer configured`);
      w.journal.done(ref, 'dropped');
      return;
    }
    const { project, hook } = found;
    const key = hookKey(d);
    w.journal.start(ref);
    // The outcome is journalled the moment it is known, before the session is closed: closing is a remote call that
    // can take its time, and a stop between a post and its `done` line runs the delivery, and posts, again. The close
    // is not awaited either: the next delivery has its own session, and a close that never returns must not stop the
    // hook's queue.
    try {
      if (rerun) await w.engine.restartSession(key, project);
      w.log.info(`hooks: ${label} — run started${rerun ? ' again after a restart' : ''}`);
      const prompt = hookFrame({ slug: d.slug, hook: d.hook, prompt: hook.prompt, delivery: d.delivery, receivedAt: new Date(d.at).toISOString(), body: d.body });
      const answer = await w.engine.runAsk(key, project, prompt);
      if (isNoAnswer(answer)) throw new Error('the run ended without an answer');
      if (isNothingToReport(answer)) {
        w.journal.done(ref, 'silent');
        w.log.info(`hooks: ${label} — nothing to report, nothing posted`);
      } else {
        const posts = await w.deliver(project, hook.title ?? hook.name, cutAnswer(answer), hook.channel);
        if (!posts) throw new Error(`no channel to post the answer in${hook.channel ? '' : ` (the project ${d.slug} has none on any delivery surface)`}`);
        w.journal.done(ref, 'posted');
        w.log.info(`hooks: ${label} — answer posted (${posts} post${posts > 1 ? 's' : ''})`);
      }
    } catch (e) {
      w.journal.done(ref, 'failed');
      w.alert(`${label} failed: ${firstLine(e)}`);
    }
    void w.engine.closeSession(key).catch(() => {});
  }

  function enqueue(d: HookDelivery, rerun = false): void {
    const k = `${d.slug}/${d.hook}`;
    const next = (chains.get(k) ?? Promise.resolve()).then(() => run(d, rerun)).catch((e: unknown) => w.log.error(`hooks: ${k} worker: ${firstLine(e)}`));
    chains.set(k, next);
    void next.then(() => {
      if (chains.get(k) === next) chains.delete(k);
    });
  }

  function recover(): void {
    const { rerun, drop } = w.journal.recover();
    for (const e of drop) {
      w.alert(`hook ${e.slug}/${e.hook} delivery ${e.delivery} dropped: it was started ${e.starts} times without finishing (did its run stop the bot?)`);
      w.journal.done(e, 'dropped');
    }
    for (const d of rerun) enqueue(d, true);
    if (rerun.length || drop.length) w.log.info(`hooks: at start, ${rerun.length} unfinished deliver${rerun.length === 1 ? 'y' : 'ies'} queued again, ${drop.length} dropped`);
  }

  async function idle(): Promise<void> {
    while (chains.size) await Promise.all([...chains.values()]);
  }

  return { enqueue, recover, idle };
}

export interface StartHooksOptions {
  /** HOOKS_LISTEN: `host:port`, a bare port binds loopback. */
  listen: string;
  projects: () => readonly ProjectConfig[];
  engine: WorkerDeps['engine'];
  deliver: WorkerDeps['deliver'];
  alert: WorkerDeps['alert'];
  log: HookLog;
  /** Where the secrets are read, per request: the process environment (`.env` is loaded into it at boot). */
  env?: Record<string, string | undefined>;
  /** Tests: a journal on a throwaway path. */
  journal?: HookJournal;
}

/**
 * Open the hooks: compact the journal, queue the deliveries a restart left unfinished, name once each configured hook
 * that has no usable secret, then listen. A port that cannot be bound is logged, not a crash (the chat keeps working,
 * and the deliveries already on disk still run). Resolves with the server, or undefined when it could not bind.
 */
export async function startHooks(o: StartHooksOptions): Promise<{ server?: Server; workers: HookWorkers; journal: HookJournal }> {
  const env = o.env ?? process.env;
  const journal = o.journal ?? new HookJournal();
  journal.compact();
  const workers = createHookWorkers({ journal, projects: o.projects, engine: o.engine, deliver: o.deliver, alert: o.alert, log: o.log });
  workers.recover();
  // The signature covers the timestamp, the delivery id and the body, not the hook: two hooks with one secret accept
  // each other's requests. Each is named once (never the value).
  const holders = new Map<string, string[]>();
  for (const p of o.projects()) {
    for (const h of p.hooks ?? []) {
      const secret = hookSecret(env, p.slug, h.name);
      if (!secret) o.log.warn(`hooks: ${p.slug}/${h.name} answers 404 — ${hookSecretEnv(p.slug, h.name)} is missing or shorter than 32 characters`);
      else holders.set(secret, [...(holders.get(secret) ?? []), hookSecretEnv(p.slug, h.name)]);
    }
  }
  for (const names of holders.values()) {
    if (names.length > 1) o.log.warn(`hooks: ${names.join(' and ')} hold the same secret — a request signed for one is accepted by the other; give each hook its own`);
  }
  const deps: HandleDeps = { projects: o.projects, secret: (slug, name) => hookSecret(env, slug, name), journal, enqueue: (d) => workers.enqueue(d), log: o.log };
  const { host } = parseListen(o.listen);
  let server: Server | undefined;
  try {
    server = await listenHttp(o.listen, (method, url, headers, body) => handleHook(method, url, headers, body, deps), (e) => o.log.error(`hooks: ${firstLine(e)}`), { maxBodyBytes: HOOK_BODY_MAX });
  } catch (e) {
    o.log.error(`hooks: cannot listen on ${o.listen} (${firstLine(e)}) — no listener; accepted deliveries still run`);
    return { workers, journal };
  }
  const addr = server.address();
  const port = addr && typeof addr === 'object' ? addr.port : 0;
  o.log.info(`hooks: listening on http://${host}:${port}/hooks/<slug>/<name>`);
  if (!isLoopback(host)) o.log.warn(`hooks: bound to ${host}, not loopback — keep the port behind the tunnel or proxy that carries only /hooks/`);
  return { server, workers, journal };
}
