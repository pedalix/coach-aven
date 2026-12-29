// Codex as a project's agent (OpenSpec codex-agent): the pure half of the session — the pinned CLI and its install
// line, the launch line, the credit and its login, the project's MCP servers as Codex configuration, the bot's tools as
// dynamic tools, the trail's step labels, a turn's usage and the questions tool. codexSession.ts drives the process
// with these; nothing here touches a sandbox.
//
// The protocol is `codex app-server` (JSON-RPC 2.0 without the `jsonrpc` field, one message per line on stdio), read
// from the CLI's own `codex app-server generate-ts` at CODEX_CLI_VERSION and exercised against a scripted model server
// (design D3). Shapes not listed there are not relied on.
import type { AskQuestion, QuestionAnswers, TurnResult, TurnUsage } from './claudeSession.js';
import { estimate } from './pricing.js';
import { memoryNames } from './brain/uses.js';
import { CLI_PATH_ENV, CLI_PREFIX } from './cliversion.js';
import { asUser, home } from './ensemble/workspace.js';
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
export function codexCommand(cwd: string, o: { identity: GitIdentity; avenSession?: string; memberUser?: string; memberGroup?: string }): string {
  const dir = o.memberUser ? home(o.memberUser) + '/.codex' : CODEX_HOME;
  return (
    `cd ${sq(cwd)} && ${CLI_PATH_ENV} ${gitIdentityEnv(o.identity)} IS_SANDBOX=1 CODEX_HOME=${dir} ` +
    (o.avenSession ? `AVEN_SESSION=${sq(o.avenSession)} ` : '') +
    asUser(o.memberUser, o.memberGroup) + `codex app-server`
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

/**
 * How to write the login file the bot reads, for an error's text. Codex keeps `auth.json` in its home, so the home is
 * the file's directory — a plain `codex login` would write the user's `~/.codex` instead. `--device-auth` is the login
 * that needs no browser on the machine. A file under another name cannot be written by the CLI directly.
 */
export function codexLoginHint(authFile: string): string {
  const cut = authFile.lastIndexOf('/');
  const dir = cut > 0 ? authFile.slice(0, cut) : cut === 0 ? '/' : '.';
  return authFile.slice(cut + 1) === 'auth.json'
    ? `\`CODEX_HOME=${dir} codex login --device-auth\``
    : `\`codex login --device-auth\`, then copy its \`auth.json\` to ${authFile}`;
}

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
    throw new Error(`No Codex credit: set OPENAI_API_KEY, or log in where the bot runs with ${codexLoginHint(path)} (CODEX_AUTH_FILE, now ${path})`);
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
  if (!access) throw new Error(`The Codex login file (CODEX_AUTH_FILE, ${path}) holds no ChatGPT login: log in again with ${codexLoginHint(path)}, or set OPENAI_API_KEY`);
  const accountId = (typeof j.tokens.account_id === 'string' && j.tokens.account_id) || accountFromJwt(access);
  if (!accountId) throw new Error(`The Codex login file (CODEX_AUTH_FILE, ${path}) names no ChatGPT account: log in again with ${codexLoginHint(path)}`);
  return { kind: 'subscription', accessToken: access, accountId, source: path };
}

// ── renewing the subscription login (OpenSpec codex-agent-hardening D1–D3) ──────────────────────────────────────────
//
// The request the pinned CLI itself sends (its source at the version's tag: codex-rs/login/src/auth/manager.rs and
// oauth/client.rs): a JSON POST to the issuer's token endpoint with the login's refresh token. codexlogin.ts does the
// posting and the writing; what is asked, what the answer changes in the file and what a refusal means are here.

/** The CLI's own issuer and public client id, used when the login file names none (`tokens.oauth_provenance`). */
export const CODEX_OAUTH_ISSUER = 'https://auth.openai.com';
export const CODEX_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';

export interface CodexRenewalRequest {
  url: string;
  body: { client_id: string; grant_type: 'refresh_token'; refresh_token: string };
}

/** The renewal request of a parsed login file. Throws, naming no value, when the file holds nothing to renew with. */
export function codexRenewalRequest(login: unknown): CodexRenewalRequest {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const t = (login as any)?.tokens;
  const refresh = typeof t?.refresh_token === 'string' ? t.refresh_token.trim() : '';
  if (!refresh) throw new Error('the login file holds no refresh token');
  const issuer = typeof t.oauth_provenance?.issuer === 'string' ? t.oauth_provenance.issuer.trim().replace(/\/+$/, '') : '';
  const client = typeof t.oauth_provenance?.client_id === 'string' ? t.oauth_provenance.client_id.trim() : '';
  // The refresh token goes to this address: only an https issuer is taken from the file.
  const base = issuer.startsWith('https://') ? issuer : CODEX_OAUTH_ISSUER;
  return { url: `${base}/oauth/token`, body: { client_id: client || CODEX_OAUTH_CLIENT_ID, grant_type: 'refresh_token', refresh_token: refresh } };
}

/**
 * The login file after a renewal: the tokens the answer carries replace the file's (a token it does not carry stays),
 * `last_refresh` is now. Everything else in the file is kept as it is. Throws when the answer has no access token.
 */
export function applyCodexRenewal(login: unknown, answer: unknown, now: Date): Record<string, unknown> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const a = answer as any;
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const access = str(a?.access_token);
  if (!access) throw new Error("OpenAI's answer carried no access token");
  const file = (login && typeof login === 'object' ? login : {}) as Record<string, unknown>;
  const tokens = (file.tokens && typeof file.tokens === 'object' ? file.tokens : {}) as Record<string, unknown>;
  return {
    ...file,
    tokens: { ...tokens, access_token: access, ...(str(a.id_token) ? { id_token: str(a.id_token) } : {}), ...(str(a.refresh_token) ? { refresh_token: str(a.refresh_token) } : {}) },
    last_refresh: now.toISOString(),
  };
}

