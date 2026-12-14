# Tasks

Moved from the six changes closed on 2026-12-14, each with the number it had there. None is approved for
building; a part that is built leaves this change with its requirements.

## 1. One picture

- [ ] 1.1 `infra/deploy/deploy.sh`: `inventory` — `docker compose exec -T bot … inventory --json`, falling back
      to `docker compose run --rm --no-deps bot inventory --json` when the bot's container is not running; in
      the usage text — verified with `DEPLOY_HOST=localhost` against a scratch compose project
      (was `agent-inventory` 4.1)
- [ ] 1.2 `src/fleet.ts` (pure): rows from each installation's result — a document, "release has no
      inventory" for the CLI's unknown-command line, or unreachable with the reason; stage order; the checkout
      comparison (`same` / `differs` / `none`); the exit status — `src/fleet.test.ts` with a fake runner for a
      mixed fleet of three
      (was `agent-inventory` 4.2)
- [ ] 1.3 `fleet` in `src/shipcli.ts` and `package.json`: every staged overlay asked at once with a time limit,
      named slugs limit the set, `--json`, no ship lock taken — a test with the runner seam `readPins` uses,
      including a run while the lock file exists
      (was `agent-inventory` 4.3)
- [ ] 1.4 `infra/README.md` and `docs/commands.md`: `npm run fleet`, what each column means, that it only reads
      (was `agent-inventory` 4.4)
- [ ] 1.5 `--probe` in `orch inventory`: every entry with a URL asked at once, headers resolved as
      `buildMcpServers` does, a gateway route's token from `oauthMint` with the project's or the installation's
      pair and kept in memory only; local-command entries marked not probed; tools, the vantage point, the time
      and failed probes in the document and the totals; status 0 with failures — tests with a fake fetch and a
      fake mint, and the marker test of 1.3 extended to probed output
      (was `agent-inventory` 5.2)
- [ ] 1.6 `--probe` passed through `deploy.sh <slug> inventory` and `npm run fleet`, with the two extra columns —
      `src/fleet.test.ts` for a line with a failed probe; a test that without the flag no probe is requested
      (was `agent-inventory` 5.3)
- [ ] 1.7 `docs/commands.md` and `infra/gateway/README.md`: the probe beside `check.mjs` — what it shows, that it
      asks from the bot's host, and that a listed tool does not prove the upstream's credential
      (was `agent-inventory` 5.4)
- [ ] 1.8 Add `aven inventory --org [<organisation>]`: this node's inventory, then a `see` of each
  member node's context at once (30 s each), one table with a reason for every node that gave none;
  verify in a new `src/picture.test.ts` with the scenarios of *The picture across the
  organisation*.
      (was `node-login` 7.2)
- [ ] 1.9 Document asks from afar and the picture in `docs/hub.md`, naming the two
  `agent-inventory` requirements the picture supersedes inside an organisation; verify with
  `src/doclinks.test.ts`.
      (was `node-login` 7.4)
- [ ] 1.10 `aven inventory --org`: ask each member node what it opens in the same round as the picture, the
      question sealed by the link's sending side as in 3.3 (`node-login` 5.2), and show it on its line. Done when
      the picture's test has *The picture across the organisation*
      (was `shared-tools` 5.2)
- [ ] 1.11 The inventory's "who can reach it" read from the table, owners and sources included. Done when: the
      inventory's tests over a registry with a written rule and a revoked derived one
      (was `session-authority` 8.3)

## 2. One decider

- [ ] 2.1 The check beside each gate (design D2, step 1): at the operator, viewer and drive levels
      (`src/chat/core/commands.ts`), `createActorGate`, `cleared` and `accepted`/`acceptsWho`, `allowed` over
      `derive` runs after the gate, the gate's answer stands, and a difference writes one `rules differ` log line
      (gate, verb, thing, both answers, no text); the ledger row `rules` in `docs/rollout.md` with its three stages:
      "1 beside the gates, no flag; watch: `rules differ` lines; one release on the canary and one on production
      without one. 2 the gates call the check, no flag. 3 `RULES=1`, canary first". Tests: a forced difference logs
      one line and changes no answer; every existing test and Slack call snapshot unchanged
      (was `session-authority` 2.3)
