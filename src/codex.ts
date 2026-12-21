// Codex as a project's agent (OpenSpec codex-agent): the pure half of the session — the pinned CLI and its install
// line, the launch line, the credit and its login, the project's MCP servers as Codex configuration, the bot's tools as
// dynamic tools, the trail's step labels, a turn's usage and the questions tool. codexSession.ts drives the process
// with these; nothing here touches a sandbox.
//
// The protocol is `codex app-server` (JSON-RPC 2.0 without the `jsonrpc` field, one message per line on stdio), read
// from the CLI's own `codex app-server generate-ts` at CODEX_CLI_VERSION and exercised against a scripted model server
// (design D3). Shapes not listed there are not relied on.
import type { AskQuestion, QuestionAnswers, TurnUsage } from './claudeSession.js';
import { CLI_PATH_ENV, CLI_PREFIX } from './cliversion.js';
import type { CreditKind } from './credit.js';
import { gitIdentityEnv, type GitIdentity } from './gitidentity.js';
import type { HostServerRoute } from './hosttools.js';
import { GATEWAY_HELPER_PATH, resolveEnvRefs } from './mcp.js';
import type { McpServerSpec } from './projects.js';
import { stepLabel } from './steps.js';

// ── the CLI ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The Codex CLI every Codex sandbox runs. A new version is taken on purpose: the protocol's experimental parts move. */
export const CODEX_CLI_VERSION = '0.179.0';
/** Defaults an installation changes with CODEX_MODEL / CODEX_EFFORT (config.ts). */
export const CODEX_DEFAULT_MODEL = 'gpt-6.3-astra';
export const CODEX_DEFAULT_EFFORT = 'medium';
/** Codex's own state (threads, logs) in the sandbox: the container's writable /root, like ~/.claude. */
export const CODEX_HOME = '/root/.codex';

const NPM_CACHE = '/tmp/codex-npm-cache';
const READ_VERSION = `${CLI_PATH_ENV} codex --version 2>/dev/null | awk '{print $2}'`;

/**
 * Install the pinned Codex into the same prefix as the pinned Claude Code (cliversion.ts says why /root/.local), when
 * the sandbox has another version or none. Markers as cliUpgradeCmd's, prefixed `codex:`: `codex:upgrade=current|
 * installed|failed` and `codex:version=<what runs now>`. The npm package carries a static musl binary: Alpine runs it.
 */
export function codexInstallCmd(pin = CODEX_CLI_VERSION): string {
  return (
    `cur=$(${READ_VERSION}); ` +
    `if [ "$cur" = "${pin}" ]; then echo "codex:upgrade=current"; else ` +
    `if npm_config_cache=${NPM_CACHE} npm install -g --prefix ${CLI_PREFIX} @openai/codex@${pin} >/tmp/codex-install.log 2>&1; ` +
    `then echo "codex:upgrade=installed"; else echo "codex:upgrade=failed"; fi; rm -rf ${NPM_CACHE}; fi; ` +
    `echo "codex:version=$(${READ_VERSION})"`
  );
}

/** The `codex:` markers of codexInstallCmd's output. */
export function parseCodexMarkers(out: string): { upgrade?: 'current' | 'installed' | 'failed'; version?: string } {
  const pick = (k: string): string | undefined => out.match(new RegExp(`^codex:${k}=(.*)$`, 'm'))?.[1]?.trim() || undefined;
  const up = pick('upgrade');
  return { ...(up === 'current' || up === 'installed' || up === 'failed' ? { upgrade: up } : {}), ...(pick('version') ? { version: pick('version') } : {}) };
}

// Single-quote a string for safe embedding in a sandbox shell command.
const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The sandbox command of one session: the pinned CLI first on PATH, the project's git identity (as Claude's spawn has
 * it), Codex's home, the conversation id for the gateway's audit, `codex app-server` on stdio. No credential: the
 * session logs in over the protocol (codexSession.ts), so no secret is ever on a command line.
 */
