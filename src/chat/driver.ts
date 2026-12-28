// The chat driver interface (OpenSpec chat-driver-interface): everything the platform-
// neutral core does to a chat goes through it, so a new chat platform is one new driver,
// not a rewrite of the core. The run command (`orch slack`, `orch teams`, `orch web`) picks
// the default driver; `CHAT_SURFACES` adds others beside it (drivers.ts, surfaces.ts).
//
// Distinct from the SANDBOX driver (src/driver.ts): that one is where the agent runs, this
// one is where people talk to it.
//
// Grows one PR at a time: the turn path (post / update / mark / permalink), then the
// interaction surface (clicks, dialogs, private replies, Home).

import type { Tally } from '../feedback.js';
import type { AttachmentRef } from '../attachments.js';
import type { OutboundFile } from '../outbox.js';
import type { DialogView, HomeView, MessageView, PrivateView } from './views.js';
import type { Authority } from '../authority.js';

// Where to post: a conversation (Slack channel/DM id) and, optionally, the thread in it.
export interface ConvTarget {
  conv: string;
  thread?: string;
  // The conversation holds another domain's data (agent-messaging D14): the driver marks the post —
  // a file post (postFiles) too — so the project's own chat sources skip it at ingest (Slack: message
  // metadata `aven_marked`, on an upload the same name as a block id). A driver whose chat no source
  // reads (the web) has nothing to mark.
  marked?: true;
}

// A message the driver posted (or the user's message the core reacts to). `marked`: as on
// ConvTarget — an update of the message carries the marker too.
export interface MsgRef {
  conv: string;
  id: string;
  marked?: true;
  // The chain the message lives in, when the caller knows it from its own records. A driver
  // that addresses edits by chain (Teams) remembers it for the messages it posted; that memory
  // dies with the process, so a ref rebuilt after a restart carries it here. Slack needs none.
  thread?: string;
}

/** The marker of a marked post on Slack (agent-messaging D14) — the metadata event type of a text post, a block id on a file post; the Slack source skips both. */
export const MARKED_EVENT = 'aven_marked';

// Who acted, in which tenant (undefined = home or unknown — the gates decide).
export interface Actor {
  tenant?: string;
  user?: string;
  /** The click was made on another node, in a conversation that node holds with a project here (node-chat). */
  far?: FarActor;
}

/**
 * Whoever clicked on another node, as this node may take them (OpenSpec `node-word-changes`): the node, the
 * organisation its ask came in, and the authority as that one ask sees it (`Authority.proving`). `person` is whom the
 * ask's proof proves, or, in an organisation with no identity provider, whom that node names: its word, which only a
 * rule that names nodes covers. `signIn`: the organisation names a provider and the ask proved nobody, so the click
 * decides nothing a person must answer for.
 */
export interface FarActor {
  node: string;
  org: string;
  person?: string;
  signIn?: true;
  authority: Pick<Authority, 'check' | 'record'>;
}

// A click on a control the core rendered, normalized by the driver.
export interface ChatAction {
  id: string; // the control family ('cancel_turn', 'answer_q', 'mem_open', …)
  value: string; // the payload the core put on the control (a select: the chosen option's)
  actor: Actor;
  where?: ConvTarget; // the conversation (and thread) the control lives in
  msg?: MsgRef & { thread?: string }; // the message carrying the control, when known
  canDialog: boolean; // whether this click may open a dialog (Slack: a trigger id came along)
  readonly ctx: unknown; // driver-private interaction state (Slack: respond URL, trigger, blocks)
}

// A typed command (Slack: `/aven …`), normalized.
export interface ChatCommand {
  text: string; // everything after the command itself
  conv: string; // where it was typed
  actor: Actor & { user: string };
  readonly ctx: unknown; // driver-private (Slack: the response_url responder)
}

// Anything the core can answer privately: a click or a command.
export type Interaction = Pick<ChatAction, 'ctx'>;

// A message that may concern the agent, normalized. Mentions arrive with the mention itself
// stripped from `text`.
export interface ChatMessage {
  conv: string;
  id: string;
  thread?: string; // the thread it was posted in, if any
  text: string;
  actor: Actor;
  direct: boolean; // a one-to-one conversation with the bot
  hasFiles: boolean; // files came along that the driver can fetch
  // Fetch the files for the turn (lazily — only once the core decided to act).
  files(): Promise<{ refs: AttachmentRef[]; bearer: string } | undefined>;
  // Platform-level dedupe at the moment of acting (Slack Connect delivers one message once per
  // installation): true = this delivery acts. `kind` namespaces the claim.
  claim(kind: string): boolean;
}

