// Golden renders of every view kind the Teams driver can show. Re-snapshot on purpose with
// UPDATE_SNAPSHOTS=1, then review the diff like any golden file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { ProjectConfig } from '../../projects.js';
import type { DialogView, HomeView, MessageView, PrivateView } from '../views.js';
import { renderDialogView, renderHomeView, renderMessageView, renderPrivateView } from './cards.js';
import { CARDS } from '../../fixtures/chat/proposal/cases.js';

const SNAP = new URL('../../fixtures/chat/teams/cards.json', import.meta.url).pathname;
const UPDATE = process.env.UPDATE_SNAPSHOTS === '1';

const alpha = { slug: 'alpha', repos: ['Org/alpha'], teamsChannel: '19:CHANNEL1@thread.tacv2' } as ProjectConfig;
const beta = { slug: 'beta', repos: ['Org/beta', 'Org/beta-web'] } as ProjectConfig;
const followUp = { key: 'thread:100', channel: '19:CHANNEL1@thread.tacv2', threadTs: '100' };

const messages: Record<string, MessageView> = {
  status: { kind: 'status', line: '*Working* — 0:12\n• reading src/a.ts', turnId: 't1', notify: 'Working…' },
  text: { kind: 'text', text: ':information_source: Ask me something — `@CoachAven <task>`.' },
  line: { kind: 'line', text: 'Daily digest — 3 PRs merged' },
  background: { kind: 'background', turnId: 't1', elapsedMs: 16 * 60_000 },
  backgroundDone: { kind: 'backgroundDone', label: '🌙 Answered below', steps: 42, elapsedMs: 20 * 60_000 },
  answerPlain: { kind: 'answer', markdown: 'Done.\n\n| a | b |\n|---|---|\n| 1 | 2 |' },
  answerDecorated: {
    kind: 'answer',
    markdown: 'Opened https://github.com/Org/alpha/pull/7 for review.',
    opts: { followUp, trail: { turnId: 't1', steps: 9, elapsedMs: 65_000 }, ytReport: 'SUP-1' },
    notice: ':warning: auto-post failed',
  },
  answerDraft: { kind: 'answer', markdown: 'Draft comment', opts: { followUp, ytDraft: { ticket: 'SUP-1', draftId: 'd1' } } },
  reported: { kind: 'reported', markdown: 'Posted this.', ticket: 'SUP-1', url: 'https://yt/SUP-1', group: 'Support' },
  picker: { kind: 'projectPicker', pid: 'p1', projects: [alpha, beta] },
  question: {
    kind: 'question',
    questions: [{ question: 'Which database?', header: 'Storage', options: [{ label: 'Postgres', description: 'managed' }, { label: 'SQLite' }] }] as never,
    picks: new Map([[0, new Set([1])]]),
    multi: true,
    qid: 'q1',
    done: false,
  },
  questionDone: { kind: 'question', questions: [] as never, picks: new Map(), multi: false, qid: 'q1', done: true },
  heldAsk: { kind: 'heldAsk', held: { id: 'a'.repeat(24), kind: 'task', target: 'northwind/ledger', text: 'Which orders failed today?', why: 'this conversation holds data from bluefin, and northwind does not have it' }, state: 'pending' },
  heldAskSent: { kind: 'heldAsk', held: { id: 'a'.repeat(24), kind: 'reply', target: 'northwind/ledger', text: 'B2C.', why: 'w' }, state: 'sent', by: 'U_HUMAN' },
  autofix: { kind: 'autofixNotice', watch: { repo: 'Org/alpha', number: 7 } as never, notes: ['CI failed', 'review requested changes'] },
  ticketHeader: { kind: 'ticketHeader', ticket: { id: 'SUP-1', summary: 'Checkout fails' } as never, url: 'https://yt/SUP-1', extras: 'P1' },
  ticketCard: { kind: 'ticketCard', ticket: { id: 'SUP-1', summary: 'Checkout fails' } as never, url: 'https://yt/SUP-1', attachmentNames: [], flaggedBy: 'Sam' },
};

