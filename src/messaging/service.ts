// Agent messaging inside the bot (OpenSpec `agent-messaging`): the one place that sends, receives and
// delivers task messages — for both transports (D1), on both sides of a task.
//
//   asking side    send_message → an `ask` envelope; answers, questions asked back and ends come back as
//                  `answer` envelopes and are DELIVERED into the asking conversation (D11)
//   answering side an `ask` starts a task in a shadow conversation (D10); `request_input` and the final
//                  answer go back as `answer` envelopes; replies are delivered like answers
//
// Delivery (D11): a message reaches its conversation in the running turn (ClaudeSession.inject) when that
// turn can take it, otherwise as a turn of its own after it. Either way a DeliveryRecord is written before
// the transport is acked, so a restart recovers it (from the session, or by queueing it) — exactly once.
// The completion rule of a shadow conversation is settleShadowTurn: a final answer completes its task only
// when nothing is outstanding (an unanswered request_input, open sub-tasks, a message not taken up yet, a
// background task of the CLI); one nudge turn, then `failed: no answer`.
//
// Everything the agent sees from another agent is framed as data (wrap.ts); data from one domain reaches
// another only through a person (marks.ts, D14). Configuration is read at call time (D2).
import type { ChatDriverName } from '../chat/drivers.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ChatDriver } from '../chat/driver.js';
import type { ShadowDriver } from '../chat/shadow/driver.js';
import { parseShadowKey, shadowKey } from '../chat/shadow/driver.js';
import { STREAM_MAX_MS, type InjectOutcome } from '../claudeSession.js';
import { originUser, turnUsd, type UsageLog } from '../metering.js';
import { projectOwnerTeam, resolveBySlug, type ProjectConfig, type RegistryRef } from '../projects.js';
import { localDate } from '../routineguard.js';
import type { Store } from '../state.js';
import type { ChatSession } from '../tasks.js';
import { normalizeTenant, splitTeam } from '../teamkeys.js';
import { splitSurface, type DriverRef } from '../chat/surfaces.js';
import type { TurnEngine, TurnOpts } from '../turn.js';
import { isSkillId, isTerminal, parseCard, parseMessage, parseStatus, textMessage, textOf, type AgentCard, type AgentSkill, type TaskState } from './a2a.js';
import { messagingLimits, type MessagingConfig } from './config.js';
import { emit, type EventName, type EventSink } from './events.js';
import { domainOf, heldWhy, markArrival, markSent, mayGo } from './marks.js';
import { accepts, acceptsPerson, domainClaimOk, isOtherHub, parseAddress, parseEmail, parseGroup, parseTarget, personSender, PROTOCOL_VERSION, senderPerson, type Address, type Envelope, type EnvelopeHeader, type Method, type Payload, type Person } from './protocol.js';
import type { Activity, ActivityBus } from '../activity.js';
import { acceptCountKey, isOpen, sendCountKey, type DeliveryRecord, type HeldMessage, type InTask, type OutTask, type ReplyTarget } from './records.js';
import type { Delivery, PeerTransport } from './transport.js';
import { exposedSkills, invokeSkill, notOursOf, type ProjectSkill } from './skills.js';
import { wrapAnswer, wrapReply, wrapTask, type OpenTask } from './wrap.js';
import { expireIdleTasks } from './expiry.js';
import { isPinned } from './peers.js';
import type { McpTool } from '../mcpprobe.js';
import { nodeToolsOf, opens, openTo, parseOpenedTool, type OpenedTool, type OwnTool } from '../nodetools.js';
import type { AskHandler, LinkStore, NodeLink } from './nodelink.js';
import { isMember, letGo, type HeldOrg } from './nodes.js';
import { MAX_CONTENT } from './link.js';
import { log } from '../log.js';
import type { Authority } from '../authority.js';
import type { Proven } from '../org/proof.js';
import { projectOrganisation } from '../org/own.js';
import type { Ask } from '../rules.js';

/** The turn engine as the service uses it. */
export type MessagingEngine = Pick<TurnEngine, 'liveTurn' | 'turnOn' | 'noteInjection' | 'liveSession' | 'sessionFor' | 'isAsk' | 'cancelKey' | 'closeSession' | 'retireSession' | 'hasKey'>;

export interface MessagingDeps {
  installation: string;
  /** The node's activity (activity.ts): tasks sent and ended, messages held and released. */
  activity?: ActivityBus;
  store: Store;
  reg: RegistryRef;
  /** The home tenant id (undefined in single-workspace mode): tenants and domains. */
  home: () => string | undefined;
  /** The pinned peers (hub.peers.json), read at use time. */
  peers: () => Record<string, unknown>;
  engine: MessagingEngine;
  local: PeerTransport;
  hub?: PeerTransport;
  shadow: ShadowDriver;
  /** The chat this installation runs as its default surface (`orch slack` / `orch teams` / `orch web`): an asking conversation's driver. */
  platform: ChatDriverName;
  /** The chat driver of a tenant (undefined = home); undefined when the tenant is gone. */
  driverFor: (ref: DriverRef) => ChatDriver | undefined;
  usageLog?: UsageLog;
  /** A project's own Claude Code skills as last scanned (facts `project_skills`); undefined = never scanned. */
  skillsOf?: (slug: string) => readonly ProjectSkill[] | undefined;
  /** The slash commands and skills a session of the project reported in `init` (facts `session_commands`). */
  commandsOf?: (slug: string) => readonly string[] | undefined;
  /** The CLI's own command and skill names at the project's pinned version (clinames.ts). */
  cliNamesOf?: (slug: string) => Iterable<string>;
  /** Local days for the daily caps. */
  tz?: string;
  now?: () => Date;
  sink?: EventSink;
  /**
   * The node's member nodes, with a link (OpenSpec `node-login` D14, `shared-tools` D6): the question this node answers
   * and asks. Absent, as on every installation in no organisation, nothing here changes. The question leaves through
   * `hub`, whose sending side seals it to a member node as the link says.
   */
  nodes?: MemberNodes;
}

/** What the service needs of the link and the plane to answer a member node's question and to put its own (`memberNodes`). */
export interface MemberNodes {
  /** The organisations this node holds, by name and id, each with its member nodes now (this node not among them); `own`: the node's own organisation. */
  orgs(): readonly { name: string; id: string; nodes: readonly string[]; own?: true }[];
  /**
   * A member node's task message, made in one organisation (own-organisation D4): whether this node's rules let the
   * sender open a session in the target project, asked as that node's ask with what its envelope proved (`proving`),
   * with the ask's one record line. Absent: no member node's message is taken.
   */
  opens?(ask: Ask, proven: Proven): boolean;
  /** Where the answer to a member node's question is registered: the link's `onAsk('agents', …)`. */
  onAsk(kind: 'agents', h: AskHandler<'agents'>): void;
  /** What a tool of this node's lists, for the answer: the tool server's kept listing. */
  functions(t: OwnTool): Promise<readonly McpTool[]>;
}

/** A member node's answer to the question, as the asking node reads it: the cards of the projects and the tools it opens to this node. */
export interface NodeAnswer {
  cards: AgentCard[];
  tools: OpenedTool[];
}

/**
 * `MemberNodes` over the running link, the plane's contexts and the tool server: the composition root's one line. The
 * member nodes of an organisation are the link's table now (`isMember`), read at each use.
 */
export function memberNodes(o: {
  link: Pick<NodeLink, 'onAsk'>;
  state: Pick<LinkStore, 'linkNodes'>;
  contexts: () => readonly (HeldOrg & { name: string; own?: true })[];
  node: string;
  functions: (t: OwnTool) => Promise<readonly McpTool[]>;
  /** The node's authority, read late: what decides a member node's task message (D4). */
  authority?: () => Pick<Authority, 'proving'> | undefined;
}): MemberNodes {
  return {
    orgs() {
      const held = o.contexts();
      const table = letGo(o.state.linkNodes(), held);
      return held.map((c) => ({ name: c.name, id: c.id, nodes: Object.keys(table).filter((n) => n !== o.node && isMember(table, n, c)).sort(), ...(c.own ? { own: true as const } : {}) }));
    },
    opens(ask, proven) {
      const a = o.authority?.();
      return !!a && a.proving(proven, ask.from).decide(ask, 'link').ok;
    },
    onAsk: (kind, h) => o.link.onAsk(kind, h),
    functions: o.functions,
  };
}

export const MAX_DEPTH = 3;
export const MAX_INJECTIONS = 5;
export const AGENTS_TIMEOUT_MS = 10_000;
/**
 * How long the catalogue waits for a member node's answer to the question (shared-tools D7; node-login D10, a line of
 * the picture): longer than the holder's own listing of a tool it opens but no project of its plugs, which it lists on
 * that first question (toolserve.ts `LIST_MS`, 10 s, and a token mint before it). `agents` waits `AGENTS_TIMEOUT_MS`.
 */
export const QUESTION_WAIT_MS = 30_000;
/** `<name>@<host>` is kept for addresses on other hubs (federation), not supported yet (hub-open-network). */
const OTHER_HUB = 'addresses on other hubs (`<installation>@<host>`) are not supported — targets are "<installation>/<agent>" or "<agent>" on this hub';
/** How far back the metered turns of a task are looked up: past the task records' 30-day retention. */
export const TASK_COST_WINDOW_MS = 31 * 86_400_000;
/** The longest a call of the MCP endpoint is held for a task's answer (agent-mcp-endpoint D6): common clients give a tool call about a minute. */
export const MAX_WAIT_MS = 50_000;
/** Held calls one person may have at a time; the next returns at once. */
export const MAX_WAITS_PER_PERSON = 4;
export const NUDGE_TEXT = 'Nothing is outstanding any more on the task from another agent: give your final answer to the task now.';

