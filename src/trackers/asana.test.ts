import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadAttachment } from '../attachments.js';
import type { ProjectConfig } from '../projects.js';
import { asanaTracker, mapTask, type RawAsanaTask } from './asana.js';

const BOARD = '1200000000000010';
const raw = (gid: string, over: Partial<RawAsanaTask> = {}): RawAsanaTask => ({
  gid,
  name: `task ${gid}`,
  notes: 'what happens',
  completed: false,
  created_at: '2026-07-01T08:00:00.000Z',
  permalink_url: `https://app.asana.com/1/1/project/${BOARD}/task/${gid}`,
  created_by: { name: 'Nora Vale' },
  assignee: { name: 'Owen Hart' },
  tags: [{ name: 'aven' }],
  memberships: [{ project: { gid: BOARD, name: 'Dev board' }, section: { name: 'Ready to Code' } }],
  custom_fields: [{ name: 'Priority', display_value: 'High' }, { name: 'Estimate', display_value: null }],
  ...over,
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
// Answers by the first matching part of the address; records what was asked and with which authorization.
function fakeAsana(routes: [string, unknown][]): { url: string; auth: string | null }[] {
  const asked: { url: string; auth: string | null }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    asked.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
    const hit = routes.find(([part]) => String(url).includes(part));
    if (!hit) return new Response('no', { status: 404 });
    return hit[1] instanceof Uint8Array ? new Response(Buffer.from(hit[1])) : Response.json(hit[1]);
  }) as typeof fetch;
  return asked;
}
const tracker = asanaTracker({ token: 'tok', tag: '1200000000000099', ping: ['U1'] });

test('mapTask: a completed task carries when it was completed; an open one does not', () => {
  assert.equal(mapTask(raw('1')).resolvedAt, undefined);
  assert.equal(mapTask({ ...raw('1'), completed: true, completed_at: '2026-06-02T10:00:00.000Z' }).resolvedAt, '2026-06-02T10:00:00.000Z');
});

test('mapTask: fields that carry a value, the boards, the link', () => {
  const t = mapTask(raw('1'));
  assert.deepEqual(t.fields, [
    { name: 'Assignee', value: 'Owen Hart' },
    { name: 'Section', value: 'Ready to Code' },
    { name: 'Priority', value: 'High' },
  ]);
  assert.deepEqual(t.projects, [BOARD]);
  assert.equal(t.reporter, 'Nora Vale');
  assert.equal(t.url, `https://app.asana.com/1/1/project/${BOARD}/task/1`);
});

test('flagged: the open tasks of the tag, every page', async () => {
  const asked = fakeAsana([
    ['offset=p2', { data: [raw('3')], next_page: null }],
    ['/tasks?tag=1200000000000099', { data: [raw('1'), raw('2', { completed: true })], next_page: { offset: 'p2' } }],
  ]);
  assert.deepEqual((await tracker.flagged()).map((t) => t.id), ['1', '3']);
  assert.ok(asked[0].url.includes('completed_since=now'));
  assert.equal(asked[0].auth, 'Bearer tok');
});

test('flagged: a refused token is an error, not an empty list', async () => {
  globalThis.fetch = (async () => new Response('', { status: 401 })) as typeof fetch;
  await assert.rejects(tracker.flagged(), /Asana \/tasks → 401/);
});

