// What a conversation from another node asks of this one (OpenSpec node-chat, specs/node-chat): the turn engine as the
// bot runs it, over a scripted session, with the surface `node-chat` composed as the root composes it. The cast:
// `server` (Mira's) holds `shop`; Owen and Sam use the chat of `laptop`. The link's own checks are its own tests';
// here an ask is one the rules let through, unless a test says otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FarActor } from '../driver.js';
import type { Authority } from '../../authority.js';
import type { Config } from '../../config.js';
import { FeedbackLog } from '../../feedback.js';
import { UsageLog } from '../../metering.js';
import { Refused, type AskHandler } from '../../messaging/nodelink.js';
import type { RegistryRef } from '../../projects.js';
import { QueueJournal } from '../../queuejournal.js';
import type { Ask } from '../../rules.js';
import { Store } from '../../state.js';
import type { ChatSession, openChat } from '../../tasks.js';
import { createTurnEngine } from '../../turn.js';
import { Journals, type Stored } from '../journal.js';
import { nodeChatSurface } from './app.js';
import { servedJournals } from './driver.js';
import { farUser, parseFar, parseServed, farConv, servedConv } from './keys.js';
import { PER_MINUTE, cut, linesAfter, shows, type ReadAnswer, type Said, STATUS_HOLD_MS } from './serve.js';

type Question = { question: string; options: { label: string }[]; multiSelect?: boolean };
interface Turn {
  prompt: string;
  step(s: string): void;
  signal: AbortSignal;
  asks(q: Question[]): Promise<Record<string, string>>;
}
type Script = (t: Turn) => Promise<string>;
const KEYS: Record<string, string> = { laptop: 'key-of-laptop', vm: 'key-of-vm' };
const cfg = { sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 30 } } as unknown as Config;
const reg: RegistryRef = { current: { projects: [{ slug: 'shop', repos: ['Bluefin/shop'] }, { slug: 'clientsite', repos: ['Bluefin/clientsite'] }] } };

