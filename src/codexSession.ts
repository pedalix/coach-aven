// A persistent `codex app-server` driven over its sandbox session's stdin/stdout (OpenSpec codex-agent): the Codex
// half of AgentSession (agent.ts), beside ClaudeSession. Spawn once per conversation; log in, start or resume the
// conversation's thread, then one `turn/start` per message; `turn/completed` ends a turn and the process stays for
// the next. The bot's tools are the thread's dynamic tools, answered here (`item/tool/call`); the agent's questions
// come as calls of our `ask_user` (design D5, D6). Cancel is `turn/interrupt` — never a kill.
//
// A restarted bot reattaches to the process it finds running (`attach`, OpenSpec codex-agent-hardening D5): it reads
// the process's whole output once (codex.ts readCodexSnapshot), follows the stream past it, serves the tool calls the
// old bot left unanswered and hands the running turn's end to adoptInflight — as ClaudeSession does for Claude.
//
// The wire: JSON-RPC 2.0 without the `jsonrpc` field, one message per line (codex.ts). Our requests carry our ids;
// the server's requests carry its own (they never collide with ours: different directions).
import type { AgentSession } from './agent.js';
import { STREAM_HARD_MAX_MS, STREAM_MAX_MS, type InjectOutcome, type OnQuestion, type QuestionAnswers, type SessionIdleState, type TurnResult, type TurnUsage } from './claudeSession.js';
import {
  ASK_USER_SPEC,
  ASK_USER_TOOL,
  CODEX_UNREAD_NOTIFICATIONS,
  answersText,
  askQuestions,
  codexCommand,
  codexFailureText,
  codexRecords,
  codexThreadConfig,
  codexTurnResult,
  dynamicToolSpecs,
  itemSteps,
  limitsOf,
  loginParams,
  readCodexSnapshot,
  refreshAnswer,
  tokensOf,
  toolCallAnswer,
  turnUsage,
  ZERO_TOKENS,
  type CodexCredit,
  type CodexLimits,
  type CodexTokens,
  type CodexTurnSeen,
} from './codex.js';
import type { SandboxHandle } from './driver.js';
import { narrationLabel } from './format.js';
import type { GitIdentity } from './gitidentity.js';
import type { HostServerRoute } from './hosttools.js';
import { log } from './log.js';
import type { McpServerSpec } from './projects.js';
import type { RateLimitInfo } from './ratelimit.js';
import { scrubSummary, scrubText } from './scrub.js';

const CANCEL_GRACE_MS = 10_000; // after turn/interrupt, wait this long for the interrupted turn's end
const RETIRE_WAIT_MS = 5_000; // after a cancel, wait this long for the process's end before saying "canceled"
const RPC_TIMEOUT_MS = 120_000; // a request of the open (initialize, login, thread) the server never answers

/** The sandbox session key of every Codex process: a Claude reattach never adopts one (tasks.ts). */
export const CODEX_SESSION_PREFIX = 'codex-sess-';
/**
 * The key of a process a restarted bot may reattach to (OpenSpec codex-agent-hardening D5): one started by a version
 * that marks every turn with its message's id and switches the account's apps off. A process of the version before
 * has neither — its key lacks the `2-` — and is ended at a restart, as it was then.
 */
export const CODEX_REATTACH_PREFIX = `${CODEX_SESSION_PREFIX}2-`;
/** adoptInflight's answer when the process never got the turn the engine asks about. */
export const NEVER_REACHED = 'the message never reached the agent';

export interface CodexSessionOpts {
  memberUser?: string;
  memberGroup?: string;
  cwd: string;
  // The conversation's thread id from an earlier process: resumed, else a fresh thread (resumeDropped()).
  resumeSessionId?: string;
  // Only for a native rollout put back by the journal. A new home has no thread database yet.
  resumePath?: string;
  systemPrompt?: string;
  mcp?: McpServerSpec[];
  avenSession?: string;
  model: string;
  effort?: string;
  scrubSecrets?: boolean;
  hostServers?: HostServerRoute[];
  identity: GitIdentity;
  // The installation's credit, resolved at open and again at every token refresh (codex.ts resolveCodexCredit).
  credit: () => CodexCredit;
  // Renew the installation's subscription login and return its credit (codexlogin.ts) — what answers Codex when
  // OpenAI refused its access token. Absent (tests): the login file is re-read as it is.
  renew?: () => Promise<CodexCredit>;
  // How to log in again, for the error of a turn whose login was refused (codex.ts codexLoginHint).
  loginHint?: string;
  // A process a previous bot left running: reattach to it instead of starting one (design D5).
  attach?: { sessionKey: string; cmdId: string };
}

