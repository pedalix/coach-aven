// Platform-neutral view models: WHAT the core wants shown, never HOW. Each chat driver
// renders them to its own platform (the Slack driver to Block Kit via blocks.ts). Text is
// GitHub markdown as the agent wrote it; converting it is the driver's job.
//
// This file grows one PR at a time (OpenSpec chat-driver-interface): the turn path's
// messages, then the interaction surface's dialogs/private replies/Home; commands and
// pollers add theirs later.

import type { OperatorPart, OperatorProject } from '../operators.js';
import type { AskQuestion } from '../claudeSession.js';
import type { ConfigEdit, ToolDefinition } from '../changes.js';
import type { ProjectConfig } from '../projects.js';
import type { ChangeProposal, PrWatch, ProposalState, RoutineRecord } from '../state.js';
import type { Ticket, TicketComment } from '../trackers/tracker.js';

/** What a held-message card shows (agent-messaging D9): the record's id rides on the buttons. */
export interface HeldCard {
  id: string;
  kind: 'task' | 'reply';
  target: string;
  text: string;
  why: string;
}

/**
 * A new tool's definition as a proposal shows it (OpenSpec chat-write-path D8; config-writes "The picture shows
 * names without values"): what whoever applies agrees to send where, and nothing that would put a credential in the
 * chat. The address without its query or fragment, where a key may ride, and without a user and password; the names
 * of its headers, never their values; the secrets they name (`${secret:NAME}`), each marked set or not. A value
 * lives on the node that decides (`ProposalCard.node`), in `secrets/<tool>/<NAME>`, put there by `aven secret set`
 * on that machine (D12). `address` is absent when the definition has none that parses; `query` says it has a query,
 * which Apply writes and every call sends, so whoever applies knows the address shown is not all of it.
 */
export interface ToolShown {
  name: string;
  address?: string;
  query?: true;
  headers: string[];
  secrets: { name: string; set: boolean }[];
}
/**
 * One edit as the card names it: a tool as the project's `tools` write it (`<name>`, `<node>/<name>`; another node's
 * own tool, in an edit that node decides, with its holder), a new tool,
 * a project's last change undone, or a project added with its slug, organisation (none: a local one), repositories
 * and the tools it plugs in (D8), and the undo of an add, which takes it out of the node.
 */
export type ProposalEdit =
  | { plug: string }
  | { unplug: string }
  | { undo: true }
  | { undo: true; project: string }
  | { define: ToolShown }
  | { add: { slug: string; organisation?: string; repos: string[]; plug: string[] } };

/** What a proposal's card shows (D8): the node that decides, the project, the edits, who asked. Only the id rides on Apply and Dismiss. */
export interface ProposalCard {
  id: string;
  node: string;
  project: string;
  edits: ProposalEdit[];
  /** The session's own project only (D19): its tools when the proposal was made, and what they would become. */
  tools?: { before: string[]; after: string[] };
  /** Who asked: the platform's user id in the conversation; none: nobody (a session nobody owns). */
  asker?: string;
  /** Another node decides (`node` is not this one): Apply sends the presser's own ask there (D19). */
  far?: true;
}

/**
 * What a waiting card says of who makes it happen, with the node's name as the renderer marks up code. On this node:
 * its operators, or whom a rule lets (the kernel's two ways; "somebody who may" left a reader asking who). On
 * another node: whoever presses asks that node in their own name, and its rules decide.
 */
export function proposalWaits<T>(p: Pick<ProposalCard, 'node' | 'far'>, code: (s: string) => T): (string | T)[] {
  if (!p.far) return ["Nothing changes until one of this node's operators, or somebody a rule lets, presses Apply."];
  return ['Apply asks ', code(p.node), ' in the name of whoever presses it: nothing changes unless ', code(p.node), ' lets them.'];
}

