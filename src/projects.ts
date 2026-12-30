import { AGENT_KINDS, type AgentKind } from './agent.js';
import { checkProfile, type Profile } from './ensemble/profile.js';
import { CHAT_DRIVERS, type ChatDriverName } from './chat/drivers.js';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SandboxDriverKind } from './config.js';
import { privilegeWarnings, resolveSandboxOptions, type SandboxOptions } from './sandboxopts.js';
import { validateSourcesConfig } from './sources/config.js';
import type { SourcesConfig } from './sources/types.js';
import { validateMessagingConfig, type MessagingConfig } from './messaging/config.js';
import {
  INSTALLATION_OAUTH_ENV,
  describeTokenRequest,
  legacyGatewayProjects,
  sharedTokenRequests,
  validateGatewayOAuth,
  type GatewayOAuth,
} from './gwtoken.js';
import { log } from './log.js';
import { bitbucketRepos, repoProblems } from './repohost.js';
import { githubAuthFieldError, type ProjectGitHubAuth } from './githubaccess.js';
import { validateComposerAuth, type ComposerAuthConfig } from './composerauth.js';
import { nodeToolsOf, parseNodeTools, parsePluggedTools, toolTokensInSandboxes, type NodeTool } from './nodetools.js';
import { orgNameError } from './org/entry.js';
import { bindingErrors, chatEntryError } from './chat/whatsapp/chats.js';
import { hostProjectProblems, isHostProject } from './hostproject.js';
import { hookSecretCollisions, hooksErrors, type HookEntry } from './hooks.js';

// Registry of the projects the bot serves. ONE bot, MANY channels: each Slack channel
// is bound to a project, and each project gets its OWN isolated sandbox (proj-<slug>).
// Channel = context = the VM the bot works against. Channels auto-bind by name via the
// wildcard `aven-{project}` (e.g. aven-caldora, aven-cms-general,
// aven-dorfberg-monitoring) — the <project> part is the slug, so no channel ids to
// wire (an explicit `slackChannel` id still overrides). A project owns its repos, MCP
// servers, and env/secrets. ALL repos are cloned side by side (e.g. cms-general's
// several codebases); `mcp` and `env` are modeled now, wired later.
// A per-project MCP server (Claude Code mcpServers entry shape). Two forms: a local
// stdio command (`command`/`args`/`env`) or a remote HTTP endpoint (`url`/`headers` —
// e.g. the shared mcp-grafana at observe.example.com/mcp, so sandboxes need no
// docker-in-docker). `env` and `headers` values may use ${ENV_NAME} refs, resolved from
// the ORCHESTRATOR's process.env at materialization — so secrets (a Grafana token, an
// endpoint's auth header) live in the orchestrator's .env, not this config.
export interface McpServerSpec {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  // `gateway-m2m`: a remote server behind the MCP gateway (engine.example.com/gw/<slug>/mcp)
  // that the bot reaches as its project's machine client. The orchestrator mints and caches the
  // token (gwtoken.ts) and writes it into the sandbox; Claude Code picks it up via the server's
  // `headersHelper` (mcp.ts). Needs `oauth` — an entry without it fails the load.
  auth?: 'gateway-m2m';
  // Required on a `gateway-m2m` entry: mint with the standard OAuth 2.0 client-credentials request (any
  // RFC 6749 server — Auth0 with `audience` = the route URL, Cognito with a `scope` per route). No
  // secret here: the client id and secret come from GATEWAY_OAUTH_<SLUG>_ID/_SECRET, or else the
  // installation's GATEWAY_OAUTH_ID/_SECRET. Stays on the bot side — buildMcpServers
  // never copies it into the sandbox's MCP config. See docs/runtime-config.md → *MCP gateway*.
  oauth?: GatewayOAuth;
}

export const GIT_FLOWS = ['pr', 'direct'] as const;
export type GitFlow = (typeof GIT_FLOWS)[number];

