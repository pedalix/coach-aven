# Tasks

- [x] 1. The field, its load check and the per-project config: `src/githubaccess.ts` (`githubAuthFieldError`, `projectGitHub`), `ProjectConfig.githubAuth` checked in `src/projects.ts`; `src/githubaccess.test.ts`, `src/projects.test.ts`.
- [x] 2. Every credential the bot holds in `Config.githubCredentials`, the App read beside a token, a bad key a warning (`src/config.ts`); `npm run typecheck`.
- [x] 3. Identity per credential (`ensureGitIdentity`, `gitIdentityOf` in `src/github.ts`); the process-wide bindings removed from `src/gitidentity.ts`; `src/github.test.ts`, `src/gitidentity.test.ts`.
- [x] 4. The session and the sandbox carry the project's identity: `claudeLaunch`/`ClaudeSession` `identity`, `seedGitHubAuth(…, identity)`; `src/claudeSession.test.ts`, `src/project.test.ts`.
- [x] 5. `openChat` takes the project's credential (`githubAuth` from `src/turn.ts`); prompts unchanged without the field: `src/prompt.test.ts` goldens, `src/tasks.wiring.test.ts`.
- [x] 6. The pollers, `/aven status`, `/aven autofix`, `/aven grant`, the tenant sync read with the project's credential (`src/pollers.ts`, `src/chat/core/commands.ts`, `src/chat/core/operate.ts`, `src/sources/run.ts`); `npm test`.
- [x] 7. `orch mirror` uses the App whenever the bot holds one (`src/mirrorjob.ts`); `npm run typecheck`.
- [x] 8. The field in `orch inventory` (`src/inventory.ts`; `src/inventory.test.ts`).
- [x] 9. Documents: `docs/configuration.md`, `docs/runtime-config.md`, `docs/security.md` (`src/configdocs.test.ts`). No chat surface changes, so no Home tab change; no flag, so no row in `docs/rollout.md`.
- [x] 10. After review: every seeding removes gh's accounts and the organisation read token first (`GH_LOGOUT`, `seedGitHubAuth` in `src/project.ts`); `src/project.test.ts` (command order in strict, tolerant and a failed tolerant login; the removal against a two-account `hosts.yml`), and a run of the real `seedGitHubAuth` against gh 2.97.
- [x] 11. After review: the web chat's Node page shows `githubAuth` (`src/chat/web/nodepage.ts`, wording shared with `src/inventory.ts` `githubAuthText`); `src/inventory.test.ts`.
