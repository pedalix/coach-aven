// The WhatsApp chat driver: renders the core's views to WhatsApp messages (views.ts) and sends them through the Cloud
// API seam (api.ts). One driver per surface: one business number, one 1:1 chat per person (the conversation id IS the
// person's number).
//
// What differs from Slack, and how the ChatDriver contract absorbs it (OpenSpec whatsapp-chat-driver, design):
// - no edits: a message, once sent, stays as it was. `update` sends the new view as a new message when it says
//   something new (an answer, "canceled", a decided card, a pick on a question) and drops what only refreshes (the
//   status line's ticks, a routine's headline, the background card's epitaph, an answered question);
// - the working message is late: a turn's status is not sent at once (👀 on the person's message says it started),
//   only when the turn is still working after `statusDelayMs` — then once, with 🧭 Show steps and ✖ Cancel;
// - no ephemeral messages and no channels: every private reply goes to the person's chat, which is where they are;
// - no dialogs: a trail or a ticket is sent as a message; the feedback form is not offered (the 👎 is the verdict);
// - one reaction per message from the bot: a mark replaces the previous one, and removing a mark that is no longer
//   the one shown leaves the newer in place.

import type { ChatAction, ChatDriver, ConvTarget, DialogRef, DriverCapabilities, Interaction, Mark, MsgRef } from '../driver.js';
import type { DialogView, HomeView, MessageView, PrivateView } from '../views.js';
import type { Tally } from '../../feedback.js';
import type { OutPayload, WhatsAppApi } from './api.js';
import { MAX_BODY, MAX_TEXT, splitText } from './format.js';
import { renderDialogView, renderHomeView, renderMessageView, renderPrivateView, type WaMessage } from './views.js';
import { log } from '../../log.js';

/** The reactions the core's marks are shown as. Any emoji is a reaction on WhatsApp. */
const REACTION: Record<Mark, string> = { working: '👀', done: '✅', failed: '❌', note: '🤫' };

/**
 * What WhatsApp does for people (docs/chat-drivers.md is rendered from these): reactions; private replies are the
 * chat itself (every conversation is 1:1, so a reply only the person sees is any reply: `native`); no threads, so no
 * mention is ever needed; no outbound files yet (a media upload is a separate call, not built).
 */
export const WHATSAPP_CAPABILITIES: DriverCapabilities = { reactions: true, privateReplies: 'native', threadRepliesNeedMention: false, outboundFiles: false };

export interface WhatsAppDriverOpts {
  /** A turn still working after this long sends its working message (ms). */
  statusDelayMs: number;
  /** Whether a number may be written to first (openDirect): the installation's allowed numbers. */
  allowed: (user: string) => boolean;
  now?: () => number;
}

/** What a WhatsApp interaction carries that the core never sees: the chat and the person (the same here). */
export interface WhatsAppCtx {
  conv: string;
  user: string;
  msgId?: string;
}

export interface WhatsAppChatDriver extends ChatDriver {
  readonly api: WhatsAppApi;
  /** The name a person writes under (the webhook's contact profile), for `<@number>` in text. */
  knowPerson(id: string, name: string | undefined): void;
}

const ctxOf = (a: Interaction): WhatsAppCtx | undefined => a.ctx as WhatsAppCtx | undefined;

/** Views whose update only refreshes what was already said: nothing new is sent for them. */
function refreshOnly(view: MessageView): boolean {
  return view.kind === 'status' || view.kind === 'line' || view.kind === 'backgroundDone' || (view.kind === 'question' && view.done);
}

