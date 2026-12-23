import type { AttachmentRef } from '../attachments.js';
import { fmtAge } from '../format.js';
import type { ProjectConfig } from '../projects.js';

// The tracker driver interface (OpenSpec ticket-investigations): a tag on a ticket is the trigger, and everything the
// poller, the prompt and the chat cards need from a tracker comes through here. One file per tracker beside this one;
// the poller (pollers.ts) never names one. Read-only by design: a driver has no method that writes.

export interface Ticket {
  id: string; // the tracker's own id, unique in it: "GLACIER-42" (YouTrack), a task gid (Asana)
  label?: string; // what people read instead of an id that says nothing (an Asana gid); absent = the id
  url: string;
  summary: string;
  description: string; // markdown body ("" if none)
  projects: string[]; // the tracker's projects or boards the ticket is in
  tags: string[];
  createdAt: string; // ISO 8601 ("" if unknown)
  reporter: string; // login or full name ("" if unknown)
  fields: TicketField[]; // fields that carry a value (Priority, State, Section, …)
  links: TicketLink[]; // linked issues, one entry per target ("duplicates GLACIER-30 …")
  resolvedAt?: string; // ISO 8601 — when the tracker resolved (completed) the ticket; absent = still open
}

// A custom field flattened to display text ("Priority" → "Critical"). Unset fields dropped.
export interface TicketField {
  name: string;
  value: string;
}

// One linked issue, labelled direction-aware ("duplicates" vs "is duplicated by"). A resolved
// link is gold for an investigation — it often already names the cause or the fix.
export interface TicketLink {
  type: string;
  id: string;
  summary: string;
  resolved: boolean;
}

export interface TicketComment {
  author: string;
  createdAt: string;
  text: string;
}

// Who set the trigger tag, and the language their flag asks the write-up in (absent = the ticket's own).
export interface Flagger {
  name: string;
  replyLanguage?: string;
}

export type TrackerName = 'youtrack' | 'asana';

export interface Tracker {
  name: TrackerName;
  title: string; // the product's name in the prompt and the cards
  // Who reads the write-up. `support`: plain words to relay to a customer. `developers`: files, evidence, the fix.
  audience: 'support' | 'developers';
  ping: string[]; // chat user ids mentioned with each finding
  serves(project: ProjectConfig): boolean; // does the project take tickets of this tracker at all
  owns(project: ProjectConfig, ticket: Ticket): boolean;
  flagged(): Promise<Ticket[]>; // every OPEN ticket that carries the trigger tag
  // When the trigger tag was last set on these tickets, by ticket id (ISO 8601), as far as that was after `since`.
  taggedSince(tickets: Ticket[], since: Date): Promise<Map<string, string>>;
  // The reads of one ticket degrade quietly ([] / null / undefined): an investigation goes on with what it has.
  ticket(id: string): Promise<Ticket | null>;
  comments(id: string): Promise<TicketComment[]>; // oldest first
  attachments(id: string): Promise<{ refs: AttachmentRef[]; bearer: string }>;
  flaggedBy(id: string): Promise<Flagger | undefined>;
  url(id: string): string;
}

export const ticketLabel = (t: Pick<Ticket, 'id' | 'label'>): string => t.label ?? t.id;

// Which flagged tickets are work for a project: it owns them, and they were never investigated or the tag was set again
// after the last investigation started. Both maps go by ticket id and hold ISO times. Pure — the caller records the
// fire (mirrors prsToReview / dueRoutines).
export function dueTickets(
  tickets: Ticket[],
  opts: { investigated: Map<string, string>; taggedAt: Map<string, string>; owns: (t: Ticket) => boolean },
): Ticket[] {
  return tickets.filter((t) => {
    if (!t.id || !opts.owns(t)) return false;
    const started = opts.investigated.get(t.id);
    return started === undefined || Date.parse(opts.taggedAt.get(t.id) ?? '') > Date.parse(started);
  });
}

// Compact extras for the ticket's channel header: "🔴 Critical · 2d old". Priority comes from the fields (any
// casing); the red dot only for clearly-urgent names so ordinary tickets stay visually calm. '' when there's nothing
// worth showing.
export function headerExtras(ticket: Ticket, nowMs: number): string {
  const bits: string[] = [];
  const prio = ticket.fields.find((f) => f.name.toLowerCase() === 'priority')?.value;
  if (prio) bits.push(`${/critical|show-?stopper|blocker|urgent/i.test(prio) ? '🔴 ' : ''}${prio}`);
  if (ticket.createdAt) {
    const age = nowMs - Date.parse(ticket.createdAt);
    if (Number.isFinite(age) && age >= 0) bits.push(`${fmtAge(age)} old`);
  }
  return bits.join(' · ');
}
