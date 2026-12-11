# Tasks

Every task ends with `npm run typecheck` and `npm test` passing (and `npm test` in `hub/` for the
hub's tasks). Groups 1 to 5 need no other block, but for task 1.3, which waits for `rules`' request
with an answer: block 2's verification and block 3's check enter them as functions, faked in their
tests, and group 6 plugs the real ones in.

## 1. The `aven` name and a fresh machine

- [ ] 1.1 Add `"aven": "./src/cli.ts"` beside `orch` in `package.json`, put `aven` on the image's
  `PATH` in `Dockerfile`, and name the program after the name it was run by; verify with a new
  `src/aven.test.ts` that `aven routines list` and `orch routines list` print the same.
- [ ] 1.2 Add `aven start [slack|teams|web]` to `src/cli.ts`, running what `orch <driver>` runs and
  the web chat without a driver; verify in `src/aven.test.ts` that the bare form picks `web`.
- [ ] 1.3 Use `rules`' request with an answer (`src/control.ts`) for every command that needs the
  running bot: a request not taken after 5 s is withdrawn and the command exits 2 with `the bot is
  not running`; a taken one is answered by the ask's deadline; verify in `src/aven.test.ts`
  (answered, not taken, a request past its deadline removed at start). [needs: rules.commands (session-authority 4.6)]
- [ ] 1.4 Add the fresh-machine step of `aven login` in a new `src/messaging/join.ts`: with `--hub`
  and no hub settings, a key made in memory with `keygen.ts`, one connection that claims the name
  (`--name`, the host name by default), then the key file (0600) and `INSTALLATION_ID`, `HUB_URL`,
  `HUB_KEY_PATH` in `.env`; a taken name writes nothing, a closed hub prints the `reserved` entry,
  no `--hub` skips the step, and with `RULES` unset the command refuses before the step, claiming
  no name; verify in `src/messaging/join.test.ts` over a fake hub.
- [ ] 1.5 Add `aven login <organisation> [--entry <file>] [--hub] [--name]`, `aven logout
  <organisation>` and `aven status` to `src/cli.ts`, with block 2's joining, sign-in and leaving
  behind one function each that, until group 6, answers `not available`; `aven status` reads only
  the installation's files; verify in `src/aven.test.ts` (no organisation: status 0; login stops
  after the claim and exits non-zero). [provides: ask.cli]
- [ ] 1.6 Rewrite "Joining a hub" in `docs/hub.md` around `aven login`, keeping the manual steps for
  installations outside any organisation, and add the ledger row "Node link (OpenSpec
  `node-login`)" to `docs/rollout.md` (bucket 2, no flag: only joining, the operator's
  act, creates an organisation); verify with `src/doclinks.test.ts`.

## 2. Listings at the hub

- [x] 2.1 Add the `listings(org, name, box, since)` table to `hub/src/store.ts` as its third
  migration (`MIGRATIONS[3]`, `SCHEMA_VERSION` 3), with at most 16 listings per name and 1000 names
  per organisation id (oldest kept), removed with the name; verify in `hub/test/hub.test.ts`
  (limits, removal, a store at version 2 gains the table and keeps its names).
- [x] 2.2 Handle the client frame `listing` in `hub/src/hub.ts` (the whole set, under the `allow`
  throttle) and send `listed` to every connected node listed under an id on each change; verify in
  `hub/test/hub.test.ts`: a second node, a stranger who learns nothing, two ids at one provider
  kept apart, a withdrawal, and an old client's frames unchanged.
- [x] 2.3 Describe listings, the `listed` frame, the limits and what the hub keeps in `docs/hub.md`
  ("Who hears from whom", "Data at rest"); verify with `src/doclinks.test.ts`.

## 3. The envelope's new fields

- [x] 3.1 Add the frames `listing` and `listed` and the payload fields `org`, `box`, `proof` and
  `ask {deadline, person, session, act, on, edit, input, speaker, approver}` to
  `src/messaging/protocol.ts`, with the methods
  `do` and `done`; verify in `src/messaging/protocol.test.ts` that an envelope without `org` seals
  byte for byte as today and that today's parser drops `do`.
- [x] 3.2 Carry a thing of another node in `src/messaging/protocol.ts`, in block 3's text form
  (`<kind>:<node>/<name>`); verify in `src/messaging/protocol.test.ts`, including that `<name>@<host>` stays
  refused.

## 4. Listed nodes, member nodes and introductions

