# Design

## Context

`src/sources/sync.ts` is the poller's pure core: `planPull` (which kinds are due), `applyRun` (fold a pass's summaries into the `sources_sync` fact), `statusLine`, and `createSourcesTicker`, which the bot (`pollers.ts`, alerts via `alertOps`) and the sources daemon (`daemon.ts`, alerts into its status, passed on by the bot's minute watcher) both run. Before this change `applyRun` raised `consecutiveFailures` — the project-wide backoff factor — for any pass with a non-re-auth failure, and the ticker alerted only on re-auth. See proposal.md.

## Decisions

- **Backoff for whole-pass failures only.** `consecutiveFailures` grows when the pass threw or every non-re-auth kind it tried failed; it resets when any such kind worked; a pass that tried only re-auth kinds leaves it alone (as before). This keeps the backoff for what it was meant for — transient trouble that hits everything (no network, a dead host) — and stops a single broken kind from slowing the healthy ones. Alternative: a backoff per kind (its own next-due time) — more state and a second schedule for saving one failing request set per pass; the HTTP client already waits on `Retry-After` and retries 5xx.
- **`failing` in the sync state, keyed by kind.** `{since, passes, error, alerted?}`: `since` keeps the first failure of the streak, `error` the first line of the latest error cut to 200 characters (enough for an alert, not a dump). A kind's ok or re-auth summary removes it; an entry whose kind was not planned in a pass that ran goes too — a failing kind is planned every pass, so "not planned" means "no longer configured". A pass that threw keeps the entries (it learned nothing about them). Old facts without the field read as `{}` (`fromFact` spreads the empty state).
- **The alert decision is a pure function.** `failingNotices(slug, prev, next, now)` returns the notices and the state with `alerted` set; the ticker writes that state, then alerts. The mark is in the persisted state, not in a map in memory like the re-auth dedupe — a daemon restart (every deploy) would otherwise repeat the alert. Recovery is reported only for an alerted kind whose latest summary is ok, so a kind that turned re-auth gets the re-auth alert instead.
- **One hour, one constant.** `FAILING_ALERT_MS`: four intervals at the default 15 minutes (the alert comes with the fifth failing pass), long enough to ride out a provider's bad quarter hour. Not configurable — no installation has asked.
- **Duration, not a clock time, in the texts.** The ticker has no time zone, and "for 3 h 5 min" / "for 6 d" reads the same in every channel; the status line uses the same `durationText`.

## Risks / Trade-offs

- [A persistently broken kind is now tried every pass instead of every two hours] → one failing request set per pass; a rate-limited API answers 429 and the client waits as it says.
- [The alert carries the first error line, which can name a host or an account] → the same exposure as the re-auth and auth-check alerts that already go to the operator channel; the trackers' HTTP errors drop query strings, and the line is cut to 200 characters.
