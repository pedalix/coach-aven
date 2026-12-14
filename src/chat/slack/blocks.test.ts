import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answerBlocks,
  statusBlocks,
  backgroundBlocks,
  backgroundDoneBlocks,
  ticketCardBlocks,
  ticketModalView,
  trailModalView,
  textFromMarkdownBlocks,
  reportModalView,
  reportPromptModalView,
  reportPostedBlocks,
  feedbackModalView,
  ratingButtons,
  withRatingTally,
  FB_REASON,
  homeBlocks,
  homeBullets,
  packSections,
  onboardingHomeBlocks,
  sessionPanelBlocks,
  markedFileBlocks,
  YT_SEND_CALLBACK,
  YT_SEND_INPUT,
  YT_PROMPT_CALLBACK,
  YT_PROMPT_INPUT,
  YT_PROMPT_NOW,
  type FollowUp,
  type TrailMeta,
  type SessionPanelInfo,
} from './blocks.js';
import type { Ticket, TicketComment } from '../../trackers/tracker.js';
import type { ProjectConfig } from '../../projects.js';

// The action row is the last block; its button action_ids tell us which affordance rendered.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function actionIds(blocks: any[]): string[] {
  const row = blocks.find((b) => b.type === 'actions');
  return row ? row.elements.map((e: { action_id: string }) => e.action_id) : [];
}

const followUp: FollowUp = { key: 'thread:123', channel: 'C1', threadTs: '123' };
const PR = 'See https://github.com/Org/repo/pull/7 for the change.';

// The marker of a file post in a conversation that holds another domain's data: the block id is what the Slack
// source skips by, so it is pinned byte-exact together with the one line people see under the file.
test('markedFileBlocks: one context block whose id is the marker the Slack source skips', async () => {
  const { MARKED_EVENT } = await import('../../sources/slack/normalise.js');
  assert.deepEqual(markedFileBlocks(), [
    {
      type: 'context',
      block_id: 'aven_marked',
      elements: [{ type: 'mrkdwn', text: "🔒 Built on another domain's data — kept out of this project's sources." }],
    },
  ]);
  assert.equal(markedFileBlocks()[0].block_id, MARKED_EVENT, 'the driver marks with exactly what the source skips');
});

test('answerBlocks: no PR URL → no PR button of any kind (Open a PR is gone by design)', () => {
  // The "⚙️ Session" button stays — it's tied to followUp (a thread conversation exists).
  assert.deepEqual(actionIds(answerBlocks('done, nothing to link', { followUp })), ['session_panel']);
});

test('answerBlocks: a PR URL in the message shows "View PR"', () => {
  assert.deepEqual(actionIds(answerBlocks(PR, { followUp })), ['pr_link:0', 'session_panel']);
});

test('answerBlocks: rating buttons appear only where a verdict is allowed', () => {
  const rate = { turnId: 'tabc123-1', slug: 'caldora', key: 'thread:1.2' };
  // The answer of a turn: rateable.
  assert.deepEqual(actionIds(answerBlocks('the answer', { followUp, rate })), ['session_panel', 'fb_good', 'fb_bad']);
  // `rate` alone is enough (no followUp needed) — the function doesn't decide WHICH messages
  // qualify; turn.ts does, and today it passes `rate` for the answer only.
  assert.deepEqual(actionIds(answerBlocks('just the rating', { rate })), ['fb_good', 'fb_bad']);
  // Everything else a turn posts stays unrateable, so one turn yields one verdict.
  assert.deepEqual(actionIds(answerBlocks('the answer', { followUp })), ['session_panel']);
});

test('answerBlocks: a rating button carries the turn, project and conversation key', () => {
  const rate = { turnId: 'tabc123-1', slug: 'caldora', key: 'thread:1.2' };
  const row = answerBlocks('the answer', { rate }).find((b) => b.type === 'actions');
  const good = row.elements.find((e: { action_id: string }) => e.action_id === 'fb_good');
  assert.deepEqual(JSON.parse(good.value), { t: 'tabc123-1', s: 'caldora', k: 'thread:1.2' });
});

test('answerBlocks: a ticket draft offers Edit & send only — never a rating', () => {
  const ids = actionIds(answerBlocks('draft text', { followUp, rate: { turnId: 'tabc123-1', slug: 'c', key: 'k' }, ytDraft: { ticket: 'CG-1', draftId: 'tabc123-1' } }));
  assert.deepEqual(ids, ['yt_edit_send']);
});

test('ratingButtons: zero votes stay unlabelled, counts ride in the label', () => {
  const rate = { turnId: 'tabc123-1', slug: 'caldora', key: 'thread:1.2' };
  const plain = ratingButtons(rate).map((b) => b.text.text);
  assert.deepEqual(plain, ['👍 Helped', '👎 Missed']); // a fresh answer never advertises "· 0"
  const counted = ratingButtons(rate, { good: 2, bad: 1 }).map((b) => b.text.text);
  assert.deepEqual(counted, ['👍 Helped · 2', '👎 Missed · 1']);
  for (const b of ratingButtons(rate, { good: 999, bad: 999 })) assert.ok(b.text.text.length <= 75, 'label over Slack cap');
});

test('withRatingTally: rewrites only the rating labels; every other block and button is byte-identical', () => {
  const answer = { type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'hi' }] }] };
  const ctx = { type: 'context', elements: [{ type: 'mrkdwn', text: '🧭 2 steps' }] };
  const other = { type: 'button', action_id: 'session_panel', text: { type: 'plain_text', text: '⚙️ Session' }, value: '{}' };
  const good = { type: 'button', action_id: 'fb_good', text: { type: 'plain_text', text: '👍 Helped' }, value: 'v' };
  const bad = { type: 'button', action_id: 'fb_bad', text: { type: 'plain_text', text: '👎 Missed · 3' }, value: 'v' };
  const out = withRatingTally([answer, ctx, { type: 'actions', elements: [other, good, bad] }], { good: 1, bad: 0 });
  assert.ok(out);
  assert.deepEqual(out[0], answer);
  assert.deepEqual(out[1], ctx);
  assert.deepEqual(out[2].elements[0], other);
  assert.equal(out[2].elements[1].text.text, '👍 Helped · 1');
  assert.equal(out[2].elements[2].text.text, '👎 Missed'); // back to zero → label drops the count
  assert.equal(out[2].elements[1].value, 'v'); // the button value (turn meta) survives
});