/** When the login file was last renewed (`last_refresh`), in ms; undefined when it does not say. */
export function codexLoginRenewedAt(login: unknown): number | undefined {
  const v = (login as { last_refresh?: unknown } | undefined)?.last_refresh;
  const ms = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * What a refused renewal means, in words (the CLI's own reading: classify_refresh_token_failure). `final`: the login
 * is gone and only a new login helps; otherwise the next request may succeed. The body is OpenAI's and may echo
 * credential material: only its error code is read, never quoted.
 */
export function codexRenewalFailure(status: number, body: unknown): { final: boolean; why: string } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = body as any;
  const raw = typeof b?.error === 'string' ? b.error : typeof b?.error?.code === 'string' ? b.error.code : typeof b?.code === 'string' ? b.code : '';
  const code = raw.toLowerCase();
  if (code === 'refresh_token_expired') return { final: true, why: 'the login expired' };
  if (code === 'refresh_token_reused') return { final: true, why: 'the login was renewed somewhere else, and this copy of it is spent' };
  if (code === 'refresh_token_invalidated') return { final: true, why: 'the login was revoked' };
  if (status === 401 || (status === 400 && code === 'invalid_grant')) return { final: true, why: 'OpenAI no longer accepts the login' };
  return { final: false, why: `OpenAI answered the renewal with HTTP ${status}` };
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

/**
 * A thread's configuration, on `thread/start` and `thread/resume` alike: the project's MCP servers, and the ChatGPT
 * account's own apps, connectors and plugins off (OpenSpec codex-agent-hardening D4). A session on a subscription
 * login otherwise loads every app of the account behind it — tools no project configuration gave. `apps` alone is
 * not enough: the account's plugins start MCP servers of their own.
 */
export function codexThreadConfig(mcp: readonly McpServerSpec[] | undefined, avenSession: string | undefined, source: Record<string, string | undefined> = process.env): Record<string, unknown> {
  return { mcp_servers: codexMcpServers(mcp, avenSession, source), features: { apps: false, plugins: false } };
}

/**
 * Notifications the session never reads, opted out of at `initialize` (D6): streamed text and command output, the
 * moderation record, read-state changes. They are most of what a process writes, and a restarted bot reads the whole
 * output once (readCodexSnapshot).
 */
export const CODEX_UNREAD_NOTIFICATIONS: readonly string[] = [
  'item/agentMessage/delta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/reasoning/textDelta',
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
  'item/plan/delta',
  'item/mcpToolCall/progress',
  'turn/moderationMetadata',
  'thread/readState/changed',
  'remoteControl/status/changed',
];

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
  partial?: boolean;
}
export const ZERO_TOKENS: CodexTokens = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

export function tokensOf(total: unknown, previous: CodexTokens = ZERO_TOKENS): CodexTokens {
  const t = objectOf(total);
  // Keep the last known counters for display. A missing counter cannot mean a
  // free bucket or reset the baseline for the next turn. Reattach uses this too.
  let partial = false;
  const n = (v: unknown, last: number): number => {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
    partial = true;
    return last;
  };
  const inputTokens = n(t.inputTokens, previous.inputTokens);
  const cachedInputTokens = n(t.cachedInputTokens, previous.cachedInputTokens);
  const outputTokens = n(t.outputTokens, previous.outputTokens);
  return { inputTokens, cachedInputTokens, outputTokens, ...(partial || cachedInputTokens > inputTokens ? { partial: true } : {}) };
}

/**
 * One turn's usage (design D9): the thread's total at its end minus the total at its start. Codex counts cached input
 * inside input; the usage record keeps them apart, as Claude's does. No native dollars. Undefined when nothing was used.
 */
export function turnUsage(start: CodexTokens, end: CodexTokens, credit?: CreditKind, model?: string): TurnUsage | undefined {
  const d = (a: number, b: number): number => Math.max(0, a - b);
  const input = d(end.inputTokens, start.inputTokens);
  const cached = Math.min(input, d(end.cachedInputTokens, start.cachedInputTokens));
  const output = d(end.outputTokens, start.outputTokens);
  if (!input && !output) return undefined;
  const u: TurnUsage = { inputTokens: input - cached, cacheReadTokens: cached, outputTokens: output, ...(credit ? { credit } : {}) };
  if (start.partial || end.partial || end.inputTokens < start.inputTokens || end.outputTokens < start.outputTokens ||
      end.cachedInputTokens < start.cachedInputTokens || end.cachedInputTokens - start.cachedInputTokens > input) u.incompleteTokens = true;
  if (model) {
    u.model = model;
    const price = estimate(u);
    if (price) u.estimate = price;
  }
  return u;
}

// ── model and effort from chat (OpenSpec codex-agent-hardening D7) ──────────────────────────────────────────────────

/**
 * What `/aven model` and `/aven effort` accept in a Codex project: the models `model/list` named at CODEX_CLI_VERSION
 * and the effort levels every one of them takes. CODEX_MODEL takes any id for the installation; this list moves with
 * the pin.
 */
export const CODEX_MODEL_NAMES: readonly string[] = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'];
export const CODEX_EFFORT_LEVELS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'];

// ── a failed turn, in words (D3) ────────────────────────────────────────────────────────────────────────────────────

/** One usage window of the credit, as `account/rateLimits/updated` reports it. `resetsAt`: Unix seconds. */
export interface CodexLimitWindow {
  usedPercent: number;
  windowDurationMins?: number;
  resetsAt?: number;
}
export interface CodexLimits {
  primary?: CodexLimitWindow;
  secondary?: CodexLimitWindow;
}

/** The windows of a rate-limit snapshot, merged over what was known: an update is sparse, and a null clears nothing. */
export function limitsOf(rateLimits: unknown, before?: CodexLimits): CodexLimits | undefined {
  const win = (v: unknown): CodexLimitWindow | undefined => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = v as any;
    if (!w || typeof w.usedPercent !== 'number') return undefined;
    return { usedPercent: w.usedPercent, ...(typeof w.windowDurationMins === 'number' ? { windowDurationMins: w.windowDurationMins } : {}), ...(typeof w.resetsAt === 'number' ? { resetsAt: w.resetsAt } : {}) };
  };
  const r = rateLimits as { primary?: unknown; secondary?: unknown } | undefined;
  const primary = win(r?.primary) ?? before?.primary;
  const secondary = win(r?.secondary) ?? before?.secondary;
  return primary || secondary ? { ...(primary ? { primary } : {}), ...(secondary ? { secondary } : {}) } : undefined;
}

