// The surface's dispatch with recorders for the core: who reaches it, as what, and what the words do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch, type DispatchDeps, type Handlers } from './app.js';
import { whatsappDriver, type WaClient } from './driver.js';
import type { Incoming } from './events.js';
import type { ChatAction, ChatCommand, ChatMessage } from '../driver.js';
import { RecentSet } from '../../recent.js';

const MIRA = '15550001111';
const DM = `${MIRA}@s.whatsapp.net`;
const GROUP = '120363000000000001@g.us';

function harness(bound: Record<string, string>) {
  const seen: string[] = [];
  const sent: string[] = [];
  const client: WaClient = {
    sendText: async (_c, t) => (sent.push(t), `M${sent.length}`),
    editText: async () => {},
    react: async () => {},
    sendFile: async () => {},
    typing: async () => {},
  };
  const driver = whatsappDriver(client, { statusMinMs: 0, known: () => true });
  const handlers = {
    messages: {
      onMention: async (m: ChatMessage) => void seen.push(`mention ${m.conv} ${m.thread} ${m.text}`),
      onMessage: async (m: ChatMessage) => void seen.push(`message ${m.conv} ${m.thread ?? '-'} ${m.direct ? 'direct' : 'group'} ${m.text}`),
    },
    commands: { run: async (c: ChatCommand) => void seen.push(`command ${c.conv} ${c.text}`) },
    core: { actions: new Proxy({}, { get: (_t, id: string) => async (a: ChatAction) => void seen.push(`action ${id} ${a.value}`) }) },
  } as unknown as Handlers;
  const strangers: string[] = [];
  const recent = new RecentSet(60_000);
  const deps: DispatchDeps = {
    driver, handlers, tenant: '15550100100',
    bound: (chat) => bound[chat], known: (n) => n === MIRA,
    files: () => async () => undefined, claim: (k) => recent.claim(k), stranger: (n) => void strangers.push(n),
    keyOf: (chat, slug, group) => (group ? `whatsapp:thread:${chat}` : `whatsapp:dm:${chat}:${slug}`),
  };
  return { deps, seen, sent, strangers, driver };
}
const msg = (over: Partial<Incoming>): Incoming => ({ id: `ID${Math.random()}`, chat: DM, group: false, sender: MIRA, text: 'hello', mentionsMe: false, repliesToMe: false, ...over });

test('a bound 1:1 chat reaches the core as a direct message; once, however often it is delivered', async () => {
  const h = harness({ [DM]: 'shop' });
  const m = msg({ id: 'A' });
  await dispatch(m, h.deps);
  await dispatch(m, h.deps);
  assert.deepEqual(h.seen, [`message ${DM} - direct hello`]);
});

test('a group: a mention starts the group\'s conversation, a reply continues it, both under the group as the thread', async () => {
  const h = harness({ [GROUP]: 'design' });
  await dispatch(msg({ chat: GROUP, group: true, mentionsMe: true, text: 'sketch the landing page' }), h.deps);
  await dispatch(msg({ chat: GROUP, group: true, repliesToMe: true, text: 'taller' }), h.deps);
  await dispatch(msg({ chat: GROUP, group: true, text: 'just chatting' }), h.deps);
  assert.deepEqual(h.seen, [`mention ${GROUP} ${GROUP} sketch the landing page`, `message ${GROUP} ${GROUP} group taller`]);
});

test('a stranger reaches nothing and gets nothing; a known person in an unbound chat gets its id', async () => {
  const h = harness({});
  await dispatch(msg({ sender: '15550009999', chat: '15550009999@s.whatsapp.net' }), h.deps);
  await dispatch(msg({ chat: GROUP, group: true, mentionsMe: true }), h.deps);
  assert.deepEqual(h.seen, []);
  assert.deepEqual(h.strangers, ['15550009999']);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0]!, /isn't connected to a project\. Its id: `120363000000000001@g\.us`/);
});

