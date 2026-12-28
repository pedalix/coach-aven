// The asking node's half (OpenSpec node-chat, specs/node-chat): the copy over a project's node that answers as serve.ts
// does, from a journal of its own. `laptop` asks, `server` holds `shop`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Sent } from '../../messaging/nodelink.js';
import { Journals, type Conversation } from '../journal.js';
import { createCopies, whyNot, type Copies } from './copy.js';
import { READ_SPARE_MS, linesAfter, type NodeChatInput } from './serve.js';

const ROOM = { org: 'bluefin', node: 'server', slug: 'shop' };
const OWEN = { person: 'web:owen', name: 'Owen' };

function pair(o: { dir?: string; retryMs?: number; key?: string; maxCopy?: number } = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'aven-copy-'));
  let key = o.key ?? 'key-of-server';
  const journal = new Journals('node-chat', mkdtempSync(join(tmpdir(), 'aven-orig-')), () => ['shop.jsonl']).conversation('shop');
  const asked: { org?: string; person?: string; input: NodeChatInput; waits: number }[] = [];
  let fails: Sent | undefined;
  let ids = 0;
  let online = ['server'];
  let deaf = false;
  const send = async (_node: string, ask: { input?: unknown; deadline?: number }, s?: { org?: string; person?: string }): Promise<Sent> => {
    const input = ask.input as NodeChatInput;
    asked.push({ ...(s?.org ? { org: s.org } : {}), ...(s?.person ? { person: s.person } : {}), input, waits: ask.deadline! - READ_SPARE_MS - Date.now() });
    if (fails) return fails;
    if (deaf && 'read' in input) return new Promise(() => {}); // it went away with the ask
    if ('say' in input) {
      const id = `m${++ids}`;
      journal.append({ t: 'post', id, ...(input.say.thread ? { thread: input.say.thread } : {}), by: { id: 'web.owen@laptop', name: 'Owen' }, text: input.say.text });
      return { ok: true, result: { id, thread: input.say.thread ?? id } };
    }
    if ('file' in input) return { ok:true,result:undefined };
    if ('press' in input) return { ok: true, result: undefined };
    if (input.read.after > journal.seq) return { ok: true, result: { lines: [], again: true } };
    return { ok: true, result: { lines: await linesAfter(journal, input.read.after, Date.now() + 300, Date.now) } };
  };
  const make = (): Copies => createCopies({ dir, send: send as never, keyOf: (n) => (n === 'server' ? key : undefined), online: () => online, retryMs: o.retryMs ?? 20, tailMs: 600, ...(o.maxCopy ? { maxCopy: o.maxCopy } : {}) });
  const copies = make();
  const conv = copies.convOf(ROOM)!;
  return { dir, journal, asked, copies, conv, copy: copies.conversation(conv), make, fail: (s?: Sent) => void (fails = s), away: (x: boolean) => void ((deaf = x), (online = x ? [] : ['server'])), rekey: (k: string) => void (key = k), reads: () => asked.filter((a) => 'read' in a.input).length };
}
async function until(f: () => unknown, what: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (f()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`never: ${what}`);
}
const same = (a: Conversation, b: Conversation): void => assert.deepEqual(a.since(0), b.since(0));
const idle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

test('The same journal on both sides — a message, its turn and its answer arrive line for line; then nothing is asked any more', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  const said = await p.copies.say(p.conv, OWEN, 'look at the failing import');
  assert.ok('id' in said);
  assert.ok(p.copy.message(said.id), 'it is there when the page goes to its thread');
  await new Promise((r) => setTimeout(r, 50)); // the turn shows a moment after its message
  p.journal.append({ t: 'post', id: 's1', thread: said.id, view: { kind: 'status', line: 'Working', turnId: 't1', notify: '' } });
  await until(() => p.copy.message('s1'), 'the status');
  p.journal.append({ t: 'update', id: 's1', view: { kind: 'answer', markdown: 'Line 12.' } });
  await until(() => p.copy.message('s1')!.view!.kind === 'answer', 'the answer');
  same(p.copy, p.journal);
  await new Promise((r) => setTimeout(r, 1500)); // the last read ends by itself
  const n = p.reads();
  await idle();
  assert.equal(p.reads(), n, 'nobody looks and nothing is open: no node is asked');
  assert.ok(p.asked.every((a) => a.org === 'bluefin' && a.person === 'web:owen'));
  assert.equal(readFileSync(join(p.dir, 'bluefin', readdirSync(join(p.dir, 'bluefin'))[0]!, 'shop.jsonl'), 'utf8').split('\n').length - 1, p.journal.seq);
});

