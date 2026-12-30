// The map of a node (OpenSpec topology-map), pure: a live instance of the topology model (topology.ts) drawn from the
// node's picture (picture.ts), the details of each element, and what an event of the node's activity (activity.ts)
// lights on it. The web chat's page *Map* draws what this returns and decides nothing (D1).
//
// Every element carries one of the model's kinds and every edge one of its edges (D2); `foreignKinds` says which do
// not, and the test fails on any. How the kinds are drawn:
// - this installation and every other one are compound elements: doors, projects, tools and rule sets sit inside;
// - a link is two installations in one organisation (own-organisation, PR 308): one link element per organisation
//   and other member node, joined to both installations, and made by its organisation's element;
// - a pinned peer (`hub.peers.json`) that is no member node is an installation with no link: a pin is not a link;
// - tools: the node's own (`tool:<name>`) and each project's own MCP entries (`project:<slug>/mcp:<name>`, never
//   merged across projects); the servers the bot serves itself are in the project's details;
// - rules: one rule set per project that rows on it reach, never one element per rule;
// - people are no elements: the details list who may open and write, from the rule rows alone, by door.
//
// Nothing here reads a value of a credential: the picture holds names and whether they are set (inventory.ts D2).

import type { Activity } from './activity.js';
import type { McpEntry, NodeToolEntry } from './inventory.js';
import { MEMORY_PREFIX } from './nodetools.js';
import type { NodePicture, RuleRow } from './picture.js';
import { EDGES, ENTITIES } from './topology.js';

export interface MapNode {
  id: string;
  /** One of the model's kinds (`ENTITIES`' ids). */
  kind: string;
  label: string;
  /** The installation it is part of. */
  parent?: string;
  /** Something is not set or no longer opened: drawn with a warning. */
  warn?: true;
  /** Short facts for the overview, from the same snapshot as the inspector. */
  summary?: string;
  issue?: string;
  /** A pin permits agent tasks under the accept list. It implies no membership link. */
  pinned?: true;
}

export interface MapEdge {
  id: string;
  source: string;
  target: string;
  /** The model's edge: its kinds and its label (`EDGES`). */
  from: string;
  to: string;
  label: string;
  optional?: true;
}

export interface Details {
  title: string;
  kind: string;
  sections: { heading: string; lines: string[]; access?: boolean }[];
}

export interface TopologyMap {
  node: string;
  at: string;
  nodes: MapNode[];
  edges: MapEdge[];
  details: Record<string, Details>;
}

/** A project another node opens to this one, as the web chat lists it (`FarRooms.in(org).rooms`). */
export interface FarProject {
  org: string;
  node: string;
  slug: string;
  state?: 'offline' | 'no longer opened';
}

/** Why the web chat has no project listing for this member. Silence is distinct from an empty answer. */
export interface FarMissing {
  org: string;
  node?: string;
  why: 'alone' | 'offline' | 'silent' | 'opens nothing';
}

/** What the page draws for an event: an element and how it looks now. */
export type Mark = 'working' | 'idle' | 'pulse' | 'held' | 'released' | 'error';
export interface MarkOn {
  id: string;
  mark: Mark;
}

const KINDS = new Set(ENTITIES.map((e) => e.id));
const edgeKind = (from: string, to: string, label: string) => {
  const e = EDGES.find((x) => x.from === from && x.to === to && x.label === label);
  if (!e) throw new Error(`the topology model has no edge ${from} → ${to} "${label}"`);
  return e;
};
// The model's edges the map draws, looked up once: a model that lost one fails at load, naming it.
const REACHES = edgeKind('door', 'project', 'reaches');
const PLUGGED = edgeKind('tool', 'project', 'plugged into');
const DECIDES = edgeKind('rule', 'project', 'decides who may what on');
const JOINS = edgeKind('link', 'installation', 'joins two');
const ASKS_OVER = edgeKind('project', 'project', 'asks an agent of, over a link');
const ASKS_HERE = edgeKind('project', 'project', 'asks an agent of, on the same installation');
const REACHES_OVER = edgeKind('door', 'project', "reaches another installation's, over a link");
const CALLS_OVER = edgeKind('project', 'tool', "calls another installation's, over a link");
const MAKES = edgeKind('organisation', 'link', 'makes, by admitting a second installation');

