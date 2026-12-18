// The WhatsApp surface (OpenSpec whatsapp-chat-driver): a plugin of the chat composition root (`src/chat/root.ts`),
// which owns the engine, the pollers and the messaging runtime. `prepare` reads the settings and builds the driver;
// `wire` builds this surface's core handlers; `start` links the account (client.ts) and starts taking messages.
//
// The chats it serves are the projects' `whatsapp` lists (chats.ts): a person's 1:1 chat is bound to one project, a
// group to one project. The numbers those lists name, and WHATSAPP_OPERATORS, are the people it reads; everyone
// else's message stops here. The surface's tenant is the bot's own number, so a `workspaces` block lists this
// surface's projects under it, as it lists a Slack workspace's under its team id.
//
// A group is one conversation (its key is `whatsapp:thread:<group id>`): a mention starts or continues it, a reply to
// the bot continues it. A 1:1 chat is the project's direct conversation with that person.

import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Config } from '../../config.js';
import type { PreparedSurface, SharedDeps, SurfacePlugin, WiredSurface } from '../root.js';
import type { Store } from '../../state.js';
import { teamProjects, type RegistryRef } from '../../projects.js';
import type { ChatAction, ChatMessage } from '../driver.js';
import { createActorGate } from '../core/gates.js';
import { createInteractions, type Interactions } from '../core/interactions.js';
import { createMessages } from '../core/messages.js';
import { createCommands } from '../core/commands.js';
import { createOperate } from '../core/operate.js';
import { openTasksOf } from '../core/rulescommands.js';
import { alertOps, summary } from '../slack/blocks.js';
import { dataRoot } from '../../sources/paths.js';
import { allowLocalFiles, mimeOf, sanitizeName, type AttachmentRef } from '../../attachments.js';
import { RecentSet } from '../../recent.js';
import { keyFor } from '../surfaces.js';
import { log } from '../../log.js';
import { chatBindings, chatOfEntry, knownNumbers } from './chats.js';
import { whatsappDriver, type WaClient, type WhatsAppChatDriver } from './driver.js';
import { FETCHED, localCommand, mediaName, readMessage, route, type Incoming, type Me, type RawMessage } from './events.js';

export interface Handlers {
  messages: ReturnType<typeof createMessages>;
  commands: ReturnType<typeof createCommands>;
  core: Pick<Interactions, 'actions'>;
}

export interface DispatchDeps {
  driver: WhatsAppChatDriver;
  handlers: Handlers;
  tenant: string;
  /** The project bound to a chat, within this surface's projects. */
  bound: (chat: string) => string | undefined;
  known: (number: string) => boolean;
  /** A message's files, fetched once the core acts. */
  files: (m: Incoming) => ChatMessage['files'];
  claim: (key: string) => boolean;
  stranger: (number: string) => void;
  /** The core's conversation key of a bound chat: a 1:1 chat's direct conversation with its project, a group's thread. */
  keyOf: (chat: string, slug: string, group: boolean) => string;
}

const UNBOUND = (chat: string) =>
  `This chat isn't connected to a project. Its id: \`${chat.endsWith('@g.us') ? chat : chat.split('@')[0]}\` — an operator adds it to a project's \`whatsapp\` list.`;

/**
 * One message → the core. Exported for the test, which drives it with a recorder client. Strangers stop here: their
 * message never reaches a gate, a reply or a turn.
 */
