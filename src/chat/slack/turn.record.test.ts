// Recorded-call pins for the turn path (OpenSpec chat-driver-interface, task 1.1). Drives the
// REAL turn engine against a REAL Slack WebClient whose Web API is the twin's RecordingApi,
// with a scripted fake session instead of a sandbox, and snapshots every Slack call in order.
// The snapshots were taken on the code BEFORE the turn path moved behind the chat driver and
// must stay byte-identical after it: that is the proof that Slack users see no change.
//
// Clock: Date is frozen (mock.timers), so elapsed times render as 0s and the 1.5 s status
// throttle only lets FORCED flushes through — deterministic without sleeping.
// Re-snapshot on purpose with UPDATE_SNAPSHOTS=1 (then review the diff like any golden file).

import { test, mock, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import bolt from '@slack/bolt';
import type { Config } from '../../config.js';
import { Store } from '../../state.js';
import { QueueJournal } from '../../queuejournal.js';
import { UsageLog } from '../../metering.js';
import { FeedbackLog } from '../../feedback.js';
import { DraftStore } from '../../drafts.js';
import type { ProjectConfig, RegistryRef } from '../../projects.js';
import type { ChatSession, openChat } from '../../tasks.js';
import type { OnQuestion } from '../../claudeSession.js';
import type { OutboundFile } from '../../outbox.js';
import { createTurnEngine, type TurnEngine, type TurnOpts } from '../../turn.js';
import { RecordingApi } from './twin.js';
import type { ChatDriver } from '../driver.js';
import { slackDriver } from './driver.js';

const SNAP_DIR = new URL('../../fixtures/chat/turn/', import.meta.url).pathname;
const UPDATE = process.env.UPDATE_SNAPSHOTS === '1';

const PROJECT: ProjectConfig = { slug: 'alpha', repos: ['Org/alpha'] } as ProjectConfig;
const reg: RegistryRef = { current: { projects: [PROJECT] } } as unknown as RegistryRef;
const cfg = {
  sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 1 },
} as unknown as Config;

// What a scenario's fake session does when asked. Everything the engine hands to ask().
type AskScript = (ctx: {
  prompt: string;
  onStep: (s: string) => void;
  signal: AbortSignal;
  onQuestion: OnQuestion;
  onLong: () => void;
}) => Promise<string>;

interface FakeOpts {
  ask?: AskScript;
  /** Each openChat call's options, as the engine passed them. */
  opened?: Record<string, unknown>[];
  adopt?: (onLong: () => void) => Promise<{ ok: boolean; status: string; text: string }>;
  contextLost?: boolean;
  skipped?: { name: string; reason: string }[];
  idleText?: string; // fire the idle-notify callback with this text right after ask resolves
  /** What the fake sandbox's outbox holds when the turn ends (outbound-files). */
  outbox?: { files: OutboundFile[]; skipped: { name: string; reason: string }[] };
  /** Each memory mirror the engine asked for, by its commit message (company-brain). */
  mirrors?: string[];
}

function fakeOpenChat(o: FakeOpts): typeof openChat {
  return (async (_cfg: unknown, _store: unknown, opts: Record<string, unknown>) => {
    o.opened?.push(opts);
    let idle: ((t: string) => void) | undefined;
    let lost = o.contextLost ?? false;
    const session: ChatSession = {
      ask: async (prompt, onStep, signal, onQuestion, onLong) => {
        const text = await (o.ask ?? (async () => 'Done.'))({
          prompt,
          onStep: onStep ?? (() => {}),
          signal: signal ?? new AbortController().signal,
          onQuestion: onQuestion ?? (async () => ({})),
          onLong: onLong ?? (() => {}),
        });
        if (o.idleText && idle) idle(o.idleText);
        return text;
      },
      sessionId: () => 'sess-1',
      attachInfo: () => ({ sessionKey: 'sk-1', cmdId: 'cmd-1' }),
      adoptInflight: async (_s, onLong) => (o.adopt ? o.adopt(onLong ?? (() => {})) : { ok: true, status: 'ok', text: 'Recovered.' }),
      contextLost: () => {
        const v = lost;
        lost = false;
        return v;
      },
      lastUsage: () => undefined,
      ingest: async () => ({ preamble: '[files: /inbox/a.png]', skipped: o.skipped ?? [] }),
      collectOutbox: async () => o.outbox ?? { files: [], skipped: [] },
      mirrorMemory: async (message) => (o.mirrors?.push(message), { files: {}, changed: [], removed: [] }),
      close: async () => {},
      setIdleNotify: (fn) => {
        idle = fn;
      },
      // A session of a project without `messaging`: no ledger, nothing injected.
      hasLedger: () => false,
      injectRefusal: () => 'spawned without the message ledger',
      backgroundTasks: () => [],
      pendingTurnTakenUp: () => false,
      inject: async () => ({ kind: 'refused', reason: 'spawned without the message ledger' }),
      recoverInjected: async () => ({ kind: 'refused', reason: 'spawned without the message ledger' }),
      // The idle stop (sandbox-idle-stop): nothing lingering, never stopped in these scenarios.
      idleState: () => ({ background: 0, injected: 0, selfTurn: false }),
      processEnded: () => {},
    };
    return session;
  }) as unknown as typeof openChat;
}

