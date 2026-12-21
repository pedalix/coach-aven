import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexSession, type CodexSessionOpts } from './codexSession.js';
import type { CodexCredit } from './codex.js';
import type { SandboxHandle } from './driver.js';
import { DEFAULT_GIT_IDENTITY } from './gitidentity.js';
import { mcpServer } from './hosttools.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

// A fake sandbox running a scripted `codex app-server`: every line the session writes is parsed into `writes`, and
// `answer` decides the reply to each request (by method). `push` sends a server message (a notification or request).
function fakeServer(answer: (m: Any) => unknown = () => ({})) {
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
    sessionCommandRunning: async () => true,
    sessionCommandLogs: async () => '',
    streamSessionCommandLogs: (_k, _c, cb) => {
      onStdout = cb;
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
  assert.deepEqual(writes[2].params, { type: 'chatgptAuthTokens', accessToken: 'acc-1', chatgptAccountId: 'acct-1', chatgptPlanType: null });
  const t = writes[3].params;
  assert.equal(t.cwd, '/root/work/acme');
  assert.equal(t.approvalPolicy, 'never');
  assert.equal(t.sandbox, 'danger-full-access');
  assert.equal(t.developerInstructions, 'Be helpful.');
  assert.deepEqual(t.config, { mcp_servers: { web: { url: 'https://mcp.example/x' } } });
  assert.deepEqual(t.dynamicTools.map((d: Any) => `${d.type}:${d.name}`), ['namespace:host', 'function:ask_user']);
  assert.equal(s.sessionId(), THREAD);
  assert.match(started[0]!, /AVEN_SESSION='C1:2' codex app-server$/);
  assert.doesNotMatch(started[0]!, /acc-1/); // the credit never goes on the command line
});

test('open — a stored thread is resumed; one that cannot be is replaced and reported once', async () => {
  const ok = await openFake({ resumeSessionId: 'th-old' });
  assert.deepEqual(methods(ok.writes).slice(-1), ['thread/resume']);
  assert.equal(ok.writes.at(-1).params.threadId, 'th-old');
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
  assert.deepEqual(r.usage, { inputTokens: 240, cacheReadTokens: 60, outputTokens: 21, credit: 'subscription' });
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
  const { s, push, writes } = await openFake();
  const ac = new AbortController();
  const turn = s.send('long job', undefined, ac.signal);
  await tick();
  ac.abort();
  await tick();
  const intr = writes.find((w) => w.method === 'turn/interrupt');
  assert.deepEqual(intr.params, { threadId: THREAD, turnId: TURN });
  push({ method: 'turn/completed', params: { threadId: THREAD, turn: { id: TURN, status: 'interrupted', items: [] } } });
  assert.equal((await turn).status, 'canceled');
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

test('part one — no ledger, no injected messages, no adopted turn', async () => {
  const { s } = await openFake();
  assert.equal(s.hasLedger(), false);
  assert.match(s.injectRefusal()!, /Codex/);
  assert.deepEqual(await s.inject(), { kind: 'refused', reason: s.injectRefusal() });
  assert.equal((await s.adoptInflight()).status, 'error');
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
  assert.deepEqual((await turn).usage, { inputTokens: 300, cacheReadTokens: 0, outputTokens: 10, credit: 'subscription' });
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
