# Proposal

## Why

The YouTrack source pulls every configured project in one pass under ONE cursor per account. When a configured project disappears from YouTrack (deleted, renamed, the token loses access), the query for it answers 400 and the whole pass fails: every project after it in the list stops arriving, the cursor freezes, and — because a failing source backs off its whole project — every other source of that project (mail, chat, calendars) is pulled every two hours instead of every interval. A home tenant ran like this for a week before anyone noticed. The same single cursor means a project added to the config later only gets issues updated after the others' cursor, never its own history.

## What Changes

- YouTrack pulls each configured project as its own tracker scope — cursor and raw file under `raw/youtrack/<host>/<project>/` — exactly as Wrike already does for folders (`TrackerRun.scope`). A project added later starts at `since`; one project's failure no longer stops the rest.
- Before the projects, one call (`GET /api/admin/projects`) asks which projects the token can see. A configured project YouTrack does not list, or an archived one, is skipped with a log line and is not a failure: the source stays ok and keeps its interval. Its cursor stays, so the project catches up when it comes back. If the list itself cannot be read, every configured project is tried, as before.
- The store keeps the newest state of a tracker task whatever the order it reads raw files in: a line replaces the stored row only when its `updated` is not older. A full rebuild reads files sorted by path, and the old account-level `tasks.jsonl` sorts AFTER the new per-project directories — without this rule a rebuild would put back the pre-move state of every issue.
- The Wrike puller's summary merge moves to the shared tracker writer (`mergeTrackerSummaries`) and serves both.

Out of scope: an alert when a configured project disappears (the skip is a log line each pass); the general rule that any persistent non-reauth failure of one source backs off all of a project's sources and never reaches the alert channel (`src/sources/sync.ts`) — a separate change; discovering projects that are not in the config; Jira and Asana (they have no project list in their config).

## Capabilities

### New Capabilities
- `sources-youtrack`: YouTrack projects as a tracker source — per-project cursors, skipping projects the token cannot see, the store keeping a task's newest state.

### Modified Capabilities
- (none)

## Impact

- `src/sources/youtrack/pull.ts`, `src/sources/trackers/writer.ts` (`mergeTrackerSummaries`), `src/sources/wrike/pull.ts` (uses it), `src/sources/store.ts` (the task upsert's `WHERE`), tests, `docs/sources.md`.
- **Rollout bucket 1 — bug fix, ungated.** No flag, no ledger row. What every installation with a `youtrack` block sees after the deploy: the first pass pulls each project once from `since` (the per-project cursors do not exist yet; the old account-level cursor and raw file stay where they are and are no longer written). That is one backfill of the configured projects — paced at 5 requests/s, unchanged lines deduplicated by the store — after which each pass is incremental again. A configured project the token cannot see stops failing the source. Installations without a `youtrack` block see no change; for the other trackers the store rule changes nothing while their files are read in append order (one file per account or per scope).
- Rollback: the previous image. Its puller resumes at the old account-level cursor (frozen at the deploy) and appends to the old account-level file again; the per-project files stay on disk and in the store.
