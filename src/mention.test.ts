import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MENTION_RE, noMention, ownHandleAsMention } from './mention.js';

test('a mention is `<@id>` or `<@id|name>`; a plain handle is none', () => {
  assert.equal(MENTION_RE.exec('add <@U_MIRA|mira>')?.[1], 'U_MIRA');
  assert.equal(MENTION_RE.exec('add <@29:1abc>')?.[1], '29:1abc');
  assert.equal(MENTION_RE.exec('add @mira'), null);
});

test('no person at all: the usage line, as it always read', () => {
  assert.equal(noMention('/aven operators add', '@person', 'mira'), 'Usage: `/aven operators add @person` (a real @-mention).');
  assert.equal(noMention('/aven users allow', '@user', ''), 'Usage: `/aven users allow @user` (a real @-mention).');
});

test('a plain `@name` is named for what it is, with the form that works', () => {
  const text = noMention('/aven operators add', '@person', '@mira please');
  assert.match(text, /^`@mira` reached me as plain text, not as a mention/);
  assert.match(text, /`\/aven operators add <@U…>`/);
  assert.match(text, /Copy member ID/);
  assert.doesNotMatch(text, /Usage:/, 'somebody who picked a person is not told they mistyped the command');
});

test('the typist\'s own handle becomes their mention; nobody else\'s does', () => {
  assert.equal(ownHandleAsMention('operators add @owen', 'owen', 'U_OWEN'), 'operators add <@U_OWEN>');
  assert.equal(ownHandleAsMention('operators add @Owen', 'owen', 'U_OWEN'), 'operators add <@U_OWEN>', 'a display name differs by case');
  assert.equal(ownHandleAsMention('operators add @mira', 'owen', 'U_OWEN'), 'operators add @mira');
  assert.equal(ownHandleAsMention('@owen and @owen', 'owen', 'U_OWEN'), '<@U_OWEN> and <@U_OWEN>');
});

test('only a whole word is the handle, and a payload without one changes nothing', () => {
  assert.equal(ownHandleAsMention('open @owen-notes', 'owen', 'U_OWEN'), 'open @owen-notes');
  assert.equal(ownHandleAsMention('mail owen@owen.example', 'owen', 'U_OWEN'), 'mail owen@owen.example');
  assert.equal(ownHandleAsMention('operators add @owen', undefined, 'U_OWEN'), 'operators add @owen');
  assert.equal(ownHandleAsMention('add @o.wen', 'o.wen', 'U_OWEN'), 'add <@U_OWEN>', 'a dot in a handle is a dot');
  assert.equal(ownHandleAsMention('add @oxwen', 'o.wen', 'U_OWEN'), 'add @oxwen');
});