// An abortable wait — what a real session does on ✖ Cancel.
const untilAborted = (signal: AbortSignal) =>
  new Promise<string>((_, reject) => {
    if (signal.aborted) reject(new Error('canceled'));
    signal.addEventListener('abort', () => reject(new Error('canceled')), { once: true });
  });

let api: RecordingApi;
let url: string;
before(async () => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  api = new RecordingApi({}, {}, true);
  url = await api.start();
});
after(async () => {
  mock.timers.reset();
  await api.stop();
});

function harness(fake: FakeOpts, seed?: (store: Store, journal: QueueJournal) => void, over: Partial<Config> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-turnrec-'));
  const store = new Store(join(dir, 'state.json'));
  const journal = new QueueJournal(join(dir, 'queue.jsonl'));
  seed?.(store, journal);
  const engine = createTurnEngine({ ...cfg, ...over } as Config, store, reg, {
    openChat: fakeOpenChat(fake),
    journal,
    usageLog: new UsageLog(join(dir, 'usage')),
    feedbackLog: new FeedbackLog(join(dir, 'feedback')),
    drafts: new DraftStore(join(dir, 'drafts')),
  });
  const client = slackDriver(new bolt.webApi.WebClient('xoxb-home', { slackApiUrl: url, retryConfig: { retries: 0 } }));
  return { engine, store, client };
}

// Fire-and-forget Slack calls (cancel-while-queued, question cleanup) land after the turn's
// promise settles; wait until the recording has been quiet for five 30 ms windows in a row
// (one window was enough alone, but not always under a loaded full-suite run).
async function quiesce(): Promise<void> {
  let quiet = 0;
  let n = -1;
  while (quiet < 5) {
    quiet = n === api.calls.length ? quiet + 1 : 0;
    n = api.calls.length;
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 30));
  }
}

async function record(name: string, run: () => Promise<void>): Promise<void> {
  api.reset();
  await run();
  await quiesce();
  const got = api.calls.map((c) => ({ method: c.method, payload: c.payload }));
  const file = join(SNAP_DIR, `${name}.json`);
  if (UPDATE) writeFileSync(file, JSON.stringify(got, null, 2) + '\n');
  assert.ok(existsSync(file), `missing snapshot ${file} — run with UPDATE_SNAPSHOTS=1`);
  assert.deepEqual(got, JSON.parse(readFileSync(file, 'utf8')));
}

const mention = (engine: TurnEngine, client: ChatDriver, q: string, opts?: TurnOpts) =>
  engine.liveTurn(client, 'C1', '100.1', '100.1', 'thread:100.1', PROJECT, q, undefined, opts);

test('turn record: mention → steps → answer with a PR link', async () => {
  await record('answer', async () => {
    const { engine, client } = harness({
      ask: async ({ onStep }) => {
        onStep('📖 Read src/a.ts');
        onStep('✏️ Edit src/a.ts');
        return 'Fixed it in https://github.com/Org/alpha/pull/7 — **done**.';
      },
    });
    await mention(engine, client, 'fix the bug');
  });
});

// The outbox (outbound-files): with OUTBOUND_FILES on, the turn's message names the directory, the file the agent
// saved there is uploaded into the thread AFTER the answer, and a refused file gets the 📎 notice.
test('turn record: outbox — a chart saved for the person follows the answer; a refused file is named', async () => {
  await record('outbox', async () => {
    const { engine, client } = harness(
      {
        ask: async ({ prompt }) => {
          assert.match(prompt, /^Outbox for this turn: \/root\/outbox\/t0-\d+\/ — a file you save there is posted into this conversation right after your answer\.\n\nchart please$/);
          return 'The chart is below.';
        },
        outbox: { files: [{ name: 'chart.png', mime: 'image/png', data: Buffer.from('png-bytes') }], skipped: [{ name: 'clip.mov', reason: 'unsupported type' }] },
      },
      undefined,
      { outboundFiles: true },
    );
    await mention(engine, client, 'chart please');
  });
});

test('turn record: outbox — the platform refuses the upload: the answer stands, the file is named, the turn is answered', async () => {
  await record('outbox-upload-fails', async () => {
    api.failures['files.completeUploadExternal'] = 'not_in_channel';
    try {
      const { engine, client, store } = harness(
        { ask: async () => 'Here you go.', outbox: { files: [{ name: 'chart.png', mime: 'image/png', data: Buffer.from('png-bytes') }], skipped: [] } },
        undefined,
        { outboundFiles: true },
      );
      await mention(engine, client, 'chart please');
      assert.equal(store.getChat('thread:100.1')?.inflight, undefined, 'the turn settled');
    } finally {
      delete api.failures['files.completeUploadExternal'];
    }
  });
});

