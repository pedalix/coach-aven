// The driver against a recorder of the linked account: what is sent, edited and reacted, and what a chat's words
// will stand for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whatsappDriver, type WaClient } from './driver.js';
import type { ChatAction } from '../driver.js';

function recorder() {
  const calls: string[] = [];
  let n = 0;
  const client: WaClient = {
    sendText: async (chat, text) => (calls.push(`send ${chat} ${text.split('\n')[0]}`), `M${++n}`),
    editText: async (chat, id, text) => void calls.push(`edit ${id} ${text.split('\n')[0]}`),
    react: async (chat, msg, emoji) => void calls.push(`react ${msg.id}${msg.participant ? `@${msg.participant}` : ''} ${emoji || '(none)'}`),
    sendFile: async (chat, f) => void calls.push(`file ${chat} ${f.name} ${f.mime}`),
    typing: async (chat, on) => void calls.push(`typing ${chat} ${on ? 'on' : 'off'}`),
  };
  return { client, calls };
}
const C = '15550001111@s.whatsapp.net';

test('a turn shows nothing of its machinery: "typing…" while it works, then the answer alone', async () => {
  const { client, calls } = recorder();
  let t = 0;
  const ticks: (() => void)[] = [];
  const d = whatsappDriver(client, { statusMinMs: 3000, known: () => true, now: () => t, setInterval: ((f: () => void) => (ticks.push(f), ticks.length)) as never, clearInterval: (() => {}) as never });
  const ref = await d.post({ conv: C }, { kind: 'status', line: 'Preparing the sandbox…', turnId: 't1', notify: '' });
  assert.equal(d.chatState(C).turnId, 't1', '/cancel and /steps reach the turn');
  await d.update(ref, { kind: 'status', line: 'Reading…', turnId: 't1', notify: '' });
  t = 10_000;
  ticks[0]!(); // "typing…" renewed
  await d.update(ref, { kind: 'background', turnId: 't1', elapsedMs: 900_000 });
  await d.update(ref, { kind: 'answer', markdown: '**7** tests pass' });
  await d.update(ref, { kind: 'status', line: 'late tick', turnId: 't1', notify: '' });
  // After a restart the recovered turn answers over a reference this process never saw: the answer still goes out.
  await d.update({ conv: C, id: 'quiet:77' }, { kind: 'status', line: 'recovered tick', turnId: 't0', notify: '' });
  await d.update({ conv: C, id: 'quiet:77' }, { kind: 'answer', markdown: 'recovered answer' });
  assert.deepEqual(calls, [`typing ${C} on`, `typing ${C} on`, `typing ${C} off`, `send ${C} *7* tests pass`, `send ${C} recovered answer`]);
  assert.equal(d.chatState(C).turnId, undefined, 'the turn answered: nothing to cancel');
});

test('a turn backgrounded: its answer posted anew, the epitaph shows nothing; a canceled turn says so', async () => {
  const { client, calls } = recorder();
  const d = whatsappDriver(client, { statusMinMs: 0, known: () => true, setInterval: (() => 1) as never, clearInterval: (() => {}) as never });
  const ref = await d.post({ conv: C }, { kind: 'status', line: '…', turnId: 't2', notify: '' });
  await d.post({ conv: C }, { kind: 'answer', markdown: 'late answer' });
  await d.update(ref, { kind: 'backgroundDone', label: 'done', steps: 3, elapsedMs: 1 });
  const ref2 = await d.post({ conv: C }, { kind: 'status', line: '…', turnId: 't3', notify: '' });
  await d.update(ref2, { kind: 'text', text: '🚫 Canceled' });
  assert.deepEqual(calls, [`typing ${C} on`, `send ${C} late answer`, `typing ${C} off`, `typing ${C} on`, `typing ${C} off`, `send ${C} 🚫 Canceled`]);
});

test('marks: 👀 while working and ❌ on failure; a turn that ended well shows no ✅', async () => {
  const { client, calls } = recorder();
  const d = whatsappDriver(client, { statusMinMs: 0, known: () => true });
  const m = { conv: C, id: 'IN9' };
  await d.mark(m, 'working', 'add');
  await d.mark(m, 'working', 'remove');
  await d.mark(m, 'done', 'add');
  await d.mark(m, 'failed', 'add');
  assert.deepEqual(calls, ['react IN9 👀', 'react IN9 (none)', 'react IN9 ❌']);
});

test('an open question is remembered until it is answered', async () => {
  const { client } = recorder();
  const d = whatsappDriver(client, { statusMinMs: 0, known: () => true });
  const q = { question: 'Which?', header: '', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] };
  const ref = await d.post({ conv: C }, { kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'q1', done: false });
  assert.deepEqual(d.chatState(C).question, { qid: 'q1', questions: 1, multi: false, picks: [[]], msgId: 'M1' });
  await d.update(ref, { kind: 'question', questions: [q], picks: new Map([[0, new Set([1])]]), multi: false, qid: 'q1', done: true });
  assert.equal(d.chatState(C).question, undefined);
});

