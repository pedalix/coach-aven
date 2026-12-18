// WhatsApp messages → what the surface does with them, pure (OpenSpec whatsapp-chat-driver). client.ts hands every
// message Baileys receives to `readMessage` as the plain object it is (a WAMessage, narrowed below to what is read);
// `route` decides from the chat bindings whether it reaches the core, and how; `localCommand` reads the few words a
// text-only chat answers with instead of buttons. Nothing here touches the network or the library.
//
// Shapes we rely on (src/fixtures/chat/whatsapp/*.json, recorded shapes with invented numbers):
// - `key.remoteJid` — the chat: a person's `…@s.whatsapp.net` or hidden `…@lid` id, or a group's `…@g.us`;
//   `key.remoteJidAlt` — the other form of a person's chat (Baileys 7 gives the phone-number form beside a lid);
// - `key.participant` / `key.participantAlt` — in a group, the sender, in either form;
// - `message.conversation`, `message.extendedTextMessage.text` — the text; `…contextInfo.mentionedJid` the people
//   it mentions, `…contextInfo.participant` the author of the message it replies to;
// - `message.imageMessage|documentMessage|stickerMessage|audioMessage|videoMessage` — media, with `caption`,
//   `mimetype`, `fileName`; `documentWithCaptionMessage`, `ephemeralMessage`, `viewOnceMessage*` wrap a message.

import { isGroupJid, numberOf } from './chats.js';
import { CMD } from '../slack/blocks.js';

export interface WaContext {
  mentionedJid?: string[] | null;
  participant?: string | null;
  stanzaId?: string | null;
}
interface WaMediaMsg {
  caption?: string | null;
  mimetype?: string | null;
  fileName?: string | null;
  contextInfo?: WaContext | null;
}
export interface WaContent {
  conversation?: string | null;
  extendedTextMessage?: { text?: string | null; contextInfo?: WaContext | null } | null;
  imageMessage?: WaMediaMsg | null;
  documentMessage?: WaMediaMsg | null;
  stickerMessage?: WaMediaMsg | null;
  audioMessage?: WaMediaMsg | null;
  videoMessage?: WaMediaMsg | null;
  documentWithCaptionMessage?: { message?: WaContent | null } | null;
  ephemeralMessage?: { message?: WaContent | null } | null;
  viewOnceMessage?: { message?: WaContent | null } | null;
  viewOnceMessageV2?: { message?: WaContent | null } | null;
}
export interface RawMessage {
  key: { remoteJid?: string | null; remoteJidAlt?: string | null; fromMe?: boolean | null; id?: string | null; participant?: string | null; participantAlt?: string | null };
  pushName?: string | null;
  message?: WaContent | null;
}

/** Who the bot is: its phone-number jid and, once WhatsApp told it, its hidden id. */
export interface Me {
  pn?: string;
  lid?: string;
}

export type MediaKind = 'image' | 'document' | 'sticker' | 'audio' | 'video';
/** The kinds the surface fetches into a turn; voice notes and videos are named, not read. */
export const FETCHED = new Set<MediaKind>(['image', 'document', 'sticker']);

/** One message as the surface reads it. */
export interface Incoming {
  id: string;
  /** The chat: a group's id, or a person's chat in phone-number form when WhatsApp gave it (else its lid). */
  chat: string;
  group: boolean;
  /** The sender's number; undefined when WhatsApp gave only a hidden id. */
  sender?: string;
  /** In a group, the sender's jid as delivered: what a reaction on the message names. */
  senderJid?: string;
  name?: string;
  /** The text, the bot's mention taken out. */
  text: string;
  mentionsMe: boolean;
  repliesToMe: boolean;
  media?: { kind: MediaKind; mime?: string; name?: string };
}

const unwrap = (m: WaContent | null | undefined): WaContent | undefined => {
  let c = m ?? undefined;
  for (let i = 0; i < 4 && c; i++) {
    const inner = c.ephemeralMessage?.message ?? c.viewOnceMessage?.message ?? c.viewOnceMessageV2?.message ?? c.documentWithCaptionMessage?.message;
    if (!inner) break;
    c = inner;
  }
  return c;
};
const MEDIA: MediaKind[] = ['image', 'document', 'sticker', 'audio', 'video'];
const isMe = (jid: string | null | undefined, me: Me): boolean => !!jid && ((!!me.pn && numberOf(jid) === numberOf(me.pn)) || (!!me.lid && jid.split(':')[0]!.split('@')[0] === me.lid.split(':')[0]!.split('@')[0] && jid.endsWith('@lid')));

