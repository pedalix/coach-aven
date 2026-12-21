import { sandboxLimitsFromEnv, type SandboxLimits } from './sandboxlimits.js';
import { parseSurfaces } from './chat/surfaces.js';
import type { ChatDriverName } from './chat/drivers.js';
import { chmodSync, existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { config as loadDotenv } from 'dotenv';
import { isValidCliVersion } from './cliversion.js';
import { gitIdentityOverride, type GitIdentity } from './gitidentity.js';
import type { GitHubCredentials } from './githubaccess.js';
import { messagingEnv, type MessagingEnv } from './messaging/config.js';
import { parseListen } from './mcphttp.js';
import type { Credit } from './credit.js';
import { dotenvPath, installDir, PACKAGE_ROOT, projectsConfigDefault, settingPath } from './paths.js';

// The installation's .env configures a RUNNING bot: it is read from the installation directory
// (AVEN_DIR, else the package root — src/paths.ts), never from the working directory. The directory is
// resolved FIRST, from the process environment (a relative AVEN_DIR stops the boot here), and a .env that
// sets AVEN_DIR is refused: the setting says where .env is, so .env cannot say it. Under the test runner
// (node --test sets NODE_TEST_CONTEXT in every test process) the file must not leak into tests: a
// developer's SLACK_CHANNEL_PREFIX or flags would make the recorded-call snapshots machine-dependent.
installDir();
if (!process.env.NODE_TEST_CONTEXT) {
  const loaded = loadDotenv({ path: dotenvPath() });
  if (loaded.parsed && 'AVEN_DIR' in loaded.parsed) throw new Error(dotenvSetsInstallDir(dotenvPath()));
}

/** The one sentence a .env that sets AVEN_DIR stops the boot with (installation-directory). */
export function dotenvSetsInstallDir(path: string): string {
  return `${path} sets AVEN_DIR, but the setting names where .env is read from and belongs in the service's environment (the unit, the compose file or the shell), not in .env`;
}

/** The boot line naming the installation directory, logged once before the chat driver starts. */
export function installDirLine(env: Record<string, string | undefined> = process.env): string {
  const dir = installDir(env);
  return `installation directory: ${dir}${dir === PACKAGE_ROOT ? ' (the package root; AVEN_DIR unset)' : ' (AVEN_DIR)'}`;
}

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name} (see .env.example)`);
  return v;
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (!v) return fallback;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`Env var ${name} must be a number, got: ${v}`);
  return n;
}

// The Sentry release (version) to tag issues with: `SENTRY_RELEASE`, which the compose file sets from the
// pinned version (`AVEN_RELEASE`). Undefined → no release tag (a local run). The `.release` file the tar
// deploy once wrote beside the code retired with that path (OpenSpec retire-systemd-deploy).
function resolveRelease(): string | undefined {
  return process.env.SENTRY_RELEASE || undefined;
}

// CLAUDE_CLI_VERSION must be a plain x.y.z — it is interpolated into a sandbox shell
// command (cliversion.ts) — so anything else is refused loudly at boot, not ignored.
function cliVersionEnv(): string | undefined {
  const v = process.env.CLAUDE_CLI_VERSION;
  if (!v) return undefined;
  if (!isValidCliVersion(v)) throw new Error(`CLAUDE_CLI_VERSION must be x.y.z (got '${v}')`);
  return v;
}

// The model credit (OpenSpec api-key-credit D1): exactly one of ANTHROPIC_API_KEY (an API key — the path for
// an installation that serves a team or clients) and CLAUDE_CODE_OAUTH_TOKEN (a `claude setup-token` value —
// the quick way to try it). Both set stops the boot: the CLI would silently prefer the key, and the operator
// would not know which credit pays. A value whose prefix belongs to the OTHER variable stops it too (the
// commonest paste mistake); an unknown prefix passes, so a future key format is not refused. Neither set →
// on a dev box with Claude installed, the live, auto-refreshing access token in `home`/.claude (avoids the
// "baked a token that later expired" trap for warm sandboxes), as a subscription. Pure over env + home;
// every message names variables, never a value. "Set" means non-empty after trimming.
export function resolveCredit(env: Record<string, string | undefined>, home: string | undefined): Credit {
  const key = env.ANTHROPIC_API_KEY?.trim();
  const token = env.CLAUDE_CODE_OAUTH_TOKEN?.trim();
  if (key && token) {
    throw new Error('Both ANTHROPIC_API_KEY and CLAUDE_CODE_OAUTH_TOKEN are set: keep exactly one (an API key or a subscription token)');
  }
  if (key) {
    if (key.startsWith('sk-ant-oat')) throw new Error('ANTHROPIC_API_KEY holds a subscription token (sk-ant-oat…): it belongs in CLAUDE_CODE_OAUTH_TOKEN');
    return { kind: 'api-key', value: key, source: 'ANTHROPIC_API_KEY' };
  }
  if (token) {
    if (token.startsWith('sk-ant-api')) throw new Error('CLAUDE_CODE_OAUTH_TOKEN holds an API key (sk-ant-api…): it belongs in ANTHROPIC_API_KEY');
    return { kind: 'subscription', value: token, source: 'CLAUDE_CODE_OAUTH_TOKEN' };
  }
  try {
    const cred = JSON.parse(readFileSync(`${home}/.claude/.credentials.json`, 'utf8'));
    const tok = cred?.claudeAiOauth?.accessToken;
    if (typeof tok === 'string' && tok.trim()) return { kind: 'subscription', value: tok.trim(), source: '~/.claude' };
  } catch {
    /* fall through to error */
  }
  throw new Error(
    'No model credit: set ANTHROPIC_API_KEY (an API key from the Anthropic console) or CLAUDE_CODE_OAUTH_TOKEN (claude setup-token), exactly one',
  );
}

function githubPrivateKey(): string {
  const path = settingPath(process.env.GITHUB_APP_PRIVATE_KEY_PATH); // relative → the installation directory
  if (path) return readFileSync(path, 'utf8');
  const inline = process.env.GITHUB_APP_PRIVATE_KEY;
  if (inline) return inline.replace(/\\n/g, '\n');
  throw new Error('Provide GITHUB_APP_PRIVATE_KEY_PATH or GITHUB_APP_PRIVATE_KEY');
}

// GitHub auth in-box can come from EITHER:
//   - GITHUB_TOKEN  — a plain token (PAT or `gh auth token`). Simplest; used as-is.
//   - a GitHub App  — short-lived installation tokens minted per task (production).
//   - nothing, said out loud: GITHUB_AUTH=none — public repositories cloned anonymously, no push, no
//     pull requests, the GitHub API unauthenticated (the quickstart's read-only trial, OpenSpec quickstart
//     D10). Only the explicit value: a missing token still stops the boot, so a forgotten secret can never
//     turn an installation read-only in silence.
// The plain token wins if set — for every project that does not name its credential in `githubAuth` (githubaccess.ts,
// OpenSpec project-github-auth). When both are set, the App is read too and kept in `githubCredentials`.
export type GitHubAuth =
  | { kind: 'token'; token: string }
  // installationId is optional — if absent it's discovered from the repo owner.
  | { kind: 'app'; appId: string; installationId?: string; privateKey: string }
  | { kind: 'none' };

/** GITHUB_AUTH: unset → the token or the App, as always; `none` → no GitHub access (refused beside a credential). */
export function githubAuthNone(env: Record<string, string | undefined>): boolean {
  const mode = env.GITHUB_AUTH?.trim();
  if (!mode) return false;
  if (mode !== 'none') throw new Error(`GITHUB_AUTH takes only "none" (no GitHub access), not "${mode}"`);
  if (env.GITHUB_TOKEN || env.GITHUB_APP_ID) throw new Error('GITHUB_AUTH=none beside GITHUB_TOKEN or GITHUB_APP_ID: keep one');
  return true;
}

function githubApp(): Extract<GitHubAuth, { kind: 'app' }> {
  return {
    kind: 'app',
    appId: req('GITHUB_APP_ID'),
    installationId: process.env.GITHUB_APP_INSTALLATION_ID,
    privateKey: githubPrivateKey(),
  };
}

// The default credential and every credential the bot holds. Beside a token, the App's settings are read only when
// GITHUB_APP_ID is set, and a key that cannot be read leaves the App out with a warning instead of stopping the boot:
// before projects could name the App, such an installation started, and one without the field still must.
let warnedAppKey = false; // loadConfig runs more than once in a process (sources, mirror): one warning
function githubAuth(): { github: GitHubAuth; githubCredentials: GitHubCredentials } {
  if (githubAuthNone(process.env)) return { github: { kind: 'none' }, githubCredentials: {} };
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    const app = githubApp();
    return { github: app, githubCredentials: { app } };
  }
  const tokenAuth = { kind: 'token' as const, token };
  if (!process.env.GITHUB_APP_ID) return { github: tokenAuth, githubCredentials: { token: tokenAuth } };
  try {
    return { github: tokenAuth, githubCredentials: { token: tokenAuth, app: githubApp() } };
  } catch (err) {
    if (!warnedAppKey) console.warn(`config: GITHUB_APP_ID is set beside GITHUB_TOKEN, and the App's key could not be read (${err instanceof Error ? err.message : String(err)}); no project can use the App`);
    warnedAppKey = true;
    return { github: tokenAuth, githubCredentials: { token: tokenAuth } };
  }
}