export function codexCommand(cwd: string, o: { identity: GitIdentity; avenSession?: string }): string {
  return (
    `cd ${sq(cwd)} && ${CLI_PATH_ENV} ${gitIdentityEnv(o.identity)} IS_SANDBOX=1 CODEX_HOME=${CODEX_HOME} ` +
    (o.avenSession ? `AVEN_SESSION=${sq(o.avenSession)} ` : '') +
    `codex app-server`
  );
}

// ── the credit ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a Codex session logs in with (design D7). The VALUE never leaves this object except into the login request:
 * an API key, or a ChatGPT login's access token and account. The login's refresh token is never read into it.
 */
export type CodexCredit =
  | { kind: 'api-key'; apiKey: string; source: string }
  | { kind: 'subscription'; accessToken: string; accountId: string; planType?: string; source: string };

export const codexCreditKind = (c: CodexCredit): CreditKind => c.kind;

/** The login file: CODEX_AUTH_FILE, else `~/.codex/auth.json` of the bot's user. */
export const codexAuthFile = (env: Record<string, string | undefined>, home: string | undefined): string =>
  env.CODEX_AUTH_FILE?.trim() || `${home ?? ''}/.codex/auth.json`;

/** The account a ChatGPT access token (a JWT) names, when the file does not: the claim Codex itself reads. */
function accountFromJwt(token: string): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    const id = payload?.['https://api.openai.com/auth']?.chatgpt_account_id;
    return typeof id === 'string' && id ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The installation's Codex credit, read at each session open and at each token refresh — never at boot, so an
 * installation without a Codex project needs nothing. OPENAI_API_KEY wins; else the login file's access token. Every
 * error names variables and the file, never a value. `read` is the file read (injected for tests).
 */
export function resolveCodexCredit(env: Record<string, string | undefined>, home: string | undefined, read: (path: string) => string): CodexCredit {
  const key = env.OPENAI_API_KEY?.trim();
  if (key) return { kind: 'api-key', apiKey: key, source: 'OPENAI_API_KEY' };
  const path = codexAuthFile(env, home);
  let raw: string;
  try {
    raw = read(path);
  } catch {
    throw new Error(`No Codex credit: set OPENAI_API_KEY, or log in with \`codex login\` where the bot runs (CODEX_AUTH_FILE, now ${path})`);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let j: any;
  try {
    j = JSON.parse(raw);
  } catch {
    throw new Error(`The Codex login file (CODEX_AUTH_FILE, ${path}) is not JSON`);
  }
  const fileKey = typeof j?.OPENAI_API_KEY === 'string' ? j.OPENAI_API_KEY.trim() : '';
  const access = typeof j?.tokens?.access_token === 'string' ? j.tokens.access_token.trim() : '';
  if (!access && fileKey) return { kind: 'api-key', apiKey: fileKey, source: path };
  if (!access) throw new Error(`The Codex login file (CODEX_AUTH_FILE, ${path}) holds no ChatGPT login: run \`codex login\` again, or set OPENAI_API_KEY`);
  const accountId = (typeof j.tokens.account_id === 'string' && j.tokens.account_id) || accountFromJwt(access);
  if (!accountId) throw new Error(`The Codex login file (CODEX_AUTH_FILE, ${path}) names no ChatGPT account: run \`codex login\` again`);
  return { kind: 'subscription', accessToken: access, accountId, source: path };
}

/** The login request for a credit (`account/login/start`). */
export function loginParams(c: CodexCredit): Record<string, unknown> {
  return c.kind === 'api-key'
    ? { type: 'apiKey', apiKey: c.apiKey }
    : { type: 'chatgptAuthTokens', accessToken: c.accessToken, chatgptAccountId: c.accountId, chatgptPlanType: c.planType ?? null };
}

/** The answer to `account/chatgptAuthTokens/refresh`: the login file's token as it is now (a key cannot refresh). */
export function refreshAnswer(c: CodexCredit): Record<string, unknown> | undefined {
  return c.kind === 'subscription' ? { accessToken: c.accessToken, chatgptAccountId: c.accountId, chatgptPlanType: c.planType ?? null } : undefined;
}

// ── the project's MCP servers ───────────────────────────────────────────────────────────────────────────────────────

/**
 * The project's MCP entries as Codex's `mcp_servers` configuration, passed with the thread (never written to a file):
 * a command as `command`/`args`/`env`, a URL as `url`/`http_headers`. A gateway entry reads its token through the
 * same helper script Claude's `headersHelper` runs: Codex runs the helper with an empty environment, so the server's
 * name and the conversation id go as its arguments (mcp.ts GATEWAY_HELPER_SCRIPT reads either).
 */
export function codexMcpServers(mcp: readonly McpServerSpec[] | undefined, avenSession: string | undefined, source: Record<string, string | undefined> = process.env): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of mcp ?? []) {
    if (s.url) {
      const headers = resolveEnvRefs(s.headers, source);
      out[s.name] = {
        url: s.url,
        ...(headers && Object.keys(headers).length ? { http_headers: headers } : {}),
        ...(s.auth === 'gateway-m2m' ? { http_headers_helper: `/bin/sh ${GATEWAY_HELPER_PATH} ${s.name}${avenSession ? ` ${avenSession}` : ''}` } : {}),
      };
    } else {
      const env = resolveEnvRefs(s.env, source);
      out[s.name] = { command: s.command, args: s.args ?? [], ...(env && Object.keys(env).length ? { env } : {}) };
    }
  }
  return out;
}

