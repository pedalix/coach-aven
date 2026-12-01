# Proposal

## Why

The sources poller (the bot's, and the same ticker in the sources daemon) backs off a project's WHOLE pass whenever any kind fails with an error that is not re-auth: 15 → 30 → 60 → 120 minutes. So one broken source — a tracker answering 400 for a project that no longer exists — makes every other source of the project (mail, chat, calendars) arrive every two hours instead of every interval. And only re-auth reaches the operator's alert channel: a kind that fails for any other reason is a log line and a counter in the sync state. An installation ran 25 days like this — one tracker broken, everything else slowed to the backoff cap — and nobody was told.

## What Changes

- The backoff grows only when the pass fails as a whole: it threw, or every kind it tried failed (no network, a dead host). One kind failing while others work slows nobody; it is tried again every pass. A pass in which any kind works resets the backoff.
- The sync state records each kind failing on its own (`failing`: since when, passes in a row, the first error line, whether the operator was told). The kind's next ok clears it; a kind that turns re-auth leaves it for the re-auth path; a kind no longer configured drops out.
- After a kind has failed for an hour the operator gets ONE alert naming the kind, how long, how many passes and the error; when it reports ok again, one line says it recovered. The "told" mark lives in the state, so a restart does not repeat the alert. The daemon's alerts already reach the bot's alert channel through its status, so nothing new is wired.
- The sources status line shows `| failing: <kind> (<how long>)`.

Out of scope: a per-kind retry schedule (a broken kind costs one failing request set per pass; the HTTP client already honours `Retry-After` and retries 5xx); alerting on a slow or empty source that reports ok; a different threshold per kind or per installation (one constant, an hour).

## Capabilities

### New Capabilities
- `sources-poller`: when a project's sources pass is due again after failures, and what the operator hears about a source that keeps failing.

### Modified Capabilities
- (none — `sources-daemon` says the daemon runs "the ticker semantics of the bot's poller", which this capability now states)

## Impact

- `src/sources/sync.ts` (`applyRun`, `failingNotices`, `durationText`, the ticker, `statusLine`), `src/sources/sync.test.ts`, `docs/sources.md`.
- **Rollout bucket 1 — bug fix, ungated.** No flag, no ledger row, no Slack surface change (the status line gains a suffix only while a kind fails). What changes for an installation: a project with one broken source keeps its interval for the others; the operator's alert channel gets one line after an hour of a source failing and one on its recovery. A source that already fails at the deploy is reported an hour later, once — on the home and prod installations every source was ok on 2026-11-30. Sync state written before has no `failing` and reads as none.
- Rollback: the previous image; it ignores `failing` in the state and backs off as before.
