# Tasks

## 1. Puller

- [x] 1.1 (2026-11-30) `src/sources/youtrack/pull.ts`: `youtrackProjects` (the project list, paged), `fetchYoutrackProject` (one project), `pullYoutrackWith` (one `runTrackerPull` per project with `scope`, skips for unlisted and archived projects, every project tried when the list fails). Verify with `src/sources/youtrack/pull.test.ts`: per-project cursors and `since` for a later project; a project no longer listed skipped without error, its cursor kept, resumed when listed again; archived skipped and case-insensitive matching; list unreadable → all tried, an unknown project failing alone; dead token → re-auth, no cursor.
- [x] 1.2 (2026-11-30) `mergeTrackerSummaries` in `src/sources/trackers/writer.ts`, used by the Wrike and YouTrack pullers. Verify with `src/sources/wrike/pull.test.ts` unchanged.

## 2. Store

- [x] 2.1 (2026-11-30) `src/sources/store.ts`: the task upsert replaces a row only when the line's `updated` is not older. Verify with `src/sources/tasks-store.test.ts` (a stale line in a file read later does not overwrite; a same-stamp later line does) — the test fails without the `WHERE`.

## 3. Docs, rollout, checks

- [x] 3.1 (2026-11-30) `docs/sources.md`: the raw layout and the YouTrack row (per-project directories, skipped projects). Verify with `src/doclinks.test.ts`.
- [x] 3.2 (2026-11-30) No ledger row: bucket 1, no flag. No Slack surface changes, so no Home tab update.
- [x] 3.3 (2026-11-30) `npm run typecheck`, `npm test`, `openspec validate youtrack-per-project --strict`, the public guard. Verify: all green.
- [x] 3.4 (2026-11-30) Live read-only pass against a real YouTrack Cloud account with a temp outDir (deleted afterwards): the project list read, a configured project the account no longer has skipped, the source ok, the projects after it pulled.
- [x] 3.5 (2026-11-30: home on sha-b88fa36 — one `<host>/<project>` line per project, the gone project skipped, youtrack ok; prod on v0.62.1 — two gone projects skipped, 1299 records, 131 task states new to the store) Canary: after the deploy, the home tenant's first pass shows one `<host>/<project>` line per project and the skip line for a project the token cannot see, and the `sources` status is ok.
