// The WhatsApp surface (OpenSpec whatsapp-chat-driver): a plugin of the chat composition root (`src/chat/root.ts`),
// which owns the engine, the pollers and the messaging runtime. `prepare` reads the settings and builds the Cloud API
// seam and the driver; `wire` builds this surface's core handlers and the webhook listener; `start` opens it on
// loopback (nginx is the public face, as for Teams: Meta POSTs to `https://<host>/api/whatsapp`).
//
// One business number per surface: its phone id is the tenant of every actor and the surface's home, so the core's
// gates see one tenant. Only the numbers in WHATSAPP_ALLOWED reach the core — a public number takes messages from
// anyone, and nobody else's is read (one journal line per stranger and run). The webhook answers 200 at once and
// handles the batch after: Meta redelivers a batch it waited too long for, and the claim dedupes a redelivery.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Config, WhatsAppConfig } from '../../config.js';
import type { PreparedSurface, SharedDeps, SurfacePlugin, WiredSurface } from '../root.js';
import type { Store } from '../../state.js';
import type { RegistryRef } from '../../projects.js';
import { createActorGate } from '../core/gates.js';
import { createInteractions, type Interactions } from '../core/interactions.js';
import { createMessages } from '../core/messages.js';
import { createCommands } from '../core/commands.js';
import { createOperate } from '../core/operate.js';
import { openTasksOf } from '../core/rulescommands.js';
import { summary } from '../slack/blocks.js';
import { RecentSet } from '../../recent.js';
import { log } from '../../log.js';
import { graphApi, type WhatsAppApi } from './api.js';
import { whatsappDriver, type WhatsAppChatDriver } from './driver.js';
import { mediaName, parseWebhook, verifyChallenge, verifySignature, type Inbound, type WaMedia, type WebhookBody } from './events.js';
import type { AttachmentRef } from '../../attachments.js';
import { mimeOf } from '../../attachments.js';

/** The webhook's path behind the reverse proxy. */
export const WEBHOOK_PATH = '/api/whatsapp';
const MAX_BODY_BYTES = 1024 * 1024;
// Meta redelivers a batch it got no 200 for, for up to seven days; the same message id must act at most once.
const DEDUPE_MS = 24 * 60 * 60_000;

export interface Handlers {
  messages: ReturnType<typeof createMessages>;
  commands: ReturnType<typeof createCommands>;
  core: Interactions;
}

/**
 * One parsed message → the core. Strangers stop here: their message never reaches a gate, a picker or a reply.
 * Exported for the test, which drives it with a recorder driver.
 */
export async function dispatch(n: Inbound, deps: { driver: WhatsAppChatDriver; handlers: Handlers; allowed: (user: string) => boolean; stranger: (user: string) => void; claim: (key: string) => boolean }): Promise<void> {
  const { driver, handlers } = deps;
  if (n.kind === 'ignore') {
    if (n.from && !deps.allowed(n.from)) deps.stranger(n.from);
    else log.info(`whatsapp: ignored ${n.why}`);
    return;
  }
  const user = n.kind === 'message' ? n.msg.actor.user : n.kind === 'command' ? n.cmd.actor.user : n.action.actor.user;
  if (!user || !deps.allowed(user)) {
    if (user) deps.stranger(user);
    return;
  }
  driver.knowPerson(user, n.name);
  switch (n.kind) {
    case 'message':
      // The core claims nothing for a direct message (Slack never redelivers one): a redelivered batch stops here.
      if (!deps.claim(`delivery:${n.msg.id}`)) return;
      return handlers.messages.onMessage(n.msg, driver);
    case 'command':
      if (!deps.claim(`command:${n.msgId}`)) return;
      return handlers.commands.run(n.cmd, driver);
    case 'action': {
      const ctx = n.action.ctx as { msgId?: string };
      if (ctx.msgId && !deps.claim(`action:${ctx.msgId}`)) return;
      const h = handlers.core.actions[n.action.id];
      if (!h) {
        log.warn(`whatsapp: no handler for control ${n.action.id}`);
        return;
      }
      return h(n.action, driver);
    }
  }
}

/** A media id as an attachment: the address is looked up right before the download (it lives minutes). */
export function mediaRef(api: WhatsAppApi, m: WaMedia & { kind: string }, base: string): AttachmentRef {
  const name = mediaName(m);
  return {
    name,
    url: `${base}/${encodeURIComponent(m.id)}`,
    mime: m.mime_type?.split(';')[0]?.trim() || mimeOf(name),
    size: 0,
    auth: 'bearer',
    freshUrl: async () => (await api.media(m.id))?.url,
  };
}

const readBody = (req: IncomingMessage): Promise<Buffer | undefined> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        resolve(undefined);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

/**
 * The webhook: GET answers the subscription handshake, POST takes a signed batch (any other signature: 401, nothing
 * read). Everything else is 404. `onBatch` runs after the 200 has gone.
 */
