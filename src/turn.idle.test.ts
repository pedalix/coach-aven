// The turn engine's side of the idle stop (OpenSpec sandbox-idle-stop, design D4/D7): what holds a
// project's sandbox, what lingers, and what a stop does to the live sessions — over the real engine
// with a scripted session factory and a no-op chat driver (no Slack, no sandbox). At the end, over the
// same harness: a session's owner and a turn's speaker (OpenSpec session-authority, tasks 3.1, 3.2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Config } from './config.js';
import { Store } from './state.js';
import { QueueJournal } from './queuejournal.js';
import { UsageLog } from './metering.js';
import { FeedbackLog } from './feedback.js';
import type { ProjectConfig, RegistryRef } from './projects.js';
import { endStoppedSession, type ChatSession, type openChat } from './tasks.js';
import { ClaudeSession, type SessionIdleState } from './claudeSession.js';
import type { SandboxHandle } from './driver.js';
import type { ChatAction, ChatDriver, ChatMessage, ConvTarget } from './chat/driver.js';
import type { MessageView } from './chat/views.js';
import type { ChatDriverName } from './chat/drivers.js';
import { createTurnEngine, personOfKey, turnSpeaker, type TurnOpts } from './turn.js';
import { keyFor } from './chat/surfaces.js';
import { createChannels } from './channels.js';
import { createActorGate } from './chat/core/gates.js';
import { createInteractions } from './chat/core/interactions.js';
import { createMessages } from './chat/core/messages.js';
import { createIdleSweep, SandboxActivity, STALE_HOLD_MARGIN_MS } from './idlestop.js';

const ALPHA = { slug: 'alpha', repos: ['Org/alpha'] } as ProjectConfig;
const BETA = { slug: 'beta', repos: ['Org/beta'] } as ProjectConfig;
const SHOP = { slug: 'shop', repos: ['Harbor/shop'], slackChannel: 'C0SHOP' } as ProjectConfig;
const reg = { current: { projects: [ALPHA, BETA, SHOP] } } as unknown as RegistryRef;
const cfg = { sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 30 } } as unknown as Config;
const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

// A gate a scripted step waits on.
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

interface FakeSession {
  slug: string;
  state: SessionIdleState;
  ended: (string | undefined)[];
  asks: number;
}

