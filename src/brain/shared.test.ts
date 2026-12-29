import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linkedFiles } from './index.js';
import { mergeTopics, projectCopy, TOPIC_BYTES, type Notes } from './shared.js';
import { memoryRepoDir, memorySnapshot, snapshotLog, updateTopics } from '../memjournal.js';
import { brainAfterTurn, readAnswers, readIndex, readUses } from './store.js';

test('copies are limited to portable Markdown, excluding secrets and personally identifying text', () => {
  const part = projectCopy({
    'a.md': 'OK',
    'MEMORY.md': '[a](a.md)',
    '../outside.md': 'none',
    '.hidden.md': 'none',
    'secret.md': 'password = ayyz9-randompasswoRD-123456',
    'other.md': 'do not share a@example.org',
    'data.md': 'x'.repeat(TOPIC_BYTES + 1),
    'empty.md': '   ',
    'junk.md': '\0',
    'data.txt': 'none',
  });
  assert.deepEqual(Object.keys(part.files), ['MEMORY.md', 'a.md']);
  assert.equal(part.skipped, 8);
});

test('different files, stale index and absence never erase another member’s edits', () => {
  const original = { 'a.md': 'alpha', 'MEMORY.md': '[Alpha](a.md)' };
  const current = { ...original, 'a.md': 'new alpha', 'b.md': 'beta', 'MEMORY.md': '[new](a.md)\n[b](b.md)' };
  const update = mergeTopics(current, projectCopy(original).hashes, {
    ...original,
    'c.md': 'gamma',
    'MEMORY.md': '[Alpha](a.md)\n[c](c.md)',
  });
  assert.deepEqual(update.edits, { 'c.md': 'gamma', 'MEMORY.md': '[new](a.md)\n[b](b.md)\n[c](c.md)\n' });
  assert.deepEqual(update.conflicts, []);
  assert.deepEqual(mergeTopics(current, projectCopy(original).hashes, {}).edits, {});
});

test('concurrent topic edits survive as linked alternatives and a retry is idempotent', () => {
  const base = projectCopy({ 'topic.md': 'original' }).hashes;
  const current = { 'topic.md': 'first', 'MEMORY.md': '[Note](topic.md)' };
  const delta = { 'topic.md': 'second' };
  const { edits, conflicts } = mergeTopics(current, base, delta);
  assert.deepEqual(conflicts, ['topic.md']);
  const names = linkedFiles(edits['MEMORY.md']);
  assert.equal(names.length, 2);
  assert.equal(edits[names[0]], 'second');
  assert.equal(edits['topic.md'], undefined);
  assert.deepEqual(mergeTopics({ ...current, ...edits }, base, delta).edits, {});
});

test('the same Brain serializes concurrent agent and private human turns, with Git history and no answer leak', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shared-brain-'));
  const prev = process.env.AVEN_DIR;
  process.env.AVEN_DIR = root;
  t.after(() => {
    if (prev === undefined) delete process.env.AVEN_DIR;
    else process.env.AVEN_DIR = prev;
    rmSync(root, { recursive: true, force: true });
  });
  const slug = 'one';
  const repo = memoryRepoDir(slug);
  const post = (turnId: string, delta: Notes) =>
    brainAfterTurn(
      {
        mirrorMemory: (msg) => updateTopics(repo, msg, (current) => mergeTopics(current, {}, delta).edits),
        memoryReads: () => Object.keys(delta),
      },
      slug,
      { turnId, key: 'one', by: turnId === 'a' ? 'person' : 'agent', question: 'private', answer: 'private', logAnswer: false },
    );
  await Promise.all([
    post('a', { 'a.md': '---\nkind: investigation\nticket: A-1\nstatus: answered\n---\nQuestion' }),
    post('b', { 'b.md': '---\nkind: domain\n---\nRule' }),
  ]);
  assert.equal((await snapshotLog(repo)).length, 2);
  assert.equal((await readIndex(slug))?.records.length, 2);
  assert.equal((await readUses(slug)).length, 2);
  assert.deepEqual(await readAnswers(slug), []);
  assert.deepEqual(linkedFiles((await memorySnapshot(repo))['MEMORY.md']), ['a.md', 'b.md']);
  assert.deepEqual(await memorySnapshot(memoryRepoDir('other')), {});
  await assert.rejects(updateTopics(repo, 'bad', () => ({ '../bad.md': 'x' })));
});
