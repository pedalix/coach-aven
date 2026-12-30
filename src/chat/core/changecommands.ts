// The chat's changes of a node's configuration (OpenSpec `chat-write-path`, tasks 4.1, 4.5, 4.8, 4.9, 6.3, 6.5;
// design D8, D9, D18, D19), platform-neutral: `/aven plug|unplug|undo|add` typed in a conversation, a proposal
// card's Apply and Dismiss, and the agent's `propose_change`. The router (commands.ts), the buttons
// (interactions.ts) and the host router (hostrouter.ts) each hold a few lines; what is decided is decided here. Only
// with CONFIG_WRITES in force: the composition root builds `ChangesChat` then, and nothing else.
//
// TYPED (D8). The project is the one the text names, or the conversation's; an add names its own. For this node the
// change is the typist's own ask to the one function, `change(asks, 'chat')`: made at once when the node's authority
// lets the typist make every ask it needs, refused otherwise, with the ask's record line and who can make it
// (OpenSpec `proposal-inbox`: a typed change is never a proposal). For another node's project
// (`project:<node>/<slug>`) it is the typist's own ask to that node (`RemoteChanges`), whose answer, a refusal
// included, is the typist's (D10). With nothing to carry it there the answer is `not reachable yet`, and nothing is asked.
//
// WHO PROPOSES (`proposal-inbox`). Only a project's agent, with `propose_change`: always a change of its own project
// (its tools plugged, taken out, a change undone, a new tool defined with its plug), and anything beyond it — another
// project, a project to add, a member node's project — only where a rule lets the project's sessions change that
// thing (`allow project:ops change node`), asked for a session nobody owns: that an operator opened the session
// opens nothing here.
//
// THE INBOX (`proposal-inbox`). A proposal's card is shown in its conversation and, the same card, in the direct
// conversation of each of the node's operators on that surface (`copies`), the asker left out; `waiting` lists what
// one person could decide, for a surface with a page (the web chat's *Node*). A decision marks every card.
//
// A PROPOSAL (D8, D19) is kept in state.json as its asks, verbatim, so what it holds is judged BEFORE it is kept: a
// definition carrying a token leaves no trace in any file. For the conversation's own project the change is judged as
// Apply would judge it — `fits` on each ask, on the state the asks before it leave, a plug of another node's tool as
// if that node opens it (it is asked at Apply, for that change: D2) — and the card keeps the project's tools before
// and after (`shown`). For any other project — another of this node, another node's, one to add — nothing of that
// project is read: only what the edit is in itself (a slug's form, a definition's content, a plug's form), and the
// deciding node's own checks have the last word at Apply. Making a proposal asks nobody and writes no record line.
//
// APPLY is the presser's own asks with the asker as their speaker: through `change` on this node, once the session's
// own project is found as its card showed it; to the node that decides through `RemoteChanges` for another node's. A
// refusal is the presser's alone and the card stays; a change made marks the card with the answer. DISMISS is the
// asker's, or that of a presser who could apply it; for a proposal another node decides, which this node cannot
// judge, the asker's or one of this node's operators'. After seven days a proposal expires: a press then says so and
// marks the card. An applied, dismissed or expired proposal never applies.
import { randomUUID } from 'node:crypto';
import type { Authority } from '../../authority.js';
import { asksFor, NOT_YOURS, type Change, type ConfigAsk, type RemoteChanges } from '../../changeconfig.js';
import { apply, fits, parseChange, sameTools, type ChangeText, type ConfigEdit, type ConfigJson, type Fit, type FitsContext, type ToolDefinition } from '../../changes.js';
import type { ConfigStore } from '../../confighistory.js';
import { servedServers } from '../../hostrouter.js';
import { NOT_REACHABLE, type HostCaller, type Propose, type ToolResult } from '../../hosttools.js';
import { log } from '../../log.js';
import { TOOL_NAME } from '../../nodetools.js';
import { personOf } from '../../ruletable.js';
import { formatThing, parseThing, type Ask, type Thing } from '../../rules.js';
import { proposalExpired, type ChangeProposal, type ProposalState, type Store } from '../../state.js';
import { splitTeam } from '../../teamkeys.js';
import { goalText, requestedMethod } from '../../toolneeds.js';
import type { ProjectConfig } from '../../projects.js';
import type { FarActor, MsgRef } from '../driver.js';
import type { ChatDriverName } from '../drivers.js';
import { driverForKey, type DriverFor } from '../surfaces.js';
import { proposalCard, type MessageView, type SecretSet } from '../views.js';

/** The four verbs (D8, D15): with CONFIG_WRITES in force the router hands them here; without, they are unknown words as today. */
export const CHANGE_VERBS: readonly string[] = ['plug', 'unplug', 'undo', 'add'];
export const isChangeVerb = (verb: string | undefined): boolean => verb !== undefined && CHANGE_VERBS.includes(verb);

/** What a press of Apply or Dismiss answers where the installation does not let the bot write its configuration. */
export const CHANGES_OFF = 'Changes of the configuration are off on this installation: nothing was changed.';
/**
 * What a typist the rules refuse reads after the refusal's own sentence (changeconfig.ts `NOT_YOURS`, which says
 * that they are no operator and no rule lets them): who can make the change, and the other way to ask for it.
 */
export const TYPED_REFUSED =
  "One of them can make it, or write the rule that lets you. A project's agent can propose a change of its own project: ask it in the project's conversation, and the proposal goes to the node's operators.";
