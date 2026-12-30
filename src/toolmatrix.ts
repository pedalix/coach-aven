// Join by actual connection identity, never just by a label. A direct MCP entry is
// private to its project, and two organisations can hold different answers from one peer.
import { TOOLS as SOURCE_TOOLS } from '../snapshot/plain/sources-mcp.mjs';
import { BRAIN_HISTORY } from './brain/tools.js';
import { MEMORY_FUNCTIONS } from './brain/memorytool.js';
import type { Kept } from './catalogue.js';
import type { ProposalCard } from './chat/views.js';
import { PROPOSE_CHANGE } from './hosttools.js';
import type { McpEntry, NodeToolEntry } from './inventory.js';
import type { McpTool } from './mcpprobe.js';
import { BOT_SERVERS, inOrganisation, nodeToolsOf } from './nodetools.js';
import type { ProjectConfig } from './projects.js';
import type { NodePicture } from './picture.js';
import { scrubText } from './scrub.js';
import type { ToolNeed } from './toolneeds.js';
import { toolMapId } from './topologymap.js';
import type { ToolServer } from './toolserve.js';

// Both the replica and daemon answer tools/list locally (hostrouter.ts). Nothing
// opens the SQLite database until a tool is actually called.
export const SOURCE_METHODS = SOURCE_TOOLS.map(t => t.name);
export const SEND_METHODS = ['send_message', 'get_task', 'cancel_task', 'agents'];

export interface ToolLink {
  project: string;
  /** A direct entry bypasses the node's call check. Remote calls are decided again by their holder. */
  calls?: 'direct' | 'project' | 'restricted' | 'holder';
  methods?: string[];
  sources?: string[];
}

export interface MatrixRow {
  kind: 'shared' | 'remote' | 'direct' | 'builtin' | 'memory' | 'unknown';
  name: string;
  mapId?: string;
  entry: string;
  holder: string;
  org?: string;
  scope?: string;
  transport?: string;
  /** A potential connection still needs authorisation and an up-to-date configuration. */
  eligible?: string[];
  risky?: boolean;
  /** Absent means there was no answer, not that the server has no methods. */
  methods?: string[];
  at?: string;
  problem?: string;
  links: ToolLink[];
}

export interface MatrixExtras {
  projects?: readonly ProjectConfig[];
  cached?: ToolServer['cached'];
  kept?: (holder: string, org: string) => Kept | undefined;
  projectCalls?: (project: string, tool: string) => boolean;
}

function methodNames(functions: readonly McpTool[]) {
  // A listing is upstream data. Keep names only, never schemas, descriptions, URLs or header values.
  return [...new Set(functions.map(f => f.name).filter(s => typeof s === 'string' && !!s.trim() && s.length <= 256 &&
    !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(s) && scrubText(s).text === s))].sort();
}

export function toolProblem(t: NodeToolEntry | McpEntry): string | undefined {
  const fields = [...(t.headers ?? []), ...('env' in t ? t.env ?? [] : [])];
  const missing = fields.flatMap(f => (f.refs ?? []).flatMap(ref => ref.set ? [] : [ref.name]));
  if (t.token && !t.token.client.set) missing.push('gateway client credentials');
  if (missing.length) return 'Missing ' + [...new Set(missing)].join(', ');
}

/** Project fields as written, as in parsePluggedTools. An implicit own organisation
 * does not enable a cross-node plug. The writer still judges every edit afresh. */
export function canConnect(row: Pick<MatrixRow, 'kind' | 'name' | 'org'>, p: ProjectConfig): boolean {
  if (BOT_SERVERS.includes(row.name) || p.ensemble || p.mcp?.some(m => m.name === row.name) || p.tools?.some(t => t.split('/').at(-1) === row.name)) return false;
  if (row.kind === 'remote') return !!p.organisation && p.organisation === row.org;
  if (row.kind === 'memory') return inOrganisation({ name: row.name, organisation: row.org }, p.organisation);
  return row.kind === 'shared';
}