// `surface`: the installation's default chat surface (session-authority D5: it names the owners); `emitOpen`: the session
// reports its process as the real one does (tasks.ts onOpen).
function harness(o: { journals?: Pick<ChatSession, 'mirrorMemory' | 'mirrorTranscript'>; ask?: (s: FakeSession, ctx: { onQuestion?: (q: never[]) => Promise<unknown>; prompt: string }) => Promise<string>; adopt?: (signal?: AbortSignal) => Promise<{ ok: boolean; status: string; text: string }>; seed?: (store: Store) => void; clock?: () => number; open?: typeof openChat; surface?: ChatDriverName; emitOpen?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-idle-'));
  const store = new Store(join(dir, 'state.json'));
  o.seed?.(store);
  const sessions: FakeSession[] = [];
  const scripted = (async (_cfg: unknown, _store: unknown, opts: { slug: string; onOpen?: (info: { sessionKey: string; cmdId: string; ledger: boolean }) => void }) => {
    const s: FakeSession = { slug: opts.slug, state: { background: 0, injected: 0, selfTurn: false }, ended: [], asks: 0 };
    sessions.push(s);
    if (o.emitOpen) opts.onOpen?.({ sessionKey: 'claude-sess-1-1', cmdId: '41', ledger: false });
    const chat: ChatSession = {
      ...o.journals,
      ask: async (p, _step, _signal, onQuestion) => {
        s.asks++;
        return o.ask ? o.ask(s, { onQuestion: onQuestion as never, prompt: p }) : 'Done.';
      },
      sessionId: () => 'sess-1',
      attachInfo: () => ({ sessionKey: 'claude-sess-1-1', cmdId: '41' }),
      adoptInflight: async (_step, _long, _uuid, signal) => (o.adopt ? o.adopt(signal) : { ok: true, status: 'ok', text: 'Recovered.' }),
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
      idleState: () => s.state,
      processEnded: (notice) => void s.ended.push(notice),
    };
    return chat;
  }) as unknown as typeof openChat;
  const journal = new QueueJournal(join(dir, 'queue.jsonl'));
  const engine = createTurnEngine(cfg, store, reg, {
    openChat: o.open ?? scripted,
    journal,
    usageLog: new UsageLog(join(dir, 'usage')),
    feedbackLog: new FeedbackLog(join(dir, 'feedback')),
    ...(o.clock ? { clock: o.clock } : {}),
    ...(o.surface ? { surface: o.surface } : {}),
  });
  return { engine, store, sessions, journal, queueFile: join(dir, 'queue.jsonl') };
}

function chatDriver(o: { markGate?: Promise<void>; posts?: { to: ConvTarget; view: MessageView }[] } = {}): ChatDriver {
  let n = 0;
  return {
    post: async (to: ConvTarget, view: MessageView) => {
      o.posts?.push({ to, view });
      return { conv: to.conv, id: `1700000000.${String(++n).padStart(6, '0')}` };
    },
    update: async () => {},
    mark: async () => {
      if (o.markGate) await o.markGate;
    },
    permalink: async () => undefined,
  } as unknown as ChatDriver;
}

test('holds — from the first instant a message is accepted, while it runs, until it settles; per project', async () => {
  const run = gate();
  const { engine } = harness({ ask: async () => (await run.wait, 'Done.') });
  const ack = gate();
  const turn = engine.liveTurn(chatDriver({ markGate: ack.wait }), 'C1', '1700000000.000001', '1700000000.000001', 'thread:1700000000.000001', ALPHA, 'hello');
  assert.deepEqual(engine.sandboxUse('alpha'), { held: true }, 'held while the message is still being acknowledged');
  assert.deepEqual(engine.sandboxUse('beta'), { held: false });
  ack.open();
  await flush();
  assert.deepEqual(engine.sandboxUse('alpha'), { held: true }, 'running');
  run.open();
  await turn;
  assert.deepEqual(engine.sandboxUse('alpha'), { held: false }, 'released when it settled');
});

test('holds — the first turn of a new thread waiting for a free slot holds its own project (no chat record yet)', async () => {
  const prev = process.env.TURN_MAX_CONCURRENT;
  process.env.TURN_MAX_CONCURRENT = '1';
  try {
    const run = gate();
    const { engine, store } = harness({ ask: async (s) => (s.slug === 'alpha' ? (await run.wait, 'A') : 'B') });
    const a = engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000001', 'thread:1700000000.000001', ALPHA, 'busy');
    await flush();
    const b = engine.liveTurn(chatDriver(), 'C2', undefined, '1700000000.000009', 'thread:1700000000.000009', BETA, 'waits');
    try {
      await flush();
      // The turn waits for the slot before doTurn writes its chat record: nothing else can place it.
      assert.equal(store.getChat('thread:1700000000.000009'), undefined);
      assert.equal(engine.slugForKey('thread:1700000000.000009'), undefined);
      assert.equal(engine.projectBusy('beta'), false);
      assert.deepEqual(engine.sandboxUse('beta'), { held: true }, 'its hold carries the project');
    } finally {
      run.open();
    }
    await Promise.all([a, b]);
    assert.deepEqual(engine.sandboxUse('alpha'), { held: false });
    assert.deepEqual(engine.sandboxUse('beta'), { held: false });
  } finally {
    if (prev === undefined) delete process.env.TURN_MAX_CONCURRENT;
    else process.env.TURN_MAX_CONCURRENT = prev;
  }
});

test('holds — an agent question nobody answers holds; a one-off ask holds; a restart recovery holds until it settled', async () => {
  const answered = gate();
  const { engine } = harness({
    ask: async (_s, ctx) => {
      void ctx.onQuestion?.([]).catch(() => {});
      await answered.wait;
      return 'ok';
    },
  });
  const t = engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000001', 'thread:1700000000.000001', ALPHA, 'ask me');
  await flush();
  assert.deepEqual(engine.sandboxUse('alpha'), { held: true });
  answered.open();
  await t;

  const askRun = gate();
  const h2 = harness({ ask: async () => (await askRun.wait, 'answer') });
  const ask = h2.engine.runAsk('cmd:U1:beta', BETA, 'q');
  assert.deepEqual(h2.engine.sandboxUse('beta'), { held: true }, 'a one-off ask (or a tidy)');
  askRun.open();
  await ask;
  assert.deepEqual(h2.engine.sandboxUse('beta'), { held: false });

  const adopted = gate();
  const h3 = harness({
    adopt: async () => (await adopted.wait, { ok: true, status: 'ok', text: 'Recovered.' }),
    seed: (store) =>
      store.patchChat('thread:1700000000.000005', 'alpha', {
        sessionId: 's',
        sessionKey: 'claude-sess-1-1',
        cmdId: '41',
        inflight: { channel: 'C1', statusTs: '1700000000.000006', startedAt: '2026-10-19T00:00:00Z' },
      }),
  });
  const recovering = h3.engine.resumeInflightTurns(() => chatDriver());
  assert.deepEqual(h3.engine.sandboxUse('alpha'), { held: true }, 'held before the recovery even opened its session');
  adopted.open();
  await recovering.get('thread:1700000000.000005');
  assert.deepEqual(h3.engine.sandboxUse('alpha'), { held: false });
});

test('a message sent while a restart recovers its conversation\'s turn waits in the queue behind it, not "busy"', async () => {
  const adopted = gate();
  const KEY = 'thread:1700000000.000005';
  const h = harness({
    adopt: async () => (await adopted.wait, { ok: true, status: 'ok', text: 'Recovered.' }),
    seed: (store) =>
      store.patchChat(KEY, 'alpha', {
        sessionId: 's',
        sessionKey: 'claude-sess-1-1',
        cmdId: '41',
        inflight: { channel: 'C1', statusTs: '1700000000.000006', startedAt: '2026-10-19T00:00:00Z' },
      }),
  });
  const recovering = h.engine.resumeInflightTurns(() => chatDriver());
  assert.equal(h.engine.hasKey(KEY), true, 'the recovery is the key\'s turn in flight');
  const posts: { to: ConvTarget; view: MessageView }[] = [];
  const next = h.engine.liveTurn(chatDriver({ posts }), 'C1', undefined, '1700000000.000005', KEY, ALPHA, 'how is it going?');
  await flush();
  assert.equal((posts[0]?.view as { queued?: boolean }).queued, true, 'posted as queued');
  assert.equal(h.sessions.reduce((n, s) => n + s.asks, 0), 0, 'not sent to the session the recovery holds');
  adopted.open();
  await recovering.get(KEY);
  await next;
  assert.equal(h.sessions.reduce((n, s) => n + s.asks, 0), 1, 'sent once the recovery settled');
  assert.equal(h.engine.hasKey(KEY), false);
});

test('a turn a restart recovers has a working message with ✖ Cancel: the cancel interrupts it, and the message queued behind it runs', async () => {
  const KEY = 'thread:1700000000.000005';
  const h = harness({
    // The adopted turn runs until it is canceled, as a long one does.
    adopt: (signal) => new Promise((resolve) => signal?.addEventListener('abort', () => resolve({ ok: false, status: 'canceled', text: '' }), { once: true })),
    seed: (store) =>
      store.patchChat(KEY, 'alpha', {
        sessionId: 's',
        sessionKey: 'claude-sess-1-1',
        cmdId: '41',
        inflight: { channel: 'C1', statusTs: '1700000000.000006', startedAt: '2026-10-19T00:00:00Z' },
      }),
  });
  const updates: { id: string; view: MessageView }[] = [];
  const driver: ChatDriver = { ...chatDriver(), update: async (ref: { id: string }, view: MessageView) => void updates.push({ id: ref.id, view }) } as ChatDriver;
  const recovering = h.engine.resumeInflightTurns(() => driver);
  await flush();
  const working = updates.find((u) => u.view.kind === 'status')?.view as { kind: 'status'; turnId: string } | undefined;
  assert.ok(working, 'the recovered turn\'s message is a working message (its ✖ Cancel and 🧭 Show steps carry its turn id)');
  const next = h.engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000005', KEY, ALPHA, 'stop and do this instead');
  await flush();
  assert.equal(h.sessions.reduce((n, s) => n + s.asks, 0), 0, 'queued behind the recovered turn');
  h.engine.cancel(working!.turnId);
  await recovering.get(KEY);
  assert.deepEqual(updates.at(-1), { id: '1700000000.000006', view: { kind: 'text', text: '🚫 Canceled' } });
  await next;
  assert.equal(h.sessions.reduce((n, s) => n + s.asks, 0), 1, 'the queued message ran once the recovered turn was canceled');
});

test('a message sent during a recovery runs after the messages that were already queued at the restart, in the order written', async () => {
  const adopted = gate();
  const KEY = 'thread:1700000000.000005';
  const order: string[] = [];
  const h = harness({
    adopt: async () => (await adopted.wait, { ok: true, status: 'ok', text: 'Recovered.' }),
    ask: async (_s, ctx) => (order.push(ctx.prompt), 'ok'),
    seed: (store) =>
      store.patchChat(KEY, 'alpha', {
        sessionId: 's',
        sessionKey: 'claude-sess-1-1',
        cmdId: '41',
        inflight: { channel: 'C1', statusTs: '1700000000.000006', startedAt: '2026-10-19T00:00:00Z' },
      }),
  });
  h.journal.add({ turnId: 'tq-1', key: KEY, slug: 'alpha', channel: 'C1', statusTs: '1700000000.000008', threadTs: '1700000000.000005', msgTs: '1700000000.000007', question: 'queued before the restart', plain: true });
  const recovering = h.engine.resumeInflightTurns(() => chatDriver());
  h.engine.resumeQueuedTurns(() => chatDriver(), recovering);
  await flush();
  const later = h.engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000005', KEY, ALPHA, 'sent during the recovery');
  await flush();
  adopted.open();
  await later;
  assert.deepEqual(order, ['queued before the restart', 'sent during the recovery']);
});

test('a cancel that comes too late leaves a recovered answer to be delivered: the turn had already ended while the bot was down', async () => {
  const KEY = 'thread:1700000000.000005';
  const opened = gate();
  const h = harness({
    // The result is in the snapshot: adoptInflight hands it back whatever the signal says.
    adopt: async () => (await opened.wait, { ok: true, status: 'ok', text: 'Recovered.' }),
    seed: (store) =>
      store.patchChat(KEY, 'alpha', {
        sessionId: 's',
        sessionKey: 'claude-sess-1-1',
        cmdId: '41',
        inflight: { channel: 'C1', statusTs: '1700000000.000006', startedAt: '2026-10-19T00:00:00Z' },
      }),
  });
  const updates: MessageView[] = [];
  const driver: ChatDriver = { ...chatDriver(), update: async (_ref: unknown, view: MessageView) => void updates.push(view) } as ChatDriver;
  const recovering = h.engine.resumeInflightTurns(() => driver);
  await flush();
  h.engine.cancel((updates.find((v) => v.kind === 'status') as { turnId: string }).turnId);
  opened.open();
  await recovering.get(KEY);
  assert.equal(updates.at(-1)?.kind, 'answer', 'the answer, not "Canceled"');
});

test('holds — a hold older than the turn hard cap plus the margin stops holding: it lingers as a stale hold', async () => {
  let now = 1_000_000; // the idle stop's monotonic clock
  const hang = gate();
  const { engine } = harness({ ask: async () => (await hang.wait, 'late'), clock: () => now });
  const turn = engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000001', 'thread:1700000000.000001', ALPHA, 'hang');
  await flush();
  now += 60 * 60_000 + STALE_HOLD_MARGIN_MS - 1000;
  assert.deepEqual(engine.sandboxUse('alpha'), { held: true });
  now += 2000;
  assert.deepEqual(engine.sandboxUse('alpha'), { held: false, lingering: 'stale-hold' });
  hang.open();
  await turn;
  assert.deepEqual(engine.sandboxUse('alpha'), { held: false });
});

test('holds — measured on the monotonic clock: a wall-clock jump during a turn (a laptop that slept for hours) leaves its hold a hold', async (t) => {
  const hang = gate();
  const { engine } = harness({ ask: async () => (await hang.wait, 'late') }); // the real clock (monoNow)
  const turn = engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000001', 'thread:1700000000.000001', ALPHA, 'long');
  await flush();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3 * 60 * 60_000 }); // the watchdog's timers did not see these hours either
  assert.deepEqual(engine.sandboxUse('alpha'), { held: true });
  t.mock.timers.reset();
  hang.open();
  await turn;
});

