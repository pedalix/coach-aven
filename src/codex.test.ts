import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  answersText,
  applyCodexRenewal,
  askQuestions,
  codexCommand,
  codexFailureText,
  codexInstallCmd,
  codexLoginHint,
  codexLoginRenewedAt,
  codexMcpServers,
  codexRenewalFailure,
  codexRenewalRequest,
  codexThreadConfig,
  codexTurnResult,
  CODEX_CLI_VERSION,
  CODEX_EFFORT_LEVELS,
  CODEX_MODEL_NAMES,
  CODEX_OAUTH_CLIENT_ID,
  CODEX_UNREAD_NOTIFICATIONS,
  dynamicToolSpecs,
  itemSteps,
  limitsOf,
  loginParams,
  parseCodexMarkers,
  readCodexSnapshot,
  refreshAnswer,
  resolveCodexCredit,
  toolCallAnswer,
  turnUsage,
} from './codex.js';
import { DEFAULT_GIT_IDENTITY } from './gitidentity.js';
import { mcpServer } from './hosttools.js';

const noFile = (): string => {
  throw new Error('ENOENT');
};
const jwt = (payload: unknown): string => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;

test('credit — OPENAI_API_KEY wins over a login file', () => {
  const c = resolveCodexCredit({ OPENAI_API_KEY: ' sk-test ' }, '/home/u', () => JSON.stringify({ tokens: { access_token: 'a', account_id: 'x' } }));
  assert.deepEqual(c, { kind: 'api-key', apiKey: 'sk-test', source: 'OPENAI_API_KEY' });
  assert.deepEqual(loginParams(c), { type: 'apiKey', apiKey: 'sk-test' });
  assert.equal(refreshAnswer(c), undefined);
});

test('credit — a ChatGPT login: the access token and account, never the refresh token', () => {
  let read = '';
  const file = JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: 'i', access_token: 'acc', refresh_token: 'REFRESH', account_id: 'acct-1' }, last_refresh: 'x' });
  const c = resolveCodexCredit({}, '/home/u', (p) => ((read = p), file));
  assert.equal(read, '/home/u/.codex/auth.json');
  assert.equal(c.kind, 'subscription');
  assert.doesNotMatch(JSON.stringify(c), /REFRESH/);
  assert.deepEqual(loginParams(c), { type: 'chatgptAuthTokens', accessToken: 'acc', chatgptAccountId: 'acct-1', chatgptPlanType: null });
  assert.deepEqual(refreshAnswer(c), { accessToken: 'acc', chatgptAccountId: 'acct-1', chatgptPlanType: null });
});

test('credit — CODEX_AUTH_FILE names the file; the account comes from the token when the file has none', () => {
  let read = '';
  const token = jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'from-jwt' } });
  const c = resolveCodexCredit({ CODEX_AUTH_FILE: '/srv/codex/auth.json' }, '/home/u', (p) => ((read = p), JSON.stringify({ tokens: { access_token: token } })));
  assert.equal(read, '/srv/codex/auth.json');
  assert.equal(c.kind === 'subscription' && c.accountId, 'from-jwt');
});

test('credit — none: the error names both settings and no value', () => {
  assert.throws(() => resolveCodexCredit({}, '/home/u', noFile), /OPENAI_API_KEY.*CODEX_AUTH_FILE/);
  assert.throws(() => resolveCodexCredit({}, '/home/u', () => '{"tokens":{}}'), /holds no ChatGPT login/);
  assert.throws(() => resolveCodexCredit({}, '/home/u', () => 'nope'), /not JSON/);
});

test('install — the pinned version into /root/.local, with markers', () => {
  const cmd = codexInstallCmd();
  assert.match(cmd, new RegExp(`@openai/codex@${CODEX_CLI_VERSION.replace(/\./g, '\\.')}`));
  assert.match(cmd, /--prefix \/root\/\.local/);
  assert.deepEqual(parseCodexMarkers(`noise\ncodex:upgrade=installed\ncodex:version=${CODEX_CLI_VERSION}\n`), { upgrade: 'installed', version: CODEX_CLI_VERSION });
  assert.deepEqual(parseCodexMarkers('codex:upgrade=failed\ncodex:version=\n'), { upgrade: 'failed' });
});

