// The web surface (OpenSpec web-chat-driver, multi-driver-installation D2): a plugin of the chat
// composition root (`src/chat/root.ts`), which owns the engine, the pollers and the messaging runtime.
// `prepare` reads the settings and builds the history store, the driver and the login; `wire` builds this
// surface's core handlers and the HTTP server; `start` reaches the identity provider once (discovery —
// a wrong issuer fails the boot, loudly) and opens the loopback listener. `orch web` makes it the
// installation's default surface, `CHAT_SURFACES=web` adds it beside Slack or Teams.
//
// One organization per surface (design D6): `WEB_ORG` is the tenant id of every web actor and the
// surface's home, so the core's gates see one open tenant — everyone who logged in may drive, the
// operators (`WEB_OPERATORS`) get the operator verbs. Rooms and private conversations bind by
// construction (keys.ts): the channel directory of this surface maps them to their project.

import { applyProposal, dismissProposal, showDecision, waiting } from '../core/changecommands.js';
import { createOperate } from '../core/operate.js';
import { agentConsole } from './console.js';
import { viewer, probe, probeEnsemble } from '../node/personal.js';
import { servePersonal } from './personal.js';
import { workspaces } from './ensemble.js';
import { providers } from '../../ensemble/provider.js';
import { join } from 'node:path';
import type { Config, WebConfig } from '../../config.js';
import type { PreparedSurface, SharedDeps, SurfacePlugin, WiredSurface } from '../root.js';
import type { Store } from '../../state.js';
import { resolveBySlug, type RegistryRef } from '../../projects.js';
import { createActorGate } from '../core/gates.js';
import { createInteractions } from '../core/interactions.js';
import { createMessages } from '../core/messages.js';
import { createCommands } from '../core/commands.js';
import { dataRoot } from '../../sources/paths.js';
import { allowLocalFiles } from '../../attachments.js';
import { log } from '../../log.js';
import { History } from './history.js';
import { webDriver } from './driver.js';
import { createOidc } from '../../oidc.js';
import { isOperatorOf, type Oidc } from './auth.js';
import { projectOfConv, roomConv } from './keys.js';
import { createWebServer, LOCAL_USER, webNameOf } from './server.js';
import { randomBytes } from 'node:crypto';
import { openTasksOf } from '../core/rulescommands.js';
import { createOrgWeb } from '../../org/webjoin.js';
import { farRooms } from '../node/far.js';
import { topologyMap } from '../../topologymap.js';
import { ROUTINE_TZ } from '../../pollers.js';
import { personOf } from '../../ruletable.js';
import { CMD } from '../slack/blocks.js';

/** The boot line that carries the `link` key — the one place it appears. */
export const signInLine = (baseUrl: string, key: string): string => `Web chat sign-in: ${baseUrl}/login?key=${key}`;
// A seam for the test: the line goes to stdout as is, beside the logger's lines.
let printLine = (line: string): void => void process.stdout.write(`${line}\n`);
/** The operator verbs' gate: `WEB_OPERATORS`, and under `link` the one local user — nobody else can sign in there. */
export const isWebOperator = (web: Pick<WebConfig, 'auth' | 'operators'>, user: string | undefined, email?: string): boolean =>
  !!user && ((web.auth === 'link' && user === LOCAL_USER.user) || isOperatorOf(web.operators, { user, ...(email ? { email } : {}) }));
export const setPrintLine = (f: (line: string) => void): void => void (printLine = f);