// Bitbucket Cloud (OpenSpec bitbucket-repos): one read-only credential per installation, for the projects that list a
// `bitbucket.org/<workspace>/<repo>` entry (projects.ts refuses such a project without it). BITBUCKET_TOKEN is an API
// token with `read:repository:bitbucket` or a workspace access token; git sends it as `x-token-auth`. BITBUCKET_EMAIL
// is the API token's account e-mail: Bitbucket's download URLs (composer's dist zips) take an API token only with it.
export interface BitbucketAuth {
  token: string;
  email?: string;
}

export function bitbucketAuth(env: Record<string, string | undefined>): BitbucketAuth | undefined {
  const token = env.BITBUCKET_TOKEN?.trim();
  if (!token) return undefined;
  const email = env.BITBUCKET_EMAIL?.trim();
  return { token, ...(email ? { email } : {}) };
}

// Multi-workspace OAuth install flow (Public Distribution). Active only when the client
// credentials are set — a plain SLACK_BOT_TOKEN dev run stays single-workspace with zero
// OAuth moving parts. `homeTeamId` names OUR workspace (pollers/alerts/recovery run there;
// see slack.ts); when unset it's resolved via auth.test on SLACK_BOT_TOKEN at boot.
export interface SlackOauthConfig {
  clientId: string;
  clientSecret: string;
  stateSecret: string;
  scopes: string[]; // bot scopes requested at install (user scopes deliberately not requested)
  port: number; // the OAuth HTTP listener (install + redirect routes) — see SocketModeReceiver
  homeTeamId?: string;
}

