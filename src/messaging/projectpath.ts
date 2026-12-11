// A project's path of the people's endpoint (OpenSpec shared-tools D14–D18, agent-mcp-endpoint): a person's own
// client — their coding agent in a terminal — reaches the tools a project plugs in at `/mcp/<slug>`, with the
// endpoint's listener, bearer and identity headers. endpoint.ts takes the path only while some project of the
// registry has a `tools` field, and only where the composition hands it these deps (RULES=1); otherwise every such
// path is the 404 it was, before the bearer is read.
//
// In order, at every request (the endpoint is stateless: every request is admitted afresh):
//   1. the bearer and the method (mcphttp.ts `gate`), before anything that depends on the slug, so a request
//      without it learns nothing of which projects exist; then the body as JSON-RPC;
//   2. no usable person in `x-mcp-user`: the handshake is answered, the list is empty, a call reads that the gateway
//      sent no identity — whatever the slug;
//   3. the admission: an `open` on `project:<slug>` by `mcp:<e-mail>`, with the header's groups (`mcp:group:<g>`),
//      the acceptance session-authority gives a task. A project that does not exist, has no `tools` field or does
//      not accept the person is the 404 of a path the endpoint does not serve: the three look alike, in the answer
//      and behind it — each is checked and leaves its refused `open`, so neither the time to the 404 nor the record
//      tells a project that refused from one that is not there. The handshake's admission is the session's `open`
//      ask and leaves its line; a later request's leaves one only when refused;
//   4. the server of the project (D16): for each tool of its `tools` field that is not risky, the functions the
//      plane's tool server serves the project's sessions (toolserve.ts — the node's own tool's server's last list,
//      another node's kept answer), each as `<tool>_<function>`. A call's name is looked up among the names built
//      for the list, never split at `_`; a name two tools produce, or one no MCP client takes, is served for neither;
//   5. a call (D17): decided as any session's call — session-authority's seam with the session below, then the
//      tool server's call — exactly as turn.ts `checkCall` decides a session's: `sessionCall` for the node's own
//      tool, `sessionAsk` for another node's, whose holder decides it. A risky tool's function is refused `not
//      approved` at once: an approval is shown only in a conversation the node runs, and this session has none.
//
// THE SESSION (D15) is `mcp:<e-mail>:<slug>`, the e-mail lower-cased: one person's terminals on one project are one
// session, owned by `mcp:<e-mail>` (authority.ts reads the owner from the id), who speaks every request. Nothing of
// it is kept but the record: no ChatRecord, queue line, usage record, sandbox or turn. Its owner is never one of the
// node's operators, whatever e-mail the headers name: the rules' `Facts.operator` answers no `mcp:` person.
//
// THE OWNER IN AN ORGANISATION (D18). The headers are the bearer holder's word, checked by no provider, so the
// owner counts as a member of the project's organisation only on the machine's own endpoint: where it listens on
// loopback and exactly one person signed the node in at its command line, with a proof that names the endpoint's
// e-mail — the answer the machine's own chat gets (organisation-membership D13). A sign-in made from a chat never
// counts for it. Where it counts, the ask that goes to another node names that e-mail, so the link carries that
// sign-in's proof (`proofFor`); otherwise it names the owner as a person of this node, `mcp:<e-mail>`, whom no proof
// names. Where signing in could help — loopback, and no command-line sign-in in force (`commandLineHelps`) — the
// holder's refusal says so: in remotecall.ts' words (`notSignedIn`), the one text of that hint, which the carrier of
// the call adds where the composition hands it this predicate as its `commandLine`; the endpoint adds none of its own.
import { randomUUID } from 'node:crypto';
import type { Authority, PeopleGroups, SessionCall } from '../authority.js';
import { TOOL_CALL_MS } from '../hostrouter.js';
import { NOT_REACHABLE, relayServer, type JsonRpc } from '../hosttools.js';
import { gate, parseRpc, rpcReply, type Headers, type HttpReply } from '../mcphttp.js';
import { toolError, type McpTool, type ToolResult } from '../mcpprobe.js';
import type { ProjectConfig, ProjectsRegistry } from '../projects.js';
import type { Ask, SignIn, Thing } from '../rules.js';
import { entryOf, type ToolServer } from '../toolserve.js';
import { refusalText } from '../turn.js';
import { parseEmail, parseGroup, type Person } from './protocol.js';

