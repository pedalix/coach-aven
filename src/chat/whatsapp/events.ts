// WhatsApp webhooks → the platform-neutral core, pure (OpenSpec whatsapp-chat-driver). Meta POSTs one JSON body per
// batch to the webhook; this file checks it came from Meta (the app secret's signature), reads what it carries, and
// turns each message into what the core handles: a message, a `/verb` command, or a tap on a control. What a message
// DOES lives in src/chat/core/. app.ts is the listener; nothing here touches the network.
//
// The shapes we rely on (Cloud API, `messages` field; src/fixtures/chat/whatsapp/*.json):
// - `entry[].changes[].value.metadata.phone_number_id` — the business number the batch is for;
// - `value.contacts[]` — `{ wa_id, profile.name }` of the people who wrote;
// - `value.messages[]` — `{ from, id, timestamp, type, … }`: `text.body`; `image|document|…` with a media `id`,
//   `mime_type`, `filename`, `caption`; `interactive.button_reply|list_reply.id` for a tap, `context.id` the message
//   the tapped control was on; `button.payload` for a template's quick reply (unused: no templates are sent);
// - `value.statuses[]` — delivery receipts of what the bot sent: read for failures only.

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ChatAction, ChatCommand, ChatMessage } from '../driver.js';
import type { AttachmentRef } from '../../attachments.js';
import { CMD } from '../slack/blocks.js';
import { parseControl } from './views.js';

/** The webhook body, narrowed to what is read. Typed here, so the parser stays pure and the fixtures plain JSON. */
export interface WebhookBody {
  object?: string;
  entry?: {
    id?: string;
    changes?: { field?: string; value?: WebhookValue }[];
  }[];
}
export interface WaMedia {
  id: string;
  mime_type?: string;
  filename?: string;
  caption?: string;
}
export interface WaInbound {
  from: string;
  id: string;
  timestamp?: string;
  type: string;
  text?: { body?: string };
  image?: WaMedia;
  document?: WaMedia;
  video?: WaMedia;
  audio?: WaMedia;
  sticker?: WaMedia;
  interactive?: { type?: string; button_reply?: { id?: string; title?: string }; list_reply?: { id?: string; title?: string } };
  context?: { from?: string; id?: string };
}
export interface WebhookValue {
  messaging_product?: string;
  metadata?: { display_phone_number?: string; phone_number_id?: string };
  contacts?: { wa_id?: string; profile?: { name?: string } }[];
  messages?: WaInbound[];
  statuses?: { id?: string; status?: string; recipient_id?: string; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] }[];
}

/**
 * `X-Hub-Signature-256: sha256=<hex>`: the HMAC-SHA256 of the raw body under the app secret. Compared in constant
 * time; a missing or malformed header is no signature. The raw bytes, never a re-serialised object: a single changed
 * space fails the check.
 */
