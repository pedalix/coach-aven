// Derived rules answer as today (OpenSpec `session-authority`, task 2.2; spec scenario "Prod's shape"): over a
// prod-shaped and a home-shaped registry and state — and three shapes where the table could drift from the gates: a
// home workspace on an allow-list, two surfaces whose `workspaces` block lists the web organisation, an unresolved
// home —, with OPERATOR_CONTROLS off and on, in a live grant and after it, every ask today's gates answer gets the
// same answer from the kernel's `allowed` over `derive` as from today's own functions — `createOperate(…).isOperator`
// (isOperatorNow), `teamProjects`, `createActorGate`, the messaging service's accept tests (`accepts`,
// `acceptsPerson` with its domains), the host router's `routesFor` with the project's MCP entries, `githubExtras`.
// The last test removes each derived rule in turn and requires a difference: no derived rule is there for nothing,
// and the equivalence cannot pass by accident.
//
// Today's answer per thing, as design D9 maps the gates onto asks (the journal empty, owners not read: without
// `RULES=1` nothing reads a session's owner, so every session acts for nobody and a person's ask on it goes by the
// rules alone). While a surface's home is unresolved its people get nothing: the router answers "not configured"
// and Slack's `servedTenant` serves nobody.
// - the node, a tool, any verb on a project: the node's operators own every thing on the node but sessions (the
//   spec's first clause of "Derived rules answer as today") — also a project outside the operator's workspace, which
//   no chat lets her name. An operator is who isOperatorNow names AND the home drive gate lets through: the router
//   asks the actor gate first, so `reload` and `asks` are refused to an operator the home allow-list leaves out;
// - the operator verbs open to viewers (`VIEWER_VERBS`: `usage`, `grant`, and with OPERATOR_CONTROLS `operators`,
//   `model`, `effort`) ask isOperatorNow alone. The table has one operator level, so where the home allow-list
//   leaves an operator out these asks are the shape's `known` differences, listed ask by ask: the rules refuse what
//   today lets through (never the other way round);
// - a project, for everyone else: `see` reads along (`teamProjects` of the person's workspace), `open` drives there
//   (and the actor gate says yes); nothing else;
// - a session of the person's own workspace: `see` and `open` as its project; `write` is a reply or a button, the
//   actor gate, in the session's own conversation only; `change` is writing its rules, the node's operators'; nothing
//   else;
// - an agent's session asking another agent: `open`, when the receiving project's accept list admits it (`accepted`,
//   the domain of `*` taken from the session's conversation key). Asked of every project's chat, routine (`cron:`)
//   and shadow (`a2a:`) sessions, also those of a project without `messaging.send` (the tool is missing there, the
//   right is the accept list's); not of a project several workspaces share (its messaging block is refused at
//   load). A pinned peer's ask arrives, an unpinned one's never does;
// - a session calling a tool: `call`, when its project's routes or MCP entries carry the tool, or a live grant lends
//   the GitHub capability;
// - a person of the people's MCP endpoint: `open`, when the accept list admits them.
// Out of the fixtures, said in the change's report: a person of one workspace in a conversation of another (Slack
// Connect), and the nightly tidy's session (`cron:tidy:<slug>`, keyed at home whatever the project's workspace), whose
// domain a rule on its project cannot follow.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatDriverName } from './chat/drivers.js';
import { createActorGate } from './chat/core/gates.js';
import { createOperate } from './chat/core/operate.js';
import type { Config } from './config.js';
import { CAPABILITIES, githubExtras, type CapabilityName, type GrantRecord } from './grants.js';
import { createHostRouter } from './hostrouter.js';
import { domainOf } from './messaging/marks.js';
import { accepts, acceptsPerson, parseEmail, parseGroup, type Address } from './messaging/protocol.js';
import type { Messaging } from './messaging/service.js';
import { shadowKey } from './chat/shadow/driver.js';
import type { OperatorEntry } from './operators.js';
import type { Pollers } from './pollers.js';
import { projectOwnerTeam, sharingTenants, teamProjects, type ProjectConfig, type ProjectsRegistry } from './projects.js';
import { LONGEST_GRANT_MS, VERBS, allowed, formatRule, type Ask, type Facts, type Rule, type Thing } from './rules.js';
import { derive, nodeOperator, personOf, pluggedInto, type NodeSettings } from './ruletable.js';
import { Store } from './state.js';
import { normalizeTenant, splitTeam } from './teamkeys.js';

