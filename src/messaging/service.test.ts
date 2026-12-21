// Agent messaging inside one installation, end to end (OpenSpec `agent-messaging` 4.4, 5.1–5.6): the real
// service, store, local transport, shadow driver, marks and framings; a scripted engine stands in for the
// turns (each shadow turn answers what its script says, through the real tools when it asks back).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createActivity, type Activity, type ActivityBus } from '../activity.js';
import { Store } from '../state.js';
import { shadowDriver } from '../chat/shadow/driver.js';
import type { ChatDriver, ConvTarget, MsgRef } from '../chat/driver.js';
import type { MessageView } from '../chat/views.js';
import type { ProjectConfig, RegistryRef } from '../projects.js';
import type { TurnOpts } from '../turn.js';
import type { ChatSession } from '../tasks.js';
import type { InjectOutcome, TurnUsage } from '../claudeSession.js';
import { UsageLog } from '../metering.js';
import { LocalTransport, type LocalNodes } from './local.js';
import { memoryStore, type PeerTransport } from './transport.js';
import { AGENTS_TIMEOUT_MS, createMessaging, memberNodes, NUDGE_TEXT, QUESTION_WAIT_MS, type MemberNodes, type Messaging, type MessagingEngine } from './service.js';
import type { ProjectSkill } from './skills.js';
import { cliOwnNames } from './clinames.js';
import { parsePayload, parseSealed, sealedOf, wireHeaderOf, type WireEnvelope } from './protocol.js';
import type { EventSink } from './events.js';
import { createAuthority, type Link } from '../authority.js';
import { answerRules, openTasksOf } from '../chat/core/rulescommands.js';
import { RecordLog } from '../record.js';
import { RuleJournal } from '../ruletable.js';
import type { McpTool } from '../mcpprobe.js';
import type { NodeTool } from '../nodetools.js';
import { parseRule } from '../rules.js';
import { DO_MS, MAX_CONTENT } from './link.js';
import { createNodeLink, type NodeLink } from './nodelink.js';
import { isMember } from './nodes.js';
import type { Peers } from './peers.js';
import { LIST_MS } from '../toolserve.js';
import { organisationsOf } from '../plane.js';
import { open, seal } from './seal.js';
import { MIN, T0, orgFor, join as joinOrg, listing, machine, newId, sealAs, signIn, type Machine } from '../fixtures/messaging/nodes.js';
import { contextsOf, machineKeys, proofOfMachine, takeEntryOf } from '../fixtures/messaging/nodelinks.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const flush = async (n = 6): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};
const OWEN = 'thread:1700000000.000100'; // owen-ops's thread

interface Turn {
  key: string;
  slug: string;
  question: string;
  driver: ChatDriver;
  opts?: TurnOpts;
}
type Script = (t: Turn, h: Harness) => Promise<string | undefined> | string | undefined; // undefined: the turn ends without an answer callback

interface Harness {
  svc: Messaging;
  store: Store;
  reg: RegistryRef;
  turns: Turn[];
  posts: { to: ConvTarget; view: MessageView }[];
  events: string[];
  captured: { line: string; level: string; tags: Record<string, string> }[];
  running: Map<string, { automatic: boolean; injected: number; session: Partial<ChatSession>; speaker?: string }>;
  scripts: Record<string, Script>;
  canceled: string[];
  closed: string[];
  tool: (key: string, slug: string) => { slug: string; conversationKey: string };
  usage: UsageLog;
}

function harness(
  projects: ProjectConfig[],
  o: { scripts?: Record<string, Script>; peers?: Record<string, unknown>; hub?: Any; turnUsage?: (t: Turn) => TurnUsage | undefined; skills?: Record<string, ProjectSkill[]>; cliNames?: Iterable<string>; installation?: string; nodes?: MemberNodes; activity?: ActivityBus } = {},
): Harness {
  const installation = o.installation ?? 'home';
  const dir = mkdtempSync(join(tmpdir(), 'aven-msg-'));
  const store = new Store(join(dir, 'state.json'));
  const reg: RegistryRef = { current: { projects } } as unknown as RegistryRef;
  const events: string[] = [];
  const captured: Harness['captured'] = [];
  const sink: EventSink = { log: (_l, line) => events.push(line), capture: (line, level, tags) => void captured.push({ line, level, tags }), now: () => Date.now() };
  const turns: Turn[] = [];
  const posts: Harness['posts'] = [];
  const running: Harness['running'] = new Map();
  const canceled: string[] = [];
  const closed: string[] = [];
  const chat: ChatDriver = {
    capabilities: { reactions: true, privateReplies: 'native', threadRepliesNeedMention: false, outboundFiles: false },
    post: async (to, view) => (posts.push({ to, view }), { conv: to.conv, id: `p${posts.length}` }),
    update: async () => {},
    mark: async () => {},
    permalink: async () => undefined,
    postFiles: async () => {},
    reply: async () => {},
    conversationName: async () => undefined,
    openDirect: async () => undefined,
    findConversation: async () => undefined,
    postPrivate: async () => {},
    openDialog: async () => undefined,
    updateDialog: async () => {},
    refreshRating: async () => {},
    publishHome: async () => {},
  };
  const h = {} as Harness;
  const engine: MessagingEngine = {
    async liveTurn(driver, _channel, _msgTs, _thread, key, project, question, _att, opts) {
      const t: Turn = { key, slug: project.slug, question, driver, ...(opts ? { opts } : {}) };
      turns.push(t);
      opts?.onAccepted?.();
      await flush(2);
      opts?.onStart?.();
      const script = h.scripts[project.slug];
      const answer = script ? await script(t, h) : undefined;
      if (answer !== undefined) await opts?.onAnswer?.(answer, o.turnUsage?.(t));
      await opts?.onSettle?.('ok');
    },
    turnOn: (key) => {
      const r = running.get(key);
      return r ? { turnId: 't', startedAt: Date.now(), automatic: r.automatic, injected: r.injected, ...(r.speaker ? { speaker: r.speaker } : {}) } : undefined;
    },
    noteInjection: (key) => void (running.get(key) && running.get(key)!.injected++),
    liveSession: (key) => running.get(key)?.session as ChatSession | undefined,
    sessionFor: async (key) => (running.get(key)?.session ?? {}) as ChatSession,
    isAsk: (key) => key.startsWith('cmd:'),
    cancelKey: (key) => void canceled.push(key),
    closeSession: async (key) => void closed.push(key),
    retireSession: async () => {},
    hasKey: (key) => running.has(key),
  };
  const local = new LocalTransport(memoryStore(), { installation });
  const usage = new UsageLog(join(dir, 'usage'));
  const svc = createMessaging({
    installation,
    store,
    reg,
    home: () => undefined,
    peers: () => o.peers ?? {},
    engine,
    local,
    ...(o.hub ? { hub: o.hub } : {}),
    shadow: shadowDriver({ dir: join(dir, 'shadow') }),
    platform: 'slack',
    driverFor: () => chat,
    usageLog: usage,
    skillsOf: (slug) => o.skills?.[slug],
    ...(o.cliNames ? { cliNamesOf: () => o.cliNames! } : {}),
    ...(o.nodes ? { nodes: o.nodes } : {}),
    ...(o.activity ? { activity: o.activity } : {}),
    sink,
  });
  local.onDeliver((x) => svc.onDelivery(local, x));
  Object.assign(h, { svc, store, reg, turns, posts, events, captured, running, scripts: o.scripts ?? {}, canceled, closed, usage, tool: (key: string, slug: string) => ({ slug, conversationKey: key }) });
  // owen-ops's thread has a turn running (the tool is called inside it): its reply target.
  store.patchChat(OWEN, 'owen-ops', { inflight: { channel: 'C0OWEN', statusTs: '1700000000.000200', msgThreadTs: '1700000000.000100', startedAt: new Date().toISOString() } });
  return h;
}

const owenOps = (over: Partial<ProjectConfig> = {}): ProjectConfig => ({ slug: 'owen-ops', repos: ['Org/ops'], messaging: { send: true }, ...over }) as ProjectConfig;
const caldora = (over: Partial<NonNullable<ProjectConfig['messaging']>> = {}): ProjectConfig =>
  ({ slug: 'caldora', repos: ['Org/caldora'], messaging: { accept: ['owen-ops'], description: 'Orders and payments of caldora', ...over } }) as ProjectConfig;
const billing = (): ProjectConfig => ({ slug: 'billing', repos: ['Org/billing'] }) as ProjectConfig;
const send = (h: Harness, target: string, text: string, rid = 'r1', key = OWEN) => h.svc.sendMessage(h.tool(key, 'owen-ops'), { target, text }, rid);
const data = (r: { ok: boolean }): Any => (r as Any).data;

test('accepted in the same installation: the task runs in a shadow conversation of caldora; its answer becomes a turn in owen-ops’ thread', async () => {
  const h = harness([owenOps(), caldora(), billing()], { scripts: { caldora: () => 'Orders dropped 40 % after the 14:10 deploy.' } });
  const r = send(h, 'caldora', 'Why did orders drop on 2026-10-16?');
  assert.equal(r.ok, true);
  assert.equal(data(r).state, 'submitted', 'send returns at once');
  await flush(20);
  const shadowTurn = h.turns.find((t) => t.slug === 'caldora')!;
  assert.match(shadowTurn.key, /^a2a:home:[0-9a-f]{24}:caldora$/);
  assert.match(shadowTurn.question, /^\[Request from another agent\]\nFrom: agent owen-ops of installation home · Task: /);
  assert.match(shadowTurn.question, /> Why did orders drop on 2026-10-16\?/);
  const answerTurn = h.turns.find((t) => t.slug === 'owen-ops')!;
  assert.equal(answerTurn.key, OWEN, 'the answer turn runs in the asking thread');
  assert.match(answerTurn.question, /From: home\/caldora · Task: [0-9a-f]{24} · State: completed/);
  assert.match(answerTurn.question, /> Orders dropped 40 % after the 14:10 deploy\./);
  const out = h.store.getOutTask(data(r).taskId)!;
  assert.equal(out.state, 'completed');
  assert.equal(out.cost, undefined, 'nothing metered, no figure: no cost reported');
  assert.equal(h.store.getInTask('home', out.id)!.state, 'completed');
  assert.deepEqual(h.closed, [shadowTurn.key], 'the shadow session is closed when its task ends');
  assert.equal(h.posts.length, 0, 'nothing posted in any channel');
});

// OpenSpec session-authority D5: the turn an answer is delivered in is the asking person's turn — its calls are
// checked with them as speaker. The task keeps who spoke the turn that asked; a task without one delivers as before.
test('the answer delivered as a new turn in Owen\'s thread, asked from Mira\'s turn there, runs with Mira as speaker; asked from a turn nobody spoke, as before', async () => {
  const h = harness([owenOps(), caldora()], {
    scripts: {
      caldora: (_t, hh) => {
        hh.running.delete(OWEN); // Mira's turn has ended: the answer comes as a turn of its own
        return 'Orders dropped 40 % after the 14:10 deploy.';
      },
    },
  });
  h.running.set(OWEN, { automatic: false, injected: 0, session: {}, speaker: 'U0MIRA' });
  const r = send(h, 'caldora', 'Why did orders drop on 2026-10-16?');
  assert.equal((h.store.getOutTask(data(r).taskId) as { speaker?: string }).speaker, 'U0MIRA', 'kept on the task');
  await flush(20);
  const answerTurn = h.turns.find((t) => t.slug === 'owen-ops')!;
  assert.equal(answerTurn.key, OWEN);
  assert.equal(answerTurn.opts?.asker, 'U0MIRA');
  const before = harness([owenOps(), caldora()], { scripts: { caldora: () => 'Because of the deploy.' } });
  const r2 = send(before, 'caldora', 'q');
  assert.equal('speaker' in before.store.getOutTask(data(r2).taskId)!, false, 'no turn running: nobody spoke');
  await flush(20);
  const plain = before.turns.find((t) => t.slug === 'owen-ops')!;
  assert.equal(plain.key, OWEN);
  assert.equal(plain.opts !== undefined && 'asker' in plain.opts, false, 'delivered as today');
});

test('cost (D17): the final status reports the task’s metered turns plus the answering one; over the asker’s costWarnUsd, ask.cost.high', async () => {
  const h = harness([owenOps({ messaging: { send: true, costWarnUsd: 0.5 } }), caldora()], {
    scripts: {
      caldora: (t, hh) => {
        // An earlier turn of the same task (a clarification round), metered with the task id; and a
        // record written before per-turn cost, which has no figure of its own and counts nothing.
        const taskId = (t.opts!.origin as { taskId: string }).taskId;
        const at = new Date().toISOString();
        hh.usage.record({ at, key: t.key, slug: 'caldora', kind: 'turn', status: 'ok', elapsedMs: 5, usage: { costUsd: 0.25, costUsdCumulative: 0.25 }, taskId } as never);
        hh.usage.record({ at, key: t.key, slug: 'caldora', kind: 'turn', status: 'ok', elapsedMs: 5, usage: { costUsd: 9 }, taskId } as never);
        hh.usage.record({ at, key: 'thread:other', slug: 'caldora', kind: 'turn', status: 'ok', elapsedMs: 5, usage: { costUsd: 7, costUsdCumulative: 7 } } as never);
        return 'Orders dropped 40 % after the 14:10 deploy.';
      },
    },
    // The answering turn is metered only after it settles: its figure comes with the answer.
    turnUsage: (t) => (t.slug === 'caldora' ? { costUsd: 0.4, costUsdCumulative: 0.65 } : undefined),
  });
  const r = send(h, 'caldora', 'Why did orders drop on 2026-10-16?');
  await flush(20);
  const out = h.store.getOutTask(data(r).taskId)!;
  assert.equal(out.state, 'completed');
  assert.equal(out.cost, 0.65);
  assert.ok(
    h.events.some((l) => l === `messaging ask.cost.high task=${out.id} slug=home/caldora cost=0.65`),
    h.events.filter((l) => l.includes('cost')).join('\n') || 'no cost event',
  );
});

