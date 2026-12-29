// The link between nodes of an organisation (OpenSpec `node-login`, design D7 to D11): one envelope for every ask,
// and one order of checks on the node that receives it. Pure: no file, no clock (the time is an argument), no state
// of its own; the seen ids and the table of nodes come in and go out, and the caller keeps them (`state.json`). The
// decisions that are not the link's come in as functions: whom a proof names (`personBy`, `src/org/proof.ts`), and
// block 3's check and record (`allowed`, `src/rules.ts`; `recordLine`, `src/record.ts`). An admission it checks itself
// (`isMember`, `src/org/admission.ts`: pure, over the entry this node holds). A newer entry an envelope carries is the
// caller's to keep before it hands the envelope on: whoever carried it, the organisation signed it (D16).
//
// The receiver's order (D9), cheap checks first, so a flood costs a signature check each:
//   1. the envelope comes from another node to this one (never under this node's own name: the model's
//      `a.from != a.to`), opens with the member node's keys, or the listing's (`peers.ts`), and, unless its sender is
//      pinned, is made in the name of an organisation that lists it or in which the table keeps it: else dropped;
//   2. its deadline has not passed by this node's clock, and lies within the bot's task expiry: else dropped;
//   3. its id was not seen, and is written down before anything is acted on: else dropped;
//   4. this node holds the organisation the ask is made in: else `refused: not a member`;
//   5. the sender is a member node there, by the table of nodes or by the admission this envelope carries, and the
//      organisation did not remove the key that signed it: else `refused: not a member`. Then the ask's proof, where it
//      carries one, names its person; one that does not verify names nobody, and the rules decide without a person;
//   6. the thing is on this node, and the session named runs on the sender: else `refused: not allowed`;
//   7. the check, then the act and the record: `ok`, or `refused: not allowed` by the check; the act itself may refuse
//      `not allowed` with one sentence for the asker, `not approved` or `too large`.
// Steps 1 to 3 are `admit`, synchronous, so the caller writes the seen id before anything awaits; 4 and 5 are
// `member` and `proven` (a question, D14, stops there); 4 to 7 are `decide`. Steps 2 and 3 are the link's own `do` and the
// question's: an agent message keeps its task's deadline and seen ids (D10), and an answer is matched to what asked it.
//
// Once, by a deadline, no retries (D10): an id is kept until its deadline, and a deadline beyond the task expiry is
// refused, which bounds what is kept; a redelivery after the deadline fails step 2. Answers say little (D11): `ok`
// with a result, or `refused` with one of four reasons, a missing thing and a missing rule alike. The asker uses an
// answer only from a member node.
import { parseRule, parseThing, type Ask, type Edit, type Verdict } from '../rules.js';
import { entryFrom, isMember as admitted, parseAdmission, type Admission } from '../org/admission.js';
import { ownerOf } from '../org/owner.js';
import { hasProvider, type OrgEntry } from '../org/entry.js';
import { noProvider, type Proven, type SignIn } from '../org/proof.js';
import { TASK_EXPIRY_MS } from './expiry.js';
import { counted, isMember, type HeldOrg, type NodeTable } from './nodes.js';
import { heardIn, isPinned, openingKeys, sealBox, type Known, type Listings, type Peers } from './peers.js';
import { domainClaimOk, parseNodeThing, parseSealed, type Payload, type Sealed, type WireAsk, type WireEdit, type WireEnvelope } from './protocol.js';
import { open, type KeyFile, type PeerKey } from './seal.js';

/** A `do`'s deadline by default (D10). */
export const DO_MS = 2 * 60_000;
/**
 * The clock skew a sender allows for (the hub's warning threshold, `hubclient.ts` `SKEW_WARN_MS`): a deadline it
 * writes stays this far inside the task expiry, so a receiver whose clock is behind does not drop it as too far.
 */
export const SKEW_MS = 30_000;
/** An introduction's deadline (D10). */
export const INTRODUCTION_MS = 10 * 60_000;
/** The most an ask's input or an answer's result may weigh, as JSON (D11, the agent messages' `MAX_TEXT`). */
export const MAX_CONTENT = 256 * 1024;
/** The link has no agents: both ends of a `do` and a `done` are `link`, and its task is the ask's id. */
export const LINK_AGENT = 'link';