export interface ProjectConfig {
  slug: string; // short id + sandbox suffix (proj-<slug>); channel = aven-<slug>
  // ["Org/name", ...] on GitHub, or "bitbucket.org/<workspace>/<repo>" on Bitbucket Cloud, read-only (repohost.ts);
  // repos[0] is primary.
  repos: string[];
  slackChannel?: string; // optional explicit channel-id override (else bound by name)
  // A Teams installation binds by id only (channels have no name wildcard there): the channel's
  // `19:…@thread.tacv2` id, exactly as Teams delivers it (OpenSpec teams-chat-driver).
  teamsChannel?: string;
  // The web surface (OpenSpec web-chat-driver) gives every project a room; `false` hides this one from
  // the web (no room, no private conversations, no deliveries there). Absent or true: a room.
  webRoom?: boolean;
  // Dedicated operator workspace in Web Chat. Never a conventional chat project.
  ensemble?: Profile;
  // The WhatsApp chats this project serves (OpenSpec whatsapp-chat-driver): a person's number (digits, country code
  // first) is their 1:1 chat with the bot, a group id (`…@g.us`) a group. One project per chat; the numbers named here
  // (and WHATSAPP_OPERATORS) are the only people the WhatsApp surface reads.
  whatsapp?: string[];
  // Where deliveries that no conversation started (auto-reviews, ticket investigations) go when the
  // installation runs several chat surfaces (OpenSpec multi-driver-installation): driver names; absent =
  // the installation's default surface. A routine always delivers where it was created.
  deliverTo?: ChatDriverName[];
  // Signed requests from another system (a CI job) that start a run of this project's agent and post its answer,
  // or nothing (OpenSpec hooks, hooks.ts, hookserve.ts): `{ name, prompt, title?, channel? }` each. The secret is
  // never here: `.env` holds HOOK_<SLUG>_<NAME>_SECRET. Read per request, so `/aven reload` adds or removes one.
  hooks?: HookEntry[];
  // Project-specific system-prompt layer, APPENDED after the orchestrator's base prompt
  // (never overrides it). Project context the orchestrator can't know: domain, what each
  // repo is + how they relate, merge/deploy-order rules, docs links. Repo CODING
  // conventions belong in each repo's own CLAUDE.md, not here.
  systemPrompt?: string;
  // How the agent gets changes OUT of the sandbox — told in the base system prompt (prompt.ts).
  // `pr` (default): a dedicated worktree off the remote default branch and a pull request —
  // code under review. `direct`: `git pull --rebase --autostash`, commit on the checkout's
  // current branch, push — a repo with no review flow (an ops ledger the agent itself keeps).
  // Explicit on purpose: never inferred from repo names or `sources`. Applies to new sessions.
  gitFlow?: GitFlow;
  // A GitHub organisation whose EVERY repository this project's agent may read (OpenSpec github-read-org): each turn
  // gets a second token in /root/.gh-read-token, read-only, beside the one scoped to `repos`. For a project that
  // answers across an organisation's repositories without cloning them. It lifts, for reading, the isolation between
  // projects (github.ts, getGitHubToken), so everyone who may talk to this project reads all of that code. App auth only.
  githubReadOrg?: string;
  // Which of the bot's GitHub credentials this project uses (OpenSpec project-github-auth, githubaccess.ts): "app" —
  // the GitHub App's tokens minted per turn for `repos` and commits by its bot user; "token" — the static GITHUB_TOKEN
  // and commits by its owner. Absent → the installation's default (the token when set, else the App). Naming one the
  // bot has no settings for fails the load.
  githubAuth?: ProjectGitHubAuth;
  // Composer registries beyond GitHub and Bitbucket (OpenSpec bitbucket-repos D8): host → { username, password },
  // either may hold `${VAR}` refs to the bot's environment (checked at load, resolved when auth.json is written).
  composerAuth?: ComposerAuthConfig;
  env?: Record<string, string>; // per-project env/secrets seeded into the sandbox (reserved)
  mcp?: McpServerSpec[]; // per-project MCP servers → materialized into --mcp-config in the sandbox
  // Which sandbox driver hosts this project's sandbox (see driver.ts). Optional: omitted → the
  // installation's SANDBOX_DRIVER, and either can only say "ssh-docker", the one driver since the
  // Daytona driver's removal — loadProjects refuses any other value (OpenSpec retire-daytona-driver
  // D3). The templates still write "ssh-docker": v0.42.0 and earlier releases default to daytona.
  driver?: SandboxDriverKind;
  // `"driver": "host"` only (OpenSpec host-driver, hostproject.ts): the directory on the machine its sessions start
  // in — absolute, or under `~/` (the machine user's home); absent → that home.
  hostDir?: string;
  // Pin THIS project's sandbox Claude Code CLI (x.y.z), overriding CLAUDE_CLI_VERSION — the
  // canary knob: roll a new version on one low-traffic project first (cliversion.ts).
  cliVersion?: string;
  // The agent the project's sessions run (OpenSpec codex-agent, agent.ts): `codex` runs `codex app-server` in the
  // sandbox; absent or `claude` → Claude Code, as always. Refused on a host project (hostproject.ts).
  agent?: AgentKind;
  // YouTrack project prefixes that route to this project (the investigation pilot). A tagged
  // ticket whose id is "<PREFIX>-<n>" is investigated in this project's sandbox/channel. One
  // project may carry several (e.g. caldora ← its several help-desk projects). See trackers/youtrack.ts.
  youtrackProjects?: string[];
  // Asana boards (project gids) whose tagged tasks this project investigates. See trackers/asana.ts.
  asanaProjects?: string[];
  // How this project's container is run (ssh-docker): a plain unprivileged container by default,
  // docker-in-docker with `"dind": true` (Sail), plus read-only host mounts and its own image. See sandboxopts.ts.
  // Applies to NEW containers only — an existing proj-<slug> keeps its flags until recreated
  // (`docker rm -v` it on the sandbox host; the next turn creates it with the new options).
  sandbox?: SandboxOptions;
  // Redact passwords, tokens and connection strings from everything users type before it
  // reaches the Claude process (scrub.ts). Default TRUE for every project — the API boundary
  // is the one place a pasted secret can't be recalled from. `false` opts a project out.
  scrubSecrets?: boolean;
  // External systems the BOT reads on this project's behalf (mail, chat, calendar, files) into
  // a scrubbed archive under data/<slug>/ that the sandbox will later get read-only. Tokens live
  // in ~/.config/coach-aven/sources/<slug>/ and are bootstrapped with `orch sources auth`. See
  // docs/sources.md. Validated at boot (sources/config.ts).
  sources?: SourcesConfig;
  // Agent messaging (OpenSpec agent-messaging, design D2): whether this project's agent may send tasks
  // to other agents, and which agents may ask it. Absent = exactly today's behaviour. Read at call
  // time, so `/aven reload` changes what the next call may do. Refused on a project several tenants
  // share — its domain would be ambiguous (src/messaging/config.ts).
  messaging?: MessagingConfig;
  // The tools its new sessions reach through the bot (OpenSpec shared-tools D3): `"notes"` for one of the node's
  // own (the registry's `tools` list), `"server/monitoring"` for another node's. Checked at load by nodetools.ts'
  // parsePluggedTools and kept as written — the form a change edits, records and compares (config-writes D6).
  // Plugging one in writes no rule (D4): the rules decide each call. Loads only with RULES=1.
  tools?: string[];
  // The ONE organisation whose context holds this project (OpenSpec organisation-membership), by the name the
  // node joined it under (`aven org join`). Absent: a local project, which is every project today.
  // The field gives nobody anything by itself: what the organisation's people and nodes may do here is the
  // rules' decision. A name the node has not joined loads, and `unjoined` names it for the boot log.
  organisation?: string;
}

