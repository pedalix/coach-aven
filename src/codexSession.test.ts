import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CODEX_REATTACH_PREFIX, CODEX_SESSION_PREFIX, CodexSession, NEVER_REACHED, type CodexSessionOpts } from './codexSession.js';
import type { CodexCredit } from './codex.js';
import type { SandboxHandle } from './driver.js';
import { DEFAULT_GIT_IDENTITY } from './gitidentity.js';
import { mcpServer } from './hosttools.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

// A fake sandbox running a scripted `codex app-server`: every line the session writes is parsed into `writes`, and
// `answer` decides the reply to each request (by method). `push` sends a server message (a notification or request).
// `o.snapshot`: the output a process has written already — what a reattaching bot reads, and what a new subscription
// replays first (the driver's contract); `o.replay`: that replay when the process wrote more in between.
// `o.running: false`: the process is gone.
// `o.deleting`: the deletion of the sandbox session waits for it (a slow container).
function fakeServer(answer: (m: Any) => unknown = () => ({}), o: { snapshot?: string; replay?: string; running?: boolean; deleting?: Promise<void> } = {}) {
  let onStdout: ((chunk: string) => void) | undefined;
  let exit: (() => void) | undefined;
  const writes: Any[] = [];
  const started: string[] = [];
  const deleted: string[] = [];
  const push = (m: unknown) => onStdout?.(JSON.stringify(m) + '\n');
  const handle: SandboxHandle = {
    name: 'fake',
    started: true,
    exec: async () => ({ exitCode: 0, result: '' }),
    uploadFile: async () => {},
    createSession: async () => {},
    startSessionCommand: async (_k, command) => {
      started.push(command);
      return { cmdId: 'cmd1' };
    },
    sessionCommandRunning: async () => o.running !== false,
    sessionCommandLogs: async () => o.snapshot ?? '',
    streamSessionCommandLogs: (_k, _c, cb) => {
      onStdout = cb;
      if (o.replay ?? o.snapshot) cb((o.replay ?? o.snapshot)!);
      return new Promise<void>((resolve) => (exit = resolve));
    },
    sendSessionInput: async (_k, _c, line) => {
      for (const l of line.split('\n')) {
        if (!l.trim()) continue;
        const m = JSON.parse(l);
        writes.push(m);
        if (m.method && m.id !== undefined) {
          const r = answer(m);
          queueMicrotask(() => push(r instanceof Error ? { id: m.id, error: { code: -1, message: r.message } } : { id: m.id, result: r }));
        }
      }
    },
    deleteSession: async (k) => {
      deleted.push(k);
      await o.deleting;
    },
  };
  return { handle, push, writes, started, deleted, exit: () => exit?.() };
}

const SUB: CodexCredit = { kind: 'subscription', accessToken: 'acc-1', accountId: 'acct-1', source: '/home/u/.codex/auth.json' };
const tick = () => new Promise((r) => setImmediate(r));

const THREAD = 'th-1';
const TURN = 'tu-1';
const standard = (m: Any): unknown => {
  if (m.method === 'thread/start' || m.method === 'thread/resume') return { thread: { id: THREAD } };
  if (m.method === 'turn/start') return { turn: { id: TURN, status: 'inProgress', items: [] } };
  return {};
};

async function openFake(o: Partial<CodexSessionOpts> = {}, answer = standard) {
  const f = fakeServer(answer);
  const s = new CodexSession(f.handle, { cwd: '/root/work/acme', model: 'gpt-6.3-astra', effort: 'medium', identity: DEFAULT_GIT_IDENTITY, credit: () => SUB, systemPrompt: 'Be helpful.', ...o });
  await s.open();
  return { s, ...f };
}
const methods = (writes: Any[]) => writes.filter((w) => w.method).map((w) => w.method);

