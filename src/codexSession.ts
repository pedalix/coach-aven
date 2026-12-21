// A persistent `codex app-server` driven over its sandbox session's stdin/stdout (OpenSpec codex-agent): the Codex
// half of AgentSession (agent.ts), beside ClaudeSession. Spawn once per conversation; log in, start or resume the
// conversation's thread, then one `turn/start` per message; `turn/completed` ends a turn and the process stays for
// the next. The bot's tools are the thread's dynamic tools, answered here (`item/tool/call`); the agent's questions
// come as calls of our `ask_user` (design D5, D6). Cancel is `turn/interrupt` — never a kill.
//
// The wire: JSON-RPC 2.0 without the `jsonrpc` field, one message per line (codex.ts). Our requests carry our ids;
// the server's requests carry its own (they never collide with ours: different directions).
import type { AgentSession } from './agent.js';
import { STREAM_HARD_MAX_MS, STREAM_MAX_MS, type InjectOutcome, type OnQuestion, type QuestionAnswers, type SessionIdleState, type TurnResult, type TurnUsage } from './claudeSession.js';
import {
  ASK_USER_SPEC,
  ASK_USER_TOOL,
  answersText,
  askQuestions,
  codexCommand,
  codexMcpServers,
  dynamicToolSpecs,
  itemSteps,
  loginParams,
  refreshAnswer,
  tokensOf,
  toolCallAnswer,
  turnUsage,
  ZERO_TOKENS,
  type CodexCredit,
  type CodexTokens,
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
const RPC_TIMEOUT_MS = 120_000; // a request of the open (initialize, login, thread) the server never answers

/** The sandbox session key of every Codex process: a Claude reattach never adopts one (tasks.ts). */
export const CODEX_SESSION_PREFIX = 'codex-sess-';

export interface CodexSessionOpts {
  cwd: string;
  // The conversation's thread id from an earlier process: resumed, else a fresh thread (resumeDropped()).
  resumeSessionId?: string;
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
}

interface Waiter {
  resolve: (result: unknown) => void;
  reject: (e: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class CodexSession implements AgentSession {
  private readonly sessionKey = `${CODEX_SESSION_PREFIX}${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  private cmdId?: string;
  private buf = '';
  private dead = false;
  private threadId?: string;
  private turnId?: string;
  private dropped = false;
  private pending?: Pending;
  private turnStarted = false;
  private nextId = 0;
  private readonly waiters = new Map<number, Waiter>();
  private tokens: CodexTokens = ZERO_TOKENS;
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
  ) {}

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
  // What part one leaves out (proposal → Out of scope): no ledger, no background work, no memory use log.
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
    return [];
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
  // A turn that ran while the bot restarted ended with the old process (tasks.ts deletes it, design D8).
  async adoptInflight(): Promise<TurnResult> {
    return { status: 'error', resultText: 'a Codex turn is not recovered after a restart of the bot', isError: true, started: false };
  }

  // ── open ────────────────────────────────────────────────────────────────────────────────────────────────────────

  async open(): Promise<void> {
    const credit = this.opts.credit(); // before any process: no credit → no process
    this.creditKind = credit.kind;
    await this.sandbox.createSession(this.sessionKey);
    const started = await this.sandbox.startSessionCommand(this.sessionKey, codexCommand(this.opts.cwd, { identity: this.opts.identity, avenSession: this.opts.avenSession }));
    this.cmdId = started.cmdId;
    void this.sandbox
      .streamSessionCommandLogs(this.sessionKey, this.cmdId, (c) => this.onChunk(c))
      .then(() => this.onExit())
      .catch(() => this.onExit());
    try {
      await this.request('initialize', { clientInfo: { name: 'coach-aven', title: 'CoachAven', version: '1' }, capabilities: { experimentalApi: true, requestAttestation: false } });
      this.notify('initialized');
      await this.request('account/login/start', loginParams(credit));
      const thread = {
        cwd: this.opts.cwd,
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        model: this.opts.model,
        ...(this.opts.systemPrompt ? { developerInstructions: this.opts.systemPrompt } : {}),
        config: { mcp_servers: codexMcpServers(this.opts.mcp, this.opts.avenSession) },
      };
      let r: unknown;
      if (this.opts.resumeSessionId) {
        try {
          r = await this.request('thread/resume', { threadId: this.opts.resumeSessionId, ...thread });
        } catch (e) {
          log.warn(`codex: thread ${this.opts.resumeSessionId} could not be resumed (${e instanceof Error ? e.message : String(e)}) — a fresh thread`);
          this.dropped = true;
        }
      }
      if (!r) {
        const { specs, failed } = await dynamicToolSpecs(this.opts.hostServers ?? []);
        if (failed.length) log.warn(`codex: no tools listed by ${failed.join(', ')} — left out of the thread`);
        r = await this.request('thread/start', { ...thread, dynamicTools: [...specs, ASK_USER_SPEC] });
      }
      const id = (r as { thread?: { id?: unknown } })?.thread?.id;
      if (typeof id !== 'string' || !id) throw new Error('codex: the thread has no id');
      this.threadId = id;
    } catch (e) {
      await this.close();
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  // ── turns ───────────────────────────────────────────────────────────────────────────────────────────────────────

  async send(text: string, onStep?: (s: string) => void, signal?: AbortSignal, onQuestion?: OnQuestion, onLongRunning?: () => void): Promise<TurnResult> {
    if (this.dead || !this.threadId) return { status: 'error', resultText: 'session not open', isError: true, started: false };
    if (this.pending) return { status: 'busy', resultText: 'session busy', isError: true, started: false };
    this.turnStarted = false;
    this.turnId = undefined;
    return await new Promise<TurnResult>((resolve) => {
      const p: Pending = { resolve, onStep, onQuestion, onLongRunning, settled: false, canceled: false, start: this.tokens };
      this.pending = p;
      this.armDeadlines(p);
      this.onCancel(p, signal);
      const input = [{ type: 'text', text: this.scrub(text), text_elements: [] }];
      this.request('turn/start', { threadId: this.threadId, input, ...(this.opts.effort ? { effort: this.opts.effort } : {}) })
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
      p.cancelTimer = setTimeout(() => {
        this.dead = true;
        this.settle({ status: 'canceled', resultText: '', isError: true });
      }, CANCEL_GRACE_MS);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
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
    switch (method) {
      case 'item/started': {
        const item = params.item;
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
        if (item?.type !== 'agentMessage' || typeof item.text !== 'string' || !p) return;
        this.turnStarted = true;
        if (p.message) {
          const label = narrationLabel(p.message);
          if (label) p.onStep?.(label);
        }
        p.message = item.text;
        return;
      }
      case 'thread/tokenUsage/updated': {
        const t = tokensOf(params.tokenUsage?.total);
        if (t) this.tokens = t;
        return;
      }
      case 'error':
        if (p && params.willRetry !== true && typeof params.error?.message === 'string') p.error = params.error.message;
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
    const usage = turnUsage(p?.start ?? this.tokens, this.tokens, this.creditKind);
    if (!p || (this.turnId && turn.id && turn.id !== this.turnId)) {
      // A turn nobody here started: metered, never posted as an answer.
      this.onIdleUsage?.({ usage, isError: turn.status === 'failed', durationMs: typeof turn.durationMs === 'number' ? turn.durationMs : 0 });
      return;
    }
    const lastItem = Array.isArray(turn.items) ? [...turn.items].reverse().find((i: { type?: string }) => i?.type === 'agentMessage') : undefined;
    const text = p.message ?? (typeof lastItem?.text === 'string' ? lastItem.text : '');
    if (turn.status === 'interrupted' || p.canceled) return this.settle({ status: 'canceled', resultText: text, isError: true, usage });
    if (turn.status === 'failed') {
      const why = (typeof turn.error?.message === 'string' && turn.error.message) || p.error || 'codex turn failed';
      return this.settle({ status: 'error', resultText: why, isError: true, usage });
    }
    this.settle({ status: 'ok', resultText: text, isError: false, usage });
  }

  // ── the server's requests ───────────────────────────────────────────────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async serve(m: any): Promise<void> {
    const params = m.params ?? {};
    switch (m.method) {
      case 'item/tool/call':
        if (!params.namespace && params.tool === ASK_USER_TOOL) return this.ask(m.id, params.arguments);
        return this.callTool(m.id, params);
      case 'account/chatgptAuthTokens/refresh': {
        let answer: Record<string, unknown> | undefined;
        try {
          answer = refreshAnswer(this.opts.credit());
        } catch (e) {
          log.warn(`codex: the login could not be re-read for a refresh — ${e instanceof Error ? e.message : String(e)}`);
        }
        return answer ? this.respond(m.id, answer) : this.respondError(m.id, 'no ChatGPT login to refresh', -32000);
      }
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
    this.settle({ status: 'error', resultText: 'codex process exited', isError: true });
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