test('launch — the pinned PATH, the git identity, CODEX_HOME, app-server; no credential on the line', () => {
  const cmd = codexCommand("/root/work/it's", { identity: DEFAULT_GIT_IDENTITY, avenSession: 'C1:2.3' });
  assert.match(cmd, /^cd '\/root\/work\/it'\\''s' && PATH=\/root\/\.local\/bin:\$PATH GIT_AUTHOR_NAME=/);
  assert.match(cmd, /CODEX_HOME=\/root\/\.codex AVEN_SESSION='C1:2\.3' codex app-server$/);
  assert.doesNotMatch(cmd, /KEY|TOKEN/);
});

test('MCP — a command, a URL with headers from the env, a gateway entry through the shared helper', () => {
  const got = codexMcpServers(
    [
      { name: 'grafana', command: 'docker', args: ['run', 'g'], env: { TOKEN: '${GRAFANA_TOKEN}' } },
      { name: 'web', url: 'https://mcp.example/x', headers: { Authorization: 'Bearer ${WEB_TOKEN}' } },
      { name: 'gw', url: 'https://gw.example/acme/mcp', auth: 'gateway-m2m', oauth: { tokenUrl: 'https://auth.example/token' } as never },
      { name: 'bare', command: 'srv' },
    ],
    'C1:2.3',
    { GRAFANA_TOKEN: 'g-1', WEB_TOKEN: 'w-1' },
  );
  assert.deepEqual(got, {
    grafana: { command: 'docker', args: ['run', 'g'], env: { TOKEN: 'g-1' } },
    web: { url: 'https://mcp.example/x', http_headers: { Authorization: 'Bearer w-1' } },
    gw: { url: 'https://gw.example/acme/mcp', http_headers_helper: '/bin/sh /root/.aven/gw-headers.sh gw C1:2.3' },
    bare: { command: 'srv', args: [] },
  });
});

test('ask_user — questions kept defensively; answers as lines', () => {
  assert.deepEqual(
    askQuestions({ questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'A', description: 'first' }, { label: 'B' }, { nope: 1 }] }, { question: 'No options' }, 'junk'] }),
    [{ question: 'Which?', header: 'Pick', options: [{ label: 'A', description: 'first' }, { label: 'B' }] }],
  );
  assert.deepEqual(askQuestions(undefined), []);
  assert.equal(answersText({ 'Which?': 'A' }), 'Which? → A');
  assert.match(answersText({}), /no answer/);
});

test('dynamic tools — one namespace per bot server, from its tools/list', async () => {
  const handle = mcpServer('host', [{ name: 'echo', description: 'Echo it.', inputSchema: { type: 'object' }, call: async (a) => ({ text: String(a.text) }) }]);
  const broken = { name: 'sources', handle: async () => undefined };
  const { specs, failed } = await dynamicToolSpecs([{ name: 'host', handle }, broken]);
  assert.deepEqual(specs, [{ type: 'namespace', name: 'host', description: 'Tools the bot serves as `host`.', tools: [{ type: 'function', name: 'echo', description: 'Echo it.', inputSchema: { type: 'object' } }] }]);
  assert.deepEqual(failed, ['sources']);
  const reply = await handle({ jsonrpc: '2.0', id: 'c1', method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } });
  assert.deepEqual(toolCallAnswer(reply), { contentItems: [{ type: 'inputText', text: 'hi' }], success: true });
  assert.deepEqual(toolCallAnswer({ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'denied' } }), { contentItems: [{ type: 'inputText', text: 'denied' }], success: false });
});