test('withRatingTally: no rating row → undefined, so the caller skips chat.update', () => {
  assert.equal(withRatingTally([{ type: 'section', text: { type: 'mrkdwn', text: 'x' } }], { good: 1, bad: 0 }), undefined);
  assert.equal(withRatingTally(undefined, { good: 1, bad: 0 }), undefined);
  assert.equal(withRatingTally([{ type: 'actions', elements: [{ action_id: 'show_trail' }] }], { good: 1, bad: 0 }), undefined);
});

test('feedbackModalView: radio options match the published taxonomy and carry the turn', () => {
  const view = feedbackModalView({ turnId: 'tabc123-1', slug: 'caldora', key: 'thread:1.2', channel: 'C1', ts: '1.1' });
  assert.deepEqual(JSON.parse(view.private_metadata), { t: 'tabc123-1', s: 'caldora', k: 'thread:1.2', c: 'C1', ts: '1.1' });
  const radio = view.blocks.find((b: { block_id?: string }) => b.block_id === FB_REASON.block).element;
  assert.equal(radio.type, 'radio_buttons'); // a group, not a select — the causes stay visible
  assert.equal(radio.options.length, 6);
  for (const o of radio.options) assert.ok(o.text.text.length <= 75, 'plain_text option over Slack cap');
});

test('answerBlocks: no followUp (DM/aven path) → no action row at all', () => {
  assert.deepEqual(actionIds(answerBlocks('plain answer', {})), []);
});

const trail: TrailMeta = { turnId: 't7', steps: 14, elapsedMs: 130_000 };

test('answerBlocks: trail adds the step-count context line and a "Show steps" button', () => {
  const blocks = answerBlocks('answer', { followUp, trail });
  const ctx = blocks.find((b) => b.type === 'context');
  assert.equal(ctx.elements[0].text, '🧭 14 steps · 2m10s');
  // Joins the same action row as the other follow-ups (one row, not two).
  assert.deepEqual(actionIds(blocks), ['show_trail', 'session_panel']);
  const btn = blocks.find((b) => b.type === 'actions').elements[0];
  assert.equal(btn.value, 't7'); // carries only the turnId — the trail stays server-side
});

test('answerBlocks: a zero-step trail (tool-less answer) renders nothing extra', () => {
  const blocks = answerBlocks('plain answer', { trail: { ...trail, steps: 0 } });
  assert.equal(blocks.find((b) => b.type === 'context'), undefined);
  assert.deepEqual(actionIds(blocks), []);
});

test('statusBlocks: carries Show steps + Cancel, both with the turnId', () => {
  const row = statusBlocks('working…', 't9').find((b) => b.type === 'actions');
  assert.deepEqual(
    row.elements.map((e: { action_id: string; value: string }) => [e.action_id, e.value]),
    [
      ['show_trail', 't9'],
      ['cancel_turn', 't9'],
    ],
  );
});

test('backgroundBlocks: same two live buttons as the status message, no ticking clock', () => {
  const blocks = backgroundBlocks('t9', 16 * 60_000);
  assert.deepEqual(actionIds(blocks), ['show_trail', 'cancel_turn']);
  const body = blocks[0].text.text;
  assert.match(body, /Working in the background/);
  assert.match(body, /16m00s/); // one frozen elapsed reading — nothing rewrites it after this
  assert.match(body, /new message/); // the promise the delivery path keeps
});

test('backgroundDoneBlocks: collapses to a pointer line, buttons gone', () => {
  const blocks = backgroundDoneBlocks('✅ Done — answer posted below', { steps: 198, elapsedMs: 24 * 60_000 });
  assert.deepEqual(actionIds(blocks), []);
  assert.equal(blocks[0].elements[0].text, '✅ Done — answer posted below · 🧭 198 steps · 24m00s');
});

// ── "⚙️ Session" panel ───────────────────────────────────────────────────────

const panelInfo = (over: Partial<SessionPanelInfo> = {}): SessionPanelInfo => ({
  slug: 'caldora',
  repos: ['Org/caldora'],
  mcp: ['github'],
  hasSession: false,
  turnInFlight: false,
  prCreated: false,
  ...over,
});

test('sessionPanelBlocks: no session yet → no restart button, says so', () => {
  const blocks = sessionPanelBlocks(panelInfo(), 'v1');
  assert.equal(actionIds(blocks).length, 0);
  assert.match(blocks[0].text.text, /none yet/);
});

test('sessionPanelBlocks: session bound → "Restart session" behind a confirm dialog, carrying the same value', () => {
  const blocks = sessionPanelBlocks(panelInfo({ hasSession: true, sessionSince: '2026-07-15T10:00:00.000Z' }), 'v1');
  assert.deepEqual(actionIds(blocks), ['session_restart']);
  const btn = blocks.find((b) => b.type === 'actions').elements[0];
  assert.equal(btn.value, 'v1'); // reuses the panel button's own value — no new shape
  assert.ok(btn.confirm); // destructive to conversation memory — explicit confirm
  assert.match(blocks[0].text.text, /active.*2026-07-15 10:00/);
});

test('sessionPanelBlocks: reflects turn-in-flight and prCreated in the summary text', () => {
  const blocks = sessionPanelBlocks(panelInfo({ hasSession: true, turnInFlight: true, prCreated: true }), 'v1');
  assert.match(blocks[0].text.text, /Turn running:\* yes/);
  assert.match(blocks[0].text.text, /PR:\* opened from this thread/);
});

// ── ticket card + full-ticket modal ─────────────────────────────────────────

const issue = (over: Partial<Ticket> = {}): Ticket => ({
  id: 'ENG-1',
  summary: 'Checkout broken',
  description: 'Steps to reproduce…',
  url: 'https://yt.example/issue/ENG-1',
  projects: ['ENG'],
  tags: [],
  createdAt: '2026-07-01T10:00:00.000Z',
  reporter: 'jdoe',
  fields: [{ name: 'Priority', value: 'Critical' }],
  links: [],
  ...over,
});
const comment = (i: number, text = `comment ${i}`): TicketComment => ({ author: `u${i}`, createdAt: '2026-07-02T00:00:00.000Z', text });
const URL = 'https://yt.example/issue/ENG-1';