export function whatsappDriver(api: WhatsAppApi, opts: WhatsAppDriverOpts): WhatsAppChatDriver {
  const now = opts.now ?? Date.now;
  const people = new Map<string, string>();
  const nameOf = (id: string) => people.get(id);
  // Working messages not sent yet: the pending reference → where it goes and since when. Once sent (or once anything
  // else was sent in its place) it is `done`, and later ticks are dropped.
  let seq = 0;
  const pending = new Map<string, { conv: string; since: number; done: boolean }>();
  // The reaction the bot shows on a message, so a late `remove` does not take a newer mark away.
  const shown = new Map<string, Mark>();
  // Dialogs held until their content arrives (a ticket: loading → the ticket).
  const held = new Map<string, string>();

  /** Text, then the controls on the last part: a body of an interactive message holds 1024 characters. */
  function payloads(m: WaMessage): OutPayload[] {
    const parts = splitText(m.text || '…', MAX_TEXT).filter((p, i, all) => p.trim() || i === all.length - 1); // the API refuses a blank text
    if (!m.controls?.length) return parts.map((body) => ({ type: 'text', text: { body, preview_url: false } }));
    let last = parts.pop()!;
    if (last.length > MAX_BODY) {
      const tail = splitText(last, MAX_BODY);
      last = tail.pop()!;
      parts.push(...tail);
    }
    const body = { text: last.trim() || '…' };
    const interactive: OutPayload =
      m.menu !== undefined
        ? { type: 'interactive', interactive: { type: 'list', body, action: { button: m.menu, sections: [{ rows: m.controls.map((c) => ({ id: c.id, title: c.title, ...(c.description ? { description: c.description } : {}) })) }] } } }
        : { type: 'interactive', interactive: { type: 'button', body, action: { buttons: m.controls.map((c) => ({ type: 'reply', reply: { id: c.id, title: c.title } })) } } };
    return [...parts.map((p): OutPayload => ({ type: 'text', text: { body: p, preview_url: false } })), interactive];
  }

  async function deliver(conv: string, m: WaMessage): Promise<MsgRef> {
    let first: string | undefined;
    for (const p of payloads(m)) {
      const sent = await api.send(conv, p);
      first ??= sent.id;
    }
    return { conv, id: first ?? '' };
  }

  return {
    api,
    capabilities: WHATSAPP_CAPABILITIES,
    knowPerson(id, name) {
      if (name) people.set(id, name);
    },

    async post(to: ConvTarget, view: MessageView): Promise<MsgRef> {
      if (view.kind === 'status') {
        const id = `pending:${++seq}`;
        pending.set(id, { conv: to.conv, since: now(), done: false });
        return { conv: to.conv, id };
      }
      return deliver(to.conv, renderMessageView(view, nameOf));
    },

    async update(msg: MsgRef, view: MessageView): Promise<void> {
      const p = pending.get(msg.id);
      if (p && view.kind === 'status') {
        if (p.done || now() - p.since < opts.statusDelayMs) return;
        p.done = true;
        await deliver(p.conv, renderMessageView(view, nameOf));
        return;
      }
      if (p) p.done = true;
      if (refreshOnly(view)) return;
      await deliver(p?.conv ?? msg.conv, renderMessageView(view, nameOf));
    },

    async mark(msg: MsgRef, mark: Mark, op: 'add' | 'remove'): Promise<void> {
      const key = `${msg.conv}#${msg.id}`;
      if (op === 'remove' && shown.get(key) !== mark) return; // a newer mark is shown, or none
      try {
        await api.send(msg.conv, { type: 'reaction', reaction: { message_id: msg.id, emoji: op === 'add' ? REACTION[mark] : '' } });
        if (op === 'add') shown.set(key, mark);
        else shown.delete(key);
        if (shown.size > 2000) shown.clear();
      } catch (e) {
        log.warn(`whatsapp reaction ${op} ${REACTION[mark]} on ${msg.id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },

    async permalink(): Promise<string | undefined> {
      return undefined; // WhatsApp has no link to a message
    },
    async postFiles(): Promise<void> {
      throw new Error('whatsapp: outbound files are not delivered yet (capabilities.outboundFiles is false — the core never asks)');
    },

    async reply(to: Interaction, view: PrivateView): Promise<void> {
      const c = ctxOf(to);
      if (!c?.conv) throw new Error('whatsapp: a reply with no chat to send it to');
      await deliver(c.conv, renderPrivateView(view));
    },

    async conversationName(): Promise<string | undefined> {
      return undefined; // a 1:1 chat has no name to bind a project by
    },
    async findConversation(): Promise<string | undefined> {
      return undefined;
    },
    async openDirect(user: string): Promise<string | undefined> {
      return opts.allowed(user) ? user : undefined; // the chat with a person IS their number
    },
    async postPrivate(_to: ConvTarget, user: string, view: PrivateView): Promise<void> {
      await deliver(user, renderPrivateView(view));
    },

    async openDialog(action: ChatAction, view: DialogView): Promise<DialogRef | undefined> {
      const conv = ctxOf(action)?.conv ?? action.where?.conv;
      if (!conv) return undefined;
      if (view.kind === 'ticketLoading') {
        const id = `dialog:${++seq}`;
        held.set(id, conv); // nothing sent: the ticket follows in a moment (updateDialog)
        return { id };
      }
      const m = renderDialogView(view);
      if (!m) return undefined; // the feedback form: nothing to show here, the 👎 is recorded
      await deliver(conv, m);
      return { id: 'sent' };
    },
    async updateDialog(dialog: DialogRef, view: DialogView): Promise<void> {
      const conv = held.get(dialog.id);
      if (!conv) return;
      held.delete(dialog.id);
      const m = renderDialogView(view);
      if (m) await deliver(conv, m);
    },

    async refreshRating(action: ChatAction, _tally: Tally): Promise<void> {
      // A sent message cannot change, so the count is not shown: the tap itself (the person's reply in the chat) gets a
      // 🙏, the one sign that the verdict was taken. Best-effort, as a mark is.
      const c = ctxOf(action);
      if (!c?.msgId) return;
      await api.send(c.conv, { type: 'reaction', reaction: { message_id: c.msgId, emoji: '🙏' } }).catch((e) => log.warn(`whatsapp rating ack: ${e instanceof Error ? e.message : String(e)}`));
    },

    async publishHome(user: string, view: HomeView): Promise<void> {
      await deliver(user, renderHomeView(view));
    },
  };
}
