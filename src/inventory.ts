// The inventory of one installation (OpenSpec `agent-inventory`): what each project's agent can reach and who can
// reach it, as one versioned document, and the text table over it. Pure: the command (inventorycli.ts) does the
// reading — the project registry, state.json, the environment — and hands this module the registry, a read-only
// view of the state, a lookup that says whether an environment name is set, and the installation's settings.
//
// No secret value can reach the document (design D2): the environment arrives as `has(name) => boolean`, never as
// values; a header or environment entry is reported by its key and the `${NAME}` references inside its value, a
// value with no reference as `literal` and not copied; a URL loses its user info, query string and fragment; a local
// command shows its program, never its arguments.
//
// "Who can reach" is read, not re-decided (D4): the workspaces from the registry (`sharingTenants`), the drive policy
// from `effectiveAccess`, the bot's own servers from the router's rule (`servedServers`, D3), grants from
// `activeGrants`. The ids printed are the operator's own configuration, shown on the operator's terminal.
//
// Version 1 (`schema: 1`). A reader of version 1 finds every field below with the meaning given here. Later changes
// add fields within version 1 — the loaded-config record (`config`), probed tools on an MCP entry, a node's shared
// tools — and never change the meaning of a field that is here without a new schema number; a reader ignores what
// it does not know.
//
// THE LOADED CONFIG (D5, D6). The bot records the fingerprint of the registry and prompt files it loaded, at start
// and at every successful reload (`configLoaded` in state.json: chat/root.ts, chat/core/operate.ts); the command
// fingerprints the files on disk now; `config` compares the two — in force, a reload pending, or unknown when the
// state holds no record, which is never read as in force. `configFingerprint` is the one function that reads files
// here: the bot, the command and the fleet view's checkout comparison (D9) all hash the same way.
//
// THE TOOLS (OpenSpec `shared-tools` D2, D3, D7; `chat-write-path` D12), fields added within version 1, and only
// where a registry has a `tools` list or a project a `tools` field: without either the document and the table are
// what they were, byte for byte — the new fields are absent, not empty. With one: `tools`, the node's own tools as an
// MCP entry is shown (a header by its key and the names it references, never a value), each with its risky mark;
// `kept`, the answers other nodes gave to `node`'s question, as this node keeps them (catalogue.json), with their
// time; and on every project `tools`, what it plugs in — this node's own by name, another node's with its holder and
// whether that holder's kept answer in the project's organisation (`organisation`, beside it) lists it. One project
// named keeps the node's own tools (a defined tool is the node's, D19) and, of the kept answers, only those its
// plugged tools read: another organisation's holder is not part of that project's entry. A tool the holder no
// longer opens loads (a holder that is away must not break a reload, D7) and every call of it is refused there: the
// picture is where an operator sees that. A tool's `${secret:NAME}` arrives as `hasSecret(tool, name)` — whether it
// has a value on this machine, by the bot's own rule — never as a value, as the environment arrives as `has`. The
// kept answers are data the command hands in, each by its organisation's name.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { effectiveAccess, type TeamAccess } from './access.js';
import { defaultEffortFor } from './cliversion.js';
import { activeGrants } from './grants.js';
import { INSTALLATION_OAUTH_ENV, oauthEnvNames, resolveOAuthCredentials, type GatewayOAuth } from './gwtoken.js';
import { HOST_SERVER_NAME, servedServers } from './hostrouter.js';
import { MEMORY_PREFIX, type NodeTool } from './nodetools.js';
import { projectOrganisation } from './org/own.js';
import { everyoneRule, settingFor, type OperatorEntry } from './operators.js';
import { CODEX_DEFAULT_EFFORT, CODEX_DEFAULT_MODEL } from './codex.js';
import { sharingTenants, type GitFlow, type McpServerSpec, type ProjectConfig, type ProjectsRegistry } from './projects.js';
import { resolveSandboxOptions, type Mount } from './sandboxopts.js';
import { SOURCES_SERVER_NAME } from './sources/mcp.js';
import { SOURCE_KINDS } from './sources/types.js';
import type { ConfigLoaded, Store } from './state.js';

export const INVENTORY_SCHEMA = 1;

/** Whether the environment the command runs in sets a name to a non-empty value. Never the value (D2). */
export type Has = (name: string) => boolean;

/** Whether this machine holds a value for the tool's secret `${secret:NAME}` (secrets.ts: `secrets/<tool>/<NAME>`). Never the value. */
export type HasSecret = (tool: string, name: string) => boolean;

/**
 * One answer another node gave to `node`'s question and this node keeps (shared-tools D7, catalogue.json): what
 * `holder` opens to this node in `organisation` (by the name a project's `organisation` field uses), as of `at`.
 */
export interface KeptAnswer {
  holder: string;
  organisation: string;
  at: string; // ISO
  tools: readonly { name: string; risky?: boolean }[];
}

/** What the tool part reads besides the registry; the command gives both. */
export interface ToolInputs {
  hasSecret?: HasSecret; // absent: no secret has a value here — never a value claimed that may not be there
  kept?: readonly KeptAnswer[]; // absent: none kept
}

