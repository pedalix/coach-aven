import { blocked, complete, LEASE_MS, limit, seatOf, terminal, type Run } from './model.js';
import { closing } from './decision.js';

// A deterministic observer, outside the sandbox. Never infer success or authorisation from free text.
// The operator sees the same findings even while both model providers are down.
export function observe(r: Run, now: number) {
  const attention: string[] = [];
  if (!terminal(r)) {
    for (const q of r.claims)
      if (now - q.since >= LEASE_MS) attention.push(q.name + ' is held by ' + q.owner + ' past the lease. Verify the operation before release.');
    for (const t of r.tickets)
      if (t.state === 'uncertain') attention.push('Verify the outcome of ' + t.check + ' before authorising another check.');
    for (const m of r.members) {
      if (m.stop) attention.push(m.name + ' is stopped separately.');
      if (m.state === 'uncertain') attention.push(m.name + ' needs reconciliation before another attempt.');
      if (m.state === 'failed') attention.push(m.name + ' needs an operator decision.');
      if (m.state === 'quota' && !m.wake) attention.push(m.name + ' has no known quota reset.');
      if (m.flight && now - m.flight.since >= 3600000) attention.push(m.name + ' has had an open turn for over an hour.');
    }
    const waiting =
      r.status === 'active' &&
      !complete(r) &&
      !limit(r, now) &&
      !r.tickets.length &&
      !r.members.some((m) => m.flight || m.wake || (m.state === 'ready' && !blocked(r, m)));
    if (waiting && !attention.length) attention.push('All unfinished commitments are waiting. Contact a member or close with a partial report.');
  }
  return {
    attention,
    closing: !terminal(r) && !complete(r) && !limit(r, now) && closing(r, now),
    elapsed: Math.max(0, (r.readyAt ?? r.ended ?? r.expiredAt ?? now) - r.created),
    busy: r.members.filter((m) => m.flight).length,
    open: r.members.filter((m) => !m.result).map((m) => m.name),
    waiting: r.claims.map((q) => ({ resource: q.name, holder: seatOf(r, q.owner).name, age: Math.max(0, now - q.since) })),
  };
}