- [ ] 4.1 Keep listed nodes beside the pins in `src/messaging/peers.ts`: their listing's keys open
  envelopes, and a listed node's envelope is heard only for an ask made in one of its organisations,
  so its agent message made in no organisation is dropped and starts no turn; the allow list orders
  pins, member nodes, then listed nodes in the order they were listed. It is sent at once after
  authentication; a node in no organisation sends a reload's list at once, as today; a node in an
  organisation sends a changed list (pins, member or listed nodes) at most once a minute, inside the
  hub's ten lists in ten minutes, and none when nothing changed; verify in
  `src/messaging/peers.test.ts` (order, `allowMax`, nothing else, coalescing, the hub's budget,
  today's frames in no organisation) and in `src/messaging/hubclient.test.ts` (*Outside the
  organisation's asks*).
- [x] 4.2 Write the table of nodes in a new pure `src/messaging/nodes.ts`: per name the signing key
  of its first proof (another key under the name is dropped and reported once; a pin in
  `hub.peers.json` replaces it), the box key, and per organisation until when its last proof holds;
  no member node after that; nothing about people; whom to introduce oneself to (listed before,
  ties by name; a node of the table whose proof ended, before an ask to it); verify in
  `src/messaging/nodes.test.ts` with every scenario of *A newcomer introduces itself to the nodes
  listed before it*, *A node is a member node while its proof verifies* and *A name keeps the key
  it was first proved with*.
- [ ] 4.3 List the node after authentication, on change, and when told that its organisations
  changed, and read `listed`, in `src/messaging/hubclient.ts`; verify in
  `src/messaging/hubclient.test.ts` that an installation without an organisation sends today's
  frames byte for byte, and sends a reload's allow list at once, as today.
- [ ] 4.4 Introduce the node on presence, and keep the table of nodes in `state.json`
  (`src/state.ts`); verify in `src/messaging/hubclient.test.ts` that two nodes become member nodes
  to each other, that a restart keeps the table, and that a renewed sign-in sends nothing.
  [provides: ask.peers]

## 5. The link

- [x] 5.1 Write the receiver's order in a new pure `src/messaging/link.ts` (the seven steps of
  design D9, seen ids kept to their deadline, deadlines capped at `TASK_EXPIRY_MS`, the reasons of
  D11); verify in `src/messaging/link.test.ts` with every scenario of *The receiver acts once*, *A
  node answers only for what it has* and *Every ask gets one answer or none*.
- [x] 5.2 Add the sending side to `src/messaging/link.ts`: only to member nodes, an introduction
  first to a node of the table whose proof ended, exactly one proof (of the person's sign-in, else
  of any in force), an organisation only across nodes, `--org` when several, 256 KiB, `no answer`
  at the deadline and at once for a `do` to a node shown offline, no use of an answer from a node
  that is no member node. It seals every envelope to a member node, a `do` and the question of D14
  (`agents`) alike: the organisation it is made in, the member node's box key from the table of
  nodes, one proof; `shared-tools` sends its question through it. Verify in
  `src/messaging/link.test.ts`, with *A pair that fell silent*, *The other node is offline*, and a
  question to a member node that carries `org`, `box` and one proof.
- [ ] 5.3 Carry `do` and `done` through `src/messaging/runtime.ts` and `hubclient.ts`, with seen ids
  in `state.json` across a restart; verify in `src/messaging/runtime.test.ts` (delivered twice
  around a restart, acted on once). [provides: ask.link]
- [ ] 5.4 Describe the envelope, the order of checks, deadlines and answers in a new section of
  `docs/hub.md`; verify with `src/doclinks.test.ts`.

## 6. The organisation plugged in

- [ ] 6.1 Feed the node's organisations and their ids into the listing of 4.3; verify in
  `src/messaging/hubclient.test.ts` that a node is listed once per organisation it holds.
  [needs: who.context (organisation-membership 6.4)]
- [ ] 6.2 Plug block 2's verification into `nodes.ts` and `link.ts` (steps 4 and 5); verify in
  `src/messaging/link.test.ts` with real proofs from block 2's test provider: another entry, a
  proof bound to another key, an ended one. [needs: who.verify (organisation-membership 2.5)]
- [ ] 6.3 Plug block 3's check and record into `link.ts` (step 7); verify in
  `src/messaging/link.test.ts` that an ask covered by a rule is acted on and recorded, and the same
  ask without the rule is `refused: not allowed`. [needs: rules.check (session-authority 1.2), rules.record (session-authority 6.1)]
- [ ] 6.4 Plug block 2's joining, sign-in and leaving into `aven login` and `aven logout`, with
  and without a running bot: confirm the entry shown, `--entry <file>` (another organisation's file
  refused), a second person on a held organisation, the result line and exit status, a running bot
  told through `control/` to read the contexts again, the listing made and withdrawn at its next
  frame; verify in `src/aven.test.ts` with block 2's test provider, including that a login after a
  logout shows the entry afresh and that a join before the first start is listed at the first
  connection. [needs: who.entry (organisation-membership 1.2), who.directory (organisation-membership 4.2), who.context (organisation-membership 6.4), who.sign-in (organisation-membership 5.5)]