async function server(o: { script?: Script; dir?: string; start?: boolean; changes?: unknown; provider?: boolean } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'aven-nodechat-'));
  const keys = { ...KEYS };
  let script: Script = o.script ?? (async () => 'Done.');
  let handler: AskHandler<'open project'> | undefined;
  const sessions: string[] = [];
  const store = new Store(join(dir, 'state.json'));
  const open = (async (_c: unknown, _s: unknown, opts: { threadTs?: string; onOpen?: (i: { sessionKey: string; cmdId: string }) => void }) => {
    sessions.push(opts.threadTs ?? '');
    opts.onOpen?.({ sessionKey: 'sk', cmdId: '1' });
    return {
      ask: async (prompt: string, step: (s: string) => void, signal: AbortSignal, onQuestion: (q: Question[]) => Promise<Record<string, string>>) => script({ prompt, step, signal, asks: onQuestion }),
      sessionId: () => 'sess-1', attachInfo: () => ({ sessionKey: 'sk', cmdId: '1' }), adoptInflight: async () => ({ ok: true, status: 'ok', text: 'Recovered.' }),
      contextLost: () => false, lastUsage: () => undefined, ingest: async () => ({ preamble: '', skipped: [] }), collectOutbox: async () => ({ files: [], skipped: [] }),
      close: async () => {}, setIdleNotify: () => {}, hasLedger: () => false, injectRefusal: () => 'no', backgroundTasks: () => [], pendingTurnTakenUp: () => false,
      inject: async () => ({ kind: 'refused', reason: 'no' }), recoverInjected: async () => ({ kind: 'refused', reason: 'no' }), idleState: () => ({ background: 0, injected: 0, selfTurn: false }), processEnded: () => {},
    } as unknown as ChatSession;
  }) as unknown as typeof openChat;
  const engine = createTurnEngine(cfg, store, reg, {
    openChat: open, surface: 'slack', journal: new QueueJournal(join(dir, 'queue.jsonl')), usageLog: new UsageLog(join(dir, 'usage')), feedbackLog: new FeedbackLog(join(dir, 'feedback')),
  });
  const surface = nodeChatSurface({ onAsk: (_k, h) => void (handler = h as never), known: () => ({ nodes: Object.fromEntries(Object.entries(keys).map(([n, sign]) => [n, { sign }])) }) as never }, join(dir, 'served'));
  const wired = await surface.wire({ cfg, store, reg, engine, ...(o.changes ? { changes: o.changes } : {}), plane: { contexts: () => [{ name: 'bluefin', entry: o.provider ? { issuer: 'https://id.bluefin.example' } : {} }] } } as never);
  if (o.start !== false) await wired.start();
  let allowed = true;
  const authority = { check: () => (allowed ? { ok: true, by: 'owner' } : { ok: false }) } as unknown as Authority;
  /** An ask as the link hands it over, its answer as it comes back over the wire. */
  const ask = async <T>(from: string, input: unknown, x: { slug?: string; ms?: number; signIn?: string } = {}): Promise<T> => {
    const a: Ask = { id: 'a', from, org: 'bluefin', act: 'open', on: { kind: 'project', name: x.slug ?? 'shop', node: 'server' } };
    const r = await handler!(a, authority, { org: 'bluefin', ...(x.signIn ? { signIn: { person: x.signIn } as never } : {}) }, input, Date.now() + (x.ms ?? 60_000));
    return (r === undefined ? undefined : JSON.parse(JSON.stringify(r))) as T;
  };
  const owen = { as: 'web:owen', name: 'Owen' };
  return {
    dir, store, engine, surface, wired, sessions, keys, ask, owen, authority,
    script: (s: Script) => void (script = s),
    allow: (x: boolean) => void (allowed = x),
    say: (text: string, thread?: string, who = owen, from = 'laptop') => ask<Said>(from, { say: { ...who, text, ...(thread ? { thread } : {}) } }),
    /** Everything the journal holds after a line, however long its turns take to write it. */
    read: async (after = 0, from = 'laptop') => (await ask<ReadAnswer>(from, { read: { after } })).lines,
    journal: () => servedJournals(join(dir, 'served')),
  };
}
type Server = Awaited<ReturnType<typeof server>>;
async function until<T>(f: () => T | undefined | false | Promise<T | undefined | false>, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const x = await f();
    if (x) return x;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`never: ${what}`);
}
const conv = (slug = 'shop', from = 'laptop') => servedConv(from, KEYS[from]!, slug);
const last = (s: Server, kind: string, c = conv()) => s.journal().conversation(c).all().filter((m) => m.view?.kind === kind).at(-1);
const refused = (why: RegExp | undefined) => (e: unknown): boolean => e instanceof Refused && e.refused === 'not allowed' && (why ? why.test(e.why ?? '') : e.why === undefined);

test('The second message — a message from laptop runs a turn of shop; the next one in the thread goes on in the same session, and the agent reads who writes and from where', async () => {
  const s = await server();
  const prompts: string[] = [];
  s.script(async (t) => (prompts.push(t.prompt), prompts.length === 1 ? 'The import fails on line 12.' : 'Fixed.'));
  const first = await s.say('look at the failing import');
  assert.equal(first.thread, first.id, 'a message without a thread starts one');
  await until(() => last(s, 'answer'), 'the first answer');
  const second = await s.say('now fix it', first.thread);
  assert.equal(second.thread, first.thread);
  await until(() => s.journal().conversation(conv()).all().filter((m) => m.view?.kind === 'answer').length === 2, 'the second answer');
  assert.match(prompts[0]!, /look at the failing import\n\n\(Written by Owen, on the node laptop\.\)/);
  assert.match(prompts[1]!, /now fix it/);
  assert.equal(s.sessions.length, 1, 'one session for the thread');
  const rec = s.store.getChat(`node-chat:thread:${first.thread}`)!;
  assert.deepEqual({ slug: rec.slug, surface: rec.surface, owner: rec.owner }, { slug: 'shop', surface: 'node-chat', owner: 'node-chat:web.owen@laptop' });
  const post = s.journal().conversation(conv()).message(first.id)!;
  assert.deepEqual(post.by, { id: 'web.owen@laptop', name: 'Owen' });
});