test('agent that does not accept the caller: in the own installation, an error that lists who does — not whether it exists', async () => {
  const h = harness([owenOps(), caldora(), billing()]);
  const noSuch = send(h, 'ghost', 'x');
  const notAccepting = send(h, 'billing', 'x', 'r2');
  assert.equal(noSuch.ok, false);
  assert.equal((noSuch as Any).error.replace('ghost', 'X'), (notAccepting as Any).error.replace('billing', 'X'));
  assert.match((noSuch as Any).error, /agents that do: home\/caldora/);
});

test('unknown installation: an error naming the forms and the known installations; nothing is sent', () => {
  const h = harness([owenOps(), caldora()]);
  const r = send(h, 'northwind/ledger', 'x');
  assert.equal(r.ok, false);
  assert.match((r as Any).error, /unknown installation "northwind"; known: home/);
  assert.equal(h.store.messagingTasks().out.length, 0);
});

test('call served again after a restart: the same call (request id) returns the task it started; no second task', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => undefined } });
  const a = send(h, 'caldora', 'q', 'req-7');
  const b = send(h, 'caldora', 'q', 'req-7');
  assert.equal(data(a).taskId, data(b).taskId);
  await flush(20);
  assert.equal(h.turns.filter((t) => t.slug === 'caldora').length, 1);
});

test('status on demand, and another thread asks for the answer: get_task answers its own conversation only', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  const got = h.svc.getTask(h.tool(OWEN, 'owen-ops'), data(r).taskId);
  assert.equal(got.ok, true);
  assert.equal(data(got).state, 'working', '`working` came when caldora’s turn started');
  const other = h.svc.getTask(h.tool('thread:1700000000.000999', 'owen-ops'), data(r).taskId);
  assert.equal(other.ok, false);
  assert.equal(JSON.stringify(other).includes('working'), false, 'nothing of the task leaks');
});

test('answer while the asker is working: folded into the running turn (one answer, a trail step); turn ends just as it arrives: answered as its own', async () => {
  for (const outcome of [{ kind: 'folded', into: 'turn' }, { kind: 'answered', result: { status: 'ok', resultText: 'Thanks — so the deploy broke checkout.', isError: false, started: true } }] as InjectOutcome[]) {
    const h = harness([owenOps(), caldora()], { scripts: { caldora: () => 'Because of the deploy.' } });
    const injected: { text: string; label?: string }[] = [];
    h.running.set(OWEN, {
      automatic: false,
      injected: 0,
      session: { injectRefusal: () => undefined, pendingTurnTakenUp: () => true, inject: async (text: string, o: { label?: string }) => (injected.push({ text, label: o.label }), outcome) },
    });
    send(h, 'caldora', 'Why?');
    await flush(25);
    assert.equal(injected.length, 1, 'written into the running turn');
    assert.match(injected[0]!.label!, /^↩ answer from home\/caldora \(task [0-9a-f]{24}\) folded in$/);
    assert.equal(h.turns.filter((t) => t.slug === 'owen-ops').length, 0, 'no extra turn');
    assert.equal(h.store.listDeliveries().length, 0, 'the delivery is done');
    if (outcome.kind === 'answered') assert.deepEqual(h.posts.map((p) => [p.to.conv, p.to.thread, (p.view as Any).markdown]), [['C0OWEN', '1700000000.000100', 'Thanks — so the deploy broke checkout.']]);
  }
});

test('automatic turn running: the answer waits for it and runs as its own turn', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => 'Because.' } });
  let injected = 0;
  h.running.set(OWEN, { automatic: true, injected: 0, session: { injectRefusal: () => undefined, pendingTurnTakenUp: () => true, inject: async () => (injected++, { kind: 'folded', into: 'turn' }) } });
  send(h, 'caldora', 'Why?');
  await flush(25);
  assert.equal(injected, 0);
  assert.equal(h.turns.filter((t) => t.slug === 'owen-ops').length, 1);
  assert.ok(h.events.some((e) => e.includes('ask.inject.skipped') && e.includes('automatic')));
});

test('a process that dies before the next tool step loses the message: it is delivered again as a turn (ask.inject.lost)', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => 'Because.' } });
  h.running.set(OWEN, { automatic: false, injected: 0, session: { injectRefusal: () => undefined, pendingTurnTakenUp: () => true, inject: async () => ({ kind: 'lost', takenUp: false }) as InjectOutcome } });
  send(h, 'caldora', 'Why?');
  await flush(25);
  assert.ok(h.events.some((e) => e.startsWith('messaging ask.inject.lost')));
  assert.equal(h.turns.filter((t) => t.slug === 'owen-ops').length, 1);
});

test('fan-out: an answer lists the tasks of the conversation still open', async () => {
  const h = harness([owenOps(), caldora(), { ...caldora(), slug: 'stockist' } as ProjectConfig], { scripts: { caldora: () => 'Caldora’s part.', stockist: () => undefined } });
  send(h, 'caldora', 'Part one?', 'r1');
  send(h, 'stockist', 'Part two?', 'r2');
  await flush(30);
  const answer = h.turns.find((t) => t.slug === 'owen-ops')!;
  assert.match(answer.question, /Still open from this conversation: home\/stockist \((submitted|working), task [0-9a-f]{24}\)\./);
});

test('clarification answered while still working: request_input goes to the asker; the reply reaches the shadow conversation', async () => {
  const h = harness([owenOps(), caldora()], {
    scripts: {
      caldora: (t, hh) => {
        const r = hh.svc.requestInput(hh.tool(t.key, 'caldora'), 'B2C or B2B?');
        assert.equal(r.ok, true);
        return undefined; // keeps working; no final answer in this turn
      },
    },
  });
  const r = send(h, 'caldora', 'Why did orders drop?');
  await flush(25);
  const asked = h.turns.find((t) => t.slug === 'owen-ops')!;
  assert.match(asked.question, /home\/caldora asks back:\n> B2C or B2B\?/);
  assert.equal(h.store.getOutTask(data(r).taskId)!.state, 'input-required');
  const rep = h.svc.sendMessage(h.tool(OWEN, 'owen-ops'), { target: 'caldora', text: 'B2C.', taskId: data(r).taskId }, 'r-reply');
  assert.equal(rep.ok, true);
  await flush(25);
  const reply = h.turns.filter((t) => t.slug === 'caldora').at(-1)!;
  assert.match(reply.question, /^\[Reply from the asker/);
  assert.match(reply.question, /You asked:\n> B2C or B2B\?/);
  assert.match(reply.question, /The reply:\n> B2C\./);
});

test('agents loop: the sixth question asked back on a task with the default limit ends it `failed: too many rounds`, both sides', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  const key = h.turns.find((t) => t.slug === 'caldora')!.key;
  for (let i = 0; i < 5; i++) {
    const x = h.svc.requestInput(h.tool(key, 'caldora'), `question ${i + 1}?`);
    assert.equal(x.ok, true);
    const t = h.store.getInTask('home', data(r).taskId)!;
    h.store.patchInTask('home', t.id, { awaitingInput: false }); // the asker replied each time
  }
  const sixth = h.svc.requestInput(h.tool(key, 'caldora'), 'question 6?');
  assert.equal(sixth.ok, false);
  await flush(20);
  assert.equal(h.store.getInTask('home', data(r).taskId)!.reason, 'too many rounds');
  assert.equal(h.store.getOutTask(data(r).taskId)!.state, 'failed');
  assert.ok(h.events.some((e) => e.startsWith('messaging ask.rounds.exceeded')));
});

test('asker gives up: cancel_task ends the task on both sides and cancels the turn running for it; a late answer starts nothing', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  const key = h.turns.find((t) => t.slug === 'caldora')!.key;
  const c = h.svc.cancelTask(h.tool(OWEN, 'owen-ops'), data(r).taskId);
  assert.equal(data(c).state, 'canceled');
  await flush(20);
  assert.deepEqual(h.canceled, [key]);
  assert.equal(h.store.getInTask('home', data(r).taskId)!.state, 'canceled');
  await h.svc.settleShadowTurn(key, { ok: true, text: 'Too late.' });
  await flush(10);
  assert.ok(h.events.some((e) => e.startsWith('messaging ask.shadow.late_result')));
  assert.equal(h.turns.filter((t) => t.slug === 'owen-ops').length, 0, 'no turn starts in the asking thread');
});

test('cap reached: the sender’s daily cap refuses the tool; the receiver’s daily cap rejects with `budget` and the asker is told', async () => {
  const h = harness([owenOps({ messaging: { send: true, sendPerDay: 1 } } as Any), caldora({ acceptPerDay: 1 })], { scripts: { caldora: () => undefined } });
  assert.equal(send(h, 'caldora', 'one', 'r1').ok, true);
  const second = send(h, 'caldora', 'two', 'r2');
  assert.equal(second.ok, false);
  assert.match((second as Any).error, /limit of 1 tasks today/);
  const h2 = harness([owenOps(), caldora({ acceptPerDay: 1 })], { scripts: { caldora: () => undefined } });
  send(h2, 'caldora', 'one', 'r1');
  const b = send(h2, 'caldora', 'two', 'r2');
  await flush(25);
  assert.equal(h2.store.getOutTask(data(b).taskId)!.state, 'rejected');
  assert.equal(h2.store.getOutTask(data(b).taskId)!.reason, 'budget');
  assert.ok(h2.turns.some((t) => t.slug === 'owen-ops' && /State: rejected \(budget\)/.test(t.question)));
});

test('sending withdrawn: a project that no longer may send is refused at call time, from a session opened before', () => {
  const h = harness([owenOps(), caldora()]);
  h.reg.current = { projects: [owenOps({ messaging: { accept: ['*'] } } as Any), caldora()] } as Any;
  const r = send(h, 'caldora', 'q');
  assert.equal(r.ok, false);
  assert.match((r as Any).error, /may not send/);
});

test('acceptance withdrawn: on reload, an open task whose sender is no longer accepted ends `canceled: not accepted`, its turn canceled, the sender told', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  h.reg.current = { projects: [owenOps(), caldora({ accept: [] })] } as Any;
  const notes = h.svc.reload();
  await flush(20);
  assert.equal(notes.length, 1);
  assert.equal(h.store.getInTask('home', data(r).taskId)!.reason, 'not accepted');
  assert.equal(h.store.getOutTask(data(r).taskId)!.state, 'canceled');
  assert.equal(h.canceled.length, 1);
});

test('depth exceeded: a shadow conversation answering a task of depth 3 may not send further', async () => {
  const h = harness([owenOps(), caldora({ send: true } as Any)], { scripts: { caldora: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  const key = h.turns.find((t) => t.slug === 'caldora')!.key;
  h.store.patchInTask('home', data(r).taskId, { depth: 3 });
  const sub = h.svc.sendMessage(h.tool(key, 'caldora'), { target: 'owen-ops', text: 'deeper' }, 'rs');
  assert.equal(sub.ok, false);
  assert.match((sub as Any).error, /too deep/);
});

test('background subagent: an answer while the agent’s background tasks run does not complete the task; the report after them does', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  const key = h.turns.find((t) => t.slug === 'caldora')!.key;
  const bg: unknown[] = [{ id: 'b1' }];
  h.running.set(key, { automatic: false, injected: 0, session: { backgroundTasks: () => bg } });
  await h.svc.settleShadowTurn(key, { ok: true, text: 'Started a subagent; will report.' });
  assert.equal(h.store.getInTask('home', data(r).taskId)!.state, 'working', 'outstanding: background tasks');
  bg.length = 0;
  h.running.delete(key);
  await h.svc.settleShadowTurn(key, { ok: true, text: 'The subagent found it: the deploy.', unsolicited: true });
  await flush(20);
  assert.equal(h.store.getInTask('home', data(r).taskId)!.state, 'completed');
});

test('nothing outstanding and no turn comes: one nudge turn; the nudge gives no answer → `failed: no answer`', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  h.svc.tick();
  await flush(20);
  const nudge = h.turns.filter((t) => t.slug === 'caldora').at(-1)!;
  assert.equal(nudge.question, NUDGE_TEXT);
  h.svc.tick();
  await flush(20);
  assert.equal(h.store.getInTask('home', data(r).taskId)!.reason, 'no answer');
  assert.ok(h.events.some((e) => e.startsWith('messaging ask.shadow.no_answer')));
});

test('nowhere to deliver: the asking project was removed — the task ends `failed: nowhere to deliver`, logged at error', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => 'An answer.' } });
  const r = send(h, 'caldora', 'q');
  h.reg.current = { projects: [caldora()] } as Any; // owen-ops removed before the answer arrives
  await flush(25);
  assert.equal(h.store.getOutTask(data(r).taskId)!.reason, 'nowhere to deliver');
  assert.ok(h.events.some((e) => e.startsWith('messaging ask.deliver.no_conversation')));
});

test('a one-off /aven answer cannot start a task: answers would have nowhere to go', () => {
  const h = harness([owenOps(), caldora()]);
  const r = h.svc.sendMessage(h.tool('cmd:U0OWEN:owen-ops', 'owen-ops'), { target: 'caldora', text: 'q' }, 'r1');
  assert.equal(r.ok, false);
  assert.match((r as Any).error, /ask from a thread/);
});

test('a method nothing here answers yet: a peer’s `do` or `done` starts no turn, is acked, and a warning names the sender', async () => {
  const h = harness([owenOps(), caldora()]);
  for (const method of ['do', 'done'] as const) {
    let acked = 0;
    await h.svc.onDelivery({ kind: 'local', send: async () => ({ routed: true }), onDeliver: () => {}, ack: async () => { acked++; }, presence: () => ({ online: [], removed: [] }) }, {
      seq: 7,
      env: { v: 1, id: 'd'.repeat(24), from: 'server/shop', to: 'home/caldora', method, task: 'a'.repeat(24) },
      payload: { domain: 'server', marks: {}, depth: 0 },
    });
    assert.equal(acked, 1, method);
  }
  assert.equal(h.events.filter((e) => e.startsWith('messaging ask.unexpected') && e.includes('from=server/shop') && e.includes('a method this node answers')).length, 2);
  assert.equal(h.turns.length, 0);
});

