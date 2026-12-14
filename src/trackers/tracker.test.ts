import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueTickets, headerExtras, ticketLabel } from './tracker.js';
import { ticketOf } from './fixtures.js';

test('dueTickets: only tickets the project owns and that were not seen', () => {
  const tickets = [ticketOf('GLACIER-1'), ticketOf('GLACIER-2'), ticketOf('ALIGRO-9'), ticketOf('')];
  const owns = (t: { id: string }): boolean => !t.id.startsWith('ALIGRO');
  assert.deepEqual(
    dueTickets(tickets, { seen: new Set(['GLACIER-1']), owns }).map((t) => t.id),
    ['GLACIER-2'],
  );
  assert.deepEqual(dueTickets(tickets, { seen: new Set(), owns: () => false }), []);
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
