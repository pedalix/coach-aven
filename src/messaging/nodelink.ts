// The link between nodes, running (OpenSpec `node-login`, tasks 4.3, 4.4, 5.3 and 6.1 to 6.3; design D5 to D11): the
// pure link (`link.ts`: the receiver's order, the sending side) and the table of nodes (`nodes.ts`) composed with what
// a running node has — its organisations (block 2, `src/org/orgs.ts`) and sign-ins (`src/org/node.ts`), the verification
// of a person's proof (`personBy`, over the providers' keys read through ONE `keysOf` per process), block 3's check and record (the
// authority, `src/authority.ts`), state.json (the table of nodes, the seen ids, the last listing), and a transport that
// carries sealed envelopes: the hub client, or the local transport between nodes in one process.
//
// The plane (`src/plane.ts`) builds it once with `RULES=1`, before the messaging runtime: the authority reads `nodes()`
// and `peer()` from it, and it reads the authority back late (each is the other's provider). The runtime `attach`es the
// node's key file, its pins and the transport when it starts; until then nothing is sent and nothing heard. While the
// node holds no organisation its transport sees none (`known().held` is empty) and is exactly today's.
//
// What it adds to the pure half:
// - receiving (`inbound`): every envelope from another node goes through `admit`; the seen id it adds is held at once
//   and written to state.json once the sender is found a member node, BEFORE anything is acted on, so a `do` delivered
//   again after a restart is dropped as seen — and a stranger never costs a disk write (D9: cheap checks first). A `do`
//   is decided (`decide`), the table it leaves kept, its answer sealed under a fresh envelope id; a `done` goes to the
//   ask it answers (`answered`), never to `admit`; an agent message or the question (`agents`) made in an organisation
//   passes steps 4 and 5 (`member`) before the service sees it, a task's message (`ask`) with what its proof proved,
//   which the receiving node's rules decide (own-organisation D4); a pinned peer's envelope made in no organisation goes
//   on to the service as today. A proof that cannot be verified for want of the providers' keys refuses nothing: the
//   ask is left without an answer, an agent message unacked for the hub to deliver again.
// - entries (D16): an organisation's entry that an envelope carries is kept first, where it is newer than the one held
//   (`takeEntry`), and everything after reads it. A node that finds its own key removed tells its operators once,
//   withdraws its listing there and sends no ask there; its context stays.
// - listings (`listed`): the hub's list of each organisation the node holds, in memory (the hub sends it again at each
//   connection); a name the table keeps under another key is told to the operators once (`otherKeys`).
// - introductions (on presence, after a list, and when the node's organisations were read again): to each node listed
//   before this one that the hub shows online and that this node has not counted there; on the node that keeps an
//   organisation's key, after it wrote a new entry, to every listed node until it answered; and to a member node that
//   answers as if it did not know this one (it lost its table). One at a time per node, again once its deadline passed
//   unanswered (D8).
// - asking (`send`): one ask, one outcome; `no answer` at the deadline by this node's own timer, also when the
//   connection dropped after the ask left (it may have been routed and acted on); never sent twice (D10).
// - acting (`onAsk`): what an accepted ask does belongs to the piece that owns it (a tool's call, a change of the
//   configuration, the picture), registered here; until one is, an accepted ask is answered `refused: not allowed`,
//   and recorded so.
// - agent messages to a member node that is no pinned peer (`outbound`): in the organisation where the table keeps it,
//   sealed to the box the table keeps, with the organisation and this node's box key (`toMember`); the question carries
//   its deadline.
import { randomBytes } from 'node:crypto';
import type { Authority, Link } from '../authority.js';
import { log } from '../log.js';
import type { Ask, Kind, Verb } from '../rules.js';
import type { Store } from '../state.js';
import type { OrgEntry } from '../org/entry.js';
import { proofFor as proofOnDisk, type Carried } from '../org/node.js';
import type { Context } from '../org/orgs.js';
import { personBy, type KeysOf, type Proven } from '../org/proof.js';
import { emit, type EventSink } from './events.js';
import { TASK_EXPIRY_MS } from './expiry.js';
import {
  DO_MS, SKEW_MS, admit, answered, decide, entryIn, introduction, linkSealed, member, opening, prepare, proven, remember, removedHere, toMember,
  type Answer, type Decided, type LinkNode, type Opened, type Outbound, type Outcome, type OwnSignIn, type Pending, type Refusal, type Seams, type Unsent, type Verify,
} from './link.js';
import { introduceTo, isMember, letGo, otherKeys, type NodeTable } from './nodes.js';
import { heardListed, heldListings, isPinned, type Known, type Listings, type Peers } from './peers.js';
import { joinEnvelope, parseAddress, parseNodeThing, PROTOCOL_VERSION, type Envelope, type ListedNode, type Payload, type Sealed, type WireAsk, type WireEnvelope } from './protocol.js';
import { seal, type KeyFile } from './seal.js';
import type { SendOutcome } from './transport.js';

