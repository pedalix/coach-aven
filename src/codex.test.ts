import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answersText,
  askQuestions,
  codexCommand,
  codexInstallCmd,
  codexMcpServers,
  CODEX_CLI_VERSION,
  dynamicToolSpecs,
  itemSteps,
  loginParams,
  parseCodexMarkers,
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
