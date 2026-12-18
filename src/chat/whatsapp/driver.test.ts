// The driver against a recorder of the Cloud API: what is sent, in what order, and what is not sent at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whatsappDriver } from './driver.js';
import type { OutPayload, WhatsAppApi } from './api.js';
import type { ChatAction } from '../driver.js';

function recorder() {
  const sent: { to: string; p: OutPayload }[] = [];
  let n = 0;
  const api: WhatsAppApi = {
    send: async (to, p) => {
      sent.push({ to, p });
      return { id: `wamid.OUT${++n}` };
    },
    media: async () => undefined,
  };
  return { api, sent };
}
const kinds = (sent: { p: OutPayload }[]) => sent.map(({ p }) => (p.type === 'interactive' ? `interactive:${p.interactive.type}` : p.type));

test('the status is not sent at first; once the delay passed, one working message; the answer is a new message', async () => {
  const { api, sent } = recorder();
  let t = 0;
  const d = whatsappDriver(api, { statusDelayMs: 20_000, allowed: () => true, now: () => t });
  const ref = await d.post({ conv: '15550001111' }, { kind: 'status', line: 'Thinking…', turnId: 't1', notify: 'Working…' });
  assert.match(ref.id, /^pending:/);
  await d.update(ref, { kind: 'status', line: 'Reading…', turnId: 't1', notify: '' });
  assert.equal(sent.length, 0);
  t = 25_000;
  await d.update(ref, { kind: 'status', line: 'Testing…', turnId: 't1', notify: '' });
  await d.update(ref, { kind: 'status', line: 'Still testing…', turnId: 't1', notify: '' });
  assert.deepEqual(kinds(sent), ['interactive:button']);
  await d.update(ref, { kind: 'answer', markdown: 'All green.' });
  assert.deepEqual(kinds(sent), ['interactive:button', 'text']);
  assert.deepEqual(sent[1], { to: '15550001111', p: { type: 'text', text: { body: 'All green.', preview_url: false } } });
});

test('a quick turn sends its answer alone; refresh-only updates send nothing', async () => {
  const { api, sent } = recorder();
  const d = whatsappDriver(api, { statusDelayMs: 20_000, allowed: () => true, now: () => 0 });
  const ref = await d.post({ conv: '15550001111' }, { kind: 'status', line: '…', turnId: 't', notify: '' });
  await d.update(ref, { kind: 'answer', markdown: 'Done' });
  await d.update(ref, { kind: 'status', line: 'late tick', turnId: 't', notify: '' });
  await d.update({ conv: '15550001111', id: 'wamid.X' }, { kind: 'line', text: 'headline' });
  await d.update({ conv: '15550001111', id: 'wamid.X' }, { kind: 'backgroundDone', label: 'done', steps: 1, elapsedMs: 1 });
  assert.deepEqual(kinds(sent), ['text']);
});

test('a long text with controls: the text in parts, the controls on the last, whose body fits 1024', async () => {
  const { api, sent } = recorder();
  const d = whatsappDriver(api, { statusDelayMs: 0, allowed: () => true });
  const markdown = `${'a'.repeat(4000)}\n\n${'b'.repeat(2000)}`;
  const ref = await d.post({ conv: '15550001111' }, { kind: 'answer', markdown, opts: { rate: { turnId: 't', slug: 's', key: 'k' } } });
  assert.equal(ref.id, 'wamid.OUT1');
  assert.deepEqual(kinds(sent), ['text', 'text', 'interactive:button']);
  const last = sent.at(-1)!.p;
  assert.ok(last.type === 'interactive' && last.interactive.body.text.length <= 1024);
});

test('marks: one reaction at a time, and a stale remove leaves the newer mark', async () => {
  const { api, sent } = recorder();
  const d = whatsappDriver(api, { statusDelayMs: 0, allowed: () => true });
  const msg = { conv: '15550001111', id: 'wamid.IN1' };
  await d.mark(msg, 'working', 'add');
  await d.mark(msg, 'working', 'remove');
  await d.mark(msg, 'done', 'add');
  await d.mark(msg, 'working', 'remove'); // already replaced: nothing sent
  assert.deepEqual(sent.map(({ p }) => (p.type === 'reaction' ? p.reaction.emoji : '?')), ['👀', '', '✅']);
});

test('a reply goes to the chat it came from; a direct chat opens only for an allowed number', async () => {
  const { api, sent } = recorder();
  const d = whatsappDriver(api, { statusDelayMs: 0, allowed: (u) => u === '15550001111' });
  await d.reply({ ctx: { conv: '15550001111', user: '15550001111' } }, { kind: 'text', text: 'only you' });
  assert.equal(sent[0]?.to, '15550001111');
  assert.equal(await d.openDirect('15550001111'), '15550001111');
  assert.equal(await d.openDirect('15550009999'), undefined);
});

test('dialogs: a trail is a message, a ticket waits for its content, feedback sends nothing; a rating tap gets 🙏', async () => {
  const { api, sent } = recorder();
  const d = whatsappDriver(api, { statusDelayMs: 0, allowed: () => true });
  const action: ChatAction = { id: 'x', value: '', actor: { user: '15550001111' }, where: { conv: '15550001111' }, canDialog: true, ctx: { conv: '15550001111', user: '15550001111', msgId: 'wamid.TAP' } };
  await d.openDialog(action, { kind: 'trail', trail: { steps: ['a'], elapsedMs: 1, done: true } });
  const held = await d.openDialog(action, { kind: 'ticketLoading', id: 'SUP-1' });
  assert.equal(sent.length, 1);
  await d.updateDialog(held!, { kind: 'ticketUnavailable', id: 'SUP-1' });
  assert.equal(await d.openDialog(action, { kind: 'feedback', meta: { turnId: 't', slug: 's', key: 'k' } }), undefined);
  await d.refreshRating(action, { good: 1, bad: 0 });
  assert.deepEqual(kinds(sent), ['text', 'text', 'reaction']);
  assert.deepEqual(sent[2]?.p, { type: 'reaction', reaction: { message_id: 'wamid.TAP', emoji: '🙏' } });
});
