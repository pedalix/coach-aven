// The only mutable record is a run on its holder. Callers mutate a transaction-local copy
// and append ordered observations through emit(). A refused command discards both.
import { scrubText } from '../scrub.js';
import type { ProjectConfig } from '../projects.js';
import { digest, fingerprint, line, requireThat, type Limits, type Seat } from './profile.js';
import { emptySpend, type Spend } from './spend.js';

export interface Entry {
  n: number;
  at: number;
  version: number;
  actor: string;
  kind: string;
  text: string;
  to?: string;
  ref?: number;
}
export interface Flight {
  id: string;
  since: number;
  delivered: number[];
  sent?: boolean;
  settled?: boolean;
  steps: number;
  // Dispatched Brain snapshot hashes. Kept off every human and agent projection.
  memoryBase?: Record<string, string>;
  // A separate evidence review must never resume or replace the original blind session.
  review?: string;
  attach?: Member['attach'];
  session?: string;
}
export interface Member extends Seat {
  state: 'ready' | 'waiting' | 'done' | 'failed' | 'uncertain' | 'quota';
  turns: number;
  tokens: number;
  idle: number;
  activeMs: number;
  checkpoint?: { text: string; evidence: string; n: number };
  observations?: string[];
  nudged?: boolean;
  spend?: Spend;
  waitingFor?: string;
  inbox: number[];
  unverified?: number[];
  wake?: number;
  stop?: number;
  flight?: Flight;
  session?: string;
  attach?: { sessionKey: string; cmdId: string };
  result?: { text: string; evidence: string; n: number };
}
export interface Ticket {
  id: number;
  asker: string;
  kind: 'question' | 'objection' | 'check' | 'commitment' | 'time';
  minutes?: number;
  text: string;
  target?: string;
  check?: string;
  advance?: boolean;
  state: 'open' | 'taken' | 'approved' | 'running' | 'uncertain';
  until?: number;
}
export interface Claim {
  name: string;
  owner: string;
  since: number;
  queue: string[];
}
export const LEASE_MS = 10 * 60_000;
export interface Conclusion {
  summary: string;
  dissent: string;
  gaps: string;
  next: string;
  verdict: 'supported' | 'concerns' | 'unverified';
  refs: number[];
}
export interface Draft extends Conclusion {
  author: string;
  source: 'reviewer' | 'team' | 'editor' | 'single';
  basis: string;
  n: number;
}
export interface Note {
  id: number;
  run: string;
  version: number;
  revision: string;
  n: number;
  text: string;
}
export interface Run {
  id: string;
  slug: string;
  owner: string;
  config: string;
  goal: string;
  version: number;
  revision: string;
  limits: Limits;
  checks: string[];
  permits?: string[];
  status: 'active' | 'paused' | 'stopped' | 'accepted' | 'closed';
  created: number;
  until: number;
  seq: number;
  members: Member[];
  claims: Claim[];
  tickets: Ticket[];
  turns: number;
  tokens: number;
  cost: number;
  priced?: number;
  spend?: Spend;
  budgetUsd?: number;
  autoReview?: boolean;
  attempt?: string;
  draft?: Draft;
  proofs?: Entry[];
  earlierProofs?: boolean;
  readyAt?: number;
  expiredAt?: number;
  warnedUntil?: number;
  ended?: number;
  // Shared discussion on the next prompt. Addressed mail still has its own delivery receipt.
  recent: Entry[];
  report?: string;
}
export interface Change {
  run: Run;
  events: Entry[];
  now: number;
}
export interface Input {
  op: string;
  text?: string;
  to?: string;
  evidence?: string;
  resource?: string;
  check?: string;
  member?: Seat;
  ref?: number;
  minutes?: number;
  seq?: number;
  redeliver?: boolean;
  starters?: string[];
  permits?: string[];
  revision?: string;
  budgetUsd?: number;
  draft?: Conclusion;
  remember?: boolean;
  note?: string;
}
export const terminal = (r: Run) => r.status === 'accepted' || r.status === 'closed';
export const operatorKey = (p: ProjectConfig) => digest(JSON.stringify([p.ensemble!.operator, p.organisation]));
export function clean(s: unknown, n = 3000): string {
  requireThat(line(s, n), 'Expected non-empty text of up to ' + n + ' characters.');
  return scrubText(s.trim()).text.slice(0, n);
}
export function seatOf(r: Run, name: unknown) {
  const m = r.members.find((x) => x.name === name);
  requireThat(m, 'Unknown member.');
  return m;
}
export function emit(c: Change, actor: string, kind: string, text: string, to?: string, ref?: number) {
  const n = ++c.run.seq;
  const e = { n, actor, kind, text, to, ref, at: c.now, version: c.run.version };
  c.events.push(e);
  if (kind === 'checked' || (actor === 'human' && ['answer', 'return', 'reconcile', 'deny'].includes(kind))) {
    // The operator may finish a commitment after the last peer has submitted.
    // Preserve the question too, so the fresh reviewer can interpret a short reply.
    const request = kind === 'answer' && c.run.tickets.find((t) => t.id === ref);
    const proof = request ? { ...e, text: request.text + '\n' + e.text } : e;
    const proofs = [...(c.run.proofs ?? []), proof];
    if (proofs.length > 20) c.run.earlierProofs = true;
    c.run.proofs = proofs.slice(-20);
  }
  if (
    ['message', 'answer', 'commitment', 'objection', 'checkpoint', 'checked', 'reconcile', 'deny'].includes(kind) &&
    !c.run.members.some((m) => m.independentOf && (actor === m.name || to === m.name))
  ) {
    c.run.recent ??= [];
    c.run.recent.push({ ...e, text: text.slice(0, 480) });
    if (c.run.recent.length > 12) c.run.recent.shift();
  }
  return n;
}
export function newMember(s: Seat): Member {
  return {
    name: s.name,
    role: clean(s.role, 80),
    task: clean(s.task, 1000),
    agent: s.agent,
    independentOf: s.independentOf,
    state: 'ready',
    turns: 0,
    tokens: 0,
    activeMs: 0,
    idle: 0,
    spend: emptySpend(),
    inbox: [],
  };
}
export function begin(
  p: ProjectConfig,
  id: string,
  goal: unknown,
  now: number,
  solo?: string,
  options: Pick<Input, 'starters' | 'budgetUsd' | 'permits' | 'revision'> = {},
): Change {
  const profile = p.ensemble!;
  const { starters, budgetUsd } = options;
  const permits = options.permits ?? [];
  requireThat(
    Array.isArray(permits) &&
      new Set(permits).size === permits.length &&
      (!permits.length ||
        (starters &&
          options.revision === profile.revision &&
          permits.every((n) => profile.localChecks?.includes(n) && profile.checks.includes(n)))),
    'Only listed local checks on the selected revision may be authorised once.',
  );
  if (starters !== undefined) {
    requireThat(
      !solo &&
        Array.isArray(starters) &&
        starters.length > 0 &&
        starters.length <= profile.members.length &&
        new Set(starters).size === starters.length &&
        starters.every((name) => profile.members.some((m) => m.name === name)),
      'Choose distinct starting members.',
    );
  }
  const members = profile.members.filter((m) => (starters ? starters.includes(m.name) : !solo || m.name === solo)).map(newMember);
  requireThat(
    members.length && members.every((m) => !m.independentOf || members.some((other) => other.name === m.independentOf)),
    'Select a primary member for each independent reader.',
  );
  requireThat(
    budgetUsd === undefined || (Number.isFinite(budgetUsd) && budgetUsd >= 0.01 && budgetUsd <= 1_000_000),
    'Choose a positive USD budget or leave it blank.',
  );
  const limits = { ...profile.limits, ...(solo ? { members: 1, parallel: 1 } : {}) };
  const run: Run = {
    id,
    slug: p.slug,
    owner: operatorKey(p),
    config: fingerprint(p),
    revision: profile.revision,
    version: 1,
    goal: clean(goal, 6000),
    status: 'active',
    seq: 0,
    created: now,
    until: now + limits.minutes * 60_000,
    limits,
    members,
    tickets: [],
    claims: [],
    checks: [...profile.checks],
    turns: 0,
    tokens: 0,
    cost: 0,
    priced: 0,
    spend: emptySpend(),
    budgetUsd,
    autoReview: !!starters,
    proofs: [],
    permits: [...permits],
    recent: [],
  };
  const c: Change = { run, now, events: [] };
  emit(c, 'human', 'start', run.goal);
  for (const name of permits) emit(c, 'human', 'permit', name + ' · once if requested on ' + run.revision);
  for (const m of members) emit(c, 'system', 'join', m.agent + ' · ' + m.role + ' — ' + m.task, m.name);
  return c;
}
export function limit(r: Run, now: number) {
  const hard = workLimit(r);
  if (hard) return hard;
  if (now >= r.until) return 'Time limit reached';
}
export function costLimit(r: Run) {
  if (r.budgetUsd !== undefined) {
    if (!r.spend || r.spend.missing) return 'Unknown cost under USD budget';
    // Compare integer nanodollars. Repeated decimal additions may otherwise
    // leave the sum a fraction below the operator's threshold.
    if (Math.round((r.spend.reported + r.spend.upper) * 1e9) >= Math.round(r.budgetUsd * 1e9)) return 'USD budget reached';
  }
}
export function workLimit(r: Run) {
  if (r.tokens >= r.limits.tokens) return 'Token limit reached';
  if (r.turns >= r.limits.turns) return 'Turn limit reached';
  return costLimit(r);
}
export const unsettled = (r: Run) =>
  r.members.some((m) => m.flight || m.state === 'uncertain') || r.tickets.some((t) => ['running', 'uncertain', 'approved'].includes(t.state));
