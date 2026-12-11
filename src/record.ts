// The record (OpenSpec `session-authority`, design D10): one line for every ask the node decided — acted on or
// refused — wherever it came from (a chat, the command line, one of the node's sessions, another node). With
// `RULES=1` only: nothing constructs a RecordLog without the flag, and the directory appears with the first line.
//
// No text, by construction: the line builder copies the fields named below from the kernel's `Ask` and the
// verdict, and nothing else — a message's text, a tool call's input and its result are no part of an ask, and a
// caller that hands over a wider object still gets only these fields out. So the record says who asked what of
// which thing and why it was let through, and never what was said.
//
// One file per month in the installation directory (`record/<YYYY-MM>.jsonl`, the month of the line's `at` in UTC,
// as the usage log's files): appended, never rewritten, kept until the node's operator deletes a month's file.
// Nothing reads old months. Best-effort like the usage log: a full disk must not sink the ask it records.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { formatRule, formatThing, type Ask, type Verb, type Verdict } from './rules.js';
import { recordDir } from './paths.js';
import { log } from './log.js';

/** Where the ask was made: in a chat, on the command line, by one of the node's sessions, or over the link from another node. */
export type Via = 'chat' | 'cli' | 'session' | 'link';

export interface RecordLine {
  at: string; // ISO, when the node decided
  ask: string; // the ask's id
  via: Via;
  from: string; // the node it came from
  org?: string; // the organisation it was made in
  person?: string; // in whose name: a session's owner, or the person asking; none for nobody (a routine's session)
  session?: string; // the session that asked
  speaker?: string; // who spoke in the session, or asked in the chat
  approver?: string; // who approved a risky call
  act: Verb;
  on: string; // the thing, in the text form (`tool:sources`, `session:thread:…`)
  answer: 'done' | 'refused';
  by?: string; // done: `owner`, `operator`, the rule that allowed it as `<who> <verb> <what>`, or `node:<name>` when another node decided
  why?: string; // the reason the caller gives, as a sentence of its own (never a message's text)
}

/**
 * How an ask ended, as the record keeps it: the kernel's verdict; or, for an ask ANOTHER node decided (a call of its
 * tool, a change of its configuration), done on that node's word. This node checked only its own half, so its line
 * names no rule of its own: `node:<name>` says whose answer it was, and that node's record names the rule.
 */
export type Outcome = Verdict | { ok: true; by: `node:${string}` };

/** Pure: the line for an ask and its outcome. `why` is the caller's sentence (`does not fit`, `no answer`). */
export function recordLine(a: Ask, v: Outcome, o: { via: Via; at: number; why?: string }): RecordLine {
  const by = !v.ok ? undefined : typeof v.by === 'string' ? v.by : formatRule({ who: v.by.who, may: v.by.may, on: v.by.on }, o.at, 'UTC');
  return {
    at: new Date(o.at).toISOString(),
    ask: a.id,
    via: o.via,
    from: a.from,
    ...(a.org ? { org: a.org } : {}),
    ...(a.person ? { person: a.person } : {}),
    ...(a.session ? { session: a.session.id } : {}),
    ...(a.speaker ? { speaker: a.speaker } : {}),
    ...(a.approver ? { approver: a.approver } : {}),
    act: a.act,
    on: formatThing(a.on),
    answer: v.ok ? 'done' : 'refused',
    ...(by ? { by } : {}),
    ...(o.why ? { why: o.why } : {}),
  };
}

/** The monthly appender: `record/<YYYY-MM>.jsonl` by the line's `at`. `dir` is injectable for tests (as UsageLog). */
export class RecordLog {
  constructor(private readonly dir: string = recordDir()) {}

  write(line: RecordLine): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(join(this.dir, `${line.at.slice(0, 7)}.jsonl`), JSON.stringify(line) + '\n');
    } catch (e) {
      log.error(`record: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