/**
 * A refusal's reasons (D11), no more: nobody maps a node by asking. `not approved` is the holder's answer to a call
 * of a tool it holds risky that names nobody who approved (`shared-tools` D11): the check let the call through, so
 * it tells the asker nothing the rules did not open to it.
 */
export type Refusal = 'not a member' | 'not allowed' | 'not approved' | 'too large';
const REFUSALS: readonly string[] = ['not a member', 'not allowed', 'not approved', 'too large'] satisfies Refusal[];
/** The longest sentence a refusal carries. */
export const WHY_MAX = 500;
/**
 * What a `done` carries, as its `message`. `why` is one sentence for the asker, from the ACT alone: what the node
 * tells somebody its check let through (a change that no longer fits: "the slug is not available on `vm`",
 * `chat-write-path` D15). A refusal before the check, or by it, never carries one.
 */
export type Answer = { ok: true; result?: unknown } | { ok: false; refused: Refusal; why?: string };
const sentence = (x: unknown): string | undefined => (typeof x === 'string' && x.trim() !== '' ? x.trim().split('\n', 1)[0]!.slice(0, WHY_MAX) : undefined);
/**
 * What an answer may say (D11), whatever the act handed back: `ok` and its result and nothing beside, or one of the
 * four reasons, any other (`no such tool: …`, from code or data the type does not hold) said as `not allowed`, with
 * the act's one sentence when it gave one.
 */
function said(a: Answer): Answer {
  if (a.ok === true) return a.result === undefined ? { ok: true } : { ok: true, result: a.result };
  const why = sentence(a.why);
  return { ok: false, refused: REFUSALS.includes(a.refused) ? a.refused : 'not allowed', ...(why ? { why } : {}) };
}

/** An organisation this node holds, as the link reads it: its id, the newest entry held, and this node's own admission. */
export interface Held extends HeldOrg {
  owners?: import('../org/owner.js').Owners;
  entry: OrgEntry;
  admission: Admission;
}
/** The sign-in here of the person an envelope is for, in one organisation: their proven e-mail, and the proof as it travels. */
export interface OwnSignIn {
  org: string;
  person: string;
  proof: Record<string, unknown>;
}

/** What the link reads of this node: given at each call, never kept here. */
export interface LinkNode {
  /** Its name on the hub. */
  name: string;
  keys: KeyFile;
  /** The organisations it holds, by name. */
  orgs: Readonly<Record<string, Held>>;
  /** The sign-ins in force of whom the envelope is for, at most one per organisation; none where it is for nobody, or for somebody not signed in here. */
  signIns: readonly OwnSignIn[];
  peers: Peers;
  listings: Listings;
  nodes: NodeTable;
}
/** This node was removed from an organisation it holds, and knows it: it sends no ask there. */
export const removedHere = (node: Pick<LinkNode, 'keys'>, org: HeldOrg): boolean => org.entry.removed.includes(node.keys.signing.public);

/**
 * Whom the proof of an ask names (`personBy`), with the providers' keys bound by the caller, under the entry this node
 * holds of the organisation; undefined: nobody. Throws where nothing can tell now (the provider's keys cannot be read):
 * the ask is then left without an answer, since a refusal would say something about the asker.
 */
export type Verify = (proof: Record<string, unknown>, o: { entry: OrgEntry; presenterKey: string }, now: number) => Promise<SignIn | undefined>;
/** What the receiver plugs in for steps 5 and 7. */
export interface Seams {
  verify: Verify;
  /**
   * Block 3's check with this node's rules and facts, as the model's `deliver` has it: `allowed`, `fits` for every ask
   * (an edit fits only a change), and a risky call only with its approver named. In it what the ask showed (`p`: its
   * node is a member node of that organisation, and whom its proof names) is the only word about the asking node.
   */
  check: (a: Ask, p: Proven) => Verdict;
  /**
   * Does what the check let through, with what the ask carried beyond its thing (`input`: a call's function and
   * arguments, a change the kernel has no edit for). It may still refuse: `not allowed` (a thing that a rule on what
   * holds it covers, and that is not there; a change that does not fit, with its sentence), `not approved`, `too large`.
   * `deadline` is the ask's own (ms): whoever acts stops waiting before it, since the asker reads `no answer` at it.
   */
  act: (a: Ask, p: Proven, input?: unknown, deadline?: number) => Promise<Answer>;
  /**
   * Block 3's record (`recordLine` with `via: 'link'`): one line for every ask of a member node this node acted on or
   * refused — at step 6, at the check, or by the act, one that threw included; `why` is the act's sentence, or the
   * first line of what it threw. An envelope refused `not a member` is no ask of the organisation and leaves no
   * line: a stranger's flood costs a signature check, not a disk.
   */
  record: (a: Ask, v: Verdict, why?: string) => void;
  /** The clock, read again once the proof has verified (that may have waited for a provider's keys); absent: the time of admission. */
  now?: () => number;
}

