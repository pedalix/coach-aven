// The chat composition root (OpenSpec `multi-driver-installation` D2): ONE turn engine, one set of
// pollers and one agent-messaging runtime, a channel directory per surface, and the chat drivers as
// surface plugins over them. An installation's run mode (`orch slack`, `orch teams`) names its
// DEFAULT surface; `CHAT_SURFACES` names additional ones. Every surface is prepared before any
// starts: a surface that cannot run fails the boot, loudly, so nothing half-starts.
//
// Order of boot, the same each driver had on its own: prepare every surface (SDK clients, the home
// tenant the default resolves) → messaging runtime (it needs the home tenant) → engine → channels →
// pollers → wire each surface's handlers → recover in-flight and queued turns → start each surface's
// connection or listener → pollers → hooks (HOOKS_LISTEN) → retention → graceful shutdown.

import { checkLocalDocker } from '../sshdocker.js';
import { configWritesEnv, type Config } from '../config.js';
import { completeHistory } from '../confighistory.js';
import { CHANGE_OP, handleChangeRequest } from '../changescli.js';
import { Store, type RoutineRecord } from '../state.js';
import { hostTurnRefusal } from '../hostproject.js';
import { homeWorkspaceWarning, loadProjects, registryPrivilegeWarnings, setOwnTenants, type RegistryRef } from '../projects.js';
import { createTurnEngine, type TurnEngine } from '../turn.js';
import { createChannels, type Channels, type ChannelsOptions } from '../channels.js';
import { createPollers, ROUTINE_TZ, type Pollers } from '../pollers.js';
import { createHostRouter } from '../hostrouter.js';
import { loadedFingerprint, recordLoad } from './core/operate.js';
import { messagingRuntime, type MessagingRuntime } from '../messaging/runtime.js';
import { memberNodes, type MemberNodes } from '../messaging/service.js';
import { createCatalogue } from '../catalogue.js';
import { cataloguePath, installDir } from '../paths.js';
import { signInsOf } from '../org/node.js';
import { UsageLog } from '../metering.js';
import { createPlane, type Plane } from '../plane.js';
import { CONTEXTS_OP, handleContextsRequest } from '../avencli.js';
import { RULES_OP, handleRulesRequest } from '../rulescli.js';
import { openTasksOf } from './core/rulescommands.js';
import { agentProposals, sessionCardPoster, type ChangesChat } from './core/changecommands.js';
import { secretIsSet } from '../inventorycli.js';
import { log } from '../log.js';
import type { ChatDriver } from './driver.js';
import { NODE_CHAT, type ChatDriverName } from './drivers.js';
import { nodeChatSurface } from './node/app.js';
import { driverForKey, type DriverFor } from './surfaces.js';
import { personOf } from '../ruletable.js';
import { splitTeam } from '../teamkeys.js';
import { alertOps, setAlertSink, type AlertLevel } from './slack/blocks.js';
import { startHooks } from '../hookserve.js';

/** What the root hands every surface once the shared pieces exist. */
export interface SharedDeps {
  personal?: import('./node/personal.js').PersonalRoute;
  cfg: Config;
  store: Store;
  reg: RegistryRef;
  engine: TurnEngine;
  channels: Channels;
  pollers: Pollers;
  messaging: MessagingRuntime;
  /** The driver of any surface + tenant of this installation (surfaces.ts). */
  driverFor: DriverFor;
  /** This surface's name in conversation keys: undefined for the default surface (its keys keep today's shapes). */
  surface?: ChatDriverName;
  /** The control plane (src/plane.ts): present only with `RULES=1`. */
  plane?: Plane;
  /** Facts for a web preview. Reading these must not start a listener, ask another node or probe MCP. */
  inspection?: {
    pollers: boolean;
    defaultSurface: string;
    filesOn(surface: string): boolean;
    hostRoutine(routine: RoutineRecord): boolean;
    hookListener(): boolean;
    kept?: import('../catalogue.js').Catalogue['kept'];
  };
  /** The organisations' other nodes, as the link counts them now; with the plane. */
  nodes?: MemberNodes;
  /** The chat's changes of the configuration on this surface (core/changecommands.ts): present only where the bot may write its file (`CONFIG_WRITES`). */
  changes?: ChangesChat;
  /** Read the node's organisations again, after the chat changed them: the hub's listing and the other nodes follow. With `RULES=1` only. */
  orgsRead?: () => Promise<void>;
}

