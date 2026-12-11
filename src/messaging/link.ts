// The link between nodes of an organisation (OpenSpec `node-login`, design D7 to D11): one envelope for every ask,
// and one order of checks on the node that receives it. Pure: no file, no clock (the time is an argument), no state
// of its own; the seen ids and the table of nodes come in and go out, and the caller keeps them (`state.json`). The
// two decisions that are not the link's come in as functions: block 2's verification of a proof (`proven`,
// `src/org/proof.ts`) and block 3's check and record (`allowed`, `src/rules.ts`; `recordLine`, `src/record.ts`).
//
// The receiver's order (D9), cheap checks first, so a flood costs a signature check each:
//   1. the envelope comes from another node to this one (never under this node's own name: the model's
//      `a.from != a.to`), opens with the member node's keys, or the listing's (`peers.ts`), and, unless its sender is
//      pinned, is made in the name of an organisation that lists it or in which the table keeps it: else dropped;
//   2. its deadline has not passed by this node's clock, and lies within the bot's task expiry: else dropped;
//   3. its id was not seen, and is written down before anything is acted on: else dropped;
//   4. this node holds the organisation the ask is made in: else `refused: not a member`;
//   5. the proof verifies for it, bound to the key that signed the envelope: else `refused: not a member`;
//   6. the thing is on this node, and the session named runs on the sender: else `refused: not allowed`;
//   7. the check, then the act and the record: `ok`, or `refused: not allowed` by the check; the act itself may refuse
//      `not allowed` with one sentence for the asker, `not approved` or `too large`.
// Steps 1 to 3 are `admit`, synchronous, so the caller writes the seen id before anything awaits; 4 and 5 are
// `member` (a question, D14, stops there); 4 to 7 are `decide`. Steps 2 and 3 are the link's own `do` and the
// question's: an agent message keeps its task's deadline and seen ids (D10), and an answer is matched to what asked it.
//
// Once, by a deadline, no retries (D10): an id is kept until its deadline, and a deadline beyond the task expiry is
// refused, which bounds what is kept; a redelivery after the deadline fails step 2. Answers say little (D11): `ok`
// with a result, or `refused` with one of three reasons, a missing thing and a missing rule alike, and an answer
// carries the answerer's proof only to a member node. The asker uses an answer only from a member node.
import { parseRule, parseThing, type Ask, type Edit, type Verdict } from '../rules.js';
import type { Proven, proven } from '../org/proof.js';
import { TASK_EXPIRY_MS } from './expiry.js';
import { isMember, needsIntroduction, proved, type NodeTable } from './nodes.js';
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

/** One of this node's own sign-ins: the organisation's id, the person, when it ends (ms), and its proof as it travels. */
export interface OwnSignIn {
  org: string;
  person: string;
  until: number;
  proof: Record<string, unknown>;
}

/** What the link reads of this node: given at each call, never kept here. */
export interface LinkNode {
  /** Its name on the hub. */
  name: string;
  keys: KeyFile;
  /** The organisations it holds: name → id. */
  orgs: Readonly<Record<string, string>>;
  signIns: readonly OwnSignIn[];
  peers: Peers;
  listings: Listings;
  nodes: NodeTable;
}

