// A node's tools (OpenSpec `shared-tools`, block 5 of docs/architecture.md), the pure part: the registry's
// top-level `tools` list, a project's `tools` field, and the call of one of the node's own tools with its
// credential. A TOOL is one MCP server, named once on its node (D1); what it lists inside are its FUNCTIONS.
//
// Why a tool is defined on the node and not in a project's `mcp`: an `mcp` entry's resolved headers and its
// gateway token are files in the project's sandbox, readable by everything the agent runs. A tool's credential
// stays with the bot (D2): the bot calls the server from its own host, so the sandbox, an envelope between
// nodes and the chat carry the function's name, its arguments and its result, and nothing of the credential.
// HTTP only: a command the bot started would run outside every sandbox.
//
// The credential is resolved at each call, on this machine only: `${NAME}` from the bot's environment, as
// `buildMcpServers` (src/mcp.ts) resolves a project's headers, `${secret:NAME}` from THIS tool's own secrets
// (secrets.ts, chat-write-path D12) — a definition reaches its own values and no other — and an `oauth`
// tool's token minted with the installation's pair and kept in memory (gwtoken.ts). Unlike `buildMcpServers`,
// a reference with no value (or white space alone) is not sent as an empty string: the call fails before
// anything is sent, naming what is missing. Every header's value as sent — one written literally in the
// definition too — and every value a reference resolved are then taken out of what the server answers
// (`[redacted]`, mcpprobe.ts' `redact`), so a server that echoes its credential in an error cannot pass it on to
// the agent or to another node. The mint counts against the call's time limit, and a failed mint is told by
// its own messages or its error's class only: an exception of `fetch` can quote the whole token URL.
//
// A tool whose definition an ask wrote (`byAsk`: changes.ts' `writtenByAsk` over the file and its history) is
// connected to outside the network only (mcpprobe.ts' `outsideOnly`; shared-tools D2, chat-write-path D4): the
// ask's check saw a literal address alone, and a name may resolve to this machine or the private network. Its
// refusal is a tool error naming the host and the address. A definition an operator wrote, or edited since, may
// point anywhere, and is called as before.
//
// Plugging a tool in (`"tools": ["notes", "server/monitoring"]`) writes no rule (D4): whether a session may
// call it is the rules' (src/rules.ts), decided per call. The bot serves each plugged tool as an MCP server
// named after it (D3), so a name the session already has — an `mcp` entry, `host`, `sources`, another
// plugged tool — is refused at load.
//
// A project's memory is one more tool of the node (D19): `memory-<slug>` for each project, read in-process from
// the host's copy (brain/memorytool.ts), with no credential and never risky. It is joined to the defined tools
// wherever the node's own tools are looked up (`nodeToolsOf`), so plugging, rules, calls and the record treat it
// as any tool of the node. What sets it apart is its organisation: it belongs to its project's, not to the node
// at large, so a project of another organisation cannot plug it in (`inOrganisation`).
//
// What the node opens to a member node (D6, `opens`) is the answer to `node`'s question, read from the rules and
// needing none of its own: each tool on which, or on whose node, a `call` rule in force names the question's
// organisation or a thing of the asking node — the model's `available`, its second half. It names the tool, the
// holder's risky mark and the functions, never the rule or who may call: a call can still be refused.
import { createTokenCache, INSTALLATION_OAUTH_ENV, oauthMint, resolveOAuthCredentials, validateGatewayOAuth, type GatewayOAuth, type GatewayProjectView } from './gwtoken.js';
import { callTool, errorClass, headerValues, listTools, redact, REDACTED, toolError, type McpClientOptions, type McpTool, type Resolve, type ToolResult } from './mcpprobe.js';
import { inForce, opensTo, within, type Facts, type Rule, type Thing, type Verb } from './rules.js';
import { SOURCES_SERVER_NAME } from './sources/mcp.js';

export { redact, REDACTED };