test('lingering — background tasks, an unanswered injected message, a turn of the CLI\'s own; the latest wakeup of the project; who a stop would cut short', async (t) => {
  const { engine, sessions } = harness();
  await engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000001', 'thread:1700000000.000001', ALPHA, 'one');
  await engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000002', 'thread:1700000000.000002', ALPHA, 'two');
  await engine.liveTurn(chatDriver(), 'C2', undefined, '1700000000.000003', 'thread:1700000000.000003', BETA, 'three');
  const [a1, a2, b1] = sessions;
  assert.deepEqual(engine.sandboxUse('alpha'), { held: false });
  a1!.state = { background: 0, injected: 0, selfTurn: true };
  assert.deepEqual(engine.sandboxUse('alpha'), { held: false, lingering: 'self-turn', cut: ['thread:1700000000.000001'] });
  a2!.state = { background: 0, injected: 1, selfTurn: false };
  // An unanswered injected message lingers but is not cut work: the deliverer sends it again as a turn.
  assert.deepEqual(engine.sandboxUse('alpha'), { held: false, lingering: 'injected', cut: ['thread:1700000000.000001'] }, 'injected outranks a self-started turn');
  // A wakeup's due time is the CLI's, on the wall clock: the rule gets how far away it is.
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  a1!.state = { background: 2, injected: 0, selfTurn: false, wakeupDueAt: 5_000 };
  a2!.state = { background: 0, injected: 0, selfTurn: false, wakeupDueAt: 9_000 };
  b1!.state = { background: 1, injected: 0, selfTurn: false, wakeupDueAt: 99_000 };
  assert.deepEqual(engine.sandboxUse('alpha'), { held: false, lingering: 'background', wakeupInMs: 8_000, cut: ['thread:1700000000.000001'] }, 'only alpha\'s sessions, the latest wakeup');
  t.mock.timers.tick(10_000);
  assert.equal(engine.sandboxUse('alpha').wakeupInMs, -2_000, 'past due: negative (the rule waits two more minutes)');
});

