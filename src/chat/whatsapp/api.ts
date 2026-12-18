// The Cloud API surface the WhatsApp driver needs, and its one implementation over `fetch` (OpenSpec
// whatsapp-chat-driver): send a message, react to one, look a media id up. No SDK: three Graph endpoints, JSON in and
// out. The tests bind the seam to a recorder.
//
// POST https://graph.facebook.com/<version>/<phone id>/messages   — text, interactive, reaction
// GET  https://graph.facebook.com/<version>/<media id>            — `{ url, mime_type, file_size }`; the url is fetched
//                                                                    with the same bearer and expires in minutes

import { log } from '../../log.js';

export interface ButtonPayload {
  type: 'button';
  body: { text: string };
  action: { buttons: { type: 'reply'; reply: { id: string; title: string } }[] };
}
export interface ListPayload {
  type: 'list';
  body: { text: string };
  action: { button: string; sections: { rows: { id: string; title: string; description?: string }[] }[] };
}
/** What a message carries, as the Cloud API names it (`messaging_product`, `to` and `recipient_type` are added by `send`). */
export type OutPayload =
  | { type: 'text'; text: { body: string; preview_url: boolean } }
  | { type: 'interactive'; interactive: ButtonPayload | ListPayload }
  | { type: 'reaction'; reaction: { message_id: string; emoji: string } };

export interface WhatsAppApi {
  /** Send to a person's number; resolves to the message id WhatsApp gave it. Throws with the API's reason. */
  send(to: string, payload: OutPayload): Promise<{ id: string }>;
  /** A media id's download address (minutes-lived) and type; undefined when the lookup fails. */
  media(id: string): Promise<{ url: string; mime?: string; size?: number } | undefined>;
}

export interface GraphOpts {
  token: string;
  phoneId: string;
  version: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

// Retried: 429 (rate), 500/503 (Meta's transient). Anything else carries a reason the person or operator must see.
const RETRIED = new Set([429, 500, 502, 503, 504]);
const DELAYS = [1000, 3000, 8000];

/** A Cloud API error body: `{ error: { code, message, error_data: { details } } }`, as one line. */
export function apiError(status: number, body: string): string {
  try {
    const e = (JSON.parse(body) as { error?: { code?: number; message?: string; error_data?: { details?: string } } }).error;
    if (e) {
      // 131047: the 24-hour window is closed — only a template may start the conversation again.
      const hint = e.code === 131047 ? ' (the person has not written in 24 hours: WhatsApp takes only a template now)' : '';
      return `HTTP ${status} ${e.code ?? ''} ${e.message ?? ''}${e.error_data?.details ? ` — ${e.error_data.details}` : ''}${hint}`.replace(/\s+/g, ' ').trim();
    }
  } catch {
    /* not JSON: the raw text below */
  }
  return `HTTP ${status} ${body.slice(0, 300)}`.trim();
}

export function graphApi(o: GraphOpts): WhatsAppApi {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = `https://graph.facebook.com/${o.version}`;
  const auth = { Authorization: `Bearer ${o.token}` };
  async function call(what: string, url: string, init: RequestInit): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const res = await f(url, { ...init, headers: { ...auth, ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
      const text = await res.text();
      if (res.ok) return text ? JSON.parse(text) : {};
      if (!RETRIED.has(res.status) || attempt >= DELAYS.length) throw new Error(`WhatsApp ${what}: ${apiError(res.status, text)}`);
      log.warn(`whatsapp ${what}: HTTP ${res.status}, retrying in ${DELAYS[attempt]} ms (${attempt + 1}/${DELAYS.length})`);
      await sleep(DELAYS[attempt]!);
    }
  }
  return {
    async send(to, payload) {
      const r = (await call(`send ${payload.type}`, `${base}/${o.phoneId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, ...payload }),
      })) as { messages?: { id?: string }[] };
      return { id: r.messages?.[0]?.id ?? '' };
    },
    async media(id) {
      try {
        const r = (await call('media', `${base}/${encodeURIComponent(id)}`, { method: 'GET' })) as { url?: string; mime_type?: string; file_size?: number };
        return r.url ? { url: r.url, ...(r.mime_type ? { mime: r.mime_type } : {}), ...(r.file_size ? { size: r.file_size } : {}) } : undefined;
      } catch (e) {
        log.warn(`whatsapp media ${id}: ${e instanceof Error ? e.message : String(e)}`);
        return undefined;
      }
    },
  };
}