export function toolMatrix(pic: NodePicture, extra: MatrixExtras = {}): MatrixRow[] {
  const { inventory: inv, node } = pic;
  const rows = new Map<string, MatrixRow>();
  const row = (kind: MatrixRow['kind'], name: string, details: Partial<MatrixRow> = {}) => {
    const key = JSON.stringify([kind, name, details.holder, details.org, details.scope]);
    const old = rows.get(key);
    if (old) return old;
    const r: MatrixRow = { kind, name, entry: name, holder: node, links: [], ...details };
    if (kind !== 'builtin') r.mapId = toolMapId(name,
      kind === 'direct' ? { project: r.scope! } : kind === 'remote' ? { holder: r.holder } : undefined);
    rows.set(key, r);
    return r;
  };
  const shared = new Map<string, MatrixRow>();
  for (const t of inv.tools ?? []) {
    const known = extra.cached?.(t.name);
    shared.set(t.name, row('shared', t.name, {
      transport: t.kind, risky: t.risky,
      problem: toolProblem(t) ?? (known?.failed ? 'The last request for functions failed.' :
        known && !known.functions.length ? 'The server returned no functions.' : undefined),
      ...(known ? { methods: known.failed ? undefined : methodNames(known.functions), at: known.at } : {}),
    }));
  }
  const peers = new Map<string, Kept | undefined>();
  const foreign = (holder: string, org: string, name: string, risky?: boolean, at?: string, lists?: boolean) => {
    const context = pic.organisations.find(o => o.name === org);
    const removed = !context || context.key === 'removed' ||
      (context.nodes ? !context.nodes.some(n => n.name === holder && !n.removed) : !context.met.includes(holder));
    const key = JSON.stringify([holder, org]);
    if (!peers.has(key)) peers.set(key, extra.kept?.(holder, org));
    const kept = peers.get(key);
    const found = kept && kept.at === at && lists === true ? kept.tools.find(t => t.name === name) : undefined;
    return row('remote', name, {
      holder, org, entry: holder + '/' + name, risky, at,
      problem: removed ? 'No current membership link to this holder in the organisation.' :
        lists === false ? 'The latest reply no longer lists this tool.' : !at ? 'No answer from the holder is on file.' : undefined,
      ...(found && !removed ? { methods: methodNames(found.functions) } : {}),
    });
  };
  for (const a of inv.kept ?? []) for (const t of a.tools) foreign(a.holder, a.organisation, t.name, t.risky, a.at, true);

  for (const t of nodeToolsOf({ projects: extra.projects ?? inv.projects })) {
    if (t.kind === 'memory') shared.set(t.name, row('memory', t.name, { scope: t.slug, org: t.organisation, methods: methodNames(MEMORY_FUNCTIONS) }));
  }

  for (const p of inv.projects) {
    for (const t of p.mcp) row('direct', t.name, { scope: p.slug, transport: t.kind, problem: toolProblem(t) }).links.push({ project: p.slug, calls: 'direct' });
    for (const s of p.served) {
      if (s.declared) continue;
      const methods = s.server === 'host' ? [
        ...(s.brain ? [BRAIN_HISTORY] : []), ...(s.proposes ? [PROPOSE_CHANGE] : []), ...(s.messaging === 'send' ? SEND_METHODS : []),
      ] : s.server === 'sources' ? SOURCE_METHODS : undefined;
      row('builtin', s.server).links.push({ project: p.slug, methods, sources: s.kinds });
    }
    for (const t of p.tools ?? []) {
      if (t.holder) {
        const tool = foreign(t.holder, p.organisation ?? '', t.name, undefined, t.kept?.at, t.kept?.lists);
        tool.links.push({ project: p.slug, calls: 'holder' });
        continue;
      }
      const tool = shared.get(t.name) ?? row('unknown', t.name, { problem: 'Missing tool definition.' });
      const allowed = extra.projectCalls?.(p.slug, t.name);
      tool.links.push({ project: p.slug, ...(allowed !== undefined ? { calls: allowed ? 'project' : 'restricted' } : {}) });
    }
  }
  if (extra.projects) for (const r of rows.values()) {
    if (['shared', 'memory', 'remote'].includes(r.kind)) r.eligible = extra.projects.filter(p => canConnect(r, p)).map(p => p.slug);
  }
  return [...rows.values()];
}

/** Only an unambiguous change of an existing connection belongs in a cell. In particular,
 * a decision for a similarly named project on another node stays in the inbox alone. */
export function proposalRow(pic: NodePicture, rows: MatrixRow[], card: ProposalCard): number {
  if (card.far || card.node !== pic.node || card.edits.length !== 1) return -1;
  const p = pic.inventory.projects.find(p => p.slug === card.project);
  const edit = card.edits[0];
  const ref = 'plug' in edit ? edit.plug : 'unplug' in edit ? edit.unplug : undefined;
  if (!p || !ref) return -1;
  return rows.findIndex(r => r.entry === ref && (r.kind === 'shared' || r.kind === 'memory' ||
    (r.kind === 'remote' && !!p.organisation && r.org === p.organisation)));
}

export function needRow(rows: MatrixRow[], need: ToolNeed): number {
  return rows.findIndex(r => r.entry === need.entry && need.direct === (r.kind === 'direct') &&
    r.links.some(l => l.project === need.slug) && r.kind !== 'unknown');
}