test('steps — commands, edits, MCP and bot tools read as Claude steps do', () => {
  assert.deepEqual(itemSteps({ type: 'commandExecution', command: 'npm test' }), { steps: ['⚙️ npm test'] });
  assert.equal(itemSteps({ type: 'fileChange', changes: [{ path: '/root/work/a/src/x.ts' }, { path: 'b.md' }] }).steps.length, 2);
  assert.deepEqual(itemSteps({ type: 'mcpToolCall', server: 'grafana', tool: 'query', arguments: {} }).server, 'grafana');
  assert.deepEqual(itemSteps({ type: 'dynamicToolCall', namespace: null, tool: 'ask_user', arguments: {} }), { steps: ['❓ Asking the person…'] });
  assert.equal(itemSteps({ type: 'dynamicToolCall', namespace: 'host', tool: 'propose_change', arguments: {} }).server, 'host');
  assert.deepEqual(itemSteps({ type: 'reasoning' }), { steps: [] });
});

test('usage — the turn is the delta of the running total, cached input apart, no dollars', () => {
  const start = { inputTokens: 100, cachedInputTokens: 20, outputTokens: 7 };
  const end = { inputTokens: 400, cachedInputTokens: 80, outputTokens: 28 };
  assert.deepEqual(turnUsage(start, end, 'subscription'), { inputTokens: 240, cacheReadTokens: 60, outputTokens: 21, credit: 'subscription' });
  assert.equal(turnUsage(end, end), undefined);
});

// ── OpenSpec codex-agent-hardening ──────────────────────────────────────────────────────────────────────────────────

test('login hint — the Codex home is the login file\'s directory; a file under another name is copied', () => {
  assert.equal(codexLoginHint('/srv/aven/codex/auth.json'), '`CODEX_HOME=/srv/aven/codex codex login --device-auth`');
  assert.equal(codexLoginHint('/auth.json'), '`CODEX_HOME=/ codex login --device-auth`');
  assert.match(codexLoginHint('/srv/aven/login.json'), /^`codex login --device-auth`, then copy its `auth\.json` to \/srv\/aven\/login\.json$/);
});

test('credit — every refusal names the command that writes the file the bot reads', () => {
  const env = { CODEX_AUTH_FILE: '/srv/aven/codex/auth.json' };
  const cmd = /CODEX_HOME=\/srv\/aven\/codex codex login/;
  assert.throws(() => resolveCodexCredit(env, '/home/u', noFile), cmd);
  assert.throws(() => resolveCodexCredit(env, '/home/u', () => '{"tokens":{}}'), cmd);
  assert.throws(() => resolveCodexCredit(env, '/home/u', () => '{"tokens":{"access_token":"not-a-jwt"}}'), cmd);
});

test('renewal — the CLI\'s request: the file\'s issuer and client, else the defaults; only an https issuer is trusted', () => {
  const login = (provenance?: unknown) => ({ tokens: { refresh_token: ' REFRESH ', ...(provenance ? { oauth_provenance: provenance } : {}) } });
  assert.deepEqual(codexRenewalRequest(login()), { url: 'https://auth.openai.com/oauth/token', body: { client_id: CODEX_OAUTH_CLIENT_ID, grant_type: 'refresh_token', refresh_token: 'REFRESH' } });
  assert.deepEqual(codexRenewalRequest(login({ issuer: 'https://login.example/', client_id: 'app_x' })), { url: 'https://login.example/oauth/token', body: { client_id: 'app_x', grant_type: 'refresh_token', refresh_token: 'REFRESH' } });
  assert.equal(codexRenewalRequest(login({ issuer: 'http://login.example', client_id: 'app_x' })).url, 'https://auth.openai.com/oauth/token');
  assert.throws(() => codexRenewalRequest({ tokens: { access_token: 'a' } }), /no refresh token/);
  assert.throws(() => codexRenewalRequest(null), /no refresh token/);
});

