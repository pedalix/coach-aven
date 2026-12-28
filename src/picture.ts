// The picture of a node (OpenSpec node-page): its organisations, its projects with what their agents reach, its
// tools and the rules in force, as ONE document. An operation of the control plane returns data, and each way in
// only shows it: `aven status` prints the organisations' part, the web chat's page *Node* draws the whole and
// `/api/node` hands it over as JSON. Nothing here writes, and no value of a credential is read into it: the
// inventory part is inventory.ts' document, which carries names and whether they are set.
//
// Who may have it is one ask of the node's own check: `see` on the node (`nodePicture`), as `rules node` asks. So
// the node's operators have it, whoever a written rule lets see the node has it, and each reading leaves one record line.

import type { Authority, Asker } from './authority.js';
import { slackPrefix } from './channels.js';
import type { ChatDriverName } from './chat/drivers.js';
import { hookSecret, hookSecretEnv } from './hooks.js';
import { ownOf, projectOrganisation } from './org/own.js';
import type { InventoryDocument } from './inventory.js';
import { messagingEnv } from './messaging/config.js';
import { isMember, letGo, type NodeTable } from './messaging/nodes.js';
import { hasProvider } from './org/entry.js';
import { MACHINE, NOTICE_BEFORE_MS, signInsOf } from './org/node.js';
import { orgStatus, type OrgDeps } from './org/orgs.js';
import type { Via } from './record.js';
import { formatThing, formatWho, parseThing, type Thing, type Verb } from './rules.js';
import type { ProjectsRegistry } from './projects.js';
import type { RulesListing } from './ruletable.js';

export const PICTURE_SCHEMA = 1;

type Env = Record<string, string | undefined>;

/** The hub the node is listed on, from its settings: the address, or why none is in use; neither: it names none. */
export interface HubPart {
  /** The node's name there: `INSTALLATION_ID`. */
  name: string;
  url?: string;
  problem?: string;
}

/** A sign-in kept on the node. `kept`: valid and neither renewing nor ending. */
export interface SignInPart {
  person: string;
  /** `true`: made at the machine's command line; otherwise the chat's person it was made for. */
  machine: boolean;
  for: string;
  until: string; // ISO
  state: 'ended' | 'not renewed' | 'ending' | 'renewing' | 'kept';
  /** Why its renewal stopped, when it did. */
  renewingEnded?: string;
}

/** An organisation the node holds, from its own files. */
export interface OrgPart {
  name: string;
  id: string;
  /** Where the organisation's key is: on this node, on another one, or this node was removed. */
  key: 'here' | 'elsewhere' | 'removed';
  /** The node's own organisation (OpenSpec own-organisation: the mark in orgs.json). */
  own?: true;
  admitted: string; // ISO: this node's admission
  entry: number;
  /** The identity provider its people sign in at; absent: it has nodes and no people. */
  provider?: string;
  signIns: SignInPart[];
  /** Where the key is kept here: every node admitted, the removed ones marked. */
  nodes?: { name: string; key: string; at: string; removed: boolean }[];
  /** The member nodes this one has heard from. */
  met: string[];
}

export function hubPart(env: Env): HubPart {
  try {
    const m = messagingEnv(env);
    return { name: m.installation, ...(m.hub ? { url: m.hub.url } : m.hubProblem ? { problem: m.hubProblem } : {}) };
  } catch (e) {
    return { name: env.INSTALLATION_ID?.trim() || '', problem: e instanceof Error ? e.message : String(e) };
  }
}