// A conversation marked as holding another domain's data (agent-messaging D14): the file is uploaded like anywhere
// else, and the completing call carries the marker block the project's Slack source skips by (OpenSpec
// marked-file-posts) — an upload takes no message metadata, the carrier of every other marked post here.
test('turn record: outbox — a marked conversation gets the upload with the marker block, no notice', async () => {
  await record('outbox-marked', async () => {
    const { engine, client } = harness(
      { ask: async () => 'The chart is below.', outbox: { files: [{ name: 'chart.png', mime: 'image/png', data: Buffer.from('png-bytes') }], skipped: [] } },
      (store) => store.setMarks('thread:100.1', { 'acme.example': ['m1'] }),
      { outboundFiles: true },
    );
    await mention(engine, client, 'chart please');
  });
});

test('flag off: the prompt names no outbox, the session opens without it, nothing is read or uploaded (today\'s shape)', async () => {
  api.reset();
  let seen = '';
  const opened: Record<string, unknown>[] = [];
  const { engine, client } = harness({
    ask: async ({ prompt }) => {
      seen = prompt;
      return 'Done.';
    },
    opened,
    outbox: { files: [{ name: 'chart.png', mime: 'image/png', data: Buffer.from('x') }], skipped: [] },
  });
  await mention(engine, client, 'hi');
  await quiesce();
  assert.doesNotMatch(seen, /Outbox/);
  assert.equal(opened[0]?.outbox, undefined, 'the session prompt has no outbox paragraph');
  assert.deepEqual(api.calls.filter((c) => c.method.startsWith('files.') || c.method.startsWith('upload/')), []);
});

// Company brain: one memory mirror follows every answer.
test('a turn asks for the memory mirror once, after the answer', async () => {
  api.reset();
  const mirrors: string[] = [];
  const { engine, client } = harness({ ask: async () => 'Done.', mirrors });
  await mention(engine, client, 'hi');
  await quiesce();
  assert.equal(mirrors.length, 1);
  assert.match(mirrors[0], /^turn t0-\d+$/);
});

test('flag on: the session opens with the outbox paragraph on Slack; a surface without file delivery gets neither the paragraph nor the line', async () => {
  api.reset();
  const seen: string[] = [];
  const opened: Record<string, unknown>[] = [];
  const fake = { ask: async ({ prompt }: { prompt: string }) => (seen.push(prompt), 'Done.'), opened, outbox: { files: [{ name: 'chart.png', mime: 'image/png', data: Buffer.from('x') }], skipped: [] } };
  const { engine, client } = harness(fake, undefined, { outboundFiles: true });
  await mention(engine, client, 'hi');
  await quiesce();
  assert.equal(opened[0]?.outbox, true);
  assert.match(seen[0], /^Outbox for this turn: /);
  // The same engine, a driver that declares no file delivery (Teams today): today's prompt and message, no pull.
  const noFiles: ChatDriver = { ...client, capabilities: { ...client.capabilities, outboundFiles: false } };
  api.reset();
  await engine.liveTurn(noFiles, 'C2', '300.1', '300.1', 'thread:300.1', PROJECT, 'hi again');
  await quiesce();
  assert.equal(opened[1]?.outbox, undefined);
  assert.doesNotMatch(seen[1], /Outbox/);
  assert.deepEqual(api.calls.filter((c) => c.method.startsWith('files.') || c.method.startsWith('upload/')), []);
});

test('turn record: DM turn (no thread, no permalink)', async () => {
  await record('dm', async () => {
    const { engine, client } = harness({});
    await engine.liveTurn(client, 'D1', '200.1', undefined, 'dm:D1:alpha', PROJECT, 'hi');
  });
});

test('turn record: a second message queues behind the running turn', async () => {
  await record('queued', async () => {
    let release!: (v: string) => void;
    let calls = 0;
    const { engine, client } = harness({
      ask: () => (++calls === 1 ? new Promise<string>((r) => (release = r)) : Promise.resolve('Second.')),
    });
    const first = mention(engine, client, 'one');
    await quiesce();
    const second = engine.liveTurn(client, 'C1', '100.2', '100.1', 'thread:100.1', PROJECT, 'two');
    await quiesce();
    release('First.');
    await Promise.all([first, second]);
  });
});

test('turn record: cancel while running', async () => {
  await record('cancel-running', async () => {
    const { engine, client } = harness({ ask: async ({ signal }) => untilAborted(signal) });
    const t = mention(engine, client, 'long job');
    await quiesce();
    engine.cancel('t0-1');
    await t;
  });
});

test('turn record: cancel while queued', async () => {
  await record('cancel-queued', async () => {
    let release!: (v: string) => void;
    let calls = 0;
    const { engine, client } = harness({
      ask: () => (++calls === 1 ? new Promise<string>((r) => (release = r)) : Promise.resolve('never')),
    });
    const first = mention(engine, client, 'one');
    await quiesce();
    const second = engine.liveTurn(client, 'C1', '100.2', '100.1', 'thread:100.1', PROJECT, 'two');
    await quiesce();
    engine.cancel('t0-2');
    await quiesce();
    release('First.');
    await Promise.all([first, second]);
  });
});