test('open — initialize, login with the access token, a thread with the bot tools, ask_user and the MCP servers', async () => {
  const host = mcpServer('host', [{ name: 'echo', description: 'Echo.', inputSchema: { type: 'object' }, call: async () => ({ text: 'x' }) }]);
  const { s, writes, started } = await openFake({ hostServers: [{ name: 'host', handle: host }], mcp: [{ name: 'web', url: 'https://mcp.example/x' }], avenSession: 'C1:2' });
  assert.deepEqual(methods(writes), ['initialize', 'initialized', 'account/login/start', 'thread/start']);
  assert.equal(writes[0].params.capabilities.experimentalApi, true);
  // Streams the session never reads are opted out of; what it reads is not.
  assert.ok(writes[0].params.capabilities.optOutNotificationMethods.includes('item/agentMessage/delta'));
  assert.equal(writes[0].params.capabilities.optOutNotificationMethods.includes('item/completed'), false);
  assert.deepEqual(writes[2].params, { type: 'chatgptAuthTokens', accessToken: 'acc-1', chatgptAccountId: 'acct-1', chatgptPlanType: null });
  const t = writes[3].params;
  assert.equal(t.cwd, '/root/work/acme');
  assert.equal(t.approvalPolicy, 'never');
  assert.equal(t.sandbox, 'danger-full-access');
  assert.equal(t.developerInstructions, 'Be helpful.');
  // The project's MCP servers; the ChatGPT account's own apps and plugins are off (codex-agent-hardening D4).
  assert.deepEqual(t.config, { mcp_servers: { web: { url: 'https://mcp.example/x' } }, features: { apps: false, plugins: false } });
  assert.deepEqual(t.dynamicTools.map((d: Any) => `${d.type}:${d.name}`), ['namespace:host', 'function:ask_user']);
  assert.equal(s.sessionId(), THREAD);
  assert.match(started[0]!, /AVEN_SESSION='C1:2' codex app-server$/);
  assert.doesNotMatch(started[0]!, /acc-1/); // the credit never goes on the command line
});

test('open — a stored thread is resumed; one that cannot be is replaced and reported once', async () => {
  const ok = await openFake({ resumeSessionId: 'th-old' });
  assert.deepEqual(methods(ok.writes).slice(-1), ['thread/resume']);
  assert.equal(ok.writes.at(-1).params.threadId, 'th-old');
  assert.deepEqual(ok.writes.at(-1).params.config.features, { apps: false, plugins: false }); // a resumed thread too
  assert.equal(ok.s.resumeDropped(), false);

  const gone = await openFake({ resumeSessionId: 'th-old' }, (m) => (m.method === 'thread/resume' ? new Error('no rollout') : standard(m)));
  assert.deepEqual(methods(gone.writes).slice(-2), ['thread/resume', 'thread/start']);
  assert.equal(gone.s.resumeDropped(), true);
  assert.equal(gone.s.resumeDropped(), false);
});

test('open — no credit: no process is started', async () => {
  const f = fakeServer();
  const s = new CodexSession(f.handle, { cwd: '/w', model: 'm', identity: DEFAULT_GIT_IDENTITY, credit: () => { throw new Error('No Codex credit: set OPENAI_API_KEY'); } });
  await assert.rejects(s.open(), /No Codex credit/);
  assert.equal(f.started.length, 0);
});

test('a turn — steps, narration, the final message as the answer, and its own token usage', async () => {
  const { s, push, writes } = await openFake();
  push({ method: 'thread/tokenUsage/updated', params: { threadId: THREAD, turnId: 'before', tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 20, outputTokens: 7 } } } });
  const steps: string[] = [];
  const turn = s.send('fix the test', (x) => steps.push(x));
  await tick();
  const ts = writes.find((w) => w.method === 'turn/start');
  assert.deepEqual(ts.params, { threadId: THREAD, input: [{ type: 'text', text: 'fix the test', text_elements: [] }], effort: 'medium' });
  push({ method: 'item/started', params: { threadId: THREAD, turnId: TURN, item: { type: 'userMessage', id: 'u' } } });
  push({ method: 'item/completed', params: { threadId: THREAD, turnId: TURN, item: { type: 'agentMessage', id: 'm1', text: 'Looking at the failing test first.' } } });
  push({ method: 'item/started', params: { threadId: THREAD, turnId: TURN, item: { type: 'commandExecution', id: 'c', command: 'npm test' } } });
  push({ method: 'item/started', params: { threadId: 'subagent-thread', turnId: 'x', item: { type: 'commandExecution', id: 'c2', command: 'ls' } } });
  push({ method: 'item/completed', params: { threadId: THREAD, turnId: TURN, item: { type: 'agentMessage', id: 'm2', text: 'Fixed: the date was off by one.' } } });
  push({ method: 'thread/tokenUsage/updated', params: { threadId: THREAD, turnId: TURN, tokenUsage: { total: { inputTokens: 400, cachedInputTokens: 80, outputTokens: 28 } } } });
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'completed', items: [] } } });
  const r = await turn;
  assert.equal(r.status, 'ok');
  assert.equal(r.resultText, 'Fixed: the date was off by one.');
  assert.equal(r.started, true);
  assert.deepEqual(steps, ['💬 _Looking at the failing test first._', '⚙️ npm test']);
  assert.deepEqual(r.usage, {
    inputTokens: 240, cacheReadTokens: 60, outputTokens: 21, credit: 'subscription', model: 'gpt-6.3-astra',
    estimate: { date: '2026-12-29', usd: 0.002784, upper: 0.002784 },
  });
});