/** What an accepted ask is, to whoever acts on it: its verb and its thing's kind (`call tool`, `change project`, `see context` …), or the question of D14, `agents`. */
export type AskKind = `${Verb} ${Kind}` | 'agents';
/** The question of D14 (`agents`): from a member node, in one organisation (by its name here); no verb, no thing, nothing checked, nothing recorded. */
export interface Question {
  id: string;
  from: string;
  org: string;
}
/**
 * What acts on an accepted ask (or answers the question): given the ask, the authority as an ask from that node sees it
 * (`authority.proving(proven, ask.from)`: its node is a member node, and its proof's person and groups count for this ask
 * alone), what the ask showed, what it carried beyond its thing (`input`: a call's function and arguments, a project to add), and
 * the ask's own deadline (ms), which a handler that waits for something else (a tool's server) stops before.
 * The link has checked who may before it and writes the ask's one record line after it: a handler never calls the
 * authority's `decide` or `record`. What it returns is the answer's result (`ok`; the question's: the message of its `cards` answer, `{ cards, tools }`). To
 * refuse in words the answer may carry it throws `Refused`; anything else it throws is recorded refused, with the
 * message's first line as the reason, and leaves the ask without an answer.
 */
export type AskHandler<K extends AskKind = AskKind> = (ask: K extends 'agents' ? Question : Ask, authority: Authority, proven: Proven, input?: unknown, deadline?: number) => unknown;

/**
 * A handler's refusal of an ask the check let through (D11): one of the answer's reasons, and with `not allowed` one
 * sentence for the asker when there is something they may read (a change that no longer fits: "the slug is not
 * available on `vm`"). The sentence is kept in this node's record line too.
 */
export class Refused extends Error {
  constructor(
    readonly refused: Exclude<Refusal, 'not a member'>,
    readonly why?: string,
  ) {
    super(why ?? refused);
  }
}

/** An ask to send: the wire's, without its person (`SendOptions.person`) and with its deadline optional (two minutes from now). */
export type AskOut = Omit<WireAsk, 'deadline' | 'person'> & { deadline?: number };
export interface SendOptions {
  /** The organisation it is made in, by name (`--org`); none: the one this node shares with the other where the asker is signed in. */
  org?: string;
  /**
   * For whom, as this node names them: the person asking, or the asking session's owner (a chat identity, or an e-mail
   * signed in at the command line). The envelope carries their own sign-in's proof and names their proven e-mail where
   * they are signed in here (`proofFor`); otherwise a session's ask names them as given, with no proof, and a person's
   * ask is not sent (`signed out`).
   */
  person?: string;
}
/** How an ask ends for its asker: the link's outcome, or nothing sent and why, or the hub's rejection; `here` for a thing of this node, which this node's own authority decides. */
export type Sent = Outcome | Unsent | { rejected: string } | { here: true };

/** What carries the link's envelopes: the hub client, or the local transport between nodes of one process. */
export interface LinkTransport {
  /** One sealed envelope, now: no outbox, no retry (D10). The hub's `routed` or `rejected`. */
  sendWire(wire: WireEnvelope): Promise<SendOutcome>;
  /** Who the hub shows online. */
  presence(): { online: string[] };
  /** What the node lists itself under may have changed (`LinkPort.listing`), or who is on its allow list: the hub client's. */
  refreshListing?(): void;
}

/** An envelope from another node, after the receiver's order: handled by the link, or an agent message for the service. */
export type Inbound = { delivery: { env: Envelope; payload: Payload; proven?: Proven } } | { handled: true };