test('renewal — the answer\'s tokens replace the file\'s, what it does not carry stays, the rest of the file is kept', () => {
  const file = { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: 'id-1', access_token: 'acc-1', refresh_token: 'ref-1', account_id: 'acct-1', oauth_provenance: { issuer: 'https://auth.openai.com' } }, last_refresh: '2026-03-01T00:00:00Z' };
  const now = new Date('2026-03-02T10:00:00.000Z');
  assert.deepEqual(applyCodexRenewal(file, { access_token: 'acc-2', refresh_token: 'ref-2', id_token: 'id-2' }, now), {
    ...file,
    tokens: { ...file.tokens, id_token: 'id-2', access_token: 'acc-2', refresh_token: 'ref-2' },
    last_refresh: '2026-03-02T10:00:00.000Z',
  });
  const partial = applyCodexRenewal(file, { access_token: 'acc-2' }, now) as { tokens: Record<string, unknown> };
  assert.equal(partial.tokens.refresh_token, 'ref-1');
  assert.equal(partial.tokens.id_token, 'id-1');
  assert.throws(() => applyCodexRenewal(file, { refresh_token: 'ref-2' }, now), /no access token/);
  assert.equal(codexLoginRenewedAt(file), Date.parse('2026-03-01T00:00:00Z'));
  assert.equal(codexLoginRenewedAt({ last_refresh: 'soon' }), undefined);
  assert.equal(codexLoginRenewedAt({}), undefined);
});

test('renewal — a refusal in words: the three codes, a 401 and an invalid grant are final, anything else may pass', () => {
  assert.deepEqual(codexRenewalFailure(401, { error: { code: 'refresh_token_expired' } }), { final: true, why: 'the login expired' });
  assert.match(codexRenewalFailure(401, { error: { code: 'refresh_token_reused' } }).why, /renewed somewhere else/);
  assert.match(codexRenewalFailure(400, { error: 'refresh_token_invalidated' }).why, /revoked/);
  assert.equal(codexRenewalFailure(400, { error: 'invalid_grant' }).final, true);
  assert.equal(codexRenewalFailure(401, undefined).final, true);
  assert.deepEqual(codexRenewalFailure(503, 'upstream'), { final: false, why: 'OpenAI answered the renewal with HTTP 503' });
});

test('thread configuration — the project\'s MCP servers, the account\'s apps and plugins off', () => {
  assert.deepEqual(codexThreadConfig([{ name: 'web', url: 'https://mcp.example/x' }], undefined, {}), {
    mcp_servers: { web: { url: 'https://mcp.example/x' } },
    features: { apps: false, plugins: false },
  });
  assert.deepEqual(codexThreadConfig(undefined, undefined, {}), { mcp_servers: {}, features: { apps: false, plugins: false } });
  // What the session reads stays on: only streams and records it has no use for are opted out of.
  for (const used of ['item/started', 'item/completed', 'turn/started', 'turn/completed', 'thread/tokenUsage/updated', 'account/rateLimits/updated', 'error', 'serverRequest/resolved'])
    assert.equal(CODEX_UNREAD_NOTIFICATIONS.includes(used), false, used);
  assert.ok(CODEX_UNREAD_NOTIFICATIONS.includes('item/agentMessage/delta'));
});

test('model and effort — the pinned CLI\'s names; the default model is one of them', () => {
  assert.ok(CODEX_MODEL_NAMES.includes('gpt-6.3-astra'));
  assert.deepEqual(CODEX_EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('limits — a sparse update keeps the window it does not name', () => {
  const first = limitsOf({ primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1798621200 }, secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1799000000 } });
  assert.deepEqual(limitsOf({ primary: { usedPercent: 55, windowDurationMins: 300, resetsAt: 1798621200 }, secondary: null }, first), {
    primary: { usedPercent: 55, windowDurationMins: 300, resetsAt: 1798621200 },
    secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1799000000 },
  });
  assert.equal(limitsOf({ primary: null, secondary: null }), undefined);
  assert.equal(limitsOf(undefined), undefined);
});