export async function dispatch(m: Incoming, deps: DispatchDeps): Promise<void> {
  const { driver, handlers, tenant } = deps;
  const r = route(m, (chat) => deps.bound(chat) !== undefined, deps.known);
  if (r.kind === 'drop') {
    if (r.stranger) deps.stranger(r.stranger);
    return;
  }
  if (!deps.claim(`msg:${m.id}`)) return; // a redelivery after a reconnect
  const user = m.sender!;
  driver.knowPerson(user, m.name);
  driver.remember({ conv: m.chat, id: m.id }, m.senderJid);
  if (r.kind === 'unbound') {
    await driver.post({ conv: m.chat }, { kind: 'text', text: UNBOUND(r.chat) });
    return;
  }
  const actor = { tenant, user };
  const state = driver.chatState(m.chat);
  // The words that stand for buttons, and an answer by number while the agent's question is open.
  const local = m.media ? undefined : localCommand(m.text, state.question);
  if (local) {
    const act = (id: string, value: string, canDialog = false): ChatAction => ({ id, value, actor, where: { conv: m.chat }, canDialog, ctx: { conv: m.chat, user } });
    const run = async (a: ChatAction) => {
      const h = handlers.core.actions[a.id];
      if (h) await h(a, driver);
    };
    const nothing = (what: string) => driver.post({ conv: m.chat }, { kind: 'text', text: `:information_source: ${what}` }).then(() => {});
    switch (local.kind) {
      case 'cancel':
        return state.turnId ? run(act('cancel_turn', state.turnId)) : nothing('Nothing is running here.');
      case 'steps':
        return state.turnId ? run(act('show_trail', state.turnId, true)) : nothing('No steps to show yet.');
      case 'new':
      case 'session': {
        // The conversation's key, as the core keyed it (messages.ts): what Restart session and Session carry on Slack.
        const key = deps.keyOf(m.chat, deps.bound(m.chat)!, m.group);
        const value = JSON.stringify({ key, channel: m.chat, ...(m.group ? { threadTs: m.chat } : {}) });
        return run(act(local.kind === 'new' ? 'session_restart' : 'session_panel', value));
      }
      case 'answer': {
        const q = state.question!;
        if (local.picks.length < q.questions || local.picks.some((p) => !p.length)) return nothing(`Reply with one number per question, in order: ${q.questions} questions.`);
        // The picks as written replace what was picked: a multi-choice pick toggles in the core, so only the difference is pressed.
        for (const [qi, wanted] of local.picks.slice(0, q.questions).entries()) {
          const want = new Set(wanted.map((n) => n - 1));
          const have = new Set(q.multi ? (q.picks[qi] ?? []) : []);
          const press = q.multi ? [...want].filter((o) => !have.has(o)).concat([...have].filter((o) => !want.has(o))) : [...want].slice(0, 1);
          for (const oi of press) await run(act('answer_q', JSON.stringify({ qid: q.qid, qi, oi })));
        }
        if (q.multi) await run(act('submit_q', q.qid));
        return;
      }
    }
  }
  // A command: `/verb …` (the Slack spelling `/aven verb …` too), in a bound chat.
  if (!m.media && m.text.startsWith('/')) {
    await handlers.commands.run({ text: m.text.slice(1).replace(/^aven\s+/i, ''), conv: m.chat, actor, ctx: { conv: m.chat, user } }, driver);
    return;
  }
  const kindNote = m.media && !FETCHED.has(m.media.kind) ? `[a ${m.media.kind === 'audio' ? 'voice note' : m.media.kind} came along, which this chat does not read yet]` : '';
  const text = [m.text, kindNote].filter(Boolean).join('\n\n');
  const fetched = !!m.media && FETCHED.has(m.media.kind);
  const msg: ChatMessage = {
    conv: m.chat,
    id: m.id,
    ...(m.group ? { thread: m.chat } : {}), // a group is one conversation
    text,
    actor,
    direct: !m.group,
    hasFiles: fetched,
    files: fetched ? deps.files(m) : async () => undefined,
    claim: () => true, // claimed above, once per message
  };
  if (r.kind === 'mention') return handlers.messages.onMention(msg, driver);
  return handlers.messages.onMessage(msg, driver);
}

