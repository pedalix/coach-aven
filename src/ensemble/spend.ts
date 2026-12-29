import type { TurnUsage, UsageRecord } from '../metering.js';
import { estimate } from '../pricing.js';
import type { Run } from './model.js';

export interface Spend {
  reported: number;
  priced: number;
  estimate: number;
  upper: number;
  quoted: number;
  missing: number;
  key: number;
  subscription: number;
  input: number;
  cache: number;
  writes: number;
  output: number;
  models: string[];
  dates: string[];
  assumed?: string;
}
export function emptySpend(): Spend {
  return {
    reported: 0,
    priced: 0,
    estimate: 0,
    upper: 0,
    quoted: 0,
    missing: 0,
    key: 0,
    subscription: 0,
    input: 0,
    cache: 0,
    writes: 0,
    output: 0,
    models: [],
    dates: [],
  };
}
const amount = (n?: number) => (Number.isFinite(n) && n! > 0 ? n! : 0);
const valid = (n?: number) => Number.isFinite(n) && n! >= 0;
export const tokens = (u?: TurnUsage) =>
  amount(u?.inputTokens) + amount(u?.outputTokens) + amount(u?.cacheCreationTokens) + amount(u?.cacheReadTokens);

export function charge(s: Spend, u?: TurnUsage): string {
  s.input += amount(u?.inputTokens);
  s.cache += amount(u?.cacheReadTokens);
  s.writes += amount(u?.cacheCreationTokens);
  s.output += amount(u?.outputTokens);
  if (u?.model && !s.models.includes(u.model)) s.models.push(u.model);
  if (u?.credit === 'api-key') s.key++;
  if (u?.credit === 'subscription') s.subscription++;
  if (u && valid(u.costUsd)) {
    s.reported += u.costUsd!;
    s.priced++;
    return '$' + u.costUsd!.toFixed(4) + ' reported';
  }
  const q = u && !u.incompleteTokens && (u.estimate ?? estimate(u));
  if (q && valid(q.usd) && valid(q.upper) && q.upper >= q.usd) {
    s.estimate += q.usd;
    s.upper += q.upper;
    s.quoted++;
    if (!s.dates.includes(q.date)) s.dates.push(q.date);
    return '$' + q.usd.toFixed(4) + (q.upper !== q.usd ? '–$' + q.upper.toFixed(4) : '') + ' estimated';
  }
  s.missing++;
  return 'price unknown';
}

// Old snapshots held only CLI dollars. A projection can fill in missing prices from a
// matching per-turn journal. Never apply today's assumed model to a new run or store it
// as an observation. A missing, duplicated or mismatched journal fails closed.
export function historicalSpend(r: Run, rows: UsageRecord[], assumed?: string) {
  const unknown = (): Spend => ({
    ...emptySpend(),
    reported: r.cost,
    priced: r.priced ?? 0,
    missing: Math.max(0, r.turns - (r.priced ?? 0) - r.members.filter((m) => m.flight).length),
  });
  const result = emptySpend();
  const ids = new Set<string>();
  for (const m of r.members) {
    const mine = rows.filter((x) => x.slug === r.slug && x.key === 'ensemble:' + r.id + ':' + m.name);
    if (mine.length !== m.turns || mine.reduce((n, x) => n + tokens(x.usage), 0) !== m.tokens) return unknown();
    for (const x of mine) {
      if (!x.turnId || ids.has(x.turnId)) return unknown();
      ids.add(x.turnId);
      const u = x.usage;
      if (m.agent === 'codex' && u && !u.model && u.costUsd === undefined && assumed) {
        result.assumed = assumed;
        charge(result, { ...u, model: assumed });
      } else charge(result, u);
    }
  }
  if (ids.size !== r.turns || result.priced !== (r.priced ?? 0) || Math.abs(result.reported - r.cost) > 1e-8) return unknown();
  return result;
}
