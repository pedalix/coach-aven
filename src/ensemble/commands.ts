import {
  blocked,
  clean,
  complete,
  deliver,
  emit,
  limit,
  newMember,
  release,
  releaseAll,
  seatOf,
  terminal,
  ticket,
  unsettled,
  type Change,
  type Input,
  type Member,
  type Note,
  type Run,
} from './model.js';
import { checkSeat, digest, key, Refusal, requireThat } from './profile.js';
import { basis, controls, decision, extend, requestChanges, validMinutes, writeDraft } from './decision.js';
import { withdraw } from './permissions.js';

function post(c: Change, actor: string, a: Input) {
  const r = c.run;
  const to = a.to ?? 'all';
  const n = emit(c, actor, 'message', clean(a.text), to);
  if (to === 'all') {
    for (const m of r.members) if (!m.independentOf && m.name !== actor) deliver(m, n, { ordinary: true, reopen: actor === 'human' });
  } else if (to !== 'human') {
    const m = seatOf(r, to);
    requireThat(m.name !== actor && (!m.independentOf || actor === 'human'), 'A second reader gets only the assignment and human replies.');
    requireThat(m.state !== 'done' || actor === 'human', 'Challenge a finished result to reopen it.');
    deliver(m, n, { ordinary: true, reopen: actor === 'human' });
  }
  return 'Recorded #' + n;
}
function invite(c: Change, actor: string, a: Input) {
  const r = c.run;
  requireThat(r.status === 'active' && !limit(r, c.now) && r.members.length < r.limits.members, 'No additional seat available.');
  const s = a.member;
  requireThat(s, 'Specify a member.');
  checkSeat(s, r.members);
  const m = newMember(s);
  // A peer may request a second look, but cannot supply that reader with its own leading instructions.
  if (m.independentOf && actor !== 'human') {
    m.task = 'Independently verify the goal against the pinned input. Report evidence and any disagreement.';
    m.role = 'Independent reader';
  }
  r.members.push(m);
  emit(c, actor, 'join', m.agent + ' · ' + m.role + ' — ' + m.task, m.name);
  return 'Added ' + m.name;
}
function object(c: Change, actor: string, a: Input) {
  const m = seatOf(c.run, a.to);
  requireThat(m.name !== actor && (!m.independentOf || actor === 'human'), 'Choose a different primary member.');
  const n = ticket(c, actor, { kind: 'objection', text: clean(a.text, 1200), target: m.name });
  deliver(m, n, { reopen: true });
  return 'Objection #' + n + ' needs human resolution.';
}
function requestCheck(c: Change, actor: string, a: Input) {
  const r = c.run;
  requireThat(a.check && r.checks.includes(a.check), 'Select a configured check.');
  requireThat(!r.tickets.some((t) => t.check === a.check), 'That check is already outstanding.');
  const text = a.check + ' · ' + clean(a.text, 500);
  return 'Requested #' + ticket(c, actor, { kind: 'check', text, check: a.check });
}

function settleMail(c: Change, m: Member, a: Input) {
  if (!m.unverified?.length) return;
  requireThat(typeof a.redeliver === 'boolean', 'Choose what to do with the unconfirmed delivery.');
  if (a.redeliver) m.inbox.unshift(...m.unverified);
  emit(c, 'human', a.redeliver ? 'redeliver' : 'acknowledge', m.unverified.map((n) => '#' + n).join(', '), m.name);
  delete m.unverified;
}