// A workspaces entry: the short form is just the slug list; the object form adds
// per-workspace settings — today `channelPrefix`, the channel-name wildcard for THAT
// workspace ("" = channel name IS the slug, e.g. #coach-aven). Our home keeps the
// legacy `aven-` default; a client workspace shouldn't be forced to carry it.
export type WorkspaceEntry = string[] | { projects: string[]; channelPrefix?: string };

export interface ProjectsRegistry {
  projects: ProjectConfig[];
  // Tenant → the projects that workspace may see and drive (multi-tenancy slice 2).
  // Keys are Slack tenant ids per the installation-store rule (enterpriseId ?? teamId →
  // "T…"/"E…"). ABSENT block = single-tenant back-compat: the home workspace owns every
  // project. PRESENT block = explicit-only — a tenant not listed (including home!) has
  // no projects and is politely refused by the gate. A slug MAY appear under several
  // tenants (sharing is a data-model capability, deliberately not a built feature);
  // pollers act for the slug's OWNER tenant only — see projectOwnerTeam.
  workspaces?: Record<string, WorkspaceEntry>;
  // The node's tools (OpenSpec shared-tools D2): MCP servers the bot itself calls over HTTP, with a credential
  // that stays on this machine (nodetools.ts). They belong to the node, not to a project. Loads only with RULES=1.
  tools?: NodeTool[];
}

/**
 * The projects of an organisation this node has not joined, one sentence each, for the boot log (and a reload's):
 * such a project loads, and until the node joins nothing of that organisation is believed here.
 */
export function unjoined(reg: ProjectsRegistry, held: readonly string[]): string[] {
  return reg.projects
    .filter((p) => p.organisation !== undefined && !held.includes(p.organisation))
    .map((p) => `project "${p.slug}" is of the organisation "${p.organisation}", which this node has not joined (\`aven org join\`, or "Add organisation" in its web chat): nobody is in that context here until it does`);
}

/** The privilege warnings for a loaded registry, from the process settings (logged at boot and at /aven reload). */
export function registryPrivilegeWarnings(reg: ProjectsRegistry, env: Record<string, string | undefined> = process.env): string[] {
  return privilegeWarnings({
    projects: reg.projects,
    local: (env.SANDBOX_HOST ?? '').trim() === 'local',
    localConfirmed: env.SANDBOX_LOCAL_PRIVILEGED === '1',
  });
}