const T0 = Date.parse('2026-12-10T14:00:00Z');
const MIN = 60_000;
/** In the grant, and after it. */
const MOMENTS = [T0, T0 + 31 * MIN];

interface Person {
  surface: ChatDriverName;
  tenant?: string; // the raw tenant id the driver gives: the home one, or another workspace's
  user: string;
}
interface Shape {
  name: string;
  reg: ProjectsRegistry;
  state: Record<string, unknown>; // state.json's records
  node: (operatorControls: boolean) => NodeSettings;
  people: Person[];
  endpoint: { email: string; groups: string[] }[];
  peers: { installation: string; agent: string; pinned: boolean }[];
  tools: string[]; // beyond what is plugged anywhere: names no project has
  /** The kinds of ask today says yes to somewhere in the shape (default: all four). */
  yes?: string[];
  /** The asks where the rules and today differ on purpose, OPERATOR_CONTROLS off and on (see the header). */
  known?: { off: string[]; on: string[] };
}

const project = (slug: string, o: Partial<ProjectConfig> = {}): ProjectConfig => ({ slug, repos: [`Bluefin/${slug}`], ...o });
const sources = { mail: {} } as ProjectConfig['sources'];
const entry = (user: string): OperatorEntry => ({ user, by: user, at: '2026-12-01T10:00:00.000Z' });
const grant = (slug: string, capability: string): GrantRecord => ({
  slug, capability, at: new Date(T0 - 5 * MIN).toISOString(), until: new Date(T0 + 25 * MIN).toISOString(), by: 'U0OWEN', channel: `C0${slug.toUpperCase()}`,
});

// Prod's shape: one Slack app installed in several workspaces — the home one, a client on an allow-list, a client on
// its installer's default —, a workspaces block, projects with gateway routes, a sources block, agents asking each
// other (an agent entry, `*`, people and a group), a pinned peer, the operators named in chat, a live grant.
const PROD: Shape = {
  name: 'prod-shaped',
  reg: {
    projects: [
      project('caldora', { mcp: [{ name: 'monitoring', url: 'https://engine.example/gw/caldora/mcp' }], messaging: { send: true, accept: ['laptop/ops', '*', 'user:mira@bluefin.example', 'group:support'] } }),
      project('shop', { sources, mcp: [{ name: 'grafana', url: 'https://observe.example/mcp' }], messaging: { send: true, accept: ['caldora'] } }),
      project('ops', { messaging: { send: true } }),
      project('harborsite', { mcp: [{ name: 'monitoring', url: 'https://engine.example/gw/harborsite/mcp' }], messaging: { send: true, accept: ['*'] } }),
      project('clientsite', { mcp: [{ name: 'sources', url: 'https://sources.example/mcp' }] }), // two workspaces share it: no messaging
    ],
    workspaces: { T0BLUEFIN: ['caldora', 'shop', 'ops'], T0HARB: { projects: ['harborsite', 'clientsite'], channelPrefix: '' }, T0KELP: ['clientsite'] },
  },
  state: {
    operators: [entry('U0OWEN')],
    teamAccess: { T0HARB: { mode: 'allowlist', users: ['U0HEVE'], admins: ['U0HNORA'] } },
    installations: { T0HARB: { user: { id: 'U0HNORA' } }, T0KELP: { user: { id: 'U0KNORA' } } },
    grants: { 'shop:workflows': grant('shop', 'workflows') },
  },
  node: (operatorControls) => ({ installation: 'server', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls }),
  people: [
    ...['U0OWEN', 'U0MIRA', 'U0SAM'].map((user) => ({ surface: 'slack' as const, tenant: 'T0BLUEFIN', user })),
    ...['U0HNORA', 'U0HEVE', 'U0HSAM'].map((user) => ({ surface: 'slack' as const, tenant: 'T0HARB', user })),
    ...['U0KNORA', 'U0KEVE'].map((user) => ({ surface: 'slack' as const, tenant: 'T0KELP', user })),
  ],
  endpoint: [{ email: 'mira@bluefin.example', groups: [] }, { email: 'Sam@Harbor.example', groups: ['Support'] }, { email: 'eve@harbor.example', groups: ['staff'] }],
  peers: [{ installation: 'laptop', agent: 'ops', pinned: true }, { installation: 'laptop', agent: 'shop', pinned: true }, { installation: 'stray', agent: 'ops', pinned: false }],
  tools: ['github.workflows', 'github.actions', 'orders'],
};

