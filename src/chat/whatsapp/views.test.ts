// What a view says on WhatsApp, where nothing can be pressed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDialogView, renderMessageView, renderPrivateView, LIVE_HINT } from './views.js';

test('the working message names its words', () => {
  assert.equal(renderMessageView({ kind: 'status', line: '🔧 Running tests…', turnId: 't', notify: '' }), `⏳ 🔧 Running tests…\n${LIVE_HINT}`);
});

test('an answer is the markdown in WhatsApp marks, with the steps line', () => {
  assert.equal(renderMessageView({ kind: 'answer', markdown: '## Why\n**7** is prime', opts: { trail: { turnId: 't', steps: 3, elapsedMs: 4000 } } }), '*Why*\n*7* is prime\n\n_🧭 3 steps · 4s_');
});

test('a question: numbered options, how to answer, ✅ on the picks', () => {
  const q = { question: 'Which shape?', header: 'Shape', multiSelect: false, options: [{ label: 'Circle', description: 'round' }, { label: 'Square', description: '' }] };
  assert.equal(renderMessageView({ kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'q', done: false }), '❓ *The agent needs your input*\n\n*Shape: Which shape?*\n1. Circle — round\n2. Square\n\n_Reply with the number._');
  assert.match(renderMessageView({ kind: 'question', questions: [q, q], picks: new Map([[0, new Set([1])]]), multi: true, qid: 'q', done: false }), /\*1\) Shape: Which shape\?\*\n1\. Circle — round\n✅ Square[\s\S]*one number per question, in order \(`2 1`\); several for one question with commas/);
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