const privates: Record<string, PrivateView> = {
  text: { kind: 'text', text: ':x: nope' },
  markdown: { kind: 'markdown', markdown: '# Prompt\n\ntext', title: 'System prompt', note: '\n_(truncated)_' },
  statusReport: {
    kind: 'statusReport',
    report: {
      projects: [{ slug: 'alpha', repos: 1, state: 'started', sessions: 2, active: 1, openPRs: 3, jobs: 1 }],
      turnsInFlight: 1,
      sandboxesOk: true,
      githubOk: false,
      claudeQuota: 'Claude quota ✅ · 5h 12%',
    },
  },
  access: { kind: 'access', project: { ...alpha, mcp: [{ name: 'gw' }] } as never },
  // A report carries no `kind` at all (state.ts) — the list must not print it raw.
  routines: {
    kind: 'routines',
    routines: [
      { id: 'r1', spec: 'weekdays 9:00', tz: 'Europe/Zurich', enabled: true, prompt: 'brief me', lastRunAt: '2026-03-02T09:00:12.000Z' },
      { id: 'r2', kind: 'task', spec: 'daily 19:30', tz: 'Europe/Zurich', enabled: false, prompt: 'x'.repeat(100), lastOutcome: 'skipped' },
      { id: 'r3', kind: 'task', spec: 'daily 3:00', tz: 'UTC', enabled: true, prompt: 'refresh the cache notes' },
    ] as never,
  },
  routinesEmpty: { kind: 'routines', routines: [] },
  allRoutines: { kind: 'allRoutines', groups: [{ slug: 'alpha', routines: [{ id: 'r1', kind: 'report', spec: 'weekdays 9:00', tz: 'UTC', enabled: false, prompt: 'x' }] as never }] },
  memoryIndex: { kind: 'memoryIndex', slug: 'alpha', markdown: '- [Build](build.md)', note: '\n_(snapshot)_', topics: [{ title: 'Build', file: 'build.md' }] },
  sessionPanel: {
    kind: 'sessionPanel',
    info: { slug: 'alpha', repos: ['Org/alpha'], mcp: ['gw'], hasSession: true, sessionSince: '2026-10-16T10:00:00Z', turnInFlight: false, prCreated: true },
    value: '{"key":"thread:100"}',
  },
};

const dialogs: Record<string, DialogView> = {
  trail: { kind: 'trail', trail: { steps: ['read a.ts', 'edit a.ts'], elapsedMs: 4000, done: false } },
  trailGone: { kind: 'trail', trail: undefined },
  trailEmpty: { kind: 'trail', trail: { steps: [], elapsedMs: 0, done: false } },
  feedback: { kind: 'feedback', meta: { turnId: 't1', slug: 'alpha', key: 'thread:100' } },
  ticketLoading: { kind: 'ticketLoading', id: 'SUP-1' },
  ticket: { kind: 'ticket', issue: { id: 'SUP-1', summary: 'Checkout fails', description: 'Steps…' } as never, url: 'https://yt/SUP-1', comments: [], attachmentNames: [] },
  ticketUnavailable: { kind: 'ticketUnavailable', id: 'SUP-1', url: 'https://yt/SUP-1' },
  reportPrompt: { kind: 'reportPrompt', ticket: 'SUP-1', prompt: 'p', contract: 'c', meta: { key: 'k', channel: 'c' } },
  report: { kind: 'report', ticket: 'SUP-1', draft: 'draft', meta: { channel: 'c', ts: '1' } },
  reportExpired: { kind: 'reportExpired', ticket: 'SUP-1' },
};

const homes: Record<string, HomeView> = {
  home: { kind: 'home', projects: [alpha, beta], prefix: 'aven-' },
  onboarding: { kind: 'onboarding' },
  onboardingEmpty: { kind: 'onboarding', empty: true },
};

test('every view kind renders as pinned', () => {
  const got = {
    messages: Object.fromEntries(Object.entries(messages).map(([k, v]) => [k, renderMessageView(v)])),
    privates: Object.fromEntries(Object.entries(privates).map(([k, v]) => [k, renderPrivateView(v)])),
    dialogs: Object.fromEntries(Object.entries(dialogs).map(([k, v]) => [k, renderDialogView(v)])),
    homes: Object.fromEntries(Object.entries(homes).map(([k, v]) => [k, renderHomeView(v)])),
  };
  if (UPDATE || !existsSync(SNAP)) writeFileSync(SNAP, JSON.stringify(got, null, 2) + '\n');
  assert.deepEqual(got, JSON.parse(readFileSync(SNAP, 'utf8')));
});

test('the status card carries the live controls with the turn id', () => {
  const r = renderMessageView(messages.status);
  assert.deepEqual(
    r.card?.actions?.map((a: { data: { action: string; value: string; msteams?: unknown } }) => [a.data.action, a.data.value, !!a.data.msteams]),
    [
      ['show_trail', 't1', true],
      ['cancel_turn', 't1', false],
    ],
  );
});

test('a question card offers one button per option in the answer_q family, plus Submit when multi', () => {
  const r = renderMessageView(messages.question);
  const set = r.card?.body.find((b: { type: string }) => b.type === 'ActionSet') as { actions: { data: { action: string; value: string } }[] };
  assert.deepEqual(set.actions.map((a) => a.data), [
    { action: 'answer_q', value: '{"qid":"q1","qi":0,"oi":0}' },
    { action: 'answer_q', value: '{"qid":"q1","qi":0,"oi":1}' },
  ]);
  assert.deepEqual(r.card?.actions?.map((a: { data: unknown }) => a.data), [{ action: 'submit_q', value: 'q1' }]);
});