/** The organisations the node holds: `nodes` is the table of nodes it met (state.json `link.nodes`). */
export function organisationsPart(d: Pick<OrgDeps, 'dir' | 'log'> & { nodes: NodeTable; at: number }): OrgPart[] {
  const orgs = orgStatus(d);
  const met = letGo(d.nodes, orgs);
  return orgs.map((c) => ({
    name: c.name,
    id: c.id,
    key: c.nodes ? ('here' as const) : c.removed ? ('removed' as const) : ('elsewhere' as const),
    ...(c.own ? { own: true as const } : {}),
    admitted: c.admission.at,
    entry: c.entry.number,
    ...(hasProvider(c.entry) ? { provider: c.entry.issuer } : {}),
    signIns: hasProvider(c.entry)
      ? signInsOf(c.name, d.dir === undefined ? {} : { dir: d.dir }).map((s) => ({
          person: s.person,
          machine: s.for === MACHINE,
          for: s.for,
          until: new Date(s.until).toISOString(),
          // An hour left means no renewal came (it is due at half the lifetime): ending, whether or not tries go on.
          state: s.until <= d.at ? ('ended' as const) : s.once ? ('not renewed' as const) : s.until - d.at <= NOTICE_BEFORE_MS ? ('ending' as const) : s.renewing ? ('renewing' as const) : ('kept' as const),
          ...(s.ended ? { renewingEnded: s.ended } : {}),
        }))
      : [],
    ...(c.nodes ? { nodes: c.nodes } : {}),
    met: Object.keys(met).filter((name) => isMember(met, name, c)).sort(),
  }));
}

/**
 * The doors (OpenSpec topology-map D3): the chat surfaces the bot runs, and what binds each project to each. Slack:
 * its `slackChannel`, else the channel name the resolver binds (channels.ts `slackPrefix`); Teams: `teamsChannel`
 * only (no name binding there); the web: a room unless `webRoom: false`; WhatsApp: how many chats it lists, never
 * which — a number is a person's.
 */
export interface DoorsPart {
  surfaces: ChatDriverName[];
  projects: { slug: string; slack?: { channel: string; byName?: true }; teams?: string; web?: true; whatsapp?: number }[];
}

/** Pure: the doors of a registry for the surfaces run; `home` is the Slack surface's home workspace, where it has one. */
export function doorsPart(reg: ProjectsRegistry, surfaces: readonly ChatDriverName[], o: { home?: string; env?: Env } = {}): DoorsPart {
  const runs = (s: ChatDriverName) => surfaces.includes(s);
  return {
    surfaces: [...surfaces],
    projects: reg.projects.map((p) => ({
      slug: p.slug,
      ...(runs('slack') ? { slack: p.slackChannel ? { channel: p.slackChannel } : { channel: `${slackPrefix(reg, o.home, o.env)}${p.slug}`, byName: true as const } } : {}),
      ...(runs('teams') && p.teamsChannel ? { teams: p.teamsChannel } : {}),
      ...(runs('web') && p.webRoom !== false ? { web: true as const } : {}),
      ...(runs('whatsapp') && p.whatsapp?.length ? { whatsapp: p.whatsapp.length } : {}),
    })),
  };
}

/** Loaded project settings missing from the inventory (which only needs an organisation for tool lookups).
 * A hook declaration is not evidence that the listener started. Never copy prompts, destinations or secrets. */
export function executionPart(reg: ProjectsRegistry, env: Env, own?: string) {
  return reg.projects.map((p) => ({
    slug: p.slug,
    agent: p.agent ?? ('claude' as const),
    driver: p.driver ?? ('ssh-docker' as const),
    organisation: projectOrganisation(p, own),
    hooks: (p.hooks ?? []).map(({ name }) => ({
      name, variable: hookSecretEnv(p.slug, name), ready: !!hookSecret(env, p.slug, name),
    })),
  }));
}

/** A rule in force, as a row: who and the thing in the words `allow` takes. */
export interface RuleRow {
  who: string;
  may: Verb;
  on: string;
  /** What it is derived from; absent: somebody wrote it (`by`, `since`). */
  source?: string;
  by?: string;
  since?: string; // ISO
  until?: string; // ISO
  /** On a tool the sandbox calls directly: no call of it is checked. */
  direct: boolean;
}

