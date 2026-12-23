import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex } from './index.js';
import { RECHECK_MS, applyOutcomes, resolvedTickets, ticketsToCheck, withOutcome, type TicketOutcomes } from './tickets.js';

const NOW = new Date('2026-06-15T03:00:00.000Z');
const rec = (front: string): string => `---\n${front}\n---\nBody.\n`;
const INDEX = buildIndex(
  {
    'MEMORY.md': '',
    'a-answered.md': rec('kind: investigation\nstatus: answered\nticket: GLACIER-30'),
    'b-open.md': rec('kind: investigation\nstatus: open\nticket: glacier-12'),
    'c-open-again.md': rec('kind: investigation\nstatus: open\nticket: GLACIER-12'),
    'd-fixed.md': rec('kind: investigation\nstatus: fixed\nticket: GLACIER-41'),
    'e-domain.md': rec('kind: domain\nticket: GLACIER-99'),
    'f-no-ticket.md': rec('kind: investigation\nstatus: open'),
  },
  NOW,
);

test('ticketsToCheck — tickets of investigations, once each, open records first, never asked before asked long ago', () => {
  assert.deepEqual(ticketsToCheck(INDEX, {}, NOW), ['glacier-12', 'GLACIER-30', 'GLACIER-41']);
  const asked = (hoursAgo: number): { checkedAt: string } => ({ checkedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString() });
  const known: TicketOutcomes = { 'GLACIER-30': asked(48), 'GLACIER-41': asked(30), 'GLACIER-12': asked(24) };
  assert.deepEqual(ticketsToCheck(INDEX, known, NOW), ['glacier-12', 'GLACIER-30', 'GLACIER-41']);
  assert.deepEqual(ticketsToCheck(INDEX, known, NOW, 2), ['glacier-12', 'GLACIER-30'], 'the night\'s cap');
});

test('ticketsToCheck — not twice in one night, and a resolved ticket never again', () => {
  const justNow = { checkedAt: new Date(NOW.getTime() - RECHECK_MS + 60_000).toISOString() };
  assert.deepEqual(ticketsToCheck(INDEX, { 'GLACIER-12': justNow, 'GLACIER-30': { ...justNow, resolvedAt: '2026-06-01T00:00:00.000Z' } }, NOW), ['GLACIER-41']);
  const old = { checkedAt: '2026-01-01T00:00:00.000Z', resolvedAt: '2026-01-01T00:00:00.000Z' };
  assert.deepEqual(ticketsToCheck(INDEX, { 'GLACIER-12': old, 'GLACIER-30': old, 'GLACIER-41': old }, NOW), []);
});

test('withOutcome — what a tracker said, by one spelling of the ticket; an unknown ticket is only "asked"', () => {
  let known = withOutcome({}, ' glacier-12 ', { resolvedAt: '2026-06-02T10:00:00.000Z' }, NOW);
  known = withOutcome(known, 'GLACIER-30', {}, NOW);
  known = withOutcome(known, 'GLACIER-41', null, NOW);
  assert.deepEqual(known, {
    'GLACIER-12': { checkedAt: NOW.toISOString(), resolvedAt: '2026-06-02T10:00:00.000Z' },
    'GLACIER-30': { checkedAt: NOW.toISOString() },
    'GLACIER-41': { checkedAt: NOW.toISOString() },
  });
  assert.deepEqual([...resolvedTickets(known)], [['GLACIER-12', '2026-06-02T10:00:00.000Z']]);
});

test('applyOutcomes — every record of a resolved ticket carries the date; one no longer resolved loses it', () => {
  const known = withOutcome({}, 'GLACIER-12', { resolvedAt: '2026-06-02T10:00:00.000Z' }, NOW);
  const withDates = applyOutcomes(INDEX, known);
  assert.deepEqual(
    withDates.records.filter((r) => r.ticketResolved).map((r) => [r.name, r.ticketResolved]),
    [
      ['b-open.md', '2026-06-02T10:00:00.000Z'],
      ['c-open-again.md', '2026-06-02T10:00:00.000Z'],
    ],
  );
  assert.deepEqual(applyOutcomes(withDates, {}), INDEX);
});