/** What the inventory reads of state.json. `Store` satisfies it; nothing here writes. */
export type InventoryState = Pick<Store, 'getTeamAccess' | 'installerOf' | 'listOperators' | 'getProjectSettings' | 'listGrants' | 'listRoutines' | 'getConfigLoaded'>;

/** The installation's settings the inventory shows or decides with — names and switches, no credential. */
export interface InventorySettings {
  installation?: string; // INSTALLATION_ID, when the installation names itself
  operatorControls: boolean; // OPERATOR_CONTROLS: chat-set operators, model and effort are read only with it
  claudeModel?: string; // CLAUDE_MODEL
  codexModel?: string; // CODEX_MODEL: what a Codex project starts on, else the built-in default
  codexEffort?: string; // CODEX_EFFORT
  cliVersion?: string; // CLAUDE_CLI_VERSION, the installation's CLI pin
  /** The home workspace's ids the settings name (SLACK_HOME_TEAM_ID, TEAMS_TENANT_ID, the web's organisation).
   *  Empty when none does — a static-token Slack installation learns its own only by asking Slack. */
  homeTenants: string[];
  configuredOperators: string[]; // the operators a driver's config names, as written (TEAMS_OPERATORS, WEB_OPERATORS)
  slack: boolean; // a Slack surface runs: its driver names no operator, so the everyone rule can hold there
  endpoint: boolean; // the people's MCP endpoint is switched on (AGENT_MCP_LISTEN and AGENT_MCP_TOKEN)
  writes?: boolean; // the bot may write its configuration (CONFIG_WRITES in force): a session's `host` has `propose_change`
  own?: string; // the node's own organisation (own-organisation): a project without the field is in it
}

export interface InventoryDocument {
  schema: typeof INVENTORY_SCHEMA;
  installation?: string; // the installation's name, when it has one
  at: string; // ISO, when the document was produced
  config?: ConfigPart; // the files on disk against the bot's last load; `orch inventory` always gives it
  totals: InventoryTotals; // over the projects of this document
  // The tool part (head comment): both present, or neither, together with every project's `tools`.
  tools?: NodeToolEntry[]; // the node's own tools, the registry's `tools` list in its order; [] when it has none
  kept?: KeptEntry[]; // the answers other nodes gave, as kept; [] when none is
  projects: ProjectInventory[]; // in the registry's order
}

/** One of the node's own tools (shared-tools D2), shown as an MCP entry is: no credential's value. */
export interface NodeToolEntry {
  name: string;
  kind: 'remote' | 'gateway'; // headers, or a gateway route whose token is minted with the installation's pair
  url: string; // without user info, query string or fragment
  risky: boolean; // every call waits for an approval
  headers?: KeyRefs[]; // remote: in definition order; a `${secret:NAME}` is a ref with `secret: true`
  token?: TokenRequest; // gateway: `client.pair` is only ever the installation's
}

/** A kept answer: what `holder` opens to this node in `organisation`, as it answered at `at`. */
export interface KeptEntry {
  holder: string;
  organisation: string;
  at: string;
  tools: { name: string; risky: boolean }[];
}

/** A tool a project plugs in (shared-tools D3). */
export interface PluggedEntry {
  name: string; // its name on its holder, as `tool:<name>` names it there
  holder?: string; // another node's tool: the node that holds it; absent: this node's own (a defined tool, or `memory-<slug>`)
  /** Another node's tool: its holder's kept answer in the project's organisation — when it came, and whether it lists
   *  the tool (`false`: the holder no longer opens it to this node, and refuses its calls). Absent: no answer kept. */
  kept?: { at: string; lists: boolean };
}

/**
 * The registry and prompt files on disk against the load the bot recorded (D6): `in-force` — the same files;
 * `pending` — they changed after that load, a reload would apply them; `unknown` — no load recorded (a bot that has
 * not started on a release that records one): never good news.
 */
export interface ConfigPart {
  status: 'in-force' | 'pending' | 'unknown';
  diskFingerprint: string; // configFingerprint of the files on disk now
  loaded?: ConfigLoaded; // the bot's record: the fingerprint it loaded, when, and for a reload who asked
}

export interface InventoryTotals {
  projects: number;
  mcpEntries: number;
  unsetReferences: number; // `${NAME}` references the environment does not set, plus gateway routes without a usable client pair
  activeGrants: number;
}

/** The GitHub credential a project names, in words (the table here, the web chat's Node page). */
export const githubAuthText = (a: 'app' | 'token'): string => `GitHub through the ${a === 'app' ? 'App' : 'static token'}`;

