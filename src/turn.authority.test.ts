// The per-call seam and the approval of a risky call (OpenSpec session-authority 5.1–5.3, design D5–D7), over the
// real turn engine and the real authority of a scratch installation shaped like the model's node `server`
// (openspec/model/aven.qnt: Mira its operator, Sam's session of `shop`, the routine r1's, `orders` risky). The routes
// are fakes that say when a call reached them; the session's script calls them as the CLI does. A test named after a
// story of openspec/model/stories.qnt has its steps and expectations.
import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { ChatAction, ChatDriver } from './chat/driver.js';
import { createActorGate } from './chat/core/gates.js';
import { createInteractions } from './chat/core/interactions.js';
import type { Config } from './config.js';
import type { HostRouter } from './hostrouter.js';
import { APPROVAL_MS, APPROVE, REFUSE, type HostServerRoute, type JsonRpc } from './hosttools.js';
import type { ProjectConfig, ProjectsRegistry } from './projects.js';
import { QueueJournal } from './queuejournal.js';
import type { NodeSettings } from './ruletable.js';
import { refusalText } from './turn.js';
import { resultOf, testNode, until, type NodeOpts, type TestNode } from './fixtures/turn/authority.js';

const SERVER: NodeSettings = { installation: 'server', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true };
const SHOP = {
  slug: 'shop', repos: ['Bluefin/shop'], mcp: [{ name: 'monitoring', url: 'https://observe.example/mcp' }],
  sources: { youtrack: { url: 'https://yt.example', projects: ['SH'] } }, tools: ['ledger', 'orders'],
} as ProjectConfig;
const REGISTRY = {
  projects: [SHOP],
  tools: [{ name: 'ledger', url: 'https://ledger.example/mcp', risky: false }, { name: 'orders', url: 'https://orders.example/mcp', risky: true }],
} as ProjectsRegistry;
const ROOT = '1733832000.1234';
const SAM = `thread:${ROOT}`; // the model's s2: Sam's session of shop
const ROUTINE = 'cron:r1:shop'; // the model's s7: the routine r1's session, nobody's
const RUN = '1733832000.7777'; // a run of r1: its turn runs in the thread of its parent message (routinerun.ts)
const R1 = { routine: { id: 'r1', label: '📋 the morning digest' } };
const SHADOW = `a2a:home:${'a'.repeat(24)}:shop`;
const at = '2026-12-01T10:00:00.000Z';
const STATE = {
  operators: [{ user: 'U0MIRA', by: 'U0MIRA', at }],
  chats: { [SAM]: { threadTs: SAM, slug: 'shop', owner: 'slack:U0SAM', updatedAt: at } },
  routines: { r1: { id: 'r1', slug: 'shop', channel: 'C0SHOP', cron: '0 9 * * 1-5', tz: 'UTC', spec: 'weekdays 9:00', prompt: 'the morning digest', enabled: true, createdBy: 'U0MIRA', createdAt: at } },
};

// The routes the router gives every session: `host` and `sources` (the bot's own, a derived rule covers each),
// `ledger` (plugged, no rule), `orders` (plugged and risky). Each says when a call reached it.
function world(o: Partial<NodeOpts> & { extra?: HostServerRoute[] } = {}): TestNode & { ran: JsonRpc[]; given: HostServerRoute[] } {
  const ran: JsonRpc[] = [];
  const given: HostServerRoute[] = [];
  const fake = (name: string, risky?: true): HostServerRoute => ({
    name,
    timeoutMs: 1000,
    ...(risky ? { risky } : {}),
    handle: async (m) => {
      if (m.method === 'tools/call') ran.push(m);
      if (m.id === undefined || m.id === null) return undefined;
      const result = m.method === 'tools/call' ? { content: [{ type: 'text', text: `${name} ran` }], isError: false } : m.method === 'tools/list' ? { tools: [{ name: 'f', inputSchema: { type: 'object' } }] } : {};
      return { jsonrpc: '2.0', id: m.id, result };
    },
  });
  const router = (): HostRouter => ({
    routesFor: () => {
      const r = [fake('host'), fake('sources'), fake('ledger'), fake('orders', true), ...(o.extra ?? [])];
      given.push(...r);
      return r;
    },
  });
  const node = testNode({ settings: SERVER, registry: structuredClone(REGISTRY), state: structuredClone(STATE), router, ...o });
  return Object.assign(node, { ran, given });
}

const calls = (w: TestNode) => w.lines().filter((l) => l.act === 'call').map((l) => ({ session: l.session, person: l.person ?? null, speaker: l.speaker ?? null, approver: l.approver ?? null, on: l.on, answer: l.answer, by: l.by ?? null }));
/** The `call` lines a refusal left: the thing, the answer and the reason. */
const refusals = (w: TestNode) => w.lines().filter((l) => l.act === 'call' && l.answer === 'refused').map((l) => [l.on, l.why ?? null]);
const asked = (w: TestNode) => w.posts.filter((p) => p.view.kind === 'question').length;
const refunded = { order: 'A-1001', amount: 12 };

afterEach(() => mock.timers.reset());

// ── 5.1 the seam ─────────────────────────────────────────────────────────────────────────────────────────────

