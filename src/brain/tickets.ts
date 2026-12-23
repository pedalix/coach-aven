// Company brain: what the trackers say about the tickets records belong to (design D10). A record of kind
// `investigation` names its ticket; whether that ticket was resolved is the one fact about a record that comes
// from outside the agent and from people's own work — nobody has to open the memory or press anything for it.
// The host asks once a night, a bounded number of tickets per project, and keeps the answers in
// `brain/<slug>/tickets.json`; the index carries the date (`ticketResolved`) and the lint turns an `open` record
// with a resolved ticket into a finding. Pure: which tickets to ask about, and what to keep of the answers.

import { ticketKey, type BrainIndex } from './index.js';

export interface TicketOutcome {
  checkedAt: string; // ISO — when a tracker was last asked
  resolvedAt?: string; // ISO — when the tracker resolved it; absent = open, or no tracker here knows it
}
export type TicketOutcomes = Record<string, TicketOutcome>; // by ticketKey

export const TICKET_CHECKS = 40; // tickets asked about per project per night
// Not twice in one night: the nightly check ticks every minute of its hour while a project is busy.
export const RECHECK_MS = 12 * 60 * 60 * 1000;

/** What a tracker said about one ticket; null = no tracker of this project knows it. */
export type TicketState = { resolvedAt?: string } | null;

/**
 * The tickets to ask about now, as the records spell them: those of investigation records that are not known to
 * be resolved and were not asked about in the last half day. `open` records first — their answer changes the
 * lint —, then never asked before asked longest ago; at most `cap`. A resolved ticket is never asked about again:
 * a reopened one is a new question for a person, not for this list.
 */
export function ticketsToCheck(index: BrainIndex, known: TicketOutcomes, now: Date, cap = TICKET_CHECKS): string[] {
  const tickets = new Map<string, { spelled: string; open: boolean }>();
  for (const r of index.records) {
    if (r.kind !== 'investigation' || !r.ticket?.trim()) continue;
    const key = ticketKey(r.ticket);
    const t = tickets.get(key) ?? { spelled: r.ticket.trim(), open: false };
    t.open ||= r.status === 'open';
    tickets.set(key, t);
  }
  const asked = (key: string): number => (known[key] ? Date.parse(known[key].checkedAt) : 0);
  return [...tickets]
    .filter(([key]) => !known[key]?.resolvedAt && now.getTime() - asked(key) >= RECHECK_MS)
    .sort(([a, x], [b, y]) => Number(y.open) - Number(x.open) || asked(a) - asked(b) || (a < b ? -1 : 1))
    .slice(0, cap)
    .map(([, t]) => t.spelled);
}

/** The outcomes with one more answer in. */
export function withOutcome(known: TicketOutcomes, ticket: string, state: TicketState, now: Date): TicketOutcomes {
  return { ...known, [ticketKey(ticket)]: { checkedAt: now.toISOString(), ...(state?.resolvedAt ? { resolvedAt: state.resolvedAt } : {}) } };
}

/** Ticket → when it was resolved, for the index builder. */
export const resolvedTickets = (known: TicketOutcomes): Map<string, string> =>
  new Map(Object.entries(known).flatMap(([key, o]) => (o.resolvedAt ? [[key, o.resolvedAt] as [string, string]] : [])));

/** The index with each record's `ticketResolved` as the outcomes have it now (the night has no mirror to rebuild from). */
export function applyOutcomes(index: BrainIndex, known: TicketOutcomes): BrainIndex {
  const resolved = resolvedTickets(known);
  return {
    ...index,
    records: index.records.map((r) => {
      const { ticketResolved: _was, ...rest } = r;
      const at = r.ticket ? resolved.get(ticketKey(r.ticket)) : undefined;
      return at ? { ...rest, ticketResolved: at } : rest;
    }),
  };
}