// ── the bot's tools and the questions tool ──────────────────────────────────────────────────────────────────────────

/** The function the agent asks a person through (design D6): Claude's AskUserQuestion shape, answered with buttons. */
export const ASK_USER_TOOL = 'ask_user';
export const ASK_USER_SPEC = {
  type: 'function',
  name: ASK_USER_TOOL,
  description:
    'Ask the person in the conversation 1-4 questions, each with 2-4 options shown as buttons; returns the chosen ' +
    'label(s) per question. Use it when a decision is theirs or an action is risky, instead of guessing.',
  inputSchema: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: 1,
        maxItems: 4,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'The complete question, ending with a question mark.' },
            header: { type: 'string', description: 'A very short label (max 12 chars).' },
            multiSelect: { type: 'boolean', description: 'Allow several options.' },
            options: {
              type: 'array',
              minItems: 2,
              maxItems: 4,
              items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } }, required: ['label'] },
            },
          },
          required: ['question', 'options'],
        },
      },
    },
    required: ['questions'],
  },
} as const;

/** The questions of an `ask_user` call, defensively: what is not a question with options is dropped. */
export function askQuestions(args: unknown): AskQuestion[] {
  const qs = (args as { questions?: unknown })?.questions;
  if (!Array.isArray(qs)) return [];
  const out: AskQuestion[] = [];
  for (const q of qs) {
    if (!q || typeof q.question !== 'string' || !Array.isArray(q.options)) continue;
    const options = q.options
      .filter((o: unknown) => o && typeof (o as { label?: unknown }).label === 'string')
      .map((o: { label: string; description?: unknown }) => ({ label: o.label, ...(typeof o.description === 'string' ? { description: o.description } : {}) }));
    if (!options.length) continue;
    out.push({ question: q.question, ...(typeof q.header === 'string' ? { header: q.header } : {}), ...(q.multiSelect === true ? { multiSelect: true } : {}), options });
  }
  return out;
}

/** The tool result the agent reads: one line per question, its answer. */
export const answersText = (answers: QuestionAnswers): string =>
  Object.keys(answers).length ? Object.entries(answers).map(([q, a]) => `${q} → ${a}`).join('\n') : 'The person gave no answer.';

/**
 * The bot's tool servers as Codex dynamic tools (design D5): one namespace per route, its functions what the route's
 * `tools/list` answers. The server's MCP `instructions` (what Claude Code puts into its system prompt) become the
 * namespace's description. A route that answers nothing usable is left out (logged by the caller).
 */
