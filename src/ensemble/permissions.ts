import { complete, emit, limit, seatOf, type Change } from './model.js';

// Advance approval is tied to one immutable script on the operator's input, run and
// version. A queued check binds and consumes the permission at most once. Execution
// still passes the normal 60-second admission gate after sandbox warm-up.
export function withdraw(c: Change) {
  const r = c.run;
  for (const name of r.permits ?? []) emit(c, 'system', 'withdraw', 'Unused permission withdrawn · ' + name);
  r.permits = [];
  for (const t of r.tickets)
    if (t.advance && t.state === 'approved') {
      t.state = 'open';
      delete t.advance;
      delete t.until;
      emit(c, 'system', 'withdraw', 'Unused approval withdrawn · ' + t.check, t.asker, t.id);
    }
}

export function assignPermission(c: Change) {
  const r = c.run;
  if (!r.permits?.length) return;
  if (r.status !== 'active' || limit(r, c.now) || complete(r) || r.tickets.some((t) => t.state === 'uncertain')) {
    withdraw(c);
    return;
  }
  if (r.tickets.some((t) => t.check && t.state !== 'open')) return;
  const t = r.tickets.find(
    (t) => t.asker !== 'human' && t.state === 'open' && t.check && r.permits!.includes(t.check) && !seatOf(r, t.asker).stop,
  );
  if (!t) return;
  r.permits = r.permits.filter((n) => n !== t.check);
  t.state = 'approved';
  t.advance = true;
  t.until = Math.min(r.until, c.now + 60000);
  emit(c, 'system', 'allocate', 'Using the operator’s one-time permission · ' + t.check, t.asker, t.id);
}
