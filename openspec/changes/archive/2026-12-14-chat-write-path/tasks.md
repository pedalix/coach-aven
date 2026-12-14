> **Closed 2026-12-14.** Built, with `CONFIG_WRITES=1` on two installations. 8.3, the canary, was not ticked: a tool was added and undone from the chat on one of them.

# Tasks

## 1. The edits, pure

- [x] 1.1 `src/changes.ts`: the `ConfigEdit` type, its text form (`plug tool:<name> [into project:<slug>]`,
      `unplug tool:<name> [from project:<slug>]`, `undo [project:<slug>]`, a definition as JSON), parse and print.
      `src/changes.test.ts`: every form round-trips, and a malformed one names what is wrong
- [x] 1.2 `fits` for `plug`, `unplug` and `undo` over a registry, the history and a catalogue answer:
      - a node's own tool, a project's `memory-<slug>` included, is available to any project (of that memory's
        organisation or of none);
      - `<node>/<tool>` only for a project of an organisation, with an answer that lists it;
      - neither is already plugged;
      - `undo` needs the project's last line, and the project's `tools` must equal its `after`.
      Tests over a fixture registry, one per refusal [needs: tools.defined (shared-tools 1.2), tools.memory (shared-tools 7.1)]
- [x] 1.3 `fits` for `define` (design D4): `https`, no literal loopback, link-local or private host,
      `${secret:NAME}` only (`${NAME}` refused), nothing `scrubText` flags, no `oauth`, refused from another node.
      Tests: one per refusal, and the scenario "The bot's own settings"
- [x] 1.4 `apply` for each edit, and `undo` from a history line. Tests: undo of an undo redoes; a definition stays
      after the project's undo
- [x] 1.5 `add` (design D15): the edit on `node`, its text form (`add project:[<node>/]<slug> [in context:<org>]
      repo:<repo> [repo:<repo> …] [plug tool:<name> [plug tool:<name> …]]`, one `plug` per tool), parse and print;
      `fits` refuses a slug not of the form `[a-z0-9][a-z0-9-]{0,62}`, one the registry has, one `state.json` still
      has a sandbox for, an organisation the node does not hold, from another node an organisation other than none
      or the ask's, a `define`, and each plug that 1.2 refuses; from another node a refused slug is answered "not
      available", naming nothing; `apply` writes the slug, the repositories, `organisation` when named and `tools`,
      and no other field. Tests in `src/changes.test.ts`: the forms round-trip, one test per refusal, *A slug the
      node cannot take*, *A name that still has a sandbox here*, *A slug another organisation has*, *Not in another
      organisation's context*, an applied add has every other field absent
      [needs: who.context (organisation-membership 6.4)]
- [x] 1.6 `undo` of an add (design D17): on `node`, refused when the project is not as the add left it or
      `state.json` has a sandbox for its slug, with the sentence that removing a project is its node's operators'
      work in the files; from another node, answered as for a project the node does not have unless the project is
      of none or of the ask's organisation; a tool `undo` on `project:<slug>` whose last line is its add refused,
      naming `node`. Tests in `src/changes.test.ts`: *Before it has a sandbox*, *Only a person's own client used
      it*, *Once it has a sandbox*, *Not another organisation's project*, *Undo once the add is undone*, a hand edit
      since the add, and a tool undo whose last line is an add [needs: who.context (organisation-membership 6.4)]

## 2. The store and the history

- [x] 2.1 `src/projects.ts`: split `loadProjects` into `parseRegistry(json, path, env)` and the file read; boot and
      `reload` behave as before. `src/projects.test.ts` passes unchanged, plus one test that a candidate failing a
      check is refused with the loader's message
- [x] 2.2 Refuse an edit while the fingerprint of the files on disk differs from the configuration in force.
      Test: a hand edit without a reload refuses the next change [needs: inventory.loaded-config (agent-inventory 3.3)]
- [x] 2.3 `src/confighistory.ts`: append the lines and flush, write the file (temporary name, rename, mode kept,
      two-space JSON), swap the registry, record `by` in the loaded-configuration record; `projects.history.jsonl`
      beside the configuration (`src/paths.ts`). Tests on one node, over the node's own tool `tracker`, defined on
      `server` in the fixture: plugging it into `shop` gives one line, the file and the registry; a torn last line
      is dropped. *One change, two lines* with `laptop/notes` is 6.1's
      [needs: inventory.loaded-config (agent-inventory 3.3)]
- [x] 2.4 At start, complete a last line whose `after` is missing from the file, before turns and pollers start.
      Test: a line without its file write is in force after a restart; a hand edit since is left alone
      [provides: change.store]