test('A question with options, and only its own buttons: the choice answers the agent; a made-up button, another conversation\'s Stop and an answered question are refused, and nothing happens', async () => {
  const s = await server();
  const stopped: string[] = [];
  s.script(async (t) => {
    const a = await t.asks([{ question: 'Which branch?', options: [{ label: 'main' }, { label: 'next' }, { label: 'neither' }] }]);
    return `You chose ${a['Which branch?']}.`;
  });
  const { thread } = await s.say('release it');
  const q = await until(() => last(s, 'question'), 'the question');
  const qid = (q.view as { qid: string }).qid;
  const press = (b: object, from = 'laptop') => s.ask(from, { press: { ...s.owen, ...b } });
  const choose = { msg: q.id, action: 'answer_q', value: JSON.stringify({ qid, qi: 0, oi: 1 }) };
  await assert.rejects(press({ ...choose, action: 'proposal_apply', value: 'p1' }), refused(/button/), 'a change of the configuration');
  await assert.rejects(press({ ...choose, action: 'constructor' }), refused(/button/));
  await assert.rejects(press({ ...choose, value: JSON.stringify({ qid: 'q-of-another', qi: 0, oi: 0 }) }), refused(/button/));
  await assert.rejects(press(choose, 'vm'), refused(/button/), 'another member node, for which shop is open too');
  // A turn somebody runs in server's own chat: its Stop is in no message of laptop's.
  const own = { update: async () => {}, post: async () => ({ conv: 'C1', id: 'x1' }), mark: async () => {}, permalink: async () => undefined, capabilities: { outboundFiles: false } } as never;
  void s.engine.liveTurn(own, 'C1', undefined, 'r1', 'thread:r1', reg.current.projects[0]!, 'a long one', undefined, { asker: 'U0MIRA', onSettle: async (o) => void stopped.push(o) });
  const turnId = await until(() => s.engine.turnOn('thread:r1')?.turnId, "server's own turn");
  await assert.rejects(press({ msg: q.id, action: 'cancel_turn', value: turnId }), refused(/button/));
  await press(choose);
  await until(() => last(s, 'answer'), 'the answer');
  assert.match((last(s, 'answer')!.view as { markdown: string }).markdown, /You chose next\./);
  assert.equal(last(s, 'answer')!.thread, thread);
  await assert.rejects(press(choose), refused(/button/), 'it is answered');
  assert.deepEqual(stopped, []);
  s.engine.cancelKey('thread:r1');
});

test('Stop — the turn ends on server and the thread says so', async () => {
  const s = await server({ script: (t) => new Promise((_, no) => {
    const stop = () => no(new Error('canceled'));
    if (t.signal.aborted) stop();
    t.signal.addEventListener('abort', stop);
  }) });
  await s.say('a long one');
  const status = await until(() => last(s, 'status'), 'the status');
  await until(() => s.sessions.length, 'the turn');
  await s.ask('laptop', { press: { ...s.owen, msg: status.id, action: 'cancel_turn', value: (status.view as { turnId: string }).turnId } });
  await until(() => JSON.stringify(s.journal().conversation(conv()).message(status.id)!.view).includes('Canceled'), 'canceled');
});

test('Two people in one thread — Sam writes in the thread Owen opened: the session goes on, Owen still owns it, and the turn is Sam\'s', async () => {
  const s = await server();
  const { thread } = await s.say('hello');
  await until(() => last(s, 'answer'), 'the answer');
  let speaker: string | undefined;
  s.script(async () => ((speaker = s.engine.turnOn(`node-chat:thread:${thread}`)?.speaker), 'Done.'));
  await s.say('and for me', thread, { as: 'web:sam', name: 'Sam' });
  await until(() => speaker, "Sam's turn");
  assert.equal(speaker, 'web.sam@laptop');
  assert.equal(s.store.getChat(`node-chat:thread:${thread}`)!.owner, 'node-chat:web.owen@laptop');
});