test('the seam: an allowed call reaches the route, decided in the owner\'s name with the turn\'s speaker, one record line; the handshake and the list pass untouched and leave none', async () => {
  const w = world();
  const seen: unknown[] = [];
  await w.turn(SAM, SHOP, async (a) => {
    seen.push((await a.list('host')) as unknown);
    seen.push(resultOf(await a.call('host', 'brain_history', { query: 'refunds' })));
    return 'Done.';
  }, { asker: 'U0SAM', thread: ROOT });
  assert.deepEqual(seen[1], { text: 'host ran', isError: false });
  assert.equal(w.ran.length, 1);
  assert.deepEqual(w.ran[0]!.params, { name: 'brain_history', arguments: { query: 'refunds' } });
  assert.deepEqual(calls(w), [{ session: SAM, person: 'slack:U0SAM', speaker: 'slack:U0SAM', approver: null, on: 'tool:host', answer: 'done', by: 'project:shop call tool:host' }]);
  assert.equal(w.lines().length, 1, 'the list is no ask');
  const routes = w.routes(SAM);
  assert.deepEqual(routes.map((r) => [r.name, r.timeoutMs, r.risky ?? false]), [['host', 1000, false], ['sources', 1000, false], ['ledger', 1000, false], ['orders', 1000, true]], 'names, timeouts and marks as the router gave them');
});

test('Scenario: A served tool — a session of `shop` calls a `sources` tool: the bot checks the call before it runs it, and records it', async () => {
  const w = world();
  let out: unknown;
  await w.turn(SAM, SHOP, async (a) => ((out = resultOf(await a.call('sources', 'search', { query: 'refund' }))), 'Done.'), { asker: 'U0SAM', thread: ROOT });
  assert.deepEqual(out, { text: 'sources ran', isError: false });
  assert.deepEqual(calls(w), [{ session: SAM, person: 'slack:U0SAM', speaker: 'slack:U0SAM', approver: null, on: 'tool:sources', answer: 'done', by: 'project:shop call tool:sources' }]);
});

test('without the authority the session gets the very routes the router gave, and nothing is checked or recorded', async () => {
  const w = world({ noRules: true });
  let out: unknown;
  await w.turn(SAM, SHOP, async (a) => ((out = resultOf(await a.call('ledger', 'f'))), 'Done.'), { asker: 'U0NORA', thread: ROOT });
  assert.deepEqual(out, { text: 'ledger ran', isError: false });
  assert.deepEqual([...w.routes(SAM)], w.given, 'the same objects');
  assert.deepEqual(w.lines(), []);
});

test('a plugged tool\'s route is never served past the seam: a router that has the tool server where the engine has no authority loses its plugged routes, and keeps the rest', async () => {
  const plugged: HostServerRoute = { name: 'notes', plugged: true, handle: () => assert.fail('a plugged route served without the seam') };
  const w = world({ noRules: true, extra: [plugged] });
  await w.turn(SAM, SHOP, async () => 'Done.', { asker: 'U0SAM', thread: ROOT });
  assert.deepEqual(w.routes(SAM).map((r) => r.name), ['host', 'sources', 'ledger', 'orders']);
  assert.ok(w.routes(SAM).every((r) => w.given.includes(r)), 'the others as the router gave them');
});

test('refused: a plugged tool no rule covers is a tool error naming the reason, recorded; the route never sees the call — and the operator\'s own session passes', async () => {
  const w = world();
  const out: unknown[] = [];
  await w.turn(SAM, SHOP, async (a) => (out.push(resultOf(await a.call('ledger', 'post', { amount: 3 }))), 'Done.'), { asker: 'U0SAM', thread: ROOT });
  assert.deepEqual(out, [{ text: "not allowed: no rule lets this session call `tool:ledger`. One of this node's operators can allow it: `allow project:shop call tool:ledger` lets every session of `shop` call it", isError: true }]);
  assert.equal(w.ran.length, 0);
  await w.turn('thread:1733832000.5555', SHOP, async (a) => (out.push(resultOf(await a.call('ledger', 'post'))), 'Done.'), { asker: 'U0MIRA', thread: '1733832000.5555' });
  assert.deepEqual(out[1], { text: 'ledger ran', isError: false });
  assert.deepEqual(calls(w).map((c) => [c.person, c.on, c.answer, c.by]), [['slack:U0SAM', 'tool:ledger', 'refused', null], ['slack:U0MIRA', 'tool:ledger', 'done', 'owner']], 'the node\'s operator owns its tools');
  assert.equal(w.lines()[0]!.why, 'no rule lets this session call `tool:ledger`');
});

test('a speaker who may no longer write: Nora wrote in Sam\'s thread while everybody could drive; restricted since, her turn\'s call is refused', async () => {
  const w = world();
  let out: unknown;
  await w.turn(SAM, SHOP, async (a) => {
    w.store.setTeamAccess('T0BLUEFIN', { mode: 'allowlist', users: ['U0SAM', 'U0MIRA'], admins: [] });
    out = resultOf(await a.call('host', 'brain_history'));
    return 'Done.';
  }, { asker: 'U0NORA', thread: ROOT });
  assert.deepEqual(out, { text: 'not allowed: slack:U0NORA may not write into this session', isError: true });
  assert.equal(w.ran.length, 0);
  assert.deepEqual(calls(w).map((c) => [c.person, c.speaker, c.answer]), [['slack:U0SAM', 'slack:U0NORA', 'refused']], 'in the owner\'s name, the speaker recorded');
});