/** A WhatsApp message as the surface reads it; undefined for what is never ours (the bot's own, a status, no content). */
export function readMessage(raw: RawMessage, me: Me): Incoming | undefined {
  const k = raw.key;
  if (k.fromMe || !k.id || !k.remoteJid || k.remoteJid === 'status@broadcast') return undefined;
  const c = unwrap(raw.message);
  if (!c) return undefined;
  const group = isGroupJid(k.remoteJid);
  // A person's chat in phone-number form wherever WhatsApp gave it: bindings name numbers.
  const pnChat = [k.remoteJid, k.remoteJidAlt].find((j) => numberOf(j));
  const chat = group ? k.remoteJid : (pnChat ?? k.remoteJid);
  // A reaction names the sender only in a group: a 1:1 message's key has no participant.
  const senderJid = group ? (k.participant ?? undefined) : undefined;
  const sender = numberOf(group ? ([k.participant, k.participantAlt].find((j) => numberOf(j)) ?? undefined) : pnChat);
  const kind = MEDIA.find((m) => c[`${m}Message`]);
  const media = kind ? c[`${kind}Message`]! : undefined;
  const ctx = c.extendedTextMessage?.contextInfo ?? media?.contextInfo ?? undefined;
  let text = c.conversation ?? c.extendedTextMessage?.text ?? media?.caption ?? '';
  const mentionsMe = (ctx?.mentionedJid ?? []).some((j) => isMe(j, me));
  // The mention is `@<number or hidden id>` in the text: taken out, as the other drivers take theirs.
  if (mentionsMe) for (const j of ctx?.mentionedJid ?? []) if (isMe(j, me)) text = text.replace(new RegExp(`@${j.split('@')[0]!.split(':')[0]}\\b`, 'g'), '');
  return {
    id: k.id,
    chat,
    group,
    ...(sender ? { sender } : {}),
    ...(senderJid ? { senderJid } : {}),
    ...(raw.pushName ? { name: raw.pushName } : {}),
    text: text.replace(/\s+/g, ' ').trim() === '' ? '' : text.trim(),
    mentionsMe,
    repliesToMe: !!ctx?.stanzaId && isMe(ctx.participant, me),
    ...(kind && media ? { media: { kind, ...(media.mimetype ? { mime: media.mimetype } : {}), ...(media.fileName ? { name: media.fileName } : {}) } } : {}),
  };
}

/** What becomes of a message. */
export type Route =
  // A stranger, or a chat nobody bound, where nothing calls the bot: not read, not answered.
  | { kind: 'drop'; why: string; stranger?: string }
  // A known person calls the bot where no project is bound: one line with the chat's id, for the operator.
  | { kind: 'unbound'; chat: string }
  // To the core: a 1:1 message, a group mention (a new or continued conversation), or a reply in one.
  | { kind: 'direct' | 'mention' | 'reply' };

/**
 * Where a message goes. A person's chat reaches the core when it is bound and the sender is its number; a group's, when
 * it is bound, the sender is known, and the message mentions the bot or replies to it. Anything else is dropped,
 * except a known person calling the bot in an unbound chat, who is told the chat's id.
 */
export function route(m: Incoming, bound: (chat: string) => boolean, known: (number: string) => boolean): Route {
  const knownSender = !!m.sender && known(m.sender);
  if (!m.group) {
    if (!knownSender) return { kind: 'drop', why: 'a stranger', ...(m.sender ? { stranger: m.sender } : {}) };
    return bound(m.chat) ? { kind: 'direct' } : { kind: 'unbound', chat: m.chat };
  }
  const calls = m.mentionsMe || m.repliesToMe;
  if (!calls) return { kind: 'drop', why: 'a group message that does not call the bot' };
  if (!knownSender) return { kind: 'drop', why: 'a stranger in a group', ...(m.sender ? { stranger: m.sender } : {}) };
  if (!bound(m.chat)) return m.mentionsMe ? { kind: 'unbound', chat: m.chat } : { kind: 'drop', why: 'a reply in an unbound group' };
  return { kind: m.mentionsMe ? 'mention' : 'reply' };
}

/** The words a text-only chat answers with instead of buttons. */
export type Local =
  | { kind: 'cancel' }
  | { kind: 'steps' }
  | { kind: 'new' }
  | { kind: 'session' }
  // A reply to the agent's open question: one list of option numbers per question, in order.
  | { kind: 'answer'; picks: number[][] };

const LOCAL: Record<string, Local['kind']> = { cancel: 'cancel', stop: 'cancel', steps: 'steps', new: 'new', session: 'session' };
// `/aven cancel`, as a hint copied from Slack reads, is `/cancel`.
const SLASH_CMD = new RegExp(`^${CMD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`, 'i');

/**
 * A local word, or undefined. `/cancel` (or `/stop`), `/steps`, `/new`, `/session`; and, while a question is open,
 * numbers: `2`, `1,3` (several picks), `2 1` or `2; 1` (one per question when there are several).
 */
export function localCommand(text: string, questionOpen: { questions: number } | undefined): Local | undefined {
  const t = text.trim().replace(SLASH_CMD, '/');
  const word = /^\/(\w+)$/.exec(t);
  if (word && LOCAL[word[1]!.toLowerCase()]) return { kind: LOCAL[word[1]!.toLowerCase()]! } as Local;
  if (!questionOpen || !/^[\d\s,;.]+$/.test(t) || !/\d/.test(t)) return undefined;
  const nums = (s: string) => s.split(/[\s,.]+/).filter(Boolean).map(Number);
  const picks = questionOpen.questions === 1 ? [nums(t)] : t.split(/\s*;\s*|\s+/).filter(Boolean).map((p) => nums(p));
  return { kind: 'answer', picks };
}

/** A media attachment's file name: the document's own, else one by kind (WhatsApp names no photo). */
const FILE_NAME: Record<MediaKind, string> = { image: 'photo.jpg', sticker: 'sticker.webp', video: 'video.mp4', audio: 'voice.ogg', document: 'document' };
export const mediaName = (m: { kind: MediaKind; name?: string }): string => m.name || FILE_NAME[m.kind];
