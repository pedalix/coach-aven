// The turn engine: everything between "a question arrived" and "the answer message is
// final". Owns the live-session cache, the per-key turn queues + cancellation, the
// agent-question (AskUserQuestion) registry, and post-restart turn recovery. Slack
// surfaces (events.ts, commands.ts, pollers.ts) call in; rendering comes from blocks.ts.

import { randomUUID } from 'node:crypto';
import { avenSessionValue } from './gwtoken.js';
import type { ChatDriver, ConvTarget, DriverFor, MsgRef } from './chat/driver.js';
import type { ChatDriverName } from './chat/drivers.js';
import { driverForKey } from './chat/surfaces.js';
import type { MessageView } from './chat/views.js';
import type { Config } from './config.js';
import type { Store } from './state.js';
import { resolveBySlug, type ProjectConfig, type RegistryRef } from './projects.js';
import { openChat, type ChatSession } from './tasks.js';
import { createDriver } from './driver.js';
import { fmtElapsed, prUrls } from './format.js';
import { skippedNotice, type AttachmentRef } from './attachments.js';
import { outboxFailedNotice, outboxPreamble, outboxSkippedNotice } from './outbox.js';
import { hostTurnRefusal, isHostProject } from './hostproject.js';
import { brainAfterTurn } from './brain/store.js';
import { STREAM_HARD_MAX_MS, STREAM_MAX_MS, type AskQuestion, type QuestionAnswers, type OnQuestion } from './claudeSession.js';
import { monoNow, STALE_HOLD_MARGIN_MS, stopCutWork, type SandboxUse } from './idlestop.js';
import { MAX_SLACK_TEXT, errText, alertOps } from './chat/slack/blocks.js';
import { QueueJournal } from './queuejournal.js';
import { isNodeChatKey, isThreadKey, threadRoot, slugOfBase, splitTeam } from './teamkeys.js';
import { APPROVAL_MS, APPROVE, NOT_REACHABLE, approvalQuestion, checkedRoute, type CallVerdict, type HostCaller, type HostServerRoute, type JsonRpc } from './hosttools.js';
import { noRule, noRuleSaid, type Authority, type SessionCall } from './authority.js';
import { beforeAsking, formatThing, type Ask } from './rules.js';
import { UsageLog, aggregateUsage, originUser, usageSummaryText, type TurnUsage } from './metering.js';
import { RateLimitTracker, type RateLimitInfo } from './ratelimit.js';
import { FeedbackLog, joinUsage, feedbackSummaryText, tallyFor, type FeedbackRecord, type Tally } from './feedback.js';
import { log } from './log.js';
import { captureError, Sentry } from './sentry.js';
import { emit } from './messaging/events.js';
import type { ActivityBus } from './activity.js';

// Pending AskUserQuestion prompts: the agent asked, we posted option buttons, and
// we're waiting for clicks. Keyed by a questionId carried on each button. `picks` maps
// a question index → the set of selected option indices (single-select = a set of 1).
export interface PendingQuestion {
  questions: AskQuestion[];
  picks: Map<number, Set<number>>;
  multi: boolean; // any question is multiSelect → needs an explicit Submit
  resolve: (a: QuestionAnswers) => void;
  channel: string;
  ts: string;
  done: boolean;
  // A risky call's approval (OpenSpec session-authority D7), not the agent's question: answered only through
  // `answerApproval`, by somebody who may approve for the session; `by` is who did.
  approval?: { may: (person: string) => boolean; update: (view: MessageView) => Promise<unknown>; by?: string };
  // A host project's question (OpenSpec host-driver): an answer steers the turn on the machine, so only a person who
  // may drive the project answers it — the turn gate's rule for the clicker. Absent: whoever the chat's gate clears.
  mayAnswer?: (user: string | undefined) => boolean;
}

// The slice of the question machinery the button handlers (events.ts) need: look up a
// pending question, distinguish "answered already" from "expired", and finalize.
export interface QuestionRegistry {
  get(qid: string): PendingQuestion | undefined;
  isCompleted(qid: string): boolean;
  answeredAll(entry: PendingQuestion): boolean;
  finalize(entry: PendingQuestion, qid: string): void;
  // A click on a risky call's approval (session-authority D7), by `person` as the rules name a chat person, on the
  // option `pick` (0 Approve, 1 Refuse): asked as `approve` on the session instead of the drive gate. Undefined when
  // `qid` is no pending approval (the agent's own questions go on as before); a refusal's `why` is for the clicker
  // alone, and the call keeps waiting.
  answerApproval?(qid: string, person: string, pick: number): { ok: true } | { ok: false; why: string } | undefined;
}


export interface TurnEngine {
  // Enqueue a live-status turn (the normal path for mentions, DMs, buttons, pollers).
  liveTurn(
    chat: ChatDriver,
    channel: string,
    msgTs: string | undefined,
    threadTs: string | undefined,
    key: string,
    project: ProjectConfig,
    question: string,
    attachments?: { refs: AttachmentRef[]; bearer: string },
    opts?: TurnOpts,
  ): Promise<void>;
  // Run one turn with no live UI (the /aven ephemeral fallback and the nightly tidy).
  // `after` runs once the answer is in, while the sandbox is still held up (the nightly tidy mirrors there).
  runAsk(key: string, project: ProjectConfig, question: string, after?: (chat: ChatSession) => Promise<void>): Promise<string>;
  // `o.outbox`: the surface delivers files and OUTBOUND_FILES is on — a session opened with it explains the outbox in
  // its base prompt (a session already open keeps the prompt it has).
  sessionFor(key: string, project: ProjectConfig, slackUrl?: string, o?: { outbox?: boolean }): Promise<ChatSession>;
  persist(key: string, slug: string, chat: ChatSession): void;
  cancel(turnId: string): void; // "✖ Cancel" button → abort that turn
  hasKey(key: string): boolean; // a turn queued/running under this conversation key?
  hasLive(key: string): boolean; // an in-memory session exists for this key?
  activeKeys(): string[]; // conversation keys with a turn in flight (for /aven status)
  busyProjects(): string[]; // projects with a turn really running now, a queued one not (the page *Map*'s snapshot)
  runningCount(): number; // turns in flight right now (for /aven status)
  // Latest subscription-quota observation from any session (ratelimit.ts; for /aven status).
  claudeQuota(): RateLimitInfo | undefined;
  // Whether this installation tracks a subscription quota at all: false on an API key (api-key-credit D5) —
  // /aven status then shows no quota line. Absent → tracked (engines built before the credit existed).
  quotaTracked?(): boolean;
  projectBusy(slug: string): boolean;
  // Bounded Web Chat peers share the global and background gates with ordinary sessions.
  background?<T>(slug: string, signal: AbortSignal, work: () => Promise<T>): Promise<T>;
  slugForKey(key: string): string | undefined;
  // "🔄 Restart session" → kill this thread's Claude conversation (live or persisted) and
  // clear its session fields, so the next liveTurn/runAsk on this key starts fresh.
  restartSession(key: string, project: ProjectConfig): Promise<void>;
  // Why `asker` may not drive `project` on the conversation `key` — a host project's gate (OpenSpec host-driver); undefined
  // when they may, and always for any other project. The memory reads ask it with the reader's `cmd:` key.
  hostRefusal(key: string, project: ProjectConfig, asker: string | undefined): string | undefined;
  // ── agent messaging (agent-messaging D10, D11): what the deliverer sees of a conversation ──
  // The turn running on a key: when it started, whether it is automatic (TurnOpts.automatic), and
  // how many task messages were folded into it; who spoke it, when somebody did (turnSpeaker).
  turnOn(key: string): { turnId: string; startedAt: number; automatic: boolean; injected: number; speaker?: string } | undefined;
  noteInjection(key: string): void;
  liveSession(key: string): ChatSession | undefined;
  // A `runAsk` turn (a one-off /aven answer, a tidy) runs on the key: it has no place for answers.
  isAsk(key: string): boolean;
  // Cancel every turn queued or running on a key (a canceled task's shadow turn).
  cancelKey(key: string): void;
  // Close a key's session for good (an ended task's shadow conversation): the process is killed,
  // the records stay. And retire one that will not take a message any more: killed, resumed next time.
  closeSession(key: string): Promise<void>;
  retireSession(key: string, slug: string): Promise<void>;
  // Startup recovery, in order: reattach + finalize turns that were RUNNING at the last
  // stop (returns per-key promises so queued replays can wait their turn), then replay the
  // journaled turns that were still QUEUED (their user messages would otherwise be lost).
  resumeInflightTurns(driverFor: DriverFor): Map<string, Promise<void>>;
  resumeQueuedTurns(driverFor: DriverFor, recovering: Map<string, Promise<void>>): void;
  // ── the idle stop (OpenSpec sandbox-idle-stop, design D4/D7) ──
  // What the sweep reads before it stops a project's sandbox: held (a turn being accepted, queued,
  // running or recovered, a one-off ask), lingering work of its live sessions, a pending wakeup, and
  // the conversations a stop now would cut short.
  sandboxUse(slug: string): SandboxUse;
  // The sweep stopped the project's sandbox (called under the sandbox's lock): end its live sessions'
  // processes in memory and forget their reattach coordinates; each conversation resumes next time.
  // `cut` is SandboxUse.cut as the stop's re-check read it, before the container died: those hear why.
  sandboxStopped(slug: string, idleMinutes: number, cut: readonly string[]): void;
  questions: QuestionRegistry;
  // A turn's tool-call trail (for the "🧭 Show steps" button) — live from the moment the
  // turn is queued, kept after it settles; undefined once evicted or after a restart.
  trail(turnId: string): TurnTrail | undefined;
  // Token/cost/turn summary over the last N days (mrkdwn, for `/aven usage`), with the
  // answer-feedback cut appended — cost is only half the picture (feedback.ts).
  usageReport(days: number): string;
  // One rating click → one appended record, and back comes the turn's fresh vote count for
  // the button labels. Called by the button/modal handlers in events.ts; the write is
  // best-effort by construction, exactly like usage metering.
  recordFeedback(rec: FeedbackRecord): Tally;
}

export type TurnOutcome = 'ok' | 'error' | 'canceled';

export interface TurnOpts {
  // A queued remote turn must still have its holder-side grant when its slot opens.
  personalAccess?: () => boolean;
  // The person whose message started the turn (the platform's user id) — company-brain's answer log names who
  // asked. It is also the turn's speaker (turnSpeaker, OpenSpec session-authority D5): kept with the turn while it
  // waits in the queue and while it runs, and given back to a turn replayed after a restart.
  asker?: string;
  // Called with the final answer after it is delivered (routine runs rewrite their top-level
  // parent to the answer's headline — routinerun.ts), and with what the turn used: it is metered
  // only once it settles, after this call, so a caller that reports a cost reads it here (a shadow
  // turn's task, agent-messaging D17). Errors are swallowed.
  onAnswer?: (text: string, usage?: TurnUsage) => Promise<void>;
  // Called exactly once when the turn settles — after onAnswer on success, with the error's
  // message on failure, bare on cancel. doTurn never rejects on a turn error (it renders errText
  // in the thread), so without this a caller cannot tell a failed run from a delivered one; the
  // routine delivery guard records the outcome and rewrites a failed run's parent (routinerun.ts).
  // Errors are swallowed.
  onSettle?: (outcome: TurnOutcome, reason?: string) => Promise<void>;
  // The scheduled routine this turn runs for (pollers.ts), stamped on its usage record so usage
  // and answer feedback can be cut per routine. Absent for every other turn.
  routine?: { id: string; label: string };
  // A shadow turn's provenance (agent messaging D10): the asking agent and the task id — journaled
  // with the queued turn and stamped on its usage record.
  origin?: TurnOrigin;
  // A turn that runs without a person and acts on its own — a poller's review or investigation,
  // autofix: a task message never folds into it, it waits for the turn to end (agent-messaging D11).
  automatic?: true;
  // Where an unsolicited result of this turn's session goes instead of a 🔔 Background update:
  // a shadow conversation hands it to its completion rule (agent-messaging D10).
  onIdleResult?: (text: string) => void;
  // The turn is journaled (a restart replays it): a delivery may be acked now (agent-messaging D11).
  onAccepted?: () => void;
  // The turn starts running (its slot granted): a shadow conversation sends `working` (D10).
  onStart?: () => void;
  // Answers the agent's AskUserQuestion instead of the chat's buttons: nobody can click in a shadow
  // conversation, so it goes to the asker as request_input and is answered at once (D10).
  onQuestion?: OnQuestion;
}
export type TurnOrigin = { slug: string; taskId: string };

/** A shadow conversation's key (agent-messaging D10): `[<tenant>:]a2a:<origin>:<taskId>:<slug>`. */
// A conversation only its one person sees: a direct message, a command's own conversation.
export const isPrivateKey = (key: string): boolean => /^(dm|cmd):/.test(splitTeam(key).base);
export const isShadowKey = (key: string): boolean => splitTeam(key).base.startsWith('a2a:');