/** A tool's name: an MCP server's name, a rule's `tool:<name>`, a directory under `secrets/`. */
export const TOOL_NAME = /^[A-Za-z0-9_-]+$/;
/** A node's name, as a rule's `<node>/` writes it (src/rules.ts). */
const NODE_NAME = /^[a-z0-9][a-z0-9-]*$/;
/** The servers the bot serves under its own names (hostrouter.ts' `host`, sources/mcp.ts' `sources`). */
export const BOT_SERVERS: readonly string[] = ['host', SOURCES_SERVER_NAME];
/** A project's memory is the tool `memory-<slug>` (D19): the registry's `tools` list may not name one so. */
export const MEMORY_PREFIX = 'memory-';

/** One of the node's tools, as the registry's `tools` list defines it. It belongs to the node, not to a project. */
export interface NodeTool {
  name: string;
  url: string;
  /** Header values may name `${NAME}` (the bot's environment) and `${secret:NAME}` (this tool's secrets). */
  headers?: Record<string, string>;
  /** A gateway route: the token request, minted with the installation's pair (GATEWAY_OAUTH_ID / _SECRET). */
  oauth?: GatewayOAuth;
  /** Every call waits for an approval (`session-authority`); the holder's word, carried in its catalogue (D11). */
  risky: boolean;
}

/**
 * One of the node's own tools as every lookup sees it (`nodeToolsOf`): one the registry's `tools` list defines, or
 * a project's memory, marked by `kind`. A defined tool belongs to the node; a memory to its project's organisation
 * (none: to the node, as a defined tool does).
 */
export type OwnTool =
  | { kind: 'defined'; name: string; risky: boolean; tool: NodeTool }
  | { kind: 'memory'; name: string; risky: false; slug: string; organisation?: string };

/** A tool a project plugs in: one of this node's (`node` absent) or another node's. */
export interface PluggedTool {
  name: string;
  node?: string;
}

/** What the plug-in checks read of a project. */
export interface ProjectToolsView {
  slug: string;
  organisation?: string;
  /** The names of its `mcp` entries. */
  mcp: readonly string[];
}

const FIELDS = ['name', 'url', 'headers', 'oauth', 'risky'];

function httpUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

const stringMap = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');

/** A URL with a user or a password in it: `fetch` refuses it with an error that quotes the whole URL. */
const userinfo = (v: string): boolean => {
  const u = new URL(v);
  return u.username !== '' || u.password !== '';
};

/**
 * The registry's top-level `tools` list (absent: none). Throws naming the tool; the loader prefixes the file.
 * Names are unique without regard to case: on a case-insensitive disk `secrets/Orders/` is `secrets/orders/`.
 */
export function parseNodeTools(raw: unknown): NodeTool[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('"tools" must be a list of tool definitions');
  const seen = new Set<string>();
  return raw.map((entry: unknown, i): NodeTool => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`tools[${i}] must be an object`);
    const o = entry as Record<string, unknown>;
    if (typeof o.name !== 'string' || !TOOL_NAME.test(o.name)) throw new Error(`tools[${i}]: "name" must be letters, digits, - and _, got ${JSON.stringify(o.name)}`);
    const label = `tool "${o.name}"`;
    // Without regard to case, as the list's names are unique: `Memory-caldora` beside the bot's `memory-caldora`
    // would be one name twice.
    if (o.name.toLowerCase().startsWith(MEMORY_PREFIX)) {
      throw new Error(`${label}: names beginning with "${MEMORY_PREFIX}" are the bot's — it serves each project's memory as "${MEMORY_PREFIX}<slug>"`);
    }
    if (o.command !== undefined) {
      throw new Error(`${label} has a "command": a command runs only in a sandbox, as a project's "mcp" entry; a tool is an MCP server the bot reaches over HTTP, at its "url"`);
    }
    for (const k of Object.keys(o)) if (!FIELDS.includes(k)) throw new Error(`${label}: "${k}" is not a known field (${FIELDS.join(', ')})`);
    if (!httpUrl(o.url)) throw new Error(`${label} needs a "url": the http(s) address of its MCP server`);
    if (userinfo(o.url)) throw new Error(`${label} url carries a user or a password: a credential goes in "headers", never in the url`);
    if (o.headers !== undefined && !stringMap(o.headers)) throw new Error(`${label} headers must map header names to strings`);
    if (o.headers !== undefined && o.oauth !== undefined) throw new Error(`${label} takes "headers" or "oauth", not both`);
    const oauth = o.oauth === undefined ? undefined : validateGatewayOAuth(o.oauth, `${label} oauth`);
    if (oauth && userinfo(oauth.tokenUrl)) {
      throw new Error(`${label} oauth.tokenUrl carries a user or a password: the client pair goes in the env (${INSTALLATION_OAUTH_ENV.id} / ${INSTALLATION_OAUTH_ENV.secret}), never in the config`);
    }
    if (o.risky !== undefined && typeof o.risky !== 'boolean') throw new Error(`${label} risky must be true or false`);
    if (seen.has(o.name.toLowerCase())) throw new Error(`${label} is defined twice`);
    seen.add(o.name.toLowerCase());
    return { name: o.name, url: o.url, ...(o.headers ? { headers: o.headers } : {}), ...(oauth ? { oauth } : {}), risky: o.risky === true };
  });
}

