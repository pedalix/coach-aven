import test from 'node:test';
import assert from 'node:assert/strict';
import { CODEX_MODEL_NAMES, readCodexSnapshot, tokensOf, turnUsage, ZERO_TOKENS } from './codex.js';
import { estimate } from './pricing.js';
import { aggregateUsage } from './metering.js';

test('Codex cache reads are counted once. List prices never enter reported or billed dollars', () => {
  const end = { inputTokens: 246241, cachedInputTokens: 199479, outputTokens: 1155 };
  for (const model of CODEX_MODEL_NAMES) assert.ok(turnUsage(ZERO_TOKENS, end, 'subscription', model)?.estimate);
  const u = turnUsage(ZERO_TOKENS, end, 'subscription', 'gpt-6.3-astra')!;
  assert.equal(u.inputTokens, 46762);
  assert.ok(Math.abs(u.estimate!.usd - 0.5000876) < 1e-10);
  assert.equal(u.costUsd, undefined);
  const r = { slug: 'field', key: 'team:room', elapsedMs: 10, kind: 'turn', status: 'ok', at: '2026-12-29' } as const;
  const [total] = aggregateUsage(
    [
      { ...r, usage: u },
      { ...r, usage: { ...u, costUsd: 1.2, costUsdCumulative: 1.8 } },
    ],
    'slug',
  );
  assert.equal(total.estimatedTurns, 1);
  assert.equal(total.estimateUsd, u.estimate!.usd);
  assert.equal(total.keyCostUsd, 0);
  assert.equal(total.costUsd, 1.2);
});

test('aggregate usage above the context threshold yields bounds, unpriced or ambiguous data stays unknown', () => {
  const u = { model: 'gpt-6.2-sol', inputTokens: 200000, cacheReadTokens: 72000, outputTokens: 1 };
  const q = estimate(u)!;
  assert.equal(q.usd, q.upper);
  const long = estimate({ ...u, inputTokens: u.inputTokens + 1 })!;
  assert.equal(long.upper, (2 * (200001 * 2 + 7200) + 15) / 1e6);
  for (const patch of [
    { costUsd: 0 },
    { model: 'future' },
    { outputTokens: -1 },
    { cacheReadTokens: undefined },
    { cacheCreationTokens: 1 },
    { inputTokens: NaN },
  ])
    assert.equal(estimate({ ...u, ...patch }), undefined);
});
test('partial or reset counters never yield a price on a live or reattached Codex turn', () => {
  const valid = { inputTokens: 1500, cachedInputTokens: 1250, outputTokens: 20 };
  const baseline = { inputTokens: 100, cachedInputTokens: 20, outputTokens: 3 };
  for (const sample of [
    { ...valid, outputTokens: undefined },
    { ...valid, cachedInputTokens: -1 },
    { ...valid, outputTokens: 0.2 },
    { ...valid, cachedInputTokens: 2000 },
    { ...valid, inputTokens: 0 },
    { ...valid, outputTokens: NaN },
  ]) {
    const end = tokensOf(sample, baseline);
    const u = turnUsage(baseline, end, 'subscription', 'gpt-6.3-astra')!;
    assert.equal(u.incompleteTokens, true);
    assert.equal(estimate(u), undefined);
    assert.equal(u.estimate, undefined);
    assert.ok(!turnUsage(end, tokensOf({ ...valid, inputTokens: 3000 }), 'subscription', 'gpt-6.3-astra')?.estimate);
  }
  const lines = [
    { id: 1, result: { thread: { id: 't' }, model: 'gpt-6.3-astra' } },
    { method: 'turn/started', params: { threadId: 't', turn: { id: 'one' } } },
    { method: 'thread/tokenUsage/updated', params: { threadId: 't', tokenUsage: { total: { inputTokens: 1250, cachedInputTokens: 1250 } } } },
  ];
  const snap = readCodexSnapshot(lines.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const recovered = turnUsage(snap.turn!.start, snap.tokens, 'subscription', snap.model)!;
  assert.ok(recovered.incompleteTokens);
  assert.equal(estimate(recovered), undefined);
});
