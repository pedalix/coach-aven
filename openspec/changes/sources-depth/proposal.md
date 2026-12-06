# Proposal — sources served by depth (v2)

Design agreed in discussion on 2026-12-05; implementation and rollout are not authorised by this document.

## Why

The project's append-only scrubbed source archive and deterministic SQLite index already give the agent evidence through `search`, `get` and `transcript`. Repeatedly reconstructing larger contexts at record level costs tokens and can miss the rare decisive item. Add two lengths of derived summaries as a navigational aid, not a second source of truth.

Company Brain replaced Dream on 2026-11-25. Typed auto-memory, the host mirror, answer/use logs and targeted nightly tidy preserve and revise experience. Sources-depth should improve access to recorded observations; Brain should preserve the outcome of investigations and reusable methods, including the limits of their applicability. Neither an archive entry, a generated summary nor a frequently used memory record establishes semantic truth by itself.

## What Changes

- Add a derived summary ledger for period × container/person and unit (thread, call, task with comments), with short (~16 words) and long (~120 words) text, direct raw-record refs, generation metadata and a fingerprint of all eligible members and their revisions.
- Keep `buildStore` deterministic, model-free and network-free; index the ledger into SQLite/FTS, calculating validity from the same raw snapshot. Retain accessible stale summaries as labelled navigation only. Suppress invalid, revoked, missing-evidence or otherwise unsafe derivatives.
- Add `overview {since, until, container?, person?}` and `search.depth = index | summary | record` to the common read-only tool table. Keep the existing record/transcript path, explicit evidence citation, and direct raw search fallback. No automatic depth router.
- Add versioned evidence bases for source-derived Brain records without changing the existing four kinds or the investigation status contract. Keep evidence identity, host-derived use provenance and independent verification separate.
- Detect changed/missing/unversioned evidence and review-due conditions in the existing Brain lint/tidy lifecycle; do not regenerate or verify Brain records merely because a summary refreshed. Preserve the existing tidy budget and three-attempt rule.
- Test retrieval and accumulated experience independently in a four-arm, paired experiment on approximately 20 real cases, with held-out analogues, changed conditions, raw correction fixtures and independent semantic audits.

## Capabilities

### New Capabilities

- `sources-summaries`: derived summaries, ledger/index, provenance, validity, retrieval and bounded generation.

### Modified Capabilities

- `sources-remote-access`: common tool parity and scoped read-only delivery.
- `host-tools`: session-channel/daemon forwarding parity and project-bound evidence resolution.
- `company-brain`: versioned source basis and targeted evidence review. This capability is defined by the active `company-brain` change at the reviewed main commit; coordinate/archive that change first, or reconcile both deltas explicitly before applying this change.

## Impact

- **Rollout:** bucket 3, `SOURCES_DEPTH=1`, off by default. Off preserves existing source tool schemas/results/prompt, generation and existing Brain behaviour. Brain itself remains always on; laboratory memory isolation is not a production `BRAIN` switch. Owner approval is required for implementation, canary and flag retirement; the outcome gates in `design.md` precede each expansion.
- **Code:** `src/sources/store.ts`, common tool table `snapshot/plain/sources-mcp.mjs`, `src/sources/mcp.ts`, existing source-owner scheduling in `src/pollers.ts`/daemon as applicable, `src/hostrouter.ts`, existing Brain parser/index/store/lint/night/tidy and `src/prompt.ts`, lab runner and `docs/rollout.md`.
- **Data:** derived ledger and SQLite table per existing project/source owner; evidence status in the existing Brain mirror/index. No second database or memory service. Actual deployment topology, data-processing authority and raw/version mapping must be checked before generation is enabled.
- **Non-goals:** embeddings, graph, automatic router, summary-to-memory promotion, cascading summary/Brain dependencies, cross-project sharing, Dream restoration, general semantic verification service, new confirmation UI, or automatically retiring security/policy records. No change to attribution learning, tracker completion semantics or existing deterministic readouts.