export async function dynamicToolSpecs(routes: readonly HostServerRoute[]): Promise<{ specs: Record<string, unknown>[]; failed: string[] }> {
  const specs: Record<string, unknown>[] = [];
  const failed: string[] = [];
  for (const r of routes) {
    try {
      const reply = await r.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const tools = (reply as { result?: { tools?: unknown } } | undefined)?.result?.tools;
      if (!Array.isArray(tools) || !tools.length) {
        failed.push(r.name);
        continue;
      }
      const init = await r.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'coach-aven', version: '1' } } });
      const instructions = (init as { result?: { instructions?: unknown } } | undefined)?.result?.instructions;
      specs.push({
        type: 'namespace',
        name: r.name,
        description: typeof instructions === 'string' && instructions ? instructions : `Tools the bot serves as \`${r.name}\`.`,
        tools: tools
          .filter((t) => t && typeof t.name === 'string')
          .map((t) => ({ type: 'function', name: t.name, description: typeof t.description === 'string' ? t.description : '', inputSchema: t.inputSchema ?? { type: 'object' } })),
      });
    } catch {
      failed.push(r.name);
    }
  }
  return { specs, failed };
}

/** An MCP `tools/call` result as the dynamic tool's answer: its text parts as text, `isError` as failure. */
export function toolCallAnswer(reply: unknown): { contentItems: { type: 'inputText'; text: string }[]; success: boolean } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = reply as any;
  if (r?.error) return { contentItems: [{ type: 'inputText', text: String(r.error.message ?? 'tool error') }], success: false };
  const content = Array.isArray(r?.result?.content) ? r.result.content : [];
  const texts = content.filter((c: { type?: unknown; text?: unknown }) => c?.type === 'text' && typeof c.text === 'string').map((c: { text: string }) => c.text);
  return { contentItems: [{ type: 'inputText', text: texts.join('\n') || '(no output)' }], success: r?.result?.isError !== true };
}

// ── the trail and the usage ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * A thread item as the trail's step (the labels Claude's tools get, steps.ts), and the MCP server it called, if any.
 * Messages, reasoning and the person's own message are not steps.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function itemSteps(item: any): { steps: string[]; server?: string } {
  switch (item?.type) {
    case 'commandExecution':
      return { steps: [stepLabel('Bash', { command: item.command })] };
    case 'fileChange':
      return { steps: (Array.isArray(item.changes) ? item.changes : []).map((c: { path?: unknown }) => stepLabel('Edit', { file_path: c?.path })) };
    case 'mcpToolCall':
      return { steps: [stepLabel(`mcp__${item.server}__${item.tool}`, objectOf(item.arguments))], server: String(item.server) };
    case 'dynamicToolCall':
      if (item.tool === ASK_USER_TOOL && !item.namespace) return { steps: ['❓ Asking the person…'] };
      return { steps: [stepLabel(`mcp__${item.namespace ?? 'tool'}__${item.tool}`, objectOf(item.arguments))], ...(item.namespace ? { server: String(item.namespace) } : {}) };
    case 'webSearch':
      return { steps: [stepLabel('WebSearch', { query: item.query })] };
    case 'collabAgentToolCall':
      return { steps: [stepLabel('Agent', { prompt: item.prompt ?? '' })] };
    default:
      return { steps: [] };
  }
}
const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** A thread's running token total (`thread/tokenUsage/updated` → `tokenUsage.total`). */
export interface CodexTokens {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}
export const ZERO_TOKENS: CodexTokens = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

export function tokensOf(total: unknown): CodexTokens | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const t = total as any;
  const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  if (!t || typeof t !== 'object') return undefined;
  return { inputTokens: n(t.inputTokens), cachedInputTokens: n(t.cachedInputTokens), outputTokens: n(t.outputTokens) };
}

/**
 * One turn's usage (design D9): the thread's total at its end minus the total at its start. Codex counts cached input
 * inside input; the usage record keeps them apart, as Claude's does. No dollars. Undefined when nothing was used.
 */
export function turnUsage(start: CodexTokens, end: CodexTokens, credit?: CreditKind): TurnUsage | undefined {
  const d = (a: number, b: number): number => Math.max(0, a - b);
  const input = d(end.inputTokens, start.inputTokens);
  const cached = Math.min(input, d(end.cachedInputTokens, start.cachedInputTokens));
  const output = d(end.outputTokens, start.outputTokens);
  if (!input && !output) return undefined;
  return { inputTokens: input - cached, cacheReadTokens: cached, outputTokens: output, ...(credit ? { credit } : {}) };
}