export interface ProjectInventory {
  slug: string;
  repos: string[];
  gitFlow: GitFlow; // `pr` when the config names none
  githubReadOrg?: string; // the GitHub organisation whose every repository its agent reads; absent: only `repos`
  githubAuth?: 'app' | 'token'; // the GitHub credential the project names (project-github-auth); absent: the installation's default
  sandbox: { privileged: boolean; dind: boolean; mounts: Mount[]; image?: string }; // no image: the installation's
  cli?: { version: string; source: 'project' | 'installation' }; // absent: no pin, the image's own CLI
  mcp: McpEntry[]; // the project's declared entries, in config order; [] when it declares none
  organisation?: string; // with the tool part only, when the project names one: where its other nodes' tools are read
  tools?: PluggedEntry[]; // with the tool part only: its `tools` field, in its order; [] when it plugs nothing
  served: ServedServer[]; // the bot's own servers a new conversation gets
  reach: Reach;
  settings: { model: InForce; effort: InForce };
  grants: { capability: string; at: string; until: string; by: string }[]; // active at `at`
  routines: { id: string; kind: 'report' | 'task'; schedule: string; tz: string; on: boolean }[];
}

export interface McpEntry {
  name: string;
  kind: 'command' | 'remote' | 'gateway'; // a local command, a remote URL, a gateway route with minted tokens
  command?: string; // command: the program; its arguments are not shown
  url?: string; // remote, gateway: without user info, query string or fragment
  headers?: KeyRefs[]; // remote, gateway: in config order
  env?: KeyRefs[]; // command: in config order
  token?: TokenRequest; // gateway
}

/** A header or environment entry: its key and the references in its value — or `literal`, a value without one. */
export interface KeyRefs {
  key: string;
  /** `secret`: a node's tool's `${secret:NAME}`, set when the machine holds its file; otherwise an environment name. */
  refs: { name: string; set: boolean; secret?: true }[];
  literal?: true;
}

export interface TokenRequest {
  url: string; // the token server, as `url` above
  scope?: string;
  audience?: string;
  resource?: string;
  /** The client pair this project's token is minted with (`resolveOAuthCredentials`): the project's own when both
   *  halves are set, the installation's when neither is; `half` — one half of the project's pair, which never
   *  falls back. */
  client: { set: boolean; pair?: 'project' | 'installation'; half?: true };
}

export interface ServedServer {
  server: string; // `host` or `sources`
  declared?: true; // the project declares its own entry under this name (in `mcp`): that one serves, the bot's does not
  brain?: true; // host: brain_history over the project's logged answers
  proposes?: true; // host: propose_change, where the bot may write its configuration (a card for a person, never a change)
  messaging?: 'send' | 'receive-only'; // host: agent messaging; receive-only answers asks and starts none
  kinds?: string[]; // sources: the kinds configured
  daemon?: boolean; // sources: a daemon holds the data and answers the calls
}

export interface Reach {
  workspaces: WorkspaceReach[]; // the workspaces that see the project
  operators: { named: string[]; chat: OperatorEntry[]; everyone: boolean }; // the installation's: config names, the chat list in force, the everyone rule
  accept: { agents: string[]; people: string[]; groups: string[] }; // what `messaging.accept` admits
  endpoint: boolean; // the people's MCP endpoint is switched on
}

/** `tenant: null` — the home workspace when the settings do not name its id. */
export interface WorkspaceReach {
  tenant: string | null;
  home: boolean;
  drive: TeamAccess; // who may drive there: open, or an allow-list (users, and admins, who always may)
}

/** A model or effort in force for a new conversation, and where it comes from. */
export interface InForce {
  value?: string; // absent: the CLI's own default, not seen yet
  source: 'chat' | 'installation' | 'default';
  by?: string; // chat: who set it
  at?: string; // chat: when
}

// The references buildMcpServers resolves (src/mcp.ts): anything else in a value is sent as written.
const REF = /\$\{([A-Z0-9_]+)\}/g;
// A node's tool's headers also name `${secret:NAME}`, that tool's own secret (nodetools.ts resolves both forms).
const TOOL_REF = /\$\{(secret:)?([A-Z0-9_]+)\}/g;

/** A URL without user info, query string or fragment; anything but http(s) is not shown at all. */
export function bareUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '(not an http URL)';
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(not a URL)';
  }
}

/** `secret`: a node's tool's own secrets, whose `${secret:NAME}` is a reference too; without it, an MCP entry's rule. */
function keyRefs(values: Record<string, string> | undefined, has: Has, secret?: (name: string) => boolean): KeyRefs[] | undefined {
  if (!values) return undefined;
  return Object.entries(values).map(([key, v]) => {
    const names = [...new Set([...String(v).matchAll(secret ? TOOL_REF : REF)].map((m) => (secret ? `${m[1] ?? ''}${m[2]!}` : m[1]!)))];
    const refs = names.map((n) => (n.startsWith('secret:') ? { name: n.slice('secret:'.length), set: secret!(n.slice('secret:'.length)), secret: true as const } : { name: n, set: has(n) }));
    return refs.length ? { key, refs } : { key, refs: [], literal: true as const };
  });
}

/** A gateway route's token request as shown: the token server bare, what it asks for, and the client pair. */
const tokenRequest = (o: GatewayOAuth, client: TokenRequest['client']): TokenRequest => ({
  url: bareUrl(o.tokenUrl),
  ...(o.scope ? { scope: o.scope } : {}),
  ...(o.audience ? { audience: o.audience } : {}),
  ...(o.resource ? { resource: o.resource } : {}),
  client,
});