export const whatsappSurface: SurfacePlugin = {
  name: 'whatsapp',
  async prepare(cfg: Config, _store: Store, reg: RegistryRef): Promise<PreparedSurface> {
    const wa = cfg.whatsapp;
    if (!wa) throw new Error("Set WHATSAPP_NUMBER (the bot's own number) to run the WhatsApp surface.");
    const tenant = wa.number;
    const operators = new Set(wa.operators);
    const known = (n: string) => knownNumbers(reg.current.projects, wa.operators).has(n);
    const isOperator = (user: string | undefined) => !!user && operators.has(user);
    // The linked account arrives at start; until then (and after a stop for good) a send fails loudly.
    let linked: Awaited<ReturnType<typeof import('./client.js').linkWhatsApp>> | undefined;
    const client: WaClient = {
      sendText: (c, t) => need().client.sendText(c, t),
      editText: (c, i, t) => need().client.editText(c, i, t),
      react: (c, m, e) => need().client.react(c, m, e),
      sendFile: (c, f) => need().client.sendFile(c, f),
      typing: async (c, on) => (linked ? linked.client.typing(c, on) : undefined),
    };
    const need = () => {
      if (!linked) throw new Error('whatsapp: the account is not linked yet');
      return linked;
    };
    const driver = whatsappDriver(client, { statusMinMs: wa.statusMinMs, known });
    const filesRoot = join(dataRoot(), 'whatsapp', 'files');
    allowLocalFiles(filesRoot); // inbound media are written here, then attached as `file:` references
    // This surface's projects (a `workspaces` block lists them under the bot's number), and the chat each is bound to.
    const mine = () => teamProjects(reg.current, tenant, tenant);
    const bound = (chat: string): string | undefined => chatBindings(mine()).get(chat);

    return {
      name: 'whatsapp',
      homeTenantId: () => tenant,
      driverFor: () => driver,
      hasHome: true,
      isOperator,
      channelsOptions: {
        projectOf: bound,
        // Deliveries with only a project (a routine, a review) go to its first bound chat.
        conversationFor: (p) => (p.whatsapp?.length ? chatOfEntry(p.whatsapp[0]!) : undefined),
        boundOnly: () => true,
      },
      async wire({ cfg, store, reg, engine, channels, pollers, messaging, surface, plane, changes }: SharedDeps): Promise<WiredSurface> {
        const rules = plane ? { authority: plane.authority, surface: 'whatsapp' as const, tasks: openTasksOf(messaging.messaging, store), orgs: plane.people } : undefined;
        const actor = createActorGate(store, tenant);
        const servedTenant = (t: string | undefined) => t === tenant;
        const operate = createOperate({ cfg, store, reg, pollers, homeTeamId: tenant, isOperator, configuredOperators: wa.operators, onReload: () => messaging.reload(), ...(surface ? { surface } : {}) });
        const core = createInteractions({ cfg, store, reg, engine, homeTeamId: tenant, servedTenant, actor, prefixFor: () => '', messaging: messaging.messaging, operate, projectConv: (d, project, t) => channels.channelIdForSlug(d, project, t), ...(surface ? { surface } : {}), ...(rules ? { rules } : {}), ...(changes ? { changes } : {}) });
        const messages = createMessages({ store, reg, engine, channels, homeTeamId: tenant, actor, parkDmPick: core.parkDmPick, ...(surface ? { surface } : {}) });
        const commands = createCommands({ cfg, store, reg, engine, channels, pollers, homeTeamId: tenant, isOperator, configuredOperators: wa.operators, operate, home: core.home, onReload: () => messaging.reload(), asks: messaging.asks, ...(surface ? { surface } : {}), ...(rules ? { rules } : {}), ...(changes ? { changes } : {}) });

        const seen = new RecentSet(24 * 60 * 60_000);
        const strangers = new Set<string>();
        const originals = new Map<string, unknown>(); // message id → the library's message, for its media
        let me: () => Me = () => ({});
        const deps: DispatchDeps = {
          driver,
          handlers: { messages, commands, core },
          tenant,
          bound,
          known,
          claim: (k) => seen.claim(k),
          keyOf: (chat, slug, group) => keyFor(surface, tenant, tenant, group ? `thread:${chat}` : `dm:${chat}:${slug}`),
          stranger: (n) => {
            if (strangers.has(n)) return;
            strangers.add(n);
            log.warn(`whatsapp: a message from +${n}, whom no project's whatsapp list names — not read (said once per run)`);
          },
          files: (m) => async () => {
            const original = originals.get(m.id);
            originals.delete(m.id);
            if (!original || !m.media) return undefined;
            const data = await need().download(original).catch((e) => {
              log.warn(`whatsapp: the media of ${m.id} could not be fetched: ${e instanceof Error ? e.message : String(e)}`);
              return undefined;
            });
            if (!data) return undefined;
            const name = sanitizeName(mediaName(m.media));
            const dir = join(filesRoot, sanitizeName(m.id));
            mkdirSync(dir, { recursive: true });
            const path = join(dir, name);
            writeFileSync(path, data);
            const ref: AttachmentRef = { name, url: pathToFileURL(path).href, mime: m.media.mime?.split(';')[0]?.trim() || mimeOf(name), size: data.length };
            return { refs: [ref], bearer: '' };
          },
        };
        const onMessage = (raw: RawMessage, original: unknown) => {
          const m = readMessage(raw, me());
          if (!m) return;
          if (m.media) {
            originals.set(m.id, original);
            if (originals.size > 500) originals.delete(originals.keys().next().value!);
          }
          void dispatch(m, deps).catch((e) => log.error(`whatsapp: ${e instanceof Error ? e.message : String(e)}`));
        };

        return {
          async start() {
            const { linkWhatsApp } = await import('./client.js');
            linked = await linkWhatsApp({ number: wa.number, dbPath: join(dataRoot(), 'whatsapp', 'session.db'), onMessage, alert: (t) => alertOps(t) });
            me = linked.me;
            const chats = chatBindings(mine()).size;
            // Not awaited: linking may wait for a person to enter the pairing code; the other surfaces run meanwhile.
            log.info(`WhatsApp surface running (+${wa.number}, ${chats} bound chat(s)) — ${summary(reg.current)}`);
          },
          stop: async () => {
            await linked?.stop();
          },
          closing: 'the WhatsApp socket',
        };
      },
    };
  },
};