- [ ] 2.2 `src/chat/core/commands.ts`: the viewer, drive and operator levels ask `see project`, `open project` and
      `change` or `see` on `node` (design D9); every reply text unchanged. Done when:
      `src/chat/core/commands.test.ts` passes unchanged
      (was `session-authority` 7.1)
- [ ] 2.3 `src/chat/core/gates.ts`, `src/chat/core/messages.ts`, `cleared` in `src/chat/core/interactions.ts`: `open
      project` for a new conversation, `write session` for a reply or a button; denial texts unchanged. Done when:
      existing tests pass and `npm test` without `UPDATE_SNAPSHOTS` leaves the Slack call snapshots unchanged
      (was `session-authority` 7.2)
- [ ] 2.4 `src/messaging/service.ts`: `accepted` and `acceptsWho` ask `open project`; the `rules differ` line is
      removed and the ledger row marks stage 2. The tools and grants gates stay the sources of their derived rules;
      their calls meet the check with `RULES=1` (5.1). Done when: the agent-messaging and agent-mcp-endpoint tests
      pass unchanged
      (was `session-authority` 7.3)
- [ ] 2.5 In `src/messaging/service.ts`, check each message of a task between member nodes as an `open`
  of the target project for the owner of the asking conversation, with block 3's check instead of
  the accept list; depth, skills and budget unchanged; verify in `src/messaging/service.test.ts`
  (`shop` opened, `caldora` refused until its rule, `write` refused, paired installations decided
  as today).
      (was `node-login` 8.1)

## 3. People across nodes

- [ ] 3.1 `Facts.validSignIns` and `Facts.peer` from the verifier, for a person who signed in from the chat and for the
      machine's own chat person too; an ask in no organisation's name keeps today's pinned peers. Tests: `otherOrganisationTest` and `notAMemberTest` on real
      proofs
      (was `session-authority` 8.1)
- [ ] 3.2 Bring a sign-in's code back to the command: the loopback address; else the hub's page, on
  the command's own connection when no bot took its request within 5 s, and through the bot
  otherwise (a `signin` frame whose state the bot did not issue goes to the request that names that
  state, and to nothing else); verify in `src/aven.test.ts` over a fake hub (no bot, a bot, a state
  nobody waits for dropped).
      (was `node-login` 6.5)
- [ ] 3.3 Send block 3's commands about a thing of another node (`<kind>:<node>/<name>`) as an ask, from the chat
  (`src/chat/core/commands.ts`) and the command line (through `control/`, `--org`, `--as`), only for
  an asker the node can prove; a rule that names a session or a project of a node with no row in
  the table is refused; verify in `src/chat/core/operate.test.ts` and `src/aven.test.ts` (Mira's
  change reaches `laptop`; a chat person without a sign-in sends nothing; two people at the command
  line and no `--as`; *A name nobody proved*).
      (was `node-login` 7.1)

## 4. The command line of a compose installation

- [ ] 4.1 Give a compose installation, one that runs from the published image, its `aven` verbs:
  they run in the bot's container with the installation's files, `docker compose exec bot aven
  <verb> …` (`org`, `login`, `logout`, `status`, and the other blocks' `inventory` and `secret set`);
  `aven start` is the compose service itself. `quickstart/compose/compose.yaml` publishes the
  sign-in's fixed port (`organisation-membership` D5) on `127.0.0.1` only, its listener bound in the
  container as the web chat's is, so the host's browser reaches it; `quickstart/coach-aven aven
  <verb> …` runs the verb that way; "Going on: join an organisation" (6.6) says so. Verify in
  `src/quickstart.test.ts`: the port published on loopback alone, and `./coach-aven aven status`
  running `docker compose exec bot aven status` against the stub `docker`.
      (was `node-login` 6.7)

## 5. One operation, four ways in

- [x] 5.1 The requirements: an operation returns data; what each way in adds. Written for the node's picture in
  `node-page` (specs `node`, `web-chat-driver`), 2026-12-14
- [ ] 5.2 The `aven org` verbs as functions the running bot answers too; `orch inventory` and `aven status` asking the
  running bot where one runs. (`node-page` made the inventory, the organisations and the rules functions that return
  data, which the running bot answers as the node's picture; the command line still reads files.)
- [x] 5.3 The page *Node* in the web chat and its JSON route (`node-page`)
- [ ] 5.4 The operations as tools of the node, the changing ones risky