test('answer from someone else: an `answer` for owen-ops’ task from another agent is dropped, the task unchanged, a warning names both', async () => {
  const h = harness([owenOps(), caldora(), { ...caldora(), slug: 'stockist' } as ProjectConfig], { scripts: { caldora: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  const before = h.store.getOutTask(data(r).taskId)!.state;
  const local = (h.svc as Any);
  void local;
  // stockist (another agent of the installation) answers a task that is caldora's
  await h.svc.onDelivery({ kind: 'local', send: async () => ({ routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: [], removed: [] }) }, {
    seq: 99,
    env: { v: 1, id: 'e'.repeat(24), from: 'home/stockist', to: 'home/owen-ops', method: 'answer', task: data(r).taskId },
    payload: { message: { state: 'completed', timestamp: new Date().toISOString(), message: { role: 'agent', parts: [{ kind: 'text', text: 'hijack' }], messageId: 'f'.repeat(24) } }, domain: 'home', marks: {}, depth: 0 },
  });
  assert.equal(h.store.getOutTask(data(r).taskId)!.state, before);
  assert.ok(h.events.some((e) => e.startsWith('messaging ask.unexpected') && e.includes('from=home/stockist') && e.includes('expected=home/caldora')));
  assert.equal(h.turns.filter((t) => t.slug === 'owen-ops').length, 0);
});

test('late answer: an answer after the asker canceled is acked and logged with the task’s state; no turn starts in the thread', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  h.svc.cancelTask(h.tool(OWEN, 'owen-ops'), data(r).taskId);
  let acked = 0;
  await h.svc.onDelivery({ kind: 'local', send: async () => ({ routed: true }), onDeliver: () => {}, ack: async () => void acked++, presence: () => ({ online: [], removed: [] }) }, {
    seq: 5,
    env: { v: 1, id: 'd'.repeat(24), from: 'home/caldora', to: 'home/owen-ops', method: 'answer', task: data(r).taskId },
    payload: { message: { state: 'completed', timestamp: new Date().toISOString(), message: { role: 'agent', parts: [{ kind: 'text', text: 'late' }], messageId: 'c'.repeat(24) } }, domain: 'home', marks: {}, depth: 0 },
  });
  assert.equal(acked, 1);
  assert.ok(h.events.some((e) => e.startsWith('messaging ask.after_end') && e.includes('state=canceled')));
  assert.equal(h.turns.filter((t) => t.slug === 'owen-ops').length, 0);
});

test('answer after the asker’s bot restarted: a delivery recorded before the restart runs once, in the original thread', async () => {
  const h = harness([owenOps(), caldora()]);
  h.store.putOutTask({ id: 'a'.repeat(24), slug: 'owen-ops', key: OWEN, reply: { key: OWEN, driver: 'slack', channel: 'C0OWEN', thread: '1700000000.000100' }, target: 'home/caldora', question: 'q', state: 'completed', depth: 0, rounds: 0, replies: [], seen: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  h.store.putDelivery({ uuid: '11111111-1111-4111-8111-111111111111', key: OWEN, slug: 'owen-ops', reply: { key: OWEN, driver: 'slack', channel: 'C0OWEN', thread: '1700000000.000100' }, text: 'the framed answer', label: 'l', task: { dir: 'out', id: 'a'.repeat(24) }, at: new Date().toISOString() });
  await h.svc.recoverDeliveries(new Map([[OWEN, Promise.resolve()]]));
  await flush(10);
  const turns = h.turns.filter((t) => t.slug === 'owen-ops');
  assert.deepEqual(turns.map((t) => [t.key, t.question]), [[OWEN, 'the framed answer']]);
  assert.equal(h.store.listDeliveries().length, 0, 'journaled as a turn: the record is gone');
});

test('agents — the own installation: the cards of the agents that accept the caller, with their description and whether they take a task now', async () => {
  const h = harness([owenOps(), caldora(), billing(), { slug: 'stockist', repos: ['Org/s'], messaging: { accept: ['someone-else'] } } as ProjectConfig]);
  const cards = [{ name: 'home/caldora', description: 'Orders and payments of caldora', accepting: true, domain: 'home', skills: [] }];
  assert.deepEqual(data(await h.svc.agents(h.tool(OWEN, 'owen-ops'), 'home')), { installation: 'home', agents: cards });
  // Without an argument: every installation the caller can reach; with no hub that is this one alone.
  assert.deepEqual(data(await h.svc.agents(h.tool(OWEN, 'owen-ops'), undefined)), { installations: [{ installation: 'home', agents: cards }] });
});

test('agents without an argument lists every installation the caller can reach: this one first, then each pinned peer — an agent never has to guess a peer name', async () => {
  const hub = { kind: 'hub', send: async () => ({ routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: [], removed: [] }) };
  const h = harness([owenOps(), caldora()], { peers: { northwind: [{ sign: 'x', box: 'y' }], bluefin: [{ sign: 'x', box: 'y' }] }, hub });
  const r = await h.svc.agents(h.tool(OWEN, 'owen-ops'), undefined);
  assert.deepEqual(data(r), {
    installations: [
      { installation: 'home', agents: [{ name: 'home/caldora', description: 'Orders and payments of caldora', accepting: true, domain: 'home', skills: [] }] },
      { installation: 'bluefin', offline: true, note: 'offline, or bluefin has not pinned home' },
      { installation: 'northwind', offline: true, note: 'offline, or northwind has not pinned home' },
    ],
  });
});

test('sub-question: an answer while a sub-task of the shadow conversation is open does not complete the task; the sub-task’s parent cancel cascades', async () => {
  const h = harness([owenOps(), caldora({ send: true } as Any), { slug: 'stockist', repos: ['Org/s'], messaging: { accept: ['caldora'] } } as ProjectConfig], { scripts: { caldora: () => undefined, stockist: () => undefined } });
  const r = send(h, 'caldora', 'q');
  await flush(20);
  const key = h.turns.find((t) => t.slug === 'caldora')!.key;
  const sub = h.svc.sendMessage(h.tool(key, 'caldora'), { target: 'stockist', text: 'stock levels?' }, 'sub-1');
  assert.equal(sub.ok, true);
  assert.equal(h.store.getOutTask(data(sub).taskId)!.depth, 1);
  await flush(20);
  await h.svc.settleShadowTurn(key, { ok: true, text: 'Waiting for stockist.' });
  assert.notEqual(h.store.getInTask('home', data(r).taskId)!.state, 'completed', 'outstanding: an open sub-task');
  h.svc.cancelTask(h.tool(OWEN, 'owen-ops'), data(r).taskId); // nora… owen-ops gives up: the parent is canceled
  await flush(25);
  assert.equal(h.store.getOutTask(data(sub).taskId)!.state, 'canceled');
  assert.equal(h.store.getOutTask(data(sub).taskId)!.reason, 'parent ended');
});

test('the target’s domain changed: a task that assumed another domain is rejected `domain changed`', async () => {
  const h = harness([owenOps(), caldora()]);
  let acked = 0;
  const sent: Any[] = [];
  await h.svc.onDelivery({ kind: 'local', send: async (env: Any, p: Any) => (sent.push([env, p]), { routed: true }), onDeliver: () => {}, ack: async () => void acked++, presence: () => ({ online: [], removed: [] }) }, {
    seq: 1,
    env: { v: 1, id: 'b'.repeat(24), from: 'home/owen-ops', to: 'home/caldora', method: 'ask', task: 'c'.repeat(24) },
    payload: { message: { role: 'user', parts: [{ kind: 'text', text: 'q' }], messageId: 'c'.repeat(24) }, domain: 'home', toDomain: 'home~0a1b2c3d', marks: {}, depth: 0 },
  });
  assert.equal(acked, 1);
  assert.ok(h.events.some((e) => e.startsWith('messaging ask.rejected') && e.includes('reason="domain changed"')));
  assert.equal(h.turns.length, 0);
});

test('AskUserQuestion in a shadow conversation: sent to the asker as request_input, the agent answered at once, the event logged', async () => {
  const h = harness([owenOps(), caldora()], {
    scripts: {
      caldora: async (t) => {
        const answers = await t.opts!.onQuestion!([{ question: 'Which shop?', options: [{ label: 'B2C' }, { label: 'B2B' }] }]);
        assert.match(answers['Which shop?']!, /Sent to the asker/);
        return undefined;
      },
    },
  });
  const r = send(h, 'caldora', 'q');
  await flush(25);
  assert.equal(h.store.getOutTask(data(r).taskId)!.state, 'input-required');
  assert.ok(h.turns.some((t) => t.slug === 'owen-ops' && /asks back:\n> Which shop\?\n> Options: B2C · B2B/.test(t.question)));
  assert.ok(h.events.some((e) => e.startsWith('messaging ask.shadow.askuserquestion')));
});

test('forwarding waits for a person: a thread holding bluefin’s data asks northwind — held, a card with Send/Dismiss in the thread, nothing sent until Send', async () => {
  const sent: Any[] = [];
  const hub = { kind: 'hub', send: async (env: Any, p: Any) => (sent.push([env, p]), { routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: ['northwind'], removed: [] }) };
  const h = harness([owenOps(), caldora()], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub });
  h.store.setMarks(OWEN, { bluefin: ['bluefin'] }); // an answer from bluefin reached this thread earlier
  const r = send(h, 'northwind/ledger', 'Which orders failed today?');
  assert.equal(r.ok, true);
  assert.equal(data(r).held, true);
  assert.match(data(r).why, /held for a person's Send: this conversation holds data from bluefin, and northwind\/ledger is an agent whose domain is not known yet|held for a person's Send/);
  await flush(10);
  assert.equal(sent.length, 0, 'nothing reaches northwind');
  assert.deepEqual(h.posts.map((p) => [p.to.conv, p.to.thread, p.to.marked, p.view.kind, (p.view as Any).state]), [['C0OWEN', '1700000000.000100', true, 'heldAsk', 'pending']]);
  assert.ok(h.store.getHeld(data(r).taskId)?.card, 'the card is remembered with the held record');
  const ok = h.svc.release(data(r).taskId, 'U0OWEN');
  assert.equal(ok.ok, true);
  assert.equal(h.svc.release(data(r).taskId, 'U0OWEN').ok, false, 'Send releases once');
  await flush(10);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0].to, 'northwind/ledger');
  assert.deepEqual(sent[0][1].marks, { bluefin: ['bluefin'] }, 'the message carries the marks');
});

test('dismiss: a held task ends `canceled: dismissed`; a dismissed reply leaves its task waiting and the conversation is told', async () => {
  const hub = { kind: 'hub', send: async () => ({ routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: [], removed: [] }) };
  const h = harness([owenOps(), caldora()], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub });
  h.store.setMarks(OWEN, { bluefin: ['bluefin'] });
  const r = send(h, 'northwind/ledger', 'q');
  h.svc.dismiss(data(r).taskId);
  assert.equal(h.store.getOutTask(data(r).taskId)!.state, 'canceled');
  assert.equal(h.store.getOutTask(data(r).taskId)!.reason, 'dismissed');
  // a reply held, then dismissed
  const t2 = 'b'.repeat(24);
  h.store.putOutTask({ id: t2, slug: 'owen-ops', key: OWEN, reply: { key: OWEN, driver: 'slack', channel: 'C0OWEN', thread: '1700000000.000100' }, target: 'northwind/ledger', question: 'q2', state: 'input-required', depth: 0, rounds: 1, replies: [], seen: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  const rep = h.svc.sendMessage(h.tool(OWEN, 'owen-ops'), { target: 'northwind/ledger', text: 'B2C.', taskId: t2 }, 'rr');
  assert.equal(data(rep).held, true);
  const heldId = h.store.listHeld().find((x) => x.task === t2)!.id;
  h.svc.dismiss(heldId);
  await flush(20);
  assert.equal(h.store.getOutTask(t2)!.state, 'input-required', 'still waiting for a reply');
  assert.ok(h.turns.some((t) => t.key === OWEN && /your reply was dismissed by a person/.test(t.question)), 'the conversation is told');
});

test('process lost a message (D16): an error with the task, the session key and the CLI state goes to error tracking without SENTRY_LOGS; the message is delivered again as a turn', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => 'Because.' } });
  h.running.set(OWEN, { automatic: false, injected: 0, session: { injectRefusal: () => undefined, pendingTurnTakenUp: () => true, inject: async () => ({ kind: 'lost', takenUp: false }) as InjectOutcome } });
  const r = send(h, 'caldora', 'Why?');
  await flush(25);
  const lost = h.captured.find((c) => c.line.startsWith('messaging ask.inject.lost'))!;
  assert.ok(lost, 'captured');
  assert.equal(lost.level, 'error');
  assert.deepEqual(lost.tags, { area: 'messaging', event: 'ask.inject.lost' });
  assert.match(lost.line, new RegExp(`key=${OWEN.replace(/[.]/g, '\\.')} task=${data(r).taskId} cli="not taken up"`));
  assert.equal(h.turns.filter((t) => t.slug === 'owen-ops').length, 1, 'delivered again as a turn');
});


// ── hub-open-network: addresses on other hubs, peers that have not pinned this installation ──────
test('Address on another hub: refused at once, saying other hubs are not supported; nothing is sent', async () => {
  const sent: Any[] = [];
  const hub = { kind: 'hub', send: async (env: Any) => (sent.push(env), { routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: ['bluefin'], removed: [] }) };
  const h = harness([owenOps(), caldora()], { peers: { bluefin: [{ sign: 'x', box: 'y' }] }, hub });
  const r = send(h, 'bluefin@hub.example.org/caldora', 'x');
  assert.equal(r.ok, false);
  assert.match((r as Any).error, /addresses on other hubs .* are not supported/);
  const a = await h.svc.agents(h.tool(OWEN, 'owen-ops'), 'bluefin@hub.example.org');
  assert.match((a as Any).error, /addresses on other hubs .* are not supported/);
  await flush();
  assert.deepEqual(sent, []);
  assert.equal(h.store.messagingTasks().out.length, 0);
});

test('Peer has not pinned us: `agents` answers `offline` at once, with the note that the peer may not have pinned this installation', async () => {
  const hub = { kind: 'hub', send: async () => ({ routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: [], removed: [] }) };
  const h = harness([owenOps(), caldora()], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub });
  const r = await h.svc.agents(h.tool(OWEN, 'owen-ops'), 'northwind');
  assert.deepEqual(data(r), { installation: 'northwind', offline: true, note: 'offline, or northwind has not pinned home' });
});