test('a failed turn carries the reason; a second send while one runs is busy', async () => {
  const { s, push } = await openFake();
  const turn = s.send('go');
  await tick();
  assert.equal((await s.send('again')).status, 'busy');
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'failed', error: { message: 'usage limit reached' }, items: [] } } });
  const r = await turn;
  assert.equal(r.status, 'error');
  assert.equal(r.resultText, 'usage limit reached');
});

test('cancel — turn/interrupt for the running turn, then the turn ends canceled', async () => {
  const { s, push, writes, exit } = await openFake();
  const ac = new AbortController();
  const turn = s.send('long job', undefined, ac.signal);
  await tick();
  ac.abort();
  await tick();
  const intr = writes.find((w) => w.method === 'turn/interrupt');
  assert.deepEqual(intr.params, { threadId: THREAD, turnId: TURN });
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'interrupted', items: [] } } });
  await tick();
  exit();
  assert.equal((await turn).status, 'canceled');
});

// `turn/interrupt` stops the model, not the command the turn had started: the conversation's process is ended with it.
test('cancel — the conversation\'s process is ended, and the turn says canceled only once it is gone', async () => {
  const f = fakeServer(standard);
  const s = new CodexSession(f.handle, { cwd: '/w', model: 'm', identity: DEFAULT_GIT_IDENTITY, credit: () => SUB });
  await s.open();
  const ac = new AbortController();
  let settled = false;
  const turn = s.send('long job', undefined, ac.signal).then((r) => ((settled = true), r));
  await tick();
  ac.abort();
  await tick();
  f.push({ method: 'item/completed', params: { threadId: THREAD, item: { type: 'agentMessage', text: 'Half done.' } } });
  f.push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'interrupted', items: [] } } });
  await tick();
  assert.deepEqual(f.deleted, [s.attachInfo()!.sessionKey]); // the process is being ended …
  assert.equal(s.isDead(), true); // … no further turn goes to it …
  assert.equal(settled, false); // … and the person is not told "canceled" while its command may still run
  f.exit(); // the process's output ends: it is gone
  const r = await turn;
  assert.deepEqual([r.status, r.resultText], ['canceled', 'Half done.']);
  assert.equal((await s.send('next')).resultText, 'session not open'); // the chat session opens a new process for it
});

test('cancel — a sandbox that does not answer: the turn is canceled after the wait all the same, once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeServer(standard, { deleting: new Promise<void>(() => {}) });
  const s = new CodexSession(f.handle, { cwd: '/w', model: 'm', identity: DEFAULT_GIT_IDENTITY, credit: () => SUB });
  await s.open();
  const ac = new AbortController();
  let results = 0;
  const turn = s.send('long job', undefined, ac.signal).then((r) => (results++, r));
  await tick();
  ac.abort();
  await tick();
  f.push({ method: 'item/completed', params: { threadId: THREAD, item: { type: 'agentMessage', text: 'Half done.' } } });
  f.push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'interrupted', items: [] } } });
  await tick();
  t.mock.timers.tick(4_999);
  await tick();
  assert.equal(results, 0);
  t.mock.timers.tick(1);
  const r = await turn;
  assert.deepEqual([r.status, r.resultText], ['canceled', 'Half done.']);
  // The grace timer of the interrupt (10 s) no longer fires a second, emptier result.
  t.mock.timers.tick(20_000);
  f.exit();
  await tick();
  assert.equal(results, 1);
  assert.equal(f.deleted.length, 1);
});

test('cancel — Codex never answers the interrupt: after the grace the process is ended and the turn canceled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeServer(standard);
  const s = new CodexSession(f.handle, { cwd: '/w', model: 'm', identity: DEFAULT_GIT_IDENTITY, credit: () => SUB });
  await s.open();
  const ac = new AbortController();
  const turn = s.send('long job', undefined, ac.signal);
  await tick();
  ac.abort();
  await tick();
  assert.equal(f.deleted.length, 0);
  t.mock.timers.tick(10_000);
  await tick();
  assert.equal(f.deleted.length, 1);
  f.exit();
  assert.equal((await turn).status, 'canceled');
});

test('cancel — the process ends before Codex says "interrupted": the turn is canceled, not "process exited"', async () => {
  const f = fakeServer(standard);
  const s = new CodexSession(f.handle, { cwd: '/w', model: 'm', identity: DEFAULT_GIT_IDENTITY, credit: () => SUB });
  await s.open();
  const ac = new AbortController();
  const turn = s.send('long job', undefined, ac.signal);
  await tick();
  f.push({ method: 'item/completed', params: { threadId: THREAD, item: { type: 'agentMessage', text: 'So far.' } } });
  ac.abort();
  await tick();
  f.exit();
  const r = await turn;
  assert.deepEqual([r.status, r.resultText], ['canceled', 'So far.']);
  // Without a cancel the same end is an error, as it was.
  const g = await openFake();
  const plain = g.s.send('go');
  await tick();
  g.exit();
  assert.deepEqual([(await plain).status, (await plain).resultText], ['error', 'codex process exited']);
});

