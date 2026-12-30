// The control plane of a running bot (docs/architecture.md), composed in ONE place: what `RULES=1` adds, each part
// from the module that owns it. The chat root calls `createPlane` once, after every surface is prepared and before
// the engine exists. Without the flag it returns undefined, and nothing of the plane is read, written or started:
// the bot is today's.
//
//   who    the organisations the node holds (`src/org/orgs.ts`): `orgs.json`, read at start, at `/aven reload` and
//          when the command line or the web chat says it changed, and written where another node hands over a newer
//          entry; their people's sign-ins (`src/org/node.ts`), renewed on the minute sweep.
//   rule   the journal of written rules and the record of decided asks (`rulesAtBoot`, `src/ruletable.ts`), with the
//          boot stop where everyone would be the node's operator.
//   ask    the node's authority (`src/authority.ts`): the one object every way in asks — the chat's commands, the
//          command line through the bot, a session's tool call, another node.
//   door   the command line's requests to the running bot (`control/`, `src/control.ts`): ONE loop, and each part
//          answers the requests it owns (`onRequest`), so no second listener and no request two parts both take.
//   link   the node's asks to and from the organisations' other nodes (`src/messaging/nodelink.ts`): built here,
//          carried by the messaging runtime's transport; it asks this node's authority, and the authority reads
//          from it which nodes there are.
//   tools  the tools plugged into projects (`src/toolserve.ts`), served to their sessions and to a person's own
//          client from the one object.
//   change the changes of the configuration (`src/changeconfig.ts`), only where the installation lets the bot write
//          it (CONFIG_WRITES in force): the store over the file and its history, and the ONE way in every asker
//          uses — the chat, the command line through the door, another node through the link.
//
// Facts come from the node, never from the ask: this module is where each provider the authority reads is plugged
// in. A provider that a later part owns answers "none" until that part is built into the plane.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Config } from './config.js';
import { serve } from './control.js';
import { createAuthority, type Authority, type Link, type Organisations, type ToolEdits } from './authority.js';
import { createChange, createChangeConfig, reachedText, type Change, type ChangeConfig, type FitsFacts, type Opens, type RemoteChanges } from './changeconfig.js';
import { createRemoteCalls } from './remotecall.js';
import { writtenByAsk, type ConfigJson } from './changes.js';
import { configFingerprint, nodeToolEntry } from './inventory.js';
import { createInstallations, type Installations } from './installationlink.js';
import { toolProblem } from './toolmatrix.js';
import { commandLineHelps, endpointGroups } from './messaging/projectpath.js';
import { endpointEnv } from './messaging/config.js';
import { isLoopback, parseListen } from './mcphttp.js';
import { createRemoteChanges, receiveChanges } from './remotechange.js';
import { createConfigStore, readHistory, type ConfigStore } from './confighistory.js';
import { log } from './log.js';
import { KEY_FILE } from './messaging/join.js';
import { createNodeLink, proofOnFiles, type NodeLink, type ProofOf } from './messaging/nodelink.js';
import type { SignInAnswer } from './messaging/protocol.js';
import type { KeyFile } from './messaging/seal.js';
import { createNodeToolTokens, type NodeToolDeps } from './nodetools.js';
import { keysOf } from './org/keys.js';
import { hasProvider, type OrgEntry } from './org/entry.js';
import type { NodeCode } from './org/admission.js';
import type { OrgChat } from './org/chat.js';
import { accountsOf, commandLineSigner, hubPage, MACHINE, machineUsers, renewSignIns, signIn, signInsOf, signOut, type HubPage } from './org/node.js';
import { admittedAsAnother, create, markOwn, readContexts, takeEntry, type Context } from './org/orgs.js';
import { ownOf, ownOrganisation, projectOrganisation } from './org/own.js';
import { switchLines, switchReport } from './switchover.js';
import { isMember, letGo } from './messaging/nodes.js';
import { NODE_CHAT } from './chat/drivers.js';
import { splitSurface } from './chat/surfaces.js';
import { historyPath, installDir, installPath, projectsConfigDefault, settingPath } from './paths.js';
import { unjoined, type RegistryRef } from './projects.js';
import type { RecordLog, Via } from './record.js';
import { inventoryOf } from './inventorycli.js';
import { doorsPart, nodePicture } from './picture.js';
import { createActivity, type ActivityBus } from './activity.js';
import { loadPeers, peersPath } from './messaging/peers.js';
import { personOf, rulesAtBoot, staysOf, type NodeSettings, type RuleJournal, type Surface } from './ruletable.js';
import { secretValue } from './secrets.js';
import type { Store } from './state.js';
import { createToolServer, notReachable, type RemoteTools, type ToolServer } from './toolserve.js';
import type { ChatDriverName } from './chat/drivers.js';