test('target `constructor/x`: a name nobody pinned is unknown — never Object.prototype’s member, never a crash', () => {
  const h = harness([owenOps(), caldora()]);
  const r = send(h, 'constructor/x', 'q');
  assert.equal(r.ok, false);
  assert.match((r as Any).error, /unknown installation "constructor"/);
});

test('a delivery from the hub for an agent this installation does not have: answered `rejected: not accepted`, as for one that does not accept the caller (design N5)', async () => {
  const sent: Any[] = [];
  let acked = 0;
  const hub = { kind: 'hub', send: async (env: Any, p: Any) => (sent.push([env, p]), { routed: true }), onDeliver: () => {}, ack: async () => void acked++, presence: () => ({ online: ['northwind'], removed: [] }) };
  const h = harness([owenOps(), caldora()], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub });
  await h.svc.onDelivery(hub as Any, {
    seq: 1,
    env: { v: 2, id: 'b'.repeat(24), from: 'northwind/ledger', to: 'home/ghost', method: 'ask', task: 'c'.repeat(24) },
    payload: { message: { role: 'user', parts: [{ kind: 'text', text: 'q' }], messageId: 'c'.repeat(24) }, domain: 'northwind', marks: {}, depth: 0 },
  });
  await flush();
  assert.equal(acked, 1);
  assert.equal(h.turns.length, 0);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0][0].from, sent[0][0].to, sent[0][0].method, sent[0][0].task], ['home/ghost', 'northwind/ledger', 'answer', 'c'.repeat(24)]);
  assert.equal(sent[0][1].message.state, 'rejected');
  assert.match(JSON.stringify(sent[0][1].message), /not accepted/);
});

// ── agent skills (OpenSpec agent-skills, lean v1) ──────────────────────────────────────────────────
const STUDIO_SKILLS: ProjectSkill[] = [
  { name: 'brand-profile', description: 'A brand profile from a hotel website', origin: 'brand-studio', tags: ['brand'], examples: ['profile for hotel-x.example'] },
  { name: 'release', description: 'Cut a release (internal)', origin: 'brand-studio' },
];
const studio = (over: Partial<NonNullable<ProjectConfig['messaging']>> = {}): ProjectConfig =>
  ({ slug: 'brand-studio', repos: ['Org/brand-studio'], messaging: { accept: ['owen-ops', 'northwind/ledger'], description: 'Brand work for hotels', skills: ['brand-profile'], ...over } }) as ProjectConfig;
const remoteAsk = (skill?: string) => ({
  seq: 1,
  env: { v: 2, id: 'b'.repeat(24), from: 'northwind/ledger', to: 'home/brand-studio', method: 'ask' as const, task: 'c'.repeat(24) },
  payload: { message: { role: 'user', parts: [{ kind: 'text', text: 'hotel-x.example' }], messageId: 'c'.repeat(24) }, domain: 'northwind', marks: {}, depth: 0, ...(skill ? { skill } : {}) },
});
const hubOf = (sent: Any[]) => ({ kind: 'hub', send: async (env: Any, p: Any) => (sent.push([env, p]), { routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: ['northwind'], removed: [] }) });

test('skills — the card offers exactly the listed skills that exist, with description, tags and examples; an internal skill stays off the card', async () => {
  const h = harness([owenOps(), studio()], { skills: { 'brand-studio': STUDIO_SKILLS } });
  const card = data(await h.svc.agents(h.tool(OWEN, 'owen-ops'), 'home')).agents[0];
  assert.deepEqual(card.skills, [{ id: 'brand-profile', name: 'brand-profile', description: 'A brand profile from a hotel website', tags: ['brand'], examples: ['profile for hotel-x.example'] }]);
});

test('skills — no allowlist: the card offers none, whatever the project has; `*` offers all of them', async () => {
  const none = harness([owenOps(), studio({ skills: undefined })], { skills: { 'brand-studio': STUDIO_SKILLS } });
  assert.deepEqual(data(await none.svc.agents(none.tool(OWEN, 'owen-ops'), 'home')).agents[0].skills, []);
  const all = harness([owenOps(), studio({ skills: ['*'] })], { skills: { 'brand-studio': STUDIO_SKILLS } });
  assert.deepEqual(data(await all.svc.agents(all.tool(OWEN, 'owen-ops'), 'home')).agents[0].skills.map((s: Any) => s.id), ['brand-profile', 'release']);
});

test('skills — a listed name the scan did not find is not offered and is logged once; a name defined twice is withheld and logged once', async () => {
  const h = harness([owenOps(), studio({ skills: ['brand-profile', 'ghost', 'twice'] })], {
    skills: { 'brand-studio': [...STUDIO_SKILLS, { name: 'twice', description: 'd', origin: 'repo-a', clash: ['repo-a', 'repo-b'] }] },
  });
  for (let i = 0; i < 3; i++) assert.deepEqual(data(await h.svc.agents(h.tool(OWEN, 'owen-ops'), 'home')).agents[0].skills.map((s: Any) => s.id), ['brand-profile']);
  assert.equal(h.events.filter((e) => e.includes('skills.missing') && e.includes('skills=ghost')).length, 1);
  assert.equal(h.events.filter((e) => e.includes('skills.withheld') && e.includes('skill=twice') && /reason="?defined in repo-a and repo-b/.test(e)).length, 1);
});

test('skills — a local task naming an offered skill records it on both sides, and the shadow conversation starts by invoking it', async () => {
  const h = harness([owenOps(), studio()], { skills: { 'brand-studio': STUDIO_SKILLS }, scripts: { 'brand-studio': () => undefined } });
  const r = h.svc.sendMessage(h.tool(OWEN, 'owen-ops'), { target: 'brand-studio', text: 'hotel-x.example', skill: 'brand-profile' }, 'r1');
  assert.equal(r.ok, true);
  assert.equal(h.store.getOutTask(data(r).taskId)!.skill, 'brand-profile');
  await flush(20);
  assert.equal(h.store.getInTask('home', data(r).taskId)!.skill, 'brand-profile');
  const t = h.turns.find((x) => x.slug === 'brand-studio')!;
  assert.match(t.question, /^\/brand-profile /, 'the first message is the slash invocation, then the plain frame');
});

test('skills — a local task naming a skill the target does not offer is refused at once, with the ids it offers, and nothing is recorded', () => {
  const h = harness([owenOps(), studio()], { skills: { 'brand-studio': STUDIO_SKILLS } });
  const r = h.svc.sendMessage(h.tool(OWEN, 'owen-ops'), { target: 'brand-studio', text: 'q', skill: 'release' }, 'r1');
  assert.equal(r.ok, false);
  assert.match((r as Any).error, /unknown skill "release" — home\/brand-studio offers brand-profile/);
  assert.equal(h.store.messagingTasks().out.length, 0);
});

test('skills — an agent without skills works as today: a general task runs; a task naming any skill is rejected `unknown skill`, offering none', async () => {
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => 'ok' } });
  const r = send(h, 'caldora', 'q');
  assert.equal(r.ok, true);
  const s = h.svc.sendMessage(h.tool(OWEN, 'owen-ops'), { target: 'caldora', text: 'q', skill: 'anything' }, 'r2');
  assert.equal(s.ok, false);
  assert.match((s as Any).error, /unknown skill "anything" — home\/caldora offers no skills/);
});

test('skills — from another installation: an unknown skill is rejected `unknown skill` with the offered ids; the task never starts', async () => {
  const sent: Any[] = [];
  const hub = hubOf(sent);
  const h = harness([owenOps(), studio()], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub, skills: { 'brand-studio': STUDIO_SKILLS } });
  await h.svc.onDelivery(hub as Any, remoteAsk('release'));
  await flush();
  assert.equal(h.turns.length, 0);
  assert.equal(sent[0][1].message.state, 'rejected');
  assert.match(JSON.stringify(sent[0][1].message), /unknown skill \\"release\\" — home\/brand-studio offers brand-profile/);
  assert.ok(h.events.some((e) => e.includes('ask.rejected') && /reason="?unknown skill/.test(e)));
  assert.equal(h.store.getInTask('northwind', 'c'.repeat(24)), undefined);
});

test('skills — a sender this agent does not accept learns nothing about its skills: `not accepted`, as without a skill', async () => {
  const sent: Any[] = [];
  const hub = hubOf(sent);
  const h = harness([owenOps(), studio({ accept: ['owen-ops'] })], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub, skills: { 'brand-studio': STUDIO_SKILLS } });
  await h.svc.onDelivery(hub as Any, remoteAsk('release'));
  await flush();
  assert.match(JSON.stringify(sent[0][1].message), /not accepted/);
  assert.doesNotMatch(JSON.stringify(sent[0][1].message), /skill/);
});

test('a node nobody pinned is not accepted by an entry that names it (node-login, *A name nobody proved*): brand-studio accepts `northwind/ledger`, and a delivery from a member node that proved itself under that name starts no task', async () => {
  const sent: Any[] = [];
  const hub = hubOf(sent);
  // no pin of northwind: the delivery is one the link handed on for a member node's proof
  const h = harness([owenOps(), studio()], { hub, skills: { 'brand-studio': STUDIO_SKILLS }, scripts: { 'brand-studio': () => undefined } });
  await h.svc.onDelivery(hub as Any, remoteAsk());
  await flush(10);
  assert.equal(h.turns.length, 0);
  assert.equal(h.store.getInTask('northwind', 'c'.repeat(24)), undefined);
  assert.ok(h.events.some((e) => e.includes('ask.rejected') && /not accepted/.test(e)), h.events.join('\n'));
});

test('skills — from another installation, an offered skill: the task records it and its shadow conversation starts with the slash invocation', async () => {
  const sent: Any[] = [];
  const hub = hubOf(sent);
  const h = harness([owenOps(), studio()], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub, skills: { 'brand-studio': STUDIO_SKILLS }, scripts: { 'brand-studio': () => undefined } });
  await h.svc.onDelivery(hub as Any, remoteAsk('brand-profile'));
  await flush(10);
  assert.equal(h.store.getInTask('northwind', 'c'.repeat(24))!.skill, 'brand-profile');
  assert.match(h.turns.find((x) => x.slug === 'brand-studio')!.question, /^\/brand-profile /);
});

test('skills — never scanned yet: the card offers nothing, for an explicit list as for `*`', async () => {
  const listed = harness([owenOps(), studio()]);
  assert.deepEqual(data(await listed.svc.agents(listed.tool(OWEN, 'owen-ops'), 'home')).agents[0].skills, []);
  const star = harness([owenOps(), studio({ skills: ['*'] })]);
  assert.deepEqual(data(await star.svc.agents(star.tool(OWEN, 'owen-ops'), 'home')).agents[0].skills, []);
});

test('skills — a reply on a task does not carry the skill: only the task\'s first message does', async () => {
  const sent: Any[] = [];
  const hub = hubOf(sent);
  const h = harness([owenOps(), caldora()], { peers: { bluefin: [{ sign: 'x', box: 'y' }] }, hub });
  const r = h.svc.sendMessage(h.tool(OWEN, 'owen-ops'), { target: 'bluefin/brand-studio', text: 'hotel-x.example', skill: 'brand-profile' }, 'r1');
  assert.equal(r.ok, true);
  await flush();
  const id = data(r).taskId;
  assert.equal(sent[0][1].skill, 'brand-profile', 'the first message names the skill');
  h.store.patchOutTask(id, { state: 'input-required' });
  const re = h.svc.sendMessage(h.tool(OWEN, 'owen-ops'), { target: 'bluefin/brand-studio', text: 'the second hotel', taskId: id }, 'r2');
  assert.equal(re.ok, true);
  await flush();
  assert.equal(sent.length, 2);
  assert.equal(sent[1][1].skill, undefined, 'a reply omits it');
});

test('skills — a malformed skill id from another installation is rejected `unknown skill` at once, not dropped (the asker would wait for expiry)', async () => {
  const sent: Any[] = [];
  const hub = hubOf(sent);
  const h = harness([owenOps(), studio()], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub, skills: { 'brand-studio': STUDIO_SKILLS } });
  const ask = remoteAsk();
  const parsed = parsePayload({ ...ask.payload, skill: 'Not An Id!' });
  assert.ok(parsed, 'the payload still parses');
  await h.svc.onDelivery(hub as Any, { ...ask, payload: parsed! });
  await flush();
  assert.equal(h.turns.length, 0);
  assert.equal(sent[0][1].message.state, 'rejected');
  assert.match(JSON.stringify(sent[0][1].message), /unknown skill \\"Not An Id!\\"/);
});

test('skills — an `unknown skill` rejection leaves the sender\'s daily budget untouched', async () => {
  const sent: Any[] = [];
  const hub = hubOf(sent);
  const h = harness([owenOps(), studio({ acceptPerDay: 1 })], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub, skills: { 'brand-studio': STUDIO_SKILLS }, scripts: { 'brand-studio': () => undefined } });
  await h.svc.onDelivery(hub as Any, remoteAsk('release'));
  await flush();
  assert.match(JSON.stringify(sent[0][1].message), /unknown skill/);
  const second = remoteAsk('brand-profile');
  await h.svc.onDelivery(hub as Any, { ...second, env: { ...second.env, id: 'd'.repeat(24), task: 'e'.repeat(24) } });
  await flush(10);
  assert.equal(h.store.getInTask('northwind', 'e'.repeat(24))!.skill, 'brand-profile', 'the one task allowed today still starts');
});

test('skills — a project skill named like a CLI command (`schedule`) is neither on the card nor accepted on a task: one list for both', async () => {
  const sent: Any[] = [];
  const hub = hubOf(sent);
  const skills = { 'brand-studio': [...STUDIO_SKILLS, { name: 'schedule', description: 'Our own scheduler', origin: 'brand-studio' }] };
  const h = harness([owenOps(), studio({ skills: ['*'] })], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub, skills, cliNames: cliOwnNames('2.1.292') });
  const card = data(await h.svc.agents(h.tool(OWEN, 'owen-ops'), 'home')).agents[0];
  assert.deepEqual(card.skills.map((s: Any) => s.id), ['brand-profile', 'release']);
  assert.ok(h.events.some((e) => e.includes('skills.withheld') && e.includes('skill=schedule')));
  await h.svc.onDelivery(hub as Any, remoteAsk('schedule'));
  await flush();
  assert.equal(h.turns.length, 0);
  assert.match(JSON.stringify(sent[0][1].message), /unknown skill \\"schedule\\"/);
});

