// Nodes of an organisation, for the tests of the link (OpenSpec `node-login`: src/messaging/link.test.ts and
// nodes.test.ts). Each node has its own key file, pins entries, signs people in at fake providers whose keys are made
// at each run (src/fixtures/org/provider.ts), and keeps what the link hands back (the table of nodes, the seen ids).
// Proofs are verified by block 2's real `proven`; envelopes are sealed and opened by seal.ts as on the wire. All names
// are fictional.
import { proven } from '../../org/proof.js';
import { orgId, parseOrgEntry, type OrgEntry } from '../../org/entry.js';
import { fakeProvider, renewed, signInProof, type FakeProvider } from '../org/provider.js';
import { generateKeyFile, seal, type KeyFile } from '../../messaging/seal.js';
import { admit, answered, decide, introduction, linkSealed, type Decided, type Dropped, type LinkNode, type Outbound, type Outcome, type OwnSignIn, type Seams, type Seen, type Verify } from '../../messaging/link.js';
import { heardListed, type Listings, type Peers } from '../../messaging/peers.js';
import type { NodeTable } from '../../messaging/nodes.js';
import type { ListedNode, Sealed, WireEnvelope } from '../../messaging/protocol.js';
import type { Proof } from '../../org/proof.js';

export const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
export const MIN = 60_000;
export const H = 60 * MIN;

export const providers: Record<'idpBluefin' | 'idpHarbor' | 'idpEve', FakeProvider> = {
  idpBluefin: fakeProvider('https://id.bluefin.example'),
  idpHarbor: fakeProvider('https://id.harbor.example'),
  idpEve: fakeProvider('https://id.eve.example'),
};
const byIssuer = (issuer: string): FakeProvider => Object.values(providers).find((p) => p.issuer === issuer)!;
/** The entry that names provider `pr` for organisation `o`: its own, or what a lying directory serves under its name. */
export const entryFor = (o: string, pr: keyof typeof providers): OrgEntry =>
  parseOrgEntry({ name: o, issuer: providers[pr].issuer, clientId: 'aven-nodes', operators: 'operators' });

/** A node, as the link reads it, and what it keeps between calls. */
export interface Machine extends LinkNode {
  keys: KeyFile;
  orgs: Record<string, string>;
  signIns: OwnSignIn[];
  peers: Peers;
  listings: Listings;
  nodes: NodeTable;
  /** The entries it pinned. */
  pins: OrgEntry[];
  seen: Seen;
}

export const machine = (name: string, keys: KeyFile = generateKeyFile()): Machine =>
  ({ name, keys, orgs: {}, signIns: [], peers: {}, listings: {}, nodes: {}, pins: [], seen: {} });

/** The node pins `entry` (joins, or a rogue claims to), and holds its id. */
export async function join(m: Machine, entry: OrgEntry): Promise<string> {
  const id = await orgId(entry);
  m.pins = [...m.pins.filter((e) => e.name !== entry.name), entry];
  m.orgs = { ...m.orgs, [entry.name]: id };
  return id;
}
/** The node leaves `org`: the pin and its sign-ins go, the table stays (D7). */
export function leave(m: Machine, org: string): void {
  const id = m.orgs[org];
  m.pins = m.pins.filter((e) => e.name !== org);
  m.orgs = Object.fromEntries(Object.entries(m.orgs).filter(([n]) => n !== org));
  m.signIns = m.signIns.filter((s) => s.org !== id);
  m.listings = Object.fromEntries(Object.entries(m.listings).filter(([o]) => o !== id));
}

export const emailOf = (person: string, org: string): string => `${person}@${org}.example`;

/** `person` signs in on the node at `at`, under the entry it pinned for `org`, at that entry's provider, as `<person>@<org>.example` unless `email` says otherwise. */
export async function signIn(m: Machine, org: string, person: string, at: number, groups?: string[], email = emailOf(person, org)): Promise<OwnSignIn> {
  const entry = m.pins.find((e) => e.name === org)!;
  const proof = await signInProof({ provider: byIssuer(entry.issuer), entry, nodeKey: m.keys.signing.public, email, at, ...(groups ? { groups } : {}) });
  const s: OwnSignIn = { org: m.orgs[org]!, person: email, until: at + entry.signInHours * H, proof: proof as unknown as Record<string, unknown> };
  m.signIns = [...m.signIns, s];
  return s;
}
/** A refresh of the sign-in `s` at `at`: the provider's newest token beside the first, the end moved on. */
export function renew(m: Machine, s: OwnSignIn, at: number): OwnSignIn {
  const entry = m.pins.find((e) => m.orgs[e.name] === s.org)!;
  const next: OwnSignIn = { ...s, until: at + entry.signInHours * H, proof: renewed(byIssuer(entry.issuer), s.proof as unknown as Proof, at) as unknown as Record<string, unknown> };
  m.signIns = m.signIns.map((x) => (x === s ? next : x));
  return next;
}