const windowName = (mins: number): string => (mins === 10080 ? 'weekly' : mins % 1440 === 0 ? `${mins / 1440}-day` : mins % 60 === 0 ? `${mins / 60}-hour` : `${mins}-minute`);
const utcMinute = (unixSeconds: number): string => `${new Date(unixSeconds * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** The protocol's error kind (`codexErrorInfo`) by name: a string, or an object with one key. */
const errorKind = (info: unknown): string | undefined => (typeof info === 'string' ? info : info && typeof info === 'object' ? Object.keys(info)[0] : undefined);

/**
 * The text of a failed turn. Two failures a person can act on are said in words — the credit's usage limit (whose it
 * is, which window, when it resets) and a refused login (why it could not be renewed, the command that logs in
 * again); Codex's own message follows. Any other failure is Codex's message as it is.
 */
export function codexFailureText(o: { message: string; info?: unknown; credit?: CreditKind; limits?: CodexLimits; loginHint?: string; renewal?: string }): string {
  const kind = errorKind(o.info);
  const says = o.message ? ` Codex says: ${o.message}` : '';
  if (kind === 'usageLimitExceeded') {
    const whose = o.credit === 'api-key' ? "the installation's OpenAI API key" : "the installation's ChatGPT subscription";
    const all = [o.limits?.primary, o.limits?.secondary].filter((w): w is CodexLimitWindow => Boolean(w));
    const w = all.find((x) => x.usedPercent >= 100) ?? all[0];
    const which = w?.windowDurationMins ? ` (its ${windowName(w.windowDurationMins)} window)` : '';
    const reset = w?.resetsAt ? ` It resets at ${utcMinute(w.resetsAt)}.` : '';
    return `Codex's usage limit is reached: ${whose}${which}.${reset}${says}`;
  }
  if (kind === 'unauthorized') {
    if (o.credit === 'api-key') return `OpenAI refused the installation's API key (OPENAI_API_KEY).${says}`;
    const why = o.renewal ? `, and it could not be renewed: ${o.renewal}` : '';
    const how = o.loginHint ? ` Log in again where the bot runs: ${o.loginHint}.` : '';
    return `OpenAI refused the installation's Codex login${why}.${how}${says}`;
  }
  return o.message;
}

