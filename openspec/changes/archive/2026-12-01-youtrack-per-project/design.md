# Design

## Context

The tracker family shares `trackers/writer.ts` (`runTrackerPull`: cursor on `updated` − 5 min, scrub at write, byte-identical rows not re-appended, cursor moves only on success). Wrike already pulls scope by scope (`TrackerRun.scope`: files and cursor under `<account>/<scope>/`); YouTrack ran all its projects inside one `fetchUpdated` under one account cursor, so the first failing project threw out of the generator and ended the pass. The daemon's scheduler (`sources/sync.ts`) backs off a project's whole pass while any of its sources keeps failing, which turned one bad project into slow mail and chat. See proposal.md.

## Decisions

- **Per-project scope, the Wrike way.** One `runTrackerPull` per configured project with `scope: <project>`; the summaries merge with `mergeTrackerSummaries` (moved from the Wrike puller to the writer). Alternative: catch the error per project inside the one generator — the pass would go on, but a project added later would still inherit the others' cursor, and one project's error would still freeze every project's cursor.
- **Ask the project list, don't parse the error.** `GET /api/admin/projects?fields=shortName,archived` (paged by 500) returns the projects the token's user can read. A configured project missing from it, or archived, is skipped before any query. Alternative: read the 400's `error_children` ("The value … isn't used for the project field") — that is message text, not a contract. Matching is case-insensitive, so a config written in lower case is not mistaken for a missing project.
- **A skip is not a failure.** The skipped project adds no error and no count, so the source stays ok and the scheduler keeps the project's interval. The log line repeats each pass — the nudge to clean the config. An alert for it is out of scope (see proposal).
- **List unreadable → try them all.** A token that may query issues but not list projects (not seen, but not ruled out on every installation) must not lose the source: on any error from the list call the puller queries every configured project, and a dead token then reports re-auth per project, as before.
- **No cursor migration.** The per-project directories start without a cursor, so the first pass after the deploy backfills each project from `since` once; the old account-level `cursor.json` and `tasks.jsonl` stay and are no longer written. Alternative: seed each project's cursor from the old account cursor — it would also seed projects the old cursor never covered (the bug this change fixes) and needs code that runs once.
- **Newest state wins in the store.** The task upsert gains `WHERE excluded.updated >= tasks.updated`. A rebuild reads raw files sorted by path, and `<host>/tasks.jsonl` sorts after `<host>/<PROJECT>/` (upper-case letters before `t`), so without it the old file's stale lines would overwrite the backfilled ones on the next schema rebuild. `>=` keeps a same-stamp later line winning (re-scrubbed text); a tombstone's empty `updated` never blocks a revival. For every other tracker the rule changes nothing while one file per account or scope is read in append order.

## Risks / Trade-offs

- [The first pass after the deploy re-reads every project from `since`] → paced at 5 requests/s; unchanged lines are deduplicated by the store's line hash; one pass.
- [A project that is skipped for good keeps logging every pass] → intended: the config should drop it.
