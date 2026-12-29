import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectCopy, TOPIC_BYTES } from '../brain/shared.js';
import { account } from './workspace.js';
import { copyCommand, memberIO } from './journalio.js';

test('only changed, bounded regular notes leave the member home', (t) => {
  const root = mkdtempSync(join(tmpdir(), "member's notes-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = { 'topic.md': 'old', 'keep.md': 'other' };
  const dir = join(root, 'memory');
  const run = (mode: 'seed' | 'delta', d: object) =>
    execFileSync('sh', ['-c', copyCommand(dir, mode)], { input: JSON.stringify(d), encoding: 'utf8' });
  run('seed', files);
  const base = projectCopy(files).hashes;
  assert.deepEqual(JSON.parse(run('delta', base)), { files: {}, skipped: 0 });
  writeFileSync(join(dir, 'topic.md'), 'new');
  writeFileSync(join(dir, 'oversize.md'), 'x'.repeat(TOPIC_BYTES + 1));
  writeFileSync(join(dir, 'auth.json'), 'never shared');
  symlinkSync(join(dir, 'auth.json'), join(dir, 'link.md'));
  assert.deepEqual(JSON.parse(run('delta', base)), { files: { 'topic.md': 'new' }, skipped: 2 });
  run('seed', { 'link.md': 'replaced' });
  assert.equal(readFileSync(join(dir, 'auth.json'), 'utf8'), 'never shared');
  // Retry with the same home after an unsuccessful turn, also with a smaller seed.
  writeFileSync(join(dir, 'abandoned.md'), 'unfinished draft');
  run('seed', files);
  assert.deepEqual(JSON.parse(run('delta', base)), { files: {}, skipped: 0 });
  assert.throws(() => readFileSync(join(dir, 'abandoned.md')));
  run('seed', {});
  assert.deepEqual(JSON.parse(run('delta', {})), { files: {}, skipped: 0 });
});

test('user paths are only opened as the member and staging files are cleaned up after an error', async () => {
  const calls: string[] = [];
  const user = account('example', 1, 'reader');
  const io = memberIO(
    {
      exec: async (cmd) => {
        calls.push(cmd);
        return { result: '', exitCode: 1 };
      },
      uploadFile: async (_, name) => {
        calls.push(name);
      },
    },
    user,
  );
  await assert.rejects(io.seed('/tmp/home/memory', { 'note.md': 'sensitive text' }));
  assert.match(calls[0], /^\/root\/.aven-journal-/);
  assert.match(calls[1], /setpriv --reuid=av.*--clear-groups.*sh -c/s);
  assert.ok(calls[1].endsWith(' <' + calls[0]));
  assert.equal(calls[2], 'rm -f -- ' + calls[0]);
  assert.ok(!calls.join(' ').includes('sensitive text'));
});
