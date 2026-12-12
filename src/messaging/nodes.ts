// The table of nodes (OpenSpec `node-login`, design D7, D8): one row per node name this node has counted as a member
// node of an organisation, and nothing else. Pure: no file, no clock (the time is an argument), no state of its own;
// the caller keeps the table (`state.json`) and hands it in.
//
// A node shows its admission once, in an introduction or the answer to one, and the table remembers what it showed:
// - the signing key the name was first counted with. The hub names a node to each node ONCE, as a pin names an
//   organisation once: later, a hub that lists another key under the name is not heard, even with a real member's
//   admission behind that key, and a rule that names a thing of that node keeps meaning the machine it was written
//   for. The key is kept beyond leaving the organisation. It gives way to a pin in `hub.peers.json` (a name that
//   really changed hands), and once every organisation in which the name was counted names the key as removed (a
//   machine set up again: `letGo`), so that no organisation changes what a name means in another one;
// - the box key to seal to, which changes only in an envelope signed with that key;
// - the organisations it was admitted to, by id. It is a member node in one of them while the newest entry this node
//   holds there does not name its key as removed (the model's `accepts`): no provider and no clock take part.
// It keeps nothing about people: who asked, and in which groups, is the ask's proof's, and gone with the ask.
import type { OrgEntry } from '../org/entry.js';
import type { ListedNode } from './protocol.js';

/** One node this node counted as a member node: the keys it showed first, since when, and the organisations it was admitted to. */
export interface NodeRow {
  /** The Ed25519 key its first admission named: the only key it is heard by, until it is let go or a pin replaces it. */
  sign: string;
  /** Its X25519 key, as the last envelope signed with `sign` carried it: what this node seals to. */
  box: string;
  /** When it was first counted (ms). */
  since: number;
  /** The ids of the organisations whose admission it showed. */
  orgs: readonly string[];
  /** The first other signing key a listing showed under its name: reported to the operators, once. */
  other?: string;
}
export type NodeTable = Readonly<Record<string, NodeRow>>;
/** An organisation this node holds, as the table reads it: its id, and the removed keys its newest entry here names. */
export interface HeldOrg {
  id: string;
  entry: Pick<OrgEntry, 'removed'>;
}

/** A row, or undefined: by own property only, as `pinnedKeys` (a node may be called `constructor`). */
export const kept = (nodes: NodeTable, name: string): NodeRow | undefined => (Object.hasOwn(nodes, name) ? nodes[name] : undefined);

/** Whether `name` is a member node of `org`: it showed its admission there, and the organisation did not remove its key. */
export const isMember = (nodes: NodeTable, name: string, org: HeldOrg): boolean => {
  const row = kept(nodes, name);
  return !!row && row.orgs.includes(org.id) && !org.entry.removed.includes(row.sign);
};

/** The table without the rows whose key every organisation that brought it has removed. One left meanwhile says nothing any more, so its row stays. */
export function letGo(nodes: NodeTable, held: readonly HeldOrg[]): NodeTable {
  const gone = (row: NodeRow): boolean => row.orgs.length > 0 && row.orgs.every((id) => held.some((o) => o.id === id && o.entry.removed.includes(row.sign)));
  return Object.values(nodes).some(gone) ? Object.fromEntries(Object.entries(nodes).filter(([, row]) => !gone(row))) : nodes;
}

/**
 * The table after an envelope from `name`, signed with `sign` and carrying the box key `box`, from a member node of the
 * organisation with the id `org`. A new name gets a row with these keys; a kept name with the same key the newer box
 * and the organisation; a kept name with ANOTHER key nothing, undefined: the node is not counted, unless that key is
 * pinned for the name (`pinned`), which replaces the row.
 */
export function counted(nodes: NodeTable, p: { name: string; sign: string; box: string; org: string; now: number; pinned?: boolean }): NodeTable | undefined {
  const row = kept(nodes, p.name);
  if (row && row.sign !== p.sign && !p.pinned) return undefined;
  if (row && row.sign === p.sign) {
    if (row.box === p.box && row.orgs.includes(p.org)) return nodes;
    return { ...nodes, [p.name]: { ...row, box: p.box, orgs: row.orgs.includes(p.org) ? row.orgs : [...row.orgs, p.org] } };
  }
  return { ...nodes, [p.name]: { sign: p.sign, box: p.box, since: p.now, orgs: [p.org] } };
}

/**
 * Another key under a kept name, as a hub's list shows it (D7): not heard (the row's key alone opens that name's
 * envelopes, `peers.ts`), and reported to the node's operators once per name, whatever keys a hub shows after: one
 * note says the lie, and a hub cannot make a node repeat it. Returns the table with the first such key noted, and the
 * names to report. A row that is replaced starts afresh.
 */
export function otherKeys(nodes: NodeTable, listed: readonly ListedNode[]): { nodes: NodeTable; report: string[] } {
  let next = nodes;
  const report: string[] = [];
  for (const n of listed) {
    const row = kept(next, n.name);
    if (!row || row.sign === n.sign || row.other !== undefined) continue;
    next = { ...next, [n.name]: { ...row, other: n.sign } };
    report.push(n.name);
  }
  return { nodes: next, report };
}

const listedAt = (n: ListedNode): number => {
  const t = Date.parse(n.since);
  return Number.isNaN(t) ? Infinity : t;
};
/** The order nodes were listed in: by time, ties by name. */
export const listedBefore = (a: ListedNode, b: ListedNode): boolean => listedAt(a) < listedAt(b) || (listedAt(a) === listedAt(b) && a.name < b.name);

/**
 * Whom this node (`own`) introduces itself to in `org` (D8), given the hub's list there and the names the hub shows
 * online:
 * - each node listed before it that it has not counted there and that the organisation did not remove. Two new nodes
 *   still meet, since one was listed first; a stranger that lists itself later is written to by nobody;
 * - where this node keeps the organisation's key and wrote a newer entry than the first, every listed node that has
 *   not answered since (`news`): that is how a removal, or a provider named, reaches the others, and the removed.
 * A node not listed itself introduces itself to nobody.
 */
export function introduceTo(o: {
  own: string; org: HeldOrg; listed: readonly ListedNode[]; nodes: NodeTable; online: readonly string[]; news?: (name: string) => boolean;
}): string[] {
  const me = o.listed.find((n) => n.name === o.own);
  if (!me) return [];
  const newcomerTo = (n: ListedNode): boolean => listedBefore(n, me) && !o.org.entry.removed.includes(n.sign) && !kept(o.nodes, n.name)?.orgs.includes(o.org.id);
  return o.listed.filter((n) => n.name !== o.own && o.online.includes(n.name) && (newcomerTo(n) || !!o.news?.(n.name))).map((n) => n.name);
}