const known = (n: LinkNode): Known => ({ peers: n.peers, listings: n.listings, nodes: n.nodes, held: Object.values(n.orgs).map((o) => o.id) });
const size = (x: unknown): number => (x === undefined ? 0 : (JSON.stringify(x)?.length ?? 0));
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const heldBy = (n: LinkNode, id: string | undefined): { name: string; org: Held } | undefined => {
  const hit = Object.entries(n.orgs).find(([, o]) => o.id === id);
  return hit && { name: hit[0], org: hit[1] };
};

// ── the receiver ───────────────────────────────────────────────────────────────────────────────────

/** Why an envelope is dropped, unanswered; `an answer` is a `done`, which `answered` takes, not the receiver. */
export type Drop = 'bad signature' | 'decrypt failed' | 'malformed' | 'not heard' | 'too large' | 'too late' | 'too far' | 'seen' | 'an answer';
export type Dropped = { ok: false; drop: Drop };
export interface Opened {
  ok: true;
  from: string;
  /** The envelope's id, which its signature covers: the ask's id. */
  id: string;
  /** The key that signed it, with its box. */
  signer: PeerKey;
  /** That key is pinned for the sender in `hub.peers.json`. */
  pinned: boolean;
  sealed: Sealed;
}
/** Seen ids: `<sender>/<envelope id>` → the deadline (ms) they are kept until. */
export type Seen = Readonly<Record<string, number>>;

const dropped = (drop: Drop): Dropped => ({ ok: false, drop });

/**
 * Step 1, for every envelope from another node: one addressed to this node and not under its own name (a hub that
 * lists a key under this node's name gets nothing opened with it: an ask from this node's name would be decided as
 * this node's own), opened with the keys `peers.ts` gives for its sender, trying each, so the key that signed it is
 * known; then its sealed content, a domain of its sender's, and, unless the sender is pinned, the name of an
 * organisation that lists it or in which the table keeps it (`heardIn`).
 */
export function opening(wire: WireEnvelope, node: LinkNode, now: number): Opened | Dropped {
  if (wire.from === node.name || wire.to !== node.name) return dropped('malformed');
  const at = new Date(now);
  for (const key of openingKeys(wire.from, known(node), at)) {
    const r = open(wire, { senderKeys: [key], own: node.keys, now: at });
    if (!r.ok && r.reason === 'bad_signature') continue;
    if (!r.ok) return dropped(r.reason === 'decrypt_failed' ? 'decrypt failed' : 'malformed');
    const sealed = parseSealed(r.content);
    if (!sealed || !domainClaimOk(sealed.payload.domain, wire.from)) return dropped('malformed');
    if (!heardIn(wire.from, sealed.payload.org, known(node))) return dropped('not heard');
    return { ok: true, from: wire.from, id: wire.id, signer: key, pinned: isPinned(node.peers, wire.from), sealed };
  }
  return dropped('bad signature');
}

/** A `do`'s or a question's deadline: its ask's; an introduction (a `do` without an ask), or a question, carries its own as `message.deadline`. */
function deadlineOf(s: Sealed): number | undefined {
  if (s.payload.ask) return s.payload.ask.deadline;
  const d = obj(s.payload.message) ? s.payload.message.deadline : undefined;
  return typeof d === 'number' && Number.isInteger(d) && d >= 0 ? d : undefined;
}

/** Pure: the seen ids still before their deadline, and one more. */
export const remember = (seen: Seen, key: string, deadline: number, now: number): Seen => ({
  ...Object.fromEntries(Object.entries(seen).filter(([, d]) => d > now)),
  [key]: deadline,
});

