import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.js';
import type { SandboxHandle } from './driver.js';
import { projectCwd } from './project.js';
import { memoryDir } from './memory.js';
import { log } from './log.js';
import { memoryDir as memoryBase } from './paths.js';

// Host-side, per-project git journal of the agent's auto memory (see docs/memory.md).
// One repo per project under ./memory/<slug>/ (next to state.json; server-owned, gitignored,
// deploy-excluded) so projects never collide. After each turn the mirror below commits what changed, so the
// memory state is reconstructable at any point (git log / checkout) and survives the rare
// sandbox rebuild. The sandbox stays the working source of truth; this is the durable log.

const execFileAsync = promisify(execFile);
// Commit author for journal snapshots (cosmetic; history is what matters).
const BOT = ['-c', 'user.name=coach-aven[bot]', '-c', 'user.email=coach-aven@users.noreply.github.com'];

// Validate a slug before it becomes a path segment / git target. Slugs are config-controlled
// and conventionally [A-Za-z0-9_-]; reject anything else so a journal path can't escape.
export function safeSlug(slug: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(slug)) throw new Error(`unsafe project slug: ${slug}`);
  return slug;
}

// A memory file is a single safe path segment (no `/`, no `..`, no shell metachars). One
// predicate, reused everywhere a filename is interpolated into a path or shell `cat`, so the
// sanitization can't drift between call sites.
export function safeName(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name);
}

// Host path of a project's journal repo.
export function memoryRepoDir(slug: string): string {
  // memory/ in the installation directory, beside state.json (src/paths.ts).
  return join(memoryBase(), safeSlug(slug));
}

async function git(repoDir: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', repoDir, ...args], { maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

// One writer at a time per journal: turns of one project end concurrently (a tidy among them), and
// two gits in one repo collide.
const queues = new Map<string, Promise<unknown>>();
export function journalSerial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  // Never retain an entire copy of a project's records in the idle queue.
  queues.set(key, next.then(() => {}, () => {}));
  return next;
}

async function tree(repoDir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  if (existsSync(repoDir)) {
    for (const entry of await readdir(repoDir, { withFileTypes: true })) {
      if (entry.isFile() && safeName(entry.name)) files.set(entry.name, await readFile(join(repoDir, entry.name)));
    }
  }
  return files;
}

function textFiles(files: Map<string, Buffer>): Record<string, string> {
  return Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, b]) => [n, b.toString('utf8')]));
}

async function commit(repoDir: string, message: string, host: Map<string, Buffer>, changed: string[], removed: string[]) {
  await mkdir(repoDir, { recursive: true, mode: 0o700 });
  if (!existsSync(join(repoDir, '.git'))) await git(repoDir, ['init', '-q']);
  for (const name of changed) await writeFile(join(repoDir, name), host.get(name)!, { mode: 0o600 });
  for (const name of removed) await rm(join(repoDir, name), { force: true });
  await git(repoDir, ['add', '-A']);
  if ((await git(repoDir, ['status', '--porcelain'])).trim()) {
    await git(repoDir, [...BOT, 'commit', '-q', '-m', message.trim() || 'memory mirror']);
  }
}

export function memorySnapshot(repoDir: string): Promise<Record<string, string>> {
  return journalSerial(repoDir, async () => textFiles(await tree(repoDir)));
}

// A member has a private working copy. A whole-directory mirror from it would
// erase topics another member wrote since dispatch. Apply just the merged edits
// under the same writer lock, in the same Git journal, as ordinary chat turns.
export function updateTopics(repoDir: string, message: string, edits: (current: Record<string, string>) => Record<string, string>): Promise<MirrorResult> {
  return journalSerial(repoDir, async () => {
    const host = await tree(repoDir);
    const changed: string[] = [];
    for (const [name, text] of Object.entries(edits(textFiles(host)))) {
      if (!safeName(name) || name.startsWith('.') || !name.endsWith('.md')) throw Error('Invalid memory topic');
      const data = Buffer.from(text);
      if (host.get(name)?.equals(data)) continue;
      changed.push(name);
      host.set(name, data);
    }
    if (changed.length) await commit(repoDir, message, host, changed, []);
    return { files: textFiles(host), changed: changed.sort(), removed: [] };
  });
}

// Read one file from the journal's current tree (offline — no sandbox). null if absent/unsafe.
export async function readSnapshotFile(repoDir: string, fileName: string): Promise<string | null> {
  if (!safeName(fileName)) return null;
  const p = join(repoDir, fileName);
  return existsSync(p) ? readFile(p, 'utf8') : null;
}

