// The peers this installation talks to through the hub (OpenSpec `agent-messaging`, design D2, D6):
// `hub.peers.json` beside projects.config.json pins each peer installation's public keys, a list per
// peer for rotation — `orch hub keygen` prints an entry to paste. Only pinned peers are addressable,
// and an envelope opens only with the pinned signing key of its sender: the hub never distributes keys.
//
//   { "bluefin": { "keys": [ { "sign": "<ed25519 x, b64url>", "box": "<x25519 x, b64url>", "notAfter"?: "<ISO>" } ] } }
//
// Read at boot and on `/aven reload`. A reload that drops a peer ends every open task with it
// (`failed: peer removed`, endTasksWithPeer) — as the hub reporting it removed does.
//
// Inside an organisation (OpenSpec `node-login`, design D5, D6), listed nodes sit beside the pins: the hub's list of
// each organisation id this node holds (`listed` frames) names its nodes and their keys, and those keys open their
// envelopes, so nobody pastes keys for a node of the organisation. Being listed proves nothing: a listed node is
// heard only for asks made in the name of an organisation that lists it (whether it is a member node there is the
// receiver's order, `link.ts`), and a name this node already counted as a member node is heard only with the key it
// was first proved with (`nodes.ts`). A node that holds no organisation has no listings and no table here: it opens, and allows, what
// its pins say, exactly as before.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Store } from '../state.js';
import { isOpen, type InTask, type OutTask } from './records.js';
import { INSTALLATION_RE, KEY_RE, parseAddress, type ListedNode } from './protocol.js';
import type { PeerKey } from './seal.js';
import { kept, listedBefore, type NodeTable } from './nodes.js';

export const PEERS_FILE = 'hub.peers.json';
export type Peers = Record<string, PeerKey[]>;
export interface PeersRef {
  current: Peers;
}


/** Where the peers file lives: beside the projects configuration. */
export const peersPath = (projectsConfigPath: string): string => join(dirname(projectsConfigPath), PEERS_FILE);

/** Pure: validate the file's content. Throws naming the peer and field — a typo must not silently unpin a key. */
export function parsePeers(x: unknown, where: string, ownInstallation: string): Peers {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error(`${where} must be an object of peer installations`);
  const out: Peers = {};
  for (const [id, entry] of Object.entries(x as Record<string, unknown>)) {
    if (!INSTALLATION_RE.test(id)) throw new Error(`${where}: "${id}" is not an installation id ([a-z0-9-]{1,32})`);
    if (id === ownInstallation) throw new Error(`${where}: "${id}" is this installation — its own agents are reached without the hub`);
    const keys = (entry as { keys?: unknown } | null)?.keys;
    if (!Array.isArray(keys) || !keys.length) throw new Error(`${where}: "${id}" needs a non-empty "keys" list`);
    out[id] = keys.map((k, i) => {
      const a = (k ?? {}) as Record<string, unknown>;
      if (typeof a.sign !== 'string' || !KEY_RE.test(a.sign)) throw new Error(`${where}: "${id}" keys[${i}].sign is not a public key`);
      if (typeof a.box !== 'string' || !KEY_RE.test(a.box)) throw new Error(`${where}: "${id}" keys[${i}].box is not a public key`);
      if (a.notAfter !== undefined && (typeof a.notAfter !== 'string' || Number.isNaN(Date.parse(a.notAfter)))) {
        throw new Error(`${where}: "${id}" keys[${i}].notAfter is not a date`);
      }
      return { sign: a.sign, box: a.box, ...(a.notAfter !== undefined ? { notAfter: a.notAfter as string } : {}) };
    });
  }
  return out;
}

