## 1. The functions

- [x] 1.1 `src/fleet.ts`: the two lists of functions over what comes in (the overlays, a command runner, a ship's
      run). `where`, `plan` and `status` build the checkout's own command lines; arguments are checked as shapes, and
      an installation the checkout lacks is refused naming those it has. `src/fleet.test.ts`: *where is the
      checkout's own where…*, *plan is ship --plan…*, *an installation the checkout does not hold…*, *a ref that is
      neither a pull request nor a commit…*
- [x] 1.2 The split by the overlay's `CANARY` mark: `/fleet/mcp`'s `ship` refuses a release stage and names the
      release server, reading the mark at each call, and refuses a release version (a ship that names one tags and
      publishes it); `/release/mcp`'s `ship` takes any installation and any version. Tests *the fleet ship starts a
      ship of canaries…*, *the fleet ship refuses a release stage…*, *the fleet ship takes a commit's image and
      refuses a release version…*, *the canary mark is read at each call…*, *the release ship starts a ship of any
      installations…*
- [x] 1.3 A ship's run in three files (`shipRuns`) and `progress`: started, running, ended with a status, ended
      without one, a second start refused, a server started anew reading the same run, a run from before the
      machine's start, a file that is not ours. Tests *a ship's run…*, *a ship that cannot be started…*, *a run from
      before the machine started…*, *a run file that is not one of ours…*, *progress…*
- [x] 1.4 `logs`: the count, `since`, and `grep` as a child `grep -E -i` under a limit of its own. Tests *status and
      logs go through deploy.sh…*, *logs with a pattern…*, *logs: no line matches…*, *logs refuses what it cannot
      read…*
- [x] 1.5 What goes back: colour codes out, token-shaped strings redacted in the exact mode, the end kept; a failed
      command is an answer, an ended one the tool's error. Tests *what goes back…*, *a command that fails…*
- [x] 1.6 `check_names` over `scripts/public-guard.sh --text`: clean, the line numbers, no list, a guard that
      failed (nothing checked, its words to the journal only). Tests *check_names: clean…* and *check_names: a guard
      that failed…*
- [x] 1.7 The HTTP handler: the path picks the server, the bearer comes first, 404 elsewhere. Tests *the path picks
      the server…* and *the bot's own client lists and calls both servers over a real listener* (through
      `src/mcpprobe.ts`)

## 2. The machine's side

- [x] 2.1 `src/fleetcli.ts` and `npm run fleet` (`package.json`): the listener; a waited command in a process group
      of its own, ended with what it started at its limit; a ship started in a session of its own, its lines and its
      exit status in the files; no start without overlays or without `FLEET_TOKEN`. `src/fleetcli.test.ts`, with
      real processes and the machine's own `grep`
- [x] 2.2 `infra/deploy/deploy.sh`: `logs [-f] [--since <duration>] [--tail <lines>]`, its values checked before
      anything reaches the box, the command without options as it was. Test *logs: the last 100 lines as before…* in
      `src/chat/teams/deploy.test.ts`
- [x] 2.3 A try from the worktree against one real canary overlay, through the bot's own MCP client: every function
      once, and a ship that `ship` itself refuses (a commit that is none), started and then reported by `progress`
      with exit status 1. Nothing was deployed

## 3. Documents

- [x] 3.1 `infra/deploy/README.md` (*The same commands as tools*, the `logs` row), `docs/configuration.md`
      (`FLEET_TOKEN`, `PUBLIC_GUARD_LIST`), `docs/runtime-config.md`, `docs/security.md`, `CLAUDE.md`, the `ship`
      skill. `src/configdocs.test.ts` and `src/doclinks.test.ts`
- [x] 3.2 `npm run typecheck`, `npm test`, `openspec validate fleet-tools --strict`, and after the archive
      `openspec validate fleet-tools --type spec --strict`