/** `/mcp/<slug>`: the slug as the sources daemon's paths take it (sources/daemon.ts). */
const PROJECT_PATH = /^\/mcp\/([a-z0-9][a-z0-9-]{0,62})$/;
/** What an MCP client takes as a tool's name (the MCP specification's form). */
const FUNCTION_NAME = /^[A-Za-z0-9_-]{1,64}$/;
export const PROJECT_SERVER_NAME = 'coach-aven-project';
export const NO_IDENTITY = 'no identity: the gateway sent no identity for this call (no usable e-mail address): nothing was done';

/** The slug of a project's path; none for any other path. */
export const projectSlugOf = (path: string): string | undefined => PROJECT_PATH.exec(path)?.[1];

/** The session of one person's own client on one project (D15). */
export const clientSession = (email: string, slug: string): string => `mcp:${email}:${slug}`;

/** A path the endpoint does not serve. */
const notServed = (): HttpReply => ({ status: 404, body: '', headers: {} });

/** A sign-in kept for an organisation, as org/node.ts `signInsOf` lists it: where it was made (`cli` or a chat identity), whom it proves, until when. */
export interface KeptSignIn {
  for: string;
  person: string;
  until: number;
}

export interface ProjectPathDeps {
  /** The registry in force, read at each request: a reload counts at the next one. */
  registry: () => Pick<ProjectsRegistry, 'projects'>;
  /** The node's authority: every admission and call is its check, and its record's line. */
  authority: Pick<Authority, 'facts' | 'check' | 'record' | 'sessionCall' | 'sessionAsk'>;
  /** The projects' plugged tools: the plane's one tool server, the same that serves the sessions' routes. */
  tools: Pick<ToolServer, 'functions' | 'risky' | 'call'>;
  /** The sign-ins kept for an organisation on this node (org/node.ts `signInsOf`). */
  signIns: (org: string) => readonly KeptSignIn[];
  /** The clock the sign-ins' ends are read against. */
  clock?: () => number;
}

/** Whether the endpoint takes the project's paths at all: while some project of the registry has a `tools` field (D14). */
export const servesProjects = (d: Pick<ProjectPathDeps, 'registry'>): boolean => d.registry().projects.some((p) => p.tools !== undefined);

// ── the person's groups, as the endpoint names them ─────────────────────────────────────────────────────────────

let deciding: { person: string; groups: ReadonlySet<string> } | undefined;
/**
 * The people's endpoint's word about a person's groups (authority.ts `PeopleGroups`, for `mcp:group:<g>`): the groups
 * the request being decided names, for its person, and only while the authority decides it. The endpoint keeps
 * nothing between requests, and every check of the authority runs synchronously, so no other ask is decided while
 * one request's groups are set. Outside such a check: none.
 */
export const endpointGroups: PeopleGroups = { groups: (p) => (deciding?.person === p ? deciding.groups : new Set()) };
function during<T>(person: string, groups: ReadonlySet<string>, f: () => T): T {
  const before = deciding;
  deciding = { person, groups };
  try {
    return f();
  } finally {
    deciding = before;
  }
}

// ── D18: which sign-in counts for the owner ─────────────────────────────────────────────────────────────────────

/** The one person who signed the node in at its command line, in force; none when nobody or several did. */
function cliSigner(kept: readonly KeptSignIn[], now: number): string | undefined {
  const people = new Set(kept.filter((s) => s.for === 'cli' && s.until > now).map((s) => s.person.toLowerCase()));
  return people.size === 1 ? [...people][0] : undefined;
}

/** The e-mail the endpoint's person counts as in an organisation (D18), or none: theirs, only on loopback and as its one command-line signer. */
export const countsAs = (email: string, loopback: boolean, kept: readonly KeptSignIn[], now: number): string | undefined =>
  loopback && cliSigner(kept, now) === email.toLowerCase() ? email.toLowerCase() : undefined;

/**
 * D18 for the node's own rules: the sign-ins the node verified for itself in an organisation, with the one
 * command-line signer's also as `mcp:<e-mail>` where the endpoint listens on loopback — what the plane's
 * `Organisations.validSignIns(node, org, node)` answers, so that a rule of this node naming the organisation counts
 * for the machine's own endpoint person as for its command line. A chat's sign-in never gives one.
 */
export function withEndpointPerson(own: readonly SignIn[], kept: readonly KeptSignIn[], loopback: boolean, now: number): SignIn[] {
  const signer = loopback ? cliSigner(kept, now) : undefined;
  return signer === undefined ? [...own] : [...own, ...own.filter((s) => s.person === signer).map((s) => ({ person: `mcp:${signer}`, groups: s.groups }))];
}

