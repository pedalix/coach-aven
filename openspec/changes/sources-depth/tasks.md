## 0. Pre-implementation and experimental contract

- [ ] 0.1 Pin the implementation baseline; coordinate the active `company-brain` spec delta and archive/reconcile it before applying this change. Check `sources-remote-access`, `host-tools` and daemon ownership requirements.
- [ ] 0.2 Locate/freeze the existing planned ~20 real cases in the authorised ops repository; pre-register expected and rare decisive refs, outcomes, scoring, held-out split, reviewer instructions, snapshot hashes, repetitions, budgets, cost horizon and acceptance thresholds from D7.
- [ ] 0.3 Verify the actual source revision/ref mapping, grouping semantics, source owner topology and allowed model/data boundary. Probe the CLI evidence metadata representation. Identify the authorised independent check receipt mechanism (lab first; otherwise unchecked).
- [ ] 0.4 Confirm durable-memory access enforcement including direct sandbox reads and cross-domain/marked/shadow restrictions; disable affected scopes if enforcement cannot be demonstrated.

## 1. Derived summaries

- [ ] 1.1 Add off-by-default `SOURCES_DEPTH` configuration and docs; preserve byte-identical flag-off schemas/results/prompts and ordinary Brain behaviour.
- [ ] 1.2 Implement stable group keys and canonical current-member revisions for period/container/person and unit. Test appended, corrected, deleted, moved, duplicate, embedded comment/transcript and irrelevant records, timezones and identity changes.
- [ ] 1.3 Define ledger serialization, validation and idempotent publication; test torn, malformed, missing, withheld, revoked and foreign records, interrupted writes and concurrent source changes.
- [ ] 1.4 Extend `src/sources/store.ts` with deterministic SQLite/FTS indexing, safe staleness/suppression, source freshness and coverage metadata; build/rebuild/replica concurrency tests. No model or network inside build.
- [ ] 1.5 Implement isolated bounded source-owner generation (local canary first) using existing locks/scheduling, caps, metering and retries. No Brain or unrelated writes; validate complete input and publication snapshot. Document daemon enablement prerequisites and preserve one writer.

## 2. Retrieval and transport

- [ ] 2.1 Update `snapshot/plain/sources-mcp.mjs` common table/handlers for `overview`, `search.depth`, estimates and opt-in raw revision metadata; record default, bounded filters/coverage and raw fallback tests.
- [ ] 2.2 Update `src/sources/mcp.ts` and prompt construction with optional depth instructions, raw citation and explicit fallback; preserve existing readouts and scrub/freshness warnings.
- [ ] 2.3 Test local stdio/control channel/HTTP parity on the same store, daemon forwarding and feature negotiation, authentication, snapshot consistency, unknown/disabled endpoint and scoped evidence resolution in `src/hostrouter.ts` and relevant source-owner code.

## 3. Company Brain integration

- [ ] 3.1 Extend `src/brain/record.ts` and existing host mirror/index/store for evidence basis; validate both frontmatter locations and legacy/invalid input. Keep existing kind/status/use/answer contracts.
- [ ] 3.2 Implement scoped observation metadata/receipts and independent-check receipt handling using existing host infrastructure; unknown/unversioned fallback, no self-promotion, checked record version and scope tests. Keep evaluation verifier independent of answering model.
- [ ] 3.3 Add evidence-state input to pure `src/brain/lint.ts`; refresh it on relevant builds/before reliance/nightly selection, including daemon outages and absence of user turns. No transitive dependency cascade.
- [ ] 3.4 Extend `src/brain/night.ts` / `tidy.ts` and existing scheduler for evidence findings; preserve 15 cap, three attempts, memory-only behaviour and explicit unresolved findings. Test re-arming on external changes, failure, missing mirror and unresolved independent checks.
- [ ] 3.5 Enforce durable scope and revocation before reuse (including direct memory access); test no leakage through summary text, refs, mirror, history, logs, receipts, tool output and cross-domain persistence. No widening of grants or automatic policy retirement.

## 4. Evaluation and adoption gate

- [ ] 4.1 Build the isolated `src/lab/` runner and manifest: A/B/C/D, frozen snapshots, randomised order, 3 repeats, no carryover or production Brain switch. Separate retrieval effects from evidence-check behaviour; add labelled production/candidate control if required.
- [ ] 4.2 Run perturbation fixtures and blinded random/high-use semantic audits, including no-answer cases, changed conditions, raw evidence and rare decisive misses, provenance integrity, review re-arming and safe fallback.
- [ ] 4.3 Run paired outcome experiment and report per-case retrieval, judgment, repeat error, human correction, latency, compute, tool calls, full amortised generation/upkeep cost and uncertainty. Record failures; do not score only successful runs.
- [ ] 4.4 Run repo typecheck/tests and OpenSpec strict validation against the actual baseline; resolve dependency conflicts before merge. Update docs/rollout.md (bucket 3), config docs, evidence/authority contract and operating notes.
- [ ] 4.5 Obtain explicit owner decision: reject / remediate / scan-only canary / approve local canary. Stop on access leak, candidate-caused new rare decisive miss, or evidence/correctness regression. Keep flag off by default; separate approval after canary before customer/default expansion. No default flip from tests alone.