test('ticketCardBlocks: offers the "🔍 Full ticket" modal button carrying the ticket id', () => {
  const blocks = ticketCardBlocks(issue(), URL, []);
  const row = blocks.find((b) => b.type === 'actions');
  assert.equal(row.elements[0].action_id, 'ticket_modal');
  assert.equal(row.elements[0].value, 'ENG-1');
});

test('ticketModalView: title/summary/fields/comments all present, every mrkdwn under the 3000 cap', () => {
  const view = ticketModalView(issue(), URL, [comment(1)], ['crash.png']);
  assert.equal(view.type, 'modal');
  assert.equal(view.title.text, 'ENG-1');
  const texts = view.blocks.flatMap((b: { text?: { text?: string }; elements?: { text: string }[] }) =>
    [b.text?.text, ...(b.elements ?? []).map((e) => e.text)].filter(Boolean),
  ) as string[];
  assert.ok(texts.some((t) => t.includes('Checkout broken')));
  assert.ok(texts.some((t) => t.includes('Priority: Critical')));
  assert.ok(texts.some((t) => t.includes('comment 1')));
  assert.ok(texts.some((t) => t.includes('📎 crash.png')));
  for (const t of texts) assert.ok(t.length <= 3000);
});

test('ticketModalView: huge ticket stays under Slack limits, keeps the NEWEST comments', () => {
  const comments = Array.from({ length: 200 }, (_, i) => comment(i, `comment ${i} ${'x'.repeat(500)}`));
  const view = ticketModalView(issue({ description: 'd'.repeat(20000) }), URL, comments, []);
  assert.ok(view.blocks.length <= 100, `blocks: ${view.blocks.length}`);
  const all = JSON.stringify(view.blocks);
  assert.ok(all.includes('comment 199')); // newest kept
  assert.ok(!all.includes('comment 0 ')); // oldest dropped…
  assert.ok(all.includes('earlier comments')); // …and said so
  assert.ok(all.includes('description continues')); // over-long description hands over to the tracker
});

// ── App Home tab ─────────────────────────────────────────────────────────────
// A section over Slack's 3000-char mrkdwn cap makes views.publish reject the WHOLE
// payload — the Home tab is then stuck on Slack's own "loading" spinner forever,
// since no view ever gets published. Guard every block, not just the "how to use
// me" copy that has blown past the cap before.

test('homeBlocks: every mrkdwn text block stays under Slack\'s 3000-char section cap', () => {
  const projects: ProjectConfig[] = Array.from({ length: 5 }, (_, i) => ({
    slug: `proj-${i}`,
    repos: [`Org/repo-${i}`, `Org/repo-${i}-infra`],
    youtrackProjects: [`PRJ${i}`],
  }));
  const texts = homeBlocks(projects, 'aven-')
    .flatMap((b) => [b.text?.text, ...(b.elements ?? []).map((e: { text: string }) => e.text)])
    .filter(Boolean) as string[];
  assert.ok(texts.length > 0);
  for (const t of texts) assert.ok(t.length <= 3000, `block over Slack's cap: ${t.length} chars`);
});

test('packSections: greedy, in order, never splits a bullet, oversize bullet stands alone', () => {
  assert.deepEqual(packSections(['a', 'bb', 'ccc'], 4), ['a\nbb', 'ccc']);
  assert.deepEqual(packSections(['aaaaaa', 'b'], 4), ['aaaaaa', 'b']); // oversize → own block, not dropped
  assert.deepEqual(packSections([], 10), []);
  const many = Array.from({ length: 40 }, (_, i) => `• bullet ${i}`);
  const packed = packSections(many, 60);
  assert.equal(packed.join('\n'), many.join('\n')); // nothing lost, nothing reordered
  for (const t of packed) assert.ok(t.length <= 60);
});

// The real copy, laid out by packSections: a wider command name (dev installs use e.g.
// /dev-aven) widens every `CMD` mention, which is exactly how the hand-split version
// crossed 3000 and broke views.publish for the whole workspace.
test('homeBlocks: "How to use me" bullets survive packing intact, every section ≤ 3000 chars', () => {
  const projects: ProjectConfig[] = Array.from({ length: 5 }, (_, i) => ({
    slug: `proj-${i}`,
    repos: [`Org/repo-${i}`, `Org/repo-${i}-infra`],
    youtrackProjects: [`PRJ${i}`],
  }));
  const blocks = homeBlocks(projects, 'aven-');
  const howIdx = blocks.findIndex((b) => b.text?.text === '*How to use me*');
  assert.ok(howIdx > 0);
  const sections = blocks.slice(howIdx + 1).filter((b) => b.type === 'section').map((b) => b.text.text as string);
  assert.ok(sections.length >= 2, 'the list does not fit one section');
  for (const t of sections) assert.ok(t.length <= 3000, `section over cap: ${t.length}`);
  const joined = sections.join('\n');
  const bullets = joined.split('\n').filter((l) => l.startsWith('• '));
  assert.deepEqual(bullets, homeBullets(), 'every bullet present, in order, none split across sections');
  assert.equal(joined.split('\n').length, bullets.length, 'no stray non-bullet lines');
  // Bluefin-check both ends and the newest bullet.
  assert.ok(bullets[0].startsWith('• *Build / collaborate*'));
  assert.ok(bullets.some((b) => b.startsWith('• *Pasted secrets stay here*')));
  assert.ok(bullets.some((b) => b.startsWith('• *Auto-investigate tickets*') && b.includes('English.')));
});

test('onboardingHomeBlocks: stays under Slack\'s 3000-char section cap', () => {
  const texts = onboardingHomeBlocks()
    .flatMap((b) => [b.text?.text, ...(b.elements ?? []).map((e: { text: string }) => e.text)])
    .filter(Boolean) as string[];
  for (const t of texts) assert.ok(t.length <= 3000);
});

