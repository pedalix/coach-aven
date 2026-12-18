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
  };
  return { client, calls };
}
const C = '15550001111@s.whatsapp.net';

test('a turn: the working message edited at most once per window, the last view landing; the answer new, the working message a receipt', async () => {
  const { client, calls } = recorder();
  let t = 0;
  const timers: (() => void)[] = [];
  const d = whatsappDriver(client, { statusMinMs: 3000, known: () => true, now: () => t, setTimeout: ((f: () => void) => (timers.push(f), timers.length)) as never });
  const ref = await d.post({ conv: C }, { kind: 'status', line: 'Thinking…', turnId: 't1', notify: '' });
  assert.equal(d.chatState(C).turnId, 't1');
  t = 100;
  await d.update(ref, { kind: 'status', line: 'Reading…', turnId: 't1', notify: '' }); // first edit: at once
  t = 200;
  const a = d.update(ref, { kind: 'status', line: 'Testing…', turnId: 't1', notify: '' });
  const b = d.update(ref, { kind: 'status', line: 'Still testing…', turnId: 't1', notify: '' });
  assert.equal(timers.length, 1);
  timers[0]!();
  await Promise.all([a, b]);
  await d.update(ref, { kind: 'answer', markdown: '**7** tests pass', opts: { followUp: { key: 'whatsapp:dm:x:shop', channel: C } } });
  assert.deepEqual(calls, [`send ${C} ⏳ Thinking…`, 'edit M1 ⏳ Reading…', 'edit M1 ⏳ Still testing…', 'edit M1 ✅ Done — answer below', `send ${C} *7* tests pass`]);
  assert.deepEqual(d.chatState(C).followUp, { key: 'whatsapp:dm:x:shop', channel: C });
});

test('an answer while a tick waits for its window: the tick never lands after the receipt', async () => {
  const { client, calls } = recorder();
  let t = 0;
  const timers: (() => void)[] = [];
  const cleared: unknown[] = [];
  const d = whatsappDriver(client, { statusMinMs: 3000, known: () => true, now: () => t, setTimeout: ((f: () => void) => (timers.push(f), timers.length)) as never, clearTimeout: ((h: unknown) => void cleared.push(h)) as never });
  const ref = await d.post({ conv: C }, { kind: 'status', line: 'a', turnId: 't', notify: '' });
  await d.update(ref, { kind: 'status', line: 'b', turnId: 't', notify: '' });
  const tick = d.update(ref, { kind: 'status', line: 'c', turnId: 't', notify: '' });
  await d.update(ref, { kind: 'answer', markdown: 'done' });
  await tick;
  assert.deepEqual(cleared, [1]);
  assert.deepEqual(calls, [`send ${C} ⏳ a`, 'edit M1 ⏳ b', 'edit M1 ✅ Done — answer below', `send ${C} done`]);
});

test('an open question is remembered until it is answered', async () => {
  const { client } = recorder();
  const d = whatsappDriver(client, { statusMinMs: 0, known: () => true });
  const q = { question: 'Which?', header: '', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] };
  const ref = await d.post({ conv: C }, { kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'q1', done: false });
  assert.deepEqual(d.chatState(C).question, { qid: 'q1', questions: 1, multi: false });
  await d.update(ref, { kind: 'question', questions: [q], picks: new Map([[0, new Set([1])]]), multi: false, qid: 'q1', done: true });
  assert.equal(d.chatState(C).question, undefined);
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
  await d.mark(g, 'done', 'add');
  await d.mark(g, 'working', 'remove');
  assert.deepEqual(calls, ['react IN1@88000000000002@lid 👀', 'react IN1@88000000000002@lid (none)', 'react IN1@88000000000002@lid ✅']);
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