// The authenticated owner is bound by the caller. Never parse an approval, stop or revision out of prose.
export function human(c: Change, a: Input): string {
  const r = c.run;
  requireThat(!terminal(r), 'This run is archived.');
  const current = () => requireThat(a.seq === r.seq, 'The board changed. Review it again before confirming.');
  const quiet = () => requireThat(!unsettled(r), 'Pause, finish or reconcile outstanding work first.');
  const allowed = controls(r, c.now);
  if (['post', 'invite', 'object', 'check', 'commit', 'retry'].includes(a.op))
    requireThat(
      allowed.work || (!r.autoReview && complete(r) && r.status === 'active' && !limit(r, c.now)),
      'Work is on hold or ready for review.',
    );
  switch (a.op) {
    case 'withdraw':
      current();
      requireThat(r.permits?.length || r.tickets.some((t) => t.advance && t.state === 'approved'), 'No unused permission.');
      emit(c, 'human', 'withdraw', 'Revoked unused local check permissions.');
      withdraw(c);
      break;
    case 'extend':
      current();
      withdraw(c);
      extend(c, a.minutes);
      break;
    case 'return':
      current();
      requestChanges(c, a);
      break;
    case 'draft':
      current();
      requireThat(complete(r) && !decision(r), 'A draft needs completed submissions and no current conclusion.');
      writeDraft(c, a);
      break;
    case 'review':
      current();
      requireThat(allowed.review, 'A review needs evidence and remaining allowance.');
      r.autoReview = true;
      delete r.attempt;
      emit(c, 'human', 'review', 'Requested one evidence review.');
      break;
    case 'post':
      return post(c, 'human', a);
    case 'invite':
      return invite(c, 'human', a);
    case 'object':
      return object(c, 'human', a);
    case 'check':
      return requestCheck(c, 'human', a);
    case 'commit':
      ticket(c, 'human', { kind: 'commitment', text: clean(a.text, 1200) });
      break;
    case 'take':
    case 'answer':
    case 'approve':
    case 'deny':
    case 'reconcile': {
      const t = r.tickets.find((x) => x.id === a.ref);
      requireThat(t, 'Request already resolved or unknown.');
      const m = t.asker === 'human' ? undefined : seatOf(r, t.asker);
      const open = t.state === 'open' || t.state === 'taken';
      if (a.op === 'take') {
        requireThat(t.state === 'open' && !t.check, 'Only open questions or commitments can be taken.');
        t.state = 'taken';
        emit(c, 'human', 'take', t.text, t.asker, t.id);
        break;
      }
      if (a.op === 'approve') {
        current();
        requireThat(
          t.check &&
            open &&
            r.status === 'active' &&
            (!m || !m.stop) &&
            !limit(r, c.now) &&
            !r.tickets.some((x) => x.check && x.state !== 'open'),
          'Check unavailable, blocked or already authorised.',
        );
        t.state = 'approved';
        r.permits = r.permits?.filter((name) => name !== t.check);
        delete t.advance;
        t.until = Math.min(r.until, c.now + 60_000);
        emit(c, 'human', 'approve', t.check, t.asker, t.id);
        break;
      }
      requireThat(
        t.check ? (a.op === 'deny' && open) || (a.op === 'reconcile' && t.state === 'uncertain') : a.op === 'answer' && open,
        'Resolve the current type of request explicitly.',
      );
      const n = emit(c, 'human', a.op, clean(a.text), t.asker, t.id);
      // Another check can occupy the interlock before this request binds its
      // advance permission. Declining must revoke that still-queued grant.
      if (a.op === 'deny') r.permits = r.permits?.filter((name) => name !== t.check);
      if (m) deliver(m, n, { reopen: true });
      if (t.kind === 'commitment') for (const other of r.members) if (!other.independentOf) deliver(other, n);
      if (t.kind === 'objection' && t.target) deliver(seatOf(r, t.target), n);
      r.tickets.splice(r.tickets.indexOf(t), 1);
      break;
    }
    case 'pause':
    case 'stop':
    case 'resume': {
      const m = a.to && a.to !== 'all' ? seatOf(r, a.to) : undefined;
      if (!m) requireThat(allowed[a.op], 'Control unavailable in this state.');
      else requireThat(a.op === 'resume' || (allowed.work && m.state !== 'done'), 'This member is not working.');
      if (a.op === 'resume') {
        current();
        if (m) {
          requireThat(m.stop, 'Member is not stopped.');
          delete m.stop;
        } else {
          requireThat(r.status !== 'active', 'Team already active.');
          r.status = 'active';
        }
      } else {
        withdraw(c);
        if (m) {
          requireThat(a.op === 'stop' && !m.stop, 'Choose an active member to stop.');
          m.stop = r.seq + 1;
        } else {
          requireThat(r.status === 'active' || (r.status === 'paused' && a.op === 'stop'), 'Already paused or stopped.');
          r.status = a.op === 'stop' ? 'stopped' : 'paused';
        }
        // Withdraw unused permission. Once dispatched, a non-interruptible check has to finish.
        for (const t of r.tickets)
          if (t.state === 'approved' && (!m || t.asker === m.name)) {
            t.state = 'open';
            delete t.until;
          }
      }
      emit(c, 'human', a.op, a.text ? clean(a.text, 500) : a.op, m?.name ?? 'all');
      break;
    }
    case 'confirm-idle': {
      current();
      const m = seatOf(r, a.to);
      requireThat(!m.flight && m.state === 'uncertain', 'No uncertain turn.');
      settleMail(c, m, a);
      m.state = 'failed';
      delete m.attach;
      delete m.session;
      releaseAll(c, m);
      emit(c, 'human', 'reconcile', clean(a.text, 1200), m.name);
      break;
    }
    case 'retry': {
      current();
      const m = seatOf(r, a.to);
      requireThat(
        !m.flight && ['failed', 'uncertain', 'quota', 'waiting'].includes(m.state) && !blocked(r, m),
        'Resolve stops, checks, claims and questions before resuming the member.',
      );
      const n = emit(c, 'human', 'retry', clean(a.text, 1200), m.name);
      if (m.state === 'uncertain') {
        settleMail(c, m, a);
        delete m.attach;
        delete m.session;
      }
      delete m.wake;
      delete m.waitingFor;
      delete m.nudged;
      delete m.observations;
      m.state = 'ready';
      m.idle = 0;
      deliver(m, n);
      break;
    }
    case 'release': {
      current();
      const q = r.claims.find((x) => x.name === a.resource);
      requireThat(q && !seatOf(r, q.owner).flight && seatOf(r, q.owner).state !== 'uncertain', 'Wait for the owner to reach a safe boundary.');
      emit(c, 'human', 'revoke', clean(a.text, 500), q.owner);
      release(c, q);
      break;
    }
    case 'revise': {
      current();
      quiet();
      requireThat(
        r.status === 'paused' && !r.members.some((m) => m.stop) && !limit(r, c.now),
        'Pause and clear holds before replacing the assignment.',
      );
      r.goal = clean(a.text, 6000);
      withdraw(c);
      r.version++;
      // New session and checkout for every commitment. Never restore spent budget.
      r.members = r.members.map((m) => ({ ...newMember(m), turns: m.turns, tokens: m.tokens, activeMs: m.activeMs, spend: m.spend }));
      r.recent = [];
      r.proofs = [];
      delete r.earlierProofs;
      delete r.attempt;
      r.tickets = [];
      r.claims = [];
      emit(c, 'human', 'revise', r.goal, 'all');
      break;
    }
    case 'accept':
    case 'close':
      current();
      quiet();
      if (a.op === 'accept')
        requireThat(
          complete(r) && r.status !== 'stopped' && (!r.autoReview || decision(r)),
          'Evidence, a conclusion, holds or unresolved requests remain.',
        );
      r.report = clean(a.text, 4000);
      withdraw(c);
      r.ended = c.now;
      r.status = a.op === 'accept' ? 'accepted' : 'closed';
      emit(c, 'human', a.op, r.report);
      break;
    default:
      throw new Refusal('Unknown operator action.');
  }
  return 'Recorded #' + r.seq;
}