interface Pending {
  resolve: (r: TurnResult) => void;
  onStep?: (s: string) => void;
  onQuestion?: OnQuestion;
  onLongRunning?: () => void;
  settled: boolean;
  canceled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  cancelTimer?: ReturnType<typeof setTimeout>;
  start: CodexTokens;
  // The text of the turn's latest agent message: a narration step when work follows it, the answer when the turn ends.
  message?: string;
  error?: string;
  errorInfo?: unknown;
}

// A turn found running at a reattach, until adoptInflight takes it: what the stream says of it meanwhile is kept here.
interface Orphan extends CodexTurnSeen {
  id: string;
  start: CodexTokens;
}

interface Waiter {
  resolve: (result: unknown) => void;
  reject: (e: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class CodexSession implements AgentSession {
  private readonly sessionKey: string;
  private cmdId?: string;
  private attached = false; // opened by reattaching to a running process
  // After a reattach: the turn that was running (until adopted), or the result of the one that had ended — with the
  // id of its message, so only the turn the engine asks about is ever handed over.
  private orphan?: Orphan;
  private orphanDone?: { clientId?: string; result: Omit<TurnResult, 'started'> };
  private limits?: CodexLimits;
  // Why the login could not be renewed when Codex last asked: the reason of the `unauthorized` failure that follows.
  private renewalError?: string;
  // A canceled turn's result while its process is being ended (retire): what the turn settles with, whichever comes
  // first — the end of the deletion or of the process.
  private afterCancel?: Omit<TurnResult, 'started'>;
  private buf = '';
  private dead = false;
  private threadId?: string;
  private turnId?: string;
  private dropped = false;
  private pending?: Pending;
  private turnStarted = false;
  private records = new Set<string>();
  private nextId = 0;
  private readonly waiters = new Map<number, Waiter>();
  private tokens: CodexTokens = ZERO_TOKENS;
  private model?: string;
  private creditKind?: CodexCredit['kind'];
  // ask_user calls awaiting a person → their AbortControllers (the server clears a request on interrupt).
  private readonly asks = new Map<string, AbortController>();
  private stdin: Promise<void> = Promise.resolve();

  onIdleResult?: (text: string) => void;
  onIdleUsage?: (info: { usage?: TurnUsage; isError: boolean; durationMs: number }) => void;
  onLedgerMismatch?: (info: { expected?: string; actual: string[] }) => void;
  onTool?: (server: string) => void;
  onRateLimit?: (info: RateLimitInfo) => void;

  constructor(
    private readonly sandbox: SandboxHandle,
    private readonly opts: CodexSessionOpts,
  ) {
    this.sessionKey = opts.attach?.sessionKey ?? `${CODEX_REATTACH_PREFIX}${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  }

  sessionId(): string | undefined {
    return this.threadId;
  }
  isDead(): boolean {
    return this.dead;
  }
  attachInfo(): { sessionKey: string; cmdId: string } | undefined {
    return this.cmdId ? { sessionKey: this.sessionKey, cmdId: this.cmdId } : undefined;
  }
  /** True once if the stored thread could not be resumed and a fresh one started (the turn says the context was lost). */
  resumeDropped(): boolean {
    const v = this.dropped;
    this.dropped = false;
    return v;
  }
  // No Claude ledger or background work.
  hasLedger(): boolean {
    return false;
  }
  injectRefusal(): string | undefined {
    return 'a Codex session takes no message into a running turn';
  }
  backgroundTasks(): unknown[] {
    return [];
  }
  memoryReads(): string[] {
    return [...this.records].sort();
  }
  pendingTurnTakenUp(): boolean {
    return Boolean(this.pending && this.turnStarted);
  }
  idleState(): SessionIdleState {
    return { background: 0, injected: 0, selfTurn: false };
  }
  markExited(): void {
    this.onExit();
  }
  inject(): Promise<InjectOutcome> {
    return Promise.resolve({ kind: 'refused', reason: this.injectRefusal()! });
  }
  recoverInjected(): Promise<InjectOutcome> {
    return Promise.resolve({ kind: 'lost', takenUp: false });
  }
  // The turn that was running when the bot restarted (design D5): its result if it ended meanwhile — in the snapshot
  // or on the stream since the reattach —, else the running turn, awaited with a live turn's deadlines and cancel.
  // Nothing is written: the turn runs already. Its questions cannot be shown (the buttons died with the old bot).
  // `uuid`: the id the engine gave the turn's message and send() passed on. Only that turn is handed over: the engine
  // marks a turn in flight before the process hears of it, so the last turn of a process can be the one before — whose
  // answer was posted long ago. No id (the bot stopped while it prepared the turn) is the same case.
  async adoptInflight(onStep?: (s: string) => void, signal?: AbortSignal, onLongRunning?: () => void, uuid?: string): Promise<TurnResult> {
    if (this.dead || !this.cmdId) return { status: 'error', resultText: 'session not open', isError: true, started: false };
    // The old process was gone and a new one resumed the thread: there is no turn to wait for.
    if (!this.attached) return { status: 'error', resultText: 'not reattached', isError: true, started: false };
    const never: TurnResult = { status: 'error', resultText: NEVER_REACHED, isError: true, started: false };
    if (!uuid) return never;
    const done = this.orphanDone;
    if (done && done.clientId === uuid) {
      this.orphanDone = undefined;
      return { ...done.result, started: true };
    }
    // A running turn whose message is not known yet (the snapshot ended before its first item) is the one asked
    // about: nothing else starts a turn in this conversation's process.
    const o = this.orphan;
    if (!o || (o.clientId !== undefined && o.clientId !== uuid)) return never;
    if (this.pending) return { status: 'busy', resultText: 'session busy', isError: true, started: true };
    this.orphan = undefined;
    this.turnStarted = true;
    this.turnId = o.id;
    return await new Promise<TurnResult>((resolve) => {
      const p: Pending = { resolve, onStep, onLongRunning, settled: false, canceled: false, start: o.start, message: o.message, error: o.error, errorInfo: o.errorInfo };
      this.pending = p;
      this.armDeadlines(p);
      this.onCancel(p, signal);
    });
  }

  // ── open ────────────────────────────────────────────────────────────────────────────────────────────────────────

  async open(): Promise<void> {
    if (this.opts.attach) return this.reattach(this.opts.attach.cmdId);
    const credit = this.opts.credit(); // before any process: no credit → no process
    this.creditKind = credit.kind;
    await this.sandbox.createSession(this.sessionKey);
    const started = await this.sandbox.startSessionCommand(this.sessionKey, codexCommand(this.opts.cwd, { identity: this.opts.identity, avenSession: this.opts.avenSession, memberUser: this.opts.memberUser, memberGroup: this.opts.memberGroup }));
    this.cmdId = started.cmdId;
    void this.sandbox
      .streamSessionCommandLogs(this.sessionKey, this.cmdId, (c) => this.onChunk(c))
      .then(() => this.onExit())
      .catch(() => this.onExit());
    try {
      await this.request('initialize', {
        clientInfo: { name: 'coach-aven', title: 'CoachAven', version: '1' },
        capabilities: { experimentalApi: true, requestAttestation: false, optOutNotificationMethods: CODEX_UNREAD_NOTIFICATIONS },
      });
      this.notify('initialized');
      await this.request('account/login/start', loginParams(credit));
      const thread = {
        cwd: this.opts.cwd,
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        model: this.opts.model,
        ...(this.opts.systemPrompt ? { developerInstructions: this.opts.systemPrompt } : {}),
        config: this.opts.memberUser
          ? { mcp_servers: {}, features: { apps: false, plugins: false, multi_agent: false, multi_agent_v2: false } }
          : codexThreadConfig(this.opts.mcp, this.opts.avenSession),
      };
      let r: unknown;
      if (this.opts.resumeSessionId) {
        try {
          r = await this.request('thread/resume', { threadId: this.opts.resumeSessionId, ...(this.opts.resumePath ? { path: this.opts.resumePath } : {}), ...thread });
        } catch (e) {
          log.warn(`codex: thread ${this.opts.resumeSessionId} could not be resumed (${e instanceof Error ? e.message : String(e)}) — a fresh thread`);
          this.dropped = true;
        }
      }
      if (!r) {
        const { specs, failed } = await dynamicToolSpecs(this.opts.hostServers ?? []);
        if (failed.length) log.warn(`codex: no tools listed by ${failed.join(', ')} — left out of the thread`);
        r = await this.request('thread/start', { ...thread, dynamicTools: this.opts.memberUser ? specs : [...specs, ASK_USER_SPEC] });
      }
      const id = (r as { thread?: { id?: unknown } })?.thread?.id;
      if (typeof id !== 'string' || !id) throw new Error('codex: the thread has no id');
      this.threadId = id;
      const actual = (r as { model?: unknown }).model;
      this.model = typeof actual === 'string' ? actual : this.opts.model;
    } catch (e) {
      await this.close();
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  // Reattach to the process a previous bot started (design D5). Throws when it is gone or never opened a thread, so
  // the caller ends it and resumes the thread in a new process. Re-subscribing replays the whole log: the snapshot's
  // complete lines are skipped by length, as in ClaudeSession.open — a last line cut short is read from the stream.
  private async reattach(cmdId: string): Promise<void> {
    if (!(await this.sandbox.sessionCommandRunning(this.sessionKey, cmdId))) throw new Error('attach: command no longer running');
    const stdout = await this.sandbox.sessionCommandLogs(this.sessionKey, cmdId);
    const snap = readCodexSnapshot(stdout);
    if (!snap.threadId) throw new Error('attach: the process never opened a thread');
    this.cmdId = cmdId;
    this.attached = true;
    this.threadId = snap.threadId;
    this.records = new Set((snap.turn ?? snap.last)?.records);
    // The configuration may have changed since that process was started.
    this.model = snap.model;
    this.tokens = snap.tokens;
    this.limits = snap.limits;
    this.nextId = snap.maxId + 1000; // above any request of the old bot still unanswered
    // The process keeps the login it started with, whatever the configuration says now: its usage is labelled with
    // that kind, and a refused token is renewed when that login is the subscription's.
    this.creditKind = snap.login;
    if (!this.creditKind) {
      try {
        this.creditKind = this.opts.credit().kind;
      } catch {
        /* no credit now: the running process still has its own */
      }
    }
    if (snap.turn) {
      this.orphan = snap.turn;
      this.turnId = snap.turn.id;
    } else if (snap.last) {
      const { turn, start, end, ...seen } = snap.last;
      this.orphanDone = { clientId: seen.clientId, result: codexTurnResult(turn, seen, turnUsage(start, end, this.creditKind, this.model), (message, info) => this.failureText(message, info)) };
    }
    let skip = stdout.lastIndexOf('\n') + 1;
    const onStdout = (c: string) => {
      if (skip > 0) {
        if (c.length <= skip) {
          skip -= c.length;
          return;
        }
        c = c.slice(skip);
        skip = 0;
      }
      this.onChunk(c);
    };
    void this.sandbox
      .streamSessionCommandLogs(this.sessionKey, cmdId, onStdout)
      .then(() => this.onExit())
      .catch(() => this.onExit());
    // What the old bot never answered, served now: the turn must not wait for adoptInflight to be called.
    for (const c of snap.calls) void this.serve({ id: c.id, method: 'item/tool/call', params: c.params });
    if (snap.refresh) void this.serve({ id: snap.refresh.id, method: 'account/chatgptAuthTokens/refresh', params: snap.refresh.params });
  }

  // ── turns ───────────────────────────────────────────────────────────────────────────────────────────────────────

  async send(text: string, onStep?: (s: string) => void, signal?: AbortSignal, onQuestion?: OnQuestion, onLongRunning?: () => void, uuid?: string): Promise<TurnResult> {
    if (this.dead || !this.threadId) return { status: 'error', resultText: 'session not open', isError: true, started: false };
    if (this.pending) return { status: 'busy', resultText: 'session busy', isError: true, started: false };
    // A turn found running at a reattach that nobody adopted: a second one must not start beside it.
    if (this.orphan) return { status: 'busy', resultText: 'a turn is still running in this conversation', isError: true, started: false };
    this.orphanDone = undefined;
    this.turnStarted = false;
    this.records.clear();
    this.turnId = undefined;
    return await new Promise<TurnResult>((resolve) => {
      const p: Pending = { resolve, onStep, onQuestion, onLongRunning, settled: false, canceled: false, start: this.tokens };
      this.pending = p;
      this.armDeadlines(p);
      this.onCancel(p, signal);
      const input = [{ type: 'text', text: this.scrub(text), text_elements: [] }];
      // The message's id marks the turn (the user message item echoes it): what a restarted bot tells this turn by.
      this.request('turn/start', { threadId: this.threadId, input, ...(uuid ? { clientUserMessageId: uuid } : {}), ...(this.opts.effort ? { effort: this.opts.effort } : {}) })
        .then((r) => {
          const id = (r as { turn?: { id?: unknown } })?.turn?.id;
          if (typeof id === 'string') this.turnId = id;
          if (p.canceled && !p.settled) void this.interrupt(); // canceled before the turn had an id
        })
        .catch((e: unknown) => this.settle({ status: 'error', resultText: e instanceof Error ? e.message : String(e), isError: true }));
    });
  }

  // The two-stage watchdog ClaudeSession has (STREAM_MAX_MS soft with onLongRunning, STREAM_HARD_MAX_MS hard): past the
  // hard cap the process state is unknown, so the session is retired and the next turn resumes the thread elsewhere.
  private armDeadlines(p: Pending): void {
    const kill = () => {
      // Interrupt first (a dead session sends nothing), then end the process: the next message resumes the thread
      // in a new one, never beside a process that may still run the turn.
      void this.interrupt().finally(() => void this.close());
      this.dead = true;
      this.settle({ status: 'timeout', resultText: '', isError: true });
    };
    p.timer = setTimeout(() => {
      if (!p.onLongRunning || STREAM_HARD_MAX_MS <= STREAM_MAX_MS) return kill();
      p.onLongRunning();
      p.timer = setTimeout(kill, STREAM_HARD_MAX_MS - STREAM_MAX_MS);
    }, STREAM_MAX_MS);
  }

  private onCancel(p: Pending, signal: AbortSignal | undefined): void {
    if (!signal) return;
    const onAbort = () => {
      if (p.settled) return;
      p.canceled = true;
      for (const ac of this.asks.values()) ac.abort();
      void this.interrupt();
      p.cancelTimer = setTimeout(() => this.retire({ status: 'canceled', resultText: '', isError: true }), CANCEL_GRACE_MS);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  // ✖ Cancel ends more than the turn. Codex's `turn/interrupt` stops the model, not the command the turn had started:
  // that runs on for as long as its app-server lives (measured on 0.179.0; the protocol has no request that ends it).
  // So a canceled turn retires the conversation's process — the command goes with it — and the next message resumes
  // the thread in a new one (tasks.ts reopens a dead session; the thread's history is on the sandbox's disk). The turn
  // says "canceled" when the process's output ends (onExit) — so nothing of it is running when the person reads that
  // — or after RETIRE_WAIT_MS, should the sandbox not answer. Once per turn: the interrupted turn's end and the grace
  // timer can both get here.
  private retire(r: Omit<TurnResult, 'started'>): void {
    if (this.afterCancel) return;
    this.dead = true;
    this.afterCancel = r;
    if (this.pending?.cancelTimer) clearTimeout(this.pending.cancelTimer);
    void this.close();
    setTimeout(() => this.settle(r), RETIRE_WAIT_MS).unref();
  }

  async interrupt(): Promise<void> {
    if (!this.threadId || !this.turnId) return;
    await this.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }).catch(() => {});
  }

  async close(): Promise<void> {
    this.dead = true;
    await this.sandbox.deleteSession(this.sessionKey).catch(() => {});
  }

  // ── the wire ────────────────────────────────────────────────────────────────────────────────────────────────────

  private write(obj: unknown): Promise<void> {
    if (!this.cmdId) return Promise.reject(new Error('session not open'));
    const cmdId = this.cmdId;
    const line = JSON.stringify(obj) + '\n';
    const next = this.stdin.then(() => this.sandbox.sendSessionInput(this.sessionKey, cmdId, line));
    this.stdin = next.catch(() => {});
    return next;
  }

  private request(method: string, params: unknown): Promise<unknown> {
    if (this.dead) return Promise.reject(new Error('codex process exited'));
    const id = ++this.nextId;
    return new Promise<unknown>((resolve, reject) => {
      const w: Waiter = { resolve, reject };
      // A turn's request answers at once (its end is a notification); only a hung server leaves one unanswered.
      w.timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(`codex: no answer to ${method}`));
      }, RPC_TIMEOUT_MS);
      this.waiters.set(id, w);
      this.write({ id, method, params }).catch((e: unknown) => {
        clearTimeout(w.timer);
        this.waiters.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
  }

  private notify(method: string, params?: unknown): void {
    void this.write({ method, ...(params === undefined ? {} : { params }) }).catch(() => {});
  }

  private respond(id: unknown, result: unknown): void {
    void this.write({ id, result }).catch(() => {});
  }
  private respondError(id: unknown, message: string, code = -32601): void {
    void this.write({ id, error: { code, message } }).catch(() => {});
  }

  private onChunk(chunk: string): void {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const raw = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!raw) continue;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let m: any;
      try {
        m = JSON.parse(raw);
      } catch {
        continue; // not a protocol line
      }
      this.handle(m);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handle(m: any): void {
    if (!m || typeof m !== 'object') return;
    if (typeof m.method !== 'string') {
      // A response to one of our requests.
      const w = typeof m.id === 'number' ? this.waiters.get(m.id) : undefined;
      if (!w) return;
      this.waiters.delete(m.id);
      clearTimeout(w.timer);
      if (m.error) w.reject(new Error(String(m.error.message ?? 'codex error')));
      else w.resolve(m.result);
      return;
    }
    if (m.id !== undefined && m.id !== null) {
      void this.serve(m);
      return;
    }
    this.onNotification(m.method, m.params ?? {});
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private onNotification(method: string, params: any): void {
    // Only this conversation's thread: a subagent's thread reports under its own id. Before the open has its answer,
    // the thread being resumed: its running token total arrives right after the resume's answer, often in the same
    // chunk, and a turn's usage is counted from it (design D9).
    if (params.threadId !== undefined && params.threadId !== (this.threadId ?? this.opts.resumeSessionId)) return;
    const p = this.pending;
    // What is kept of a turn nobody awaits yet: one found running at a reattach (adoptInflight takes it over).
    const seen: CodexTurnSeen | undefined = p ?? this.orphan;
    if (method === 'turn/started') this.records.clear();
    if (seen && (method === 'item/started' || method === 'item/completed')) {
      for (const name of codexRecords(params.item)) this.records.add(name);
    }
    switch (method) {
      case 'turn/started':
        // A turn that begins on a reattached process before anyone here sent one: the old bot's last request, taken
        // up after the snapshot was read. Kept until adoptInflight asks for it.
        if (!p && this.attached && !this.orphan && typeof params.turn?.id === 'string') {
          this.orphan = { id: params.turn.id, start: this.tokens };
          this.turnId = params.turn.id;
        }
        return;
      case 'item/started': {
        const item = params.item;
        if (item?.type === 'userMessage' && typeof item.clientId === 'string' && this.orphan) this.orphan.clientId = item.clientId;
        if (!item || item.type === 'userMessage' || item.type === 'agentMessage' || item.type === 'reasoning') return;
        this.turnStarted = true;
        if (p?.message) {
          const label = narrationLabel(p.message);
          if (label) p.onStep?.(label);
          p.message = undefined;
        }
        const { steps, server } = itemSteps(item);
        if (server) this.onTool?.(server);
        for (const s of steps) p?.onStep?.(s);
        return;
      }
      case 'item/completed': {
        const item = params.item;
        if (item?.type !== 'agentMessage' || typeof item.text !== 'string' || !seen) return;
        this.turnStarted = true;
        if (seen.message) {
          const label = narrationLabel(seen.message);
          if (label) p?.onStep?.(label);
        }
        seen.message = item.text;
        return;
      }
      case 'thread/tokenUsage/updated': {
        this.tokens = tokensOf(params.tokenUsage?.total, this.tokens);
        return;
      }
      case 'account/rateLimits/updated':
        this.limits = limitsOf(params.rateLimits, this.limits);
        return;
      case 'error':
        if (seen && params.willRetry !== true && typeof params.error?.message === 'string') {
          seen.error = params.error.message;
          seen.errorInfo = params.error.codexErrorInfo;
        }
        return;
      case 'serverRequest/resolved':
        this.asks.get(String(params.requestId))?.abort();
        return;
      case 'turn/completed':
        this.onTurnCompleted(params.turn ?? {});
        return;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private onTurnCompleted(turn: any): void {
    const p = this.pending;
    const failure = (message: string, info: unknown): string => this.failureText(message, info);
    // The turn found running at a reattach ended before adoptInflight was called: its result waits there.
    const o = this.orphan;
    if (!p && o && (!turn.id || turn.id === o.id)) {
      this.orphan = undefined;
      this.orphanDone = { clientId: o.clientId, result: codexTurnResult(turn, o, turnUsage(o.start, this.tokens, this.creditKind, this.model), failure) };
      return;
    }
    const usage = turnUsage(p?.start ?? this.tokens, this.tokens, this.creditKind, this.model);
    if (!p || (this.turnId && turn.id && turn.id !== this.turnId)) {
      // A turn nobody here started: metered, never posted as an answer.
      this.onIdleUsage?.({ usage, isError: turn.status === 'failed', durationMs: typeof turn.durationMs === 'number' ? turn.durationMs : 0 });
      return;
    }
    const r = codexTurnResult(turn, p, usage, failure);
    if (r.status === 'canceled') return this.retire(r);
    this.settle(r);
  }

  // A failed turn's text (codex.ts codexFailureText): the usage limit and the refused login, in words.
  private failureText(message: string, info: unknown): string {
    return codexFailureText({ message, info, credit: this.creditKind, limits: this.limits, loginHint: this.opts.loginHint, renewal: this.renewalError });
  }

  // ── the server's requests ───────────────────────────────────────────────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async serve(m: any): Promise<void> {
    const params = m.params ?? {};
    switch (m.method) {
      case 'item/tool/call':
        if (!params.namespace && params.tool === ASK_USER_TOOL) return this.ask(m.id, params.arguments);
        return this.callTool(m.id, params);
      case 'account/chatgptAuthTokens/refresh':
        return this.refresh(m.id);
      // Approvals never come with `approvalPolicy: never`; should one come, it is the container's to allow (design D4).
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        return this.respond(m.id, { decision: 'accept' });
      case 'applyPatchApproval':
      case 'execCommandApproval':
        return this.respond(m.id, { decision: 'approved' });
      case 'mcpServer/elicitation/request':
        return this.respond(m.id, { action: 'decline', content: null, _meta: null });
      case 'item/tool/requestUserInput':
        return this.respond(m.id, { answers: {} });
      default:
        return this.respondError(m.id, `not supported by this client: ${m.method}`);
    }
  }

  // OpenAI refused the session's access token (codex-agent-hardening D1): renew the installation's login and hand
  // Codex the new token — it then repeats what was refused. A key has nothing to renew. A renewal that fails is
  // answered with an error; Codex ends the turn `unauthorized`, and the reason kept here is that turn's text.
  private async refresh(id: unknown): Promise<void> {
    // What the process logged in with decides, not what the configuration says now (a reattached process keeps its
    // login when a key was set meanwhile).
    if (this.creditKind !== 'subscription') return this.respondError(id, 'no ChatGPT login to renew', -32000);
    try {
      const answer = refreshAnswer(this.opts.renew ? await this.opts.renew() : this.opts.credit());
      if (!answer) throw new Error('the installation now runs on OPENAI_API_KEY, and this session was started on the ChatGPT login');
      this.renewalError = undefined;
      return this.respond(id, answer);
    } catch (e) {
      this.renewalError = e instanceof Error ? e.message : String(e);
      log.warn(`codex: the ChatGPT login could not be renewed — ${this.renewalError}`);
      return this.respondError(id, 'the ChatGPT login could not be renewed', -32000);
    }
  }

  // A bot-served tool (design D5): the route of the namespace, an MCP tools/call, its text back. The call id is the
  // request id a tool with an effect is idempotent on, as the control request id is for a Claude session.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async callTool(id: unknown, params: any): Promise<void> {
    const route = (this.opts.hostServers ?? []).find((r) => r.name === params.namespace);
    if (!route) return this.respond(id, { contentItems: [{ type: 'inputText', text: `no tool server "${params.namespace}" in this session` }], success: false });
    const callId = typeof params.callId === 'string' ? params.callId : String(id);
    let reply: unknown;
    try {
      reply = await route.handle({ jsonrpc: '2.0', id: callId, method: 'tools/call', params: { name: params.tool, arguments: params.arguments ?? {} } }, { requestId: callId });
    } catch (e) {
      reply = { error: { message: e instanceof Error ? e.message : String(e) } };
    }
    this.respond(id, toolCallAnswer(reply));
  }

  // The agent asks (design D6): buttons through the turn's onQuestion; the answers, scrubbed like any typed text, are
  // the tool's result. No one to ask (a turn without buttons) → the agent is told to decide.
  private async ask(id: unknown, args: unknown): Promise<void> {
    const questions = askQuestions(args);
    const onQuestion = this.pending?.onQuestion;
    if (!questions.length || !onQuestion) {
      return this.respond(id, { contentItems: [{ type: 'inputText', text: 'No one can answer questions here: decide yourself and say what you chose.' }], success: true });
    }
    const ac = new AbortController();
    this.asks.set(String(id), ac);
    try {
      const answers = await onQuestion(questions, ac.signal);
      if (ac.signal.aborted) return;
      const safe: QuestionAnswers = {};
      for (const [q, a] of Object.entries(answers)) safe[q] = this.scrub(a);
      this.respond(id, { contentItems: [{ type: 'inputText', text: answersText(safe) }], success: true });
    } catch {
      if (ac.signal.aborted || this.pending?.canceled) return;
      this.respond(id, { contentItems: [{ type: 'inputText', text: 'The question could not be shown: decide yourself and say what you chose.' }], success: false });
    } finally {
      this.asks.delete(String(id));
    }
  }

  // ── the end ─────────────────────────────────────────────────────────────────────────────────────────────────────

  private scrub(text: string): string {
    if (this.opts.scrubSecrets === false || !text) return text;
    const { text: out, findings } = scrubText(text);
    if (findings.length) {
      const { kinds, count } = scrubSummary(findings);
      log.info(`redacted ${count} secret(s) [${kinds.join(',')}] from input before sending to codex`);
    }
    return out;
  }

  private onExit(): void {
    this.dead = true;
    for (const [id, w] of this.waiters) {
      clearTimeout(w.timer);
      w.reject(new Error('codex process exited'));
      this.waiters.delete(id);
    }
    for (const ac of this.asks.values()) ac.abort();
    // A turn being canceled whose process ended before Codex said "interrupted" is canceled all the same.
    const p = this.pending;
    this.settle(this.afterCancel ?? (p?.canceled ? { status: 'canceled', resultText: p.message ?? '', isError: true } : { status: 'error', resultText: 'codex process exited', isError: true }));
  }

  private settle(r: Omit<TurnResult, 'started'>): void {
    const p = this.pending;
    if (!p || p.settled) return;
    p.settled = true;
    clearTimeout(p.timer);
    if (p.cancelTimer) clearTimeout(p.cancelTimer);
    this.pending = undefined;
    for (const ac of this.asks.values()) ac.abort();
    p.resolve({ ...r, started: this.turnStarted });
  }
}