/**
 * What a session has seen of a turn besides its end: the id the bot gave the turn's message (`clientUserMessageId` on
 * `turn/start`, echoed as the user message item's `clientId`), the latest agent message and the last error that will
 * not be retried.
 */
export interface CodexTurnSeen {
  records?: string[];
  clientId?: string;
  message?: string;
  error?: string;
  errorInfo?: unknown;
  canceled?: boolean;
}

// Only tool inputs count. Neither the answer nor the output of a recursive search
// is evidence the model opened any named record. File changes can have a diff
// containing index links, so take just their targets, never the patch.
export function codexRecords(item: unknown): string[] {
  if (!item || typeof item !== 'object') return [];
  const { type, command, changes, arguments: args } = item as Record<string, unknown>;
  if (type === 'commandExecution' && typeof command === 'string') return memoryNames(command);
  if (type === 'fileChange' && Array.isArray(changes)) return memoryNames(changes.map((c) => c?.path));
  if (type === 'mcpToolCall' || type === 'dynamicToolCall') return memoryNames(args);
  return [];
}

/**
 * A finished turn (`turn/completed`) as the session's result: the answer is the turn's latest agent message; an
 * interrupted turn is canceled; a failed one carries `failure`'s text for its error.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function codexTurnResult(turn: any, seen: CodexTurnSeen, usage: TurnUsage | undefined, failure: (message: string, info: unknown) => string): Omit<TurnResult, 'started'> {
  const lastItem = Array.isArray(turn?.items) ? [...turn.items].reverse().find((i: { type?: string }) => i?.type === 'agentMessage') : undefined;
  const text = seen.message ?? (typeof lastItem?.text === 'string' ? lastItem.text : '');
  if (turn?.status === 'interrupted' || seen.canceled) return { status: 'canceled', resultText: text, isError: true, usage };
  if (turn?.status === 'failed') {
    const message = (typeof turn.error?.message === 'string' && turn.error.message) || seen.error || 'codex turn failed';
    return { status: 'error', resultText: failure(message, turn.error?.codexErrorInfo ?? seen.errorInfo), isError: true, usage };
  }
  return { status: 'ok', resultText: text, isError: false, usage };
}

// ── a process's output, read by a restarted bot (D5) ────────────────────────────────────────────────────────────────

/** A request of the server nobody answered: its id and parameters, to be served now. */
export interface CodexOpenRequest {
  id: unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params: any;
}

/** What a process's whole output says about its conversation, for a bot that did not write to it. */
export interface CodexSnapshot {
  model?: string;
  /** The thread the process opened (the answer to its `thread/start` or `thread/resume`). */
  threadId?: string;
  /** The thread's running token total at the snapshot's end. */
  tokens: CodexTokens;
  /** The highest id among the answers to the old bot's requests: new requests continue above it. */
  maxId: number;
  /** What the process logged in with (the answer to `account/login/start`) — not what the configuration says now. */
  login?: CreditKind;
  /** The turn still running, with the total at its start and what was seen of it so far. */
  turn?: { id: string; start: CodexTokens } & CodexTurnSeen;
  /** The last turn that ended, when none is running: its `turn/completed` payload and the totals around it. */
  last?: { turn: unknown; start: CodexTokens; end: CodexTokens } & CodexTurnSeen;
  /** `item/tool/call` requests since the running turn began whose item never completed — a subagent's included. */
  calls: CodexOpenRequest[];
  /** A token refresh asked after the last model answer: nothing tells whether the old bot answered it. */
  refresh?: CodexOpenRequest;
  limits?: CodexLimits;
}

