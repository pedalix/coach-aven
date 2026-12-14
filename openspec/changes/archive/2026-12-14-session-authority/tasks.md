> **Closed 2026-12-14.** The table, the check, the journal, the record, the commands, the per-call check and the approvals are built, with `RULES=1` on every installation. The gates do not ask the check (2.3, 7.1 to 7.3), a locally signed-in person is not covered by an organisation's rule (8.1) and the inventory does not read the table (8.3): those tasks, their scenarios and the two modified requirements of `agent-messaging` and `agent-mcp-endpoint` moved to `control-plane-next`. The spec gained *The chat's gates decide who drives the chat*, which says what runs.

## 1. The rule and the check (pure)

- [x] 1.1 `src/rules.ts`: `Verb`, `Thing`, `Who`, `Rule`, `Ask` and the text form, `parseRule` and `formatRule`
      (design D1). Tests in `src/rules.test.ts`: every rule in the spec's scenarios round-trips; `slack:*`,
      `slack:T0HARB/*`, `mcp:group:support`, `project:server/shop`, a session key holding `:` and `/`
      (`a2a:home/owen-ops:…`); an unknown verb and an organisation spelled like a reserved word are refused
- [x] 1.2 `allowed(ask, rules, facts)`, its second clause included (one of the node's operators, or the command
      line, asking there to `change` a session), and a derived `write` for chat people counted only in the
      session's own conversation. Tests named after the model's stories, with its cast as fixture facts: `projectRuleTest`, `noRuleNoCallTest`,
      `grantEndsTest`, `contextsStayApartTest`, `localIsLocalTest`, `shareIsPersonalTest`,
      `nodesRuleIsForOtherNodesTest`, `notAMemberTest`, `operatorWritesTheRuleTest`, and the check's part of
      `grantTest`, `otherOrganisationTest`, `wholeNodeRuleTest` [provides: rules.check]
- [x] 1.3 `fits(ask, rules, facts)` for `allow` and `revoke`: about the thing asked, later than now, a who naming
      only an organisation the node holds, the longest grant (4 h, 30 min by default) for a rule naming one session
      unless that session is nobody's and on this node (`timeBoxed`), a revoke that names a rule in the table.
      Tests: `noSelfGrantTest`, `ruleAboutAnotherThingTest`, `ruleNeedsItsOrganisationTest`, `grantTooLongTest`,
      `grantRevokedTest`, `endlessRuleOnlyForOwnRoutineTest`, a routine's rule without an end, a revoke of no rule
- [x] 1.4 `beforeAsking(…)`: the speaker may write, no speaker only in a session nobody owns; the tool is plugged
      in; a risky call was approved. Tests: `notPluggedInTest`, `unshareTest`, `watchIsNotWriteTest`,
      `operatorJoinsTest`, `operatorJoinsNoRightsTest`, `operatorNeedsTheRuleTest`, `pluggedIsNotAllowedTest`,
      `ownerRightsOnlyTest`, `routineTest`, `routineIsNobodyTest`, `noSpeakerOnlyInARoutineTest`,
      `approvalNeedsARightTest`, `neighbourCannotApproveTest`, and `sandboxNeighbourTest` asserting that a borrowed
      call that is not risky passes (R3)

## 2. The derived table, beside the gates (bucket 2, no flag)

- [x] 2.1 `src/ruletable.ts` `derive(registry, state)` per design D2, calling `teamProjects`, `effectiveAccess`, the
      accept parsers, the host routes' registration decision (exported once, as `agent-inventory` task 1.4 does:
      whichever change lands first moves it) and `activeGrants`; the node's operators from `isOperatorNow`. Tests in
      `src/ruletable.test.ts`, one per source row
- [x] 2.2 `src/ruletable.equivalence.test.ts`: prod-shaped and home-shaped registries and states (client workspaces
      with allow-lists, accept lists with agents, `*` and people, a live grant), `OPERATOR_CONTROLS` on and off; for
      every person × project × verb, today's function and `allowed` over `derive` agree
- [ ] 2.3 The check beside each gate (design D2, step 1): at the operator, viewer and drive levels
      (`src/chat/core/commands.ts`), `createActorGate`, `cleared` and `accepted`/`acceptsWho`, `allowed` over
      `derive` runs after the gate, the gate's answer stands, and a difference writes one `rules differ` log line
      (gate, verb, thing, both answers, no text); the ledger row `rules` in `docs/rollout.md` with its three stages:
      "1 beside the gates, no flag; watch: `rules differ` lines; one release on the canary and one on production
      without one. 2 the gates call the check, no flag. 3 `RULES=1`, canary first". Tests: a forced difference logs
      one line and changes no answer; every existing test and Slack call snapshot unchanged