/** What a presser the rules refuse reads after the refusal: the proposal is not lost, and who can apply it. */
export const CARD_STAYS = 'The card stays: one of them can press Apply.';
/** What a presser on another node reads when this node's rules do not let their node, or them, make the change. */
export const farRefused = (here: string, far: FarActor, on: string): string =>
  far.signIn
    ? `not allowed: \`${far.org}\` names an identity provider, so a change is a signed-in person's. Sign in on \`${far.node}\` (\`aven login ${far.org}\`) and press again, or one of \`${here}\`'s operators applies it there. The card stays.`
    : `not allowed: no rule of \`${here}\` lets \`${far.node}\` change \`${on}\`. One of \`${here}\`'s operators can apply it there, or write the rule: \`allow nodes:${far.org || '<organisation>'} change ${on}\`. The card stays.`;
/** A proposal this node does not decide, pressed from another node: it is sent in a person's name, which is this node's people's. */
const FAR_THIRD = (here: string, node: string): string => `This proposal is decided by \`${node}\`, and \`${here}\` sends it there in the name of one of its own people: one of them presses Apply. The card stays.`;

/**
 * Whether a presser on another node could make every ask of a proposal: the authority their press came with (the
 * asking node as a member node of the organisation, its person where a proof proves one), and no record line.
 */
function farMay(p: ChangeProposal, far: FarActor, deps: ChangesChat): boolean {
  if (far.signIn || (p.node !== undefined && p.node !== deps.node)) return false;
  return p.asks.every((a) => far.authority.check(kernelAsk({ id: idOf(deps), ...farWho(far), conversation: p.conversation, on: a.on, edit: a.edit }), 'link').ok);
}
/** Whose asks a far presser's are: their node's, in the organisation the press came in. */
const farWho = (far: FarActor): Pick<ConfigAsk, 'from' | 'org' | 'person'> => ({ from: far.node, ...(far.org ? { org: far.org } : {}), ...(far.person ? { person: far.person } : {}) });
/** What the agent reads once its proposal's card is in the conversation (D9). */
export const AGENT_PROPOSED = 'proposed: it waits for a person';

export interface ChangesChat {
  /** This node: where the chat's asks come from, and the one that decides a change of its own projects. */
  node: string;
  /** This surface's own name, as the rules name its people (`slack:U0SAM`). */
  surface: ChatDriverName;
  /**
   * The installation's default surface: the one a conversation key that names none is on. A proposal is decided on
   * another surface than its own from the web chat's page *Node*, so its asker is named by the key's surface, never
   * by the decider's. Absent: this surface (one chat).
   */
  defaultSurface?: ChatDriverName;
  /** The check without a record line (who may make every ask at once, who could apply), and the node's operators. */
  authority: Pick<Authority, 'check' | 'facts' | 'projectMay'>;
  /** The one way in (changeconfig.ts `createChange`): it checks, judges, writes and records. */
  change: Change;
  /** The configuration and its history in force: a proposal of the conversation's own project is judged on them. */
  config: Pick<ConfigStore, 'read'>;
  proposals: Pick<Store, 'addProposal' | 'getProposal' | 'patchProposal' | 'listProposals'>;
  /**
   * The inbox (`proposal-inbox`): where a proposal reaches the node's operators besides its own conversation, and how
   * a card is rewritten wherever it was posted. Absent: the card waits in its conversation alone.
   */
  inbox?: {
    /** The node's operators on the surface of a conversation, as that surface's user ids; none in a workspace that is not the node's home. */
    operators(conversationKey: string): readonly string[];
    /** Shows a card in a person's direct conversation with the bot, on the conversation's surface; undefined: it has none. */
    direct(conversationKey: string, user: string, view: MessageView): Promise<MsgRef | undefined>;
    /** Rewrites a card where it was posted, on the surface of the proposal's conversation. */
    show(conversationKey: string, ref: MsgRef, view: MessageView): Promise<void>;
  };
  /** The slugs state.json has a sandbox for: the undo of an add is judged knowing them. */
  sandboxes: () => readonly string[];
  /** Whether a tool's secret has a value on this machine, for the card. A yes or a no, never the value. */
  secretSet: SecretSet;
  /** A change of another node's project: the asker's own ask, sent there. Absent: `not reachable yet`. */
  remote?: RemoteChanges;
  /**
   * What other nodes open to an organisation as the kept catalogue says (shared-tools' `catalogue.json`), as
   * `<holder>/<name>`: a local read, no question. Named in the agent's answer to an unknown tool (D9). Absent: none.
   */
  kept?: (org: string) => readonly string[];
  clock?: () => number;
  newId?: () => string;
}

/** A person of this surface: the platform's user id, in their workspace (none: home). */
export interface Who {
  user: string;
  tenant?: string;
  home?: string;
  /** The press came from another node, in the conversation it holds with a project here (`node-word-changes`). */
  far?: FarActor;
}

/** Shows a proposal's card; the reference kept to mark it later, or undefined when it could not be shown. */
export type Post = (view: MessageView) => Promise<MsgRef | undefined>;

type Out = { ok: true; text: string } | { ok: false; why: string };
const OK: Fit = { ok: true };
const no = (why: string): { ok: false; why: string } => ({ ok: false, why });