/** A chat surface as the plane reads it: late-bound, because a surface resolves its home after it is prepared. */
export interface PlaneSurface {
  name: ChatDriverName;
  home(): string | undefined;
  /** The surface's own named operators (Teams, the web); absent where the driver names nobody (Slack). */
  isOperator?: (user: string | undefined) => boolean;
  /** The id of the chat's one local person, where it tells nobody apart (the web chat without an identity provider). */
  onePerson?: string;
}

export interface PlaneDeps {
  cfg: Pick<Config, 'rules' | 'operatorControls' | 'messaging'> & Partial<Pick<Config, 'configWrites' | 'projectsConfigPath'>>;
  store: Store;
  reg: RegistryRef;
  /** The surfaces the installation runs, its default one first. */
  surfaces: readonly PlaneSurface[];
  /** The installation's time zone: the ends and the dates `rules` shows. */
  tz: string;
  env?: Record<string, string | undefined>;
  clock?: () => number;
  /** A notice to the node's operators (`alertOps`); a warning in the log without it. */
  alert?: (text: string) => void;
  /** Tests: the authority's word about other nodes instead of the link's, and about the last change of a project's tools. */
  link?: Link;
  toolEdits?: ToolEdits;
  /** Tests: the network a provider's keys and a sign-in's renewal are read over. */
  fetch?: typeof fetch;
  /** The node's activity (activity.ts): the authority publishes each decided ask on it. Absent: the plane makes its own. */
  activity?: ActivityBus;
}

export interface Plane {
  /** This node's name: `INSTALLATION_ID`. */
  node: string;
  authority: Authority;
  journal: RuleJournal;
  record: RecordLog;
  /** What happens on the node, as it happens (activity.ts, OpenSpec topology-map): one per node, for the page *Map*. */
  activity: ActivityBus;
  /** The link to the organisations' other nodes: what acts on an accepted ask registers on it (`onAsk`), and an ask of another node's thing is sent through it. */
  link: NodeLink;
  /** The tools plugged into projects, for their sessions and for a person's own client. */
  tools: ToolServer;
  /** A scoped view and reviewed changes at a member node. */
  installations?: Installations;
  /**
   * Another node's tools as this node keeps them (the catalogue): what each lists, and whether its holder holds it
   * risky (`riskyTool`, for the authority: such a call waits for an approval here first). Until it is set such a tool
   * lists nothing and a call answers that it is not reachable yet; once set, a call is sent to its holder (remotecall.ts).
   */
  remote(tools: RemoteListing): void;
  /**
   * The changes of the configuration, where the installation lets the bot write it (CONFIG_WRITES in force); absent
   * otherwise, and then nothing of them exists. `change` is the way in (it asks a holder what it opens before a plug
   * of its tool is decided); `changeConfig` the same decision with no question to another node, for a caller that
   * cannot wait; `store` the file and its history.
   */
  changes?: { store: ConfigStore; change: Change; changeConfig: ChangeConfig; remote: { chat: RemoteChanges; cli: RemoteChanges } };
  /** What another node opens, asked afresh for a change, once the part that asks is built in: until then a plug of another node's tool reads as not answered. */
  opens(ask: Opens): void;
  /** The organisations the node holds, as last read. */
  contexts(): readonly Context[];
  /** The installation directory, where the organisations' files are. */
  dir: string;
  /** This node as an admission names it: its name and signing key; none before it has both (`aven org join` makes them). */
  me(): NodeCode | undefined;
  /** Signing in and out of them from a chat (src/org/chat.ts). */
  people: OrgChat;
  /** A sign-in's answer the hub handed over (`signin` frame): to the one that waits for its state, if any does. */
  signInAnswer(answer: SignInAnswer): void;
  /**
   * The node's picture (src/picture.ts) for a person, as the node's rules name them: their `see` of the node is asked
   * of the authority first, and a refusal says who may. From the registry and the state the bot runs on.
   */
  picture(person: string, via: Via): ReturnType<typeof nodePicture>;
  /** Read `orgs.json` again: at `/aven reload`, and when the command line or the web chat says it changed. */
  reload(): Promise<void>;
  /** The command line asks the running bot (`control/`): the part that owns the request's `op` answers it. Naming an `op` twice is a mistake of the composition. */
  onRequest(op: string, answer: (body: unknown) => unknown): void;
  /** Stop what the plane runs (the requests' loop, the renewal of sign-ins): at shutdown, and in tests. */
  stop(): void;
}

