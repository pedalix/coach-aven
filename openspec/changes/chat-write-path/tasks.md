# Tasks

## 1. The edits, pure

- [ ] 1.1 `src/changes.ts`: the `ConfigEdit` type, its text form (`plug tool:<name> [into project:<slug>]`,
      `unplug tool:<name> [from project:<slug>]`, `undo [project:<slug>]`, a definition as JSON), parse and print.
      `src/changes.test.ts`: every form round-trips, and a malformed one names what is wrong
- [ ] 1.2 `fits` for `plug`, `unplug` and `undo` over a registry, the history and a catalogue answer:
      - a node's own tool is available to any project;
      - `<node>/<tool>` only for a project of an organisation, with an answer that lists it;
      - neither is already plugged;
      - `undo` needs the project's last line, and the project's `tools` must equal its `after`.
      Tests over a fixture registry, one per refusal [needs: tools.defined (shared-tools 1.2)]
- [ ] 1.3 `fits` for `define` (design D4): `https`, no literal loopback, link-local or private host,
      `${secret:NAME}` only (`${NAME}` refused), nothing `scrubText` flags, no `oauth`, refused from another node.
      Tests: one per refusal, and the scenario "The bot's own settings"
- [ ] 1.4 `apply` for each edit, and `undo` from a history line. Tests: undo of an undo redoes; a definition stays
      after the project's undo

## 2. The store and the history

- [ ] 2.1 `src/projects.ts`: split `loadProjects` into `parseRegistry(json, dir, env)` and the file read; boot and
      `reload` behave as before. `src/projects.test.ts` passes unchanged, plus one test that a candidate failing a
      check is refused with the loader's message
- [ ] 2.2 Refuse an edit while the fingerprint of the files on disk differs from the configuration in force.
      Test: a hand edit without a reload refuses the next change [needs: inventory.loaded-config (agent-inventory 3.3)]
- [ ] 2.3 `src/confighistory.ts`: append the lines and flush, write the file (temporary name, rename, mode kept,
      two-space JSON), swap the registry, record `by` in the loaded-configuration record; `projects.history.jsonl`
      beside the configuration (`src/paths.ts`). Tests: one change gives one line, the file and the registry; a
      torn last line is dropped [needs: inventory.loaded-config (agent-inventory 3.3)]
- [ ] 2.4 At start, complete a last line whose `after` is missing from the file, before turns and pollers start.
      Test: a line without its file write is in force after a restart; a hand edit since is left alone
      [provides: change.store]

## 3. One function for every way in

- [ ] 3.1 `src/config.ts`: `CONFIG_WRITES`, effective only with `RULES=1` and the configuration inside the
      installation directory; one boot warning otherwise. `src/config.test.ts`: unset is off; set without `RULES`
      or with an outside path warns once and stays off
- [ ] 3.2 `changeConfig(asks, via)` in `src/changes.ts`: `allowed` on each ask, `fits` on each against the state the
      earlier ones leave, the store, then a record line per ask. Tests: a refusal writes nothing and is recorded;
      a new tool and its plug give one write, two history lines and two record lines; a person who may change
      the project but not the node gets both refused [needs: rules.check (session-authority 1.2)] [needs: rules.record (session-authority 6.1)]
- [ ] 3.3 The story tests in `src/changes.test.ts`: `writeAndUndoTest`, `addNeedsAnOpenToolTest` and
      `addNeedsAnApplierTest`, each over block 3's `allowed` [needs: rules.check (session-authority 1.2)]
- [ ] 3.4 The command line: `aven plug|unplug|undo` and `--define <file.json>` in `src/cli.ts` (the program
      answers to `orch` until `node-login` adds the name `aven`), as a `control/` request with an answer, handled
      by `changeConfig` with `via: cli`. Tests: the answer comes back; with the bot stopped the command exits 2
      [needs: rules.commands (session-authority 4.6)] [provides: change.edits]
- [ ] 3.5 `docs/runtime-config.md`: the switch, the store, the history, the refusal over unloaded files, and where
      a change reaches; checked against the tests above

## 4. The chat

- [ ] 4.1 `src/chat/core/commands.ts`: `/aven plug`, `/aven unplug` and `/aven undo`, the project defaulting to the
      conversation's; made at once when the typist may make every ask, otherwise a proposal. Only when writes are
      let. Tests in `src/chat/core/commands.test.ts`: an unknown command when off; at once for an operator; a
      proposal for Sam [needs: rules.commands (session-authority 4.6)]
- [ ] 4.2 `src/state.ts`: `changeProposals` (`id`, `project`, `conversation`, `asks`, `shown`, `asker`, `at`,
      `card`, `state`), kept across a restart and pruned after seven days by the held messages' sweep. Tests:
      survives a reload; expires
- [ ] 4.3 The view `proposal` in `src/chat/views.ts`: project, the project's `tools` before and after, asker, a
      definition's address without its query, header and secret names marked set or unset, and where the value
      lives. A golden test of the view model
- [ ] 4.4 The `proposal` view's renderers in the Slack, Teams and web drivers. `src/fixtures/chat/` snapshots for
      each