test('taggedSince: the tag set again, from the tag\'s event stream; remembered between polls', async () => {
  const asked: string[] = [];
  const answers: [number, unknown][] = [
    [412, { sync: 's1', errors: [{ message: 'Sync token invalid or too old' }] }], // the first question only gets a position
    [200, { sync: 's2', has_more: true, data: [
      { action: 'removed', created_at: '2026-07-03T09:00:00.000Z', resource: { gid: '1', resource_type: 'task' }, parent: { gid: '1200000000000099' } },
      { action: 'added', created_at: '2026-07-03T09:00:01.000Z', resource: { gid: '1', resource_type: 'task' }, parent: { gid: '1200000000000099' } },
    ] }],
    [200, { sync: 's3', has_more: false, data: [
      { action: 'added', created_at: '2026-07-03T09:00:02.000Z', resource: { gid: '7', resource_type: 'story' }, parent: { gid: '1' } }, // a story, not the tag
      { action: 'added', created_at: '2026-07-03T09:05:00.000Z', resource: { gid: '2', resource_type: 'task' }, parent: { gid: '1200000000000099' } },
    ] }],
    [200, { sync: 's4', has_more: false, data: [] }],
  ];
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url));
    const [status, body] = answers.shift()!;
    return Response.json(body, { status });
  }) as typeof fetch;
  const since = new Date('2026-07-02T12:00:00Z');
  assert.deepEqual([...(await tracker.taggedSince([], since))], []);
  assert.deepEqual([...(await tracker.taggedSince([], since))], [['1', '2026-07-03T09:00:01.000Z'], ['2', '2026-07-03T09:05:00.000Z']]);
  // The stream has nothing new, and what it said before still counts until it is older than `since`.
  assert.deepEqual([...(await tracker.taggedSince([], since))].length, 2);
  assert.deepEqual(asked.map((u) => new URL(u).searchParams.get('sync')), [null, 's1', 's2', 's3']);
  assert.ok(asked.every((u) => u.includes('resource=1200000000000099')));
});

test('taggedSince: a refused token is an error, not "nobody set the tag"', async () => {
  globalThis.fetch = (async () => new Response('', { status: 401 })) as typeof fetch;
  await assert.rejects(asanaTracker({ token: 'tok', tag: '1200000000000099', ping: [] }).taggedSince([], new Date()), /Asana \/events → 401/);
});

test('owns: the boards a project names', () => {
  const mine = { slug: 'shop', asanaProjects: [BOARD] } as ProjectConfig;
  const other = { slug: 'other', asanaProjects: ['1200000000000011'] } as ProjectConfig;
  assert.equal(tracker.serves(mine), true);
  assert.equal(tracker.serves({ slug: 'plain' } as ProjectConfig), false);
  assert.equal(tracker.owns(mine, mapTask(raw('1'))), true);
  assert.equal(tracker.owns(other, mapTask(raw('1'))), false);
});

test('comments: what people wrote, without the system stories', async () => {
  fakeAsana([
    ['/stories', { data: [
      { type: 'system', text: 'Nora added to Dev board' },
      { type: 'comment', text: 'seen again today', created_at: '2026-07-02T08:00:00.000Z', created_by: { name: 'Nora Vale' } },
    ] }],
  ]);
  assert.deepEqual(await tracker.comments('1'), [{ author: 'Nora Vale', createdAt: '2026-07-02T08:00:00.000Z', text: 'seen again today' }]);
});

test('attachments: the address is asked for again at the download, and the token never goes to the file host', async () => {
  const asked = fakeAsana([
    ['/attachments?parent=1', { data: [{ gid: '7', name: 'shot.png', size: 3, download_url: 'https://files.example/old' }] }],
    ['/attachments/7', { data: { download_url: 'https://files.example/new' } }],
    ['files.example/new', new Uint8Array([1, 2, 3])],
  ]);
  const { refs, bearer } = await tracker.attachments('1');
  assert.equal(refs.length, 1);
  const bytes = await downloadAttachment(refs[0], bearer);
  assert.equal(bytes?.byteLength, 3);
  const file = asked.filter((a) => a.url.includes('files.example'));
  assert.deepEqual(file, [{ url: 'https://files.example/new', auth: null }]);
});

test('a ticket that cannot be read degrades quietly', async () => {
  fakeAsana([]);
  assert.equal(await tracker.ticket('1'), null);
  assert.deepEqual(await tracker.comments('1'), []);
  assert.deepEqual(await tracker.attachments('1'), { refs: [], bearer: '' });
});