// The bot scopes from slack-app-manifest.json — the default install request. Keep in sync
// when the manifest grows a scope (a mismatch = clients install without the new scope and
// hit missing_scope until they reinstall; src/manifests.test.ts pins it). No admin-only scope:
// `conversations.connect:manage` makes Slack refuse every installer who is not a workspace
// owner or admin, even after an admin approved the app.
export const DEFAULT_BOT_SCOPES = [
  'app_mentions:read',
  'bookmarks:read',
  'bookmarks:write',
  'channels:history',
  'channels:join',
  'channels:manage',
  'channels:read',
  'chat:write',
  'chat:write.customize',
  'commands',
  'conversations.connect:read',
  'conversations.connect:write',
  'emoji:read',
  'files:read',
  'files:write',
  'groups:history',
  'groups:read',
  'groups:write',
  'im:history',
  'im:read',
  'im:write',
  'links:read',
  'links:write',
  'metadata.message:read',
  'mpim:history',
  'mpim:write',
  'pins:read',
  'pins:write',
  'reactions:write',
  'reactions:read',
  'team:read',
  'usergroups:read',
  'users:read.email',
  'users:read',
];

// Which sandbox driver backs a project (see driver.ts): ssh-docker, the only one since the Daytona
// driver was removed (OpenSpec retire-daytona-driver). Installation-wide via SANDBOX_DRIVER, per
// project via projects.config.json's `driver` field — both optional, any other value refused
// (sandboxDriverEnv, loadProjects), and both still written out in the templates: v0.42.0 and every
// earlier release default to daytona, so the line keeps a rollback safe.
// `host` (OpenSpec host-driver, src/hostdriver.ts) is no sandbox: a project that names it runs its sessions
// straight on the machine HOST_SSH names, as that machine's user. Only a project's `driver` takes it.
export type SandboxDriverKind = 'ssh-docker' | 'host';