// Home's shape: a static-token Slack workspace with the web chat beside it, no workspaces block, the web's operators
// named by WEB_OPERATORS, one operator listed in chat, a peer's agent and people accepted, `*`, a live grant.
const HOME: Shape = {
  name: 'home-shaped',
  reg: {
    projects: [
      project('ops', { sources, messaging: { send: true, accept: ['server/shop', 'user:owen@harbor.example', 'group:family'] } }),
      project('caldora', { mcp: [{ name: 'calendar', command: 'calendar-mcp' }], messaging: { send: true, accept: ['*'] } }),
      project('shop'),
    ],
  },
  state: { operators: [entry('U0MIRA')], grants: { 'ops:actions': grant('ops', 'actions') } },
  node: (operatorControls) => ({
    installation: 'laptop',
    surfaces: [{ name: 'slack', home: 'T0OWEN' }, { name: 'web', home: 'harbor.example', operators: (u) => u === 'w-owen' }],
    operatorControls,
  }),
  people: [
    { surface: 'slack', tenant: 'T0OWEN', user: 'U0OWEN' },
    { surface: 'slack', tenant: 'T0OWEN', user: 'U0MIRA' },
    { surface: 'slack', tenant: 'T0STRAY', user: 'U0EVE' }, // a workspace the installation does not serve
    { surface: 'web', tenant: 'harbor.example', user: 'w-owen' },
    { surface: 'web', tenant: 'harbor.example', user: 'w-sam' },
  ],
  endpoint: [{ email: 'owen@harbor.example', groups: [] }, { email: 'nora@harbor.example', groups: ['Family'] }, { email: 'eve@harbor.example', groups: [] }],
  peers: [{ installation: 'server', agent: 'shop', pinned: true }, { installation: 'server', agent: 'caldora', pinned: true }, { installation: 'stray', agent: 'shop', pinned: false }],
  tools: ['github.workflows', 'github.actions', 'orders'],
};

// Prod's shape with the home workspace on an allow-list (`/aven users restrict` at home): Mira alone drives there.
// Without OPERATOR_CONTROLS everyone at home is an operator by isOperatorNow, with it Owen is; the drive gate in
// front leaves only Mira the operator level, and the others keep what viewers have.
const VIEWER_OPERATOR_VERB = 'change node by an operator verb open to viewers';
const RESTRICTED: Shape = {
  ...PROD,
  name: 'prod-shaped, the home workspace on an allow-list',
  state: { ...PROD.state, teamAccess: { T0BLUEFIN: { mode: 'allowlist', users: ['U0MIRA'], admins: [] }, T0HARB: { mode: 'allowlist', users: ['U0HEVE'], admins: ['U0HNORA'] } } },
  known: {
    off: [`slack:U0OWEN ${VIEWER_OPERATOR_VERB}: today yes`, `slack:U0SAM ${VIEWER_OPERATOR_VERB}: today yes`],
    on: ['slack:U0OWEN see node by `/aven operators`: today yes', `slack:U0OWEN ${VIEWER_OPERATOR_VERB}: today yes`],
  },
};