/** The kinds of a map the model does not have: of an element, or of an edge (`from>to "label"`). */
export function foreignKinds(map: Pick<TopologyMap, 'nodes' | 'edges'>): string[] {
  const out = new Set<string>();
  for (const n of map.nodes) if (!KINDS.has(n.kind)) out.add(n.kind);
  for (const e of map.edges) if (!EDGES.some((x) => x.from === e.from && x.to === e.to && x.label === e.label)) out.add(`${e.from}>${e.to} "${e.label}"`);
  return [...out];
}

export const edgeId = (source: string, target: string): string => `${source}->${target}`;

/** Stable deep links between the map and the console. The map groups a holder's
 * advertisements by name. The console keeps a separate row for each organisation. */
export function toolMapId(name: string, origin?: { project: string } | { holder: string }): string {
  if (!origin) return 'tool:' + name;
  return 'project' in origin ? 'project:' + origin.project + '/mcp:' + name : 'node:' + origin.holder + '/tool:' + name;
}
const DOOR_NAMES: Record<string, string> = { slack: 'Slack', teams: 'Teams', web: 'the web', whatsapp: 'WhatsApp' };
const when = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** A rule row in words: who, the verb, the thing, and where it comes from. */
export function rowLine(r: RuleRow): string {
  const from = r.source !== undefined ? `from the configuration (${r.source})` : `allowed by ${r.by || 'nobody'}${r.since ? `, ${when(r.since)}` : ''}`;
  return `${r.who} ${r.may} ${r.on} — ${from}${r.until ? `, until ${when(r.until)}` : ''}${r.direct ? ' · not checked per call: the sandbox calls it directly' : ''}`;
}

/**
 * The door a rule's `who` comes through (D2): a chat surface by its prefix, the people's MCP endpoint, another
 * installation (`node-chat:*`, `nodes:<org>`, or a person or group of an organisation the node holds), the agents (a
 * session, a project), or "other".
 */
export function doorOfWho(who: string, orgs: readonly string[]): string {
  const prefix = who.split(':')[0]!;
  if (prefix === 'project' || prefix === 'session' || prefix === 'node') return 'agents';
  if (prefix === 'mcp') return "the people's MCP endpoint";
  if (DOOR_NAMES[prefix]) return `${DOOR_NAMES[prefix]} door`;
  if (prefix === 'nodes' || prefix === 'node-chat' || orgs.includes(prefix)) return 'over a link';
  return 'other';
}

/** The names an entry references and whether each is set: `NAME set` or `NAME not set`. Never a value. */
function refLines(e: Pick<McpEntry, 'headers' | 'env' | 'token'>): { lines: string[]; unset: number } {
  const lines: string[] = [];
  const unset = new Set<string>();
  for (const k of [...(e.headers ?? []), ...(e.env ?? [])]) {
    if (k.literal) lines.push(`${k.key}: a value written in the configuration`);
    for (const r of k.refs) {
      lines.push(`${k.key}: ${r.secret ? 'secret ' : ''}${r.name} ${r.set ? 'set' : 'not set'}`);
      if (!r.set) unset.add((r.secret ? 'secret:' : 'env:') + r.name);
    }
  }
  if (e.token) {
    lines.push(`token from ${e.token.url}: client pair ${e.token.client.set ? `set (${e.token.client.pair ?? 'installation'})` : 'not set'}`);
    if (!e.token.client.set) unset.add('client');
  }
  return { lines, unset: unset.size };
}