export const complete = (r: Run) =>
  !unsettled(r) && !r.tickets.length && !r.claims.length && r.members.every((m) => m.state === 'done' && m.result && !m.stop && !m.inbox.length);
export const blocked = (r: Run, m: Member) =>
  !!m.stop || r.tickets.some((t) => t.asker === m.name && t.kind !== 'objection') || r.claims.some((q) => q.queue.includes(m.name));
export const eligible = (r: Run, m: Member, now: number) =>
  !m.flight &&
  r.status === 'active' &&
  !limit(r, now) &&
  !blocked(r, m) &&
  (m.state === 'ready' || (m.wake !== undefined && m.wake <= now && ['quota', 'waiting'].includes(m.state)));

// A direct hand-off is stored even during a turn. A public announcement doesn't wake completed peers.
// A reviewer's input is deliberately narrower than the human's view of the same ledger.
export function deliver(m: Member, n: number, opts: { reopen?: boolean; ordinary?: boolean } = {}) {
  const { reopen, ordinary } = opts;
  if (m.state === 'done' && !reopen) return;
  // Ordinary mail can wait. A release, human reply or check receipt is exactly what may
  // unblock a full queue. Never roll back that decision because the recipient is waiting.
  requireThat(!ordinary || m.inbox.length < 80, 'Mailbox full. Wait for delivery.');
  m.inbox.push(n);
  if (m.state === 'done') delete m.result;
  if (['done', 'waiting'].includes(m.state)) {
    m.state = 'ready';
    delete m.wake;
    delete m.waitingFor;
  }
}
export function ticket(c: Change, asker: string, input: Pick<Ticket, 'text' | 'kind' | 'target' | 'check' | 'minutes'>) {
  const r = c.run;
  requireThat(r.tickets.length < 24, 'Resolve an existing request first.');
  const id = emit(c, asker, input.kind, input.text, input.target ?? 'human');
  r.tickets.push({ ...input, id, asker, state: 'open' });
  return id;
}
export function release(c: Change, q: Claim) {
  const r = c.run;
  emit(c, q.owner, 'release', q.name);
  const next = q.queue.shift();
  if (!next) return void r.claims.splice(r.claims.indexOf(q), 1);
  q.owner = next;
  q.since = c.now;
  const m = seatOf(r, next);
  deliver(m, emit(c, 'system', 'claim', q.name, next));
}
export function releaseAll(c: Change, m: Member) {
  for (const q of [...c.run.claims]) {
    q.queue = q.queue.filter((n) => n !== m.name);
    if (q.owner === m.name) release(c, q);
  }
}