/**
 * The node's own tools, wherever they are looked up — the load's check of a project's `tools` field (as
 * `parsePluggedTools`' `own`), the routes, the answer to a member node, the picture: the registry's defined tools
 * (parsed), then `memory-<slug>` for each project, never risky, with its project's organisation. A slug outside a
 * tool's alphabet gets none: the name is the MCP server's the agent sees (and memjournal.ts keeps no copy for it).
 */
export function nodeToolsOf(reg: { tools?: readonly NodeTool[]; projects: readonly { slug: string; organisation?: string }[] }): OwnTool[] {
  return [
    ...(reg.tools ?? []).map((t): OwnTool => ({ kind: 'defined', name: t.name, risky: t.risky, tool: t })),
    ...reg.projects
      .filter((p) => TOOL_NAME.test(p.slug))
      .map((p): OwnTool => ({ kind: 'memory', name: MEMORY_PREFIX + p.slug, risky: false, slug: p.slug, ...(p.organisation ? { organisation: p.organisation } : {}) })),
  ];
}

/**
 * Whether one of the node's tools may be plugged in or named in an organisation's name: an ask's, or that of the
 * project whose `tools` field, session or list it is (none: the node itself, or a local project). A project's memory
 * stays in its organisation — never across two (`A project's memory stays in its organisation`); a tool with no
 * organisation (every defined one, a local project's memory) belongs to the node and is never held back by it.
 */
export const inOrganisation = (t: { name: string; organisation?: string }, org: string | undefined): boolean => !t.organisation || !org || t.organisation === org;

// ── What the node opens to a member node (D6) ──────────────────────────────────────────────────────

/** One tool as the answer to a member node's question shows it, and as the asking node keeps it (D6, D7): no rule, nobody. */
export interface OpenedTool {
  name: string;
  /** The holder's own word, from its definition (D11). */
  risky: boolean;
  /** What its server last listed (a memory's two). */
  functions: readonly McpTool[];
}

/**
 * Whether a rule in force lets `verb` on `thing`, or on what holds it, to the organisation `org` or to a thing of the
 * node `asker`: what the check could let through from that node in that organisation's name (the model's `opensTo`,
 * as `available` reads it). Who on that node may is not asked: the answer names things, not people.
 */
export const openTo = (rules: readonly Rule[], verb: Verb, thing: Thing, org: string, asker: string, f: Facts): boolean =>
  rules.some((r) => r.may === verb && within(thing, r.on, f) && inForce(r, f) && opensTo(r.who, org, asker, f));

/**
 * The tools this node opens to the member node `asker` that asks in the organisation `org` (by name, as its rules
 * call it), with their functions: `functions` is asked only for the tools opened, so a server nobody opened is never
 * listed for another node. A project's memory is answered like any tool, and never in another organisation's name.
 */
export async function opens(
  rules: readonly Rule[],
  tools: readonly OwnTool[],
  org: string,
  asker: string,
  f: Facts,
  functions: (t: OwnTool) => Promise<readonly McpTool[]>,
): Promise<OpenedTool[]> {
  const open = tools.filter((t) => inOrganisation(t, org) && openTo(rules, 'call', { kind: 'tool', name: t.name }, org, asker, f));
  return Promise.all(open.map(async (t) => ({ name: t.name, risky: t.risky, functions: await functions(t) })));
}