/**
 * Steps 1 to 3, synchronous: the opened envelope and the seen ids to write BEFORE acting, or why it is dropped.
 * Steps 2 and 3 are for the link's `do` (its deadline the ask's `ask.deadline`, an introduction's `message.deadline`)
 * and for the question of D14 (`agents`, its deadline `message.deadline`): one without a deadline is malformed. Every
 * other envelope made in an organisation passes on step 1, the seen ids unchanged, for its caller to run `member`
 * (steps 4 and 5): an agent message (`ask`, `answer`, `cancel`) keeps its task's deadline and its task's seen ids
 * (D10), and `cards` answers a question this node put. A `done` answers this node's `do`: `answered` takes it, so here
 * it is dropped as `an answer`, and never answered in turn. In no organisation's name only a pinned peer passes step
 * 1, and passes as today, the seen ids unchanged — but for a `do` or a `done`, which nothing sends outside an
 * organisation and which would be answered again at each redelivery: `not heard`.
 */
export function admit(wire: WireEnvelope, node: LinkNode, seen: Seen, now: number): (Opened & { seen: Seen }) | Dropped {
  const o = opening(wire, node, now);
  if (!o.ok) return o;
  const { method, payload } = o.sealed;
  if (payload.org === undefined) return method === 'do' || method === 'done' ? dropped('not heard') : { ...o, seen };
  if (method === 'done') return dropped('an answer');
  if (method !== 'do' && method !== 'agents') return { ...o, seen };
  const deadline = deadlineOf(o.sealed);
  if (deadline === undefined) return dropped('malformed');
  if (size(payload.ask?.input) > MAX_CONTENT) return dropped('too large');
  if (deadline <= now) return dropped('too late');
  if (deadline > now + TASK_EXPIRY_MS) return dropped('too far');
  const key = `${o.from}/${o.id}`;
  if (Object.hasOwn(seen, key)) return dropped('seen');
  return { ...o, seen: remember(seen, key, deadline, now) };
}

/**
 * Steps 4 and 5: this node holds the organisation the envelope is made in, and its sender is a member node there, by
 * the table of nodes or by the admission the envelope carries, which names the name it came from and the key that
 * signed it. The table keeps it (`nodes.ts`), with the box key it carries; a name the table keeps with another key is
 * no member node, whatever it shows.
 */
export function member(o: Opened, node: LinkNode, now: number): { ok: true; org: string; entry: OrgEntry; nodes: NodeTable } | { ok: false } {
  const { payload } = o.sealed;
  const h = heldBy(node, payload.org);
  if (!h) return { ok: false };
  const shown = parseAdmission(payload.admission);
  const byTable = isMember(node.nodes, o.from, h.org) && node.nodes[o.from]!.sign === o.signer.sign;
  if (!byTable && !(shown && admitted(shown, { name: o.from, key: o.signer.sign }, h.org.entry))) return { ok: false };
  const nodes = counted(node.nodes, { name: o.from, sign: o.signer.sign, box: payload.box ?? o.signer.box, org: h.org.id, now, pinned: o.pinned });
  return nodes ? { ok: true, org: h.name, entry: h.org.entry, nodes } : { ok: false };
}
/** What a member node's envelope shows the node that decides it: the organisation, and its person, where it carries a proof that verifies. */
export async function proven(o: Opened, m: { org: string; entry: OrgEntry }, verify: Verify, now: number): Promise<Proven> {
  const { proof } = o.sealed.payload;
  const signIn = proof && (await verify(proof, { entry: m.entry, presenterKey: o.signer.sign }, now));
  return { org: m.org, ...(signIn ? { signIn } : {}) };
}
/** The entry an envelope carries, where it reads as one: for the caller, which keeps a newer one before anything else is decided. */
export const entryIn = (o: Opened): OrgEntry | undefined => (o.sealed.payload.entry === undefined ? undefined : entryFrom(o.sealed.payload.entry));