// A submitted dialog, normalized: field name → entered text, or the chosen option values.
export interface DialogSubmit {
  id: string; // the dialog family ('feedback')
  meta: string; // the private metadata the core put on the dialog
  values: Record<string, string | string[] | undefined>;
  actor: Actor;
}

// A handle on an open dialog, for swapping its content in place.
export interface DialogRef {
  id: string;
}

// Lightweight acknowledgements on the USER'S message. Slack shows them as reactions;
// a platform without reactions may show nothing.
export type Mark = 'working' | 'done' | 'failed' | 'note';

// What a platform can and cannot do, so shared texts (help, Home cheat-sheet) can pick the
// right wording instead of promising a Slack-only affordance everywhere.
export interface DriverCapabilities {
  reactions: boolean; // acknowledgements on the user's message are visible
  privateReplies: 'native' | 'fallback'; // ephemeral in place, or via a direct message
  threadRepliesNeedMention: boolean; // replies in a bot thread reach it only with a mention
  // Files the agent saved for the person can be posted into a conversation (postFiles, OpenSpec outbound-files).
  // The core names an outbox to the agent only on a surface that says yes; the table in docs/chat-drivers.md says who does.
  outboundFiles: boolean;
}

export interface ChatDriver {
  readonly capabilities: DriverCapabilities;
  // Post a new message; resolves to its reference. Throws on platform failure (callers
  // decide whether that is fatal, exactly as they did with the raw Slack client).
  post(to: ConvTarget, view: MessageView): Promise<MsgRef>;
  // Replace a message the driver posted. Throws on platform failure.
  update(msg: MsgRef, view: MessageView): Promise<void>;
  // Add/remove an acknowledgement on a message. Never throws (best-effort by nature).
  mark(msg: MsgRef, mark: Mark, op: 'add' | 'remove'): Promise<void>;
  // A shareable link to a message (the thread root), when the platform has one. Never throws.
  permalink(msg: MsgRef): Promise<string | undefined>;
  // Surfaces serving several nodes can restrict their outbox to specific conversations.
  allowsFiles?(conv: string): boolean;
  // Post files into a conversation (and thread), in the order given — the agent's outbox after its answer
  // (OpenSpec outbound-files). Called only on a driver whose capabilities say `outboundFiles`. Throws on platform
  // failure: the core names the files in a notice, the driver posts nothing of its own.
  postFiles(to: ConvTarget, files: OutboundFile[]): Promise<void>;

  // ── interaction surface ──
  // Answer a click or a command privately, to the person who acted. `replace` true: in place
  // of the private message the interaction came from; false: as a new one; absent: the
  // platform default. Throws on platform failure.
  reply(to: Interaction, view: PrivateView, opts?: { replace?: boolean }): Promise<void>;
  // The conversation's name, for the `<prefix><slug>` binding; undefined when it has none or
  // can't be read. Never throws.
  conversationName(conv: string): Promise<string | undefined>;
  // The direct conversation with one person, opened if needed; undefined when the platform
  // won't (missing permission). Never throws.
  openDirect(user: string): Promise<string | undefined>;
  // The id of the conversation with this exact name that the bot can see; undefined when
  // there is none. Throws on platform failure (callers log it).
  findConversation(name: string): Promise<string | undefined>;
  // Post privately to one person inside a conversation/thread. Throws on platform failure.
  postPrivate(to: ConvTarget, user: string, view: PrivateView): Promise<void>;
  // Open a dialog for the person who clicked. Throws on platform failure (the click's dialog
  // window is single-use — callers fall back to a private reply, never a retry).
  openDialog(action: ChatAction, view: DialogView): Promise<DialogRef | undefined>;
  updateDialog(dialog: DialogRef, view: DialogView): Promise<void>;
  // Show a fresh vote count on the rated message, leaving everything else on it untouched.
  // Never throws (the verdict is already recorded; the count is cosmetic).
  refreshRating(action: ChatAction, tally: Tally): Promise<void>;
  // Publish a person's home surface. Throws on platform failure.
  publishHome(user: string, view: HomeView): Promise<void>;
}

// The driver for a tenant (undefined = home). Throws for a tenant the installation can no
// longer reach (an uninstalled Slack workspace) — recovery treats that per record.
// The driver of a surface + tenant: see `DriverFor` / `DriverRef` in surfaces.ts (multi-driver-installation).
export type { DriverFor, DriverRef } from './surfaces.js';