/** Block 2's verification (`proven`), with this node's pins and the providers' keys bound by the caller. */
export type Verify = (ask: Parameters<typeof proven>[0], now: number) => ReturnType<typeof proven>;
/** What the receiver plugs in for steps 5 and 7. */
export interface Seams {
  verify: Verify;
  /**
   * Block 3's check with this node's rules and facts, as the model's `deliver` has it: `allowed`, `fits` for every ask
   * (an edit fits only a change), and a risky call only with its approver named. In it what the ask's proof proved
   * (`p`) is the only word about the asking node's sign-ins.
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

const known = (n: LinkNode): Known => ({ peers: n.peers, listings: n.listings, nodes: n.nodes, held: Object.values(n.orgs) });
const size = (x: unknown): number => (x === undefined ? 0 : (JSON.stringify(x)?.length ?? 0));
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
/** The proof of the sign-in that lasts longest: an answer, an introduction or a session's ask whose owner is not signed in here carries any one. */
const longest = (s: readonly OwnSignIn[]): OwnSignIn | undefined => s.reduce<OwnSignIn | undefined>((a, b) => (a && a.until >= b.until ? a : b), undefined);
const inForce = (n: LinkNode, org: string, now: number): OwnSignIn[] => n.signIns.filter((s) => s.org === org && s.until > now);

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
 * Steps 4 and 5: this node holds the organisation the envelope is made in, and its proof verifies there, bound to the
 * key that signed it. Then the sender is a member node, and the table of nodes keeps it (`nodes.ts`); a name the table
 * keeps with another key is no member node, whatever it proves.
 */
export async function member(o: Opened, node: LinkNode, verify: Verify, now: number): Promise<{ ok: true; proven: Proven; nodes: NodeTable } | { ok: false }> {
  const { org, proof, box } = o.sealed.payload;
  if (org === undefined || !Object.values(node.orgs).includes(org)) return { ok: false };
  const v = await verify({ org, proof, presenterKey: o.signer.sign }, now);
  if (!v.ok) return { ok: false };
  const nodes = proved(node.nodes, { name: o.from, sign: o.signer.sign, box: box ?? o.signer.box, org, until: v.proven.memberUntil, now, pinned: o.pinned });
  return nodes ? { ok: true, proven: v.proven, nodes } : { ok: false };
}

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

/** The answer to an admitted `do`, to seal (the caller draws its envelope id) for `to` with `box`; the table of nodes after the ask's proof. */
export interface Decided {
  reply: { to: string; box: string; sealed: Sealed };
  nodes: NodeTable;
}

/**
 * Steps 4 to 7 for an admitted `do`. A member node's introduction (a `do` without an ask) is answered `ok`; an ask goes
 * through step 6, the check, the act and the record, one line whatever the outcome. Every answer to a member node
 * carries this node's proof there, and no other answer does; it says only what D11 lets it say (`said`). An act that
 * throws is recorded refused and leaves the ask without an answer; so does, without a line, an ask whose deadline
 * passed while its proof was verified.
 */
export async function decide(o: Opened, node: LinkNode, seams: Seams, now: number): Promise<Decided> {
  const m = await member(o, node, seams.verify, now);
  const nodes = m.ok ? m.nodes : node.nodes;
  const org = o.sealed.payload.org;
  const reply = (answer: Answer): Decided => {
    const proof = m.ok && org !== undefined ? longest(inForce(node, org, now))?.proof : undefined;
    const box = sealBox(o.from, { ...known(node), nodes }, new Date(now)) ?? o.signer.box;
    const payload: Payload = { domain: node.name, marks: {}, depth: 0, ...(org !== undefined ? { org } : {}), box: node.keys.encryption.public, ...(proof ? { proof } : {}), message: answer };
    return { nodes, reply: { to: o.from, box, sealed: linkSealed('done', o.id, payload) } };
  };
  if (!m.ok) return reply({ ok: false, refused: 'not a member' });
  const w = o.sealed.payload.ask;
  if (!w) return reply(o.sealed.method === 'do' ? { ok: true } : { ok: false, refused: 'not allowed' });
  const k = kernelAsk(o, w, m.proven.org, node.name, now);
  if (!k) return reply({ ok: false, refused: 'not allowed' });
  // The proof's verification may have waited for a provider's keys. An ask whose deadline passed meanwhile is the one
  // that arrives too late (`admit`): not acted on, not answered, no line; its asker read `no answer` at the deadline.
  if (w.deadline <= (seams.now?.() ?? now)) throw new Error('too late: its deadline passed while its proof was verified');
  const refuse = (v: Verdict): Decided => {
    seams.record(k.ask, v);
    return reply({ ok: false, refused: 'not allowed' });
  };
  if (!k.ours) return refuse({ ok: false });
  const v = seams.check(k.ask, m.proven);
  if (!v.ok) return refuse(v);
  let done: Answer;
  try {
    done = said(await seams.act(k.ask, m.proven, w.input, w.deadline));
  } catch (e) {
    seams.record(k.ask, { ok: false }, sentence(e instanceof Error ? e.message : String(e)));
    throw e;
  }
  if (done.ok) seams.record(k.ask, v);
  else seams.record(k.ask, { ok: false }, done.why ?? (done.refused === 'not allowed' ? undefined : done.refused));
  return reply(done.ok && size(done.result) > MAX_CONTENT ? { ok: false, refused: 'too large' } : done);
}

// ── the sender ─────────────────────────────────────────────────────────────────────────────────────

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
/** Decided here; nothing sent; an introduction alone, the ask to be prepared again once it is answered; or the ask. */
export type Prepared = { here: true } | Unsent | { introduce: Outbound } | { send: Outbound };

const unsent = (u: Unsent['unsent'], why: string): Unsent => ({ unsent: u, why });
/** The other node is in that organisation as far as this node knows: counted there, or listed there. */
const knows = (node: LinkNode, to: string, org: string): boolean =>
  (Object.hasOwn(node.nodes, to) && Object.hasOwn(node.nodes[to]!.orgs, org)) || (Object.hasOwn(node.listings, org) && node.listings[org]!.some((n) => n.name === to));

/** The organisation an ask is made in, by name, or why there is none. */
function organisation(out: Outgoing, to: string, node: LinkNode, now: number): string | Unsent {
  if (out.org === '') return unsent('no organisation', "the session's project is in no organisation, so it asks no other node anything");
  if (out.org !== undefined) return Object.hasOwn(node.orgs, out.org) ? out.org : unsent('no organisation', `this node does not hold ${out.org}`);
  const shared = Object.keys(node.orgs).filter((name) => knows(node, to, node.orgs[name]!));
  if (!shared.length) return unsent('not a member', `${to} is in no organisation with this node`);
  const signed = shared.filter((name) => inForce(node, node.orgs[name]!, now).some((s) => s.person === out.ask.person));
  if (!signed.length) return unsent('signed out', `run \`aven login ${shared[0]}\``);
  if (signed.length > 1) return unsent('which organisation', `name one with --org: ${signed.join(', ')}`);
  return signed[0]!;
}

const basePayload = (node: LinkNode, org: string, proof: Record<string, unknown>): Payload =>
  ({ domain: node.name, marks: {}, depth: 0, org, box: node.keys.encryption.public, proof });

/**
 * An introduction to `to` in the organisation with id `org` (D8): a `do` without an ask, its deadline ten minutes
 * away, with the proof of a sign-in in force here. Undefined when none is in force, or no key is known to seal to.
 */
export function introduction(to: string, org: string, node: LinkNode, now: number): Outbound | undefined {
  const mine = longest(inForce(node, org, now));
  const box = sealBox(to, known(node), new Date(now));
  return mine && box ? { to, box, payload: { ...basePayload(node, org, mine.proof), message: { deadline: now + INTRODUCTION_MS } } } : undefined;
}

/** What every envelope to a member node carries besides its own content. */
export type Carried = { org: string; box: string; proof: Record<string, unknown> };
/**
 * Every envelope to a member node, an ask and the question of D14 (`agents`, `shared-tools`' `cards`) alike: in the
 * organisation this node holds as `name`, while a sign-in of this node there is in force, only to a member node there,
 * sealed to the box the table of nodes keeps for it. It carries the organisation's id, this node's box key and exactly
 * one proof: `person`'s sign-in here, else the one in force that lasts longest. The caller puts `carry` into its own
 * payload. To a node of the table whose proof there ended, an introduction and nothing else (D8): the other node is no
 * member node until it answers with its proof, so the caller sends the introduction and asks again after the answer.
 */
export function toMember(to: string, name: string, node: LinkNode, now: number, person?: string): Unsent | { introduce: Outbound } | { box: string; carry: Carried } {
  if (!Object.hasOwn(node.orgs, name)) return unsent('no organisation', `this node does not hold ${name}`);
  const org = node.orgs[name]!;
  const mine = inForce(node, org, now);
  const proof = (longest(mine.filter((s) => s.person === person)) ?? longest(mine))?.proof;
  if (!proof) return unsent('signed out', `run \`aven login ${name}\``);
  const notMember = unsent('not a member', `${to} is not a member node of ${name}`);
  const box = sealBox(to, known(node), new Date(now));
  if (!box) return notMember;
  if (needsIntroduction(node.nodes, to, org, now)) {
    const intro = introduction(to, org, node, now);
    return intro ? { introduce: intro } : notMember;
  }
  return isMember(node.nodes, to, org, now) ? { box, carry: { org, box: node.keys.encryption.public, proof } } : notMember;
}

/**
 * The sending side (D7 to D10). An ask about a thing of this node is decided here and never sent. Otherwise it is made
 * in one organisation and goes as `toMember` says (an introduction alone first, when one is due), a person's ask only
 * while that person is signed in here; never over 256 KiB, and, unless it is an agent message, never to a node the hub
 * shows offline: that one ends at once as `no answer`. Its deadline stays `SKEW_MS` inside the task expiry, which the
 * receiver's clock judges: one as far as the expiry (an agent message's, its task's) would be dropped as too far by
 * any receiver whose clock is behind.
 */
export function prepare(out: Outgoing, node: LinkNode, o: { online: readonly string[]; now: number }): Prepared {
  const thing = parseNodeThing(out.ask.on);
  if (!thing || thing.node === node.name) return { here: true };
  const to = thing.node;
  if (size(out.ask.input) > MAX_CONTENT) return unsent('too large', `what the ask carries is over ${MAX_CONTENT / 1024} KiB`);
  const name = organisation(out, to, node, o.now);
  if (typeof name !== 'string') return name;
  if (!out.ask.session && !inForce(node, node.orgs[name]!, o.now).some((s) => s.person === out.ask.person)) return unsent('signed out', `run \`aven login ${name}\``);
  const m = toMember(to, name, node, o.now, out.ask.person);
  if ('unsent' in m) return m;
  if (!out.message && !o.online.includes(to)) return unsent('no answer', `${to} is offline`);
  if ('introduce' in m) return m;
  const ask: WireAsk = { ...out.ask, deadline: Math.min(out.deadline ?? o.now + DO_MS, o.now + TASK_EXPIRY_MS - SKEW_MS) };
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
 * from a member node: one whose proof does not verify ends `not a member`, its result unused. An answer that verifies
 * keeps its sender in the table of nodes, as an introduction's answer is meant to.
 */
export async function answered(wire: WireEnvelope, pending: Pending, node: LinkNode, verify: Verify, now: number): Promise<{ outcome: Outcome; nodes: NodeTable } | undefined> {
  const o = opening(wire, node, now);
  if (!o.ok || o.from !== pending.to || o.sealed.method !== 'done' || o.sealed.task !== pending.id) return undefined;
  if (now >= pending.deadline) return { outcome: { ended: 'no answer' }, nodes: node.nodes };
  const answer = parseAnswer(o.sealed.payload.message);
  if (!answer || (answer.ok && size(answer.result) > MAX_CONTENT)) return undefined;
  const m = o.sealed.payload.org === pending.org ? await member(o, node, verify, now) : { ok: false as const };
  if (!m.ok) return { outcome: { ended: 'not a member' }, nodes: node.nodes };
  return { outcome: answer.ok ? answer : { ended: `refused: ${answer.refused}`, ...(answer.why ? { why: answer.why } : {}) }, nodes: m.nodes };
}