/** A change's edit, in the receiver's own text form: a rule's `<who> <verb> <what>` and its end, or a tool. */
function editOf(e: WireEdit, now: number): Edit | undefined {
  if ('undoLast' in e) return { undoLast: true };
  if ('addTool' in e || 'removeTool' in e) {
    const t = parseThing('addTool' in e ? e.addTool : e.removeTool);
    if ('error' in t || t.kind !== 'tool') return undefined;
    return 'addTool' in e ? { addTool: t } : { removeTool: t };
  }
  const w = 'allow' in e ? e.allow : e.revoke;
  const r = parseRule(w.rule, now, 'UTC');
  if ('error' in r) return undefined;
  const rule = w.until === undefined ? r : { ...r, until: w.until };
  return 'allow' in e ? { allow: rule } : { revoke: rule };
}

/**
 * The kernel's ask, and step 6 (`ours`): the thing is on this node, the session runs on the sender, and a change's edit
 * reads. Undefined only for a thing that does not read, which the wire's parser already refused.
 */
function kernelAsk(o: Opened, w: WireAsk, org: string, here: string, now: number): { ask: Ask; ours: boolean } | undefined {
  const on = parseNodeThing(w.on);
  if (!on) return undefined;
  const edit = w.edit === undefined ? undefined : editOf(w.edit, now);
  const ask: Ask = {
    id: o.id, from: o.from, org, act: w.act, on: { kind: on.kind, name: on.name, node: on.node },
    ...(w.person !== undefined ? { person: w.person } : {}),
    ...(w.session ? { session: w.session } : {}),
    ...(edit ? { edit } : {}),
    ...(w.speaker !== undefined ? { speaker: w.speaker } : {}),
    ...(w.approver !== undefined ? { approver: w.approver } : {}),
  };
  const ours = on.node === here && (w.session?.node === undefined || w.session.node === o.from) && (w.edit === undefined || edit !== undefined);
  return { ask, ours };
}

/** The answer to an admitted `do`, to seal (the caller draws its envelope id) for `to` with `box`; the table of nodes after the ask. */
export interface Decided {
  reply: { to: string; box: string; sealed: Sealed };
  nodes: NodeTable;
}

/**
 * Steps 4 to 7 for an admitted `do`. A member node's introduction (a `do` without an ask) is answered `ok`, with this
 * node's own admission and the newest entry it holds; a node that is no member node reads `not a member` and that
 * entry, from which a removed one learns why, and no admission. An ask goes through step 6, the check, the act and the
 * record, one line whatever the outcome; its answer says only what D11 lets it say (`said`). An act that throws is
 * recorded refused and leaves the ask without an answer; so does, without a line, an ask whose deadline passed while
 * its proof was verified.
 */
export async function decide(o: Opened, node: LinkNode, seams: Seams, now: number): Promise<Decided> {
  const m = member(o, node, now);
  const nodes = m.ok ? m.nodes : node.nodes;
  const org = o.sealed.payload.org;
  const held = heldBy(node, org)?.org;
  const reply = (answer: Answer, shows: Pick<Payload, 'admission' | 'entry'> = {}): Decided => {
    const box = sealBox(o.from, { ...known(node), nodes }, new Date(now)) ?? o.signer.box;
    const payload: Payload = { domain: node.name, marks: {}, depth: 0, ...(org !== undefined ? { org } : {}), box: node.keys.encryption.public, ...shows, message: answer };
    return { nodes, reply: { to: o.from, box, sealed: linkSealed('done', o.id, payload) } };
  };
  if (!m.ok) return reply({ ok: false, refused: 'not a member' }, held ? { entry: { ...held.entry } } : {});
  const w = o.sealed.payload.ask;
  if (!w) return o.sealed.method === 'do' ? reply({ ok: true }, shown(held!)) : reply({ ok: false, refused: 'not allowed' });
  const k = kernelAsk(o, w, m.org, node.name, now);
  if (!k) return reply({ ok: false, refused: 'not allowed' });
  const p = await proven(o, m, seams.verify, now);
  // The proof's verification may have waited for a provider's keys. An ask whose deadline passed meanwhile is the one
  // that arrives too late (`admit`): not acted on, not answered, no line; its asker read `no answer` at the deadline.
  if (w.deadline <= (seams.now?.() ?? now)) throw new Error('too late: its deadline passed while its proof was verified');
  const refuse = (v: Verdict): Decided => {
    seams.record(k.ask, v);
    return reply({ ok: false, refused: 'not allowed' });
  };
  if (!k.ours) return refuse({ ok: false });
  // An owner claim is consumed only here, after signature, membership, replay and deadline checks.
  // Never let an unrecognised claim fall back to a node rule or an arbitrary ask kind.
  const input = w.input as {webOwner?: unknown; personal?: {op?:unknown;project?:unknown;issuer?:unknown;subject?:unknown}} | undefined;
  if (input?.webOwner !== undefined) {
    const row = held && ownerOf(held, {name:o.from,key:o.signer.sign});
    const r = input.personal;
    if (!row || row.generation !== input.webOwner || w.act!=='open' || k.ask.on.kind!=='project' ||
        w.session || w.edit || w.person!==undefined || w.speaker!==undefined || w.approver!==undefined || o.sealed.payload.proof ||
        !r || r.project!==k.ask.on.name || r.issuer!==undefined || r.subject!==undefined ||
        typeof r.op!=='string' || !['info','activity','read','post','file','press','ensemble'].includes(r.op)) return refuse({ok:false});
    k.ask.person = k.ask.speaker = row.person;
    p.webOwner = row;
  }
  const v = seams.check(k.ask, p);
  if (!v.ok) return refuse(v);
  let done: Answer;
  try {
    done = said(await seams.act(k.ask, p, w.input, w.deadline));
  } catch (e) {
    seams.record(k.ask, { ok: false }, sentence(e instanceof Error ? e.message : String(e)));
    throw e;
  }
  if (done.ok) seams.record(k.ask, v);
  else seams.record(k.ask, { ok: false }, done.why ?? (done.refused === 'not allowed' ? undefined : done.refused));
  return reply(done.ok && size(done.result) > MAX_CONTENT ? { ok: false, refused: 'too large' } : done);
}

