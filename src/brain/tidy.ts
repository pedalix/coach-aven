// Company brain: the nightly tidy (design D9) — the one upkeep pass over a project's memory. The host decides,
// from the lint alone, whether a project needs a turn tonight; a model then resolves the findings it is given, in
// memory only. Pure: which findings are due (the three-run rule), the night's share, the prompt, and the state
// that carries the counts and the `CLAUDE.md` digests between nights (`brain/<slug>/tidy.json`, written by
// store.ts).

import { INDEX_FILE, INDEX_MAX_BYTES, INDEX_MAX_LINES, sha256, type BrainIndex } from './index.js';
import { tidyShare, type Finding, type FindingCode } from './lint.js';

export const TIDY_RUNS = 3; // a finding given to this many tidies and still there no longer starts one
// `open-stale` gets one: all a tidy can do with it is read the record and set the status the record itself
// supports. On the same content a second and a third reading find the same thing (measured: a month of nightly
// turns on one project, most of them without a change). A record that changes is due again, like any other.
export const tidyRuns = (code: FindingCode): number => (code === 'open-stale' ? 1 : TIDY_RUNS);

export interface TidyState {
  // Per finding (code + records): how many tidies it was given to, and the records' content right after the last
  // one. Content that differs now means someone else changed the record since — the finding is due again.
  given: Record<string, { n: number; hash: string }>;
  // Each repository's `CLAUDE.md` digest as the last tidy saw it (the first one noted is the baseline).
  instructions: Record<string, string>;
  // The digests the last mirror read. The "changed" finding is judged from these two maps, never from a lint
  // file a failed mirror left stale — and a tidy whose own mirror failed still settles the finding with them.
  seen?: Record<string, string>;
  lastDay?: string; // the local day the nightly check last settled this project (ran a tidy, or found none due)
}

export const TIDY_HOUR = 3; // installation time: the low-traffic hour

/** The local day's key while the tidy hour lasts (a busy project is retried inside it), else undefined. */
export const tidyDay = (p: { ho: number; dom: number; mon: number }): string | undefined =>
  p.ho === TIDY_HOUR ? `${String(p.mon).padStart(2, '0')}-${String(p.dom).padStart(2, '0')}` : undefined;

export const emptyTidyState = (): TidyState => ({ given: {}, instructions: {} });

export const findingKey = (f: Finding): string => `${f.code}:${f.records.join(',')}`;

/** The content of the files a finding names, as one digest (a record that is gone counts as empty). */
export function recordsHash(f: Finding, index: BrainIndex): string {
  const by = new Map(index.records.map((r) => [r.name, r.hash]));
  if (index.indexFile) by.set(INDEX_FILE, index.indexFile.hash); // `index-over-limit` names the index itself
  return sha256(f.records.map((n) => by.get(n) ?? '').join('\n'));
}

/** How many tidies a finding was already given to, on the records as they are now. */
export function timesGiven(f: Finding, index: BrainIndex, state: TidyState): number {
  const e = state.given[findingKey(f)];
  return e && e.hash === recordsHash(f, index) ? e.n : 0;
}

/** The findings that may start a tidy: every one not yet given to its number of tidies (tidyRuns) on its present content. */
export function dueFindings(findings: readonly Finding[], index: BrainIndex, state: TidyState): Finding[] {
  // A changed CLAUDE.md is cleared by the tidy that was given it (endTidy), so it is never counted — and it is
  // due only while the state itself says a file differs, whatever a stale lint still lists.
  return findings.filter((f) => (f.code === 'instructions-changed' ? changedInstructions(state).length > 0 : timesGiven(f, index, state) < tidyRuns(f.code)));
}

/** The repositories whose `CLAUDE.md`, as the last mirror read it, differs from the one the last tidy saw. */
export function changedInstructions(state: TidyState): string[] {
  return Object.entries(state.seen ?? {})
    .filter(([path, digest]) => state.instructions[path] !== undefined && state.instructions[path] !== digest)
    .map(([path]) => path)
    .sort();
}