const now = (deps: Pick<ChangesChat, 'clock'>): number => (deps.clock ?? Date.now)();
const idOf = (deps: Pick<ChangesChat, 'newId'>): string => (deps.newId ?? randomUUID)();

/** A user of a conversation key as the rules name a chat person: the key's surface, else this one (turn.ts `personOfKey`). */
function personAt(key: string, user: string, deps: Pick<ChangesChat, 'surface' | 'defaultSurface'>): string {
  const { surface: s, tenantId } = splitTeam(key); // the key's tenant is already none at home
  return `${s ?? deps.defaultSurface ?? deps.surface}:${tenantId ? `${tenantId}/` : ''}${user}`;
}

/** The surface a proposal's conversation is on. */
const surfaceOf = (p: Pick<ChangeProposal, 'conversation'>, deps: Pick<ChangesChat, 'surface' | 'defaultSurface'>): string => splitTeam(p.conversation).surface ?? deps.defaultSurface ?? deps.surface;

/**
 * Who decided, as a decided card says it. On the proposal's own surface the presser's id, which the card shows as
 * that surface shows a person. Pressed on another surface (the page *Node*) the id names nobody there: it is said in
 * words, before what the change answered.
 */
function decidedBy(p: ChangeProposal, presser: Who, deps: ChangesChat, note?: string): { by?: string; note?: string } {
  if (surfaceOf(p, deps) === deps.surface) return { by: presser.user, ...(note ? { note } : {}) };
  const said = `by ${presser.user} in the ${deps.surface} chat`;
  return { note: note ? `${said}. ${note}` : said };
}

/** The kernel's ask of a config ask, as the check reads it (changeconfig.ts does the same). */
const kernelAsk = ({ edit: _, ...rest }: ConfigAsk): Ask => ({ ...rest, act: 'change' });

/** A thing as the node it is on names it: its own things carry no node. */
function there(t: Thing): Thing {
  const { node: _, ...rest } = t;
  return rest;
}

/** The node another node's thing is on; none for this node's. */
const farNode = (t: Thing | undefined, node: string): string | undefined => (t?.node !== undefined && t.node !== node ? t.node : undefined);

/**
 * A change of another node's project (D10, D19): each ask as that node takes it — its own things name no node —
 * sent through `remote`, in order, until one is refused; that node's answers, or its refusal. Without `remote`
 * nothing is asked. The seam failing (the transport, a bug) is no answer: the asker is told so, never left with none.
 */
export async function askThere(remote: RemoteChanges | undefined, node: string, asks: readonly ConfigAsk[]): Promise<Out> {
  if (!remote) return no(`${NOT_REACHABLE}: nothing was asked of \`${node}\``);
  const answers: string[] = [];
  for (const a of asks) {
    let r: Awaited<ReturnType<RemoteChanges['change']>>;
    try {
      r = await remote.change(node, { ...a, on: there(a.on) });
    } catch (e) {
      log.error(`change asked of ${node}: ${e instanceof Error ? e.message : String(e)}`);
      return no(`no answer from \`${node}\`: nothing was changed there that this node knows of`);
    }
    if (!r.ok) return r;
    answers.push(r.answer);
  }
  return { ok: true, text: answers.join('\n') };
}

/** `<name>` or `<node>/<name>`, as a project's `tools` write a tool (the agent's words are not parsed text). */
function isEntry(x: unknown): x is string {
  if (typeof x !== 'string') return false;
  const m = /^(?:([^/]+)\/)?([^/]+)$/.exec(x);
  return !!m && TOOL_NAME.test(m[2]!) && (m[1] === undefined || !('error' in parseThing(`node:${m[1]}`)));
}
const ENTRY_FORM = "a tool as a project's `tools` write it: `<name>`, or `<node>/<name>` for another node's";

/**
 * What an edit is in itself, whatever any project has (D19): a plug's form, and an add's slug, repositories,
 * organisation and plugs, judged by the deciding node's own `fits` against a configuration with no project. A
 * definition is judged against the node's tools, by the caller.
 */
function inItself(e: ConfigEdit, node: string): Fit {
  if ('plug' in e) return isEntry(e.plug) ? OK : no(`\`${String(e.plug)}\` is not ${ENTRY_FORM}`);
  if ('unplug' in e) return isEntry(e.unplug) ? OK : no(`\`${String(e.unplug)}\` is not ${ENTRY_FORM}`);
  if (!('add' in e)) return OK;
  const { plug, organisation, ...rest } = e.add;
  if (organisation !== undefined && typeof organisation !== 'string') return no('an add names its organisation by its name');
  if (plug !== undefined && !(Array.isArray(plug) && plug.every(isEntry))) return no(`an add plugs in tools, each ${ENTRY_FORM}`);
  const add = { ...rest, ...(organisation !== undefined ? { organisation } : {}) };
  // Whether the node holds the organisation, has the slug or a sandbox of it is the deciding node's to say at Apply.
  return fits({ add }, { kind: 'node', name: '', node }, { projects: [] }, [], { node, from: node, sandboxes: [], held: organisation !== undefined ? [organisation] : [] });
}

/** A plug of another node's tool, judged as if that node opens it: whether it does is asked at Apply, for that change (D2). */
function assumedOpen(e: ConfigEdit, node: string): Pick<FitsContext, 'catalogue'> {
  const m = 'plug' in e ? /^([^/]+)\/([^/]+)$/.exec(e.plug) : null;
  return m && m[1] !== node ? { catalogue: [{ name: m[2]! }] } : {};
}

