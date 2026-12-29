import {
  clean,
  complete,
  deliver,
  emit,
  limit,
  terminal,
  unsettled,
  workLimit,
  type Change,
  type Draft,
  type Input,
  type Run,
} from './model.js';
import { digest, requireThat } from './profile.js';

// Journal numbers are immutable. Subsequent activity, accounting and memory maintenance
// must not invalidate an assessment. Any new evidence or check receipt must.
export function basis(r: Run) {
  return digest(JSON.stringify([r.version, r.members.map((m) => [m.name, m.result?.n]), r.proofs?.map((e) => e.n)]));
}

export function evidenceReady(r: Run) {
  return (
    !r.claims.length &&
    !r.tickets.length &&
    r.members.every((m) => m.state === 'done' && m.result && !m.stop && !m.inbox.length && (!m.flight || m.flight.review))
  );
}

export function decision(r: Run): Draft | undefined {
  if (!evidenceReady(r)) return;
  if (r.draft?.basis === basis(r)) return r.draft;
  if (r.members.length !== 1) return;
  const m = r.members[0];
  const result = m.result!;
  return {
    summary: result.text,
    author: m.name,
    source: 'single',
    verdict: 'unverified',
    dissent: 'Single submission. No independent review.',
    gaps: '',
    next: '',
    refs: [result.n],
    basis: basis(r),
    n: result.n,
  };
}

export function pendingReview(r: Run) {
  return r.autoReview && complete(r) && !decision(r) && r.attempt !== basis(r);
}
export function reviewer(r: Run, now: number) {
  if (r.status !== 'active' || !pendingReview(r) || limit(r, now)) return;
  return r.members.find((m) => m.independentOf) ?? r.members[0];
}

export function writeDraft(c: Change, a: Input, author?: string) {
  const r = c.run;
  const d = a.draft;
  requireThat(
    evidenceReady(r) && d && ['supported', 'concerns', 'unverified'].includes(d.verdict),
    'Provide a conclusion for the sealed evidence.',
  );
  const refs = r.members.map((m) => m.result!.n);
  requireThat(
    Array.isArray(d.refs) && refs.length === d.refs.length && refs.every((n) => d.refs.includes(n)),
    'Reference each current submission exactly once.',
  );
  const source = !author ? 'editor' : r.members.some((m) => m.name === author && m.independentOf) ? 'reviewer' : 'team';
  const fields = {
    summary: clean(d.summary, 2400),
    dissent: clean(d.dissent, 1000),
    gaps: clean(d.gaps, 1000),
    next: clean(d.next, 800),
    verdict: d.verdict,
    refs,
    source,
    author: author ?? 'editor',
    basis: basis(r),
  } as const;
  const n = emit(
    c,
    author ?? 'human',
    'conclusion',
    [source + ' · ' + d.verdict + ' · ' + refs.map((x) => '#' + x).join(', '), fields.summary, fields.dissent, fields.gaps, fields.next].join(
      '\n',
    ),
    'human',
  );
  r.draft = { ...fields, n };
}

export function updateDecision(c: Change) {
  const r = c.run;
  if (r.draft && !decision(r)) {
    emit(c, 'system', 'superseded', 'Previous conclusion archived. Evidence or assignment changed.', undefined, r.draft.n);
    delete r.draft;
  }
  if (!complete(r) || reviewer(r, c.now)) delete r.readyAt;
  else r.readyAt ??= c.now;
}

export function validMinutes(minutes: unknown): asserts minutes is number {
  requireThat(typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080, 'Choose 1–10080 minutes.');
}
export function closing(r: Run, now: number) {
  const left = r.until - now;
  return left > 0 && left <= Math.min(600000, r.limits.minutes * 6000);
}
export const warning = 'Time is nearly up. Hand over verified progress, gaps and the next step. Use more for a specific time request.';
export function dueWarning(r: Run, now: number) {
  return r.status === 'active' && !complete(r) && !workLimit(r) && r.warnedUntil !== r.until && closing(r, now);
}
export function warn(c: Change) {
  const r = c.run;
  if (!dueWarning(r, c.now)) return;
  r.warnedUntil = r.until;
  emit(c, 'system', 'closing', warning, 'all');
}