test('a bot tool call — the namespace route answers a tools/call, its text comes back', async () => {
  const seen: Any[] = [];
  const host = mcpServer('host', [{ name: 'propose_change', description: 'p', inputSchema: { type: 'object' }, call: async (a, ctx) => (seen.push({ a, ctx }), { text: 'card posted' }) }]);
  const { s, push, writes } = await openFake({ hostServers: [{ name: 'host', handle: host }] });
  const turn = s.send('add a tool');
  await tick();
  push({ id: 0, method: 'item/tool/call', params: { threadId: THREAD, turnId: TURN, callId: 'call_7', namespace: 'host', tool: 'propose_change', arguments: { what: 'x' } } });
  await tick();
  await tick();
  assert.deepEqual(seen, [{ a: { what: 'x' }, ctx: { requestId: 'call_7' } }]);
  assert.deepEqual(writes.find((w) => w.id === 0 && w.result), { id: 0, result: { contentItems: [{ type: 'inputText', text: 'card posted' }], success: true } });
  push({ id: 1, method: 'item/tool/call', params: { threadId: THREAD, turnId: TURN, callId: 'c8', namespace: 'nope', tool: 't', arguments: {} } });
  await tick();
  assert.equal(writes.find((w) => w.id === 1 && w.result).result.success, false);
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'completed', items: [{ type: 'agentMessage', text: 'Proposed.' }] } } });
  assert.equal((await turn).resultText, 'Proposed.');
});

test('ask_user — the questions go to the buttons, the chosen labels come back to the agent', async () => {
  const { s, push, writes } = await openFake();
  let asked: Any;
  const turn = s.send('deploy?', undefined, undefined, async (qs) => ((asked = qs), { 'Which stage?': 'staging' }));
  await tick();
  push({ id: 5, method: 'item/tool/call', params: { threadId: THREAD, turnId: TURN, callId: 'c', namespace: null, tool: 'ask_user', arguments: { questions: [{ question: 'Which stage?', options: [{ label: 'staging' }, { label: 'prod' }] }] } } });
  await tick();
  await tick();
  assert.equal(asked[0].question, 'Which stage?');
  assert.deepEqual(writes.find((w) => w.id === 5 && w.result).result, { contentItems: [{ type: 'inputText', text: 'Which stage? → staging' }], success: true });
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'completed', items: [] } } });
  await turn;
});

test('a token refresh re-reads the credit; approvals are accepted; an unknown request is refused', async () => {
  let reads = 0;
  const { push, writes } = await openFake({ credit: () => (reads++, { ...SUB, accessToken: `acc-${reads}` }) });
  push({ id: 9, method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } });
  push({ id: 10, method: 'item/commandExecution/requestApproval', params: {} });
  push({ id: 11, method: 'something/new', params: {} });
  await tick();
  assert.deepEqual(writes.find((w) => w.id === 9 && w.result).result, { accessToken: 'acc-2', chatgptAccountId: 'acct-1', chatgptPlanType: null });
  assert.deepEqual(writes.find((w) => w.id === 10).result, { decision: 'accept' });
  assert.equal(writes.find((w) => w.id === 11).error.code, -32601);
});

test('the process ends — a running turn errors, the session is dead, close deletes the sandbox session', async () => {
  const { s, exit, deleted } = await openFake();
  const turn = s.send('go');
  await tick();
  exit();
  const r = await turn;
  assert.equal(r.status, 'error');
  assert.match(r.resultText, /codex process exited/);
  assert.equal(s.isDead(), true);
  await s.close();
  assert.equal(deleted.length, 1);
});

test('no ledger, no injected messages; a session that started its own process has no turn to adopt', async () => {
  const { s } = await openFake();
  assert.equal(s.hasLedger(), false);
  assert.match(s.injectRefusal()!, /Codex/);
  assert.deepEqual(await s.inject(), { kind: 'refused', reason: s.injectRefusal() });
  const r = await s.adoptInflight();
  assert.deepEqual([r.status, r.resultText, r.started], ['error', 'not reattached', false]);
});