// One-line-per-commit history of the journal (offline). Returns [] for a missing repo OR a
// repo with no commits yet (git log errors on the latter — don't surface that to the user).
export async function snapshotLog(repoDir: string, n = 10): Promise<string[]> {
  if (!existsSync(join(repoDir, '.git'))) return [];
  try {
    const out = await git(repoDir, ['log', `-n${n}`, '--pretty=%h %ad %s', '--date=short']);
    return out.split('\n').filter(Boolean);
  } catch {
    return []; // no commits yet
  }
}

// ── The mirror after a turn (OpenSpec company-brain; design D2) ────────────────────────────────────────
// The journal is fed when a turn ends: ONE exec lists a hash per memory file,
// only the files whose hash differs from the host's copy are read back in a second one (base64, as the outbox reads files — `cat`
// through exec does not promise the exact bytes, and the hash must match), and the change is committed. A turn
// that changed nothing costs that one exec.

const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

// "<sha256>  <name>" per regular file directly in the directory. A missing directory lists nothing and succeeds
// (a project that has no memory yet); a hash that fails makes the whole listing fail — a partial listing would
// read as "the other files were deleted". POSIX shell: the plain sandbox image is Alpine.
// With `instructions` (the repositories' checkouts — the nightly tidy's "changed instructions" finding,
// company-brain D9) the same exec also prints "instructions <blob>  <checkout>" per repository whose DEFAULT
// BRANCH, as last fetched, has a CLAUDE.md. Git's blob id, not a hash of the file on disk: conversations work
// in worktrees and the bot only fetches the main checkout, so its working tree says nothing about the branch
// people merge into. Nothing is pulled or checked out. `origin/HEAD` is what a clone records; a checkout
// without it falls back to `origin/main`, then `origin/master`. A repository git can read but whose default
// branch has no CLAUDE.md prints "instructions none  <checkout>"; one git cannot read (no git, a broken
// checkout) prints nothing — "unknown", which must not be mistaken for "the file is gone".
export function hashListScript(dir: string, instructions: readonly string[] = []): string {
  // sha256sum, else a Mac's `shasum -a 256` (a host project, OpenSpec host-driver): the same "<hash>  <name>" line.
  const list = `for f in *; do [ -f "$f" ] && [ ! -L "$f" ] || continue; { sha256sum -- "$f" 2>/dev/null || shasum -a 256 -- "$f"; } || exit 1; done`;
  const guard = `[ ! -L ${sq(dir)} ] || exit 1; `;
  if (!instructions.length) return guard + `[ -d ${sq(dir)} ] || exit 0; cd ${sq(dir)} || exit 1; ${list}`;
  return (
    guard + `if [ -d ${sq(dir)} ]; then cd ${sq(dir)} || exit 1; ${list}; fi; ` +
    `for d in ${instructions.map(sq).join(' ')}; do git -C "$d" rev-parse --git-dir >/dev/null 2>&1 || continue; h=; ` +
    `for r in origin/HEAD origin/main origin/master; do h=$(git -C "$d" rev-parse -q --verify "$r:CLAUDE.md" 2>/dev/null) && break; h=; done; ` +
    `printf 'instructions %s  %s\\n' "\${h:-none}" "$d"; done; true`
  );
}

/** checkout → blob id (40 or 64 hex), or null for "no such file on the default branch", per "instructions …" line. */
export function parseInstructionDigests(stdout: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const line of stdout.split('\n')) {
    const m = /^instructions ([0-9a-f]{40}|[0-9a-f]{64}|none)  (.+)$/.exec(line.trimEnd());
    if (m) out[m[2]] = m[1] === 'none' ? null : m[1];
  }
  return out;
}

export function parseHashListing(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of stdout.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trimEnd());
    if (m && safeName(m[2])) out[m[2]] = m[1];
  }
  return out;
}

// The changed files in ONE exec, a line "<name> <base64>" each (a first mirror of a project with a hundred
// records must not be a hundred execs). A file that vanished since the listing is skipped — the next mirror
// sees it gone.
export function readBackScript(dir: string, names: readonly string[]): string {
  return `[ ! -L ${sq(dir)} ] && cd ${sq(dir)} || exit 1; for f in ${names.map(sq).join(' ')}; do [ -f "$f" ] && [ ! -L "$f" ] || continue; b=$(base64 < "$f") || exit 1; printf '%s %s\\n' "$f" "$(printf '%s' "$b" | tr -d '\\n')"; done`;
}

export function parseReadBack(stdout: string): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  for (const line of stdout.split('\n')) {
    const m = /^(\S+) ?([A-Za-z0-9+/=]*)$/.exec(line.trimEnd());
    if (m && safeName(m[1])) out[m[1]] = Buffer.from(m[2], 'base64');
  }
  return out;
}
const READ_BACK_BATCH = 40; // files per exec: keeps a command line and one exec's output small

