## Context

See `proposal.md` for the motivation. Read on `main` (`026c1b6`), 2026-12-10:

- **Where the facts are.** A project's definition is `ProjectConfig` (`src/projects.ts`), loaded by
  `loadProjects` from `projects.config.json` and `projects.d/<slug>.md`. What people flip at runtime is in
  `state.json` (`src/state.ts`): `teamAccess`, `operators`, `projectSettings` (model, effort), `grants`,
  `routines`. Credentials are names in the process environment.
- **What already reads them for people.** `/aven access` prints repository and MCP names
  (`accessBlocks`, `src/chat/slack/blocks.ts`). The operator's part of the Home prints model, effort and grants
  (`operatorProject`, `src/operators.ts`). Neither shows where an MCP entry points or which credential it takes.
- **How a credential reference resolves.** `buildMcpServers` (`src/mcp.ts`) replaces `${ENV_NAME}` with the
  environment's value, or with an empty string when the name is not set. A gateway route takes
  `GATEWAY_OAUTH_<SLUG>_ID/_SECRET` or the installation's pair (`src/gwtoken.ts`).
- **Which tools the bot serves.** `createHostRouter().routesFor` (`src/hostrouter.ts`) decides per project:
  `host` (messaging, the bot's history tool) and `sources`, unless the project declares an entry of that name.
- **Where the registry is loaded.** At start (`src/chat/root.ts`) and at a reload (`src/chat/core/operate.ts`),
  which keeps the old registry when the new one does not load.
- **How the ship tooling asks an installation.** `readPins` (`src/shipcli.ts`) runs
  `deploy.sh <slug> pinned` for every staged overlay in parallel with a time limit; `deploy.sh` runs a command
  on the box with `dssh` (directly for `DEPLOY_HOST=localhost`). The image's entry point is the CLI
  (`Dockerfile`), so `docker compose exec -T bot …` reaches every `orch` command with the bot's environment.
- **A CLI that reads the installation without the bot** exists: `orch routines list` (`src/routinescli.ts`).
- **What a gateway decides is not in the bot's files.** A gateway route's allow-list, its targets and the
  upstream credentials live in the gateway's own config on the gateway's host (`infra/gateway/README.md`); the
  bot knows a route's URL and how to get a token for it. A tool no rule allows is neither listed nor callable
  there, so asking the route as the bot shows exactly what the agent gets. `infra/gateway/check.mjs` does that
  by hand for one route and one credential.

## Goals / Non-Goals

**Goals**

- One document per installation that answers "what can each agent reach, and who can reach it", built by pure
  code from what is already on disk.
- The same document is what the text table, the fleet view and any later surface render.
- No new place where a secret can leak.

**Non-Goals**

- Any write path. This change gives the view that a write path would need; it decides nothing about one.
- A chat surface. The document is shaped so the Home's operator part can take it later.
- A store, a service or a listener. The fleet view is a command on the operator's machine.
- Managing a gateway: its routes, rules, targets and credentials stay where they are and are not read. The
  probe sees a gateway only through what it answers.
- Calling a tool, or looking inside sandboxes.

## Decisions

**D1. One pure function builds the document.** `inventory(registry, state, env, settings)` in
`src/inventory.ts` returns the versioned document; the text table is a second pure function over it. The CLI
does the reading (`loadConfig`, `loadProjects`, `new Store()`), exactly as `orch routines list` and
`orch sources` do. *Rejected:* building it inside the running bot and asking the bot over the control
channel — the inventory would then need a running bot, and the fleet view would say nothing about an
installation that is down, which is when the picture is wanted most.

**D2. Presence of an environment name, never its value.** The function receives the environment as a lookup
`(name) => boolean`, not as a map of values, so a value cannot reach the document by mistake. A header or
environment entry is reported by its key and by the `${…}` names inside its value; a value with no reference
is reported as `literal: true` and not copied. URLs lose their query string and user info. A test feeds a
registry whose every value carries a marker string and asserts the marker is absent from both output forms.
*Rejected:* masking values (`sk-…abcd`) — a prefix and a suffix are more than the reader needs and more than a
log should hold.

**D3. The served tools come from the rule the router uses.** The decision "does the bot register `host` and
`sources` for this project" is today inline in `routesFor`. It moves into one exported pure function that both
the router and the inventory call, so the two cannot drift. No behaviour changes: the router's tests stay as
they are.

**D4. "Who can reach" is read, not re-decided.** Workspaces come from `sharingTenants` and `teamProjects`;
the drive policy from `effectiveAccess`; operators from the list in the state plus the driver's configured
names, with the everyone rule when neither names anyone and when `OPERATOR_CONTROLS` is off; accepted senders
from the validated `messaging.accept`. The inventory prints ids as the config holds them (tenant ids, user
ids, e-mail addresses in `accept`): they are the operator's own configuration, shown on the operator's
terminal. Nothing is sent anywhere.

**D5. The loaded-config record lives in the state.** `configLoaded: { fingerprint, at, by? }` in
`state.json`, written by the two places that load the registry. The fingerprint is a SHA-256 over the registry
file and the `projects.d/*.md` files, each as `<relative path>\0<bytes>` in path order — the same function
serves the installation and the ops checkout. *Rejected:* a separate file — the state is already the place for
what the bot records about itself and is backed up as one unit. *Rejected:* fingerprinting the parsed registry —
two files that parse alike would compare equal, and the ops checkout comparison is about files.

**D6. Pending reload has three states, and unknown is not good news.** `in-force`, `pending`, `unknown`.
An installation that has not started since this release has no record: the inventory says `unknown` and the
fleet table shows it as such, never as in force.

**D7. The fleet view runs the installation's own command.** `deploy.sh <slug> inventory` runs
`docker compose exec -T bot <entry point> inventory --json` on the box, and when the bot's container is not
running, `docker compose run --rm --no-deps bot inventory --json`: same image, same `.env`, same files. The
fleet command calls it for every staged overlay like `readPins` does, parses the documents and renders one
table; its planning half (`src/fleet.ts`: rows from documents and failures, the exit status) is pure and
tested with a fake runner, as `src/ship.ts` is. *Rejected:* reading the installation's files over ssh and
computing the inventory on the operator's machine — the checkout's code may be newer or older than the
installation's release, and the environment names are only visible there.

**D8. An older release is told apart from an unreachable host by the CLI's own words.** Every release answers
a command it does not know with `error: unknown command '<name>'` on standard error and status 1
(`unknownCommandText`, `src/chat/drivers.ts`). The fleet view reads that line as "release has no inventory" and
any other failure — ssh, the container, a time-out — as unreachable, with the last line of standard error as
the reason. No version arithmetic.

**D9. The checkout comparison is local.** The fleet view computes the fingerprint of
`infra/<slug>/projects.config.json` and `infra/<slug>/projects.d/` — the directory `deploy.sh export` reads —
and compares it with the `diskFingerprint` the installation's document carries. Three results: `same`,
`differs`, `none` (the checkout holds no registry, as for an installation configured on its box). This is the
check the project-editing skill does by hand before every edit.

**D10. No flag.** Bucket 2: two new commands, one script, one state field nothing else reads. A flag would add
a ledger stage for behaviour nobody can observe without typing the new command.

**D11. The probe asks the route, not the gateway's config.** `src/mcpprobe.ts` does the handshake
`check.mjs` does — `initialize`, `notifications/initialized`, `tools/list` over streamable HTTP, a JSON answer
or an event stream — with `fetch` injected, a time limit per entry and all entries at once. Headers are
resolved as `buildMcpServers` resolves them; a gateway route's token comes from `oauthMint` with the pair
`resolveOAuthCredentials` picks, held in memory for the one request. Only tool names are kept: descriptions,
schemas and a server's instructions are an upstream's text and can be long. *Rejected:* parsing the gateway's
config for its rules — it lives on another host in a format that moves between gateway releases, and the rules
are expressions whose effect depends on the caller; the answer to "what does this agent get" is what the route
says. *Rejected:* probing from inside the project's sandbox — the truest vantage point, but it needs a running
container per project and wakes every sandbox of the fleet for a read-out.

**D12. The probe says what it does not prove.** It runs on the bot's host, and an entry's URL has to be
reachable from the sandbox, not from there: a failure reads "no answer from the bot's host", never "broken".
A listed tool proves the route and the bot's credential, not the upstream's own credential — a server may list
its tools to anyone and refuse the call (`check.mjs` says the same). The text form carries both sentences
once, under the table.

## Risks / Trade-offs

- **The inventory can be read as "what the agent can do", and it is "what the agent is configured with".** A
  tool the agent installed in its sandbox, a login it made there, or a tool the gateway allows on a route are
  not in it. → The text form's last line says what it covers; the proposal names both gaps as follow-ups.
- **The CLI's environment is not the bot's when run outside the container.** A reference can show as unset
  because the shell has no `.env` loaded. → The CLI loads the installation's `.env` the way every `orch`
  command does (`loadConfig`), and the fleet path always runs inside the bot's container.
- **`docker compose run` on a box whose bot is down starts a short-lived container.** → `--no-deps --rm`, the
  command exits in a second and holds no lock; a host with too little memory for a second container shows as
  a failure line, which is the truth.
- **Ids and e-mail addresses in terminal output and in `--json` files.** → The operator's own data; the docs
  say not to paste the JSON form into a public place, and nothing in this change sends it anywhere.
- **The fleet view sees only installations with an overlay in the checkout and SSH to their box.** A node on
  someone else's machine is invisible to it. → Accepted for this change: the document is the contract, and
  the link between installations (block 3 of `docs/control-plane.md`) replaces the transport, not the
  document.
- **A probe mints a token outside the bot's cache.** One extra client-credentials request per gateway route
  and run. → Only with `--probe`; the docs say it is a look, not something to schedule every minute.
- **A probe's failure reason could carry what a server echoed.** → The reason is built from the HTTP status,
  the time-out or the mint's own error class, never from a response body; the no-secret test covers it.
- **Schema drift between releases in one fleet.** → The document carries `schema`; the fleet view renders the
  fields it knows and prints the schema number beside an installation whose number is higher than its own.

## Migration Plan

1. Merge: nothing changes for any installation until it restarts on this release; then its state gains the
   loaded-config record.
2. Canary installation: `orch inventory` there, compared by hand with its config; `npm run fleet` from the
   operator's checkout shows the canary with counts and every other installation as "release has no
   inventory".
3. As `ship` moves each stage to the release, its line fills in. No step is needed per installation.
4. Rollback: an earlier release ignores the state field; the commands are gone with the release.

## Open Questions

- Whether the fleet table should also carry the day's turn count or cost per installation. It can be added
  from the usage log without changing the document's existing fields; left until the table has been used.