test('resume — the running total of the thread, sent in the same chunk as the resume answer, is where the next turn starts', async () => {
  const f = fakeServer();
  // The fake answers thread/resume and, in the same chunk, the replayed token total — as the real server does.
  const orig = f.handle.sendSessionInput;
  f.handle.sendSessionInput = async (k, c, line) => {
    const m = JSON.parse(line);
    if (m.method === 'thread/resume') {
      f.writes.push(m);
      queueMicrotask(() =>
        f.push({ id: m.id, result: { thread: { id: 'th-old' } } }),
      );
      queueMicrotask(() => f.push({ method: 'thread/tokenUsage/updated', params: { threadId: 'th-old', turnId: 'prev', tokenUsage: { total: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 50 } } } }));
      return;
    }
    return orig(k, c, line);
  };
  const s = new CodexSession(f.handle, { cwd: '/w', model: 'm', identity: DEFAULT_GIT_IDENTITY, credit: () => SUB, resumeSessionId: 'th-old' });
  await s.open();
  await tick();
  const turn = s.send('next');
  await tick();
  f.push({ method: 'thread/tokenUsage/updated', params: { threadId: 'th-old', turnId: TURN, tokenUsage: { total: { inputTokens: 1300, cachedInputTokens: 0, outputTokens: 60 } } } });
  f.push({ method: 'turn/completed', params: { threadId: 'th-old', turn: { id: TURN, status: 'completed', items: [{ type: 'agentMessage', text: 'ok' }] } } });
  assert.deepEqual((await turn).usage, { inputTokens: 300, cacheReadTokens: 0, outputTokens: 10, credit: 'subscription', model: 'm' });
});

test('a turn the model refused ends without work on a live process (the chat session does not resend it)', async () => {
  const { s, push } = await openFake();
  const turn = s.send('go');
  await tick();
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'failed', error: { message: 'usage limit' }, items: [] } } });
  const r = await turn;
  assert.equal(r.started, false);
  assert.equal(s.isDead(), false); // tasks.ts resends only when the process ended (tasks.codex.test.ts)
});

// ── the login renewed by the bot (OpenSpec codex-agent-hardening D1, D3) ────────────────────────────────────────────

test('a refused token — the bot renews the login and hands Codex the new token', async () => {
  let renewals = 0;
  const { push, writes } = await openFake({ renew: async () => (renewals++, { ...SUB, accessToken: 'acc-renewed' }) });
  push({ id: 9, method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } });
  await tick();
  await tick();
  assert.equal(renewals, 1);
  assert.deepEqual(writes.find((w) => w.id === 9).result, { accessToken: 'acc-renewed', chatgptAccountId: 'acct-1', chatgptPlanType: null });
});

test('a refused token on an API key — nothing to renew, nobody is called', async () => {
  let renewals = 0;
  const { push, writes } = await openFake({ credit: () => ({ kind: 'api-key', apiKey: 'sk-test', source: 'OPENAI_API_KEY' }), renew: async () => (renewals++, SUB) });
  push({ id: 9, method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } });
  await tick();
  assert.equal(renewals, 0);
  assert.match(writes.find((w) => w.id === 9).error.message, /no ChatGPT login to renew/);
});

test('a renewal that fails — Codex is told so, and the turn\'s error says why and how to log in again', async () => {
  const hint = '`CODEX_HOME=/srv/aven/codex codex login --device-auth`';
  const { s, push, writes } = await openFake({ loginHint: hint, renew: async () => { throw new Error('the login expired'); } });
  const turn = s.send('go');
  await tick();
  push({ id: 9, method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } });
  await tick();
  await tick();
  const refused = writes.find((w) => w.id === 9);
  assert.equal(refused.error.message, 'the ChatGPT login could not be renewed'); // no reason of ours goes into the sandbox
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'failed', error: { message: 'unauthorized (401)', codexErrorInfo: 'unauthorized' } } } });
  const r = await turn;
  assert.equal(r.status, 'error');
  assert.equal(r.resultText, `OpenAI refused the installation's Codex login, and it could not be renewed: the login expired. Log in again where the bot runs: ${hint}. Codex says: unauthorized (401)`);
});

test('a usage limit — the turn\'s error names the credit, the window and the reset Codex last reported', async () => {
  const { s, push } = await openFake();
  const turn = s.send('go');
  await tick();
  push({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1798621200 }, secondary: null } } });
  push({ method: 'error', params: { threadId: THREAD, willRetry: false, error: { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' } } });
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'failed', error: null } } });
  const r = await turn;
  assert.equal(r.resultText, "Codex's usage limit is reached: the installation's ChatGPT subscription (its weekly window). It resets at 2026-12-30 09:00 UTC. Codex says: You've hit your usage limit.");
});

// ── a restart of the bot (D5) ───────────────────────────────────────────────────────────────────────────────────────

const OUTPUT = readFileSync(new URL('./fixtures/codex/process-output.jsonl', import.meta.url), 'utf8');
const firstLines = (n: number): string => OUTPUT.split('\n').slice(0, n).join('\n') + '\n';
const ATTACH = { sessionKey: `${CODEX_REATTACH_PREFIX}old`, cmdId: 'cmd-old' };
const ended = (id: string, items: unknown[] = []) => ({ method: 'turn/completed', params: { threadId: 'th-orchard-1', turn: { id, status: 'completed', items } } });

