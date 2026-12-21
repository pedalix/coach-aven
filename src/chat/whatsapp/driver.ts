// The WhatsApp chat driver: renders the core's views to text (views.ts) and performs them through a small client seam
// (WaClient) that client.ts binds to Baileys and the tests to a recorder. One linked account per surface.
//
// What differs from Slack, and how the ChatDriver contract absorbs it (OpenSpec whatsapp-chat-driver, design):
// - text only: no buttons, so the driver keeps, per chat, what a button would have carried — the running turn (for
//   `/cancel`, `/steps`) and the open question with its picks (for an answer
//   by number) — and app.ts turns those words into the same control families the core handles;
// - nothing of the machinery shows: a turn's working message is never sent. While it works, the chat shows WhatsApp's
//   own "typing…" (renewed every TYPING_MS) and 👀 on the person's message; its end is the answer itself, sent as a
//   new message, or "canceled", or an error. No ✅ either: the answer is the sign. The turn is remembered all the same,
//   so `/cancel` and `/steps` reach it;
// - edits: a message the bot did send (a question with its picks, a decided card) is edited in place, at most once per
//   `statusMinMs`, the last view always landing;
// - private replies go to the chat the person asked in; dialogs are messages; the 👎 form is not offered;
// - one reaction per message from the bot: a mark replaces the previous one, and a stale remove leaves the newer.

import type { ChatAction, ChatDriver, ConvTarget, DialogRef, DriverCapabilities, Interaction, Mark, MsgRef } from '../driver.js';
import type { DialogView, HomeView, MessageView, PrivateView } from '../views.js';
import type { OutboundFile } from '../../outbox.js';
import { splitText } from './format.js';
import { renderDialogView, renderHomeView, renderMessageView, renderPrivateView } from './views.js';
import { directJid } from './chats.js';
import { log } from '../../log.js';

/** What the driver needs of a linked WhatsApp account. Every call throws on failure. */
export interface WaClient {
  /** Send a text; resolves to the message's id. */
  sendText(chat: string, text: string): Promise<string>;
  /** Replace the text of a message the bot sent. */
  editText(chat: string, id: string, text: string): Promise<void>;
  /** React to a message (an empty emoji takes the reaction away). `participant`: its sender in a group. */
  react(chat: string, msg: { id: string; fromMe: boolean; participant?: string }, emoji: string): Promise<void>;
  /** Send a file: an image as a photo, anything else as a document. */
  sendFile(chat: string, file: OutboundFile): Promise<void>;
  /** Show or stop WhatsApp's "typing…" in a chat. Best-effort: never throws. */
  typing(chat: string, on: boolean): Promise<void>;
}

// `done` shows nothing: the answer is the sign a turn ended well, and a ✅ beside it is machinery.
const REACTION: Record<Mark, string | undefined> = { working: '👀', done: undefined, failed: '❌', note: '🤫' };
/** A text holds far more, but a phone reads better in parts. */
export const MAX_PART = 4000;
/** WhatsApp drops "typing…" after some seconds of silence: it is renewed this often while a turn works. */
export const TYPING_MS = 10_000;
/** However a turn ends (or its end is lost to a restart), its "typing…" stops after this long. */
const TYPING_MAX_MS = 2 * 60 * 60_000;

/**
 * What WhatsApp does for people (docs/chat-drivers.md is rendered from these): reactions; a reply only the person
 * sees is the chat they asked in (a 1:1 chat is theirs; in a group everyone sees it); no threads, so a group
 * conversation continues by a reply to the bot or a mention; the agent's files are sent into the chat.
 */
export const WHATSAPP_CAPABILITIES: DriverCapabilities = { reactions: true, privateReplies: 'native', threadRepliesNeedMention: false, outboundFiles: true };

export interface WhatsAppDriverOpts {
  statusMinMs: number;
  /** Whether a number is one the surface knows (openDirect, publishHome write only to those). */
  known: (number: string) => boolean;
  now?: () => number;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
}

