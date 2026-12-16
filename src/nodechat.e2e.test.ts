// A conversation between two nodes, end to end (OpenSpec node-chat): the nodes of src/fixtures/controlplane/nodes.ts in
// one process, each composed as the bot composes itself, their organisation made and joined by the real `aven org`,
// every ask sealed, proved and decided by the node that receives it. What stands in for the hub and the sandbox is
// said at the head of that file. The pages over the same copy are src/chat/web/far.test.ts.
//
// The cast: `server` (Slack; Mira its operator) holds Bluefin's `shop` and Harbor's `clientsite`; `laptop` and `vm` are
// in Bluefin and have a web chat each. Bluefin names no identity provider, so nobody is signed in anywhere.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import type { FarEntry } from './chat/node/far.js';
import type { Message } from './chat/journal.js';
import type { LocalNodes } from './messaging/local.js';
import { formatNodeThing, type WireEnvelope } from './messaging/protocol.js';
import {
  LOCAL_PERSON, MARKER, aven, avenOrg, boot, change, everythingIn, install, listed, startProviders, startUpstream, tap, until,
  type Installed, type Node, type NodeSpec, type Providers, type ScriptedTurn, type Upstream,
} from './fixtures/controlplane/nodes.js';

let p: Providers;
let up: Upstream;
const dirs: string[] = [];
before(async () => void ([p, up] = [await startProviders(), await startUpstream()]));
after(async () => {
  await p.close();
  await up.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const OWEN = { person: LOCAL_PERSON, name: 'Owen' };
const RULE = 'nodes:bluefin open context:bluefin';

async function world(t: TestContext, o: { rule?: string | false } = {}) {
  const logs: string[] = [];
  for (const k of ['log', 'error', 'warn', 'info'] as const) t.mock.method(console, k, (...a: unknown[]) => void logs.push(a.map(String).join(' ')));
  const mesh: LocalNodes = new Map();
  const wires: WireEnvelope[] = [];
  const bluefin = { since: new Map<string, string>() };
  const org = async (n: Pick<Installed, 'env'>, args: string[], running: boolean): Promise<string> => {
    const r = await avenOrg(n, ['org', ...args], p, { running, log: (l) => void logs.push(l) });
    assert.equal(r.status, 0, r.text);
    return r.out;
  };
  const start = async (i: Installed): Promise<Node> => {
    const n = await boot(i, mesh, p.fetch);
    tap(mesh, n, wires);
    t.after(() => n.stop());
    return n;
  };
  const installed = async (spec: NodeSpec, keeper?: Installed): Promise<Installed> => {
    const i = install(spec);
    dirs.push(i.dir);
    if (!keeper) await org(i, ['create', 'bluefin'], false);
    else await org(i, ['join', await org(keeper, ['admit', 'bluefin', await org(i, ['join'], false)], true)], false);
    return i;
  };
  const iServer = await installed({
    name: 'server', chat: 'slack', operator: 'U0MIRA',
    config: { projects: [{ slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], tools: ['orders'] }, { slug: 'clientsite', organisation: 'harbor', repos: ['Harbor/site'] }], tools: [{ name: 'orders', url: up.url('orders'), risky: true }] },
  });
  const w = { server: await start(iServer), laptop: undefined as unknown as Node, vm: undefined as unknown as Node };
  const iLaptop = await installed({ name: 'laptop', chat: 'web', config: { projects: [] } }, iServer);
  w.laptop = await start(iLaptop);
  w.vm = await start(await installed({ name: 'vm', chat: 'web', config: { projects: [] } }, iServer));
  const meet = (): Promise<void> => listed(w.server.orgId('bluefin'), [w.server, w.laptop, w.vm], bluefin.since);
  await meet();
  const rule = async (verb: 'allow' | 'revoke', r: string): Promise<void> => {
    const said = await aven(w.server, verb, r);
    assert.equal(said.status, 0, said.text);
  };
  if (o.rule !== false) await rule('allow', o.rule ?? RULE);

  /**
   * The bot of a node is gone at once, as a killed process is: nothing ends, nothing is said. Its turn goes on in this
   * process, so what it would still write into the conversation goes nowhere; it is ended when the story is.
   */
  const killed = (n: Node): void => {
    Object.assign(n.nodeChat.driverFor(), { post: async () => ({ conv: 'gone', id: 'gone' }), update: async () => {}, mark: async () => {} });
    n.far.copies.stop();
    n.plane.stop();
    n.runtime.stop();
    mesh.delete(n.name);
  };
  return Object.assign(w, { wires, logs, rule, meet, killed, again: { server: async () => (w.server = await start(iServer)), laptop: async () => (w.laptop = await start(iLaptop)) } });
}
type World = Awaited<ReturnType<typeof world>>;

const rooms = async (n: Node): Promise<FarEntry[]> => (await n.far.refresh(), n.far.in('bluefin').rooms);
const shopOn = async (n: Node): Promise<FarEntry> => (await rooms(n)).find((r) => r.slug === 'shop')!;
const copy = (n: Node, r: FarEntry) => n.far.copies.conversation(r.conv);
async function say(n: Node, r: FarEntry, text: string, thread?: string, who = OWEN): Promise<string> {
  const s = await n.far.copies.say(r.conv, who, text, thread);
  assert.ok('id' in s, JSON.stringify(s));
  return s.thread;
}
const last = (n: Node, r: FarEntry, kind: string): Message | undefined => copy(n, r).all().filter((m) => m.view?.kind === kind).at(-1);
const answers = (n: Node, r: FarEntry): string[] => copy(n, r).all().flatMap((m) => (m.view?.kind === 'answer' ? [m.view.markdown] : []));
const untilAborted = (turn: ScriptedTurn): Promise<string> =>
  new Promise((_, no) => {
    const stop = (): void => no(new Error('canceled'));
    if (turn.signal.aborted) stop();
    turn.signal.addEventListener('abort', stop);
  });
/** The copy is the journal: the same lines under the same numbers. */
function same(w: World, r: FarEntry): void {
  const served = [...w.server.store.allChats()].filter((c) => c.threadTs.startsWith('node-chat:'));
  assert.ok(served.length, 'the conversation is one of server');
  const c = copy(w.laptop, r).since(0);
  assert.deepEqual(c.map((l) => l.seq), c.map((_, i) => i + 1));
}

test('One rule for the organisation, An organisation without a provider, The second message, A node with Slack only — Owen asks `shop` from `laptop`, reads the answer and goes on in the same session', async (t) => {
  const w = await world(t);
  assert.deepEqual((await rooms(w.laptop)).map((r) => [r.node, r.slug, r.state]), [['server', 'shop', undefined]], '`clientsite` is Harbor\'s');
  const r = await shopOn(w.laptop);
  const prompts: string[] = [];
  w.server.script(async (_routes, turn) => {
    prompts.push(turn.prompt);
    turn.step('Reading the import log');
    return prompts.length === 1 ? 'Line 12 is empty.' : 'Fixed.';
  });
  const thread = await say(w.laptop, r, `look at the failing import ${MARKER}`);
  await until(() => answers(w.laptop, r).length === 1, 'the answer is on laptop');
  assert.equal(await say(w.laptop, r, 'now fix it', thread), thread);
  await until(() => answers(w.laptop, r).length === 2, 'the second answer');
  assert.deepEqual(answers(w.laptop, r), ['Line 12 is empty.', 'Fixed.']);
  assert.match(prompts[0]!, /\(Written by Owen, on the node laptop\.\)/);
  const key = `node-chat:thread:${thread}`;
  assert.deepEqual([w.server.store.getChat(key)!.slug, w.server.store.getChat(key)!.owner], ['shop', 'node-chat:web.local@laptop']);
  assert.deepEqual(w.server.store.allChats().length, 1, 'one session');
  assert.deepEqual(w.server.posts, [], 'nothing of it in Slack');
  same(w, r);
  // The record names the asking node and the person as laptop does; nothing of what was said is in it, or in a log, or on the way in clear.
  const asks = w.server.records().filter((l) => l.via === 'link' && l.act === 'open');
  assert.ok(asks.length >= 3);
  for (const l of asks) assert.deepEqual([l.from, l.org, l.person, l.on, l.answer, l.by], ['laptop', 'bluefin', LOCAL_PERSON, 'project:shop', 'done', RULE]);
  assert.ok(!JSON.stringify(w.server.records()).includes(MARKER));
  assert.ok(!w.logs.join('\n').includes(MARKER));
  assert.ok(!JSON.stringify(w.wires).includes(MARKER));
  assert.ok(everythingIn(w.laptop.dir).includes(MARKER), 'the copy is on laptop');
  assert.ok(!everythingIn(w.vm.dir).includes(MARKER));
});

test('A question with options, and Stop', async (t) => {
  const w = await world(t);
  const r = await shopOn(w.laptop);
  w.server.script(async (_routes, turn) => `You chose ${(await turn.asks([{ question: 'Which branch?', options: [{ label: 'main' }, { label: 'next' }, { label: 'none' }] }]))['Which branch?']}.`);
  const thread = await say(w.laptop, r, 'release it');
  await until(() => !!last(w.laptop, r, 'question'), 'the question is on laptop');
  const q = last(w.laptop, r, 'question')!;
  const qid = (q.view as { qid: string }).qid;
  assert.deepEqual(await w.laptop.far.copies.press(r.conv, OWEN, { msg: q.id, action: 'answer_q', value: JSON.stringify({ qid, qi: 0, oi: 1 }) }), { ok: true });
  await until(() => answers(w.laptop, r).length === 1, 'the answer');
  assert.deepEqual(answers(w.laptop, r), ['You chose next.']);
  w.server.script((_routes, turn) => untilAborted(turn));
  await say(w.laptop, r, 'a long one', thread);
  await until(() => !!last(w.laptop, r, 'status') && !!w.server.engine.turnOn(`node-chat:thread:${thread}`), 'the status');
  const s = last(w.laptop, r, 'status')!;
  assert.deepEqual(await w.laptop.far.copies.press(r.conv, OWEN, { msg: s.id, action: 'cancel_turn', value: (s.view as { turnId: string }).turnId }), { ok: true });
  await until(() => JSON.stringify(copy(w.laptop, r).message(s.id)!.view).includes('Canceled'), 'canceled, and laptop shows it');
});

test('No rule — nothing is listed, and a message by hand is refused with no turn and no word of what exists', async (t) => {
  const w = await world(t, { rule: false });
  assert.deepEqual(await rooms(w.laptop), []);
  assert.deepEqual(w.laptop.far.in('bluefin').missing.map((m) => [m.node, m.why]), [['server', 'opens nothing'], ['vm', 'opens nothing']]);
  const ask = (slug: string) => w.laptop.plane.link.send('server', { act: 'open', on: formatNodeThing({ kind: 'project', node: 'server', name: slug }), input: { say: { as: LOCAL_PERSON, text: 'hello' } } }, { org: 'bluefin', person: LOCAL_PERSON });
  const [there, not] = [await ask('shop'), await ask('nothing-of-the-kind')];
  assert.deepEqual(there, { ended: 'refused: not allowed' });
  assert.deepEqual(not, there);
  await w.rule('allow', RULE);
  assert.deepEqual([await ask('clientsite'), await ask('nothing-of-the-kind')], [there, there], "another organisation's project reads the same");
  assert.deepEqual(w.server.store.allChats(), []);
});

test('The rule is taken back — while the turn runs: `laptop` gets nothing more of it, and is told', async (t) => {
  const w = await world(t);
  const r = await shopOn(w.laptop);
  let finish = (): void => {};
  w.server.script(() => new Promise((ok) => (finish = () => ok('A secret plan.'))));
  const leave = w.laptop.far.copies.watch(r.conv, LOCAL_PERSON);
  t.after(leave);
  const thread = await say(w.laptop, r, 'a long one');
  await until(() => !!last(w.laptop, r, 'status') && !!w.server.engine.turnOn(`node-chat:thread:${thread}`), 'the status');
  await w.rule('revoke', RULE);
  finish();
  await until(() => !!w.laptop.far.copies.why(r.conv), 'laptop is told');
  assert.equal(w.laptop.far.copies.why(r.conv), 'server no longer opens shop to this node.');
  assert.deepEqual(answers(w.laptop, r), []);
  assert.ok(!everythingIn(w.laptop.dir).includes('A secret plan.'));
  assert.deepEqual(await w.laptop.far.copies.say(r.conv, OWEN, 'and?', thread), { why: 'server no longer opens shop to this node. Nothing was sent.' });
});

test('Another member node — `vm`, for which `shop` is open too, reads nothing of Owen\'s thread and cannot continue it', async (t) => {
  const w = await world(t);
  const r = await shopOn(w.laptop);
  const thread = await say(w.laptop, r, 'hello');
  await until(() => answers(w.laptop, r).length === 1, 'the answer');
  const there = await shopOn(w.vm);
  const said = await w.vm.far.copies.say(there.conv, OWEN, 'let me in', thread);
  assert.deepEqual(said, { why: 'server refused: there is no such thread. Nothing was sent.' });
  await say(w.vm, there, 'my own');
  await until(() => answers(w.vm, there).length === 1, "vm's own answer");
  assert.deepEqual(copy(w.vm, there).all().filter((m) => m.by).map((m) => m.text), ['my own']);
  assert.deepEqual(copy(w.laptop, r).all().filter((m) => m.by).map((m) => m.text), ['hello']);
});

test('`server` restarts during the turn — the turn is recovered, and its answer reaches Owen\'s thread once', async (t) => {
  const w = await world(t);
  const r = await shopOn(w.laptop);
  const old = w.server;
  old.script((_routes, turn) => untilAborted(turn));
  const thread = await say(w.laptop, r, 'a long one');
  await until(() => !!last(w.laptop, r, 'status') && !!old.store.getChat(`node-chat:thread:${thread}`)?.cmdId, 'the turn runs');
  w.killed(old);
  await until(() => w.laptop.far.copies.why(r.conv) === 'server is offline.', 'laptop sees it go');
  await w.again.server();
  await w.meet();
  await until(() => JSON.stringify(copy(w.laptop, r).all()).includes('Recovered.'), 'the recovered answer is on laptop');
  assert.equal(copy(w.laptop, r).all().filter((m) => JSON.stringify(m.view ?? '').includes('Recovered.')).length, 1);
  same(w, r);
  w.server.script(async () => 'And on it goes.');
  await say(w.laptop, r, 'go on', thread);
  await until(() => answers(w.laptop, r).includes('And on it goes.'), 'the conversation goes on');
});

test('`laptop` was closed — opened again after the answer, the thread shows it, every entry once', async (t) => {
  const w = await world(t);
  const r = await shopOn(w.laptop);
  let finish = (): void => {};
  w.server.script(() => new Promise((ok) => (finish = () => ok('Done while you were away.'))));
  const thread = await say(w.laptop, r, 'a long one');
  await until(() => !!last(w.laptop, r, 'status') && !!w.server.engine.turnOn(`node-chat:thread:${thread}`), 'the status');
  w.killed(w.laptop);
  finish();
  await until(() => !w.server.engine.turnOn(`node-chat:thread:${thread}`), 'the turn ended');
  await w.again.laptop();
  await w.meet();
  // Nobody opened the room: the copy held a running turn, so it is read at the start.
  await until(() => answers(w.laptop, r).length === 1, 'the answer');
  assert.deepEqual(answers(w.laptop, r), ['Done while you were away.']);
  same(w, r);
});

test('The node is offline — nothing is sent, and the room can still be read', async (t) => {
  const w = await world(t);
  const r = await shopOn(w.laptop);
  await say(w.laptop, r, 'hello');
  await until(() => answers(w.laptop, r).length === 1, 'the answer');
  w.killed(w.server);
  const before = w.wires.length;
  assert.deepEqual(await w.laptop.far.copies.say(r.conv, OWEN, 'are you there?'), { why: 'server is offline. Nothing was sent.' });
  assert.ok(!w.wires.slice(before).some((x) => x.from === 'laptop' && x.to === 'server'));
  assert.deepEqual(w.laptop.far.in('bluefin').rooms.map((x) => [x.slug, x.state]), [['shop', 'offline']]);
  assert.equal(copy(w.laptop, r).all().length > 1, true);
});

test('A risky call — nobody can approve it in this conversation: it is refused at once, and the agent is told why', async (t) => {
  const w = await world(t);
  await w.rule('allow', 'project:shop call tool:orders');
  const r = await shopOn(w.laptop);
  let read = '';
  w.server.script(async (routes) => {
    const route = routes.find((x) => x.name === 'orders')!;
    const reply = await route.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'refund', arguments: { order: 'o-1' } } }, { requestId: 'req-1' });
    read = JSON.stringify(reply?.result);
    return 'I could not.';
  });
  await say(w.laptop, r, 'refund order o-1');
  await until(() => answers(w.laptop, r).length === 1, 'the answer');
  assert.match(read, /waits for an approval, which only people of `server` give, and this conversation is with somebody on another node/);
  assert.deepEqual(up.calls('orders'), []);
  assert.equal(last(w.laptop, r, 'question'), undefined);
});

