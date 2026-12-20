// The turn engine's gate for a host project (OpenSpec host-driver): over the real engine with a scripted session
// factory that records every open — a refused turn must open no session on the machine, and say why in the chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Config } from './config.js';
import { Store } from './state.js';
import { QueueJournal } from './queuejournal.js';
import { UsageLog } from './metering.js';
import { FeedbackLog } from './feedback.js';
import type { ProjectConfig, RegistryRef } from './projects.js';
import type { ChatSession, openChat } from './tasks.js';
import type { ChatDriver, ConvTarget } from './chat/driver.js';
import type { MessageView } from './chat/views.js';
import type { ChatDriverName } from './chat/drivers.js';
import { createTurnEngine } from './turn.js';
import { HOST_REFUSAL } from './hostproject.js';

const DESK = { slug: 'desk', repos: [], driver: 'host', hostDir: '~/code' } as ProjectConfig;
const SHOP = { slug: 'shop', repos: ['Org/shop'] } as ProjectConfig;
const reg = { current: { projects: [DESK, SHOP] } } as unknown as RegistryRef;
const cfg = { sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 30 } } as unknown as Config;

function harness(named: (surface: ChatDriverName | undefined, user: string) => boolean, ask?: (onQuestion: (q: never[]) => Promise<unknown>) => Promise<string>) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-hostturn-'));
  const store = new Store(join(dir, 'state.json'));
  const opened: { slug: string; hostDir?: string; driver?: string }[] = [];
  const open = (async (_c: unknown, _s: unknown, opts: { slug: string; hostDir?: string; driver?: string }) => {
    opened.push({ slug: opts.slug, ...(opts.hostDir ? { hostDir: opts.hostDir } : {}), ...(opts.driver ? { driver: opts.driver } : {}) });
    return {
      ask: async (_p: string, _s: unknown, _sig: unknown, onQuestion: (q: never[]) => Promise<unknown>) => (ask ? ask(onQuestion) : 'Done.'),
      sessionId: () => 'sess-1',
      attachInfo: () => undefined,
      adoptInflight: async () => ({ ok: true, status: 'ok', text: '' }),
      contextLost: () => false,
      lastUsage: () => undefined,
      ingest: async () => ({ preamble: '', skipped: [] }),
      collectOutbox: async () => ({ files: [], skipped: [] }),
      close: async () => {},
      setIdleNotify: () => {},
      hasLedger: () => false,
      injectRefusal: () => 'no ledger',
      backgroundTasks: () => [],
      pendingTurnTakenUp: () => false,
      inject: async () => ({ kind: 'refused', reason: 'no ledger' }),
      recoverInjected: async () => ({ kind: 'refused', reason: 'no ledger' }),
      idleState: () => ({ background: 0, injected: 0, selfTurn: false }),
      processEnded: () => {},
    } as ChatSession;
  }) as unknown as typeof openChat;
  const engine = createTurnEngine(cfg, store, reg, {
    openChat: open,
    journal: new QueueJournal(join(dir, 'queue.jsonl')),
    usageLog: new UsageLog(join(dir, 'usage')),
    feedbackLog: new FeedbackLog(join(dir, 'feedback')),
    surface: 'slack',
    namedOperator: named,
  });
  return { engine, store, opened };
}

function chatDriver(posts: { to: ConvTarget; view: MessageView }[]): ChatDriver {
  let n = 0;
  return {
    post: async (to: ConvTarget, view: MessageView) => {
      posts.push({ to, view });
      return { conv: to.conv, id: `1700000000.${String(++n).padStart(6, '0')}` };
    },
    update: async () => {},
    mark: async () => {},
    permalink: async () => undefined,
  } as unknown as ChatDriver;
}

const owen = (surface: ChatDriverName | undefined, user: string): boolean => surface === undefined && user === 'U_OWEN';
const refusedText = (posts: { view: MessageView }[]): boolean => posts.some((p) => p.view.kind === 'text' && p.view.text === `🔒 ${HOST_REFUSAL}`);

test('host turn — a named operator opens a session on the machine, with the project\'s hostDir', async () => {
  const { engine, opened } = harness(owen);
  await engine.liveTurn(chatDriver([]), 'C1', undefined, '1700000000.000001', 'thread:1700000000.000001', DESK, 'what is in ~/code?', undefined, { asker: 'U_OWEN' });
  assert.deepEqual(opened, [{ slug: 'desk', hostDir: '~/code', driver: 'host' }]);
});