// A node that holds no project yet (chat-write-path D20): its own workspace is told how the first one is added,
// not to contact somebody. The workspace of a client keeps the view above.
test('onboardingHomeBlocks: a node with no project yet names the add, and nobody to contact', () => {
  const texts = onboardingHomeBlocks(true)
    .flatMap((b) => [b.text?.text, ...(b.elements ?? []).map((e: { text: string }) => e.text)])
    .filter(Boolean) as string[];
  const all = texts.join('\n');
  assert.match(all, /\*This node has no project yet\.\* One of its operators adds the first, in any channel: `\/aven add project:<slug> repo:<owner>\/<name>`\./);
  assert.doesNotMatch(all, /Contact|installed in this workspace/);
  for (const t of texts) assert.ok(t.length <= 3000);
  assert.deepEqual(onboardingHomeBlocks(false), onboardingHomeBlocks(), 'without it: the view as it was');
});

// ── trail modal ─────────────────────────────────────────────────────────────

test('trailModalView: live trail says "still running" + elapsed "so far"; settled says neither', () => {
  const live = JSON.stringify(trailModalView({ steps: ['🔧 step 1'], elapsedMs: 5000, done: false }).blocks);
  assert.ok(live.includes('step 1') && live.includes('Still running') && live.includes('so far'));
  const done = JSON.stringify(trailModalView({ steps: ['🔧 step 1'], elapsedMs: 5000, done: true }).blocks);
  assert.ok(done.includes('step 1') && !done.includes('Still running') && !done.includes('so far'));
});

test('trailModalView: queued (no steps yet) and lost (restart) both explain themselves', () => {
  assert.ok(JSON.stringify(trailModalView({ steps: [], elapsedMs: 0, done: false }).blocks).includes('No steps yet'));
  assert.ok(JSON.stringify(trailModalView(undefined).blocks).includes('no longer available'));
});

test('trailModalView: a huge trail keeps head + tail and stays under Slack\'s view-size limit', () => {
  // The regression this guards: the block cap alone allowed ~267 KB of view JSON, over Slack's
  // ~250 KB limit, so every click on a long turn's trail failed with `internal_error` forever.
  // Bytes are the assertion that matters here — the block count never was the binding constraint.
  const steps = Array.from({ length: 20000 }, (_, i) => `🔧 step ${i} ${'x'.repeat(20)}`);
  const view = trailModalView({ steps, elapsedMs: 60_000, done: true });
  assert.ok(view.blocks.length <= 100, `blocks: ${view.blocks.length}`);
  assert.ok(JSON.stringify(view).length < 100_000, `bytes: ${JSON.stringify(view).length}`);
  const all = JSON.stringify(view.blocks);
  assert.ok(all.includes('1. 🔧 step 0')); // head kept — how the turn started
  assert.ok(all.includes('20000. 🔧 step 19999')); // tail kept, with its true step number
  assert.match(all, /steps hidden/); // and the cut is announced, not silent
});

// ── the "📝 Report to YouTrack" flow ─────────────────────────────────────────

test('answerBlocks: investigation thread (ytReport) appends "Report to YouTrack"', () => {
  assert.deepEqual(actionIds(answerBlocks('findings…', { followUp, ytReport: 'CG-50' })), ['yt_report', 'session_panel']);
  // …also alongside a PR link, and never without followUp coordinates (nowhere to run the turn).
  assert.deepEqual(actionIds(answerBlocks(PR, { followUp, ytReport: 'CG-50' })), ['pr_link:0', 'yt_report', 'session_panel']);
  assert.deepEqual(actionIds(answerBlocks('findings…', { ytReport: 'CG-50' })), []);
});

test('answerBlocks: draft mode (ytDraft) renders ONLY Edit & send + the privacy note', () => {
  const blocks = answerBlocks('the draft text', { followUp, trail, ytReport: 'CG-50', ytDraft: { ticket: 'CG-50', draftId: 't42' } });
  assert.deepEqual(actionIds(blocks), ['yt_edit_send']);
  const ctx = blocks.find((b) => b.type === 'context');
  assert.match(ctx.elements[0].text, /internal comment/i);
  // The button carries ONLY ids (ticket + server-side draft key) — never the text: Slack
  // rewrites markdown blocks to rich_text, so the message can't round-trip the draft.
  const btn = blocks.find((b) => b.type === 'actions').elements[0];
  assert.deepEqual(JSON.parse(btn.value), { t: 'CG-50', d: 't42' });
});

test('textFromMarkdownBlocks: reassembles chunked markdown, ignores other blocks', () => {
  const blocks = [
    { type: 'markdown', text: 'part one ' },
    { type: 'context', elements: [] },
    { type: 'markdown', text: 'part two' },
    { type: 'actions', elements: [] },
  ];
  assert.equal(textFromMarkdownBlocks(blocks), 'part one part two');
  assert.equal(textFromMarkdownBlocks([]), '');
});

test('answerBlocks draft → textFromMarkdownBlocks recovers the text (pre-delivery fallback)', () => {
  const draft = 'Conclusion.\n\nWhat was checked:\n- logs\n- metrics';
  assert.equal(textFromMarkdownBlocks(answerBlocks(draft, { ytDraft: { ticket: 'CG-50', draftId: 't1' } })), draft);
});

test('reportModalView: meta in private_metadata, pre-filled input, hard length cap', () => {
  const view = reportModalView('CG-50', 'draft body', { channel: 'C1', ts: '111.222', threadTs: '111.000' });
  assert.equal(view.callback_id, YT_SEND_CALLBACK);
  assert.deepEqual(JSON.parse(view.private_metadata), { t: 'CG-50', channel: 'C1', ts: '111.222', threadTs: '111.000' });
  const input = view.blocks.find((b: { block_id?: string }) => b.block_id === YT_SEND_INPUT.block);
  assert.equal(input.element.action_id, YT_SEND_INPUT.action);
  assert.equal(input.element.initial_value, 'draft body');
  // Slack caps inputs ~3000 chars — the view must survive an oversized draft.
  const long = reportModalView('CG-50', 'x'.repeat(5000), { channel: 'C1', ts: '1' });
  assert.equal(long.blocks[0].element.initial_value.length, 2900);
});