// ── the sender ─────────────────────────────────────────────────────────────────────────────────────

/** What an introduction and the answer to one carry (D16): this node's admission, and the newest entry it holds. */
const shown = (org: Held, member = true): Pick<Payload, 'admission' | 'entry' | 'owners'> => ({
  ...(member && org.owners ? {owners:org.owners} : {}), admission: { ...org.admission }, entry: { ...org.entry } });

/** The seal of a `do` or a `done`. */
export const linkSealed = (method: 'do' | 'done', task: string, payload: Payload): Sealed => ({ from: LINK_AGENT, to: LINK_AGENT, method, task, payload });

/** An ask to send. */
export interface Outgoing {
  /** The ask without its deadline; its thing names the other node (`<kind>:<node>/<name>`). */
  ask: Omit<WireAsk, 'deadline'>;
  /**
   * The organisation it is made in, by name: a session's, its project's (`''`: none); a person's, the one `--org`
   * names, or none given: the one the person is signed in to here that the other node is in too.
   */
  org?: string;
  /** An agent message: sent to a node the hub shows offline (it waits in the outbox), and its deadline is its task's. */
  message?: boolean;
  /** Its deadline (ms); two minutes from now by default; never later than the task expiry, less `SKEW_MS`, from now. */
  deadline?: number;
}
/** What the asker is told when nothing is sent, with the sentence that says why. */
export type Unsent = { unsent: 'not a member' | 'no answer' | 'too large' | 'signed out' | 'which organisation' | 'no organisation'; why: string };
/** An envelope to seal for `to` with `box`: its payload; the caller draws its id, which is the ask's. */
export interface Outbound {
  to: string;
  box: string;
  payload: Payload;
}
/** Decided here; nothing sent; or the ask. */
export type Prepared = { here: true } | Unsent | { send: Outbound };

const unsent = (u: Unsent['unsent'], why: string): Unsent => ({ unsent: u, why });
/** The other node is in that organisation as far as this node knows: counted there, or listed there. */
const knows = (node: LinkNode, to: string, org: string): boolean =>
  (Object.hasOwn(node.nodes, to) && node.nodes[to]!.orgs.includes(org)) || (Object.hasOwn(node.listings, org) && node.listings[org]!.some((n) => n.name === to));
/** Why a person's ask is not sent: they are not signed in here, where somebody can be. */
const signedOut = (node: LinkNode, name: string): Unsent => unsent('signed out', hasProvider(node.orgs[name]!.entry) ? `run \`aven login ${name}\`` : noProvider(name));

const signInFor = (node: LinkNode, org: HeldOrg): OwnSignIn | undefined => node.signIns.find((s) => s.org === org.id);