/** A node as the hub lists it, listed at `since`. */
export const listing = (m: Machine, since: number): ListedNode => ({ name: m.name, sign: m.keys.signing.public, box: m.keys.encryption.public, since: new Date(since).toISOString() });
/** The hub sends its list under `org` to the nodes listed there. */
export function hubLists(org: string, nodes: readonly ListedNode[], ...to: Machine[]): void {
  for (const m of to) m.listings = heardListed(m.listings, { org, nodes }, Object.values(m.orgs));
}

/** Block 2's verification as the node runs it: under the entries it pinned, with the fake providers' keys. */
export const verifier = (m: Machine): Verify => (ask, now) => proven(ask, { pins: m.pins, keys: async (entry) => byIssuer(entry.issuer).keyMap(), now });

let serial = 0;
export const newId = (): string => (++serial).toString(16).padStart(24, '0');

/** An outbound `do` as `from` seals it: the envelope id is the ask's. */
export function sealDo(from: Machine, out: Outbound, id = newId()): WireEnvelope {
  return seal({ v: 2, id, from: from.name, to: out.to }, linkSealed('do', id, out.payload), { signing: from.keys.signing, recipientBox: out.box });
}
/** Any sealed content, from `from` to `to`, sealed to `box` and signed with `signing` (a hub or a rogue may sign with a key not its name's). */
export function sealAs(o: { from: string; to: string; box: string; signing: KeyFile['signing']; sealed: Sealed; id?: string }): WireEnvelope {
  return seal({ v: 2, id: o.id ?? newId(), from: o.from, to: o.to }, o.sealed, { signing: o.signing, recipientBox: o.box });
}
/** A node's answer, as it seals it. */
export const sealReply = (from: Machine, d: Decided): WireEnvelope =>
  sealAs({ from: from.name, to: d.reply.to, box: d.reply.box, signing: from.keys.signing, sealed: d.reply.sealed });

/** Seams that refuse every ask: for introductions, which never reach the check. */
export const introductionsOnly = (m: Machine): Seams => ({
  verify: verifier(m),
  check: () => ({ ok: false }),
  act: async () => ({ ok: false, refused: 'not allowed' }),
  record: () => {},
});

/** The receiver's whole order on node `m`: admit (the seen id written before acting), then decide; the table kept. */
export async function receive(m: Machine, wire: WireEnvelope, seams: Seams, now: number): Promise<Decided | Dropped> {
  const a = admit(wire, m, m.seen, now);
  if (!a.ok) return a;
  m.seen = a.seen;
  const d = await decide(a, m, seams, now);
  m.nodes = d.nodes;
  return d;
}

/** The asker's side of an answer to the ask `id` it sent to `to` in `org` with `deadline`; the table kept. */
export async function hear(m: Machine, wire: WireEnvelope, pending: { id: string; to: string; org: string; deadline: number }, now: number): Promise<Outcome | undefined> {
  const r = await answered(wire, pending, m, verifier(m), now);
  if (r) m.nodes = r.nodes;
  return r?.outcome;
}

/** `from` introduces itself to `to` in the organisation with id `org` at `now`; `to` answers; `from` hears the answer. */
export async function meet(from: Machine, to: Machine, org: string, now: number): Promise<{ answer: Decided; outcome: Outcome | undefined }> {
  const out = introduction(to.name, org, from, now);
  if (!out) throw new Error(`${from.name} has nothing to introduce itself with to ${to.name}`);
  const wire = sealDo(from, out);
  const answer = await receive(to, wire, introductionsOnly(to), now);
  if ('drop' in answer) throw new Error(`${to.name} dropped the introduction: ${answer.drop}`);
  const d = answer as Decided;
  return { answer: d, outcome: await hear(from, sealReply(to, d), { id: wire.id, to: to.name, org, deadline: now + 10 * MIN }, now) };
}