/** What a chat's words stand for: the controls a button would have carried. */
export interface ChatState {
  /** The turn working here (its working message is not shown); cleared when the turn ends. */
  turnId?: string;
  /** The agent's open question: cleared when it is answered or withdrawn, or the turn ends. `picks`: 0-based, per question. */
  question?: { qid: string; questions: number; multi: boolean; picks: number[][]; msgId?: string };
}

/** What a WhatsApp interaction carries that the core never sees: the chat it happened in. */
export interface WhatsAppCtx {
  conv: string;
  user?: string;
}

export interface WhatsAppChatDriver extends ChatDriver {
  readonly client: WaClient;
  /** The sender of an inbound message, so a reaction on it in a group names them. */
  remember(msg: MsgRef, senderJid: string | undefined): void;
  knowPerson(number: string, name: string | undefined): void;
  chatState(chat: string): ChatState;
}

const ctxOf = (a: Interaction): WhatsAppCtx | undefined => a.ctx as WhatsAppCtx | undefined;

export function whatsappDriver(client: WaClient, opts: WhatsAppDriverOpts): WhatsAppChatDriver {
  const now = opts.now ?? Date.now;
  const schedule = opts.setTimeout ?? setTimeout;
  const unschedule = opts.clearTimeout ?? clearTimeout;
  const every = opts.setInterval ?? setInterval;
  const unevery = opts.clearInterval ?? clearInterval;
  const people = new Map<string, string>();
  const nameOf = (id: string) => people.get(id);
  const senders = new Map<string, string>(); // `${chat}#${id}` → the sender's jid (a group message)
  const shown = new Map<string, Mark>(); // `${chat}#${id}` → the bot's reaction on it
  const states = new Map<string, ChatState>();
  const held = new Map<string, string>(); // a dialog waiting for its content → its chat
  let seq = 0;
  const keyOf = (m: MsgRef) => `${m.conv}#${m.id}`;
  const stateOf = (chat: string): ChatState => {
    let s = states.get(chat);
    if (!s) states.set(chat, (s = {}));
    return s;
  };
  const trim = <K, V>(m: Map<K, V> | Set<K>, max = 2000) => {
    if (m.size > max) m.clear();
  };

  /** Text in parts; the first part's id is the message's reference. */
  async function send(chat: string, text: string): Promise<MsgRef> {
    let first: string | undefined;
    for (const part of splitText(text || '…', MAX_PART)) {
      if (!part.trim()) continue;
      const id = await client.sendText(chat, part);
      first ??= id;
    }
    return { conv: chat, id: first ?? '' };
  }

  // The working messages never sent: their reference → the chat, the turn, and its "typing…". When the reference turns
  // into anything else (the answer, "canceled", an error, the background epitaph) the turn is over.
  let quietSeq = 0;
  const boot = Math.random().toString(36).slice(2, 8); // a reference kept across a restart never names a new turn's
  const quiet = new Map<string, { chat: string; turnId: string; stop: () => void }>();
  const isQuiet = (m: MsgRef) => quiet.has(m.id);
  function startTyping(chat: string): () => void {
    void client.typing(chat, true);
    const since = now();
    const timer = every(() => {
      if (now() - since > TYPING_MAX_MS) return stop();
      void client.typing(chat, true);
    }, TYPING_MS);
    let stopped = false;
    function stop(): void {
      if (stopped) return;
      stopped = true;
      unevery(timer);
      void client.typing(chat, false);
    }
    return stop;
  }
  /** The turn behind a never-sent working message ended: its typing stops, and `/cancel` has nothing to stop. */
  function ended(ref: MsgRef): void {
    const q = quiet.get(ref.id);
    if (!q) return;
    quiet.delete(ref.id);
    q.stop();
    const s = stateOf(q.chat);
    if (s.turnId === q.turnId) delete s.turnId;
  }
  /**
   * What a view sent into a chat (as a new message, or over `msgId`) tells the chat's words. `ends` is false for a
   * view posted as a new message: such an answer replaces no turn's message (a hook's answer, a background update), so
   * a question still open in the chat stays answerable by number; a question closes through its own message, or when
   * the turn's working message turns into its answer. A backgrounded or recovered turn posts its answer anew, so its
   * question closes when the turn settles: `src/turn.ts` rewrites every question it left open to "Question closed".
   */
  function note(chat: string, view: MessageView, msgId?: string, ends = true): void {
    const s = stateOf(chat);
    const live = view.kind === 'status' || view.kind === 'background';
    // The question's own message turned into something else: withdrawn, canceled, closed.
    if (msgId !== undefined && s.question?.msgId === msgId && view.kind !== 'question') delete s.question;
    if (live) s.turnId = view.turnId;
    if (view.kind === 'answer' && ends) delete s.question; // the turn answered: no question of it is open any more
    if (view.kind === 'question') {
      if (view.done) delete s.question;
      else {
        const picks = view.questions.map((_q, qi) => [...(view.picks.get(qi) ?? [])].sort((a, b) => a - b));
        s.question = { qid: view.qid, questions: view.questions.length, multi: view.multi, picks, ...(msgId !== undefined ? { msgId } : s.question?.qid === view.qid && s.question.msgId ? { msgId: s.question.msgId } : {}) };
      }
    }
    trim(states);
  }

  // Edits of one message: one per window, the newest view wins, the last always lands.
  const edits = new Map<string, { view: MessageView; last: number; timer?: ReturnType<typeof setTimeout>; waiters: (() => void)[] }>();
  async function edit(msg: MsgRef, view: MessageView): Promise<void> {
    try {
      await client.editText(msg.conv, msg.id, renderMessageView(view, nameOf));
    } catch (e) {
      // An old message cannot be edited any more (WhatsApp keeps edits to a short window): a view that says
      // something new goes out as a new message instead; a status tick is dropped.
      if (view.kind === 'status') return;
      log.warn(`whatsapp: edit of ${msg.id} refused, sending anew: ${e instanceof Error ? e.message : String(e)}`);
      await send(msg.conv, renderMessageView(view, nameOf));
    }
  }
  async function coalesced(msg: MsgRef, view: MessageView): Promise<void> {
    const key = keyOf(msg);
    const e = edits.get(key) ?? { view, last: -Infinity, waiters: [] }; // a first edit never waits
    e.view = view;
    edits.set(key, e);
    const wait = view.kind === 'status' ? Math.max(0, e.last + opts.statusMinMs - now()) : 0;
    if (wait === 0 && e.timer === undefined) {
      e.last = now();
      await edit(msg, e.view);
      if (edits.size > 500) edits.clear();
      return;
    }
    await new Promise<void>((resolve) => {
      e.waiters.push(resolve);
      if (e.timer !== undefined) return; // the scheduled edit takes the newest view, and answers every waiter
      e.timer = schedule(() => {
        e.timer = undefined;
        e.last = now();
        const done = e.waiters.splice(0);
        void edit(msg, e.view).finally(() => done.forEach((r) => r()));
      }, wait);
    });
  }

  return {
    client,
    capabilities: WHATSAPP_CAPABILITIES,
    remember(msg, senderJid) {
      if (senderJid) senders.set(keyOf(msg), senderJid);
      trim(senders);
    },
    knowPerson(number, name) {
      if (name) people.set(number, name);
    },
    chatState: (chat) => stateOf(chat),

    async post(to: ConvTarget, view: MessageView): Promise<MsgRef> {
      // A working message is not sent: "typing…" stands for it, and its reference is the turn's.
      if (view.kind === 'status' || view.kind === 'background') {
        const ref = { conv: to.conv, id: `quiet:${boot}:${++quietSeq}` };
        note(to.conv, view);
        quiet.set(ref.id, { chat: to.conv, turnId: view.turnId, stop: startTyping(to.conv) });
        if (quiet.size > 500) for (const id of [...quiet.keys()].slice(0, 100)) ended({ conv: '', id });
        return ref;
      }
      const ref = await send(to.conv, renderMessageView(view, nameOf));
      note(to.conv, view, undefined, false);
      if (view.kind === 'question' && !view.done && stateOf(to.conv).question) stateOf(to.conv).question!.msgId = ref.id;
      return ref;
    },

    async update(msg: MsgRef, view: MessageView): Promise<void> {
      // A working message this process does not know: it ended, or a restart came between (a recovered turn delivers
      // its answer over the reference it kept). Ticks show nothing; what ends the turn is sent, as below.
      if (msg.id.startsWith('quiet:') && !isQuiet(msg)) {
        if (view.kind === 'status' || view.kind === 'background' || view.kind === 'backgroundDone' || view.kind === 'line') return;
        note(msg.conv, view);
        await send(msg.conv, renderMessageView(view, nameOf));
        return;
      }
      if (isQuiet(msg)) {
        // The never-sent working message: its ticks and the background notice show nothing; anything else ends the
        // turn — the answer, "canceled" or an error goes out as a new message, the background epitaph as nothing.
        if (view.kind === 'status' || view.kind === 'background') return;
        const chat = quiet.get(msg.id)!.chat;
        ended(msg);
        note(chat, view);
        if (view.kind === 'backgroundDone' || view.kind === 'line') return;
        await send(chat, renderMessageView(view, nameOf));
        return;
      }
      note(msg.conv, view, msg.id);
      if (view.kind === 'answer') {
        await send(msg.conv, renderMessageView(view, nameOf)); // an answer pings: a new message, never an edit
        return;
      }
      await coalesced(msg, view);
    },

    async mark(msg: MsgRef, mark: Mark, op: 'add' | 'remove'): Promise<void> {
      const key = keyOf(msg);
      const emoji = REACTION[mark];
      if (op === 'add' && emoji === undefined) return; // a mark WhatsApp does not show
      if (op === 'remove' && shown.get(key) !== mark) return; // a newer mark is shown, or none
      try {
        const participant = senders.get(key);
        await client.react(msg.conv, { id: msg.id, fromMe: false, ...(participant ? { participant } : {}) }, op === 'add' ? emoji! : '');
        if (op === 'add') shown.set(key, mark);
        else shown.delete(key);
        trim(shown);
      } catch (e) {
        log.warn(`whatsapp reaction ${op} ${emoji ?? mark} on ${msg.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },

    async permalink(): Promise<string | undefined> {
      return undefined; // WhatsApp has no link to a message
    },
    async postFiles(to: ConvTarget, files: OutboundFile[]): Promise<void> {
      for (const f of files) await client.sendFile(to.conv, f);
    },

    async reply(to: Interaction, view: PrivateView): Promise<void> {
      const c = ctxOf(to);
      if (!c?.conv) throw new Error('whatsapp: a reply with no chat to send it to');
      await send(c.conv, renderPrivateView(view));
    },
    async conversationName(): Promise<string | undefined> {
      return undefined; // chats bind by id (projects' `whatsapp`), never by name
    },
    async findConversation(): Promise<string | undefined> {
      return undefined;
    },
    async openDirect(user: string): Promise<string | undefined> {
      return opts.known(user) ? directJid(user) : undefined;
    },
    async postPrivate(to: ConvTarget, _user: string, view: PrivateView): Promise<void> {
      await send(to.conv, renderPrivateView(view)); // the chat they are in: theirs alone in a 1:1, the group's in a group
    },

    async openDialog(action: ChatAction, view: DialogView): Promise<DialogRef | undefined> {
      const conv = ctxOf(action)?.conv ?? action.where?.conv;
      if (!conv) return undefined;
      if (view.kind === 'ticketLoading') {
        const id = `dialog:${++seq}`;
        held.set(id, conv);
        return { id };
      }
      const text = renderDialogView(view);
      if (text === undefined) return undefined;
      await send(conv, text);
      return { id: 'sent' };
    },
    async updateDialog(dialog: DialogRef, view: DialogView): Promise<void> {
      const conv = held.get(dialog.id);
      if (!conv) return;
      held.delete(dialog.id);
      const text = renderDialogView(view);
      if (text !== undefined) await send(conv, text);
    },
    async refreshRating(): Promise<void> {
      // No rating controls are sent on WhatsApp: nothing to redraw.
    },
    async publishHome(user: string, view: HomeView): Promise<void> {
      if (!opts.known(user)) throw new Error(`whatsapp: ${user} is not a number this surface knows`);
      await send(directJid(user), renderHomeView(view));
    },
  };
}
