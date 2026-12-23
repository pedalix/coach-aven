// Company brain: the lint — what code can find wrong in a project's records (design D6). Pure, from the index
// alone: what a tracker said about a record's ticket is already in the index (`ticketResolved`, put there from
// the host's nightly look at the trackers, tickets.ts). What code cannot find (two records that contradict each
// other, a surname) is the nightly tidy's (tidy.ts); the lint narrows where it looks. One input from outside the
// mirror: the repositories whose `CLAUDE.md` changed since the last tidy (design D9), passed in as data.

import { INDEX_FILE, INDEX_MAX_BYTES, INDEX_MAX_LINES, ticketKey, type BrainIndex, type IndexedRecord } from './index.js';

export const OPEN_STALE_DAYS = 30;
export const TIDY_FINDINGS = 15;

export type FindingCode =
  | 'no-kind'
  | 'no-status'
  | 'open-stale'
  | 'same-ticket'
  | 'not-linked' // a file MEMORY.md does not link
  | 'no-file' // a MEMORY.md link without a file
  | 'personal-data'
  | 'ticket-resolved'
  | 'index-over-limit' // MEMORY.md is longer than a session loads at its start
  | 'instructions-changed'; // a repository's CLAUDE.md differs from the one the last tidy saw

export interface Finding {
  code: FindingCode;
  records: string[]; // file names; for `no-file`, the missing one
  text: string; // one line for a person and for the tidy
  since: string; // ISO — the oldest record involved was first seen then; orders the tidy's share
}

const DAY = 24 * 60 * 60 * 1000;
const kb = (bytes: number): string => `${(bytes / 1000).toFixed(1)} KB`;

export function lint(index: BrainIndex, o: { now: Date; instructionsChanged?: readonly string[] }): Finding[] {
  const out: Finding[] = [];
  const one = (code: FindingCode, r: IndexedRecord, text: string): void => {
    out.push({ code, records: [r.name], text: `${r.name}: ${text}`, since: r.firstSeen });
  };
  const byTicket = new Map<string, IndexedRecord[]>();
  for (const r of index.records) {
    if (!r.kind) one('no-kind', r, 'no `kind` (investigation, domain, method or decision)');
    if (r.kind === 'investigation' && !r.status) one('no-status', r, 'an investigation without a `status`');
    if (r.kind === 'investigation' && r.status === 'open') {
      // The tracker's word is the stronger finding and the one a tidy can act on: a record whose ticket is
      // resolved is listed once, as that, not also as stale.
      if (r.ticket && r.ticketResolved) {
        one('ticket-resolved', r, `\`open\`, but the tracker resolved ${r.ticket} on ${r.ticketResolved.slice(0, 10)}`);
      } else {
        const days = Math.floor((o.now.getTime() - Date.parse(r.firstSeen)) / DAY);
        if (days > OPEN_STALE_DAYS) one('open-stale', r, `\`open\` for ${days} days`);
      }
    }
    if (r.personal) {
      const what = [r.personal.email ? `e-mail address ×${r.personal.email}` : '', r.personal.phone ? `phone number ×${r.personal.phone}` : ''];
      one('personal-data', r, `personal data pattern: ${what.filter(Boolean).join(', ')}`);
    }
    if (r.ticket) byTicket.set(ticketKey(r.ticket), [...(byTicket.get(ticketKey(r.ticket)) ?? []), r]);
  }
  for (const [ticket, rs] of byTicket) {
    if (rs.length < 2) continue;
    const names = rs.map((r) => r.name);
    out.push({
      code: 'same-ticket',
      records: names,
      text: `${names.join(', ')}: ${rs.length} records for ${ticket}`,
      since: rs.map((r) => r.firstSeen).sort()[0],
    });
  }
  const have = new Set(index.records.map((r) => r.name));
  const linked = new Set(index.linked);
  for (const r of index.records) if (!linked.has(r.name)) one('not-linked', r, 'not linked from MEMORY.md');
  for (const name of index.linked)
    if (!have.has(name)) out.push({ code: 'no-file', records: [name], text: `${name}: linked from MEMORY.md, no such file`, since: index.builtAt });
  const f = index.indexFile;
  if (f && (f.bytes > INDEX_MAX_BYTES || f.lines > INDEX_MAX_LINES))
    out.push({
      code: 'index-over-limit',
      records: [INDEX_FILE],
      text: `${INDEX_FILE}: ${kb(f.bytes)} in ${f.lines} lines — a session loads only the first ${kb(INDEX_MAX_BYTES)} or ${INDEX_MAX_LINES} lines, so the lines after that are not read at its start`,
      since: index.builtAt,
    });
  const changed = [...(o.instructionsChanged ?? [])].sort();
  if (changed.length)
    out.push({
      code: 'instructions-changed',
      records: [],
      text: `${changed.join(', ')}: changed since the last tidy — records that contradict it are stale`,
      since: index.builtAt,
    });
  return out;
}

// One night's share: at most TIDY_FINDINGS, oldest first (ties by text, so the order is stable), so an existing
// project's backlog drains over nights instead of in one expensive run.
export function tidyShare(findings: readonly Finding[], cap = TIDY_FINDINGS): Finding[] {
  return [...findings].sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : a.text < b.text ? -1 : a.text > b.text ? 1 : 0)).slice(0, cap);
}
