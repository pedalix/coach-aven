# The model: the target as one small state machine

`docs/vision.md` says what CoachAven should become and `docs/architecture.md` says how. This
directory says the same thing a third time, in a form a machine can check: a state machine in
[Quint](https://quint-lang.org), with the people who would attack it built in.

It exists so that the changes that specify the target (`organisation-membership`,
`session-authority`, `node-login`, `shared-tools`, `chat-write-path`, `shared-sessions`, and
`agent-inventory` for what `see` shows) are written against one skeleton, and so that a
contradiction shows up here, in minutes, instead of in the code.

| File | What it is |
|---|---|
| `aven.qnt` | The machine: the kernel, what can happen, what must always hold. |
| `stories.qnt` | 92 stories: the scenarios of the vision and the attacks on them, step by step. |
| `personalNodes.qnt` | Seven checks of device identity, local confirmation and holder grants for web conversations. |
| `check-guards.mjs` | Takes one guard out of the machine at a time and checks that a story fails. |
| `check-tasks.mjs` | Reads the seven changes' task lists and checks what each task waits for in another block. |

## The kernel

Three nouns and one verb. Everything else in the target is said with them.

- **who**: a person, as the node knows them or as their organisation's sign-in confirms them; or
  sessions, named by where they run.
- **what**: a thing on a node: a tool, a session, a project, an organisation's context, the node.
- **rule**: who may do what to a thing, until when. Kept by the node that has the thing.
- **ask**: every action is an ask to the node that has the thing. That node checks its rules and
  answers.

A thing's owner needs no rule and writes its rules: a session's owner is whoever opened it, and
everything else on a node belongs to the node's operators. A rule on a container covers what is in
it. An organisation is a key: it admits nodes and removes them, and names the provider its people
sign in at, if it has one. The hub carries asks between nodes. It can change none of the three nouns
and admits nobody.

`allowed` in `aven.qnt` is the one check. It is nine lines long:

```quint
def allowed(a: Ask): bool = and {
  nodeOf(a.on) == a.to,                                // the node that has the thing decides
  a.from == a.to or accepts(a.to, a.org, a.from),      // from elsewhere: only a member node
  or {
    a.from == a.to and owns(a.person, a.on),           // the owner, on the node itself
    a.from == a.to and a.act == Change and localOps.get(a.to).contains(a.person),
    cfg.rules.exists(r => r.may == a.act and within(a.on, r.on) and inForce(r) and covers(r.who, a)),
  },
}
```

The middle line of the three is the one refinement: a node's operators write the rules of
everything on their node, a session included. To watch somebody's session, write into it or approve
for it, an operator first writes a rule, and the session's owner can read it.

Three things follow from the same four words and are worth knowing before reading the stories:

- **Holding an organisation.** While a node holds an organisation, that organisation's operators
  may see its context there: one rule, in the table from the join to the leave. A rule that names
  an organisation, as who or as the context it is about, lasts one stay in it, so no rule waits
  for whoever comes under that name later. A rule that the organisation's people wrote and that
  names none of this stays: no rule falls with the right of whoever wrote it.
- **A session nobody owns.** A routine's session acts for nobody: its asks name no person and
  nobody speaks in it. It has what rules give it, and it is the only session that may hold a rule
  without an end, written by the operators of its own node.
- **A member is a person where they are signed in.** A rule for a member serves that person from a
  node that holds their sign-in, and nobody else on that node.

## What must always hold

The twelve invariants of `aven.qnt`, in plain words (the eighth row is three of them). The
simulator checks all of them after every step.

| # | Invariant | It says |
|---|---|---|
| 1 | `nothingWithoutARule` | Whatever a node did, it did to a thing it has; and the thing's owner asked for it on the node itself (or one of the node's operators changed it there), or a rule of that node allowed it at that hour and the asker was who the rule names, by the provider that the entry on that node named then. |
| 2 | `rulesComeFromOwners` | Every rule was written by the thing's owner or through a change the node itself checked. A rule for one session has an end, unless the session is a routine of the node that wrote it. |
| 3 | `onlyTheKeyAdmits` | Everything signed with an organisation's key was signed on the node the key was made on, by one of its operators. What a node that is not rogue holds of an organisation was signed with the key it pinned when it joined, and it did nothing for another node but one that this key had admitted and its entry did not name as removed. |
| 4 | `onceAndReallySent` | What a node did for another node was sent by the node it names, and was done once. |
| 5 | `removalIsBounded` | No sign-in of a disabled account outlives the disabling by more than the sign-in lifetime. (A node's removal waits for the entry to be heard, and for no clock.) |
| 6 | `organisationsDoNotMix` | An ask made in one organisation's name touched nothing of another's and was shown nothing of another's. |
| 7 | `sessionActsAsOwner` | A session's ask names its owner, whoever spoke in it. |
| 8 | `onlyWhatIsPlugged`, `riskyWasApproved`, `onlySpeakersCause` | On a node that is not rogue: a session calls only tools plugged into its project; what is risky was approved by somebody who may approve for the session; only somebody who may write into a session made it act, or nobody, in a routine's. |
| 9 | `changesAreRecorded` | A node's version counts exactly the changes in its record. |
| 10 | `rulesKeepToTheirPin` | A rule that names an organisation, as who or as the context it is about, is on a node that holds that organisation, and dates from the node's present stay in it. |

## Who attacks it

- **The hub**: delivers an ask twice or late, makes asks up.
- **Whoever carries the two pastes**: hands a newcomer the admission of another organisation under the
  same name, one meant for another node, one that nobody signed, or an entry that was changed.
- **A provider run by an attacker**: confirms anybody, in any group.
- **A rogue member node**: skips every check of its own and sends whatever it likes under its own
  key. A removed one goes on doing so.
- **Whoever gets the organisation's key file**: admits whom she likes.
- **A person who signs in on the wrong machine.**
- **The clock**: sign-ins and rules end; accounts are disabled without anybody being told.

## What the design knowingly does not prevent

Each of these is a story that passes. They are decisions, not oversights.
[`docs/architecture.md`](../../docs/architecture.md#what-the-design-knowingly-does-not-prevent)
has the same six with what limits each.

| Risk | Story | What happens |
|---|---|---|
| R1 The code and the admission go by whatever channel the two operators use. | `wrongAdmissionTest` | Whoever can change the admission on its way gives a newcomer an organisation of her own under the real name, and shows herself its picture. She changes it only once its owner lets the organisation's operators change it, and she gets nobody into the real organisation. The id is another one: the operators who compare it are not caught. |
| R2 A person signs in on a rogue node. | `phishedSignInTest` | That node can ask in the person's name, for what rules give that person, until the sign-in ends and for as long as it can renew it: the organisation bounds that at its provider. It cannot act as anybody else, and it is not the owner of their sessions elsewhere. |
| R3 The sessions of one project share a sandbox. | `sandboxNeighbourTest` | One session can use another's control channel to the bot, and the bot cannot tell. A risky call still waits for a person in the other session's thread (`neighbourCannotApproveTest`). |
| R4 A removal waits. | `removalWaitsTest`, `removedNodeTest` | An account disabled at the provider keeps working until its sign-ins end; no new one is given (`removalNoNewSignInTest`). A member that has not heard the entry that removes a node goes on serving that node until it does. |
| R5 A rogue member node skips its own checks. | `otherOrganisationTest` | What a holder opened to the organisation's nodes, a rogue member node gets, whatever it says about who is asking. The holder's rules are the holder's only protection. |
| R6 One node keeps the organisation's key. | `lostKeyTest`, `takenKeyTest` | Lost, the members go on as they are and nobody admits or removes a node again. Taken, whoever has it admits herself. |

## Running it

Node.js is enough; `npx` fetches Quint (Apache-2.0). The version is pinned because the
`invariant` and `observation` keywords are recent.

```sh
cd openspec/model
npx -y @informalsystems/quint@0.35.0 test stories.qnt                 # the stories, about 2 min
npx -y @informalsystems/quint@0.35.0 test personalNodes.qnt           # the web device checks
npx -y @informalsystems/quint@0.35.0 run aven.qnt --max-samples=300000 --max-steps=40   # random runs, about 4 min
node check-guards.mjs                                                  # every guard is needed, 6 to 15 min
```

`test` runs every `run` of `stories.qnt` whose name ends in `Test`. `run` plays random traces of
`step` (any actor, honest or not, does any one thing) and checks every `invariant` after each step;
it also reports how many traces reached each `observation`, because an invariant over a record that
never fills proves nothing. The first `run` downloads Quint's evaluator into `~/.quint`.

Last run, on 2026-12-12, with Quint 0.35.0:

- `test`: 92 stories pass.
- `run`: 300 000 random runs of 40 steps, no invariant violated (four minutes on twelve cores). Each
  of the fifteen observations was reached, some hardly: a rule written from another node in one run,
  a change on another node in 11, a grant that was used in 17. The stories, not the random runs, are
  what exercises those.
- `check-guards.mjs`: 68 guards, and each has a story that fails without it.
- `verify` (the model checker, Apalache 0.62.4, which needs Java 21) was tried once, on the first
  version of the model, to a depth of two steps. It checked every invariant after the first step
  and ran into its 25-minute limit in the second, without a violation. It was not repeated. So the
  model is simulated, not model-checked.

## Every guard is needed

`check-guards.mjs` removes one guard at a time. Without it, these stories fail:

| Without the guard | Stories that fail |
|---|---|
| an ask from a node that is no member is heard | `notAMemberTest`, `otherOrganisationTest`, `removedNodeTest` and 1 more |
| a node answers for a thing it does not have | `phishedSignInTest` |
| a rule counts after its end | `grantEndsTest` |
| an ask is acted on twice | `replayTest` |
| an ask nobody signed is acted on | `forgeryTest` |
| an organisation's people reach another organisation's things | `contextsStayApartTest`, `wholeNodeRuleTest` |
| a rule for one organisation serves an ask made in another's name | `otherOrganisationTest` |
| a rule for one member serves any member | `shareIsPersonalTest`, `watchFromAfarTest` |
| an owner is believed from afar | `otherOrganisationTest`, `phishedSignInTest` |
| a node's operator enters a session without writing a rule | `operatorNeedsTheRuleTest`, `operatorWritesTheRuleTest` |
| a node's operator is believed from afar | `localIsLocalTest` |
| a person known only locally is believed from afar | `localIsLocalTest` |
| a node may claim a session it does not run | `grantTest` |
| a session reaches another organisation's context | `contextsStayApartTest` |
| a rule for the organisation's other nodes serves this node's sessions | `nodesRuleIsForOtherNodesTest` |
| a context's rule covers the whole node | `operatorEntersTest`, `remoteOperatorTest` |
| a rule for one session has no end | `endlessRuleOnlyForOwnRoutineTest`, `grantTooLongTest` |
| a rule without an end is given to somebody's session | `grantTooLongTest` |
| a rule without an end is given to another node's session | `endlessRuleOnlyForOwnRoutineTest` |
| a rule names an organisation the node does not hold | `ruleForAContextNeedsItTest`, `ruleNeedsItsOrganisationTest`, `ruleOnAContextNeedsItTest` |
| a rule about a context does not name its organisation | `leaveTakesTheContextsRulesTest`, `ruleOnAContextNeedsItTest` |
| a rule for a context's sessions does not name its organisation | `leaveTakesTheContextsRulesTest`, `ruleForAContextNeedsItTest` |
| a rule is written about another thing | `operatorEntersTest`, `ruleAboutAnotherThingTest` |
| a change from afar is not checked for sense | `operatorEntersTest` |
| a rule taken back stays | `grantRevokedTest`, `missingToolTest`, `noRuleNoCallTest` and 2 more |
| a new rule is not stamped by the node | `agentAsksAgentTest`, `grantForAnotherNodeTest`, `grantTest` and 19 more |
| anybody may write into a session | `noSpeakerOnlyInARoutineTest`, `operatorNeedsTheRuleTest`, `unshareTest` and 1 more |
| a turn nobody started runs in somebody's session | `noSpeakerOnlyInARoutineTest` |
| a session calls a tool that is not plugged in | `notPluggedInTest` |
| a risky call needs no approval | `approvalNeedsARightTest` |
| a session asks in the speaker's name | `operatorJoinsNoRightsTest`, `operatorJoinsTest`, `operatorWritesTheRuleTest` and 1 more |
| anybody takes a node into an organisation | `joinNeedsTheOperatorTest` |
| a node can be made to join another organisation under a name it holds | `rejoinTest` |
| a node joins with an admission nobody signed | `admissionNobodySignedTest` |
| a node joins with the admission of another organisation | `admissionOfAnotherKeyTest` |
| a node joins with the admission of another node | `admissionIsForOneNodeTest` |
| a node joins with an entry nobody signed | `joinWithAChangedEntryTest` |
| a node counts as a member without an admission | `keeperLeavesTest`, `leaveTakesItsRulesTest`, `leaveTakesTheContextsRulesTest` and 5 more |
| a removed node still counts | `admittedAgainTest`, `keeperLeavesTest`, `olderEntryTest` and 4 more |
| an organisation's word is given where its key is not kept | `lostKeyTest`, `onlyTheKeyAdmitsTest`, `providerNeedsTheKeyTest` and 1 more |
| anybody on the node that keeps the key gives the organisation's word | `admitNeedsTheOperatorTest` |
| the node that keeps the key is removed | `keeperIsNotRemovedTest` |
| admitting a removed node again leaves it removed | `admittedAgainTest` |
| an entry nobody signed is taken | `forgedEntryTest` |
| an entry signed with another key is taken | `pinnedOnceTest` |
| an older entry is taken | `olderEntryTest` |
| the sign-ins made under another provider stay | `providerChangesTest` |
| anybody makes an organisation on a node | `createNeedsTheOperatorTest` |
| an organisation is made under a name the node holds | `createUnderAHeldNameTest` |
| a node that heard it was removed goes on asking for its sessions | `removedAndToldTest` |
| a node that heard it was removed goes on asking for its people | `removedAndToldPersonTest` |
| anybody takes a node out of an organisation | `leaveNeedsTheOperatorTest` |
| the node that keeps the key leaves the others behind | `keeperLeavesLastTest` |
| leaving keeps the rules that named the organisation | `keeperLeavesTest`, `leaveTakesItsRulesTest`, `leaveTakesTheContextsRulesTest` |
| leaving keeps the sign-ins made on the node | `leaveTakesItsRulesTest` |
| a sign-in by any provider counts | `grantTest`, `pictureNeedsARuleTest`, `providerNamedLaterTest` and 1 more |
| a sign-in never ends | `removalWaitsTest` |
| a sign-in is not bound to a node | `localIsLocalTest`, `newMachineTest`, `otherOrganisationTest` and 2 more |
| a member is proved by somebody else's sign-in on the node | `providerChangesTest`, `shareNeedsHerSignInTest` |
| a node proves one person with another's sign-in | `addNeedsAnApplierTest`, `grantEndsTest`, `grantRevokedTest` and 6 more |
| a disabled account signs in | `removalNoNewSignInTest` |
| somebody signs in where the entry names no provider | `noProviderNoPeopleTest` |
| a change in the chat is applied by anybody | `addNeedsAnApplierTest` |
| a tool nobody opened is plugged in | `addNeedsARuleForItsNodeTest`, `addNeedsAnOpenToolTest` |
| a rule for another node's sessions makes a tool available here | `addNeedsARuleForItsNodeTest` |
| a risky call from another node names no approver | `riskyCallNamesItsApproverTest` |
| only a rule on the tool itself makes it available | `nodeWideRuleOpensItsToolsTest` |
| seeing a container shows everything in it | `wholeNodeRuleTest` |

## What the model is not

- **Not a proof about the code.** It checks the design. The code is checked by its tests; each
  block's `design.md` has a `## Model` table from guards and stories to its requirements, and block
  3 turns the stories that concern the check into unit tests of the same name.
- **Bounded.** A small cast (four nodes, four people, two organisations, seven sessions), traces of
  40 steps, random sampling. The simulator finds counterexamples; it does not prove their absence.
- **Coarse.** What the specifications say and the model does not:
  - Cryptography is one fact per ask ("the node it names sent it"), and one per entry and admission
    ("this key signed it"). A node is one name: that a name keeps the key it was first proved with,
    whatever the hub lists later, is block 4's; that an admission names a key beside the name, and a key
    keeps the name it was admitted under, block 2's.
  - Time is whole hours: a rule taken back during an hour counts as usable for that hour.
  - A sign-in is one fact, not a token and a signature, and every node sees it at once: how its
    proof travels with an ask, that it is a fresh authentication, and that a renewal keeps the
    first one's time, are blocks 2 and 4.
  - An entry reaches another node in one step of its own (`hear`), from anybody and in any order. That it
    travels with introductions and refusals, and to whom, is block 4's.
  - A person is one name everywhere. How a node's own chat knows a person, and when that person's
    sign-in counts for them, is block 2's.
  - Every node here names its operators. The specification turns rules on only where they are
    named (block 3).
  - A rule read from the configuration is not told from a written one. That the first gives what
    it gives only in the session's own conversation is block 3's requirement; that the one rule of
    holding an organisation is read and not written, block 2's and 3's.
  - What a node learned of another node's tools is never out of date here. The question it puts to
    learn it, and which rules `rules` shows to whom, are not modelled.
- **Static.** Sessions exist from the start; opening one is an ask whose effect is not modelled.
  Configuration is one set of tools per project, and the projects are fixed. A node that leaves
  drops its sign-ins at once; in the specification an ask it sent before may still be served until
  its deadline.
- **Three additions of the plan are not modelled as such** (`shared-tools` and `chat-write-path`,
  each design's *Model*):
  - *Adding a project* (`config-writes`) and its undo: the model's edits are the three on a
    project's tools. Who may add one is the model's `change` on the
    node, which `wholeNodeRuleTest` exercises for projects already there; that an add from another
    node lands only in the organisation the ask is made in is `reaches` applied to the edit, and no
    story exercises it.
  - *A project's memory* (`memory-<slug>`) is one more tool of its node to the model: plugged,
    opened by a rule and called as any tool, with no story of its own. That it reads the host's copy
    and returns no logged answers is `shared-tools`' requirement. That it belongs to its project's
    organisation, which no tool of the model does, is the specification's: `reaches` and `available`
    in `src/rules.ts` carry it as clauses marked *not in the model*, and `check-kernel.mjs` takes
    each out in turn.
  - *A person's own client* at a project's path is one more session of the project to the model,
    with an owner and asks in the owner's name. That nobody watches, writes into or approves for it,
    the path, the functions it lists, the session's id and which sign-in counts for its person are
    the specifications', not the model's.
- **Not in CI.** Running it is a step of changing the design, not of every build.

## The tasks across the blocks

The seven changes are built in parallel, so a task says what it waits for. In a `tasks.md`, the
task that completes an interface another block builds on carries `[provides: who.verify]`; a task
that cannot be done without it carries `[needs: who.verify (organisation-membership 2.5)]`. A task
without a `needs` tag waits only for the earlier tasks of its own change.

```sh
node openspec/model/check-tasks.mjs           # every need has one providing task; the tasks can be ordered
node openspec/model/check-tasks.mjs --write   # after renumbering tasks: rewrite each need with its task
```

It prints two tables. The first, per block, is in
[`docs/architecture.md`](../../docs/architecture.md#building-them-in-parallel). The second is this
one: the task in the third column completes the interface, and the tasks in the fourth wait for
it. On 2026-12-12: 256 tasks; 190 need no other block, and the other 66 carry 90 needs between them.

| Interface | What it is | Completed by | Needed by |
|---|---|---|---|
| `inventory.document` | the inventory of a node as a document, version 1 | `agent-inventory` 1.6 | `session-authority` 8.3; `node-login` 7.2; `shared-tools` 5.1; `chat-write-path` 5.4 |
| `inventory.loaded-config` | the fingerprint of the configuration in force, and who loaded it | `agent-inventory` 3.3 | `chat-write-path` 2.2, 2.3 |
| `who.entry` | an organisation's entry, its validation and its id | `organisation-membership` 1.2 | `node-login` 6.4, 10.6 |
| `who.admission` | an organisation's key, its signed entry and an admission, with their verifiers | `organisation-membership` 10.3 | `node-login` 10.2, 10.3, 10.4, 10.7, 10.9, 10.10, 10.11 |
| `who.context` | a node's contexts, and a project's organisation | `organisation-membership` 6.4 | `session-authority` 8.2; `node-login` 6.1, 6.4, 10.4; `shared-tools` 3.3; `chat-write-path` 1.5, 1.6, 6.2, 6.4 |
| `who.sign-in` | a sign-in on the node, from the command line or the chat, and its renewal | `organisation-membership` 5.5 | `node-login` 6.4; `shared-tools` 6.4 |
| `who.verify` | the verifier of a proof, with the pinned provider's keys | `organisation-membership` 2.5 | `session-authority` 8.1; `node-login` 6.2, 10.9; `shared-sessions` 2.4 |
| `rules.check` | the check, a pure function | `session-authority` 1.2 | `node-login` 6.3, 8.1; `shared-tools` 4.3; `chat-write-path` 3.2, 3.3; `shared-sessions` 2.3 |
| `rules.session` | a session's owner and a turn's speaker, kept | `session-authority` 3.2 | `node-login` 8.1; `shared-tools` 6.2; `chat-write-path` 4.5, 4.6, 4.9; `shared-sessions` 2.2 |
| `rules.table` | the table: the derived rules and the journal of the written ones | `session-authority` 4.2 | `node-login` 8.1, 8.2; `shared-tools` 1.2, 3.1, 6.1; `shared-sessions` 2.3 |
| `rules.commands` | `allow`, `revoke`, `rules`, and the command line's request to the running bot | `session-authority` 4.6 | `node-login` 1.3, 7.1; `chat-write-path` 3.4, 3.6, 4.1, 4.8; `shared-sessions` 4.1, 5.6 |
| `rules.calls` | the check of each call the bot serves, and the approval of a risky one | `session-authority` 5.3 | `shared-tools` 2.4, 4.1, 6.4; `shared-sessions` 2.4, 3.4 |
| `rules.record` | the record of every ask | `session-authority` 6.1 | `node-login` 6.3; `shared-tools` 4.4, 6.2, 7.3; `chat-write-path` 3.2; `shared-sessions` 3.2 |
| `ask.cli` | `aven login`, `logout`, `start`, `status` | `node-login` 1.5 | `organisation-membership` 8.3 |
| `ask.peers` | listings, the table of nodes, introductions | `node-login` 4.4 | `organisation-membership` 8.3, 10.11; `shared-tools` 3.3; `chat-write-path` 4.9 |
| `ask.link` | one envelope per ask, and the receiver's order of checks | `node-login` 5.3 | `shared-tools` 3.3, 4.1, 6.4, 7.3; `chat-write-path` 6.1, 6.2, 6.4; `shared-sessions` 3.1, 3.2 |
| `ask.remote` | a command about a thing of another node, and the picture across an organisation | `node-login` 7.2 | `shared-tools` 5.2; `chat-write-path` 6.3, 6.5; `shared-sessions` 5.1 |
| `ask.question` | what a node opens to a member node, answered from the rules | `node-login` 8.2 | `shared-tools` 3.2 |
| `tools.defined` | a node's tools and a project's plugged tools, loaded | `shared-tools` 1.2 | `chat-write-path` 1.2 |
| `tools.catalogue` | what member nodes open, asked and kept | `shared-tools` 3.4 | `chat-write-path` 6.1 |
| `tools.call` | the call of another node's tool, on both sides, with its record | `shared-tools` 4.4 | `chat-write-path` 5.3 |
| `tools.memory` | a project's memory as a tool of its node | `shared-tools` 7.1 | `chat-write-path` 1.2 |
| `change.store` | the checked write of the configuration, and its history | `chat-write-path` 2.4 | nothing yet |
| `change.edits` | plug, unplug, undo, add and a new tool, one function for every way in | `chat-write-path` 3.6 | nothing yet |
| `change.chat` | the chat's verbs and the proposal that waits for Apply | `chat-write-path` 4.5 | nothing yet |
| `change.secrets` | a tool's secrets on its node | `chat-write-path` 5.1 | nothing yet |
| `share.rules` | who may watch, write and approve a session, on its card | `shared-sessions` 5.6 | nothing yet |
| `share.stream` | the watching thread and its asks | `shared-sessions` 5.4 | nothing yet |
| `share.local-session` | a session of the machine's own web chat, shared like any other | `shared-sessions` 6.1 | nothing yet |

## Changing the design

Change the model first. A new guard comes with a story that fails without it, and a line in
`check-guards.mjs`. Then change the specifications. If a specification needs something the model
forbids, one of the two is wrong: decide which before writing code.

## Holding the code to the model

The check in the code (`src/rules.ts`) mirrors the kernel function by function. Three things keep
it there.

- **The stories are tests.** A story of `stories.qnt` that a task names is a test of the same name
  in `src/rules.test.ts`, over the same cast (`src/fixtures/model/cast.ts`).
- **The model's own answers are replayed.** `oracle.qnt` runs the machine and, in the state before
  every step, puts one ask to the model's `allowed` and `fits`, one session to `hostAllows`, and
  every project and tool to `available`. `gen-samples.mjs` writes the answers to
  `src/fixtures/model/samples.json.gz` (12 000 questions over 4 198 states), and
  `src/rules.model.test.ts` requires the code to give the same answer to each, at every `npm test`.
  A random ask is almost always refused for a dull reason, so most questions are shaped after a
  rule in the table and a sign-in that is kept, with one thing wrong: the person, the node, the
  organisation, the verb or the time. Half of the traces also put rules, sign-ins and admissions
  straight into the state, or change what a node's entry says, because the machine rarely writes a rule on a whole node or one that has ended, and
  a clause that no state exercises is a clause that nothing checks. Those states need not be
  reachable: there the code is compared with the model as a function.
- **The tests are shown to notice a broken check.** `check-kernel.mjs` takes one clause out of a
  copy of `src/rules.ts` at a time (fifty-five of them: in `reaches`, `covers`, `allowed`, `fits`,
  `available` and the check before a session asks) and requires a test to fail. It is to the code
  what `check-guards.mjs` is to the model. On 2026-12-12 every clause was caught, fifty of them by
  the replay alone. The other five are not the model's to catch, and tests in `src/rules.test.ts`
  hold them: nobody, in whose name a routine's session asks, is never one of a node's operators (the
  model's cast has no node where that could be otherwise); an end that is no moment; and the three
  clauses about the organisation of a project's memory, which the model does not have.

After the model changes: `node openspec/model/gen-samples.mjs` (the same seed gives the same
file), `npm test`, then `node openspec/model/check-kernel.mjs`, and commit the fixture. A
difference the replay then shows is the code not having followed the model. A clause the last
script reports as missed needs questions of that kind in `oracle.qnt`, not more of the same.
