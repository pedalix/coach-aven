// Agent messaging in a composition root (OpenSpec `agent-messaging`, task 3.5): one function both chat
// drivers' roots call (chat/slack/app.ts, chat/teams/app.ts). Two steps, because the turn engine and the
// service need each other:
//   1. messagingRuntime() before the engine: the shadow driver and the engine's shadow hooks (TurnDeps
//      .shadow), late-bound to the service; and the late-bound service for the host router.
//   2. start(engine, …) after it: the transports — the in-process one always, the hub client only with
//      HUB_URL (and an explicit INSTALLATION_ID and a key file; otherwise a loud error and local
//      messaging only) — the service, the recovery of deliveries, the minute tick.
// An installation without any `messaging` configuration and without HUB_URL registers no tool, opens
// no connection and has nothing to recover: the service exists but nothing reaches it.
//
// The link between nodes (OpenSpec `node-login`, task 5.3), when the plane built one (`RULES=1`): attached
// here to the node's key file, its pins and the transport of its envelopes — the hub client, or, between
// nodes of one process, the local transport. On the hub, while the node holds an organisation, every
// delivered envelope goes through the link's receiver order before the service: a `do` or a `done` is the
// link's and never reaches it; an agent message does, after steps 4 and 5. Without the link, or in no
// organisation, `do` and `done` reach the service's fallback (a warning and an ack), as today.
import type { ChatDriverName } from '../chat/drivers.js';
import type { Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { shadowDriver, type ShadowDriver } from '../chat/shadow/driver.js';
import type { DriverFor, DriverRef } from '../chat/surfaces.js';
import type { ChatDriver } from '../chat/driver.js';
import type { Config } from '../config.js';
import { log } from '../log.js';
import type { RegistryRef } from '../projects.js';
import type { Store } from '../state.js';
import type { TurnDeps, TurnEngine } from '../turn.js';
import { applyHubReports, HubClient, type SocketFactory } from './hubclient.js';
import { LocalTransport, type LocalNodes } from './local.js';
import { memoryStore, type PeerTransport } from './transport.js';
import type { NodeLink } from './nodelink.js';
import type { SignInAnswer } from './protocol.js';
import type { ActivityBus } from '../activity.js';
import { droppedPeers, endTasksWithPeer, loadPeers, peersPath, type Peers } from './peers.js';
import type { KeyFile } from './seal.js';
import { createMessaging, type MemberNodes, type Messaging } from './service.js';
import { startEndpoint } from './endpoint.js';
import type { ProjectPathDeps } from './projectpath.js';
import { asksList, asksTranscript, type AskRow } from './audit.js';
import { UsageLog } from '../metering.js';
import { FactStore } from '../facts.js';
import { cliOwnNames } from './clinames.js';
import { splitTeam } from '../teamkeys.js';
import { shadowDir as shadowDirDefault } from '../paths.js';

const TICK_MS = 60_000;

export interface MessagingRuntime {
  /** The engine's shadow hooks (TurnDeps.shadow). */
  turnDeps: NonNullable<TurnDeps['shadow']>;
  shadow: ShadowDriver;
  /** For the host router and the commands: the service once started. */
  messaging: () => Messaging | undefined;
  start(o: { engine: TurnEngine; driverFor: DriverFor; usageLog?: UsageLog; tz?: string }): void;
  /** After the engine's own restart recovery: the messages that were on their way. */
  recover(recovering: Map<string, Promise<void>>): void;
  /** `/aven reload`: re-read hub.peers.json and the acceptance of open tasks; what changed, in words. */
  reload(): string[];
  /** The node's organisations changed (the plane read them again): the listing at the hub follows, and a new entry goes to the nodes listed with this one. */
  orgsChanged(): void;
  /** `/aven asks` (D17), for the commands. */
  asks: { enabled(): boolean; list(): string; transcript(taskId: string): string; cancel(taskId: string, by: string): string };
  /** Whether any project has a `messaging` block (the Home tab's messaging lines, the verb). */
  configured(): boolean;
  /** The agents' MCP endpoint once it listens (agent-mcp-endpoint); undefined without its two settings. Tests read its port. */
  endpoint(): Server | undefined;
  stop(): void;
}

/** A hub client that never connects, as a transport: each envelope it seals is taken from its outbox and sent on the local transport. */
function sealedOverLocal(client: HubClient, outbox: ReturnType<typeof memoryStore>, local: LocalTransport): PeerTransport {
  return {
    kind: 'hub',
    async send(env, payload) {
      const n = outbox.records.length;
      const outcome = client.send(env, payload); // sealed and kept in the outbox before it returns, or rejected
      const wire = outbox.records[n]?.wire;
      return wire ? local.sendWire(wire) : outcome;
    },
    onDeliver: () => {},
    ack: async () => {},
    presence: () => ({ online: [], removed: [] }),
  };
}

export function messagingRuntime(o: {
  cfg: Config;
  store: Store;
  reg: RegistryRef;
  home: () => string | undefined;
  platform: ChatDriverName;
  shadowDir?: string;
  /** The link between nodes (`createNodeLink`), with `RULES=1`. */
  link?: NodeLink;
  /** The node's member nodes, for the question the service answers and asks (`memberNodes` of service.ts), with `RULES=1`. */
  nodes?: MemberNodes;
  /** The node's activity (activity.ts, topology-map), with `RULES=1`: tasks and held messages. */
  activity?: ActivityBus;
  /** A sign-in's answer the hub's page hands over (organisation-membership D5), with `RULES=1`: to whoever keeps the sign-ins that wait. */
  signin?: (answer: SignInAnswer) => void;
  /** A project's path on the people's endpoint (`/mcp/<slug>`, shared-tools D14), with `RULES=1`: absent, that path stays today's 404. */
  projects?: ProjectPathDeps;
  /** Tests: the hub client's socket. */
  socket?: SocketFactory;
  /** Tests: nodes in one process, without a hub: their local transports by name, and this node's key file. */
  localNodes?: LocalNodes;
  keys?: KeyFile;
}): MessagingRuntime {
  const ref: { current?: Messaging } = {};
  const shadow = shadowDriver({ dir: o.shadowDir ?? shadowDirDefault() });
  const env = o.cfg.messaging;
  const path = peersPath(o.cfg.projectsConfigPath);
  const readPeers = (): Peers => {
    try {
      return loadPeers(path, env.installation);
    } catch (e) {
      log.error(`agent messaging: ${e instanceof Error ? e.message : String(e)} — no peers`);
      return {};
    }
  };
  const peers = { current: readPeers() };
  let hub: HubClient | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let endpoint: Server | undefined;
  let stopped = false;
  const localRef: { current?: LocalTransport } = {};
  return {
    shadow,
    messaging: () => ref.current,
    turnDeps: {
      driver: shadow,
      opts: (key) => ref.current?.shadowOpts(key),
      recovered: async (key, r) => ref.current?.settleShadowTurn(key, r.ok ? { ok: true, text: r.text } : { ok: false, reason: r.status }),
    },
    start({ engine, driverFor, usageLog, tz }) {
      // The skills a project's card offers come from the skills scanner's fact (src/skills.ts, agent-skills).
      const facts = new FactStore();
      const local = new LocalTransport(o.store.messagingRecords('local'), { installation: env.installation, onHandlerError: (seq, e) => log.error(`agent messaging: local delivery ${seq}: ${e instanceof Error ? e.message : String(e)}`), ...(o.localNodes ? { nodes: o.localNodes } : {}) });
      localRef.current = local;
      if (env.hubProblem) log.error(`agent messaging: ${env.hubProblem} — the hub client does not start; messaging inside this installation keeps working`);
      let keys: KeyFile | undefined = o.keys;
      if (env.hub) {
        keys = undefined;
        try {
          keys = JSON.parse(readFileSync(env.hub.keyPath, 'utf8')) as KeyFile;
        } catch (e) {
          log.error(`agent messaging: HUB_KEY_PATH ${env.hub.keyPath} unreadable (${e instanceof Error ? e.message : String(e)}) — run \`orch hub keygen\`; the hub client does not start`);
        }
        if (keys) hub = new HubClient({ url: env.hub.url, installation: env.installation, keys, peers: () => peers.current, store: o.store.messagingRecords('hub'), ...(o.socket ? { socket: o.socket } : {}), ...(o.link ? { link: o.link } : {}), ...(o.signin ? { signin: o.signin } : {}) });
      }
      // The link's envelopes travel on the hub; between nodes of one process (tests), on the local transport.
      const wires = hub ?? (o.localNodes ? local : undefined);
      if (o.link && wires && keys) o.link.attach({ keys, peers: () => peers.current, transport: wires });
      // Tests (nodes in one process, no hub): the service's sending side to a member node is this node's own hub
      // client, never connected: what it seals through the link waits in its outbox and is carried onto the local
      // transport from there, as the hub would route it. So a question about what a node opens travels in a test too.
      const outbox = memoryStore();
      const sealed =
        !hub && o.link && o.localNodes && keys
          ? sealedOverLocal(new HubClient({ url: 'wss://local.invalid', installation: env.installation, keys, peers: () => peers.current, store: outbox, link: o.link }), outbox, local)
          : undefined;
      const driverOrNone = (ref: DriverRef): ChatDriver | undefined => {
        try {
          return driverFor(ref);
        } catch {
          return undefined;
        }
      };
      const svc = createMessaging({ installation: env.installation, store: o.store, reg: o.reg, home: o.home, peers: () => peers.current, engine, local, ...(hub ? { hub } : sealed ? { hub: sealed } : {}), shadow, platform: o.platform, driverFor: driverOrNone, ...(usageLog ? { usageLog } : {}), ...(tz ? { tz } : {}), skillsOf: (slug) => facts.projectSkills(slug), commandsOf: (slug) => facts.sessionCommands(slug), cliNamesOf: (slug) => cliOwnNames(o.reg.current.projects.find((p) => p.slug === slug)?.cliVersion ?? o.cfg.claudeCliVersion), ...(o.nodes ? { nodes: o.nodes } : {}), ...(o.activity ? { activity: o.activity } : {}) });
      ref.current = svc;
      local.onDeliver((x) => svc.onDelivery(local, x));
      if (o.link && !hub && o.localNodes) {
        const link = o.link;
        local.onWire(async (wire) => {
          const r = await link.inbound(wire);
          if ('delivery' in r) await svc.onDelivery(local, { seq: 0, ...r.delivery }); // nothing durable to ack on a wire
        });
      }
      if (hub) {
        const h = hub;
        h.onDeliver((x) => svc.onDelivery(h, x));
        applyHubReports(h, o.store, { installation: env.installation, onEnded: (t) => svc.ended(t) });
        h.start();
        log.info(`agent messaging: hub client for ${env.installation} → ${env.hub!.url} (${Object.keys(peers.current).length} pinned peer(s))`);
      }
      timer = setInterval(() => svc.tick(), TICK_MS);
      timer.unref?.();
      // The MCP endpoint for people (agent-mcp-endpoint): only with both of its settings; a half-set pair
      // opens nothing and says which one is missing. A port that cannot be bound is an error, not a crash:
      // the chat keeps working.
      if (env.endpointProblem) log.error(`agents MCP endpoint: ${env.endpointProblem} — no listener opens`);
      if (env.endpoint) {
        void startEndpoint(env.endpoint, { messaging: () => ref.current, ...(o.projects ? { projects: o.projects } : {}) }, log).then(
          (server) => {
            if (stopped) server.close();
            else endpoint = server;
          },
          (e) => log.error(`agents MCP endpoint: cannot listen on ${env.endpoint!.listen} (${e instanceof Error ? e.message : String(e)}) — no listener`),
        );
      }
    },
    recover(recovering) {
      // Unacked local envelopes are handed over again (de-duplicated by envelope id), then every
      // delivery that was on its way — each after its conversation's own recovery.
      void (async () => {
        await ref.current?.recoverDeliveries(recovering);
      })();
      void localRef.current?.start();
    },
    reload() {
      const before = peers.current;
      peers.current = readPeers();
      // The pinned peers are this installation's allow list at the hub (hub-open-network, N3).
      hub?.refreshAllow();
      const notes: string[] = [];
      for (const peer of droppedPeers(before, peers.current)) {
        const gone = endTasksWithPeer(o.store, peer, 'peer removed');
        for (const t of [...gone.out, ...gone.in]) ref.current?.ended(t);
        notes.push(`peer ${peer} removed${gone.out.length + gone.in.length ? ` (${gone.out.length + gone.in.length} open task(s) ended)` : ''}`);
      }
      return [...notes, ...(ref.current?.reload() ?? [])];
    },
    orgsChanged() {
      o.link?.orgsChanged();
    },
    endpoint: () => endpoint,
    stop() {
      stopped = true;
      hub?.stop();
      if (o.localNodes?.get(env.installation) === localRef.current) o.localNodes?.delete(env.installation);
      if (timer) clearInterval(timer);
      endpoint?.close();
      endpoint?.closeAllConnections();
    },
    configured: () => o.reg.current.projects.some((p) => p.messaging !== undefined),
    asks: {
      enabled: () => o.reg.current.projects.some((p) => p.messaging !== undefined) || env.hub !== undefined || env.hubProblem !== undefined,
      list: () => asksList(rows(), { credit: o.cfg.credit?.kind }),
      transcript: (taskId) => {
        const r = rows().find((x) => x.id === taskId);
        if (!r) return `No task \`${taskId}\` here.`;
        const inc = r.dir === 'in' ? o.store.messagingTasks().in.find((t) => t.id === taskId) : undefined;
        return asksTranscript(r, inc ? shadow.read(inc.origin, inc.id) : []);
      },
      cancel: (taskId, by) => ref.current?.cancelByOperator(taskId, by) ?? 'Agent messaging has not started.',
    },
  };

  // The audit's rows: tasks both ways, and held messages; costs from metering (turns run here, by task
  // id) or, for an answer from another installation, the cost it reported (D17).
  function rows(): AskRow[] {
    const usage = new UsageLog().read(31 * 86_400_000) as { taskId?: string; usage?: { costUsd?: number } }[];
    const costOf = (id: string): number | undefined => {
      const rs = usage.filter((u) => u.taskId === id);
      return rs.length ? rs.reduce((a, u) => a + (u.usage?.costUsd ?? 0), 0) : undefined;
    };
    const tasks = o.store.messagingTasks();
    const out: AskRow[] = tasks.out.map((t) => ({
      dir: 'out',
      id: t.id,
      slug: t.slug,
      ...(splitTeam(t.key).tenantId ? { tenant: splitTeam(t.key).tenantId } : {}),
      peer: t.target,
      state: o.store.getHeld(t.id) ? 'held' : t.state,
      ...(t.reason ? { reason: t.reason } : {}),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      ...((t.cost ?? costOf(t.id)) !== undefined ? { cost: t.cost ?? costOf(t.id) } : {}),
      question: t.question,
      ...(t.skill ? { skill: t.skill } : {}),
      ...(t.last?.text ? { answer: t.last.text } : {}),
      ...(o.store.getHeld(t.id) ? { why: o.store.getHeld(t.id)!.why } : {}),
    }));
    const inc: AskRow[] = tasks.in.map((t) => ({
      dir: 'in',
      id: t.id,
      slug: t.slug,
      ...(splitTeam(t.key).tenantId ? { tenant: splitTeam(t.key).tenantId } : {}),
      peer: t.from,
      state: t.state,
      ...(t.reason ? { reason: t.reason } : {}),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      ...(costOf(t.id) !== undefined ? { cost: costOf(t.id) } : {}),
      question: t.question,
      ...(t.skill ? { skill: t.skill } : {}),
      ...(t.last?.text ? { answer: t.last.text } : {}),
    }));
    return [...out, ...inc];
  }
}