/** What the transport asks of the link (`hubclient.ts`); while `known().held` is empty it asks nothing else. */
export interface LinkPort {
  /** The pins, the hub's lists, the table of nodes and the ids of the organisations held: the allow list, the listing, whose envelopes open. */
  known(): Known;
  /** An envelope from another node: the receiver's order. */
  inbound(wire: WireEnvelope): Promise<Inbound>;
  /** A `listed` frame. */
  listed(frame: { org: string; nodes: readonly ListedNode[] }): void;
  /** Who the hub shows online changed: introductions that are due. */
  presence(): void;
  /** An agent message to a node that is no pinned peer: the box to seal to and the payload with what it carries to a member node, or why not. */
  outbound(env: Envelope, payload: Payload): { box: string; payload: Payload } | { rejected: string };
  /** The organisation ids to list the node under: those it holds, but for one that removed it. */
  listing(): string[];
  /** The organisation ids the node last listed itself under, kept across restarts (state.json); and after a listing went. */
  lastListing(): string[];
  listedAs(orgs: readonly string[]): void;
}

export interface NodeLink extends Link, LinkPort {
  /** Only the web route may match a verified device to an explicit holder grant. */
  onOwnerGrant?(check: (a:Ask, p:NonNullable<Proven['webOwner']>)=>boolean):void;
  /** Register what acts on accepted asks of one kind; a later registration replaces an earlier one. */
  onAsk<K extends AskKind>(kind: K, handler: AskHandler<K>): void;
  /**
   * Ask node `to` (the node of the ask's thing): sealed to a member node with the organisation, this node's box key and
   * its person's proof, where they are signed in here; its answer awaited until the deadline; never sent twice.
   */
  send(to: string, ask: AskOut, o?: SendOptions): Promise<Sent>;
  /** The runtime's half, when it starts: the node's key file, its pinned peers, the transport. */
  attach(o: { keys: KeyFile; peers: () => Peers; transport: LinkTransport }): void;
  /** The node's organisations were read again: the listing follows, and a new entry goes to the nodes listed with this one. */
  orgsChanged(): void;
  /** Who the hub shows online now; nobody before the runtime started. */
  online(): readonly string[];
}

/** What the link keeps in state.json (`Store` has it). */
export type LinkStore = Pick<Store, 'linkNodes' | 'setLinkNodes' | 'linkSeen' | 'setLinkSeen' | 'linkListed' | 'setLinkListed'>;
/** The proof an envelope for `person` carries in a context (`src/org/node.ts` `proofFor`): theirs, or none. */
export type ProofOf = (ctx: Context, person: string | undefined, now: number) => Carried | undefined;

export interface NodeLinkDeps {
  /** This node's name on the hub: INSTALLATION_ID. */
  node: string;
  state: LinkStore;
  /** The organisations the node holds, as last read (the plane's `contexts()`). */
  contexts: () => readonly Context[];
  /** Keep an entry another node handed over, where it is the organisation's own and newer: the context as it is now, which `contexts()` then answers too. */
  takeEntry: (entry: OrgEntry, owners?: unknown) => Context | undefined;
  /** Block 3's authority, once built: it is built with this link as its provider, so it is read late. */
  authority: () => Authority | undefined;
  /** The installation directory, where the node's sign-ins are (AVEN_DIR's by default). */
  dir?: string;
  /** The providers' keys, held across asks: the process's ONE `keysOf(fetch, clock)` of `src/org/keys.ts` (its limits count per cache). */
  keysOf: KeysOf;
  /** A notice to the node's operators (`alertOps`): a name the hub lists under another key is told there, once. */
  alert: (text: string) => void;
  clock?: () => number;
  /** The proof an envelope carries: the sign-in files in `dir` by default (`proofFor`). */
  proofOf?: ProofOf;
  sink?: EventSink;
}

const newId = (): string => randomBytes(12).toString('hex');
const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 300);
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
/**
 * The most seen ids held in memory for senders that proved nothing yet (`inbound`). Past it the oldest go, but an
 * envelope still being decided stays seen (`deciding`): a member's ask whose proof is being verified would otherwise
 * be admitted again, and acted on twice. One whose decision ended was no member's, or acted on nothing (a member's id
 * is in state.json from its proof's verification on): delivered again, it is decided again, at a signature check's
 * cost. Dropping the newest instead would let a stranger's 5,000 asks, each seen until its deadline (up to eight
 * days), shut out every member's.
 */