test('A conversation belongs to the node that opened it — another member node reads and continues nothing of it; a machine that took the name over finds nothing', async () => {
  const s = await server();
  const { thread } = await s.say('hello');
  await until(() => last(s, 'answer'), 'the answer');
  await assert.rejects(s.say('let me in', thread, s.owen, 'vm'), refused(/no such thread/));
  const nothing = await s.ask<ReadAnswer>('vm', { read: { after: 0 } }, { ms: 10_050 });
  assert.deepEqual(nothing, { lines: [] });
  assert.ok((await s.read()).length > 2);
  s.keys.laptop = 'the key of another machine';
  await assert.rejects(s.say('let me in', thread), refused(/no such thread/));
  assert.deepEqual(await s.ask<ReadAnswer>('laptop', { read: { after: 0 } }, { ms: 10_050 }), { lines: [] });
  delete s.keys.laptop;
  await assert.rejects(s.say('hello'), refused(undefined), 'a node server does not know');
  assert.equal(readdirSync(join(s.dir, 'served')).length, 1, 'and no folder was made for a name that only asked');
});

test('A question of before a restart — its buttons are still in the thread, and a click there is nobody\'s answer, whatever question is open on server now', async () => {
  const asks = (q: string): Script => async (t) => `${q} ${(await t.asks([{ question: q, options: [{ label: 'no' }, { label: 'yes' }] }]))[q]}`;
  const before = await server({ script: asks('Which branch?') });
  const { thread } = await before.say('release it');
  const q = await until(() => last(before, 'question'), 'the question');
  const value = JSON.stringify({ qid: (q.view as { qid: string }).qid, qi: 0, oi: 1 });
  await new Promise((r) => setTimeout(r, 5)); // another boot, another moment
  const after = await server({ dir: before.dir, script: asks('Deploy clientsite?') });
  const posts: { qid?: string }[] = [];
  const own = { update: async () => {}, post: async (_to: unknown, v: { qid?: string }) => (posts.push(v), { conv: 'C1', id: `x${posts.length}` }), mark: async () => {}, permalink: async () => undefined, capabilities: { outboundFiles: false } } as never;
  void after.engine.liveTurn(own, 'C1', undefined, 'r1', 'thread:r1', reg.current.projects[1]!, 'deploy', undefined, { asker: 'U0MIRA' });
  const mine = await until(() => posts.find((v) => v.qid)?.qid, "Mira's question");
  assert.notEqual(mine, (q.view as { qid: string }).qid);
  await after.ask('laptop', { press: { ...after.owen, msg: q.id, action: 'answer_q', value } });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual([after.engine.questions.get(mine)!.picks.size, !!after.engine.questions.get(mine)!.done], [0, false], 'still hers to answer');
  after.engine.cancelKey('thread:r1');
  before.engine.cancelKey(`node-chat:thread:${thread}`);
});

test('A node that sends without end — its messages and clicks have a limit together, another node keeps its own; an answer the question does not have is kept nowhere', async () => {
  const s = await server();
  s.script(async (t) => `${Object.values(await t.asks([{ question: 'A?', options: [{ label: 'a' }] }, { question: 'B?', options: [{ label: 'b' }] }]))}`);
  const { thread } = await s.say('two questions');
  const q = await until(() => last(s, 'question'), 'the questions');
  const press = (value: string) => s.ask('laptop', { press: { ...s.owen, msg: q.id, action: 'answer_q', value } });
  const qid = (q.view as { qid: string }).qid;
  for (const v of [{ qi: 'x'.repeat(50), oi: 0 }, { qi: 0, oi: 'length' }, { qi: 0, oi: 7 }, { qi: 9, oi: 0 }]) await press(JSON.stringify({ qid, ...v }));
  await assert.rejects(press(JSON.stringify({ qid, qi: 0, oi: 0, pad: 'x'.repeat(5000) })), refused(/button/));
  assert.equal(s.engine.questions.get(qid)!.picks.size, 0);
  for (let i = 6; i < PER_MINUTE; i++) await assert.rejects(s.say('x', 'no-such-thread'), refused(/no such thread/));
  await assert.rejects(s.say('one more'), refused(/^too many messages from this node: wait a minute$/));
  const other = await s.say('hello', undefined, s.owen, 'vm');
  await until(() => s.engine.turnOn(`node-chat:thread:${other.thread}`), "vm's turn");
  for (const x of [thread, other.thread]) s.engine.cancelKey(`node-chat:thread:${x}`); // no question stays open behind the test
});