/**
 * A person's change of the configuration in an organisation that names no identity provider is this node's word: nobody signs in there, so
 * it goes without a sign-in, and the other node lets it in only by a rule that names nodes (`nodes:<org>`). Where the
 * organisation names a provider, a person's change is theirs alone, proven.
 */
const nodesWord = (out: Outgoing, node: LinkNode, name: string): boolean => {
  const e = out.ask.edit;
  // The configuration alone: a tool plugged in or taken out, an undo, a project to add (its edit is the input). A
  // rule of another node is not written on a node's word.
  const config = e === undefined || 'addTool' in e || 'removeTool' in e || 'undoLast' in e;
  return out.ask.act === 'change' && config && !out.ask.session && !hasProvider(node.orgs[name]!.entry);
};

/** The organisation an ask is made in, by name, or why there is none. */
function organisation(out: Outgoing, to: string, node: LinkNode): string | Unsent {
  if (out.org === '') return unsent('no organisation', "the session's project is in no organisation, so it asks no other node anything");
  if (out.org !== undefined) return Object.hasOwn(node.orgs, out.org) ? out.org : unsent('no organisation', `this node does not hold ${out.org}`);
  const shared = Object.keys(node.orgs).filter((name) => knows(node, to, node.orgs[name]!.id));
  if (!shared.length) return unsent('not a member', `${to} is in no organisation with this node`);
  let signed = shared.filter((name) => signInFor(node, node.orgs[name]!));
  // Signed in nowhere the two share: a change goes as this node's word, where every organisation of theirs takes it
  // so. With one that names a provider among them the thing may be that one's, which nothing here says: the asker
  // signs in, or names the organisation.
  if (!signed.length && shared.every((name) => nodesWord(out, node, name))) signed = shared;
  if (!signed.length) return signedOut(node, shared.find((name) => hasProvider(node.orgs[name]!.entry)) ?? shared[0]!);
  if (signed.length > 1) return unsent('which organisation', `name one with --org: ${signed.join(', ')}`);
  return signed[0]!;
}

/**
 * An introduction to `to` in the organisation this node holds as `name` (D8): a `do` without an ask, its deadline ten
 * minutes away, with this node's admission and the newest entry it holds. Undefined when no key is known to seal to.
 */
export function introduction(to: string, name: string, node: LinkNode, now: number): Outbound | undefined {
  const org = Object.hasOwn(node.orgs, name) ? node.orgs[name]! : undefined;
  const box = sealBox(to, known(node), new Date(now));
  if (!org || !box) return undefined;
  return { to, box, payload: { domain: node.name, marks: {}, depth: 0, org: org.id, box: node.keys.encryption.public, ...shown(org, isMember(node.nodes,to,org)), message: { deadline: now + INTRODUCTION_MS } } };
}

/** What every envelope to a member node carries besides its own content. */
export type Carried = Pick<Payload, 'org' | 'box' | 'proof'>;
/**
 * Every envelope to a member node, an ask and the question of D14 (`agents`, `shared-tools`' `cards`) alike: in the
 * organisation this node holds as `name` and was not removed from, only to a member node there, sealed to the box the
 * table of nodes keeps for it. It carries the organisation's id, this node's box key, and the proof of whom it is for,
 * where they are signed in here (`node.signIns`). The caller puts `carry` into its own payload.
 */
export function toMember(to: string, name: string, node: LinkNode, now: number): Unsent | { box: string; carry: Carried } {
  const org = Object.hasOwn(node.orgs, name) ? node.orgs[name]! : undefined;
  if (!org) return unsent('no organisation', `this node does not hold ${name}`);
  if (removedHere(node, org)) return unsent('not a member', `this node was removed from ${name}`);
  const box = isMember(node.nodes, to, org) ? sealBox(to, known(node), new Date(now)) : undefined;
  if (!box) return unsent('not a member', `${to} is not a member node of ${name}`);
  const proof = signInFor(node, org)?.proof;
  return { box, carry: { org: org.id, box: node.keys.encryption.public, ...(proof ? { proof } : {}) } };
}