/** The map of a node from its picture and the other nodes' projects the web chat lists. */
export function topologyMap(pic: NodePicture, far: readonly FarProject[] = [], missing: readonly FarMissing[] = []): TopologyMap {
  const nodes = new Map<string, MapNode>();
  const edges = new Map<string, MapEdge>();
  const details: Record<string, Details> = {};
  const add = (n: MapNode, d: Details): void => {
    if (!nodes.has(n.id)) nodes.set(n.id, n);
    if (!details[n.id]) details[n.id] = d;
  };
  const join = (source: string, target: string, k: { from: string; to: string; label: string; optional?: true }): void => {
    const id = edgeId(source, target);
    if (!edges.has(id)) edges.set(id, { id, source, target, from: k.from, to: k.to, label: k.label, ...(k.optional ? { optional: true as const } : {}) });
  };
  const warn = (id: string, issue: string): void => {
    const n = nodes.get(id)!;
    n.warn = true;
    n.issue = n.issue ? n.issue + ' · ' + issue : issue;
  };
  const me = `node:${pic.node}`;
  const inv = pic.inventory;
  const orgNames = pic.organisations.map((o) => o.name);
  const rows = pic.rules;
  const rowsOn = (on: string) => rows.filter((r) => r.on === on);
  const pins = pic.pins ?? [];
  const revoked = (on: string) => pic.revoked.filter(r => r.on === on)
    .map(r => `${r.who} ${r.may} ${r.on} · ${r.source} · revoked by ${r.by} at ${when(r.at)}`);

  // ── this installation ──
  add({ id: me, kind: 'installation', label: pic.node, summary: inv.config ? 'Registry · ' + inv.config.status : 'Local installation' }, {
    title: `${pic.node} (this installation)`, kind: 'installation',
    sections: [
      { heading: 'Hub', lines: [pic.hub.url ? `listed as ${pic.hub.name} at ${pic.hub.url}` : pic.hub.problem ? `not on a hub: ${pic.hub.problem}` : 'on no hub'] },
      { heading: 'Registry and prompts', lines: [inv.config?.status ?? 'No disk comparison available'] },
      { heading: 'Rules on the whole node', lines: rowsOn('node').map(rowLine), access: true },
      { heading: 'Revoked node rules', lines: revoked('node'), access: true },
      ...(pins.length ? [{ heading: 'Pinned peers (agent tasks only, by the accept list)', lines: pins }] : []),
    ],
  });

  if (pic.hub.problem) warn(me, pic.hub.problem);
  if (inv.config?.status === 'pending') warn(me, 'Files changed since the last load');

  // ── doors ──
  const doors = pic.doors;
  for (const s of doors?.surfaces ?? []) {
    const id = `door:${s}`;
    const bound = (doors?.projects ?? []).flatMap((p) => {
      if (s === 'slack' && p.slack) return [`${p.slug}: channel ${p.slack.channel}${p.slack.byName ? ' (bound by name)' : ''}`];
      if (s === 'teams' && p.teams) return [`${p.slug}: channel ${p.teams}`];
      if (s === 'web' && p.web) return [`${p.slug}: a room`];
      if (s === 'whatsapp' && p.whatsapp) return [`${p.slug}: ${p.whatsapp} chat${p.whatsapp === 1 ? '' : 's'}`];
      return [];
    });
    const door = `${DOOR_NAMES[s] ?? s} door`;
    add({ id, kind: 'door', label: s === 'web' ? 'Web' : DOOR_NAMES[s] ?? s, parent: me }, {
      title: door, kind: 'door',
      sections: [
        { heading: 'Projects it reaches', lines: bound },
        { heading: 'Who comes in through it', lines: rows.filter((r) => doorOfWho(r.who, orgNames) === door).map(rowLine) },
      ],
    });
  }

  // A person's MCP endpoint and a project's MCP tools are opposite sides of the installation.
  // Show explicit open routes only, without deriving a second access policy here.
  const endpoint = inv.projects.some(p => p.reach.endpoint);
  const mcpRows = rows.filter(r => r.who.startsWith('mcp:') && r.may === 'open');
  if (endpoint) add({ id: 'door:mcp', kind: 'door', label: 'MCP endpoint', parent: me }, {
    title: 'MCP endpoint for people', kind: 'door',
    sections: [{ heading: 'Open rules', lines: mcpRows.map(rowLine) }],
  });

  const execution = new Map(pic.execution?.map((p) => [p.slug, p]));
  const hooks = pic.execution?.flatMap((p) => p.hooks.map((hook) => ({ ...hook, slug: p.slug }))) ?? [];
  if (hooks.length) {
    add({ id: 'door:hooks', kind: 'door', label: 'Hooks', parent: me, summary: 'Configured triggers' }, {
      title: 'Signed hooks', kind: 'door', sections: [
        { heading: 'Configured triggers · listener availability unknown', lines: hooks.map((h) =>
          `${h.slug}/${h.name} · ${h.variable} ${h.ready ? 'set' : 'missing or too short'}`) },
      ],
    });
    if (hooks.some((h) => !h.ready)) warn('door:hooks', 'Missing or short signing secret');
  }

  // ── projects, their own MCP entries, their rule sets ──
  for (const p of inv.projects) {
    const id = `project:${p.slug}`;
    const reaching = rows.filter((r) => r.on === id || r.on === 'node');
    const groups = new Map<string, string[]>();
    const others: string[] = [];
    for (const r of reaching) {
      if (r.may !== 'open' && r.may !== 'write') {
        others.push(rowLine(r));
        continue;
      }
      const h = `May ${r.may} — ${doorOfWho(r.who, orgNames)}`;
      groups.set(h, [...(groups.get(h) ?? []), rowLine(r)]);
    }
    const d = doors?.projects.find((x) => x.slug === p.slug);
    const run = execution.get(p.slug);
    const org = run?.organisation ?? p.organisation;
    const host = run?.driver === 'host';
    const runtime = run ? `${run.agent === 'codex' ? 'Codex' : 'Claude'} · ${run.driver}` : '';
    const summary = [runtime, org].filter(Boolean).join(' · ');
    const setting = (x: typeof p.settings.model) => x.value ? `${x.value} (${x.source})` : 'CLI default';
    const services = p.served.map((s) => s.declared ? `${s.server} · project override` : [
      s.server, s.brain && 'brain history', s.proposes && 'change proposals', s.messaging && 'messaging: ' + s.messaging,
      s.kinds?.join(', '), s.daemon && 'daemon',
    ].filter(Boolean).join(' · '));
    add({ id, kind: 'project', label: p.slug, parent: me, summary }, {
      title: `Project ${p.slug}`, kind: 'project',
      sections: [
        { heading: 'New sessions', lines: [
          ...(runtime ? [runtime] : []),
          ...(org ? ['Organisation: ' + org] : []),
          ...(host ? ['Direct host access · operators only · no sandbox'] : [
            'Model: ' + setting(p.settings.model), 'Effort: ' + setting(p.settings.effort),
            [p.sandbox.image ?? 'Default image', p.sandbox.privileged && 'privileged', p.sandbox.dind && 'Docker in Docker',
              p.sandbox.mounts.length && p.sandbox.mounts.length + ' mounts'].filter(Boolean).join(' · '),
            ...(p.repos.length ? [`Git (${p.gitFlow}): ${p.repos.join(', ')}`] : []),
            ...(p.githubReadOrg ? ['Read all repositories in ' + p.githubReadOrg] : []),
          ]),
        ] },
        { heading: 'Agent services', lines: host ? [] : services },
        { heading: 'Entry points', lines: [
          ...(d?.slack ? ['Slack: ' + d.slack.channel] : []), ...(d?.teams ? ['Teams: ' + d.teams] : []),
          ...(d?.web ? ['Web room'] : []), ...(d?.whatsapp ? [d.whatsapp + ' WhatsApp chat(s)'] : []),
          ...(run?.hooks.map((h) => 'Hook: ' + h.name + (h.ready ? '' : ' · check signing secret')) ?? []),
        ] },
        { heading: 'Schedules', lines: p.routines.map((r) => `${r.kind} · ${r.schedule} ${r.tz} · ${r.on ? 'enabled' : 'paused'}`) },
        { heading: 'Active grants', access: true, lines: p.grants.map((g) => `${g.capability} · ${g.by} · until ${when(g.until)}`) },
        ...[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([heading, lines]) => ({ heading, lines, access: true })),
        { heading: 'Other applicable rules', lines: others, access: true },
        { heading: 'Revoked project rules', lines: revoked(id), access: true },
      ].filter((s) => s.lines.length),
    });
    if (p.reach.endpoint && mcpRows.some(r => r.on === id || r.on === 'node')) join('door:mcp', id, REACHES);
    if (run?.hooks.length) join('door:hooks', id, REACHES);
    if (org && !pic.organisations.some((o) => o.name === org && o.key !== 'removed')) warn(id, 'Not a member of ' + org);
    if (d) {
      if (d.slack && doors!.surfaces.includes('slack')) join('door:slack', id, REACHES);
      if (d.teams) join('door:teams', id, REACHES);
      if (d.web) join('door:web', id, REACHES);
      if (d.whatsapp) join('door:whatsapp', id, REACHES);
    }
    for (const e of p.mcp) {
      const tid = toolMapId(e.name, { project: p.slug });
      const refs = refLines(e);
      add({ id: tid, kind: 'tool', label: e.name, parent: me, summary: p.slug + ' · MCP · ' + e.kind }, {
        title: `${e.name} (an MCP entry of ${p.slug})`, kind: 'tool',
        sections: [
          { heading: 'What it is', lines: [`${e.kind}${e.url ? ` · ${e.url}` : ''}${e.command ? ` · ${e.command}` : ''}`] },
          { heading: 'Secrets and settings it names', lines: refs.lines },
          { heading: 'Rules on it', lines: rowsOn(`tool:${e.name}`).map(rowLine) },
        ],
      });
      if (refs.unset) warn(tid, 'Missing settings: ' + refs.unset);
      join(tid, id, PLUGGED);
    }
    const own = rowsOn(id);
    if (own.length) {
      const rid = `rules:${p.slug}`;
      add({ id: rid, kind: 'rule', label: p.slug, summary: own.length + (own.length === 1 ? ' rule' : ' rules'), parent: me }, {
        title: `Rules on ${p.slug}`, kind: 'rule',
        sections: [{ heading: `On ${p.slug}`, lines: own.map(rowLine) }, { heading: 'On the whole node', lines: rowsOn('node').map(rowLine) }],
      });
      join(rid, id, DECIDES);
    }
  }

  // ── the node's own tools ──
  for (const t of inv.tools ?? []) {
    const id = toolMapId(t.name);
    const refs = refLines(t as NodeToolEntry);
    const into = inv.projects.filter((p) => p.tools?.some((x) => x.name === t.name && !x.holder)).map((p) => p.slug);
    add({ id, kind: 'tool', label: t.name, parent: me, summary: t.risky ? 'Approval required' : 'Shared · ' + t.kind }, {
      title: `${t.name} (this node's tool)`, kind: 'tool',
      sections: [
        { heading: 'What it is', lines: [`${t.kind} · ${t.url}${t.risky ? ' · risky: every call waits for an approval' : ''}`] },
        { heading: 'Secrets and settings it names', lines: refs.lines },
        { heading: 'Rules on it', lines: rowsOn(id).map(rowLine) },
      ],
    });
    if (refs.unset) warn(id, 'Missing settings: ' + refs.unset);
    for (const slug of into) join(id, `project:${slug}`, PLUGGED);
  }

  // The shared-tool catalogue synthesises memory tools. They are absent from the registry's tool definitions.
  for (const p of inv.projects) for (const t of p.tools ?? []) {
    if (t.holder || !t.name.startsWith(MEMORY_PREFIX)) continue;
    const id = toolMapId(t.name);
    add({ id, kind: 'tool', label: t.name, parent: me, summary: 'Project memory' }, {
      title: 'Memory of ' + t.name.slice(MEMORY_PREFIX.length), kind: 'tool',
      sections: [{ heading: 'Rules on it', lines: rowsOn(id).map(rowLine) }],
    });
    join(id, 'project:' + p.slug, PLUGGED);
  }

  // ── other installations, links, organisations ──
  const other = (name: string, d: Details['sections'][number]): string => {
    const id = `node:${name}`;
    add({ id, kind: 'installation', label: name }, { title: name, kind: 'installation', sections: [] });
    details[id]!.sections.push(d);
    return id;
  };
  for (const o of pic.organisations) {
    const oid = `org:${o.name}`;
    const members = o.nodes ? o.nodes.filter((n) => !n.removed).map((n) => n.name) : o.met;
    const others = o.key === 'removed' ? [] : members.filter((n) => n !== pic.node);
    add({ id: oid, kind: 'organisation', label: o.name, summary: o.own ? 'Own organisation' : o.key === 'here' ? 'Key held here' : 'Member organisation' }, {
      title: `Organisation ${o.name}${o.own ? ' (this node\'s own)' : ''}`, kind: 'organisation',
      sections: [
        { heading: 'Its key', lines: [o.key === 'here' ? 'kept on this node' : o.key === 'elsewhere' ? 'kept on another node' : 'this node was removed'] },
        { heading: 'Its other members', lines: o.key === 'removed' ? ['Membership ended'] : others.length ? others : ['No other known members'] },
        ...(o.provider ? [{ heading: 'Identity provider', lines: [`${o.provider} · ${o.signIns.length} sign-in(s) kept here`] }] : []),
      ],
    });
    if (o.key === 'removed') warn(oid, 'Membership ended');
    for (const n of others) {
      const nid = other(n, { heading: `In ${o.name}`, lines: [o.nodes ? 'admitted with the key kept here' : 'a member node this node met'] });
      const lid = `link:${o.name}/${n}`;
      add({ id: lid, kind: 'link', label: pic.node + ' ↔ ' + n, summary: o.name }, { title: `Link ${pic.node} ↔ ${n}`, kind: 'link', sections: [{ heading: 'Made by', lines: [`${o.name}: both are its members`] }] });
      join(lid, me, JOINS);
      join(lid, nid, JOINS);
      join(oid, lid, MAKES);
    }
  }
  for (const pin of pins) {
    const id = other(pin, { heading: 'Pinned in hub.peers.json', lines: ['agent tasks only, decided by the accept list'] });
    nodes.get(id)!.pinned = true;
  }

  // A cached answer may outlive membership. Even a link to the same holder in a different
  // organisation says nothing about reachability in the one that answered.
  const checkLink = (id: string, org: string, holder: string) => {
    if (!nodes.has(`link:${org}/${holder}`)) warn(id, 'No current membership link in ' + org);
  };

  // What other installations open: tools from the kept answers, projects from the web chat's list.
  for (const k of inv.kept ?? []) {
    const nid = other(k.holder, { heading: `Cached tools in ${k.organisation} (answered ${when(k.at)})`, lines: k.tools.map((t) => `tool ${t.name}${t.risky ? ' (risky)' : ''}`) });
    for (const t of k.tools) {
      const id = toolMapId(t.name, { holder: k.holder });
      add({ id, kind: 'tool', label: t.name, parent: nid, summary: 'Last advertised · ' + k.holder }, {
        title: `${t.name} (${k.holder}'s tool)`, kind: 'tool', sections: [],
      });
      checkLink(id, k.organisation, k.holder);
      details[id]!.sections.push({ heading: k.organisation, lines: [`Listed ${when(k.at)}${t.risky ? ' · approval required' : ''}`] });
    }
  }
  for (const p of inv.projects) {
    for (const t of p.tools ?? []) {
      if (!t.holder) continue;
      const nid = other(t.holder, { heading: `Plugged into ${p.slug}`, lines: [`tool ${t.name}`] });
      const tid = toolMapId(t.name, { holder: t.holder });
      const lost = !t.kept?.lists;
      add({ id: tid, kind: 'tool', label: t.name, parent: nid }, { title: `${t.name} (${t.holder}'s tool)`, kind: 'tool', sections: [] });
      if (lost) {
        warn(tid, p.slug + (t.kept ? ' · no longer listed' : ' · no answer cached'));
        details[tid]!.sections.push({ heading: 'For ' + p.slug, lines: [t.kept ? `${t.holder}'s answer of ${when(t.kept.at)} no longer lists it: its calls are refused there` : `no answer of ${t.holder} kept`] });
      }
      join(`project:${p.slug}`, tid, CALLS_OVER);
    }
  }
  if (doors?.surfaces.includes('web')) {
    // FarNav supplies "opens nothing" even for a member that listed projects. A retained
    // conversation can also appear while the peer has yet to answer after a restart.
    for (const m of missing) {
      if (!m.node || m.why === 'alone') continue;
      if (m.why === 'opens nothing' && far.some(f => f.org === m.org && f.node === m.node && !f.state)) continue;
      const reason = m.why === 'silent' ? 'No answer yet' : m.why === 'offline' ? 'Offline' : 'No projects shared';
      const id = other(m.node, { heading: 'Web rooms in ' + m.org, lines: [reason] });
      if (m.why !== 'opens nothing') warn(id, m.org + ' · ' + reason);
    }
    for (const f of far) {
      const nid = other(f.node, { heading: `Web rooms in ${f.org}`, lines: [`${f.slug}${f.state ? ` (${f.state})` : ''}`] });
      const pid = `${nid}/project:${f.slug}`;
      add({ id: pid, kind: 'project', label: f.slug, parent: nid, summary: 'Web room · ' + f.node }, {
        title: `${f.slug} on ${f.node}`, kind: 'project', sections: [],
      });
      details[pid]!.sections.push({ heading: f.org, lines: [f.state ?? 'Listed in web chat'] });
      checkLink(pid, f.org, f.node);
      if (f.state) warn(pid, f.org + ' · ' + f.state);
      // A retained conversation remains in navigation even when the project is no longer shared.
      if (f.state !== 'no longer opened' && nodes.has(`link:${f.org}/${f.node}`)) join('door:web', pid, REACHES_OVER);
    }
  }

  // ── agents asking agents: a rule that lets one project open another ──
  for (const r of rows) {
    if (r.may !== 'open' || !r.on.startsWith('project:') || !r.who.startsWith('project:') || !nodes.has(r.on)) continue;
    const who = r.who.slice('project:'.length);
    if (!who.includes('/')) {
      if (nodes.has(`project:${who}`) && `project:${who}` !== r.on) join(`project:${who}`, r.on, ASKS_HERE);
      continue;
    }
    const [n, slug] = [who.slice(0, who.indexOf('/')), who.slice(who.indexOf('/') + 1)];
    const nid = other(n, { heading: 'Its agents this node lets ask', lines: [`${slug} → ${r.on.slice('project:'.length)}`] });
    const pid = `${nid}/project:${slug}`;
    add({ id: pid, kind: 'project', label: slug, parent: nid }, { title: `${slug} on ${n}`, kind: 'project', sections: [] });
    join(pid, r.on, ASKS_OVER);
  }

  return { node: pic.node, at: pic.at, nodes: [...nodes.values()], edges: [...edges.values()], details };
}

