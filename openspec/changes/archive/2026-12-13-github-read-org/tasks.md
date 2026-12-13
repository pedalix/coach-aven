# Tasks

- [x] 1. `githubReadOrg` in the projects configuration, checked at load (`src/projects.ts`; `src/projects.test.ts`).
- [x] 2. The read-only token over the organisation (`getOrgReadToken`, `readOnlyPermissions` in `src/github.ts`; `src/github.test.ts`).
- [x] 3. The token written before every turn, a failure reported and survived (`seedOrgRead` in `src/tasks.ts`, `seedGitHubReadToken` in `src/project.ts`; `src/tasks.wiring.test.ts`).
- [x] 4. The field in `orch inventory` (`src/inventory.ts`; `src/inventory.test.ts`).
- [x] 5. Documents: `docs/configuration.md`, `docs/runtime-config.md`, `docs/security.md`, `docs/multitenancy.md`. No chat surface changes, so no Home tab change; no flag, so no row in `docs/rollout.md`.
