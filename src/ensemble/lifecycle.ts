import type { TurnResult } from '../claudeSession.js';
import type { RateLimitInfo } from '../ratelimit.js';
import { blocked, clean, deliver, eligible, emit, LEASE_MS, limit, release, seatOf, type Change, type Member, type Run } from './model.js';
import { requireThat } from './profile.js';

export function available(r: Run) {
  return r.limits.parallel - r.members.filter((m) => m.flight).length;
}
export function ready(r: Run, now: number) {
  // Fair across a long series of short turns. The least served eligible member gets the next slot.
  return r.members
    .filter((m) => eligible(r, m, now))
    .sort((a, b) => a.turns - b.turns)
    .slice(0, Math.max(0, available(r)));
}

export function reserve(c: Change, who: string, id: string) {
  const r = c.run;
  const m = seatOf(r, who);
  requireThat(eligible(r, m, c.now) && available(r) > 0, 'No longer eligible.');
  m.flight = { id, since: c.now, delivered: [], steps: 0 };
  m.state = 'ready';
  delete m.wake;
  m.turns++;
  r.turns++;
  emit(c, m.name, 'turn', m.agent + ' · turn ' + m.turns);
}

// Last gate after capacity, sandbox and provider startup. Messages that arrived during prep travel too.
export function dispatch(c: Change, m: Member) {
  const r = c.run;
  const f = m.flight;
  requireThat(f && !f.sent, 'Turn already dispatched.');
  if (r.status !== 'active' || blocked(r, m) || c.now >= r.until || r.tokens >= r.limits.tokens) {
    delete m.flight;
    m.turns--;
    r.turns--;
    emit(c, 'system', 'withdraw', 'Admission withdrawn before dispatch.', m.name);
    return false;
  }
  f.sent = true;
  f.delivered = m.inbox.splice(0, 12);
  if (f.delivered.length) emit(c, 'system', 'dispatch', f.delivered.map((n) => '#' + n).join(', '), m.name);
  return true;
}

export function lost(c: Change, m: Member) {
  const sent = m.flight?.sent;
  if (sent && m.flight?.delivered.length && !m.flight.settled) m.unverified = m.flight.delivered;
  m.activeMs = (m.activeMs || 0) + Math.max(0, c.now - (m.flight?.since ?? c.now));
  m.state = sent ? 'uncertain' : 'failed';
  delete m.flight;
  emit(c, 'system', m.state, sent ? 'Turn outcome unknown. Inspect before resuming.' : 'Session did not reach dispatch.', m.name);
}

export function finish(c: Change, m: Member, response: TurnResult, quota?: RateLimitInfo) {
  const f = m.flight;
  requireThat(f?.sent, 'No live turn.');
  const u = response.usage;
  const amount = (n?: number) => (Number.isFinite(n) && n! > 0 ? n! : 0);
  const tokens = amount(u?.inputTokens) + amount(u?.outputTokens) + amount(u?.cacheCreationTokens) + amount(u?.cacheReadTokens);
  const cost = amount(u?.costUsd);
  const priced = Number.isFinite(u?.costUsd);
  if (priced) c.run.priced = (c.run.priced || 0) + 1;
  m.tokens += tokens;
  c.run.tokens += tokens;
  c.run.cost += cost;
  m.activeMs = (m.activeMs || 0) + Math.max(0, c.now - f.since);
  delete m.flight;
  emit(
    c,
    m.name,
    'usage',
    response.status +
      ' · ' +
      (u ? tokens + ' tokens · ' + (priced ? '$' + cost.toFixed(4) : 'price unavailable') : 'usage unavailable') +
      ' · ' +
      f.steps +
      ' steps · ' +
      Math.ceil((c.now - f.since) / 1000) +
      's',
  );
  if (response.status === 'ok' && !response.isError) {
    if (f.delivered.length) emit(c, m.name, 'received', f.delivered.map((n) => '#' + n).join(', '));
    if (response.resultText.trim()) emit(c, m.name, 'reply', clean(response.resultText.trim().slice(0, 3000)));
  }
  if (f.settled) {
    // A successful host tool call is already committed even if the model's final prose is lost.
    m.idle = 0;
    if (m.inbox.length && m.state === 'waiting') m.state = 'ready';
    return;
  }
  if (response.status !== 'ok' || response.isError) {
    if (!response.started && !f.steps) m.inbox.unshift(...f.delivered);
    else if (f.delivered.length) m.unverified = f.delivered;
    if (quota?.status === 'rejected' && !response.started && !f.steps) {
      m.state = 'quota';
      if (quota.resetsAt && quota.resetsAt > c.now) m.wake = quota.resetsAt + 5000;
      emit(c, 'system', 'quota', m.wake ? 'Scheduled after quota reset.' : 'Unknown reset. Operator intervention needed.', m.name);
    } else {
      m.state = response.started || f.steps ? 'uncertain' : 'failed';
      emit(c, 'system', m.state, 'Provider ' + response.status + '. Inspect before resuming.', m.name);
    }
    return;
  }
  m.idle = m.inbox.length ? 0 : m.idle + 1;
  if (m.idle >= 2) {
    m.state = 'failed';
    emit(c, 'system', 'failed', 'Two turns without an explicit disposition. Operator intervention needed.', m.name);
  } else {
    m.state = 'ready';
    emit(c, 'system', 'continue', m.inbox.length ? 'New mail.' : 'Requesting an explicit outcome.', m.name);
  }
}

// A clock is enough to revoke an idle board claim. It is never proof a script or a missing
// process has finished. The separate check interlock has no clock-based release.
export function expired(r: Run, now: number) {
  return r.claims.filter((q) => {
    const m = seatOf(r, q.owner);
    return now - q.since >= LEASE_MS && !m.flight && m.state !== 'uncertain';
  });
}
export function expire(c: Change) {
  for (const q of expired(c.run, c.now)) {
    emit(c, 'system', 'expired', q.name, q.owner);
    release(c, q);
  }
}

export function admitCheck(c: Change, id: number) {
  const r = c.run;
  const t = r.tickets.find((x) => x.id === id);
  requireThat(t?.check && t.state === 'approved' && r.checks.includes(t.check), 'No such authorisation.');
  if (r.status !== 'active' || limit(r, c.now) || !t.until || c.now >= t.until || (t.asker !== 'human' && seatOf(r, t.asker).stop)) {
    t.state = 'open';
    delete t.until;
    emit(c, 'system', 'expired', t.check, t.asker, t.id);
    return false;
  }
  t.state = 'running';
  emit(c, 'system', 'checking', t.check, t.asker, t.id);
  return true;
}

export function checked(c: Change, id: number, exit?: number) {
  const t = c.run.tickets.find((x) => x.id === id);
  requireThat(t?.check && t.state === 'running', 'Check is no longer running.');
  if (exit === undefined) {
    t.state = 'uncertain';
    emit(c, 'system', 'uncertain', t.check + ' · do not repeat until reconciled.', t.asker, id);
    return;
  }
  const n = emit(c, 'system', 'checked', t.check + ' · ' + (exit === 0 ? 'passed' : 'failed, exit ' + exit), t.asker, id);
  if (t.asker !== 'human') deliver(seatOf(c.run, t.asker), n);
  c.run.tickets.splice(c.run.tickets.indexOf(t), 1);
}