test('While the room is open it is read, whoever wrote there; closed, it is not', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  const leave = p.copies.watch(p.conv, 'web:owen');
  p.journal.append({ t: 'post', id: 'x1', by: { id: 'web.sam@laptop' }, text: 'hello' });
  await until(() => p.copy.message('x1'), "Sam's message");
  leave();
  await new Promise((r) => setTimeout(r, 1500));
  const n = p.reads();
  await idle();
  assert.equal(p.reads(), n);
});

test('laptop restarts during the answer — it goes on where its copy ends; a torn last line is read again', async (t) => {
  const p = pair();
  const said = await p.copies.say(p.conv, OWEN, 'a long one');
  assert.ok('id' in said);
  p.journal.append({ t: 'post', id: 's1', thread: said.id, view: { kind: 'status', line: 'Working', turnId: 't1', notify: '' } });
  await until(() => p.copy.message('s1'), 'the status');
  p.copies.stop();
  p.journal.append({ t: 'update', id: 's1', view: { kind: 'answer', markdown: 'Done.' } });
  appendFileSync(join(p.dir, 'bluefin', readdirSync(join(p.dir, 'bluefin'))[0]!, 'shop.jsonl'), '{"t":"update","id":"s1"');
  const again = p.make();
  t.after(() => again.stop());
  again.resume();
  const copy = again.conversation(p.conv);
  await until(() => copy.message('s1')!.view!.kind === 'answer', 'the answer');
  same(copy, p.journal);
  again.stop();
  // What was written after the torn line is whole after one more start.
  const third = p.make();
  same(third.conversation(p.conv), p.journal);
  third.stop();
});

test('server is offline — nothing is sent and the sentence says so; a room that waits catches up when it is back', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  const said: (string | undefined)[] = [];
  p.copies.onWhy(p.conv, (w) => void said.push(w));
  p.fail({ unsent: 'no answer', why: '`server` is offline' });
  const leave = p.copies.watch(p.conv, 'web:owen');
  t.after(leave);
  await until(() => p.copies.why(p.conv), 'the sentence');
  assert.equal(p.copies.why(p.conv), 'server is offline.');
  assert.deepEqual(await p.copies.say(p.conv, OWEN, 'hello'), { why: 'server is offline. Nothing was sent.' });
  p.journal.append({ t: 'post', id: 'x1', text: 'while away' });
  p.fail();
  await until(() => p.copy.message('x1'), 'what it missed');
  assert.equal(p.copies.why(p.conv), undefined);
  assert.deepEqual(said, ['server is offline.', undefined]);
});

test('server goes away while a read waits there — it is not waited for, and asked again once it is back', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  const leave = p.copies.watch(p.conv, 'web:owen');
  t.after(leave);
  await until(() => p.reads() > 0, 'a read');
  p.away(true);
  await until(() => p.copies.why(p.conv) === 'server is offline.', 'the sentence');
  p.journal.append({ t: 'post', id: 'x1', text: 'written after its restart' });
  p.away(false);
  await until(() => p.copy.message('x1'), 'what it wrote');
  assert.equal(p.copies.why(p.conv), undefined);
});

test('server is back and has nothing new — the first read does not wait for news, so the page stops saying it is offline; the next one waits again', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  p.fail({ unsent: 'no answer', why: 'offline' });
  t.after(p.copies.watch(p.conv, 'web:owen'));
  await until(() => p.copies.why(p.conv) === 'server is offline.', 'the sentence');
  p.fail();
  await until(() => p.copies.why(p.conv) === undefined, 'no sentence');
  const back = p.asked.at(-1)!;
  assert.ok(back.waits <= 1_000, `it waits ${back.waits} ms for news`);
  await until(() => p.asked.at(-1) !== back, 'the next read');
  assert.ok(p.asked.at(-1)!.waits > 40_000);
});

