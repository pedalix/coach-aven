import assert from 'node:assert/strict';
import { test } from 'node:test';

// Use the browser module itself, including its limit and its one-page semantics.
const { readToolList } = await import(new URL('./static/tool-list.js', import.meta.url).href);

test('a local method list keeps just unique names, with an explicit partial result', () => {
  const tools = [{ name: 'issues', description: 'private' }, { name: 'files', inputSchema: { token: 'private' } }, { name: 'issues' }];
  assert.deepEqual(readToolList({ result: { tools, nextCursor: 'private' } }), { names: ['files', 'issues'], partial: true });
  assert.deepEqual(readToolList({ ok: true, tools: ['status'] }), { names: ['status'], partial: false });
  assert.deepEqual(readToolList({ result: { tools: [] } }), { names: [], partial: false });
  for (const bad of [null, { result: {} }, { error: 'failed', result: { tools } }, { ok: false, tools },
    { result: { tools: Array(5001).fill({ name: 'a' }) } }, { result: { tools: [{ name: 'a\nb' }] } }, { result: { tools: ['no-name'] } }])
    assert.throws(() => readToolList(bad));
});
