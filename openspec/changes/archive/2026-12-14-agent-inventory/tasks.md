> **Closed 2026-12-14.** `orch inventory` is built and runs on every installation. The fleet view (4.1 to 4.4) and `--probe` (5.2 to 5.4) were not built: their requirements and tasks moved, word for word, to `control-plane-next`. 6.2 and 6.3 were not ticked: the checks pass in CI, and the inventory was read on the canaries by hand.

## 1. The inventory document

- [x] 1.1 `src/inventory.ts`: the versioned document type and `inventory(registry, state, has, settings)` for
      repositories, git flow, sandbox options and the CLI pin, in registry order — `src/inventory.test.ts` over
      a two-project registry (`npm test`)
- [x] 1.2 MCP entries: kind, URL without query string or user info, header and environment keys, `${…}` names
      with set or unset from the `has` lookup, `literal` for a value without a reference, the gateway route's
      token server with audience or scope and its client pair's presence — tests for each kind and for the
      unset count in the totals
- [x] 1.3 The no-secret test: a registry whose every header, environment value and URL credential carries a
      marker string; assert the marker is in neither the JSON nor the text form
- [x] 1.4 Move the "which servers does the bot register for this project" rule out of `routesFor`
      (`src/hostrouter.ts`) into one exported pure function used by the router and the inventory — the
      router's existing tests pass unchanged, a new test covers a project that declares its own `host` entry
- [x] 1.5 Who can reach a project: workspaces, drive policy per workspace, operators and the everyone rule,
      `messaging.accept`, the people's endpoint switch — tests for no `workspaces` block, a shared project, an
      allow-list workspace and `OPERATOR_CONTROLS` off
- [x] 1.6 Chat-set model and effort with their source, active grants (an expired record is not listed),
      routines with on/off — tests reuse the fixtures of `src/operators.test.ts` and `src/grants.test.ts`
      [provides: inventory.document]
- [x] 1.7 The text table as a pure function over the document, ending with the line that says what the
      inventory does not cover — a golden text in the test

## 2. The command

- [x] 2.1 `src/inventorycli.ts` + registration in `src/cli.ts`: `orch inventory [slug] [--json]`; unknown slug →
      the existing slugs on standard error, status 2; a registry that does not load → the registry's message,
      non-zero — a test drives the action with a temporary installation directory
- [x] 2.2 A test that the command leaves every file of the installation directory byte-identical and, without
      `--probe`, opens no network connection (the config loads with fetch stubbed to throw)
- [x] 2.3 `docs/runtime-config.md`, a section *Inventory*: the command, both forms, an invented two-project
      example, and what "unset" and "literal" mean (`docs/commands.md` is generated from the Home tab's
      cheat-sheet and holds chat commands only) — the documented command runs as written in a
      scratch installation directory

## 3. The loaded-config record

- [x] 3.1 `configFingerprint(registryPath)` in `src/inventory.ts`: SHA-256 over the registry file and
      `projects.d/*.md` in path order — tests: an edited prompt file changes it, a file for an unknown slug
      changes it, the same bytes under another directory give the same value
- [x] 3.2 `configLoaded` in `src/state.ts` with a setter; written at start (`src/chat/root.ts`) and after a
      successful reload with the reloading person (`src/chat/core/operate.ts`) — tests: a failed reload keeps
      the earlier record; the reload's reply text and the registry swap are what they were
      (`src/chat/core/operate.test.ts`)
- [x] 3.3 The document's `config` part: the disk fingerprint, the recorded one, `in-force` / `pending` /
      `unknown`, the time of the recorded load — tests for each state, `unknown` when the state has no record
      [provides: inventory.loaded-config]
- [x] 3.4 A test that a start and a reload with this change write nothing to the state but the record, and
      that the recorded Slack call snapshots are unchanged (`npm test` without `UPDATE_SNAPSHOTS`)

## 4. The fleet view

- [ ] 4.1 `infra/deploy/deploy.sh`: `inventory` — `docker compose exec -T bot … inventory --json`, falling back
      to `docker compose run --rm --no-deps bot inventory --json` when the bot's container is not running; in
      the usage text — verified with `DEPLOY_HOST=localhost` against a scratch compose project
- [ ] 4.2 `src/fleet.ts` (pure): rows from each installation's result — a document, "release has no
      inventory" for the CLI's unknown-command line, or unreachable with the reason; stage order; the checkout
      comparison (`same` / `differs` / `none`); the exit status — `src/fleet.test.ts` with a fake runner for a
      mixed fleet of three
- [ ] 4.3 `fleet` in `src/shipcli.ts` and `package.json`: every staged overlay asked at once with a time limit,
      named slugs limit the set, `--json`, no ship lock taken — a test with the runner seam `readPins` uses,
      including a run while the lock file exists
- [ ] 4.4 `infra/README.md` and `docs/commands.md`: `npm run fleet`, what each column means, that it only reads

## 5. The probe

- [x] 5.1 `src/mcpprobe.ts`: `initialize` → `notifications/initialized` → `tools/list` over streamable HTTP with
      `fetch` injected and a time limit; returns tool names or a reason built from the status, the time-out or
      the error class — `src/mcpprobe.test.ts` with a fake fetch: a JSON answer, an event-stream answer, 401
      with a challenge, a time-out, a body that echoes the authorization header (not in the reason)
- [ ] 5.2 `--probe` in `orch inventory`: every entry with a URL asked at once, headers resolved as
      `buildMcpServers` does, a gateway route's token from `oauthMint` with the project's or the installation's
      pair and kept in memory only; local-command entries marked not probed; tools, the vantage point, the time
      and failed probes in the document and the totals; status 0 with failures — tests with a fake fetch and a
      fake mint, and the marker test of 1.3 extended to probed output
- [ ] 5.3 `--probe` passed through `deploy.sh <slug> inventory` and `npm run fleet`, with the two extra columns —
      `src/fleet.test.ts` for a line with a failed probe; a test that without the flag no probe is requested
- [ ] 5.4 `docs/commands.md` and `infra/gateway/README.md`: the probe beside `check.mjs` — what it shows, that it
      asks from the bot's host, and that a listed tool does not prove the upstream's credential

## 6. Rollout

- [x] 6.1 `docs/rollout.md`: the ledger row — bucket 2, no flag, the tests that prove a start and a reload are
      otherwise unchanged
- [ ] 6.2 `npm run typecheck` and `npm test` pass; `openspec validate agent-inventory --strict` passes
- [ ] 6.3 Canary installation: `orch inventory` there compared by hand with its registry and `.env` names;
      `orch inventory --probe` compared with `check.mjs` on one gateway route; `npm run fleet` shows the canary
      with counts and the other installations as "release has no inventory" — findings fixed before the next
      stage is shipped

## Workflow follow-up

- Archive the change into `openspec/specs/inventory/` after the merge.
- Follow-ups, each its own change when asked for: the inventory in the operator's part of the Home; a write
  path (who may change a project's tools from chat, and how a gateway's config follows).