const plain = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/**
 * A tool as another node's answer carried it, or as `catalogue.json` kept it: its name a tool's name, its mark a
 * boolean; a function without a name is dropped, not the tool, and nothing but a function's name, description and
 * input schema is kept. Undefined for anything else: another node's word is read, never trusted for its shape.
 */
export function parseOpenedTool(x: unknown): OpenedTool | undefined {
  if (!plain(x) || typeof x.name !== 'string' || !TOOL_NAME.test(x.name) || typeof x.risky !== 'boolean' || !Array.isArray(x.functions)) return undefined;
  const functions = x.functions
    .filter((fn): fn is Record<string, unknown> & { name: string } => plain(fn) && typeof fn.name === 'string' && fn.name !== '')
    .map((fn): McpTool => ({ name: fn.name, ...(typeof fn.description === 'string' ? { description: fn.description } : {}), ...(fn.inputSchema !== undefined ? { inputSchema: fn.inputSchema } : {}) }));
  return { name: x.name, risky: x.risky, functions };
}

/**
 * A project's `tools` field (absent: none): `<name>` for one of `own`, `<node>/<name>` for another node's.
 * Throws naming the project and the entry. Whether the other node opens the tool is not checked here: a holder
 * that is away must not break a load (D7), and every call is decided by the holder anyway. `own` is the registry's
 * defined tools, or `nodeToolsOf`, which adds the projects' memories: one carries its organisation, and a project of
 * another organisation is refused it.
 */
export function parsePluggedTools(raw: unknown, project: ProjectToolsView, own: readonly { name: string; organisation?: string }[]): PluggedTool[] {
  if (raw === undefined) return [];
  const label = `project "${project.slug}" tools`;
  if (!Array.isArray(raw) || raw.some((t) => typeof t !== 'string')) {
    throw new Error(`${label} must be a list of tool names: "<name>" for one of this node's tools, "<node>/<name>" for another node's`);
  }
  const served = new Map<string, string>(); // the server name → the entry that takes it
  return (raw as string[]).map((entry): PluggedTool => {
    const m = /^(?:([^/]+)\/)?([^/]+)$/.exec(entry);
    const node = m?.[1];
    const name = m?.[2] ?? '';
    if (!m || !TOOL_NAME.test(name) || (node !== undefined && !NODE_NAME.test(node))) throw new Error(`${label}: "${entry}" is not "<name>" or "<node>/<name>"`);
    const mine = node === undefined ? own.find((t) => t.name === name) : undefined;
    if (node === undefined && !mine) throw new Error(`${label}: "${name}" is not one of this node's tools (the registry's "tools" list, or "${MEMORY_PREFIX}<slug>" of one of its projects)`);
    if (mine && !inOrganisation(mine, project.organisation)) {
      throw new Error(
        `${label}: "${name}" is the memory of a project of the organisation "${mine.organisation}", and a project's memory stays in its organisation: ` +
          `only a project of "${mine.organisation}", or of none, plugs it in`,
      );
    }
    if (node !== undefined && !project.organisation) {
      throw new Error(`${label}: "${entry}" is another node's tool, and only a project of an organisation reaches another node's tool (its "organisation" field)`);
    }
    if (BOT_SERVERS.includes(name)) throw new Error(`${label}: "${entry}" would be served as "${name}", a server the bot serves itself (${BOT_SERVERS.join(', ')})`);
    if (project.mcp.includes(name)) throw new Error(`${label}: "${entry}" would be served as "${name}", the name of one of its "mcp" entries`);
    const earlier = served.get(name);
    if (earlier === entry) throw new Error(`${label}: "${entry}" is plugged in twice`);
    if (earlier !== undefined) throw new Error(`${label}: "${earlier}" and "${entry}" would both be served as "${name}"`);
    served.set(name, entry);
    return node === undefined ? { name } : { name, node };
  });
}

// ── The credential, on the bot's machine only ──────────────────────────────────────────────────────

export interface NodeToolTokens {
  get(tool: string, oauth: GatewayOAuth): Promise<string>;
}

/**
 * The `oauth` tools' tokens, in memory: one single-flight cache per tool and token request (a reload that
 * changes the request gets a new token), minted with the installation's pair. Never written anywhere.
 */
