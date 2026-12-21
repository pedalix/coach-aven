// The hooks journal, `hooks.jsonl` (OpenSpec `hooks`, design D4, D5): every delivery a hook accepted, from its 202 to
// its end, so that a restart loses none and a delivery id is remembered for a day. One JSON line per event, in the
// style of queue.jsonl:
//
// - `accept` (project, hook, delivery, time, body): written and fsynced BEFORE the 202, and its failure is the 503 —
//   "accepted" means "on disk". The only line whose loss would lose a delivery, so the only one that throws.
// - `start` before each run, `done` with its outcome after it: best-effort. A lost `done` re-runs a delivery once; a
//   lost `start` weakens only the crash-loop guard.
// - `seen` (project, hook, delivery, time accepted): what compaction keeps of a finished delivery, for the dedupe
//   and the hourly rate, without its body.
//
// At boot an unfinished delivery started at most once runs again; one started twice or more without an end is
// dropped (the caller alerts and writes its `done`), so a payload that kills the process cannot loop it. The file is
// compacted at boot and after every hundred appends: a temporary file renamed over it.
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { HOOK_ID_MEMORY_MS, type HookLoad } from './hooks.js';
import { log } from './log.js';
import { hooksPath } from './paths.js';

export type HookOutcome = 'posted' | 'silent' | 'failed' | 'dropped';

/** A delivery a hook accepted: enough to run it again after a restart. */
export interface HookDelivery {
  slug: string;
  hook: string;
  delivery: string;
  /** When it was accepted, ms. */
  at: number;
  body: string;
}

/** A delivery as the journal knows it: its body until it ends, how often it was started, how it ended. */
export interface JournalEntry extends Omit<HookDelivery, 'body'> {
  body?: string;
  starts: number;
  /** How it ended; `ended` when compaction kept only that it did. None: waiting or running. */
  outcome?: HookOutcome | 'ended';
}

type Ref = { slug: string; hook: string; delivery: string };
type Line =
  | ({ op: 'accept'; at: string; body: string } & Ref)
  | ({ op: 'start'; at: string } & Ref)
  | ({ op: 'done'; at: string; outcome: HookOutcome } & Ref)
  | ({ op: 'seen'; at: string } & Ref);

const HOUR_MS = 3_600_000;
/** Appends between two compactions while the bot runs. */
export const COMPACT_EVERY = 100;

/** One delivery's identity: a delivery id is the sender's, unique per hook only (one CI run may call two hooks). */
export const deliveryKey = (r: Ref): string => `${r.slug}/${r.hook}/${r.delivery}`;
const sameHook = (e: Ref, slug: string, hook: string): boolean => e.slug === slug && e.hook === hook;
const isRef = (o: Partial<Ref>): o is Ref => typeof o.slug === 'string' && typeof o.hook === 'string' && typeof o.delivery === 'string';

/**
 * Pure: journal text → every delivery it holds, in the order accepted. Tolerant of a torn line (a crash mid-append),
 * blanks, unknown ops, and a `start`/`done` for a delivery it never saw accepted (compacted away): those are skipped.
 * A second `accept` or `seen` of one delivery changes nothing.
 */
export function foldHookJournal(text: string): Map<string, JournalEntry> {
  const state = new Map<string, JournalEntry>();
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let line: Line;
    try {
      line = JSON.parse(raw) as Line;
    } catch {
      continue;
    }
    if (!line || typeof line !== 'object' || !isRef(line)) continue;
    const key = deliveryKey(line);
    const at = Date.parse(line.at);
    const e = state.get(key);
    if (line.op === 'accept' || line.op === 'seen') {
      if (e || Number.isNaN(at)) continue;
      const base = { slug: line.slug, hook: line.hook, delivery: line.delivery, at };
      if (line.op === 'accept' && typeof line.body === 'string') state.set(key, { ...base, body: line.body, starts: 0 });
      else if (line.op === 'seen') state.set(key, { ...base, starts: 0, outcome: 'ended' });
    } else if (line.op === 'start' && e && !e.outcome) {
      e.starts += 1;
    } else if (line.op === 'done' && e && !e.outcome) {
      e.outcome = typeof line.outcome === 'string' ? line.outcome : 'ended';
      delete e.body;
    }
  }
  return state;
}

/** What a hook's next valid delivery meets (hooks.ts `admit`): whether its id is known, the hour's accepts, the queue. */
export function hookLoad(state: ReadonlyMap<string, JournalEntry>, ref: Ref, nowMs: number): HookLoad {
  const known = state.get(deliveryKey(ref));
  const duplicate = !!known && (!known.outcome || known.at > nowMs - HOOK_ID_MEMORY_MS);
  const acceptedAt: number[] = [];
  let waiting = 0;
  for (const e of state.values()) {
    if (!sameHook(e, ref.slug, ref.hook)) continue;
    if (e.at > nowMs - HOUR_MS) acceptedAt.push(e.at);
    if (!e.outcome) waiting += 1;
  }
  return { duplicate, acceptedAt, waiting };
}