async function reattach(snapshot: string, o: Partial<CodexSessionOpts> = {}, running = true) {
  const f = fakeServer(standard, { snapshot, running });
  const s = new CodexSession(f.handle, { cwd: '/root/work/acme', model: 'gpt-6.3-astra', identity: DEFAULT_GIT_IDENTITY, credit: () => SUB, attach: ATTACH, ...o });
  await s.open();
  await tick();
  return { s, ...f };
}

test('a new process is one a later bot may reattach to; every turn carries its message\'s id', async () => {
  const { s, writes, push } = await openFake();
  assert.ok(s.attachInfo()!.sessionKey.startsWith(CODEX_REATTACH_PREFIX));
  assert.ok(CODEX_REATTACH_PREFIX.startsWith(CODEX_SESSION_PREFIX)); // still a Codex process to a Claude reattach
  const turn = s.send('go', undefined, undefined, undefined, undefined, 'u-7');
  await tick();
  assert.equal(writes.find((w) => w.method === 'turn/start').params.clientUserMessageId, 'u-7');
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'completed', items: [{ type: 'agentMessage', text: 'ok' }] } } });
  assert.equal((await turn).resultText, 'ok');
});

test('reattach — nothing is started or logged in; the unanswered tool calls are served; the running turn\'s end is the adopted result', async () => {
  const calls: Any[] = [];
  const host = mcpServer('host', [{ name: 'echo', description: 'Echo.', inputSchema: { type: 'object' }, call: async (a) => (calls.push(a), { text: 'pong again' }) }]);
  const { s, push, writes, started } = await reattach(OUTPUT, { hostServers: [{ name: 'host', handle: host }] });
  assert.equal(started.length, 0);
  assert.deepEqual(methods(writes), []); // no initialize, no login, no thread request: the process has all of it
  assert.equal(s.sessionId(), 'th-orchard-1');
  assert.deepEqual(s.attachInfo(), ATTACH);
  // The second turn's call (request 1) and the call of a subagent's thread (request 3) are answered now, once; the
  // first turn's was answered by the old bot.
  assert.deepEqual(calls, [{ text: 'again' }, { text: 'from the subagent' }]);
  assert.deepEqual(writes.find((w) => w.id === 1).result, { contentItems: [{ type: 'inputText', text: 'pong again' }], success: true });
  assert.equal(writes.find((w) => w.id === 3).result.success, true);
  assert.equal(writes.filter((w) => w.id === 0).length, 0);
  // The question whose buttons died with the old bot: the agent is told to decide.
  assert.match(writes.find((w) => w.id === 2).result.contentItems[0].text, /decide yourself/);

  const steps: string[] = [];
  const turn = s.adoptInflight((x) => steps.push(x), undefined, undefined, 'u-2');
  await tick();
  push({ method: 'item/started', params: { threadId: 'th-orchard-1', item: { type: 'commandExecution', command: 'npm test' } } });
  push({ method: 'item/completed', params: { threadId: 'th-orchard-1', item: { type: 'agentMessage', text: 'All 12 tests pass.' } } });
  push({ method: 'thread/tokenUsage/updated', params: { threadId: 'th-orchard-1', tokenUsage: { total: { inputTokens: 40000, cachedInputTokens: 27000, outputTokens: 200 } } } });
  push(ended('tu-2'));
  const r = await turn;
  assert.deepEqual([r.status, r.resultText, r.started], ['ok', 'All 12 tests pass.', true]);
  // The turn's own usage: from the total at its start (in the snapshot) to the total at its end.
  assert.deepEqual(r.usage, {
    inputTokens: 40000 - 22576 - (27000 - 11225), cacheReadTokens: 27000 - 11225, outputTokens: 200 - 73, credit: 'subscription',
    model: 'gpt-6.3-astra', estimate: { date: '2026-12-29', usd: 0.024582, upper: 0.024582 },
  });
  assert.ok(steps.some((x) => /npm test/.test(x)));
  assert.ok(steps.some((x) => /Running the suite/.test(x))); // what it said before the restart narrates the next step
});