/** Which client pair the project's gateway token would be minted with — the mint's own rule, over presence only. */
function clientPair(slug: string, has: Has): TokenRequest['client'] {
  const own = oauthEnvNames(slug);
  const names = [own.id, own.secret, INSTALLATION_OAUTH_ENV.id, INSTALLATION_OAUTH_ENV.secret];
  const cred = resolveOAuthCredentials(Object.fromEntries(names.filter(has).map((n) => [n, 'set'])), slug);
  if (!('error' in cred)) return { set: true, pair: cred.source };
  return has(own.id) !== has(own.secret) ? { set: false, half: true } : { set: false };
}

export function mcpEntry(slug: string, s: McpServerSpec, has: Has): McpEntry {
  if (!s.url) {
    const env = keyRefs(s.env, has);
    return { name: s.name, kind: 'command', ...(s.command ? { command: s.command } : {}), ...(env ? { env } : {}) };
  }
  const headers = keyRefs(s.headers, has);
  const gateway = s.auth === 'gateway-m2m';
  return {
    name: s.name,
    kind: gateway ? 'gateway' : 'remote',
    url: bareUrl(s.url),
    ...(headers ? { headers } : {}),
    ...(gateway && s.oauth ? { token: tokenRequest(s.oauth, clientPair(slug, has)) } : {}),
  };
}

/**
 * One of the node's own tools (shared-tools D2), as an MCP entry is shown: a header by its key and the names it
 * references — `${NAME}` set in the environment, `${secret:NAME}` set when the machine holds the tool's file — and a
 * gateway route's token with the installation's pair, the one a node's tool is minted with (nodetools.ts).
 */
export function nodeToolEntry(t: NodeTool, has: Has, hasSecret: HasSecret): NodeToolEntry {
  const headers = keyRefs(t.headers, has, (name) => hasSecret(t.name, name));
  const pair = INSTALLATION_OAUTH_ENV;
  return {
    name: t.name,
    kind: t.oauth ? 'gateway' : 'remote',
    url: bareUrl(t.url),
    risky: t.risky,
    ...(headers ? { headers } : {}),
    ...(t.oauth ? { token: tokenRequest(t.oauth, has(pair.id) && has(pair.secret) ? { set: true, pair: 'installation' } : { set: false }) } : {}),
  };
}

/**
 * A project's `tools` field as plugged: this node's own by name; another node's (`<node>/<name>`) with its holder and
 * the holder's kept answer in the project's organisation — the one a session's server shows its functions from
 * (catalogue.ts): an answer in another organisation says nothing of this project.
 */
function pluggedOf(p: ProjectConfig, kept: readonly KeptAnswer[]): PluggedEntry[] {
  return (p.tools ?? []).map((entry) => {
    const slash = entry.indexOf('/');
    if (slash < 0) return { name: entry };
    const holder = entry.slice(0, slash);
    const name = entry.slice(slash + 1);
    const answer = p.organisation === undefined ? undefined : kept.find((k) => k.holder === holder && k.organisation === p.organisation);
    return { name, holder, ...(answer ? { kept: { at: answer.at, lists: answer.tools.some((t) => t.name === name) } } : {}) };
  });
}

/** How many unset credentials an entry has: distinct unset reference names, and a gateway route without a pair. */
export function unsetCount(e: McpEntry): number {
  const names = new Set([...(e.headers ?? []), ...(e.env ?? [])].flatMap((k) => k.refs.filter((r) => !r.set).map((r) => r.name)));
  return names.size + (e.token && !e.token.client.set ? 1 : 0);
}

function servedOf(p: ProjectConfig, s: InventorySettings): ServedServer[] {
  const served = servedServers(p);
  const out: ServedServer[] = [
    served.includes(HOST_SERVER_NAME)
      ? { server: HOST_SERVER_NAME, brain: true, ...(s.writes ? { proposes: true as const } : {}), ...(p.messaging ? { messaging: p.messaging.send === true ? 'send' : 'receive-only' } : {}) }
      : { server: HOST_SERVER_NAME, declared: true },
  ];
  if (p.sources) {
    out.push(
      served.includes(SOURCES_SERVER_NAME)
        ? { server: SOURCES_SERVER_NAME, kinds: SOURCE_KINDS.filter((k) => p.sources![k] !== undefined), daemon: p.sources.daemon !== undefined }
        : { server: SOURCES_SERVER_NAME, declared: true },
    );
  }
  return out;
}