/**
 * Where `aven login <org>` at the node's command line could help the endpoint's person (D10, D18): the endpoint listens
 * on loopback, and no command-line sign-in is in force in the organisation (one in force is somebody's, and a second
 * would make nobody count). remotecall.ts' `commandLine`: the composition hands it this over the organisation's kept
 * sign-ins, and the carrier then adds its `notSignedIn` hint to a holder's `not allowed`.
 */
export const commandLineHelps = (loopback: boolean, kept: readonly KeptSignIn[], now: number): boolean =>
  loopback && !kept.some((s) => s.for === 'cli' && s.until > now);

// ── D16: what a project's path lists, and what a call's name means ──────────────────────────────────────────────

/** One plugged tool as its server or the kept answer lists it, with its holder's risky mark. */
export interface PluggedFunctions {
  entry: string;
  risky: boolean;
  functions: readonly McpTool[];
}
/** What a name a client may call means: a function of one tool, or a refusal that names no tool. */
export type Served = { entry: string; fn: string; risky: boolean } | { refused: string };

const TWICE = 'not served: two of this project\'s tools would serve a function under this name, so neither does';
const MALFORMED = 'not served: this is no name an MCP client takes (letters, digits, _ and -, at most 64), so no tool serves under it';

/**
 * Pure: the list a project's path shows and the meaning of every name built for it. Each function of each tool is
 * `<tool>_<function>`; a risky tool's names are known (its calls are refused `not approved`) and never listed; a name
 * two tools produce, or one outside an MCP tool name's form, is listed for neither and means a refusal.
 */
export function functionTable(tools: readonly PluggedFunctions[]): { listed: McpTool[]; named: Map<string, Served> } {
  const named = new Map<string, Served>();
  const order: { name: string; fn: McpTool }[] = [];
  for (const t of tools) {
    for (const fn of t.functions) {
      const name = `${entryOf(t.entry).name}_${fn.name}`;
      const had = named.get(name);
      if (had === undefined) {
        named.set(name, FUNCTION_NAME.test(name) ? { entry: t.entry, fn: fn.name, risky: t.risky } : { refused: MALFORMED });
        if (!t.risky) order.push({ name, fn });
      } else if ('entry' in had && had.entry !== t.entry) named.set(name, { refused: TWICE });
    }
  }
  const listed = order.filter((o) => 'entry' in named.get(o.name)!).map((o) => ({ ...o.fn, name: o.name }));
  return { listed, named };
}

// ── a request ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Answers one JSON-RPC message of the request. */
type Server = (m: JsonRpc) => Promise<JsonRpc | undefined>;

/** One request to `/mcp/<slug>`; endpoint.ts calls it only while `servesProjects`. `person`: the identity headers, as sent. */
export async function handleProjectPath(
  method: string,
  slug: string,
  headers: Headers,
  body: string,
  person: Person,
  d: ProjectPathDeps & { token: string; loopback: boolean },
): Promise<HttpReply> {
  const refused = gate(method, headers, d.token);
  if (refused) return refused;
  const rpc = parseRpc(body);
  if ('status' in rpc) return rpc;
  const email = parseEmail(person.email);
  const handshake = rpc.batch.some((m) => !!m && typeof m === 'object' && (m as JsonRpc).method === 'initialize');
  const server = email ? admitted(slug, email, person, handshake, d) : relayServer(PROJECT_SERVER_NAME, async () => [], async () => toolError(NO_IDENTITY));
  if (!server) return notServed();
  const responses: JsonRpc[] = [];
  for (const msg of rpc.batch) {
    const r = await server(msg as JsonRpc);
    if (r) responses.push(r);
  }
  return rpcReply(responses, rpc.isBatch, headers);
}