test('host turn — anybody else gets the refusal in the chat and no session is opened; a sandbox project is untouched', async () => {
  const { engine, opened } = harness(owen);
  const posts: { to: ConvTarget; view: MessageView }[] = [];
  let settled: string | undefined;
  await engine.liveTurn(chatDriver(posts), 'C1', undefined, '1700000000.000002', 'thread:1700000000.000002', DESK, 'rm -rf ~', undefined, {
    asker: 'U_MIRA',
    onSettle: async (o, r) => void (settled = `${o}: ${r}`),
  });
  await engine.liveTurn(chatDriver(posts), 'C1', undefined, '1700000000.000003', 'thread:1700000000.000003', DESK, 'a poller', undefined, { automatic: true });
  await engine.liveTurn(chatDriver(posts), 'C1', undefined, '1700000000.000004', 'thread:1700000000.000004', DESK, 'a task', undefined, { asker: 'U_OWEN', origin: { slug: 'shop', taskId: 'k1' } });
  assert.deepEqual(opened, []);
  assert.equal(posts.filter((p) => p.view.kind === 'text').length, 3);
  assert.ok(refusedText(posts));
  await new Promise((r) => setImmediate(r));
  assert.equal(settled, `error: ${HOST_REFUSAL}`);
  await assert.rejects(engine.runAsk('cron:tidy:desk', DESK, 'tidy'), { message: HOST_REFUSAL });
  // Not a host project: no gate, whoever asks.
  await engine.liveTurn(chatDriver([]), 'C2', undefined, '1700000000.000005', 'thread:1700000000.000005', SHOP, 'hi', undefined, { asker: 'U_MIRA' });
  assert.deepEqual((opened as { slug: string }[]).map((o) => o.slug), ['shop']);
});

test('host turn — a routine runs when a named operator made it, and not when somebody else did', async () => {
  const { engine, store, opened } = harness(owen);
  const base = { slug: 'desk', channel: 'C1', cron: '0 9 * * *', tz: 'UTC', spec: '9:00', prompt: 'disk usage', enabled: true };
  const mine = store.addRoutine({ ...base, createdBy: 'U_OWEN' });
  const theirs = store.addRoutine({ ...base, createdBy: 'U_MIRA' });
  const posts: { to: ConvTarget; view: MessageView }[] = [];
  await engine.liveTurn(chatDriver(posts), 'C1', undefined, '1700000000.000006', 'thread:1700000000.000006', DESK, 'disk usage', undefined, { routine: { id: mine.id, label: mine.id } });
  await engine.liveTurn(chatDriver(posts), 'C1', undefined, '1700000000.000007', 'thread:1700000000.000007', DESK, 'disk usage', undefined, { routine: { id: theirs.id, label: theirs.id } });
  assert.deepEqual(opened.map((o) => o.slug), ['desk']);
  assert.ok(refusedText(posts));
});

test('host turn — only a person who may drive the project answers the agent\'s question; a sandbox project\'s is anybody\'s', async () => {
  let release!: () => void;
  const asked = new Promise<void>((r) => (release = r));
  const { engine } = harness(owen, async (onQuestion) => {
    const answer = onQuestion([{ question: 'Delete the build dir?', options: [{ label: 'Yes' }, { label: 'No' }] }] as never);
    release();
    await answer;
    return 'Done.';
  });
  const posts: { to: ConvTarget; view: MessageView }[] = [];
  const turn = engine.liveTurn(chatDriver(posts), 'C1', undefined, '1700000000.000008', 'thread:1700000000.000008', DESK, 'clean up', undefined, { asker: 'U_OWEN' });
  await asked;
  await new Promise((r) => setImmediate(r));
  const q = posts.find((p) => p.view.kind === 'question')!.view as Extract<MessageView, { kind: 'question' }>;
  const entry = engine.questions.get(q.qid)!;
  assert.equal(entry.mayAnswer?.('U_MIRA'), false);
  assert.equal(entry.mayAnswer?.('U_OWEN'), true);
  entry.picks.set(0, new Set([1]));
  engine.questions.finalize(entry, q.qid);
  await turn;
});

test('host memory reads — the reader\'s `cmd:` key under the gate: an operator reads, anybody else is refused', () => {
  const { engine } = harness(owen);
  assert.equal(engine.hostRefusal('cmd:U_OWEN:desk', DESK, 'U_OWEN'), undefined);
  assert.equal(engine.hostRefusal('cmd:U_MIRA:desk', DESK, 'U_MIRA'), HOST_REFUSAL);
  assert.equal(engine.hostRefusal('T0CLIENT22:cmd:U_OWEN:desk', DESK, 'U_OWEN'), HOST_REFUSAL);
  assert.equal(engine.hostRefusal('cmd:U_MIRA:shop', SHOP, 'U_MIRA'), undefined, 'a sandbox project: no gate');
});