test('One read waits per conversation, a minute at most — a newer one ends the older, and a deadline far away keeps nothing here', async () => {
  const s = await server();
  const older = s.ask<ReadAnswer>('laptop', { read: { after: 0 } }, { ms: 8 * 24 * 60 * 60_000 });
  await new Promise((r) => setImmediate(r));
  const newer = s.ask<ReadAnswer>('laptop', { read: { after: 0 } }, { ms: 10_100 });
  assert.deepEqual(await older, { lines: [] });
  assert.deepEqual(await newer, { lines: [] });
});

test('A project that does not exist is refused like one that is not open: in no words', async () => {
  const s = await server();
  for (const input of [{ say: { ...s.owen, text: 'x' } }, { read: { after: 0 } }]) await assert.rejects(s.ask('laptop', input, { slug: 'nothing' }), refused(undefined));
  await assert.rejects(s.ask('laptop', { dance: {} }), refused(/releases/));
  await assert.rejects(s.ask('laptop', { say: { as: 'web:owen', text: '  ' } }), refused(/without its text/));
  await assert.rejects(s.ask('laptop', { read: { after: -1 } }), refused(/releases/));
});

test('The rule is taken back while a read waits — nothing written since is given', async () => {
  const s = await server();
  const r = s.read(0);
  s.allow(false);
  await s.say('hello'); // written by a message let in a moment before
  await assert.rejects(r, refused(undefined));
});

test('An ask that comes before the bot has started waits for it: a restart reads as no refusal', async () => {
  const s = await server({ start: false });
  let said = false;
  const p = s.say('hello').then((x) => ((said = true), x));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(said, false);
  await s.wired.start();
  assert.ok((await p).id);
});

test('server restarts during the turn — the turn is recovered as any other, and its answer is in the thread once', async () => {
  let end = (): void => {};
  const before = await server({ script: () => new Promise((r) => (end = () => r('never read'))) });
  const { thread } = await before.say('a long one');
  await until(() => before.store.getChat(`node-chat:thread:${thread}`)?.cmdId, 'the turn runs');
  const after = await server({ dir: before.dir, start: false });
  const recovering = after.engine.resumeInflightTurns((ref) => (assert.equal(ref.surface, 'node-chat'), after.surface.driverFor()));
  await Promise.all(recovering.values());
  await after.wired.start();
  const views = (await after.read()).filter((l) => l.t !== 'mark' && JSON.stringify(l).includes('Recovered.'));
  assert.equal(views.length, 1);
  end(); // the first process is long gone; here its turn would tick on
});

const ev = (seq: number, kind: 'status' | 'answer', at = new Date().toISOString()): Stored => ({ t: 'update', id: 'm1', at, seq, view: kind === 'status' ? { kind, line: `${seq}`, turnId: 't', notify: '' } : { kind, markdown: 'Done.' } });
const fresh = () => new Journals('node-chat', mkdtempSync(join(tmpdir(), 'aven-lines-')), () => ['c.jsonl']).conversation('c');

test('What a read waits for: anything at once, a status line that only ticks up to ten seconds, and nothing past its own end', async () => {
  const c = fresh();
  let t = Date.now();
  const now = () => t;
  assert.deepEqual(await linesAfter(c, 0, t - 1, now), [], 'its time is over');
  const post = linesAfter(c, 0, t + 60_000, now);
  c.append({ t: 'post', id: 'm1', view: { kind: 'status', line: '1', turnId: 't', notify: '' } });
  assert.equal((await post).length, 1);
  // Two ticks: held; the answer lets all three go at once.
  let got: Stored[] | undefined;
  const held = linesAfter(c, 1, t + 60_000, now).then((l) => (got = l));
  for (const k of ['status', 'status'] as const) c.append({ ...ev(0, k), at: new Date(t).toISOString() });
  await new Promise((r) => setImmediate(r));
  assert.equal(got, undefined);
  c.append(ev(0, 'answer'));
  await held;
  assert.deepEqual(got!.map((l) => l.seq), [2, 3, 4]);
  // Ticks alone go once the oldest has waited its ten seconds, whoever asks.
  c.append({ ...ev(0, 'status'), at: new Date(t).toISOString() });
  t += STATUS_HOLD_MS;
  assert.deepEqual((await linesAfter(c, 4, t + 60_000, now)).map((l) => l.seq), [5]);
});