/**
 * The machine's own chat is the machine's user (organisation-membership D13): a chat with one local person tells
 * nobody apart, so toward other nodes that person is whoever signed the node in at its command line, when exactly
 * one did (`signer`). With nobody or several signed in there the chat's person stays who the chat says, somebody no
 * organisation knows: the asks then carry no proof. Everybody else is looked up as named.
 */
/** What a node keeps of other nodes' tools: the listing half of `RemoteTools`, and the holder's risky mark by tool. */
export type RemoteListing = Omit<RemoteTools, 'call'> & { riskyTool?(tool: { name: string; node?: string }): boolean };

export function asTheMachinesUser(proofOf: ProofOf, ownChat: (who: string) => boolean, signer: (ctx: Context, at: number) => string | undefined): ProofOf {
  return (ctx, who, at) => proofOf(ctx, who !== undefined && ownChat(who) ? (signer(ctx, at) ?? who) : who, at);
}

/** How often the node looks at its sign-ins for renewal (`renewSignIns`: one past half its lifetime is renewed), and at `orgs.json` for a change it was not told of. */
export const RENEW_EVERY_MS = 60_000;

/** What a command reads when the running bot has no part for its request: an older bot, or a part that is switched off. */
export const UNKNOWN_REQUEST = 'the running bot does not answer this request: it is older than the command, or the part that answers it is switched off';

/**
 * The organisations as the authority reads them. A project's organisation is its `organisation` field whether or not
 * the node has joined it: a thing of an organisation nobody here can speak for is closed to every organisation's word,
 * never open to all of them. That another node is a member node, and who is signed in there, is what one ask shows
 * (`Authority.proving`), and between asks nobody's word: no rule opens anything to a node that asks nothing.
 */
export function organisationsOf(reg: RegistryRef, node: string, contexts: () => readonly Context[]): Organisations {
  // A project without the field is in the node's own organisation, where there is one (own-organisation D2).
  const projectOrg = (slug: string): string => {
    const p = reg.current.projects.find((x) => x.slug === slug);
    return p ? projectOrganisation(p, ownOf(contexts())) : '';
  };
  return {
    holds: (org) => contexts().some((c) => c.name === org),
    member: () => false,
    validSignIns: () => [],
    projectOrg: (p) => (p.node === undefined || p.node === node ? projectOrg(p.name) : ''),
    own: () => ownOf(contexts()) ?? '',
  };
}

/** What the start did about the own organisation: the contexts as they are now, and what the switch-over report says. */
export interface Settled {
  contexts: Context[];
  /** The own organisation was made or moved at this start: from ('' none) and to. Reported as "changed". */
  changed?: { from: string; to: string };
  /** No own organisation, and these are held: for each, what naming it would change. */
  would: string[];
}

/**
 * Design D1 at start, applied (`own.ts` decides): create the own organisation and mark it, move the mark to the one
 * DEFAULT_ORG names, or say why there is none, in one boot line. Throws the sentence where DEFAULT_ORG names an
 * organisation the node does not hold: nothing is created then. A create that fails (a key file without its pin lies
 * under that name) leaves the node with none, and says why.
 */