/** Tonight's share and what each finding had been given before — endTidy needs the counts from before the run. */
export function startTidy(
  findings: readonly Finding[],
  index: BrainIndex,
  state: TidyState,
): { share: Finding[]; prior: Record<string, number>; seen?: Record<string, string> } {
  const share = tidyShare(dueFindings(findings, index, state));
  // `seen`: the digests the finding was raised for — what the tidy is about to read.
  return { share, prior: Object.fromEntries(share.map((f) => [findingKey(f), timesGiven(f, index, state)])), ...(state.seen ? { seen: state.seen } : {}) };
}

/**
 * The state after a tidy: a given finding that is still listed counts one more, on the records as the tidy left
 * them (so its own edits do not make the finding due again); entries for findings no longer listed are dropped;
 * the `CLAUDE.md` digests become the ones the tidy saw.
 */
export function endTidy(
  state: TidyState,
  run: { share: readonly Finding[]; prior: Readonly<Record<string, number>>; seen?: Readonly<Record<string, string>> },
  after: { index: BrainIndex; findings: readonly Finding[]; instructions?: Digests },
  day: string,
): TidyState {
  const listed = new Map(after.findings.map((f) => [findingKey(f), f]));
  const given: TidyState['given'] = {};
  for (const [key, e] of Object.entries(state.given)) if (listed.has(key)) given[key] = e;
  for (const f of run.share) {
    const key = findingKey(f);
    const still = listed.get(key);
    if (!still || f.code === 'instructions-changed') {
      delete given[key];
      continue;
    }
    given[key] = { n: (run.prior[key] ?? 0) + 1, hash: recordsHash(still, after.index) };
  }
  // The tidy that was given the finding has seen the file: its mirror's digests become the baseline — or, when
  // that mirror failed, the ones the finding was raised for (the run's, not whatever another turn noted while
  // the tidy ran: that later change was never given to a tidy), so a project whose mirror keeps failing is not
  // tidied every night.
  const sawInstructions = run.share.some((f) => f.code === 'instructions-changed');
  const seen = after.instructions ? applyDigests(state.seen ?? {}, after.instructions) : state.seen;
  const baseline = after.instructions ? applyDigests(state.instructions, after.instructions) : (run.seen ?? state.instructions);
  return {
    given,
    instructions: sawInstructions ? { ...baseline } : state.instructions,
    ...(seen ? { seen } : {}),
    lastDay: day,
  };
}

/** What one mirror learned about each repository's `CLAUDE.md`: its digest, or null — the branch has no such file. */
export type Digests = Readonly<Record<string, string | null>>;

// A repository the mirror could not ask (no git in the sandbox, a broken checkout) is simply not in `current`:
// what was known about it stays, so an outage of git neither reports a change nor forgets a baseline.
function applyDigests(known: Readonly<Record<string, string>>, current: Digests): Record<string, string> {
  const out = { ...known };
  for (const [path, digest] of Object.entries(current)) {
    if (digest === null) delete out[path];
    else out[path] = digest;
  }
  return out;
}

/**
 * The repositories whose `CLAUDE.md` differs from the one the last tidy saw, and the state with a baseline for
 * every file noted for the first time (a first digest is never a finding). A file that is gone is dropped.
 */
export function instructionsChanged(state: TidyState, current: Digests): { changed: string[]; state: TidyState } {
  const instructions = { ...state.instructions };
  const changed: string[] = [];
  for (const [path, digest] of Object.entries(current)) {
    if (digest === null) {
      delete instructions[path];
      continue;
    }
    // A baseline of another shape (an earlier version hashed the file on disk, sha256; this is git's blob id)
    // cannot be compared: it is replaced like a first digest, never reported as a change.
    const seen = instructions[path]?.length === digest.length ? instructions[path] : undefined;
    instructions[path] = seen ?? digest;
    if (seen !== undefined && seen !== digest) changed.push(path);
  }
  return { changed: changed.sort(), state: { ...state, instructions, seen: applyDigests(state.seen ?? {}, current) } };
}