function reachOf(reg: ProjectsRegistry, p: ProjectConfig, state: InventoryState, s: InventorySettings): Reach {
  // The bot's rule (gates.ts): the state's record wins, else the default — open at home, the installer seeded elsewhere.
  const row = (tenant: string | null): WorkspaceReach => {
    const home = tenant === null || s.homeTenants.includes(tenant);
    const a = effectiveAccess(tenant ? state.getTeamAccess(tenant) : undefined, home, tenant ? state.installerOf(tenant) : undefined);
    return { tenant, home, drive: { mode: a.mode, users: [...a.users], admins: [...a.admins] } };
  };
  // No workspaces block: the home workspace alone sees every project (teamProjects); with one, the tenants listing it.
  const workspaces = reg.workspaces ? sharingTenants(reg, p.slug).map(row) : s.homeTenants.length ? s.homeTenants.map(row) : [row(null)];
  // Operators (operators.ts): the chat list counts only with OPERATOR_CONTROLS; the everyone rule can hold only where
  // a driver names nobody — Slack — and there it holds without the flag, or with it while the list is empty.
  const chat = s.operatorControls ? state.listOperators() : [];
  const everyone = s.slack && (!s.operatorControls || everyoneRule({ list: chat }));
  const accept = p.messaging?.accept ?? [];
  const after = (prefix: string) => accept.filter((a) => a.startsWith(prefix)).map((a) => a.slice(prefix.length));
  return {
    workspaces,
    operators: { named: [...s.configuredOperators], chat: chat.map((e) => ({ ...e })), everyone },
    accept: { agents: accept.filter((a) => !a.startsWith('user:') && !a.startsWith('group:')), people: after('user:'), groups: after('group:') },
    endpoint: s.endpoint,
  };
}

// What a new session starts with (tasks.ts sessionModel): the chat-set value — read only with OPERATOR_CONTROLS —,
// else the installation's CLAUDE_MODEL, else the CLI's own, named when a session reported it (`cliModel`). The
// effort has no installation setting: its default follows the model in force (operators.ts operatorProject).
function settingsOf(p: ProjectConfig, state: InventoryState, s: InventorySettings): ProjectInventory['settings'] {
  const ps = state.getProjectSettings(p.slug);
  // Only a value the project's agent accepts is in force (operators.ts settingFor).
  const chatModel = s.operatorControls ? settingFor(p.agent, 'model', ps.model) : undefined;
  const chatEffort = s.operatorControls ? settingFor(p.agent, 'effort', ps.effort) : undefined;
  if (p.agent === 'codex') {
    // A Codex project: the installation's CODEX_MODEL / CODEX_EFFORT, else the built-in defaults — always named.
    const inForce = (chat: typeof chatModel, env: string | undefined, dflt: string): InForce =>
      chat ? { value: chat.value, source: 'chat', by: chat.by, at: chat.at } : env ? { value: env, source: 'installation' } : { value: dflt, source: 'default' };
    return { model: inForce(chatModel, s.codexModel, CODEX_DEFAULT_MODEL), effort: inForce(chatEffort, s.codexEffort, CODEX_DEFAULT_EFFORT) };
  }
  const model: InForce = chatModel
    ? { value: chatModel.value, source: 'chat', by: chatModel.by, at: chatModel.at }
    : s.claudeModel
      ? { value: s.claudeModel, source: 'installation' }
      : { ...(ps.cliModel ? { value: ps.cliModel } : {}), source: 'default' };
  const de = defaultEffortFor(model.value);
  const effort: InForce = chatEffort ? { value: chatEffort.value, source: 'chat', by: chatEffort.by, at: chatEffort.at } : { ...(de ? { value: de } : {}), source: 'default' };
  return { model, effort };
}

/** `kept`: the kept answers when the document has a tool part, undefined when it has none. */
function projectInventory(reg: ProjectsRegistry, p: ProjectConfig, state: InventoryState, has: Has, s: InventorySettings, now: number, kept: readonly KeptAnswer[] | undefined): ProjectInventory {
  const box = resolveSandboxOptions(p.sandbox);
  const cli = p.cliVersion ? { version: p.cliVersion, source: 'project' as const } : s.cliVersion ? { version: s.cliVersion, source: 'installation' as const } : undefined;
  return {
    slug: p.slug,
    repos: [...p.repos],
    gitFlow: p.gitFlow ?? 'pr',
    ...(p.githubReadOrg ? { githubReadOrg: p.githubReadOrg } : {}),
    ...(p.githubAuth ? { githubAuth: p.githubAuth } : {}),
    sandbox: { privileged: box.privileged, dind: box.dind, mounts: box.mounts, ...(box.image ? { image: box.image } : {}) },
    ...(cli ? { cli } : {}),
    mcp: (p.mcp ?? []).map((m) => mcpEntry(p.slug, m, has)),
    ...(kept ? { ...(projectOrganisation(p, s.own) ? { organisation: projectOrganisation(p, s.own) } : {}), tools: pluggedOf(p, kept) } : {}),
    served: servedOf(p, s),
    reach: reachOf(reg, p, state, s),
    settings: settingsOf(p, state, s),
    grants: activeGrants(state.listGrants(), p.slug, now).map((g) => ({ capability: g.capability, at: g.at, until: g.until, by: g.by })),
    routines: state.listRoutines({ slug: p.slug }).map((r) => ({ id: r.id, kind: r.kind ?? 'report', schedule: r.spec, tz: r.tz, on: r.enabled })),
  };
}