export function createNodeToolTokens(env: Record<string, string | undefined> = process.env, fetchFn: typeof fetch = fetch, now: () => number = Date.now): NodeToolTokens {
  const caches = new Map<string, ReturnType<typeof createTokenCache>>();
  return {
    get(tool, o) {
      const key = JSON.stringify([tool, o.tokenUrl, o.scope ?? null, o.audience ?? null, o.resource ?? null, o.clientAuth ?? 'basic']);
      let cache = caches.get(key);
      if (!cache) {
        const { id, secret } = INSTALLATION_OAUTH_ENV;
        const clientId = env[id];
        const clientSecret = env[secret];
        if (!clientId || !clientSecret) return Promise.reject(new Error(`tool "${tool}" is a gateway route, and the installation pair ${id} and ${secret} is not set in the env`));
        cache = createTokenCache(oauthMint({ ...o, slug: `tool ${tool}`, clientId, clientSecret }, fetchFn, now), now);
        caches.set(key, cache);
      }
      return cache.get();
    },
  };
}

/**
 * The node's `oauth` tools whose token request a project's gateway entry on the installation pair also makes —
 * for the loader to refuse. One client asking the same thing gets interchangeable tokens, and the project's copy
 * is a file in its sandbox (project.ts seedGatewayAuth): the tool's credential would be in a sandbox after all.
 * Compared as gwtoken.ts' `sharedTokenRequests` compares two projects: token URL, scope, audience, resource.
 * Nothing without the installation pair: a node tool then mints no token at all.
 */
export function toolTokensInSandboxes(tools: readonly NodeTool[], projects: readonly GatewayProjectView[], env: Record<string, string | undefined>): { tool: string; slug: string; mcp: string }[] {
  if (!env[INSTALLATION_OAUTH_ENV.id] || !env[INSTALLATION_OAUTH_ENV.secret]) return [];
  const request = (o: GatewayOAuth): string => JSON.stringify([o.tokenUrl, o.scope ?? null, o.audience ?? null, o.resource ?? null]);
  const out: { tool: string; slug: string; mcp: string }[] = [];
  for (const p of projects) {
    const cred = resolveOAuthCredentials(env, p.slug);
    if ('error' in cred || cred.source !== 'installation') continue;
    for (const s of p.mcp ?? []) {
      if (s.auth !== 'gateway-m2m' || !s.oauth) continue;
      for (const t of tools) if (t.oauth && request(t.oauth) === request(s.oauth)) out.push({ tool: t.name, slug: p.slug, mcp: s.name });
    }
  }
  return out;
}

export interface NodeToolDeps {
  env: Record<string, string | undefined>;
  /** secrets.ts' `secretValue`: read at each call. */
  secretValue: (tool: string, name: string) => string | undefined;
  tokens: NodeToolTokens;
  fetchFn?: typeof fetch;
  now?: () => number;
  /** Whether the tool's definition is the one an ask wrote (changes.ts' `writtenByAsk`): connected to outside the network only. Absent: none is. */
  byAsk?: (tool: string) => boolean;
  /** The resolver that check asks: the system's when absent (a test's own). */
  resolve?: Resolve;
}

/** What a header's value may name: `${NAME}` (the bot's environment) or `${secret:NAME}` (the tool's own). Anything else is sent as written. */
const REF = /\$\{(secret:)?([A-Z0-9_]+)\}/g;

/** Raced against a mint: the call's time limit ran out first. */
const MINT_LATE = Symbol('mint late');

/**
 * Why a mint failed, safe to pass on: the mint's own messages (gwtoken.ts' `oauthMint`, `createNodeToolTokens`)
 * name env names, a status, a §5.2 code and an origin, never a credential; anything else gives its class only.
 */
function mintFailure(e: unknown, timeoutMs: number): string {
  if (e === MINT_LATE) return `its token was not minted within ${Math.ceil(timeoutMs / 1000)} s`;
  const m = e instanceof Error ? e.message : '';
  return /^(OAuth token |tool "[^"]+" is a gateway route)/.test(m) ? m : `its token could not be minted (${errorClass(e)})`;
}

