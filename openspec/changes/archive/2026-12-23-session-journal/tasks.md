# Tasks

## 1. The journal

- [x] 1.1 `src/sessionjournal.ts`: the tail script and its parser, the copy (append, whole copy, whole lines, the limit), the put-back, the 90-day removal — `sessionjournal.test.ts`, the script run with `sh`
- [x] 1.2 `src/paths.ts`: `sessions/`; `.gitignore`

## 2. The wiring

- [x] 2.1 `src/tasks.ts`: `mirrorTranscript` on a Claude session in a container; the put-back before `--resume`
- [x] 2.2 `src/turn.ts`: the copy after the answer, beside the memory mirror
- [x] 2.3 `src/tasks.ts`: a session reopening in a container without the checkout prepares the project again — `tasks.journal.test.ts`

## 3. The whole

- [x] 3.1 `docs/memory.md` (the session journal), `docs/sandbox-drivers.md` (what a new container keeps and loses), `docs/security.md` (retention)
- [x] 3.2 `npm run typecheck` and `npm test` pass
- [x] 3.3 `openspec validate session-journal --strict`; after the archive `openspec validate session-journal --type spec --strict`
- [x] 3.4 On a preview stand: the copy equals the sandbox's file (digest); the container removed, then the next message in the thread recalls a word given before — after a restart of the bot, and with the bot running throughout; no "lost the previous session context" in either

## Workflow follow-up

- The change is archived in this pull request before the merge.