/** Read the peers file; none is an empty set (messaging inside the installation needs no peers). */
export function loadPeers(path: string, ownInstallation: string): Peers {
  if (!existsSync(path)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return parsePeers(raw, path, ownInstallation);
}

/** The keys valid at `now` (no `notAfter`, or later): what a seal uses (the first) and what an open tries (all). */
export const validKeys = (keys: readonly PeerKey[] | undefined, now: Date): PeerKey[] =>
  (keys ?? []).filter((k) => k.notAfter === undefined || Date.parse(k.notAfter) > now.getTime());

/**
 * A peer's pinned keys, or undefined. Always through this (or `isPinned`): an installation name is any
 * `[a-z0-9-]{1,32}`, `constructor` included, and a plain lookup would find Object.prototype's.
 */
export const pinnedKeys = (peers: Peers, installation: string): PeerKey[] | undefined => (Object.hasOwn(peers, installation) ? peers[installation] : undefined);
export const isPinned = (peers: Readonly<Record<string, unknown>>, installation: string): boolean => Object.hasOwn(peers, installation);

/** Pure: which peers a reload drops. */
export const droppedPeers = (before: Peers, after: Peers): string[] => Object.keys(before).filter((p) => !isPinned(after, p)).sort();

/**
 * End every open task with `peer` (D2 "Peers", D8): outgoing tasks to its agents and incoming tasks from
 * it end `failed` with `reason`. Returns what was ended, so the caller can tell the conversations and
 * close shadow sessions. Ended tasks are left as they are.
 */
export function endTasksWithPeer(store: Store, peer: string, reason: string, now = new Date()): { out: OutTask[]; in: InTask[] } {
  const at = now.toISOString();
  const { out, in: inc } = store.messagingTasks();
  const ended = { out: [] as OutTask[], in: [] as InTask[] };
  for (const t of out) {
    if (!isOpen(t) || parseAddress(t.target)?.installation !== peer) continue;
    ended.out.push(store.patchOutTask(t.id, { state: 'failed', reason, updatedAt: at })!);
  }
  for (const t of inc) {
    if (!isOpen(t) || t.origin !== peer) continue;
    ended.in.push(store.patchInTask(t.origin, t.id, { state: 'failed', reason, updatedAt: at })!);
  }
  return ended;
}

// ── listed nodes (OpenSpec `node-login`, design D5, D6) ─────────────────────────────────────────────

/** The hub's lists, per id of an organisation this node holds: the nodes listed there, this node included, in the order they were listed. */
export type Listings = Readonly<Record<string, readonly ListedNode[]>>;

/** What decides whose envelopes open and who is on the allow list: the pins, the listings, the table of nodes, and the ids of the organisations this node holds. */
export interface Known {
  peers: Peers;
  listings: Listings;
  nodes: NodeTable;
  held: readonly string[];
}

/** Pure: the listings after a `listed` frame. The list of an organisation this node holds replaces its earlier one; a list under any other id is not heard. */
export const heardListed = (listings: Listings, frame: { org: string; nodes: readonly ListedNode[] }, held: readonly string[]): Listings =>
  held.includes(frame.org) ? { ...listings, [frame.org]: [...frame.nodes] } : listings;

/** Pure: the listings of the organisations this node holds now; a left one's list goes with it. */
export const heldListings = (listings: Listings, held: readonly string[]): Listings =>
  Object.fromEntries(Object.entries(listings).filter(([org]) => held.includes(org)));

/** The listings that name `name`, in every organisation this node holds. */
const listingsOf = (o: Known, name: string): ListedNode[] =>
  Object.entries(o.listings)
    .filter(([org]) => o.held.includes(org))
    .flatMap(([, nodes]) => nodes.filter((n) => n.name === name));

/**
 * The keys an envelope from `name` opens with (D9, step 1): its pins valid at `now`, as today; else the key the table
 * keeps for the name, and no other (a hub that lists another key under it is not heard); else the keys its listings
 * show. A node that holds no organisation opens with its pins alone, exactly as before.
 */
export function openingKeys(name: string, o: Known, now: Date): PeerKey[] {
  const pins = pinnedKeys(o.peers, name);
  if (pins || !o.held.length) return validKeys(pins, now);
  const row = kept(o.nodes, name);
  if (row) return [{ sign: row.sign, box: row.box }];
  const keys = new Map(listingsOf(o, name).map((n) => [`${n.sign} ${n.box}`, { sign: n.sign, box: n.box }]));
  return [...keys.values()];
}

/**
 * Whether an envelope from `name`, opened with `openingKeys`, is heard at all, given the organisation it is made in
 * (`org`; undefined: none). A pinned peer is heard as today, in an organisation's name or in none. Any other node is
 * heard only for an ask made in an organisation's name (D6): one this node holds that lists it, or any, once the table
 * keeps it. So its agent message made in no organisation is dropped, and so is a node listed only under Harbor's id
 * that asks in Bluefin's name: Harbor's list does not speak for Bluefin. A node of the table goes on to the receiver's
 * order (`link.ts`, steps 4 and 5), which answers `refused: not a member` where it is no member node.
 */
export const heardIn = (name: string, org: string | undefined, o: Known): boolean =>
  isPinned(o.peers, name) ||
  (org !== undefined && (kept(o.nodes, name) !== undefined || (o.held.includes(org) && Object.hasOwn(o.listings, org) && o.listings[org]!.some((n) => n.name === name))));

/** The box key an envelope to `name` is sealed to: its pin's (today), else the one it proved (the table's), else its listing's. */
export function sealBox(name: string, o: Known, now: Date): string | undefined {
  const pins = pinnedKeys(o.peers, name);
  if (pins || !o.held.length) return validKeys(pins, now)[0]?.box;
  return kept(o.nodes, name)?.box ?? listingsOf(o, name)[0]?.box;
}

/** How many names of an allow list the hub keeps (`hub/src/config.ts` `allowMax`, its default). */
export const ALLOW_MAX = 1000;

/**
 * The allow list (D6, and agent-messaging's "the pins and the listed nodes, and nothing else"): the pins, sorted and
 * every one of them, as today; then the nodes of the table counted in an organisation this node holds that its list
 * there still names, in the order they were first proved; then the other listed nodes, in the order they were listed;
 * each name once, this node's own never, and the whole no longer than `ALLOW_MAX` unless the pins are. So a flood of
 * new listings crowds out only the newest, never a pin or a member node — the hub, which sorts a list before it keeps
 * its first `allowMax` names, never sees more. A row that no list names any more (a node that logged out, a name
 * released) is on no allow list; until an organisation's list has come at all (a new connection), its rows stand in for
 * it. No clock: a proof that ends changes nothing here, so nothing is sent on a timer for it — the row stays while its
 * node is listed, and steps 4 and 5 of the receiver's order refuse its asks. A node in no organisation sends its pins.
 */
export function allowList(own: string, o: Known): string[] {
  const out = Object.keys(o.peers).sort();
  const listedThere = (name: string, org: string): boolean => !Object.hasOwn(o.listings, org) || o.listings[org]!.some((n) => n.name === name);
  const members = Object.entries(o.nodes)
    .filter(([name, row]) => Object.keys(row.orgs).some((org) => o.held.includes(org) && listedThere(name, org)))
    .sort(([a, r], [b, s]) => r.since - s.since || (a < b ? -1 : 1))
    .map(([name]) => name);
  const listed = Object.entries(o.listings)
    .filter(([org]) => o.held.includes(org))
    .flatMap(([, nodes]) => nodes)
    .sort((a, b) => (listedBefore(a, b) ? -1 : listedBefore(b, a) ? 1 : 0))
    .map((n) => n.name);
  const named = new Set([...out, own]);
  for (const name of [...members, ...listed]) {
    if (out.length >= ALLOW_MAX) break;
    if (named.has(name)) continue;
    named.add(name);
    out.push(name);
  }
  return out;
}

/**
 * A node in an organisation sends a changed allow list at most this often: "at most once a minute", with room to
 * spare under the hub's budget (`hub/src/hub.ts` `throttled`: more than 10 lists in a fixed 10-minute window that
 * starts at a connection's first list close it, 4003 `allow throttled`). At 66 s the hello's list and 9 more fit in
 * 594 s, the 11th goes at 660 s, in the next window, even when the first was up to a minute slower in transit than
 * the 11th; at exactly 60 s a first list a few ms slower than the 11th would close the connection.
 */
export const ALLOW_EVERY_MS = 66_000;
/** What changed: a new connection (`hello`), a reload (the pins), or the listings or the table of nodes. */
export type AllowWhy = 'hello' | 'reload' | 'listed';
/** The allow list last sent on this connection, as JSON, and when. */
export interface AllowSent {
  json: string;
  at: number;
}

/**
 * When the allow list `list` goes to the hub, or undefined: nothing to send. After `hello`, at once, whatever went
 * before (a new connection, as today). Otherwise only a list that differs from the last one sent: a node in no
 * organisation (`inOrg` false) sends a reload's at once, exactly as today; a node in an organisation sends any change
 * — of its pins, member nodes or listed nodes — at most once every `ALLOW_EVERY_MS`: at once when the last went that
 * long ago, else that long after it. The caller keeps one timer for a later time and asks again when it fires, with
 * `listed`: so a timer sends only a list that still differs, and nothing ever runs on a timer when nothing changed.
 */
export function allowAt(list: readonly string[], why: AllowWhy, sent: AllowSent | undefined, now: number, inOrg: boolean): number | undefined {
  if (why === 'hello') return now;
  if (sent && JSON.stringify(list) === sent.json) return undefined;
  if (!sent || (why === 'reload' && !inOrg)) return now;
  return Math.max(now, sent.at + ALLOW_EVERY_MS);
}