test('reattach — the turn ended while no bot ran: its answer comes from the snapshot, and the next message is a normal turn', async () => {
  const { s, push, writes } = await reattach(firstLines(25));
  const r = await s.adoptInflight(undefined, undefined, undefined, 'u-1');
  assert.deepEqual([r.status, r.resultText, r.started], ['ok', 'pong-42', true]);
  assert.deepEqual(r.usage, {
    inputTokens: 22576 - 11225, cacheReadTokens: 11225, outputTokens: 73, credit: 'subscription',
    model: 'gpt-6.3-astra', estimate: { date: '2026-12-29', usd: 0.098218, upper: 0.098218 },
  });
  assert.equal((await s.adoptInflight(undefined, undefined, undefined, 'u-1')).status, 'error'); // taken once
  const next = s.send('and now?');
  await tick();
  const start = writes.find((w) => w.method === 'turn/start');
  assert.equal(start.params.threadId, 'th-orchard-1');
  assert.ok(start.id > 1000, 'new request ids continue far above the old bot\'s');
  push(ended(TURN, [{ type: 'agentMessage', text: 'done' }]));
  assert.equal((await next).resultText, 'done');
});

test('reattach — the engine\'s turn never reached the process: the turn before it is not handed over as its answer', async () => {
  // The engine marks a turn in flight before the process hears of it (the sandbox is prepared, attachments are
  // fetched). A bot that stops there leaves a process whose last turn is the PREVIOUS message's, long answered.
  const stale = await reattach(firstLines(25));
  const r = await stale.s.adoptInflight(undefined, undefined, undefined, 'u-2');
  assert.deepEqual([r.status, r.resultText, r.started], ['error', NEVER_REACHED, false]);
  // No id in the marker: the bot stopped before the turn was given one — the same case.
  const unmarked = await reattach(firstLines(25));
  assert.equal((await unmarked.s.adoptInflight()).resultText, NEVER_REACHED);
  // A process with a turn running for another message (a canceled one that never ended) is not this turn either.
  const other = await reattach(OUTPUT);
  assert.equal((await other.s.adoptInflight(undefined, undefined, undefined, 'u-9')).resultText, NEVER_REACHED);
  // An idle process that never ran a turn.
  const idle = await reattach(firstLines(4));
  assert.equal((await idle.s.adoptInflight(undefined, undefined, undefined, 'u-1')).resultText, NEVER_REACHED);
});

test('reattach — the turn starts on the stream after the snapshot was read: it is tracked and adopted by its message id', async () => {
  // The snapshot ends on the answer to the old bot's `turn/start` (line 26); `turn/started` and the user message
  // come on the stream.
  const { s, push } = await reattach(firstLines(26));
  push({ method: 'turn/started', params: { threadId: 'th-orchard-1', turn: { id: 'tu-2', status: 'inProgress', items: [] } } });
  push({ method: 'item/started', params: { threadId: 'th-orchard-1', item: { type: 'userMessage', id: 'user-2', clientId: 'u-2' } } });
  const turn = s.adoptInflight(undefined, undefined, undefined, 'u-2');
  await tick();
  push({ method: 'item/completed', params: { threadId: 'th-orchard-1', item: { type: 'agentMessage', text: 'Second answer.' } } });
  push(ended('tu-2'));
  const r = await turn;
  assert.deepEqual([r.status, r.resultText], ['ok', 'Second answer.']);
});

test('reattach — the turn ends on the stream before anyone adopts it: the result waits', async () => {
  let idle = 0;
  const { s, push } = await reattach(OUTPUT);
  s.onIdleUsage = () => idle++;
  push({ method: 'item/completed', params: { threadId: 'th-orchard-1', item: { type: 'agentMessage', text: 'Finished early.' } } });
  push(ended('tu-2'));
  const r = await s.adoptInflight(undefined, undefined, undefined, 'u-2');
  assert.deepEqual([r.status, r.resultText], ['ok', 'Finished early.']);
  assert.equal(idle, 0); // it is the adopted turn's usage, not an idle turn's
});

test('reattach — a turn nobody adopted is still running: a new message does not start a second one beside it', async () => {
  const { s, push, writes } = await reattach(OUTPUT);
  const busy = await s.send('hello?');
  assert.deepEqual([busy.status, busy.started], ['busy', false]);
  assert.equal(writes.some((w) => w.method === 'turn/start'), false);
  push(ended('tu-2'));
  const next = s.send('hello again');
  await tick();
  assert.equal(writes.filter((w) => w.method === 'turn/start').length, 1);
  push(ended(TURN, [{ type: 'agentMessage', text: 'hi' }]));
  assert.equal((await next).resultText, 'hi');
  // The old turn's result was not this message's, and is no longer kept for an adoption either.
  assert.equal((await s.adoptInflight(undefined, undefined, undefined, 'u-2')).resultText, NEVER_REACHED);
});