- [ ] 4.5 `proposal_apply` and `proposal_dismiss` in `src/chat/core/interactions.ts`: Apply is refused when the
      project's `tools` differ from those the proposal showed, and otherwise runs `changeConfig` with the presser
      as person and the asker as speaker; a refusal goes to the presser alone; Dismiss by the asker or a presser
      who could apply; an expired proposal answers so and marks the card. Tests: Sam asks and Mira applies after a
      restart (`writeAndUndoTest`'s chat half); Sam's own Apply is refused (`addNeedsAnApplierTest`); a stale
      Apply; *Changed in between* [needs: rules.session (session-authority 3.2)] [provides: change.chat]
- [ ] 4.6 `propose_change` on the `host` server (`src/hostrouter.ts`, `src/hosttools.ts`): it takes no project, is
      offered only when writes are let and never in a shadow conversation, always makes a proposal, and answers an
      unknown name with what can be plugged. Tests: an agent's proposal names the turn's speaker or nobody; the tool
      is absent in a shadow conversation and when off; `host-tools`' *Only the proposal tool* and *A proposal
      changes nothing* [needs: rules.session (session-authority 3.2)]
- [ ] 4.7 The Home tab (`homeBullets` in `src/chat/slack/blocks.ts`), `src/chat/teams/teamshome.ts`,
      `src/chat/web/webhome.ts` and `docs/commands.md`: the three verbs and the proposal card, shown only when
      writes are let. `src/chat/slack/blocks.test.ts`, the Teams and web home tests: unchanged when off, the verbs
      listed when on

## 5. Credentials on the machine

- [ ] 5.1 `src/secrets.ts`: `secretValue(tool, name)`, the file `secrets/<tool>/<NAME>` read at each call;
      `setSecret` and `unsetSecret` with 0700 directories, 0600 files and names `[A-Z0-9_]+`.
      `src/secrets.test.ts`: modes, a rejected name, two tools with one name keeping two values, an unset taking
      effect at once [provides: change.secrets]
- [ ] 5.2 `aven secret set <tool> <NAME>` (no echo on a terminal, standard input when piped) and `aven secret
      unset <tool> <NAME>` in `src/cli.ts` (under `orch` until `node-login` adds the name `aven`), with or without
      a running bot. Test: a piped value lands in the file and is printed nowhere
- [ ] 5.3 The bot's call of a node's tool resolves `${secret:NAME}` through `secretValue` for that tool, and
      `${NAME}` from the environment as before. Test: a value set after the definition is carried by the next
      call and appears in no sandbox file; one tool's call never carries another's secret [needs: tools.call (shared-tools 4.4)]
- [ ] 5.4 The picture lists each tool's credential names and marks a secret with no value. Test in the inventory's
      tests: a name in `secrets/<tool>/` counts as set; the value never appears [needs: inventory.document (agent-inventory 1.6)]
- [ ] 5.5 `infra/deploy/ops.example/.gitignore` names `secrets/`. `docs/security.md`: where a value lives, that it
      never reaches a sandbox, a chat or another node, and what an exposed value needs. Checked by
      `scripts/public-guard.sh` and a read of the page

## 6. Across nodes

- [ ] 6.1 Plugging `<node>/<tool>` asks the holder's catalogue for this change and refuses when no answer comes by
      the deadline. Tests with a stub link: an answer that lists the tool, one that does not, no answer; the plug
      in `newMachineTest` [needs: tools.catalogue (shared-tools 3.4)] [needs: ask.link (node-login 5.3)]
- [ ] 6.2 The receiving side: an envelope's plug, unplug or undo goes through `changeConfig` with `via: link`, and a
      `define` is refused. Tests: the changes in `remoteOperatorTest` and `wholeNodeRuleTest`, the refused plug in
      `leaveTakesItsRulesTest`; a leave leaves the file as it was [needs: ask.link (node-login 5.3)] [needs: who.context (organisation-membership 6.4)]
- [ ] 6.3 `project:<node>/<slug>` in the chat verbs and on the command line sends the ask over the link. Test: the
      answer `not allowed` reaches the person [needs: ask.remote (node-login 7.2)]

## 7. The ops repository

- [ ] 7.1 `infra/deploy/deploy.sh`: `import` pulls `projects.history.jsonl` when the machine has it; `export` counts
      the machine's lines, refuses when the overlay's copy has fewer, and never uploads the history;
      `runtime-files` prints `pulled projects.history.jsonl`. Tests in `src/chat/teams/deploy.test.ts`: the
      refusal, the import, today's export with no history, and the `runtime-files` output
- [ ] 7.2 `infra/README.md`: import before export once the bot writes; `secrets/` stays on the machine. Checked
      against 7.1's tests

## 8. Rollout

- [ ] 8.1 Default-shape tests with `CONFIG_WRITES` unset: no new command, no tool in a session's list, the file and
      the history never written, the base prompt fixtures and every recorded call unchanged (`npm test`)
- [ ] 8.2 `docs/rollout.md`: the ledger row "Changes from the chat": bucket 2, `CONFIG_WRITES=1` with `RULES=1`,
      default n/a (it stays an installation's own setting), and what to watch. Checked by reading the row against design D14
- [ ] 8.3 The canary per the design's migration plan, step 2, with its findings in the ledger row's notes

## Workflow follow-up

- Archive with `/openspec-archive-change` after the merge, and after `shared-tools`: this change's `host-tools`
  delta restates that change's text of two requirements and renames one of them.