/**
 * The headers to send and what `redact` takes out of the answer — every header's value as sent and every value a
 * reference resolved — or why the call cannot be made. An `oauth` tool's mint gets `timeoutMs` at most.
 */
export async function toolCredentials(tool: NodeTool, d: NodeToolDeps, timeoutMs: number): Promise<{ headers: Record<string, string>; values: string[] } | { error: string }> {
  const headers: Record<string, string> = {};
  const values: string[] = [];
  const unset: string[] = [];
  try {
    for (const [k, v] of Object.entries(tool.headers ?? {})) {
      headers[k] = v.replace(REF, (ref: string, secret: string | undefined, name: string) => {
        const raw = secret ? d.secretValue(tool.name, name) : d.env[name];
        // White space alone is no value. At a header's edge `fetch` sends a value trimmed: both forms go.
        const value = raw?.trim() ? raw : undefined;
        if (value === undefined) unset.push(ref);
        else values.push(value, value.trim());
        return value ?? '';
      });
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    return { error: `tool "${tool.name}" cannot be called: its secrets could not be read (${typeof code === 'string' ? code : 'error'})` };
  }
  if (unset.length) {
    const hint = unset.some((r) => r.startsWith('${secret:')) ? ` — a secret is put on it with \`aven secret set ${tool.name} <NAME>\`` : '';
    return { error: `tool "${tool.name}" cannot be called: nothing is set on this node for ${unset.join(', ')}${hint}` };
  }
  if (tool.oauth) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // The mint has its own 15 s limit (gwtoken.ts); the call's may be shorter. A mint that loses the race
      // runs on in its single-flight cache, so the next call can use its token.
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(MINT_LATE), Math.max(0, timeoutMs))));
      const token = await Promise.race([d.tokens.get(tool.name, tool.oauth), late]);
      headers.authorization = `Bearer ${token}`;
      values.push(token);
    } catch (e) {
      return { error: `tool "${tool.name}" cannot be called: ${mintFailure(e, timeoutMs)}` };
    } finally {
      clearTimeout(timer);
    }
  }
  return { headers, values: [...new Set([...values, ...headerValues(headers)])] };
}

/** The client's options for one exchange with `tool`'s server: the time left, the `fetch` injected, and for a tool an ask defined, outside the network only. */
const clientOptions = (tool: NodeTool, timeoutMs: number, d: NodeToolDeps): McpClientOptions => ({
  timeoutMs,
  ...(d.fetchFn ? { fetchFn: d.fetchFn } : {}),
  ...(d.byAsk?.(tool.name) ? { outsideOnly: d.resolve ? { resolve: d.resolve } : {} } : {}),
});

/**
 * The bot's call of one of its node's tools (D9: the holder runs the call; its own sessions call the same
 * way, without the link): the credential resolved now, `tools/call` within `timeoutMs` (the credential's
 * mint counts against it), the answer redacted. Always a result: a failure is a tool error.
 */
export async function callNodeTool(tool: NodeTool, fn: string, args: unknown, timeoutMs: number, d: NodeToolDeps): Promise<ToolResult> {
  const now = d.now ?? Date.now;
  const start = now();
  const cred = await toolCredentials(tool, d, timeoutMs);
  if ('error' in cred) return toolError(cred.error);
  const left = Math.max(1, timeoutMs - (now() - start));
  return redact(await callTool(tool.url, cred.headers, fn, args, clientOptions(tool, left, d)), cred.values);
}

/** The functions one of the node's tools lists to its credential (what a plugged tool's route shows, D3), redacted as a call's answer is. */
export async function listNodeTool(tool: NodeTool, timeoutMs: number, d: NodeToolDeps): Promise<{ ok: true; functions: McpTool[] } | { ok: false; reason: string }> {
  const now = d.now ?? Date.now;
  const start = now();
  const cred = await toolCredentials(tool, d, timeoutMs);
  if ('error' in cred) return { ok: false, reason: cred.error };
  const left = Math.max(1, timeoutMs - (now() - start));
  const listed = await listTools(tool.url, cred.headers, clientOptions(tool, left, d));
  return listed.ok ? { ok: true, functions: redact(listed.tools, cred.values) } : listed;
}
