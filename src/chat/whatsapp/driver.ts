// The WhatsApp chat driver: renders the core's views to text (views.ts) and performs them through a small client seam
// (WaClient) that client.ts binds to Baileys and the tests to a recorder. One linked account per surface.
//
// What differs from Slack, and how the ChatDriver contract absorbs it (OpenSpec whatsapp-chat-driver, design):
// - text only: no buttons, so the driver keeps, per chat, what a button would have carried — the running turn (for
//   `/cancel`, `/steps`) and the open question with its picks (for an answer
//   by number) — and app.ts turns those words into the same control families the core handles;
// - edits: a working message is edited in place, at most once per `statusMinMs`, the last view always landing; an
//   answer is a new message (an edit notifies nobody) and the working message becomes a one-line receipt;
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
}

const REACTION: Record<Mark, string> = { working: '👀', done: '✅', failed: '❌', note: '🤫' };
/** A text holds far more, but a phone reads better in parts. */
export const MAX_PART = 4000;
const DONE_RECEIPT = '✅ Done — answer below';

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
}

/** What a chat's words stand for: the controls a button would have carried. */
export interface ChatState {
  /** The turn whose working message is live here; cleared when that message turns into anything else. */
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
  const people = new Map<string, string>();
  const nameOf = (id: string) => people.get(id);
  const senders = new Map<string, string>(); // `${chat}#${id}` → the sender's jid (a group message)
  const shown = new Map<string, Mark>(); // `${chat}#${id}` → the bot's reaction on it
  const states = new Map<string, ChatState>();
  const statusIds = new Set<string>(); // working messages: an answer turns them into a receipt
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

  // The working messages and the turn each stands for: when one turns into anything else (an answer, "canceled",
  // the background epitaph) its turn is over, and `/cancel` has nothing to stop.
  const statusTurn = new Map<string, string>();
  /** What a view sent into a chat (as a new message, or over `msgId`) tells the chat's words. */
  function note(chat: string, view: MessageView, msgId?: string): void {
    const s = stateOf(chat);
    const live = view.kind === 'status' || view.kind === 'background';
    if (msgId !== undefined) {
      const turn = statusTurn.get(`${chat}#${msgId}`);
      if (turn !== undefined && !live) {
        statusTurn.delete(`${chat}#${msgId}`);
        if (s.turnId === turn) delete s.turnId;
      }
      // The question's own message turned into something else: withdrawn, canceled, closed.
      if (s.question?.msgId === msgId && view.kind !== 'question') delete s.question;
    }
    if (live) s.turnId = view.turnId;
    if (view.kind === 'answer') delete s.question; // the turn answered: no question of it is open any more
    if (view.kind === 'question') {
      if (view.done) delete s.question;
      else {
        const picks = view.questions.map((_q, qi) => [...(view.picks.get(qi) ?? [])].sort((a, b) => a - b));
        s.question = { qid: view.qid, questions: view.questions.length, multi: view.multi, picks, ...(msgId !== undefined ? { msgId } : s.question?.qid === view.qid && s.question.msgId ? { msgId: s.question.msgId } : {}) };
      }
    }
    trim(states);
    trim(statusTurn);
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
      const ref = await send(to.conv, renderMessageView(view, nameOf));
      note(to.conv, view);
      if (view.kind === 'question' && !view.done && stateOf(to.conv).question) stateOf(to.conv).question!.msgId = ref.id;
      if (view.kind === 'status' || view.kind === 'background') statusTurn.set(keyOf(ref), view.turnId);
      if (view.kind === 'status') statusIds.add(keyOf(ref));
      trim(statusIds);
      return ref;
    },

    async update(msg: MsgRef, view: MessageView): Promise<void> {
      note(msg.conv, view, msg.id);
      // An answer pings as a new message; the working message it replaces says where it went.
      if (view.kind === 'answer') {
        // A tick still waiting for its window must not land after the receipt.
        const pending = edits.get(keyOf(msg));
        if (pending?.timer !== undefined) {
          unschedule(pending.timer);
          pending.timer = undefined;
          pending.waiters.splice(0).forEach((r) => r());
        }
        edits.delete(keyOf(msg));
        if (statusIds.delete(keyOf(msg))) await edit(msg, { kind: 'text', text: DONE_RECEIPT }).catch(() => {});
        await send(msg.conv, renderMessageView(view, nameOf));
        return;
      }
      await coalesced(msg, view);
    },

    async mark(msg: MsgRef, mark: Mark, op: 'add' | 'remove'): Promise<void> {
      const key = keyOf(msg);
      if (op === 'remove' && shown.get(key) !== mark) return; // a newer mark is shown, or none
      try {
        const participant = senders.get(key);
        await client.react(msg.conv, { id: msg.id, fromMe: false, ...(participant ? { participant } : {}) }, op === 'add' ? REACTION[mark] : '');
        if (op === 'add') shown.set(key, mark);
        else shown.delete(key);
        trim(shown);
      } catch (e) {
        log.warn(`whatsapp reaction ${op} ${REACTION[mark]} on ${msg.id}: ${e instanceof Error ? e.message : String(e)}`);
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