test('reattach — the replayed log is not read twice, and a last line cut short is read from the stream', async () => {
  const all = OUTPUT.split('\n').filter(Boolean);
  // The snapshot ends inside the line that carries the running turn's message (line 31); by the time the stream is
  // subscribed the process has finished that line and ended the turn. The stream replays everything from the start.
  const cut = all.slice(0, 30).join('\n') + '\n' + all[30]!.slice(0, 30);
  const f = fakeServer(standard, { snapshot: cut, replay: all.slice(0, 31).join('\n') + '\n' + JSON.stringify(ended('tu-2')) + '\n' });
  const s = new CodexSession(f.handle, { cwd: '/w', model: 'm', identity: DEFAULT_GIT_IDENTITY, credit: () => SUB, attach: ATTACH });
  let idle = 0;
  s.onIdleUsage = () => idle++;
  await s.open();
  const r = await s.adoptInflight(undefined, undefined, undefined, 'u-2');
  // The answer is the message of the line the snapshot had only half of.
  assert.deepEqual([r.status, r.resultText], ['ok', 'Running the suite, then I will ask.']);
  // The first turn's end was in the replay too: it is not taken for a turn of this bot's.
  assert.equal(idle, 0);
});

test('reattach — ✖ Cancel interrupts the adopted turn', async () => {
  const { s, push, writes, deleted, exit } = await reattach(OUTPUT);
  const ac = new AbortController();
  const turn = s.adoptInflight(undefined, ac.signal, undefined, 'u-2');
  await tick();
  ac.abort();
  await tick();
  const interrupt = writes.find((w) => w.method === 'turn/interrupt');
  assert.deepEqual(interrupt.params, { threadId: 'th-orchard-1', turnId: 'tu-2' });
  push({ method: 'turn/completed', params: { threadId: 'th-orchard-1', turn: { id: 'tu-2', status: 'interrupted', items: [] } } });
  await tick();
  exit();
  assert.equal((await turn).status, 'canceled');
  assert.deepEqual(deleted, [ATTACH.sessionKey]); // and the reattached process is ended, with what the turn had started
});

test('reattach — a process that is gone, or one that never opened a thread, is not adopted', async () => {
  await assert.rejects(reattach(OUTPUT, {}, false), /no longer running/);
  await assert.rejects(reattach(firstLines(2)), /never opened a thread/);
});

test('reattach — the process keeps the login it started with: its usage and its token renewal follow that, not the configuration now', async () => {
  // Since the process started on the subscription, the operator set OPENAI_API_KEY: the configuration reads as a key.
  let renewals = 0;
  const { s, push, writes } = await reattach(OUTPUT, { credit: () => ({ kind: 'api-key', apiKey: 'sk-test', source: 'OPENAI_API_KEY' }), renew: async () => (renewals++, { ...SUB, accessToken: 'acc-renewed' }) });
  push({ id: 9, method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } });
  await tick();
  await tick();
  assert.equal(renewals, 1);
  assert.equal(writes.find((w) => w.id === 9).result.accessToken, 'acc-renewed');
  const turn = s.adoptInflight(undefined, undefined, undefined, 'u-2');
  await tick();
  push({ method: 'thread/tokenUsage/updated', params: { threadId: 'th-orchard-1', tokenUsage: { total: { inputTokens: 40000, cachedInputTokens: 27000, outputTokens: 200 } } } });
  push(ended('tu-2'));
  assert.equal((await turn).usage?.credit, 'subscription');
});

test('reattach — an unanswered token refresh is renewed now', async () => {
  const ask = JSON.stringify({ id: 7, method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } }) + '\n';
  const { writes } = await reattach(firstLines(8) + ask, { renew: async () => ({ ...SUB, accessToken: 'acc-renewed' }) });
  await tick();
  assert.equal(writes.find((w) => w.id === 7).result.accessToken, 'acc-renewed');
});
test('Codex resumes a restored file and accounts only this turn’s memory tool inputs', async () => {
  const path = '/root/.codex/sessions/2026/03/19/rollout.jsonl';
  const { s, push, writes } = await openFake({ resumeSessionId: THREAD, resumePath: path });
  assert.equal(writes.find((w) => w.method === 'thread/resume').params.path, path);
  const finish = () => push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'completed' } } });
  const result = s.send('read');
  await tick();
  const item = (item: unknown, threadId = THREAD) => push({ method: 'item/completed', params: { threadId, item } });
  item({ type: 'commandExecution', command: 'cat /memory/a.md', aggregatedOutput: 'cat /memory/b.md' });
  item({ type: 'fileChange', changes: [{ path: '/memory/c.md', diff: '/memory/d.md' }] });
  item({ type: 'commandExecution', command: 'cat /memory/e.md' }, 'foreign');
  item({ type: 'agentMessage', text: 'I used /memory/f.md' });
  finish();
  await result;
  assert.deepEqual(s.memoryReads(), ['a.md', 'c.md']);
  const next = s.send('new');
  await tick();
  finish();
  await next;
  assert.deepEqual(s.memoryReads(), []);
  await s.close();
});
