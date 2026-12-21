import { hostClaudeProjectDir } from './hostproject.js';

// Pure path helpers for a project's Claude Code auto memory. Claude Code writes auto memory
// to ~/.claude/projects/<cwd with '/'→'-'>/memory/ inside the sandbox — keyed off the same
// session cwd the transcript uses (see sessionTranscriptValid in tasks.ts). Kept pure and
// tested so the path mapping — and the topic sanitization that guards the shell `cat` in
// slack.ts — can't silently drift or open a path-traversal hole.

// The auto-memory directory for a session whose working directory is `cwd`.
// A host project's (`home` given, OpenSpec host-driver) default is under its machine user's home, with the CLI's full
// rule for the directory name (hostproject.ts hostClaudeProjectDir) — its user's settings may move it (hostMemoryDir
// below); a sandbox's stays as it always was.
export function memoryDir(cwd: string, home?: string): string {
  if (home !== undefined) return `${hostClaudeProjectDir(home, cwd)}/memory`;
  return `/root/.claude/projects/${cwd.replace(/\//g, '-')}/memory`;
}

// ── a host project's memory directory: the one its session writes ──────────────────────────────────────────────────
// A host session runs the machine user's own Claude Code (OpenSpec host-driver), so its auto memory goes where that
// user's settings say: `autoMemoryDirectory` (an absolute path or one under `~/`), from the settings file of the
// highest precedence that sets it — managed, the folder's local, its shared, the user's
// (code.claude.com/docs/en/memory → Storage location; a host session gets no `--settings`) — else the default under
// ~/.claude/projects. Reading only the default backed up a directory the CLI no longer wrote to: an older copy, shown
// by `/aven memory` as if it were the memory. The folder's own files count as they do for the session, which runs
// in a folder its user works in.

const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

// The value each settings file sets, highest precedence first, one `autoMemoryDirectory=<value>` line per file that
// sets it; nothing when none does. grep, not a JSON parser: a Mac has no jq, and the CLI's own check is this pattern.
// Only the one value leaves the machine, never a settings file (they can hold an env block with keys).
export function hostMemorySettingsScript(home: string, cwd: string): string {
  const files = [
    '/Library/Application Support/ClaudeCode/managed-settings.json', // managed: macOS
    '/etc/claude-code/managed-settings.json', // managed: Linux and WSL
    `${cwd}/.claude/settings.local.json`,
    `${cwd}/.claude/settings.json`,
    `${home}/.claude/settings.json`,
  ];
  return (
    `for f in ${files.map(sq).join(' ')}; do [ -f "$f" ] || continue; ` +
    `v=$(grep -o '"autoMemoryDirectory"[[:space:]]*:[[:space:]]*"[^"]*"' "$f" 2>/dev/null | head -n 1 | sed 's/.*:[[:space:]]*"//; s/"$//'); ` +
    `[ -n "$v" ] && printf 'autoMemoryDirectory=%s\\n' "$v"; done; true`
  );
}

// The directory from the script's output: the first value the CLI accepts (absolute, or `~/` from the user's home;
// a value of any other form is taken as not set, and the next file decides), else the default.
export function hostMemoryDir(out: string, home: string, cwd: string): string {
  for (const line of out.split('\n')) {
    const v = /^autoMemoryDirectory=(.+)$/.exec(line.trimEnd())?.[1];
    if (!v) continue;
    const abs = v.startsWith('/') ? v : v.startsWith('~/') ? `${home}/${v.slice(2)}` : undefined;
    if (abs) return abs.length > 1 ? abs.replace(/\/+$/, '') : abs;
  }
  return memoryDir(cwd, home);
}

// Absolute path to a memory file: the MEMORY.md index by default, or a named topic file.
// Returns null when the topic is unsafe — only [A-Za-z0-9_-] is allowed (an optional `.md`
// suffix is stripped first), so a user-supplied topic can't escape the memory dir (no `/`,
// no `..`, no shell metacharacters) when interpolated into a `cat`.
export function memoryFilePath(cwd: string, topic?: string): string | null {
  const dir = memoryDir(cwd);
  if (!topic) return `${dir}/MEMORY.md`;
  const base = topic.replace(/\.md$/i, '');
  if (!/^[A-Za-z0-9_-]+$/.test(base)) return null;
  return `${dir}/${base}.md`;
}