/** A proposal as it is made: the asks Apply will make, where they are decided, and where it waits. */
interface Draft {
  goal?: string;
  asks: readonly ConfigAsk[];
  /** Another node that decides it; none: this one. */
  node?: string;
  /** The project's slug: the one changed, or the one added. */
  project: string;
  /** The conversation's own project on this node: judged whole, its tools shown before and after. */
  own: boolean;
  conversation: string;
  /** The platform's user id of who asked; none: nobody. */
  asker?: string;
}

/** The proposal judged before it is kept (see the head of this file); for the conversation's own project, its tools before and after. */
function judged(d: Draft, deps: ChangesChat): { ok: true; shown?: { before: string[]; after: string[] } } | { ok: false; why: string } {
  const node = d.node ?? deps.node;
  for (const a of d.asks) {
    const f = inItself(a.edit, node);
    if (!f.ok) return f;
  }
  if (d.node !== undefined) return { ok: true };
  const read = deps.config.read();
  if (!read.ok) return read;
  let { config, history } = read;
  const sandboxes = deps.sandboxes();
  for (const a of d.asks) {
    // Of another project nothing is read: a definition is the node's, and is judged against its tools alone.
    if (!d.own && !('define' in a.edit)) continue;
    const f = fits(a.edit, a.on, config, history, { node, from: node, sandboxes, ...assumedOpen(a.edit, node) });
    if (!f.ok) return f;
    const done = apply(a.edit, a.on, config, history);
    config = done.config;
    history = [...history, { at: '', ask: a.id, ...done.line }];
  }
  if (!d.own) return { ok: true };
  const after = config.projects.find((p) => p.slug === d.project);
  // The undo of an add takes the project out: nothing of it is left to show, and its undo is judged on the add's line.
  if (!after) return { ok: true };
  const before = read.config.projects.find((p) => p.slug === d.project)?.tools ?? [];
  return { ok: true, shown: { before: [...before], after: [...(after.tools ?? [])] } };
}

const cardView = (p: ChangeProposal, deps: ChangesChat, state: ProposalState, by?: string, note?: string): MessageView => ({
  kind: 'proposal',
  proposal: proposalCard(p, deps.node, deps.secretSet),
  state,
  ...(by ? { by } : {}),
  // A card somebody decided says when: it is not rewritten when the project changes later (an undo, another change).
  ...(state === 'applied' || state === 'dismissed' ? { at: new Date(now(deps)).toISOString() } : {}),
  ...(note ? { note } : {}),
});

/** Judged, kept, shown, and its card remembered; nothing changed and nobody asked. */
async function propose(d: Draft, deps: ChangesChat, post: Post): Promise<{ ok: true; id: string } | { ok: false; why: string }> {
  const j = judged(d, deps);
  if (!j.ok) return j;
  const p = deps.proposals.addProposal(
    {
      ...(d.node !== undefined ? { node: d.node } : {}),
      project: d.project,
      conversation: d.conversation,
      asks: d.asks.map((a) => ({ on: a.on, edit: a.edit })),
      ...(d.goal ? { goal: d.goal } : {}),
      ...(j.shown ? { shown: j.shown } : {}),
      ...(d.asker ? { asker: d.asker } : {}),
    },
    now(deps),
  );
  const ref = await post(cardView(p, deps, 'pending')).catch(() => undefined);
  if (!ref) {
    // A card nobody can press is no proposal: it never applies.
    deps.proposals.patchProposal(p.id, { state: 'dismissed' });
    return no('the proposal could not be shown in this conversation, so nothing was proposed');
  }
  deps.proposals.patchProposal(p.id, { card: { conv: ref.conv, id: ref.id, ...(ref.thread ? { thread: ref.thread } : {}), ...(ref.marked ? { marked: true as const } : {}) } });
  const copies = await delivered(p, deps);
  if (copies.length) deps.proposals.patchProposal(p.id, { copies });
  return { ok: true, id: p.id };
}

/**
 * The inbox's half of a proposal: the same card in the direct conversation of each of the node's operators on the
 * conversation's surface, the asker left out (their card is in the conversation). One that cannot be reached is
 * skipped: the card in the conversation and the page that lists what waits still hold the proposal.
 */