test("node-word-changes — Bluefin names no identity provider: Owen adds a project to `server` from `laptop`, and applies there what `shop`'s agent proposes in his conversation, once `server` lets Bluefin's nodes; before that both are refused with the rule to ask for", async (t) => {
  const w = await world(t);
  const r = await shopOn(w.laptop);
  const docs = 'add project:server/docs in context:bluefin repo:Bluefin/docs';
  // A command on laptop: sent with no sign-in, and server's rules refuse it.
  const refused = await change(w.laptop, docs);
  assert.notEqual(refused.status, 0);
  assert.match(refused.text, /not allowed on `server`: its rules let no such change through\. One of `server`'s operators writes the rule there; .*`allow nodes:<organisation> change node`/);
  assert.equal(w.server.reg.current.projects.some((x) => x.slug === 'docs'), false);
  // The agent of shop proposes in Owen's conversation: the card is in laptop's copy, with its buttons.
  let read = '';
  w.server.script(async (routes) => {
    const reply = await routes.find((x) => x.name === 'host')!.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_change', arguments: { unplug: 'orders' } } }, { requestId: 'req-p1' });
    read = JSON.stringify(reply?.result);
    return 'I proposed it.';
  });
  const thread = await say(w.laptop, r, 'take the orders tool out');
  await until(() => answers(w.laptop, r).length === 1, 'the answer');
  assert.match(read, /proposed: it waits for a person/);
  const card = last(w.laptop, r, 'proposal')!;
  const view = (): { state: string; proposal: { id: string }; by?: string } => last(w.laptop, r, 'proposal')!.view as never;
  assert.deepEqual([card.thread, view().state], [thread, 'pending']);
  const press = (action: string) => w.laptop.far.copies.press(r.conv, OWEN, { msg: card.id, action, value: view().proposal.id });
  // No rule yet: Owen alone reads why, and the card stays.
  assert.deepEqual(await press('proposal_apply'), { ok: true });
  const told = (): string[] => copy(w.laptop, r).all().flatMap((m) => (m.priv?.kind === 'text' ? [m.priv.text] : []));
  await until(() => told().length === 1, 'the refusal');
  assert.match(told()[0]!, /^not allowed: no rule of `server` lets `laptop` change `project:shop`\. .* `allow nodes:bluefin change project:shop`\. The card stays\.$/);
  assert.deepEqual([view().state, w.server.tools('shop')], ['pending', ['orders']]);
  // Mira lets Bluefin's nodes change server.
  await w.rule('allow', 'nodes:bluefin change node');
  assert.deepEqual(await press('proposal_apply'), { ok: true });
  await until(() => view().state === 'applied', 'the card says applied');
  assert.equal(w.server.tools('shop'), undefined, 'orders is out');
  const done = await change(w.laptop, docs);
  assert.equal(done.status, 0, done.text);
  assert.equal(w.server.reg.current.projects.find((x) => x.slug === 'docs')?.organisation, 'bluefin');
  // server's record: each change as laptop's, under the rule for the nodes, with whom laptop names; nobody of server's.
  const changes = w.server.records().filter((l) => l.act === 'change' && l.from === 'laptop').map((l) => [l.on, l.answer, l.person, l.by]);
  assert.deepEqual(changes, [
    ['node', 'refused', 'cli', undefined],
    ['project:shop', 'refused', LOCAL_PERSON, undefined],
    ['project:shop', 'done', LOCAL_PERSON, 'nodes:bluefin change node'],
    ['node', 'done', 'cli', 'nodes:bluefin change node'],
  ]);
  assert.deepEqual(await press('proposal_apply'), { why: 'server refused: that button is not there any more.' }, 'decided: its buttons are gone');
});