export function webhookHandler(wa: Pick<WhatsAppConfig, 'appSecret' | 'verifyToken'>, onBatch: (body: WebhookBody) => void) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== WEBHOOK_PATH) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === 'GET') {
      const challenge = verifyChallenge(url.searchParams, wa.verifyToken);
      if (challenge === undefined) {
        log.warn('whatsapp: a webhook handshake with a wrong verify token — refused');
        res.writeHead(403).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end(challenge);
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    const raw = await readBody(req).catch(() => undefined);
    if (!raw) {
      res.writeHead(413).end();
      return;
    }
    if (!verifySignature(raw, req.headers['x-hub-signature-256'] as string | undefined, wa.appSecret)) {
      log.warn('whatsapp: a webhook POST without a valid signature — refused');
      res.writeHead(401).end();
      return;
    }
    let body: WebhookBody;
    try {
      body = JSON.parse(raw.toString('utf8')) as WebhookBody;
    } catch {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(200).end();
    onBatch(body);
  };
}

export const whatsappSurface: SurfacePlugin = {
  name: 'whatsapp',
  async prepare(cfg: Config, _store: Store, _reg: RegistryRef): Promise<PreparedSurface> {
    const wa = cfg.whatsapp;
    if (!wa) throw new Error('Set WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN and WHATSAPP_ALLOWED to run the WhatsApp surface.');
    const tenant = wa.phoneId;
    const api = graphApi({ token: wa.token, phoneId: wa.phoneId, version: wa.graphVersion });
    const allowed = new Set(wa.allowed);
    const isAllowed = (user: string) => allowed.has(user);
    const driver = whatsappDriver(api, { statusDelayMs: wa.statusDelayMs, allowed: isAllowed });
    const operators = new Set(wa.operators);
    const isOperator = (user: string | undefined) => !!user && operators.has(user);

    return {
      name: 'whatsapp',
      homeTenantId: () => tenant,
      driverFor: () => driver, // one number: every record resolves to the same driver
      hasHome: true,
      isOperator,
      async wire({ cfg, store, reg, engine, channels, pollers, messaging, surface, plane, changes }: SharedDeps): Promise<WiredSurface> {
        const rules = plane ? { authority: plane.authority, surface: 'whatsapp' as const, tasks: openTasksOf(messaging.messaging, store), orgs: plane.people } : undefined;
        const actor = createActorGate(store, tenant);
        const servedTenant = (t: string | undefined) => t === tenant;
        const operate = createOperate({ cfg, store, reg, pollers, homeTeamId: tenant, isOperator, configuredOperators: wa.operators, onReload: () => messaging.reload(), ...(surface ? { surface } : {}) });
        const core = createInteractions({ cfg, store, reg, engine, homeTeamId: tenant, servedTenant, actor, prefixFor: () => '', messaging: messaging.messaging, operate, projectConv: (d, project, t) => channels.channelIdForSlug(d, project, t), ...(surface ? { surface } : {}), ...(rules ? { rules } : {}), ...(changes ? { changes } : {}) });
        const messages = createMessages({ store, reg, engine, channels, homeTeamId: tenant, actor, parkDmPick: core.parkDmPick, ...(surface ? { surface } : {}) });
        const commands = createCommands({ cfg, store, reg, engine, channels, pollers, homeTeamId: tenant, isOperator, configuredOperators: wa.operators, operate, home: core.home, onReload: () => messaging.reload(), asks: messaging.asks, ...(surface ? { surface } : {}), ...(rules ? { rules } : {}), ...(changes ? { changes } : {}) });
        const handlers: Handlers = { messages, commands, core };

        const seen = new RecentSet(DEDUPE_MS);
        const claim = (key: string) => seen.claim(key);
        const strangers = new Set<string>();
        const stranger = (user: string) => {
          if (strangers.has(user)) return;
          strangers.add(user);
          log.warn(`whatsapp: a message from ${user}, who is not in WHATSAPP_ALLOWED — not read (said once per run)`);
        };
        const base = `https://graph.facebook.com/${wa.graphVersion}`;
        const onBatch = (body: WebhookBody) => {
          const { inbound, failures } = parseWebhook(body, { phoneId: wa.phoneId, media: (m) => mediaRef(api, m, base), bearer: wa.token, claim });
          for (const f of failures) log.warn(`whatsapp: message ${f.id}${f.to ? ` to ${f.to}` : ''} not delivered: ${f.reason}`);
          // In order, one after another: a batch holds one person's messages in the order they wrote them.
          void (async () => {
            for (const n of inbound) {
              await dispatch(n, { driver, handlers, allowed: isAllowed, stranger, claim }).catch((e) => log.error(`whatsapp: ${e instanceof Error ? e.message : String(e)}`));
            }
          })();
        };
        const server: Server = createServer((req, res) => {
          void webhookHandler(wa, onBatch)(req, res).catch((e) => {
            log.error(`whatsapp webhook: ${e instanceof Error ? e.message : String(e)}`);
            if (!res.headersSent) res.writeHead(500).end();
          });
        });
        return {
          async start() {
            await new Promise<void>((resolve, reject) => {
              server.once('error', reject);
              server.listen(wa.port, '127.0.0.1', () => resolve());
            });
            log.info(`WhatsApp surface running (:${wa.port}${WEBHOOK_PATH}, ${allowed.size} allowed number(s)) — ${summary(reg.current)}`);
          },
          stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
          closing: 'the WhatsApp listener',
        };
      },
    };
  },
};