export const webSurface: SurfacePlugin = {
  name: 'web',
  async prepare(cfg: Config, store: Store, reg: RegistryRef): Promise<PreparedSurface> {
    const web = cfg.web;
    if (!web) {
      throw new Error('Set WEB_OIDC_ISSUER, WEB_OIDC_CLIENT_ID, WEB_OIDC_CLIENT_SECRET, WEB_BASE_URL and WEB_SESSION_SECRET to run the web chat (or WEB_AUTH=link for a local installation; WEB_AUTH=none on a loopback listener, for development).');
    }
    const filesRoot = join(dataRoot(), 'web');
    allowLocalFiles(filesRoot); // uploads are the one place a `file:` attachment reference may point (attachments.ts)
    const history = new History(filesRoot);
    const nameOf = webNameOf(store);
    const driver = webDriver({ history, baseUrl: web.baseUrl, nameOf, filesRoot });
    const oidc: (Oidc & { warmup(): Promise<void> }) | undefined = web.auth === 'oidc' && web.oidc ? createOidc(web.oidc) : undefined;
    const org = web.org;
    const isOperator = (user: string | undefined) => isWebOperator(web, user, user ? store.getWebUser(user)?.email : undefined);

    return {
      name: 'web',
      homeTenantId: () => org,
      isOperator,
      // No identity provider: the chat has one local person (organisation-membership D13).
      ...(web.auth === 'oidc' ? {} : { onePerson: LOCAL_USER.user }),
      driverFor: () => driver, // one organization: every record resolves to the same driver
      // Rooms and private conversations name their project; nothing else is a web conversation.
      channelsOptions: {
        projectOf: (conv) => {
          const slug = projectOfConv(conv);
          const p = slug ? resolveBySlug(reg.current, slug) : undefined;
          return p && p.webRoom !== false ? p.slug : undefined;
        },
        conversationFor: (p) => (p.webRoom === false ? undefined : roomConv(p.slug)),
        boundOnly: () => true,
      },
      hasHome: true,
      async wire({ personal, cfg, store, reg, engine, channels, pollers, messaging, surface, plane, nodes, changes, orgsRead, inspection }: SharedDeps): Promise<WiredSurface> {
        // The control plane (RULES=1): the node's authority answers `/allow|revoke|rules` and a risky call's approval.
        const rules = plane ? { authority: plane.authority, surface: 'web' as const, tasks: openTasksOf(messaging.messaging, store), orgs: plane.people } : undefined;
        /** A person of this chat as the node's rules name them. */
        const person = (user: string): string => personOf('web', org, user, org);
        // The organisations in the navigation and their dialogs (organisation-membership D14), for the same node.
        const orgs = plane
          ? createOrgWeb({
              web, chat: plane.people, dir: plane.dir, me: plane.me, isOperator, person,
              changed: async () => void (await orgsRead?.()), tz: ROUTINE_TZ, cmd: CMD,
            })
          : undefined;
        // The projects other nodes of the organisations open to this one, and the conversations with them (OpenSpec node-chat).
        const far = plane && nodes
          ? {
              ...farRooms({
                node: plane.node, dir: join(dataRoot(), 'node-chat', 'copies'), send: plane.link.send, keyOf: (n) => plane.link.known().nodes[n]?.sign,
                orgs: nodes.orgs, online: plane.link.online, question: async (node, o) => messaging.messaging()?.question(node, o),
              }),
              person,
            }
          : undefined;
        const actor = createActorGate(store, org);
        const servedTenant = (t: string | undefined) => t === org;
        const configuredOperators = [...web.operators, ...(web.auth === 'link' ? [LOCAL_USER.user] : [])];
        const operate = createOperate({ cfg, store, reg, pollers, homeTeamId: org, isOperator, configuredOperators, onReload: () => messaging.reload(), ...(surface ? { surface } : {}) });
        const core = createInteractions({ cfg, store, reg, engine, homeTeamId: org, servedTenant, actor, prefixFor: () => '', messaging: messaging.messaging, operate, projectConv: (d, project, tenant) => channels.channelIdForSlug(d, project, tenant), ...(surface ? { surface } : {}), ...(rules ? { rules } : {}), ...(changes ? { changes } : {}) });
        const messages = createMessages({ store, reg, engine, channels, homeTeamId: org, actor, parkDmPick: core.parkDmPick, ...(surface ? { surface } : {}) });
        const commands = createCommands({ cfg, store, reg, engine, channels, pollers, homeTeamId: org, isOperator, configuredOperators, operate, home: core.home, onReload: () => messaging.reload(), asks: messaging.asks, ...(surface ? { surface } : {}), ...(rules ? { rules } : {}), ...(changes ? { changes } : {}) });
        // The page *Node*: the node's picture, and where the bot writes its configuration the proposals its reader could
        // decide (OpenSpec proposal-inbox), pressed there as a card is pressed, for a proposal of any surface.
        const presser = (user: string) => ({ user, tenant: org, home: org });
        const nodeOf = (p: NonNullable<typeof plane>): NonNullable<Parameters<typeof createWebServer>[0]['node']> => ({
          picture: (user) => p.picture(person(user), 'chat'),
          console: agentConsole({ cfg, store, reg, plane: p, changes, inspection, person }),
          // The page *Map* (OpenSpec topology-map): the same picture, drawn as the model's kinds, with what the web chat
          // lists of other nodes' projects as it keeps them (no refresh: that would ask other nodes and make a page wait).
          map: {
            read: (user) => {
              const r = p.picture(person(user), 'chat');
              if (!r.ok) return r;
              const lists = far?.orgs().map(org => ({ org, nav: far.in(org) })) ?? [];
              const rooms = lists.flatMap(({ nav }) => nav.rooms.map(({ org, node, slug, state }) => ({ org, node, slug, state })));
              const missing = lists.flatMap(({ org, nav }) => nav.missing.map(({ node, why }) => ({ org, node, why })));
              return { ok: true, map: topologyMap(r.picture, rooms, missing) };
            },
            activity: p.activity,
            busy: () => engine.busyProjects(),
            held: () => store.listHeld().map((h) => h.slug),
          },
          ...(changes
            ? {
                waiting: (user) => waiting(presser(user), changes),
                decide: async (user, id, applied) => {
                  const r = applied ? await applyProposal(id, presser(user), changes) : dismissProposal(id, presser(user), changes);
                  await showDecision(r, changes, undefined, async () => {});
                  return r.reply ? { reply: r.reply } : {};
                },
              }
            : {}),
        });
        // `link`: a fresh key per boot, so a link in an old log line is dead (sessions survive: the cookie's secret persists).
        const loginKey = web.auth === 'link' ? randomBytes(32).toString('base64url') : undefined;
        if (personal && plane) personal.serve=servePersonal({ctx:plane,cfg:web,driver,history,filesRoot,core,reg,surface,engine,operator:isOperator});
        const teams = workspaces(web,reg,isOperator,plane,providers(cfg,store,engine));
        if (personal && plane) personal.ensemble = teams.serve;
        const server = createWebServer({ ensembles:teams.list, personal: plane ? (s,room)=>viewer(plane.link,web,isOperator,s,plane,room) : undefined, cfg: web, store, reg, history, driver, core, messages, commands, filesRoot, ...(oidc ? { oidc } : {}), ...(loginKey ? { loginKey } : {}), ...(orgs ? { orgs } : {}), ...(far ? { far } : {}), ...(plane ? { node: nodeOf(plane) } : {}) });
        return {
          async start() {
            if (oidc) await oidc.warmup(); // a wrong issuer or an unreachable one fails the boot here, by name
            else if (web.auth === 'link') log.warn(`web: WEB_AUTH=link — no identity provider; one local user signs in with the link printed below (${web.bind}:${web.port}, base URL ${web.baseUrl})`);
            else log.warn(`web: WEB_AUTH=none — no login, a fixed local user; loopback listener only (${web.bind}:${web.port})`);
            const { port } = await server.listen();
            teams.start();
            far?.copies.resume();
            if (plane) setTimeout(()=>void probe(plane.link,web,isOperator).then(ok=>{
              if(ok!==undefined) log.info('private access preflight: '+(ok?'ready':'unavailable'));
            }).catch(()=>log.warn('private access preflight failed')),12000).unref();
            if (plane) setTimeout(()=>void probeEnsemble(plane.link,web,isOperator,plane).then(ok=>{
              if (ok!==undefined) log.info('ensemble access preflight: '+(ok?'ready':'unavailable'));
            }).catch(()=>log.warn('ensemble access preflight failed')),15000).unref();
            const rooms = reg.current.projects.filter((p) => p.webRoom !== false).length;
            log.info(`Web chat running (${web.baseUrl} ← ${web.bind}:${port}) — ${reg.current.projects.length} project(s), ${rooms} room(s)`);
            // Straight to stdout, never through log.* — that one can forward to the error tracker (SENTRY_LOGS).
            if (loginKey) printLine(signInLine(web.baseUrl, loginKey));
          },
          async stop() {
            far?.copies.stop();
            teams.stop();
            await server.close();
          },
          closing: 'the web listener',
        };
      },
    };
  },
};
