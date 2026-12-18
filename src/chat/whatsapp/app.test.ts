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
  await h.driver.post({ conv: DM }, { kind: 'status', line: '…', turnId: 't7', notify: '' });
  await h.driver.post({ conv: DM }, { kind: 'question', questions: [{ question: 'Q', header: '', multiSelect: true, options: [{ label: 'a', description: '' }, { label: 'b', description: '' }, { label: 'c', description: '' }] }], picks: new Map(), multi: true, qid: 'q1', done: false });
  await dispatch(msg({ text: '/cancel' }), h.deps);
  await dispatch(msg({ text: '/steps' }), h.deps);
  await dispatch(msg({ text: '1,3' }), h.deps);
  await h.driver.update({ conv: DM, id: 'x' }, { kind: 'answer', markdown: 'done', opts: { followUp: { key: 'k', channel: DM } } });
  await dispatch(msg({ text: '/new' }), h.deps);
  assert.deepEqual(h.seen, [
    `command ${DM} status`,
    'action cancel_turn t7',
    'action show_trail t7',
    'action answer_q {"qid":"q1","qi":0,"oi":0}',
    'action answer_q {"qid":"q1","qi":0,"oi":2}',
    'action submit_q q1',
    'action session_restart {"key":"k","channel":"' + DM + '"}',
  ]);
  assert.match(h.sent.find((s) => s.includes('Nothing is running')) ?? '', /Nothing is running here/);
});

test('a voice note is named in the text and fetches no file', async () => {
  const h = harness({ [DM]: 'shop' });
  await dispatch(msg({ text: '', media: { kind: 'audio', mime: 'audio/ogg' } }), h.deps);
  assert.deepEqual(h.seen, [`message ${DM} - direct [a voice note came along, which this chat does not read yet]`]);
});