// Extra time is an explicit grant, never a fresh budget, a stop override or permission
// to replay a turn. In particular a revoked script approval must stay revoked.
export function extend(c: Change, minutes: unknown) {
  const r = c.run;
  validMinutes(minutes);
  requireThat(!workLimit(r) && !(complete(r) && decision(r)), 'Only unfinished work with remaining resources can be extended.');
  requireThat(c.now < r.until || !r.members.some((m) => m.flight), 'Wait for the interrupted turn to settle before extending.');
  r.until = Math.max(c.now, r.until) + minutes * 60_000;
  delete r.expiredAt;
  const n = emit(c, 'human', 'extend', '+' + minutes + ' min · ' + new Date(r.until).toISOString(), 'all');
  for (const t of r.tickets) {
    if (t.state === 'approved') {
      t.state = 'open';
      delete t.until;
      emit(c, 'system', 'withdraw', 'Permission withdrawn. Recheck before approving.', t.asker, t.id);
    }
    if (t.kind === 'time') deliver(r.members.find((m) => m.name === t.asker)!, n);
  }
  r.tickets = r.tickets.filter((t) => t.kind !== 'time');
}

export function requestChanges(c: Change, a: Input) {
  const r = c.run;
  requireThat(complete(r) && !workLimit(r) && r.status === 'active', 'Finish review and clear holds before returning work.');
  const feedback = clean(a.text, 2000);
  // Return the instruction once to a coordinating primary. Peers remain available
  // with their evidence. They can challenge or recruit as required.
  const primary = r.members.find((m) => !m.independentOf)!;
  deliver(primary, emit(c, 'human', 'return', feedback, primary.name), { reopen: true });
  if (a.minutes !== undefined) extend(c, a.minutes);
  requireThat(c.now < r.until, 'Choose extra time to return this expired run.');
}
export function controls(r: Run, now: number) {
  const live = !terminal(r);
  const sealed = complete(r);
  const draft = decision(r);
  const timedOut = now >= r.until;
  const flight = r.members.some((m) => m.flight);
  const hard = workLimit(r);
  const active = r.status === 'active';
  const blocked = timedOut || !!hard;
  const summarising = r.members.some((m) => m.flight?.review);
  const normal = live && !blocked && !sealed && !summarising;
  return {
    pause: normal && active,
    stop: live && r.status !== 'stopped' && (flight || (!sealed && !blocked)),
    resume: live && !active && (!blocked || sealed),
    work: normal && active,
    review: live && active && sealed && !draft && !blocked && !pendingReview(r),
    accept: live && sealed && r.status !== 'stopped' && !!draft,
    close: live && !unsettled(r),
    return: live && active && sealed && !hard,
    extend: live && !hard && (!sealed || !draft) && (!timedOut || !flight),
    timedOut,
    hard,
    summarising,
  };
}

// A handover always exists without another model call, even on abrupt provider failure.
// Do not infer consensus, time estimates or the outcome of commands from free text.
export function handover(r: Run, now: number) {
  const done = r.members.filter((m) => m.result);
  const evidence = r.members.flatMap((m) => m.result ?? m.checkpoint ?? []).sort((a, b) => b.n - a.n);
  const requests = r.tickets.filter((t) => t.kind === 'time');
  const unknown = r.members.filter((m) => m.state === 'uncertain').length + r.tickets.filter((t) => t.state === 'uncertain').length;
  const remaining = r.members
    .filter((m) => !m.result)
    .map((m) => ({
      name: m.name,
      task: m.waitingFor ?? m.checkpoint?.text ?? m.task,
      state: m.state,
    }));
  const c = controls(r, now);
  const next = unknown
    ? 'Reconcile uncertain outcomes before a retry. Extra time will not replay them.'
    : complete(r) && decision(r)
      ? 'Review the team conclusion.'
      : c.hard
        ? 'No allowance remains for new turns. Save the evidence or close with a partial report.'
        : c.summarising
          ? 'A fresh session is assessing the submissions.'
          : r.tickets.some((t) => t.kind !== 'time')
            ? 'Resolve the open requests below.'
            : requests.length
              ? 'Review the request for more time.'
              : complete(r) && !decision(r)
                ? 'The submissions are available. No joint assessment has been verified.'
                : c.timedOut
                  ? 'Extend to continue unfinished work or close with a partial report.'
                  : 'Finish the remaining commitments.';
  return {
    done: done.length,
    total: r.members.length,
    latest: evidence[0],
    remaining,
    unknown,
    next,
    requested: requests.length ? Math.max(...requests.map((t) => t.minutes!)) : undefined,
  };
}