- [ ] 6.5 Bring a sign-in's code back to the command: the loopback address; else the hub's page, on
  the command's own connection when no bot took its request within 5 s, and through the bot
  otherwise (a `signin` frame whose state the bot did not issue goes to the request that names that
  state, and to nothing else); verify in `src/aven.test.ts` over a fake hub (no bot, a bot, a state
  nobody waits for dropped).
- [ ] 6.6 Document `aven login`, `start`, `status` and `logout` in `docs/hub.md` ("Joining a hub")
  and add "Going on: join an organisation" to `docs/quickstart.md`, with `RULES=1` as its first
  step for as long as that flag exists; verify with `src/doclinks.test.ts`.
- [ ] 6.7 Give a compose installation, one that runs from the published image, its `aven` verbs:
  they run in the bot's container with the installation's files, `docker compose exec bot aven
  <verb> …` (`login`, `logout`, `status`, and the other blocks' `inventory` and `secret set`);
  `aven start` is the compose service itself. `quickstart/compose/compose.yaml` publishes the
  sign-in's fixed port (`organisation-membership` D5) on `127.0.0.1` only, its listener bound in the
  container as the web chat's is, so the host's browser reaches it; `quickstart/coach-aven aven
  <verb> …` runs the verb that way; "Going on: join an organisation" (6.6) says so. Verify in
  `src/quickstart.test.ts`: the port published on loopback alone, and `./coach-aven aven status`
  running `docker compose exec bot aven status` against the stub `docker`.

## 7. Asks from afar and the picture

- [ ] 7.1 Send block 3's commands about a thing of another node (`<kind>:<node>/<name>`) as an ask, from the chat
  (`src/chat/core/commands.ts`) and the command line (through `control/`, `--org`, `--as`), only for
  an asker the node can prove; a rule that names a session or a project of a node with no row in
  the table is refused; verify in `src/chat/core/operate.test.ts` and `src/aven.test.ts` (Mira's
  change reaches `laptop`; a chat person without a sign-in sends nothing; two people at the command
  line and no `--as`; *A name nobody proved*). [needs: rules.commands (session-authority 4.6)]
- [ ] 7.2 Add `aven inventory --org [<organisation>]`: this node's inventory, then a `see` of each
  member node's context at once (30 s each), one table with a reason for every node that gave none;
  verify in a new `src/picture.test.ts` with the scenarios of *The picture across the
  organisation*. [needs: inventory.document (agent-inventory 1.6)] [provides: ask.remote]
- [ ] 7.3 Teach `<kind>:<node>/<name>` in the Home tab (`homeBlocks` in `src/chat/slack/blocks.ts`), the
  Teams list (`src/chat/teams/teamshome.ts`) and the web list (`src/chat/web/webhome.ts`), and
  re-render `docs/commands.md` and the snapshots on purpose with `UPDATE_SNAPSHOTS=1`; verify with
  their tests and `src/commandsdoc.test.ts`.
- [ ] 7.4 Document asks from afar and the picture in `docs/hub.md`, naming the two
  `agent-inventory` requirements the picture supersedes inside an organisation; verify with
  `src/doclinks.test.ts`.

## 8. Agent messaging between member nodes

- [ ] 8.1 In `src/messaging/service.ts`, check each message of a task between member nodes as an `open`
  of the target project for the owner of the asking conversation, with block 3's check instead of
  the accept list; depth, skills and budget unchanged; verify in `src/messaging/service.test.ts`
  (`shop` opened, `caldora` refused until its rule, `write` refused, paired installations decided
  as today). [needs: rules.check (session-authority 1.2), rules.table (session-authority 4.2), rules.session (session-authority 3.2)]
- [ ] 8.2 Answer a member node's question (`agents`, after steps 1 to 5 of the receiver's order) with
  a card for each project that an `open` rule in force opens to the organisation or to a thing of
  the asking node, with no check and no line in the record; list member nodes after pinned peers in
  `agents()`, each with the cards it answered; verify in `src/messaging/service.test.ts` with the
  scenarios of *A member node may ask what a node opens to it*. [needs: rules.table (session-authority 4.2)]
  [provides: ask.question]
- [ ] 8.3 Describe messaging between member nodes in `docs/agent-messaging.md`; verify with
  `src/doclinks.test.ts`.

## 9. Canary

- [ ] 9.1 Run the canary of design.md (Migration Plan) between two nodes run by one person, in a
  test organisation, and note the date and what it showed in the ledger row.

## Workflow follow-up

- Before review, run `node openspec/model/check-tasks.mjs --write` once all six changes have their
  tasks, so every `needs` tag names the task it waits for.
- Archive this change after `session-authority`: that change modifies the agent-messaging
  requirement *The receiving agent decides who may ask it*, which this change relies on for member nodes.