/**
 * The tool error a refused call reads (shared-tools D10): the reason's kind first — `not plugged in` (a reload took
 * the tool out of the project), `not approved` (a risky call nobody who may approve approved), else `not allowed` —
 * then the authority's reason.
 */
export function refusalText(why: string): string {
  if (/ is not plugged into /.test(why)) return `not plugged in: ${why}`;
  if (/ is risky, and /.test(why)) return `not approved: ${why}`;
  return `not allowed: ${why}`;
}

// ── a session's owner and a turn's speaker (OpenSpec session-authority D5) ──────────────────────────────────────────
// A person opens a thread, a direct message, `/aven <question>`'s own conversation or, with 🔧 Fix it, a PR's
// `autofix:` conversation (only that button makes one: the autofix poller posts the button, it runs no turn); every
// other key — a routine's `cron:`, another agent's `a2a:`, a poller's `review:`/`youtrack:` — is nobody's, and so is
// a thread a routine or a poller opened: their turns carry no asker. Bucket 2: kept, and read by nothing until the
// rules are on.
const PERSONAL = /^(thread|dm|cmd|autofix):/;

/**
 * Who speaks a turn: its asker (the platform's user id); on `/aven <question>`'s conversation `cmd:<user>:<slug>`
 * without one (that command names none, and its fallback runs without options) the user its key names. None on a key
 * nobody owns, whoever is named.
 */
export function turnSpeaker(key: string, asker: string | undefined): string | undefined {
  const { base } = splitTeam(key);
  if (!PERSONAL.test(base)) return undefined;
  return asker ?? (base.startsWith('cmd:') ? base.slice('cmd:'.length, base.lastIndexOf(':')) || undefined : undefined);
}

/** A user of a conversation as the rules name a chat person (ruletable.ts personOf): `<surface>:[<tenant>/]<user>`, the surface the key's or the installation's default. */
export function personOfKey(key: string, user: string, defaultSurface: ChatDriverName): string {
  const { surface, tenantId } = splitTeam(key); // the key's tenant is already none at home
  return `${surface ?? defaultSurface}:${tenantId ? `${tenantId}/` : ''}${user}`;
}

// What the "🧭 Show steps" click renders: every step line the turn streamed (growing while
// it runs — the array is shared with doTurn), how long it took (so far), and whether it
// settled (the modal shows "still running" until then).
export interface TurnTrail {
  steps: string[];
  elapsedMs: number;
  done: boolean;
}

// Static expectation-setter on the live status ("usually 1–3 min"), shown only while the
// turn is younger than the promise — a 10-minute turn still captioned "usually 1–3 min"
// reads as broken rather than reassuring.
const ETA_HINT = 'usually 1–3 min';
const ETA_HINT_MS = 3 * 60_000;

// The working message of a running turn — doTurn's, and a turn a restart recovers. It ticks the phase, the elapsed time
// and the last steps (throttled; serialized, so a late tick never lands after the final update) and at the soft
// deadline freezes into the static background card (🧭 Show steps and ✖ Cancel stay live). From then the outcome goes
// to a NEW message in the thread (deliver): an update notifies nobody, and the card promised a message.
function workingMessage(
  chat: ChatDriver,
  status: MsgRef,
  where: ConvTarget,
  turnId: string,
  steps: readonly string[],
  phase: string,
  start: number,
  mark: <T extends ConvTarget | MsgRef>(x: T) => T = (x) => x,
) {
  let lastRendered = '';
  let lastUpdateAt = 0;
  let finished = false;
  let background = false;
  const render = (): string => {
    const elapsed = Date.now() - start;
    const head = `${phase}  ⏱ ${fmtElapsed(elapsed)}${elapsed < ETA_HINT_MS ? `  ·  ${ETA_HINT}` : ''}`;
    const tail = steps.slice(-6).join('\n');
    return tail ? `${head}\n${tail}` : head;
  };
  const flush = async (force = false): Promise<void> => {
    if (finished || background) return; // background froze the message — no more ticking
    const now = Date.now();
    if (!force && now - lastUpdateAt < 1500) return; // throttle chat.update
    const text = render();
    if (text === lastRendered) return;
    lastRendered = text;
    lastUpdateAt = now;
    try {
      await chat.update(mark(status), { kind: 'status', line: text, turnId, notify: text });
    } catch {
      /* rate limit / transient — next tick retries */
    }
  };
  // Every update goes through this chain, and settle() awaits it: the final update is always the one the chat applies last.
  let pending: Promise<void> = Promise.resolve();
  const schedule = (force = false): Promise<void> => {
    pending = pending.then(() => flush(force));
    return pending;
  };
  const heartbeat = setInterval(() => void schedule(), 4000);
  return {
    /** A new phase line, shown at once. */
    phase(p: string): Promise<void> {
      phase = p;
      return schedule(true);
    },
    /** A step was added to `steps`: shown on the next tick. */
    tick(): void {
      void schedule();
    },
    /** Soft deadline reached: the turn runs on to the hard cap, the message stops pretending an answer is seconds away.
     *  `background` is set before the chain is extended, so queued ticks no-op; the card can't race one in flight. */
    goBackground(): void {
      if (background || finished) return;
      background = true;
      clearInterval(heartbeat);
      const card = { kind: 'background', turnId, elapsedMs: Date.now() - start } as const;
      pending = pending.then(() =>
        chat.update(status, card).then(
          () => {},
          () => {}, // transient failure — the card is cosmetic, the turn runs on
        ),
      );
    },
    /** The turn is over: no more ticks, and any tick in flight has landed. */
    async settle(): Promise<void> {
      clearInterval(heartbeat);
      await pending;
      finished = true;
    },
    /** The outcome: in place while the message is live, else as a new thread message and a pointer at it. */
    async deliver(view: MessageView, label: string): Promise<void> {
      if (!background) {
        await chat.update(mark(status), view);
        return;
      }
      await chat.post(mark(where), view);
      await chat.update(status, { kind: 'backgroundDone', label, steps: steps.length, elapsedMs: Date.now() - start }).catch(() => {});
    },
  };
}

// Injection seam for the recorded-call tests (src/chat/slack/turn.record.test.ts): a fake
// session factory instead of a real sandbox, and throwaway journal/usage/feedback/draft
// locations instead of the checkout's. Production passes nothing — every default is today's.
// The bot-served MCP servers a session registers over its control channel (hostrouter.ts);
// absent → none, and every session is byte-identical to one without host tools.
export interface HostRoutes {
  routesFor(caller: HostCaller, project: ProjectConfig): HostServerRoute[];
}

export interface TurnDeps {
  openChat?: typeof openChat;
  hostRoutes?: HostRoutes;
  journal?: QueueJournal;
  usageLog?: UsageLog;
  feedbackLog?: FeedbackLog;
  // Agent messaging's shadow conversations (agent-messaging D10, task 5.7): their chat driver, the
  // options a replayed shadow turn needs (callbacks, origin), and what a recovered one hands its
  // result to. Without it an `a2a:` key is recovered like any other.
  shadow?: {
    driver: ChatDriver;
    opts: (key: string) => TurnOpts | undefined;
    recovered: (key: string, r: { ok: boolean; status: string; text: string }) => Promise<void>;
  };
  // The idle stop's monotonic clock for the holds (idlestop.ts monoNow); tests pass a fake one.
  clock?: () => number;
  // The installation's default chat surface (the run mode; root.ts passes it): the surface a session's owner is
  // named with when its key names none (personOfKey). Absent: no owner is written — never a guessed one.
  surface?: ChatDriverName;
  // The node's authority (authority.ts; built with RULES=1 only): every tools/call a session makes on a server the
  // bot serves is put to it first, with the turn's speaker, and a risky one waits for an approval in the turn's
  // conversation (OpenSpec session-authority D6, D7). Absent: the routes go to the session as the router gives them.
  authority?: Authority;
  // Who is one of the node's operators NAMED as such on a surface (a surface's own list, `/aven operators`) — never
  // "everyone, because nobody is named". Only they drive a host project (OpenSpec host-driver, hostproject.ts); absent:
  // nobody does, and every turn of a host project is refused.
  namedOperator?: (surface: ChatDriverName | undefined, user: string) => boolean;
  // The node's activity (activity.ts, OpenSpec topology-map D5): a turn's real start and end, and each call of one of
  // the project's own MCP entries. Names only; absent: nothing is published.
  activity?: ActivityBus;
}

