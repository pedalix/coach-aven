// What a view says on WhatsApp, where nothing can be pressed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDialogView, renderMessageView, renderPrivateView, LIVE_HINT } from './views.js';

test('the working message names its words', () => {
  assert.equal(renderMessageView({ kind: 'status', line: '🔧 Running tests…', turnId: 't', notify: '' }), `⏳ 🔧 Running tests…\n${LIVE_HINT}`);
});

test('an answer is the markdown in WhatsApp marks, with the steps line', () => {
  assert.equal(renderMessageView({ kind: 'answer', markdown: '## Why\n**7** tests pass', opts: { trail: { turnId: 't', steps: 3, elapsedMs: 4000 } } }), '*Why*\n*7* tests pass\n\n_🧭 3 steps · 4s_');
});

test('a question: numbered options, how to answer, ✅ on the picks', () => {
  const q = { question: 'Which database?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres', description: 'the default' }, { label: 'SQLite', description: '' }] };
  assert.equal(renderMessageView({ kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'q', done: false }), '❓ *The agent needs your input*\n\n*DB: Which database?*\n1. Postgres — the default\n2. SQLite\n\n_Reply with the number._');
  assert.match(renderMessageView({ kind: 'question', questions: [q, q], picks: new Map([[0, new Set([1])]]), multi: true, qid: 'q', done: false }), /\*1\) DB: Which database\?\*\n1\. Postgres — the default\n✅ SQLite[\s\S]*one number per question, in order \(`2 1`\); several for one question with commas/);
});

test('cards that need a press say where; what the asker wrote writes no marks', () => {
  const p = renderMessageView({ kind: 'proposal', state: 'pending', proposal: { id: 'p', node: 'home', project: '*shop*', edits: [{ plug: 'tool:x' }], asker: '15550001111' } });
  assert.match(p, /`∗shop∗`/);
  assert.match(p, /Asked by @\+15550001111/);
  assert.match(p, /Apply and Dismiss are on the node's page in the web chat/);
});

test('the session panel points at /new; a trail is a message; feedback is nothing', () => {
  assert.match(renderPrivateView({ kind: 'sessionPanel', value: '', info: { slug: 's', repos: ['acme/s'], hasSession: true, turnInFlight: false, prCreated: false } }), /\/new starts the next message fresh/);
  assert.equal(renderDialogView({ kind: 'trail', trail: { steps: ['Read a.ts', 'Edit b.ts'], elapsedMs: 5000, done: true } }), '🧭 *2 steps · 5s*\n\nRead a.ts\nEdit b.ts');
  assert.equal(renderDialogView({ kind: 'feedback', meta: { turnId: 't', slug: 's', key: 'k' } }), undefined);
});