// The slug list of a workspaces entry, whatever its shape.
// "a", "b" and "c" — project slugs in a message.
function quoted(slugs: string[]): string {
  const q = slugs.map((s) => `"${s}"`);
  return q.length > 1 ? `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}` : q.join('');
}

export function entrySlugs(e: WorkspaceEntry | undefined): string[] | undefined {
  if (!e) return undefined;
  return Array.isArray(e) ? e : e.projects;
}

// The channel-name wildcard for a tenant, when its entry overrides the deployment
// default (undefined = use SLACK_CHANNEL_PREFIX; "" is a VALID override: bare slugs).
export function workspacePrefix(reg: ProjectsRegistry, tenantId: string | undefined): string | undefined {
  const e = tenantId ? reg.workspaces?.[tenantId] : undefined;
  return e && !Array.isArray(e) ? e.channelPrefix : undefined;
}

// Mutable handle to the loaded registry. Long-lived modules (turn engine, pollers,
// command router) hold the REF and read `.current` per use, so a runtime config reload
// can swap the registry in place without re-wiring anything.
export interface RegistryRef {
  current: ProjectsRegistry;
}

/**
 * What the caller knows that the file does not say. `mayBeEmpty`: the bot writes this file (CONFIG_WRITES in force,
 * config.ts configWritesEnv — not imported here: importing config.ts loads .env), so a node may hold no project and
 * get its first one from `add` (chat-write-path D20). Everywhere else an empty list stays an error: a list emptied
 * by a hand edit would take every project out at the next reload, where a refused reload keeps the registry in force.
 */
export interface LoadOptions {
  mayBeEmpty?: boolean;
  // False: skip the shared-project check (sharingParties) for this load. The chat's first load at start does, because
  // the surfaces have not resolved their home tenants yet; it loads again with the check once they have (root.ts).
  sharedCheck?: boolean;
}

// The tenants that are this installation's own: the home of each of its surfaces (the Slack workspace, the Teams
// tenant, the web's organisation, the WhatsApp number). A project several of them list is still one party's — the
// installation's — and keeps its messaging; only a second party (another workspace) makes it shared. Set by the chat's
// composition root once the surfaces resolved their homes, and by the inventory from the settings; empty until then.
let ownTenants: () => readonly string[] = () => [];
export function setOwnTenants(f: () => readonly string[]): void {
  ownTenants = f;
}

/**
 * The parties that share a project: each tenant whose `workspaces` entry lists it, the installation's own tenants
 * counted once together. Two or more parties: the project's domain would be ambiguous (agent-messaging D14).
 */
export function sharingParties(reg: ProjectsRegistry, slug: string, own: readonly string[] = ownTenants()): string[] {
  const mine = new Set(own);
  return [...new Set(sharingTenants(reg, slug).map((t) => (mine.has(t) ? 'own' : t)))];
}

// Provenance belongs to this particular load. Looking at the file during a preview would
// mislabel a running registry after a hand edit. Keep it out of the config and all existing exports.
const fromMarkdown = new WeakSet<ProjectConfig>();
export const promptSource = (p: ProjectConfig): 'markdown' | 'json' | 'none' =>
  fromMarkdown.has(p) ? 'markdown' : p.systemPrompt?.trim() ? 'json' : 'none';

// The registry in force: the file read, then parseRegistry's checks, then the prompts beside it. Boot and
// `/aven reload` call this. `env` is read for checks only (the installation gateway client, BITBUCKET_TOKEN,
// composerAuth refs, RULES); tests inject it.
export function loadProjects(path: string, env: Record<string, string | undefined> = process.env, opts: LoadOptions = {}): ProjectsRegistry {
  if (!existsSync(path)) {
    throw new Error(
      `Project registry not found at ${path}. Copy projects.config.example.json → ` +
        `projects.config.json (or set PROJECTS_CONFIG_PATH).`,
    );
  }
  const reg = parseRegistry(readFileSync(path, 'utf8'), path, env, opts);
  // System prompts live as markdown files BESIDE the config — projects.d/<slug>.md —
  // instead of multi-KB one-line JSON strings (diffable, editable, no JSON escaping).
  // A file, when present and non-empty, WINS over the JSON `systemPrompt` field (kept as
  // a fallback so older configs keep working). Stray files for unknown slugs are ignored.
  const promptDir = join(dirname(path), 'projects.d');
  for (const p of reg.projects) {
    const f = join(promptDir, `${p.slug}.md`);
    if (existsSync(f)) {
      const body = readFileSync(f, 'utf8').trim();
      if (body) {
        p.systemPrompt = body;
        fromMarkdown.add(p);
      }
    }
  }
  return reg;
}