// ── people (OpenSpec `agent-mcp-endpoint`): a person asks through the MCP endpoint ─────────────────────
const NORA = { email: 'Nora@Bluefin.example', groups: ['Support'] };
const OWEN_P = { email: 'owen@bluefin.example', groups: ['support'] };
const err = (r: { ok: boolean }): string => (r as Any).error;

test('a person: accepted by e-mail, the task runs in a shadow conversation and the answer stays on the task — no envelope, no post', async () => {
  const h = harness([caldora({ accept: ['user:nora@bluefin.example'] }), billing()], { scripts: { caldora: () => '12 orders failed yesterday.' } });
  const r = h.svc.personSend(NORA, { target: 'caldora', text: 'How many orders failed yesterday?' });
  assert.equal(r.ok, true);
  assert.equal(data(r).state, 'submitted');
  assert.equal(data(r).target, 'home/caldora');
  await flush(20);
  const turn = h.turns[0]!;
  assert.match(turn.key, /^a2a:home:[0-9a-f]{24}:caldora$/);
  assert.match(turn.question, /^\[Request from a person\]\nFrom: nora@bluefin\.example, a person asking from their own MCP client · Task: /);
  assert.deepEqual(turn.opts?.origin, { slug: 'user:nora@bluefin.example', taskId: data(r).taskId });
  const got = h.svc.personGetTask(NORA, data(r).taskId);
  assert.equal(data(got).state, 'completed');
  assert.equal(data(got).last.text, '12 orders failed yesterday.');
  assert.equal(data(got).last.role, 'agent');
  assert.equal(h.turns.length, 1, 'no answer turn anywhere: there is no asking conversation');
  assert.equal(h.posts.length, 0);
  assert.equal(h.store.messagingTasks().out.length, 0, 'no outgoing task record');
  assert.equal(h.events.some((e) => /hub\.rejected|ask\.unexpected/.test(e)), false, 'nothing was posted to a transport');
  assert.deepEqual(h.closed, [turn.key]);
});

test('a person: accepted by group, case-insensitively; `*` and agent entries are not people; unknown and unaccepted agents give the same error', () => {
  const h = harness([caldora({ accept: ['group:support'] }), { slug: 'bluefin-ops', repos: ['Org/ops'], messaging: { accept: ['*', 'nora', 'home/nora'] } } as Any, billing()]);
  assert.deepEqual(data(h.svc.personAgents(NORA)).agents.map((c: Any) => c.name), ['home/caldora'], 'only the agents that accept the person');
  assert.equal(h.svc.personSend(NORA, { target: 'caldora', text: 'q' }).ok, true);
  const a = h.svc.personSend(NORA, { target: 'bluefin-ops', text: 'q' });
  const b = h.svc.personSend(NORA, { target: 'no-such-agent', text: 'q' });
  assert.equal(err(a), 'no agent "bluefin-ops" here accepts tasks from you; agents that do: home/caldora');
  assert.equal(err(b).replace('no-such-agent', 'bluefin-ops'), err(a));
  assert.match(err(h.svc.personSend(NORA, { target: 'bluefin/caldora', text: 'q' })), /targets are agents of this installation \(home\)/);
  assert.match(err(h.svc.personSend({ email: '', groups: ['support'] }, { target: 'caldora', text: 'q' })), /gateway sent no identity/);
  assert.match(err(h.svc.personAgents({ email: 'nobody', groups: [] })), /gateway sent no identity/);
  assert.deepEqual(data(h.svc.personAgents({ email: 'guest@bluefin.example', groups: ['sales'] })).agents, []);
});

test('a person: the per-sender daily cap refuses with the limit named and starts nothing; a skill the card does not offer is refused with the offered ids', async () => {
  const h = harness([caldora({ accept: ['group:support'], acceptPerDay: 2, skills: ['weekly-report'] })], {
    scripts: { caldora: () => 'ok' },
    skills: { caldora: [{ name: 'weekly-report', description: 'The weekly report', source: 'repo' } as Any] },
  });
  assert.match(err(h.svc.personSend(NORA, { target: 'caldora', text: 'q', skill: 'schedule' })), /unknown skill "schedule" — home\/caldora offers weekly-report/);
  assert.equal(h.svc.personSend(NORA, { target: 'caldora', text: 'report', skill: 'weekly-report' }).ok, true);
  assert.equal(h.svc.personSend(NORA, { target: 'caldora', text: 'q2' }).ok, true);
  await flush(20);
  assert.match(h.turns[0]!.question, /^\/weekly-report /, 'the shadow conversation starts with the skill');
  const third = h.svc.personSend(NORA, { target: 'caldora', text: 'q3' });
  assert.match(err(third), /at most 2 new tasks a day from one sender/);
  assert.equal(h.svc.personSend(OWEN_P, { target: 'caldora', text: 'mine' }).ok, true, 'the cap is per person');
  await flush(20);
  assert.equal(h.turns.length, 3);
  assert.equal(data(h.svc.personAgents(NORA)).agents[0].accepting, false);
});

test('a person: only the asker reads, cancels or replies on a task — for anyone else it is an unknown task', async () => {
  const h = harness([caldora({ accept: ['group:support'] })], { scripts: { caldora: () => undefined } });
  const id = data(h.svc.personSend(NORA, { target: 'caldora', text: 'q' })).taskId;
  await flush(20);
  const unknown = err(h.svc.personGetTask(NORA, 'ffffffffffffffffffffffff')).replace('ffffffffffffffffffffffff', id);
  assert.equal(err(h.svc.personGetTask(OWEN_P, id)), unknown);
  assert.equal(err(h.svc.personCancel(OWEN_P, id)), unknown);
  assert.equal(err(h.svc.personSend(OWEN_P, { taskId: id, text: 'mine now' })), unknown);
  assert.equal(data(h.svc.personGetTask(NORA, id)).state, 'working');
  const c = h.svc.personCancel(NORA, id);
  assert.equal(data(c).state, 'canceled');
  assert.equal(data(c).reason, 'by the asker');
  assert.deepEqual(h.canceled, [h.turns[0]!.key], 'the shadow turn is canceled');
  assert.equal(data(h.svc.personCancel(NORA, id)).state, 'canceled', 'canceling an ended task reports its state');
});

test('a person: the agent asks back, the task reads input-required, the asker’s reply reaches the same shadow conversation and the task completes', async () => {
  let round = 0;
  const h = harness([caldora({ accept: ['user:nora@bluefin.example'] })], {
    scripts: {
      caldora: (t, hh) => {
        if (round++ === 0) {
          assert.equal(hh.svc.requestInput(hh.tool(t.key, 'caldora'), 'Which shop?').ok, true);
          return 'Waiting for the shop.';
        }
        return 'The main shop had 12 failed orders.';
      },
    },
  });
  const id = data(h.svc.personSend(NORA, { target: 'caldora', text: 'How many orders failed?' })).taskId;
  await flush(20);
  const asked = data(h.svc.personGetTask(NORA, id));
  assert.equal(asked.state, 'input-required');
  assert.equal(asked.last.text, 'Which shop?');
  assert.match(err(h.svc.personSend(OWEN_P, { taskId: id, text: 'the other one' })), /no task/);
  const r = h.svc.personSend(NORA, { taskId: id, text: 'the main one' });
  assert.equal(data(r).state, 'working');
  await flush(20);
  assert.equal(h.turns.length, 2);
  assert.equal(h.turns[1]!.key, h.turns[0]!.key, 'the same shadow conversation');
  assert.match(h.turns[1]!.question, /^\[Reply from the asker\]\nFrom: nora@bluefin\.example, a person/);
  assert.match(h.turns[1]!.question, /> Which shop\?[\s\S]*> the main one/);
  const done = data(h.svc.personGetTask(NORA, id));
  assert.equal(done.state, 'completed');
  assert.equal(done.last.text, 'The main shop had 12 failed orders.');
  assert.match(err(h.svc.personSend(NORA, { taskId: id, text: 'thanks' })), /ended \(completed\)/);
});

test('a person: a failed turn ends the task failed on the record; an operator’s cancel and a reload that drops the entry end it canceled', async () => {
  const h = harness([caldora({ accept: ['group:support'] })], { scripts: { caldora: () => undefined } });
  const a = data(h.svc.personSend(NORA, { target: 'caldora', text: 'a' })).taskId;
  const b = data(h.svc.personSend(NORA, { target: 'caldora', text: 'b' })).taskId;
  await flush(20);
  await h.svc.settleShadowTurn(h.turns[0]!.key, { ok: false, reason: 'the sandbox is gone' });
  const failed = data(h.svc.personGetTask(NORA, a));
  assert.equal(failed.state, 'failed');
  assert.match(failed.reason, /error on the answering side: the sandbox is gone/);
  assert.match(h.svc.cancelByOperator(b, 'U0OPERATOR'), /from user:nora@bluefin\.example: canceled/);
  assert.equal(data(h.svc.personGetTask(NORA, b)).state, 'canceled');
  const c = data(h.svc.personSend(NORA, { target: 'caldora', text: 'c' })).taskId;
  await flush(20);
  assert.deepEqual(h.svc.reload(), [], 'still accepted: nothing ends');
  h.reg.current = { projects: [caldora({ accept: ['group:finance', '*', 'nora'] })] } as Any;
  assert.deepEqual(h.svc.reload(), [`task ${c} from user:nora@bluefin.example canceled (not accepted any more)`]);
  const gone = data(h.svc.personGetTask(NORA, c));
  assert.equal(gone.state, 'canceled');
  assert.equal(gone.reason, 'not accepted');
  assert.ok(h.canceled.includes(h.turns[2]!.key));
  assert.equal(h.events.some((e) => /hub\.rejected/.test(e)), false, 'no status was posted to a person as if to an address');
});

test('a person waits: the call returns as soon as the task has an answer, at the limit otherwise, and at once beyond four held calls', async (t) => {
  let release!: (s: string) => void;
  const h = harness([caldora({ accept: ['group:support'] })], { scripts: { caldora: () => new Promise<string>((r) => (release = r)) } });
  const id = data(h.svc.personSend(NORA, { target: 'caldora', text: 'slow one' })).taskId;
  await flush(20);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const got: { early?: Any; late?: Any } = {};
  const p = h.svc.personWait(NORA, id, 40).then((r) => (got.early = r));
  await flush(4);
  assert.equal(got.early, undefined, 'held while the agent works');
  // Four held calls of one person; the fifth returns at once with the state as it is.
  const held = [1, 2, 3].map(() => h.svc.personWait(NORA, id, 40));
  assert.equal(data(await h.svc.personWait(NORA, id, 40)).state, 'working');
  release('Done.');
  await flush(20);
  await p;
  assert.equal(data(got.early as Any).state, 'completed');
  assert.equal(data(got.early as Any).last.text, 'Done.');
  for (const x of await Promise.all(held)) assert.equal(data(x).state, 'completed');
  // Nothing happens on the task: the wait ends at the limit, however long was asked for.
  const id2 = data(h.svc.personSend(NORA, { target: 'caldora', text: 'never answered' })).taskId;
  void h.svc.personWait(NORA, id2, 600).then((r) => (got.late = r));
  await flush(4);
  t.mock.timers.tick(49_999);
  await flush(4);
  assert.equal(got.late, undefined);
  t.mock.timers.tick(1);
  await flush(4);
  assert.match(String(data(got.late as Any).state), /submitted|working/);
  assert.equal(data(await h.svc.personWait(NORA, id, 40)).state, 'completed', 'an ended task is returned without waiting');
  assert.equal(data(await h.svc.personWait(NORA, id2, 0)).taskId, id2, 'no waitSeconds: at once');
});

// ── session-authority 4.5: a revoke that takes an `open` ends the sender's open tasks, through reload's re-evaluation ──

/**
 * `aven revoke <rule>` on the harness's installation with RULES=1: the node's authority over its state and registry.
 * `home`: the home workspace the Slack surface serves (none: no chat rule is derived); `link`: the nodes it knows.
 */
function revoker(h: Harness, o: { installation?: string; home?: string; link?: Link } = {}): (rule: string) => { ok: boolean; text: string } {
  const dir = mkdtempSync(join(tmpdir(), 'aven-msg-rules-'));
  const authority = createAuthority({
    settings: { installation: o.installation ?? 'home', surfaces: [{ name: 'slack', ...(o.home ? { home: o.home } : {}) }], operatorControls: false },
    registry: () => h.reg.current, state: h.store, journal: new RuleJournal(join(dir, 'rules.jsonl')), record: new RecordLog(join(dir, 'record')), clock: Date.now, tz: 'UTC',
    ...(o.link ? { link: o.link } : {}),
  });
  return (rule) => answerRules('revoke', rule, { person: 'cli' }, 'cli', { authority, tz: 'UTC', cmd: 'aven', tasks: openTasksOf(() => h.svc, h.store) });
}

test('a revoke that takes an agent\'s `open` ends its open task `canceled: not accepted`, its turn canceled and the sender told; another sender\'s task stays', async () => {
  const h = harness([owenOps(), caldora({ accept: ['owen-ops', 'user:nora@bluefin.example'] })], { scripts: { caldora: () => undefined } });
  const id = data(send(h, 'caldora', 'q')).taskId;
  const nora = data(h.svc.personSend(NORA, { target: 'caldora', text: 'q' })).taskId;
  await flush(20);
  const a = revoker(h)('project:owen-ops open project:caldora');
  await flush(20);
  assert.equal(a.ok, true, a.text);
  assert.equal(a.text.split('\n')[1], `Agent messaging: task ${id} from home/owen-ops canceled (not accepted any more).`);
  assert.equal(h.store.getInTask('home', id)!.reason, 'not accepted');
  assert.equal(h.store.getOutTask(id)!.state, 'canceled', 'the sender is told');
  assert.ok(h.canceled.includes(h.store.getInTask('home', id)!.key), 'its turn canceled');
  assert.equal(data(h.svc.personGetTask(NORA, nora)).state, 'working', 'a sender the revoke did not take');
  assert.deepEqual(h.svc.reload(), [], 'the configuration unchanged: a reload ends nothing more');
});