test('turn record: the agent fails', async () => {
  await record('error', async () => {
    const { engine, client } = harness({
      ask: async () => {
        throw new Error('sandbox exploded');
      },
    });
    await mention(engine, client, 'do it');
  });
});

test('turn record: soft deadline → background card → answer as a new message', async () => {
  await record('background', async () => {
    const { engine, client } = harness({
      ask: async ({ onStep, onLong }) => {
        onStep('🔧 Bash npm test');
        onLong();
        return 'Finally done.';
      },
    });
    await mention(engine, client, 'slow');
  });
});

test('turn record: background turn that fails', async () => {
  await record('background-error', async () => {
    const { engine, client } = harness({
      ask: async ({ onLong }) => {
        onLong();
        throw new Error('timed out');
      },
    });
    await mention(engine, client, 'slow');
  });
});

test('turn record: agent question answered, then the answer', async () => {
  await record('question', async () => {
    let engineRef!: TurnEngine;
    const { engine, client } = harness({
      ask: async ({ onQuestion }) => {
        const p = onQuestion([{ question: 'Which DB?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }]);
        await quiesce();
        const entry = engineRef.questions.get('q0-1')!;
        entry.picks.set(0, new Set([1]));
        engineRef.questions.finalize(entry, 'q0-1');
        const answers = await p;
        return `Going with ${answers['Which DB?']}.`;
      },
    });
    engineRef = engine;
    await mention(engine, client, 'set up storage');
  });
});

test('turn record: question left open when the turn fails is closed', async () => {
  await record('question-closed', async () => {
    const { engine, client } = harness({
      ask: async ({ onQuestion }) => {
        void onQuestion([{ question: 'Sure?', multiSelect: true, options: [{ label: 'Yes' }, { label: 'No' }] }]).catch(() => {});
        await quiesce();
        throw new Error('gave up');
      },
    });
    await mention(engine, client, 'ask me');
  });
});

test('turn record: question canceled with the turn', async () => {
  await record('question-canceled', async () => {
    const { engine, client } = harness({
      ask: async ({ onQuestion, signal }) => {
        void onQuestion([{ question: 'Sure?', options: [{ label: 'Yes' }] }]).catch(() => {});
        return untilAborted(signal);
      },
    });
    const t = mention(engine, client, 'ask me');
    await quiesce();
    engine.cancel('t0-1');
    await t;
  });
});

test('turn record: a "!" note starts no turn', async () => {
  await record('note', async () => {
    const { engine, client } = harness({});
    await mention(engine, client, '! just a note for Ann');
  });
});

test('turn record: attachments with a skipped file, context lost, background update', async () => {
  await record('attachments-contextlost-idle', async () => {
    const { engine, client } = harness({
      skipped: [{ name: 'movie.mov', reason: 'unsupported type' }],
      contextLost: true,
      idleText: 'The background agent finished: 3 files changed.',
    });
    await engine.liveTurn(client, 'C1', '100.1', '100.1', 'thread:100.1', PROJECT, 'look at this', {
      refs: [
        { name: 'a.png', url: 'https://files/a.png', mime: 'image/png', size: 10 },
        { name: 'movie.mov', url: 'https://files/m.mov', mime: 'video/quicktime', size: 10 },
      ],
      bearer: 'xoxb-home',
    });
  });
});

test('turn record: YouTrack draft turn', async () => {
  await record('yt-draft', async () => {
    const { engine, client } = harness({ ask: async () => 'Internal note: root cause is X.' });
    await mention(engine, client, 'draft a report', { ytDraftFor: 'SUP-12' });
  });
});

test('turn record: YouTrack auto-post succeeds', async () => {
  await record('yt-autopost-ok', async () => {
    const { engine, client } = harness({ ask: async () => 'Root cause is X.' });
    await mention(engine, client, 'report', {
      ytDraftFor: 'SUP-12',
      autoPost: async () => ({ url: 'https://yt/issue/SUP-12#c1', group: 'Support' }),
    });
  });
});

test('turn record: YouTrack auto-post fails → reviewable draft with the error', async () => {
  await record('yt-autopost-fail', async () => {
    const { engine, client } = harness({ ask: async () => 'Root cause is X.' });
    await mention(engine, client, 'report', {
      ytDraftFor: 'SUP-12',
      autoPost: async () => {
        throw new Error('403 forbidden');
      },
    });
  });
});

test('turn record: no free agent slot → waiting status', async () => {
  const prev = process.env.TURN_MAX_CONCURRENT;
  process.env.TURN_MAX_CONCURRENT = '1';
  try {
    await record('slot-wait', async () => {
      let release!: (v: string) => void;
      let calls = 0;
      const { engine, client } = harness({
        ask: () => (++calls === 1 ? new Promise<string>((r) => (release = r)) : Promise.resolve('B done.')),
      });
      const a = engine.liveTurn(client, 'C1', '100.1', '100.1', 'thread:100.1', PROJECT, 'a');
      await quiesce();
      const b = engine.liveTurn(client, 'C2', '300.1', '300.1', 'thread:300.1', PROJECT, 'b');
      await quiesce();
      release('A done.');
      await Promise.all([a, b]);
    });
  } finally {
    if (prev === undefined) delete process.env.TURN_MAX_CONCURRENT;
    else process.env.TURN_MAX_CONCURRENT = prev;
  }
});

// ── restart recovery ─────────────────────────────────────────────────────────
const inflightSeed = (store: Store) => {
  store.patchChat('thread:100.1', 'alpha', {
    sessionKey: 'sk-1',
    cmdId: 'cmd-1',
    inflight: { channel: 'C1', statusTs: '100.5', msgThreadTs: '100.1', startedAt: '1970-01-01T00:00:00.000Z' },
  });
};

async function recover(fake: FakeOpts, seed: (store: Store, journal: QueueJournal) => void, over: Partial<Config> = {}): Promise<void> {
  const { engine, client } = harness(fake, seed, over);
  const recovering = engine.resumeInflightTurns(() => client);
  await Promise.all(recovering.values());
  engine.resumeQueuedTurns(() => client, recovering);
}

test('turn record: in-flight turn recovered after a restart', async () => {
  await record('recover-ok', () => recover({}, inflightSeed));
});

// The recovery pulls the outbox too: the inflight record keeps the turn id (outbound-files, design D7).
test('turn record: a recovered turn posts what the agent saved in its outbox', async () => {
  await record('recover-outbox', () =>
    recover(
      { outbox: { files: [{ name: 'chart.png', mime: 'image/png', data: Buffer.from('png-bytes') }], skipped: [] } },
      (store) => {
        inflightSeed(store);
        const inf = store.getChat('thread:100.1')!.inflight!;
        store.patchChat('thread:100.1', 'alpha', { inflight: { ...inf, turnId: 't0-9' } });
      },
      { outboundFiles: true },
    ),
  );
});

// The same after a restart in a conversation that holds another domain's data: the recovery reads the marks and
// the recovered file post carries the marker block, as the live one does.
test('turn record: a recovered turn of a marked conversation posts its outbox with the marker block', async () => {
  await record('recover-outbox-marked', () =>
    recover(
      { outbox: { files: [{ name: 'chart.png', mime: 'image/png', data: Buffer.from('png-bytes') }], skipped: [] } },
      (store) => {
        inflightSeed(store);
        const inf = store.getChat('thread:100.1')!.inflight!;
        store.patchChat('thread:100.1', 'alpha', { inflight: { ...inf, turnId: 't0-9' } });
        store.setMarks('thread:100.1', { 'acme.example': ['m1'] });
      },
      { outboundFiles: true },
    ),
  );
});

test('turn record: recovered turn goes background, answer as a new message', async () => {
  await record('recover-background', () =>
    recover(
      {
        adopt: async (onLong) => {
          onLong();
          return { ok: true, status: 'ok', text: 'Recovered late.' };
        },
      },
      inflightSeed,
    ),
  );
});

// A record that names the person's message (written since `msgTs` joined the in-flight record): the recovery
// settles its mark as a live turn does — 👀 off, the outcome on. The scenarios above keep a record without the
// field, as written by an earlier version: they recover with no reaction calls at all.
const inflightSeedWithMsg = (store: Store) => {
  inflightSeed(store);
  const inf = store.getChat('thread:100.1')!.inflight!;
  store.patchChat('thread:100.1', 'alpha', { inflight: { ...inf, msgTs: '100.1' } });
};

test('turn record: a recovered turn settles the person’s message (working → done)', async () => {
  await record('recover-marks-done', () => recover({}, inflightSeedWithMsg));
});

test('turn record: a turn that could not be recovered marks the person’s message failed', async () => {
  await record('recover-marks-failed', () => recover({ adopt: async () => ({ ok: false, status: 'timeout', text: '' }) }, inflightSeedWithMsg));
});

test('turn record: in-flight turn not recoverable', async () => {
  await record('recover-lost', () => recover({ adopt: async () => ({ ok: false, status: 'timeout', text: '' }) }, inflightSeed));
});

// A turn interrupted while still preparing (no session yet): nothing to reattach to — the frozen status
// message says so and the in-flight marker goes, instead of "Preparing…" forever (found on the web canary).
test('turn record: a turn interrupted before its session started is finalized at boot', async () => {
  await record('recover-unprepared', async () => {
    const { engine, client, store } = harness({}, (st) => {
      st.patchChat('thread:100.1', 'alpha', { inflight: { channel: 'C1', statusTs: '100.5', msgThreadTs: '100.1', startedAt: '1970-01-01T00:00:00.000Z' } });
    });
    const recovering = engine.resumeInflightTurns(() => client);
    assert.equal(recovering.size, 1);
    await Promise.all(recovering.values());
    assert.equal(store.getChat('thread:100.1')?.inflight, undefined);
  });
});

test('turn record: queued turns replayed after a restart (plain reruns, non-plain asks for a resend)', async () => {
  await record('replay-queued', () =>
    recover({ ask: async () => 'Replayed.' }, (_store, journal) => {
      journal.add({
        turnId: 'tOLD-1',
        key: 'thread:100.1',
        slug: 'alpha',
        channel: 'C1',
        statusTs: '100.6',
        threadTs: '100.1',
        msgTs: '100.3',
        question: 'plain one',
        plain: true,
      });
      journal.add({
        turnId: 'tOLD-2',
        key: 'thread:100.1',
        slug: 'alpha',
        channel: 'C1',
        statusTs: '100.7',
        threadTs: '100.1',
        msgTs: '100.4',
        question: 'with files',
        plain: false,
      });
    }),
  );
});

// ── the message ledger (agent-messaging D13, task 4.1): a project with `messaging` ────────────────
// Not a call snapshot: what the engine hands the session and keeps in state. A project without the
// block is pinned by every snapshot above.
function ledgerHarness(seed?: (store: Store) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-turnledger-'));
  const store = new Store(join(dir, 'state.json'));
  seed?.(store);
  const project = { ...PROJECT, messaging: { send: true } } as ProjectConfig;
  const seen: { ledger?: boolean; attachLedger?: boolean; askUuid?: string; inflightUuid?: string; adoptUuid?: string } = {};
  const openChatFake = (async (_cfg: unknown, _store: unknown, opts: { ledger?: boolean; attachLedger?: boolean; attach?: unknown; onOpen?: (i: { sessionKey: string; cmdId: string; ledger: boolean }) => void }) => {
    seen.ledger = opts.ledger;
    seen.attachLedger = opts.attachLedger;
    // As openSession does: a reattach keeps the recorded mode, a fresh spawn follows the configuration.
    const ledger = (opts.attach ? opts.attachLedger : opts.ledger) === true;
    opts.onOpen?.({ sessionKey: 'sk-1', cmdId: 'cmd-1', ledger });
    const session = {
      ask: async (_p: string, _s: unknown, _sig: unknown, _q: unknown, _l: unknown, uuid?: string) => {
        seen.askUuid = uuid;
        seen.inflightUuid = store.getChat('thread:100.1')?.inflight?.uuid;
        return 'Done.';
      },
      adoptInflight: async (_s: unknown, _l: unknown, uuid?: string) => {
        seen.adoptUuid = uuid;
        return { ok: true, status: 'ok', text: 'Recovered.' };
      },
      sessionId: () => 'sess-1',
      attachInfo: () => ({ sessionKey: 'sk-1', cmdId: 'cmd-1' }),
      contextLost: () => false,
      lastUsage: () => undefined,
      ingest: async () => ({ preamble: '', skipped: [] }),
      collectOutbox: async () => ({ files: [], skipped: [] }),
      close: async () => {},
      setIdleNotify: () => {},
      hasLedger: () => ledger,
      injectRefusal: () => undefined,
      backgroundTasks: () => [],
      pendingTurnTakenUp: () => false,
      inject: async () => ({ kind: 'refused', reason: 'n/a' }),
      recoverInjected: async () => ({ kind: 'refused', reason: 'n/a' }),
    } as unknown as ChatSession;
    return session;
  }) as unknown as typeof openChat;
  const engine = createTurnEngine(cfg, store, { current: { projects: [project] } } as unknown as RegistryRef, {
    openChat: openChatFake,
    journal: new QueueJournal(join(dir, 'queue.jsonl')),
    usageLog: new UsageLog(join(dir, 'usage')),
    feedbackLog: new FeedbackLog(join(dir, 'feedback')),
    drafts: new DraftStore(join(dir, 'drafts')),
  });
  const client = slackDriver(new bolt.webApi.WebClient('xoxb-home', { slackApiUrl: url, retryConfig: { retries: 0 } }));
  return { engine, store, client, project, seen };
}

test('turn — a project with `messaging`: its session opens with the ledger; the turn’s uuid goes to ask() and is kept with the inflight marker', async () => {
  const { engine, store, client, project, seen } = ledgerHarness();
  await engine.liveTurn(client, 'C1', '100.1', '100.1', 'thread:100.1', project, 'hello');
  await quiesce();
  assert.equal(seen.ledger, true);
  assert.equal(seen.attachLedger, false);
  assert.match(seen.askUuid ?? '', /^[0-9a-f-]{36}$/);
  assert.equal(seen.inflightUuid, seen.askUuid, 'the inflight marker carries the uuid while the turn runs');
  assert.equal(store.getChat('thread:100.1')?.ledger, true, 'the spawn mode is recorded with the chat');
  assert.equal(store.getChat('thread:100.1')?.inflight, undefined, 'cleared when the turn settles');
});

test('turn — after a restart, a ledger session reattaches in its recorded mode and the recovered turn settles on its own uuid', async () => {
  const uuid = '00000000-0000-4000-8000-00000000c0de';
  const { engine, client, seen } = ledgerHarness((store) =>
    store.patchChat('thread:100.1', 'alpha', {
      sessionKey: 'sk-1',
      cmdId: 'cmd-1',
      ledger: true,
      inflight: { channel: 'C1', statusTs: '100.5', msgThreadTs: '100.1', startedAt: '1970-01-01T00:00:00.000Z', uuid },
    }),
  );
  const recovering = engine.resumeInflightTurns(() => client);
  await Promise.all(recovering.values());
  await quiesce();
  assert.equal(seen.attachLedger, true);
  assert.equal(seen.adoptUuid, uuid);
});

test('marks — fresh session: 🔄 Restart session ends the conversation’s marks; compaction (a new session id) keeps them', async () => {
  const { engine, store, project } = ledgerHarness();
  store.setChat({ threadTs: 'thread:100.1', slug: 'alpha', sessionId: 'sess-1', updatedAt: '2026-10-17T08:00:00.000Z' });
  store.setMarks('thread:100.1', { bluefin: ['bluefin'] });
  store.patchChat('thread:100.1', 'alpha', { sessionId: 'sess-2' }); // compaction forks the CLI session id
  assert.deepEqual(store.getMarks('thread:100.1'), { bluefin: ['bluefin'] });
  await engine.restartSession('thread:100.1', project);
  assert.deepEqual(store.getMarks('thread:100.1'), {});
});

test('marks — a turn in a marked conversation posts and updates with the marker; an unmarked one does not', async () => {
  const run = async (marked: boolean) => {
    const { engine, store, client } = harness({ ask: async () => 'An answer built on bluefin’s data.' });
    if (marked) store.setMarks('thread:100.1', { bluefin: ['bluefin'] });
    api.reset();
    await engine.liveTurn(client, 'C1', '100.1', '100.1', 'thread:100.1', PROJECT, 'go on');
    await quiesce();
    return api.calls.filter((c) => c.method === 'chat.update' || c.method === 'chat.postMessage');
  };
  const marked = await run(true);
  const finalUpdate = marked.filter((c) => c.method === 'chat.update').at(-1)!;
  assert.match(String((finalUpdate.payload as Record<string, unknown>).metadata), /aven_marked/, 'the answer’s update carries the marker');
  const plain = await run(false);
  assert.ok(plain.every((c) => !('metadata' in (c.payload as Record<string, unknown>))), 'unmarked: no metadata anywhere');
});

// ── shadow conversations through the engine (agent-messaging D10, task 5.7–5.8) ──────────────────────
// Not call snapshots: the shadow driver posts nothing to Slack, and the Slack keys beside them keep the
// snapshots above byte-identical.
const SHADOW_KEY = `a2a:home:${'a'.repeat(24)}:alpha`;
function shadowEngine(o: { adopt?: () => Promise<{ ok: boolean; status: string; text: string }>; ask?: () => Promise<string>; seed?: (s: Store, j: QueueJournal) => void } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-turnshadow-'));
  const store = new Store(join(dir, 'state.json'));
  const journal = new QueueJournal(join(dir, 'queue.jsonl'));
  o.seed?.(store, journal);
  const recovered: { key: string; r: { ok: boolean; status: string; text: string } }[] = [];
  const shadowPosts: string[] = [];
  const shadowDriverFake = { ...slackDriver(new bolt.webApi.WebClient('xoxb-home', { slackApiUrl: url, retryConfig: { retries: 0 } })), post: async (_t: unknown, v: { kind: string }) => (shadowPosts.push(v.kind), { conv: SHADOW_KEY, id: `s${shadowPosts.length}` }), update: async () => {} } as unknown as ChatDriver;
  const usage = new UsageLog(join(dir, 'usage'));
  const engine = createTurnEngine(cfg, store, reg, {
    openChat: fakeOpenChat({ ask: o.ask, ...(o.adopt ? { adopt: o.adopt } : {}) }),
    journal,
    usageLog: usage,
    feedbackLog: new FeedbackLog(join(dir, 'feedback')),
    drafts: new DraftStore(join(dir, 'drafts')),
    shadow: { driver: shadowDriverFake, opts: () => ({ origin: { slug: 'home/owen-ops', taskId: 'a'.repeat(24) } }), recovered: async (key, r) => void recovered.push({ key, r }) },
  });
  return { engine, store, recovered, shadowPosts, usage };
}

test('shadow — restart mid-answer: the in-flight shadow turn is recovered into its task (not into Slack) and metered with the task’s origin', async () => {
  const h = shadowEngine({
    seed: (s) => s.patchChat(SHADOW_KEY, 'alpha', { sessionKey: 'sk-9', cmdId: 'cmd-9', inflight: { channel: SHADOW_KEY, statusTs: 's1', startedAt: '1970-01-01T00:00:00.000Z' } }),
  });
  api.reset();
  const rec = h.engine.resumeInflightTurns(() => assert.fail('no Slack driver for a shadow key'));
  await Promise.all(rec.values());
  assert.deepEqual(h.recovered, [{ key: SHADOW_KEY, r: { ok: true, status: 'ok', text: 'Recovered.' } }]);
  assert.equal(api.calls.length, 0, 'nothing to Slack');
  assert.equal(h.store.getChat(SHADOW_KEY)?.inflight, undefined);
  const u = h.usage.read(86_400_000) as { key: string; taskId?: string; originSlug?: string }[];
  assert.deepEqual(u.map((x) => [x.key, x.originSlug, x.taskId]), [[SHADOW_KEY, 'home/owen-ops', 'a'.repeat(24)]]);
  assert.equal('user' in u[0]!, false, 'a task from an agent names no person (agent-mcp-endpoint)');
});

test('shadow — recovery fails: the task hears it (the service ends it `failed`)', async () => {
  const h = shadowEngine({
    adopt: async () => ({ ok: false, status: 'timeout', text: '' }),
    seed: (s) => s.patchChat(SHADOW_KEY, 'alpha', { sessionKey: 'sk-9', cmdId: 'cmd-9', inflight: { channel: SHADOW_KEY, statusTs: 's1', startedAt: '1970-01-01T00:00:00.000Z' } }),
  });
  const rec = h.engine.resumeInflightTurns(() => assert.fail('no Slack driver'));
  await Promise.all(rec.values());
  assert.deepEqual(h.recovered.map((x) => x.r.ok), [false]);
});

test('shadow — a queued shadow turn is replayed through the shadow driver with its task’s options', async () => {
  let asked = 0;
  const h = shadowEngine({
    ask: async () => (asked++, 'Answer.'),
    seed: (_s, j) => j.add({ turnId: 'tq', key: SHADOW_KEY, slug: 'alpha', channel: SHADOW_KEY, statusTs: 's0', question: '[Task from another agent …]', plain: true, origin: { slug: 'home/owen-ops', taskId: 'a'.repeat(24) } }),
  });
  api.reset();
  const rec = h.engine.resumeInflightTurns(() => assert.fail('no Slack driver'));
  h.engine.resumeQueuedTurns(() => assert.fail('no Slack driver for a shadow key'), rec);
  await new Promise((r) => setTimeout(r, 100));
  await quiesce();
  assert.equal(asked, 1);
  assert.ok(h.shadowPosts.length > 0, 'through the shadow driver');
  assert.equal(api.calls.length, 0);
});

test('shadow — incoming burst: shadow turns take at most half of the turn slots; a person’s turn still runs', async () => {
  const releases: (() => void)[] = [];
  let started = 0;
  const h = shadowEngine({ ask: () => new Promise<string>((r) => (started++, releases.push(() => r('ok')))) });
  const shadowDriverFake = { capabilities: { reactions: false, privateReplies: 'fallback', threadRepliesNeedMention: false }, post: async () => ({ conv: 'x', id: 'y' }), update: async () => {}, mark: async () => {}, permalink: async () => undefined } as unknown as ChatDriver;
  const keys = ['b', 'c', 'd'].map((x) => `a2a:home:${x.repeat(24)}:alpha`);
  const turns = keys.map((k) => h.engine.liveTurn(shadowDriverFake, k, undefined, undefined, k, PROJECT, 'task'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(started, 2, 'TURN_MAX_CONCURRENT 4 → 2 shadow turns at a time');
  const client = slackDriver(new bolt.webApi.WebClient('xoxb-home', { slackApiUrl: url, retryConfig: { retries: 0 } }));
  const person = h.engine.liveTurn(client, 'C1', '100.1', '100.1', 'thread:100.1', PROJECT, 'hi');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(started, 3, 'a person’s turn takes one of the other slots');
  releases.shift()!();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(started, 4, 'the third shadow turn starts when one ends');
  for (const r of releases.splice(0)) r();
  await Promise.all([...turns, person]);
  await quiesce();
});

test('turn: only a project whose card offers skills asks openChat to scan them (agent-skills) — every other project opens as before', async () => {
  const opened: Record<string, unknown>[] = [];
  const { engine, client } = harness({ opened });
  await mention(engine, client, 'hello');
  await engine.liveTurn(client, 'C1', '100.2', '100.2', 'thread:100.2', { ...PROJECT, messaging: { skills: ['brand-profile'] } } as ProjectConfig, 'hello');
  await engine.liveTurn(client, 'C1', '100.3', '100.3', 'thread:100.3', { ...PROJECT, messaging: { send: true } } as ProjectConfig, 'hello');
  await quiesce();
  assert.equal(opened.length, 3);
  assert.equal('scanSkills' in opened[0]!, false, 'no messaging block: the option is absent');
  assert.equal(opened[1]!.scanSkills, true, 'messaging.skills set: scan');
  assert.equal('scanSkills' in opened[2]!, false, 'messaging without skills: absent');
});