/** A surface after its handlers are wired: how to open and close it. */
export interface WiredSurface {
  /** Open the connection or listener; resolves once people can reach the bot. Logs its own "running" line. */
  start(): Promise<void>;
  /** Close it (a graceful shutdown); never throws. */
  stop(): Promise<void>;
  /** For the shutdown log line: what is being closed ("the Slack socket", "the Teams listener"). */
  closing: string;
}

/** A surface with its SDK clients built and its identity known, before any handler or listener. */
export interface PreparedSurface {
  readonly name: ChatDriverName;
  /** The home tenant id this surface resolved (Slack: after auth.test or from the OAuth home; Teams: its tenant). Late-bound. */
  homeTenantId(): string | undefined;
  /** The driver of a tenant of this surface; throws when that tenant has no live installation. */
  driverFor(tenantId?: string): ChatDriver;
  /** Options for the channel directory on this surface (Teams: team channels map by id only). */
  channelsOptions?: ChannelsOptions;
  /** Whether this surface has a home to serve: recovery and pollers run only then (a Slack OAuth installation without its home install has none). */
  hasHome: boolean;
  /** Operator alerts to this surface's alert channel, when it has one; the root fans every alert out to all of them. */
  alerts?: (text: string, level: AlertLevel) => void;
  /** The operators this surface names itself (TEAMS_OPERATORS, WEB_OPERATORS and the web's sign-in link); absent where the driver names nobody (Slack). The rules read it (src/ruletable.ts). */
  isOperator?: (user: string | undefined) => boolean;
  /** The id of the chat's ONE local person, where it signs in one and tells nobody apart (the web chat under `WEB_AUTH=link` or `none`); absent where the chat knows who is who. */
  onePerson?: string;
  /** Wire the surface's handlers over the shared pieces. */
  wire(shared: SharedDeps): Promise<WiredSurface>;
}

export interface SurfacePlugin {
  readonly name: ChatDriverName;
  /** Build the SDK clients and resolve the identity; throws, naming the setting, when the surface cannot run. */
  prepare(cfg: Config, store: Store, reg: RegistryRef): Promise<PreparedSurface>;
}

// Each driver's module is loaded only when its surface runs: a Slack installation never loads the
// Teams SDK (and `src/chat/imports.test.ts` keeps the SDKs inside their driver directories).
async function plugin(name: ChatDriverName): Promise<SurfacePlugin> {
  switch (name) {
    case 'slack':
      return (await import('./slack/app.js')).slackSurface;
    case 'teams':
      return (await import('./teams/app.js')).teamsSurface;
    case 'web':
      return (await import('./web/app.js')).webSurface;
    case 'whatsapp':
      return (await import('./whatsapp/app.js')).whatsappSurface;
    case NODE_CHAT:
      throw new Error('it is no chat to choose: it runs wherever RULES=1 does');
  }
}

export interface RunChatOptions {
  /** Tests: the plugins to use instead of the drivers' modules, and a store on a throwaway path. */
  plugins?: Partial<Record<ChatDriverName, SurfacePlugin>>;
  store?: Store;
  /** Tests: the environment the control plane finds the installation directory in. */
  env?: Record<string, string | undefined>;
}