- [x] 2.5 The history of an add and its undo (design D6): a line on `node` that names the project, with
      `before` `null` and `after` the project as the file has it, or the reverse; the start completes such a last
      line like any other. Tests in `src/confighistory.test.ts`: an add stopped before the file write is in force
      after a restart; an undone add leaves no project; *An added project*

## 3. One function for every way in

- [x] 3.1 `src/config.ts`: `CONFIG_WRITES`, effective only with `RULES=1` and the configuration inside the
      installation directory; one boot warning otherwise. `src/config.test.ts`: unset is off; set without `RULES`
      or with an outside path warns once and stays off
- [x] 3.2 `changeConfig(asks, via)` in `src/changeconfig.ts` (`src/changes.ts` stays pure): `allowed` on each ask, `fits` on each against the state the
      earlier ones leave, the store, then a record line per ask. Tests: a refusal writes nothing and is recorded;
      a new tool and its plug give one write, two history lines and two record lines; a person who may change
      the project but not the node gets both refused [needs: rules.check (session-authority 1.2)] [needs: rules.record (session-authority 6.1)]
- [x] 3.3 The story tests in `src/changes.test.ts`, over block 3's `allowed`, in a version on one node:
      `writeAndUndoTest` and `addNeedsAnApplierTest` with `server`'s own new tool `tracker` (*A new tool*) in place
      of `laptop/notes`, and *Undone* likewise. The stories as written, and `addNeedsAnOpenToolTest`, which needs
      another node's tool, are 6.1's [needs: rules.check (session-authority 1.2)]
- [x] 3.4 The command line: `aven plug|unplug|undo` and `--define <file.json>` in `src/cli.ts` (the program
      answers to `orch` until `node-login` adds the name `aven`), as a `control/` request with an answer, handled
      by `changeConfig` with `via: cli`. Tests: the answer comes back; with the bot stopped the command exits 2
      [needs: rules.commands (session-authority 4.6)]
- [x] 3.5 `docs/runtime-config.md`: the switch, the store, the history, the refusal over unloaded files, and where
      a change reaches; checked against the tests above
- [x] 3.6 `add` through `changeConfig` and `aven add` in `src/cli.ts`: one ask on `node`, one write, one history
      line and one record line whatever the plugs; the answer says where the project is reached (design D16: the
      Slack channel `<prefix><slug>`, the web room, or nowhere yet on Teams or under a `workspaces` block). Tests:
      *On the new machine*; *A rule on a project is not enough*; *An added project's repositories*; the three
      answers, *Nothing reaches it yet* among them. `docs/runtime-config.md` says what an added project is and is
      not, and `docs/security.md` that a rule letting somebody `change node` lets them add a project and so choose
      the repositories the node's credential reaches; both checked against these tests
      [needs: rules.commands (session-authority 4.6)] [provides: change.edits]

## 4. The chat

- [x] 4.1 `src/chat/core/commands.ts`: `/aven plug`, `/aven unplug` and `/aven undo`, the project defaulting to the
      conversation's; made at once when the typist may make every ask, otherwise a proposal. Only when writes are
      let. Tests in `src/chat/core/commands.test.ts`: an unknown command when off; at once for an operator; a
      proposal for Sam [needs: rules.commands (session-authority 4.6)]