// Two surfaces whose `workspaces` block lists the web organisation: a web conversation's key carries no tenant
// (`web:thread:…`), so shop, served on the web alone, asks from the bare installation's domain — of caldora's and
// ops's — though its own domain, the one it receives in, is the organisation's.
const TWO_SURFACES: Shape = {
  name: 'two surfaces, the workspaces block listing the web organisation',
  reg: {
    projects: [
      project('caldora', { messaging: { send: true, accept: ['*', 'server/shop'] } }),
      project('ops', { sources, messaging: { send: true, accept: ['*', 'user:owen@harbor.example'] } }),
      project('shop', { mcp: [{ name: 'grafana', url: 'https://observe.example/mcp' }], messaging: { send: true, accept: ['*'] } }),
    ],
    workspaces: { T0OWEN: ['caldora', 'ops'], 'harbor.example': ['shop'] },
  },
  state: { operators: [entry('U0MIRA')], grants: { 'shop:workflows': grant('shop', 'workflows') } },
  node: (operatorControls) => ({
    installation: 'laptop',
    surfaces: [{ name: 'slack', home: 'T0OWEN' }, { name: 'web', home: 'harbor.example', operators: (u) => u === 'w-owen' }],
    operatorControls,
  }),
  people: [
    { surface: 'slack', tenant: 'T0OWEN', user: 'U0OWEN' },
    { surface: 'slack', tenant: 'T0OWEN', user: 'U0MIRA' },
    { surface: 'web', tenant: 'harbor.example', user: 'w-owen' },
    { surface: 'web', tenant: 'harbor.example', user: 'w-sam' },
  ],
  endpoint: [{ email: 'owen@harbor.example', groups: [] }, { email: 'eve@harbor.example', groups: [] }],
  peers: [{ installation: 'server', agent: 'shop', pinned: true }, { installation: 'stray', agent: 'shop', pinned: false }],
  tools: ['github.workflows', 'orders'],
};

// An OAuth installation's first boot: the Slack home is unresolved, so the chat serves nobody, while the people's
// endpoint, pinned peers and the shadow conversations they open work as ever.
const UNRESOLVED: Shape = {
  name: 'the home workspace unresolved',
  reg: {
    projects: [
      project('caldora', { mcp: [{ name: 'monitoring', url: 'https://engine.example/gw/caldora/mcp' }], messaging: { send: true, accept: ['*', 'user:mira@bluefin.example'] } }),
      project('shop', { sources, messaging: { send: true, accept: ['caldora', 'laptop/ops'] } }),
    ],
    workspaces: { T0BLUEFIN: ['caldora'], T0HARB: ['shop'] },
  },
  state: { grants: { 'shop:workflows': grant('shop', 'workflows') } },
  node: (operatorControls) => ({ installation: 'server', surfaces: [{ name: 'slack' }], operatorControls }),
  people: [
    { surface: 'slack', tenant: 'T0BLUEFIN', user: 'U0OWEN' },
    { surface: 'slack', tenant: 'T0HARB', user: 'U0HEVE' },
  ],
  endpoint: [{ email: 'mira@bluefin.example', groups: [] }, { email: 'eve@harbor.example', groups: [] }],
  peers: [{ installation: 'laptop', agent: 'ops', pinned: true }, { installation: 'stray', agent: 'ops', pinned: false }],
  tools: ['github.workflows', 'orders'],
  yes: ['endpoint', 'peer', 'session'],
};

const SHAPES = [PROD, HOME, RESTRICTED, TWO_SURFACES, UNRESOLVED];
const knownOf = (shape: Shape, operatorControls: boolean): string[] => (operatorControls ? shape.known?.on : shape.known?.off) ?? [];

function stateWith(data: Record<string, unknown>): Store {
  const path = join(mkdtempSync(join(tmpdir(), 'ruletable-eq-')), 'state.json');
  writeFileSync(path, JSON.stringify({ projects: {}, ...data }));
  return new Store(path);
}