test('unshareTest — Sam let Nora write into his session and revoked it while a turn she started runs: its next call is refused', async () => {
  const w = world();
  w.store.setTeamAccess('T0BLUEFIN', { mode: 'allowlist', users: ['U0SAM', 'U0MIRA'], admins: [] }); // only a rule lets Nora in
  w.allow('slack:U0SAM', `slack:U0NORA write session:${SAM}`);
  const out: unknown[] = [];
  await w.turn(SAM, SHOP, async (a) => {
    out.push(resultOf(await a.call('sources', 'search')));
    w.revoke('slack:U0SAM', `slack:U0NORA write session:${SAM}`);
    out.push(resultOf(await a.call('sources', 'search')));
    return 'Done.';
  }, { asker: 'U0NORA', thread: ROOT });
  assert.deepEqual(out, [{ text: 'sources ran', isError: false }, { text: 'not allowed: slack:U0NORA may not write into this session', isError: true }]);
  assert.equal(w.ran.length, 1);
});

test('operatorJoinsTest — Sam let Mira write into his session and approve for it; she makes it call `sources`: asked in Sam\'s name, recorded with Mira as speaker', async () => {
  const w = world();
  w.allow('slack:U0SAM', `slack:U0MIRA write session:${SAM}`);
  w.allow('slack:U0SAM', `slack:U0MIRA approve session:${SAM}`);
  let out: unknown;
  await w.turn(SAM, SHOP, async (a) => ((out = resultOf(await a.call('sources', 'search'))), 'Done.'), { asker: 'U0MIRA', thread: ROOT });
  assert.deepEqual(out, { text: 'sources ran', isError: false });
  assert.deepEqual(calls(w), [{ session: SAM, person: 'slack:U0SAM', speaker: 'slack:U0MIRA', approver: null, on: 'tool:sources', answer: 'done', by: 'project:shop call tool:sources' }]);
});

test('operatorJoinsNoRightsTest — only Mira, the node\'s operator, may call `orders`; she speaks in Sam\'s session and makes it call `orders`: refused, at once, and nobody is asked to approve', async () => {
  const w = world();
  w.allow('slack:U0SAM', `slack:U0MIRA write session:${SAM}`);
  w.allow('slack:U0SAM', `slack:U0MIRA approve session:${SAM}`);
  let out: unknown;
  await w.turn(SAM, SHOP, async (a) => ((out = resultOf(await a.call('orders', 'refund', refunded))), 'Done.'), { asker: 'U0MIRA', thread: ROOT });
  assert.deepEqual(out, { text: "not allowed: no rule lets this session call `tool:orders`. One of this node's operators can allow it: `allow project:shop call tool:orders` lets every session of `shop` call it", isError: true });
  assert.equal(asked(w), 0);
  assert.equal(w.ran.length, 0);
  assert.deepEqual(calls(w), [{ session: SAM, person: 'slack:U0SAM', speaker: 'slack:U0MIRA', approver: null, on: 'tool:orders', answer: 'refused', by: null }]);
});

test('noSpeakerOnlyInARoutineTest: a turn with no speaker in an owned session is refused', async () => {
  const w = world();
  let out: unknown;
  await w.turn(SAM, SHOP, async (a) => ((out = resultOf(await a.call('host', 'brain_history'))), 'Done.'), { thread: ROOT });
  assert.deepEqual(out, { text: 'not allowed: nobody speaks in this turn, and only a session nobody owns acts with nobody speaking', isError: true });
  assert.equal(w.ran.length, 0);
});

test('routineIsNobodyTest — with `project:shop call tool:sources` revoked, a run of the routine r1 calls `sources`: refused, though the node\'s operator set the routine up; with `session:cron:r1:shop call tool:sources` written it is taken, with no person and no speaker', async () => {
  const w = world();
  w.revoke('slack:U0MIRA', 'project:shop call tool:sources');
  const out: unknown[] = [];
  await w.turn(`thread:${RUN}`, SHOP, async (a) => (out.push(resultOf(await a.call('sources', 'search'))), 'Done.'), { thread: RUN, opts: R1 });
  assert.deepEqual(out[0], { text: "not allowed: no rule lets this session call `tool:sources`. One of this node's operators can allow it: `allow project:shop call tool:sources` lets every session of `shop` call it", isError: true });
  w.allow('slack:U0MIRA', `session:${ROUTINE} call tool:sources`);
  await w.turn('thread:1733832000.7778', SHOP, async (a) => (out.push(resultOf(await a.call('sources', 'search'))), 'Done.'), { thread: '1733832000.7778', opts: R1 });
  assert.deepEqual(out[1], { text: 'sources ran', isError: false });
  assert.deepEqual(calls(w).map((c) => [c.session, c.person, c.speaker, c.answer, c.by]), [
    [ROUTINE, null, null, 'refused', null],
    [ROUTINE, null, null, 'done', `session:${ROUTINE} call tool:sources`],
  ], 'every run is the routine\'s session, in whatever thread it runs');
});

