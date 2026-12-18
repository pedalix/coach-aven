import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clip, markdownToWhatsApp, mentionsToText, mrkdwnToWhatsApp, splitText } from './format.js';

test('GitHub markdown becomes WhatsApp marks; code is left as written', () => {
  assert.equal(markdownToWhatsApp('**bold** and *italic* and ~~gone~~'), '*bold* and _italic_ and ~gone~');
  assert.equal(markdownToWhatsApp('## Root cause\nThe [PR](https://github.example/o/r/pull/7) fixes it.'), '*Root cause*\nThe PR (https://github.example/o/r/pull/7) fixes it.');
  assert.equal(markdownToWhatsApp('* one\n* two'), '- one\n- two');
  assert.equal(markdownToWhatsApp('see `**not bold**` and\n```ts\nconst a = **b**;\n```'), 'see `**not bold**` and\n```\nconst a = **b**;\n```');
  assert.equal(markdownToWhatsApp('<https://x.example>'), '<https://x.example>');
});

test("the core's mrkdwn: bold stays, links lose brackets, shortcodes are characters, /aven hints read /verb", () => {
  assert.equal(mrkdwnToWhatsApp(':warning: *Careful* — see <https://x.example|the doc>'), '⚠️ *Careful* — see the doc (https://x.example)');
  assert.equal(mrkdwnToWhatsApp('try `/aven status`'), 'try `/status`');
});

test('a person is the name they wrote under, else their number', () => {
  assert.equal(mentionsToText('ping <@15550001111> and <@15550002222>', (id) => (id === '15550001111' ? 'Mira' : undefined)), 'ping @Mira and @+15550002222');
});

test('long text splits at paragraphs and concatenates back; short strings are clipped with an ellipsis', () => {
  const text = `${'a'.repeat(3000)}\n\n${'b'.repeat(3000)}`;
  const parts = splitText(text);
  assert.equal(parts.length, 2);
  assert.equal(parts.join(''), text);
  assert.equal(clip('🔄 Restart session now please', 20), '🔄 Restart session n…');
  assert.equal(clip('short', 20), 'short');
});
