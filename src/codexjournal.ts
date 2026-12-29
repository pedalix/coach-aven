// Codex adapter for the session journal. The rollout itself is the durable thread.
// Preserve the basename so we can rebuild its date path without copying Codex's DB,
// shell snapshots, auth files or anything belonging to another thread.
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { sessionsDir } from './paths.js';
import { safeSlug } from './memjournal.js';
import { isSessionId, mirrorTranscript, restoreTranscript, type JournalExec, type MirrorOutcome } from './sessionjournal.js';
import { sq } from './sshdocker.js';

export function rolloutPath(home: string, name: string, id: string): string | undefined {
  const match = /^rollout-(\d{4})-(\d\d)-(\d\d)T\d\d-\d\d-\d\d-([0-9a-f-]+)\.jsonl$/i.exec(name);
  if (!match || !isSessionId(id) || match[4] !== id) return;
  return join(home, '.codex', 'sessions', match[1], match[2], match[3], name);
}

// The CLI emits a session_meta record first. Check it on first copy, rewrites and
// restore. A file with the right name but another thread's contents is not a backup.
function verify(id: string) {
  return (data: Buffer) => {
    const end = data.indexOf(10);
    if (end > 0) {
      try {
        const first = JSON.parse(data.toString('utf8', 0, end));
        if (first?.type === 'session_meta' && first.payload?.id === id) return;
      } catch {
        // Never expose a malformed transcript in an error or the bot's logs.
      }
    }
    throw Error('Invalid Codex rollout header');
  };
}

async function livePath(exec: JournalExec, home: string, id: string): Promise<string | undefined> {
  const dir = sq(join(home, '.codex', 'sessions'));
  // No thread metadata from another project or ambient CODEX_HOME. Reject an
  // unexpected path or ambiguity instead of picking an arbitrary match.
  const r = await exec(
    `[ -d ${dir} ] || exit 0; find ${dir} -mindepth 4 -maxdepth 4 -type f -name ${sq('rollout-*-' + id + '.jsonl')} -print`,
  );
  if (r.exitCode !== 0) throw Error('Cannot locate Codex rollout');
  const path = r.result.trim();
  if (!path) return;
  if (path !== rolloutPath(home, basename(path), id)) throw Error('Unexpected or ambiguous Codex rollout');
  return path;
}

export async function mirrorCodexTranscript(exec: JournalExec, slug: string, id: string, home = '/root'): Promise<MirrorOutcome> {
  if (!isSessionId(id)) return 'absent';
  const path = await livePath(exec, home, id);
  if (!path) return 'absent';
  return mirrorTranscript(exec, join(sessionsDir(), safeSlug(slug), basename(path)), path, verify(id));
}

export async function restoreCodexTranscript(
  sandbox: { exec: JournalExec; uploadFile(data: Buffer, path: string): Promise<void> },
  slug: string,
  id: string,
  home = '/root',
): Promise<string | undefined> {
  if (!isSessionId(id)) return;
  const dir = join(sessionsDir(), safeSlug(slug));
  const names = await readdir(dir).catch((e) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const held = names.filter((name) => rolloutPath(home, name, id));
  if (!held.length) return;
  if (held.length !== 1) throw Error('Ambiguous Codex backup');
  if (await livePath((command) => sandbox.exec(command), home, id)) return;
  const path = rolloutPath(home, held[0], id)!;
  // A dangling link, special file or unrelated directory is never a missing file.
  const absent = await sandbox.exec(`test ! -e ${sq(path)} && test ! -L ${sq(path)}`);
  if (absent.exitCode !== 0) throw Error('Codex restore destination occupied');
  if (await restoreTranscript(sandbox, join(dir, held[0]), path, verify(id))) return path;
}
