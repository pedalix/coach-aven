// Golden payloads for the Slack driver's message views that the recorded scenarios can't
// reach without network (the autofix and YouTrack pollers read GitHub/YouTrack first): each
// view must produce EXACTLY the chat.postMessage payload the pollers used to build inline.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bolt from '@slack/bolt';
import { RecordingApi } from './twin.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { renderMessageView, slackDriver } from './driver.js';
import { autofixNotifyBlocks, shortRepo, ticketCardBlocks } from './blocks.js';
import { CARDS } from '../../fixtures/chat/proposal/cases.js';
import type { PrWatch } from '../../state.js';
import type { Ticket } from '../../trackers/tracker.js';

let api: RecordingApi;
let d: ReturnType<typeof slackDriver>;
before(async () => {
  api = new RecordingApi();
  const url = await api.start();
  d = slackDriver(new bolt.webApi.WebClient('xoxb-t', { slackApiUrl: url, retryConfig: { retries: 0 } }));
});
after(() => api.stop());

// What the old inline call sent, through the same client serialization.
async function oldPayload(args: Record<string, unknown>): Promise<unknown> {
  api.reset();
  await d.client.chat.postMessage(args as never);
  return api.calls[0].payload;
}
async function newPayload(run: () => Promise<unknown>): Promise<unknown> {
  api.reset();
  await run();
  return api.calls[0].payload;
}

const watch = { repo: 'Org/alpha', number: 7, slug: 'alpha', channel: 'C1', createdBy: 'U1', createdAt: '2026-10-15T00:00:00.000Z' } as PrWatch;
const ticket: Ticket = {
  id: 'SUP-12',
  summary: 'Checkout fails on Safari',
  description: 'Steps: open checkout, pay.',
  url: 'https://yt.example/issue/SUP-1',
  projects: ['SUP'],
  tags: ['aven'],
  createdAt: '2026-10-13T09:00:00.000Z',
  reporter: 'ann',
  fields: [{ name: 'Priority', value: 'Critical' }],
  links: [],
};

// Outbound files (outbound-files): one uploadV2 — an upload URL per file, the bytes to it, ONE completion into the
// thread; a refused completion throws (the core names the files, the driver posts nothing itself).
test('driver: postFiles — upload URL, bytes, one completion in the thread', async () => {
  api.reset();
  await d.postFiles({ conv: 'C1', thread: '100.1' }, [{ name: 'chart.png', mime: 'image/png', data: Buffer.from('png-bytes') }]);
  assert.deepEqual(
    api.calls.map((c) => [c.method, c.payload]),
    [
      ['files.getUploadURLExternal', { filename: 'chart.png', length: '9' }],
      ['upload/1', { bytes: true }],
      ['files.completeUploadExternal', { files: JSON.stringify([{ id: 'F1', title: 'chart.png' }]), channel_id: 'C1', thread_ts: '100.1' }],
    ],
  );
  api.reset();
  await d.postFiles({ conv: 'C1' }, [
    { name: 'a.png', mime: 'image/png', data: Buffer.from('a') },
    { name: 'b.csv', mime: 'text/csv', data: Buffer.from('b') },
  ]);
  const done = api.of('files.completeUploadExternal');
  assert.equal(done.length, 1, 'two files, one message');
  assert.equal(done[0].payload.channel_id, 'C1');
  assert.equal('thread_ts' in done[0].payload, false, 'a channel post has no thread');
  assert.deepEqual((JSON.parse(String(done[0].payload.files)) as { title: string }[]).map((f) => f.title).sort(), ['a.png', 'b.csv']);
  api.failures['files.completeUploadExternal'] = 'not_in_channel';
  try {
    await assert.rejects(d.postFiles({ conv: 'C1' }, [{ name: 'c.png', mime: 'image/png', data: Buffer.from('c') }]), /not_in_channel/);
  } finally {
    delete api.failures['files.completeUploadExternal'];
  }
});

