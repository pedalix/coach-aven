// The session journal (OpenSpec session-journal): a transcript copied to the host turn by turn and put back into
// a sandbox that lost it. The sandbox side is the real script, run with `sh` over a temp directory.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  hostTranscriptPath,
  isSessionId,
  mirrorTranscript,
  parseTail,
  pruneTranscripts,
  restoreTranscript,
  sandboxTranscriptPath,
  tailScript,
  type JournalExec,
} from './sessionjournal.js';

const DIR = mkdtempSync(join(tmpdir(), 'aven-sessj-'));
const prev = process.env.AVEN_DIR;
before(() => void (process.env.AVEN_DIR = join(DIR, 'install')));
after(() => {
  if (prev === undefined) delete process.env.AVEN_DIR;
  else process.env.AVEN_DIR = prev;
  rmSync(DIR, { recursive: true, force: true });
});

const ID = '0b6f2c1e-7a55-4c1d-9e0a-3f1d2c4b5a69';
// The "sandbox": a directory, and an exec that runs the script as a container would. `asked` keeps the commands.
function box(name: string) {
  const root = join(DIR, name);
  mkdirSync(root, { recursive: true });
  const asked: string[] = [];
  const exec: JournalExec = (command) =>
    new Promise((resolve) => {
      asked.push(command);
      execFile('sh', ['-c', command], { maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => resolve({ exitCode: err ? ((err as { code?: number }).code ?? 1) : 0, result: stdout }));
    });
  return { root, exec, asked, file: join(root, `${ID}.jsonl`) };
}
const line = (i: number): string => JSON.stringify({ uuid: `u${i}`, type: 'user', message: `turn ${i} — ärger` }) + '\n';

test('names — a session id is a UUID; the two paths', () => {
  assert.equal(isSessionId(ID), true);
  assert.equal(isSessionId('../../etc/passwd'), false);
  assert.equal(isSessionId(`${ID}.jsonl`), false);
  assert.equal(sandboxTranscriptPath('/work/shop/shop', ID), `/root/.claude/projects/-work-shop-shop/${ID}.jsonl`);
  assert.equal(sandboxTranscriptPath('/work/shop/one_v.2', ID), `/root/.claude/projects/-work-shop-one-v-2/${ID}.jsonl`);
  assert.equal(hostTranscriptPath('shop', ID), join(DIR, 'install', 'sessions', 'shop', `${ID}.jsonl`));
});

test('mirrorTranscript — the first copy, then only what a turn added; an idle conversation costs one small exec', async () => {
  const b = box('grow');
  const host = hostTranscriptPath('grow', ID);
  assert.equal(await mirrorTranscript(b.exec, host, b.file), 'absent', 'no turn here yet');
  assert.equal(existsSync(host), false);
  writeFileSync(b.file, line(1) + line(2));
  assert.equal(await mirrorTranscript(b.exec, host, b.file), 'appended');
  assert.equal(readFileSync(host, 'utf8'), line(1) + line(2));
  assert.equal(statSync(host).mode & 0o777, 0o600, 'conversation text: the bot\'s user only');
  appendFileSync(b.file, line(3));
  assert.equal(await mirrorTranscript(b.exec, host, b.file), 'appended');
  assert.equal(readFileSync(host, 'utf8'), line(1) + line(2) + line(3));
  const sent = parseTail((await b.exec(tailScript(b.file, Buffer.byteLength(line(1) + line(2))))).result);
  assert.ok(sent && !sent.absent);
  assert.equal(sent.data.toString(), line(3), 'only the new line travels');
  assert.equal(await mirrorTranscript(b.exec, host, b.file), 'unchanged');
});

test('mirrorTranscript — a file that is not a continuation of the host\'s copy is copied whole', async () => {
  const b = box('rewrite');
  const host = hostTranscriptPath('rewrite', ID);
  writeFileSync(b.file, line(1) + line(2) + line(3));
  await mirrorTranscript(b.exec, host, b.file);
  writeFileSync(b.file, line(7) + line(8) + line(9) + line(10)); // rewritten, and longer
  assert.equal(await mirrorTranscript(b.exec, host, b.file), 'rewritten');
  assert.equal(readFileSync(host, 'utf8'), line(7) + line(8) + line(9) + line(10));
  writeFileSync(b.file, line(7)); // shorter than the host's copy
  assert.equal(await mirrorTranscript(b.exec, host, b.file), 'rewritten');
  assert.equal(readFileSync(host, 'utf8'), line(7));
});

test('mirrorTranscript — a line still being written stays out until it is whole', async () => {
  const b = box('torn');
  const host = hostTranscriptPath('torn', ID);
  const half = line(2).slice(0, 12);
  writeFileSync(b.file, line(1) + half);
  assert.equal(await mirrorTranscript(b.exec, host, b.file), 'appended');
  assert.equal(readFileSync(host, 'utf8'), line(1));
  assert.equal(await mirrorTranscript(b.exec, host, b.file), 'unchanged', 'still only half a line more');
  appendFileSync(b.file, line(2).slice(12));
  assert.equal(await mirrorTranscript(b.exec, host, b.file), 'appended');
  assert.equal(readFileSync(host, 'utf8'), line(1) + line(2));
});

test('mirrorTranscript — more than the limit in one turn is not copied, and the host keeps what it has', async () => {
  const b = box('big');
  writeFileSync(b.file, line(1));
  const tail = parseTail((await b.exec(tailScript(b.file, 0, 8))).result);
  assert.ok(tail && !tail.absent);
  assert.equal(tail.size, Buffer.byteLength(line(1)));
  assert.equal(tail.data.length, 0, 'the script sends nothing past the limit');
});

test('mirrorTranscript — an exec that fails, or answers something else, throws', async () => {
  await assert.rejects(mirrorTranscript(async () => ({ exitCode: 1, result: '' }), hostTranscriptPath('x', ID), '/nowhere'), /transcript read failed \(exit 1\)/);
  await assert.rejects(mirrorTranscript(async () => ({ exitCode: 0, result: 'bash: stat: not found' }), hostTranscriptPath('x', ID), '/nowhere'), /transcript read failed/);
});

test('restoreTranscript — the host\'s copy goes where the CLI looks; nothing held, nothing done', async () => {
  const b = box('restore');
  const host = hostTranscriptPath('restore', ID);
  const target = join(b.root, 'projects', '-work-shop', `${ID}.jsonl`);
  const uploads: string[] = [];
  const sandbox = {
    exec: b.exec,
    uploadFile: async (data: Buffer, path: string) => {
      uploads.push(path);
      writeFileSync(path, data);
    },
  };
  assert.equal(await restoreTranscript(sandbox, host, target), false);
  assert.deepEqual(uploads, []);
  mkdirSync(dirname(host), { recursive: true });
  writeFileSync(host, line(1) + line(2));
  assert.equal(await restoreTranscript(sandbox, host, target), true);
  assert.equal(readFileSync(target, 'utf8'), line(1) + line(2), 'the directory was made first');
  // The restored file is the host's copy, so the next mirror has nothing to do.
  assert.equal(await mirrorTranscript(b.exec, host, target), 'unchanged');
});

test('pruneTranscripts — copies untouched for 90 days go, once a day per project', async () => {
  const dir = dirname(hostTranscriptPath('old', ID));
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-06-15T08:00:00.000Z');
  const days = (n: number): Date => new Date(now.getTime() - n * 86_400_000);
  for (const [name, age] of [['aged.jsonl', 91], ['recent.jsonl', 89], ['notes.txt', 400]] as const) {
    writeFileSync(join(dir, name), 'x\n');
    utimesSync(join(dir, name), days(age), days(age));
  }
  assert.equal(await pruneTranscripts('old', now), 1);
  assert.deepEqual([existsSync(join(dir, 'aged.jsonl')), existsSync(join(dir, 'recent.jsonl')), existsSync(join(dir, 'notes.txt'))], [false, true, true]);
  writeFileSync(join(dir, 'aged.jsonl'), 'x\n');
  utimesSync(join(dir, 'aged.jsonl'), days(91), days(91));
  assert.equal(await pruneTranscripts('old', now), 0, 'the same day: not looked at again');
  assert.equal(await pruneTranscripts('never-copied', now), 0);
});
import { mirrorCodexTranscript, restoreCodexTranscript, rolloutPath } from './codexjournal.js';
import { symlinkSync } from 'node:fs';

const ROLLOUT = 'rollout-2026-03-19T13-14-15-' + ID + '.jsonl';
const META = JSON.stringify({ type: 'session_meta', payload: { id: ID } }) + '\n';
const uploader = (b: ReturnType<typeof box>) => ({
  exec: b.exec,
  uploadFile: async (bytes: Buffer, path: string) => writeFileSync(path, bytes),
});

test('Codex uses the native rollout, checks the header, appends deltas, restores in a new home and prunes', async () => {
  const b = box('codex');
  const slug = 'codex';
  const file = rolloutPath(b.root, ROLLOUT, ID)!;
  assert.equal(file, join(b.root, '.codex/sessions/2026/03/19', ROLLOUT));
  const held = join(dirname(hostTranscriptPath(slug, ID)), ROLLOUT);
  assert.equal(await mirrorCodexTranscript(b.exec, slug, ID, b.root), 'absent');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, META + line(1));
  assert.equal(await mirrorCodexTranscript(b.exec, slug, ID, b.root), 'appended');
  assert.equal(statSync(held).mode & 0o777, 0o600);
  appendFileSync(file, line(2) + '{"partial"');
  assert.equal(await mirrorCodexTranscript(b.exec, slug, ID, b.root), 'appended');
  assert.equal(readFileSync(held, 'utf8'), META + line(1) + line(2));
  assert.equal(existsSync(hostTranscriptPath(slug, ID)), false);
  assert.equal(await restoreCodexTranscript(uploader(b), slug, ID, b.root), undefined);
  assert.ok(readFileSync(file, 'utf8').endsWith('{"partial"'));
  const fresh = box('new-codex');
  const restored = await restoreCodexTranscript(uploader(fresh), slug, ID, fresh.root);
  assert.equal(restored, rolloutPath(fresh.root, ROLLOUT, ID));
  assert.equal(readFileSync(restored!, 'utf8'), readFileSync(held, 'utf8'));
  assert.equal(await restoreCodexTranscript(uploader(fresh), 'other', ID, fresh.root), undefined);
  assert.equal(await pruneTranscripts(slug, new Date(Date.now() + 95 * 86400_000)), 1);
});

