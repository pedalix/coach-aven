// An installation is seen *in* one organisation. No peer can provide navigation,
// URLs, commands or markup. The local directory and the response from a member
// node are separate, deliberately small projections.
import { createHash } from 'node:crypto';
import type { AgentKind } from './agent.js';
import { isMember, kept, type NodeTable } from './messaging/nodes.js';
import { MEMORY_PREFIX, TOOL_NAME, type NodeTool } from './nodetools.js';
import { hasProvider } from './org/entry.js';
import type { Context } from './org/orgs.js';
import type { OrgNav } from './org/webjoin.js';
import type { NodePicture } from './picture.js';
import type { ProjectsRegistry } from './projects.js';
import { canConnect } from './toolmatrix.js';

export interface DirectoryEntry {
  org: string;
  access: 'membership' | 'sign-in' | 'verify';
  manage: boolean;
  signIn: boolean;
  members: { node: string; online: boolean; introduced: boolean; binding?: string }[];
}

export interface DirectoryFacts {
  contexts: readonly Context[];
  online: readonly string[];
  known: NodeTable;
  signedAs(ctx: Context): string | undefined;
  nav?: OrgNav | undefined;
}

// A choice, never a grant. Recomputed before sending, including after a leave/rejoin,
// a change of keys or a sign-in as a different person in a second tab.
const stamp = (values: unknown[]): string => createHash('sha256').update(JSON.stringify(values)).digest('hex');

export function directory(pic: Pick<NodePicture, 'node' | 'organisations'>, d: DirectoryFacts): DirectoryEntry[] {
  const groups: DirectoryEntry[] = [];
  for (const o of pic.organisations) {
    const ctx = d.contexts.find(c => c.id === o.id && c.name === o.name && c.entry.number === o.entry);
    if (!ctx || o.key === 'removed') continue;
    const nav = d.nav?.held.find(c => c.name === o.name);
    const provider = hasProvider(ctx.entry);
    const person = provider && d.signedAs(ctx);
    const names = new Set(o.nodes ? o.nodes.filter(n => !n.removed).map(n => n.name) : o.met);
    names.delete(pic.node);
    const members = [...names].sort().map(node => {
      const row = kept(d.known, node);
      const introduced = !!row && isMember(d.known, node, ctx) && o.met.includes(node) &&
        (!o.nodes || o.nodes.some(n => !n.removed && n.name === node && n.key === row.sign));
      const online = d.online.includes(node);
      const binding = introduced && person && online && stamp([pic.node, o.id, ctx.at, o.admitted, o.entry, node, row.sign, row.since, person]);
      return { node, online, introduced, ...(binding ? { binding } : {}) };
    });
    groups.push({
      org: o.name, access: !provider ? 'membership' : person ? 'verify' : 'sign-in',
      manage: o.key === 'here' && !!ctx.keeps && !!nav?.nodes, signIn: provider && !person && !!nav?.signIn,
      members,
    });
  }
  return groups;
}

export interface Installation {
  installation: 1;
  node: string;
  org: string;
  at: number;
  tools: { name: string; risky: boolean; ready: boolean }[];
  projects: {
    slug: string;
    agent: AgentKind | 'team';
    tools: string[];
    direct: number;
    /** A local memory whose project's name does not belong in this context. */
    withheld?: number;
    edit?: { revision: string; connect: string[] };
  }[];
}

export interface Scope {
  node: string;
  org: string;
  from: string;
  person: string;
  stay: string;
  at: number;
  version?: string | undefined;
  projectOrg(slug: string): string;
  writable(slug: string): boolean;
  opened(name: string): boolean;
  ready(t: NodeTool): boolean;
}

export function installationView(reg: Pick<ProjectsRegistry, 'projects' | 'tools'>, s: Scope): Installation {
  // The holder decides organisation membership, including its default. A host
  // project's tools and commands are local. Never construct a full node picture.
  // A slug must have exactly one owner. A duplicate in a hand-written file
  // would otherwise inherit the first matching project's organisation.
  const counts = new Map<string, number>();
  for (const p of reg.projects) counts.set(p.slug, (counts.get(p.slug) ?? 0) + 1);
  const selected = reg.projects.filter(p =>
    counts.get(p.slug) === 1 && validSlug(p.slug) && p.driver !== 'host' && s.projectOrg(p.slug) === s.org);
  const visible = new Set(selected.map(p => p.slug));
  const used = new Set(selected.flatMap(p => p.tools ?? []));
  const tools = (reg.tools ?? []).filter(t => used.has(t.name) || s.opened(t.name))
    .map(t => ({ name: t.name, risky: t.risky, ready: s.ready(t) }));
  const projects = selected.map((p): Installation['projects'][number] => {
    const id = [s.node, s.org, s.stay, s.from, s.person, p.slug];
    // Memory names themselves contain a project slug. Older registries can
    // connect a project with an implicit organisation to another context's
    // memory. Keep the name private and never offer to edit a partial list.
    const all = p.tools ?? [];
    const connections = all.filter(t => !t.startsWith(MEMORY_PREFIX) || visible.has(t.slice(MEMORY_PREFIX.length)));
    const withheld = all.length - connections.length;
    const connect = tools.filter(t => t.ready && canConnect({ kind: 'shared', name: t.name }, p)).map(t => t.name);
    const edit = !withheld && !p.ensemble && s.version && s.writable(p.slug) && {
      revision: stamp([...id, s.version, connections, tools, connect]), connect,
    };
    return {
      slug: p.slug, agent: p.ensemble ? 'team' : p.agent ?? 'claude',
      tools: connections, direct: p.mcp?.length ?? 0, ...(withheld ? { withheld } : {}), ...(edit ? { edit } : {}),
    };
  });
  return { installation: 1, node: s.node, org: s.org, at: s.at, projects, tools };
}