/** The project's server for this person, or none when the path does not serve them (step 3). */
function admitted(slug: string, email: string, person: Person, handshake: boolean, d: ProjectPathDeps & { loopback: boolean }): Server | undefined {
  const project = d.registry().projects.find((p) => p.slug === slug);
  const clock = d.clock ?? Date.now;
  const node = d.authority.facts(clock()).node;
  const owner = `mcp:${email}`;
  const groups = new Set(person.groups.map((g) => parseGroup(g)).filter((g): g is string => g !== undefined));
  const session = clientSession(email, slug);
  const open: Ask = { id: randomUUID(), from: node, person: owner, act: 'open', on: { kind: 'project', name: slug }, speaker: owner };
  // Decided as the person's ask: a rule for the project's sessions (an agent's `*`) must not admit a person. Checked
  // and, refused, recorded whether or not the project is there to serve: the same work for the three 404s (step 3).
  const v = during(owner, groups, () => d.authority.check(open, 'session'));
  const served = v.ok && project?.tools !== undefined;
  if (handshake || !served) d.authority.record({ ...open, session: { id: session, project: slug } }, served ? v : { ok: false }, 'session');
  if (!served || !project) return undefined;
  let table: Promise<ReturnType<typeof functionTable>> | undefined;
  // Built once per request, when it lists or calls; a tool whose functions cannot be read offers none, as at a session's route.
  const read = (entry: string): Promise<readonly McpTool[]> => d.tools.functions(project, entry).catch(() => []);
  const tableOnce = () =>
    (table ??= Promise.all((project.tools ?? []).map(async (entry) => ({ entry, risky: d.tools.risky(project, entry), functions: await read(entry) }))).then(functionTable));
  const c: Call = { project, node, email, owner, groups, session, loopback: d.loopback, clock, d };
  return relayServer(PROJECT_SERVER_NAME, async () => (await tableOnce()).listed, async (name, args) => callFunction(name, args, (await tableOnce()).named.get(name), c));
}

interface Call {
  project: ProjectConfig;
  node: string;
  email: string;
  owner: string;
  groups: ReadonlySet<string>;
  session: string;
  loopback: boolean;
  clock: () => number;
  d: ProjectPathDeps;
}

const textOf = (r: ToolResult): string | undefined => {
  const first = r.content[0] as { text?: unknown } | undefined;
  return typeof first?.text === 'string' ? first.text : undefined;
};

/** Step 5: one call, decided as any session's (turn.ts `checkCall`), then sent by the tool server. */
async function callFunction(name: string, args: unknown, hit: Served | undefined, c: Call): Promise<ToolResult> {
  const { d, project, owner, session } = c;
  // A name the list no longer builds: a tool a reload took out, though the client may still list it (D17).
  if (!hit) return toolError(`not plugged in: no tool plugged into \`project:${project.slug}\` serves a function of this name`);
  if ('refused' in hit) return toolError(hit.refused);
  const { name: toolName, node: holder } = entryOf(hit.entry);
  const tool: Thing = { kind: 'tool', name: toolName, ...(holder !== undefined ? { node: holder } : {}) };
  const call: SessionCall = { id: randomUUID(), session, tool, speaker: owner };
  if (hit.risky) {
    // Refused at once, nobody asked and nothing sent; the line is the ask's, heard in the owner's name (as turn.ts' refusal).
    const why = `not approved: \`${hit.entry}\` waits for an approval, and this session has no conversation where somebody could give it`;
    d.authority.record({ id: call.id, from: c.node, session: { id: session, project: '' }, act: 'call', on: tool, speaker: owner }, { ok: false }, 'session', why);
    return toolError(why);
  }
  if (holder === undefined || holder === c.node) {
    const v = during(owner, c.groups, () => d.authority.sessionCall(call));
    return v.ok ? d.tools.call(project, hit.entry, hit.fn, args, TOOL_CALL_MS) : toolError(refusalText(v.why));
  }
  // Another node's tool: checked here as this node checks it, decided by its holder. Its carrier writes this node's
  // line, and adds the hint of signing in to a refusal (remotecall.ts): the endpoint only names whom the ask is for.
  const r = during(owner, c.groups, () => d.authority.sessionAsk(call));
  if (!r.ok) return toolError(refusalText(r.why));
  // Off loopback no sign-in counts (D18), and the sign-ins are not read.
  const member = r.org && c.loopback ? countsAs(c.email, true, keptOf(d, r.org), c.clock()) : undefined;
  const res = await d.tools.call(project, hit.entry, hit.fn, args, TOOL_CALL_MS, { ask: member ? { ...r.ask, person: member } : r.ask, org: r.org });
  // Nothing carried it (toolserve.ts `notReachable`): the call never left, and its line is this node's to write.
  if (res.isError === true && textOf(res)?.startsWith(`${NOT_REACHABLE}:`)) d.authority.record(r.ask, { ok: false }, 'session', NOT_REACHABLE);
  return res;
}

/** The sign-ins kept for an organisation; none for none, or when they cannot be read (then none counts). */
function keptOf(d: ProjectPathDeps, org: string): readonly KeptSignIn[] {
  if (!org) return [];
  try {
    return d.signIns(org);
  } catch {
    return [];
  }
}