export type ToolReply = { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

export function createMessaging(d: MessagingDeps) {
  const now = (): Date => d.now?.() ?? new Date();
  const iso = (): string => now().toISOString();
  const ev = (name: EventName, fields: Record<string, unknown>): void => emit(name, fields, { sink: d.sink });
  const tz = d.tz ?? 'UTC';
  const self = (slug: string): string => `${d.installation}/${slug}`;
  // The node's activity (topology-map D5): names and states only. A target on this node is its project's slug.
  const local = (target: string): string => (target.startsWith(`${d.installation}/`) ? target.slice(d.installation.length + 1) : target);
  const act = (a: Activity): void => d.activity?.publish(a);
  const newId = (): string => randomBytes(12).toString('hex');
  /** A task or message id derived from the call that made it (D9 step 4): a call served again finds its record. */
  const deriveId = (...parts: string[]): string => createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 24);

  // ── projects, tenants, domains ──────────────────────────────────────────────────────────────
  const project = (slug: string): ProjectConfig | undefined => resolveBySlug(d.reg.current, slug);
  const tenantOfProject = (slug: string): string | undefined => normalizeTenant(projectOwnerTeam(d.reg.current, slug, d.home()), d.home());
  const domainOfProject = (slug: string): string => domainOf(d.installation, tenantOfProject(slug));
  const domainOfKey = (key: string): string => domainOf(d.installation, normalizeTenant(splitTeam(key).tenantId, d.home()));
  const messaging = (p: ProjectConfig | undefined): MessagingConfig | undefined => p?.messaging;
  /** Whether the agent `slug` here accepts `sender` (of `senderDomain`) — its configuration, read now (D2). */
  const accepted = (slug: string, sender: Address, senderDomain: string): boolean => {
    // An entry `<node>/<agent>` counts for a node whose key was pinned by hand, as it always did (the hub delivered
    // from nobody else). A member node of an organisation is delivered from on its proof, under a name nobody here
    // chose: an entry for a name nobody pinned would wait for whoever proves itself under it first (node-login, "A
    // rule names another node only once it proved itself"; authority.ts filters the entry's derived rule alike).
    if (sender.installation !== d.installation && !isPinned(d.peers(), sender.installation)) return false;
    const m = messaging(project(slug));
    return !!m && accepts(m.accept, sender, { ownInstallation: d.installation, ownDomain: domainOfProject(slug), senderDomain });
  };
  /** A message made in an organisation goes through the hub, which seals it to the member node (own-organisation D4); any other to a pinned peer. */
  const transportFor = (installation: string, inOrg: boolean): PeerTransport | undefined =>
    installation === d.installation ? d.local : d.hub && (inOrg || isPinned(d.peers(), installation)) ? d.hub : undefined;

  // ── organisations (own-organisation D4) ─────────────────────────────────────────────────────
  // A task to a member node is made in the organisation of the sending project, its run-time one (`projectOrganisation`:
  // its field, else the node's own organisation; none for a host project), and every message of it stays there: sealed
  // in it, checked by the receiver's rules, its answers taken only from that node in it. Its record keeps the
  // organisation's name (`org`); the wire carries the id.
  const held = (): readonly { name: string; id: string; nodes: readonly string[]; own?: true }[] => d.nodes?.orgs() ?? [];
  const orgOfProject = (slug: string): string => {
    const p = project(slug);
    return p ? projectOrganisation(p, held().find((o) => o.own)?.name) : '';
  };
  const orgIdOf = (name: string): string | undefined => held().find((o) => o.name === name)?.id;
  /** The organisation an envelope was made in, by its name here; '' for one this node does not hold; undefined for none. */
  const orgNamed = (id: string | undefined): string | undefined => (id === undefined ? undefined : (held().find((o) => o.id === id)?.name ?? ''));

  // ── envelopes ───────────────────────────────────────────────────────────────────────────────
  /** Send an envelope; `org` (a name): made in that organisation, which it is not sent outside of. */
  function post(h: Omit<EnvelopeHeader, 'v' | 'id'> & { id?: string }, payload: Payload, org?: string): void {
    const env: Envelope = { v: PROTOCOL_VERSION, id: h.id ?? newId(), from: h.from, to: h.to, method: h.method, task: h.task };
    const id = org === undefined ? undefined : orgIdOf(org);
    if (org !== undefined && id === undefined) {
      ev('hub.rejected', { from: env.from, to: env.to, method: env.method, reason: `this node no longer holds ${org}, the organisation the task was made in` });
      return;
    }
    const t = transportFor(parseAddress(h.to)!.installation, id !== undefined);
    if (!t) {
      ev('hub.rejected', { from: env.from, to: env.to, method: env.method, reason: 'unknown installation' });
      return;
    }
    // Outcomes of the hub come back through applyHubReports; the local transport routes at once.
    void t.send(env, id !== undefined ? { ...payload, org: id } : payload).catch((e) => ev('hub.rejected', { from: env.from, to: env.to, method: env.method, reason: e instanceof Error ? e.message : String(e) }));
  }
  /**
   * The receiving node's rules on a member node's task message (D4): an `open` of the target project by the sending
   * node, in the organisation it was made in, for whoever its proof names, from the asking agent's session there (the
   * task's id stands for it, as rulescommands.ts `senderAsk` has it). Without the link's proof of that organisation, no.
   */
  const memberOpens = (slug: string, env: Envelope, org: string, proven: Proven | undefined): boolean => {
    const sender = parseAddress(env.from);
    if (!sender || !proven || proven.org !== org || !d.nodes?.opens) return false;
    return d.nodes.opens({
      id: env.id, from: sender.installation, org, ...(proven.signIn ? { person: proven.signIn.person } : {}),
      session: { id: env.task, project: sender.agent, node: sender.installation }, act: 'open', on: { kind: 'project', name: slug },
    }, proven);
  };
  /** A status of a task to its asker (the answering side), under the marks of its shadow conversation. */
  function sendStatus(task: InTask, state: TaskState, o: { text?: string; reason?: string; cost?: number } = {}): boolean {
    // A person's task (agent-mcp-endpoint D1): there is no asking agent to tell. What would be sent is
    // kept on the record, where the person's get_task reads it, and whoever waits on the task is woken.
    if (senderPerson(task.from)) {
      if (o.text !== undefined) d.store.patchInTask(task.origin, task.id, { last: { at: iso(), role: 'agent', state, text: o.text }, ...(o.cost !== undefined ? { cost: o.cost } : {}) });
      wake(task.id);
      return true;
    }
    const content = o.text !== undefined;
    const marks = d.store.getMarks(task.key);
    if (content) {
      const v = mayGo(marks, { own: domainOfProject(task.slug), to: task.fromDomain });
      if (!v.go) {
        ev('ask.marks.refused', { task: task.id, marks: v.blocking.join(','), target: task.from });
        return false;
      }
    }
    const message = { state, timestamp: iso(), ...(content ? { message: textMessage('agent', o.text!, newId(), task.id) } : o.reason ? { message: textMessage('agent', o.reason, newId(), task.id) } : {}) };
    post(
      { from: self(task.slug), to: task.from, method: 'answer', task: task.id },
      { message, domain: domainOfProject(task.slug), toDomain: task.fromDomain, marks: content ? marks : {}, depth: task.depth, ...(o.cost !== undefined ? { cost: o.cost } : {}) },
      task.org,
    );
    if (content) d.store.setMarks(task.key, markSent(marks, task.fromDomain));
    return true;
  }

  // ── where answers go (D9 step 3) ────────────────────────────────────────────────────────────
  function replyTargetOf(key: string, slug: string): ReplyTarget | { refused: string } {
    if (parseShadowKey(key)) return { key, driver: 'shadow' };
    if (d.engine.isAsk(key)) return { refused: 'this conversation is a one-off answer (an /aven question or the nightly tidy): answers would have nowhere to go — ask from a thread' };
    const chat = d.store.getChat(key);
    const inf = chat?.inflight;
    if (inf) return { key, driver: d.platform, channel: inf.channel, ...(inf.msgThreadTs ? { thread: inf.msgThreadTs } : {}) };
    const base = splitTeam(key).base;
    const dm = /^dm:([^:]+):/.exec(base);
    if (dm) return { key, driver: d.platform, channel: dm[1]! };
    void slug;
    return { refused: 'this conversation has no thread to answer into — ask from a thread' };
  }

  // ── the deliverer (D11) ─────────────────────────────────────────────────────────────────────
  const openOf = (key: string, except?: string): OpenTask[] =>
    d.store
      .messagingTasks()
      .out.filter((t) => t.key === key && t.id !== except && isOpen(t))
      .map((t) => ({ taskId: t.id, target: t.target, state: t.state }));
  const isShadow = (key: string): boolean => parseShadowKey(key) !== undefined;

  /** Record a message for a conversation; the caller acks its transport after this. Then run it. */
  function deliver(rec: Omit<DeliveryRecord, 'uuid' | 'at' | 'teamId'>, o: { ownTurn?: boolean } = {}): DeliveryRecord {
    const stored = d.store.putDelivery({ ...rec, uuid: randomUUID(), at: iso() });
    setImmediate(() => void run(stored, o.ownTurn === true).catch((e) => ev('ask.deliver.no_conversation', { task: stored.task.id, key: stored.key, slug: stored.slug, driver: e instanceof Error ? e.message : String(e) })));
    return stored;
  }

  function driverOf(reply: ReplyTarget): ChatDriver | undefined {
    if (reply.driver === 'shadow') return d.shadow;
    try {
      return d.driverFor(splitSurface(reply.key));
    } catch {
      return undefined;
    }
  }

  async function run(rec: DeliveryRecord, ownTurn: boolean): Promise<void> {
    const p = project(rec.slug);
    const driver = driverOf(rec.reply);
    if (!p || !driver || (rec.reply.driver !== 'shadow' && !rec.reply.channel)) return nowhere(rec, driver ? 'slug' : 'driver');
    const why = ownTurn ? 'its own turn' : injectRefusal(rec.key);
    if (why === undefined) {
      const session = d.engine.liveSession(rec.key)!;
      d.store.patchDelivery(rec.uuid, { injected: true, at: iso() });
      d.engine.noteInjection(rec.key);
      const outcome = await session.inject(rec.text, { uuid: rec.uuid, label: rec.label, onSlow: () => ev('ask.inject.slow', { key: rec.key, task: rec.task.id, cli: session.injectRefusal() ?? 'checked', waited_ms: Date.now() - Date.parse(rec.at) }) });
      return settleInjected(rec, outcome, session);
    }
    if (why === 'spawned without the message ledger' || /not a probed version/.test(why)) ev('ask.inject.disabled', { key: rec.key, task: rec.task.id, reason: why });
    else if (d.engine.turnOn(rec.key)) ev('ask.inject.skipped', { key: rec.key, task: rec.task.id, reason: why });
    queueTurn(rec, p, driver);
  }

  /** Why a message cannot go into the running turn on `key` now (D11 step 2), or undefined when it can. */
  function injectRefusal(key: string): string | undefined {
    const turn = d.engine.turnOn(key);
    if (!turn) return 'no turn running';
    if (turn.automatic) return 'automatic turn';
    if (Date.now() - turn.startedAt > STREAM_MAX_MS) return 'soft deadline';
    if (turn.injected >= MAX_INJECTIONS) return 'cap';
    const session = d.engine.liveSession(key);
    if (!session) return 'no session';
    const r = session.injectRefusal();
    if (r) return r;
    return session.pendingTurnTakenUp() ? undefined : 'turn not started';
  }

  function queueTurn(rec: DeliveryRecord, p: ProjectConfig, driver: ChatDriver): void {
    // The asking turn's speaker, for an answer delivered into a person's conversation (D5); a shadow conversation's
    // turn answers another agent and has none.
    const asker = !isShadow(rec.key) && rec.task.dir === 'out' ? d.store.getOutTask(rec.task.id)?.speaker : undefined;
    const opts: TurnOpts = { ...(isShadow(rec.key) ? shadowOpts(rec.key) : {}), ...(asker ? { asker } : {}), onAccepted: () => d.store.deleteDelivery(rec.uuid) };
    const channel = rec.reply.driver === 'shadow' ? rec.key : rec.reply.channel!;
    void d.engine.liveTurn(driver, channel, undefined, rec.reply.thread, rec.key, p, rec.text, undefined, opts).catch((e) =>
      ev('ask.deliver.no_conversation', { task: rec.task.id, key: rec.key, slug: rec.slug, driver: e instanceof Error ? e.message : String(e) }),
    );
  }

  async function settleInjected(rec: DeliveryRecord, outcome: InjectOutcome, session: ChatSession): Promise<void> {
    void session;
    const p = project(rec.slug);
    const driver = driverOf(rec.reply);
    switch (outcome.kind) {
      case 'folded':
        d.store.deleteDelivery(rec.uuid);
        return;
      case 'answered': {
        d.store.deleteDelivery(rec.uuid);
        const r = outcome.result;
        meter(rec, r.status === 'ok' && !r.isError ? 'ok' : 'error', r.usage);
        if (isShadow(rec.key)) return settleShadowTurn(rec.key, r.status === 'ok' && !r.isError ? { ok: true, text: r.resultText } : { ok: false, reason: r.resultText || r.status });
        if (driver && rec.reply.channel) {
          const marked = Object.keys(d.store.getMarks(rec.key)).length ? ({ marked: true } as const) : {};
          await driver.post({ conv: rec.reply.channel, ...(rec.reply.thread ? { thread: rec.reply.thread } : {}), ...marked }, { kind: 'answer', markdown: r.resultText || '(no output)' }).catch(() => {});
        }
        return;
      }
      case 'lost':
        ev('ask.inject.lost', { key: rec.key, task: rec.task.id, cli: outcome.takenUp ? 'taken up, then the process ended' : 'not taken up' });
        break;
      case 'stuck':
        ev('ask.inject.stuck', { key: rec.key, task: rec.task.id, waited_ms: Date.now() - Date.parse(rec.at) });
        await d.engine.retireSession(rec.key, rec.slug).catch(() => {});
        break;
      case 'refused':
        break;
    }
    // Delivered again as a turn of its own.
    d.store.patchDelivery(rec.uuid, { injected: false });
    if (p && driver) queueTurn({ ...rec, injected: false }, p, driver);
  }

  // Nothing to deliver into (the project was removed by a reload, the workspace is gone): the task ends
  // `failed: nowhere to deliver` — even when the message being delivered had just completed it (D11).
  function nowhere(rec: DeliveryRecord, why: string): void {
    d.store.deleteDelivery(rec.uuid);
    ev('ask.deliver.no_conversation', { task: rec.task.id, key: rec.key, slug: rec.slug, driver: why });
    if (rec.task.dir === 'out') {
      const t = d.store.getOutTask(rec.task.id);
      if (t) {
        d.store.patchOutTask(rec.task.id, { state: 'failed', reason: 'nowhere to deliver', updatedAt: iso() });
        act({ kind: 'task', from: t.slug, to: local(t.target), state: 'failed' });
      }
    } else if (rec.task.origin) {
      const t = d.store.getInTask(rec.task.origin, rec.task.id);
      if (t && isOpen(t)) {
        endIn(t.origin, t.id, 'failed', 'nowhere to deliver');
        sendStatus(t, 'failed', { reason: 'nowhere to deliver' });
      }
    }
  }

  function meter(rec: DeliveryRecord, status: 'ok' | 'error', usage: unknown): void {
    const t = rec.task.dir === 'out' ? d.store.getOutTask(rec.task.id) : d.store.getInTask(rec.task.origin ?? '', rec.task.id);
    d.usageLog?.record({
      at: iso(),
      key: rec.key,
      slug: rec.slug,
      kind: 'turn',
      status,
      elapsedMs: Date.now() - Date.parse(rec.at),
      usage: usage as never,
      ...(t ? { originSlug: rec.task.dir === 'out' ? (t as OutTask).target : (t as InTask).from, taskId: t.id, ...(rec.task.dir === 'in' ? originUser((t as InTask).from) : {}) } : {}),
    } as never);
  }

  /**
   * After a restart: every message that was on its way (D11 "After a bot restart"), each after the
   * recovery of its conversation's in-flight turn (`recovering`, from the engine) — the session is
   * reattached then, and its snapshot tells what became of a message written into it.
   */
  async function recoverDeliveries(recovering?: Map<string, Promise<void>>): Promise<void> {
    for (const rec of d.store.listDeliveries()) {
      await recovering?.get(rec.key)?.catch(() => {});
      const p = project(rec.slug);
      const driver = driverOf(rec.reply);
      if (!p || !driver) {
        nowhere(rec, 'gone after a restart');
        continue;
      }
      if (!rec.injected) {
        queueTurn(rec, p, driver);
        continue;
      }
      let session: ChatSession;
      try {
        session = d.engine.liveSession(rec.key) ?? (await d.engine.sessionFor(rec.key, p)); // reattaches when the process still runs
      } catch {
        d.store.patchDelivery(rec.uuid, { injected: false });
        queueTurn({ ...rec, injected: false }, p, driver);
        continue;
      }
      const outcome = await session.recoverInjected({ uuid: rec.uuid, writtenAt: Date.parse(rec.at), label: rec.label });
      await settleInjected(rec, outcome, session);
    }
  }

  // ── task ends ───────────────────────────────────────────────────────────────────────────────
  function endOut(id: string, state: 'failed' | 'canceled' | 'rejected' | 'completed', reason?: string): OutTask | undefined {
    const t = d.store.getOutTask(id);
    if (!t || !isOpen(t)) return undefined;
    act({ kind: 'task', from: t.slug, to: local(t.target), state });
    return d.store.patchOutTask(id, { state, ...(reason ? { reason } : {}), updatedAt: iso() });
  }
  function endIn(origin: string, id: string, state: 'failed' | 'canceled' | 'completed' | 'rejected', reason?: string): InTask | undefined {
    const t = d.store.getInTask(origin, id);
    if (!t || !isOpen(t)) return undefined;
    const next = d.store.patchInTask(origin, id, { state, ...(reason ? { reason } : {}), updatedAt: iso() });
    if (state !== 'completed') cascade(t, 'parent ended');
    void d.engine.closeSession(t.key).catch(() => {});
    wake(id);
    return next;
  }
  /** A task that ends without completing cancels the open tasks its conversation started (D10, D15). */
  function cascade(parent: InTask, reason: string): void {
    for (const sub of d.store.messagingTasks().out) {
      if (!isOpen(sub) || sub.parent?.origin !== parent.origin || sub.parent.id !== parent.id) continue;
      d.store.patchOutTask(sub.id, { state: 'canceled', reason, updatedAt: iso() });
      post({ from: self(sub.slug), to: sub.target, method: 'cancel', task: sub.id }, { domain: domainOfKey(sub.key), marks: {}, depth: sub.depth }, sub.org);
      ev('ask.canceled', { task: sub.id, from: self(sub.slug), to: sub.target });
    }
  }
  /** Tell the asking conversation that its task ended other than completed, as a delivered message. */
  function tellAsker(t: OutTask, state: TaskState, reason: string): void {
    // Every end the asker is told of (the hub's reports, a removed peer, local expiry) is the node's activity too.
    if (isTerminal(state)) act({ kind: 'task', from: t.slug, to: local(t.target), state: state as 'completed' | 'failed' | 'canceled' | 'rejected' });
    deliver({ key: t.key, slug: t.slug, reply: t.reply, label: `↩ task ${t.id} to ${t.target}: ${state}`, task: { dir: 'out', id: t.id }, text: wrapAnswer({ from: t.target, taskId: t.id, state, reason, question: t.question, open: openOf(t.key, t.id) }) });
  }

  // ════════════════════════════════════════════════════════════════════════════════════════════
  // The tools (D9) — the caller is the session: its project and conversation come from the channel.
  // ════════════════════════════════════════════════════════════════════════════════════════════
  interface Caller {
    slug: string;
    conversationKey: string;
  }

  function sendMessage(c: Caller, args: { target?: unknown; text?: unknown; taskId?: unknown; skill?: unknown }, requestId: string): ToolReply {
    const p = project(c.slug);
    if (!messaging(p)?.send) return { ok: false, error: 'this agent may not send tasks (its messaging configuration has no `send`)' };
    const text = typeof args.text === 'string' ? args.text.trim() : '';
    if (!text) return { ok: false, error: '`text` is required' };
    if (text.length > 64 * 1024) return { ok: false, error: '`text` is longer than 64 KiB' };
    if (isOtherHub(args.target)) return { ok: false, error: OTHER_HUB };
    const target = parseTarget(args.target, d.installation);
    // A known peer: pinned, or a member node in the organisation of the sending project (D4).
    const pinned = Object.keys(d.peers()).sort();
    const members = membersFor(c.slug);
    const peers = [...new Set([...pinned, ...members])].sort();
    if (!target) return { ok: false, error: `\`target\` must be "<installation>/<agent>", or "<agent>" for this installation (${d.installation}); known installations: ${[d.installation, ...peers].join(', ')}` };
    if (target.installation !== d.installation && !peers.includes(target.installation)) {
      return { ok: false, error: `unknown installation "${target.installation}"; known: ${[d.installation, ...peers].join(', ')} — targets are "<installation>/<agent>" or "<agent>"` };
    }
    // One decider per message: to a member node in the sending project's organisation that is not pinned, that
    // organisation and the receiver's rules; to a pinned peer — a member there or not — no organisation and its accept
    // list, exactly as before (D4). Pinned first keeps every existing link as it was, and an asker on this release
    // talking to a pinned peer still on the previous one gets its answers back (they come with no organisation).
    const org = target.installation !== d.installation && members.includes(target.installation) && !pinned.includes(target.installation) ? orgOfProject(c.slug) : undefined;
    if (typeof args.taskId === 'string' && args.taskId) return reply(c, p!, target, text, args.taskId, requestId);
    // The skill a new task asks for (agent-skills): an id from the target's card. Only a task's first message carries one.
    if (args.skill !== undefined && args.skill !== '' && !isSkillId(args.skill)) return { ok: false, error: '`skill` must be a skill id from the target\'s card (lowercase letters, digits, hyphens)' };
    const skill = typeof args.skill === 'string' && args.skill ? args.skill : undefined;
    const id = deriveId(d.installation, c.conversationKey, requestId);
    const known = d.store.getOutTask(id);
    if (known) return { ok: true, data: { taskId: id, state: known.state } }; // the same call, served again
    // Depth (D15): 0 from a person's or a routine's conversation, the parent's + 1 from a shadow one.
    const sh = parseShadowKey(c.conversationKey);
    const parent = sh ? d.store.getInTask(sh.origin, sh.taskId) : undefined;
    const depth = parent ? parent.depth + 1 : 0;
    if (depth > MAX_DEPTH) return { ok: false, error: `too deep: a task may start sub-tasks at most ${MAX_DEPTH} levels down` };
    const limits = messagingLimits(messaging(p)!);
    const today = localDate(tz, now());
    if (d.store.askCount(sendCountKey(c.slug, today)) >= limits.sendPerDay) return { ok: false, error: `this agent reached its limit of ${limits.sendPerDay} tasks today` };
    const replyTo = replyTargetOf(c.conversationKey, c.slug);
    if ('refused' in replyTo) return { ok: false, error: replyTo.refused };
    const own = domainOfKey(c.conversationKey);
    let toDomain: string | undefined;
    if (target.installation === d.installation) {
      const tp = project(target.agent);
      // A local agent that does not exist or does not accept the caller: the same error (D9).
      if (!tp || !accepted(target.agent, { installation: d.installation, agent: c.slug }, own)) {
        const ok = localCards({ installation: d.installation, agent: c.slug }, own).map((x) => x.name);
        return { ok: false, error: `no agent "${target.agent}" here accepts tasks from ${c.slug}; agents that do: ${ok.length ? ok.join(', ') : 'none'}` };
      }
      // A local target: refused at once, nothing recorded; onAsk checks again (one authority for both transports).
      if (skill && !offered(tp).some((s) => s.id === skill)) return { ok: false, error: unknownSkill(self(target.agent), skill, offered(tp)) };
      toDomain = domainOfProject(target.agent);
    } else {
      toDomain = d.store.peerDomain(`${target.installation}/${target.agent}`);
    }
    // Who spoke the asking turn (a one-off `/aven <question>` asks nobody: replyTargetOf refused it above).
    const speaker = d.engine.turnOn(c.conversationKey)?.speaker;
    const task: OutTask = {
      id,
      slug: c.slug,
      key: c.conversationKey,
      ...(speaker ? { speaker } : {}),
      reply: replyTo,
      target: `${target.installation}/${target.agent}`,
      ...(toDomain ? { targetDomain: toDomain } : {}),
      ...(org ? { org } : {}),
      question: text,
      ...(skill ? { skill } : {}),
      state: 'submitted',
      depth,
      rounds: 0,
      ...(parent ? { parent: { origin: parent.origin, id: parent.id } } : {}),
      replies: [],
      seen: [],
      createdAt: iso(),
      updatedAt: iso(),
    };
    const marks = d.store.getMarks(c.conversationKey);
    const v = mayGo(marks, { own, to: toDomain });
    if (!v.go) {
      if (sh) {
        ev('ask.marks.refused', { task: id, marks: v.blocking.join(','), target: task.target });
        return { ok: false, error: `refused: ${heldWhy(v.blocking, toDomain)} — a task started by another agent cannot pass that on` };
      }
      d.store.putOutTask(task);
      d.store.bumpAskCount(sendCountKey(c.slug, today), localDate(tz, new Date(now().getTime() - 86_400_000)));
      const why = heldWhy(v.blocking, toDomain);
      const held = d.store.putHeld({ id, task: id, kind: 'task', slug: c.slug, key: c.conversationKey, target: task.target, text, why, createdAt: iso() });
      act({ kind: 'held', project: c.slug });
      ev('ask.marks.held', { task: id, marks: v.blocking.join(','), target: task.target });
      void postHeld(held, task.reply);
      return { ok: true, data: { taskId: id, state: 'submitted', held: true, why: `held for a person's Send: ${why}` } };
    }
    d.store.putOutTask(task);
    d.store.bumpAskCount(sendCountKey(c.slug, today), localDate(tz, new Date(now().getTime() - 86_400_000)));
    act({ kind: 'task', from: c.slug, to: local(task.target), state: 'submitted' });
    sendAsk(task, text, id, true);
    return { ok: true, data: { taskId: id, state: 'submitted' } };
  }

  /** Send a task's question or a reply (the marks allowed it, or a person released it). Only the first message names the skill. */
  function sendAsk(task: OutTask, text: string, messageId: string, first: boolean): void {
    const marks = d.store.getMarks(task.key);
    const own = domainOfKey(task.key);
    post(
      { from: self(task.slug), to: task.target, method: 'ask', task: task.id },
      { message: textMessage('user', text, messageId, task.id), domain: own, ...(task.targetDomain ? { toDomain: task.targetDomain } : {}), marks, depth: task.depth, ...(first && task.skill ? { skill: task.skill } : {}) },
      task.org,
    );
    if (task.targetDomain) d.store.setMarks(task.key, markSent(marks, task.targetDomain));
  }

  function reply(c: Caller, p: ProjectConfig, target: Address, text: string, taskId: string, requestId: string): ToolReply {
    void p;
    const t = d.store.getOutTask(taskId);
    // Only tasks the calling conversation started (D9): no other conversation reads or speaks on them.
    if (!t || t.key !== c.conversationKey || t.target !== `${target.installation}/${target.agent}`) return { ok: false, error: `no task ${taskId} to ${target.installation}/${target.agent} from this conversation` };
    const mid = deriveId(d.installation, c.conversationKey, requestId, 'reply');
    if (t.replies.includes(mid)) return { ok: true, data: { taskId, state: t.state } };
    if (t.state !== 'input-required') return { ok: false, error: `task ${taskId} is ${t.state}: a reply answers a question asked back (input-required)` };
    const marks = d.store.getMarks(c.conversationKey);
    const v = mayGo(marks, { own: domainOfKey(c.conversationKey), to: t.targetDomain });
    if (!v.go) {
      if (isShadow(c.conversationKey)) {
        ev('ask.marks.refused', { task: taskId, marks: v.blocking.join(','), target: t.target });
        return { ok: false, error: `refused: ${heldWhy(v.blocking, t.targetDomain)}` };
      }
      const why = heldWhy(v.blocking, t.targetDomain);
      const held = d.store.putHeld({ id: mid, task: taskId, kind: 'reply', slug: c.slug, key: c.conversationKey, target: t.target, text, why, createdAt: iso() });
      act({ kind: 'held', project: c.slug });
      d.store.patchOutTask(taskId, { replies: [...t.replies, mid] });
      ev('ask.marks.held', { task: taskId, marks: v.blocking.join(','), target: t.target });
      void postHeld(held, t.reply);
      return { ok: true, data: { taskId, state: t.state, held: true, why: `held for a person's Send: ${why}` } };
    }
    d.store.patchOutTask(taskId, { replies: [...t.replies, mid], state: 'working', updatedAt: iso(), last: { at: iso(), role: 'user', state: 'working', text } });
    sendAsk(d.store.getOutTask(taskId)!, text, mid, false);
    return { ok: true, data: { taskId, state: 'working' } };
  }

  function getTask(c: Caller, taskId: unknown): ToolReply {
    const t = typeof taskId === 'string' ? d.store.getOutTask(taskId) : undefined;
    if (!t || t.key !== c.conversationKey) return { ok: false, error: `no task ${String(taskId)} from this conversation` };
    return {
      ok: true,
      data: { taskId: t.id, target: t.target, state: t.state, ...(t.reason ? { reason: t.reason } : {}), createdAt: t.createdAt, updatedAt: t.updatedAt, ...(t.last ? { last: t.last } : {}) },
    };
  }

  function cancelTask(c: Caller, taskId: unknown, by = 'by the asker'): ToolReply {
    const t = typeof taskId === 'string' ? d.store.getOutTask(taskId) : undefined;
    if (!t || (c.conversationKey !== '*' && t.key !== c.conversationKey)) return { ok: false, error: `no task ${String(taskId)} from this conversation` };
    if (!isOpen(t)) return { ok: true, data: { taskId: t.id, state: t.state } };
    d.store.patchOutTask(t.id, { state: 'canceled', reason: by, updatedAt: iso() });
    if (d.store.deleteHeld(t.id)) act({ kind: 'held', project: t.slug, released: true });
    post({ from: self(t.slug), to: t.target, method: 'cancel', task: t.id }, { domain: domainOfKey(t.key), marks: {}, depth: t.depth }, t.org);
    ev('ask.canceled', { task: t.id, from: self(t.slug), to: t.target });
    return { ok: true, data: { taskId: t.id, state: 'canceled' } };
  }

  /** `/aven asks cancel` (D17): an operator ends any open task here, either direction. */
  function cancelByOperator(taskId: string, by: string): string {
    const out = d.store.getOutTask(taskId);
    if (out) {
      const r = cancelTask({ slug: out.slug, conversationKey: '*' }, taskId, `by an operator (${by})`);
      return r.ok ? `Task \`${taskId}\` to ${out.target}: ${String(r.data.state)}.` : r.error;
    }
    const inc = d.store.messagingTasks().in.find((t) => t.id === taskId);
    if (!inc) return `No task \`${taskId}\` here.`;
    if (!isOpen(inc)) return `Task \`${taskId}\` from ${inc.from} already ended (${inc.state}).`;
    d.engine.cancelKey(inc.key);
    endIn(inc.origin, inc.id, 'canceled', `by an operator`);
    sendStatus(inc, 'canceled', { reason: 'by an operator' });
    return `Task \`${taskId}\` from ${inc.from}: canceled.`;
  }

  function requestInput(c: Caller, question: unknown, options?: unknown): ToolReply {
    const sh = parseShadowKey(c.conversationKey);
    const t = sh ? d.store.getInTask(sh.origin, sh.taskId) : undefined;
    if (!t) return { ok: false, error: 'request_input asks back on a task from another agent; this conversation is not answering one' };
    if (!isOpen(t)) return { ok: false, error: `the task ended (${t.state})` };
    const q = typeof question === 'string' ? question.trim() : '';
    if (!q) return { ok: false, error: '`question` is required' };
    const opts = Array.isArray(options) ? options.filter((x): x is string => typeof x === 'string').slice(0, 10) : [];
    const text = opts.length ? `${q}\nOptions: ${opts.join(' · ')}` : q;
    const max = messagingLimits(messaging(project(t.slug)) ?? {}).maxRounds;
    if (t.rounds + 1 > max) {
      ev('ask.rounds.exceeded', { task: t.id, from: t.from, to: self(t.slug), rounds: t.rounds + 1 });
      endIn(t.origin, t.id, 'failed', 'too many rounds');
      sendStatus(t, 'failed', { reason: 'too many rounds' });
      return { ok: false, error: `the task allows at most ${max} questions asked back; it ended failed: too many rounds` };
    }
    d.store.patchInTask(t.origin, t.id, { state: 'input-required', rounds: t.rounds + 1, awaitingInput: true, updatedAt: iso(), last: { at: iso(), role: 'agent', state: 'input-required', text } });
    if (!sendStatus(d.store.getInTask(t.origin, t.id)!, 'input-required', { text })) {
      endIn(t.origin, t.id, 'failed', 'refused by marks');
      sendStatus(t, 'failed', { reason: 'refused by marks' });
      return { ok: false, error: 'refused by marks: this conversation holds data the asker may not see' };
    }
    return { ok: true, data: { state: 'input-required' } };
  }

  // ── discovery (D9 `agents`, D7 cards) ───────────────────────────────────────────────────────
  // The skills a project's card offers (agent-skills): its `messaging.skills` over its scanned skills. The
  // same set for every sender it accepts, and the one onAsk checks. Listed-but-missing and defined-twice
  // names are logged once per process each, not on every `agents` call.
  const skillWarned = new Set<string>();
  function offered(p: ProjectConfig): AgentSkill[] {
    const found = d.skillsOf?.(p.slug);
    const x = exposedSkills(p.messaging?.skills, found, notOursOf(d.cliNamesOf?.(p.slug) ?? [], d.commandsOf?.(p.slug), found));
    const missing = x.missing.filter((n) => !skillWarned.has(`missing:${p.slug}:${n}`));
    if (missing.length) {
      for (const n of missing) skillWarned.add(`missing:${p.slug}:${n}`);
      ev('skills.missing', { slug: p.slug, skills: missing.join(',') });
    }
    for (const w of x.withheld) {
      if (skillWarned.has(`withheld:${p.slug}:${w.name}`)) continue;
      skillWarned.add(`withheld:${p.slug}:${w.name}`);
      ev('skills.withheld', { slug: p.slug, skill: w.name, reason: w.reason });
    }
    return x.skills;
  }
  function localCards(sender: Address, senderDomain: string): AgentCard[] {
    const today = localDate(tz, now());
    return d.reg.current.projects
      .filter((p) => p.messaging && accepted(p.slug, sender, senderDomain) && !(sender.installation === d.installation && sender.agent === p.slug))
      .map((p) => ({
        name: self(p.slug),
        description: p.messaging!.description ?? '',
        accepting: d.store.askCount(acceptCountKey(p.slug, `${sender.installation}/${sender.agent}`, today)) < messagingLimits(p.messaging!).acceptPerDay,
        domain: domainOfProject(p.slug),
        skills: offered(p),
      }));
  }
  const unknownSkill = (target: string, skill: string, offers: AgentSkill[]): string =>
    `unknown skill "${skill}" — ${target} offers ${offers.length ? offers.map((s) => s.id).join(', ') : 'no skills'}`;
  const pendingCards = new Map<string, (cards: AgentCard[]) => void>();
  async function agents(c: Caller, installation: unknown): Promise<ToolReply> {
    if (!messaging(project(c.slug))?.send) return { ok: false, error: 'this agent may not send tasks' };
    if (isOtherHub(installation)) return { ok: false, error: OTHER_HUB };
    if (typeof installation === 'string' && installation) {
      const one = await installationCards(c, installation);
      return 'error' in one ? { ok: false, error: one.error } : { ok: true, data: one };
    }
    // Without an argument: every installation the caller can reach — this one, then each pinned peer
    // (asked in parallel). The agent cannot know peer names otherwise: the hub tells nobody who is on it
    // (hub-open-network N4), so the pins are the only list, and a first call must show them. After them, the
    // member nodes of the caller's organisation (node-login D14), each with the cards it answered — a pinned peer
    // among them too: inside the organisation it is a member node, listed once, with what it opens there.
    const members = membersFor(c.slug);
    const peers = d.hub ? Object.keys(d.peers()).sort().filter((n) => !members.includes(n)) : [];
    const all = await Promise.all([d.installation, ...peers, ...members].map((inst) => installationCards(c, inst)));
    return { ok: true, data: { installations: all } };
  }
  type InstallationCards = { installation: string; agents: AgentCard[] } | { installation: string; offline: true; note?: string };
  async function installationCards(c: Caller, inst: string): Promise<InstallationCards | { error: string }> {
    const me = { installation: d.installation, agent: c.slug };
    if (inst === d.installation) return { installation: inst, agents: localCards(me, domainOfKey(c.conversationKey)) };
    if (membersFor(c.slug).includes(inst)) return memberCards(inst, orgOfProject(c.slug));
    if (!isPinned(d.peers(), inst) || !d.hub) {
      const known = [d.installation, ...Object.keys(d.peers()).sort()];
      return { error: `unknown installation "${inst}"; known: ${[...known, ...membersFor(c.slug).filter((n) => !known.includes(n))].join(', ')}` };
    }
    // The hub shows a peer online only when the two have pinned each other (hub-open-network, N4).
    if (!d.hub.presence().online.includes(inst)) return { installation: inst, offline: true, note: `offline, or ${inst} has not pinned ${d.installation}` };
    const req = newId();
    const cards = await new Promise<AgentCard[] | undefined>((resolve) => {
      const timer = setTimeout(() => {
        pendingCards.delete(req);
        resolve(undefined);
      }, AGENTS_TIMEOUT_MS);
      timer.unref?.();
      pendingCards.set(req, (x) => {
        clearTimeout(timer);
        pendingCards.delete(req);
        resolve(x);
      });
      post({ from: self(c.slug), to: `${inst}/agents`, method: 'agents', task: req }, { domain: domainOfKey(c.conversationKey), marks: {}, depth: 0 });
    });
    if (!cards) return { installation: inst, offline: true };
    for (const card of cards) if (card.domain) d.store.learnDomain(card.name, card.domain);
    return { installation: inst, agents: cards };
  }

  // ── a member node's question (node-login D14, shared-tools D6) ──────────────────────────────
  // What do you open to my node in this organisation: put by the node, not by an agent, and answered from the rules
  // in force alone — no check and no record line, because nothing is asked for and nothing changes. The link has run
  // steps 1 to 5 of the receiver's order before the answer is made, and answers a node that is no member node
  // `not a member` itself. The answer names things and nobody: an `open` or a `call` can still be refused.
  /** The member nodes the agent `slug` reaches: those of its project's organisation, while this node holds it and has a link. */
  const membersFor = (slug: string): readonly string[] => {
    const org = orgOfProject(slug);
    return (org && d.hub && held().find((o) => o.name === org)?.nodes) || [];
  };
  async function memberCards(node: string, org: string): Promise<InstallationCards> {
    const a = await question(node, org, AGENTS_TIMEOUT_MS);
    if (!a) return { installation: node, offline: true };
    // Learned as a pinned peer's are: each card's domain names `node` itself (`nodeAnswer` drops any other claim).
    for (const card of a.cards) d.store.learnDomain(card.name, card.domain);
    return { installation: node, agents: a.cards };
  }
  /** Questions in flight, by their task id: the node asked, the organisation's id it was asked in, and what its `cards` settles. */
  const pendingQuestions = new Map<string, { node: string; org: string; settle: (a?: NodeAnswer) => void }>();
  /**
   * The question to the member node `node` in the organisation `org` (by its name here): the cards and the tools it
   * opens to this node, or undefined when no answer came within `waitMs` (or none could be sent, or what came is no
   * answer). It leaves through the hub client, which seals it to the box `node` proved, with the organisation's id,
   * this node's box and a proof.
   */
  function question(node: string, org: string, waitMs = QUESTION_WAIT_MS): Promise<NodeAnswer | undefined> {
    const id = d.nodes?.orgs().find((o) => o.name === org)?.id;
    const hub = d.hub;
    if (!id || !hub || node === d.installation) return Promise.resolve(undefined);
    const env: Envelope = { v: PROTOCOL_VERSION, id: newId(), from: `${d.installation}/agents`, to: `${node}/agents`, method: 'agents', task: newId() };
    return new Promise((resolve) => {
      const settle = (a?: NodeAnswer): void => {
        clearTimeout(timer);
        pendingQuestions.delete(env.task);
        resolve(a);
      };
      const timer = setTimeout(() => settle(undefined), waitMs);
      timer.unref?.();
      pendingQuestions.set(env.task, { node, org: id, settle });
      const unsent = (reason: string): void => {
        ev('hub.rejected', { from: env.from, to: env.to, method: env.method, reason });
        settle(undefined);
      };
      hub.send(env, { domain: d.installation, marks: {}, depth: 0, org: id }).then(
        (o) => void ('rejected' in o && unsent(o.rejected)),
        (e: unknown) => unsent(e instanceof Error ? e.message : String(e)),
      );
    });
  }
  /**
   * Another node's answer, read for its shape only. What is no answer — no object, `cards` or `tools` that is no list,
   * over the link's 256 KiB (D11) — is none: the catalogue keeps what it had, as when nothing comes (D7). A `tools`
   * left out (an older holder) is none opened. A card that names an agent of another node, or claims another node's
   * domain (which the information-flow guard would read as the target's), is not its to give.
   */
  const nodeAnswer = (node: string, message: unknown): NodeAnswer | undefined => {
    if (!message || typeof message !== 'object' || Array.isArray(message) || JSON.stringify(message).length > MAX_CONTENT) return undefined;
    const m = message as { cards?: unknown; tools?: unknown };
    if ((m.cards !== undefined && !Array.isArray(m.cards)) || (m.tools !== undefined && !Array.isArray(m.tools))) return undefined;
    return {
      cards: (Array.isArray(m.cards) ? m.cards : []).map(parseCard).filter((x): x is AgentCard => !!x && parseAddress(x.name)?.installation === node && domainClaimOk(x.domain, node)),
      tools: (Array.isArray(m.tools) ? m.tools : []).map(parseOpenedTool).filter((x): x is OpenedTool => !!x),
    };
  };
  // The answer this node gives: a card for each of its projects an `open` rule opens to the organisation or to a thing
  // of the asking node, and beside them the tools a `call` rule opens (`opens`). A project of another organisation is
  // never shown in this one's name (the kernel's `reaches` refuses its `open`). The question is the node's, not an
  // agent's, so a card says `accepting` without the daily cap, which counts per asking agent and is checked at the ask.
  d.nodes?.onAsk('agents', async (q, authority) => {
    const at = now().getTime();
    const rules = authority.table(at);
    const f = authority.facts(at);
    const reg = d.reg.current;
    const own = held().find((o) => o.own)?.name;
    const cards = reg.projects
      .filter((p) => (!projectOrganisation(p, own) || projectOrganisation(p, own) === q.org) && openTo(rules, 'open', { kind: 'project', name: p.slug }, q.org, q.from, f))
      .map((p): AgentCard => ({ name: self(p.slug), description: p.messaging?.description ?? '', accepting: true, domain: domainOfProject(p.slug), skills: offered(p) }));
    const answer: NodeAnswer = { cards, tools: await opens(rules, nodeToolsOf(reg), q.org, q.from, f, d.nodes!.functions) };
    // Over the link's limit (D11; schemas weigh tens of KiB) it is not sent, for the hub to refuse unseen: the asker
    // keeps the answer it had, as when none comes. Thrown, the question is left without an answer (nodelink.ts).
    if (JSON.stringify(answer).length > MAX_CONTENT) {
      log.warn(`messaging: what ${d.installation} opens to ${q.from} in ${q.org} weighs over ${MAX_CONTENT / 1024} KiB; its question is left without an answer`);
      throw new Error(`the answer to ${q.from} is over ${MAX_CONTENT / 1024} KiB`);
    }
    return answer;
  });

  // ════════════════════════════════════════════════════════════════════════════════════════════
  // Incoming (both transports): ack after the effect is recorded.
  // ════════════════════════════════════════════════════════════════════════════════════════════
  async function onDelivery(t: PeerTransport, del: Delivery): Promise<void> {
    const { env } = del;
    const payload = del.payload;
    const ack = (): Promise<void> => t.ack(del.seq);
    if (!payload) {
      ev('ask.unexpected', { task: env.task, from: env.from, expected: 'a payload' });
      return ack();
    }
    switch (env.method) {
      case 'ask':
        return onAsk(env, payload, ack, del.proven);
      case 'answer':
        return onAnswer(env, payload, ack);
      case 'cancel':
        return onCancel(env, payload, ack);
      case 'agents':
        return onAgents(env, payload, ack);
      case 'cards': {
        // A member node's answer to this node's question: only from the node asked, made in the organisation asked (D11:
        // the asker uses an answer only from a member node, and a `cards` made in no organisation passed the link
        // unchecked). Anything else with the question's task id is acked and ignored; the question waits on.
        const q = pendingQuestions.get(env.task);
        if (q) {
          if (parseAddress(env.from)?.installation === q.node && payload.org === q.org) q.settle(nodeAnswer(q.node, payload.message));
          return ack();
        }
        const list = (payload.message as { cards?: unknown[] } | undefined)?.cards;
        pendingCards.get(env.task)?.((Array.isArray(list) ? list : []).map(parseCard).filter((x): x is AgentCard => !!x));
        return ack();
      }
      // `do` and `done` (an ask of another node and its outcome) are on the wire before anything here
      // answers them: treated as an unknown method was — a warning, and the envelope acked.
      default:
        ev('ask.unexpected', { task: env.task, from: env.from, expected: 'a method this node answers' });
        return ack();
    }
  }

  async function onAgents(env: Envelope, payload: Payload, ack: () => Promise<void>): Promise<void> {
    const sender = parseAddress(env.from)!;
    post({ from: `${d.installation}/agents`, to: env.from, method: 'cards', task: env.task }, { message: { cards: localCards(sender, payload.domain) }, domain: d.installation, marks: {}, depth: 0 });
    return ack();
  }

  /** The answering side: a new task, or a reply to a question asked back. */
  async function onAsk(env: Envelope, payload: Payload, ack: () => Promise<void>, proven?: Proven): Promise<void> {
    const origin = parseAddress(env.from)!.installation;
    const msg = parseMessage(payload.message);
    if (!msg) {
      ev('ask.unexpected', { task: env.task, from: env.from, expected: 'an A2A message' });
      return ack();
    }
    // Made in an organisation (a member node's, the link checked it), by its name here: '' for one this node does not hold.
    const inOrg = orgNamed(payload.org);
    const known = d.store.getInTask(origin, env.task);
    if (known) {
      if (known.seen.includes(env.id)) return ack();
      if (known.from !== env.from) {
        ev('ask.unexpected', { task: env.task, from: env.from, expected: known.from });
        return ack();
      }
      // A task stays in the organisation it was asked in, or in none (D4): a message of it made elsewhere is not its.
      if (inOrg !== known.org) {
        ev('ask.unexpected', { task: env.task, from: env.from, expected: known.org ? `a message made in ${known.org}` : 'a message made in no organisation' });
        return ack();
      }
      if (!isOpen(known)) {
        ev('ask.after_end', { task: known.id, state: known.state, method: env.method });
        return ack();
      }
      return onReply(known, env, payload, textOf(msg), ack, proven);
    }
    const target = parseAddress(env.to)!;
    const slug = target.agent;
    const sender = parseAddress(env.from)!;
    const reject = (reason: string, text: string = reason): Promise<void> => {
      ev('ask.rejected', { from: env.from, to: env.to, task: env.task, reason, versions: `v${PROTOCOL_VERSION}` });
      post({ from: env.to, to: env.from, method: 'answer', task: env.task }, { message: { state: 'rejected', timestamp: iso(), message: textMessage('agent', text, newId(), env.task) }, domain: project(slug) ? domainOfProject(slug) : d.installation, marks: {}, depth: payload.depth }, inOrg || undefined);
      return ack();
    };
    // Not accepted, or no such agent: the same answer (D9 — it does not say whether the agent exists). One decider per
    // message (D4): a member node's, made in an organisation, by this node's rules; any other by the accept list.
    if (inOrg !== undefined ? !inOrg || !project(slug) || !memberOpens(slug, env, inOrg, proven) : !project(slug) || !accepted(slug, sender, payload.domain)) return reject('not accepted');
    if (payload.toDomain !== undefined && payload.toDomain !== domainOfProject(slug)) return reject('domain changed');
    if (payload.depth > MAX_DEPTH) return reject('too deep');
    // The skill asked for (agent-skills): after acceptance, so a sender this agent does not accept learns
    // nothing about its skills; before the budget, so a rejected task costs the sender nothing.
    if (payload.skill !== undefined) {
      // A malformed id is answered like an unknown one (parsePayload keeps it for this): the asker is
      // told at once instead of waiting for the task to expire.
      const offers = offered(project(slug)!);
      if (!isSkillId(payload.skill) || !offers.some((s) => s.id === payload.skill)) return reject('unknown skill', unknownSkill(self(slug), payload.skill, offers));
    }
    // A project the rules open to a member node needs no messaging block: its limits are then the defaults.
    const limits = messagingLimits(messaging(project(slug)) ?? {});
    const today = localDate(tz, now());
    const countKey = acceptCountKey(slug, env.from, today);
    if (d.store.askCount(countKey) >= limits.acceptPerDay) return reject('budget');
    const key = shadowKey({ tenantId: tenantOfProject(slug), origin, taskId: env.task, slug });
    const task: InTask = { id: env.task, origin, from: env.from, fromDomain: payload.domain, ...(inOrg ? { org: inOrg } : {}), slug, key, question: textOf(msg), ...(payload.skill ? { skill: payload.skill } : {}), state: 'submitted', depth: payload.depth, rounds: 0, seen: [env.id], createdAt: iso(), updatedAt: iso() };
    d.store.putInTask(task);
    d.store.bumpAskCount(countKey, localDate(tz, new Date(now().getTime() - 86_400_000)));
    d.store.setMarks(key, markArrival({}, { own: domainOfProject(slug), from: payload.domain, carried: payload.marks }));
    const maySend = !!messaging(project(slug))?.send && payload.depth < MAX_DEPTH;
    deliver({ key, slug, reply: { key, driver: 'shadow' }, label: `↩ task ${env.task} from ${env.from}`, task: { dir: 'in', id: env.task, origin }, text: invokeSkill(payload.skill, wrapTask({ from: env.from, taskId: env.task, text: textOf(msg), maySend, maxRounds: limits.maxRounds })) }, { ownTurn: true });
    return ack();
  }

  async function onReply(task: InTask, env: Envelope, payload: Payload, text: string, ack: () => Promise<void>, proven?: Proven): Promise<void> {
    // Acceptance is checked for every message of a task (D2): withdrawn since → the task ends. A member node's task by the rules (D4).
    if (task.org !== undefined ? !memberOpens(task.slug, env, task.org, proven) : !accepted(task.slug, parseAddress(env.from)!, payload.domain)) {
      endIn(task.origin, task.id, 'failed', 'not accepted');
      sendStatus(task, 'failed', { reason: 'not accepted' });
      return ack();
    }
    const asked = task.last?.state === 'input-required' ? task.last.text : '';
    d.store.patchInTask(task.origin, task.id, { seen: [...task.seen, env.id], awaitingInput: false, state: 'working', updatedAt: iso(), last: { at: iso(), role: 'user', state: 'working', text } });
    d.store.setMarks(task.key, markArrival(d.store.getMarks(task.key), { own: domainOfProject(task.slug), from: payload.domain, carried: payload.marks }));
    deliver({ key: task.key, slug: task.slug, reply: { key: task.key, driver: 'shadow' }, label: `↩ reply from ${env.from} (task ${task.id}) folded in`, task: { dir: 'in', id: task.id, origin: task.origin }, text: wrapReply({ from: env.from, taskId: task.id, asked, text }) });
    return ack();
  }

  async function onCancel(env: Envelope, payload: Payload, ack: () => Promise<void>): Promise<void> {
    const origin = parseAddress(env.from)!.installation;
    const t = d.store.getInTask(origin, env.task);
    if (!t) {
      ev('ask.unexpected', { task: env.task, from: env.from, expected: 'a task of this installation' });
      return ack();
    }
    if (t.from !== env.from || orgNamed(payload.org) !== t.org) {
      ev('ask.unexpected', { task: env.task, from: env.from, expected: t.org ? `${t.from} in ${t.org}` : t.from });
      return ack();
    }
    if (isOpen(t)) {
      d.engine.cancelKey(t.key);
      endIn(t.origin, t.id, 'canceled', 'by the asker');
      ev('ask.canceled', { task: t.id, from: t.from, to: self(t.slug) });
    }
    return ack();
  }

  /** The asking side: a status of one of our tasks. */
  async function onAnswer(env: Envelope, payload: Payload, ack: () => Promise<void>): Promise<void> {
    const t = d.store.getOutTask(env.task);
    if (!t) {
      ev('ask.unexpected', { task: env.task, from: env.from, expected: 'a task of this installation' });
      return ack();
    }
    // Only from the agent the task went to, in the organisation it was asked in, or in none (D4).
    if (env.from !== t.target || orgNamed(payload.org) !== t.org) {
      ev('ask.unexpected', { task: env.task, from: env.from, expected: t.org ? `${t.target} in ${t.org}` : t.target });
      return ack();
    }
    if (t.seen.includes(env.id)) return ack();
    if (!isOpen(t)) {
      ev('ask.after_end', { task: t.id, state: t.state, method: env.method });
      return ack();
    }
    const status = parseStatus(payload.message);
    if (!status) {
      ev('ask.unexpected', { task: env.task, from: env.from, expected: 'a task status' });
      return ack();
    }
    d.store.learnDomain(t.target, payload.domain);
    const text = status.message ? textOf(status.message) : undefined;
    const seen = [...t.seen, env.id];
    if (status.state === 'working' || status.state === 'submitted') {
      d.store.patchOutTask(t.id, { seen, state: 'working', updatedAt: iso(), last: { at: iso(), role: 'agent', state: 'working', text: '' } });
      return ack();
    }
    const ended = isTerminal(status.state);
    const reason = ended && status.state !== 'completed' ? text ?? status.state : undefined;
    d.store.patchOutTask(t.id, {
      seen,
      state: status.state,
      ...(reason ? { reason } : {}),
      ...(status.state === 'input-required' ? { rounds: t.rounds + 1 } : {}),
      ...(payload.cost !== undefined ? { cost: payload.cost } : {}),
      updatedAt: iso(),
      last: { at: iso(), role: 'agent', state: status.state, text: text ?? '' },
    });
    if (ended) act({ kind: 'task', from: t.slug, to: local(t.target), state: status.state as 'completed' | 'failed' | 'canceled' | 'rejected' });
    // Content marks the asking conversation (D14): an answer or a question asked back, not a bare end.
    const content = status.state === 'completed' || status.state === 'input-required';
    if (content) d.store.setMarks(t.key, markArrival(d.store.getMarks(t.key), { own: domainOfKey(t.key), from: payload.domain, carried: payload.marks }));
    if (status.state === 'completed' && payload.cost !== undefined) {
      const limit = messagingLimits(messaging(project(t.slug)) ?? {}).costWarnUsd;
      if (payload.cost > limit) ev('ask.cost.high', { task: t.id, slug: t.target, cost: payload.cost });
    }
    deliver({
      key: t.key,
      slug: t.slug,
      reply: t.reply,
      label: `↩ ${status.state === 'input-required' ? 'question' : 'answer'} from ${t.target} (task ${t.id}) folded in`,
      task: { dir: 'out', id: t.id },
      text: wrapAnswer({ from: t.target, taskId: t.id, state: status.state, ...(reason ? { reason } : {}), question: t.question, ...(content ? { text } : {}), open: openOf(t.key, t.id) }),
    });
    return ack();
  }

  // ════════════════════════════════════════════════════════════════════════════════════════════
  // The answering side's completion rule (D10) — the one owner: shadowOpts callbacks, the recovery
  // branch of the turn engine, and the nudge all come here.
  // ════════════════════════════════════════════════════════════════════════════════════════════
  function taskOfKey(key: string): InTask | undefined {
    const sh = parseShadowKey(key);
    return sh ? d.store.getInTask(sh.origin, sh.taskId) : undefined;
  }
  function outstanding(t: InTask): string | undefined {
    if (t.awaitingInput) return 'a question asked back';
    if (d.store.messagingTasks().out.some((s) => isOpen(s) && s.parent?.origin === t.origin && s.parent.id === t.id)) return 'open sub-tasks';
    if (d.store.listDeliveries().some((r) => r.key === t.key)) return 'a message not taken up yet';
    if ((d.engine.liveSession(t.key)?.backgroundTasks().length ?? 0) > 0) return 'background tasks of the agent';
    return undefined;
  }

  function shadowOpts(key: string): TurnOpts | undefined {
    const t = taskOfKey(key);
    if (!t || !isOpen(t)) return undefined;
    return {
      origin: { slug: t.from, taskId: t.id },
      onStart: () => {
        const cur = taskOfKey(key);
        if (cur && cur.state === 'submitted') {
          d.store.patchInTask(cur.origin, cur.id, { state: 'working', updatedAt: iso() });
          sendStatus(cur, 'working');
        }
      },
      onAnswer: async (text, usage) => settleShadowTurn(key, { ok: true, text, turnUsd: turnUsd(usage) }),
      onSettle: async (outcome, reason) => {
        if (outcome !== 'ok') await settleShadowTurn(key, { ok: false, reason: outcome === 'canceled' ? 'canceled' : reason ?? outcome });
      },
      onIdleResult: (text) => void settleShadowTurn(key, { ok: true, text, unsolicited: true }),
      // AskUserQuestion despite the framing: the question goes to the asker as request_input, and the
      // agent is answered at once that it was sent (D10).
      onQuestion: async (questions) => {
        const cur = taskOfKey(key);
        if (cur) ev('ask.shadow.askuserquestion', { task: cur.id, slug: cur.slug });
        const answers: Record<string, string> = {};
        for (const q of questions) {
          const r = requestInput({ slug: cur?.slug ?? '', conversationKey: key }, q.question, q.options.map((x) => x.label));
          answers[q.question] = r.ok ? 'Sent to the asker as your question; continue, or end your turn — the reply comes as a new message.' : `Not sent: ${(r as { error: string }).error}`;
        }
        return answers;
      },
    };
  }

  async function settleShadowTurn(key: string, o: { ok: true; text: string; unsolicited?: boolean; turnUsd?: number } | { ok: false; reason: string }): Promise<void> {
    const t = taskOfKey(key);
    if (!t) return;
    if (!isOpen(t)) {
      if (o.ok && o.text) ev('ask.shadow.late_result', { task: t.id, length: o.text.length });
      return;
    }
    if (!o.ok) {
      if (o.reason === 'canceled') return; // a cancel ends the task where it came from
      endIn(t.origin, t.id, 'failed', `error on the answering side: ${o.reason.slice(0, 200)}`);
      sendStatus(t, 'failed', { reason: `error on the answering side` });
      return;
    }
    const busy = outstanding(t);
    if (busy) {
      // A question asked back stays the task's last message until it is replied to: it is what the reply
      // frame quotes, and what a person reads with get_task (agent-mcp-endpoint).
      if (!t.awaitingInput) d.store.patchInTask(t.origin, t.id, { last: { at: iso(), role: 'agent', state: t.state, text: o.text } });
      return;
    }
    const cost = taskCost(t.id, o.turnUsd);
    if (!sendStatus(t, 'completed', { text: o.text, ...(cost !== undefined ? { cost } : {}) })) {
      endIn(t.origin, t.id, 'failed', 'refused by marks');
      sendStatus(t, 'failed', { reason: 'refused by marks' });
      return;
    }
    endIn(t.origin, t.id, 'completed');
  }

  /**
   * What a task's answering turns cost (D17), reported with its final status: the turns already metered
   * for it (their usage records carry the task id), plus the turn that answers — metered only after it
   * settles, so its figure comes with the answer. Undefined when there is no figure at all.
   */
  function taskCost(taskId: string, answering: number | undefined): number | undefined {
    const metered = (d.usageLog?.read(TASK_COST_WINDOW_MS) ?? []).filter((r) => (r as { taskId?: string }).taskId === taskId).map((r) => turnUsd(r.usage));
    const usd = [...metered, answering].filter((x): x is number => x !== undefined);
    return usd.length ? Math.round(usd.reduce((a, b) => a + b, 0) * 1e6) / 1e6 : undefined;
  }

  /**
   * The nudge (D10): a shadow conversation idle, with nothing outstanding and its task still open, gets
   * ONE turn asking for the final answer; idle again without one, the task ends `failed: no answer`.
   */
  function checkIdle(): void {
    for (const t of d.store.messagingTasks().in) {
      if (!isOpen(t) || t.state === 'submitted' || d.engine.hasKey(t.key) || outstanding(t)) continue;
      if (t.nudged) {
        ev('ask.shadow.no_answer', { task: t.id, slug: t.slug });
        endIn(t.origin, t.id, 'failed', 'no answer');
        sendStatus(t, 'failed', { reason: 'no answer' });
        continue;
      }
      d.store.patchInTask(t.origin, t.id, { nudged: true });
      ev('ask.shadow.nudge', { task: t.id, slug: t.slug });
      deliver({ key: t.key, slug: t.slug, reply: { key: t.key, driver: 'shadow' }, label: '↩ nudge', task: { dir: 'in', id: t.id, origin: t.origin }, text: NUDGE_TEXT }, { ownTurn: true });
    }
  }

  // ════════════════════════════════════════════════════════════════════════════════════════════
  // People (OpenSpec `agent-mcp-endpoint`): a person in an outside MCP client asks an agent of this
  // installation. The caller is the person the gateway named, never a session; the task enters at the
  // answering side with no transport (D1) and under the same checks as onAsk — accept, the skill, the
  // per-sender daily cap — and its answer stays on the record, read with personGetTask.
  // ════════════════════════════════════════════════════════════════════════════════════════════
  const NO_IDENTITY = 'the gateway sent no identity for this call (no usable e-mail address): nothing was done';
  const whoIs = (p: Person): { email: string; groups: string[]; from: string } | undefined => {
    const email = parseEmail(p.email);
    return email ? { email, groups: [...new Set(p.groups.map((g) => parseGroup(g)).filter((g): g is string => !!g))], from: personSender(email) } : undefined;
  };
  const acceptsWho = (p: ProjectConfig | undefined, who: Person): boolean => !!p?.messaging && acceptsPerson(p.messaging.accept, who);
  function personCards(who: { email: string; groups: string[]; from: string }): AgentCard[] {
    const today = localDate(tz, now());
    return d.reg.current.projects
      .filter((p) => acceptsWho(p, who))
      .map((p) => ({
        name: self(p.slug),
        description: p.messaging!.description ?? '',
        accepting: d.store.askCount(acceptCountKey(p.slug, who.from, today)) < messagingLimits(p.messaging!).acceptPerDay,
        domain: domainOfProject(p.slug),
        skills: offered(p),
      }));
  }
  function personAgents(p: Person): ToolReply {
    const who = whoIs(p);
    if (!who) return { ok: false, error: NO_IDENTITY };
    return { ok: true, data: { installation: d.installation, agents: personCards(who) } };
  }
  /** A person's own task: an unknown id and someone else's task are the same miss. */
  function personTask(who: { from: string }, taskId: unknown): InTask | undefined {
    const t = typeof taskId === 'string' ? d.store.getInTask(d.installation, taskId) : undefined;
    return t && t.from === who.from ? t : undefined;
  }
  const taskView = (t: InTask): Record<string, unknown> => ({
    taskId: t.id,
    target: self(t.slug),
    state: t.state,
    ...(t.reason ? { reason: t.reason } : {}),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    ...(t.last ? { last: t.last } : {}),
  });
  function personSend(p: Person, args: { target?: unknown; text?: unknown; taskId?: unknown; skill?: unknown }): ToolReply {
    const who = whoIs(p);
    if (!who) return { ok: false, error: NO_IDENTITY };
    const text = typeof args.text === 'string' ? args.text.trim() : '';
    if (!text) return { ok: false, error: '`text` is required' };
    if (text.length > 64 * 1024) return { ok: false, error: '`text` is longer than 64 KiB' };
    if (typeof args.taskId === 'string' && args.taskId) return personReply(who, args.taskId, text);
    const target = parseTarget(args.target, d.installation);
    if (!target) return { ok: false, error: `\`target\` must be an agent of this installation (${d.installation}), as \`agents\` lists it` };
    if (target.installation !== d.installation) return { ok: false, error: `targets are agents of this installation (${d.installation}); \`agents\` lists the ones that accept you` };
    const slug = target.agent;
    const tp = project(slug);
    // No such agent, or one that does not accept the person: the same error (it does not say which).
    if (!acceptsWho(tp, who)) {
      const ok = personCards(who).map((x) => x.name);
      return { ok: false, error: `no agent "${slug}" here accepts tasks from you; agents that do: ${ok.length ? ok.join(', ') : 'none'}` };
    }
    if (args.skill !== undefined && args.skill !== '') {
      const offers = offered(tp!);
      if (!isSkillId(args.skill) || !offers.some((x) => x.id === args.skill)) return { ok: false, error: unknownSkill(self(slug), String(args.skill), offers) };
    }
    const skill = typeof args.skill === 'string' && args.skill ? args.skill : undefined;
    const limits = messagingLimits(messaging(tp)!);
    const today = localDate(tz, now());
    const countKey = acceptCountKey(slug, who.from, today);
    if (d.store.askCount(countKey) >= limits.acceptPerDay) {
      ev('ask.rejected', { from: who.from, to: self(slug), reason: 'budget' });
      return { ok: false, error: `${self(slug)} takes at most ${limits.acceptPerDay} new tasks a day from one sender, and you reached that today` };
    }
    const id = newId();
    const key = shadowKey({ tenantId: tenantOfProject(slug), origin: d.installation, taskId: id, slug });
    // A person the project lists is of the project's own domain (D3): nothing arrives marked.
    const task: InTask = { id, origin: d.installation, from: who.from, fromDomain: domainOfProject(slug), groups: who.groups, slug, key, question: text, ...(skill ? { skill } : {}), state: 'submitted', depth: 0, rounds: 0, seen: [], createdAt: iso(), updatedAt: iso() };
    d.store.putInTask(task);
    d.store.bumpAskCount(countKey, localDate(tz, new Date(now().getTime() - 86_400_000)));
    deliver({ key, slug, reply: { key, driver: 'shadow' }, label: `↩ task ${id} from ${who.from}`, task: { dir: 'in', id, origin: d.installation }, text: invokeSkill(skill, wrapTask({ from: who.from, taskId: id, text, maySend: !!messaging(tp)!.send, maxRounds: limits.maxRounds })) }, { ownTurn: true });
    return { ok: true, data: { taskId: id, target: self(slug), state: 'submitted' } };
  }
  function personReply(who: { email: string; groups: string[]; from: string }, taskId: string, text: string): ToolReply {
    const t = personTask(who, taskId);
    if (!t) return { ok: false, error: `no task ${taskId} of yours here` };
    if (!isOpen(t)) return { ok: false, error: `task ${taskId} ended (${t.state})` };
    if (t.state !== 'input-required') return { ok: false, error: `task ${taskId} is ${t.state}: a reply answers a question asked back (input-required)` };
    // Acceptance is checked for every message of a task (D2), with the groups of this call.
    if (!acceptsWho(project(t.slug), who)) {
      d.engine.cancelKey(t.key);
      endIn(t.origin, t.id, 'failed', 'not accepted');
      return { ok: false, error: `task ${taskId} ended: ${self(t.slug)} does not accept you any more` };
    }
    const asked = t.last?.state === 'input-required' ? t.last.text : '';
    d.store.patchInTask(t.origin, t.id, { awaitingInput: false, state: 'working', groups: who.groups, updatedAt: iso(), last: { at: iso(), role: 'user', state: 'working', text } });
    deliver({ key: t.key, slug: t.slug, reply: { key: t.key, driver: 'shadow' }, label: `↩ reply from ${who.from} (task ${t.id}) folded in`, task: { dir: 'in', id: t.id, origin: t.origin }, text: wrapReply({ from: who.from, taskId: t.id, asked, text }) });
    return { ok: true, data: { taskId: t.id, target: self(t.slug), state: 'working' } };
  }
  function personGetTask(p: Person, taskId: unknown): ToolReply {
    const who = whoIs(p);
    if (!who) return { ok: false, error: NO_IDENTITY };
    const t = personTask(who, taskId);
    return t ? { ok: true, data: taskView(t) } : { ok: false, error: `no task ${String(taskId)} of yours here` };
  }
  function personCancel(p: Person, taskId: unknown): ToolReply {
    const who = whoIs(p);
    if (!who) return { ok: false, error: NO_IDENTITY };
    const t = personTask(who, taskId);
    if (!t) return { ok: false, error: `no task ${String(taskId)} of yours here` };
    if (isOpen(t)) {
      d.engine.cancelKey(t.key);
      endIn(t.origin, t.id, 'canceled', 'by the asker');
      ev('ask.canceled', { task: t.id, from: t.from, to: self(t.slug) });
    }
    return { ok: true, data: taskView(d.store.getInTask(t.origin, t.id)!) };
  }

  // ── waiting (D6): a call held until its task has something to read ──────────────────────────
  // A task "has news" for its asker when it ended, or holds an answer or a question back. Waiters are in
  // memory only: a restart drops the held call, and the person's client reads the task with get_task.
  const waiters = new Map<string, Set<() => void>>();
  const waiting = new Map<string, number>(); // held calls per person
  const hasNews = (t: InTask | undefined): boolean => !t || !isOpen(t) || t.state === 'input-required';
  function wake(taskId: string): void {
    for (const w of [...(waiters.get(taskId) ?? [])]) w();
  }
  /** The task as get_task shows it, after waiting up to `waitSeconds` (cut to the limit) for news on it. */
  async function personWait(p: Person, taskId: unknown, waitSeconds: unknown): Promise<ToolReply> {
    const first = personGetTask(p, taskId);
    const who = whoIs(p);
    if (!first.ok || !who) return first;
    const id = String(taskId);
    const ms = Math.min(MAX_WAIT_MS, typeof waitSeconds === 'number' && waitSeconds > 0 ? Math.floor(waitSeconds * 1000) : 0);
    if (!ms || hasNews(personTask(who, id)) || (waiting.get(who.from) ?? 0) >= MAX_WAITS_PER_PERSON) return first;
    waiting.set(who.from, (waiting.get(who.from) ?? 0) + 1);
    await new Promise<void>((resolve) => {
      const set = waiters.get(id) ?? new Set<() => void>();
      waiters.set(id, set);
      const done = (): void => {
        clearTimeout(timer);
        set.delete(check);
        if (!set.size) waiters.delete(id);
        resolve();
      };
      const check = (): void => {
        if (hasNews(personTask(who, id))) done();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      set.add(check);
    });
    const left = (waiting.get(who.from) ?? 1) - 1;
    if (left > 0) waiting.set(who.from, left);
    else waiting.delete(who.from);
    return personGetTask(p, id);
  }

  // ── held messages (D9, task 4.7): a card in the conversation; a person releases or dismisses ─
  async function postHeld(h: HeldMessage, reply: ReplyTarget): Promise<void> {
    const driver = driverOf(reply);
    if (!driver || !reply.channel) return;
    const marked = Object.keys(d.store.getMarks(h.key)).length ? ({ marked: true } as const) : {};
    try {
      const ref = await driver.post(
        { conv: reply.channel, ...(reply.thread ? { thread: reply.thread } : {}), ...marked },
        { kind: 'heldAsk', held: { id: h.id, kind: h.kind, target: h.target, text: h.text, why: h.why }, state: 'pending' },
      );
      d.store.patchHeld(h.id, { card: { channel: ref.conv, ts: ref.id } });
    } catch (e) {
      ev('ask.deliver.no_conversation', { task: h.task, key: h.key, slug: h.slug, driver: `held card: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  function release(heldId: string, by: string): { ok: boolean; text: string } {
    const h = d.store.getHeld(heldId);
    if (!h) return { ok: false, text: 'This message was already sent or dismissed.' };
    const t = d.store.getOutTask(h.task);
    d.store.deleteHeld(heldId);
    act({ kind: 'held', project: h.slug, released: true });
    if (!t || !isOpen(t)) return { ok: false, text: 'Its task has ended.' };
    if (h.kind === 'task') act({ kind: 'task', from: t.slug, to: local(t.target), state: 'submitted' });
    sendAsk(t, h.text, h.id, h.kind === 'task'); // the target's domain now has the data: markSent, as for any message that goes out
    if (h.kind === 'reply') d.store.patchOutTask(t.id, { state: 'working', updatedAt: iso() });
    return { ok: true, text: `Sent to ${t.target} by ${by}.` };
  }
  function dismiss(heldId: string): { ok: boolean; text: string } {
    const h = d.store.getHeld(heldId);
    if (!h) return { ok: false, text: 'This message was already sent or dismissed.' };
    d.store.deleteHeld(heldId);
    act({ kind: 'held', project: h.slug, released: true });
    const t = d.store.getOutTask(h.task);
    if (h.kind === 'task') {
      endOut(h.task, 'canceled', 'dismissed');
      return { ok: true, text: 'Dismissed — the task was not sent.' };
    }
    // A dismissed reply leaves its task waiting for one, and the conversation is told (D9).
    if (t) d.store.patchOutTask(t.id, { replies: t.replies.filter((r) => r !== h.id) });
    if (t) tellAsker({ ...t, state: 'input-required' }, 'input-required', 'your reply was dismissed by a person; the task still waits for one');
    return { ok: true, text: 'Dismissed — the task still waits for a reply.' };
  }

  // ── housekeeping and reloads ────────────────────────────────────────────────────────────────
  /** A task the hub or a reload ended (applyHubReports, a dropped peer): its conversation is told. */
  function ended(t: OutTask | InTask): void {
    if ('target' in t) tellAsker(t, t.state, t.reason ?? t.state);
    else {
      cascade(t, 'parent ended');
      void d.engine.closeSession(t.key).catch(() => {});
    }
  }

  /** Local expiry (D8: the hub's expiry plus a day without a message, both sides) and the nudge (D10). */
  function tick(): void {
    const gone = expireIdleTasks(d.store, now());
    for (const t of gone.out) {
      ev('ask.expired', { task: t.id, from: self(t.slug), to: t.target, age: `${Math.round((now().getTime() - Date.parse(t.createdAt)) / 86_400_000)}d` });
      tellAsker(t, 'failed', 'expired');
    }
    for (const t of gone.in) {
      ev('ask.expired', { task: t.id, from: t.from, to: self(t.slug), age: `${Math.round((now().getTime() - Date.parse(t.createdAt)) / 86_400_000)}d` });
      cascade(t, 'parent ended');
      void d.engine.closeSession(t.key).catch(() => {});
      sendStatus(t, 'failed', { reason: 'expired' });
    }
    checkIdle();
  }

  /**
   * After `/aven reload` (D2 "Withdrawal"): an open incoming task whose sender its agent no longer
   * accepts ends `canceled: not accepted`, its shadow turn is canceled and the sender is told. `refused` is the rules'
   * word on a task (session-authority 4.5, src/chat/core/rulescommands.ts): a revoke that took its sender's `open`.
   */
  function reload(refused?: (t: InTask) => boolean): string[] {
    const notes: string[] = [];
    for (const t of d.store.messagingTasks().in) {
      if (!isOpen(t)) continue;
      // A member node's task is decided by the rules at each of its messages (D4): no reload ends it.
      if (t.org !== undefined) continue;
      const email = senderPerson(t.from);
      if (!refused?.(t) && (email ? acceptsPerson(messaging(project(t.slug))?.accept, { email, groups: t.groups ?? [] }) : accepted(t.slug, parseAddress(t.from)!, t.fromDomain))) continue;
      d.engine.cancelKey(t.key);
      endIn(t.origin, t.id, 'canceled', 'not accepted');
      sendStatus(t, 'canceled', { reason: 'not accepted' });
      notes.push(`task ${t.id} from ${t.from} canceled (not accepted any more)`);
    }
    return notes;
  }

  return {
    // the tools
    sendMessage,
    getTask,
    cancelTask,
    requestInput,
    agents,
    // member nodes (node-login D14): the question, for the catalogue (src/catalogue.ts)
    question,
    // transports
    onDelivery,
    // the answering side
    shadowOpts,
    settleShadowTurn,
    // the deliverer
    recoverDeliveries,
    tellAsker,
    // held messages
    release,
    dismiss,
    tick,
    ended,
    reload,
    cancelByOperator,
    // people (the MCP endpoint)
    personAgents,
    personSend,
    personGetTask,
    personCancel,
    personWait,
    // for tests and the audit
    domainOfProject,
    domainOfKey,
    localCards,
    endOut,
    endIn,
  };
}
export type Messaging = ReturnType<typeof createMessaging>;