export function verifySignature(raw: Buffer, header: string | undefined, appSecret: string): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header ?? '');
  if (!m) return false;
  const want = createHmac('sha256', appSecret).update(raw).digest();
  const got = Buffer.from(m[1]!, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The subscription handshake (GET): Meta sends `hub.mode=subscribe`, our verify token and a challenge to echo. */
export function verifyChallenge(query: URLSearchParams, verifyToken: string): string | undefined {
  if (query.get('hub.mode') !== 'subscribe') return undefined;
  const token = query.get('hub.verify_token') ?? '';
  const a = Buffer.from(token);
  const b = Buffer.from(verifyToken);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;
  return query.get('hub.challenge') ?? undefined;
}

/** The media a message carries, when it is a kind the driver fetches; voice and video are named, not fetched. */
const MEDIA_KINDS = ['image', 'document', 'video', 'audio', 'sticker'] as const;
export const FETCHED_KINDS = new Set(['image', 'document', 'sticker']);

export type Inbound =
  | { kind: 'message'; msg: ChatMessage; name?: string }
  | { kind: 'command'; cmd: ChatCommand; msgId: string; name?: string }
  | { kind: 'action'; action: ChatAction; name?: string }
  | { kind: 'ignore'; why: string; from?: string; id?: string };

/** A delivery receipt that says a message did not arrive: logged with its reason (the 24-hour window above all). */
export interface Failure {
  id: string;
  to?: string;
  reason: string;
}

/** What the driver lends the parser: the files of a message, fetched only once the core acts. */
export interface ParseDeps {
  /** The business number this surface serves: a batch for another one is not ours. */
  phoneId: string;
  /** The media of a message as attachment references; absent (the pure tests) → no files. */
  media?: (m: WaMedia & { kind: string }) => AttachmentRef;
  bearer?: string;
  /** Platform-level dedupe at the moment of acting: Meta redelivers a batch it got no 200 for. */
  claim?: (key: string) => boolean;
}

const CMD_WORD = new RegExp(`^${CMD.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`, 'i');
const FILE_NAME: Record<string, string> = { image: 'photo.jpg', sticker: 'sticker.webp', video: 'video.mp4', audio: 'voice.ogg', document: 'document' };

/**
 * One webhook body → what each of its messages is, in order. `tenant` is the surface's (the phone id): every actor
 * carries it, so the core's gates see one home. The conversation is the person's number: one 1:1 chat per person.
 */
export function parseWebhook(body: WebhookBody, deps: ParseDeps): { inbound: Inbound[]; failures: Failure[] } {
  const inbound: Inbound[] = [];
  const failures: Failure[] = [];
  if (body.object !== 'whatsapp_business_account') return { inbound: [{ kind: 'ignore', why: `not a WhatsApp body: ${body.object ?? '(none)'}` }], failures };
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      if (change.field !== 'messages' || !v) continue;
      if (v.metadata?.phone_number_id !== deps.phoneId) {
        inbound.push({ kind: 'ignore', why: `a batch for another number: ${v.metadata?.phone_number_id ?? '(none)'}` });
        continue;
      }
      const names = new Map((v.contacts ?? []).flatMap((c) => (c.wa_id ? [[c.wa_id, c.profile?.name] as const] : [])));
      for (const m of v.messages ?? []) inbound.push(normalize(m, names.get(m.from), deps));
      for (const s of v.statuses ?? []) {
        if (s.status !== 'failed' || !s.id) continue;
        const e = s.errors?.[0];
        failures.push({ id: s.id, ...(s.recipient_id ? { to: s.recipient_id } : {}), reason: e ? `${e.code ?? '?'} ${e.title ?? e.message ?? ''}${e.error_data?.details ? ` — ${e.error_data.details}` : ''}`.trim() : 'failed' });
      }
    }
  }
  return { inbound, failures };
}

function normalize(m: WaInbound, name: string | undefined, deps: ParseDeps): Inbound {
  const tenant = deps.phoneId;
  const actor = { tenant, user: m.from };
  const conv = m.from;
  const claim = (kind: string) => (deps.claim ? deps.claim(`${kind}:${m.id}`) : true);
  const named = name ? { name } : {};
  if (m.type === 'interactive') {
    const reply = m.interactive?.button_reply ?? m.interactive?.list_reply;
    const c = reply?.id ? parseControl(reply.id) : undefined;
    if (!c) return { kind: 'ignore', why: `a tap without a control: ${reply?.id ?? '(none)'}`, from: m.from, id: m.id };
    return {
      kind: 'action',
      action: {
        id: c.family,
        value: c.value,
        actor,
        where: { conv },
        ...(m.context?.id ? { msg: { conv, id: m.context.id } } : {}),
        // A "dialog" is a message here (driver.ts openDialog): any tap may open one.
        canDialog: true,
        ctx: { conv, user: m.from, msgId: m.id },
      },
      ...named,
    };
  }
  const kind = MEDIA_KINDS.find((k) => m.type === k && m[k]);
  const media = kind ? m[kind] : undefined;
  if (m.type !== 'text' && !media) return { kind: 'ignore', why: `a ${m.type} message`, from: m.from, id: m.id };
  const text = (m.type === 'text' ? m.text?.body : media?.caption) ?? '';
  const trimmed = text.trim();
  if (trimmed.startsWith('/') && !media) {
    return { kind: 'command', cmd: { text: trimmed.slice(1).replace(CMD_WORD, ''), conv, actor: { tenant, user: m.from }, ctx: { conv, user: m.from, msgId: m.id } }, msgId: m.id, ...named };
  }
  const fetched = media && kind && FETCHED_KINDS.has(kind) && deps.media ? deps.media({ ...media, kind }) : undefined;
  const msg: ChatMessage = {
    conv,
    id: m.id,
    text,
    actor,
    direct: true,
    hasFiles: !!fetched,
    files: async () => (fetched ? { refs: [fetched], bearer: deps.bearer ?? '' } : undefined),
    claim,
  };
  // Voice notes and videos are named in the message, so the agent (and the person) know what did not come through.
  if (media && kind && !FETCHED_KINDS.has(kind)) msg.text = `${text}${text ? '\n\n' : ''}[a ${kind === 'audio' ? 'voice note' : kind} came along, which this chat does not read yet]`;
  return { kind: 'message', msg, ...named };
}

/** The file name of a media attachment: the document's own, else one by kind (WhatsApp names no photo). */
export const mediaName = (m: WaMedia & { kind: string }): string => m.filename || FILE_NAME[m.kind] || 'file';