export async function runChat(cfg: Config, defaultName: ChatDriverName, options: RunChatOptions = {}): Promise<void> {
  const names: ChatDriverName[] = [defaultName, ...cfg.chatSurfaces.filter((n) => n !== defaultName)];
  // The config this start loads (OpenSpec agent-inventory D5), fingerprinted BEFORE the load: a file that changes in
  // between reads as a pending reload in the inventory, never as in force. Best-effort (operate.ts recordLoad): the
  // load alone decides whether the bot starts.
  const store = options.store ?? new Store();
  // Where the bot may write its configuration (CONFIG_WRITES, OpenSpec chat-write-path D6, D14): a change the last
  // run stopped in the middle of is completed first, from its history, BEFORE this start's load is recorded (the
  // previous load's record is what tells a stop from a hand edit). Set but not in force: one line says why.
  const writes = configWritesEnv(options.env ?? process.env, cfg.projectsConfigPath);
  if (writes.warning) log.warn(writes.warning);
  if (cfg.configWrites) completeHistory(cfg.projectsConfigPath, options.env ?? process.env, store);
  const fingerprint = loadedFingerprint(cfg.projectsConfigPath, 'start');
  // Where the bot writes the file a node may hold no project yet: its first comes from `add` (chat-write-path D20).
  // The shared-project check waits for the surfaces' home tenants (below): until they are known, every surface of this
  // installation would count as a party of its own.
  const reg: RegistryRef = { current: loadProjects(cfg.projectsConfigPath, undefined, { mayBeEmpty: cfg.configWrites, sharedCheck: false }) };
  recordLoad(store, fingerprint, 'start'); // a start: no person
  // Every surface prepared before any starts (D7): a missing setting fails the boot naming the surface.
  const surfaces = new Map<ChatDriverName, PreparedSurface>();
  for (const name of names) {
    const pl = options.plugins?.[name] ?? (await plugin(name));
    try {
      surfaces.set(name, await pl.prepare(cfg, store, reg));
    } catch (e) {
      throw new Error(`chat surface ${name}${name === defaultName ? '' : ' (CHAT_SURFACES)'} cannot start: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const def = surfaces.get(defaultName)!;
  // The surfaces know their homes now (Slack's after auth.test): they are one party, the installation's, for the
  // shared-project check of this load and of every later one (`/aven reload`, a change from the chat).
  setOwnTenants(() => [...surfaces.values()].map((s) => s.homeTenantId()).filter((t): t is string => !!t));
  reg.current = loadProjects(cfg.projectsConfigPath, undefined, { mayBeEmpty: cfg.configWrites });
  // The control plane (src/plane.ts): nothing without `RULES=1`. With it, a node where everyone would be an operator
  // does not start (the error names what to set), and the node's authority exists before anything can ask it.
  const plane = await createPlane({
    cfg, store, reg, tz: ROUTINE_TZ, ...(options.env ? { env: options.env } : {}),
    alert: (text) => alertOps(text),
    surfaces: names.map((name) => {
      const s = surfaces.get(name)!;
      return { name, home: () => s.homeTenantId(), ...(s.isOperator ? { isOperator: s.isOperator } : {}), ...(s.onePerson ? { onePerson: s.onePerson } : {}) };
    }),
  });

  // The conversations people of other nodes hold with this node's agents (OpenSpec node-chat): a surface like the
  // others from here on, reached through the link alone. The plane does not count it among the node's chats: its
  // people are another node's, so the rules derive nothing for them and it names no operators.
  if (plane) {
    surfaces.set(NODE_CHAT, nodeChatSurface(plane.link));
  }

  // Bot-served MCP servers (hostrouter.ts): `host` (agent messaging's tools) and the channel-served
  // `sources` are answered by this process over each session's control channel.
  // Agent messaging (OpenSpec agent-messaging): the shadow conversations' hooks go into the engine,
  // the service is started once the engine exists. Nothing reaches it without a `messaging` block.
  // With the plane: the link between nodes rides the runtime's transport, a project's plugged tools are routes of its
  // sessions, and every call a session makes on a served route is put to the node's authority first.
  const nodes = plane ? memberNodes({ link: plane.link, state: store, contexts: () => plane.contexts(), node: plane.node, functions: (t) => plane.tools.ownFunctions(t.name), authority: () => plane.authority }) : undefined;
  const runtime = messagingRuntime({
    ...(plane ? { activity: plane.activity } : {}),
    cfg, store, reg, home: () => def.homeTenantId(), platform: defaultName,
    // With the plane: the link, and the member nodes whose question the service answers (what this node opens) and asks.
    ...(plane ? { link: plane.link, signin: (answer) => plane.signInAnswer(answer), nodes } : {}),
    // A person's own client at a project's path of the people's endpoint (shared-tools D14): the project's plugged tools,
    // each call decided by the node's authority as that person's session of the project.
    ...(plane ? { projects: { registry: () => reg.current, authority: plane.authority, tools: plane.tools, signIns: (org: string) => signInsOf(org, { dir: installDir(options.env ?? process.env) }) } } : {}),
  });
  // What the organisations' other nodes open to this one, kept per holder (shared-tools D6): asked at start, at a
  // reload, and afresh for a change that plugs another node's tool in; another node's plugged tool lists what the
  // kept answer says. Nothing is asked, and no file written, while no project plugs another node's tool.
  const catalogue = plane
    ? createCatalogue({ path: cataloguePath(options.env), node: plane.node, projects: () => reg.current.projects, orgs: () => plane.contexts(), ask: async (holder, org) => (await runtime.messaging()?.question(holder, org))?.tools })
    : undefined;
  if (plane && catalogue) {
    plane.opens(catalogue.askCatalogue);
    // What another node's tool lists is the kept answer; a call of it is sent to its holder by the plane (shared-tools 4.1).
    plane.remote({ functions: catalogue.functions, risky: catalogue.risky, riskyTool: catalogue.riskyTool });
  }
  // The node's organisations are read at start, at `/aven reload` and when the command line says they changed
  // (`aven org …`, `aven login`, `aven logout`) or the web chat changed them: after each read the node lists itself at the hub again, or withdraws.
  const orgsRead = async (): Promise<void> => {
    await plane?.reload();
    runtime.orgsChanged();
  };
  const messaging: MessagingRuntime = plane
    ? {
        ...runtime,
        reload: () => {
          void orgsRead().catch((e) => log.error(`organisations: ${e instanceof Error ? e.message : String(e)}`));
          // The registry in force has been swapped by now: what its plugged tools list is asked again (shared-tools D3).
          void plane.tools.refresh();
          void catalogue?.refresh();
          return runtime.reload();
        },
      }
    : runtime;
  // What the command line asks the running bot (`control/`): each request's owner answers it.
  if (plane) {
    // The plugged tools' functions are listed at start, so the first session does not wait for them.
    void plane.tools.refresh();
    plane.onRequest(CONTEXTS_OP, async (body) => {
      const answer = await handleContextsRequest(body, plane);
      runtime.orgsChanged();
      return answer;
    });
    plane.onRequest(RULES_OP, (body) => handleRulesRequest(body, plane.authority, { tz: ROUTINE_TZ, tasks: openTasksOf(runtime.messaging, store) }));
    const changes = plane.changes;
    if (changes) plane.onRequest(CHANGE_OP, (body) => handleChangeRequest(body, { change: changes.change, history: () => changes.store.history(), node: plane.node, remote: changes.remote.cli }));
  }
  // Where a proposal reaches the node's operators (OpenSpec proposal-inbox): the people `/aven operators` names, each
  // in their direct conversation with the bot on the surface the proposal was made on, in the node's home workspace.
  // A surface that names its operators in its settings (the web chat, Teams) lists what waits on a page or not at all.
  const proposalInbox: NonNullable<ChangesChat['inbox']> = {
    operators: (key) => {
      const { surface: named, tenantId } = splitTeam(key);
      const surface = (named ?? defaultName) as ChatDriverName;
      const home = surfaces.get(surface)?.homeTenantId();
      if (!plane || tenantId || home === undefined) return [];
      const operator = plane.authority.facts(Date.now()).operator;
      return store.listOperators().map((o) => o.user).filter((u) => operator(personOf(surface, undefined, u, home)));
    },
    direct: async (key, user, view) => {
      const d = driverForKey((ref) => driverFor(ref), key);
      const conv = await d.openDirect(user);
      return conv ? d.post({ conv }, view) : undefined;
    },
    show: async (key, ref, view) => driverForKey((r) => driverFor(r), key).update(ref, view),
  };
  // The chat's changes of the configuration (CONFIG_WRITES): one composition per surface over the plane's one way in.
  const changesFor = (surface: ChatDriverName): ChangesChat | undefined =>
    plane?.changes
      ? {
          node: plane.node, surface, defaultSurface: defaultName, authority: plane.authority, change: plane.changes.change, config: plane.changes.store, proposals: store,
          sandboxes: () => store.projectSlugs(), secretSet: secretIsSet(options.env ?? process.env), remote: plane.changes.remote.chat,
          inbox: proposalInbox,
          // What the organisation's other nodes open, as kept: no question is asked for it.
          ...(catalogue ? { kept: (org: string) => plane.authority.facts(Date.now()).nodes.flatMap((h) => (catalogue.kept(h, org)?.tools ?? []).map((t) => `${h}/${t.name}`)) } : {}),
        }
      : undefined;
  // The agent's `propose_change`: a card in the session's conversation, asked in the name of whoever spoke the turn.
  const agentChanges = changesFor(defaultName);
  const turns: { engine?: TurnEngine } = {};
  const hostRoutes = createHostRouter({
    tz: ROUTINE_TZ, messaging: messaging.messaging, ...(plane ? { tools: plane.tools } : {}),
    ...(agentChanges ? { proposals: agentProposals(agentChanges, {
      needs: { project: slug => reg.current.projects.find(p => p.slug === slug), store },
      speaker: (key) => turns.engine?.turnOn(key)?.speaker, post: sessionCardPoster(store, (ref) => driverFor(ref)) }) } : {}),
  });
  // The default surface names a session's owner when its key names none (session-authority D5).
  // Who drives a host project (OpenSpec host-driver): an operator a surface names itself (TEAMS_OPERATORS, WEB_OPERATORS,
  // the web's one local person), else one `/aven operators` lists with OPERATOR_CONTROLS — never the "everyone"
  // of a surface that names nobody, and never a person of another node.
  const namedOperator = (surface: ChatDriverName | undefined, user: string): boolean => {
    const name = surface ?? defaultName;
    const s = name === NODE_CHAT ? undefined : surfaces.get(name);
    if (!s) return false;
    if (s.isOperator) return s.isOperator(user);
    return cfg.operatorControls && store.listOperators().some((e) => e.user === user);
  };
  const engine = createTurnEngine(cfg, store, reg, { hostRoutes, shadow: messaging.turnDeps, surface: defaultName, namedOperator, ...(plane ? { authority: plane.authority, activity: plane.activity } : {}) });
  turns.engine = engine;
  // One channel directory per surface: each reads its own driver's binding of a project.
  const channelsOf = new Map<ChatDriverName, Channels>();
  for (const [name, s] of surfaces) channelsOf.set(name, createChannels(reg, () => s.homeTenantId(), { ...(s.channelsOptions ?? {}), binding: name }));
  // Every non-event path (pollers, messaging, recovery) resolves a conversation's driver by its
  // surface and tenant; a surface this installation does not run is an error the caller logs and skips.
  const driverFor: DriverFor = (ref) => {
    const name = ref.surface ?? defaultName;
    const s = surfaces.get(name);
    if (!s) throw new Error(`surface ${name} is not available on this installation`);
    return s.driverFor(ref.tenantId);
  };
  messaging.start({ engine, driverFor, usageLog: new UsageLog(), tz: ROUTINE_TZ });
  void catalogue?.refresh();
  const pollers = createPollers(cfg, store, reg, driverFor, engine, channelsOf.get(defaultName)!, () => def.homeTenantId(), {
    channelsFor: (name) => channelsOf.get(name),
    defaultSurface: defaultName,
  });
  // Operator alerts reach every surface that has an alert channel.
  const sinks = [...surfaces.values()].map((s) => s.alerts).filter((f): f is NonNullable<typeof f> => !!f);
  if (sinks.length) setAlertSink((text, level) => sinks.forEach((f) => f(text, level)));

  const personal: import('./node/personal.js').PersonalRoute = {};
  let hookServer: import('node:http').Server | undefined;
  const inspection = {
    pollers: !!def.hasHome, hookListener: () => !!hookServer?.listening, kept: catalogue?.kept,
    defaultSurface: defaultName,
    hostRoutine(r: RoutineRecord) {
      return !hostTurnRefusal({
        key: 'preview', routineCreator: { surface: r.surface as ChatDriverName | undefined, tenant: r.teamId, user: r.createdBy },
      }, namedOperator);
    },
    filesOn(name: string) {
      // Only a home driver's capabilities. Never resolve a ticket, channel or tenant for a preview.
      const surface = surfaces.get(name as ChatDriverName);
      return !!(surface?.hasHome && surface.driverFor().capabilities.outboundFiles);
    },
  };
  const wired = new Map<ChatDriverName, WiredSurface>();
  for (const [name, s] of surfaces) {
    wired.set(name, await s.wire({ personal, cfg, store, reg, engine, channels: channelsOf.get(name)!, pollers, messaging, driverFor, ...(name === defaultName ? {} : { surface: name }), ...(plane ? { plane, nodes, orgsRead, inspection } : {}), ...(changesFor(name) ? { changes: changesFor(name)! } : {}) }));
  }

  // Recovery order matters: reattach the turns that were RUNNING first, then replay the journaled
  // ones that were still queued (a replay waits for its key's recovery). Both BEFORE any surface
  // opens: the journal drain must happen while no new event can append to it, or a turn accepted in
  // the gap would be replayed as a duplicate. Each record resolves ITS OWN surface and tenant.
  if (def.hasHome) {
    const recovering = engine.resumeInflightTurns(driverFor);
    engine.resumeQueuedTurns(driverFor, recovering);
    messaging.recover(recovering); // messages that were on their way, after their conversation's recovery
  }

  // Start in order; a surface that cannot open closes the ones already open and fails the boot (D7).
  const started: WiredSurface[] = [];
  for (const [name, w] of wired) {
    try {
      await w.start();
      started.push(w);
    } catch (e) {
      for (const s of started) await s.stop();
      throw new Error(`chat surface ${name} could not start: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (def.hasHome) pollers.startAll();
  // Hooks (OpenSpec hooks): a listener of its own, only with HOOKS_LISTEN, and only where the pollers run — a hook's
  // answer is posted the way a poller's delivery is. After the queued turns' recovery, so a delivery a restart left
  // unfinished runs again behind them.
  if (cfg.hooksListen && def.hasHome) {
    void startHooks({ listen: cfg.hooksListen, projects: () => reg.current.projects, engine, deliver: pollers.deliver, alert: (text) => alertOps(text, 'warning'), log }).then(({ server }) => { hookServer = server; }).catch((e) =>
      log.error(`hooks: ${e instanceof Error ? e.message : String(e)}`),
    );
  } else if (cfg.hooksListen) {
    log.warn('hooks: HOOKS_LISTEN is set, but the default surface has no home to post in — no listener');
  }
  // A workspaces block that leaves out the home workspace makes every home channel answer "no projects": say so at boot.
  const homeWarning = homeWorkspaceWarning(reg.current, def.homeTenantId());
  if (homeWarning) log.warn(homeWarning);
  // Sandbox privilege as a choice (OpenSpec sandbox-privilege-opt-in, stage 1): what relies on a default, said once.
  for (const w of registryPrivilegeWarnings(reg.current)) log.warn(w);
  // Sandboxes on this machine's Docker: say at boot, not in the first turn, when the socket is out of reach (never awaited).
  void checkLocalDocker(cfg.sshDocker?.host).catch(() => {});

  // Retention: without it, chats/reviewedPrs grow by one record per thread/PR forever and every
  // save() rewrites the whole (ever larger) state.json several times per turn. Run at boot AND
  // daily — with graceful restarts the process may stay up for months.
  const DAY_MS = 24 * 60 * 60_000;
  const pruneState = () => {
    const chats = store.pruneChats(45 * DAY_MS);
    const prs = store.pruneReviewedPrs(90 * DAY_MS);
    const asks = store.pruneMessaging(30 * DAY_MS); // agent messaging: ended tasks, held messages (none without messaging)
    if (chats || prs) log.info(`retention: pruned ${chats} idle chats, ${prs} reviewed-PR entries`);
    if (asks) log.info(`retention: pruned ${asks} ended agent-messaging records`);
  };
  pruneState();
  setInterval(pruneState, DAY_MS).unref();

  // Graceful shutdown: close the surface first (Slack stops routing events here and redelivers
  // unacked ones on the next connect; the Teams listener is ours to close), then exit promptly —
  // all state writes are synchronous, and in-flight turns keep running in their sandboxes to be
  // recovered on the next boot. Deliberately NOT waiting for turns to finish: they can run 15
  // minutes, recovery is exactly the mechanism built for them.
  let stopping = false;
  const shutdown = (sig: string) => {
    if (stopping) return;
    stopping = true;
    log.info(`${sig} — closing ${[...wired.values()].map((w) => w.closing).join(', ')} and exiting (in-flight turns recover on the next boot)`);
    plane?.stop();
    void Promise.all([...wired.values()].map((w) => w.stop())).finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref(); // if the close wedges, exit anyway
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}