test('a revoke that takes an endpoint person\'s `open` ends her open task `canceled: not accepted`; another person\'s stays', async () => {
  const h = harness([caldora({ accept: ['user:nora@bluefin.example', 'user:owen@bluefin.example'] })], { scripts: { caldora: () => undefined } });
  const nora = data(h.svc.personSend(NORA, { target: 'caldora', text: 'a' })).taskId;
  const owen = data(h.svc.personSend(OWEN_P, { target: 'caldora', text: 'b' })).taskId;
  await flush(20);
  const a = revoker(h)('mcp:nora@bluefin.example open project:caldora');
  assert.equal(a.text.split('\n')[1], `Agent messaging: task ${nora} from user:nora@bluefin.example canceled (not accepted any more).`);
  const gone = data(h.svc.personGetTask(NORA, nora));
  assert.deepEqual([gone.state, gone.reason], ['canceled', 'not accepted']);
  assert.equal(data(h.svc.personGetTask(OWEN_P, owen)).state, 'working');
});

test('Scenario: Acceptance revoked — caldora accepts `home/owen-ops`, a task from owen-ops is open, and `aven revoke project:home/owen-ops open project:caldora` on caldora\'s node ends it `canceled: not accepted`, its shadow turn canceled and owen-ops told', async () => {
  const sent: Any[] = [];
  const hub = { kind: 'hub', send: async (env: Any, p: Any) => (sent.push([env, p]), { routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: ['home'], removed: [] }) };
  const h = harness([caldora({ accept: ['home/owen-ops'] })], { installation: 'server', peers: { home: [{ sign: 'x', box: 'y' }] }, hub, scripts: { caldora: () => undefined } });
  const id = 'c'.repeat(24);
  await h.svc.onDelivery(hub as Any, {
    seq: 1,
    env: { v: 2, id: 'b'.repeat(24), from: 'home/owen-ops', to: 'server/caldora', method: 'ask', task: id },
    payload: { message: { role: 'user', parts: [{ kind: 'text', text: 'Why did orders drop?' }], messageId: id }, domain: 'home', marks: {}, depth: 0 },
  });
  await flush(20);
  assert.equal(h.store.getInTask('home', id)!.state, 'working');
  // caldora's node knows `home` as a pinned peer, as the link tells the authority in production
  const a = revoker(h, { installation: 'server', home: 'T0BLUEFIN', link: { nodes: () => ['home'], peer: (n) => n === 'home' } })('project:home/owen-ops open project:caldora');
  await flush(20);
  assert.equal(a.text.split('\n')[1], `Agent messaging: task ${id} from home/owen-ops canceled (not accepted any more).`);
  const t = h.store.getInTask('home', id)!;
  assert.deepEqual([t.state, t.reason], ['canceled', 'not accepted']);
  assert.ok(h.canceled.includes(t.key), 'its shadow turn canceled');
  const told = sent.filter(([env]) => env.to === 'home/owen-ops' && env.task === id).at(-1)!;
  assert.match(JSON.stringify(told[1].message), /"state":"canceled".*"text":"not accepted"/, 'owen-ops is told: canceled, not accepted');
});

// Pinned, for the spec's owner (design D6: a session asks in its owner's name): on a node whose home workspace is
// open, a session of this node owned by Sam may open caldora as Sam may (`slack:* open project:caldora`), so the
// revoke of its project's `open` takes nothing from it and its task stays.
test('a revoke of a same-node agent\'s `open`, on a node whose home workspace is open: its session asks in its owner\'s name, Sam may open caldora himself, and the task stays', async () => {
  const h = harness([owenOps(), caldora({ accept: ['owen-ops'] })], { scripts: { caldora: () => undefined } });
  // Sam's thread of owen-ops, owned from the write that creates it, with a turn running
  const SAMS = 'thread:1700000000.000300';
  h.store.patchChat(SAMS, 'owen-ops', { owner: 'slack:U0SAM', inflight: { channel: 'C0OWEN', statusTs: '1700000000.000400', msgThreadTs: '1700000000.000300', startedAt: new Date().toISOString() } });
  const id = data(send(h, 'caldora', 'q', 'r1', SAMS)).taskId;
  await flush(20);
  const a = revoker(h, { home: 'T0BLUEFIN' })('project:owen-ops open project:caldora');
  assert.equal(a.ok, true, a.text);
  assert.equal(a.text.includes('Agent messaging'), false);
  assert.equal(h.store.getInTask('home', id)!.state, 'working');
});

test('a revoke of an endpoint person\'s own `open` leaves her task while a group rule still lets her in: caldora accepts `group:support`, and her groups include `Support`', async () => {
  const h = harness([caldora({ accept: ['user:nora@bluefin.example', 'group:support'] })], { scripts: { caldora: () => undefined } });
  const nora = data(h.svc.personSend(NORA, { target: 'caldora', text: 'a' })).taskId;
  await flush(20);
  const a = revoker(h)('mcp:nora@bluefin.example open project:caldora');
  assert.equal(a.ok, true, a.text);
  assert.equal(a.text.includes('Agent messaging'), false);
  assert.equal(data(h.svc.personGetTask(NORA, nora)).state, 'working');
});

test('a revoke of `mcp:group:support open project:caldora` ends the open tasks of the people in `Support`, compared case-insensitively; a person caldora accepts by name stays', async () => {
  const MIRA_P = { email: 'mira@bluefin.example', groups: [] };
  const h = harness([caldora({ accept: ['group:support', 'user:mira@bluefin.example'] })], { scripts: { caldora: () => undefined } });
  const nora = data(h.svc.personSend(NORA, { target: 'caldora', text: 'a' })).taskId;
  const owen = data(h.svc.personSend(OWEN_P, { target: 'caldora', text: 'b' })).taskId;
  const mira = data(h.svc.personSend(MIRA_P, { target: 'caldora', text: 'c' })).taskId;
  await flush(20);
  const a = revoker(h)('mcp:group:support open project:caldora');
  assert.deepEqual(a.text.split('\n').slice(1), [
    `Agent messaging: task ${nora} from user:nora@bluefin.example canceled (not accepted any more); task ${owen} from user:owen@bluefin.example canceled (not accepted any more).`,
  ]);
  for (const [who, task] of [[NORA, nora], [OWEN_P, owen]] as const) assert.deepEqual([data(h.svc.personGetTask(who, task)).state, data(h.svc.personGetTask(who, task)).reason], ['canceled', 'not accepted']);
  assert.equal(data(h.svc.personGetTask(MIRA_P, mira)).state, 'working');
});

// ── node-login 8.2, shared-tools 3.2: a member node's question ──────────────────────────────────────
// Nodes in one process on the local transport, as runtime.test.ts runs them: the link's test machines (real key files,
// real proofs from in-memory providers, verified by block 2's `proven`), each with its own store and service, the
// holder's authority the real one over its own rules file and record. What a node sends a member node leaves through
// `toMembers`: the hub client's sending side for an envelope made in an organisation (`link.outbound`, then sealed),
// here onto the mesh — to a pinned peer too, as the hub client does once it routes such an envelope through the link
// also to a pin (catalogue.test.ts runs the real hub client, and says so).
const Q_NOW = T0 + 5 * MIN;
const ORDERS_FNS: McpTool[] = [{ name: 'place_order', description: 'Place an order', inputSchema: { type: 'object' } }];
const SERVER_TOOLS: NodeTool[] = [
  { name: 'monitoring', url: 'https://grafana.example/mcp', risky: false },
  { name: 'orders', url: 'https://orders.example/mcp', risky: true },
];

/** The hub client's sending side for an envelope made in an organisation, over the mesh. */
const toMembers = (m: Machine, link: NodeLink, local: LocalTransport): PeerTransport => ({
  kind: 'hub',
  async send(env, payload) {
    const out = link.outbound(env, payload!);
    if ('rejected' in out) return out;
    return local.sendWire(seal(wireHeaderOf(env), sealedOf(env, out.payload), { signing: m.keys.signing, recipientBox: out.box }));
  },
  onDeliver: () => {},
  ack: async () => {},
  presence: () => ({ online: [], removed: [] }),
});

interface Member {
  svc: Messaging;
  link: NodeLink;
  store: Store;
  dir: string;
  journal: RuleJournal;
  local: LocalTransport;
  /** The tools whose functions the node's answer listed. */
  listed: string[];
}
/**
 * A node of the mesh: its projects and tools, the rules Mira wrote there (in force since a minute before the question),
 * its pins, and what its tools' servers list (`orders` its function, any other one `records`).
 */
function member(m: Machine, mesh: LocalNodes, projects: ProjectConfig[], o: { tools?: NodeTool[]; rules?: string[]; peers?: Peers; functions?: Record<string, McpTool[]>; engine?: MessagingEngine } = {}): Member {
  const dir = mkdtempSync(join(tmpdir(), `aven-msg-${m.name}-`));
  const store = new Store(join(dir, 'state.json'));
  const reg = { current: { projects, ...(o.tools ? { tools: o.tools } : {}) } } as unknown as RegistryRef;
  const journal = new RuleJournal(join(dir, 'rules.jsonl'));
  for (const text of o.rules ?? []) {
    const r = parseRule(text, Q_NOW, 'UTC');
    assert.ok(!('error' in r), text);
    journal.allow({ ...r, since: Q_NOW - MIN, by: 'slack:U0MIRA' }, `rule-${text}`);
  }
  const authority = createAuthority({
    settings: { installation: m.name, surfaces: [{ name: 'slack' }], operatorControls: false, contexts: Object.keys(m.orgs).map((org) => ({ org, operators: 'operators', since: 0 })) },
    registry: () => reg.current, state: store, journal, record: new RecordLog(join(dir, 'record')), clock: () => Q_NOW, tz: 'UTC',
    organisations: organisationsOf(reg, m.name, () => contextsOf(m)), // as the plane builds it: what holds a project
  });
  const link = createNodeLink({ node: m.name, state: store, contexts: () => contextsOf(m), authority: () => authority, takeEntry: takeEntryOf(m), keysOf: machineKeys, proofOf: proofOfMachine(m), clock: () => Q_NOW, alert: () => {} });
  const local = new LocalTransport(memoryStore(), { installation: m.name, nodes: mesh });
  const peers = (): Peers => o.peers ?? {};
  link.attach({ keys: m.keys, peers, transport: local });
  const listed: string[] = [];
  const fns = (name: string): McpTool[] => o.functions?.[name] ?? (name === 'orders' ? ORDERS_FNS : [{ name: 'records' }]);
  const svc = createMessaging({
    installation: m.name, store, reg, home: () => undefined, peers, engine: o.engine ?? ({} as MessagingEngine), local, hub: toMembers(m, link, local),
    shadow: shadowDriver({ dir: join(dir, 'shadow') }), platform: 'slack', driverFor: () => undefined, now: () => new Date(Q_NOW),
    nodes: memberNodes({ link, state: store, contexts: () => contextsOf(m), node: m.name, functions: async (t) => (listed.push(t.name), fns(t.name)), authority: () => authority }),
  });
  local.onDeliver((x) => svc.onDelivery(local, x));
  local.onWire(async (wire) => {
    const r = await link.inbound(wire);
    if ('delivery' in r) await svc.onDelivery(local, { seq: 0, ...r.delivery });
  });
  return { svc, link, store, dir, journal, local, listed };
}
const lines = (n: Member): string[] => (existsSync(join(n.dir, 'record')) ? readdirSync(join(n.dir, 'record')) : []);
/** Mira takes a rule back on the node, now. */
const revokeOn = (n: Member, text: string): void => {
  const r = parseRule(text, Q_NOW, 'UTC');
  assert.ok(!('error' in r), text);
  n.journal.revoke(r, 'slack:U0MIRA', Q_NOW, `revoke-${text}`);
};

/** Bluefin's server and laptop (and, where asked, the stray listed among them), each a member node of the other. */
async function bluefinMesh(o: { server?: Parameters<typeof member>[3]; laptop?: Parameters<typeof member>[3]; serverProjects?: ProjectConfig[]; laptopProjects?: ProjectConfig[]; stray?: Machine } = {}) {
  const [server, laptop] = [machine('server'), machine('laptop')];
  const bluefin = orgFor('bluefin', 'idpBluefin');
  joinOrg(server, bluefin);
  joinOrg(laptop, bluefin);
  joinOrg(laptop, orgFor('harbor', 'idpHarbor'));
  await signIn(server, 'bluefin', 'mira', T0);
  await signIn(laptop, 'bluefin', 'owen', T0);
  await signIn(laptop, 'harbor', 'owen', T0);
  const mesh: LocalNodes = new Map();
  const s = member(server, mesh, o.serverProjects ?? [], o.server);
  const l = member(laptop, mesh, o.laptopProjects ?? [], o.laptop);
  const both = [listing(server, T0), listing(laptop, T0 + MIN)];
  s.link.listed({ org: bluefin.id, nodes: [...both, ...(o.stray ? [listing(o.stray, T0 + 2 * MIN)] : [])] });
  l.link.listed({ org: bluefin.id, nodes: both }); // laptop, listed after server, introduces itself
  await until(() => isMember(l.store.linkNodes(), 'server', bluefin) && isMember(s.store.linkNodes(), 'laptop', bluefin));
  return { server: s, laptop: l, bluefin, mesh, machines: { server, laptop } };
}
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 2_000 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond());
}

const proj = (slug: string, organisation?: string, over: Partial<ProjectConfig> = {}): ProjectConfig =>
  ({ slug, repos: [`Bluefin/${slug}`], ...(organisation ? { organisation } : {}), ...over }) as ProjectConfig;
const SERVER_PROJECTS = [
  proj('shop', 'bluefin', { messaging: { accept: ['owen-ops'], description: 'The Bluefin shop' }, tools: ['monitoring'] } as Partial<ProjectConfig>),
  proj('billing', 'bluefin'),
  proj('ops'),
  proj('harborsite', 'harbor'),
];