interface Session {
  key: string;
  slug: string;
  surface: ChatDriverName;
  tenant?: string;
  other: string; // another conversation of the same person's workspace
}

/**
 * Two conversations per project and workspace the fixture's people are in: a thread and a direct message, keyed as
 * the drivers key them (`keyFor`); none while the surface's home is unresolved. Beside them, the sessions that ask
 * agents and call tools without a person: a routine's in each of those workspaces, and a shadow conversation of
 * each project that takes tasks, keyed as the messaging service keys it (`tenantOfProject`).
 */
function sessionsOf(shape: Shape, n: NodeSettings): { chats: Session[]; agents: { key: string; slug: string }[] } {
  const seen = new Set<string>();
  const chats: Session[] = [];
  const agents: { key: string; slug: string }[] = [];
  for (const p of shape.people) {
    const s = n.surfaces.find((x) => x.name === p.surface)!;
    const at = `${p.surface}|${p.tenant}`;
    if (seen.has(at) || s.home === undefined) continue;
    seen.add(at);
    const prefix = `${s === n.surfaces[0] ? '' : `${s.name}:`}${normalizeTenant(p.tenant, s.home) ? `${p.tenant}:` : ''}`;
    for (const q of teamProjects(shape.reg, p.tenant, s.home)) {
      const thread = `${prefix}thread:1733832000.${q.slug}`;
      const dm = `${prefix}dm:D0${p.user}:${q.slug}`;
      chats.push({ key: thread, slug: q.slug, surface: p.surface, tenant: p.tenant, other: dm }, { key: dm, slug: q.slug, surface: p.surface, tenant: p.tenant, other: thread });
      agents.push({ key: `${prefix}cron:r1:${q.slug}`, slug: q.slug });
    }
  }
  const home = n.surfaces[0]!.home;
  for (const q of shape.reg.projects) {
    if (!q.messaging?.accept?.length) continue;
    agents.push({ key: shadowKey({ tenantId: normalizeTenant(projectOwnerTeam(shape.reg, q.slug, home), home), origin: n.installation, taskId: '0123456789abcdef01234567', slug: q.slug }), slug: q.slug });
  }
  return { chats: chats, agents: [...chats, ...agents] };
}

interface Outcome {
  diffs: string[]; // every ask whose answer today and the rules disagree on, as `<ask>: today <yes|no>`
  asked: number;
  yes: Set<string>; // the kinds of ask today says yes to (`person`, `session`, `peer`, `endpoint`): none vacuous
}

