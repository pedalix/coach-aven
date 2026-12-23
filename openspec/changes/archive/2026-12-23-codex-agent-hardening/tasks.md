# Tasks

## 1. The login

- [x] 1.1 `src/codex.ts`: the renewal request of a login file (issuer and client id from `oauth_provenance`, else the defaults), the merge of its answer into the file, the reading of a failure (final or passing, in words), the login command of a file path; the no-credit and no-login errors name that command — `src/codex.test.ts`
- [x] 1.2 `src/codexlogin.ts`: renew a login file (read, post, write beside and rename, mode 600), one renewal at a time per file, a file renewed under a minute ago used as it is; fetch and the file system injected — `src/codexlogin.test.ts`
- [x] 1.3 `src/codexSession.ts`: `account/chatgptAuthTokens/refresh` answered through the renewal; a failed one answered with an error and kept as the turn's reason; an API-key session answers "no login to renew" — `src/codexSession.test.ts`
- [x] 1.4 `src/tasks.ts`: the Codex session gets the renewal of the installation's login file — `npm run typecheck`

## 2. The thread

- [x] 2.1 `src/codex.ts` `codexThreadConfig`: `mcp_servers` with `features.apps` and `features.plugins` off; used by `thread/start` and `thread/resume` — `src/codex.test.ts`, `src/codexSession.test.ts`
- [x] 2.2 `initialize` opts out of the notifications the session never reads — `src/codexSession.test.ts`
- [x] 2.3 A failed turn's text: a usage limit (credit kind, the reset from the last `account/rateLimits/updated`), a refused login (the kept renewal reason, the login command) — `src/codex.test.ts`, `src/codexSession.test.ts`

## 3. A restart

- [x] 3.1 `src/codex.ts` `readCodexSnapshot`: thread id, token totals, the turn in progress or the last result, unanswered tool calls and refresh, the highest request id — `src/codex.test.ts` over a recorded process output (`src/fixtures/codex/`)
- [x] 3.2 `src/codexSession.ts`: open by reattaching (the snapshot, then the stream past it), `adoptInflight` (the finished result, or the running turn with deadlines and cancel; unanswered calls served, `ask_user` told to decide) — `src/codexSession.test.ts`
- [x] 3.3 `src/tasks.ts`: a Codex project reattaches to its `codex-sess-` process and falls back to a new process when it is gone; a Claude process left by a project that changed agents is still ended — `src/tasks.test.ts` or `src/codexSession.test.ts`, whichever holds the open path's tests

## 4. Model and effort

- [x] 4.1 `src/codex.ts` the model names and effort levels; `src/operators.ts` the accepted values per agent, a stored value of the other agent not in force — `src/operators.test.ts`
- [x] 4.2 The command, the menus and their checks take the project's agent; a Codex session starts with the value in force (`src/tasks.ts`); the inventory shows it — `src/chat/core/*.test.ts`, `src/inventory.test.ts`
- [x] 4.3 The Home tab (`src/chat/slack/blocks.ts`) and the Teams, web and WhatsApp lists say that a Codex project takes Codex's names — their tests and snapshots (`UPDATE_SNAPSHOTS=1` on purpose)

## 5. Documents and the whole

- [x] 5.1 `docs/codex.md`: the login (its own Codex home, renewed by the bot, the login command), no account tools, the restart, model and effort, the shortened "not yet" list — read against the code
- [x] 5.2 `npm run typecheck` and `npm test` pass
- [x] 5.3 On the laptop's Codex project through `npm run preview` or after the canary ship: a refused token renewed inside a turn, the tool list without the account's apps, a restart in the middle of a turn, ✖ Cancel, a question's buttons — the results in the pull request's description
- [x] 5.4 `openspec validate codex-agent-hardening --strict`; after the archive `openspec validate codex-agent --type spec --strict` and `openspec validate operator-controls --type spec --strict`

## Workflow follow-up

- The change is archived in this pull request (`/openspec-archive-change`) before the merge.