export function settleOwn(o: { dir: string; node: string; defaultOrg?: string | undefined; contexts: readonly Context[]; me: NodeCode | undefined; clock: () => number }): Settled {
  const d = ownOrganisation({ rules: true, ...(o.defaultOrg !== undefined ? { defaultOrg: o.defaultOrg } : {}), node: o.node, held: o.contexts, hasKey: o.me !== undefined });
  if ('stop' in d) throw new Error(d.stop);
  let changed: Settled['changed'];
  if ('create' in d) {
    // `create`'s own line is left out: the start says it once, with what it means for the node.
    const m = create(d.create, { dir: o.dir, me: o.me!, rules: true, own: true, now: o.clock, log: { info: () => {}, warn: (t) => log.warn(t) } });
    if (m.ok) {
      log.info(`own organisation: ${d.create}, created at this start and named by INSTALLATION_ID. This node keeps its key and is its only member, and its projects without "organisation" are in its context; admitting another installation into it (\`aven org admit ${d.create} <code>\`, or "Nodes" in the web chat) links the two.`);
      changed = { from: '', to: d.create };
    } else log.warn(`own organisation: none, as ${d.create} could not be created: ${m.why}`);
  } else if ('own' in d && d.mark) {
    const m = markOwn(d.own, { dir: o.dir });
    if (m.ok) changed = { from: d.mark.from, to: d.own };
    else log.warn(`own organisation: ${d.own} could not be marked: ${m.why}`);
  }
  if ('line' in d && d.line) log.info(d.line);
  return { contexts: readContexts({ dir: o.dir, rules: true }), ...(changed ? { changed } : {}), would: 'none' in d ? (d.report ?? []) : [] };
}

/**
 * Build the plane, or nothing. Throws (the boot's to print, and to exit on) where `RULES=1` would start with everyone
 * as the node's operator (`namedOperatorsStop`) or `orgs.json` cannot be read.
 */
