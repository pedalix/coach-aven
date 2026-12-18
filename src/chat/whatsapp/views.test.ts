// What a view becomes on WhatsApp: the text, and the controls as buttons (≤ 3) or one list (≤ 10), with ids the
// core's families read back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlId, parseControl, renderAnswer, renderDialogView, renderMessageView, renderPrivateView, MAX_ID } from './views.js';
import type { ProjectConfig } from '../../projects.js';

const project = (slug: string): ProjectConfig => ({ slug, repos: [`acme/${slug}`] }) as ProjectConfig;

test('a control id carries its family and value, a value with | included', () => {
  assert.deepEqual(parseControl(controlId('answer_q', '{"a":"x|y"}')), { family: 'answer_q', value: '{"a":"x|y"}' });
  assert.equal(parseControl('nofamily'), undefined);
});

test('the status has Show steps and Cancel as buttons', () => {
  const m = renderMessageView({ kind: 'status', line: '🔧 Running tests…', turnId: 't-1', notify: 'Working…' });
  assert.equal(m.text, '⏳ 🔧 Running tests…');
  assert.deepEqual(m.controls?.map((c) => c.id), ['show_trail|t-1', 'cancel_turn|t-1']);
  assert.equal(m.menu, undefined);
});

test('an answer: Session and the ratings as three buttons; Show steps only while there is room', () => {
  const full = renderAnswer({ kind: 'answer', markdown: '**Done**', opts: { followUp: { key: 'k', channel: 'c' }, trail: { turnId: 't', steps: 4, elapsedMs: 61_000 }, rate: { turnId: 't', slug: 's', key: 'k' } } });
  assert.equal(full.controls?.length, 3);
  assert.deepEqual(full.controls?.map((c) => c.title), ['⚙️ Session', '👍 Helped', '👎 Missed']);
  assert.match(full.text, /^\*Done\*\n\n_🧭 4 steps · /);
  const bare = renderAnswer({ kind: 'answer', markdown: 'hi', opts: { trail: { turnId: 't', steps: 2, elapsedMs: 1000 } } });
  assert.deepEqual(bare.controls?.map((c) => c.id), ['show_trail|t']);
  assert.equal(renderAnswer({ kind: 'answer', markdown: 'hi' }).controls, undefined);
});

test('a picker of more than three projects is a list; past ten the text names every slug', () => {
  const four = renderMessageView({ kind: 'projectPicker', pid: 'p1', projects: ['a', 'b', 'c', 'd'].map(project) });
  assert.equal(four.menu, 'Projects');
  assert.deepEqual(four.controls?.map((c) => [c.id, c.title, c.description]), [
    ['dm_pick_project|p1:a', 'a', 'acme/a'], ['dm_pick_project|p1:b', 'b', 'acme/b'], ['dm_pick_project|p1:c', 'c', 'acme/c'], ['dm_pick_project|p1:d', 'd', 'acme/d'],
  ]);
  const many = renderMessageView({ kind: 'projectPicker', pid: 'p1', projects: Array.from({ length: 12 }, (_, i) => project(`p${i}`)) });
  assert.equal(many.controls?.length, 10);
  assert.match(many.text, /p11\._$/);
});

test('a question: options numbered in the text and tappable; multi starts with Submit and marks picks', () => {
  const q = { question: 'Which database?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres', description: 'the default' }, { label: 'SQLite', description: '' }] };
  const single = renderMessageView({ kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'q1', done: false });
  assert.match(single.text, /\*DB: Which database\?\*\n1\. Postgres — the default\n2\. SQLite/);
  assert.deepEqual(single.controls?.map((c) => c.id), ['answer_q|{"qid":"q1","qi":0,"oi":0}', 'answer_q|{"qid":"q1","qi":0,"oi":1}']);
  const multi = renderMessageView({ kind: 'question', questions: [{ ...q, multiSelect: true }], picks: new Map([[0, new Set([1])]]), multi: true, qid: 'q1', done: false });
  assert.deepEqual(multi.controls?.map((c) => c.title), ['Submit', 'Postgres', '✅ SQLite']);
  assert.match(multi.text, /✅ SQLite/);
  assert.equal(renderMessageView({ kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'q1', done: true }).text, '✅ Answered');
});

test('a control whose id is too long is left off rather than refused by the API', () => {
  const m = renderPrivateView({ kind: 'memoryIndex', slug: 's', markdown: 'm', note: '', topics: [{ title: 'ok', file: 'a.md' }, { title: 'long', file: 'x'.repeat(MAX_ID) }] });
  assert.deepEqual(m.controls?.map((c) => c.title), ['ok']);
});

test('what the asker wrote on a proposal writes no marks of its own', () => {
  const m = renderMessageView({ kind: 'proposal', state: 'pending', proposal: { id: 'p1', node: 'vm', project: '*shop*', edits: [{ plug: 'tool:`x`' }], asker: '15550001111' } });
  assert.match(m.text, /`∗shop∗`/);
  assert.match(m.text, /plug `tool:ˋxˋ`/);
  assert.match(m.text, /Asked by @\+15550001111/);
  assert.deepEqual(m.controls?.map((c) => c.id), ['proposal_apply|p1', 'proposal_dismiss|p1']);
});

test('dialogs become messages, except the feedback form', () => {
  assert.match(renderDialogView({ kind: 'trail', trail: { steps: ['Read a.ts', 'Edit b.ts'], elapsedMs: 5000, done: true } })?.text ?? '', /^🧭 \*2 steps · .*\n\nRead a\.ts\nEdit b\.ts$/);
  assert.equal(renderDialogView({ kind: 'feedback', meta: { turnId: 't', slug: 's', key: 'k' } }), undefined);
});