test('reportPromptModalView: editable instructions + read-only contract + the skip-preview checkbox', () => {
  const view = reportPromptModalView('CG-50', 'the editable instructions', 'the fixed delivery contract', { key: 'thread:1', channel: 'C1', threadTs: '1' });
  assert.equal(view.callback_id, YT_PROMPT_CALLBACK);
  assert.deepEqual(JSON.parse(view.private_metadata), { t: 'CG-50', key: 'thread:1', channel: 'C1', threadTs: '1' });
  const input = view.blocks.find((b: { block_id?: string }) => b.block_id === YT_PROMPT_INPUT.block);
  assert.equal(input.element.initial_value, 'the editable instructions'); // WYSIWYG: instructions + contract run
  // The contract is DISPLAYED (transparency) but not editable — it lives in a context block,
  // not an input, so a user rewriting the instructions can't delete it.
  const ctx = view.blocks.find((b: { type?: string }) => b.type === 'context');
  assert.match(ctx.elements[0].text, /the fixed delivery contract/);
  const now = view.blocks.find((b: { block_id?: string }) => b.block_id === YT_PROMPT_NOW.block);
  assert.equal(now.optional, true); // unchecked by default → preview flow is the default
  assert.equal(now.element.options[0].value, YT_PROMPT_NOW.value);
});

test('reportPostedBlocks: the shared ✅ confirmation keeps the text and deep-links the comment', () => {
  const blocks = reportPostedBlocks('what was posted', 'CG-50', 'https://yt/issue/CG-50#focus=Comments-4-1.0-0', 'Caldora Team');
  assert.equal(blocks[0].text, 'what was posted');
  assert.match(blocks[1].elements[0].text, /Posted to \*CG-50\*.*open in YouTrack/);
});

import { routineListBlocks as listRoutinesForTask } from './blocks.js';
test('routineListBlocks: a task routine carries its own label, a digest does not', () => {
  const base = { slug: 'p', channel: 'C1', cron: '30 19 * * 1-5', tz: 'Europe/Moscow', spec: 'weekdays 19:30', enabled: true, createdBy: 'U1', createdAt: '2026-10-09T00:00:00Z' };
  const text = JSON.stringify(listRoutinesForTask([
    { ...base, id: 'r1', prompt: 'review session', kind: 'task' },
    { ...base, id: 'r2', prompt: 'digest of PRs' },
  ] as any));
  assert.match(text, /\*r1\* 🛠 task/);
  assert.doesNotMatch(text, /\*r2\* 🛠 task/);
});

test('homeBlocks: with a `messaging` configuration the cheat-sheet explains agents asking agents and `/aven asks`; without, it is unchanged', () => {
  const projects = [{ slug: 'alpha', repos: ['Org/alpha'] }] as never;
  const text = (blocks: { text?: { text?: string } }[]) => blocks.map((b) => b.text?.text ?? '').join('\n');
  const on = text(homeBlocks(projects, 'aven-', { messaging: true }));
  assert.match(on, /\*Agents asking agents\*/);
  assert.match(on, /can ask other agents or request work from them/, 'questions and requests alike (retire-agent-dispatch D3)');
  assert.match(on, /\*✋ Held\* card/);
  assert.match(on, /\*Audit asks\* — `\/aven asks`/);
  const off = text(homeBlocks(projects, 'aven-'));
  assert.equal(off.includes('Agents asking agents'), false);
  assert.deepEqual(homeBlocks(projects, 'aven-'), homeBlocks(projects, 'aven-', {}), 'no option = today');
  for (const b of homeBlocks(projects, 'aven-', { messaging: true })) if (b.text?.text) assert.ok(b.text.text.length <= 3000);
  assert.deepEqual(homeBullets({ messaging: true }).slice(2), homeBullets(), 'the two lines come first; every other bullet is unchanged');
});

test('homeBlocks: with outbound files on, the *Share files* line says files come back; without, it is unchanged (outbound-files)', () => {
  const projects = [{ slug: 'alpha', repos: ['Org/alpha'] }] as never;
  const text = (blocks: { text?: { text?: string } }[]) => blocks.map((b) => b.text?.text ?? '').join('\n');
  const on = text(homeBlocks(projects, 'aven-', { outboundFiles: true }));
  assert.match(on, /\*Share files\* — [^\n]*Files come back too: ask for a chart, a screenshot or a CSV and it lands in the thread/);
  assert.equal(text(homeBlocks(projects, 'aven-')).includes('Files come back'), false);
  assert.deepEqual(homeBlocks(projects, 'aven-'), homeBlocks(projects, 'aven-', { outboundFiles: false }), 'no option = today');
  const bullets = homeBullets({ outboundFiles: true });
  assert.equal(bullets.length, homeBullets().length, 'one line grew, none was added');
  assert.deepEqual(bullets.filter((b) => !b.startsWith('• *Share files*')), homeBullets().filter((b) => !b.startsWith('• *Share files*')));
});

test('homeBullets: the operator-controls lines only with the flag, every other bullet unchanged', () => {
  const on = homeBullets({ operatorControls: true });
  const added = on.filter((b) => !homeBullets().includes(b));
  assert.equal(added.length, 2);
  assert.match(added[0], /model fable\|opus\|sonnet\|haiku/);
  assert.match(added[1], /operators add @person/);
  assert.deepEqual(on.filter((b) => !added.includes(b)), homeBullets());
});

// ── the operator's section and card part (OpenSpec operator-controls) ──────────────────────────────────────
import { operatorHomeBlocks } from './blocks.js';
import { operatorProject, parseOperatorChoice, type OperatorPart } from '../../operators.js';