/**
 * The registry a configuration's text describes, through every check the boot and `/aven reload` apply — so an
 * edit checks its candidate with the loader's own checks and messages before it writes anything (OpenSpec
 * `config-writes` D5). Reads no file and no process.env: `path` only names the file in the messages, and the
 * prompts in projects.d/ are the loader's to add. A fresh object every call: the checks normalise in place.
 */
export function parseRegistry(json: string, path: string, env: Record<string, string | undefined>, opts: LoadOptions = {}): ProjectsRegistry {
  const reg = JSON.parse(json) as ProjectsRegistry;
  if (!Array.isArray(reg.projects) || (reg.projects.length === 0 && !opts.mayBeEmpty)) {
    throw new Error(
      `${path}: expected { "projects": [ … ] } with at least one project` +
        (Array.isArray(reg.projects) ? ' — an empty list loads only where the bot writes this file (CONFIG_WRITES=1 with RULES=1): there the first project comes from `add`' : ''),
    );
  }
  for (const p of reg.projects) {
    // A host project clones nothing (hostproject.ts): no repos, and the field may be left out — it reads as [].
    if (p.slug && isHostProject(p) && p.repos === undefined) p.repos = [];
    if (!p.slug || !Array.isArray(p.repos) || (p.repos.length === 0 && !isHostProject(p))) {
      throw new Error(`${path}: each project needs a "slug" and at least one repo in "repos"`);
    }
    // Both paths derive their container name from the slug. A second entry could otherwise
    // give a conventional root session the ensemble's command channel and private mounts.
    if (p.ensemble && reg.projects.some(other => other !== p && other.slug === p.slug)) {
      throw new Error(`${path}: ensemble project "${p.slug}" needs a unique slug`);
    }
    const hostErrors = hostProjectProblems(p);
    if (hostErrors.length) {
      throw new Error(`${path}: project "${p.slug}" ${isHostProject(p) ? 'runs on the host driver and may not have ' : 'may not have '}${hostErrors.join('; ')}`);
    }
    // An unsupported host, or two repos that would share one checkout directory (bitbucket-repos).
    const repoErrors = repoProblems(p.repos);
    if (repoErrors.length) throw new Error(`${path}: project "${p.slug}" ${repoErrors.join('; ')}`);
    if (p.composerAuth !== undefined) {
      try {
        p.composerAuth = validateComposerAuth(p.composerAuth, `project "${p.slug}" composerAuth`, env);
      } catch (e) {
        throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // A typo here would silently fall back to the PR flow — fail the boot (and `/aven reload`).
    if (p.gitFlow !== undefined && !(GIT_FLOWS as readonly string[]).includes(p.gitFlow)) {
      throw new Error(
        `${path}: project "${p.slug}" gitFlow must be one of ${GIT_FLOWS.map((f) => `"${f}"`).join(', ')}, got ${JSON.stringify(p.gitFlow)}`,
      );
    }
    // GitHub's own rule for an organisation's login; a typo would surface as a failed mint on every turn.
    if (p.githubReadOrg !== undefined && (typeof p.githubReadOrg !== 'string' || !/^[a-z\d](?:-?[a-z\d]){0,38}$/i.test(p.githubReadOrg))) {
      throw new Error(`${path}: project "${p.slug}" githubReadOrg must be one GitHub organisation's login, got ${JSON.stringify(p.githubReadOrg)}`);
    }
    // A credential the bot does not hold would fail every turn: fail the load (and `/aven reload`), naming the setting.
    const authError = githubAuthFieldError(p.githubAuth, env);
    if (authError) throw new Error(`${path}: project "${p.slug}" ${authError}`);
    // One organisation's name, never a list: a project is held by one context (organisation-membership).
    if (p.organisation !== undefined) {
      const bad = orgNameError(p.organisation);
      if (bad) throw new Error(`${path}: project "${p.slug}" "organisation" must be one organisation's name: ${bad}`);
    }
    if (p.whatsapp !== undefined) {
      const bad = Array.isArray(p.whatsapp) ? p.whatsapp.map(chatEntryError).filter(Boolean) : ['it must be a list'];
      if (bad.length) throw new Error(`${path}: project "${p.slug}" whatsapp: ${bad.join('; ')}`);
    }
    if (p.webRoom !== undefined && typeof p.webRoom !== 'boolean') {
      throw new Error(`${path}: project "${p.slug}" webRoom must be true or false, got ${JSON.stringify(p.webRoom)}`);
    }
    if (p.deliverTo !== undefined) {
      const bad = Array.isArray(p.deliverTo) ? p.deliverTo.filter((d) => !(CHAT_DRIVERS as readonly string[]).includes(String(d))) : [p.deliverTo];
      if (!Array.isArray(p.deliverTo) || bad.length) {
        throw new Error(`${path}: project "${p.slug}" deliverTo must be an array of chat drivers (${CHAT_DRIVERS.join(', ')}), got ${JSON.stringify(p.deliverTo)}`);
      }
    }
    if (p.hooks !== undefined) {
      const bad = hooksErrors(p.hooks);
      if (bad.length) throw new Error(`${path}: project "${p.slug}" ${bad.join('; ')}`);
    }
    // ssh-docker and host (OpenSpec host-driver) are the drivers (retire-daytona-driver D3): any other value — `daytona`,
    // or a typo, which used to select Daytona silently — fails the boot (and `/aven reload`) rather than move
    // the project to a new, empty sandbox. A JSON null is an absent field, as the selection always read it.
    const driver: unknown = p.driver;
    if (driver != null && driver !== 'ssh-docker' && driver !== 'host') {
      throw new Error(
        `${path}: project "${p.slug}" driver ${JSON.stringify(driver)}: the Daytona driver was removed after v0.42.0; the drivers are ssh-docker and host`,
      );
    }
    // The agent (OpenSpec codex-agent): any other value — a typo — fails the load rather than run Claude silently.
    const agent: unknown = p.agent;
    if (agent != null && !(AGENT_KINDS as readonly unknown[]).includes(agent)) {
      throw new Error(`${path}: project "${p.slug}" agent ${JSON.stringify(agent)}: the agents are ${AGENT_KINDS.join(' and ')}`);
    }
    // Validate at boot: a bad mount or a privileged:false/dind:true contradiction must fail
    // here, not at the first turn of that project.
    try {
      resolveSandboxOptions(p.sandbox);
      if (p.ensemble !== undefined) checkProfile(p);
    } catch (e) {
      throw new Error(`${path}: project "${p.slug}" ${e instanceof Error ? e.message : String(e)}`);
    }
    if (p.sources !== undefined) {
      // The store never rides into the sandbox: the bot serves the `sources` tools over the
      // session's control channel from the replica on its own disk (hostrouter.ts), or the project
      // declares a `sources` MCP entry with a `url` and reaches a daemon that way (docs/sources.md →
      // "Remote access"). Either way the sandbox options stay exactly what the config says.
      try {
        p.sources = validateSourcesConfig(p.sources, `project "${p.slug}" sources`);
      } catch (e) {
        throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (p.messaging !== undefined) {
      try {
        p.messaging = validateMessagingConfig(p.messaging, `project "${p.slug}" messaging`);
      } catch (e) {
        throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // The dispatch primitive is retired (OpenSpec `retire-agent-dispatch` D4): a leftover block changes nothing,
    // so it warns once per load, naming the project, and is dropped — never a refusal to start.
    if ((p as { dispatch?: unknown }).dispatch !== undefined) {
      log.warn(`${path}: project "${p.slug}" dispatch is retired — agent messaging replaces it; the block is ignored`);
      delete (p as { dispatch?: unknown }).dispatch;
    }
    for (const s of p.mcp ?? []) {
      if (!s.name || (!s.command && !s.url)) {
        throw new Error(`${path}: mcp server entries need a "name" and a "command" or "url"`);
      }
      if (s.auth === 'gateway-m2m' && (!s.url || !/^[A-Za-z0-9_-]+$/.test(s.name))) {
        // The name becomes a sandbox file name (gw-token-<name>) — keep it path-safe.
        throw new Error(`${path}: a gateway-m2m mcp entry needs a "url" and a [A-Za-z0-9_-] "name"`);
      }
      if (s.oauth !== undefined) {
        // A malformed request (or a secret pasted into the config) fails the load, not the first
        // turn of that project; the credentials themselves are checked at first mint, as today.
        if (s.auth !== 'gateway-m2m') {
          throw new Error(`${path}: project "${p.slug}" mcp "${s.name}": "oauth" only goes on an entry with "auth": "gateway-m2m"`);
        }
        try {
          s.oauth = validateGatewayOAuth(s.oauth, `project "${p.slug}" mcp "${s.name}" oauth`);
        } catch (e) {
          throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }
  // Bitbucket repos need the installation's read credential (bitbucket-repos D6): name every project that has one.
  const needBitbucket = reg.projects.filter((p) => bitbucketRepos(p.repos).length > 0).map((p) => p.slug);
  if (needBitbucket.length && !env.BITBUCKET_TOKEN?.trim()) {
    throw new Error(
      `${path}: projects ${quoted(needBitbucket)} list Bitbucket repos, and BITBUCKET_TOKEN is not set — an API token with ` +
        `read:repository:bitbucket (plus BITBUCKET_EMAIL, its account's e-mail) or a workspace access token; see docs/configuration.md`,
    );
  }
  // Gateway entries (OpenSpec gateway-auth). One without `oauth` used to select an Auth0-specific
  // request that is gone (retire-auth0-gateway-path), so it fails the load naming the fix. Two
  // projects on the installation client asking for the same token would get interchangeable
  // tokens — one project's token valid on the other's route — so that fails the load too, like any
  // config that breaks isolation.
  const legacy = legacyGatewayProjects(reg.projects);
  if (legacy.length) {
    throw new Error(
      `${path}: projects ${quoted(legacy)} have a gateway-m2m entry without "oauth" — the Auth0-specific token request it ` +
        `selected is removed; give each entry an "oauth" object with "tokenUrl" (Auth0: https://<tenant>/oauth/token) and ` +
        `"audience" (its route URL) or "scope" (Cognito); see docs/runtime-config.md → MCP gateway`,
    );
  }
  const [shared] = sharedTokenRequests(reg.projects, env);
  if (shared) {
    throw new Error(
      `${path}: projects ${quoted(shared.slugs)} take the installation gateway client (${INSTALLATION_OAUTH_ENV.id}) and ask for ` +
        `the same token (${describeTokenRequest(shared.request)}) — a token minted for one would be valid on the other's route; ` +
        `give each entry its own route's audience or scope, or a project its own GATEWAY_OAUTH_<SLUG>_* pair`,
    );
  }
  // Two hooks whose secrets would share one variable: one secret would open both (OpenSpec hooks D10).
  const hookClashes = hookSecretCollisions(reg.projects);
  if (hookClashes.length) throw new Error(`${path}: ${hookClashes.join('; ')}`);
  loadTools(reg, path, env);
  // A WhatsApp chat serves one project: two would make its messages ambiguous.
  const chatErrors = bindingErrors(reg.projects);
  if (chatErrors.length) throw new Error(`${path}: ${chatErrors.join('; ')}`);
  // The workspaces block (when present) must reference real slugs — a typo would
  // silently hide a project from its tenant, so fail the boot instead.
  if (reg.workspaces) {
    const known = new Set(reg.projects.map((p) => p.slug));
    for (const [tenant, entry] of Object.entries(reg.workspaces)) {
      const slugs = entrySlugs(entry);
      if (!Array.isArray(slugs)) {
        throw new Error(`${path}: workspaces["${tenant}"] must be an array of slugs or { "projects": [...] }`);
      }
      for (const s of slugs) {
        if (!known.has(s)) throw new Error(`${path}: workspaces["${tenant}"] references unknown project "${s}"`);
      }
    }
    // A project several parties share has no single domain (design D14), so it cannot take part in messaging: its
    // block is dropped, loudly, and the project behaves as before. The installation's own surfaces are one party.
    for (const p of reg.projects) {
      if (p.messaging === undefined || opts.sharedCheck === false) continue;
      const parties = sharingParties(reg, p.slug);
      if (parties.length > 1) {
        log.error(`${path}: project "${p.slug}" is shared by ${parties.length} tenants — its messaging configuration is refused (a shared project's domain would be ambiguous)`);
        delete p.messaging;
      }
    }
  }
  return reg;
}

// The registry's `tools` list and each project's `tools` field, through nodetools.ts, in place. Only with RULES=1
// (shared-tools D13): whether a session may call a plugged tool is the rules' per-call decision, so without them a
// `tools` field fails the load rather than load undecided. RULES is read as config.ts' `rulesEnv` reads it, not
// imported: importing config.ts loads .env. Absent fields stay absent — a registry without one loads as before,
// with the flag or without. Another node's tool (`<node>/<name>`) loads only in a project of an organisation
// (its `organisation` field): a local project reaches this node's tools alone.
function loadTools(reg: ProjectsRegistry, path: string, env: Record<string, string | undefined>): void {
  const plugging = reg.projects.filter((p) => p.tools !== undefined);
  if (reg.tools === undefined && !plugging.length) return;
  if ((env.RULES ?? '').trim() !== '1') {
    const field = reg.tools !== undefined ? `the registry's "tools" list` : `project "${plugging[0]!.slug}" "tools"`;
    throw new Error(`${path}: ${field} loads only with RULES=1 — whether a session may call a tool is decided by the rules, and they are off`);
  }
  try {
    const own = parseNodeTools(reg.tools);
    if (reg.tools !== undefined) reg.tools = own;
    // the node's own tools are the defined ones and each project's memory, `memory-<slug>` (shared-tools D19)
    const all = nodeToolsOf({ tools: own, projects: reg.projects });
    for (const p of plugging) parsePluggedTools(p.tools, { slug: p.slug, organisation: p.organisation, mcp: (p.mcp ?? []).map((s) => s.name) }, all);
  } catch (e) {
    throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  // A tool's token that a project's gateway entry also gets would be a file in that project's sandbox
  // (nodetools.ts toolTokensInSandboxes): the credential would leave its holder after all.
  const [same] = toolTokensInSandboxes(reg.tools ?? [], reg.projects, env);
  if (same) {
    throw new Error(
      `${path}: tool "${same.tool}" asks the token that project "${same.slug}" mcp "${same.mcp}" gets from the installation gateway client ` +
        `(${INSTALLATION_OAUTH_ENV.id}) — that token is a file in the project's sandbox, and a tool's credential stays with the bot; ` +
        `give the tool its own route's audience or scope, or the project its own GATEWAY_OAUTH_<SLUG>_* pair`,
    );
  }
}

export function resolveByChannel(
  reg: ProjectsRegistry,
  channelId: string,
): ProjectConfig | undefined {
  return reg.projects.find((p) => p.slackChannel === channelId || p.teamsChannel === channelId);
}

export function resolveBySlug(reg: ProjectsRegistry, slug: string): ProjectConfig | undefined {
  return reg.projects.find((p) => p.slug === slug);
}

// The projects a tenant may see and drive. No workspaces block → single-tenant
// back-compat: the home tenant (and the unknown tenant of static-token mode, where
// homeTenant is undefined) gets everything, everyone else nothing. With the block,
// membership is explicit-only — order follows reg.projects (stable for UI lists).
export function teamProjects(
  reg: ProjectsRegistry,
  tenantId: string | undefined,
  homeTenant: string | undefined,
): ProjectConfig[] {
  if (!reg.workspaces) {
    const isHome = !tenantId || !homeTenant || tenantId === homeTenant;
    return isHome ? reg.projects.filter(p => !p.ensemble) : [];
  }
  const slugs = new Set(entrySlugs(reg.workspaces[tenantId ?? homeTenant ?? '']) ?? []);
  return reg.projects.filter((p) => !p.ensemble && slugs.has(p.slug));
}

/**
 * Why a tenant sees no project — the sentence the bot answers with instead of a bare "no projects", so the person
 * (and the operator they forward it to) knows what to change. Pure; teamProjects decides the subset, this names
 * the reason when that subset is empty.
 */
export function noProjectsReason(reg: ProjectsRegistry, tenantId: string | undefined, homeTenant: string | undefined): string {
  const lead = 'This workspace has no projects configured yet';
  // An empty registry loads only where the bot writes it (LoadOptions.mayBeEmpty), so `add` is there to name.
  if (!reg.projects.length) return `${lead}: the installation's project registry lists none. One of this node's operators adds the first with \`add project:<slug> repo:<owner>/<name>\`.`;
  const id = tenantId ?? homeTenant;
  if (!reg.workspaces) {
    return `${lead}: it is not this installation's home workspace${id ? ` (${id})` : ''}, and the project registry has no \`workspaces\` block to serve others — an operator adds one with this workspace's id and its projects.`;
  }
  const entry = id ? reg.workspaces[id] : undefined;
  if (!entry) return `${lead}: this workspace${id ? ` (${id})` : ''} is not in the project registry's \`workspaces\` block — an operator adds it there with the projects it should see.`;
  return `${lead}: its entry in the project registry's \`workspaces\` block${id ? ` (${id})` : ''} lists no projects.`;
}

/** A boot warning when a `workspaces` block leaves out the home workspace: there, every channel would answer "no projects". */
export function homeWorkspaceWarning(reg: ProjectsRegistry, homeTenant: string | undefined): string | undefined {
  if (!reg.workspaces || !homeTenant || reg.workspaces[homeTenant]) return undefined;
  return `projects: the \`workspaces\` block does not list the home workspace ${homeTenant} — it sees no project; add it with its slugs (\`"${homeTenant}": ["<slug>", …]\`)`;
}

/** The tenants whose workspaces entry lists the slug (more than one = a shared project). */
export function sharingTenants(reg: ProjectsRegistry, slug: string): string[] {
  return Object.entries(reg.workspaces ?? {})
    .filter(([, e]) => entrySlugs(e)?.includes(slug))
    .map(([t]) => t);
}

// The single tenant a poller acts for on this project — the FIRST tenant whose
// workspaces entry lists the slug (config order = precedence, so put home first for
// shared projects). No block / not listed → home. Keeps auto-review/YouTrack from
// double-firing when a slug is shared across tenants.
export function projectOwnerTeam(
  reg: ProjectsRegistry,
  slug: string,
  homeTenant: string | undefined,
): string | undefined {
  if (!reg.workspaces) return homeTenant;
  for (const [tenant, entry] of Object.entries(reg.workspaces)) {
    if (entrySlugs(entry)?.includes(slug)) return tenant;
  }
  return homeTenant;
}