test('a failed turn — the usage limit: whose, which window, when it resets; Codex\'s own words after', () => {
  const limits = { primary: { usedPercent: 60, windowDurationMins: 300, resetsAt: 1798600000 }, secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1798621200 } };
  assert.equal(
    codexFailureText({ message: "You've hit your usage limit.", info: 'usageLimitExceeded', credit: 'subscription', limits }),
    "Codex's usage limit is reached: the installation's ChatGPT subscription (its weekly window). It resets at 2026-12-30 09:00 UTC. Codex says: You've hit your usage limit.",
  );
  assert.equal(codexFailureText({ message: 'Quota exceeded.', info: 'usageLimitExceeded', credit: 'api-key' }), "Codex's usage limit is reached: the installation's OpenAI API key. Codex says: Quota exceeded.");
  // No window at 100 %: the primary one is named.
  assert.match(codexFailureText({ message: '', info: 'usageLimitExceeded', credit: 'subscription', limits: { primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: 1798600000 } } }), /its 5-hour window\)\. It resets at 2026-12-30 03:06 UTC\.$/);
});

test('a failed turn — a refused login: why it could not be renewed, the command; a key is named as a key; the rest is Codex\'s text', () => {
  const hint = '`CODEX_HOME=/srv/aven/codex codex login --device-auth`';
  assert.equal(
    codexFailureText({ message: 'unauthorized (401)', info: 'unauthorized', credit: 'subscription', loginHint: hint, renewal: 'the login expired' }),
    `OpenAI refused the installation's Codex login, and it could not be renewed: the login expired. Log in again where the bot runs: ${hint}. Codex says: unauthorized (401)`,
  );
  assert.equal(codexFailureText({ message: 'unauthorized (401)', info: 'unauthorized', credit: 'subscription', loginHint: hint }), `OpenAI refused the installation's Codex login. Log in again where the bot runs: ${hint}. Codex says: unauthorized (401)`);
  assert.match(codexFailureText({ message: 'bad key', info: 'unauthorized', credit: 'api-key', loginHint: hint }), /^OpenAI refused the installation's API key \(OPENAI_API_KEY\)\. Codex says: bad key$/);
  assert.equal(codexFailureText({ message: 'stream closed', info: { responseStreamDisconnected: { httpStatusCode: 502 } } }), 'stream closed');
  assert.equal(codexFailureText({ message: 'boom' }), 'boom');
});

test('a finished turn — the latest message is the answer; interrupted is canceled; a failure goes through the wording', () => {
  const plain = (m: string): string => m;
  assert.deepEqual(codexTurnResult({ status: 'completed', items: [{ type: 'agentMessage', text: 'from items' }] }, {}, undefined, plain), { status: 'ok', resultText: 'from items', isError: false, usage: undefined });
  assert.equal(codexTurnResult({ status: 'completed', items: [] }, { message: 'seen' }, undefined, plain).resultText, 'seen');
  assert.equal(codexTurnResult({ status: 'interrupted' }, { message: 'half' }, undefined, plain).status, 'canceled');
  assert.equal(codexTurnResult({ status: 'completed' }, { canceled: true }, undefined, plain).status, 'canceled');
  const failed = codexTurnResult({ status: 'failed', error: { message: 'limit', codexErrorInfo: 'usageLimitExceeded' } }, {}, undefined, (m, info) => `${m}|${String(info)}`);
  assert.deepEqual(failed, { status: 'error', resultText: 'limit|usageLimitExceeded', isError: true, usage: undefined });
  // The turn's own error is absent: the last error notification seen, with its kind.
  assert.equal(codexTurnResult({ status: 'failed' }, { error: 'seen error', errorInfo: 'unauthorized' }, undefined, (m, info) => `${m}|${String(info)}`).resultText, 'seen error|unauthorized');
});

const OUTPUT = readFileSync(new URL('./fixtures/codex/process-output.jsonl', import.meta.url), 'utf8');
const lines = (n: number): string => OUTPUT.split('\n').slice(0, n).join('\n') + '\n';

test('snapshot — a turn running at the end: its id and message id, the total at its start, what it said, the calls nobody answered', () => {
  const snap = readCodexSnapshot(OUTPUT);
  assert.equal(snap.threadId, 'th-orchard-1');
  assert.equal(snap.maxId, 5);
  assert.equal(snap.login, 'subscription'); // what the process logged in with, from the answer to its login
  assert.deepEqual(snap.tokens, { inputTokens: 34000, cachedInputTokens: 22000, outputTokens: 120 });
  assert.deepEqual(snap.turn, { id: 'tu-2', start: { inputTokens: 22576, cachedInputTokens: 11225, outputTokens: 73 }, clientId: 'u-2', message: 'Running the suite, then I will ask.' });
  assert.equal(snap.last, undefined);
  // The first turn's call completed; the second turn's two did not, and neither did the call of a subagent's thread:
  // the bot serves a call of any thread. A subagent's turns and messages are not this conversation's.
  assert.deepEqual(snap.calls.map((c) => [c.id, c.params.callId, c.params.tool]), [[1, 'call-2', 'echo'], [2, 'call-3', 'ask_user'], [3, 'call-4', 'echo']]);
  assert.deepEqual(snap.limits, { primary: { usedPercent: 13, windowDurationMins: 10080, resetsAt: 1798621200 } });
  assert.equal(snap.refresh, undefined);
});

test('snapshot — the turn ended while nobody read: its payload, its message id and the totals around it; no open call', () => {
  const snap = readCodexSnapshot(lines(25));
  assert.equal(snap.turn, undefined);
  assert.equal((snap.last?.turn as { id: string }).id, 'tu-1');
  assert.equal(snap.last?.clientId, 'u-1');
  assert.deepEqual(snap.last?.start, { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 });
  assert.deepEqual(snap.last?.end, { inputTokens: 22576, cachedInputTokens: 11225, outputTokens: 73 });
  assert.equal(snap.last?.message, 'pong-42');
  assert.deepEqual(snap.calls, []);
});

test('snapshot — a call is open until its item completes; a line cut short is not read; a cleared request is closed', () => {
  // Cut right after the first turn's `item/tool/call` (line 14): unanswered as far as the output says.
  const open = readCodexSnapshot(lines(14));
  assert.deepEqual(open.calls.map((c) => c.params.callId), ['call-1']);
  assert.equal(open.turn?.id, 'tu-1');
  // The same output with the next line half written: still open, and nothing of the half line is taken.
  const half = lines(14) + OUTPUT.split('\n')[14]!.slice(0, 40);
  assert.deepEqual(readCodexSnapshot(half).calls.map((c) => c.params.callId), ['call-1']);
  const cleared = lines(14) + JSON.stringify({ method: 'serverRequest/resolved', params: { threadId: 'th-orchard-1', requestId: 0 } }) + '\n';
  assert.deepEqual(readCodexSnapshot(cleared).calls, []);
  assert.deepEqual(readCodexSnapshot(''), { tokens: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, maxId: 0, calls: [] });
});

test('snapshot — a turn whose message has not been written yet has no message id; a key login reads as a key', () => {
  // Through `turn/started` of the second turn (line 27): running, its user message not out yet.
  const early = readCodexSnapshot(lines(27));
  assert.deepEqual([early.turn?.id, early.turn?.clientId], ['tu-2', undefined]);
  // Through the answer to its `turn/start` only (line 26): the last turn is still the first one.
  const before = readCodexSnapshot(lines(26));
  assert.deepEqual([before.turn, before.last?.clientId], [undefined, 'u-1']);
  const key = readCodexSnapshot(lines(1) + JSON.stringify({ id: 2, result: { type: 'apiKey' } }) + '\n');
  assert.equal(key.login, 'api-key');
});

test('snapshot — a token refresh is open until a model answer follows it', () => {
  const ask = JSON.stringify({ id: 7, method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } }) + '\n';
  assert.deepEqual(readCodexSnapshot(lines(8) + ask).refresh, { id: 7, params: { reason: 'unauthorized' } });
  const answered = lines(8) + ask + JSON.stringify({ method: 'thread/tokenUsage/updated', params: { threadId: 'th-orchard-1', tokenUsage: { total: { inputTokens: 5, cachedInputTokens: 0, outputTokens: 1 } } } }) + '\n';
  assert.equal(readCodexSnapshot(answered).refresh, undefined);
});