test('An answer carries what fits, in order, and never nothing', () => {
  const lines = [1, 2, 3].map((n) => ev(n, 'answer'));
  const one = Buffer.byteLength(JSON.stringify(lines[0])) + 1;
  assert.deepEqual(cut(lines, one * 2).map((l) => l.seq), [1, 2]);
  assert.deepEqual(cut(lines, 10).map((l) => l.seq), [1]);
  assert.equal(cut(lines), lines);
});

test('A copy longer than the journal is told to start again', async () => {
  const s = await server();
  assert.deepEqual(await s.ask('laptop', { read: { after: 7 } }), { lines: [], again: true });
});

test('The names of conversations and people: plain parts only, and nobody of another node has an id of this one', () => {
  assert.equal(farUser('web:mira', 'laptop'), 'web.mira@laptop');
  assert.ok(!farUser('web:T0/U1', 'laptop').includes('/'));
  for (const bad of ['node:../x:shop', 'node:..:shop', 'node:a.b:..', 'node:a:b:c', 'room:shop', 'far:b:l.0123456789abcdef:shop']) assert.equal(parseServed(bad), undefined, bad);
  const far = farConv({ org: 'bluefin', node: 'server', slug: 'shop' }, 'key');
  assert.deepEqual({ ...parseFar(far), folder: '' }, { org: 'bluefin', node: 'server', slug: 'shop', folder: '' });
  for (const bad of ['far:bluefin:server:shop', 'far:..:server.0123456789abcdef:shop', 'far:bluefin:server.0123456789abcdef:..', 'far:bluefin:../server.0123456789abcdef:shop']) assert.equal(parseFar(bad), undefined, bad);
  assert.equal(shows(undefined, 'cancel_turn', 't1'), false);
});

test("A proposed change's buttons act across nodes (node-word-changes): a press on a waiting proposal's own card is handed over as laptop's, with whom laptop names; with an identity provider, as whom the proof proves, or as nobody's", async () => {
  const pressed: { applied: string; who: { user: string; far?: FarActor } }[] = [];
  const proposal = { id: 'p1', state: 'pending', at: new Date().toISOString(), conversation: 'node-chat:thread:m1', project: 'shop', own: true, asks: [{ on: { kind: 'project', name: 'shop' }, edit: { plug: 'tracker' } }] };
  // What decides is changecommands.ts: here only what reaches it. A change that is refused leaves the card as it is.
  const changes = {
    node: 'server', surface: 'node-chat', proposals: { getProposal: () => proposal, patchProposal: () => {} },
    change: async (asks: { from: string; org?: string; person?: string }[], _via: string, by: unknown) => (pressed.push({ applied: `${asks[0]!.from}/${asks[0]!.org}/${asks[0]!.person}`, who: { user: '', far: { authority: by } as never } }), { ok: false, why: 'stopped by the test' }),
  };
  for (const provider of [false, true]) {
    pressed.length = 0;
    const s = await server({ changes, provider });
    const card = await s.surface.driverFor(undefined as never).post({ conv: conv() }, { kind: 'proposal', proposal: { id: 'p1', node: 'server', project: 'shop', edits: [] }, state: 'pending' } as never);
    const press = (b: object, signIn?: string) => s.ask('laptop', { press: { ...s.owen, msg: card.id, action: 'proposal_apply', value: 'p1', ...b } }, signIn ? { signIn } : {});
    await assert.rejects(press({ value: 'p2' }), refused(/button/), "another proposal's id");
    await press({});
    await press({}, 'owen@bluefin.example');
    await until(() => pressed.length === (provider ? 1 : 2), 'the presses');
    // With a provider the unproven press changes nothing (no ask is made: the presser reads to sign in); the proven one is the person's.
    assert.deepEqual(pressed.map((x) => x.applied), provider ? ['laptop/bluefin/owen@bluefin.example'] : ['laptop/bluefin/web:owen', 'laptop/bluefin/owen@bluefin.example']);
    assert.ok(pressed.every((x) => (x.who.far!.authority as unknown as { check: (a: unknown, via: string) => { ok: boolean } }).check({}, 'link').ok), 'decided by the authority the ask came with');
    const said = s.journal().conversation(conv()).all().filter((m) => m.priv).map((m) => [m.visibleTo, (m.priv as { text: string }).text.slice(0, 40)]);
    assert.deepEqual(said.filter(([, t]) => t!.startsWith('not allowed')), provider ? [['web.owen@laptop', 'not allowed: `bluefin` names an identity']] : []);
    // Decided, its buttons are gone.
    await s.surface.driverFor(undefined as never).update(card, { kind: 'proposal', proposal: { id: 'p1', node: 'server', project: 'shop', edits: [] }, state: 'applied' } as never);
    await assert.rejects(press({}), refused(/button/));
  }
});