export function totalsOf(projects: ProjectInventory[]): InventoryTotals {
  const entries = projects.flatMap((p) => p.mcp);
  return {
    projects: projects.length,
    mcpEntries: entries.length,
    unsetReferences: entries.reduce((n, e) => n + unsetCount(e), 0),
    activeGrants: projects.reduce((n, p) => n + p.grants.length, 0),
  };
}

/**
 * The fingerprint of a project registry as the bot loads it (D5): SHA-256 over the registry file and every
 * `projects.d/*.md` beside it — a prompt file of a slug the registry does not list too — each as
 * `<relative path>\0<bytes>`, in path order. Relative paths, so the same files in another directory (the ops
 * checkout's `infra/<slug>/`) give the same value. A file that is not there adds nothing: what is wrong with a
 * registry is the load's to say. A file is what the loader reads as one (projects.ts: existsSync, readFileSync):
 * a link is followed — a symlinked prompt counts, with its target's bytes — and a `projects.d` that is not a
 * directory holds no prompt.
 */
export function configFingerprint(registryPath: string): string {
  const dir = dirname(registryPath);
  const prompts = join(dir, 'projects.d');
  const stat = (p: string) => statSync(p, { throwIfNoEntry: false }); // undefined for a missing path or a dangling link
  const files = [
    basename(registryPath),
    ...(stat(prompts)?.isDirectory() ? readdirSync(prompts).filter((n) => n.endsWith('.md') && stat(join(prompts, n))?.isFile()).map((n) => `projects.d/${n}`) : []),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); // code-unit order: the same on every machine, whatever its locale
  const hash = createHash('sha256');
  for (const rel of files) {
    const path = join(dir, rel);
    if (!existsSync(path)) continue;
    hash.update(`${rel}\0`);
    hash.update(readFileSync(path));
  }
  return hash.digest('hex');
}

/** The config part (D6): the files on disk against the recorded load — never `in-force` without a record. */
export function configPart(diskFingerprint: string, loaded: ConfigLoaded | undefined): ConfigPart {
  const status = !loaded ? 'unknown' : loaded.fingerprint === diskFingerprint ? 'in-force' : 'pending';
  return { status, diskFingerprint, ...(loaded ? { loaded: { ...loaded } } : {}) };
}

/**
 * The inventory document of an installation, at `now`. `diskFingerprint`: configFingerprint of the registry the
 * document is built from, which the command reads; without it (a registry that is not on disk) the document has no
 * config part. `tools`: what the tool part reads besides the registry (a tool's secrets, the kept answers); the
 * document has that part only where the registry has a `tools` list or a project a `tools` field.
 */
export function inventory(
  reg: ProjectsRegistry,
  state: InventoryState,
  has: Has,
  settings: InventorySettings,
  now: Date = new Date(),
  diskFingerprint?: string,
  tools: ToolInputs = {},
): InventoryDocument {
  const withTools = reg.tools !== undefined || reg.projects.some((p) => p.tools !== undefined);
  const kept = withTools ? (tools.kept ?? []) : undefined;
  const hasSecret = tools.hasSecret ?? (() => false);
  const projects = reg.projects.map((p) => projectInventory(reg, p, state, has, settings, now.getTime(), kept));
  return {
    schema: INVENTORY_SCHEMA,
    ...(settings.installation ? { installation: settings.installation } : {}),
    at: now.toISOString(),
    ...(diskFingerprint !== undefined ? { config: configPart(diskFingerprint, state.getConfigLoaded()) } : {}),
    totals: totalsOf(projects),
    ...(kept
      ? {
          tools: (reg.tools ?? []).map((t) => nodeToolEntry(t, has, hasSecret)),
          kept: kept.map((k) => ({ holder: k.holder, organisation: k.organisation, at: k.at, tools: k.tools.map((t) => ({ name: t.name, risky: t.risky === true })) })),
        }
      : {}),
    projects,
  };
}

/**
 * The document of one project, its totals over that project alone; undefined when the document has no such slug.
 * With the tool part, its kept answers are those the project's plugged tools read — of a holder it plugs from, in its
 * organisation: a view of a Harbor project names no Bluefin holder, nor what that holder opens.
 */
export function onlyProject(doc: InventoryDocument, slug: string): InventoryDocument | undefined {
  const projects = doc.projects.filter((p) => p.slug === slug);
  const p = projects[0];
  if (!p) return undefined;
  const kept = doc.kept && p.tools ? doc.kept.filter((k) => k.organisation === p.organisation && p.tools!.some((t) => t.holder === k.holder)) : undefined;
  return { ...doc, totals: totalsOf(projects), ...(kept ? { kept } : {}), projects }; // overrides `doc.kept` in its place
}

// ── the text table ──────────────────────────────────────────────────────────────────────────────────────────

/** The table's last line: what the inventory does not show (design, Risks). */
export const NOT_COVERED =
  'Not covered: what an agent installed or signed in to inside its sandbox, and which tools a remote entry or a gateway route offers — this is what each agent is configured with, not what it has done.';

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** `2026-12-10T09:00:00.000Z` → `2026-12-10 09:00 UTC`. */
const minute = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
const LABEL = 10;