/** When a card was decided, as its footer says it: `2026-12-11 08:57 UTC`. A card states what was done then; a later change does not rewrite it. */
export const decidedAt = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** Whether `tool` has a value for its secret `name` on this machine (secrets.ts: `secretValue(tool, name) !== undefined`). A yes or a no: never the value. */
export type SecretSet = (tool: string, name: string) => boolean;

/**
 * The card of a stored proposal, as this node (`node`) shows it: from the proposal alone, since what it shows of
 * the session's own project is kept in it (`shown`) and nothing of any other project is read (D19); only the
 * secrets' marks are read now, so a value put on the machine since shows as set. Every string goes through
 * `shownText`: the asker wrote it, and the person who applies must read every line as it is.
 */
export function proposalCard(p: ChangeProposal, node: string, secretSet: SecretSet): ProposalCard {
  const far = p.node !== undefined && p.node !== node ? p.node : undefined;
  return {
    id: p.id,
    node: shownText(p.node ?? node),
    project: shownText(p.project),
    edits: p.asks.map((a) => proposalEdit(a.edit, secretSet, far)),
    ...(p.shown ? { tools: { before: p.shown.before.map(shownText), after: p.shown.after.map(shownText) } } : {}),
    ...(p.asker ? { asker: p.asker } : {}),
    ...(far !== undefined ? { far: true as const } : {}),
  };
}

/** The longest a string the asker wrote is shown, in code points: a card has room for every line (a Slack section holds 3000 characters). */
export const SHOWN_MAX = 120;
// What would let a string break out of its place on a card: the C0 and C1 controls (a newline forges a line of its
// own, "✅ Applied" say), the line and paragraph separators, and the bidi controls that reorder what follows (U+202E).
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u{61c}\u{200e}\u{200f}\u{2028}\u{2029}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu;

/**
 * A string from a definition or an edit as a card shows it, on one line and in order: each unsafe character as
 * `\u{…}` text, and past SHOWN_MAX cut where the card says so (`… (3000 characters)`). Markup is the renderers' to
 * escape, each in its own dialect.
 */