test('commands and the words: /status to the router; /cancel, /steps, /new and numbers to the controls they stand for', async () => {
  const h = harness({ [DM]: 'shop' });
  await dispatch(msg({ text: '/aven status' }), h.deps);
  await dispatch(msg({ text: '/cancel' }), h.deps); // nothing running yet
  const status = await h.driver.post({ conv: DM }, { kind: 'status', line: '…', turnId: 't7', notify: '' });
  const q = { question: 'Q', header: '', multiSelect: true, options: [{ label: 'a', description: '' }, { label: 'b', description: '' }, { label: 'c', description: '' }] };
  await h.driver.post({ conv: DM }, { kind: 'question', questions: [q], picks: new Map([[0, new Set([1])]]), multi: true, qid: 'q1', done: false });
  await dispatch(msg({ text: '/cancel' }), h.deps);
  await dispatch(msg({ text: '/steps' }), h.deps);
  await dispatch(msg({ text: '1,3' }), h.deps); // b was picked: a and c pressed, b pressed off
  await h.driver.update(status, { kind: 'answer', markdown: 'done' });
  await dispatch(msg({ text: '/cancel' }), h.deps); // the turn answered: nothing to stop
  await dispatch(msg({ text: '2' }), h.deps); // no question open any more: a message
  await dispatch(msg({ text: '/new' }), h.deps); // a 1:1 chat's own conversation
  await dispatch(msg({ text: '/session' }), h.deps);
  assert.deepEqual(h.seen, [
    `command ${DM} status`,
    'action cancel_turn t7',
    'action show_trail t7',
    'action answer_q {"qid":"q1","qi":0,"oi":0}',
    'action answer_q {"qid":"q1","qi":0,"oi":2}',
    'action answer_q {"qid":"q1","qi":0,"oi":1}',
    'action submit_q q1',
    `message ${DM} - direct 2`,
    `action session_restart {"key":"whatsapp:dm:${DM}:shop","channel":"${DM}"}`,
    `action session_panel {"key":"whatsapp:dm:${DM}:shop","channel":"${DM}"}`,
  ]);
  assert.equal(h.sent.filter((s) => s.includes('Nothing is running here')).length, 2);
  assert.match(h.sent.find((s) => s.includes('Nothing is running')) ?? '', /Nothing is running here/);
});

test('a voice note is named in the text and fetches no file', async () => {
  const h = harness({ [DM]: 'shop' });
  await dispatch(msg({ text: '', media: { kind: 'audio', mime: 'audio/ogg' } }), h.deps);
  assert.deepEqual(h.seen, [`message ${DM} - direct [a voice note came along, which this chat does not read yet]`]);
});

test('a question withdrawn (canceled, closed) is no longer answered by number; a group\'s /new is its thread', async () => {
  const h = harness({ [DM]: 'shop', [GROUP]: 'design' });
  const one = { question: 'Q', header: '', multiSelect: false, options: [{ label: 'a', description: '' }, { label: 'b', description: '' }] };
  const ref = await h.driver.post({ conv: DM }, { kind: 'question', questions: [one], picks: new Map(), multi: false, qid: 'q2', done: false });
  await h.driver.update(ref, { kind: 'text', text: '⌛ Question closed' });
  await dispatch(msg({ text: '2' }), h.deps);
  await h.driver.post({ conv: DM }, { kind: 'question', questions: [one, one], picks: new Map(), multi: false, qid: 'q3', done: false });
  await dispatch(msg({ text: '2' }), h.deps); // one number for two questions: told, nothing pressed
  await dispatch(msg({ chat: GROUP, group: true, mentionsMe: true, text: '/new' }), h.deps);
  assert.deepEqual(h.seen, [`message ${DM} - direct 2`, `action session_restart {"key":"whatsapp:thread:${GROUP}","channel":"${GROUP}","threadTs":"${GROUP}"}`]);
  assert.match(h.sent.at(-1) ?? '', /one number per question, in order: 2 questions/);
});
