import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueTickets, headerExtras, ticketLabel } from './tracker.js';
import { ticketOf } from './fixtures.js';

test('dueTickets: only tickets the project owns and that were not investigated', () => {
  const tickets = [ticketOf('GLACIER-1'), ticketOf('GLACIER-2'), ticketOf('ALIGRO-9'), ticketOf('')];
  const owns = (t: { id: string }): boolean => !t.id.startsWith('ALIGRO');
  const investigated = new Map([['GLACIER-1', '2026-07-01T10:00:00.000Z']]);
  const taggedAt = new Map<string, string>(); // nothing known about the tags: a known ticket stays quiet
  assert.deepEqual(dueTickets(tickets, { investigated, taggedAt, owns }).map((t) => t.id), ['GLACIER-2']);
  assert.deepEqual(dueTickets(tickets, { investigated: new Map(), taggedAt, owns: () => false }), []);
});

test('dueTickets: a tag set after the last investigation started asks for a new one, an older tag does not', () => {
  const tickets = [ticketOf('GLACIER-1'), ticketOf('GLACIER-2'), ticketOf('ALIGRO-9')];
  const investigated = new Map(tickets.map((t) => [t.id, '2026-07-01T10:00:00.000Z']));
  const taggedAt = new Map([
    ['GLACIER-1', '2026-07-01T10:00:00.001Z'],
    ['GLACIER-2', '2026-07-01T09:59:00.000Z'],
    ['ALIGRO-9', '2026-07-02T10:00:00.000Z'],
  ]);
  const owns = (t: { id: string }): boolean => !t.id.startsWith('ALIGRO');
  assert.deepEqual(dueTickets(tickets, { investigated, taggedAt, owns }).map((t) => t.id), ['GLACIER-1']);
});

test('ticketLabel: the readable name where the id says nothing', () => {
  assert.equal(ticketLabel(ticketOf('GLACIER-1')), 'GLACIER-1');
  assert.equal(ticketLabel(ticketOf('1200000000000001', { label: 'Asana task' })), 'Asana task');
});

test('headerExtras: priority (red-dotted only when urgent) + coarse age', () => {
  const now = Date.parse('2026-07-07T12:00:00Z');
  const base = ticketOf('GLACIER-1');
  assert.equal(headerExtras(base, now), ''); // nothing to show → header stays as-is
  assert.equal(
    headerExtras(
      { ...base, createdAt: '2026-07-05T12:00:00Z', fields: [{ name: 'Priority', value: 'Critical' }] },
      now,
    ),
    '🔴 Critical · 2d old',
  );
  assert.equal(
    headerExtras({ ...base, fields: [{ name: 'priority', value: 'Normal' }] }, now),
    'Normal', // any casing; calm priorities get no dot
  );
});