export function createTurnEngine(cfg: Config, store: Store, reg: RegistryRef, deps: TurnDeps = {}): TurnEngine {
  const openSession = deps.openChat ?? openChat;
  // Live in-memory sessions keyed by conversation, to avoid re-preparing the sandbox
  // every turn. On a cache miss (e.g. after a restart) we rebuild, resuming the
  // persisted Claude conversation id. LRU-capped: entries otherwise accumulate one per
  // thread ever touched, forever. Evicting is safe — the persisted sessionKey/cmdId lets
  // sessionFor reattach to a still-running claude, and a dead one rebuilds via --resume;
  // an evicted conversation's process is left to the sandbox's idle stop. Each entry keeps
  // its project, so the idle stop places a live session without its chat record (which
  // retention may have pruned) — sandboxUse/sandboxStopped.
  const live = new Map<string, { chat: ChatSession; slug: string }>();
  const MAX_LIVE = 100;
  function touchLive(key: string, chat: ChatSession, slug: string): void {
    live.delete(key); // re-insert → newest in the Map's insertion order (poor-man's LRU)
    live.set(key, { chat, slug });
    for (const k of live.keys()) {
      if (live.size <= MAX_LIVE) break;
      if (queues.has(k) || asking.has(k)) continue; // never evict under an active turn
      live.delete(k);
    }
  }

  // Per-thread serialization: turns for the same key run one at a time (a chain of
  // promises). Cancellation: each turn has an AbortController keyed by a turnId carried
  // on its "✖ Cancel" button — cancel the running one and the next queued turn starts.
  const queues = new Map<string, Promise<void>>();
  const running = new Map<string, AbortController>();
  // turnIds accepted (status message posted) but not yet claimed by doTurn — still behind
  // an earlier turn in this key's queue, or about to wait for a global slot. A cancel
  // during this window is handled by liveTurn's own abort listener (settles immediately)
  // instead of doTurn's normal checks, which wouldn't run until whatever's ahead of it
  // finishes — on a stuck turn, up to the full 15-minute STREAM_MAX_MS. doTurn deletes its
  // own turnId the moment it starts, handing ownership of any future cancel back to itself.
  const queued = new Set<string>();
  // Keys with a `runAsk` turn in flight (the /aven Q&A path and the nightly tidy). These bypass the
  // `queues` chain, so projectBusy() must consult this too — otherwise a tidy wouldn't see a
  // live Q&A turn (or another tidy) writing the same project's memory.
  const asking = new Set<string>();
  const askRunning = new Set<string>(); // of `asking`, the keys whose turn holds its slot (busyProjects)
  // The idle stop's holds (OpenSpec sandbox-idle-stop, design D4): every turn this engine accepted
  // and has not settled, every one-off ask, every restart recovery — with its project, so the first
  // turn of a new thread counts while it still waits for a slot (it has no chat record yet), and a
  // message still being acknowledged counts before its turn is queued. `since` restarts when the
  // work starts (the turn left its key's queue, the ask got its slot): a hold older than the turn
  // hard cap plus a margin is a hang before the watchdog was armed, and stops holding.
  // Their age is measured on the idle stop's monotonic clock, like the watchdog's timers: a host
  // suspend during a turn must not make its hold look stuck when the watchdog has not fired either.
  const clock = deps.clock ?? monoNow;
  const holds = new Map<number, { key: string; slug: string; since: number }>();
  let holdSeq = 0;
  function hold(key: string, slug: string): { restart(): void; release(): void } {
    const id = ++holdSeq;
    holds.set(id, { key, slug, since: clock() });
    return {
      restart: () => {
        const h = holds.get(id);
        if (h) h.since = clock();
      },
      release: () => void holds.delete(id),
    };
  }
  // The longest a turn's work runs: the watchdog kills at the hard cap, or at the soft deadline
  // when the hard cap is set below it (claudeSession.ts armDeadlines).
  const TURN_CAP_MS = Math.max(STREAM_MAX_MS, STREAM_HARD_MAX_MS);
  // Agent messaging (D11): the turn running on each key, and every turn accepted per key. With its speaker, when it
  // has one (session-authority D5), and the routine it runs for (its calls are the routine's session's).
  const current = new Map<string, { turnId: string; startedAt: number; automatic: boolean; injected: number; speaker?: string; routine?: string }>();
  // The last turn each conversation ran, for what its session does after that turn settled (session-authority D5): a
  // call the CLI makes on its own continues the turn, its speaker and its routine with it. In memory, so after a
  // restart such a call has neither (in a session somebody owns it is refused); bounded as the trails.
  const lastTurn = new Map<string, { speaker?: string; routine?: string }>();
  const MAX_LAST_TURNS = 500;
  // A session's owner, named on the write that creates its record (the store keeps the first: Store.patchChat).
  const ownerOf = (key: string, speaker: string | undefined): string | undefined =>
    speaker && deps.surface ? personOfKey(key, speaker, deps.surface) : undefined;

  // A host project's turn gate (OpenSpec host-driver): why this turn may not run there, or undefined. Asked before a
  // turn is accepted, so a refused one opens no session on the machine. Any other project: always undefined.
  function hostRefusal(key: string, project: ProjectConfig, asker: string | undefined, o: Pick<TurnOpts, 'routine' | 'origin' | 'automatic'> = {}): string | undefined {
    if (!isHostProject(project)) return undefined;
    const { surface, tenantId } = splitTeam(key);
    const routine = o.routine ? store.getRoutine(o.routine.id) : undefined;
    const fromSurface = (s: string | undefined): ChatDriverName | undefined => (s && s !== deps.surface ? (s as ChatDriverName) : undefined);
    return hostTurnRefusal(
      {
        key,
        ...(surface ? { surface } : {}),
        ...(tenantId ? { tenant: tenantId } : {}),
        ...(turnSpeaker(key, asker) !== undefined ? { speaker: turnSpeaker(key, asker) } : {}),
        ...(routine ? { routineCreator: { ...(fromSurface(routine.surface) ? { surface: fromSurface(routine.surface) } : {}), ...(routine.teamId ? { tenant: routine.teamId } : {}), user: routine.createdBy } } : {}),
        ...(o.origin || (o.automatic && !o.routine) ? { fromElsewhere: true } : {}),
      },
      (sf, user) => deps.namedOperator?.(sf, user) === true,
    );
  }
  const turnsByKey = new Map<string, Set<string>>();

  // Global concurrency cap on agent turns (multi-tenancy slice 4, "capacity"): pollers ×
  // channels × clients can otherwise stampede the sandbox fleet and the provider API.
  // Per-key queues serialize WITHIN a conversation; this caps ACROSS them. Waiting turns
  // show "⏳ waiting for a free agent slot" on their status message.
  const MAX_TURNS = Math.max(1, Math.floor(Number(process.env.TURN_MAX_CONCURRENT)) || 4);
  let turnSlots = MAX_TURNS;
  const slotWaiters: (() => void)[] = [];
  // signal makes the wait abort-aware: canceling a turn that's stuck waiting for a slot
  // (because unrelated turns elsewhere hold all of them) rejects immediately instead of
  // sitting until one of those unrelated turns happens to finish.
  function acquireSlot(signal?: AbortSignal): Promise<void> {
    if (turnSlots > 0) {
      turnSlots--;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const i = slotWaiters.indexOf(waiter);
        if (i !== -1) slotWaiters.splice(i, 1);
        reject(new Error('canceled'));
      };
      slotWaiters.push(waiter);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  function releaseSlot(): void {
    const next = slotWaiters.shift();
    if (next) next(); // hand the slot over directly — turnSlots stays 0
    else turnSlots++;
  }
  // Shadow turns (agent-messaging D10 "Slots and sessions") take the global slots like any turn,
  // but at most half of them (at least one): a fan-out or another installation's routine cannot
  // take every slot from this installation's people. A second gate in front of the global one.
  let shadowSlots = Math.max(1, Math.floor(MAX_TURNS / 2));
  const shadowWaiters: (() => void)[] = [];
  function acquireShadowSlot(signal?: AbortSignal): Promise<void> {
    if (shadowSlots > 0) {
      shadowSlots--;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const i = shadowWaiters.indexOf(waiter);
        if (i !== -1) shadowWaiters.splice(i, 1);
        reject(new Error('canceled'));
      };
      shadowWaiters.push(waiter);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  function releaseShadowSlot(): void {
    const next = shadowWaiters.shift();
    if (next) next();
    else shadowSlots++;
  }

  const backgroundWork = new Map<AbortSignal, string>();
  async function background<T>(slug: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    await acquireShadowSlot(signal);
    try {
      signal.throwIfAborted();
      await acquireSlot(signal);
      try {
        signal.throwIfAborted();
        backgroundWork.set(signal, slug);
        return await work();
      } finally {
        backgroundWork.delete(signal);
        releaseSlot();
      }
    } finally { releaseShadowSlot(); }
  }

  // Per-turn token/cost accounting → usage/<month>.jsonl (multi-tenancy slice 4,
  // "whose tokens are we burning"). Best-effort by construction — see metering.ts.
  const usageLog = deps.usageLog ?? new UsageLog();
  // Subscription-quota state — ONE tracker for the whole engine (every project runs on the
  // same plan), fed by each session's rate_limit_event; warns the alert channel on the
  // allowed → warning → rejected transitions and once on recovery (ratelimit.ts).
  const rateLimits = new RateLimitTracker();
  // …on a subscription only (api-key-credit D5): an API key has no five-hour or seven-day window, so a key
  // installation connects no session to the tracker — no alert, no status line. One credit per installation,
  // so the rule is per installation; a process still on the old token after a switch is ignored too.
  const quotaTracked = cfg.credit?.kind !== 'api-key';
  // The value half of the same story: what an answer was worth, joined to what it cost.
  const feedbackLog = deps.feedbackLog ?? new FeedbackLog();

  // turnIds carry a per-boot prefix: they used to be `t<seq>` and reset every restart,
  // which was fine while everything keyed by them was in-memory — but the usage and feedback logs are on
  // disk, and boot #2's t5 must not be taken for boot #1's t5.
  const bootId = Date.now().toString(36);
  let turnSeq = 0;

  // Journal of queued-but-not-yet-started turns (its own file, not state.json — see
  // queuejournal.ts). Entries: added in liveTurn, retired in doTurn once the chat
  // record's `inflight` marker takes over recovery duty. Drained by resumeQueuedTurns.
  const journal = deps.journal ?? new QueueJournal();

  const pendingQuestions = new Map<string, PendingQuestion>();
  // qids that reached a terminal state normally (answered/submitted/canceled). A late
  // click on one of these is a no-op (the message already shows the right final state) —
  // distinct from an UNKNOWN qid (bot restart / genuinely old), which gets "expired".
  // Bounded like trails: without a cap this set grows by one entry per question forever.
  const completedQuestions = new Set<string>();
  const MAX_COMPLETED_QS = 500;
  function markCompleted(qid: string): void {
    completedQuestions.add(qid);
    for (const k of completedQuestions.keys()) {
      if (completedQuestions.size <= MAX_COMPLETED_QS) break;
      completedQuestions.delete(k);
    }
  }
  let questionSeq = 0;

  // Tool-call trails, kept in memory for the "🧭 Show steps" button (events.ts opens them
  // in a modal on click). Registered the moment a turn is QUEUED — the status message
  // already carries the button, and a mid-run click must find the live trail ("no steps
  // yet"), not the "expired" fallback. Bounded — oldest evicted past the cap; a restart
  // loses them, and the button then degrades to an "expired" note, which is acceptable
  // for a peek-behind affordance.
  const trails = new Map<string, TurnTrail>();
  const MAX_TRAILS = 200;
  function startTrail(turnId: string): TurnTrail {
    const trail: TurnTrail = { steps: [], elapsedMs: 0, done: false };
    trails.set(turnId, trail);
    for (const k of trails.keys()) {
      if (trails.size <= MAX_TRAILS) break;
      trails.delete(k);
    }
    return trail;
  }

  function answeredAll(entry: PendingQuestion): boolean {
    return entry.questions.every((_, qi) => (entry.picks.get(qi)?.size ?? 0) > 0);
  }
  // Resolve a question: project picks → answers (question text → comma-joined labels,
  // the verified wire format), mark done, and remove from the registry.
  function finalizeQuestion(entry: PendingQuestion, qid: string): void {
    entry.done = true;
    pendingQuestions.delete(qid);
    markCompleted(qid);
    const answers: QuestionAnswers = {};
    entry.questions.forEach((q, qi) => {
      const set = entry.picks.get(qi);
      if (set && set.size) {
        answers[q.question] = [...set]
          .map((oi) => q.options[oi]?.label)
          .filter(Boolean)
          .join(', ');
      }
    });
    entry.resolve(answers);
  }

  // Build the onQuestion handler for a turn: post the agent's questions as Slack option
  // buttons and resolve once answered (single-select: on click; multi-select: on Submit).
  // Aborting the turn rejects it (the interrupt then tears the turn down). `track`
  // records the questionId so the turn can purge a still-open question when it settles.
  function makeOnQuestion(
    driver: ChatDriver,
    channel: string,
    threadTs: string | undefined,
    signal: AbortSignal,
    track: (qid: string) => void,
    mayAnswer?: (user: string | undefined) => boolean,
  ): OnQuestion {
    return (questions, toolSignal) =>
      new Promise<QuestionAnswers>((resolve, reject) => {
        // With the boot in it, as a turn's id: a question left open by an earlier process keeps its buttons, and a click
        // there must find nothing, not the question that has its number now.
        const qid = `q${bootId}-${++questionSeq}`;
        track(qid);
        const multi = questions.some((q) => q.multiSelect);
        void (async () => {
          const posted = await driver.post(
            { conv: channel, thread: threadTs },
            { kind: 'question', questions, picks: new Map(), multi, qid, done: false },
          );
          const entry: PendingQuestion = {
            questions,
            picks: new Map(),
            multi,
            resolve,
            channel,
            ts: posted.id,
            done: false,
            ...(mayAnswer ? { mayAnswer } : {}),
          };
          pendingQuestions.set(qid, entry);
          // Abort on EITHER the turn cancel (✖ Cancel) OR this question being withdrawn
          // by claude (control_cancel_request → toolSignal).
          const onAbort = () => {
            if (entry.done || !pendingQuestions.delete(qid)) return;
            entry.done = true;
            markCompleted(qid);
            void driver
              .update({ conv: channel, id: entry.ts }, { kind: 'text', text: '🚫 Canceled' })
              .catch(() => {});
            reject(new Error('canceled'));
          };
          if (signal.aborted || toolSignal?.aborted) onAbort();
          else {
            signal.addEventListener('abort', onAbort, { once: true });
            toolSignal?.addEventListener('abort', onAbort, { once: true });
          }
        })().catch(reject);
      });
  }

  // ── the calls the bot sees (OpenSpec session-authority D6, D7; only with `deps.authority`) ──────────────────────
  // Where a running turn can ask a person: its conversation, while it runs, for a turn that asks the chat (a shadow
  // conversation's turn answers another agent, its questions go to the asker). A risky call anywhere else — a shadow
  // conversation, a one-off /aven answer, a turn a restart recovers, a turn the CLI runs on its own after one ended —
  // has no conversation where somebody could approve it, and is refused at once. `canceled` is the turn's cancel,
  // `ended` its settling: either ends every approval it still waits for.
  interface ApprovalPlace {
    turnId: string;
    post: (view: MessageView) => Promise<MsgRef>;
    update: (id: string, view: MessageView) => Promise<unknown>;
    canceled: AbortSignal;
    ended: AbortSignal;
    track: (qid: string) => void;
  }
  const askHere = new Map<string, ApprovalPlace>();
  type Approval = { ok: true; approver: string } | { ok: false; why: string };
  let warnedUnchecked = false;

  // Who speaks in a session now, as the rules name a person (as its owner is named), and the routine its turn runs
  // for: the running turn's; a one-off ask's (its key names its person); that of the turn a restart recovers (its
  // marker's); else the last turn the conversation ran — a call the CLI makes on its own after a turn settled (a
  // background task's result, a wakeup) continues that turn (D5). None: nobody.
  const turnNow = (key: string): { speaker?: string; routine?: string } => {
    const c = current.get(key);
    if (c) return c;
    if (asking.has(key)) return { speaker: turnSpeaker(key, undefined) };
    const inflight = store.getChat(key)?.inflight;
    return inflight ? { speaker: inflight.speaker } : (lastTurn.get(key) ?? {});
  };
  // The session a call is made in, as the rules name it: its conversation key — but a routine's run, which runs in the
  // thread of its parent message, is the routine's session `cron:<id>:<slug>` behind the same surface and workspace
  // prefix: the key `fireRoutine` gives it and the authority knows (authority.ts `routineKey`).
  const sessionOf = (key: string, slug: string, routine: string | undefined): string =>
    routine === undefined ? key : `${key.slice(0, key.length - splitTeam(key).base.length)}cron:${routine}:${slug}`;

  // The seam (D6): one tools/call of a session on a served route, decided in the session owner's name with one record
  // line. This node's own tool: the authority's `sessionCall` — the speaker may write, the tool is plugged in, a risky
  // call is approved, a rule lets the session call it. ANOTHER node's tool (`<node>/<name>`) is that node's to decide:
  // `sessionAsk` checks here what this node checks, and the call goes out with the ask it gives (the carrier writes
  // this node's line with the holder's answer, or the seam does when nothing could carry it). A risky call is first
  // checked for everything an approval does not change, so nobody is asked to approve a call the node refuses
  // anyway; then it waits for its approval (D7). A refusal reaches the agent as a tool error. The speaker is read
  // when the call comes, before any wait: the turn that made the call is the one that speaks.
  async function checkCall(key: string, slug: string, route: HostServerRoute, authority: Authority, fn: string, args: unknown): Promise<CallVerdict> {
    const t = turnNow(key);
    const speaker = ownerOf(key, t.speaker);
    const node = authority.facts(Date.now()).node;
    const remote = route.node !== undefined && route.node !== node;
    const call: SessionCall = {
      id: randomUUID(),
      session: sessionOf(key, slug, t.routine),
      tool: { kind: 'tool', name: route.name, ...(route.node !== undefined ? { node: route.node } : {}) },
      ...(speaker ? { speaker } : {}),
    };
    // The ask's one line, for a call refused here after the authority's own checks passed: heard in the owner's name.
    const refused = (why: string): CallVerdict => {
      authority.record({ id: call.id, from: node, session: { id: call.session, project: '' }, act: 'call', on: call.tool, ...(speaker ? { speaker } : {}) }, { ok: false }, 'session', why);
      return { ok: false, why };
    };
    // The route is the session's, built when it opened: a tool its holder marked risky since has no approval to wait
    // for here (the CLI gives up on this route's call long before a person answers), and the authority would only
    // say nobody approved. So the call is refused with what helps: a conversation started now waits for the approval.
    if (!route.risky && authority.facts(Date.now()).risky(call.tool)) {
      return refused(`not approved: \`${formatThing(call.tool)}\` waits for an approval since this conversation started; start a new conversation to call it`);
    }
    if (route.risky) {
      const pre = beforeApproval(authority, call, remote);
      if (pre !== undefined) return pre;
      const a = await askApproval(key, call.session, route, authority, fn, args);
      if (!a.ok) return refused(a.why);
      call.approver = a.approver;
    }
    if (remote) {
      const r = authority.sessionAsk(call);
      if (!r.ok) return { ok: false, why: refusalText(r.why) };
      // Nothing carried it (toolserve.ts `notReachable`): the call never left, and its line is this node's to write.
      const unsent = (m: JsonRpc | undefined): boolean => {
        const res = m?.result as { isError?: boolean; content?: { text?: unknown }[] } | undefined;
        const text = res?.content?.[0]?.text;
        return res?.isError === true && typeof text === 'string' && text.startsWith(`${NOT_REACHABLE}:`);
      };
      return { ok: true, sent: { ask: r.ask, org: r.org }, answered: (m) => void (unsent(m) && authority.record(r.ask, { ok: false }, 'session', NOT_REACHABLE)) };
    }
    const v = authority.sessionCall(call);
    return v.ok ? { ok: true } : { ok: false, why: refusalText(v.why) };
  }

  // What a risky call is checked for before anybody is asked to approve it: `beforeAsking` but for the approval (the
  // speaker may write, the tool is plugged in) and, for this node's own tool, a rule that lets the session call it. A
  // refusal is decided here, in the authority's words, with the ask's one record line; undefined: ask for the approval.
  function beforeApproval(authority: Authority, call: SessionCall, remote: boolean): CallVerdict | undefined {
    const now = Date.now();
    const f = authority.facts(now);
    const s = { kind: 'session' as const, name: call.session };
    const ask: Ask = { id: call.id, from: f.node, session: { id: call.session, project: f.sessionProject(s) }, act: 'call', on: call.tool, ...(call.speaker ? { speaker: call.speaker } : {}) };
    if (!beforeAsking(ask, authority.table(now), { ...f, risky: () => false })) {
      // The same check with no approver refuses for the same reason, words it, and records it.
      const r = remote ? authority.sessionAsk(call) : authority.sessionCall(call);
      return r.ok ? undefined : { ok: false, why: refusalText(r.why) };
    }
    if (remote || authority.check(ask, 'session').ok) return undefined;
    authority.record(ask, { ok: false }, 'session', noRule(call.tool));
    return { ok: false, why: refusalText(noRuleSaid(call.tool, ask.session?.project)) };
  }

  // A risky call's approval (D7), in the turn's thread: the `question` view shows the tool, the function and the
  // arguments as they will be sent (the call goes on with exactly those: the seam hands the route the very message it
  // showed), with Approve and Refuse; answered through `answerApproval` only, by somebody who may approve for
  // `session`. Not approved: with no conversation, when the text does not fit the view (nobody is asked), on Refuse,
  // after APPROVAL_MS, and when the turn is canceled or ends. A restart forgets the wait; the recovered turn that
  // serves the call again has no conversation. Its id is no other process's: a card from before a restart, whose
  // buttons still work, answers nothing a later bot asks.
  function askApproval(key: string, session: string, route: HostServerRoute, authority: Authority, fn: string, args: unknown): Promise<Approval> {
    const tool = route.node !== undefined ? `${route.node}/${route.name}` : route.name;
    const here = askHere.get(key);
    // Somebody of another node may not approve here, and nobody of this node reads the conversation (node-chat D6).
    if (isNodeChatKey(key)) {
      const node = authority.facts(Date.now()).node;
      return Promise.resolve({ ok: false, why: `not approved: \`${tool}\` waits for an approval, which only people of \`${node}\` give, and this conversation is with somebody on another node: make the call in a conversation on \`${node}\` itself` });
    }
    if (!here) return Promise.resolve({ ok: false, why: `not approved: \`${tool}\` waits for an approval, and this session has no conversation where somebody could give it` });
    const question = approvalQuestion(tool, fn, args);
    if (!question) return Promise.resolve({ ok: false, why: 'not approved: the call is too long to show whole in an approval, and nothing is approved unseen' });
    return new Promise<Approval>((resolve) => {
      const qid = `a${randomUUID()}`;
      here.track(qid);
      let settled = false;
      const settle = (r: Approval): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        here.canceled.removeEventListener('abort', onCancel);
        here.ended.removeEventListener('abort', onEnd);
        resolve(r);
      };
      // Nobody's answer any more: the card says why, and the call is answered.
      const close = (text: string, why: string): void => {
        if (!entry.done) {
          entry.done = true;
          pendingQuestions.delete(qid);
          markCompleted(qid);
          if (entry.ts) void here.update(entry.ts, { kind: 'text', text }).catch(() => {});
        }
        settle({ ok: false, why });
      };
      const minutes = APPROVAL_MS / 60_000;
      const timer = setTimeout(() => close(`⌛ Not approved within ${minutes} minutes`, `not approved: nobody approved the call within ${minutes} minutes`), APPROVAL_MS);
      const onCancel = () => close('🚫 Canceled', 'not approved: the turn was canceled');
      const onEnd = () => close('⌛ Question closed', 'not approved: the turn ended before anybody approved the call');
      const entry: PendingQuestion = {
        questions: [question],
        picks: new Map(),
        multi: false,
        channel: '',
        ts: '',
        done: false,
        // finalizeQuestion's answers: the pick as its label. Approved only with `by`, which answerApproval sets after
        // its check: an answer that came any other way (the agent's questions' path) approves nothing.
        resolve: (answers) => {
          const by = entry.approval?.by;
          if (by && answers[question.question] === APPROVE) settle({ ok: true, approver: by });
          else settle({ ok: false, why: by ? `not approved: ${by} refused the call` : 'not approved: the answer did not come from somebody who may approve' });
        },
        approval: {
          // Pressing either button is an `approve` ask on the session (D7): a neighbour who may only write is told so.
          may: (person) =>
            authority.decide({ id: randomUUID(), from: authority.facts(Date.now()).node, person, act: 'approve', on: { kind: 'session', name: session }, conversation: key, speaker: person }, 'chat').ok,
          update: (v) => here.update(entry.ts, v),
        },
      };
      if (here.canceled.aborted) return onCancel();
      if (here.ended.aborted) return onEnd();
      here.canceled.addEventListener('abort', onCancel, { once: true });
      here.ended.addEventListener('abort', onEnd, { once: true });
      void here
        .post({ kind: 'question', questions: [question], picks: entry.picks, multi: false, qid, done: false })
        .then((posted) => {
          entry.channel = posted.conv;
          entry.ts = posted.id;
          if (!settled) pendingQuestions.set(qid, entry);
          else void here.update(posted.id, { kind: 'text', text: '⌛ Question closed' }).catch(() => {});
        })
        .catch(() => settle({ ok: false, why: 'not approved: the approval could not be posted in the conversation' }));
    });
  }

  function answerApproval(qid: string, person: string, pick: number): { ok: true } | { ok: false; why: string } | undefined {
    const entry = pendingQuestions.get(qid);
    if (!entry?.approval) return undefined;
    if (entry.done) return { ok: true }; // answered already: the card shows it
    if (!entry.questions[0]?.options[pick]) return { ok: false, why: 'That is no answer to this approval.' };
    if (!entry.approval.may(person)) return { ok: false, why: 'You may not approve calls for this session: only its owner may, or somebody a rule lets approve for it. The call keeps waiting.' };
    entry.approval.by = person;
    entry.picks.set(0, new Set([pick]));
    void entry.approval.update({ kind: 'question', questions: entry.questions, picks: entry.picks, multi: false, qid, done: true }).catch(() => {});
    finalizeQuestion(entry, qid);
    return { ok: true };
  }

  // `o.owner`: the session's owner, for a one-off ask whose record this open creates (runAsk); a live turn's record
  // exists before its session opens (doTurn names the owner there).
  async function sessionFor(
    key: string,
    project: ProjectConfig,
    slackUrl?: string,
    o: { outbox?: boolean; owner?: string } = {},
  ): Promise<ChatSession> {
    if (project.ensemble) throw new Error('Use the dedicated Web Chat workspace for this project.');
    const existing = live.get(key);
    if (existing) {
      touchLive(key, existing.chat, existing.slug);
      return existing.chat;
    }
    const prior = store.getChat(key);
    // Who the bot-served tools see as the caller: this session's own project and conversation —
    // fixed here, never taken from anything the agent writes (hosttools.ts).
    const caller: HostCaller = { slug: project.slug, conversationKey: key };
    const given = deps.hostRoutes?.routesFor(caller, project) ?? [];
    // With the rules on, every route's tools/call goes through the seam first (session-authority D6); without them
    // the session gets the very routes the router gave. A plugged tool's route is served only through the seam: a
    // router given the tool server where the engine has no authority is a mistake of the composition, and its
    // plugged routes are dropped rather than served unchecked with the node's credential.
    const authority = deps.authority;
    const unchecked = !authority && given.some((r) => r.plugged);
    if (unchecked && !warnedUnchecked) {
      warnedUnchecked = true;
      log.error('host tools: plugged tools reach the router but the turn engine has no authority to check their calls; they are not served');
    }
    const routes = unchecked ? given.filter((r) => !r.plugged) : given;
    const hostServers = authority ? routes.map((r) => checkedRoute(r, (fn, args) => checkCall(key, project.slug, r, authority, fn, args))) : routes;
    const chat = await openSession(cfg, store, {
      slug: project.slug,
      repos: project.repos,
      resumeSessionId: prior?.sessionId,
      hostServers,
      systemPrompt: project.systemPrompt,
      gitFlow: project.gitFlow,
      ...(project.composerAuth ? { composerAuth: project.composerAuth } : {}),
      ...(project.githubReadOrg ? { githubReadOrg: project.githubReadOrg } : {}),
      ...(project.githubAuth ? { githubAuth: project.githubAuth } : {}),
      slackUrl,
      mcp: project.mcp,
      avenSession: avenSessionValue(key),
      driver: project.driver,
      ...(project.hostDir !== undefined ? { hostDir: project.hostDir } : {}),
      ...(project.agent ? { agent: project.agent } : {}),
      sandbox: project.sandbox,
      scrubSecrets: project.scrubSecrets,
      ...(o.outbox ? { outbox: true } : {}),
      // A call of one of the project's own MCP entries: the bot's own servers are not counted here, their calls
      // reach the node's check and are published as its asks (authority.ts), once.
      // The CLI writes a server's name with every character outside [A-Za-z0-9_-] as `_`: the entry is found by that
      // form, and published by its own name, as the map knows it.
      ...(deps.activity
        ? {
            onTool: (server: string) => {
              const entry = project.mcp?.find((m) => m.name === server || m.name.replace(/[^A-Za-z0-9_-]/g, '_') === server);
              if (entry) deps.activity!.publish({ kind: 'tool', project: project.slug, server: entry.name });
            },
          }
        : {}),
      sources: project.sources !== undefined,
      ...(project.messaging?.send ? { messagingSend: true } : {}),
      // A card that offers skills needs them scanned (agent-skills); no other project scans.
      ...(project.messaging?.skills !== undefined ? { scanSkills: true } : {}),
      // CLI pin: per-project canary override, else the fleet pin. Install only when no OTHER
      // conversation on this project has a turn in flight (this key's own turn is the one
      // opening the session) — see provisionTooling.
      cliVersion: project.cliVersion ?? cfg.claudeCliVersion,
      upgradeCli: !projectBusyExcept(project.slug, key),
      // Survive bot restarts: reattach to the command this thread was driving (if it's
      // still running), and persist the command coords the moment a session (re)opens so
      // even a crash mid-first-turn leaves a reattachable record.
      attach: prior?.sessionKey && prior?.cmdId ? { sessionKey: prior.sessionKey, cmdId: prior.cmdId } : undefined,
      onOpen: (info) => store.patchChat(key, project.slug, { sessionKey: info.sessionKey, cmdId: info.cmdId, ...(info.sessionId ? { sessionId: info.sessionId } : {}), ...(info.instructions ? { instructions: info.instructions } : {}), ...(info.ledger || prior?.ledger ? { ledger: info.ledger ? true : undefined } : {}), ...(o.owner ? { owner: o.owner } : {}) }),
      // The message ledger (agent-messaging D13): a fresh session of a project with a `messaging`
      // configuration is spawned with it; a reattach follows the mode its process was spawned with.
      ledger: project.messaging !== undefined,
      attachLedger: prior?.ledger === true,
      onLedgerMismatch: ({ expected, actual }) =>
        emit('ask.inject.result_mismatch', { key, expected: expected ?? 'none', actual: actual.join(',') }),
      onRateLimit: quotaTracked
        ? (info) => {
            const alert = rateLimits.observe(info, project.slug);
            if (alert) alertOps(alert.text, alert.level === 'recovered' ? 'info' : 'warning');
          }
        : undefined,
      // A background Task/Agent that finishes after its turn settled makes the CLI run a
      // whole extra turn on its own — real tokens with no liveTurn/runAsk around them to
      // meter it. Record it against this conversation as kind 'background'. No turnId: the
      // session can't tell which earlier turn launched the work (same reason the
      // 🔔 Background update carries no rating buttons).
      onIdleUsage: ({ usage, isError, durationMs }) =>
        usageLog.record({
          at: new Date().toISOString(),
          key,
          slug: project.slug,
          kind: 'background',
          status: isError ? 'error' : 'ok',
          elapsedMs: durationMs,
          usage,
        }),
    });
    touchLive(key, chat, project.slug);
    return chat;
  }

  function persist(key: string, slug: string, chat: ChatSession): void {
    const att = chat.attachInfo();
    store.patchChat(key, slug, {
      sessionId: chat.sessionId(),
      sessionKey: att?.sessionKey,
      cmdId: att?.cmdId,
    });
  }

  // Run one turn (no live UI); persists the session id under `key`. Used by /aven's
  // ephemeral fallback where we can't stream progress.
  async function runAsk(key: string, project: ProjectConfig, question: string, after?: (chat: ChatSession) => Promise<void>): Promise<string> {
    const refused = hostRefusal(key, project, undefined);
    if (refused) throw new Error(refused);
    asking.add(key); // mark in flight so projectBusy() sees it (the nightly tidy + /aven Q&A)
    const held = hold(key, project.slug); // the sandbox stays up while it runs (sandboxUse)
    await acquireSlot(); // asks and tidies count against the same global cap
    // It runs from here, not while it waited for a slot (topology-map: a queued turn is not drawn as working).
    askRunning.add(key);
    deps.activity?.publish({ kind: 'turn', project: project.slug, state: 'started' });
    held.restart();
    const start = Date.now();
    let chat: ChatSession | undefined;
    let status: 'ok' | 'error' = 'error';
    // A one-off ask takes no options: only `/aven <question>`'s conversation names its person, in its key.
    const owner = ownerOf(key, turnSpeaker(key, undefined));
    try {
      chat = await sessionFor(key, project, undefined, owner ? { owner } : {});
      const answer = await chat.ask(question);
      persist(key, project.slug, chat);
      status = 'ok';
      if (after) await after(chat);
      return answer.slice(0, MAX_SLACK_TEXT) || '(no output)';
    } finally {
      releaseSlot();
      asking.delete(key);
      askRunning.delete(key);
      deps.activity?.publish({ kind: 'turn', project: project.slug, state: 'ended', ...(status === 'error' ? { failed: true as const } : {}) });
      held.release();
      usageLog.record({
        at: new Date().toISOString(),
        key,
        slug: project.slug,
        kind: 'ask',
        status,
        elapsedMs: Date.now() - start,
        usage: chat?.lastUsage(),
      });
    }
  }

  // Map a conversation key back to its project slug. dm/cmd keys carry the slug as their
  // last segment (`dm:<channel>:<slug>`, `cmd:<user>:<slug>`); thread keys (`thread:<ts>`)
  // don't, so look the slug up in the persisted chat record.
  function slugForKey(key: string): string | undefined {
    // Thread keys carry no slug — resolve via the ChatRecord, stored under the FULL
    // (possibly tenant-prefixed) key. Every other shape embeds the slug (teamkeys.ts).
    if (isThreadKey(key)) return store.getChat(key)?.slug;
    return slugOfBase(key);
  }

  // True if any conversation for this project has a turn in flight right now — used to skip
  // a tidy rather than race a live user turn on the project's memory files.
  function projectBusy(slug: string): boolean {
    if ([...backgroundWork.values()].includes(slug)) return true;
    for (const key of queues.keys()) if (slugForKey(key) === slug) return true;
    for (const key of asking) if (slugForKey(key) === slug) return true; // runAsk turns (Q&A, tidies)
    return false;
  }
  // projectBusy minus one conversation — "is anyone ELSE working on this project?", for a
  // step the calling turn wants to run only when it has the sandbox to itself (CLI upgrade).
  function projectBusyExcept(slug: string, except: string): boolean {
    for (const key of queues.keys()) if (key !== except && slugForKey(key) === slug) return true;
    for (const key of asking) if (key !== except && slugForKey(key) === slug) return true;
    return false;
  }

  // Forget this key's Claude conversation. Prefers the live ChatSession's own close() (it
  // knows its sandbox handle already); falls back to killing the PERSISTED session-command
  // directly when nothing's cached (evicted, or the bot restarted since). Either way, unlike
  // touchLive's LRU eviction or state.ts's pruneChats — which deliberately leave the
  // sandbox-side process to the sandbox's idle stop (the bot's, idlestop.ts) — this is an
  // explicit "throw the conversation away", so it kills the process now rather than leaving
  // it to the next stop.
  async function restartSession(key: string, project: ProjectConfig): Promise<void> {
    const cached = live.get(key)?.chat;
    if (cached) {
      await cached.close().catch(() => {});
      live.delete(key);
    } else {
      const rec = store.getChat(key);
      if (rec?.sessionKey) {
        try {
          const driver = createDriver(cfg, project.driver);
          const handle = await driver.getSandbox(`${cfg.sandbox.namePrefix}${project.slug}`);
          await handle?.deleteSession(rec.sessionKey);
        } catch (e) {
          log.error(`restartSession ${key}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
    store.patchChat(key, project.slug, { sessionId: undefined, sessionKey: undefined, cmdId: undefined, ledger: undefined });
    // A fresh session has none of the old session's data in its context: its marks end here
    // (agent-messaging D14 "Fresh session"). A no-op for a conversation that was never marked.
    store.setMarks(key, {});
  }

  // A message starting with this prefix is a human-only NOTE: the bot stays out entirely
  // (no turn, no agent run), just a quiet reaction to confirm it saw and skipped it. Lets
  // you jot something for yourself or a colleague mid-thread without triggering Claude.
  // `!`, not `/`-anything: a leading `/` collides with Slack's slash-command UI.
  // (The acknowledgement itself is the chat driver's — a reaction on Slack.)
  const NOTE_PREFIX = process.env.SLACK_NOTE_PREFIX || '!';
  const isNote = (text: string): boolean => text.trim().startsWith(NOTE_PREFIX);

  // Enqueue a turn for `key` and post its status message immediately (so a queued turn
  // shows "in queue" right away). Turns for the same key run strictly one at a time;
  // canceling the running one lets the next start. msgTs is the user's message to react
  // to (undefined for /aven).
  //
  // The turn holds its project's sandbox (sandboxUse) from the first instant — before the
  // acknowledgements acceptTurn awaits, so the idle stop never stops a sandbox under a message it
  // is still accepting — until it settles, or until its acceptance fails.
  function liveTurn(
    chat: ChatDriver,
    channel: string,
    msgTs: string | undefined,
    threadTs: string | undefined,
    key: string,
    project: ProjectConfig,
    question: string,
    // Inbound files to download into the sandbox before the turn runs (Slack uploads /
    // a ticket's files). Optional so the many other call sites are unaffected.
    attachments?: { refs: AttachmentRef[]; bearer: string },
    opts?: TurnOpts,
  ): Promise<void> {
    const refused = hostRefusal(key, project, opts?.asker, opts);
    if (refused) {
      log.warn(`host project ${project.slug}: turn on ${key} refused (speaker ${turnSpeaker(key, opts?.asker) ?? 'none'})`);
      return chat
        .post({ conv: channel, thread: threadTs }, { kind: 'text', text: `🔒 ${refused}` })
        .then(() => undefined)
        .catch(() => undefined)
        .finally(() => void opts?.onSettle?.('error', refused).catch(() => {}));
    }
    const held = hold(key, project.slug);
    return acceptTurn(chat, channel, msgTs, threadTs, key, project, question, attachments, opts, held).finally(held.release);
  }

  async function acceptTurn(
    chat: ChatDriver,
    channel: string,
    msgTs: string | undefined,
    threadTs: string | undefined,
    key: string,
    project: ProjectConfig,
    question: string,
    attachments: { refs: AttachmentRef[]; bearer: string } | undefined,
    opts: TurnOpts | undefined,
    held: { restart(): void },
  ): Promise<void> {
    if (isNote(question)) {
      // Human-only note — leave the agent out entirely; just acknowledge we skipped it.
      if (msgTs) await chat.mark({ conv: channel, id: msgTs }, 'note', 'add');
      return;
    }
    if (msgTs) await chat.mark({ conv: channel, id: msgTs }, 'working', 'add');
    const turnId = `t${bootId}-${++turnSeq}`;
    const ac = new AbortController();
    running.set(turnId, ac);
    queued.add(turnId);
    // Register the (empty) trail NOW: the status message below already carries a live
    // "🧭 Show steps" button, and a click while the turn is still queued must find an
    // entry ("no steps yet"), not the "expired after a restart" fallback.
    startTrail(turnId);

    const busy = queues.has(key);
    const posted = await chat.post(
      { conv: channel, thread: threadTs },
      {
        kind: 'status',
        line: busy ? '⏳ In queue — waiting for the previous message…' : `🛠 Preparing…  ·  ${ETA_HINT}`,
        turnId,
        notify: busy ? 'In queue…' : 'Working…',
        ...(busy ? { queued: true as const } : {}),
      },
    );
    const ts = posted.id;

    // Journal the accepted turn so a restart can't silently swallow it while it waits in
    // the queue. Retired in doTurn once the `inflight` marker takes over. plain=false when
    // the turn carries things a replay can't reconstruct (attachment bearer, opts callbacks).
    // Its speaker goes with it: a replay is the same person's turn (session-authority D5).
    const speaker = turnSpeaker(key, opts?.asker);
    journal.add({
      turnId,
      key,
      slug: project.slug,
      channel,
      statusTs: ts,
      threadTs,
      msgTs,
      question,
      // onAnswer alone keeps a turn replayable (a replay just skips the parent's headline update).
      plain: !attachments?.refs.length && !opts?.personalAccess,
      ...(opts?.origin ? { origin: opts.origin } : {}),
      ...(speaker ? { speaker } : {}),
    });
    if (opts?.onAccepted) {
      try {
        opts.onAccepted();
      } catch (e) {
        log.error(`onAccepted ${turnId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // Cancel while still queued (doTurn hasn't claimed this turnId yet) — settle right
    // here rather than leaving "⏳ In queue…" frozen until doTurn eventually runs.
    ac.signal.addEventListener(
      'abort',
      () => {
        if (!queued.delete(turnId)) return; // doTurn already claimed it — it owns the settle now
        journal.done(turnId);
        void chat.update({ conv: channel, id: ts }, { kind: 'text', text: '🚫 Canceled' }).catch(() => {});
        if (msgTs) void chat.mark({ conv: channel, id: msgTs }, 'working', 'remove');
        if (opts?.onSettle) void opts.onSettle('canceled').catch(() => {});
      },
      { once: true },
    );

    const prev = queues.get(key) ?? Promise.resolve();
    const mine = prev
      .catch(() => {})
      .then(() => {
        held.restart(); // its own work starts now: the stale-hold clock counts from here
        return doTurn(chat, channel, msgTs, threadTs, ts, key, project, question, turnId, ac, attachments, opts);
      });
    queues.set(key, mine);
    const ofKey = turnsByKey.get(key) ?? new Set<string>();
    ofKey.add(turnId);
    turnsByKey.set(key, ofKey);
    void mine.finally(() => {
      running.delete(turnId);
      if (queues.get(key) === mine) queues.delete(key);
      ofKey.delete(turnId);
      if (!ofKey.size && turnsByKey.get(key) === ofKey) turnsByKey.delete(key);
    });
    return mine;
  }

  // The outbox (outbox.ts, OpenSpec outbound-files): on, and on a surface that can deliver files — the agent is
  // never told about an outbox it could not use.
  const outboxOn = (chat: ChatDriver, conv: string): boolean =>
    cfg.outboundFiles === true && chat.capabilities.outboundFiles && (chat.allowsFiles?.(conv) ?? true);
  // After the answer: read what the agent saved for the person, post it into the thread, name what was refused.
  // Best-effort end to end — the answer is already delivered and the person's message already marked ✅, so a
  // failed upload is a notice, never an errored turn.
  async function postOutbox(chat: ChatDriver, where: ConvTarget, live: ChatSession, turnId: string): Promise<void> {
    try {
      const { files, skipped } = await live.collectOutbox(turnId);
      if (files.length) {
        // `where` carries `marked` for a conversation that holds another domain's data (agent-messaging D14): the
        // driver marks the file post like every other post, so the project's own chat sources skip it (OpenSpec
        // marked-file-posts). The outbox is drained by now, so from here it is a post or a notice naming the files.
        try {
          await chat.postFiles(where, files);
        } catch (e) {
          // The platform refused: a Sentry issue (a failed upload is ops' to see, not a log line to find) and
          // the notice with the platform's own reason.
          const why = e instanceof Error ? e.message : String(e);
          log.error(`outbox post ${turnId}: ${why}`);
          captureError(e, { subsystem: 'outbox', turnId });
          await chat.post(where, { kind: 'text', text: outboxFailedNotice(files.map((f) => f.name), why) });
        }
      }
      if (skipped.length) await chat.post(where, { kind: 'text', text: outboxSkippedNotice(skipped) });
    } catch (e) {
      // Nothing above throws by design (collectOutbox returns skips), so this is a post that failed or a bug:
      // a Sentry issue, and one best-effort line so the person is not left guessing where the files went.
      const why = e instanceof Error ? e.message : String(e);
      log.error(`outbox ${turnId}: ${why}`);
      captureError(e, { subsystem: 'outbox', turnId });
      await chat.post(where, { kind: 'text', text: `⚠️ Couldn't post the files from this turn — ${why.slice(0, 300)}` }).catch(() => {});
    }
  }

  // The actual work for one turn, run after any earlier turn for the same key. Streams
  // live status into the message `ts` and rewrites it into the answer (or cancel/error).
  async function doTurn(
    chat: ChatDriver,
    channel: string,
    msgTs: string | undefined,
    threadTs: string | undefined,
    ts: string,
    key: string,
    project: ProjectConfig,
    question: string,
    turnId: string,
    ac: AbortController,
    attachments?: { refs: AttachmentRef[]; bearer: string },
    opts?: TurnOpts,
  ): Promise<void> {
    // Claim this turnId from `queued` — from here on, a cancel is OUR job to settle (via
    // the checks below or the live interrupt path), not liveTurn's abort listener.
    queued.delete(turnId);
    const status = { conv: channel, id: ts }; // this turn's working message
    const where = { conv: channel, thread: threadTs }; // its thread, for new messages
    // While the conversation holds another domain's data (agent-messaging D14), every post and
    // update of this turn carries the marker, so the project's own chat sources skip it. Read at
    // each call: an answer folded in mid-turn marks the rest of it. Unmarked → the same objects.
    const mark = <T extends ConvTarget | MsgRef>(x: T): T => (Object.keys(store.getMarks(key)).length ? { ...x, marked: true } : x);
    const userMsg = msgTs ? { conv: channel, id: msgTs } : undefined;
    const clearEyes = async () => {
      if (userMsg) await chat.mark(userMsg, 'working', 'remove');
    };
    // Shared by every "this turn never got to run" exit below — same settle, same journal
    // retirement, whether it was canceled before doTurn started or while waiting for a slot.
    const settleCanceled = async (): Promise<void> => {
      journal.done(turnId);
      await chat.update(mark(status), { kind: 'text', text: '🚫 Canceled' });
      await clearEyes();
      if (opts?.onSettle) await opts.onSettle('canceled').catch(() => {});
    };
    if (ac.signal.aborted) {
      await settleCanceled(); // canceled between liveTurn posting and doTurn claiming it
      return;
    }

    // Global turn cap. If no slot is free, say so on the status message (otherwise the
    // wait reads as a mysteriously long "Preparing…"), then block until one frees up.
    // acquireSlot is abort-aware, so a cancel here rejects immediately rather than waiting
    // on some UNRELATED turn elsewhere to free a slot.
    if (turnSlots <= 0) {
      await chat
        .update(status, { kind: 'status', line: '⏳ Waiting for a free agent slot…', turnId, notify: 'In queue…' })
        .catch(() => {});
    }
    const shadowTurn = isShadowKey(key);
    try {
      if (shadowTurn) await acquireShadowSlot(ac.signal);
    } catch {
      await settleCanceled();
      return;
    }
    try {
      await acquireSlot(ac.signal);
    } catch {
      if (shadowTurn) releaseShadowSlot();
      await settleCanceled(); // canceled while waiting for a slot — never acquired one, nothing to release
      return;
    }
    if (ac.signal.aborted || (opts?.personalAccess && !opts.personalAccess())) {
      // Rare race: canceled the instant the slot was granted — release it immediately
      // rather than let a dead turn hold a slot another turn is waiting on.
      releaseSlot();
      if (shadowTurn) releaseShadowSlot();
      await settleCanceled();
      return;
    }

    const start = Date.now();
    const speaker = turnSpeaker(key, opts?.asker); // who spoke this turn: kept below in `current` and `inflight` (D5)
    // What the deliverer sees of this turn (agent-messaging D11). Automatic: flagged by its caller.
    current.set(key, { turnId, startedAt: start, automatic: opts?.automatic === true, injected: 0, ...(speaker ? { speaker } : {}), ...(opts?.routine ? { routine: opts.routine.id } : {}) });
    deps.activity?.publish({ kind: 'turn', project: project.slug, state: 'started' });
    lastTurn.delete(key);
    lastTurn.set(key, { ...(speaker ? { speaker } : {}), ...(opts?.routine ? { routine: opts.routine.id } : {}) });
    for (const k of lastTurn.keys()) {
      if (lastTurn.size <= MAX_LAST_TURNS) break;
      lastTurn.delete(k);
    }
    if (opts?.onStart) {
      try {
        opts.onStart();
      } catch (e) {
        log.error(`onStart ${turnId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // Registered when the turn was queued; the array is shared, so every push below shows
    // up in an already-open "🧭 Show steps" modal on its next open. (?? covers a doTurn
    // reached without liveTurn, e.g. future call sites.)
    const trail = trails.get(turnId) ?? startTrail(turnId);
    const steps = trail.steps;
    const working = workingMessage(chat, status, where, turnId, steps, '🛠 Preparing sandbox…', start, mark);
    const turnQs = new Set<string>(); // questionIds this turn opened (for cleanup on settle)
    // Where this turn's risky calls wait for their approval (session-authority D7), until it settles: with the rules
    // on, a turn that asks the chat; in its thread, marked as every other post of the turn. Registered first thing in
    // the try below, so the finally always takes it away.
    const ended = new AbortController();
    const place: ApprovalPlace | undefined = deps.authority && !opts?.onQuestion
      ? { turnId, post: (v) => chat.post(mark(where), v), update: (id, v) => chat.update(mark({ conv: channel, id }), v), canceled: ac.signal, ended: ended.signal, track: (qid) => turnQs.add(qid) }
      : undefined;

    // Mark this turn in flight so a restart can reattach and finalize THIS status message
    // (channel, ts) instead of leaving it frozen on "Working…". Cleared in finally.
    // Ordering: inflight FIRST, then retire the journal entry — a crash in between leaves
    // both active, which resumeQueuedTurns dedupes by statusTs; the reverse order would
    // leave a gap where the turn is in neither and vanishes.
    // This write creates a new conversation's record: a person's first message names its owner here, and the store
    // keeps an existing record's owner, or its lack of one, whatever this says (session-authority D5).
    const owner = ownerOf(key, speaker);
    store.patchChat(key, project.slug, {
      inflight: { channel, statusTs: ts, msgThreadTs: threadTs, startedAt: new Date().toISOString(), turnId, ...(msgTs ? { msgTs } : {}), ...(speaker ? { speaker } : {}) },
      ...(owner ? { owner } : {}),
    });
    journal.done(turnId);
    // Best-effort permalink to this thread so the agent can link a PR back to the Slack
    // discussion. Only meaningful for channel threads (threadTs set); DMs have none.
    const slackUrl = threadTs ? await chat.permalink({ conv: channel, id: threadTs }) : undefined;
    let session: ChatSession | undefined; // hoisted so the finally can read lastUsage()
    let outcome: TurnOutcome = 'ok';
    let failure: string | undefined; // the error's message, for onSettle
    try {
      if (place) askHere.set(key, place);
      const live = await sessionFor(key, project, slackUrl, { outbox: outboxOn(chat, where.conv) }); // prepare (warm sandbox + clone) here
      session = live; // `live` keeps the non-undefined narrowing inside the closures below
      // With the message ledger the turn's message carries a uuid, kept beside the inflight marker,
      // so a restart's recovery settles this turn only on its own result (agent-messaging D13). A Codex session
      // marks its turns the same way without a ledger (codex-agent-hardening D5).
      const uuid = live.hasLedger() || live.tagsTurns?.() ? randomUUID() : undefined;
      if (uuid) {
        const inf = store.getChat(key)?.inflight;
        if (inf) store.patchChat(key, project.slug, { inflight: { ...inf, uuid } });
      }
      // A background Task/Agent this turn launches may finish AFTER this turn's own
      // answer is already posted — see ClaudeSession.onIdleResult. Re-registered on every
      // live turn so it always targets the CURRENT channel/thread.
      if (opts?.onIdleResult) live.setIdleNotify(opts.onIdleResult);
      else live.setIdleNotify((text) => {
        const capped = text.slice(0, MAX_SLACK_TEXT) || '(no output)';
        const msg = `🔔 *Background update*\n${capped}`;
        void chat
          // No rating buttons here on purpose: this callback is re-registered per live turn,
          // so a background result that lands during a LATER turn would be attributed to that
          // later turn — a rating on it would land on the wrong turnId. Ratings come back
          // once onIdleResult carries the turn that actually launched the work.
          .post(mark(where), { kind: 'answer', markdown: msg })
          .catch((e) => log.error(`idle-notify ${key}: ${e instanceof Error ? e.message : String(e)}`));
      });
      // Download any inbound files into the sandbox first, then prepend a preamble naming their
      // paths so the agent Reads them. Best-effort: a failure here must not sink the whole turn.
      let prompt = question;
      if (attachments?.refs.length) {
        await working.phase('📎 Fetching attachments…');
        try {
          const { preamble, skipped } = await live.ingest(attachments.refs, attachments.bearer, turnId);
          if (preamble) prompt = `${preamble}\n\n${question}`;
          // Unusable files get a DETERMINISTIC reply in the thread — the preamble only tells
          // the agent, and whether the model relays a skip is up to it. Best-effort: a failed
          // notice must not sink the turn.
          if (skipped.length) {
            await chat
              .post(mark(where), { kind: 'text', text: skippedNotice(skipped) })
              .catch((e) => log.error(`skip notice ${turnId}: ${e instanceof Error ? e.message : String(e)}`));
          }
        } catch (e) {
          log.error(`ingest ${turnId}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      // The one line the session prompt cannot carry: this turn's outbox directory (outbox.ts).
      if (outboxOn(chat, where.conv)) prompt = `${outboxPreamble(turnId, live.filesRoot?.())}\n\n${prompt}`;
      await working.phase('🔎 Working…');
      // Wrap the agent turn in a Sentry span so turn latency shows up in performance (no-op
      // tracing when Sentry is off — startSpan still runs the callback).
      const answer = await Sentry.startSpan(
        { name: 'aven.turn', op: 'gen_ai.invoke_agent', attributes: { 'aven.project': project.slug } },
        () =>
          live.ask(
            prompt,
            (step) => {
              steps.push(step);
              working.tick();
            },
            ac.signal,
            opts?.onQuestion ?? makeOnQuestion(chat, channel, threadTs, ac.signal, (qid) => turnQs.add(qid), isHostProject(project) ? (user) => hostRefusal(key, project, user) === undefined : undefined),
            // Soft deadline reached: the turn continues to the hard cap — flip the working
            // message to the background card instead of erroring out. No extra thread
            // notice: the card says it, and the answer itself will arrive as a new message.
            working.goBackground,
            uuid,
          ),
      );
      persist(key, project.slug, live);
      if (live.contextLost()) {
        await chat
          .post(mark(where), {
            kind: 'text',
            text: '⚠️ Lost the previous session context (the sandbox was rebuilt) — starting fresh.',
          })
          .catch(() => {});
      }
      await working.settle(); // let any in-flight status tick land before the final "answered" update
      const capped = answer.slice(0, MAX_SLACK_TEXT) || '(no output)';
      // Follow-up buttons only in build channels (thread sessions), not
      // in the private /aven + DM Q&A paths where they would just be noise.
      const followUp = isThreadKey(key) ? { key, channel, threadTs } : undefined;
      const elapsedMs = Date.now() - start;
      const view: MessageView = {
        kind: 'answer',
        markdown: capped,
        opts: {
          followUp,
          trail: { turnId, steps: steps.length, elapsedMs },
          rate: { turnId, slug: project.slug, key },
        },
      };
      await working.deliver(view, '✅ Done — answer posted below');
      if (outboxOn(chat, where.conv)) await postOutbox(chat, mark(where), live, turnId);
      if (opts?.onAnswer) await opts.onAnswer(capped, session?.lastUsage()).catch(() => {});
      // Latch the flag the first turn whose answer carries a PR URL — the session panel
      // shows whether this thread has produced a PR.
      if (!store.getChat(key)?.prCreated && prUrls(capped).length)
        store.patchChat(key, project.slug, { prCreated: true });
      if (userMsg) {
        await chat.mark(userMsg, 'working', 'remove');
        await chat.mark(userMsg, 'done', 'add');
      }
      // Company brain (src/brain/): the answer is out and the message marked done — mirror the memory records this turn changed and
      // rebuild the project's index and lint. Never throws.
      await brainAfterTurn(live, project.slug, {
          turnId,
          key,
          by: opts?.routine ? 'routine' : opts?.origin ? 'agent' : opts?.automatic ? 'poller' : 'person',
          ...(opts?.asker ? { asker: opts.asker } : {}),
          question: prompt,
          answer: capped,
          ...(slackUrl ? { link: slackUrl } : {}),
          logAnswer: !isShadowKey(key) && !isPrivateKey(key) && !Object.keys(store.getMarks(key)).length,
        });
      // Session journal (sessionjournal.ts): what this turn added to the conversation's transcript goes to the host,
      // so the conversation can be resumed in a sandbox that was created anew. Never throws.
      await live.mirrorTranscript?.();
    } catch (err) {
      await working.settle(); // let any in-flight status tick land before the final canceled/error update
      outcome = ac.signal.aborted ? 'canceled' : 'error';
      if (ac.signal.aborted) {
        // Cancel always lands in place: the user just clicked ✖ on this very message.
        await chat.update(mark(status), { kind: 'text', text: '🚫 Canceled' });
        await clearEyes();
      } else {
        failure = err instanceof Error ? err.message : String(err);
        // A failure after the turn went background needs the same ping the answer gets —
        // an hour-old message rewriting itself to an error notifies nobody.
        await working.deliver({ kind: 'text', text: errText(err) }, '⚠️ Failed — details below');
        if (userMsg) {
          await chat.mark(userMsg, 'working', 'remove');
          await chat.mark(userMsg, 'failed', 'add');
        }
      }
    } finally {
      releaseSlot();
      if (shadowTurn) releaseShadowSlot();
      if (current.get(key)?.turnId === turnId) current.delete(key);
      deps.activity?.publish({ kind: 'turn', project: project.slug, state: 'ended', ...(outcome === 'error' ? { failed: true as const } : {}) });
      // Meter the turn (even canceled/errored ones — tokens may have burned before the
      // interrupt; a turn that died before sessionFor simply records no usage).
      usageLog.record({
        at: new Date().toISOString(),
        key,
        turnId,
        slug: project.slug,
        kind: 'turn',
        status: outcome,
        elapsedMs: Date.now() - start,
        usage: session?.lastUsage(),
        ...(opts?.routine ? { routineId: opts.routine.id, routineLabel: opts.routine.label } : {}),
        ...(opts?.origin ? { originSlug: opts.origin.slug, taskId: opts.origin.taskId, ...originUser(opts.origin.slug) } : {}),
      });
      // Settled either way (answer/cancel/error) — freeze the trail's clock and stop the
      // modal saying "still running". The steps stay: the answer rewrite would otherwise
      // erase the only record of HOW the answer was reached (the #1 trust complaint).
      trail.done = true;
      trail.elapsedMs = Date.now() - start;
      store.patchChat(key, project.slug, { inflight: undefined }); // turn settled — clear marker
      // No approval waits past its turn: the place goes, and a call still waiting is answered "not approved".
      if (askHere.get(key)?.turnId === turnId) askHere.delete(key);
      ended.abort();
      // Purge any question this turn left open (errored/timed out without an answer or
      // cancel) so its buttons don't linger as dead clicks.
      for (const qid of turnQs) {
        const entry = pendingQuestions.get(qid);
        if (entry && !entry.done) {
          entry.done = true;
          pendingQuestions.delete(qid);
          await chat
            .update({ conv: entry.channel, id: entry.ts }, { kind: 'text', text: '⌛ Question closed' })
            .catch(() => {});
        }
      }
      // Last: the caller's settle hook, once the answer/error is delivered and the state is
      // consistent (a routine records its outcome and may schedule its retry from here).
      if (opts?.onSettle) await opts.onSettle(outcome, failure).catch(() => {});
    }
  }

  // On startup, finalize any turn that was still "Working…" when the bot last stopped:
  // reattach to its command (still running, or finished during the downtime) and rewrite
  // its status message with the recovered result. Best-effort, per chat, never blocks.
  // Returns each chat's recovery promise keyed by conversation key, so resumeQueuedTurns
  // can hold a key's replays until its running turn has been recovered (else the replay
  // hits the still-busy session and errors).
  function resumeInflightTurns(driverFor: DriverFor): Map<string, Promise<void>> {
    // The person's message leaves `working` for the turn's outcome, as at the end of a live turn — else the mark
    // the first bot set stays forever. Best-effort: a mark that fails must not turn a delivered answer into the
    // "couldn't recover" notice. A record from before `msgTs` (or a turn nobody wrote) has nothing to mark.
    const settleMark = async (d: ChatDriver, inf: { channel: string; msgTs?: string }, outcome: 'done' | 'failed') => {
      if (!inf.msgTs) return;
      const userMsg = { conv: inf.channel, id: inf.msgTs };
      await d.mark(userMsg, 'working', 'remove').catch(() => {});
      await d.mark(userMsg, outcome, 'add').catch(() => {});
    };
    const recovering = new Map<string, Promise<void>>();
    for (const chat of store.allChats()) {
      const inf = chat.inflight;
      if (!inf) continue;
      // Interrupted while still PREPARING (the sandbox, the clone, the agent process — a phase that
      // can take minutes): no agent process ever existed, so there is nothing to reattach to. Say so
      // on the frozen status message and clear the marker — left alone, the message said "Preparing…"
      // forever and the record stayed in-flight forever (pruneChats skips in-flight records).
      if (!chat.sessionKey || !chat.cmdId) {
        if (isShadowKey(chat.threadTs)) {
          store.patchChat(chat.threadTs, chat.slug, { inflight: undefined });
          continue;
        }
        log.warn(`resume ${chat.threadTs}: the turn was interrupted before its session started — telling the thread`);
        const status: MsgRef = { conv: inf.channel, id: inf.statusTs, ...(inf.msgThreadTs ? { thread: inf.msgThreadTs } : {}) };
        recovering.set(
          chat.threadTs,
          (async () => {
            try {
              const d = driverForKey(driverFor, chat.threadTs);
              await d.update(status, { kind: 'text', text: '⚠️ The bot restarted while this turn was still being prepared — it never reached the agent. Send your message again.' });
              await settleMark(d, inf, 'failed');
            } catch (e) {
              log.error(`resume ${chat.threadTs}: ${e instanceof Error ? e.message : String(e)}`);
            } finally {
              store.patchChat(chat.threadTs, chat.slug, { inflight: undefined });
            }
          })(),
        );
        continue;
      }
      const project = resolveBySlug(reg.current, chat.slug);
      if (!project) {
        store.patchChat(chat.threadTs, chat.slug, { inflight: undefined });
        continue;
      }
      // The record's own workspace token finalizes its status message. A tenant with no
      // installation (uninstalled since) clears the marker — leaving it would make every
      // future boot retry forever (pruneChats skips inflight records).
      // A shadow conversation (agent-messaging D10) has no chat to finalize: its result goes to the
      // task's completion rule, and the turn is metered with the task's origin (recovery writes no
      // usage record for other turns).
      const shadow = isShadowKey(chat.threadTs) ? deps.shadow : undefined;
      if (shadow) {
        recovering.set(chat.threadTs, recoverShadow(chat.threadTs, project, inf.uuid, shadow));
        continue;
      }
      // Held until the recovery settled: the idle stop must not stop the sandbox under a turn it
      // is reattaching to (sandboxUse). Registered now, before the driver lookup can skip it.
      const held = hold(chat.threadTs, project.slug);
      let driver: ChatDriver;
      try {
        driver = driverForKey(driverFor, chat.threadTs); // the key names its surface and tenant
      } catch (e) {
        log.error(`resume ${chat.threadTs}: ${e instanceof Error ? e.message : String(e)}`);
        store.patchChat(chat.threadTs, chat.slug, { inflight: undefined });
        held.release();
        continue;
      }
      const status: MsgRef = { conv: inf.channel, id: inf.statusTs, ...(inf.msgThreadTs ? { thread: inf.msgThreadTs } : {}) };
      const where: ConvTarget = { conv: inf.channel, thread: inf.msgThreadTs };
      // The recovered turn continues the one the marker names, speaker included (session-authority D5): the marker
      // stays as it was, `inflight.speaker` with it, until the recovery settles and clears it. It does not enter
      // `current`: what the deliverer sees of a recovery (turnOn) stays as it was.
      // It is a turn of this process all the same: its own turn id (the old one's buttons died with the old bot), a
      // cancel (✖ Cancel, /aven cancel: the CLI is interrupted), a trail, and the working message a live turn has — the
      // steps from the restart on (the earlier ones died with the old process), the background card at the soft deadline.
      const turnId = `t${bootId}-${++turnSeq}`;
      const ac = new AbortController();
      running.set(turnId, ac);
      const ofKey = turnsByKey.get(chat.threadTs) ?? new Set<string>();
      ofKey.add(turnId);
      turnsByKey.set(chat.threadTs, ofKey);
      const trail = startTrail(turnId);
      // Its clock is the turn's own, not the recovery's: the elapsed time it shows is how long the person has waited.
      const start = Date.parse(inf.startedAt) || Date.now();
      const recovery = (async () => {
        const working = workingMessage(driver, status, where, turnId, trail.steps, '🔄 Reconnected after a restart — recovering this turn…', start);
        try {
          await working.phase('🔄 Reconnected after a restart — recovering this turn…');
          const cs = await sessionFor(chat.threadTs, project, undefined, { outbox: outboxOn(driver, where.conv) });
          const r = await cs.adoptInflight(
            (step) => {
              trail.steps.push(step);
              working.tick();
            },
            working.goBackground,
            inf.uuid, // with the message ledger: settle only on this turn's own result
            ac.signal,
          );
          persist(chat.threadTs, project.slug, cs);
          await working.settle();
          // Only the adoption's own `canceled`: a cancel that came too late (the result was already in the snapshot, or
          // arrived as it was pressed) leaves the answer to be delivered.
          if (r.status === 'canceled') {
            // Cancel lands in place, as a live turn's does: the person just clicked ✖ on this very message.
            await driver.update(status, { kind: 'text', text: '🚫 Canceled' }).catch(() => {});
            if (inf.msgTs) await driver.mark({ conv: inf.channel, id: inf.msgTs }, 'working', 'remove').catch(() => {});
          } else if (r.ok) {
            const capped = r.text.slice(0, MAX_SLACK_TEXT) || '(no output)';
            await working.deliver(
              { kind: 'answer', markdown: capped, opts: { trail: { turnId, steps: trail.steps.length, elapsedMs: Date.now() - start } } },
              '✅ Done — answer posted below',
            );
            // What the agent saved in the turn's outbox follows the recovered answer as it would the live one
            // (a record from before this field has no turn id: nothing to look for).
            if (inf.turnId && outboxOn(driver, where.conv)) {
              const marked = Object.keys(store.getMarks(chat.threadTs)).length > 0;
              await postOutbox(driver, { ...where, ...(marked ? { marked: true as const } : {}) }, cs, inf.turnId);
            }
            // A recovered turn may have opened the PR — latch so the session panel reflects it.
            if (!chat.prCreated && prUrls(capped).length)
              store.patchChat(chat.threadTs, project.slug, { prCreated: true });
            await settleMark(driver, inf, 'done');
            // A recovered answer may be the last one before a rebuild. The marker
            // omits the original question and its privacy context, so log uses only.
            await brainAfterTurn(cs, project.slug, {
              turnId: inf.turnId ?? turnId, key: chat.threadTs, by: inf.speaker ? 'person' : 'agent',
              question: '', answer: '', logAnswer: false,
            });
            await cs.mirrorTranscript?.();
          } else {
            // A Codex turn's error is worded for the person (a usage limit, a refused login, a message that never
            // reached the agent: codex.ts codexFailureText, codexSession.ts NEVER_REACHED): say it, not only the status.
            const why = project.agent === 'codex' && r.status === 'error' && r.text !== '(no output)' ? ` — ${r.text.slice(0, 800).replace(/\.\s*$/, '')}` : '';
            await working.deliver(
              {
                kind: 'text',
                text: `⚠️ The bot restarted mid-turn and couldn't recover the live result (${r.status})${why}. The work may have finished in the thread or a PR — send a new message to continue.`,
              },
              '⚠️ Failed — details below',
            );
            await settleMark(driver, inf, 'failed');
          }
        } catch (e) {
          // A recovery failure was previously swallowed (user saw a warning, Sentry saw
          // nothing). Raise an issue so lost turns are visible in ops.
          log.error(`resume ${chat.threadTs}: ${e instanceof Error ? e.message : String(e)}`);
          captureError(e, { subsystem: 'resume', thread: chat.threadTs, slug: chat.slug });
          await working.settle();
          await working
            .deliver({ kind: 'text', text: "⚠️ The bot restarted mid-turn; couldn't recover this status. Send a new message to continue." }, '⚠️ Failed — details below')
            .catch(() => {});
          await settleMark(driver, inf, 'failed');
        } finally {
          trail.done = true;
          trail.elapsedMs = Date.now() - start;
          running.delete(turnId);
          ofKey.delete(turnId);
          if (!ofKey.size && turnsByKey.get(chat.threadTs) === ofKey) turnsByKey.delete(chat.threadTs);
          store.patchChat(chat.threadTs, chat.slug, { inflight: undefined });
          held.release();
        }
      })();
      recovering.set(chat.threadTs, recovery);
      // The recovery is the conversation's running turn: it heads the key's queue, so a message sent
      // meanwhile waits behind it ("In queue") instead of reaching the still-busy session and failing
      // with "busy — try again", and everything that asks whether the key has a turn in flight (/aven
      // status, the pollers, the deliverer) sees it. Recovered turns of long work run for many minutes.
      const queuedRecovery = recovery.catch(() => {});
      queues.set(chat.threadTs, queuedRecovery);
      void queuedRecovery.finally(() => {
        if (queues.get(chat.threadTs) === queuedRecovery) queues.delete(chat.threadTs);
      });
    }
    return recovering;
  }

  async function recoverShadow(key: string, project: ProjectConfig, uuid: string | undefined, shadow: NonNullable<TurnDeps['shadow']>): Promise<void> {
    const held = hold(key, project.slug); // synchronous: before resumeInflightTurns returns (sandboxUse)
    const start = Date.now();
    let r: { ok: boolean; status: string; text: string } = { ok: false, status: 'error', text: '' };
    let cs: ChatSession | undefined;
    try {
      cs = await sessionFor(key, project);
      r = await cs.adoptInflight(undefined, undefined, uuid);
      persist(key, project.slug, cs);
    } catch (e) {
      log.error(`resume ${key}: ${e instanceof Error ? e.message : String(e)}`);
      captureError(e, { subsystem: 'resume', thread: key, slug: project.slug });
      r = { ok: false, status: 'error', text: e instanceof Error ? e.message : String(e) };
    } finally {
      store.patchChat(key, project.slug, { inflight: undefined });
      held.release();
    }
    const origin = shadow.opts(key)?.origin;
    usageLog.record({
      at: new Date().toISOString(),
      key,
      slug: project.slug,
      kind: 'turn',
      status: r.ok ? 'ok' : r.status === 'canceled' ? 'canceled' : 'error',
      elapsedMs: Date.now() - start,
      usage: cs?.lastUsage(),
      ...(origin ? { originSlug: origin.slug, taskId: origin.taskId, ...originUser(origin.slug) } : {}),
    });
    await shadow.recovered(key, r).catch((e) => log.error(`resume ${key}: ${e instanceof Error ? e.message : String(e)}`));
  }

  // Replay the journaled turns that were still QUEUED (accepted, never started) at the
  // last stop — the one class of turn that used to vanish silently, leaving its "In
  // queue…" message frozen. Plain turns re-run automatically; turns that carried
  // attachments can't be reconstructed,
  // so their status message quotes the question and asks for a resend — visibly lost
  // beats silently lost. Keys are processed sequentially (preserving enqueue order),
  // after any inflight recovery on the same key has settled.
  function resumeQueuedTurns(driverFor: DriverFor, recovering: Map<string, Promise<void>>): void {
    const pending = journal.drain();
    const byKey = new Map<string, typeof pending>();
    for (const e of pending) {
      // The turn that STARTED before the restart may appear in BOTH stores if the crash
      // hit the tiny inflight-then-retire-journal overlap — inflight recovery owns it.
      if (store.getChat(e.key)?.inflight?.statusTs === e.statusTs) continue;
      const list = byKey.get(e.key) ?? [];
      list.push(e);
      byKey.set(e.key, list);
    }
    for (const [key, entries] of byKey) {
      void (async () => {
        // A shadow recovery is not in its key's queue: the replays wait for it here. A chat recovery heads the queue
        // (resumeInflightTurns), so a chat replay takes its place behind it at once — ahead of a message sent while the
        // recovery runs, which would otherwise run before the older queued ones.
        if (isShadowKey(key)) await recovering.get(key)?.catch(() => {});
        for (const e of entries) {
          const project = resolveBySlug(reg.current, e.slug);
          // A queued shadow turn (agent-messaging D10) replays through the shadow driver with the
          // options its task record gives back (callbacks, origin); a task that ended has none.
          if (isShadowKey(e.key) && deps.shadow) {
            const opts = deps.shadow.opts(e.key);
            if (!project || !opts) {
              log.info(`replay ${e.turnId}: the task of ${e.key} ended — not replayed`);
              continue;
            }
            try {
              await liveTurn(deps.shadow.driver, e.channel, e.msgTs, e.threadTs, e.key, project, e.question, undefined, opts);
            } catch (err) {
              log.error(`replay ${e.turnId}: ${err instanceof Error ? err.message : String(err)}`);
            }
            continue;
          }
          // Pre-liveTurn tenant check (skip, not throw): a replay for an uninstalled
          // workspace has no token to even rewrite its status message with.
          let driver: ChatDriver;
          try {
            driver = driverForKey(driverFor, e.key);
          } catch (err) {
            log.error(`replay ${e.turnId}: ${err instanceof Error ? err.message : String(err)}`);
            continue;
          }
          try {
            const status = { conv: e.channel, id: e.statusTs };
            if (project && e.plain) {
              await driver
                .update(status, { kind: 'text', text: '🔄 The bot restarted before this turn could start — rerunning it below.' })
                .catch(() => {});
              // Awaiting its acceptance (its place in the key's queue) keeps this key's replays in the order the
              // queue would have run them in; the queue runs them, one after another. The replay is its speaker's
              // turn, as the queued one was (a line of an older release names none).
              await new Promise<void>((accepted) => {
                liveTurn(driver, e.channel, e.msgTs, e.threadTs, e.key, project, e.question, undefined, { ...(e.speaker ? { asker: e.speaker } : {}), onAccepted: accepted })
                  .catch((err: unknown) => {
                    log.error(`replay ${e.turnId}: ${err instanceof Error ? err.message : String(err)}`);
                    captureError(err, { subsystem: 'replay', key: e.key, slug: e.slug });
                  })
                  .finally(accepted); // a turn refused before its acceptance must not hold the next one
              });
            } else {
              const why = project
                ? "its attachments/context can't be replayed"
                : 'its project is no longer configured';
              await driver
                .update(status, {
                  kind: 'text',
                  text: `⚠️ The bot restarted before this message was processed and ${why} — please resend it:\n> ${e.question.slice(0, 500)}`,
                })
                .catch(() => {});
            }
          } catch (err) {
            log.error(`replay ${e.turnId}: ${err instanceof Error ? err.message : String(err)}`);
            captureError(err, { subsystem: 'replay', key: e.key, slug: e.slug });
          }
        }
      })();
    }
  }

  // ── the idle stop (OpenSpec sandbox-idle-stop, design D4/D7) ───────────────────────────────
  // Pulled by the sweep each time it decides (never pushed as leases: a release that never comes
  // cannot pin a sandbox, and the engine stays the one owner of turn state).
  function sandboxUse(slug: string): SandboxUse {
    const now = clock();
    let stale = false;
    for (const h of holds.values()) {
      if (h.slug !== slug) continue;
      if (now - h.since < TURN_CAP_MS + STALE_HOLD_MARGIN_MS) return { held: true };
      stale = true;
    }
    let background = false;
    let injected = false;
    let selfTurn = false;
    let wakeupDueAt: number | undefined; // the CLI's own due time: wall clock, epoch ms
    const cut: string[] = [];
    for (const [key, e] of live) {
      if (e.slug !== slug) continue;
      const st = e.chat.idleState();
      background ||= st.background > 0;
      injected ||= st.injected > 0;
      selfTurn ||= st.selfTurn;
      if (st.wakeupDueAt !== undefined) wakeupDueAt = Math.max(wakeupDueAt ?? 0, st.wakeupDueAt);
      if (stopCutWork(st)) cut.push(key);
    }
    const lingering = background ? 'background' : injected ? 'injected' : selfTurn ? 'self-turn' : stale ? 'stale-hold' : undefined;
    return {
      held: false,
      ...(lingering ? { lingering } : {}),
      ...(wakeupDueAt !== undefined ? { wakeupInMs: wakeupDueAt - Date.now() } : {}),
      ...(cut.length ? { cut } : {}),
    };
  }

  // Under the stopped sandbox's lock, in this order: every live session of the project ends its
  // process in memory (no sandbox call; it stays in the live map, so the next turn only reopens
  // with --resume), then the stored coordinates go in one write (a restart must not reattach by
  // pid). A conversation whose background work or self-started turn the stop cut short — `cut`, as
  // the stop's re-check read it while the processes still ran — hears it once, whether or not its
  // log stream's end has marked its process ended already; except a shadow conversation, whose
  // idle-notify target is its task's completion rule.
  function sandboxStopped(slug: string, idleMinutes: number, cut: readonly string[]): void {
    const notice =
      `⏹ The sandbox was stopped after ${idleMinutes} min without activity — the background work still running ` +
      'in this conversation ended with it. Ask me to run it again if you still need the result.';
    for (const [key, e] of live) {
      if (e.slug !== slug) continue;
      try {
        e.chat.processEnded(cut.includes(key) && !isShadowKey(key) ? notice : undefined);
      } catch (err) {
        log.warn(`idle stop: ending ${key}'s process failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    try {
      store.forgetSessionProcesses(slug);
    } catch (err) {
      log.warn(`idle stop: forgetting ${slug}'s session processes failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    liveTurn,
    runAsk,
    hostRefusal: (key, project, asker) => hostRefusal(key, project, asker),
    sessionFor,
    persist,
    cancel: (turnId) => running.get(turnId)?.abort(),
    hasKey: (key) => queues.has(key),
    hasLive: (key) => live.has(key),
    activeKeys: () => [...queues.keys()],
    busyProjects: () => [...new Set([...current.keys(), ...askRunning].map(slugForKey).filter((s): s is string => s !== undefined).concat([...backgroundWork.values()]))],
    background,
    runningCount: () => running.size + backgroundWork.size,
    claudeQuota: () => rateLimits.latest(),
    quotaTracked: () => quotaTracked,
    projectBusy,
    slugForKey,
    restartSession,
    turnOn: (key) => current.get(key),
    noteInjection: (key) => {
      const c = current.get(key);
      if (c) c.injected++;
    },
    liveSession: (key) => live.get(key)?.chat,
    isAsk: (key) => asking.has(key),
    cancelKey: (key) => {
      for (const turnId of turnsByKey.get(key) ?? []) running.get(turnId)?.abort();
    },
    closeSession: async (key) => {
      const s = live.get(key)?.chat;
      live.delete(key);
      await s?.close().catch(() => {});
    },
    retireSession: async (key, slug) => {
      const s = live.get(key)?.chat;
      live.delete(key);
      await s?.close().catch(() => {});
      store.patchChat(key, slug, { sessionKey: undefined, cmdId: undefined }); // the sessionId stays: the next turn resumes
    },
    resumeInflightTurns,
    resumeQueuedTurns,
    sandboxUse,
    sandboxStopped,
    trail: (turnId) => trails.get(turnId),
    usageReport: (days) => {
      const window = days * 24 * 3600_000;
      const records = usageLog.read(window);
      const cost = usageSummaryText(
        aggregateUsage(records, 'slug'),
        aggregateUsage(records, 'team'),
        days,
        aggregateUsage(records, 'routine'), // empty until the scheduler stamps routine turns
      );
      // Only live turns can be rated (tidies and /aven asks post no message), so they are
      // the honest denominator for coverage.
      const rateable = records.filter((r) => r.kind === 'turn').length;
      const value = feedbackSummaryText(joinUsage(feedbackLog.read(window), records), rateable, days);
      return `${cost}\n\n${value}`;
    },
    recordFeedback: (rec) => {
      feedbackLog.record(rec);
      return tallyFor(feedbackLog.forTurn(rec.turnId));
    },
    questions: {
      // A risky call's approval is answered through `answerApproval` alone: the agent questions' path neither finds it
      // nor marks its card expired, so a click that reached that path anyway changes nothing.
      get: (qid) => {
        const e = pendingQuestions.get(qid);
        return e?.approval ? undefined : e;
      },
      isCompleted: (qid) => completedQuestions.has(qid) || pendingQuestions.get(qid)?.approval !== undefined,
      answeredAll,
      finalize: finalizeQuestion,
      answerApproval,
    },
  };
}