// A member tool is scoped to one live provider turn. The server supplies both identities.
export function peer(c: Change, m: Member, turn: string, a: Input): string {
  const r = c.run;
  const f = m.flight;
  requireThat(
    f?.id === turn && f.sent && !f.settled && !m.stop && c.now < r.until && ['active', 'paused'].includes(r.status),
    'This turn is no longer accepting actions. End your response.',
  );
  if (f.review) {
    requireThat(a.op === 'report' && f.review === basis(r), 'Only the current evidence review may be submitted.');
    writeDraft(c, a, m.name);
    f.settled = true;
    return 'Conclusion recorded. End the review.';
  }
  if (m.independentOf)
    requireThat(['ask', 'submit', 'wait', 'checkpoint', 'more'].includes(a.op), 'Independent reader: ask the operator or submit evidence.');
  const settle = (result: string) => {
    f.settled = true;
    if (m.state !== 'done') m.state = 'waiting';
    return result + ' End this turn now.';
  };
  switch (a.op) {
    case 'post':
      return post(c, m.name, a);
    case 'invite':
      return invite(c, m.name, a);
    case 'object':
      return object(c, m.name, a);
    case 'ask':
      releaseAll(c, m);
      return settle('Question #' + ticket(c, m.name, { kind: 'question', text: clean(a.text, 1200) }));
    case 'more': {
      validMinutes(a.minutes);
      const text = clean(a.text, 1200);
      releaseAll(c, m);
      return settle('Time request #' + ticket(c, m.name, { kind: 'time', minutes: a.minutes, text: '+' + a.minutes + ' min · ' + text }));
    }
    case 'check':
      releaseAll(c, m);
      return settle(requestCheck(c, m.name, a));
    case 'claim':
    case 'release': {
      const name = a.resource;
      requireThat(key(name), 'Use a short lowercase resource name.');
      const q = r.claims.find((x) => x.name === name);
      if (a.op === 'release') {
        requireThat(q?.owner === m.name, 'Only the current owner can release.');
        release(c, q);
        return 'Released ' + name;
      }
      if (q?.owner === m.name) return 'Already held.';
      // No hold-and-wait cycle. A peer can own one named critical section at a time.
      requireThat(!r.claims.some((x) => x.owner === m.name || x.queue.includes(m.name)), 'Release your current resource first.');
      if (q) {
        q.queue.push(m.name);
        emit(c, m.name, 'queue', name, q.owner);
        return settle('Queued for ' + name + '. Do not use it.');
      }
      r.claims.push({ name, owner: m.name, since: c.now, queue: [] });
      emit(c, m.name, 'claim', name);
      return 'Granted ' + name;
    }
    case 'wait':
      if (a.minutes !== undefined) {
        requireThat(Number.isSafeInteger(a.minutes) && a.minutes >= 1 && a.minutes <= 120, 'Wake in 1–120 minutes.');
        m.wake = c.now + a.minutes * 60_000;
      }
      m.waitingFor = clean(a.text, 500);
      emit(c, m.name, 'wait', m.waitingFor);
      releaseAll(c, m);
      return settle('Waiting.');
    case 'checkpoint': {
      const text = clean(a.text, 1200);
      const evidence = clean(a.evidence, 800);
      const observation = digest(evidence.toLowerCase().replace(/\s+/g, ' '));
      if (r.autoReview && m.observations?.includes(observation)) {
        releaseAll(c, m);
        f.settled = true;
        const hold = !!m.nudged;
        m.nudged = true;
        m.state = hold ? 'failed' : 'ready';
        const reason = hold
          ? 'Repeated evidence after a nudge. Stopped for inspection.'
          : 'Repeated evidence. Change approach, submit findings or ask for help.';
        emit(c, 'system', hold ? 'hold' : 'nudge', reason, m.name);
        return reason + ' End this turn now.';
      }
      requireThat(m.checkpoint?.evidence !== evidence, 'Provide a new observation, ask or wait.');
      m.observations = [...(m.observations ?? []), observation].slice(-6);
      const n = emit(c, m.name, 'checkpoint', text + '\n' + evidence);
      m.checkpoint = { text, evidence, n };
      f.settled = true;
      m.state = 'ready';
      return 'Progress recorded. End this turn now. You will be resumed within budget.';
    }
    case 'submit': {
      requireThat(!m.inbox.length, 'New mail arrived. End the turn to receive it before submitting.');
      const text = clean(a.text);
      const evidence = clean(a.evidence, 1500);
      releaseAll(c, m);
      const n = emit(c, m.name, 'submit', text + '\n' + evidence, 'human');
      m.result = { text, evidence, n };
      m.state = 'done';
      return settle('Evidence submitted.');
    }
    default:
      throw new Refusal('Unknown member action.');
  }
}

export function publicBoard(r: Run, m: Member, notes: Note[] = []) {
  if (m.independentOf) return { goal: r.goal, revision: r.revision, role: m.role, task: m.task };
  return {
    retainedDecisions: notes,
    seatsLeft: Math.max(0, r.limits.members - r.members.length),
    team: r.members.map(({ name, agent, role, task, state, flight, stop, result, independentOf, checkpoint }) => ({
      name,
      agent,
      role,
      task,
      independentOf,
      state: stop ? 'stopped' : flight ? 'running' : state,
      result,
      checkpoint: independentOf ? undefined : checkpoint,
    })),
    recent: r.recent,
    claims: r.claims,
    requests: r.tickets.filter((t) => !seatOfIndependent(r, t.asker)),
    checks: r.checks,
    approvedOnceIfRequested: r.permits ?? [],
    turnsLeft: Math.max(0, r.limits.turns - r.turns),
  };
}
const seatOfIndependent = (r: Run, name: string) => r.members.find((x) => x.name === name)?.independentOf;