test('sandboxStopped — ends every live session of that project, the notice only where the re-check found cut work and never in a shadow conversation, coordinates forgotten; the next turn asks the same session', async () => {
  const { engine, store, sessions } = harness();
  await engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000001', 'thread:1700000000.000001', ALPHA, 'one');
  await engine.liveTurn(chatDriver(), 'C9', undefined, undefined, 'a2a:northwind:0123456789abcdef01234567:alpha', ALPHA, 'shadow');
  await engine.liveTurn(chatDriver(), 'C2', undefined, '1700000000.000003', 'thread:1700000000.000003', BETA, 'three');
  await engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000004', 'thread:1700000000.000004', ALPHA, 'quiet');
  assert.equal(store.getChat('thread:1700000000.000001')?.cmdId, '41');
  const [a, shadow, b, quiet] = sessions;
  a!.state = { background: 1, injected: 0, selfTurn: false };
  shadow!.state = { background: 0, injected: 0, selfTurn: true };
  const { cut } = engine.sandboxUse('alpha'); // the stop's re-check, while the processes still run
  assert.deepEqual(cut, ['thread:1700000000.000001', 'a2a:northwind:0123456789abcdef01234567:alpha']);
  // The stop: the log streams' end may have cleared every session's state before the handler runs.
  for (const s of sessions) s.state = { background: 0, injected: 0, selfTurn: false };
  engine.sandboxStopped('alpha', 61, cut!);
  assert.equal(a!.ended.length, 1);
  assert.match(a!.ended[0]!, /^⏹ The sandbox was stopped after 61 min without activity — the background work still running in this conversation ended with it\./);
  assert.deepEqual(quiet!.ended, [undefined], 'ended too, without a word: nothing ran there');
  assert.deepEqual(shadow!.ended, [undefined], 'a shadow conversation: its idle target is the task\'s completion rule');
  assert.deepEqual(b!.ended, [], 'another project is untouched');
  assert.equal(store.getChat('thread:1700000000.000001')?.cmdId, undefined, 'no reattach by pid after a restart');
  assert.equal(store.getChat('thread:1700000000.000001')?.sessionId, 'sess-1', 'the conversation resumes');
  assert.equal(store.getChat('thread:1700000000.000003')?.cmdId, '41');
  assert.equal(engine.hasLive('thread:1700000000.000001'), true, 'kept in the live map');
  await engine.liveTurn(chatDriver(), 'C1', undefined, '1700000000.000001', 'thread:1700000000.000001', ALPHA, 'again');
  assert.equal(sessions.length, 4, 'no new chat prep');
  assert.equal(a!.asks, 2, 'the same ChatSession, which reopens with --resume');
});