test('notPluggedInTest / Taken out while a session runs — a reload takes the tools out of `shop` while Sam\'s session is open: its calls read `not plugged in`, the risky one with nobody asked', async () => {
  const w = world();
  w.allow('slack:U0MIRA', 'project:shop call tool:ledger');
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  const out: unknown[] = [];
  await w.turn(SAM, SHOP, async (a) => {
    out.push(resultOf(await a.call('ledger', 'post')));
    w.reg.current = { ...w.reg.current, projects: [{ ...SHOP, tools: [] }] }; // `/aven reload`
    out.push(resultOf(await a.call('ledger', 'post')));
    out.push(resultOf(await a.call('orders', 'refund', refunded)));
    return 'Done.';
  }, { asker: 'U0SAM', thread: ROOT });
  assert.deepEqual(out, [
    { text: 'ledger ran', isError: false },
    { text: 'not plugged in: `tool:ledger` is not plugged into `project:shop`', isError: true },
    { text: 'not plugged in: `tool:orders` is not plugged into `project:shop`', isError: true },
  ]);
  assert.equal(asked(w), 0, 'nobody asked to approve a call the node refuses anyway');
  assert.deepEqual(calls(w).map((c) => [c.on, c.answer]), [['tool:ledger', 'done'], ['tool:ledger', 'refused'], ['tool:orders', 'refused']]);
});

test('Marked risky while a session runs — a reload marks `ledger` risky while Sam\'s session is open: its call is refused with what helps (a new conversation waits for the approval), nobody is asked, one record line', async () => {
  const w = world();
  w.allow('slack:U0MIRA', 'project:shop call tool:ledger');
  const out: unknown[] = [];
  await w.turn(SAM, SHOP, async (a) => {
    out.push(resultOf(await a.call('ledger', 'post')));
    w.reg.current = { ...w.reg.current, tools: w.reg.current.tools!.map((x) => (x.name === 'ledger' ? { ...x, risky: true } : x)) }; // a hand edit and `/aven reload`
    out.push(resultOf(await a.call('ledger', 'post')));
    return 'Done.';
  }, { asker: 'U0SAM', thread: ROOT });
  assert.deepEqual(out, [
    { text: 'ledger ran', isError: false },
    { text: 'not approved: `tool:ledger` waits for an approval since this conversation started; start a new conversation to call it', isError: true },
  ]);
  assert.equal(asked(w), 0, 'this session\'s route has no time for an approval: nobody is asked');
  assert.equal(w.ran.length, 1, 'and the call does not run');
  assert.deepEqual(calls(w).map((c) => [c.on, c.answer]), [['tool:ledger', 'done'], ['tool:ledger', 'refused']]);
});

test('a call the CLI makes on its own after the turn settled (a background task\'s result) continues that turn: Sam\'s session, Sam speaking', async () => {
  const w = world();
  let agent!: Parameters<Parameters<TestNode['turn']>[2]>[0];
  await w.turn(SAM, SHOP, async (a) => ((agent = a), 'Done.'), { asker: 'U0SAM', thread: ROOT });
  assert.equal(w.engine.turnOn(SAM), undefined, 'no turn runs');
  assert.deepEqual(resultOf(await agent.call('sources', 'search')), { text: 'sources ran', isError: false });
  assert.deepEqual(calls(w).map((c) => [c.session, c.person, c.speaker, c.answer]), [[SAM, 'slack:U0SAM', 'slack:U0SAM', 'done']]);
});

test('/aven <question> (the one-off answer): its call is checked with the person the key names as speaker; a risky one is refused at once, there is no conversation to ask in', async () => {
  const w = world();
  const key = 'cmd:U0SAM:shop';
  w.allow('slack:U0MIRA', 'project:shop call tool:orders');
  const out: unknown[] = [];
  await w.ask(key, SHOP, async (a) => {
    out.push(resultOf(await a.call('sources', 'search')));
    out.push(resultOf(await a.call('orders', 'refund', refunded)));
    return 'Done.';
  });
  assert.deepEqual(out, [
    { text: 'sources ran', isError: false },
    { text: 'not approved: `orders` waits for an approval, and this session has no conversation where somebody could give it', isError: true },
  ]);
  assert.deepEqual(calls(w).map((c) => [c.session, c.person, c.speaker, c.on, c.answer]), [[key, 'slack:U0SAM', 'slack:U0SAM', 'tool:sources', 'done'], [key, 'slack:U0SAM', 'slack:U0SAM', 'tool:orders', 'refused']]);
  assert.equal(asked(w), 0);
});

test('a queued turn replayed after a restart is its speaker\'s turn at the seam: Mira\'s line of the queue, in Sam\'s thread', async () => {
  const w = world();
  new QueueJournal(join(w.dir, 'queue.jsonl')).add({ turnId: 't0-1', key: SAM, slug: 'shop', channel: 'C0SHOP', statusTs: '1733832000.000900', threadTs: ROOT, question: 'and the refunds?', plain: true, speaker: 'U0MIRA' });
  let out: unknown;
  w.script(async (a) => ((out = resultOf(await a.call('sources', 'search'))), 'Done.'));
  w.engine.resumeQueuedTurns(() => w.driver, new Map());
  await until(() => calls(w).length > 0, 'the replay called');
  assert.deepEqual(out, { text: 'sources ran', isError: false });
  assert.deepEqual(calls(w).map((c) => [c.session, c.person, c.speaker, c.answer]), [[SAM, 'slack:U0SAM', 'slack:U0MIRA', 'done']]);
});