test('server restarted during the turn — its status is gone and the message is still marked as worked on: it is read on, nobody looking, until the answer is there', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  const said = await p.copies.say(p.conv, OWEN, 'a long one');
  assert.ok('id' in said);
  p.journal.append({ t: 'mark', id: said.id, mark: 'working', op: 'add' });
  p.journal.append({ t: 'post', id: 's1', thread: said.id, view: { kind: 'status', line: 'Working', turnId: 't1', notify: '' } });
  await until(() => p.copy.message('s1'), 'the status');
  p.journal.append({ t: 'update', id: 's1', view: { kind: 'text', text: 'Reconnected after a restart' } });
  await new Promise((r) => setTimeout(r, 1500)); // well past the tail of Owen's message
  p.journal.append({ t: 'post', id: 'a1', thread: said.id, view: { kind: 'answer', markdown: 'Line 12.' } });
  p.journal.append({ t: 'mark', id: said.id, mark: 'working', op: 'remove' });
  await until(() => p.copy.message('a1'), 'the answer');
  same(p.copy, p.journal);
});

test('A line no release would write — it keeps its number and shows nothing; a time far ahead keeps nobody reading', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  const line = (x: object): void => void p.journal.append(x as never);
  line({ t: 'post', id: 'm1', text: 'hello', by: { id: 'web.owen@laptop' } });
  line({ t: 'mark', id: 'm1', mark: { toString: 1 }, op: 'add' });
  line({ t: 'mark', id: 'm1', mark: 'done', op: 'explode' });
  line({ t: 'tally', id: 'm1', good: 'x', bad: 1 });
  line({ t: 'post', id: 'm2', text: 'x', visibleTo: { a: 1 } });
  line({ t: 'post', id: 's9', at: '2126-01-01T00:00:00.000Z', view: { kind: 'status', line: 'Working', turnId: 't', notify: '' } });
  const leave = p.copies.watch(p.conv, 'web:owen');
  await until(() => p.copy.seq === 6, 'every number');
  leave();
  assert.deepEqual([p.copy.message('m1')!.marks, p.copy.message('m1')!.tally, p.copy.message('m2')], [[], undefined, undefined]);
  await new Promise((r) => setTimeout(r, 1200));
  const n = p.reads();
  await idle();
  assert.equal(p.reads(), n, 'nothing here is waited for');
});

test('A node that writes without end — the copy stops at its limit and says so, and the reads do not follow one another at once', async (t) => {
  const p = pair({ maxCopy: 40_000 });
  t.after(() => p.copies.stop());
  t.after(p.copies.watch(p.conv, 'web:owen'));
  for (let i = 0; i < 9; i++) p.journal.append({ t: 'post', id: `b${i}`, text: 'x'.repeat(10_000) });
  await until(() => p.copies.why(p.conv), 'the sentence');
  assert.equal(p.copies.why(p.conv), 'The conversation with shop has outgrown what this node keeps of it: nothing more is read.');
  const n = p.reads();
  await idle();
  assert.equal(p.reads(), n);
});

test('What came cannot be kept, or a page fails to show it — the process goes on, the room says so, and it is read again once somebody opens it', async (t) => {
  t.mock.method(console, 'error', () => {});
  const p = pair();
  t.after(() => p.copies.stop());
  const off = p.copy.subscribe(() => {
    throw new Error('a page that cannot draw it');
  });
  p.journal.append({ t: 'post', id: 'x1', text: 'one' });
  t.after(p.copies.watch(p.conv, 'web:owen'));
  await until(() => p.copies.why(p.conv) === 'What server answered could not be kept here.', 'the sentence');
  off();
  p.journal.append({ t: 'post', id: 'x2', text: 'two' });
  t.after(p.copies.watch(p.conv, 'web:owen'));
  await until(() => p.copy.message('x2'), 'the next line');
  assert.equal(p.copies.why(p.conv), undefined);
});

test('A stray file beside the copies — the start reads past it', () => {
  const p = pair();
  writeFileSync(join(p.dir, '.DS_Store'), 'x');
  mkdirSync(join(p.dir, 'bluefin'), { recursive: true });
  writeFileSync(join(p.dir, 'bluefin', 'notes.txt'), 'x');
  p.copies.resume();
  assert.deepEqual(p.copies.kept('bluefin'), []);
  p.copies.stop();
});