test('file support is scoped to the enabled node and project, including downloads after a post', async t => {
  const prior = process.env.NODE_FILES;
  process.env.NODE_FILES = 'laptop/shop';
  t.after(() => {
    if (prior === undefined) delete process.env.NODE_FILES;
    else process.env.NODE_FILES = prior;
  });
  const s = await server();
  const { upload, CHUNK } = await import('./files.js');
  const bytes = Buffer.alloc(CHUNK + 1, 120);
  assert.equal(await s.ask('laptop', { file: { op: 'info' } }), 'files-v1');
  await assert.rejects(s.ask('vm', { file: { op: 'info' } }));
  await assert.rejects(s.ask('laptop', { file: { op: 'info' } }, { slug: 'clientsite' }));
  const file = await upload(file => s.ask('laptop', { file }), s.owen.as, 'example.txt', bytes);
  const say = { ...s.owen, text: '', files: [file.id] };
  await assert.rejects(s.ask('laptop', { say: { ...say, as: 'web:sam' } }));
  const { id } = await s.ask<Said>('laptop', { say });
  await until(() => s.journal().conversation(conv()).all().some(m => m.view?.kind === 'answer'), 'answer');
  const posted = s.journal().conversation(conv()).message(id)!.files![0];
  const get = { op: 'get', msg: id, id: posted.id, offset: CHUNK };
  assert.equal(await s.ask('laptop', { file: get }), bytes.subarray(CHUNK).toString('base64'));
  await assert.rejects(s.ask('laptop', { file: { ...get, msg: 'unknown' } }));
  await assert.rejects(s.ask('vm', { file: get }));
  await assert.rejects(s.ask('laptop', { say }));
  const driver = s.surface.driverFor(undefined as never);
  const send = (target: string) => driver.postFiles({ conv: target }, [{ name: 'answer.txt', mime: 'text/plain', data: bytes }]);
  await assert.rejects(send(conv('shop', 'vm')));
  await assert.rejects(send(conv('clientsite')));
  await assert.rejects(send(servedConv('laptop', 'old-key', 'shop')));
  assert.ok(driver.allowsFiles?.(conv()));
  await send(conv());
  const before = await s.read();
  assert.ok(JSON.stringify(before).includes('answer.txt'));
  delete process.env.NODE_FILES;
  assert.equal(driver.allowsFiles?.(conv()), false);
  await assert.rejects(send(conv()));
  await assert.rejects(s.ask('laptop', { file: get }));
  const after = await s.read();
  assert.deepEqual(after.map(l => l.seq), before.map(l => l.seq));
  assert.doesNotMatch(JSON.stringify(after), /answer\.txt|example\.txt/);
});