export interface Config {
  // ssh-docker: `host` is an ssh target (user@host or an ~/.ssh/config alias; key auth,
  // BatchMode), or the literal `local` to drive this machine's own Docker daemon via
  // `sh -c` with no sshd at all (single-box self-hosted instance — see
  // docs/sandbox-drivers.md "Local mode"). `runtime` picks how containers get DinD for
  // Laravel Sail; it applies only to projects that resolve to privileged (`"dind": true`).
  // `limits`: SANDBOX_LIMIT_MEMORY / SANDBOX_LIMIT_CPUS — what one project's container may use (sandboxlimits.ts);
  // absent when neither is set, and the driver then sets and changes no limit.
  sshDocker?: { host: string; runtime: 'sysbox-runc' | 'privileged'; limits?: SandboxLimits };
  // HOST_SSH: the machine a `"driver": "host"` project runs on — an ssh target (user@host or an ~/.ssh/config alias;
  // key auth, BatchMode), or `local` for the bot's own machine when the bot runs there outside a container.
  // Absent: such a project's first turn fails naming the setting (hostdriver.ts), as ssh-docker without SANDBOX_HOST.
  hostSsh?: string;
  sandboxDriver: SandboxDriverKind;
  // SANDBOX_IMAGE: the image a project container is created from unless
  // the project names its own (`sandbox.image`).
  snapshot: { image: string };
  // namePrefix keeps two installations (dev and prod) apart on ONE Docker host: dev →
  // `dev-proj-<slug>`, prod → `proj-<slug>`, so the two never share a container (set
  // SANDBOX_NAME_PREFIX). The idle stop and a wake's clean-up assume one bot per container;
  // SANDBOX_MANAGED_BY alone does not keep two installations apart (sandbox-idle-stop D10).
  sandbox: { autoStopMinutes: number; workDir: string; namePrefix: string };
  // The model credit the sandboxes' Claude Code runs on (credit.ts, resolveCredit above). The value goes into
  // the sandbox's credit file only; logs, commands and errors name its kind and source.
  credit: Credit;
  // Model for the sandbox claude processes (`--model`). Unset → the Claude Code default,
  // which historically resolved to Sonnet — set CLAUDE_MODEL explicitly (e.g.
  // claude-opus-5-5) so the fleet's model is a deliberate choice, not a CLI default.
  claudeModel?: string;
  // A Codex project's model and reasoning effort (OpenSpec codex-agent): CODEX_MODEL / CODEX_EFFORT, else codex.ts's
  // defaults (gpt-6.3-astra, medium). Read only by Codex projects' sessions.
  codexModel?: string;
  codexEffort?: string;
  // REPO_SKILLS=1: a multi-repo project's sessions load each repo's own Claude Code skills (`--add-dir
  // <checkout>` per repo, OpenSpec agent-skills), as a local Claude Code started in that repo would. Off by
  // default (bucket 3): unset or anything else keeps every spawn line as it was. Single-repo projects are
  // unaffected either way: their session starts in the repo.
  repoSkills: boolean;
  // OUTBOUND_FILES=1: files the agent saves in a turn's outbox are posted back into the conversation (OpenSpec
  // outbound-files, bucket 3). Off by default: unset or anything else names no outbox to the agent, reads nothing
  // from the sandbox after a turn and posts nothing — prompts and platform calls stay as they are.
  outboundFiles: boolean;
  // OPERATOR_CONTROLS=1: named operators, a project's model and effort from chat, the operator's Home section
  // (OpenSpec operator-controls). Off → the earlier operator rule, no new verbs, the same Home and Session card.
  operatorControls: boolean;
  // RULES=1: the written rules and their journal (rules.jsonl), the `allow`/`revoke`/`rules` commands, the check of
  // every call the bot serves a session, approvals and the record (OpenSpec session-authority, D11). Off → none of
  // it exists and nothing new is read or written; the boot stops where everyone is the node's operator (ruletable.ts).
  rules: boolean;
  // CONFIG_WRITES=1: the bot changes its own projects config when asked — a tool plugged in or out, a project's last
  // change undone, from the chat, the command line or another node — and keeps `projects.history.jsonl` beside it
  // (OpenSpec chat-write-path D14). In force only with RULES=1 and the config inside the installation directory
  // (configWritesEnv); otherwise false, and the bot writes no file of its configuration.
  configWrites: boolean;
  // Pin for the sandbox Claude Code CLI (x.y.z). Warm sandboxes converge to it in place at
  // chat prep / nightly housekeeping; the image build bakes the same pin. Unset → sandboxes
  // keep whatever their image shipped (and the daily drift check nags). See cliversion.ts.
  claudeCliVersion?: string;
  // The default GitHub credential: what a project without `githubAuth` uses (and the installation-wide jobs).
  github: GitHubAuth;
  // Every GitHub credential the bot holds, for a project's `githubAuth` (githubaccess.ts). Optional for the tests'
  // partial configs; loadConfig always sets it.
  githubCredentials?: GitHubCredentials;
  // BITBUCKET_TOKEN (+ BITBUCKET_EMAIL): absent unless set; only Bitbucket projects use it.
  bitbucket?: BitbucketAuth;
  // GITHUB_BOT_LOGIN + GITHUB_BOT_USER_ID: the commit identity of the DEFAULT credential, named by hand. Unset → the
  // bot asks GitHub who its credential is (github.ts, ensureGitIdentity). A project on the other credential
  // (githubaccess.ts) never takes it.
  gitIdentity?: GitIdentity;
  // Slack is only needed for the `slack` command; undefined otherwise. appToken is always
  // required (Socket Mode); botToken is optional once `oauth` is set — the home workspace's
  // token then comes from the installation store (botToken, when present, seeds it).
  slack?: { botToken?: string; appToken: string; oauth?: SlackOauthConfig };
  // Teams is only needed for the `teams` command; undefined otherwise (OpenSpec
  // teams-chat-driver). The three ids are the `infra/teams` module's outputs; `operators` are
  // Entra object ids allowed the operator-only verbs; `targeted` turns on targeted (private)
  // channel messages once the tenant has them (PR 2).
  teams?: TeamsConfig;
  // The web chat surface (OpenSpec web-chat-driver): only for `orch web` / `CHAT_SURFACES=web`; undefined when
  // no WEB_* setting is set. Login is OIDC against the installation's issuer, or none on a loopback listener.
  web?: WebConfig;
  // The WhatsApp surface (OpenSpec whatsapp-chat-driver): only for `CHAT_SURFACES=whatsapp` / `orch whatsapp`; undefined
  // when no WHATSAPP_* setting is set. The chats it serves are bound in the project registry (`whatsapp`).
  whatsapp?: WhatsAppConfig;
  // CHAT_SURFACES: the chat drivers this installation runs beside its run mode's (OpenSpec
  // multi-driver-installation); validated against the drivers this build has. Empty = the run mode only.
  chatSurfaces: ChatDriverName[];
  // YouTrack support-ticket investigation pilot; undefined (off) unless YOUTRACK_URL +
  // YOUTRACK_TOKEN are set. `label` is the trigger tag; `ping` is the Slack user ids to
  // @-mention with each finding. The token is a read-only YouTrack permanent token.
  // `englishTaggers` are YouTrack logins/emails whose tag means "this one's for us, not for
  // support": the writeup comes back in English instead of the ticket's language.
  youtrack?: { baseUrl: string; token: string; label: string; ping: string[]; englishTaggers: string[] };
  // The same for Asana (trackers/asana.ts); undefined (off) unless ASANA_TOKEN + ASANA_TAG are set. `tag` is the
  // trigger tag's gid.
  asana?: { token: string; tag: string; ping: string[] };
  // Channel→project registry: one bot, many channels, one isolated sandbox per project.
  projectsConfigPath: string;
  // Sentry error/perf/log reporting; undefined (off) unless SENTRY_DSN is set. `logs` opt-in
  // (SENTRY_LOGS=1) since it sends log content to Sentry's cloud.
  sentry?: { dsn: string; environment: string; release?: string; tracesSampleRate: number; logs: boolean };
  // Agent messaging (OpenSpec agent-messaging, design D8/D18): this installation's id in every address
  // (INSTALLATION_ID, default `local`), and the hub client's settings when HUB_URL is set — without it
  // there is no socket. A HUB_URL the client cannot use is reported in `hubProblem`, never a boot failure.
  messaging: MessagingEnv;
  // HOOKS_LISTEN (OpenSpec hooks D1): `host:port` of the hooks listener, a bare port binds loopback; unset, no listener.
  hooksListen?: string;
}