test('The rule is taken back — the room keeps what it has, says why, and asks no more until somebody opens it', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  const leave = p.copies.watch(p.conv, 'web:owen');
  p.journal.append({ t: 'post', id: 'x1', text: 'hello' });
  await until(() => p.copy.message('x1'), 'the message');
  p.fail({ ended: 'refused: not allowed' } as Sent);
  await until(() => p.copies.why(p.conv), 'the sentence');
  assert.equal(p.copies.why(p.conv), 'server no longer opens shop to this node.');
  const n = p.reads();
  await idle();
  assert.equal(p.reads(), n, 'a refusal is not asked again');
  assert.ok(p.copy.message('x1'), 'the copy stays readable');
  const second = p.copies.watch(p.conv, 'web:sam');
  await until(() => p.reads() > n, 'asked again by whoever opens it');
  leave();
  second();
});

test('No answer to a message — it may have arrived, and is not sent again by itself', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  p.fail({ ended: 'no answer' } as Sent);
  const r = await p.copies.say(p.conv, OWEN, 'hello');
  assert.match((r as { why: string }).why, /may have arrived/);
  assert.equal(p.asked.filter((a) => 'say' in a.input).length, 1);
});

test('server lost its journal — the copy is dropped and read from the start', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  const seed = p.copies.conversation(p.conv);
  for (let i = 0; i < 4; i++) seed.take({ t: 'post', id: `old${i}`, at: new Date().toISOString(), seq: i + 1, text: 'old' });
  p.journal.append({ t: 'post', id: 'n1', text: 'new' });
  const leave = p.copies.watch(p.conv, 'web:owen');
  await until(() => p.copy.message('n1'), 'the new journal');
  same(p.copy, p.journal);
  leave();
});

test('Another machine under the same name shows none of the old one\'s conversation; a node this one does not know has no room', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  await p.copies.say(p.conv, OWEN, 'hello');
  assert.deepEqual(p.copies.kept('bluefin'), [ROOM]);
  p.rekey('another key');
  assert.notEqual(p.copies.convOf(ROOM), p.conv);
  assert.deepEqual(p.copies.kept('bluefin'), []);
  assert.equal(p.copies.convOf({ ...ROOM, node: 'vm' }), undefined);
  assert.equal(p.copies.convOf({ ...ROOM, slug: '../x' }), undefined);
  assert.deepEqual(p.copies.kept('harbor'), []);
});

test('A line of a newer release keeps its number, whatever it says', async (t) => {
  const p = pair();
  t.after(() => p.copies.stop());
  p.journal.append({ t: 'post', id: 'x1', view: { kind: 'hologram' } } as never);
  p.journal.append({ t: 'teleport', id: 42 } as never);
  p.journal.append({ t: 'post', id: '../../etc', text: 'bad id' });
  p.journal.append({ t: 'post', id: 'x2', text: 'plain' });
  const leave = p.copies.watch(p.conv, 'web:owen');
  await until(() => p.copy.message('x2'), 'the last line');
  leave();
  assert.equal(p.copy.seq, 4);
  assert.deepEqual(p.copy.all().map((m) => m.id), ['x1', 'x2']);
});

test('Every way an ask ends has its sentence, and says whether asking again helps', () => {
  const t = (s: unknown, before = false) => whyNot(s as never, ROOM, before);
  assert.deepEqual(t({ ended: 'refused: not allowed' }), { why: 'server does not open shop to this node.', closed: true });
  assert.deepEqual(t({ ended: 'refused: not allowed', why: 'there is no such thread' }), { why: 'server refused: there is no such thread.', closed: true });
  assert.deepEqual(t({ ended: 'not a member' }), { why: 'server does not count this node as one of bluefin.', closed: true });
  assert.deepEqual(t({ ended: 'no answer' }), { why: 'server did not answer.', closed: false });
  assert.deepEqual(t({ unsent: 'not a member', why: '`server` is no member node of bluefin here' }), { why: 'Nothing can be asked of server: server is no member node of bluefin here.', closed: true });
  assert.deepEqual(t({ rejected: 'rate limited' }), { why: 'The hub did not pass it on to server: rate limited.', closed: false });
});