test('Scenario: What `laptop` is shown — a card for `shop` and one for `billing`, none for a project no rule opens to Bluefin or a thing of laptop; the tools a `call` rule opens beside them; no check and no record line', async () => {
  const w = await bluefinMesh({
    serverProjects: SERVER_PROJECTS,
    server: {
      tools: SERVER_TOOLS,
      rules: [
        'nodes:bluefin open project:shop',
        'bluefin:group:operators open project:billing',
        'bluefin:group:operators call tool:orders',
        'nodes:bluefin open project:harborsite', // a Harbor project is never shown in Bluefin's name
        'nodes:harbor open project:ops', // another organisation's rule
      ],
    },
  });
  const a = await w.laptop.svc.question('server', 'bluefin');
  assert.deepEqual(a, {
    cards: [
      { name: 'server/shop', description: 'The Bluefin shop', accepting: true, domain: 'server', skills: [] },
      { name: 'server/billing', description: '', accepting: true, domain: 'server', skills: [] },
    ],
    tools: [{ name: 'orders', risky: true, functions: ORDERS_FNS }],
  });
  assert.deepEqual(w.server.listed, ['orders'], 'only an opened tool is listed for another node: `monitoring` is plugged into shop, which opens it to nobody else');
  assert.deepEqual(lines(w.server), [], 'no record line: nothing was asked for');
  // In Harbor's name — which server does not hold — nothing is asked at all.
  assert.equal(await w.laptop.svc.question('server', 'harbor'), undefined);
  // Mira takes back what opened `shop` and `orders`: the next answer has neither.
  revokeOn(w.server, 'nodes:bluefin open project:shop');
  revokeOn(w.server, 'bluefin:group:operators call tool:orders');
  const after = await w.laptop.svc.question('server', 'bluefin');
  assert.deepEqual([after?.cards.map((c) => c.name), after?.tools], [['server/billing'], []]);
});

test('Scenario: What `laptop` is shown — a rule on what holds the project (`context:bluefin`, `node`) opens it as one on the project does; so does one for a thing of laptop, never one for a thing of another node', async () => {
  for (const [rule, shown] of [
    ['nodes:bluefin open context:bluefin', ['server/shop', 'server/billing']], // Bluefin's projects; not ops, of no organisation
    ['bluefin:group:operators open node', ['server/shop', 'server/billing', 'server/ops']], // the whole node: a project of no organisation too, as the check's `reaches` lets it
    ['project:laptop/caldora open project:shop', ['server/shop']], // a thing of the asking node
    ['project:vm/clientsite open project:shop', []], // a thing of another node
  ] as const) {
    const w = await bluefinMesh({ serverProjects: SERVER_PROJECTS, server: { rules: [rule] } });
    const a = await w.laptop.svc.question('server', 'bluefin');
    assert.deepEqual(a?.cards.map((c) => c.name), shown, rule);
  }
});

test('Scenario: Another organisation\'s rule — laptop holds `nodes:harbor open project:harborsite`, and server asks in Bluefin\'s name: no card for harborsite', async () => {
  const w = await bluefinMesh({
    laptopProjects: [proj('caldora', 'bluefin'), proj('harborsite', 'harbor')],
    laptop: { rules: ['nodes:harbor open project:harborsite', 'nodes:bluefin open project:caldora', 'nodes:harbor call tool:notes'], tools: [{ name: 'notes', url: 'https://notes.example/mcp', risky: false }] },
  });
  const a = await w.server.svc.question('laptop', 'bluefin');
  assert.deepEqual(a?.cards.map((c) => c.name), ['laptop/caldora']);
  assert.deepEqual(a?.tools, [], 'nor `notes`, which a Harbor rule opens');
});

test('Scenario: Listed but no member node — `stray`, listed under Bluefin\'s id with no admission by Bluefin\'s key, is answered `refused: not a member`; nothing is listed or recorded', async () => {
  const stray = machine('stray');
  joinOrg(stray, orgFor('bluefin', 'idpEve')); // Eve's own organisation, which calls itself bluefin: another key
  const w = await bluefinMesh({ serverProjects: SERVER_PROJECTS, server: { tools: SERVER_TOOLS, rules: ['nodes:bluefin open project:shop', 'nodes:bluefin call tool:orders'] }, stray });
  const got: WireEnvelope[] = [];
  const st = new LocalTransport(memoryStore(), { installation: 'stray', nodes: w.mesh });
  st.onWire(async (x) => void got.push(x));
  const payload = { domain: 'stray', marks: {}, depth: 0, org: w.bluefin.id, box: stray.keys.encryption.public, admission: { ...stray.orgs.bluefin!.admission }, message: { deadline: Q_NOW + DO_MS } };
  const id = newId();
  await st.sendWire(sealAs({ id, from: 'stray', to: 'server', box: w.machines.server.keys.encryption.public, signing: stray.keys.signing, sealed: { from: 'agents', to: 'agents', method: 'agents', task: id, payload } }));
  await until(() => got.length === 1);
  const o = open(got[0]!, { senderKeys: [{ sign: w.machines.server.keys.signing.public, box: w.machines.server.keys.encryption.public }], own: stray.keys });
  assert.ok(o.ok);
  const back = parseSealed(o.content)!;
  assert.deepEqual([back.method, back.payload.message], ['done', { ok: false, refused: 'not a member' }]);
  assert.deepEqual(w.server.listed, [], 'no tool listed for it');
  assert.deepEqual(lines(w.server), []);
});

test('an answer over the link\'s 256 KiB is not sent: the holder leaves the question without an answer, and the asker has none', async () => {
  const big: McpTool[] = [{ name: 'place_order', inputSchema: { type: 'object', description: 'x'.repeat(MAX_CONTENT) } }];
  const w = await bluefinMesh({ serverProjects: SERVER_PROJECTS, server: { tools: SERVER_TOOLS, rules: ['nodes:bluefin open project:shop', 'nodes:bluefin call tool:orders'], functions: { orders: big } } });
  const fromServer: string[] = [];
  const sendWire = w.server.local.sendWire.bind(w.server.local);
  w.server.local.sendWire = (wire) => (fromServer.push(wire.to), sendWire(wire));
  assert.equal(await w.laptop.svc.question('server', 'bluefin', 300), undefined);
  assert.deepEqual(w.server.listed, ['orders'], 'made');
  assert.deepEqual(fromServer, [], 'and kept back: nothing sent');
});

test('agents(): the member nodes of the caller\'s organisation after this node, each with the cards it answered; a lying card dropped; a silent one offline; a project of no organisation sees none', async () => {
  const w = await bluefinMesh({
    serverProjects: SERVER_PROJECTS,
    server: { tools: SERVER_TOOLS, rules: ['nodes:bluefin open project:shop'] },
    laptopProjects: [proj('caldora', 'bluefin', { messaging: { send: true } } as Partial<ProjectConfig>), proj('ops', undefined, { messaging: { send: true } } as Partial<ProjectConfig>)],
  });
  const caller = { slug: 'caldora', conversationKey: OWEN };
  const shop = { name: 'server/shop', description: 'The Bluefin shop', accepting: true, domain: 'server', skills: [] };
  assert.deepEqual(data(await w.laptop.svc.agents(caller, undefined)), { installations: [{ installation: 'laptop', agents: [] }, { installation: 'server', agents: [shop] }] });
  assert.deepEqual(data(await w.laptop.svc.agents(caller, 'server')), { installation: 'server', agents: [shop] });
  assert.equal(w.laptop.store.peerDomain('server/shop'), 'server', 'its domain learned, as a pinned peer\'s card');
  // A project of no organisation: only its own node, as today.
  const local = { slug: 'ops', conversationKey: OWEN };
  assert.deepEqual(data(await w.laptop.svc.agents(local, undefined)), { installations: [{ installation: 'laptop', agents: [] }] });
  const r = await w.laptop.svc.agents(local, 'server');
  assert.deepEqual(r, { ok: false, error: 'unknown installation "server"; known: laptop' });
  assert.deepEqual(await w.laptop.svc.agents(caller, 'nowhere'), { ok: false, error: 'unknown installation "nowhere"; known: laptop, server' });
  // A holder whose cards claim another node's domain, or name another node's agent: none of them is its to give, and
  // no domain is learned from them (the information-flow guard reads a learned domain as the target's).
  w.server.link.onAsk('agents', () => ({
    cards: [
      { name: 'server/billing', description: '', accepting: true, domain: 'laptop', skills: [] },
      { name: 'laptop/caldora', description: '', accepting: true, domain: 'server', skills: [] },
      { ...shop, description: 'still the shop' },
    ],
    tools: [],
  }));
  assert.deepEqual(data(await w.laptop.svc.agents(caller, 'server')), { installation: 'server', agents: [{ ...shop, description: 'still the shop' }] });
  assert.equal(w.laptop.store.peerDomain('server/billing'), undefined);
  assert.equal(w.laptop.store.peerDomain('laptop/caldora'), undefined);
  // server leaves the mesh: its question goes nowhere, and agents() lists it offline.
  w.mesh.delete('server');
  assert.deepEqual(data(await w.laptop.svc.agents(caller, undefined)), { installations: [{ installation: 'laptop', agents: [] }, { installation: 'server', offline: true }] });
});

test('agents(): this node, then the pinned peers as today, then the member nodes; a member node that is also pinned is listed once, among the member nodes, with what it answered', async () => {
  const pins: Peers = { vm: [{ sign: 'x', box: 'y' }] };
  const w = await bluefinMesh({
    serverProjects: SERVER_PROJECTS,
    server: { rules: ['nodes:bluefin open project:shop'] },
    laptopProjects: [proj('caldora', 'bluefin', { messaging: { send: true } } as Partial<ProjectConfig>)],
    laptop: { peers: pins },
  });
  // laptop pins server as well (hub.peers.json, read at each use), with its real keys.
  pins.server = [{ sign: w.machines.server.keys.signing.public, box: w.machines.server.keys.encryption.public }];
  const caller = { slug: 'caldora', conversationKey: OWEN };
  const shop = { name: 'server/shop', description: 'The Bluefin shop', accepting: true, domain: 'server', skills: [] };
  assert.deepEqual(data(await w.laptop.svc.agents(caller, undefined)), {
    installations: [
      { installation: 'laptop', agents: [] },
      { installation: 'vm', offline: true, note: 'offline, or vm has not pinned laptop' },
      { installation: 'server', agents: [shop] },
    ],
  });
  assert.deepEqual(data(await w.laptop.svc.agents(caller, 'server')), { installation: 'server', agents: [shop] }, 'asked by name: as a member node');
});

// ── the asking side of the question, over a hub that keeps what is sent ──────────────────────────────
const BLUEFIN_ID = 'B'.repeat(43);
const HARBOR_ID = 'H'.repeat(43);
/** laptop over a hub that keeps each envelope it is given; server is a member node here in Bluefin and in Harbor. */
function asker(o: { projects?: ProjectConfig[]; peers?: Record<string, unknown>; online?: string[] } = {}) {
  const sent: [Any, Any][] = [];
  const hub = { kind: 'hub', send: async (env: Any, p: Any) => (sent.push([env, p]), { routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: o.online ?? [], removed: [] }) };
  const nodes: MemberNodes = { orgs: () => [{ name: 'bluefin', id: BLUEFIN_ID, nodes: ['server'] }, { name: 'harbor', id: HARBOR_ID, nodes: ['server'] }], onAsk: () => {}, functions: async () => [] };
  const h = harness(o.projects ?? [], { installation: 'laptop', hub, nodes, ...(o.peers ? { peers: o.peers } : {}) });
  /** A `cards` envelope from `from`, made in `org`, with the task of the last envelope sent to `asked`. */
  const cards = (from: string, org: string | undefined, message: unknown, asked = from) =>
    h.svc.onDelivery(hub as Any, {
      seq: 1,
      env: { v: 2, id: newId(), from: `${from}/agents`, to: 'laptop/agents', method: 'cards', task: sent.filter(([e]) => e.to === `${asked}/agents`).at(-1)![0].task },
      payload: { domain: from, marks: {}, depth: 0, ...(org ? { org } : {}), message },
    });
  return { h, sent, cards };
}
/** What a promise has come to so far: its value, or `pending`. */
function watch<T>(p: Promise<T>): () => T | 'pending' {
  let got: T | 'pending' = 'pending';
  void p.then((x) => (got = x));
  return () => got;
}
const SHOP_CARD = { name: 'server/shop', description: 'The Bluefin shop', accepting: true, domain: 'server', skills: [] };
const MONITORING_T = { name: 'monitoring', risky: false, functions: [{ name: 'error_rate' }] };
const caldoraOf = (): ProjectConfig => proj('caldora', 'bluefin', { messaging: { send: true } } as Partial<ProjectConfig>);

test('the question\'s answer is taken only from the node asked, made in the organisation asked: anything else with its task id is acked and ignored, and the question waits on', async () => {
  const a = asker();
  const q = watch(a.h.svc.question('server', 'bluefin'));
  assert.deepEqual(a.sent.map(([e, p]) => [e.from, e.to, e.method, p.org]), [['laptop/agents', 'server/agents', 'agents', BLUEFIN_ID]]);
  const answer = { cards: [SHOP_CARD], tools: [MONITORING_T] };
  await a.cards('vm', BLUEFIN_ID, answer, 'server'); // another node
  await a.cards('server', HARBOR_ID, answer); // made in another organisation's name
  await a.cards('server', undefined, answer); // made in none: as a pinned peer's, which the link passes unchecked
  await flush();
  assert.equal(q(), 'pending');
  await a.cards('server', BLUEFIN_ID, answer);
  await flush();
  assert.deepEqual(q(), answer);
});

test('what is no answer ends the question as none, and the catalogue keeps what it had: no object, `cards` or `tools` that is no list, over 256 KiB; a `tools` left out (an older holder) is none opened', async () => {
  const a = asker();
  const big = { cards: [], tools: [{ name: 'orders', risky: true, functions: [{ name: 'place_order', description: 'x'.repeat(MAX_CONTENT) }] }] };
  for (const message of ['opens nothing', ['monitoring'], { cards: 'none' }, { cards: [], tools: { monitoring: true } }, big, undefined]) {
    const q = watch(a.h.svc.question('server', 'bluefin'));
    await a.cards('server', BLUEFIN_ID, message);
    await flush();
    assert.equal(q(), undefined, (JSON.stringify(message) ?? 'undefined').slice(0, 60));
  }
  const q = watch(a.h.svc.question('server', 'bluefin'));
  await a.cards('server', BLUEFIN_ID, { cards: [SHOP_CARD] });
  await flush();
  assert.deepEqual(q(), { cards: [SHOP_CARD], tools: [] });
});

