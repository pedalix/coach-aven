# Tasks

## 1. Scheduler

- [x] 1.1 (2026-11-30) `applyRun`: the backoff grows only for a pass that threw or in which every non-re-auth kind failed, resets when any worked; `failing` per kind (since, passes, first error line, the told mark), cleared by ok or re-auth, dropped for a kind no longer planned. Verify with `src/sources/sync.test.ts` — "does not slow the pass", "every kind failing still backs off", "a kind that turns re-auth or leaves the config"; the existing backoff and re-auth tests pass unchanged.
- [x] 1.2 (2026-11-30) `failingNotices` (one notice after `FAILING_ALERT_MS`, none again, one recovery for an alerted kind that reports ok, none for a short hiccup or a kind that turned re-auth) and `durationText`; the ticker writes the marked state, then alerts. Verify with `src/sources/sync.test.ts` — the notices tests and the ticker test (a pass every 15 minutes while one kind fails, one alert after an hour, one on recovery).
- [x] 1.3 (2026-11-30) `statusLine` names failing kinds and for how long; facts written before read as no failing kinds. Verify with the status-line test.

## 2. Docs, rollout, checks

- [x] 2.1 (2026-11-30) `docs/sources.md` → *Poller* (cadence, one kind failing, one surface down, daemon alerts) and the `sources_sync` example. Verify with `src/doclinks.test.ts`.
- [x] 2.2 (2026-11-30) No ledger row: bucket 1, no flag. No Slack surface change (no new command or button), so no Home tab update.
- [x] 2.3 (2026-11-30) `npm run typecheck`, `npm test`, `openspec validate sources-failing-kind --strict`, the public guard with the private list. Verify: all green.
- [x] 2.4 (2026-11-30: home's first pass on sha-fd68c8a reset the backoff 62 → 0 while a DNS blip put slack and msgraph in `failing` alone; the next pass had no failed kind; prod's first pass on v0.62.2 — `failing` {}, backoff 301 → 0, first all-ok pass since 11-05. Read from the `sources_sync` fact the status line is built from.) Canary: after the deploy the home tenant's `/aven status` shows no `failing` suffix while its sources are ok.