// A ChatSession as openChat builds it, over a real ClaudeSession and a fake sandbox whose log stream the
// test ends (the container died): idleState and processEnded wired as in tasks.ts (endStoppedSession).
// A turn whose prompt mentions the background leaves a background task listed, as `run_in_background` does.
function realSessions() {
  const opened: { session: ClaudeSession; endStream: () => void }[] = [];
  const open = (async () => {
    let onStdout!: (chunk: string) => void;
    let endStream!: () => void;
    const handle: SandboxHandle = {
      name: 'proj-alpha',
      started: true,
      exec: async () => ({ exitCode: 0, result: '' }),
      uploadFile: async () => {},
      createSession: async () => {},
      startSessionCommand: async () => ({ cmdId: '41' }),
      sessionCommandRunning: async () => true,
      sessionCommandLogs: async () => '',
      streamSessionCommandLogs: (_k, _c, cb) => ((onStdout = cb), new Promise<void>((r) => (endStream = r))),
      sendSessionInput: async () => {},
      deleteSession: async () => {},
    };
    const session = new ClaudeSession(handle, { cwd: '/w/alpha' });
    await session.open();
    opened.push({ session, endStream: () => endStream() });
    const push = (ev: unknown) => onStdout(`${JSON.stringify(ev)}\n`);
    let notify: ((text: string) => void) | undefined;
    const chat: ChatSession = {
      ask: async (prompt) => {
        const turn = session.send(prompt);
        push({ type: 'system', subtype: 'init', session_id: 'sess-1' });
        if (prompt.includes('background')) push({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b1' }] });
        push({ type: 'result', result: 'Done.', is_error: false, session_id: 'sess-1' });
        return (await turn).resultText;
      },
      sessionId: () => session.sessionId(),
      attachInfo: () => session.attachInfo(),
      adoptInflight: async () => ({ ok: true, status: 'ok', text: 'Recovered.' }),
      contextLost: () => false,
      lastUsage: () => undefined,
      ingest: async () => ({ preamble: '', skipped: [] }),
      collectOutbox: async () => ({ files: [], skipped: [] }),
      close: async () => {},
      setIdleNotify: (fn) => void (notify = fn),
      hasLedger: () => false,
      injectRefusal: () => 'spawned without the message ledger',
      backgroundTasks: () => session.backgroundTasks(),
      pendingTurnTakenUp: () => false,
      inject: async () => ({ kind: 'refused', reason: 'spawned without the message ledger' }),
      recoverInjected: async () => ({ kind: 'refused', reason: 'spawned without the message ledger' }),
      idleState: () => session.idleState(),
      processEnded: (notice) => endStoppedSession(session, notify, notice),
    };
    return chat;
  }) as unknown as typeof openChat;
  return { open, opened };
}

// Who hears about a stop is decided before the container dies. With --init the in-container log tail
// dies with PID 1, so the stopped container's stream usually ends — and marks its process ended, its
// background list cleared — before `docker stop` returns and the stop's own handler runs. Both orders,
// through the real sweep, engine and ClaudeSession: one 🔔 Background update, in the thread whose
// background work was cut, and nothing in the other conversation of the project.
for (const first of ['the stop\'s handler', 'the log stream\'s end'] as const) {
  test(`stop notice — background work cut by a stop is told once in its own thread; ${first} first`, async () => {
    const real = realSessions();
    const { engine } = harness({ open: real.open });
    const posts: { to: ConvTarget; view: MessageView }[] = [];
    await engine.liveTurn(chatDriver({ posts }), 'C1', undefined, '1700000000.000001', 'thread:1700000000.000001', ALPHA, 'run the end-to-end suite in the background');
    await engine.liveTurn(chatDriver({ posts }), 'C1', undefined, '1700000000.000002', 'thread:1700000000.000002', ALPHA, 'what does parseInvoice do?');
    assert.deepEqual(engine.sandboxUse('alpha'), { held: false, lingering: 'background', cut: ['thread:1700000000.000001'] });
    posts.length = 0;
    const MIN = 60_000;
    let now = 0;
    const activity = new SandboxActivity(() => now);
    activity.start();
    const warns: string[] = [];
    const containerDies = async () => {
      for (const o of real.opened) o.endStream();
      await flush();
    };
    const sweep = createIdleSweep({
      candidates: () => [{ slug: 'alpha', name: 'proj-alpha', kind: 'ssh-docker', dind: false }],
      stopper: () => async (req) => {
        if (!req.recheck()) return { kind: 'skipped' };
        if (first === 'the log stream\'s end') await containerDies();
        req.onStopped();
        if (first === 'the stop\'s handler') await containerDies();
        return { kind: 'stopped', ms: 300 };
      },
      use: (slug) => engine.sandboxUse(slug),
      stopped: (slug, minutes, cut) => engine.sandboxStopped(slug, minutes, cut),
      activity,
      now: () => now,
      autoStopMs: 30 * MIN,
      hardCapMs: 60 * MIN,
      log: { info: () => {}, warn: (l) => warns.push(l) },
    });
    now = 61 * MIN;
    await sweep.tick();
    await flush();
    assert.deepEqual(warns, ["sandbox 'proj-alpha' stopped after 61 min idle (ssh-docker, 0.3s) — background tasks were still listed"]);
    assert.equal(real.opened.length, 2);
    assert.ok(real.opened.every((o) => o.session.isDead()), 'both processes ended');
    assert.deepEqual(posts, [
      {
        to: { conv: 'C1', thread: '1700000000.000001' },
        view: {
          kind: 'answer',
          markdown:
            '🔔 *Background update*\n⏹ The sandbox was stopped after 61 min without activity — the background work still running ' +
            'in this conversation ended with it. Ask me to run it again if you still need the result.',
        },
      },
    ]);
  });
}

// ── a session's owner and a turn's speaker (OpenSpec session-authority D5, tasks 3.1, 3.2) ────────────────────────
// Over the same harness, the installation's default surface Slack. Every ask the agent gets records, for each turn
// running at that moment, who the engine says speaks it (`turnOn`) and who its record's in-flight marker says.

const ROOT = '1733832000.000100';
const THREAD = `thread:${ROOT}`;

function speakers(o: Parameters<typeof harness>[0] = {}) {
  const byTurn = new Map<string, { key: string; current?: string; inflight?: string }>();
  const h = harness({
    surface: 'slack',
    ...o,
    ask: async () => {
      for (const key of h.engine.activeKeys()) {
        const t = h.engine.turnOn(key);
        if (t) byTurn.set(t.turnId, { key, current: t.speaker, inflight: h.store.getChat(key)?.inflight?.speaker });
      }
      return 'Done.';
    },
  });
  const turn = (key: string, project: ProjectConfig, opts?: TurnOpts, thread?: string) =>
    h.engine.liveTurn(chatDriver(), 'C0SHOP', undefined, thread, key, project, 'what changed in checkout?', undefined, opts);
  return { ...h, turn, turns: () => [...byTurn.values()] };
}

test('Scenario: Owner and speaker — Owen mentions the bot in shop\'s channel, Mira replies in the thread: Owen owns the session, the first turn\'s speaker is Owen and the second\'s Mira', async () => {
  const h = speakers();
  await h.turn(THREAD, SHOP, { asker: 'U0OWEN' }, ROOT);
  await h.turn(THREAD, SHOP, { asker: 'U0MIRA' }, ROOT);
  assert.deepEqual(h.turns(), [
    { key: THREAD, current: 'U0OWEN', inflight: 'U0OWEN' },
    { key: THREAD, current: 'U0MIRA', inflight: 'U0MIRA' },
  ]);
  assert.equal(h.store.getChat(THREAD)?.owner, 'slack:U0OWEN');
  assert.equal(h.store.getChat(THREAD)?.inflight, undefined, 'the marker, its speaker with it, is cleared when the turn settles');
  assert.equal(h.engine.turnOn(THREAD), undefined);
});

// The same scenario as a person meets it: the chat core's message paths (chat/core/messages.ts) hand the engine who
// wrote each message — a mention, a reply in its thread, a direct message.
test('Scenario: Owner and speaker, through the chat core — Owen\'s mention opens the thread, Mira\'s reply in it is hers, Sam\'s direct message opens his own session', async () => {
  const h = speakers();
  const core = createMessages({ store: h.store, reg, engine: h.engine, channels: createChannels(reg, () => 'T0HOME'), homeTeamId: 'T0HOME', actor: createActorGate(h.store, 'T0HOME'), parkDmPick: () => 'p1' });
  const d = { ...chatDriver(), conversationName: async () => undefined } as unknown as ChatDriver;
  const msg = (user: string, o: Partial<ChatMessage> & { id: string }): ChatMessage =>
    ({ conv: 'C0SHOP', text: 'what changed in checkout?', direct: false, hasFiles: false, files: async () => undefined, claim: () => true, actor: { tenant: 'T0HOME', user }, ...o });
  await core.onMention(msg('U0OWEN', { id: ROOT }), d);
  await core.onMessage(msg('U0MIRA', { id: '1733832000.000200', thread: ROOT }), d);
  await core.onMessage(msg('U0SAM', { id: '1733832000.000300', conv: 'D0SAM', direct: true, text: 'shop what changed?' }), d);
  assert.deepEqual(h.turns(), [
    { key: THREAD, current: 'U0OWEN', inflight: 'U0OWEN' },
    { key: THREAD, current: 'U0MIRA', inflight: 'U0MIRA' },
    { key: 'dm:D0SAM:shop', current: 'U0SAM', inflight: 'U0SAM' },
  ]);
  assert.deepEqual([THREAD, 'dm:D0SAM:shop'].map((k) => h.store.getChat(k)?.owner), ['slack:U0OWEN', 'slack:U0SAM']);
});

// The turns a person starts with a button or a dialog (chat/core/interactions.ts): the project picker runs the parked
// direct message as its writer's, 🔧 Fix it as its presser's.
test('a button speaks for whoever used it — the DM project picker, 🔧 Fix it — and a session it opens is theirs', async () => {
  const h = speakers();
  const core = createInteractions({ cfg, store: h.store, reg, engine: h.engine, homeTeamId: 'T0HOME', servedTenant: () => true, actor: createActorGate(h.store, 'T0HOME'), prefixFor: () => 'aven-' });
  const act = (id: string, value: string, user: string): ChatAction => ({ id, value, actor: { tenant: 'T0HOME', user }, canDialog: false, ctx: undefined });
  const d = chatDriver();
  const pid = core.parkDmPick({ channel: 'D0SAM', user: 'U0SAM', question: 'what changed in checkout?' });
  await core.actions.dm_pick_project!(act('dm_pick_project', `${pid}:shop`, 'U0SAM'), d);
  await core.actions.autofix_apply!(act('autofix_apply', JSON.stringify({ slug: 'shop', repo: 'Harbor/shop', number: 7, channel: 'C0SHOP' }), 'U0OWEN'), d);
  assert.deepEqual(h.turns(), [
    { key: 'dm:D0SAM:shop', current: 'U0SAM', inflight: 'U0SAM' },
    { key: 'autofix:Harbor/shop:7:shop', current: 'U0OWEN', inflight: 'U0OWEN' },
  ]);
  assert.deepEqual(['dm:D0SAM:shop', 'autofix:Harbor/shop:7:shop'].map((k) => h.store.getChat(k)?.owner), ['slack:U0SAM', 'slack:U0OWEN']);
});

test('a direct message: its person owns the session; another workspace and another surface are part of the owner\'s name', async () => {
  const h = speakers();
  const keys = ['dm:D0OWEN:shop', 'T0HARB:thread:1733832000.000200', 'web:thread:1733832000.000300'];
  await h.turn(keys[0]!, SHOP, { asker: 'U0OWEN' });
  await h.turn(keys[1]!, SHOP, { asker: 'U0MIRA' }, '1733832000.000200');
  await h.turn(keys[2]!, SHOP, { asker: 'w-sam' }, '1733832000.000300');
  assert.deepEqual(keys.map((k) => h.store.getChat(k)?.owner), ['slack:U0OWEN', 'slack:T0HARB/U0MIRA', 'web:w-sam']);
  assert.deepEqual(h.turns().map((t) => t.current), ['U0OWEN', 'U0MIRA', 'w-sam']);
});

test('/aven <question>: the user its conversation\'s key names owns the session and speaks its turn — answered in a DM, or by the one-off fallback', async () => {
  const h = speakers({ emitOpen: true });
  await h.turn('cmd:U0OWEN:shop', SHOP); // commands.ts passes no options
  assert.deepEqual(h.turns(), [{ key: 'cmd:U0OWEN:shop', current: 'U0OWEN', inflight: 'U0OWEN' }]);
  assert.equal(h.store.getChat('cmd:U0OWEN:shop')?.owner, 'slack:U0OWEN');
  // Without im:write the answer comes from runAsk, which takes no options: the record its session opens names the owner.
  assert.equal(await h.engine.runAsk('cmd:U0MIRA:shop', SHOP, 'what changed?'), 'Done.');
  assert.equal(h.store.getChat('cmd:U0MIRA:shop')?.owner, 'slack:U0MIRA');
});

test('Scenario: A routine — the routine r1 fires in shop\'s channel: cron:r1:shop and its run\'s thread have no owner and the turn no speaker; nor a poller\'s or another agent\'s session, whoever is named', async () => {
  const h = speakers();
  const routine = { routine: { id: 'r1', label: '📋 What changed' } };
  const runs: [string, TurnOpts, string?][] = [
    ['cron:r1:shop', routine],
    ['thread:1733832000.000400', routine, '1733832000.000400'], // the run's own thread (routinerun.ts)
    ['review:Harbor/shop:7:shop', { automatic: true }],
    ['youtrack:SH-4:shop', { automatic: true }],
    ['a2a:harbor/ops:t-1:shop', { origin: { slug: 'ops', taskId: 't-1' } }],
    // A key nobody owns stays nobody's even where a person is named: the key decides, not the options.
    ['cron:r2:shop', { asker: 'U0OWEN' }],
    ['review:Harbor/shop:8:shop', { asker: 'U0OWEN', automatic: true }],
  ];
  for (const [key, opts, thread] of runs) await h.turn(key, SHOP, opts, thread);
  assert.deepEqual(runs.map(([k]) => h.store.getChat(k)?.owner), runs.map(() => undefined));
  assert.deepEqual(h.turns(), runs.map(([key]) => ({ key, current: undefined, inflight: undefined })));
  assert.ok(!readFileSync(h.queueFile, 'utf8').includes('speaker'), 'no queued line names a speaker');
});

test('🔧 Fix it: the person who pressed it owns the PR\'s autofix conversation and speaks its turn; who presses next speaks, and does not become the owner', async () => {
  // Only the button opens an `autofix:` conversation (interactions.ts autofix_apply): the autofix poller posts the
  // button and runs no turn. The press is the person's, as a message is.
  const h = speakers();
  const KEY = 'autofix:Harbor/shop:7:shop';
  await h.turn(KEY, SHOP, { asker: 'U0OWEN', automatic: true });
  await h.turn(KEY, SHOP, { asker: 'U0MIRA', automatic: true });
  assert.equal(h.store.getChat(KEY)?.owner, 'slack:U0OWEN');
  assert.deepEqual(h.turns(), [
    { key: KEY, current: 'U0OWEN', inflight: 'U0OWEN' },
    { key: KEY, current: 'U0MIRA', inflight: 'U0MIRA' },
  ]);
  assert.equal(h.engine.turnOn(KEY), undefined);
});

test('an agent question another person answers: the turn goes on as its speaker\'s', async () => {
  let after: { current?: string; inflight?: string } | undefined;
  const posts: { to: ConvTarget; view: MessageView }[] = [];
  const h = harness({
    surface: 'slack',
    ask: async (_s, ctx) => {
      await ctx.onQuestion?.([{ question: 'Which branch?', header: 'Branch', options: [{ label: 'main', description: '' }], multiSelect: false }] as never[]);
      after = { current: h.engine.turnOn(THREAD)?.speaker, inflight: h.store.getChat(THREAD)?.inflight?.speaker };
      return 'Done.';
    },
  });
  const turn = h.engine.liveTurn(chatDriver({ posts }), 'C0SHOP', undefined, ROOT, THREAD, SHOP, 'ship it', undefined, { asker: 'U0OWEN' });
  for (let i = 0; i < 100 && !posts.some((p) => p.view.kind === 'question'); i++) await flush(1);
  const { qid } = posts.find((p) => p.view.kind === 'question')!.view as Extract<MessageView, { kind: 'question' }>;
  // Mira's click, as interactions.ts answer_q makes it: a pick, then the answer — whoever clicks is no input here.
  const entry = h.engine.questions.get(qid)!;
  entry.picks.set(0, new Set([0]));
  h.engine.questions.finalize(entry, qid);
  await turn;
  assert.deepEqual(after, { current: 'U0OWEN', inflight: 'U0OWEN' });
  assert.equal(h.store.getChat(THREAD)?.owner, 'slack:U0OWEN');
});

test('a restart of the session keeps its owner, and whoever speaks next does not become it', async () => {
  const h = speakers();
  await h.turn(THREAD, SHOP, { asker: 'U0OWEN' }, ROOT);
  await h.engine.restartSession(THREAD, SHOP);
  assert.equal(h.store.getChat(THREAD)?.sessionId, undefined, 'the session is gone');
  assert.equal(h.store.getChat(THREAD)?.owner, 'slack:U0OWEN');
  await h.turn(THREAD, SHOP, { asker: 'U0MIRA' }, ROOT);
  assert.equal(h.store.getChat(THREAD)?.owner, 'slack:U0OWEN');
  assert.deepEqual(h.turns().at(-1), { key: THREAD, current: 'U0MIRA', inflight: 'U0MIRA' });
});

test('Scenario: A queued turn after a restart — the replayed turn\'s speaker is Mira; a line written by an older release replays without one', async () => {
  const OLD = 'thread:1733832000.000700';
  const h = speakers({
    seed: (store) => {
      store.patchChat(THREAD, 'shop', { owner: 'slack:U0OWEN', sessionId: 's1' });
      store.patchChat(OLD, 'shop', { sessionId: 's2' });
    },
  });
  // Mira's message waited behind Owen's turn when the bot stopped; the other line is as today's release writes it.
  h.journal.add({ turnId: 'tq-1', key: THREAD, slug: 'shop', channel: 'C0SHOP', statusTs: '1733832000.000501', threadTs: ROOT, msgTs: '1733832000.000500', question: 'and the refunds?', plain: true, speaker: 'U0MIRA' });
  appendFileSync(h.queueFile, `${JSON.stringify({ op: 'add', turnId: 'tq-2', key: OLD, slug: 'shop', channel: 'C0SHOP', statusTs: '1733832000.000701', threadTs: '1733832000.000700', question: 'and the refunds?', plain: true })}\n`);
  h.engine.resumeQueuedTurns(() => chatDriver(), new Map());
  for (let i = 0; i < 100 && h.turns().length < 2; i++) await flush(1);
  for (let i = 0; i < 100 && h.engine.activeKeys().length; i++) await flush(1);
  const of = (key: string) => h.turns().filter((t) => t.key === key);
  assert.deepEqual(of(THREAD), [{ key: THREAD, current: 'U0MIRA', inflight: 'U0MIRA' }]);
  assert.deepEqual(of(OLD), [{ key: OLD, current: undefined, inflight: undefined }]);
  assert.equal(h.store.getChat(THREAD)?.owner, 'slack:U0OWEN', "the replay is Mira's turn in Owen's session");
  // The replay journals itself again, with its speaker: a second restart would give it back once more.
  const lines = readFileSync(h.queueFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { op: string; key?: string; speaker?: string });
  assert.deepEqual(Object.fromEntries(lines.filter((l) => l.op === 'add').map((l) => [l.key, l.speaker ?? null])), { [THREAD]: 'U0MIRA', [OLD]: null });
});

test('restart recovery continues the running turn with its speaker: the marker keeps Mira until the recovery settles, and the owner stays', async () => {
  const adopted = gate();
  const h = speakers({
    adopt: async () => (await adopted.wait, { ok: true, status: 'ok', text: 'Recovered.' }),
    seed: (store) =>
      store.patchChat(THREAD, 'shop', {
        owner: 'slack:U0OWEN',
        sessionId: 's1',
        sessionKey: 'claude-sess-1-1',
        cmdId: '41',
        inflight: { channel: 'C0SHOP', statusTs: '1733832000.000601', msgThreadTs: ROOT, startedAt: '2026-12-10T09:00:00.000Z', speaker: 'U0MIRA' },
      }),
  });
  const recovering = h.engine.resumeInflightTurns(() => chatDriver());
  await flush();
  assert.equal(h.store.getChat(THREAD)?.inflight?.speaker, 'U0MIRA', "the recovered turn is still Mira's");
  assert.equal(h.engine.turnOn(THREAD), undefined, 'a recovery is no live turn to the deliverer, as before');
  adopted.open();
  await recovering.get(THREAD);
  assert.equal(h.store.getChat(THREAD)?.inflight, undefined);
  assert.equal(h.store.getChat(THREAD)?.owner, 'slack:U0OWEN');
});

test('a conversation recorded by today\'s release gets no owner when a person speaks in it; without the default surface no owner is written, and the speaker is kept', async () => {
  const h = speakers({ seed: (store) => store.patchChat(THREAD, 'shop', { sessionId: 's1' }) });
  await h.turn(THREAD, SHOP, { asker: 'U0MIRA' }, ROOT);
  assert.equal('owner' in h.store.getChat(THREAD)!, false);
  assert.deepEqual(h.turns().map((t) => t.current), ['U0MIRA']);
  const bare = speakers({ surface: undefined });
  await bare.turn(THREAD, SHOP, { asker: 'U0OWEN' }, ROOT);
  assert.equal('owner' in bare.store.getChat(THREAD)!, false, 'never a guessed surface');
  assert.deepEqual(bare.turns().map((t) => t.current), ['U0OWEN']);
});

test('turnSpeaker, personOfKey — who speaks on which key, and the name the rules give a person', () => {
  assert.equal(turnSpeaker(THREAD, 'U0OWEN'), 'U0OWEN');
  assert.equal(turnSpeaker(THREAD, undefined), undefined, "a routine's or a poller's thread");
  assert.equal(turnSpeaker('dm:D0OWEN:shop', 'U0OWEN'), 'U0OWEN');
  assert.equal(turnSpeaker('cmd:U0OWEN:shop', undefined), 'U0OWEN');
  assert.equal(turnSpeaker('T0HARB:cmd:U0MIRA:shop', undefined), 'U0MIRA');
  assert.equal(turnSpeaker('teams:cmd:29:1a2b:shop', undefined), '29:1a2b', "a Teams user id holds a colon: the slug is the key's last segment");
  assert.equal(turnSpeaker('autofix:Harbor/shop:7:shop', 'U0OWEN'), 'U0OWEN', 'the person who pressed 🔧 Fix it');
  assert.equal(turnSpeaker('T0HARB:autofix:Harbor/shop:7:shop', undefined), undefined, 'a press that names nobody');
  for (const k of ['cron:r1:shop', 'a2a:harbor/ops:t-1:shop', 'review:Harbor/shop:7:shop', 'youtrack:SH-4:shop']) assert.equal(turnSpeaker(k, 'U0OWEN'), undefined, k);
  assert.equal(personOfKey('web:thread:1.2', 'w-sam', 'slack'), 'web:w-sam', "the key's surface wins");
  assert.equal(personOfKey('thread:1.2', '29:1a2b', 'teams'), 'teams:29:1a2b');
  // The name the rules give a chat person (ruletable.ts personOf: bare at home, the tenant before a `/` elsewhere).
  assert.equal(personOfKey(keyFor(undefined, 'T0HOME', 'T0HOME', THREAD), 'U0MIRA', 'slack'), 'slack:U0MIRA');
  assert.equal(personOfKey(keyFor(undefined, 'T0HARB', 'T0HOME', THREAD), 'U0MIRA', 'slack'), 'slack:T0HARB/U0MIRA');
});

// OpenSpec codex-agent-hardening: a Codex turn's error is worded for the person; a recovery repeats it.
test('a recovered Codex turn that failed says why; a Claude turn\'s recovery text is what it was', async () => {
  const ORCHARD = { slug: 'orchard', repos: ['Org/orchard'], agent: 'codex' } as ProjectConfig;
  const projects = reg.current.projects as ProjectConfig[];
  projects.push(ORCHARD);
  try {
    const failedAs = async (slug: string, key: string): Promise<string> => {
      const h = harness({
        adopt: async () => ({ ok: false, status: 'error', text: "Codex's usage limit is reached: the installation's ChatGPT subscription (its weekly window). It resets at 2026-12-30 09:00 UTC." }),
        seed: (store) => store.patchChat(key, slug, { sessionId: 's', sessionKey: 'sess-1', cmdId: '41', inflight: { channel: 'C1', statusTs: '1700000000.000006', startedAt: '2026-10-19T00:00:00Z' } }),
      });
      const views: MessageView[] = [];
      const base = chatDriver();
      const driver = { ...base, post: async (to: ConvTarget, view: MessageView) => (views.push(view), base.post(to, view)), update: async (_ref: unknown, view: MessageView) => void views.push(view) } as ChatDriver;
      await h.engine.resumeInflightTurns(() => driver).get(key);
      return views.map((v) => (v as { text?: string }).text ?? '').find((t) => t.includes("couldn't recover")) ?? '';
    };
    const codex = await failedAs('orchard', 'thread:1700000000.000041');
    assert.match(codex, /couldn't recover the live result \(error\) — Codex's usage limit is reached: .* It resets at 2026-12-30 09:00 UTC\. The work may have finished/);
    const claude = await failedAs('alpha', 'thread:1700000000.000042');
    assert.equal(claude, "⚠️ The bot restarted mid-turn and couldn't recover the live result (error). The work may have finished in the thread or a PR — send a new message to continue.");
  } finally {
    projects.pop();
  }
});
test('a successfully recovered container turn updates Brain and its private transcript before releasing the sandbox', async () => {
  const calls: string[] = [];
  const key = 'thread:1700000000.000099';
  const hold = gate();
  const h = harness({
    seed: (store) => store.patchChat(key, 'alpha', {
      sessionId: 'native', sessionKey: 'codex-sess-2-1-2', cmdId: '41',
      inflight: { channel: 'C1', statusTs: '1700000000.000100', startedAt: new Date().toISOString(), turnId: 'original' },
    }),
    journals: {
      mirrorMemory: async (message) => { calls.push(message); return { files: {}, changed: [], removed: [] }; },
      mirrorTranscript: async () => { calls.push('transcript'); await hold.wait; return 'appended'; },
    },
  });
  const result = h.engine.resumeInflightTurns(() => chatDriver()).get(key);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['turn original', 'transcript']);
  assert.deepEqual(h.engine.sandboxUse('alpha'), { held: true });
  hold.open();
  await result;
  assert.deepEqual(h.engine.sandboxUse('alpha'), { held: false });
});
