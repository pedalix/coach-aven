// Nodes of an organisation, for the tests of the link (OpenSpec `node-login`: src/messaging/link.test.ts and
// nodes.test.ts). Each node has its own key file, holds organisations with an admission their real keys signed
// (src/fixtures/org/orgs.ts), signs people in at fake providers whose keys are made at each run
// (src/fixtures/org/provider.ts), and keeps what the link hands back (the table of nodes, the seen ids). Proofs are
// verified by block 2's real `personBy`; envelopes are sealed and opened by seal.ts as on the wire. All names are
// fictional.
import { personBy } from '../../org/proof.js';
import type { OrgEntry } from '../../org/entry.js';
import { takes } from '../../org/admission.js';
import { providerAt, testOrg, type TestOrg } from '../org/orgs.js';
import { fakeProvider, renewed, signInProof, type FakeProvider } from '../org/provider.js';
import { generateKeyFile, seal, type KeyFile } from '../../messaging/seal.js';
import { admit, answered, decide, introduction, linkSealed, type Decided, type Dropped, type Held, type LinkNode, type Outbound, type Outcome, type OwnSignIn, type Seams, type Seen, type Verify } from '../../messaging/link.js';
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
const byIssuer = (issuer: string | undefined): FakeProvider => Object.values(providers).find((p) => p.issuer === issuer)!;
const made = new Map<string, TestOrg>();
/** The organisation `o` whose entry names provider `pr`, the same at each call: `orgFor('bluefin', 'idpEve')` is another organisation that calls itself bluefin. */
export function orgFor(o: string, pr: keyof typeof providers): TestOrg {
  const k = `${o}/${pr}`;
  if (!made.has(k)) made.set(k, testOrg(o, providerAt(providers[pr].issuer)));
  return made.get(k)!;
}

/** A sign-in a machine holds: what its asks carry, and when it ends. */
export type MachineSignIn = OwnSignIn & { until: number };
/** A node, as the link reads it, and what it keeps between calls. */
export interface Machine extends LinkNode {
  keys: KeyFile;
  orgs: Record<string, Held>;
  /** Everybody's here; `asking` gives the link the one whose ask it is. */
  signIns: MachineSignIn[];
  peers: Peers;
  listings: Listings;
  nodes: NodeTable;
  seen: Seen;
}

export const machine = (name: string, keys: KeyFile = generateKeyFile()): Machine =>
  ({ name, keys, orgs: {}, signIns: [], peers: {}, listings: {}, nodes: {}, seen: {} });
/** A machine as its code names it. */
export const codeOf = (m: Pick<Machine, 'name' | 'keys'>): { name: string; key: string } => ({ name: m.name, key: m.keys.signing.public });

/** The node holds the organisation, with an admission its key signed for it (or for another node, which a rogue shows); its id. */
export function join(m: Machine, org: TestOrg, admission = org.admit(codeOf(m))): string {
  m.orgs = { ...m.orgs, [org.name]: { id: org.id, entry: org.entry, admission } };
  return org.id;
}
/** The node heard an entry, and keeps it when it is newer. */
export function take(m: Machine, entry: OrgEntry): boolean {
  const h = m.orgs[entry.name];
  if (!h || !takes(h.entry, entry)) return false;
  m.orgs = { ...m.orgs, [entry.name]: { ...h, entry } };
  return true;
}
/** The node leaves `org`: the pin and its sign-ins go, the table stays (D7). */
export function leave(m: Machine, org: string): void {
  const id = m.orgs[org]?.id;
  m.orgs = Object.fromEntries(Object.entries(m.orgs).filter(([n]) => n !== org));
  m.signIns = m.signIns.filter((s) => s.org !== id);
  m.listings = Object.fromEntries(Object.entries(m.listings).filter(([o]) => o !== id));
}

export const emailOf = (person: string, org: string): string => `${person}@${org}.example`;

/** `person` signs in on the node at `at`, under the entry it holds of `org`, at that entry's provider, as `<person>@<org>.example` unless `email` says otherwise. */
export async function signIn(m: Machine, org: string, person: string, at: number, groups?: string[], email = emailOf(person, org)): Promise<MachineSignIn> {
  const { entry, id } = m.orgs[org]!;
  const proof = await signInProof({ provider: byIssuer(entry.issuer), entry, nodeKey: m.keys.signing.public, email, at, ...(groups ? { groups } : {}) });
  const s: MachineSignIn = { org: id, person: email, until: at + entry.signInHours! * H, proof: proof as unknown as Record<string, unknown> };
  m.signIns = [...m.signIns, s];
  return s;
}
/** A refresh of the sign-in `s` at `at`: the provider's newest token beside the first, the end moved on. */
export function renew(m: Machine, s: MachineSignIn, at: number): MachineSignIn {
  const { entry } = Object.values(m.orgs).find((o) => o.id === s.org)!;
  const next: MachineSignIn = { ...s, until: at + entry.signInHours! * H, proof: renewed(byIssuer(entry.issuer), s.proof as unknown as Proof, at) as unknown as Record<string, unknown> };
  m.signIns = m.signIns.map((x) => (x === s ? next : x));
  return next;
}
/** The node as the link reads it for an ask of `person` (their proven e-mail), or of nobody, at `now`: only that person's sign-ins still in force. */
export const asking = (m: Machine, person: string | undefined, now: number): LinkNode => ({ ...m, signIns: m.signIns.filter((s) => s.person === person && s.until > now) });

/** A node as the hub lists it, listed at `since`. */
export const listing = (m: Machine, since: number): ListedNode => ({ name: m.name, sign: m.keys.signing.public, box: m.keys.encryption.public, since: new Date(since).toISOString() });
/** The hub sends its list under `org` to the nodes listed there. */
export function hubLists(org: string, nodes: readonly ListedNode[], ...to: Machine[]): void {
  for (const m of to) m.listings = heardListed(m.listings, { org, nodes }, Object.values(m.orgs).map((o) => o.id));
}

/** Block 2's verification as a node runs it: under the entry it holds, with the fake providers' keys. */
export const verify: Verify = async (proof, { entry, presenterKey }, now) => {
  const r = await personBy(proof, { entry, presenterKey, keys: async (e) => byIssuer(e.issuer).keyMap(), now });
  return r.ok ? r.signIn : undefined;
};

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
export const introductionsOnly = (): Seams => ({
  verify,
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
export function hear(m: Machine, wire: WireEnvelope, pending: { id: string; to: string; org: string; deadline: number }, now: number): Outcome | undefined {
  const r = answered(wire, pending, m, now);
  if (r) m.nodes = r.nodes;
  return r?.outcome;
}

/** `from` introduces itself to `to` in the organisation it holds as `org` at `now`; `to` answers; `from` hears the answer. */
export async function meet(from: Machine, to: Machine, org: string, now: number): Promise<{ answer: Decided; outcome: Outcome | undefined }> {
  const out = introduction(to.name, org, from, now);
  if (!out) throw new Error(`${from.name} has nothing to introduce itself with to ${to.name}`);
  const wire = sealDo(from, out);
  const answer = await receive(to, wire, introductionsOnly(), now);
  if ('drop' in answer) throw new Error(`${to.name} dropped the introduction: ${answer.drop}`);
  const d = answer as Decided;
  return { answer: d, outcome: hear(from, sealReply(to, d), { id: wire.id, to: to.name, org: from.orgs[org]!.id, deadline: now + 10 * MIN }, now) };
}