// The tidy turn's prompt. Memory only, with the same hard "no code" guardrail the dream had (tools are not
// sandbox-gated here, so it is a strong instruction, not enforcement); no transcripts — records are written during
// turns, and sweeping transcripts at night was the expensive part of what this replaces.
export function tidyPrompt(memoryDir: string, share: readonly Finding[]): string {
  return (
    `[Memory tidy] This is a MEMORY-ONLY pass over your project memory. It is NOT a coding task — do NOT modify ` +
    `code, run builds, install anything, create branches, commit, or open PRs, and do NOT edit any CLAUDE.md. ` +
    `Do not read session transcripts. You only read and edit your memory files.\n\n` +
    `Your memory: ${memoryDir}/ — MEMORY.md (the index) plus one file per record.\n\n` +
    `The host's check found the ${share.length === 1 ? 'problem' : `${share.length} problems`} below. Resolve each one, and touch no other record:\n` +
    share.map((f) => `- [${f.code}] ${f.text}`).join('\n') +
    `\n\nHow to resolve each kind:\n` +
    `- no-kind: read the record and add \`kind\` to its frontmatter — \`investigation\` (one ticket or incident), ` +
    `\`domain\` (how a business concept or flow works), \`method\` (how to count, query or check something) or ` +
    `\`decision\` (why something was built or changed). An investigation also gets \`status\` (\`open\`, ` +
    `\`answered\`, \`fixed\` or \`closed\`, from what the record says) and \`ticket: <id>\` when it belongs to one.\n` +
    `- no-status: add the \`status\` the record's text supports.\n` +
    `- open-stale: if the record itself says how it ended, set the \`status\` and rewrite the sentence that is ` +
    `no longer true; if it does not, leave it \`open\`.\n` +
    `- ticket-resolved: the tracker has resolved the ticket, so the question is no longer open. If the record ` +
    `says how it ended, set the \`status\` it supports (\`answered\`, \`fixed\` or \`closed\`) and rewrite what is ` +
    `no longer true. If it does not, set \`status: closed\` and add one line with the date from the finding: ` +
    `"Ticket resolved in the tracker on <date>; how it ended is not recorded here." Never invent an outcome.\n` +
    `- same-ticket: merge the records into one, or state in each what the other covers; fix MEMORY.md.\n` +
    `- not-linked, no-file: make MEMORY.md and the files agree — one line per record, no line without a file.\n` +
    `- index-over-limit: a session loads only the first ${INDEX_MAX_BYTES / 1000} KB or ${INDEX_MAX_LINES} lines of ${INDEX_FILE}, so ` +
    `the records listed after that are never offered at its start. Shorten the index until it is under both: ` +
    `one line per record — the link and a hook of at most a dozen words — and anything longer moves into the ` +
    `record itself. Keep a line for every record and delete no record.\n` +
    `- personal-data: remove names of customers or guests, e-mail addresses and phone numbers; keep the finding.\n` +
    `- instructions-changed: read that repository's CLAUDE.md as it is on its default branch ` +
    `(\`git show origin/HEAD:CLAUDE.md\` in the repository — read only: never pull, check out or switch a ` +
    `branch) and the records about the same subject; where a record contradicts it, the record is stale — ` +
    `rewrite it to agree or delete it.\n\n` +
    `While you have a record open, also fix a sentence in it that contradicts its own opening. Be conservative: ` +
    `never delete what you are unsure about. End with one line saying what you changed.`
  );
}

/** A tidy's answer as one log line: the first non-empty line, markdown stripped, capped. */
export function tidyDigest(text: string, max = 200): string {
  const line = text.split('\n').map((l) => l.trim()).find(Boolean) ?? 'no changes';
  const stripped = line.replace(/[*_`#>~[\]()]/g, '');
  return stripped.length > max ? `${stripped.slice(0, max - 1)}…` : stripped;
}