/** `tool`: the node's tool whose headers these are — an unset secret names the command that sets it there. */
function refsText(k: KeyRefs, tool?: string): string {
  if (k.literal) return 'literal value (not shown)';
  return k.refs
    .map((r) => (r.secret ? `secret ${r.name} (${r.set ? 'set' : `UNSET — calls fail until aven secret set ${tool} ${r.name} is run on this machine`})` : `${r.name} (${r.set ? 'set' : 'UNSET'})`))
    .join(', ');
}

const pairNames = (n: { id: string; secret: string }) => `${n.id} + ${n.secret}`;

function tokenLine(t: TokenRequest): string {
  const asks = (['scope', 'audience', 'resource'] as const).filter((k) => t[k]).map((k) => ` · ${k} ${t[k]}`).join('');
  return `  token from ${t.url}${asks}`;
}

function mcpLines(slug: string, e: McpEntry): string[] {
  const head =
    e.kind === 'command' ? `${e.name} — local command${e.command ? ` ${e.command}` : ''}` : `${e.name} — ${e.kind === 'gateway' ? 'gateway route' : 'remote'} ${e.url}`;
  const lines = [head];
  for (const h of e.headers ?? []) lines.push(`  header ${h.key}: ${refsText(h)}`);
  for (const v of e.env ?? []) lines.push(`  env ${v.key}: ${refsText(v)}`);
  if (e.token) {
    const t = e.token;
    lines.push(tokenLine(t));
    const own = oauthEnvNames(slug);
    const inst = INSTALLATION_OAUTH_ENV;
    lines.push(
      t.client.set
        ? `  client pair ${pairNames(t.client.pair === 'project' ? own : inst)} (set, the ${t.client.pair === 'project' ? "project's" : "installation's"})`
        : t.client.half
          ? `  client pair UNSET — only one half of ${pairNames(own)} is set, and a half pair never falls back to ${pairNames(inst)}`
          : `  client pair UNSET — neither ${pairNames(own)} nor ${pairNames(inst)}`,
    );
  }
  return lines;
}

function nodeToolLines(t: NodeToolEntry): string[] {
  const lines = [`${t.name} — ${t.kind === 'gateway' ? 'gateway route' : 'remote'} ${t.url}${t.risky ? ' · risky: every call waits for an approval' : ''}`];
  for (const h of t.headers ?? []) lines.push(`  header ${h.key}: ${refsText(h, t.name)}`);
  if (t.token) {
    const inst = pairNames(INSTALLATION_OAUTH_ENV);
    lines.push(tokenLine(t.token), t.token.client.set ? `  client pair ${inst} (set, the installation's)` : `  client pair UNSET — ${inst}, the installation's, which a node's tool is minted with`);
  }
  return lines;
}

function keptLine(k: KeptEntry): string {
  const opens = k.tools.length ? `opens ${k.tools.map((t) => `${t.name}${t.risky ? ' (risky)' : ''}`).join(', ')}` : 'opens nothing';
  return `${k.holder} in ${k.organisation}, answer of ${minute(k.at)} — ${opens}`;
}

/** A plugged tool, and for another node's what its holder's kept answer says — and what to do when it is not open. */
function pluggedLine(t: PluggedEntry): string {
  if (t.holder === undefined) return t.name.startsWith(MEMORY_PREFIX) ? `${t.name} — this node's: the memory of ${t.name.slice(MEMORY_PREFIX.length)}` : `${t.name} — this node's`;
  const held = `${t.name} — held by ${t.holder}`;
  if (!t.kept) return `${held}; no answer from ${t.holder} is kept: whether it opens the tool is unknown, and the agent sees none of its functions until ${t.holder} answers (at the bot's start or /aven reload)`;
  const answer = `${t.holder}'s answer of ${minute(t.kept.at)}`;
  return t.kept.lists
    ? `${held}, open to this node (${answer})`
    : `${held}, NOT OPEN to this node: ${answer} does not list it, so ${t.holder} refuses its calls — ask ${t.holder}'s owner to open it again, or take it out of the project's tools`;
}

function servedLine(s: ServedServer): string {
  if (s.declared) return `${s.server} — the project's own entry`;
  if (s.server === HOST_SERVER_NAME) {
    return `${s.server} — ${['brain_history', ...(s.proposes ? ['propose_change'] : []), ...(s.messaging ? [`messaging, ${s.messaging === 'send' ? 'may send' : 'receive-only'}`] : [])].join('; ')}`;
  }
  return `${s.server} — ${(s.kinds ?? []).join(', ')}; ${s.daemon ? 'the data is with a daemon' : "the bot's replica"}`;
}

function workspaceLine(w: WorkspaceReach): string {
  const name = w.tenant === null ? 'home (its id is not in the settings)' : `${w.tenant}${w.home ? ' (home)' : ''}`;
  const admins = w.drive.admins.length ? `; admins: ${w.drive.admins.join(', ')}` : '';
  const drive = w.drive.mode === 'open' ? 'open' : `allow-list: ${w.drive.users.length ? w.drive.users.join(', ') : 'nobody yet'}`;
  return `workspace ${name} — ${drive}${admins}`;
}