// Slack config resolves in two shapes: classic single-workspace (bot + app token) and
// OAuth multi-workspace (client credentials + app token; bot token optional as a seed).
// Absent app token → no Slack (the non-slack CLI commands don't need it). Partial OAuth
// credentials throw rather than silently running single-workspace.
function slackConfig(): Config['slack'] {
  const appToken = process.env.SLACK_APP_TOKEN;
  const botToken = process.env.SLACK_BOT_TOKEN;
  const clientId = process.env.SLACK_CLIENT_ID;
  const clientSecret = process.env.SLACK_CLIENT_SECRET;
  const stateSecret = process.env.SLACK_STATE_SECRET;
  if (!appToken) return undefined;
  let oauth: SlackOauthConfig | undefined;
  if (clientId || clientSecret || stateSecret) {
    if (!clientId || !clientSecret || !stateSecret) {
      throw new Error(
        'Partial Slack OAuth config: set ALL of SLACK_CLIENT_ID, SLACK_CLIENT_SECRET, SLACK_STATE_SECRET (or none).',
      );
    }
    oauth = {
      clientId,
      clientSecret,
      stateSecret,
      scopes: process.env.SLACK_SCOPES
        ? process.env.SLACK_SCOPES.split(',').map((s) => s.trim()).filter(Boolean)
        : DEFAULT_BOT_SCOPES,
      port: num('SLACK_OAUTH_PORT', 3000),
      homeTeamId: process.env.SLACK_HOME_TEAM_ID,
    };
  }
  if (!botToken && !oauth) return undefined; // app token alone can't run the bot
  return { botToken, appToken, oauth };
}

export interface TeamsConfig {
  appId: string;
  appPassword: string;
  tenantId: string;
  port: number;
  statusMinMs: number;
  operators: string[];
  targeted: boolean;
  // TEAMS_TRACE: 'shape' (=1) — one journal line per inbound activity with its shape (type, scope, attachment
  // content types/names/hosts), never the text; 'full' — the whole inbound body and every API request and
  // response, secrets scrubbed, for a staging installation collecting what Teams really sends. Else 'off'.
  trace: 'off' | 'shape' | 'full';
}

export interface WhatsAppConfig {
  // WHATSAPP_NUMBER — the bot's own number (digits, country code first): the linked account, and the surface's
  // tenant. Its first link prints a pairing code to enter on that phone.
  number: string;
  operators: string[]; // WHATSAPP_OPERATORS — numbers allowed the operator verbs (and to write in any bound chat)
  statusMinMs: number; // WHATSAPP_STATUS_MIN_MS — at most one edit of a message the bot sent per this many ms; default 3000
}

