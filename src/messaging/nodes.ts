// The table of nodes (OpenSpec `node-login`, design D7, D8): one row per node name this node has counted as a member
// node of an organisation, and nothing else. Pure: no file, no clock (the time is an argument), no state of its own;
// the caller keeps the table (`state.json`, task 4.4) and hands it in.
//
// What a row is for, and why it is memory and not authority: every ask carries its own proof, which the receiver
// verifies for that ask (`link.ts`, steps 4 and 5) and from which it reads the person, for that ask alone. The table
// keeps only what the next envelope cannot carry by itself:
// - the signing key the name was first proved with. The hub names a node to each node ONCE, as it names an
//   organisation once (`pinnedOnceTest`): later, a hub that lists another key under the name is not heard, even with
//   a real member's proof behind that key, and a rule that names a thing of that node keeps meaning the machine it
//   was written for. The key is kept beyond the proof's end and beyond leaving the organisation; only a pin in
//   `hub.peers.json` replaces it (a name that really changed hands, released after its idle time);
// - the box key to seal to, which changes only in an envelope signed with that key (a hub that swaps keys in its
//   list changes nothing here);
// - per organisation id, until when its last proof holds: it is a member node there until then and no longer (the
//   model's `accepts`: a sign-in on it that this node verified and that has not ended).
// It keeps nothing about people: who asked, and in which groups, is the ask's proof's, and gone with the ask.
//
// Introductions (D8): a proof names a person, their mail and groups, so a node shows it to member nodes, and otherwise
// only in an introduction: to a node listed before it, each time the hub shows that node online until it has answered;
// and to a node of the table whose proof in that organisation ended, before an ask to it. Two new nodes still meet,
// since one was listed first (ties by name); a stranger who lists itself later collects nobody's proof.
import type { ListedNode } from './protocol.js';

/** One node this node counted as a member node: its first proved keys, since when, and per organisation id until when its last proof holds. */
export interface NodeRow {
  /** The Ed25519 key of its first proof: the only key it is heard by, until a pin replaces it. */
  sign: string;
  /** Its X25519 key, as the last envelope signed with `sign` carried it: what this node seals to. */
  box: string;
  /** When it was first proved (ms). */
  since: number;
  /** Organisation id → until when (ms) the last of its proofs there holds. */
  orgs: Readonly<Record<string, number>>;
  /** The first other signing key a listing showed under its name: reported to the operators, once. */
  other?: string;
}
export type NodeTable = Readonly<Record<string, NodeRow>>;

/** A row, or undefined: by own property only, as `pinnedKeys` (a node may be called `constructor`). */
export const kept = (nodes: NodeTable, name: string): NodeRow | undefined => (Object.hasOwn(nodes, name) ? nodes[name] : undefined);

const until = (row: NodeRow | undefined, org: string): number | undefined => (row && Object.hasOwn(row.orgs, org) ? row.orgs[org] : undefined);

/** Whether `name` is a member node of the organisation with id `org` at `now`: a proof of it there verified, and not ended. */
export const isMember = (nodes: NodeTable, name: string, org: string, now: number): boolean => (until(kept(nodes, name), org) ?? -Infinity) > now;

/** Whether this node must introduce itself to `name` before an ask in `org`: it counted it there once, and that proof ended (D8, "A pair that fell silent"). */
export const needsIntroduction = (nodes: NodeTable, name: string, org: string, now: number): boolean => {
  const end = until(kept(nodes, name), org);
  return end !== undefined && end <= now;
};

/**
 * The table after an envelope from `name`, signed with `sign` and carrying the box key `box`, whose proof verified
 * for the organisation `org` until `until`. A new name gets a row with these keys; a kept name with the same key gets
 * the newer box and the later end; a kept name with ANOTHER key gets nothing, undefined: the envelope is dropped and
 * the node is not counted, unless that key is pinned for the name (`pinned`), which replaces the row. Several
 * sign-ins on one node give several proofs: it is a member node while any of those this node verified holds.
 */
export function proved(nodes: NodeTable, p: { name: string; sign: string; box: string; org: string; until: number; now: number; pinned?: boolean }): NodeTable | undefined {
  const row = kept(nodes, p.name);
  if (row && row.sign !== p.sign && !p.pinned) return undefined;
  const next: NodeRow =
    row && row.sign === p.sign
      ? { ...row, box: p.box, orgs: { ...row.orgs, [p.org]: Math.max(until(row, p.org) ?? -Infinity, p.until) } }
      : { sign: p.sign, box: p.box, since: p.now, orgs: { [p.org]: p.until } };
  return { ...nodes, [p.name]: next };
}

/**
 * Another key under a kept name, as a hub's list shows it (D7): not heard (the row's key alone opens that name's
 * envelopes, `peers.ts`), and reported to the node's operators once per name ("told once"), whatever keys a hub
 * shows after, alternating or new: one note says the lie, and a hub cannot make a node repeat it. Returns the table
 * with the first such key noted, and the names to report. A pin that replaces the row starts it afresh.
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
 * Whom this node (`own`) introduces itself to in the organisation `org`, given the hub's list there (`listed`) and the
 * names the hub shows online: each node listed before it that is online and that it never counted in `org`. A node it
 * once counted there is met again only before an ask to it (`needsIntroduction`), never on presence; a node not listed
 * itself introduces itself to nobody, and a renewed sign-in changes nothing here.
 */
export function introduceTo(o: { own: string; org: string; listed: readonly ListedNode[]; nodes: NodeTable; online: readonly string[] }): string[] {
  const me = o.listed.find((n) => n.name === o.own);
  if (!me) return [];
  return o.listed
    .filter((n) => n.name !== o.own && listedBefore(n, me) && o.online.includes(n.name) && until(kept(o.nodes, n.name), o.org) === undefined)
    .map((n) => n.name);
}
