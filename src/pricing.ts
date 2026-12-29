import type { TurnUsage } from './claudeSession.js';

// Standard text, USD per million (uncached input, cache reads, output).
// https://developers.openai.com/api/docs/pricing — persist the date and quote with
// each event. Replaying a journal after a rate change must not rewrite history.
export const RATE_DATE = '2026-12-29';
const rates = new Map<string, [number, number, number]>([
  ['gpt-6.3-astra', [8, 0.4, 40]],
  ['gpt-6.2-astra', [8, 0.4, 40]],
  ['gpt-6.2-sol', [2, 0.1, 10]],
  ['gpt-6.1-terra', [1, 0.05, 5]],
  ['gpt-6.1-sol', [2, 0.1, 10]],
  ['gpt-6-astra', [10, 1, 50]],
  ['gpt-6-sol', [2, 0.2, 10]],
  ['gpt-6-luna', [0.1, 0.01, 0.5]],
  ['gpt-5.6-luna', [0.2, 0.02, 1.2]],
]);

export interface Estimate {
  date: string;
  usd: number;
  upper: number;
}

export function estimate(u: TurnUsage): Estimate | undefined {
  const rate = rates.get(u.model ?? '');
  // A native dollar value always wins. Unknown models, partial token deltas and
  // cache writes without a retention period have no defensible quote.
  if (!rate || u.costUsd !== undefined || u.cacheCreationTokens || u.incompleteTokens) return;
  const { inputTokens: input, outputTokens: output, cacheReadTokens: cached } = u;
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!valid(input) || !valid(output) || !valid(cached) || !(input + cached + output)) return;
  const reads = input * rate[0] + cached * rate[1];
  const writes = output * rate[2];
  const usd = (reads + writes) / 1e6;
  // A turn may contain many requests. The long rate applies per request above
  // 272k including cached input. The aggregate alone only gives a range.
  const upper = input + cached > 272_000 ? (2 * reads + 1.5 * writes) / 1e6 : usd;
  return { date: RATE_DATE, usd, upper };
}