/**
 * Read a `codex app-server` process's output from its start. Our own requests are not in it — only their answers,
 * the server's requests and its notifications — so what the old bot answered is told from what followed: an answered
 * tool call's item completes (its id is the request's `callId`), and a turn's `turn/completed` ends everything of it.
 * A turn is told from the one before it by the id the bot gave its message (CodexTurnSeen.clientId). The turns and
 * messages of other threads (a subagent's) are not this conversation's — their tool calls are: the bot serves a call
 * of any thread. A last line cut short is not a line yet.
 */
export function readCodexSnapshot(stdout: string): CodexSnapshot {
  const snap: CodexSnapshot = { tokens: ZERO_TOKENS, maxId: 0, calls: [] };
  const calls = new Map<string, CodexOpenRequest>();
  const end = stdout.lastIndexOf('\n');
  for (const line of (end < 0 ? '' : stdout.slice(0, end)).split('\n')) {
    const raw = line.trim();
    if (!raw) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      continue; // not a protocol line
    }
    if (!m || typeof m !== 'object') continue;
    if (typeof m.method !== 'string') {
      if (typeof m.id === 'number' && m.id > snap.maxId) snap.maxId = m.id;
      const id = m.result?.thread?.id;
      if (!snap.threadId && typeof id === 'string' && id) {
        snap.threadId = id;
        if (typeof m.result.model === 'string') snap.model = m.result.model;
      }
      if (m.result?.type === 'chatgptAuthTokens') snap.login = 'subscription';
      else if (m.result?.type === 'apiKey') snap.login = 'api-key';
      continue;
    }
    const params = m.params ?? {};
    // The server's requests and their ends, whatever thread they name.
    if (m.id !== undefined && m.id !== null) {
      if (m.method === 'item/tool/call' && typeof params.callId === 'string') calls.set(params.callId, { id: m.id, params });
      else if (m.method === 'account/chatgptAuthTokens/refresh') snap.refresh = { id: m.id, params };
      continue;
    }
    if (m.method === 'item/completed' && params.item?.type === 'dynamicToolCall' && typeof params.item.id === 'string') calls.delete(params.item.id);
    if (m.method === 'serverRequest/resolved') {
      for (const [callId, c] of calls) if (String(c.id) === String(params.requestId)) calls.delete(callId);
      if (snap.refresh && String(snap.refresh.id) === String(params.requestId)) snap.refresh = undefined;
      continue;
    }
    if (params.threadId !== undefined && snap.threadId !== undefined && params.threadId !== snap.threadId) continue;
    switch (m.method) {
      case 'turn/started':
        if (typeof params.turn?.id !== 'string') break;
        snap.turn = { id: params.turn.id, start: snap.tokens };
        snap.last = undefined;
        calls.clear();
        break;
      case 'item/started':
      case 'item/completed': {
        const item = params.item;
        const records = codexRecords(item);
        if (snap.turn && records.length) snap.turn.records = [...new Set([...(snap.turn.records ?? []), ...records])];
        if (item?.type === 'userMessage' && typeof item.clientId === 'string' && snap.turn) snap.turn.clientId = item.clientId;
        if (m.method === 'item/completed' && item?.type === 'agentMessage' && typeof item.text === 'string' && snap.turn) snap.turn.message = item.text;
        break;
      }
      case 'thread/tokenUsage/updated': {
        snap.tokens = tokensOf(params.tokenUsage?.total, snap.tokens);
        snap.refresh = undefined; // a model call was answered: the login works
        break;
      }
      case 'account/rateLimits/updated':
        snap.limits = limitsOf(params.rateLimits, snap.limits);
        break;
      case 'error':
        if (snap.turn && params.willRetry !== true && typeof params.error?.message === 'string') {
          snap.turn.error = params.error.message;
          snap.turn.errorInfo = params.error.codexErrorInfo;
        }
        break;
      case 'turn/completed': {
        const { id: _id, start, ...seen } = snap.turn ?? { id: '', start: snap.tokens };
        snap.last = { turn: params.turn ?? {}, start, end: snap.tokens, ...seen };
        snap.turn = undefined;
        snap.refresh = undefined;
        calls.clear();
        break;
      }
    }
  }
  snap.calls = [...calls.values()];
  return snap;
}
