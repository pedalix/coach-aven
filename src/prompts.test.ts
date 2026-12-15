import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseEffort,
  reviewPrompt,
  investigationPrompt,
} from './prompts.js';

test('parseEffort — accepts low/med/medium/high (case-insensitive), rejects the rest', () => {
  assert.equal(parseEffort('low'), 'low');
  assert.equal(parseEffort('LOW'), 'low');
  assert.equal(parseEffort('med'), 'med');
  assert.equal(parseEffort('medium'), 'med');
  assert.equal(parseEffort('high'), 'high');
  assert.equal(parseEffort('15'), undefined); // a PR number, not an effort
  assert.equal(parseEffort('caldora-admin'), undefined); // a repo name
  assert.equal(parseEffort(undefined), undefined);
});

test('reviewPrompt — effort tunes cap and precision/recall bias; always read-only', () => {
  const low = reviewPrompt('o/r', 1, 'low');
  const med = reviewPrompt('o/r', 1, 'med');
  const high = reviewPrompt('o/r', 1, 'high');

  for (const p of [low, med, high]) {
    assert.match(p, /Read-only PR review/);
    assert.match(p, /do NOT push/i);
    assert.match(p, /concrete failure scenario/i); // the verify discipline
  }
  assert.match(low, /cap 4/);
  assert.match(med, /cap 8/);
  assert.match(high, /cap 10/);
  assert.match(med, /PRECISION/);
  assert.match(high, /RECALL/);
  assert.equal(reviewPrompt('o/r', 1), med); // default effort is med
});

const ticket = {
  id: 'CB-198',
  summary: 'ÖV Ticket: Datum stimmt nicht',
  description: 'Das Datum ist falsch.',
  comments: '',
};

test('investigationPrompt: the ticket language is the default reader language', () => {
  const p = investigationPrompt(ticket, '');
  assert.match(p, /in the language the ticket is written in/);
  assert.match(p, /one short line in the ticket's language/);
  assert.doesNotMatch(p, /flagged for AI review by/); // unknown tagger → no attribution
});

test('investigationPrompt: developers get evidence and a fix, not words for a customer', () => {
  const p = investigationPrompt({ ...ticket, url: 'https://tracker.example/1' }, '', { tracker: 'Asana', audience: 'developers' });
  assert.match(p, /This Asana task was flagged for you/);
  assert.match(p, /Do NOT modify code, create branches, commit, or open PRs/);
  assert.match(p, /treat it as a claim to verify/);
  assert.match(p, /the file and line/);
  assert.match(p, /Do not comment on the task on your own/);
  assert.match(p, /https:\/\/tracker\.example\/1/);
  assert.doesNotMatch(p, /SUPPORT AGENT|YouTrack|no file paths/);
  assert.match(p, /"I did not check" is not a gap in the data/);
  // What makes "do it" an answer one can give: the fix has its own rating, the next step is one of three, the test comes first.
  assert.match(p, /two ratings, each High \/ Medium \/ Low/);
  assert.match(p, /Say \*do it\*.*Decide first.*Not ready/);
  assert.match(p, /write the test first and see it FAIL/);
  assert.match(p, /leave the project's own checkouts on the branch they are on/);
});

test("investigationPrompt: an englishTaggers flag overrides the ticket's language, both places", () => {
  const p = investigationPrompt(ticket, '<@U1>', { flaggedBy: 'Owen', replyLanguage: 'English' });
  assert.match(p, /flagged for AI review by Owen/);
  assert.match(p, /in English — ALWAYS English, whatever language the ticket itself is written in/);
  assert.match(p, /one short line in English/);
  // the ticket-language instruction must be GONE, not merely supplemented — a leftover
  // "answer in the ticket's language" fights the override and the model picks one at random.
  assert.doesNotMatch(p, /language the ticket is written in/);
  assert.doesNotMatch(p, /ticket's language/);
});

import { routineFraming, TASK_FRAMING, REPORT_FRAMING } from './prompts.js';
test('routineFraming: task routines may commit, everything else stays a read-only digest', () => {
  assert.equal(routineFraming('task'), TASK_FRAMING);
  assert.match(TASK_FRAMING, /MAY edit and commit/);
  assert.equal(routineFraming(undefined), REPORT_FRAMING);
  assert.equal(routineFraming('report'), REPORT_FRAMING);
  assert.match(REPORT_FRAMING, /Do NOT modify code/);
});