- [x] 4.2 `src/state.ts`: `changeProposals` (`id`, `node` when another node decides, `project`, `conversation`,
      `asks`, `shown` for the session's own project, `asker`, `at`, `card`, `state`), kept across a restart and
      pruned after seven days by the held messages' sweep. Tests: survives a reload; expires
- [x] 4.3 The view `proposal` in `src/chat/views.ts`: project, for the session's own project its `tools` before and
      after, asker, a definition's address without its query, header and secret names marked set or unset, and
      where the value lives. A golden test of the view model
- [x] 4.4 The `proposal` view's renderers in the Slack, Teams and web drivers. `src/fixtures/chat/` snapshots for
      each
- [x] 4.5 `proposal_apply` and `proposal_dismiss` in `src/chat/core/interactions.ts`: for the session's own
      project Apply is refused when the project's `tools` differ from those the proposal showed; Apply runs
      `changeConfig` with the presser as person and the asker as speaker; a refusal goes to the presser alone;
      Dismiss by the asker or a presser who could apply, and for a proposal another node decides by the asker or
      one of this node's operators; an expired proposal answers so and marks the card. Tests on one node, with
      `server`'s own `tracker` in place of `laptop/notes`: Sam asks and Mira applies after a restart
      (`writeAndUndoTest`'s chat half); Sam's own Apply is refused (`addNeedsAnApplierTest`); a stale Apply;
      *Changed in between*. Their versions with `laptop/notes` are 6.1's
      [needs: rules.session (session-authority 3.2)] [provides: change.chat]
- [x] 4.6 `propose_change` on the `host` server (`src/hostrouter.ts`, `src/hosttools.ts`): for the session's own
      project (4.9 adds the others), served only when writes are let and never in a shadow conversation, always
      makes a proposal, and answers an unknown name with what can be plugged into its own project. Tests: an agent's proposal names the turn's speaker or nobody; the tool
      is absent in a shadow conversation and when off; `host-tools`' *The proposal tool beside the brain's*,
      *Nothing is registered without the gate* and *A proposal changes nothing* [needs: rules.session (session-authority 3.2)]
- [x] 4.7 The Home tab (`homeBullets` in `src/chat/slack/blocks.ts`), `src/chat/teams/teamshome.ts`,
      `src/chat/web/webhome.ts` and `docs/commands.md`: `plug`, `unplug`, `undo` and `add` with its form, and the
      proposal card, shown only when writes are let. `src/chat/slack/blocks.test.ts`,
      `src/chat/teams/teamshome.test.ts` and `src/chat/web/webhome.test.ts`: unchanged when off, the verbs listed
      when on
- [x] 4.8 `/aven add` in `src/chat/core/commands.ts`, made at once or a proposal as the other verbs are; the
      `proposal` view shows the node, the project and the edits: for an add its slug, organisation, repositories
      and plugs, and, for an edit another node decides, each tool with its holder (`vm`'s `tracker`,
      `server/monitoring`). Tests in `src/chat/core/commands.test.ts` and the view's golden test: Sam's add becomes
      a proposal (*A rule on a project is not enough*); *Asked as a change of the project*; a card for an add on
      `vm` names `vm` and `vm`'s `tracker`; *Nothing is built when a project is added*
      [needs: rules.commands (session-authority 4.6)]
- [x] 4.9 `propose_change` names another project of its node, a member node's `<node>/<slug>`, or a project to add
      (design D18, D19); without either, its own project as in 4.6. For another project it reads nothing of it:
      the card shows the node, the project and the edits, the tool answers only whether the proposal was made, and
      an unknown tool name is answered only for its own project. It refuses a call wrong in itself: a slug not of
      the form, a node that is no member node, a `define` for another node. Tests in `src/hostrouter.test.ts`: *A
      project on another node*; *Another organisation's project on the same node*; a malformed slug answered with
      what is wrong; the asker is the turn's speaker, or nobody in a routine's session
      [needs: rules.session (session-authority 3.2), ask.peers (node-login 4.4)]

## 5. Credentials on the machine

- [x] 5.1 `src/secrets.ts`: `secretValue(tool, name)`, the file `secrets/<tool>/<NAME>` read at each call;
      `setSecret` and `unsetSecret` with 0700 directories, 0600 files and names `[A-Z0-9_]+`.
      `src/secrets.test.ts`: modes, a rejected name, two tools with one name keeping two values, an unset taking
      effect at once [provides: change.secrets]
- [x] 5.2 `aven secret set <tool> <NAME>` (no echo on a terminal, standard input when piped) and `aven secret
      unset <tool> <NAME>` in `src/cli.ts` (under `orch` until `node-login` adds the name `aven`), with or without
      a running bot. Test: a piped value lands in the file and is printed nowhere
- [x] 5.3 The bot's call of a node's tool resolves `${secret:NAME}` through `secretValue` for that tool, and
      `${NAME}` from the environment as before; and it names to `shared-tools`' connect-time check the tools whose
      definition an ask wrote (the file's definition equals the `after` of the last history line on `node` that
      wrote it). Test: a value set after the definition is carried by the next call and appears in no sandbox file;
      one tool's call never carries another's secret; a defined tool whose host name resolves to 127.0.0.1 is
      refused at its first call and nothing is sent, and the same address edited in by hand is called [needs: tools.call (shared-tools 4.4)]
- [x] 5.4 The picture lists each tool's credential names and marks a secret with no value. Test in the inventory's
      tests: a name in `secrets/<tool>/` counts as set; the value never appears [needs: inventory.document (agent-inventory 1.6)]
- [x] 5.5 `infra/deploy/ops.example/.gitignore` names `secrets/`. `docs/security.md`: where a value lives, that it
      never reaches a sandbox, a chat or another node, and what an exposed value needs. Checked by
      `scripts/public-guard.sh` and a read of the page

## 6. Across nodes

- [x] 6.1 Plugging `<node>/<tool>` asks the holder's catalogue for this change and refuses when no answer comes by
      the deadline. Tests with a stub link: an answer that lists the tool, one that does not, no answer; the plug
      in `newMachineTest`; and the stories as written, with `laptop/notes` plugged into Bluefin's `shop`:
      `writeAndUndoTest`, `addNeedsAnOpenToolTest`, `addNeedsAnApplierTest`, *One change, two lines*, *Undone*,
      *Asked by one, applied by another* and *Changed in between*
      [needs: tools.catalogue (shared-tools 3.4)] [needs: ask.link (node-login 5.3)]
- [x] 6.2 The receiving side: an envelope's plug, unplug or undo goes through `changeConfig` with `via: link`, and a
      `define` is refused. Tests: the changes in `remoteOperatorTest` and `wholeNodeRuleTest`, the refused plug in
      `leaveTakesItsRulesTest`; a leave leaves the file as it was [needs: ask.link (node-login 5.3)] [needs: who.context (organisation-membership 6.4)]
- [x] 6.3 `project:<node>/<slug>` in the chat verbs and on the command line sends the ask over the link, as the
      typist's own ask and never a proposal. Tests: *Typed for another node*: the answer `not allowed` reaches the
      person and no proposal is made [needs: ask.remote (node-login 7.2)]
- [x] 6.4 An envelope's `add`, or its undo, goes through `changeConfig` with `via: link` on the node that will have
      the project, its plugs resolved there. Tests with a stub link: *Changing a context is not adding to it*; an
      add made once a rule lets the asker change `vm`'s node, and never in Harbor's context as in
      `wholeNodeRuleTest`; *A project added from afar*; *Added from afar, its secret not set*
      [needs: ask.link (node-login 5.3)] [needs: who.context (organisation-membership 6.4)]
- [x] 6.5 Apply for another node's project sends the presser's own asks and relays that node's answer (design D19):
      no `see` before the proposal, no `before` in the edits, a refusal to the presser alone. Tests with a stub
      link: *Another node's project changed in between*, *The slug taken in between*, no answer by the deadline
      [needs: ask.remote (node-login 7.2)]

## 7. The ops repository

- [x] 7.1 `infra/deploy/deploy.sh`: `import` pulls `projects.history.jsonl` when the machine has it; `export` counts
      the machine's lines, refuses when the overlay's copy has fewer, and never uploads the history;
      `runtime-files` prints `pulled projects.history.jsonl`. Tests in `src/chat/teams/deploy.test.ts`: the
      refusal, the import, today's export with no history, and the `runtime-files` output
- [x] 7.2 `infra/README.md`: import before export once the bot writes; `secrets/` stays on the machine. Checked
      against 7.1's tests

## 8. Rollout

- [x] 8.1 Default-shape tests with `CONFIG_WRITES` unset: no new command, no new tool in a session's list, the file and
      the history never written, the base prompt fixtures and every recorded call unchanged (`npm test`)
- [x] 8.2 `docs/rollout.md`: the ledger row "Changes from the chat": bucket 2, `CONFIG_WRITES=1` with `RULES=1`,
      default n/a (it stays an installation's own setting), and what to watch. Checked by reading the row against design D14
- [ ] 8.3 The canary per the design's migration plan, step 2, with its findings in the ledger row's notes

## 9. A node with no project

- [x] 9.1 `src/projects.ts`: `loadProjects` and `parseRegistry` take `{mayBeEmpty}`, set where `CONFIG_WRITES` is in
      force by the start (`src/chat/root.ts`), the reload (`src/chat/core/operate.ts`), the store's candidate check,
      re-read and completion (`src/confighistory.ts`), the inventory and the sources commands (design D20). Tests in
      `src/projects.test.ts`, `src/confighistory.test.ts` and `src/chat/core/operate.test.ts`: *A node started with
      no project*, *The only project taken out* (also stopped before the file), *Not where the bot does not write*
      (a start, and a reload that keeps the registry in force)
- [x] 9.2 What a node with no project says: the Home of its own workspace names the add (`{kind: 'onboarding',
      empty}` in `src/chat/views.ts`, rendered by Slack's `onboardingHomeBlocks`, `src/chat/teams/cards.ts` and
      `src/chat/web/webviews.ts`, where it names the command line), a client workspace keeps the view it had, and
      `noProjectsReason` ends with the add. Tests in `src/chat/core/operate.test.ts`, `src/chat/slack/blocks.test.ts`,
      the Teams and web golden files (one new entry each), and `src/chat/core/commands.test.ts`, *The first project*
      (a question answered with the add, then `/aven add` typed in any channel)
- [x] 9.3 `docs/runtime-config.md` and `docs/configuration.md`: an empty list and where it loads; the ledger row
      names it. Checked against 9.1's tests

## Workflow follow-up

- Archive with `/openspec-archive-change` after the merge, and after `shared-tools`: this change's `host-tools`
  delta restates that change's text of two requirements and renames one of them.