export async function createPlane(deps: PlaneDeps): Promise<Plane | undefined> {
  const { cfg, store, reg } = deps;
  const env = deps.env ?? process.env;
  const dir = installDir(env);
  // With the rules off the node counts none of its organisations, and says so once if it holds any (D12).
  let contexts: readonly Context[] = readContexts({ dir, rules: cfg.rules });
  // The surfaces, read at each ask: a home resolved late, an operator named since.
  const surfaces = (): Surface[] =>
    deps.surfaces.map((s) => ({ name: s.name, ...(s.home() ? { home: s.home()! } : {}), ...(s.isOperator ? { operators: s.isOperator } : {}) }));
  const rules = rulesAtBoot(cfg.rules, store, { surfaces: surfaces(), operatorControls: cfg.operatorControls }, env);
  if (!rules) {
    // DEFAULT_ORG with the rules off: ignored, with one line (own-organisation D1).
    const ignored = ownOrganisation({ rules: false, defaultOrg: env.DEFAULT_ORG, node: cfg.messaging.installation, held: [], hasKey: false });
    if ('line' in ignored && ignored.line) log.info(ignored.line);
    return undefined;
  }

  const node = cfg.messaging.installation;
  const clock = deps.clock ?? Date.now;
  /**
   * The node's key file, as `aven org` and `orch hub keygen` leave it (HUB_KEY_PATH, else `hub-key.json` in the
   * installation directory), whether or not the node is on a hub: a sign-in commits to its signing key.
   */
  const signingKey = (): string | undefined => {
    try {
      return (JSON.parse(readFileSync(settingPath(env.HUB_KEY_PATH?.trim() || KEY_FILE, env)!, 'utf8')) as KeyFile).signing.public;
    } catch {
      return undefined;
    }
  };
  const me = (): NodeCode | undefined => {
    const key = signingKey();
    return key && node !== 'local' ? { name: node, key } : undefined;
  };
  // The own organisation (own-organisation D1), decided once, here: after the organisations are read, before anything
  // of the plane reads them. A DEFAULT_ORG naming one the node does not hold stops the start (thrown, as above).
  const settled = settleOwn({ dir, node, defaultOrg: env.DEFAULT_ORG, contexts, me: me(), clock });
  contexts = settled.contexts;
  /** The organisations held, as the table reads them: each with its operators group, where its entry names a provider, and when the present stay began (the pin's `at`). */
  const held = (): NonNullable<NodeSettings['contexts']> => contexts.map((c) => ({ org: c.name, ...(hasProvider(c.entry) ? { operators: c.entry.operators } : {}), since: Date.parse(c.at) || 0 }));
  // ONE cache of the providers' keys for the process: the limits on reading them count per cache (src/org/keys.ts).
  const keys = keysOf(deps.fetch ?? fetch, clock);
  // The link is built first and asks the authority late: each is the other's provider.
  let authority: Authority | undefined;
  const ownChat = (who: string): boolean => deps.surfaces.some((s) => s.onePerson !== undefined && who === personOf(s.name, undefined, s.onePerson, s.home()));
  const proofOf = asTheMachinesUser(proofOnFiles(dir), ownChat, (ctx, at) => commandLineSigner(ctx, { dir, now: () => at }));
  const alert = deps.alert ?? ((text: string): void => log.warn(text));
  /** An entry another node handed over: kept in `orgs.json` where it is newer, and in force at once. */
  const take = (entry: OrgEntry, owners?: unknown): Context | undefined => {
    try {
      const ctx = takeEntry(entry, { dir, now: clock }, owners);
      if (ctx) contexts = contexts.map((c) => (c.id === ctx.id ? ctx : c));
      return ctx;
    } catch (e) {
      log.error(`organisations: a newer entry of ${entry.name} could not be kept: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  };
  const link = createNodeLink({ node, state: store, contexts: () => contexts, takeEntry: take, authority: () => authority, dir, keysOf: keys, clock, proofOf, alert });
  // Another node's tools: nothing until the part that calls them plugs itself in.
  let remote: RemoteListing | undefined;
  // One token cache for the node's own tools, whoever calls them: a session here (the tool server) or a member node (the link).
  /**
   * Whether an ask wrote the tool's definition in force (chat-write-path 5.3): such a tool is called only at an
   * address outside the node's own network. Read at each call, whatever CONFIG_WRITES says now: the history stays when
   * the switch goes off. A tool no ask ever defined is the operators', who may point it anywhere. While the files on
   * disk are not the ones in force, or anything here cannot be read, a tool an ask once defined counts as still its.
   */
  const byAsk = (tool: string): boolean => {
    try {
      const path = cfg.projectsConfigPath;
      if (!path) return false; // no file an ask could have written
      const history = readHistory(historyPath(path));
      const defined = history.some((l) => l?.on === 'node' && typeof l.edit === 'object' && l.edit !== null && 'define' in l.edit && l.edit.define?.name === tool);
      if (!defined) return false;
      if (store.getConfigLoaded()?.fingerprint !== configFingerprint(path)) return true;
      return writtenByAsk(JSON.parse(readFileSync(path, 'utf8')) as ConfigJson, history).has(tool);
    } catch {
      return true;
    }
  };
  const credentials: NodeToolDeps = { env, secretValue: (tool, name) => secretValue(tool, name, env), tokens: createNodeToolTokens(env), byAsk };
  const tools = createToolServer({
    registry: () => reg.current,
    credentials,
    remote: {
      functions: (n, name, project) => remote?.functions(n, name, project) ?? Promise.resolve([]),
      risky: (n, name, project) => remote?.risky(n, name, project) ?? false,
      // With nothing to carry the call the answer starts `not reachable yet:`, on which the seam writes this node's refused line.
      call: async (n, name, fn, args, limit, project, sent) => (remote ? calls.call(n, name, fn, args, limit, project, sent) : notReachable(`${n}/${name}`)),
    },
  });
  // Changes of the configuration: nothing unless the installation lets the bot write its file (CONFIG_WRITES).
  const configStore = cfg.configWrites && cfg.projectsConfigPath ? createConfigStore({ path: cfg.projectsConfigPath, env, registry: reg, state: store }) : undefined;
  const activity = deps.activity ?? createActivity();
  authority = createAuthority({
    settings: {
      installation: node,
      get surfaces() {
        return surfaces();
      },
      operatorControls: cfg.operatorControls,
      get contexts() {
        return held();
      },
    },
    registry: () => reg.current,
    state: store,
    journal: rules.journal,
    record: rules.record,
    activity,
    clock,
    tz: deps.tz,
    organisations: organisationsOf(reg, node, () => contexts),
    // The people's endpoint's word about its person's groups (`mcp:group:<g>`), while it decides that person's request.
    people: endpointGroups,
    link: deps.link ?? link,
    remote: { risky: (t) => remote?.riskyTool?.(t) ?? false },
    // Whether the bot itself changed a project's tools: what `undo` may take back.
    ...(deps.toolEdits
      ? { toolEdits: deps.toolEdits }
      : configStore
        ? { toolEdits: { lastToolEdit: (p) => configStore.history().some((l) => l.on === `project:${p.name}`) } }
        : {}),
  });
  const decided = authority;
  /** The switch-over report (D1a), once the authority can say what the table is: log lines only, nothing refused. */
  const report = (from: string, to: string, mode: 'would' | 'changed'): void => {
    try {
      const now = clock();
      const conversations = store.allChats().filter((c) => splitSurface(c.threadTs).surface === NODE_CHAT).map((c) => ({ key: c.threadTs, slug: c.slug }));
      const table = letGo(store.linkNodes(), contexts);
      const member = (org: string, n: string): boolean => contexts.some((c) => c.name === org && isMember(table, n, c));
      const r = switchReport({ facts: decided.facts(now), rules: decided.table(now), projects: reg.current.projects, from, to, held: contexts.map((c) => c.name), member, conversations });
      for (const line of switchLines(r, { from, to, mode, now, tz: deps.tz })) log.info(line);
    } catch (e) {
      log.warn(`own organisation: the switch-over report could not be made: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (settled.changed) report(settled.changed.from, settled.changed.to, 'changed');
  for (const org of settled.would) report('', org, 'would');
  let opens: Opens | undefined;
  // The people's endpoint on this machine alone (agent-mcp-endpoint): what makes its person the machine's own (D18).
  const listens = endpointEnv(env).endpoint?.listen;
  const endpointOnLoopback = listens !== undefined && isLoopback(parseListen(listens).host);
  // Another node's tool, both ways (shared-tools D9, D10): a session's call here is sent to its holder as the ask the
  // seam decided, and a member node's call of this node's tool is acted on once the link's check let it through.
  const calls = createRemoteCalls({
    link,
    authority: decided,
    registry: () => reg.current,
    credentials,
    signedIn: (person, org) => {
      const c = contexts.find((x) => x.name === org);
      return !!c && proofOf(c, person, clock())?.person !== undefined;
    },
    several: (person, org) => {
      const c = contexts.find((x) => x.name === org);
      return c && ownChat(person) ? machineUsers(c, { dir, now: clock }) : [];
    },
    // Whether `aven login <org>` at this machine's command line could help the endpoint's person a holder refused (D10, D18).
    commandLine: (org) => commandLineHelps(endpointOnLoopback, signInsOf(org, { dir }), clock()),
    // A holder that refused for want of an approval is asked again what it opens: the next call waits at the seam.
    reask: (n, org) => void opens?.(n, org),
    journal: installPath('calls.json', env),
    clock,
  });
  link.onAsk('call tool', calls.handler);
  const installations = createInstallations({
    node, link, proofOf, clock, contexts: () => contexts, record: rules.record, registry: () => reg.current,
    version: () => configStore?.read().ok ? store.getConfigLoaded()?.fingerprint : undefined,
    ready: t => {
      try {
        return !toolProblem(nodeToolEntry(t, name => !!env[name], (tool, name) => !!secretValue(tool, name, env)));
      } catch {
        return false;
      }
    },
  });
  link.onAsk('see context', installations.inspect);
  const changes = ((): Plane['changes'] => {
    if (!configStore) return undefined;
    const facts = (): FitsFacts => {
      const own = ownOf(contexts);
      return { node, held: contexts.map((c) => c.name), sandboxes: store.projectSlugs(), ...(own ? { own } : {}) };
    };
    // Where an added project is reached, as this node's own surfaces bind a conversation to a project (D16).
    const reached = (slug: string): string =>
      reachedText(slug, node, { surfaces: deps.surfaces.map((s) => s.name), slackPrefix: env.SLACK_CHANNEL_PREFIX || 'aven-', workspaces: reg.current.workspaces !== undefined });
    const base = { authority: decided, store: configStore, facts, env, clock, reached, projectCalls: (project: string, tool: string) => decided.projectCalls(project, tool) };
    const changeConfig = createChangeConfig(base);
    const change = createChange({ ...base, opens: async (holder, org) => opens?.(holder, org) });
    // A change may plug a tool in: its functions are listed again, as at a reload, before a session wants them.
    const listed = <O>(outcome: O): O => (void tools.refresh(), outcome);
    const made: Change = async (asks, via, by, expect) => listed(await change(asks, via, by, expect));
    // A change asked by a member node is decided here, through the same way in (chat-write-path D17).
    receiveChanges(link, { change: made, installation: installations.edit(made), registry: () => reg.current, env, provider: (org) => contexts.some((c) => c.name === org && hasProvider(c.entry)) });
    return {
      store: configStore,
      changeConfig: (asks, via, expect) => listed(changeConfig(asks, via, expect)),
      change: made,
      // A change of another node's project is that node's to decide: sent as the asker's own ask, one record line here.
      remote: { chat: createRemoteChanges({ link, record: rules.record, via: 'chat' }), cli: createRemoteChanges({ link, record: rules.record, via: 'cli' }) },
    };
  })();
  /**
   * A rule about an organisation lasts one stay in it (session-authority D3): at each read of the contexts, the
   * written rules that name an organisation the node left, or that are older than its present stay there, are taken
   * back with a line each. The table leaves them out with or without that line (`fold`), so a journal that cannot be
   * written costs the trail, never the rule.
   */
  const takeBack = (): void => {
    try {
      const now = clock();
      const fell = rules.journal.takeBack(staysOf({ contexts: held() }), decided.facts(now), now, randomUUID);
      if (fell) log.info(`rules: ${fell} written rule(s) taken back: they name an organisation ${node} left, or are older than its present stay there`);
    } catch (e) {
      log.error(`rules: could not write the take-back of rules that outlived an organisation: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  takeBack();
  // The requests' loop: nothing is created by it (the command leaves `control/`), and a request no part owns is said so.
  const requests = new Map<string, (body: unknown) => unknown>();
  const control = serve((body) => {
    const op = (body as { op?: unknown } | null)?.op;
    const answer = typeof op === 'string' ? requests.get(op) : undefined;
    return answer ? answer(body) : { ok: false, text: UNKNOWN_REQUEST };
  }, env);
  /** What a read of the organisations leaves to say to whoever runs the node. */
  const tell = (): void => {
    for (const line of unjoined(reg.current, contexts.map((c) => c.name))) log.warn(line);
    const self = me();
    for (const c of contexts) {
      const why = self && admittedAsAnother(c, self);
      if (why) log.warn(`organisations: ${why}`);
    }
  };
  tell();
  const reload = (): void => {
    contexts = readContexts({ dir, rules: true });
    tell();
    takeBack();
  };
  /**
   * Once a minute: `orgs.json` as the command line left it, where its word did not reach this bot (it was busy with a
   * longer request). A removal nobody told the bot of must not wait for its next start. A file that does not read is
   * one line, until it changes; the organisations read last stay in force.
   */
  const mark = (cs: readonly Context[]): string => cs.map((c) => [c.name, c.id, c.entry.number, c.entry.sig, c.at, c.admission.sig, !!c.keeps, !!c.alone, !!c.own].join(' ')).sort().join('\n');
  let unread = '';
  const look = (): void => {
    try {
      if (mark(readContexts({ dir, rules: true })) !== mark(contexts)) {
        log.info('organisations: orgs.json changed: read again');
        reload();
        link.orgsChanged();
      }
      unread = '';
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (why !== unread) log.error(`organisations: ${why}`);
      unread = why;
    }
  };
  // Renewal (organisation-membership D4): a look a minute; nothing is renewed while the node holds no organisation.
  let renewing = false;
  const renew = (): void => {
    if (renewing || contexts.length === 0) return;
    const key = signingKey();
    if (!key) return;
    renewing = true;
    void renewSignIns(contexts, { dir, signingKey: key, keys, now: clock, ...(deps.fetch ? { fetch: deps.fetch } : {}), alert })
      .catch((e) => log.warn(`organisations: the renewal of sign-ins failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        renewing = false;
      });
  };
  /**
   * Signing in from a chat (D9, D13): its code comes back through the page of the node's own hub (D5). Where the node
   * is on no hub, or on one not reached over TLS (a hub of a test), a chat has no way back, and says so.
   */
  const page = ((): HubPage | undefined => {
    const hub = cfg.messaging.hub?.url;
    if (!hub) return undefined;
    try {
      return hubPage(hub, node, { now: clock });
    } catch (e) {
      log.warn(`organisations: nobody signs in from a chat here: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  })();
  const people: OrgChat = {
    node,
    contexts: () => contexts,
    ...(page ? { hub: new URL(page.uri).host } : {}),
    keptFor: (person) => (ownChat(person) ? MACHINE : person),
    async signIn(org, forWho, open) {
      const key = signingKey();
      if (!page || !key) return { ok: false, why: `Nobody signs in from a chat here: ${page ? "the node's key file cannot be read" : 'the node is on no hub'}.` };
      return signIn(org, page.redirect, { dir, rules: true, signingKey: key, keys, now: clock, alert, for: forWho, open, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
    },
    signOut: (org, forWho) => signOut(org, forWho, { dir, now: clock }),
    signedIn: (ctx, forWho) => accountsOf(ctx, forWho, { dir, now: clock }),
  };
  const renewal = setInterval(() => {
    look();
    renew();
  }, RENEW_EVERY_MS);
  renewal.unref();
  log.info(`rules: on for ${node}: ${rules.journal.read().length} journal line(s), ${contexts.length} organisation(s)`);
  return {
    node,
    authority: decided,
    journal: rules.journal,
    record: rules.record,
    activity,
    link,
    tools,
    installations,
    remote(r) {
      remote = r;
    },
    ...(changes ? { changes } : {}),
    opens(ask) {
      opens = ask;
    },
    contexts: () => contexts,
    dir,
    me,
    people,
    signInAnswer(answer) {
      // One that nothing waits for is dropped: answered already, ten minutes old, or not this node's at all.
      if (!page?.deliver(answer)) log.info('organisations: an answer of the hub\'s sign-in page waited for no sign-in here: dropped');
    },
    picture(person, via) {
      const path = cfg.projectsConfigPath ?? settingPath(env.PROJECTS_CONFIG_PATH, env) ?? projectsConfigDefault(env);
      return nodePicture({ id: randomUUID(), from: node, person, speaker: person }, via, {
        node, authority: decided, env, dir, clock,
        nodes: () => store.linkNodes(),
        registry: () => reg.current,
        doors: () => doorsPart(reg.current, deps.surfaces.map((s) => s.name), { home: deps.surfaces.find((s) => s.name === 'slack')?.home(), env }),
        pins: () => {
          // The pins as the messaging runtime reads them (beside the registry); a file that does not read names none here.
          try {
            return Object.keys(loadPeers(peersPath(path), node)).sort();
          } catch {
            return [];
          }
        },
        inventory: (now) => {
          // No registry file to compare with (a registry that was never on disk): the document then has no config part.
          let fingerprint: string | undefined;
          try {
            fingerprint = configFingerprint(path);
          } catch {
            fingerprint = undefined;
          }
          return inventoryOf({ reg: reg.current, state: store, path, ...(fingerprint !== undefined ? { fingerprint } : {}), orgs: contexts }, env, now);
        },
      });
    },
    async reload() {
      reload();
    },
    onRequest(op, answer) {
      if (requests.has(op)) throw new Error(`plane: two parts answer the request \`${op}\``);
      requests.set(op, answer);
    },
    stop() {
      control.stop();
      clearInterval(renewal);
    },
  };
}