const OP_NOW = Date.parse('2026-03-02T10:05:00.000Z');
const opProject = (slug: string, o: { granted?: boolean; model?: string; effort?: string; cliModel?: string; installation?: string } = {}) =>
  operatorProject(
    slug,
    {
      ...(o.model ? { model: { value: o.model, by: 'UDANA', at: '2026-03-02T10:00:00.000Z' } } : {}),
      ...(o.effort ? { effort: { value: o.effort, by: 'UDANA', at: '2026-03-02T10:00:00.000Z' } } : {}),
      ...(o.cliModel ? { cliModel: o.cliModel } : {}),
    },
    o.installation ? { model: o.installation } : {},
    o.granted ? [{ slug, capability: 'workflows', at: '2026-03-02T10:00:00.000Z', until: '2026-03-02T10:30:00.000Z', by: 'UDANA', channel: 'C1' }] : [],
    OP_NOW,
    'UTC',
  );
const opPart = (n: number, extra: Partial<OperatorPart> = {}): OperatorPart => ({
  operators: ['<@UDANA>'],
  everyone: false,
  projects: Array.from({ length: n }, (_, i) => opProject(`project-${i}`, { model: 'opus' })),
  ...extra,
});
const opProjects: ProjectConfig[] = [{ slug: 'atlas', repos: ['Org/atlas'] } as ProjectConfig];
const CARD = { slug: 'atlas', repos: ['Org/atlas'], hasSession: false, turnInFlight: false, prCreated: false };
// The operator's controls as the Session card carries them: its last block.
const cardControls = (p: ReturnType<typeof opProject>) => sessionPanelBlocks({ ...CARD, operator: p }, '{}').at(-1);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const labels = (el: any): string[] => el.options.map((o: any) => o.text.text);

test('homeBlocks: without an operator part the Home is what it was; with one the section is appended', () => {
  const plain = homeBlocks(opProjects, 'aven-');
  const withOp = homeBlocks(opProjects, 'aven-', { operator: { ...opPart(0), projects: [opProject('atlas', { model: 'opus', granted: true })] } });
  assert.deepEqual(withOp.slice(0, plain.length), plain);
  const extra = withOp.slice(plain.length);
  assert.deepEqual(extra.map((b) => b.type), ['divider', 'section', 'section', 'actions']);
  assert.equal(extra[1].accessory.action_id, 'op_reload');
  assert.match(extra[1].text.text, /\*Operators:\* <@UDANA>/);
  assert.equal(extra[2].text.text, '*atlas* — model `opus` · effort `medium` _(default)_ · grants: `workflows` until 10:30');
  assert.deepEqual(extra[3].elements.map((e: { action_id: string }) => e.action_id), ['op_set:model', 'op_set:effort', 'op_set:workflows', 'op_set:actions']);
});

test('operator controls: each list shows the value in force, and names the default instead of saying "default"', () => {
  // Nothing set, the CLI reported its model: both lists stand on the named default.
  const bare = cardControls(opProject('atlas', { cliModel: 'claude-opus-5-5' }));
  const [m0, e0] = bare.elements;
  assert.deepEqual(labels(m0), ['fable', 'opus', 'sonnet', 'haiku', 'claude-opus-5-5 (default)']);
  assert.equal(m0.initial_option.text.text, 'claude-opus-5-5 (default)');
  assert.deepEqual(labels(e0), ['low', 'medium', 'high', 'medium (default)']);
  assert.equal(e0.initial_option.text.text, 'medium (default)');
  // Set in chat: the chosen names are selected; the default option still names what default would give.
  const set = cardControls(opProject('atlas', { model: 'sonnet', effort: 'high', installation: 'claude-opus-5-5' }));
  assert.equal(set.elements[0].initial_option.text.text, 'sonnet');
  assert.equal(labels(set.elements[0]).at(-1), 'claude-opus-5-5 (default)');
  assert.equal(set.elements[1].initial_option.text.text, 'high');
  assert.equal(labels(set.elements[1]).at(-1), 'medium (default)');
  // Nobody has seen the default model yet: the word alone, and no level is claimed for the effort.
  const unknown = cardControls(opProject('atlas'));
  assert.equal(unknown.elements[0].initial_option.text.text, 'default');
  assert.equal(unknown.elements[1].initial_option.text.text, 'default');
});

test('operator controls: a grant is a button that turns into its end while held; values parse and fit Slack', () => {
  const [, , , held, , free] = operatorHomeBlocks({ ...opPart(0), projects: [opProject('atlas', { granted: true }), opProject('a-project-with-a-rather-long-slug-name')] }, 100);
  const buttons = (b: { elements: { type: string; text: { text: string }; style?: string }[] }) => b.elements.filter((e) => e.type === 'button').map((e) => [e.text.text, e.style]);
  assert.deepEqual(buttons(held), [['End workflows grant', 'danger'], ['Grant actions 30 min', undefined]]);
  assert.deepEqual(buttons(free), [['Grant workflows 30 min', undefined], ['Grant actions 30 min', undefined]]);
  assert.notEqual(held.block_id, free.block_id);
  assert.ok(new Set(held.elements.map((e: { action_id: string }) => e.action_id)).size === held.elements.length, 'action ids are unique within the block');
  for (const b of [held, free]) {
    for (const el of b.elements) {
      for (const o of el.options ?? [{ text: el.text, value: el.value }]) {
        assert.ok(o.text.text.length <= 75 && o.value.length <= 150, o.value);
        const c = parseOperatorChoice(o.value);
        assert.ok(c && c.h === 1, 'a Home control says so');
      }
    }
  }
});

test('operator controls: the block id changes with every render, so a control is drawn from the state', () => {
  const at = (now: number) => operatorProject('atlas', {}, {}, [], now, 'UTC');
  const a = cardControls(at(1_000)).block_id;
  const b = cardControls(at(2_000)).block_id;
  assert.match(a, /^op:atlas:/);
  assert.notEqual(a, b);
});

test('operator section: the note is shown, the everyone rule is worded, and projects past the room are counted', () => {
  const noted = operatorHomeBlocks(opPart(1, { note: ':white_check_mark: Granted', everyone: true, operators: [] }), 100);
  assert.match(noted[1].text.text, /everyone in this workspace is an operator/);
  assert.equal(noted[2].text.text, ':white_check_mark: Granted');
  const tight = operatorHomeBlocks(opPart(40), 13);
  assert.equal(tight.length, 13); // head 2 + 5 projects × 2 + the count
  assert.match(tight[12].elements[0].text, /…and 35 more project\(s\)/);
  // A Home with a large fleet stays within Slack's 100 blocks.
  const many = Array.from({ length: 80 }, (_, i) => ({ slug: `project-${i}`, repos: [`Org/p${i}`] }) as ProjectConfig);
  assert.ok(homeBlocks(many, 'aven-', { operator: opPart(80) }).length <= 100);
});