export type MirrorExec = (command: string) => Promise<{ exitCode: number; result: string }>;
export interface MirrorResult {
  files: Record<string, string>; // the host's copy after the mirror, by file name
  changed: string[]; // created or changed by what the sandbox holds now
  removed: string[];
  // label → git blob id of CLAUDE.md on each asked repository's default branch; null: git read the repository
  // and the branch has no such file; a label missing here: git could not say (absent altogether: not asked).
  instructions?: Record<string, string | null>;
}

// Throws on a failed listing or read-back — the caller logs it and the turn's answer stands. An EMPTY listing
// changes nothing: a rebuilt sandbox has no memory until it is re-seeded from this very journal.
export function mirrorMemory(
  exec: MirrorExec,
  repoDir: string,
  dir: string,
  message: string,
  instructionFiles?: Readonly<Record<string, string>>, // label → the repository's checkout in the sandbox
): Promise<MirrorResult> {
  return journalSerial(repoDir, async () => {
    const ls = await exec(hashListScript(dir, Object.values(instructionFiles ?? {})));
    if (ls.exitCode !== 0) throw new Error(`memory listing failed (exit ${ls.exitCode})`);
    const listed = parseHashListing(ls.result ?? '');
    const digests = parseInstructionDigests(ls.result ?? '');
    const instructions = instructionFiles
      ? { instructions: Object.fromEntries(Object.entries(instructionFiles).flatMap(([label, path]) => (path in digests ? [[label, digests[path]]] : []))) }
      : {};
    const host = await tree(repoDir);
    const text = () => textFiles(host);
    if (!Object.keys(listed).length) return { files: text(), changed: [], removed: [], ...instructions };

    const differ = Object.entries(listed).filter(([name, hash]) => {
      const have = host.get(name);
      return !have || sha256(have) !== hash;
    });
    const changed: string[] = [];
    for (let i = 0; i < differ.length; i += READ_BACK_BATCH) {
      const batch = differ.slice(i, i + READ_BACK_BATCH);
      const r = await exec(readBackScript(dir, batch.map(([n]) => n)));
      if (r.exitCode !== 0) throw new Error(`memory read-back failed (exit ${r.exitCode})`);
      const got = parseReadBack(r.result ?? '');
      for (const [name, hash] of batch) {
        const data = got[name];
        // Written (or removed) between the listing and the read: keep the host's version, the next mirror takes it.
        if (!data || sha256(data) !== hash) continue;
        host.set(name, data);
        changed.push(name);
      }
    }
    const removed = [...host.keys()].filter((n) => !(n in listed));
    for (const name of removed) host.delete(name);
    if (!changed.length && !removed.length) return { files: text(), changed, removed, ...instructions };

    await commit(repoDir, message, host, changed, removed);
    return { files: text(), changed: changed.sort(), removed: removed.sort(), ...instructions };
  });
}

// Seed a freshly-rebuilt sandbox from the journal: only when the sandbox has NO memory yet
// (otherwise the sandbox is the newer source of truth and we leave it alone). Best-effort.
export async function restoreMemoryIfEmpty(sandbox: SandboxHandle, cfg: Config, slug: string, repos: string[]): Promise<boolean> {
  try {
    // Cheap local check first: no journal → nothing to restore, skip the sandbox round-trip.
    const repoDir = memoryRepoDir(slug);
    if (!existsSync(join(repoDir, '.git'))) return false;
    const dir = memoryDir(projectCwd(cfg, slug, repos));
    const ls = await sandbox.exec(`[ ! -L ${sq(dir)} ] || exit 1; ls -1A ${sq(dir)} 2>/dev/null | head -1 || true`);
    if (ls.exitCode !== 0 || (ls.result ?? '').trim()) return false; // sandbox already has memory
    const names = (await readdir(repoDir, { withFileTypes: true })).filter((e) => e.isFile() && safeName(e.name)).map((e) => e.name);
    if (!names.length) return false;
    const made = await sandbox.exec(`[ ! -L ${sq(dir)} ] && mkdir -p ${sq(dir)}`);
    if (made.exitCode !== 0) return false;
    for (const name of names) {
      await sandbox.uploadFile(Buffer.from(await readFile(join(repoDir, name))), `${dir}/${name}`);
    }
    log.info(`memory restored into ${slug} sandbox from journal (${names.length} files)`);
    return true;
  } catch (e) {
    log.error(`memory restore ${slug}: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}
