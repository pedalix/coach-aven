// The linked WhatsApp account (OpenSpec whatsapp-chat-driver): the ONLY file that imports Baileys
// (`src/chat/imports.test.ts` keeps it so). It opens the socket on the session kept in the installation's data
// directory, links the account the first time by a pairing code written to the journal, reconnects as the library's
// production checklist says (https://baileys.wiki/production), and hands every received message to the surface.
//
// Reconnect by status code: 515 at once; 408, 428, 500, 503 with backoff, the session kept; 401 (logged out from the
// phone), 403, 411 and 440 (another process opened the same session) stop, with an operator alert — a 401 also
// clears the session, so the next start links anew. Sent messages are kept in memory for WhatsApp's retry requests
// (`getMessage`); group metadata is cached so a send to a group does not fetch its participants each time.

import makeWASocket, { Browsers, DisconnectReason, downloadMediaMessage, useSqliteAuthState, type WAMessage, type WASocket, type proto, type GroupMetadata } from 'baileys';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WaClient } from './driver.js';
import type { Me, RawMessage } from './events.js';
import type { OutboundFile } from '../../outbox.js';
import { log } from '../../log.js';

export interface LinkOpts {
  /** The bot's own number (digits): the account to link. */
  number: string;
  /** The session database (SQLite, `node:sqlite`). Treat it as a private key. */
  dbPath: string;
  onMessage(raw: RawMessage, original: unknown): void;
  /** An operator must act: the pairing code to enter, or a session that stopped for good. */
  alert(text: string): void;
}

export interface Linked {
  client: WaClient;
  me(): Me;
  /** A received message's media, decrypted. */
  download(original: unknown): Promise<Buffer>;
  /** A group's name, for the journal and the Home. */
  groupName(jid: string): Promise<string | undefined>;
  /** Resolves once the socket is open (or has stopped for good). */
  ready: Promise<void>;
  stop(): Promise<void>;
}

const BACKOFF = [1000, 2000, 5000, 10_000, 30_000];
const STOP: Record<number, string> = {
  [DisconnectReason.loggedOut]: 'the account was logged out (removed from the phone\'s linked devices)',
  [DisconnectReason.forbidden]: 'WhatsApp refused the account (403) — the number may be banned',
  [DisconnectReason.multideviceMismatch]: 'a multi-device mismatch (411)',
  [DisconnectReason.connectionReplaced]: 'another process opened the same session (440) — only one bot may run per number',
};

/** Baileys logs through a pino-shaped logger: its warnings and errors reach the journal, its chatter does not. */
function logger(): { level: string; child(): ReturnType<typeof logger>; trace(): void; debug(): void; info(): void; warn(o: unknown, m?: string): void; error(o: unknown, m?: string): void } {
  const say = (f: (s: string) => void) => (o: unknown, m?: string) => f(`whatsapp-lib: ${m ?? ''} ${typeof o === 'string' ? o : JSON.stringify(o)?.slice(0, 500) ?? ''}`.trim());
  const l = { level: 'warn', child: () => l, trace() {}, debug() {}, info() {}, warn: say((s) => log.warn(s)), error: say((s) => log.error(s)) };
  return l;
}