/** At boot: the unfinished deliveries to run again (started at most once), and those to drop (started twice or more). */
export function recovery(state: ReadonlyMap<string, JournalEntry>): { rerun: HookDelivery[]; drop: JournalEntry[] } {
  const rerun: HookDelivery[] = [];
  const drop: JournalEntry[] = [];
  for (const e of state.values()) {
    if (e.outcome) continue;
    if (e.starts >= 2 || e.body === undefined) drop.push(e);
    else rerun.push({ slug: e.slug, hook: e.hook, delivery: e.delivery, at: e.at, body: e.body });
  }
  return { rerun, drop };
}

/**
 * Pure: the compacted journal. An unfinished delivery keeps its `accept` and its `start`s, whatever its age (it has
 * still to run or be dropped); a finished one accepted within the memory becomes one `seen` line; an older finished
 * one goes.
 */
export function compactedText(state: ReadonlyMap<string, JournalEntry>, nowMs: number): string {
  const lines: Line[] = [];
  for (const e of state.values()) {
    const ref = { slug: e.slug, hook: e.hook, delivery: e.delivery };
    const at = new Date(e.at).toISOString();
    if (!e.outcome) {
      lines.push({ op: 'accept', ...ref, at, body: e.body ?? '' });
      for (let i = 0; i < e.starts; i++) lines.push({ op: 'start', ...ref, at });
    } else if (e.at > nowMs - HOOK_ID_MEMORY_MS) {
      lines.push({ op: 'seen', ...ref, at });
    }
  }
  return lines.map((l) => JSON.stringify(l) + '\n').join('');
}

export class HookJournal {
  private state: Map<string, JournalEntry>;
  private appends = 0;

  // `path` is injectable so tests use a throwaway file (as QueueJournal's is).
  constructor(private readonly path: string = hooksPath()) {
    let text = '';
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      // no journal yet
    }
    this.state = foldHookJournal(text);
    // A crash mid-append leaves a line without its newline; the next append must not be glued to it.
    if (text && !text.endsWith('\n')) this.append(undefined);
  }

  /** What a hook's next valid delivery meets, for `admit`. */
  load(slug: string, hook: string, delivery: string, nowMs: number = Date.now()): HookLoad {
    return hookLoad(this.state, { slug, hook, delivery }, nowMs);
  }

  /** Record an accepted delivery, on disk (fsynced) before it returns. Throws when it cannot: the caller answers 503. */
  accept(d: HookDelivery): void {
    const key = deliveryKey(d);
    if (this.state.has(key)) return;
    this.write(JSON.stringify({ op: 'accept', slug: d.slug, hook: d.hook, delivery: d.delivery, at: new Date(d.at).toISOString(), body: d.body } satisfies Line) + '\n', true);
    this.state.set(key, { slug: d.slug, hook: d.hook, delivery: d.delivery, at: d.at, body: d.body, starts: 0 });
    this.appends += 1;
  }

  /** A run of the delivery begins. Best-effort. */
  start(ref: Ref, nowMs: number = Date.now()): void {
    const e = this.state.get(deliveryKey(ref));
    if (!e || e.outcome) return;
    e.starts += 1;
    this.append({ op: 'start', slug: ref.slug, hook: ref.hook, delivery: ref.delivery, at: new Date(nowMs).toISOString() });
  }

  /** The delivery ended, however. Best-effort; compacts the file every COMPACT_EVERY appends. */
  done(ref: Ref, outcome: HookOutcome, nowMs: number = Date.now()): void {
    const e = this.state.get(deliveryKey(ref));
    if (!e || e.outcome) return;
    e.outcome = outcome;
    delete e.body;
    this.append({ op: 'done', slug: ref.slug, hook: ref.hook, delivery: ref.delivery, at: new Date(nowMs).toISOString(), outcome });
    if (this.appends >= COMPACT_EVERY) this.compact(nowMs);
  }

  /** At boot: what to run again and what to drop (see `recovery`). Writes nothing: the caller starts or ends each. */
  recover(): { rerun: HookDelivery[]; drop: JournalEntry[] } {
    return recovery(this.state);
  }

  /** Rewrite the file to what is still needed (see `compactedText`) and forget the rest. A failure is logged and changes nothing. */
  compact(nowMs: number = Date.now()): void {
    const text = compactedText(this.state, nowMs);
    const tmp = `${this.path}.tmp`;
    try {
      const fd = openSync(tmp, 'w', 0o600);
      try {
        writeSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.path);
    } catch (e) {
      log.error(`hooks journal compaction: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    this.state = foldHookJournal(text);
    this.appends = 0;
  }

  private append(line: Line | undefined): void {
    try {
      this.write(line ? JSON.stringify(line) + '\n' : '\n', false);
      this.appends += 1;
    } catch (e) {
      log.error(`hooks journal append: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Bodies can hold what a CI run said: a file the journal creates is the bot user's only (0600).
  private write(text: string, sync: boolean): void {
    const fd = openSync(this.path, 'a', 0o600);
    try {
      writeSync(fd, text);
      if (sync) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}