/** Asks every ask of the fixture of today's functions and of the kernel over `derive`. */
function compare(shape: Shape, operatorControls: boolean, now: number, mutate: (rules: Rule[]) => Rule[] = (r) => r): Outcome {
  const { reg } = shape;
  const store = stateWith(shape.state);
  const n = shape.node(operatorControls);
  const { chats: sessions, agents: askers } = sessionsOf(shape, n);
  const surface = (name: ChatDriverName) => n.surfaces.find((s) => s.name === name)!;
  const byKey = new Map(askers.map((s) => [s.key, s]));
  const proj = (slug: string): ProjectConfig => reg.projects.find((p) => p.slug === slug)!;
  const endpointGroups = new Map(shape.endpoint.map((e) => [`mcp:${parseEmail(e.email)}`, new Set(e.groups.map((g) => parseGroup(g)!))]));

  // ── the rules' side: the derived table and the facts production gives the check ──
  const rules = mutate(derive(reg, store, n, now));
  const facts: Facts = {
    node: n.installation, nodes: [n.installation], now, maxGrant: LONGEST_GRANT_MS,
    operator: nodeOperator(store, n),
    sessionProject: (s) => byKey.get(s.name)?.slug ?? '',
    owner: () => '', // not read without RULES=1
    projectOrg: () => '',
    holds: () => false,
    member: () => false,
    validSignIns: () => [],
    plugged: (p) => pluggedInto(proj(p.name)),
    risky: () => false,
    lastToolEdit: () => false,
    peer: (node) => shape.peers.some((x) => x.installation === node && x.pinned),
    localGroups: (person) => endpointGroups.get(person) ?? new Set(),
  };

  // ── today's side: the functions the gates call ──
  const pollers = { endGrant: async () => false } as Pick<Pollers, 'endGrant'>;
  const operate = new Map(n.surfaces.map((s) => [s.name, createOperate({ cfg: { operatorControls } as Config, store, reg: { current: reg }, pollers, ...(s.home ? { homeTeamId: s.home } : {}), ...(s.operators ? { isOperator: s.operators } : {}) })]));
  const gate = new Map(n.surfaces.map((s) => [s.name, createActorGate(store, s.home)]));
  // While a surface's home is unresolved the router answers "not configured" to everyone and Slack serves nobody.
  const served = (p: Person): boolean => surface(p.surface).home !== undefined;
  const isOperatorNow = (p: Person): boolean => served(p) && operate.get(p.surface)!.isOperator({ tenant: p.tenant, user: p.user });
  const sees = (p: Person, slug: string): boolean => served(p) && teamProjects(reg, p.tenant, surface(p.surface).home).some((x) => x.slug === slug);
  const drives = (p: Person): boolean => served(p) && gate.get(p.surface)!(p.tenant, p.user).ok;
  // The operator verbs past the drive gate (`reload`, `asks`): an operator the home allow-list leaves out is refused.
  const operator = (p: Person): boolean => isOperatorNow(p) && drives(p);
  const home = n.surfaces[0]!.home;
  const domainOfProject = (slug: string): string => domainOf(n.installation, normalizeTenant(projectOwnerTeam(reg, slug, home), home));
  const domainOfKey = (key: string): string => domainOf(n.installation, normalizeTenant(splitTeam(key).tenantId, home));
  const accepted = (slug: string, sender: Address, senderDomain: string): boolean => {
    const m = proj(slug).messaging;
    return !!m && accepts(m.accept, sender, { ownInstallation: n.installation, ownDomain: domainOfProject(slug), senderDomain });
  };
  // With the messaging service bound, as production binds it: a shadow conversation registers `host` for its messaging tools.
  const router = createHostRouter({ replicaPath: () => '/nonexistent/replica.db', sources: async () => undefined, laterTurns: () => ({ count: 0 }), messaging: () => ({}) as Messaging });
  const routed = (slug: string, key: string): Set<string> =>
    new Set([...router.routesFor({ slug, conversationKey: key }, proj(slug)).map((r) => r.name), ...(proj(slug).mcp ?? []).map((m) => m.name)]);
  const lent = (slug: string, tool: string): boolean => {
    const cap = tool.slice('github.'.length) as CapabilityName;
    const extras = githubExtras(store.listGrants(), slug, now);
    return tool.startsWith('github.') && Object.hasOwn(CAPABILITIES, cap) && Object.entries(CAPABILITIES[cap].github as Record<string, string>).every(([perm, level]) => extras[perm] === level || extras[perm] === 'write');
  };

  const diffs: string[] = [];
  const yes = new Set<string>();
  let id = 0;
  let kind = '';
  const check = (label: string, ask: Omit<Ask, 'id' | 'from'> & { from?: string }, want: boolean): void => {
    const got = allowed({ id: `q${++id}`, from: n.installation, ...ask }, rules, facts).ok;
    if (want) yes.add(kind);
    if (got !== want) diffs.push(`${label}: today ${want ? 'yes' : 'no'}`);
  };
  const thing = (kind: Thing['kind'], name: string): Thing => ({ kind, name });
  const toolNames = [...new Set([...reg.projects.flatMap((p) => [...pluggedInto(p)]), ...shape.tools])];

  kind = 'person';
  for (const p of shape.people) {
    const person = personOf(p.surface, p.tenant, p.user, surface(p.surface).home);
    const op = operator(p);
    for (const v of VERBS) {
      // the node and its tools: its operators'
      check(`${person} ${v} node`, { person, act: v, on: thing('node', ''), speaker: person }, op);
      // the operator verbs open to viewers: isOperatorNow alone (the shape's `known` differences where the two part)
      if (v === 'change') check(`${person} ${VIEWER_OPERATOR_VERB}`, { person, act: v, on: thing('node', ''), speaker: person }, isOperatorNow(p));
      if (v === 'see' && operatorControls) check(`${person} see node by \`/aven operators\``, { person, act: v, on: thing('node', ''), speaker: person }, isOperatorNow(p));
      for (const t of toolNames) check(`${person} ${v} tool:${t}`, { person, act: v, on: thing('tool', t), speaker: person }, op);
      // a project: its operators', else read along and drive as the person's workspace does
      for (const q of reg.projects) {
        const conversation = sessions.find((s) => s.slug === q.slug && s.surface === p.surface && s.tenant === p.tenant)?.key;
        const want = op || (v === 'see' && sees(p, q.slug)) || (v === 'open' && sees(p, q.slug) && drives(p));
        check(`${person} ${v} project:${q.slug}`, { person, act: v, on: thing('project', q.slug), speaker: person, ...(conversation ? { conversation } : {}) }, want);
      }
      // a session of the person's own workspace, in its own conversation and from another one
      for (const s of sessions.filter((x) => x.surface === p.surface && x.tenant === p.tenant)) {
        const levels = (inIt: boolean): boolean =>
          (v === 'see' && sees(p, s.slug)) || (v === 'open' && sees(p, s.slug) && drives(p)) || (v === 'write' && inIt && drives(p)) || (v === 'change' && op);
        check(`${person} ${v} session:${s.key} in it`, { person, act: v, on: thing('session', s.key), conversation: s.key, speaker: person }, levels(true));
        check(`${person} ${v} session:${s.key} from ${s.other}`, { person, act: v, on: thing('session', s.key), conversation: s.other, speaker: person }, levels(false));
      }
    }
  }

  for (const v of VERBS) {
    kind = 'session';
    for (const s of askers) {
      // a session asks another agent; a shared project cannot take part in messaging
      if (sharingTenants(reg, s.slug).length <= 1) {
        for (const q of reg.projects) {
          const want = v === 'open' && accepted(q.slug, { installation: n.installation, agent: s.slug }, domainOfKey(s.key));
          check(`${s.key} (${s.slug}) ${v} project:${q.slug}`, { session: { id: s.key, project: s.slug }, act: v, on: thing('project', q.slug) }, want);
        }
      }
      // a session calls a tool
      for (const t of toolNames) {
        const want = v === 'call' && (routed(s.slug, s.key).has(t) || lent(s.slug, t));
        check(`${s.key} (${s.slug}) ${v} tool:${t}`, { session: { id: s.key, project: s.slug }, act: v, on: thing('tool', t) }, want);
      }
    }
    // another installation's agent: a pinned peer's ask arrives
    kind = 'peer';
    for (const r of shape.peers) {
      for (const q of reg.projects) {
        const want = r.pinned && v === 'open' && accepted(q.slug, { installation: r.installation, agent: r.agent }, r.installation);
        check(`${r.installation}/${r.agent} ${v} project:${q.slug}`, { from: r.installation, session: { id: `a2a:${r.installation}:${r.agent}`, project: r.agent }, act: v, on: thing('project', q.slug) }, want);
      }
    }
    // a person of the people's MCP endpoint
    kind = 'endpoint';
    for (const e of shape.endpoint) {
      const person = `mcp:${parseEmail(e.email)}`;
      for (const q of reg.projects) {
        const want = v === 'open' && !!q.messaging && acceptsPerson(q.messaging.accept, e);
        check(`${person} ${v} project:${q.slug}`, { person, act: v, on: thing('project', q.slug) }, want);
      }
    }
  }
  return { diffs, asked: id, yes };
}
/** The differences beyond the shape's known ones. */
const differences = (shape: Shape, operatorControls: boolean, now: number, mutate?: (rules: Rule[]) => Rule[]): string[] =>
  compare(shape, operatorControls, now, mutate).diffs.filter((d) => !knownOf(shape, operatorControls).includes(d));