test('an answer posted as a new message (a hook\'s) leaves the open question answerable; the turn\'s own answer closes it', async () => {
  const { client, calls } = recorder();
  const d = whatsappDriver(client, { statusMinMs: 0, known: () => true, setInterval: (() => 1) as never, clearInterval: (() => {}) as never });
  const q = { question: 'Which?', header: '', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] };
  const working = await d.post({ conv: C }, { kind: 'status', line: '…', turnId: 't1', notify: '' });
  await d.post({ conv: C }, { kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'q1', done: false });
  await d.post({ conv: C }, { kind: 'answer', markdown: '**Deploy summary**\n\nAll green.' });
  assert.deepEqual(d.chatState(C).question, { qid: 'q1', questions: 1, multi: false, picks: [[]], msgId: 'M1' }, 'still open after the hook\'s post');
  await d.update(working, { kind: 'answer', markdown: 'Used B.' });
  assert.equal(d.chatState(C).question, undefined, 'the turn answered');
  assert.deepEqual(calls.filter((c) => c.startsWith('send')).slice(1), [`send ${C} *Deploy summary*`, `send ${C} Used B.`]);
});

test('a backgrounded turn\'s answer posted anew leaves its question open; the turn\'s settle closes it over the question\'s message', async () => {
  const { client } = recorder();
  const d = whatsappDriver(client, { statusMinMs: 0, known: () => true, setInterval: (() => 1) as never, clearInterval: (() => {}) as never });
  const q = { question: 'Which?', header: '', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] };
  const question = await d.post({ conv: C }, { kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'q1', done: false });
  await d.post({ conv: C }, { kind: 'answer', markdown: 'late answer' });
  assert.equal(d.chatState(C).question?.qid, 'q1', 'an answer posted anew closes no question');
  // What src/turn.ts does when a turn settles with a question still open: the question's own message is rewritten.
  await d.update(question, { kind: 'text', text: '⌛ Question closed' });
  assert.equal(d.chatState(C).question, undefined, 'a number is no longer read as a pick');
});

test('an edit WhatsApp refuses: a tick is dropped, a view that says something new is sent anew', async () => {
  const { client, calls } = recorder();
  client.editText = async () => {
    throw new Error('too old');
  };
  const d = whatsappDriver(client, { statusMinMs: 0, known: () => true });
  await d.update({ conv: C, id: 'OLD' }, { kind: 'status', line: 'tick', turnId: 't', notify: '' });
  await d.update({ conv: C, id: 'OLD' }, { kind: 'text', text: '🚫 Canceled' });
  assert.deepEqual(calls, [`send ${C} 🚫 Canceled`]);
});

test('marks: one reaction at a time, on the sender in a group; a stale remove leaves the newer', async () => {
  const { client, calls } = recorder();
  const d = whatsappDriver(client, { statusMinMs: 0, known: () => true });
  const g = { conv: '120363000000000001@g.us', id: 'IN1' };
  d.remember(g, '88000000000002@lid');
  await d.mark(g, 'working', 'add');
  await d.mark(g, 'working', 'remove');
  await d.mark(g, 'failed', 'add');
  await d.mark(g, 'working', 'remove');
  assert.deepEqual(calls, ['react IN1@88000000000002@lid 👀', 'react IN1@88000000000002@lid (none)', 'react IN1@88000000000002@lid ❌']);
});

test('files go into the chat; a direct chat opens only for a known number; dialogs are messages, feedback is nothing', async () => {
  const { client, calls } = recorder();
  const d = whatsappDriver(client, { statusMinMs: 0, known: (n) => n === '15550001111' });
  await d.postFiles({ conv: C }, [{ name: 'chart.png', mime: 'image/png', data: Buffer.from('x') }, { name: 'notes.md', mime: 'text/markdown', data: Buffer.from('y') }]);
  assert.equal(await d.openDirect('15550001111'), C);
  assert.equal(await d.openDirect('15550009999'), undefined);
  const action: ChatAction = { id: 'x', value: '', actor: { user: '15550001111' }, where: { conv: C }, canDialog: true, ctx: { conv: C } };
  await d.openDialog(action, { kind: 'trail', trail: { steps: ['Read a.ts'], elapsedMs: 1000, done: true } });
  assert.equal(await d.openDialog(action, { kind: 'feedback', meta: { turnId: 't', slug: 's', key: 'k' } }), undefined);
  const held = await d.openDialog(action, { kind: 'ticketLoading', id: 'SUP-1' });
  await d.updateDialog(held!, { kind: 'ticketUnavailable', id: 'SUP-1' });
  assert.deepEqual(calls, [`file ${C} chart.png image/png`, `file ${C} notes.md text/markdown`, `send ${C} 🧭 *1 step · 1s*`, `send ${C} Could not load SUP-1.`]);
});