function operatorsLine(o: Reach['operators']): string {
  if (o.everyone) return 'operators — everyone in the home workspace (nobody named)';
  const named = [...o.named.map((n) => `${n} (config)`), ...o.chat.map((e) => `${e.user} (added in chat by ${e.by} on ${e.at.slice(0, 10)})`)];
  return `operators — ${named.length ? named.join(', ') : 'nobody named'}`;
}

function acceptLine(a: Reach['accept']): string {
  const parts = [a.agents.length ? `agents ${a.agents.join(', ')}` : '', a.people.length ? `people ${a.people.join(', ')}` : '', a.groups.length ? `groups ${a.groups.join(', ')}` : ''].filter(Boolean);
  return `accepts — ${parts.length ? parts.join('; ') : 'no agent and no person'}`;
}

function inForceText(v: InForce): string {
  const value = v.value ? `${v.value}, ` : '';
  if (v.source === 'chat') return `${value}set in chat by ${v.by} on ${(v.at ?? '').slice(0, 10)}`;
  if (v.source === 'installation') return `${value}the installation's setting`;
  return `${value}the CLI's default`;
}

/** The line before NOT_COVERED: the config part's state, and when the recorded load happened. */
export function configLine(c: ConfigPart): string {
  if (!c.loaded) return 'Config: unknown — state.json holds no recorded load (the bot records one at each start and reload since the release with `orch inventory`)';
  const when = `${c.loaded.by ? `a reload by ${c.loaded.by}` : 'its start'}, ${minute(c.loaded.at)}`;
  return c.status === 'in-force'
    ? `Config: in force — the files on disk are those the bot loaded at ${when}`
    : `Config: RELOAD PENDING — the registry or a prompt file changed after the bot loaded it at ${when}; /aven reload applies it to new conversations`;
}

/**
 * The text table over a document: a header with the totals, the node's tools and kept answers when the document has
 * a tool part, a block per project, the config's state, and the NOT_COVERED line.
 */
export function inventoryText(doc: InventoryDocument): string {
  const t = doc.totals;
  const out = [
    `Inventory of ${doc.installation ?? 'this installation'} at ${minute(doc.at)} — ${plural(t.projects, 'project')}, ${plural(t.mcpEntries, 'MCP entry', 'MCP entries')}, ${plural(t.unsetReferences, 'unset reference')}, ${plural(t.activeGrants, 'active grant')}`,
  ];
  const row = (label: string, lines: string[]) => lines.forEach((l, i) => out.push(`  ${(i ? '' : label).padEnd(LABEL)}${l}`));
  if (doc.tools && doc.kept) {
    out.push('', 'this node');
    row('tools', doc.tools.length ? doc.tools.flatMap(nodeToolLines) : ['none']);
    // "for the projects shown": true of one project's view too, where answers of other organisations are left out.
    row('kept', doc.kept.length ? doc.kept.map(keptLine) : ["none — no other node's answer is kept for the projects shown"]);
  }
  for (const p of doc.projects) {
    out.push('', p.slug);
    row('repos', [`${p.repos.join(', ')} · git flow ${p.gitFlow}`, ...(p.githubReadOrg ? [`reads every repository of ${p.githubReadOrg} on GitHub`] : []), ...(p.githubAuth ? [githubAuthText(p.githubAuth)] : [])]);
    const box = [p.sandbox.dind ? 'docker-in-docker' : p.sandbox.privileged ? 'privileged' : 'plain container', p.sandbox.image ? `image ${p.sandbox.image}` : "the installation's image"];
    row('sandbox', [box.join(' · '), ...p.sandbox.mounts.map((m) => `mount ${m.source} → ${m.target} (${m.mode})`)]);
    if (p.cli) row('cli', [`${p.cli.version} (the ${p.cli.source === 'project' ? "project's" : "installation's"} pin)`]);
    row('mcp', p.mcp.length ? p.mcp.flatMap((e) => mcpLines(p.slug, e)) : ['none']);
    if (p.tools) row('tools', p.tools.length ? p.tools.map(pluggedLine) : ['none']);
    row('served', p.served.map(servedLine));
    row('reach', [...p.reach.workspaces.map(workspaceLine), operatorsLine(p.reach.operators), acceptLine(p.reach.accept), `people's MCP endpoint — ${p.reach.endpoint ? 'on' : 'off'}`]);
    row('model', [inForceText(p.settings.model)]);
    row('effort', [inForceText(p.settings.effort)]);
    row('grants', p.grants.length ? p.grants.map((g) => `${g.capability} until ${minute(g.until)}, granted by ${g.by}`) : ['none']);
    row('routines', p.routines.length ? p.routines.map((r) => `${r.id} ${r.kind} "${r.schedule}" (${r.tz}) — ${r.on ? 'on' : 'off'}`) : ['none']);
  }
  out.push('', ...(doc.config ? [configLine(doc.config)] : []), NOT_COVERED);
  return out.join('\n');
}
