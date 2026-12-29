// Session journal (OpenSpec session-journal): a conversation's native transcript, kept on the host as well.
// The transcript is what `--resume` needs, and it lives only in the sandbox's own file system: a container that
// is created anew — an image change, a move to another machine, a repair — starts every conversation of the
// project from nothing (tasks.ts `droppedResume`). After a turn the bot copies what the transcript gained to
// `sessions/<slug>/<session id>.jsonl` in the installation directory, and when a conversation is resumed in a
// sandbox that no longer holds its transcript, it puts the file back first. Beside memjournal.ts (the memory
// records' journal) and with its means: exec and uploadFile, no mounts.
//
// Codex keeps its dated rollout basename in the same journal (codexjournal.ts). This does not cover
// worktrees or branches, or a host project (its files are the machine user's, on a machine
// that is not recreated).

import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { log } from './log.js';
import { hostClaudeProjectDir } from './hostproject.js';
import { safeSlug } from './memjournal.js';
import { sessionsDir } from './paths.js';
import { sq } from './sshdocker.js';

/** A Claude Code session id as the CLI names its transcript: a UUID. Anything else is never made into a path. */
export const isSessionId = (id: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/** The host's copy: `sessions/<slug>/<id>.jsonl`. */
export const hostTranscriptPath = (slug: string, id: string): string => join(sessionsDir(), safeSlug(slug), `${id}.jsonl`);

/** The same checkout naming rule as the agent's auto memory. */
export const sandboxTranscriptPath = (cwd: string, id: string, home = '/root'): string => `${hostClaudeProjectDir(home, cwd)}/${id}.jsonl`;

// More than this in one turn is not copied (a transcript grows by kilobytes to a few megabytes a turn): the
// host keeps what it has, and the next turn is asked again from the same place.
export const MAX_TAIL_BYTES = 64 * 1024 * 1024;
const KEEP_MS = 90 * 24 * 60 * 60 * 1000; // a host copy untouched for longer belongs to a conversation long over

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

// One exec: the file's size, the digest of its first `have` bytes — the part the host already holds — and
// everything after them, base64 on one line. A transcript is append-only, so in the usual case the host's copy
// is a prefix and only the turn's own lines travel. `absent`: no such file (the conversation never had a turn
// here, or the CLI moved it — a session that entered a worktree is filed under that directory).
export function tailScript(path: string, have: number, max = MAX_TAIL_BYTES): string {
  const f = sq(path);
  return (
    `[ -f ${f} ] && [ ! -L ${f} ] || { echo absent; exit 0; }; s=$(stat -c %s ${f}) || exit 1; ` +
    `h=$(head -c ${have} ${f} | sha256sum | cut -d' ' -f1); printf 'size=%s head=%s\\n' "$s" "$h"; ` +
    // Bounded by the size just read: lines the CLI appends while this runs wait for the next turn.
    `[ $((s - ${have})) -gt ${max} ] && exit 0; tail -c +${have + 1} ${f} | head -c $((s - ${have})) | base64 | tr -d '\\n'`
  );
}

export type Tail = { absent: true } | { absent?: undefined; size: number; head: string; data: Buffer };

export function parseTail(stdout: string): Tail | undefined {
  const text = stdout.trimStart();
  if (/^absent\s*$/.test(text)) return { absent: true };
  const m = /^size=(\d+) head=([0-9a-f]{64})\n?([A-Za-z0-9+/=\s]*)$/.exec(text);
  if (!m) return undefined;
  return { size: Number(m[1]), head: m[2], data: Buffer.from(m[3].replace(/\s+/g, ''), 'base64') };
}

// Whole lines only: a line the CLI was still writing stays out until it is complete, so the host's copy always
// ends where a transcript may end.
const wholeLines = (data: Buffer): Buffer => data.subarray(0, data.lastIndexOf(0x0a) + 1);

export type JournalExec = (command: string) => Promise<{ exitCode: number; result: string }>;
export type MirrorOutcome = 'absent' | 'unchanged' | 'appended' | 'rewritten' | 'too-big';

/**
 * Bring the host's copy of one transcript up to the sandbox's. Appends when the host's copy is a prefix of the
 * file; copies the whole file when it is not (the CLI rewrote it, or the host's copy is from another sandbox's
 * life). Throws on a failed exec or an answer it cannot read — the caller logs it and the turn stands.
 */
export async function mirrorTranscript(exec: JournalExec, hostPath: string, sandboxPath: string, verify?: (file: Buffer) => void): Promise<MirrorOutcome> {
  const held = existsSync(hostPath) ? await readFile(hostPath) : Buffer.alloc(0);
  const ask = async (have: number): Promise<Tail> => {
    const r = await exec(tailScript(sandboxPath, have));
    const tail = r.exitCode === 0 ? parseTail(r.result) : undefined;
    if (!tail) throw new Error(`transcript read failed (exit ${r.exitCode})`);
    return tail;
  };
  let tail = await ask(held.length);
  if (tail.absent) return 'absent';
  const continues = tail.size >= held.length && (held.length === 0 || tail.head === sha256(held));
  if (!continues) {
    tail = await ask(0);
    if (tail.absent) return 'absent';
    if (tail.data.length !== tail.size) return 'too-big';
    verify?.(wholeLines(tail.data));
    await mkdir(dirname(hostPath), { recursive: true, mode: 0o700 });
    await writeFile(hostPath, wholeLines(tail.data), { mode: 0o600 });
    return 'rewritten';
  }
  if (tail.size === held.length) return 'unchanged';
  if (tail.data.length !== tail.size - held.length) return 'too-big';
  const gained = wholeLines(tail.data);
  if (!gained.length) return 'unchanged';
  if (!held.length) verify?.(gained);
  await mkdir(dirname(hostPath), { recursive: true, mode: 0o700 });
  await appendFile(hostPath, gained, { mode: 0o600 });
  return 'appended';
}

/** Put the host's copy where the CLI will look for it. False when the host holds none. Throws on a failed write. */
export async function restoreTranscript(
  sandbox: { exec: JournalExec; uploadFile: (data: Buffer, path: string) => Promise<void> },
  hostPath: string,
  sandboxPath: string,
  verify?: (file: Buffer) => void,
): Promise<boolean> {
  if (!existsSync(hostPath)) return false;
  const data = await readFile(hostPath);
  if (!data.length) return false;
  verify?.(data);
  const made = await sandbox.exec(`mkdir -p ${sq(dirname(sandboxPath))}`);
  if (made.exitCode !== 0) throw new Error(`transcript restore: mkdir failed (exit ${made.exitCode})`);
  await sandbox.uploadFile(data, sandboxPath);
  return true;
}

// Host copies of conversations long over are removed, so the directory does not grow without end. Once a day
// per project is enough; the check itself is one directory listing.
const pruned = new Map<string, string>();
export async function pruneTranscripts(slug: string, now: Date, keepMs = KEEP_MS): Promise<number> {
  const day = now.toISOString().slice(0, 10);
  if (pruned.get(slug) === day) return 0;
  pruned.set(slug, day);
  const dir = join(sessionsDir(), safeSlug(slug));
  let removed = 0;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0; // no copy was ever made for this project
  }
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    const path = join(dir, name);
    try {
      if (now.getTime() - (await stat(path)).mtimeMs > keepMs) {
        await rm(path, { force: true });
        removed += 1;
      }
    } catch {
      /* gone meanwhile */
    }
  }
  if (removed) log.info(`session journal ${slug}: ${removed} transcript${removed === 1 ? '' : 's'} untouched for ${Math.round(keepMs / 86_400_000)} days removed`);
  return removed;
}