// operator-controls: the read-out an operator gets; nobody else's Home or card changes.
test('the operator read-out on the Home card and the Session card', async () => {
  const { operatorProject } = await import('../../operators.js');
  const p = operatorProject('atlas', { model: { value: 'opus', by: 'UDANA', at: '2026-03-02T10:00:00.000Z' } }, {}, [], 0, 'UTC');
  const base: HomeView = { kind: 'home', projects: [], prefix: '' };
  const plain = renderHomeView(base).text ?? '';
  const op = renderHomeView({ ...base, operator: { operators: ['<@29:dana>'], everyone: false, projects: [p], note: ':white_check_mark: Granted' } }).text ?? '';
  assert.ok(op.startsWith(plain));
  assert.match(op, /🛠 Operator/);
  assert.match(op, /\*\*atlas\*\* — model `opus`/);
  assert.match(op, /Granted/);
  assert.ok((renderHomeView({ ...base, notice: ':lock: This control is operator-only.' }).text ?? '').endsWith('operator-only.'));
  const info = { slug: 'atlas', repos: ['Org/atlas'], hasSession: false, turnInFlight: false, prCreated: false };
  const card = JSON.stringify(renderPrivateView({ kind: 'sessionPanel', info: { ...info, operator: p }, value: '{}' }));
  assert.match(card, /🛠 \*\*Operator\*\*/);
  assert.doesNotMatch(JSON.stringify(renderPrivateView({ kind: 'sessionPanel', info, value: '{}' })), /Operator/);
});

// chat-write-path 4.4: the proposal card in each state (src/fixtures/chat/proposal/cases.ts, shared with Slack and the
// web), with Slack's action ids and value. Re-snapshot on purpose with UPDATE_SNAPSHOTS=1.
test('the proposal card is pinned: Apply and Dismiss carry the proposal’s id alone while pending; the outcome once decided', () => {
  const SNAP = new URL('../../fixtures/chat/proposal/teams.json', import.meta.url).pathname;
  const people: Record<string, string> = { U0SAM: 'Sam', U0MIRA: 'Mira' };
  const got = Object.fromEntries(Object.entries(CARDS).map(([k, v]) => [k, renderMessageView(v, (id) => people[id])]));
  if (UPDATE || !existsSync(SNAP)) writeFileSync(SNAP, JSON.stringify(got, null, 2) + '\n');
  assert.deepEqual(got, JSON.parse(readFileSync(SNAP, 'utf8')));
  const actions = (k: string) => (got[k]!.card?.actions ?? []).map((a: { data: { action: string; value: string } }) => [a.data.action, a.data.value]);
  assert.deepEqual(actions('newTool'), [['proposal_apply', 'a1'.repeat(12)], ['proposal_dismiss', 'a1'.repeat(12)]]);
  for (const k of ['applied', 'dismissed', 'expired']) assert.deepEqual(actions(k), [], `${k}: no controls`);
  assert.equal(got.newTool!.text, undefined, 'a card alone: Teams edits a card, never a text and a card together');
  // A card carries no mention entities: a person is named as the driver's roster knows them, by id when it does not.
  const said = (k: string) => JSON.stringify(got[k]!.card!.body);
  assert.match(said('newTool'), /Asked by @Sam\./);
  assert.match(said('applied'), /Applied by @Mira/);
  assert.match(said('dismissed'), /Dismissed by @U0OWEN/);
  const foot = renderMessageView(CARDS.newTool!, () => 'S*m [x](https://evil.example)').card!.body.at(-1).text as string;
  assert.ok(foot.includes(String.raw`@S\*m \[x\]\(https://evil.example\)`), `a name writes no markdown of its own: ${foot}`);
});

// session-authority 4.7, chat-write-path 4.7: the Home card with the rules on and writes let, and the ⚙️ Session card
// with the session's id and owner — a golden file of their own (cards.json above stays today's); re-snapshot on
// purpose with UPDATE_SNAPSHOTS=1.
test('the Home card with the rules on and writes let; the Session card with the session’s id and owner', () => {
  const SNAP = new URL('../../fixtures/chat/rules/teams.json', import.meta.url).pathname;
  const info = { slug: 'shop', repos: ['bluefin/shop'], mcp: ['tracker'], hasSession: true, sessionSince: '2026-12-10T09:30:00Z', turnInFlight: false, prCreated: false };
  const got = {
    home: renderHomeView({ ...homes.home!, rules: true, writes: true } as HomeView),
    sessionPanel: renderPrivateView({ kind: 'sessionPanel', info: { ...info, session: { id: 'thread:m1', owner: 'teams:29:1owen' } }, value: '{}' }),
    sessionPanelNobody: renderPrivateView({ kind: 'sessionPanel', info: { ...info, session: { id: 'cron:r1:shop' } }, value: '{}' }),
  };
  if (UPDATE || !existsSync(SNAP)) writeFileSync(SNAP, JSON.stringify(got, null, 2) + '\n');
  assert.deepEqual(got, JSON.parse(readFileSync(SNAP, 'utf8')));
  assert.deepEqual(renderHomeView({ ...homes.home!, rules: false, writes: false } as HomeView), renderHomeView(homes.home!), 'off: today’s Home card');
  assert.deepEqual(renderPrivateView({ kind: 'sessionPanel', info, value: '{}' }), renderPrivateView({ kind: 'sessionPanel', info: { ...info }, value: '{}' }));
  assert.doesNotMatch(JSON.stringify(renderPrivateView({ kind: 'sessionPanel', info, value: '{}' })), /session id|owner/);
});
