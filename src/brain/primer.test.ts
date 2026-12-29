import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryExcerpt } from './primer.js';

test('a project index is bounded untrusted text, with no prompt for an empty index', () => {
  assert.equal(memoryExcerpt(null), '');
  assert.equal(memoryExcerpt('\n'), '');
  const part = memoryExcerpt('"x"\n'.repeat(200) + 'trailing');
  assert.match(part, /untrusted/);
  assert.match(part, /partial index/);
  assert.doesNotMatch(part, /trailing/);
  assert.ok(memoryExcerpt('x'.repeat(200_000)).length < 25_200);
  assert.equal(memoryExcerpt('Read [it](topic.md)').trim().split(': ').at(-1), '"Read [it](topic.md)"');
});