test('driver golden: autofix notice', async () => {
  const notes = ['CI failed (build)', 'new review from bob'];
  assert.deepEqual(
    await newPayload(() => d.post({ conv: 'C1' }, { kind: 'autofixNotice', watch, notes })),
    await oldPayload({ channel: 'C1', text: `${shortRepo(watch.repo)}#${watch.number}: ${notes.join('; ')}`, blocks: autofixNotifyBlocks(watch, notes) }),
  );
});

test('driver golden: autofix stopped-watching line', async () => {
  const text = `:checkered_flag: ${shortRepo(watch.repo)}#${watch.number} merged — stopped watching.`;
  assert.deepEqual(await newPayload(() => d.post({ conv: 'C1' }, { kind: 'text', text })), await oldPayload({ channel: 'C1', text }));
});

test('driver golden: routine empty-slot skip line', async () => {
  const text = '📊 Daily digest — ⏭ nothing new since 08:30';
  assert.deepEqual(await newPayload(() => d.post({ conv: 'C1' }, { kind: 'text', text })), await oldPayload({ channel: 'C1', text }));
});

for (const extras of ['', 'P1 · 2d old']) {
  test(`driver golden: ticket header (extras: ${JSON.stringify(extras)})`, async () => {
    const url = 'https://yt.example/issue/SUP-12';
    assert.deepEqual(
      await newPayload(() => d.post({ conv: 'C1' }, { kind: 'ticketHeader', ticket, url, extras })),
      await oldPayload({ channel: 'C1', text: `:ticket: <${url}|${ticket.id}> — ${ticket.summary}${extras ? `  ·  ${extras}` : ''}` }),
    );
  });
}

test('driver golden: ticket card in the thread', async () => {
  const url = 'https://yt.example/issue/SUP-12';
  assert.deepEqual(
    await newPayload(() =>
      d.post({ conv: 'C1', thread: '5.0' }, { kind: 'ticketCard', ticket, url, attachmentNames: ['shot.png'], flaggedBy: 'Ann' }),
    ),
    await oldPayload({ channel: 'C1', thread_ts: '5.0', text: `${ticket.id}: ${ticket.summary}`, blocks: ticketCardBlocks(ticket, url, ['shot.png'], 'Ann') }),
  );
});

test('driver golden: ops alert', async () => {
  const text = ':warning: CoachAven: sandbox disk at 91%';
  assert.deepEqual(await newPayload(() => d.post({ conv: 'C_ALERTS' }, { kind: 'text', text })), await oldPayload({ channel: 'C_ALERTS', text }));
});

test('driver golden: a headline rewrite changes only the text', async () => {
  api.reset();
  await d.update({ conv: 'C1', id: '9.9' }, { kind: 'line', text: '📊 Digest — shipped 3 PRs' });
  assert.deepEqual(api.calls[0].payload, { channel: 'C1', ts: '9.9', text: '📊 Digest — shipped 3 PRs' });
});

test('driver golden: a post and an update in a marked conversation carry the aven_marked metadata; an unmarked one carries none (agent-messaging D14)', async () => {
  const view = { kind: 'answer' as const, markdown: 'Orders dropped because …' };
  const marked = (await newPayload(() => d.post({ conv: 'C1', thread: '100.1', marked: true }, view))) as Record<string, unknown>;
  assert.deepEqual(JSON.parse(String(marked.metadata)), { event_type: 'aven_marked', event_payload: {} });
  const plain = (await newPayload(() => d.post({ conv: 'C1', thread: '100.1' }, view))) as Record<string, unknown>;
  assert.equal('metadata' in plain, false);
  api.reset();
  const ref = await d.post({ conv: 'C1', thread: '100.1', marked: true }, view);
  assert.equal(ref.marked, true, 'the message keeps the mark, so its updates carry it');
  const updated = (await newPayload(() => d.update(ref, { kind: 'text', text: 'canceled' }))) as Record<string, unknown>;
  assert.deepEqual(JSON.parse(String(updated.metadata)), { event_type: 'aven_marked', event_payload: {} });
});