const ruleKey = (r: Rule): string => formatRule({ who: r.who, may: r.may, on: r.on }, 0, 'UTC');

describe('derived rules answer as today (task 2.2)', () => {
  for (const shape of SHAPES) {
    for (const operatorControls of [false, true]) {
      test(`Scenario: Prod's shape — ${shape.name}, OPERATOR_CONTROLS ${operatorControls ? 'on' : 'off'}: every person, project and verb, in a live grant and after it`, () => {
        for (const now of MOMENTS) {
          const o = compare(shape, operatorControls, now);
          assert.deepEqual(o.diffs, knownOf(shape, operatorControls), `at ${new Date(now).toISOString()}`);
          assert.ok(o.asked > 200, `${o.asked} asks`);
          assert.deepEqual([...o.yes].sort(), shape.yes ?? ['endpoint', 'peer', 'person', 'session'], 'today says yes to some ask of every kind');
        }
      });
    }
  }

  test('the fixtures carry what the change names: a client workspace on an allow-list, accept lists with agents, `*` and people, a live grant, and operators both ways', () => {
    const rules = SHAPES.flatMap((s) => derive(s.reg, stateWith(s.state), s.node(true), T0)).map(ruleKey);
    for (const want of [
      'slack:T0HARB/U0HEVE open project:harborsite', // an allow-list
      'project:laptop/ops open project:caldora', // an agent of another node
      'project:shop open project:caldora', // `*`
      'project:caldora open project:shop', // an agent of this node
      'mcp:mira@bluefin.example open project:caldora', // a person
      'mcp:group:support open project:caldora', // a group
      'project:shop call tool:github.workflows', // a live grant
    ]) assert.ok(rules.includes(want), want);
    const prod = stateWith(PROD.state);
    assert.equal(nodeOperator(prod, PROD.node(false))('slack:U0SAM'), true, 'off: everyone at home');
    assert.equal(nodeOperator(prod, PROD.node(true))('slack:U0SAM'), false, 'on: the named list');
    const restricted = stateWith(RESTRICTED.state);
    assert.deepEqual(['slack:U0OWEN', 'slack:U0MIRA', 'slack:U0SAM'].map(nodeOperator(restricted, RESTRICTED.node(false))), [false, true, false], 'the home on an allow-list: off, only who it lists');
    assert.deepEqual(['slack:U0OWEN', 'slack:U0MIRA', 'slack:U0SAM'].map(nodeOperator(restricted, RESTRICTED.node(true))), [false, false, false], 'on: the named operator is not on the list');
    const two = derive(TWO_SURFACES.reg, stateWith(TWO_SURFACES.state), TWO_SURFACES.node(true), T0).map(ruleKey);
    assert.ok(two.includes('project:shop open project:caldora') && !two.includes('project:shop open project:shop'), 'shop asks from the domain its web keys carry');
    assert.ok(!derive(UNRESOLVED.reg, stateWith(UNRESOLVED.state), UNRESOLVED.node(false), T0).some((r) => 'local' in r.who && r.who.local.startsWith('slack:')), 'an unresolved home: no chat person gets a rule');
  });

  test('every derived rule is load-bearing: removing any one of them makes the equivalence fail', () => {
    for (const shape of SHAPES) {
      const keys = new Set<string>();
      for (const flag of [false, true]) for (const now of MOMENTS) for (const r of derive(shape.reg, stateWith(shape.state), shape.node(flag), now)) keys.add(ruleKey(r));
      assert.ok(keys.size >= 10, `${shape.name}: ${keys.size} derived rules`);
      for (const k of keys) {
        const without = (rules: Rule[]): Rule[] => rules.filter((r) => ruleKey(r) !== k);
        const found = [false, true].flatMap((flag) => MOMENTS.flatMap((now) => differences(shape, flag, now, without)));
        assert.ok(found.length > 0, `${shape.name}: without \`${k}\` every answer is still today's`);
      }
    }
  });
});