async function delivered(p: ChangeProposal, deps: ChangesChat): Promise<{ conv: string; id: string }[]> {
  const inbox = deps.inbox;
  if (!inbox) return [];
  const out: { conv: string; id: string }[] = [];
  for (const user of new Set(inbox.operators(p.conversation))) {
    if (user === p.asker) continue;
    try {
      const ref = await inbox.direct(p.conversation, user, cardView(p, deps, 'pending'));
      if (ref) out.push({ conv: ref.conv, id: ref.id });
    } catch (e) {
      log.warn(`proposal ${p.id}: not shown to an operator: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

// ── typed: `/aven plug|unplug|undo|add …` ────────────────────────────────────────────────────────────────────────

/** Who typed, and where: the conversation's project, and the key a proposal waits in. */
export interface ChangeCaller extends Who {
  /** The conversation's project on this node, when it has one: the project of a change that names none. */
  project?: string;
  /** The conversation key the ask is made in (its tenant and surface included). */
  conversation: string;
}

/** A typed change (see the head of this file): the typist's answer, a change made or a refusal. */
export async function chatChange(text: string, caller: ChangeCaller, deps: ChangesChat): Promise<string> {
  const c = parseChange(text);
  if ('error' in c) return c.error;
  const project: Thing | undefined = c.project ?? (caller.project !== undefined ? { kind: 'project', name: caller.project } : undefined);
  if (!project) return 'This conversation has no project: name it, as in `plug tool:<name> into project:<slug>`.';
  const typist = personOf(deps.surface, caller.tenant, caller.user, caller.home);
  const who = { from: deps.node, person: typist, speaker: typist, conversation: caller.conversation };
  const far = farNode(project, deps.node);
  if (far !== undefined) {
    const r = await askThere(deps.remote, far, asksFor({ edit: c.edit, project }, who, [], deps.newId));
    return r.ok ? r.text : r.why;
  }
  const here = there(project);
  const read = deps.config.read();
  if (!read.ok) return read.why;
  const asks = asksFor({ edit: c.edit, project: here }, who, read.history, deps.newId);
  // The typist's own ask, made or refused: a refusal by the rules has its record line, and says who can make the change.
  const r = await deps.change(asks, 'chat');
  if (r.ok) return r.text;
  return r.why.startsWith(NOT_YOURS) ? `${r.why}. ${TYPED_REFUSED}` : r.why;
}

// ── a card's Apply and Dismiss ───────────────────────────────────────────────────────────────────────────────────

/** What a press does: said to the presser alone, and the card as it now stands, where it was posted. */
export interface Decided {
  reply?: string;
  card?: MessageView;
  at?: MsgRef;
  /** The card's copies in the operators' direct conversations (the inbox), marked as the card is. */
  copies?: MsgRef[];
  /** The proposal's conversation: the surface its cards are on. */
  conversation?: string;
}

/** Where a decided proposal's cards are: its own, its copies, and the conversation whose surface they are on. */
const cardsOf = (p: ChangeProposal): Pick<Decided, 'at' | 'copies' | 'conversation'> => ({
  ...(p.card ? { at: p.card } : {}),
  ...(p.copies?.length ? { copies: p.copies } : {}),
  conversation: p.conversation,
});

/**
 * Marks every card of a decided proposal: its own where it was posted (else the message pressed, on the presser's
 * surface), and each operator's copy. With the inbox the cards are rewritten on the surface of the proposal's
 * conversation, which a press on another surface's page does not have; without, through `update`, the presser's.
 */
export async function showDecision(r: Decided, deps: Pick<ChangesChat, 'inbox'>, pressed: MsgRef | undefined, update: (ref: MsgRef, view: MessageView) => Promise<void>): Promise<void> {
  const card = r.card;
  if (!card) return;
  // A card that cannot be rewritten (a surface that no longer runs, a workspace gone) is logged: the decision stands
  // and the presser still reads their answer. `async`, so a driver that throws at once is caught like one that rejects.
  const tried = async (what: () => Promise<void>): Promise<void> => {
    try {
      await what();
    } catch (e) {
      log.error(`proposal card update: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const there = (ref: MsgRef) => (): Promise<void> => (deps.inbox && r.conversation !== undefined ? deps.inbox.show(r.conversation, ref, card) : update(ref, card));
  if (r.at) await tried(there(r.at));
  else if (pressed) await tried(() => update(pressed, card));
  for (const c of r.copies ?? []) await tried(there(c));
}

/** Proposals whose Apply is running: a second press meanwhile does not make the change twice. */
const applying = new Set<string>();

/** Why a proposal can no longer be decided; one that has just expired is marked so, with its card. */
function undecidable(p: ChangeProposal | undefined, deps: ChangesChat): Decided | undefined {
  if (!p) return { reply: 'This proposal is no longer kept: nothing was changed.' };
  if (applying.has(p.id)) return { reply: 'This proposal is being applied just now.' };
  if (p.state !== 'pending') return { reply: `This proposal was ${p.state === 'applied' ? 'already applied' : p.state}: nothing was changed.` };
  if (!proposalExpired(p, now(deps))) return undefined;
  deps.proposals.patchProposal(p.id, { state: 'expired' });
  return { reply: 'This proposal has expired: a proposal waits seven days. Nothing was changed; ask again if it is still wanted.', card: cardView(p, deps, 'expired'), ...cardsOf(p) };
}

/** Apply (D8, D19): the presser's own asks, the asker as their speaker (see the head of this file). */
export async function applyProposal(id: string, presser: Who, deps: ChangesChat): Promise<Decided> {
  const p = deps.proposals.getProposal(id);
  const stop = undecidable(p, deps);
  if (stop || !p) return stop!;
  const person = personOf(deps.surface, presser.tenant, presser.user, presser.home);
  const speaker = p.asker ? personAt(p.conversation, p.asker, deps) : undefined;
  const far = p.node !== undefined && p.node !== deps.node ? p.node : undefined;
  // Pressed on another node (`node-word-changes`): the asks are that node's, decided by the authority its press came
  // with, and written into this node's record by it. Nothing is asked of a third node in that node's name.
  const from = presser.far;
  if (from && far !== undefined) return { reply: FAR_THIRD(deps.node, far) };
  if (from?.signIn) return { reply: farRefused(deps.node, from, formatThing(p.asks[0]!.on)) };
  const asking = from ? farWho(from) : { from: deps.node, person };
  const asks: ConfigAsk[] = p.asks.map((a) => ({ id: idOf(deps), ...asking, ...(speaker ? { speaker } : {}), conversation: p.conversation, on: a.on, edit: a.edit }));
  applying.add(p.id);
  let out: Out;
  try {
    if (far !== undefined) out = await askThere(deps.remote, far, asks);
    else {
      // Whoever applies agrees to what the card shows (D8): a project changed since is asked about again. Judged with
      // the write, on the file in force then (changeconfig.ts `Expect`), so a change made while a holder answers is seen.
      const shown = p.shown;
      const changed = `\`${p.project}\` changed since this proposal: its tools are not what the card shows, so nothing was written. Ask again.`;
      const expect = shown ? (c: ConfigJson) => (sameTools(shown.before, c.projects.find((x) => x.slug === p.project)?.tools ?? []) ? undefined : changed) : undefined;
      // Another node's asks come in as the link's (`via: link`): heard as that node's, never as a person's of this
      // node whose name they happen to carry (authority.ts `heard`). The link wrote its line for the press, an ask to
      // open the project; the change's own lines are written here, one for each ask, as changeconfig.ts writes them
      // for a change made in the chat. (The undo of an add is recorded on the project: remotechange.ts' gap.)
      // Only what was put to the rules is an ask: a file not in force, or a project changed since the card, is nobody's (changeconfig.ts).
      let checked = false;
      const by = from && { check: (a: Ask, via: 'link') => ((checked = true), from.authority.check(a, via)), record: (...x: Parameters<Authority['record']>) => from.authority.record(...x) };
      const r = await deps.change(asks, from ? 'link' : 'chat', by, expect);
      if (from && checked) {
        const byRules = !r.ok && r.why.startsWith(NOT_YOURS);
        for (const a of asks) {
          const k = kernelAsk(a);
          from.authority.record(k, r.ok ? from.authority.check(k, 'link') : { ok: false }, 'link', r.ok || byRules ? undefined : r.why);
        }
      }
      out = r.ok ? { ok: true, text: r.text } : r;
    }
  } finally {
    applying.delete(p.id);
  }
  // A refusal by this node's rules (changeconfig.ts `NOT_YOURS`) also says what happens to the card; a change that
  // did not fit, and another node's answer, are said as they came.
  if (!out.ok && from && out.why.startsWith(NOT_YOURS)) return { reply: farRefused(deps.node, from, out.why.match(/`([^`]+)`/)?.[1] ?? 'node') };
  if (!out.ok) return { reply: far === undefined && out.why.startsWith(NOT_YOURS) ? `${out.why}. ${CARD_STAYS}` : out.why };
  deps.proposals.patchProposal(p.id, { state: 'applied' });
  const who = decidedBy(p, presser, deps, out.text);
  return { card: cardView(p, deps, 'applied', who.by, who.note), ...cardsOf(p) };
}

/** Dismiss (D8): the asker's, or a presser's who could apply it; for another node's proposal, the asker's or an operator's of this node. */
export function dismissProposal(id: string, presser: Who, deps: ChangesChat): Decided {
  const p = deps.proposals.getProposal(id);
  const stop = undecidable(p, deps);
  if (stop || !p) return stop!;
  const person = personOf(deps.surface, presser.tenant, presser.user, presser.home);
  const far = p.node !== undefined && p.node !== deps.node;
  // Where the organisation names a provider, a press from another node that proved nobody decides nothing, the asker's too.
  if (presser.far?.signIn) return { reply: farRefused(deps.node, presser.far, formatThing(p.asks[0]!.on)) };
  const asked = p.asker !== undefined && personAt(p.conversation, p.asker, deps) === person;
  if (!asked && !(presser.far ? farMay(p, presser.far, deps) : mayDecide(p, person, deps))) {
    return { reply: far ? "Only the asker, or one of this node's operators, may dismiss a proposal another node decides: it is still waiting." : 'Only the asker, or somebody who could apply it, may dismiss this proposal: it is still waiting.' };
  }
  deps.proposals.patchProposal(p.id, { state: 'dismissed' });
  const who = decidedBy(p, presser, deps);
  return { card: cardView(p, deps, 'dismissed', who.by, who.note), ...cardsOf(p) };
}

/**
 * Whether a person could decide a proposal, with no record line: every ask of it is theirs to make by this node's
 * rules; for a proposal another node decides, which this node cannot judge, one of this node's operators.
 */
function mayDecide(p: ChangeProposal, person: string, deps: ChangesChat): boolean {
  if (p.node !== undefined && p.node !== deps.node) return deps.authority.facts(now(deps)).operator(person);
  return p.asks.every((a) => deps.authority.check(kernelAsk({ id: idOf(deps), from: deps.node, person, conversation: p.conversation, on: a.on, edit: a.edit }), 'chat').ok);
}

/**
 * The inbox as data (`proposal-inbox`): the proposals that wait and that this person could decide, the oldest first,
 * each as its card shows it. Nobody is asked and nothing is recorded: a press is.
 */
export function waiting(who: Who, deps: ChangesChat): Extract<MessageView, { kind: 'proposal' }>[] {
  const person = personOf(deps.surface, who.tenant, who.user, who.home);
  const t = now(deps);
  return deps.proposals
    .listProposals()
    .filter((p) => p.state === 'pending' && !proposalExpired(p, t) && mayDecide(p, person, deps))
    .map((p) => ({ kind: 'proposal' as const, proposal: proposalCard(p, deps.node, deps.secretSet), state: 'pending' as const }));
}

// ── the agent's `propose_change` (D9, D18, D19) ──────────────────────────────────────────────────────────────────

const EDITS = ['plug', 'unplug', 'undo', 'define', 'add'] as const;
const DEFINED_THERE = 'A new tool is defined on the node that will hold its credential, by a person there: `define` is for a project of this node.';

/**
 * The call's words as a change (D9, D18): exactly one edit, and `project` naming another project of this node or a
 * member node's, or `add` naming its own. What is given is not parsed text: a value of the wrong kind is said here,
 * the rest — a slug's form, a definition's content — by `fits`, as for any proposal.
 */
export function agentChange(args: Record<string, unknown>): ChangeText | { error: string } {
  if (args.need !== undefined) return { error: 'A method suggestion cannot be combined with a configuration change.' };
  const given = EDITS.filter((k) => args[k] !== undefined);
  if (given.length !== 1) return { error: 'propose_change takes exactly one of `plug`, `unplug`, `undo`, `define` and `add`' };
  const k = given[0]!;
  const v = args[k];
  if (k === 'add') {
    if (args.project !== undefined) return { error: "an add names its project in `add`: its `slug`, and its `node` when it is a member node's, not in `project`" };
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: '`add` is the project to add: `{"slug", "repos"}`, and `"node"`, `"organisation"`, `"plug"` when wanted' };
    const a = v as Record<string, unknown>;
    const node = a.node === undefined ? undefined : typeof a.node === 'string' ? parseThing(`node:${a.node}`) : { error: '' };
    if (node && 'error' in node) return { error: '`add.node` names a member node by its name' };
    const add = { slug: a.slug as string, ...(a.organisation !== undefined ? { organisation: a.organisation as string } : {}), repos: a.repos as string[], ...(a.plug !== undefined ? { plug: a.plug as string[] } : {}) };
    return { edit: { add }, project: { kind: 'project', name: String(a.slug), ...(node?.node !== undefined ? { node: node.node } : {}) } };
  }
  let project: Thing | undefined;
  if (args.project !== undefined) {
    const t = typeof args.project === 'string' && !/\s/.test(args.project) ? parseThing(`project:${args.project}`) : undefined;
    if (!t || 'error' in t || t.kind !== 'project') return { error: '`project` names a project: `<slug>` on this node, `<node>/<slug>` on a member node' };
    project = t;
  }
  const withProject = (edit: ConfigEdit): ChangeText => (project ? { edit, project } : { edit });
  if (k === 'plug' || k === 'unplug') {
    if (!isEntry(v)) return { error: `\`${k}\` is ${ENTRY_FORM}` };
    return withProject(k === 'plug' ? { plug: v } : { unplug: v });
  }
  if (k === 'undo') return v === true ? withProject({ undo: true }) : { error: "`undo` is `true`: the project's last change undone" };
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: '`define` is a new tool\'s definition: an object with its "name", its https "url" and its "headers"' };
  return withProject({ define: v as ToolDefinition });
}

/** The session's side the agent's proposals need: who spoke its turn, and where its conversation shows a card. */
export interface AgentProposalDeps {
  /** A suggestion for an existing connection. No grant, card or remote action is involved. */
  needs?: { project(slug: string): ProjectConfig | undefined; store: Pick<Store, 'addToolNeed'> };
  /** Who spoke the running turn of a conversation: the platform's user id (turn.ts `turnOn(key)?.speaker`); none: nobody. */
  speaker: (conversationKey: string) => string | undefined;
  /** Shows a card in a session's conversation (`sessionCardPoster`); undefined: it has nowhere to show one. */
  post: (conversationKey: string, view: MessageView) => Promise<MsgRef | undefined>;
}

const refused = (text: string): ToolResult => ({ text, isError: true });

/** A thing of this node as a refusal names it. */
const thingSaid = (t: Thing, project: string): string =>
  t.kind === 'node' ? `the node (for \`${project}\`: a project to add, a new tool of the node, or another project's last change undone)` : `\`${t.name}\``;

/** What the agent reads when it proposes beyond its own project with no rule that lets its project. */
export const beyondOwn = (slug: string, what: string, node: string): string =>
  `not proposed: \`${slug}\`'s agent proposes changes of \`${slug}\` alone, and this one is a change of ${what}. ` +
  `One of \`${node}\`'s operators can let this project propose more: \`allow project:${slug} change node\` covers every project of \`${node}\`, a project to add and its member nodes' projects; \`allow project:${slug} change project:<slug>\` the tools of one project. ` +
  'Say so to the person who asked; nothing was put before anybody.';

/**
 * `propose_change`'s seam (hosttools.ts `Propose`): always a proposal, never a change, even when the speaker could
 * make it. The asker is the turn's speaker, or nobody in a session nobody owns. For another project the answer is
 * only whether the proposal was made (D19); for the session's own, a plug refused says what the project can plug in.
 */
export function agentProposals(deps: ChangesChat, session: AgentProposalDeps): Propose {
  return async (caller: HostCaller, args) => {
    if (args.need !== undefined) {
      const p = session.needs?.project(caller.slug);
      // Bind feedback now, even when the project inherits the node's own organisation.
      const need = p && requestedMethod(p, args, deps.authority.facts(now(deps)).projectOrg({ kind: 'project', name: p.slug }), servedServers(p));
      if (!session.needs || !need) return refused('Use need alone with a tool already connected to this project, a method name and an optional one-line goal.');
      return session.needs.store.addToolNeed(caller.conversationKey, need, now(deps))
        ? { text: 'Noted for the operators. No tool or permission changed.' }
        : refused('This project has too many open suggestions.');
    }
    const goal = goalText(args.goal);
    if (args.goal !== undefined && !goal) return refused('Use a brief goal on one line (240 characters at most).');
    const c = agentChange(args);
    if ('error' in c) return refused(c.error);
    // In a conversation another node holds with this project the card is that conversation's, where the people of
    // that node press it as their node's word (`node-word-changes`), and the page Node's here, for this node's own.
    const far = farNode(c.project, deps.node);
    if (far !== undefined && 'define' in c.edit) return refused(DEFINED_THERE);
    if (far !== undefined && !deps.authority.facts(now(deps)).nodes.includes(far)) {
      return refused(`\`${far}\` is no member node: a change is proposed for this node, or for a node of the organisations it holds`);
    }
    const project: Thing = c.project ? (far !== undefined ? c.project : there(c.project)) : { kind: 'project', name: caller.slug };
    const own = far === undefined && !('add' in c.edit) && project.name === caller.slug;
    // Only the session's own project's history routes its undo here: of another project nothing is read, and the
    // node that decides routes the undo by its own history at Apply (changeconfig.ts).
    const read = own ? deps.config.read() : undefined;
    if (read && !read.ok) return refused(read.why);
    const asks = asksFor({ edit: c.edit, project }, { from: deps.node }, read?.ok ? read.history : [], deps.newId);
    // Beyond its own project a project's agent proposes only what a rule lets its sessions change (`proposal-inbox`):
    // for a member node's project, this node, whose operators answer for what leaves it in its people's names.
    if (!own) {
      // An undo of another project may be the undo of its add, a change of the node, which only that project's
      // history says (changeconfig.ts routes it at Apply); nothing of it is read here (D19), so it needs the node.
      const NODE: Thing = { kind: 'node', name: '' };
      const beyond: Thing[] = far !== undefined || 'undo' in c.edit ? [NODE] : asks.map((a) => a.on);
      const closed = beyond.find((t) => !deps.authority.projectMay(caller.slug, 'change', t));
      if (closed) return refused(beyondOwn(caller.slug, far !== undefined ? `\`${far}\`'s \`${project.name}\`` : thingSaid(closed, project.name), deps.node));
    }
    const asker = session.speaker(caller.conversationKey);
    const made = await propose(
      { asks, ...(far !== undefined ? { node: far } : {}), project: project.name, own, conversation: caller.conversationKey, ...(asker ? { asker } : {}), ...(goal ? { goal } : {}) },
      deps,
      (view) => session.post(caller.conversationKey, view),
    );
    if (made.ok) return { text: AGENT_PROPOSED };
    return refused(own && 'plug' in c.edit ? withPluggable(made.why, c.edit.plug, project.name, deps) : made.why);
  };
}

/**
 * For the session's own project only (D9, D19): a refused plug, and what the project can plug in: this node's tools
 * it may have, and for a project of an organisation what the kept catalogue says other nodes open to it.
 */
function withPluggable(why: string, entry: string, slug: string, deps: ChangesChat): string {
  const read = deps.config.read();
  if (!read.ok) return why;
  const p = read.config.projects.find((x) => x.slug === slug);
  if (!p || (p.tools ?? []).includes(entry)) return why;
  const candidates = [...(read.config.tools ?? []).map((t) => t.name), ...read.config.projects.map((x) => `memory-${x.slug}`)];
  const opened = typeof p.organisation === 'string' && deps.kept ? deps.kept(p.organisation) : [];
  const can = [
    ...candidates.filter((t) => fits({ plug: t }, { kind: 'project', name: slug }, read.config, read.history, { node: deps.node, from: deps.node }).ok),
    ...opened.filter((t) => !(p.tools ?? []).includes(t)),
  ];
  const own = can.length ? can.map((t) => `\`${t}\``).join(', ') : "none of this node's tools";
  return `${why}. \`${slug}\` can plug in ${own}, or \`<node>/<name>\`: a tool another node opens to its organisation`;
}

/**
 * Where a session's conversation shows a card: the running turn's own place (its status message's channel and
 * thread), or a direct message's channel, on the conversation's own surface; marked when the conversation holds
 * another domain's data (agent-messaging D14). Undefined for a conversation with neither.
 */
export function sessionCardPoster(store: Pick<Store, 'getChat' | 'getMarks'>, driverFor: DriverFor): AgentProposalDeps['post'] {
  return async (key, view) => {
    const inflight = store.getChat(key)?.inflight;
    const conv = inflight?.channel ?? /^dm:([^:]+):/.exec(splitTeam(key).base)?.[1];
    if (!conv) return undefined;
    const thread = inflight?.msgThreadTs;
    const marked = Object.keys(store.getMarks(key)).length ? ({ marked: true } as const) : {};
    const ref = await driverForKey(driverFor, key).post({ conv, ...(thread ? { thread } : {}), ...marked }, view);
    return { ...ref, ...(thread ? { thread } : {}) };
  };
}