## 3. A session's owner and a turn's speaker (bucket 2, no flag)

- [x] 3.1 `ChatRecord.owner` in `src/state.ts`, set in `src/turn.ts` when a person's message creates the
      `ChatRecord`, never for `cron:`, `a2a:` or poller keys (nobody's sessions, whose turns have no speaker), kept
      by `restartSession`. Tests in `src/state.test.ts` and the turn engine's tests: a thread, a DM, `/aven
      <question>`, a routine, a restart of the session
- [x] 3.2 The speaker: `TurnOpts.asker` kept in the engine's `current` map, in `inflight.speaker` and in
      `QueuedTurn.speaker` (`src/queuejournal.ts`); `resumeQueuedTurns` and restart recovery pass on the speaker of
      the turn they continue. Tests: a replayed queued turn keeps its speaker; a line written by an older release
      replays without one [provides: rules.session]
- [x] 3.3 `docs/security.md`, retention table: the owner on the thread binding, the speaker in `queue.jsonl`

## 4. The journal, the flag and the commands (`RULES=1`)

- [x] 4.1 `RULES` in `src/config.ts` (the field itself: whichever change reads it first adds it),
      `docs/runtime-config.md`, and the `rules` ledger row's stage 3 in `docs/rollout.md` (only on a release where
      the gates call the check, operators named first; watch: the record's size; a scratch node that serves nobody
      may run `RULES=1` ahead of the stages, to build and smoke-test the scenarios, and an installation that serves
      people follows them). At boot with `RULES=1`, stop with
      one sentence where everyone is the node's operator. Tests: unset, `/aven rules` is a question and neither
      `rules.jsonl` nor `record/` is created; set with nobody named, the boot stops and creates neither; set under
      the local sign-in link, it starts
- [x] 4.2 `rules.jsonl` (`rulesPath` in `src/paths.ts`): append, fold and replay at start; the table is the derived
      rules minus the revoked ones plus the written ones in force. Tests: a restart, a torn line, an unknown
      operation, an end while the bot is down, a revoked derived rule that survives a reload
      [provides: rules.table]
- [x] 4.3 `/aven allow` and `/aven revoke` in `src/chat/core/commands.ts` (`/allow`, `/revoke` on Teams and the web
      through the same router): a mention becomes `<surface>:<id>`; the `change` ask goes through `allowed` and
      `fits`, the node stamps it; a node's operator may write the rules of anybody's session there; a rule about a
      tool the bot does not see is refused naming where it changes (`/aven grant` for `tool:github.*`); `for
      <n>m|<n>h` kept as its end; the answer is the rule as kept, and says that a chat person is covered on this
      node only. Tests for each scenario of "Writing a rule", "A rule for one session" and "Only the calls the bot
      sees"
- [x] 4.4 `/aven rules [<what>]`, a `see` ask: a pure formatter in `src/ruletable.ts`, owners first, every rule in
      force on the thing, on what holds it and on what it holds that the asker may see, each with its source,
      revoked derived rules, "not checked per call". Done when: a golden text test; a container lists only what
      the asker may see; a session's owner is shown a rule on its context that he may not see otherwise
- [x] 4.5 A revoke that takes away an `open` ends the sender's open tasks `canceled: not accepted` through the
      re-evaluation `/aven reload` already runs in `src/messaging/service.ts`. Tests for an agent and for an
      endpoint person
- [x] 4.6 `aven allow|revoke|rules` (`src/rulescli.ts`, `src/cli.ts`; the program answers to `orch` until
      `node-login` adds the name `aven`); `src/control.ts`: a request with an answer in `control/` in the
      installation directory (0700), `ask-<id>.json` and `ask-<id>.answer.json`, with a deadline (two minutes
      here, never more than ten); the bot takes a request by renaming it, and removes one it finds past its
      deadline, acting on nothing; the command withdraws one not taken after 5 s. Tests over a temporary
      installation directory: answered, consumed once, the bot down (exit 2 after 5 s, nothing written then or
      later), past its deadline removed, a file under the data root never read [provides: rules.commands]
- [x] 4.7 The Home tab (`homeBullets`, `src/chat/slack/blocks.ts`), `src/chat/teams/teamshome.ts` and
      `src/chat/web/webhome.ts`: one bullet for `rules`, `allow`, `revoke` when `RULES` is on; the ⚙️ Session card
      shows the session's id and owner. Done when: snapshots updated on purpose with `UPDATE_SNAPSHOTS=1`,
      `docs/commands.md` regenerated, and with `RULES` off the Home and the card are what they were
- [x] 4.8 `docs/rules.md` (new): the text form, the two sources, the commands, the two-line recipe for fewer rights,
      naming the node's operators before `RULES=1`, what is not checked per call, that `/aven users allow` is a
      client workspace's list and not a rule, and that a chat person is covered on this node only. Done when: each
      documented command runs as written against a scratch installation

## 5. The calls the bot sees (`RULES=1`)

- [x] 5.1 Wrap each host route at `sessionFor` (`src/turn.ts`): a `tools/call` passes `beforeAsking` and `allowed`
      in the owner's name; a refusal is a tool error naming the reason; handshake and the tool list pass untouched.
      Tests with a fake route: allowed, refused, a speaker who may no longer write, a routine's turn with no speaker
      passing on the routine's own rules, a turn with no speaker in an owned session refused
- [x] 5.2 Risky calls, for block 5 as their first consumer: a `risky` mark on a route the bot serves
      (`src/hostrouter.ts`), set by none of today's routes; a risky call holds its MCP answer and registers a
      `PendingQuestion` whose `question` view shows the tool, the function and the arguments as they will be sent;
      arguments past the view's limit refuse the call. Tests with a test tool marked risky: shown as sent; too
      long, refused and nobody asked
- [x] 5.3 The approval: `answer_q` asks `approve` on the session; 10 minutes; a restart answers "not approved"; a
      session with no conversation refuses at once; a routine's risky call waits for a person a rule lets approve
      for its session; the route's timeout raised only for a server with a risky tool. Tests: each scenario of "A
      risky call waits for an approval" [provides: rules.calls]
- [x] 5.4 `docs/security.md`: R3 among the accepted risks, and which calls are checked per session and which stay
      with the whole project

## 6. The record (`RULES=1`)

- [x] 6.1 `src/record.ts`: a pure line builder and a monthly appender (`recordDir` in `src/paths.ts`); every ask
      decided in the chat, on the command line and at the per-call seam writes one line, a chat message included.
      Tests: a done line, a refused line, a reply in one's own thread, and a marker put in a message and in a tool
      answer appears in no line [provides: rules.record]
- [x] 6.2 `docs/security.md`, retention table: `record/<YYYY-MM>.jsonl`, kept until you delete a month's file;
      `infra/deploy/ops.example/.gitignore` names `rules.jsonl`, `record/` and `control/`

## 7. The gates call the check (bucket 2, no flag; a second release)

Not parallel work: these three tasks are built once 2.3 has logged no difference for one release on the canary and
one on production, and they ship as their own pull request.

- [ ] 7.1 `src/chat/core/commands.ts`: the viewer, drive and operator levels ask `see project`, `open project` and
      `change` or `see` on `node` (design D9); every reply text unchanged. Done when:
      `src/chat/core/commands.test.ts` passes unchanged
- [ ] 7.2 `src/chat/core/gates.ts`, `src/chat/core/messages.ts`, `cleared` in `src/chat/core/interactions.ts`: `open
      project` for a new conversation, `write session` for a reply or a button; denial texts unchanged. Done when:
      existing tests pass and `npm test` without `UPDATE_SNAPSHOTS` leaves the Slack call snapshots unchanged
- [ ] 7.3 `src/messaging/service.ts`: `accepted` and `acceptsWho` ask `open project`; the `rules differ` line is
      removed and the ledger row marks stage 2. The tools and grants gates stay the sources of their derived rules;
      their calls meet the check with `RULES=1` (5.1). Done when: the agent-messaging and agent-mcp-endpoint tests
      pass unchanged

## 8. With the other blocks

- [ ] 8.1 `Facts.validSignIns` and `Facts.peer` from the verifier, for a person who signed in from the chat and for the
      machine's own chat person too; an ask in no organisation's name keeps today's pinned peers. Tests: `otherOrganisationTest` and `notAMemberTest` on real
      proofs [needs: who.verify (organisation-membership 2.5)]
- [x] 8.2 `Facts.projectOrg`, `Facts.holds` and the `context:<org>` thing from the node's contexts; the derived
      see rule of each organisation held; at each read of the contexts, a `revoke` line (`by: leave`) for every
      written rule that names an organisation the node does not hold or that is older than its present stay there.
      Tests: `contextsStayApartTest`, `ruleNeedsItsOrganisationTest`, `leaveTakesItsRulesTest` and
      `leaveTakesTheContextsRulesTest` on real contexts; a leave and a join while the bot was down; a rule the
      organisation's people wrote that names none of it stays [needs: who.context (organisation-membership 6.4)]
- [ ] 8.3 The inventory's "who can reach it" read from the table, owners and sources included. Done when: the
      inventory's tests over a registry with a written rule and a revoked derived one [needs: inventory.document (agent-inventory 1.6)]

## Workflow follow-up

- Archive the change with `/openspec-archive-change` after the merge; the `rules` spec and the two modified
  requirements move into `openspec/specs/`.