test('refusalText: the reason\'s kind first (shared-tools D10)', () => {
  assert.equal(refusalText('`tool:notes` is not plugged into `project:caldora`'), 'not plugged in: `tool:notes` is not plugged into `project:caldora`');
  assert.equal(refusalText('`tool:orders` is risky, and nobody approved the call'), 'not approved: `tool:orders` is risky, and nobody approved the call');
  assert.equal(refusalText('no rule lets this session call `tool:notes`'), 'not allowed: no rule lets this session call `tool:notes`');
});

// ── 5.2 risky calls: what the approval shows ─────────────────────────────────────────────────────────────────

/** Sam's turn calls `orders` `refund` with `args`; `press` runs once the approval is up. */
async function samCallsOrders(w: TestNode & { ran: JsonRpc[] }, args: unknown, press: (qid: string) => Promise<void> | void): Promise<{ text: string; isError: boolean }> {
  let out!: { text: string; isError: boolean };
  const turn = w.turn(SAM, SHOP, async (a) => ((out = resultOf(await a.call('orders', 'refund', args))), 'Done.'), { asker: 'U0SAM', thread: ROOT });
  const qid = await w.question();
  await press(qid);
  await turn;
  return out;
}

test('Scenario: What Sam is shown — the approval in the thread names `orders`, `refund` and both arguments as they will be sent, and *Approve* sends exactly those', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  const out = await samCallsOrders(w, refunded, (qid) => {
    const posted = w.posts.find((p) => p.view.kind === 'question')!;
    assert.deepEqual(posted.to, { conv: 'C0SHOP', thread: ROOT }, 'in the turn\'s thread');
    const v = posted.view as Extract<typeof posted.view, { kind: 'question' }>;
    assert.equal(v.qid, qid);
    assert.equal(v.questions.length, 1);
    const q = v.questions[0]!;
    assert.ok(q.question.includes('`orders`') && q.question.includes('`"refund"`') && q.question.includes('`{"order":"A-1001","amount":12}`'), q.question);
    assert.deepEqual(q.options.map((x) => x.label), [APPROVE, REFUSE]);
    assert.equal(w.ran.length, 0, 'held until approved');
    assert.deepEqual(w.engine.questions.answerApproval!(qid, 'slack:U0SAM', 0), { ok: true });
  });
  assert.deepEqual(out, { text: 'orders ran', isError: false });
  assert.deepEqual(w.ran.map((m) => m.params), [{ name: 'refund', arguments: refunded }], 'exactly what was shown');
  const done = w.updates.find((u) => u.view.kind === 'question' && u.view.done);
  assert.ok(done, 'the card shows the answer');
});

test('Scenario: Too long to show — the call is refused saying so, nobody is asked, and the refusal is recorded', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  let out: unknown;
  await w.turn(SAM, SHOP, async (a) => ((out = resultOf(await a.call('orders', 'refund', { note: 'x'.repeat(3000) }))), 'Done.'), { asker: 'U0SAM', thread: ROOT });
  const why = 'not approved: the call is too long to show whole in an approval, and nothing is approved unseen';
  assert.deepEqual(out, { text: why, isError: true });
  assert.equal(asked(w), 0, 'nobody asked');
  assert.equal(w.ran.length, 0);
  assert.deepEqual(refusals(w), [['tool:orders', why]]);
});

test('a risky call the node refuses anyway posts no approval: no rule covers the session, or its speaker may not write — refused at once, one record line', async () => {
  const w = world();
  let out: unknown;
  await w.turn(SAM, SHOP, async (a) => ((out = resultOf(await a.call('orders', 'refund', refunded))), 'Done.'), { asker: 'U0SAM', thread: ROOT });
  assert.deepEqual(out, { text: "not allowed: no rule lets this session call `tool:orders`. One of this node's operators can allow it: `allow project:shop call tool:orders` lets every session of `shop` call it", isError: true });
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  w.store.setTeamAccess('T0BLUEFIN', { mode: 'allowlist', users: ['U0SAM', 'U0MIRA'], admins: [] });
  await w.turn(SAM, SHOP, async (a) => ((out = resultOf(await a.call('orders', 'refund', refunded))), 'Done.'), { asker: 'U0NORA', thread: ROOT });
  assert.deepEqual(out, { text: 'not allowed: slack:U0NORA may not write into this session', isError: true });
  assert.equal(asked(w), 0);
  assert.deepEqual(refusals(w), [['tool:orders', 'no rule lets this session call `tool:orders`'], ['tool:orders', 'slack:U0NORA may not write into this session']]);
});

// ── 5.3 the approval: each scenario of "A risky call waits for an approval" ───────────────────────────────────

test('Scenario: The owner approves — the call runs and the record names Sam as approver', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  const out = await samCallsOrders(w, refunded, (qid) => void assert.deepEqual(w.engine.questions.answerApproval!(qid, 'slack:U0SAM', 0), { ok: true }));
  assert.deepEqual(out, { text: 'orders ran', isError: false });
  assert.deepEqual(calls(w), [{ session: SAM, person: 'slack:U0SAM', speaker: 'slack:U0SAM', approver: 'slack:U0SAM', on: 'tool:orders', answer: 'done', by: `session:${SAM} call tool:orders` }]);
  assert.deepEqual(w.lines().filter((l) => l.act === 'approve').map((l) => [l.person, l.on, l.answer, l.via]), [['slack:U0SAM', `session:${SAM}`, 'done', 'chat']], 'pressing the button is an `approve` ask, recorded');
});