export interface ConnectionEdit {
  slug: string;
  revision: string;
  entry: string;
  action: 'plug' | 'unplug';
}

const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const exact = (x: Record<string, unknown>, fields: string[]) => Object.keys(x).length === fields.length && fields.every(k => Object.hasOwn(x, k));
const key = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const validSlug = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,255}$/.test(x);
const name = (x: unknown): x is string => typeof x === 'string' && x.length <= 256 && TOOL_NAME.test(x);
const connection = (x: unknown) => name(x) || (typeof x === 'string' && x.length <= 512 && /^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9_-]+$/.test(x));
const distinct = (x: unknown, valid: (entry: unknown) => boolean): x is string[] =>
  Array.isArray(x) && x.every(valid) && new Set(x).size === x.length;

function editOf(x: unknown): x is ConnectionEdit {
  return object(x) && exact(x, ['slug', 'revision', 'entry', 'action']) && validSlug(x.slug) &&
    key(x.revision) && name(x.entry) && (x.action === 'plug' || x.action === 'unplug');
}

/** The browser has no say over a destination, identity, rule, URL or wire ask. */
export function installationRequest(x: unknown): { binding: string; edit?: ConnectionEdit } | undefined {
  if (!object(x) || !key(x.binding)) return;
  if (exact(x, ['binding'])) return { binding: x.binding };
  if (exact(x, ['binding', 'edit']) && editOf(x.edit)) return { binding: x.binding, edit: x.edit };
}

/** A change has no ordinary wire edit. An older holder will refuse the ask. */
export function installationInput(x: unknown, entry: number, slug?: string): { edit?: ConnectionEdit } | undefined {
  if (!object(x) || x.installation !== 1 || x.entry !== entry) return;
  if (slug === undefined) return exact(x, ['installation', 'entry']) ? {} : undefined;
  if (exact(x, ['installation', 'entry', 'edit']) && editOf(x.edit) && x.edit.slug === slug) return { edit: x.edit };
}

export function canApply(view: Installation, e: ConnectionEdit): boolean {
  const p = view.projects.find(p => p.slug === e.slug);
  if (!p?.edit || p.edit.revision !== e.revision || !view.tools.some(t => t.name === e.entry)) return false;
  return e.action === 'plug' ? p.edit.connect.includes(e.entry) : p.tools.includes(e.entry);
}

export const changed = (x: unknown): boolean => object(x) && exact(x, ['installation', 'changed']) && x.installation === 1 && x.changed === true;

/** Treat the reply like any other input. Fail closed on a version mismatch or
 * unexpected fields, even when the replying member has a perfectly good key. */
export function isInstallation(x: unknown, node: string, org: string): x is Installation {
  if (!object(x) || !exact(x, ['installation', 'org', 'node', 'at', 'projects', 'tools']) ||
      x.installation !== 1 || x.node !== node || x.org !== org || typeof x.at !== 'number' ||
      !Number.isSafeInteger(x.at) || x.at < 0 || !Number.isFinite(new Date(x.at).getTime()) ||
      !Array.isArray(x.tools) || !Array.isArray(x.projects)) return false;
  const tools = new Set<string>();
  const ready = new Set<string>();
  for (const t of x.tools as unknown[]) {
    if (!object(t) || !exact(t, ['name', 'risky', 'ready']) || !name(t.name) || tools.has(t.name) ||
        typeof t.risky !== 'boolean' || typeof t.ready !== 'boolean') return false;
    tools.add(t.name);
    if (t.ready) ready.add(t.name);
  }
  const projects = new Set<string>();
  for (const p of x.projects as unknown[]) {
    if (!object(p) || !exact(p, ['slug', 'agent', 'tools', 'direct',
        ...('withheld' in p ? ['withheld'] : []), ...('edit' in p ? ['edit'] : [])]) ||
        !validSlug(p.slug) || projects.has(p.slug) || !distinct(p.tools, connection) ||
        (p.agent !== 'team' && p.agent !== 'codex' && p.agent !== 'claude') ||
        typeof p.direct !== 'number' || !Number.isSafeInteger(p.direct) || p.direct < 0) return false;
    if ('withheld' in p && (typeof p.withheld !== 'number' || !Number.isSafeInteger(p.withheld) || p.withheld < 1 || 'edit' in p)) return false;
    projects.add(p.slug);
    if ('edit' in p) {
      const e = p.edit;
      const plugged = new Set(p.tools.map(t => t.split('/').at(-1)));
      if (p.agent === 'team' || !object(e) || !exact(e, ['revision', 'connect']) || !key(e.revision) ||
          !distinct(e.connect, t => name(t) && ready.has(t)) || e.connect.some(t => plugged.has(t))) return false;
    }
  }
  return true;
}