test('homeBlocks: a notice without an operator part is one more section; nothing without either', () => {
  const plain = homeBlocks(opProjects, 'aven-');
  const told = homeBlocks(opProjects, 'aven-', { notice: ':lock: This control is operator-only.' });
  assert.deepEqual(told.slice(0, plain.length), plain);
  assert.equal(told.at(-1).text.text, ':lock: This control is operator-only.');
});

test('sessionPanelBlocks: an operator\'s card ends with the project\'s line and controls; anyone else\'s is unchanged', () => {
  const info = { slug: 'atlas', repos: ['Org/atlas'], hasSession: true, turnInFlight: false, prCreated: false };
  const plain = sessionPanelBlocks(info, '{}');
  const op = sessionPanelBlocks({ ...info, operator: opProject('atlas') }, '{}');
  assert.deepEqual(op.slice(0, plain.length), plain);
  assert.equal(op.length, plain.length + 2);
  const c = parseOperatorChoice(op.at(-1).elements[0].options[0].value);
  assert.ok(c && c.h === undefined, 'a card control is not a Home control');
});

test('sessionPanelBlocks: redrawn after a press, the card is whole — the outcome on top, then everything it had', () => {
  const info = { slug: 'atlas', repos: ['Org/atlas'], hasSession: true, turnInFlight: false, prCreated: false, operator: opProject('atlas') };
  const before = sessionPanelBlocks(info, '{}');
  const after = sessionPanelBlocks({ ...info, note: ':white_check_mark: Ended *atlas*\'s `actions` grant.' }, '{}');
  assert.equal(after[0].text.text, ':white_check_mark: Ended *atlas*\'s `actions` grant.');
  assert.deepEqual(after.slice(1), before);
  assert.ok(after.some((b) => b.type === 'actions' && b.elements[0].action_id === 'session_restart'), 'Restart session is still there');
});

// ── the rules' and the changes' lines (session-authority 4.7, chat-write-path 4.7, node-login 7.3) ─────────────────
// Each list teaches `rules`, `allow`, `revoke` only with the rules on, and `plug`, `unplug`, `undo`, `add` only where the
// bot may change its configuration; with neither, every list is what it was. And no list teaches a form the parsers
// refuse: every command and thing in a code span of the new lines is taken out and parsed by the code that answers it.
import { CMD } from './blocks.js';
import { teamsHomeBullets } from '../teams/teamshome.js';
import { webHomeBullets } from '../web/webhome.js';
import { isRulesVerb, ruleOf, rulesThing, withPeople } from '../core/rulescommands.js';
import { isChangeVerb } from '../core/changecommands.js';
import { parseChange } from '../../changes.js';
import { parseThing } from '../../rules.js';
import { orgVerb } from '../../org/chat.js';
import type { ChatDriverName } from '../drivers.js';

/** What a list adds with `opts`, over the list with none: the new lines, in order. */
const added = (list: (o: { rules?: boolean; writes?: boolean }) => string[], o: { rules?: boolean; writes?: boolean }): string[] =>
  list(o).filter((b) => !list({}).includes(b));

test('homeBullets: the rules line only with the rules, the changes line only with writes; every other bullet unchanged', () => {
  const rules = added(homeBullets, { rules: true });
  const writes = added(homeBullets, { writes: true });
  assert.equal(rules.length, 1);
  assert.equal(writes.length, 1);
  for (const v of ['rules', 'allow', 'revoke']) assert.match(rules[0], new RegExp(`\`${CMD} ${v}\\b`));
  assert.match(rules[0], /`<kind>:<node>\/<name>`/, 'another node\'s thing, as the rules write it');
  assert.match(rules[0], /⚙️ Session\* card/, 'where a session\'s id and owner are');
  for (const v of ['plug', 'unplug', 'undo', 'add']) assert.match(writes[0], new RegExp(`\`${CMD} ${v}\\b`));
  assert.ok(writes[0].includes(`\`${CMD} add project:<slug> [in context:<org>] repo:<repo>`), 'add with its form');
  assert.match(writes[0], /🛠 Proposed change\* card .*\*Apply\*/, 'the proposal card');
  for (const o of [{ rules: true }, { writes: true }, { rules: true, writes: true, messaging: true, operatorControls: true, outboundFiles: true }]) {
    const on = homeBullets(o);
    assert.deepEqual(on.filter((b) => !rules.includes(b) && !writes.includes(b)), homeBullets({ ...o, rules: false, writes: false }));
  }
  assert.deepEqual(homeBullets({ rules: false, writes: false }), homeBullets(), 'off is today');
  assert.doesNotMatch(homeBullets({ messaging: true, operatorControls: true, outboundFiles: true }).join('\n'), new RegExp(`${CMD} (allow|revoke|rules|plug|unplug|undo|add)\\b`));
});

test('homeBlocks: off is today\'s Home block for block; on, the two lines are packed with the rest under Slack\'s cap', () => {
  const projects = [{ slug: 'shop', repos: ['bluefin/shop'] }] as never;
  assert.deepEqual(homeBlocks(projects, 'aven-', { rules: false, writes: false }), homeBlocks(projects, 'aven-'));
  const on = homeBlocks(projects, 'aven-', { rules: true, writes: true, messaging: true, operatorControls: true });
  for (const b of on) if (b.text?.text) assert.ok(b.text.text.length <= 3000);
  const text = on.map((b: { text?: { text?: string } }) => b.text?.text ?? '').join('\n');
  for (const b of [...added(homeBullets, { rules: true }), ...added(homeBullets, { writes: true })]) assert.ok(text.includes(b), 'every new line, whole');
});