export async function linkWhatsApp(o: LinkOpts): Promise<Linked> {
  mkdirSync(dirname(o.dbPath), { recursive: true });
  const auth = await useSqliteAuthState({ dbPath: o.dbPath, driver: 'node:sqlite' });
  const sent = new Map<string, proto.IMessage>(); // id → content, for WhatsApp's retry requests
  const groups = new Map<string, { at: number; meta: GroupMetadata }>();
  const GROUP_TTL = 5 * 60_000;
  let sock: WASocket | undefined;
  let closed = false;
  const closeAuth = (): void => {
    if (closed) return; // node:sqlite throws on a second close
    closed = true;
    auth.close();
  };
  let stopped = false;
  let attempt = 0;
  let paired = false;
  let resolveReady!: () => void;
  const ready = new Promise<void>((r) => (resolveReady = r));

  const keep = (m: WAMessage | undefined): string => {
    const id = m?.key.id ?? '';
    if (id && m?.message) {
      sent.set(id, m.message);
      if (sent.size > 1000) sent.delete(sent.keys().next().value!);
    }
    return id;
  };
  const live = (): WASocket => {
    if (!sock) throw new Error('whatsapp: not connected');
    return sock;
  };

  const open = (): void => {
    const s = makeWASocket({
      auth: auth.state,
      logger: logger() as never,
      browser: Browsers.macOS('Chrome'),
      // Online while connected: WhatsApp then sends no notifications to the account's phone (the chats stay readable
      // there), and the people who write see the bot as online.
      markOnlineOnConnect: true,
      // No full history; the library's default syncs the rest, which it needs for the hidden ids' phone numbers
      // (turning every sync off is the library's own warning). History arrives as `append`, never as `notify`: no turn.
      syncFullHistory: false,
      getMessage: async (key) => (key.id ? sent.get(key.id) : undefined),
      cachedGroupMetadata: async (jid) => {
        const g = groups.get(jid);
        return g && Date.now() - g.at < GROUP_TTL ? g.meta : undefined;
      },
    });
    sock = s;
    s.ev.on('creds.update', () => void auth.saveCreds().catch((e) => log.error(`whatsapp: saving the session: ${e instanceof Error ? e.message : String(e)}`)));
    s.ev.on('groups.update', (us) => us.forEach((u) => u.id && groups.delete(u.id)));
    s.ev.on('group-participants.update', (u) => groups.delete(u.id));
    s.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const m of messages) o.onMessage(m as unknown as RawMessage, m);
    });
    s.ev.on('connection.update', (u) => {
      // Not linked yet: once the socket is up (a QR would be shown now), ask for a pairing code instead.
      if (u.qr && !auth.state.creds.registered && !paired) {
        paired = true;
        void s
          .requestPairingCode(o.number)
          .then((code) => {
            const text = `WhatsApp: link the bot — on the phone of +${o.number} open Settings → Linked devices → Link a device → Link with phone number instead, and enter ${code.slice(0, 4)}-${code.slice(4)}`;
            log.warn(text);
            o.alert(text);
          })
          .catch((e) => {
            paired = false; // asked again at the next QR round
            log.error(`whatsapp: no pairing code: ${e instanceof Error ? e.message : String(e)}`);
          });
      }
      if (u.connection === 'open') {
        attempt = 0;
        log.info(`WhatsApp linked as +${o.number}`);
        resolveReady();
      }
      if (u.connection !== 'close' || stopped) return;
      // Not linked before the code expired: the next connection asks for a fresh one.
      if (!auth.state.creds.registered) paired = false;
      const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode ?? 0;
      const why = STOP[code];
      if (why) {
        stopped = true;
        sock = undefined;
        if (code === DisconnectReason.loggedOut) {
          closeAuth();
          rmSync(o.dbPath, { force: true });
        }
        const text = `WhatsApp stopped: ${why}.${code === DisconnectReason.loggedOut ? ' The session was cleared: restart the bot to link again.' : ''}`;
        log.error(text);
        o.alert(text);
        resolveReady();
        return;
      }
      const wait = code === DisconnectReason.restartRequired ? 0 : BACKOFF[Math.min(attempt, BACKOFF.length - 1)]!;
      attempt++;
      log.warn(`whatsapp: connection closed (${code || 'no code'}), reconnecting in ${wait} ms`);
      setTimeout(() => !stopped && open(), wait).unref();
    });
  };
  open();

  const client: WaClient = {
    async sendText(chat, text) {
      return keep(await live().sendMessage(chat, { text }));
    },
    async editText(chat, id, text) {
      await live().sendMessage(chat, { text, edit: { remoteJid: chat, fromMe: true, id } });
    },
    async react(chat, msg, emoji) {
      await live().sendMessage(chat, { react: { text: emoji, key: { remoteJid: chat, fromMe: msg.fromMe, id: msg.id, ...(msg.participant ? { participant: msg.participant } : {}) } } });
    },
    async typing(chat, on) {
      await sock?.sendPresenceUpdate(on ? 'composing' : 'paused', chat).catch(() => {});
    },
    async sendFile(chat, f: OutboundFile) {
      keep(await live().sendMessage(chat, f.mime.startsWith('image/') ? { image: f.data, mimetype: f.mime } : { document: f.data, mimetype: f.mime, fileName: f.name }));
    },
  };

  return {
    client,
    me: () => {
      const u = sock?.user as { id?: string; lid?: string } | undefined;
      return { ...(u?.id ? { pn: u.id } : {}), ...(u?.lid ? { lid: u.lid } : {}) };
    },
    download: async (original) => {
      const s = live();
      return (await downloadMediaMessage(original as WAMessage, 'buffer', {}, { logger: logger() as never, reuploadRequest: s.updateMediaMessage })) as Buffer;
    },
    groupName: async (jid) => {
      const g = groups.get(jid);
      if (g && Date.now() - g.at < GROUP_TTL) return g.meta.subject;
      const meta = await live().groupMetadata(jid).catch(() => undefined);
      if (meta) groups.set(jid, { at: Date.now(), meta });
      return meta?.subject;
    },
    ready,
    async stop() {
      stopped = true;
      sock?.end(undefined);
      sock = undefined;
      closeAuth();
    },
  };
}