export const SEEN_HELD_MAX = 5_000;
/** The hub client's word for a connection that dropped before the hub answered (`hubclient.ts` `lost`): the envelope may have been routed. */
const CONNECTION_LOST = 'connection lost';

/** `proofFor` over the sign-in files. */
export const proofOnFiles = (dir?: string): ProofOf => (ctx, person, now) => proofOnDisk(ctx, person, { ...(dir === undefined ? {} : { dir }), now: () => now });

/** The table after `after` was computed from `before`: only the rows that changed, written over what is there now (another envelope may have changed another row meanwhile). */
function keepRows(state: LinkStore, before: NodeTable, after: NodeTable): void {
  const changed = Object.entries(after).filter(([name, row]) => !Object.hasOwn(before, name) || before[name] !== row);
  if (changed.length) state.setLinkNodes({ ...state.linkNodes(), ...Object.fromEntries(changed) });
}

export function createNodeLink(deps: NodeLinkDeps): NodeLink {
  const clock = deps.clock ?? Date.now;
  const keys = deps.keysOf;
  const proofOf = deps.proofOf ?? proofOnFiles(deps.dir);
  const handlers = new Map<AskKind, AskHandler>();
  /** Asks of this node's that wait for their answer, by envelope id. */
  const waiting = new Map<string, { pending: Pending; settle: (x: Outcome | { rejected: string }) => void }>();
  /** Introductions on their way: `<org id> <entry's number> <node>` → their deadline. */
  const introducing = new Map<string, number>();
  /**
   * The number of the entry a node last answered this node's introduction about: `<org id> <node>`. In memory only: a
   * restart of the node that keeps an organisation's key introduces it once more to every listed node, which is how an
   * entry written while the bot was down reaches them.
   */
  const told = new Map<string, number>();
  /** Why an act refused or threw, for its record line, by ask id. */
  const why = new Map<string, string>();
  /**
   * Seen ids of envelopes whose sender has proved nothing yet (`inbound`): held here, and written to state.json only
   * once it is found a member node, which is before anything is acted on. A listed stranger's flood of `do`s thus costs a
   * signature check each, and neither a disk write nor a place in state.json for days (D9: cheap checks first).
   */
  const unproven = new Map<string, number>();
  /** Seen ids of the envelopes being decided now, whatever `unproven` forgot: no more than the decisions in flight, each holding its envelope. */
  const deciding = new Set<string>();
  let listings: Listings = {};
  let att: { keys: KeyFile; peers: () => Peers; transport: LinkTransport } | undefined;

  const peers = (): Peers => att?.peers() ?? {};
  const held = (): string[] => deps.contexts().map((c) => c.id);
  /** The table of nodes as it counts now: without the rows every organisation that brought them has let go. */
  const table = (): NodeTable => letGo(deps.state.linkNodes(), deps.contexts());
  /**
   * Block 2's verification, over the process's one `keysOf`. A key read that fails (the provider down at boot, the last
   * keys older than a day) is no verdict on the person: it throws, so that nothing is refused, dropped or acked for want
   * of keys (see `inbound`). A proof that does not verify names nobody, and the log says why.
   */
  const verify: Verify = async (proof, o, now) => {
    let unreadable: unknown;
    const read: KeysOf = async (entry, kids) => {
      try {
        return await keys(entry, kids);
      } catch (e) {
        unreadable = e;
        throw e;
      }
    };
    const r = await personBy(proof, { ...o, keys: read, now });
    if (r.ok) return r.signIn;
    if (unreadable !== undefined) throw new Error(`a proof cannot be verified now: ${firstLine(unreadable)}`);
    log.info(`node link: the proof of an ask in ${o.entry.name} names nobody: ${r.why}`);
    return undefined;
  };

  /**
   * The node as the pure link reads it, at `now`. Its sign-ins: per organisation, `who`'s, where they are signed in
   * here. They are read from the sign-in files on first use only: an envelope dropped by the cheap checks never reads
   * them (D9), and one for nobody has none.
   */
  function linkNode(now: number, who?: string): LinkNode {
    const ctxs = deps.contexts();
    let signIns: OwnSignIn[] | undefined;
    const read = (): OwnSignIn[] =>
      who === undefined ? [] : ctxs.flatMap((ctx) => {
        const c = proofOf(ctx, who, now);
        return c ? [{ org: ctx.id, person: c.person, proof: c.proof as unknown as Record<string, unknown> }] : [];
      });
    return {
      name: deps.node, keys: att!.keys, orgs: Object.fromEntries(ctxs.map((c) => [c.name, { id: c.id, entry: c.entry, admission: c.admission, owners: c.owners }])),
      get signIns() {
        return (signIns ??= read());
      },
      peers: peers(), listings: heldListings(listings, ctxs.map((c) => c.id)), nodes: table(),
    };
  }
  /** An organisation's entry, from whichever node handed it over: kept where it is newer (D16), and then whether this node is still in it. */
  function heard(entry: OrgEntry | undefined, owners?: unknown): void {
    const before = entry && deps.contexts().find((c) => c.id === entry.key);
    const ctx = before && (entry.number > before.entry.number || (owners && !before.owners && entry.sig === before.entry.sig)) ? deps.takeEntry(entry, owners) : undefined;
    if (!ctx || !att) return;
    const own = { keys: att.keys };
    if (removedHere(own, ctx) && !removedHere(own, before!)) {
      deps.alert(`This node (\`${deps.node}\`) was removed from the organisation ${ctx.name}: its other nodes answer it no more, and this node asks them nothing. It still holds ${ctx.name}, with the rules that name it, until \`aven org leave ${ctx.name}\`; if it is admitted again, \`aven org join\` takes the new admission.`);
    }
    att.transport.refreshListing?.();
  }

  /** Sealed for `to`; none where its box key is no key to seal to: it is that node's word, and must not end anything here. */
  function sealFor(to: string, box: string, sealed: Sealed, id = newId()): WireEnvelope | undefined {
    try {
      return seal({ v: PROTOCOL_VERSION, id, from: deps.node, to }, sealed, { signing: att!.keys.signing, recipientBox: box });
    } catch (e) {
      log.warn(`node link: nothing can be sealed for ${to}: ${firstLine(e)}`);
      return undefined;
    }
  }

  /**
   * One `do` out, its answer awaited until `deadline` by this node's own timer; the hub's rejection, or nothing sent
   * (`not connected`), ends it at once. A connection that dropped before the hub answered says nothing: the hub may
   * have routed it and the other node act on it, so it waits for its `done`, on the next connection, or for the
   * deadline — told `rejected`, an asker would ask again, and the same thing be done twice (D10).
   */
  function exchange(out: Outbound, deadline: number): Promise<Outcome | { rejected: string }> {
    const id = newId();
    const wire = sealFor(out.to, out.box, linkSealed('do', id, out.payload), id);
    if (!wire) return Promise.resolve({ rejected: 'its key does not work' });
    return new Promise((resolve) => {
      const settle = (x: Outcome | { rejected: string }): void => {
        if (!waiting.delete(id)) return;
        clearTimeout(timer);
        resolve(x);
      };
      const timer = setTimeout(() => settle({ ended: 'no answer' }), Math.max(0, deadline - clock()));
      timer.unref?.();
      waiting.set(id, { pending: { id, to: out.to, org: out.payload.org!, deadline }, settle });
      void att!.transport.sendWire(wire).then(
        (r) => 'rejected' in r && r.rejected !== CONNECTION_LOST && settle(r),
        () => {}, // as unknown as a lost connection: the deadline ends it
      );
    });
  }

  /** Introduce this node to `to` in the organisation it holds as `ctx`, unless it was removed there or one is on its way. */
  function introduceMyself(to: string, ctx: Context, node: LinkNode, now: number): void {
    const key = `${ctx.id} ${ctx.entry.number} ${to}`;
    if (removedHere(node, ctx) || (introducing.get(key) ?? -Infinity) > now) return;
    const out = introduction(to, ctx.name, node, now);
    if (!out) return;
    const deadline = (out.payload.message as { deadline: number }).deadline;
    introducing.set(key, deadline);
    void exchange(out, deadline).then((r) => {
      // Answered, also by a node that does not count this one: it has read the entry. Only an `ok` lets another
      // introduction about the same entry go before this one's deadline.
      if (!('rejected' in r) && !('ended' in r && r.ended === 'no answer')) told.set(`${ctx.id} ${to}`, ctx.entry.number);
      if ('ok' in r) introducing.delete(key);
    });
  }
  /** D8: whom this node introduces itself to now, in each organisation it holds. */
  function introduce(): void {
    if (!att || !held().length) return;
    const now = clock();
    const node = linkNode(now);
    const { online } = att.transport.presence();
    for (const ctx of deps.contexts()) {
      const news = (name: string): boolean => !!ctx.keeps && ctx.entry.number > 1 && told.get(`${ctx.id} ${name}`) !== ctx.entry.number;
      for (const to of introduceTo({ own: deps.node, org: ctx, listed: node.listings[ctx.id] ?? [], nodes: node.nodes, online, news })) introduceMyself(to, ctx, node, now);
    }
  }

  /** The seams of steps 5 and 7: block 2's verification, block 3's check and record as an ask from that node sees them, and the registered act. */
  let ownerGrant: ((a:Ask,p:NonNullable<Proven['webOwner']>)=>boolean)|undefined;
  function seams(): Seams {
    const authority = deps.authority();
    return {
      verify,
      now: clock,
      check: (a,p) => {
        if (!authority) return {ok:false};
        if (p.webOwner && a.org && ownerGrant?.(a,p.webOwner)) {
          return {ok:true,by:{who:{member:[a.org,p.webOwner.person]},may:'open',on:a.on,by:'web-owner-grant',since:0}};
        }
        return authority.proving(p,a.from).check(a,'link');
      },
      act: async (a, p, input, deadline): Promise<Answer> => {
        const h = handlers.get(`${a.act} ${a.on.kind}`) as AskHandler<`${Verb} ${Kind}`> | undefined;
        if (!h || !authority) {
          why.set(a.id, `nothing on ${deps.node} acts on \`${a.act} ${a.on.kind}\` from another node`);
          return { ok: false, refused: 'not allowed' };
        }
        try {
          const result = await h(a, authority.proving(p, a.from), p, input, deadline);
          return result === undefined ? { ok: true } : { ok: true, result };
        } catch (e) {
          // Said to the asker, and recorded with its sentence (link.ts passes it to `record`).
          if (e instanceof Refused) return { ok: false, refused: e.refused, ...(e.why ? { why: e.why } : {}) };
          why.set(a.id, firstLine(e));
          throw e;
        }
      },
      // The reason kept here (nothing acts on it, a handler that threw) is this node's own; else what the link passes: the act's sentence.
      record: (a, v, said) => {
        const reason = why.get(a.id) ?? said;
        why.delete(a.id);
        authority?.record(a, v, 'link', ...(reason === undefined ? [] : [reason]));
      },
    };
  }

  /** Seal and send a decided answer, under a fresh envelope id. */
  function reply(d: Decided): void {
    const wire = sealFor(d.reply.to, d.reply.box, d.reply.sealed);
    if (wire) void att!.transport.sendWire(wire).catch(() => {});
  }

  /**
   * A `done`: the answer of the ask it names, from the node that ask went to (`answered`); anything else is nobody's.
   * What it says of the organisation is heard first: a newer entry, and a member node that answers as if it did not know
   * this one (it lost its table of nodes), to which this node introduces itself again, so that the next ask is heard.
   */
  function answer(wire: WireEnvelope, now: number): void {
    const o = opening(wire, linkNode(now), now);
    if (!o.ok) return;
    const w = waiting.get(o.sealed.task);
    if (w && w.pending.to === o.from) heard(entryIn(o), o.sealed.payload.owners);
    const node = linkNode(now);
    const r = w && answered(wire, w.pending, node, now);
    if (w && r) {
      keepRows(deps.state, node.nodes, r.nodes);
      w.settle(r.outcome);
    }
    const said = o.sealed.payload.message;
    const ctx = deps.contexts().find((c) => c.id === o.sealed.payload.org);
    if (ctx && obj(said) && said.refused === 'not a member' && isMember(node.nodes, o.from, ctx)) introduceMyself(o.from, ctx, node, now);
  }

  /** The question of D14 from a member node, where a handler answers it: its answer (`{ cards, tools }`), sealed back to the asker as the message of `cards`. */
  async function question(o: Opened, node: LinkNode, p: Proven, h: AskHandler<'agents'>, now: number): Promise<void> {
    const authority = deps.authority();
    if (!authority) return;
    const message = await h({ id: o.id, from: o.from, org: p.org }, authority.proving(p, o.from), p);
    const m = toMember(o.from, p.org, node, now);
    if (!('carry' in m)) return;
    reply({ nodes: node.nodes, reply: { to: o.from, box: m.box, sealed: { from: 'agents', to: o.sealed.from, method: 'cards', task: o.sealed.task, payload: { domain: deps.node, marks: {}, depth: 0, ...m.carry, message } } } });
  }

  const dropped = (wire: WireEnvelope, drop: string): void => {
    const f = { from: wire.from, env_id: wire.id, key: 'link' };
    if (drop === 'bad signature') emit('hub.envelope.bad_signature', f, { sink: deps.sink });
    else if (drop === 'decrypt failed') emit('hub.envelope.decrypt_failed', f, { sink: deps.sink });
    else if (drop === 'seen') emit('hub.envelope.duplicate', { from: wire.from, env_id: wire.id }, { sink: deps.sink });
    else emit('ask.unexpected', { from: wire.from, expected: `an envelope this node hears (${drop})` }, { sink: deps.sink });
  };

  return {
    nodes: () => [...new Set([...Object.keys(table()), ...Object.keys(peers())])],
    peer: (n) => isPinned(peers(), n),

    onOwnerGrant(check) { ownerGrant = check; },
    onAsk(kind, handler) {
      handlers.set(kind, handler as AskHandler);
    },

    attach(o) {
      att = o;
    },

    orgsChanged() {
      att?.transport.refreshListing?.();
      introduce();
    },

    known: () => ({ peers: peers(), listings: heldListings(listings, held()), nodes: table(), held: held() }),
    listing: () => deps.contexts().filter((c) => !att || !removedHere(att, c)).map((c) => c.id),

    async inbound(wire) {
      if (!att) return { handled: true };
      const now = clock();
      const durable = deps.state.linkSeen();
      const a = admit(wire, linkNode(now), durable, now);
      if (!a.ok) {
        if (a.drop === 'an answer') answer(wire, now);
        else dropped(wire, a.drop);
        return { handled: true };
      }
      // An introduction may bring a newer entry: kept before anything is decided by it (D9, step 5).
      heard(entryIn(a), a.sealed.payload.owners);
      const node = linkNode(now);
      // A `do`'s or a question's id (steps 2 and 3): held at once, and in `deciding` until its decision ended, so a
      // second delivery while this one is decided is dropped as seen; written to state.json once its sender is found a
      // member node (steps 4 and 5), before anything is acted on, so that one delivered again after a restart is dropped
      // as seen too. A stranger never reaches state.json: it is answered `not a member` (a `do`), and nothing is acted
      // on for it. The ids held in memory are looked up by key, past `admit`'s look at state.json's: a copy of
      // all of them for each envelope would make a flood cost its square.
      const key = `${a.from}/${a.id}`;
      const until = a.seen !== durable ? a.seen[key] : undefined;
      if (until !== undefined) {
        if (unproven.has(key) || deciding.has(key)) {
          dropped(wire, 'seen');
          return { handled: true };
        }
        deciding.add(key);
        unproven.set(key, until);
        if (unproven.size > SEEN_HELD_MAX) {
          for (const [k, d] of unproven) if (d <= now) unproven.delete(k);
          while (unproven.size > SEEN_HELD_MAX) unproven.delete(unproven.keys().next().value!);
        }
      }
      try {
        const m = member(a, node, now);
        if (m.ok && until !== undefined) {
          unproven.delete(key);
          deps.state.setLinkSeen(remember(deps.state.linkSeen(), key, until, clock()));
        }
        const { method, payload } = a.sealed;
        if (method === 'do') {
          let d: Decided;
          try {
            d = await decide(a, node, seams(), now);
          } catch (e) {
            log.warn(`node link: an ask from ${a.from} (${a.id}) failed and is left without an answer: ${firstLine(e)}`);
            return { handled: true };
          }
          keepRows(deps.state, node.nodes, d.nodes);
          reply(d);
          return { handled: true };
        }
        const delivery = { delivery: { env: joinEnvelope(wire, a.sealed), payload } };
        if (payload.org === undefined) return delivery; // a pinned peer in no organisation: as today
        if (!m.ok) {
          // The question of a node that is no member node is answered so (D14); an agent message of one is dropped.
          if (method === 'agents') reply(await decide(a, node, seams(), now));
          else dropped(wire, 'not a member');
          return { handled: true };
        }
        keepRows(deps.state, node.nodes, m.nodes);
        const h = method === 'agents' ? (handlers.get('agents') as AskHandler<'agents'> | undefined) : undefined;
        // A member node's task message goes on with what it proved: the receiver's rules decide it (own-organisation D4).
        if (method === 'ask') return { delivery: { ...delivery.delivery, proven: await proven(a, m, verify, now) } };
        if (!h) return delivery;
        // The question asks for nobody, so it is answered for the node alone (`proven` with no proof).
        await question(a, { ...node, nodes: m.nodes }, await proven(a, m, verify, now), h, now);
        return { handled: true };
      } finally {
        if (until !== undefined) deciding.delete(key);
      }
    },

    listed(frame) {
      const ids = held();
      listings = heldListings(heardListed(listings, frame, ids), ids);
      if (!ids.includes(frame.org)) return;
      const before = table();
      const { nodes, report } = otherKeys(before, frame.nodes);
      keepRows(deps.state, before, nodes);
      for (const name of report) {
        deps.alert(`The hub lists \`${name}\` with another key than the one its admission named here: this node does not hear that key. If the name really changed hands, pin the new keys in hub.peers.json.`);
      }
      introduce();
    },

    presence() {
      introduce();
    },

    outbound(env, payload) {
      const to = parseAddress(env.to)?.installation ?? '';
      if (!att) return { rejected: 'unknown installation' };
      const now = clock();
      const node = linkNode(now);
      const byId = Object.entries(node.orgs);
      // Named by the message, or where this node counts the other one, or, counted nowhere, where it is listed (`toMember`
      // then says that it is no member node there).
      const of = (f: (org: LinkNode['orgs'][string]) => boolean): string[] => byId.filter(([, org]) => f(org)).map(([name]) => name);
      const there = of((org) => isMember(node.nodes, to, org));
      const names = payload.org !== undefined ? of((org) => org.id === payload.org) : there.length ? there : of((org) => (node.listings[org.id] ?? []).some((n) => n.name === to));
      if (!names.length) return { rejected: `${to} is no member node of an organisation this node holds` };
      if (names.length > 1) return { rejected: `${to} is a member node of ${names.join(' and ')} here: the message names none` };
      const m = toMember(to, names[0]!, node, now);
      if ('unsent' in m) return { rejected: m.why };
      // The question carries its deadline, or the receiver drops it as malformed (`admit`); its asker waits less.
      const message = env.method === 'agents' ? { ...(obj(payload.message) ? payload.message : {}), deadline: now + DO_MS } : payload.message;
      return { box: m.box, payload: { ...payload, ...m.carry, ...(message !== undefined ? { message } : {}) } };
    },

    lastListing: () => deps.state.linkListed(),
    listedAs(orgs) {
      if (JSON.stringify([...orgs]) !== JSON.stringify(deps.state.linkListed())) deps.state.setLinkListed(orgs);
    },

    online: () => att?.transport.presence().online ?? [],

    async send(to, ask, o = {}) {
      if (!att) return { unsent: 'no answer', why: 'this node is not connected to a hub' };
      const thing = parseNodeThing(ask.on);
      if (thing && thing.node !== deps.node && thing.node !== to) return { unsent: 'not a member', why: `\`${ask.on}\` is a thing of ${thing.node}, not of ${to}` };
      const who = o.person || undefined;
      const { deadline: asked, ...rest } = ask;
      const now = clock();
      const deadline = Math.min(asked ?? now + DO_MS, now + TASK_EXPIRY_MS - SKEW_MS);
      const p = prepare({ ask: { ...rest, ...(who ? { person: who } : {}) }, ...(o.org !== undefined ? { org: o.org } : {}), deadline }, linkNode(now, who), { online: att.transport.presence().online, now });
      return 'send' in p ? exchange(p.send, p.send.payload.ask!.deadline) : p;
    },
  };
}