export interface WebConfig {
  port: number; // WEB_PORT — the loopback listener (nginx is the public face); default 8787
  bind: string; // WEB_BIND — the address the listener binds; default 127.0.0.1
  baseUrl: string; // WEB_BASE_URL — the public origin, for the login redirect URI and permalinks (no trailing slash)
  // WEB_AUTH — `none` only on a loopback listener with a localhost base URL (the e2e harness); `link` on any listener
  // with a localhost base URL: a sign-in link with a per-boot key in the boot log (the quickstart, behind a published port)
  auth: 'oidc' | 'none' | 'link';
  oidc?: { issuer: string; clientId: string; clientSecret: string; groupsClaim: string };
  org: string; // WEB_ORG — the organization behind the issuer, the surface's tenant id (D6)
  operators: string[]; // WEB_OPERATORS — OIDC subjects or e-mails: operator verbs + access admins
  allow: string[]; // WEB_ALLOW — e-mails or `group:<name>`; empty = everyone the issuer lets in (open mode)
  sessionSecret: string; // WEB_SESSION_SECRET — signs the session cookie (≥ 32 chars); generated per boot under `none`, kept in a file under `link` (empty here: loadConfig fills it)
  maxFileMb: number; // WEB_MAX_FILE_MB — per file and per post; default 20
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const isLocalUrl = (u: string): boolean => {
  try {
    return LOCAL_HOSTS.has(new URL(u).hostname);
  } catch {
    return false;
  }
};

/**
 * Pure: the web surface's settings from the environment. No WEB_* key at all → undefined (the surface is
 * not configured). Anything set → a complete block or an error naming the missing setting: with OIDC the
 * issuer, client id and secret, the public base URL and the session secret are all required; `WEB_AUTH=none`
 * is accepted only for a loopback listener with a localhost base URL — a public listener never runs without
 * a login (web-chat-driver D3). `WEB_AUTH=link` (OpenSpec quickstart D2) takes any listener — inside a container
 * it must bind 0.0.0.0 for a published port to reach it — but still a localhost base URL, so it stays a local
 * mode: whoever opens the per-boot link from the boot log is the one local user. Without WEB_SESSION_SECRET its
 * sessionSecret is left empty for loadConfig to fill from the installation directory (webSessionSecretFile).
 */
export function webConfigFrom(env: Record<string, string | undefined>): WebConfig | undefined {
  if (!Object.keys(env).some((k) => k.startsWith('WEB_') && env[k] !== undefined && env[k] !== '')) return undefined;
  const port = numFrom(env, 'WEB_PORT', 8787);
  const bind = env.WEB_BIND || '127.0.0.1';
  const list = (k: string) => (env[k] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const authRaw = env.WEB_AUTH || 'oidc';
  if (authRaw !== 'oidc' && authRaw !== 'none' && authRaw !== 'link') throw new Error(`WEB_AUTH must be 'oidc', 'none' or 'link', got: ${authRaw}`);
  const maxFileMb = numFrom(env, 'WEB_MAX_FILE_MB', 20);
  if (authRaw === 'link') {
    const baseUrl = (env.WEB_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');
    if (!isLocalUrl(baseUrl)) throw new Error(`WEB_AUTH=link needs a localhost WEB_BASE_URL (it is a local mode; a public host signs people in through OIDC), got ${baseUrl}`);
    const secret = env.WEB_SESSION_SECRET || '';
    if (secret && secret.length < 32) throw new Error('WEB_SESSION_SECRET must be at least 32 characters (e.g. `openssl rand -hex 32`)');
    return { port, bind, baseUrl, auth: 'link', org: env.WEB_ORG || 'local', operators: list('WEB_OPERATORS'), allow: list('WEB_ALLOW'), sessionSecret: secret, maxFileMb };
  }
  if (authRaw === 'none') {
    const baseUrl = (env.WEB_BASE_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
    if (!LOCAL_HOSTS.has(bind)) throw new Error(`WEB_AUTH=none needs a loopback listener (WEB_BIND=127.0.0.1), got WEB_BIND=${bind}`);
    if (!isLocalUrl(baseUrl)) throw new Error(`WEB_AUTH=none needs a localhost WEB_BASE_URL, got ${baseUrl}`);
    return {
      port,
      bind,
      baseUrl,
      auth: 'none',
      org: env.WEB_ORG || 'local',
      operators: list('WEB_OPERATORS'),
      allow: list('WEB_ALLOW'),
      sessionSecret: env.WEB_SESSION_SECRET || randomBytes(32).toString('hex'),
      maxFileMb,
    };
  }
  const missing = ['WEB_OIDC_ISSUER', 'WEB_OIDC_CLIENT_ID', 'WEB_OIDC_CLIENT_SECRET', 'WEB_BASE_URL', 'WEB_SESSION_SECRET'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`Partial web config: missing ${missing.join(', ')} (the web surface logs people in through OIDC; WEB_AUTH=none is for a localhost listener only).`);
  const issuer = env.WEB_OIDC_ISSUER!.replace(/\/+$/, '');
  if (!/^https:\/\//.test(issuer)) throw new Error(`WEB_OIDC_ISSUER must be an https URL, got ${issuer}`);
  const baseUrl = env.WEB_BASE_URL!.replace(/\/+$/, '');
  if (!/^https?:\/\//.test(baseUrl)) throw new Error(`WEB_BASE_URL must be an http(s) origin, got ${baseUrl}`);
  if (env.WEB_SESSION_SECRET!.length < 32) throw new Error('WEB_SESSION_SECRET must be at least 32 characters (e.g. `openssl rand -hex 32`)');
  return {
    port,
    bind,
    baseUrl,
    auth: 'oidc',
    oidc: { issuer, clientId: env.WEB_OIDC_CLIENT_ID!, clientSecret: env.WEB_OIDC_CLIENT_SECRET!, groupsClaim: env.WEB_OIDC_GROUPS_CLAIM || 'cognito:groups' },
    org: env.WEB_ORG || new URL(issuer).hostname,
    operators: list('WEB_OPERATORS'),
    allow: list('WEB_ALLOW'),
    sessionSecret: env.WEB_SESSION_SECRET!,
    maxFileMb,
  };
}

function numFrom(env: Record<string, string | undefined>, key: string, dflt: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return dflt;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${key} must be a number, got: ${raw}`);
  return n;
}

// The WhatsApp block: WHATSAPP_NUMBER turns it on; without it, any other WHATSAPP_* stops the boot (a half-configured
// surface is an error, never a silent no). Numbers are kept as digits only.
const digits = (s: string): string => s.replace(/[^0-9]/g, '');
export function whatsappConfigFrom(env: Record<string, string | undefined>): WhatsAppConfig | undefined {
  const set = Object.keys(env).filter((k) => k.startsWith('WHATSAPP_') && env[k]);
  if (!set.length) return undefined;
  const number = digits(env.WHATSAPP_NUMBER ?? '');
  if (!number) throw new Error(`Partial WhatsApp config: ${set.join(', ')} set without WHATSAPP_NUMBER (the bot's own number).`);
  const minMs = Number(env.WHATSAPP_STATUS_MIN_MS ?? 3000);
  if (!Number.isFinite(minMs) || minMs < 0) throw new Error('WHATSAPP_STATUS_MIN_MS must be a non-negative number');
  return {
    number,
    operators: (env.WHATSAPP_OPERATORS || '').split(',').map(digits).filter(Boolean),
    statusMinMs: minMs,
  };
}

// Any of the three TEAMS_* ids set → all three must be (a half-configured Teams installation
// should fail loudly at boot, not answer 401 to every activity); none → no Teams.
function teamsConfig(): TeamsConfig | undefined {
  const appId = process.env.TEAMS_APP_ID;
  const appPassword = process.env.TEAMS_APP_PASSWORD;
  const tenantId = process.env.TEAMS_TENANT_ID;
  if (!appId && !appPassword && !tenantId) return undefined;
  const missing = [!appId && 'TEAMS_APP_ID', !appPassword && 'TEAMS_APP_PASSWORD', !tenantId && 'TEAMS_TENANT_ID'].filter(Boolean);
  if (missing.length) throw new Error(`Partial Teams config: missing ${missing.join(', ')} (set all three TEAMS_* ids, or none).`);
  return {
    appId: appId!,
    appPassword: appPassword!,
    tenantId: tenantId!,
    port: num('TEAMS_PORT', 3978),
    statusMinMs: num('TEAMS_STATUS_MIN_MS', 2000),
    operators: (process.env.TEAMS_OPERATORS || '').split(',').map((s) => s.trim()).filter(Boolean),
    targeted: process.env.TEAMS_TARGETED === '1',
    trace: process.env.TEAMS_TRACE === 'full' ? 'full' : process.env.TEAMS_TRACE === '1' ? 'shape' : 'off',
  };
}

/**
 * Pure: switches that were retired and now change nothing (OpenSpec `retire-agent-dispatch` D4). Still set,
 * each gets one warning at boot so the operator removes it — never a refusal to start, never honoured.
 */
export function retiredEnvWarnings(env: Record<string, string | undefined>): string[] {
  const on = (v: string | undefined): boolean => v === '1' || v === 'true';
  return on(env.DISPATCH) ? ['config: DISPATCH is retired — agent messaging replaces it'] : [];
}

/**
 * The session secret of a `WEB_AUTH=link` installation that sets none: generated once and kept in
 * `web-session.secret` in the installation directory (owner-only), so a restart keeps the person signed in
 * while the sign-in key itself changes per boot (OpenSpec quickstart D2). The installation's own value, not a
 * credential anyone obtains.
 */
export function webSessionSecretFile(dir: string): string {
  const path = join(dir, 'web-session.secret');
  if (existsSync(path)) {
    const s = readFileSync(path, 'utf8').trim();
    if (s.length >= 32) {
      chmodSync(path, 0o600); // a copy or a restore may have loosened it
      return s;
    }
  }
  const s = randomBytes(32).toString('hex');
  writeFileSync(path, `${s}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return s;
}

export const withSessionSecret = (web: WebConfig | undefined, dir: () => string = () => installDir()): WebConfig | undefined =>
  web && web.auth === 'link' && !web.sessionSecret ? { ...web, sessionSecret: webSessionSecretFile(dir()) } : web;

export function loadConfig(): Config {
  const sandboxDriver = sandboxDriverEnv(process.env.SANDBOX_DRIVER);
  const sshRuntime = process.env.SANDBOX_DIND_RUNTIME || 'privileged';
  if (sshRuntime !== 'privileged' && sshRuntime !== 'sysbox-runc') {
    throw new Error(`SANDBOX_DIND_RUNTIME must be 'sysbox-runc' or 'privileged', got: ${sshRuntime}`);
  }
  const sandboxHost = process.env.SANDBOX_HOST;
  const limits = sandboxLimitsFromEnv(); // a bad value stops the boot, host or no host
  const image = process.env.SANDBOX_IMAGE;
  if (!image) throw new Error('Missing required env var: SANDBOX_IMAGE (the image project containers are created from)');
  // PROJECTS_CONFIG_PATH (relative → the installation directory), else projects.config.json there.
  const projectsConfigPath = settingPath(process.env.PROJECTS_CONFIG_PATH) ?? projectsConfigDefault();
  return {
    sshDocker: sandboxHost ? { host: sandboxHost, runtime: sshRuntime, ...(limits ? { limits } : {}) } : undefined,
    ...(process.env.HOST_SSH?.trim() ? { hostSsh: process.env.HOST_SSH.trim() } : {}),
    sandboxDriver,
    snapshot: { image },
    sandbox: {
      autoStopMinutes: autoStopMinutesEnv(process.env.SANDBOX_AUTOSTOP_MINUTES),
      workDir: process.env.SANDBOX_WORK_DIR || '/root/work',
      namePrefix: process.env.SANDBOX_NAME_PREFIX || 'proj-',
    },
    credit: resolveCredit(process.env, process.env.HOME),
    claudeModel: process.env.CLAUDE_MODEL || undefined,
    codexModel: process.env.CODEX_MODEL?.trim() || undefined,
    codexEffort: process.env.CODEX_EFFORT?.trim() || undefined,
    repoSkills: repoSkillsEnv(process.env.REPO_SKILLS),
    outboundFiles: outboundFilesEnv(process.env.OUTBOUND_FILES),
    operatorControls: operatorControlsEnv(process.env.OPERATOR_CONTROLS),
    rules: rulesEnv(process.env.RULES),
    configWrites: configWritesEnv(process.env, projectsConfigPath).on,
    claudeCliVersion: cliVersionEnv(),
    ...githubAuth(),
    ...(bitbucketAuth(process.env) ? { bitbucket: bitbucketAuth(process.env) } : {}),
    gitIdentity: gitIdentityOverride(process.env),
    slack: slackConfig(),
    teams: teamsConfig(),
    web: withSessionSecret(webConfigFrom(process.env)),
    whatsapp: whatsappConfigFrom(process.env),
    chatSurfaces: parseSurfaces(process.env.CHAT_SURFACES),
    youtrack:
      process.env.YOUTRACK_URL && process.env.YOUTRACK_TOKEN
        ? {
            baseUrl: process.env.YOUTRACK_URL,
            token: process.env.YOUTRACK_TOKEN,
            label: process.env.YOUTRACK_LABEL || 'AI auto review',
            ping: (process.env.YOUTRACK_PING || '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
            englishTaggers: (process.env.YOUTRACK_ENGLISH_TAGGERS || '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          }
        : undefined,
    asana:
      process.env.ASANA_TOKEN && process.env.ASANA_TAG
        ? {
            token: process.env.ASANA_TOKEN,
            tag: process.env.ASANA_TAG,
            ping: (process.env.ASANA_PING || '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          }
        : undefined,
    projectsConfigPath,
    messaging: messagingEnv(process.env),
    ...(hooksListenEnv(process.env.HOOKS_LISTEN) ? { hooksListen: hooksListenEnv(process.env.HOOKS_LISTEN) } : {}),
    sentry: process.env.SENTRY_DSN
      ? {
          dsn: process.env.SENTRY_DSN,
          environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'production',
          release: resolveRelease(),
          tracesSampleRate: num('SENTRY_TRACES_SAMPLE_RATE', 1),
          logs: process.env.SENTRY_LOGS === '1',
        }
      : undefined,
  };
}

/**
 * SANDBOX_DRIVER: unset or empty → ssh-docker, the only sandbox driver (OpenSpec retire-daytona-driver D3),
 * as is `ssh-docker` itself. Any other value — `daytona` above all — stops the boot in one sentence: it was
 * written for a driver this build does not have, and a project is never moved to a new, empty sandbox on a
 * guess. Nothing else the Daytona driver read (DAYTONA_*, SNAPSHOT_NAME, SANDBOX_CPU/_MEMORY/_DISK) is read.
 */
export function sandboxDriverEnv(raw: string | undefined): SandboxDriverKind {
  if (!raw || raw === 'ssh-docker') return 'ssh-docker';
  // `host` is a project's choice, never an installation's: every project of the node would run on its machine.
  if (raw === 'host') throw new Error('SANDBOX_DRIVER=host: the host driver is chosen per project, with its "driver": "host"; SANDBOX_DRIVER takes only ssh-docker');
  throw new Error(`SANDBOX_DRIVER=${raw}: the Daytona driver was removed after v0.42.0; ssh-docker is the only sandbox driver`);
}

/**
 * SANDBOX_AUTOSTOP_MINUTES: idle minutes before the bot stops a project's ssh-docker container (OpenSpec
 * sandbox-idle-stop, which also applies a 10-minute floor).
 * Trimmed: unset, empty or only spaces → 30 (`num()` read spaces as 0, i.e. "never"); 0 or negative →
 * never; not a number → the boot fails naming the key.
 */
export function autoStopMinutesEnv(raw: string | undefined): number {
  const v = (raw ?? '').trim();
  if (!v) return 30;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`Env var SANDBOX_AUTOSTOP_MINUTES must be a number, got: ${raw}`);
  return n;
}

/**
 * HOOKS_LISTEN (OpenSpec hooks D1): `host:port` or a bare port (loopback) for the hooks listener; unset or blank → none.
 * A value that is not `host:port` or a port stops the boot, naming the key; a port that is taken is only logged (startHooks).
 */
export function hooksListenEnv(raw: string | undefined): string | undefined {
  const v = (raw ?? '').trim();
  if (!v) return undefined;
  try {
    parseListen(v);
  } catch {
    throw new Error(`HOOKS_LISTEN must be host:port or a port, got ${JSON.stringify(v)}`);
  }
  return v;
}

/** REPO_SKILLS: exactly `1` → on (agent-skills: repo skills load in multi-repo projects); unset or anything else → off. */
export const repoSkillsEnv = (v: string | undefined): boolean => (v ?? '').trim() === '1';
/** OPERATOR_CONTROLS: exactly `1` → on (operator-controls); unset or anything else → off. */
export const operatorControlsEnv = (v: string | undefined): boolean => (v ?? '').trim() === '1';
/** RULES: exactly `1` → on (session-authority: the journal, the commands, the per-call check, approvals, the record); unset or anything else → off. */
export const rulesEnv = (v: string | undefined): boolean => (v ?? '').trim() === '1';
/**
 * CONFIG_WRITES (OpenSpec chat-write-path D14): exactly `1` asks the bot to write its own projects config when a
 * change is asked. A setting of the installation, never a rule: whether the process may rewrite the machine's file
 * at all is the `.env`'s to say, where no ask writes. It is in force only with RULES=1 — the rules decide who may
 * change what, and without them nobody would — and only while the config lies in the installation directory, where
 * every file the bot writes lies (installation-directory). Set without either, it is off with one warning for the
 * boot log that says why; unset (or anything but `1`), off and silent. "In the installation directory" is judged on
 * real paths, where they exist: a directory inside that is a link to one outside would take the bot's writes (the
 * config and the history beside it) outside. And the config itself must not be a link, wherever it points: the
 * store's rename would replace the link with a file of its own, so the file the operators edit would stop getting
 * the change and the link would be gone without a word. Over the environment and the two paths; reads only links.
 */
export function configWritesEnv(
  env: Record<string, string | undefined>,
  projectsConfigPath: string,
  dir: string = installDir(env),
): { on: boolean; warning?: string } {
  if ((env.CONFIG_WRITES ?? '').trim() !== '1') return { on: false };
  if (!rulesEnv(env.RULES)) {
    return { on: false, warning: 'config: CONFIG_WRITES=1 does nothing without RULES=1 — the rules decide who may change the configuration; the bot writes no file of it' };
  }
  const path = resolve(projectsConfigPath);
  const off = (why: string) => ({ on: false, warning: `config: CONFIG_WRITES=1 does nothing here — ${why}; the bot writes no file of the configuration` });
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return off(`the projects config ${path} is a link (to ${readlinkSync(path)}), and the bot's write would replace the link with a file`);
  }
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return p; // not there (yet): the path as written
    }
  };
  const rel = relative(real(resolve(dir)), join(real(dirname(path)), basename(path)));
  if (rel === '' || isAbsolute(rel) || rel.split(sep)[0] === '..') {
    return off(`the projects config ${path} lies outside the installation directory ${resolve(dir)}, and the bot writes only there`);
  }
  return { on: true };
}
/** OUTBOUND_FILES: exactly `1` → on (outbound-files: the agent's outbox is posted into the thread); unset or anything else → off. */
export const outboundFilesEnv = (v: string | undefined): boolean => (v ?? '').trim() === '1';