export interface NodePicture {
  schema: typeof PICTURE_SCHEMA;
  at: string; // ISO
  /** The node's name, as its rules and the other nodes know it. */
  node: string;
  hub: HubPart;
  organisations: OrgPart[];
  /** The projects, the node's tools and the kept answers: `orch inventory --json`, from the registry the bot runs on. */
  inventory: InventoryDocument;
  /** Every rule in force on the node and on what it holds, and the derived ones somebody revoked. */
  rules: RuleRow[];
  revoked: (Pick<RuleRow, 'who' | 'may' | 'on' | 'direct'> & { source: string; by: string; at: string })[];
  /** The doors (added within schema 1, OpenSpec topology-map): where the node's composition gives them. */
  doors?: DoorsPart;
  execution?: ReturnType<typeof executionPart>;
  /** The installations pinned in `hub.peers.json`, by name, no key: agent tasks only, by the accept list (added within schema 1). */
  pins?: string[];
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** Pure: a listing of the node's rules as rows. */
export function ruleRows(l: RulesListing): Pick<NodePicture, 'rules' | 'revoked'> {
  const key = (r: { who: Parameters<typeof formatWho>[0]; may: Verb; on: Thing }) => ({ who: formatWho(r.who), may: r.may, on: formatThing(r.on) });
  return {
    rules: [...l.reach.on, ...l.reach.holds, ...l.reach.held, ...l.reach.for].map(({ rule: r, direct }) => ({
      ...key(r),
      ...(r.source !== undefined ? { source: r.source } : { by: r.by, since: iso(r.since) }),
      ...(r.until !== undefined ? { until: iso(r.until) } : {}),
      direct,
    })),
    revoked: l.revoked.map((x) => ({ ...key(x.rule), source: x.source, by: x.by, at: iso(x.at), direct: x.direct })),
  };
}

/** The rows that reach a project: on it, or on the node. For a page's "who reaches it". */
export const reaching = (rules: readonly RuleRow[], slug: string): RuleRow[] => rules.filter((r) => r.on === `project:${slug}` || r.on === 'node');

export interface PictureDeps {
  node: string;
  authority: Pick<Authority, 'rules'>;
  env: Env;
  /** The installation directory. */
  dir: string;
  /** The table of nodes the link keeps. */
  nodes(): NodeTable;
  /** The inventory of the registry and the state the bot runs on. */
  inventory(now: Date): InventoryDocument;
  /** The doors and the pinned peers' names (topology-map); absent: the picture has neither field. */
  doors?(): DoorsPart;
  registry?(): ProjectsRegistry;
  pins?(): string[];
  clock?: () => number;
}

/** The whole node as one thing, the way `rules node` names it. */
export const THE_NODE: Thing = parseThing('node') as Thing;

/**
 * The node's picture for one asker: their `see` of the node is decided first (one record line), and a refusal says
 * who may. Nothing of the picture is read for an asker the check refused.
 */
export function nodePicture(asker: Asker, via: Via, d: PictureDeps): { ok: true; picture: NodePicture } | { ok: false; why: string } {
  const seen = d.authority.rules(THE_NODE, asker, via);
  if (!seen.ok) return { ok: false, why: `${seen.why}. The node's operators see it, and whoever a rule lets: \`allow <who> see node\`.` };
  const now = (d.clock ?? Date.now)();
  const organisations = organisationsPart({ dir: d.dir, nodes: d.nodes(), at: now });
  return {
    ok: true,
    picture: {
      schema: PICTURE_SCHEMA,
      at: iso(now),
      node: d.node,
      hub: hubPart(d.env),
      organisations,
      ...(d.registry ? { execution: executionPart(d.registry(), d.env, ownOf(organisations)) } : {}),
      inventory: d.inventory(new Date(now)),
      ...ruleRows(seen.listing),
      ...(d.doors ? { doors: d.doors() } : {}),
      ...(d.pins ? { pins: d.pins() } : {}),
    },
  };
}