test('homeBullets and homeBlocks: the organisations line only on a node that holds one, with its names and the two verbs; off, today\'s Home block for block', () => {
  const projects = [{ slug: 'shop', repos: ['bluefin/shop'] }] as never;
  assert.deepEqual(homeBlocks(projects, 'aven-', { organisations: [] }), homeBlocks(projects, 'aven-'));
  const line = homeBullets({ organisations: ['bluefin', 'harbor'] }).filter((b) => !homeBullets().includes(b));
  assert.equal(line.length, 1);
  assert.match(line[0]!, /this node is in `bluefin`, `harbor`/);
  for (const v of [...line[0]!.matchAll(new RegExp(`\`${CMD} ((?:login|logout)[^\`]*)\``, 'g'))].map((m) => m[1]!)) assert.ok(orgVerb(v.replace('<organisation>', 'bluefin'), true), v);
  assert.match(line[0]!, /`aven org join`.*“Add organisation”/);
  const text = homeBlocks(projects, 'aven-', { organisations: ['bluefin', 'harbor'] }).map((b: { text?: { text?: string } }) => b.text?.text ?? '').join('\n');
  assert.ok(text.includes(line[0]!));
});

// The platform's side of an example: a mention arrives as the core's `<@id>`, a placeholder is filled with a fictional
// value, an optional part is kept and its brackets and `…` dropped — so a form is parsed with everything it may hold.
const FILL: Record<string, string> = {
  '<id>': 'thread:1733832000.1234',
  '<kind>': 'project',
  '<node>': 'vm',
  '<name>': 'tracker',
  '<slug>': 'harborsite',
  '<org>': 'harbor',
  '<repo>': 'harbor/harborsite',
};
function filled(span: string): string {
  return span
    .replace(/<[a-z]+>/g, (p) => FILL[p] ?? assert.fail(`no fictional value for the placeholder ${p} in \`${span}\``))
    .replace(/@([A-Z][a-z]+)/g, (_m, name: string) => `<@U0${name.toUpperCase()}>`)
    .replace(/[[\]…]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every code span of `lines` that is a command (after `prefix`) or a thing parses; the verbs it teaches. */
function parsedExamples(lines: string[], prefix: string, surface: ChatDriverName): Set<string> {
  const verbs = new Set<string>();
  const now = Date.parse('2026-12-10T12:00:00Z');
  for (const span of [...lines.join('\n').matchAll(/`([^`]+)`/g)].map((m) => m[1]!)) {
    const text = filled(span);
    if (span.startsWith(prefix)) {
      const words = text.slice(prefix.length).trim();
      const verb = words.split(' ')[0]!;
      const rest = words.slice(verb.length);
      verbs.add(verb);
      if (isRulesVerb(verb)) {
        const r = verb === 'rules' ? rulesThing(rest, 'shop', prefix) : ruleOf(verb, withPeople(rest, (id) => `${surface}:${id}`), now, 'UTC', prefix);
        assert.ok(!('error' in r), `\`${span}\` → ${'error' in r ? r.error : ''}`);
      } else if (isChangeVerb(verb)) {
        const c = parseChange(words);
        assert.ok(!('error' in c), `\`${span}\` → ${'error' in c ? c.error : ''}`);
      } else assert.fail(`\`${span}\`: the new lines teach the rules' and the changes' verbs only`);
    } else if (span.includes(':')) {
      const t = parseThing(text);
      assert.ok(!('error' in t), `\`${span}\` → ${'error' in t ? t.error : ''}`);
    } else assert.match(span, /^[a-z][a-z0-9-]*$/, `\`${span}\` is neither a command, a thing nor a name`);
  }
  return verbs;
}

test('every example and form the new lines teach parses, in the Slack, Teams and web lists', () => {
  const lists: [string, (o: { rules?: boolean; writes?: boolean }) => string[], string, ChatDriverName][] = [
    ['slack', homeBullets, `${CMD} `, 'slack'],
    ['teams', teamsHomeBullets, '/', 'teams'],
    ['web', webHomeBullets, '/', 'web'],
  ];
  for (const [name, list, prefix, surface] of lists) {
    assert.deepEqual([...parsedExamples(added(list, { rules: true }), prefix, surface)].sort(), ['allow', 'revoke', 'rules'], `${name}: the rules' verbs`);
    assert.deepEqual([...parsedExamples(added(list, { writes: true }), prefix, surface)].sort(), ['add', 'plug', 'undo', 'unplug'], `${name}: the changes' verbs`);
  }
});

test('the example parser refuses what the parsers refuse: a bullet with a wrong form fails the test above', () => {
  assert.throws(() => parsedExamples(['• `/aven allow @Mira approve`'], '/aven ', 'slack'), /A rule reads/);
  assert.throws(() => parsedExamples(['• `/aven plug tracker`'], '/aven ', 'slack'), /is not a tool/);
  assert.throws(() => parsedExamples(['• `/aven add project:<slug>`'], '/aven ', 'slack'), /needs a repository/);
  assert.throws(() => parsedExamples(['• `tool:<who>`'], '/aven ', 'slack'), /no fictional value/);
  assert.throws(() => parsedExamples(['• `/aven grant workflows`'], '/aven ', 'slack'), /verbs only/);
});

test('sessionPanelBlocks: with the rules on the card names the session\'s id and its owner, or nobody; without, it is unchanged', () => {
  const info = { slug: 'shop', repos: ['bluefin/shop'], hasSession: true, turnInFlight: false, prCreated: false };
  const plain = sessionPanelBlocks(info, '{}');
  const owned = sessionPanelBlocks({ ...info, session: { id: 'thread:1733832000.1234', owner: 'slack:U0OWEN' } }, '{}');
  assert.match(owned[0].text.text, /\*Session id:\* `thread:1733832000\.1234`\n\*Owner:\* `slack:U0OWEN`/);
  assert.deepEqual(owned.slice(1), plain.slice(1), 'the controls are what they were');
  assert.deepEqual(owned[0].text.text.split('\n').filter((l: string) => !/^\*(Session id|Owner):\*/.test(l)), plain[0].text.text.split('\n'));
  const nobody = sessionPanelBlocks({ ...info, session: { id: 'cron:r1:shop' } }, '{}');
  assert.match(nobody[0].text.text, /\*Owner:\* _nobody_/);
  assert.doesNotMatch(plain[0].text.text, /Session id|Owner/);
});
