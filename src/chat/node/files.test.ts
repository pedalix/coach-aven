import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeFiles, CHUNK, upload, type FileAsk } from './files.js';

test('chunks are ordered, verified, scoped to the speaker and consumed once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'node-files-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fs = new NodeFiles(dir);
  const bytes = Buffer.alloc(CHUNK + 20, 97);
  const parts: Extract<FileAsk, { op: 'put' }>[] = [];
  const file = await upload(
    async (v) => {
      if (v.op !== 'put') throw Error();
      parts.push(v);
      return v.id;
    },
    'me',
    'a.txt',
    bytes,
  );
  const [a, b] = parts;
  assert.throws(() => fs.put('room', b));
  assert.equal(fs.put('room', a), file.id);
  assert.equal(fs.put('room', a), file.id);
  assert.throws(() => fs.take('room', 'me', [file.id]));
  assert.throws(() => fs.put('room', { ...b, data: Buffer.alloc(20).toString('base64') }));
  fs.put('room', a);
  fs.put('room', b);
  assert.throws(() => fs.take('other', 'me', [file.id]));
  assert.throws(() => fs.take('room', 'you', [file.id]));
  const [stored] = fs.take('room', 'me', [file.id]);
  assert.deepEqual(readFileSync(stored.path), bytes);
  assert.throws(() => fs.take('room', 'me', [file.id]));
  assert.throws(() => fs.read('other', stored.id, 0));
  assert.equal(fs.read('room', stored.id, CHUNK), b.data);
});
