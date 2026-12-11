// docs/commands.md is the Home tab's cheat-sheet rendered as markdown (src/commandsdoc.ts): a new command that
// lands in the Home tab (CLAUDE.md) and not in the page fails here. Re-render on purpose: UPDATE_SNAPSHOTS=1 npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { bulletToMarkdown, commandsDoc } from './commandsdoc.js';
import { CMD } from './chat/slack/blocks.js';

const PAGE = new URL('../docs/commands.md', import.meta.url);

test('docs/commands.md is the rendering of the Home cheat-sheet', () => {
  const want = commandsDoc();
  if (process.env.UPDATE_SNAPSHOTS === '1') writeFileSync(PAGE, want);
  assert.equal(readFileSync(PAGE, 'utf8'), want, 'docs/commands.md is stale — run `UPDATE_SNAPSHOTS=1 npm test` and commit it');
});

test('bulletToMarkdown: mrkdwn bold becomes markdown bold, code spans and italics stay', () => {
  assert.equal(bulletToMarkdown('• *Stop me* — hit *✖ Cancel* on it.'), '- **Stop me** — hit **✖ Cancel** on it.');
  assert.equal(bulletToMarkdown('• *Usage* — `/aven usage *x*` _(operators)_'), '- **Usage** — `/aven usage *x*` _(operators)_');
});

// session-authority 4.7, chat-write-path 4.7: the rules' and the changes' verbs exist only where they are on, so the
// page names them in sections of their own, after every section that was there — whose text stays what it was.
test('the rules\' and the changes\' lines are in sections of their own, after the others', () => {
  const doc = commandsDoc();
  const rules = doc.indexOf('## On an installation with rules');
  const writes = doc.indexOf('## Where the bot changes its configuration');
  assert.ok(doc.indexOf('## On an installation with operator controls') < rules && rules < writes);
  assert.doesNotMatch(doc.slice(0, rules), new RegExp(`\`${CMD} (allow|revoke|rules|plug|unplug|undo|add)\\b`));
  for (const v of ['rules', 'allow', 'revoke']) assert.match(doc.slice(rules, writes), new RegExp(`\`${CMD} ${v}\\b`));
  for (const v of ['plug', 'unplug', 'undo', 'add']) assert.match(doc.slice(writes), new RegExp(`\`${CMD} ${v}\\b`));
});