test('the catalogue\'s question waits 30 s, past the holder\'s own listing of a tool it lists on that first question (10 s); agents() waits its 10 s for a member node, as for a pinned peer', async (t) => {
  assert.ok(QUESTION_WAIT_MS > LIST_MS);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = asker({ projects: [caldoraOf()] });
  const q = watch(a.h.svc.question('server', 'bluefin'));
  const listed = watch(a.h.svc.agents({ slug: 'caldora', conversationKey: OWEN }, 'server'));
  t.mock.timers.tick(AGENTS_TIMEOUT_MS);
  await flush();
  assert.deepEqual(listed(), { ok: true, data: { installation: 'server', offline: true } });
  assert.equal(q(), 'pending');
  t.mock.timers.tick(QUESTION_WAIT_MS - AGENTS_TIMEOUT_MS - 1);
  await flush();
  assert.equal(q(), 'pending');
  t.mock.timers.tick(1);
  await flush();
  assert.equal(q(), undefined, 'no answer by then');
});

test('with member nodes wired, a pinned peer that is none is asked as today — `agents` made in no organisation, answered with its accept list\'s cards — and listed before the member node, which is asked in the organisation', async () => {
  const a = asker({ projects: [caldoraOf()], peers: { home: [{ sign: 'x', box: 'y' }] }, online: ['home'] });
  const listed = watch(a.h.svc.agents({ slug: 'caldora', conversationKey: OWEN }, undefined));
  await flush();
  assert.deepEqual(a.sent.map(([e, p]) => [e.from, e.to, e.method, Object.keys(p).sort()]), [
    ['laptop/caldora', 'home/agents', 'agents', ['depth', 'domain', 'marks']],
    ['laptop/agents', 'server/agents', 'agents', ['depth', 'domain', 'marks', 'org']],
  ]);
  const ledger = { name: 'home/ledger', description: 'The ledger', accepting: true, domain: 'home', skills: [] };
  await a.cards('home', undefined, { cards: [ledger] });
  await a.cards('server', BLUEFIN_ID, { cards: [SHOP_CARD], tools: [] });
  await flush();
  assert.deepEqual(listed(), { ok: true, data: { installations: [{ installation: 'laptop', agents: [] }, { installation: 'home', agents: [ledger] }, { installation: 'server', agents: [SHOP_CARD] }] } });
});

// ── own-organisation D4: agent tasks between member nodes, by the receiver's rules ───────────────────────────

/** An engine that starts no turn of its own: it keeps which shadow conversations would have run. */
function quietEngine(turns: string[]): MessagingEngine {
  return {
    liveTurn: async (_d, _c, _m, _t, key) => void turns.push(key),
    turnOn: () => undefined, noteInjection: () => {}, liveSession: () => undefined, sessionFor: async () => ({}) as ChatSession,
    isAsk: () => false, cancelKey: () => {}, closeSession: async () => {}, retireSession: async () => {}, hasKey: () => false,
  };
}
const OWEN_DM = 'dm:D0OWEN:caldora';
const SAM_DM = 'dm:D0SAM:shop';
const ask = (n: Member, slug: string, key: string, target: string, text = 'Which orders are late?') => n.svc.sendMessage({ slug, conversationKey: key }, { target, text }, `r-${text}`);
const outOf = (n: Member, id: string) => n.store.getOutTask(id);
const inTasks = (n: Member) => n.store.messagingTasks().in;

async function tasksMesh(o: { serverRules?: string[]; laptopRules?: string[] } = {}) {
  const sTurns: string[] = [];
  const lTurns: string[] = [];
  const w = await bluefinMesh({
    serverProjects: [proj('shop', 'bluefin', { messaging: { send: true, accept: ['owen-ops'] } } as Partial<ProjectConfig>)],
    laptopProjects: [proj('caldora', 'bluefin', { messaging: { send: true } } as Partial<ProjectConfig>)],
    server: { rules: o.serverRules ?? [], engine: quietEngine(sTurns) },
    laptop: { rules: o.laptopRules ?? [], engine: quietEngine(lTurns) },
  });
  return { ...w, sTurns, lTurns };
}

test("Scenario: One project's agent asks another's — server lets Bluefin's nodes open sessions in shop, and Owen's session on laptop asks server/shop: shop answers in a session of its own, though its accept list names nobody of laptop", async () => {
  const w = await tasksMesh({ serverRules: ['nodes:bluefin open project:shop'] });
  const r = ask(w.laptop, 'caldora', OWEN_DM, 'server/shop');
  assert.ok(r.ok, JSON.stringify(r));
  const id = (r as Any).data.taskId as string;
  assert.equal(outOf(w.laptop, id)!.org, 'bluefin', 'the task is asked in the sending project\'s organisation, and its record keeps it');
  await until(() => inTasks(w.server).length === 1);
  const t = inTasks(w.server)[0]!;
  assert.deepEqual([t.from, t.slug, t.org], ['laptop/caldora', 'shop', 'bluefin']);
  await until(() => w.sTurns.length === 1);
  assert.match(w.sTurns[0]!, /a2a:laptop:.*:shop$/);
  assert.equal(lines(w.server).length, 1, 'one record line for the open the rules decided');
});

test("Scenario: One project's agent asks another's — the same ask from server to laptop/caldora is refused until laptop lets shop's sessions open one there", async () => {
  const w = await tasksMesh({ serverRules: ['nodes:bluefin open project:shop'] });
  const first = ask(w.server, 'shop', SAM_DM, 'laptop/caldora', 'Is the stock in?');
  assert.ok(first.ok, JSON.stringify(first));
  const id = (first as Any).data.taskId as string;
  // The status as it came (the delivery into Sam's conversation then finds no chat driver here, which ends it otherwise).
  await until(() => outOf(w.server, id)!.last?.state === 'rejected');
  assert.equal(outOf(w.server, id)!.last?.text, 'not accepted');
  assert.deepEqual(inTasks(w.laptop), [], 'no task, no turn');
  const r = parseRule('project:server/shop open project:caldora', Q_NOW, 'UTC');
  assert.ok(!('error' in r));
  w.laptop.journal.allow({ ...r, since: Q_NOW - MIN, by: 'slack:U0OWEN' }, 'rule-shop');
  const again = ask(w.server, 'shop', SAM_DM, 'laptop/caldora', 'Is the stock in now?');
  const id2 = (again as Any).data.taskId as string;
  await until(() => inTasks(w.laptop).length === 1);
  assert.deepEqual([inTasks(w.laptop)[0]!.from, inTasks(w.laptop)[0]!.org], ['server/shop', 'bluefin']);
  assert.notEqual(outOf(w.server, id2)!.last?.state, 'rejected');
});

test('a task to a member node: its answer is taken only from that node in the task\'s organisation; a reload ends no member node\'s task', async () => {
  const w = await tasksMesh({ serverRules: ['nodes:bluefin open project:shop'] });
  const r = ask(w.laptop, 'caldora', OWEN_DM, 'server/shop');
  const id = (r as Any).data.taskId as string;
  await until(() => inTasks(w.server).length === 1);
  // A status from server/shop made in no organisation (as a pinned peer's would be) is not this task's.
  const status = (org?: string) => ({ seq: 9, env: { v: 2, id: newId(), from: 'server/shop', to: 'laptop/caldora', method: 'answer' as const, task: id }, payload: { domain: 'server', marks: {}, depth: 0, ...(org ? { org } : {}), message: { state: 'completed', timestamp: new Date(Q_NOW).toISOString(), message: { role: 'agent', parts: [{ kind: 'text', text: 'All on time.' }], messageId: 'm1', taskId: id } } } });
  const before = outOf(w.laptop, id)!.state;
  await w.laptop.svc.onDelivery(w.laptop.local, status() as Any);
  assert.equal(outOf(w.laptop, id)!.state, before, 'made in no organisation: ignored');
  // On server, a reload (the accept list names nobody of laptop) leaves the task as it is: the rules decide at each message.
  assert.deepEqual(w.server.svc.reload(), []);
  assert.equal(inTasks(w.server)[0]!.state === 'canceled', false);
  // Revoked: the next message of the task is refused by the rules.
  revokeOn(w.server, 'nodes:bluefin open project:shop');
  const t = inTasks(w.server)[0]!;
  w.server.store.patchInTask(t.origin, t.id, { state: 'input-required', awaitingInput: true });
  w.laptop.store.patchOutTask(id, { state: 'input-required' });
  const reply = w.laptop.svc.sendMessage({ slug: 'caldora', conversationKey: OWEN_DM }, { target: 'server/shop', text: 'And tomorrow?', taskId: id }, 'r-reply');
  assert.ok(reply.ok, JSON.stringify(reply));
  await until(() => inTasks(w.server)[0]!.state === 'failed');
  assert.equal(inTasks(w.server)[0]!.reason, 'not accepted');
});

test('Scenario: A local sending project — laptop and server both members of Bluefin, pinned; a task from the host project `notes` or from Bluefin\'s `caldora` goes as a pinned message (a pinned peer keeps its accept list, as before); to `vm`, a member not pinned, a project without the field asks in laptop\'s own organisation', () => {
  const sent: [Any, Any][] = [];
  const hub = { kind: 'hub', send: async (env: Any, p: Any) => (sent.push([env, p]), { routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: [], removed: [] }) };
  const nodes: MemberNodes = {
    orgs: () => [{ name: 'bluefin', id: BLUEFIN_ID, nodes: ['server'] }, { name: 'laptop', id: HARBOR_ID, nodes: ['vm'], own: true }],
    onAsk: () => {}, functions: async () => [],
  };
  const send = { send: true } as const;
  const h = harness([
    owenOps({ slug: 'notes', driver: 'host', repos: [], messaging: send } as Partial<ProjectConfig>),
    owenOps({ slug: 'caldora', organisation: 'bluefin', messaging: send } as Partial<ProjectConfig>),
    owenOps({ slug: 'ops', messaging: send }),
  ], { installation: 'laptop', hub, nodes, peers: { server: [{ sign: 'x', box: 'y' }] } });
  const from = (slug: string, target: string) => h.svc.sendMessage(h.tool(OWEN, slug), { target, text: 'q' }, `r-${slug}-${target}`);
  assert.ok(from('notes', 'server/shop').ok);
  assert.ok(from('caldora', 'server/shop').ok);
  assert.ok(from('ops', 'vm/clientsite').ok, 'vm is no pinned peer: a member node of laptop\'s own organisation, where ops is');
  const notesTo = from('notes', 'vm/clientsite');
  assert.equal(notesTo.ok, false, 'from the host project, vm is no known peer');
  assert.match((notesTo as Any).error, /^unknown installation "vm"; known: laptop, server/);
  assert.deepEqual(sent.map(([e, p]) => [e.from, e.to, p.org]), [['laptop/notes', 'server/shop', undefined], ['laptop/caldora', 'server/shop', undefined], ['laptop/ops', 'vm/clientsite', HARBOR_ID]]);
  const tasks = h.store.messagingTasks().out.map((t) => [t.slug, t.org]);
  assert.deepEqual(tasks.sort(), [['caldora', undefined], ['notes', undefined], ['ops', 'laptop']].sort());
});

test('the activity (topology-map D5): a held task, released by Send, is published as held, released, submitted; a dismissed one as released and canceled; names only', async () => {
  const bus = createActivity();
  const seen: Activity[] = [];
  bus.subscribe((x) => seen.push(x));
  const hub = { kind: 'hub', send: async () => ({ routed: true }), onDeliver: () => {}, ack: async () => {}, presence: () => ({ online: ['northwind'], removed: [] }) };
  const h = harness([owenOps(), caldora()], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub, activity: bus });
  h.store.setMarks(OWEN, { bluefin: ['bluefin'] });
  const r = send(h, 'northwind/ledger', 'Which orders failed today?');
  h.svc.release(data(r).taskId, 'U0OWEN');
  // Another conversation's held task, dismissed (a harness of its own: the same call would be served again).
  const h2 = harness([owenOps(), caldora()], { peers: { northwind: [{ sign: 'x', box: 'y' }] }, hub, activity: bus });
  h2.store.setMarks(OWEN, { bluefin: ['bluefin'] });
  h2.svc.dismiss(data(send(h2, 'northwind/ledger', 'and yesterday?')).taskId);
  await flush(10);
  assert.deepEqual(seen, [
    { kind: 'held', project: 'owen-ops' },
    { kind: 'held', project: 'owen-ops', released: true },
    { kind: 'task', from: 'owen-ops', to: 'northwind/ledger', state: 'submitted' },
    { kind: 'held', project: 'owen-ops' },
    { kind: 'held', project: 'owen-ops', released: true },
    { kind: 'task', from: 'owen-ops', to: 'northwind/ledger', state: 'canceled' },
  ]);
  assert.ok(!JSON.stringify(seen).includes('orders'), 'no text');
});

test('the activity: a task between local agents is published when sent and when its answer ends it, completed or failed (topology-map review)', async () => {
  const bus = createActivity();
  const seen: Activity[] = [];
  bus.subscribe((x) => x.kind === 'task' && seen.push(x));
  const h = harness([owenOps(), caldora()], { scripts: { caldora: () => 'Because of the deploy.' }, activity: bus });
  send(h, 'caldora', 'why did orders drop?');
  await flush(30);
  assert.deepEqual(seen, [
    { kind: 'task', from: 'owen-ops', to: 'caldora', state: 'submitted' },
    { kind: 'task', from: 'owen-ops', to: 'caldora', state: 'completed' },
  ]);
  seen.length = 0;
  const h2 = harness([owenOps(), caldora()], { scripts: { caldora: () => undefined }, activity: bus });
  send(h2, 'caldora', 'q');
  await flush(20);
  h2.svc.tick();
  await flush(20);
  h2.svc.tick();
  await flush(20);
  assert.deepEqual(seen.at(-1), { kind: 'task', from: 'owen-ops', to: 'caldora', state: 'failed' });
});