export function shownText(s: string): string {
  const cps = [...s.replace(UNSAFE, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`)];
  return cps.length > SHOWN_MAX ? `${cps.slice(0, SHOWN_MAX).join('')}… (${[...s].length} characters)` : cps.join('');
}

// RFC 9110's token: a header name that can be sent at all. Any other is shown as JSON, quoted, so a name that only
// dresses the card (it fails every call) looks like what it is.
const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const headerShown = (h: string): string => shownText(HEADER_TOKEN.test(h) ? h : JSON.stringify(h));

/**
 * One edit as the card names it. `far`: the node that decides it when that is not this one (D8): a bare tool name
 * there is that node's own, so the card names it with its holder (`vm/tracker`) and a reader here does not take it
 * for this node's `tracker`; `server/monitoring` is shown as written.
 */
function proposalEdit(e: ConfigEdit, secretSet: SecretSet, far?: string): ProposalEdit {
  const held = (entry: string): string => shownText(far !== undefined && !entry.includes('/') ? `${far}/${entry}` : entry);
  if ('define' in e) return { define: toolShown(e.define, secretSet) };
  if ('plug' in e) return { plug: held(e.plug) };
  if ('unplug' in e) return { unplug: held(e.unplug) };
  if ('undo' in e) return 'project' in e ? { undo: true, project: shownText(e.project) } : { undo: true };
  if ('add' in e) {
    const a = e.add;
    return { add: { slug: shownText(a.slug), ...(a.organisation !== undefined ? { organisation: shownText(a.organisation) } : {}), repos: a.repos.map(shownText), plug: (a.plug ?? []).map(held) } };
  }
  const unknown: never = e; // a new kind of edit is shown on purpose, never as one of these
  return unknown;
}

const SECRET_REF = /\$\{secret:([A-Z0-9_]+)\}/g;

function toolShown(d: ToolDefinition, secretSet: SecretSet): ToolShown {
  const headers = d.headers && typeof d.headers === 'object' && !Array.isArray(d.headers) ? Object.entries(d.headers) : [];
  const names = [...new Set(headers.flatMap(([, v]) => (typeof v === 'string' ? [...v.matchAll(SECRET_REF)].map((m) => m[1]!) : [])))];
  // secrets.ts refuses a name that is no tool's (it guards the path): such a tool has no value anywhere.
  const set = (name: string): boolean => {
    try {
      return secretSet(d.name, name);
    } catch {
      return false;
    }
  };
  const address = addressOf(d.url);
  return {
    name: shownText(String(d.name)),
    ...(address ? { address: shownText(address.shown), ...(address.query ? { query: true as const } : {}) } : {}),
    headers: headers.map(([h]) => headerShown(h)),
    secrets: names.map((name) => ({ name: shownText(name), set: set(name) })),
  };
}

/** Scheme, host, port and path: the URL parser drops what else an address may carry (user, password, query, fragment) for us to leave out; whether it had a query. */
function addressOf(url: unknown): { shown: string; query: boolean } | undefined {
  try {
    const u = new URL(typeof url === 'string' ? url : '');
    return { shown: `${u.protocol}//${u.host}${u.pathname}`, query: u.search !== '' };
  } catch {
    return undefined;
  }
}

// Context a completed answer needs for its follow-up buttons (Report to YouTrack, session
// panel): which conversation to enqueue a turn under, and where to post it.
export interface FollowUp {
  key: string;
  channel: string;
  threadTs?: string;
}

// The "how did I get here" affordance on a finished answer: a compact step-count/duration
// context line plus a "🧭 Show steps" button. The button carries ONLY the turnId — the trail
// itself lives in the engine's in-memory registry (events.ts fetches it on click and shows it
// ephemerally), so nothing heavy rides the message payload.
export interface TrailMeta {
  turnId: string;
  steps: number;
  elapsedMs: number;
}

// Everything a finished answer may decorate itself with. `ytReport` (the investigated ticket
// id) offers the "📝 Report to YouTrack" button; `ytDraft` marks this answer as a report
// DRAFT — it renders the "✏️ Edit & send" button instead of the usual follow-ups (a draft
// asking to be PR'd or re-reported would be noise). The draft TEXT lives server-side under
// `draftId` (turn.ts keeps it): Slack converts `markdown` blocks to `rich_text` on delivery,
// so the message's own blocks canNOT round-trip the draft — the button only carries the id.
export interface AnswerOpts {
  followUp?: FollowUp;
  trail?: TrailMeta;
  ytReport?: string;
  ytDraft?: { ticket: string; draftId: string };
  // Present on the messages a person is allowed to rate: a turn's answer, and any
  // background update belonging to it. Everything else a turn posts (status card, skip
  // notices, agent questions, ticket drafts) deliberately carries no rating control, so a
  // person has exactly one verdict to give per turn — see feedback.ts.
  rate?: RateMeta;
}

// What a rating click has to carry back: the turn it judges, plus the project and
// conversation key the record is attributed to. Rides in the button value as JSON.
export interface RateMeta {
  turnId: string;
  slug: string;
  key: string;
}

// Every message the core posts or rewrites in a conversation. One closed union, so a driver
// that forgets a kind fails to typecheck instead of rendering nothing.
export type MessageView =
  // The live working message: one status line (phase, clock, recent steps) with the turn's
  // controls (🧭 Show steps, ✖ Cancel). `notify` is the short text platforms use for
  // notifications/fallbacks ("Working…", "In queue…", or the line itself).
  // `queued`: the turn waits for an earlier one on its key — a platform that would rather not
  // show a placeholder card for a waiting turn (Teams, where the answer then lands after it)
  // may acknowledge differently and materialise the card when the turn starts.
  | { kind: 'status'; line: string; turnId: string; notify: string; queued?: true }
  // A plain message with no controls: cancel/error/recovery notices, skip notices. As an
  // update it replaces whatever the message showed before, controls included.
  | { kind: 'text'; text: string }
  // A one-line headline the bot keeps rewriting (a routine's parent).
  // As an update it changes only the text — the message never had any layout to clear.
  | { kind: 'line'; text: string }
  // A message to another agent held for a person's Send (agent-messaging D9, D14): the target, the text,
  // why it is held, with Send / Dismiss while pending and its outcome once decided.
  | { kind: 'heldAsk'; held: HeldCard; state: 'pending' | 'sent' | 'dismissed'; by?: string; note?: string }
  // A change of the configuration held for a person's Apply (chat-write-path D8): the node, the project, the edits and
  // who asked, with Apply / Dismiss (`proposal_apply` / `proposal_dismiss`, value = the id) while pending; once
  // decided or expired, who decided it and the outcome; for one somebody applied or dismissed also when (`at`, an
  // ISO time): the card says what was done then, and nothing rewrites it when the project changes later.
  | { kind: 'proposal'; proposal: ProposalCard; state: ProposalState; by?: string; at?: string; note?: string }
  // PR feedback on a watched PR (CI, reviews) with the 🔧 Fix control.
  | { kind: 'autofixNotice'; watch: PrWatch; notes: string[] }
  // A ticket's one-line thread header, and the card that opens its thread.
  | { kind: 'ticketHeader'; ticket: Ticket; url: string; extras: string }
  | { kind: 'ticketCard'; ticket: Ticket; url: string; attachmentNames: string[]; flaggedBy?: string }
  // The soft deadline passed: the status freezes into a static card (controls stay).
  | { kind: 'background'; turnId: string; elapsedMs: number }
  // The background card's epitaph once the outcome was posted as a new message.
  | { kind: 'backgroundDone'; label: string; steps: number; elapsedMs: number }
  // A finished answer (or a 🔔 background update) with its decorations. `notice` is an
  // extra warning line under it (e.g. a failed YouTrack auto-post).
  | { kind: 'answer'; markdown: string; opts?: AnswerOpts; notice?: string }
  // A report the turn already posted to YouTrack on its own.
  | { kind: 'reported'; markdown: string; ticket: string; url: string; group: string }
  // A DM with no project hint: pick one of these (`pid` = the parked question).
  | { kind: 'projectPicker'; pid: string; projects: ProjectConfig[] }
  // An agent question with its options; `picks` = chosen option indices per question;
  // `done` renders the answered summary without controls.
  | {
      kind: 'question';
      questions: AskQuestion[];
      picks: Map<number, Set<number>>;
      multi: boolean;
      qid: string;
      done: boolean;
    };

// The "⚙️ Session" status card for one conversation.
export interface SessionPanelInfo {
  slug: string;
  repos: string[];
  mcp?: string[]; // MCP tool names
  hasSession: boolean;
  sessionSince?: string; // ChatRecord.updatedAt, ISO
  turnInFlight: boolean;
  prCreated: boolean;
  // Only for an operator, with OPERATOR_CONTROLS: the project's model, effort and grants, with their controls.
  operator?: OperatorProject;
  // The outcome of an operator control just pressed on this card: the card is redrawn whole, with this on top.
  note?: string;
  // With RULES=1 only (session-authority 4.7): the session as the rules name it — its id, the conversation key a rule
  // writes as `session:<id>`, and its owner as the rules name a person (`slack:U0OWEN`); no owner: nobody's session.
  session?: { id: string; owner?: string };
}

// The `/aven status` report.
export interface ProjectStatus {
  slug: string;
  repos: number;
  state?: string; // the driver's sandbox state ('started'/'stopped'); undefined = never created; 'unknown' = the listing failed
  sessions: number; // conversations bound to this project in state.json
  active: number; // conversations with a turn in flight right now
  openPRs?: number; // undefined = couldn't be determined
  jobs: number; // scheduled report routines
  sources?: string; // sources/sync.ts statusLine for projects with a `sources` block
}
export interface StatusReport {
  projects: ProjectStatus[];
  turnsInFlight: number;
  // Did the sandbox listing answer? A host that cannot be reached is a failed listing, never an empty one.
  sandboxesOk: boolean;
  githubOk: boolean;
  // Subscription quota line (ratelimit.ts) — operator info about OUR one Claude plan, so
  // only the home workspace's report carries it.
  claudeQuota?: string;
}

// Replies only the acting person sees (Slack: ephemeral).
export type PrivateView =
  | { kind: 'text'; text: string }
  // Agent-written markdown shown as-is (an answer, a memory file, a system prompt), with an
  // optional bold title line and a trailing note.
  | { kind: 'markdown'; markdown: string; title?: string; note?: string }
  | { kind: 'statusReport'; report: StatusReport }
  | { kind: 'access'; project: ProjectConfig }
  | { kind: 'routines'; routines: RoutineRecord[] }
  | { kind: 'allRoutines'; groups: { slug: string; routines: RoutineRecord[] }[] }
  // The memory index with a drill-down control per topic it links.
  | { kind: 'memoryIndex'; slug: string; markdown: string; note: string; topics: { title: string; file: string }[] }
  // `value` is the panel's own control payload (the conversation it describes), echoed by
  // its 🔄 Restart session button.
  | { kind: 'sessionPanel'; info: SessionPanelInfo; value: string };

// Pop-up dialogs (Slack: modals). Opened from a click; some are swapped in place once data
// arrives (ticket: loading → ticket | unavailable).
export type DialogView =
  | { kind: 'trail'; trail: { steps: string[]; elapsedMs: number; done: boolean } | undefined }
  | { kind: 'feedback'; meta: { turnId: string; slug: string; key: string; channel?: string; ts?: string } }
  | { kind: 'ticketLoading'; id: string }
  | { kind: 'ticket'; issue: Ticket; url: string; comments: TicketComment[]; attachmentNames: string[] }
  // No `url`: the installation no longer holds credentials for the ticket's tracker.
  | { kind: 'ticketUnavailable'; id: string; url?: string }
  // The report prompt the user may edit before the draft turn runs.
  | {
      kind: 'reportPrompt';
      ticket: string;
      prompt: string;
      contract: string;
      meta: { key: string; channel: string; threadTs?: string };
    }
  // A report draft, editable before it is posted to the ticket.
  | { kind: 'report'; ticket: string; draft: string; meta: { channel: string; ts: string; threadTs?: string } }
  | { kind: 'reportExpired'; ticket: string };

// The per-person home surface (Slack: the App Home tab). `projects` are the viewer tenant's;
// `prefix` is that tenant's channel-name wildcard. No projects → the onboarding view.
// `messaging`: some project has a `messaging` block — the cheat-sheet explains agents asking agents (D17).
// `outboundFiles`: the installation posts the agent's outbox (OUTBOUND_FILES=1) — the sheet says files can come back.
// `rules`: the rules are on (RULES=1) — the sheet teaches `rules`, `allow` and `revoke` (session-authority 4.7).
// `writes`: the bot may change its configuration (CONFIG_WRITES in force) — `plug`, `unplug`, `undo`, `add` and the
// proposal card (chat-write-path 4.7). Each is set exactly when the commands' router answers those verbs.
// `organisations`: those the node holds (RULES=1; src/org/chat.ts answers `login` and `logout`), shown to the node's own
// workspace only: a client workspace's person signs in by the name they know, and is not told whose else the node holds.
// `empty` on the onboarding view: the node itself holds no project yet and the viewer is of its own workspace. It
// loads so only where the bot writes its configuration, so the Home says how the first is added (chat-write-path D20).
export type HomeView = { kind: 'home'; projects: ProjectConfig[]; prefix: string; messaging?: boolean; outboundFiles?: boolean; operatorControls?: boolean; rules?: boolean; writes?: boolean; organisations?: readonly string[]; operator?: OperatorPart; notice?: string } | { kind: 'onboarding'; empty?: true };
