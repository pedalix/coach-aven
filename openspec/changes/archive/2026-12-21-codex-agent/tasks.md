# Tasks

## 1. Configuration

- [x] 1.1 `projects.ts`: `agent` (`claude` | `codex`), refused otherwise and on a host project — `src/projects.test.ts`
- [x] 1.2 `config.ts`: `CODEX_MODEL`, `CODEX_EFFORT`; `docs/configuration.md` — `src/configdocs.test.ts`
- [x] 1.3 `codex.ts`: the credit from `OPENAI_API_KEY` or the auth file — `src/codex.test.ts`

## 2. The session

- [x] 2.1 `agent.ts`: `AgentSession`; `ClaudeSession` implements it — `npm run typecheck`
- [x] 2.2 `codex.ts`: launch line, install command, MCP configuration, step labels, usage delta, `ask_user` — `src/codex.test.ts`
- [x] 2.3 `codexSession.ts`: initialize, login, thread start/resume, turns, cancel, deadlines, tool calls, questions,
  token refresh — `src/codexSession.test.ts`
- [x] 2.4 `tasks.ts`: a Codex project opens a `CodexSession`, installs the pinned CLI, drops the old process on a
  restart, has no memory mirror; `turn.ts` passes the field — `src/tasks.test.ts`, `npm test`
- [x] 2.5 `prompt.ts`: `agent: 'codex'`; a golden for it, Claude's unchanged — `src/prompt.test.ts`

## 3. Documents

- [x] 3.1 `docs/codex.md` (how to turn it on, credit, what part one does not do); `docs/architecture.md` sandbox block;
  the project field in the configuration reference — `src/doclinks.test.ts`
- [x] 3.2 A run of `CodexSession` against the real `codex app-server` 0.179.0 and a scripted model server (by hand,
  recorded in the pull request)