/**
 * The sending side (D7 to D10). An ask about a thing of this node is decided here and never sent. Otherwise it is made
 * in one organisation and goes as `toMember` says, a person's ask only while that person is signed in here, but for a
 * conversation's (`open project`) and for a change in an organisation without an identity provider (`nodesWord`). On the wire whom it is for is their proven e-mail where they are signed in here, else
 * a session's owner, or who writes in the conversation, as this node names them.
 * Never over 256 KiB, and, unless it is an agent message, never to a node the hub shows offline: that one ends at once
 * as `no answer`. Its deadline stays `SKEW_MS` inside the task expiry, which the
 * receiver's clock judges: one as far as the expiry (an agent message's, its task's) would be dropped as too far by
 * any receiver whose clock is behind.
 */
export function prepare(out: Outgoing, node: LinkNode, o: { online: readonly string[]; now: number }): Prepared {
  const thing = parseNodeThing(out.ask.on);
  if (!thing || thing.node === node.name) return { here: true };
  const to = thing.node;
  if (size(out.ask.input) > MAX_CONTENT) return unsent('too large', `what the ask carries is over ${MAX_CONTENT / 1024} KiB`);
  const name = organisation(out, to, node);
  if (typeof name !== 'string') return name;
  const signIn = signInFor(node, node.orgs[name]!);
  // A conversation's ask (node-chat D5) counts for this node, whoever writes: it goes without a sign-in, and the other
  // node lets it in only by a rule that names nodes.
  const conversation = out.ask.act === 'open' && thing.kind === 'project';
  if (!out.ask.session && !signIn && !conversation && !nodesWord(out, node, name)) return signedOut(node, name);
  const m = toMember(to, name, node, o.now);
  if ('unsent' in m) return m;
  if (!out.message && !o.online.includes(to)) return unsent('no answer', `${to} is offline`);
  const ask: WireAsk = { ...out.ask, ...(signIn ? { person: signIn.person } : {}), deadline: Math.min(out.deadline ?? o.now + DO_MS, o.now + TASK_EXPIRY_MS - SKEW_MS) };
  return { send: { to, box: m.box, payload: { domain: node.name, marks: {}, depth: 0, ...m.carry, ask } } };
}

/** An ask this node sent and waits on: its id, the node, the organisation's id, its deadline. */
export interface Pending {
  id: string;
  to: string;
  org: string;
  deadline: number;
}
/** How an ask ends for its asker (besides what was never sent, `Unsent`, and the hub's rejection). */
export type Outcome = { ok: true; result?: unknown } | { ended: `refused: ${Refusal}` | 'not a member' | 'no answer'; why?: string };

function parseAnswer(x: unknown): Answer | undefined {
  if (!obj(x)) return undefined;
  if (x.ok === true) return x.result === undefined ? { ok: true } : { ok: true, result: x.result };
  const r = x.refused;
  if (x.ok !== false || typeof r !== 'string' || !REFUSALS.includes(r)) return undefined;
  const why = sentence(x.why);
  return { ok: false, refused: r as Refusal, ...(why ? { why } : {}) };
}

/**
 * The asker's side of a `done`: undefined when it is no answer to `pending` (another sender, another ask, a bad
 * envelope) or is dropped on arrival (a result over 256 KiB); after the deadline, `no answer`. An answer is used only
 * from a member node, by the table or by the admission an introduction's answer carries, which the table then keeps;
 * from any other it ends `not a member`, its result unused.
 */
export function answered(wire: WireEnvelope, pending: Pending, node: LinkNode, now: number): { outcome: Outcome; nodes: NodeTable } | undefined {
  const o = opening(wire, node, now);
  if (!o.ok || o.from !== pending.to || o.sealed.method !== 'done' || o.sealed.task !== pending.id) return undefined;
  if (now >= pending.deadline) return { outcome: { ended: 'no answer' }, nodes: node.nodes };
  const answer = parseAnswer(o.sealed.payload.message);
  if (!answer || (answer.ok && size(answer.result) > MAX_CONTENT)) return undefined;
  const m = o.sealed.payload.org === pending.org ? member(o, node, now) : { ok: false as const };
  if (!m.ok) return { outcome: { ended: 'not a member' }, nodes: node.nodes };
  return { outcome: answer.ok ? answer : { ended: `refused: ${answer.refused}`, ...(answer.why ? { why: answer.why } : {}) }, nodes: m.nodes };
}