// chat-write-path 4.4: the proposal card in each state (src/fixtures/chat/proposal/cases.ts, shared with Teams and the
// web). Re-snapshot on purpose with UPDATE_SNAPSHOTS=1.
test('driver golden: the proposal card — Apply and Dismiss carry the proposal’s id alone while pending; the outcome once decided', () => {
  const SNAP = new URL('../../fixtures/chat/proposal/slack.json', import.meta.url).pathname;
  const got = Object.fromEntries(Object.entries(CARDS).map(([k, v]) => [k, renderMessageView(v)]));
  if (process.env.UPDATE_SNAPSHOTS === '1' || !existsSync(SNAP)) writeFileSync(SNAP, JSON.stringify(got, null, 2) + '\n');
  assert.deepEqual(got, JSON.parse(readFileSync(SNAP, 'utf8')));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Slack block union
  const actions = (k: string) => got[k]!.blocks!.filter((b: any) => b.type === 'actions').flatMap((b: any) => b.elements.map((e: any) => [e.action_id, e.value]));
  assert.deepEqual(actions('newTool'), [['proposal_apply', 'a1'.repeat(12)], ['proposal_dismiss', 'a1'.repeat(12)]]);
  for (const k of ['applied', 'dismissed', 'expired']) assert.deepEqual(actions(k), [], `${k}: no controls`);
});

// session-authority 4.7, chat-write-path 4.7: the Home with the rules on and writes let, and the ⚙️ Session card with the
// session's id and owner — pinned in a golden file of their own; re-snapshot on purpose with UPDATE_SNAPSHOTS=1. With
// both off the Home is today's, block for block (and the recorded Home scenarios in src/fixtures/chat/interactions/ pin it).
test('driver golden: the Home with the rules on and writes let; the Session card with the session’s id and owner', async () => {
  const { renderHomeView, renderPrivateView } = await import('./driver.js');
  const SNAP = new URL('../../fixtures/chat/rules/slack.json', import.meta.url).pathname;
  const home = { kind: 'home' as const, projects: [{ slug: 'shop', repos: ['bluefin/shop'] }] as never, prefix: 'aven-' };
  const info = { slug: 'shop', repos: ['bluefin/shop'], mcp: ['tracker'], hasSession: true, sessionSince: '2026-12-10T09:30:00.000Z', turnInFlight: false, prCreated: false };
  const got = {
    home: renderHomeView({ ...home, rules: true, writes: true }),
    sessionPanel: renderPrivateView({ kind: 'sessionPanel', info: { ...info, session: { id: 'thread:1733832000.1234', owner: 'slack:U0OWEN' } }, value: '{}' }),
    sessionPanelNobody: renderPrivateView({ kind: 'sessionPanel', info: { ...info, session: { id: 'cron:r1:shop' } }, value: '{}' }),
  };
  if (process.env.UPDATE_SNAPSHOTS === '1' || !existsSync(SNAP)) writeFileSync(SNAP, JSON.stringify(got, null, 2) + '\n');
  assert.deepEqual(got, JSON.parse(readFileSync(SNAP, 'utf8')));
  assert.deepEqual(renderHomeView({ ...home, rules: false, writes: false }), renderHomeView(home), 'off: today’s Home');
});

// An Asana gid says nothing to a reader: where the tracker gives a label, the header and the notification carry it.
test('a ticket with a label is named by it in the thread header and the card, never by its raw id', () => {
  const ticket = { id: '1200000000000001', label: 'Asana task', summary: 'Login page fails', description: '', fields: [], links: [] } as never;
  const url = 'https://app.asana.com/0/0/1200000000000001';
  assert.equal(renderMessageView({ kind: 'ticketHeader', ticket, url, extras: '2h old' }).text, `:ticket: <${url}|Asana task> — Login page fails  ·  2h old`);
  assert.equal(renderMessageView({ kind: 'ticketCard', ticket, url, attachmentNames: [] }).text, 'Asana task: Login page fails');
});
