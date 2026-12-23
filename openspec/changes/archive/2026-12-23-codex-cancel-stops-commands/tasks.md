# Tasks

## 1. The session

- [x] 1.1 `src/codexSession.ts`: a turn that ends canceled (the interrupted turn's end, or the grace period after the interrupt) retires the conversation's process and settles once the sandbox session is deleted or the process ended, whichever is first — `src/codexSession.test.ts`
- [x] 1.2 `src/tasks.ts`, `src/turn.ts`: a Codex session's thread id goes to the chat record at the open — `src/tasks.codex.test.ts`
- [x] 1.3 `docs/codex.md`: what ✖ Cancel does on a Codex turn — read against the code

## 2. The whole

- [x] 2.1 `npm run typecheck` and `npm test` pass
- [x] 2.2 On a preview stand: a turn running `sleep 300` is canceled and the process is gone from the sandbox; the next message in the thread recalls a word given before the cancel, also when the canceled turn was the conversation's first and the bot restarted in between — the result in the pull request's description
- [x] 2.3 `openspec validate codex-cancel-stops-commands --strict`; after the archive `openspec validate codex-agent --type spec --strict`

## Workflow follow-up

- The change is archived in this pull request before the merge.