test('Scenario: A neighbour presses the button (approvalNeedsARightTest) — Owen, who may write into Sam\'s session but not approve for it, is told so and the call keeps waiting; Sam refuses: it never runs, and the refusal is recorded', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`); // grantOrders
  const out = await samCallsOrders(w, refunded, async (qid) => {
    const r = w.engine.questions.answerApproval!(qid, 'slack:U0OWEN', 0);
    assert.equal(r?.ok, false);
    assert.match((r as { why: string }).why, /may not approve calls for this session/);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(await w.question(), qid, 'still waiting');
    assert.equal(w.ran.length, 0);
    assert.deepEqual(w.engine.questions.answerApproval!(qid, 'slack:U0SAM', 1), { ok: true }, 'Sam refuses');
  });
  assert.deepEqual(out, { text: 'not approved: slack:U0SAM refused the call', isError: true });
  assert.equal(w.ran.length, 0);
  assert.deepEqual(calls(w), [{ session: SAM, person: 'slack:U0SAM', speaker: 'slack:U0SAM', approver: null, on: 'tool:orders', answer: 'refused', by: null }], 'one line for the refused call');
  assert.deepEqual(refusals(w), [['tool:orders', 'not approved: slack:U0SAM refused the call']]);
  assert.deepEqual(w.lines().filter((l) => l.act === 'approve').map((l) => [l.person, l.answer]), [['slack:U0OWEN', 'refused'], ['slack:U0SAM', 'done']]);
});

test('the buttons through the chat (answer_q): Owen\'s press is answered to him alone and changes nothing; Sam\'s approves, and the call runs', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  const core = createInteractions({
    cfg: {} as Config, store: w.store, reg: w.reg, engine: w.engine, homeTeamId: 'T0BLUEFIN',
    servedTenant: (t) => t === 'T0BLUEFIN', actor: createActorGate(w.store, 'T0BLUEFIN'), prefixFor: () => 'aven-', rules: { surface: 'slack' },
  });
  const replies: unknown[] = [];
  const chat = { ...w.driver, reply: async (_a: unknown, v: unknown) => void replies.push(v) } as unknown as ChatDriver;
  const press = (user: string, qid: string, oi: number): ChatAction => ({
    id: 'answer_q', value: JSON.stringify({ qid, qi: 0, oi }), actor: { tenant: 'T0BLUEFIN', user }, where: { conv: 'C0SHOP' }, msg: { conv: 'C0SHOP', id: '1733832000.000001' }, canDialog: true, ctx: undefined,
  });
  const out = await samCallsOrders(w, refunded, async (qid) => {
    await core.actions.answer_q!(press('U0OWEN', qid, 0), chat);
    assert.equal(replies.length, 1);
    assert.match(JSON.stringify(replies[0]), /may not approve calls for this session/);
    assert.equal(w.ran.length, 0);
    assert.equal(await w.question(), qid, 'still waiting');
    await core.actions.answer_q!(press('U0SAM', qid, 0), chat);
  });
  assert.deepEqual(out, { text: 'orders ran', isError: false });
  assert.equal(replies.length, 1, 'nothing said to Sam: the card shows it');
  assert.equal(calls(w).at(-1)!.approver, 'slack:U0SAM');
});

test('Scenario: A tool\'s own hint — a tool the holder marked risky that describes itself as read-only still waits for an approval', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  let listed: unknown;
  const out = await samCallsOrders(w, {}, async (qid) => {
    assert.equal(w.ran.length, 0, 'waiting, whatever it says of itself');
    w.engine.questions.answerApproval!(qid, 'slack:U0SAM', 0);
  });
  await w.turn(SAM, SHOP, async (a) => ((listed = await a.list('orders')), 'Done.'), { asker: 'U0SAM', thread: ROOT });
  assert.ok(listed);
  assert.deepEqual(out, { text: 'orders ran', isError: false });
  // The route's mark is the holder's definition (hostrouter.test.ts: a server whose functions say `readOnlyHint`).
  assert.equal(w.routes(SAM).find((r) => r.name === 'orders')!.risky, true);
});

test('routineTest — a run of r1 (its turn in the thread of its parent message) is the session `cron:r1:shop`: it has what the project\'s sessions have; its risky call waits in the routine\'s channel until Mira, whom a rule lets approve for it, approves; recorded with no person and Mira as approver; without that rule nobody may approve it', async () => {
  const w = world();
  // call("s7", "monitoring", "", ""): the project's rule — here the bot's own `host`, derived for every session of shop
  let first: unknown;
  await w.turn(`thread:${RUN}`, SHOP, async (a) => ((first = resultOf(await a.call('host', 'brain_history'))), 'Done.'), { thread: RUN, opts: R1 });
  assert.deepEqual(first, { text: 'host ran', isError: false });
  assert.deepEqual(calls(w), [{ session: ROUTINE, person: null, speaker: null, approver: null, on: 'tool:host', answer: 'done', by: 'project:shop call tool:host' }]);
  w.allow('slack:U0MIRA', `session:${ROUTINE} call tool:orders`);
  let out: unknown;
  const turn = w.turn(`thread:${RUN}`, SHOP, async (a) => ((out = resultOf(await a.call('orders', 'refund', refunded))), 'Done.'), { thread: RUN, opts: R1 });
  const qid = await w.question();
  assert.deepEqual(w.posts.find((p) => p.view.kind === 'question')!.to, { conv: 'C0SHOP', thread: RUN }, 'in the routine\'s channel, in its run\'s thread');
  for (const who of ['slack:U0MIRA', 'slack:U0SAM']) assert.equal(w.engine.questions.answerApproval!(qid, who, 0)?.ok, false, `${who}: no rule lets anybody approve for it yet`);
  w.allow('slack:U0MIRA', `slack:U0MIRA approve session:${ROUTINE}`);
  assert.deepEqual(w.engine.questions.answerApproval!(qid, 'slack:U0MIRA', 0), { ok: true });
  await turn;
  assert.deepEqual(out, { text: 'orders ran', isError: false });
  assert.deepEqual(calls(w).at(-1), { session: ROUTINE, person: null, speaker: null, approver: 'slack:U0MIRA', on: 'tool:orders', answer: 'done', by: `session:${ROUTINE} call tool:orders` });
  assert.deepEqual(w.lines().filter((l) => l.act === 'approve').map((l) => [l.person, l.on, l.answer]), [
    ['slack:U0MIRA', `session:${ROUTINE}`, 'refused'], ['slack:U0SAM', `session:${ROUTINE}`, 'refused'], ['slack:U0MIRA', `session:${ROUTINE}`, 'done'],
  ]);
});

test('Scenario: No conversation — a session answering another agent\'s task calls a risky tool: refused at once, nobody asked, recorded', async () => {
  const w = world();
  w.allow('slack:U0MIRA', 'project:shop call tool:orders');
  let out: unknown;
  await w.turn(SHADOW, SHOP, async (a) => ((out = resultOf(await a.call('orders', 'refund', refunded))), 'Done.'), { opts: { onQuestion: async () => ({}) } });
  const why = 'not approved: `orders` waits for an approval, and this session has no conversation where somebody could give it';
  assert.deepEqual(out, { text: why, isError: true });
  assert.equal(asked(w), 0);
  assert.equal(w.ran.length, 0);
  assert.deepEqual(refusals(w), [['tool:orders', why]]);
});

test('after 10 minutes nobody approved: refused, the card says so, the refusal is recorded, and a press after that changes nothing', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  mock.timers.enable({ apis: ['setTimeout'] });
  let late = '';
  const out = await samCallsOrders(w, refunded, async (qid) => {
    late = qid;
    mock.timers.tick(APPROVAL_MS - 1);
    await new Promise((r) => setImmediate(r));
    assert.equal(w.updates.some((u) => u.view.kind === 'text' && u.view.text.startsWith('⌛ Not approved')), false, 'still waiting a millisecond before');
    mock.timers.tick(1);
  });
  assert.deepEqual(out, { text: 'not approved: nobody approved the call within 10 minutes', isError: true });
  assert.ok(w.updates.some((u) => u.view.kind === 'text' && u.view.text === '⌛ Not approved within 10 minutes'));
  assert.equal(w.ran.length, 0);
  assert.deepEqual(refusals(w), [['tool:orders', 'not approved: nobody approved the call within 10 minutes']]);
  assert.equal(w.engine.questions.answerApproval!(late, 'slack:U0SAM', 0), undefined, 'no approval waits under that id');
  assert.equal(w.engine.questions.isCompleted(late), true, 'a late click is a no-op, not an "expired" card');
  assert.equal(w.ran.length, 0);
});

test('pressed twice: the second press answers nothing, and the call ran once', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  let id = '';
  await samCallsOrders(w, refunded, (qid) => {
    id = qid;
    assert.deepEqual(w.engine.questions.answerApproval!(qid, 'slack:U0SAM', 0), { ok: true });
  });
  assert.equal(w.engine.questions.answerApproval!(id, 'slack:U0SAM', 0), undefined);
  assert.equal(w.engine.questions.isCompleted(id), true);
  assert.equal(w.ran.length, 1);
});

test('a canceled turn answers its waiting call "not approved", recorded', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  const out = await samCallsOrders(w, refunded, () => void w.engine.cancel(w.engine.turnOn(SAM)!.turnId));
  assert.deepEqual(out, { text: 'not approved: the turn was canceled', isError: true });
  assert.equal(w.ran.length, 0);
  assert.deepEqual(refusals(w), [['tool:orders', 'not approved: the turn was canceled']]);
});

test('a turn that ends while its call waits answers it "not approved", the card says the question closed, recorded', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  let out: unknown;
  await w.turn(SAM, SHOP, async (a) => {
    void a.call('orders', 'refund', refunded).then((m) => (out = resultOf(m)));
    await w.question();
    return 'Done.'; // the turn ends with the call still waiting
  }, { asker: 'U0SAM', thread: ROOT });
  await until(() => out !== undefined, 'the call answered');
  assert.deepEqual(out, { text: 'not approved: the turn ended before anybody approved the call', isError: true });
  assert.ok(w.updates.some((u) => u.view.kind === 'text' && u.view.text === '⌛ Question closed'));
  assert.equal(w.ran.length, 0);
  assert.deepEqual(refusals(w), [['tool:orders', 'not approved: the turn ended before anybody approved the call']]);
});

test('after a restart the pending call is answered "not approved", recorded: the recovered turn has no conversation to ask in', async () => {
  let out: unknown;
  const w = world({
    state: {
      ...structuredClone(STATE),
      chats: {
        [SAM]: {
          threadTs: SAM, slug: 'shop', owner: 'slack:U0SAM', updatedAt: at, sessionId: 's1', sessionKey: 'claude-sess-1-1', cmdId: '41',
          inflight: { channel: 'C0SHOP', statusTs: '1733832000.000601', msgThreadTs: ROOT, startedAt: '2026-12-10T09:00:00.000Z', speaker: 'U0SAM' },
        },
      },
    },
    // The reattach serves the call the old bot never answered (claudeSession.ts adoptInflight) through the routes.
    adopt: async (a) => ((out = resultOf(await a.call('orders', 'refund', refunded))), { ok: true, status: 'ok', text: 'Recovered.' }),
  });
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  await w.engine.resumeInflightTurns(() => w.driver).get(SAM);
  const why = 'not approved: `orders` waits for an approval, and this session has no conversation where somebody could give it';
  assert.deepEqual(out, { text: why, isError: true });
  assert.equal(asked(w), 0);
  assert.equal(w.ran.length, 0);
  assert.deepEqual(calls(w).map((c) => [c.person, c.speaker, c.answer]), [['slack:U0SAM', 'slack:U0SAM', 'refused']]);
  assert.deepEqual(refusals(w), [['tool:orders', why]]);
});

test('a card from before a restart answers nothing a later bot asks: every approval has an id no other process repeats', async () => {
  const before = world();
  const after = world();
  for (const w of [before, after]) w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  let old = '';
  await samCallsOrders(before, { order: 'A-1', amount: 5 }, (qid) => {
    old = qid;
    before.engine.questions.answerApproval!(qid, 'slack:U0SAM', 1);
  });
  const out = await samCallsOrders(after, { order: 'B-9', amount: 900 }, async (qid) => {
    assert.notEqual(qid, old);
    assert.equal(after.engine.questions.answerApproval!(old, 'slack:U0SAM', 0), undefined, 'the old card\'s press reaches no approval');
    assert.equal(after.ran.length, 0);
    after.engine.questions.answerApproval!(qid, 'slack:U0SAM', 1);
  });
  assert.deepEqual(out, { text: 'not approved: slack:U0SAM refused the call', isError: true });
  assert.equal(after.ran.length, 0);
});

test('two risky calls at once in one session: each waits for its own approval, and each answer sends exactly its call', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  let out: unknown[] = [];
  const turn = w.turn(SAM, SHOP, async (a) => {
    out = (await Promise.all([a.call('orders', 'refund', { order: 'A-1' }), a.call('orders', 'refund', { order: 'B-2' })])).map(resultOf);
    return 'Done.';
  }, { asker: 'U0SAM', thread: ROOT });
  const [first, second] = await w.questions(2);
  const shown = (qid: string) => (w.posts.find((p) => p.view.kind === 'question' && p.view.qid === qid)!.view as { questions: { question: string }[] }).questions[0]!.question;
  assert.match(shown(first!), /A-1/);
  assert.match(shown(second!), /B-2/);
  assert.deepEqual(w.engine.questions.answerApproval!(second!, 'slack:U0SAM', 0), { ok: true });
  await until(() => w.ran.length === 1, 'the second ran');
  assert.equal(await w.question(), first, 'the first still waits');
  assert.deepEqual(w.engine.questions.answerApproval!(first!, 'slack:U0SAM', 1), { ok: true });
  await turn;
  assert.deepEqual(out, [{ text: 'not approved: slack:U0SAM refused the call', isError: true }, { text: 'orders ran', isError: false }]);
  assert.deepEqual(w.ran.map((m) => m.params), [{ name: 'refund', arguments: { order: 'B-2' } }]);
});

test('the agent questions\' path never finds an approval: `get` has none, the card is not marked expired, and the call keeps waiting for somebody who may approve', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  const out = await samCallsOrders(w, refunded, async (qid) => {
    assert.equal(w.engine.questions.get(qid), undefined);
    assert.equal(w.engine.questions.isCompleted(qid), true);
    await new Promise((r) => setImmediate(r));
    assert.equal(await w.question(), qid, 'still waiting');
    w.engine.questions.answerApproval!(qid, 'slack:U0SAM', 0);
  });
  assert.deepEqual(out, { text: 'orders ran', isError: false });
});

test('answerApproval: none for a question that is the agent\'s own; an option that is none is refused', async () => {
  const w = world();
  w.allow('slack:U0MIRA', `session:${SAM} call tool:orders`);
  assert.equal(w.engine.questions.answerApproval!('q999', 'slack:U0SAM', 0), undefined);
  await samCallsOrders(w, refunded, (qid) => {
    assert.equal(w.engine.questions.answerApproval!(qid, 'slack:U0SAM', 7)?.ok, false);
    w.engine.questions.answerApproval!(qid, 'slack:U0SAM', 1);
  });
});