/**
 * What an event lights on the map (D5, D7): element ids that are drawn, and a mark. An event the map has no element for
 * lights the nearest that is drawn, or nothing. Only ids and marks leave here: none of the event's own fields does.
 */
export function activityMarks(a: Activity, map: Pick<TopologyMap, 'nodes' | 'edges'>): MarkOn[] {
  const has = (id: string): boolean => map.nodes.some((n) => n.id === id);
  const edge = (s: string, t: string): string | undefined => map.edges.find((e) => e.source === s && e.target === t)?.id;
  const out: MarkOn[] = [];
  const on = (id: string | undefined, mark: Mark): void => {
    if (id !== undefined && (has(id) || map.edges.some((e) => e.id === id))) out.push({ id, mark });
  };
  const pulse = (s: string, t: string): void => {
    const e = edge(s, t);
    if (e) on(e, 'pulse');
    else {
      on(s, 'pulse');
      on(t, 'pulse');
    }
  };
  switch (a.kind) {
    case 'turn':
      on(`project:${a.project}`, a.state === 'started' ? 'working' : 'idle');
      if (a.failed) on(`project:${a.project}`, 'error');
      break;
    case 'tool': {
      const p = `project:${a.project}`;
      const t = `${p}/mcp:${a.server}`;
      if (edge(t, p)) on(edge(t, p), 'pulse');
      else on(p, 'pulse');
      break;
    }
    case 'ask': {
      if (a.may === 'see' && a.on === 'node') break; // a map's own reading lights nothing
      const thing = a.on.startsWith('tool:') || a.on.startsWith('project:') ? a.on : undefined;
      const project = a.project !== undefined ? `project:${a.project}` : undefined;
      if (a.via === 'link') {
        const links = map.nodes.filter((n) => n.kind === 'link' && n.id.endsWith(`/${a.from}`)).map((n) => n.id);
        if (a.answer === 'refused') {
          on(links[0] ?? `node:${a.from}`, 'error');
          break;
        }
        for (const l of links) on(l, 'pulse');
        if (!links.length) on(`node:${a.from}`, 'pulse');
        on(thing, 'pulse');
        break;
      }
      if (a.answer === 'refused') {
        on(project ?? thing, 'error');
        break;
      }
      if (project && thing?.startsWith('tool:')) pulse(thing, project);
      else if (project && thing) pulse(project, thing);
      else on(project ?? thing, 'pulse');
      break;
    }
    case 'task': {
      const from = `project:${a.from}`;
      const slash = a.to.indexOf('/');
      const to = slash < 0 ? `project:${a.to}` : `node:${a.to.slice(0, slash)}/project:${a.to.slice(slash + 1)}`;
      if (a.state === 'failed' || a.state === 'rejected') {
        on(from, 'error');
        break;
      }
      if (a.state === 'canceled') break;
      if (edge(from, to)) on(edge(from, to), 'pulse');
      else {
        on(from, 'pulse');
        on(has(to) ? to : slash < 0 ? undefined : `node:${a.to.slice(0, slash)}`, 'pulse');
      }
      break;
    }
    case 'held':
      on(`project:${a.project}`, a.released ? 'released' : 'held');
      break;
  }
  return out;
}