test('Codex cannot consume another provider, malformed names, symlinks, mismatched headers or ambiguous files', async () => {
  const b = box('invalid-codex');
  const slug = 'invalid-codex';
  const dir = dirname(hostTranscriptPath(slug, ID));
  mkdirSync(dir, { recursive: true });
  writeFileSync(hostTranscriptPath(slug, ID), line(1));
  assert.equal(await restoreCodexTranscript(uploader(b), slug, ID, b.root), undefined);
  assert.equal(await mirrorCodexTranscript(b.exec, slug, '../bad', b.root), 'absent');
  assert.equal(rolloutPath(b.root, '../' + ROLLOUT, ID), undefined);
  assert.equal(rolloutPath(b.root, ROLLOUT, '123'), undefined);
  assert.equal(b.asked.length, 0);
  const file = rolloutPath(b.root, ROLLOUT, ID)!;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, META.replace(ID, 'somebody-else'));
  await assert.rejects(mirrorCodexTranscript(b.exec, slug, ID, b.root), /header/);
  assert.equal(existsSync(join(dir, ROLLOUT)), false);
  writeFileSync(file, META);
  await mirrorCodexTranscript(b.exec, slug, ID, b.root);
  writeFileSync(file, line(0));
  await assert.rejects(mirrorCodexTranscript(b.exec, slug, ID, b.root), /header/);
  assert.equal(readFileSync(join(dir, ROLLOUT), 'utf8'), META);
  const other = file.replace('13-14-15', '13-14-16');
  writeFileSync(other, META);
  await assert.rejects(mirrorCodexTranscript(b.exec, slug, ID, b.root), /ambiguous/);
  rmSync(file);
  rmSync(other);
  symlinkSync(b.file, file);
  await assert.rejects(restoreCodexTranscript(uploader(b), slug, ID, b.root), /occupied/);
  assert.equal(existsSync(b.file), false);
});
