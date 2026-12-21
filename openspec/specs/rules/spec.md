# rules Specification

## Purpose
Who may do what to a thing on a node: one table of rules, derived from the node's configuration and written at
run time, and one check that decides a session's calls, approvals, the rules' own edits, changes of the
configuration and every ask from another node. Who drives the node's own chat is still the chat's gates' to say.

## Requirements

### Requirement: A rule has one text form

A rule SHALL read `<who> <verb> <what> [until <time>]` everywhere. Who SHALL be a person the node knows
(`<surface>:<id>`, `<surface>:*`, `<surface>:group:<name>`), an organisation's (`<org>:<e-mail>`,
`<org>:group:<name>`), a thing for the sessions in it, or `nodes:<org>`. The verb SHALL be call, see,
change, open, watch, write or approve. What SHALL be `tool:<name>`, `session:<id>`, `project:<slug>`,
`context:<org>` or `node`; another node's thing SHALL carry `<node>/` before its name.

#### Scenario: A project's sessions

- **WHEN** the table holds `project:shop call tool:sources`
- **THEN** every session of `shop` may call the `sources` tool

#### Scenario: A person named in chat

- **WHEN** Owen runs `/aven allow @Mira write session:thread:1733832000.1234`
- **THEN** the rule is kept and shown as `slack:U0MIRA write session:thread:1733832000.1234`, and Slack renders the
  id as a mention of Mira

#### Scenario: Everyone a surface admits

- **WHEN** a rule names `slack:*`, `slack:T0HARB/*` or `mcp:group:support`
- **THEN** it names everyone in the home Slack workspace, everyone in the Slack workspace `T0HARB`, or everyone
  the people's endpoint says is in the group `support`

#### Scenario: Another node's agent

- **WHEN** a rule reads `project:server/shop open project:caldora`
- **THEN** the sessions of the project `shop` on the node `server` may open a session with `caldora`'s agent

#### Scenario: A word that is no verb

- **WHEN** somebody runs `/aven allow @Mira use tool:sources`
- **THEN** the command is refused, naming the seven verbs, and nothing is written

### Requirement: The table has two sources

A node's rules SHALL be the rules derived from its configuration and state at the moment of the check, and the
rules written in its journal. A derived rule SHALL come and go with its source. A written rule SHALL count from
when the node wrote it until its end or a `revoke`. A `revoke` of a derived rule SHALL keep it out of the table
for good; an `allow` of the same rule writes one back.

#### Scenario: A derived rule follows its source

- **WHEN** Owen, the operator of `caldora`'s node, gives `caldora` a `sources` block and runs `/aven reload`
- **THEN** the table holds `project:caldora call tool:sources`, derived from the registry, and nothing is written
  to the journal

#### Scenario: A derived rule revoked

- **WHEN** Mira, an operator of `shop`'s node, runs `/aven revoke project:shop call tool:sources` and later
  `/aven reload` with `shop`'s `sources` block unchanged
- **THEN** the rule stays out of the table, and `rules` lists it as revoked by Mira

#### Scenario: Allowed again

- **WHEN** Mira then runs `/aven allow project:shop call tool:sources for 2h`
- **THEN** the sessions of `shop` may call `sources` for two hours, by the written rule

### Requirement: Derived rules answer as today

With an empty journal the check SHALL give every ask the answer today's gates give: the node's operators own its
things but sessions; whoever may drive in a project's conversations may open and write there; whoever may read along may
see the project; `messaging.accept` lets the agents and people it names open a session with the agent; a
project's sessions may call the tools plugged into it; a live `/aven grant` is a rule for the project that ends
with the grant.

#### Scenario: An open workspace

- **WHEN** the home workspace is open and Sam, who is in it, mentions the bot in `shop`'s channel and later
  replies in Owen's thread there
- **THEN** both are allowed, as today, by `slack:* open project:shop` and `slack:* write project:shop`

#### Scenario: An allow-list

- **WHEN** the client workspace `T0HARB` is on an allow-list without Sam and Sam mentions the bot there
- **THEN** no turn starts and Sam gets today's denial text, while `/aven status` still answers him

#### Scenario: Everyone is the node's operator

- **WHEN** `OPERATOR_CONTROLS` is unset on a Slack installation and Sam runs `/aven reload` from the home workspace
- **THEN** the reload runs, because every person of the home workspace owns the node's things, as today; `RULES=1`
  does not start there (*Rules need named operators*)

#### Scenario: Accepted agents and people

- **WHEN** `caldora` accepts `server/shop`, `*` and `user:mira@bluefin.example`
- **THEN** the table holds `project:server/shop open project:caldora`, one `project:<q> open project:caldora`
  for each project `q` of caldora's own domain, and `mcp:mira@bluefin.example open project:caldora`

#### Scenario: A grant

- **WHEN** Owen, the operator of `caldora`'s node, runs `/aven grant workflows` in `caldora`'s channel at 14:00
- **THEN** the table holds `project:caldora call tool:github.workflows until 14:30`, and the grant itself, its
  announcement and its token are what `project-grants` specifies

#### Scenario: Prod's shape

- **WHEN** the tests run over the prod-shaped and home-shaped registries and states
- **THEN** for every person, project and verb of those fixtures the check over derived rules and today's gate
  give the same answer, and the Slack call snapshots are unchanged

### Requirement: What the configuration gives, it gives in the conversation

A rule derived for the people of a chat surface SHALL let them write into a session only in that session's own
conversation. An ask to write into a session from anywhere else SHALL count only the session's owner and the
written rules.

#### Scenario: Somebody's direct-message session

- **WHEN** the home workspace is open, so the table holds `slack:* write project:shop`, and Sam asks from another
  conversation to write into Owen's direct-message session of `shop`
- **THEN** it is refused: the derived rule is today's answer to who may reply in a thread, and Sam cannot post in
  Owen's direct message

#### Scenario: A written rule reaches it

- **WHEN** Owen runs `/aven allow @Sam write session:dm:D0OWEN:shop`
- **THEN** Sam's ask from another conversation is allowed, by the written rule

### Requirement: The chat's gates decide who drives the chat

Who starts a conversation, replies in one, reads along or runs an operator command in the node's own chat SHALL be
decided by the chat's gates, and who gives an agent a task by its `messaging.accept`, with `RULES=1` as without it.
The table SHALL derive a rule for each of those answers, for `rules` to show and for the check to read; a `revoke`
of such a rule SHALL NOT change what the gate or the accept list answers.

#### Scenario: A derived rule of the chat revoked

- **WHEN** the home workspace is open, Mira, an operator, runs `/aven revoke slack:* write project:shop`, and Sam
  then replies in Owen's thread in `shop`'s channel
- **THEN** `rules` lists the rule as revoked by Mira, and Sam's reply starts a turn, as the drive gate says; the
  calls that turn makes meet the check, which no longer lets Sam write into Owen's session

#### Scenario: A task and the accept list

- **WHEN** `caldora` accepts `home/owen-ops`, and an operator runs `/aven allow project:home/quill open
  project:caldora` for an agent the accept list does not name
- **THEN** the rule is written and listed, and a task from `home/quill` is still answered `rejected: not accepted`

### Requirement: The journal keeps the written rules

Every `allow` and `revoke` the node acts on SHALL append one line to `rules.jsonl` in the installation directory,
holding the rule as the node stamped it; no line SHALL be rewritten or removed. At start the node SHALL replay it
in order, skipping a torn last line and an unknown operation. A rule past its end SHALL stop counting.

#### Scenario: A restart

- **WHEN** the bot restarts while `session:thread:1733832000.1234 call tool:sources until 16:00` is in force
- **THEN** after the restart the rule counts until 16:00, as before

#### Scenario: A torn line

- **WHEN** the bot stopped in the middle of appending a line
- **THEN** at start every complete line counts, the torn one is skipped, and the next append follows on a new line

#### Scenario: An end while the bot is down

- **WHEN** a rule ends at 16:00 and the bot starts at 16:20
- **THEN** no ask after 16:00 is allowed by it, and the journal still holds its line

### Requirement: Holding an organisation lets its operators see its context

For each organisation the node holds, the table SHALL hold one derived rule: the entry's operators group may `see`
the organisation's context on the node. Letting them `change` it SHALL be a rule the node's owners write.

#### Scenario: Revoked like any derived rule

- **WHEN** Owen, `vm`'s operator, runs `aven revoke bluefin:group:aven-operators see context:bluefin`
- **THEN** the rule stays out of the table, and `rules` lists it as revoked by Owen

### Requirement: A rule about an organisation lasts one stay in it

A written rule that names an organisation, as who or as the context it is about, SHALL count only while the node
holds that organisation, and only if it was written during the node's present stay in it. Each time the node reads
its contexts it SHALL take back every rule that fails this, with a line in the journal.

#### Scenario: Leaving

- **WHEN** `laptop` holds `harbor:group:operators change context:harbor` and `slack:U0SAM see context:harbor`, and
  Owen takes `laptop` out of Harbor
- **THEN** the journal gets a `revoke` of each, and no rule on `laptop` names Harbor (`leaveTakesItsRulesTest`,
  `leaveTakesTheContextsRulesTest`)

#### Scenario: Leaving and joining again while the bot is down

- **WHEN** Owen runs `aven org leave harbor` and then `aven org join` with `laptop`'s admission to `harbor` while its
  bot is stopped, and starts it
- **THEN** the rules written during the first stay are taken back at that start, and the context has its one
  derived rule

#### Scenario: What its people wrote stays

- **WHEN** Mira, of Bluefin's operators, wrote from `server` a rule that lets a chat person of `laptop` write into
  a session there, and `laptop` then leaves Bluefin
- **THEN** that rule stays, and `rules` shows it under her name: it names nobody of Bluefin, and no rule falls
  with the right of whoever wrote it

### Requirement: The node that has the thing decides

An ask SHALL be decided by the node that has the thing, and a node SHALL answer only for its own things. An ask
from another node SHALL be heard only when that node is a member node of the organisation the ask is made in, or
a pinned peer when the ask is made in no organisation's name.

#### Scenario: Another node's thing

- **WHEN** an ask reaches `laptop` about the tool `orders`, which `server` holds
- **THEN** `laptop` refuses it, whatever its rules say

#### Scenario: A node that is no member node

- **WHEN** `laptop` holds `nodes:bluefin call tool:notes` and a node that is no member node of Bluefin asks to call
  `notes` in Bluefin's name
- **THEN** the ask is refused (`notAMemberTest`)

### Requirement: Without a rule the answer is no

The check SHALL allow an ask only when, on the node itself, the thing's owner asks or one of the node's operators
asks to change it; or when a rule in force has the ask's verb, is on the thing or on a thing that holds it, and
covers the asker. A node holds its tools, contexts, projects and sessions; a context its projects and their
sessions; a project its sessions. Rules only permit: there is no deny and no order between rules.

#### Scenario: No rule

- **WHEN** Mira revoked `project:shop call tool:sources` and Sam's session of `shop` calls `sources`
- **THEN** the call is refused (`noRuleNoCallTest`)

#### Scenario: A rule on the project covers its sessions

- **WHEN** the table holds `project:shop call tool:sources` and Sam, not the node's operator, has a session of `shop`
- **THEN** his session may call `sources` (`projectRuleTest`)

#### Scenario: A rule on a context

- **WHEN** a rule lets Bluefin's operators change `context:bluefin` on `laptop`
- **THEN** it covers Bluefin's projects there and their sessions, and not `laptop`'s tools or Harbor's projects

#### Scenario: An ended rule

- **WHEN** a rule ended at 16:00 and an ask comes at 16:01
- **THEN** the rule does not count (`grantEndsTest`)

### Requirement: The deciding node judges who a rule covers

A rule's who SHALL cover an ask only as far as the deciding node can verify it itself: a `<surface>:` person only
when asking on this node; an organisation's member or group only with a proof valid on this node, on that
organisation's own things and in its name; a thing's sessions only when the asking session runs in that thing on
the node the ask comes from; `nodes:<org>` only for asks from another node.

#### Scenario: A chat person from afar

- **WHEN** `slack:U0MIRA write session:thread:1733832000.1234` holds and an ask from another node says it is Mira
- **THEN** the rule does not cover it (`localIsLocalTest`)

#### Scenario: A share is personal

- **WHEN** a rule names `bluefin:mira@bluefin.example` and Sam, signed in on Mira's node, asks
- **THEN** the rule does not cover Sam (`shareIsPersonalTest`)

#### Scenario: Contexts stay apart

- **WHEN** a rule on `laptop` lets `project:caldora` open `project:harborsite`, and caldora is Bluefin's and
  harborsite Harbor's
- **THEN** a session of caldora cannot open harborsite (`contextsStayApartTest`)

#### Scenario: A rule for the other nodes

- **WHEN** `server` holds `nodes:bluefin call tool:orders` and a session on `server` calls `orders`
- **THEN** that rule does not cover it (`nodesRuleIsForOtherNodesTest`)

#### Scenario: A node claims a session it does not run

- **WHEN** a rule lets `session:server/thread:1733832000.1234` call `orders` and `laptop` sends a call for a
  session of that id
- **THEN** the rule does not cover it (`grantTest`)

### Requirement: A session has an owner and a turn has a speaker

A session's owner SHALL be the person whose message or own client opened it, kept when the session restarts. A session a
routine, a poller or another agent's task opened SHALL have none, and its turns no speaker. Every other turn SHALL
keep its speaker, the person whose message or button started it, across a restart and in the queue. The node's
operators SHALL own every other thing on it, the command line included, and SHALL write the rules of its sessions.

#### Scenario: Owner and speaker

- **WHEN** Owen mentions the bot in `shop`'s channel and Mira replies in the thread
- **THEN** the session's owner is Owen, the first turn's speaker Owen and the second turn's speaker Mira

#### Scenario: A routine

- **WHEN** the routine `r1` fires in `shop`'s channel
- **THEN** its session `cron:r1:shop` has no owner and the turn has no speaker

#### Scenario: A queued turn after a restart

- **WHEN** the bot restarts while Mira's turn waits in the queue
- **THEN** the replayed turn's speaker is Mira

### Requirement: A session acts as its owner

Every ask a session makes SHALL name the session and its owner, never the turn's speaker; a session nobody owns
SHALL name no person. Such a session SHALL have only what rules give that session, its project or its node, and
nothing for running on the node.

#### Scenario: Somebody else speaks

- **WHEN** Sam let Mira write into his session and she makes it call `sources`
- **THEN** the call is asked in Sam's name and recorded with Mira as speaker (`operatorJoinsTest`)

#### Scenario: Her rights do not come with her

- **WHEN** only Mira may call `orders` and she makes Sam's session call it
- **THEN** the call is refused (`operatorJoinsNoRightsTest`)

#### Scenario: Plugged is not allowed

- **WHEN** `sources` is plugged into `caldora`, `project:caldora call tool:sources` was revoked, and Owen, the
  node's operator, and Sam each have a session of `caldora`
- **THEN** Owen's session may call `sources` and Sam's may not (`pluggedIsNotAllowedTest`, `ownerRightsOnlyTest`)

#### Scenario: A person's own client

- **WHEN** Nora's coding agent connects to `/mcp/caldora` on `laptop` (`shared-tools`)
- **THEN** the session `mcp:nora@bluefin.example:caldora` is owned by `mcp:nora@bluefin.example`, who is the
  speaker of each of its requests, and it is never a session nobody owns

#### Scenario: A routine is nobody

- **WHEN** `project:shop call tool:sources` was revoked and the session of the routine `r1` calls `sources`
- **THEN** the call is refused, though the node's operator set the routine up (`routineIsNobodyTest`); with
  `session:cron:r1:shop call tool:sources` written, it is taken and recorded with no person and no speaker
  (`routineTest`)

### Requirement: The session's node checks before the session asks

Before a session's ask is decided or sent, the node that runs the session SHALL check that the turn's speaker may
write into the session, a turn with no speaker passing only in a session nobody owns; that a tool asked for is
plugged into the session's project; and that a risky tool's call was approved by somebody who may approve for the
session.

#### Scenario: The speaker may no longer write

- **WHEN** Owen revoked Mira's `write` on his session while a turn she started is running, and the turn calls a tool
- **THEN** the call is refused (`unshareTest`)

#### Scenario: Nobody speaks in somebody's session

- **WHEN** a turn with no speaker runs in Sam's session and calls `sources`
- **THEN** the call is refused (`noSpeakerOnlyInARoutineTest`)

#### Scenario: Not plugged in

- **WHEN** a session of `caldora` asks for a tool that is not plugged into `caldora`
- **THEN** it is refused without asking the tool's node (`notPluggedInTest`)

### Requirement: Only the calls the bot sees are checked per session

The node SHALL check per session every call that reaches the bot, today the tools it serves over the session's
control channel. A tool the sandbox calls directly, the GitHub token included, SHALL stay with the whole project
as today; `allow` and `revoke` SHALL refuse a rule about such a tool, saying where it is changed instead.

#### Scenario: A served tool

- **WHEN** a session of `shop` calls a `sources` tool
- **THEN** the bot checks the call before it runs it, and records it

#### Scenario: A tool the sandbox calls directly

- **WHEN** Mira runs `/aven revoke project:shop call tool:monitoring`, an MCP entry the sandbox calls directly
- **THEN** the command is refused, saying that only taking the entry out of the project narrows it

#### Scenario: The GitHub token

- **WHEN** Owen runs `/aven allow project:caldora call tool:github.workflows for 1h`
- **THEN** the command is refused, naming `/aven grant workflows 1h`

### Requirement: A risky call waits for an approval

A tool SHALL be risky only where its holder's definition says so; what the tool says of itself SHALL NOT count. A
risky call SHALL wait for an approval, in the session's conversation, by somebody who may approve for the session.
It SHALL be refused on a refusal, after 10 minutes, after a restart of the bot, in a session with no conversation,
and in a session that opened before the tool was marked risky.

#### Scenario: The owner approves

- **WHEN** Sam's session calls a risky tool and Sam presses *Approve* in the thread
- **THEN** the call runs and the record names Sam as approver

#### Scenario: A neighbour presses the button

- **WHEN** Mira, who may write into Sam's session but not approve for it, presses *Approve*
- **THEN** she is told she may not approve, and the call keeps waiting (`approvalNeedsARightTest`)

#### Scenario: A tool's own hint

- **WHEN** a tool the holder marked risky describes itself as read-only
- **THEN** its calls still wait for an approval

#### Scenario: A routine's risky call

- **WHEN** the session of the routine `r1` calls a risky tool, and Mira wrote `slack:U0MIRA approve
  session:cron:r1:shop`
- **THEN** the call waits in the routine's channel until Mira approves it, and is recorded with no person and Mira
  as approver; without that rule nobody may approve it (`routineTest`)

#### Scenario: No conversation

- **WHEN** a session answering another agent's task calls a risky tool
- **THEN** the call is refused at once

#### Scenario: Marked risky while a session runs

- **WHEN** the holder marks a tool risky while Sam's session, which called it before, is open, and the session
  calls it again
- **THEN** the call is refused, nobody is asked, and the agent reads that a new conversation waits for the
  approval: this session's calls of the tool have no time to wait for a person

### Requirement: An approval shows what it approves

An approval SHALL show the tool, the function and the arguments that will be sent, and approving SHALL send
exactly those. A call whose arguments are too long to show whole SHALL be refused, never approved unseen.

#### Scenario: What Sam is shown

- **WHEN** Sam's session calls the risky tool `orders`, function `refund`, with an order number and an amount
- **THEN** the approval in the thread names `orders`, `refund` and both arguments, and *Approve* sends those

#### Scenario: Too long to show

- **WHEN** a risky call's arguments do not fit the approval's message
- **THEN** the call is refused, saying so, and nobody is asked

### Requirement: Writing a rule is a change of its thing

`allow` and `revoke` SHALL be `change` asks on the rule's thing, decided by the check wherever they come from. The
rule SHALL be about the thing asked about, end later than now and name only an organisation the node holds; a
`revoke` SHALL name a rule in the table. The node SHALL stamp a written rule with the asker and the time; what the
ask says of them SHALL NOT count.

#### Scenario: No self-grant

- **WHEN** Sam, not the node's operator, runs `/aven allow session:thread:1733832000.1234 call tool:orders for 1h` for his own
  session
- **THEN** it is refused: he does not own `orders` (`noSelfGrantTest`)

#### Scenario: About another thing

- **WHEN** an ask to change Sam's session carries a rule about the tool `orders`
- **THEN** it is refused (`ruleAboutAnotherThingTest`)

#### Scenario: A node's operator from another node

- **WHEN** an ask from another node says Mira allows somebody to approve for Sam's session on her node
- **THEN** it is refused: from there she is nobody special (`localIsLocalTest`)

#### Scenario: An organisation the node does not hold

- **WHEN** Owen runs `/aven allow kestrel:group:operators see project:caldora` and `laptop` holds no Kestrel context
- **THEN** it is refused, saying so, and nothing is written (`ruleNeedsItsOrganisationTest`); so is a rule about
  `context:kestrel` or for the sessions in it (`ruleOnAContextNeedsItTest`, `ruleForAContextNeedsItTest`)

### Requirement: Rules need named operators

With `RULES=1` an installation SHALL name at least one operator: by its driver's setting, by its list kept in
chat, or as the one person of the local sign-in link. Where nobody is named, so that everyone in the home workspace
runs the operator commands, the boot SHALL stop with one sentence that says how to name one.

#### Scenario: Nobody named

- **WHEN** a Slack installation whose operators list is empty starts with `RULES=1`
- **THEN** it stops, saying to name an operator first (`OPERATOR_CONTROLS=1`, then `/aven operators add`), and
  neither `rules.jsonl` nor `record/` is created

#### Scenario: The trial installation

- **WHEN** an installation runs the web chat with the local sign-in link and `RULES=1`
- **THEN** it starts: the link's one person is the node's operator

### Requirement: A rule for one session ends within four hours

A rule whose who is one session SHALL end within 4 hours, and SHALL last 30 minutes when no end is given. Only a
session nobody owns, on the node that writes the rule, SHALL take a rule without an end. A session of another node
SHALL count as owned, whatever that node says.

#### Scenario: Too long

- **WHEN** Owen allows a session of Sam's to call `sources` for 6 hours
- **THEN** it is refused, naming the 4-hour limit (`grantTooLongTest`)

#### Scenario: Thirty minutes

- **WHEN** Owen runs `/aven allow session:thread:1733832000.1234 call tool:sources`
- **THEN** that session may call `sources` for 30 minutes, the session next to it may not, and after 30 minutes
  neither may (`grantTest`, `grantEndsTest`)

#### Scenario: A routine's rule without an end

- **WHEN** Mira, an operator of `shop`'s node, runs `/aven allow session:cron:r1:shop call tool:sources`
- **THEN** the routine's session may call `sources` until the rule is revoked (`routineTest`)

#### Scenario: Another node's routine

- **WHEN** Owen, on `laptop`, allows `session:server/cron:r1:shop` to call a tool of `laptop` with no end
- **THEN** the rule lasts 30 minutes, as for an owned session, and the same rule `for 6h` is refused, naming the
  4-hour limit: only `laptop`'s own routine takes a rule without an end (`endlessRuleOnlyForOwnRoutineTest`)

### Requirement: The commands are the same everywhere

`allow <who> <verb> <what> [for <n>m|<n>h | until <time>]`, `revoke <who> <verb> <what>` and `rules [<what>]`
SHALL be offered as `/aven …` on Slack, `/…` on Teams and in the web chat, and `aven …` on the node's machine,
with the same text and the same answers. A mention SHALL stand for the person it names. `allow` SHALL answer with
the rule as the node keeps it.

#### Scenario: Chat and command line agree

- **WHEN** Owen runs `/aven allow @Mira watch session:thread:1733832000.1234` on Slack, and the machine's
  operator runs `aven allow slack:U0MIRA watch session:thread:1733832000.1234`
- **THEN** both are the same rule, each journal line naming its own asker, and Sam running either is refused with
  the same text

#### Scenario: The answer says whom the rule covers

- **WHEN** Owen runs `/aven allow @Mira watch session:thread:1733832000.1234 for 2h` at 14:00
- **THEN** the answer reads `slack:U0MIRA watch session:thread:1733832000.1234 until 16:00`, and says that a chat
  person is covered on this node only

### Requirement: The command line asks the running bot

A command that needs the bot SHALL leave it a request with a deadline in `control/` in the installation directory
and print the bot's answer; the bot alone SHALL write the journal. A request not taken within five seconds SHALL
be withdrawn by the command, and one the bot finds after its deadline SHALL be removed and never acted on. On its
own node the command line SHALL count as one of the node's operators.

#### Scenario: The bot is down

- **WHEN** `aven allow …` runs while the bot is stopped
- **THEN** after five seconds the command withdraws its request, says that the bot is not running and exits
  non-zero, and nothing is written then or later

#### Scenario: A request from yesterday

- **WHEN** the bot starts and finds a request whose deadline has passed
- **THEN** it removes the file and acts on nothing

#### Scenario: A file under the data root

- **WHEN** a process that writes the installation's data root, as the sources daemon does, puts a request file
  there
- **THEN** the bot never reads it: requests are read from the installation directory only

### Requirement: `rules` lists every rule that reaches a thing

`rules [<what>]` SHALL be a `see` ask on the thing, `node` when none is named outside a project's conversation. It
SHALL list the thing's owners and every rule in force on it, on what holds it, and on what it holds that the asker
may see. A session's owner SHALL always be shown the rules that reach the session. An ask made in an
organisation's name SHALL be shown no rule that names another organisation.

#### Scenario: A project's rules

- **WHEN** Sam runs `/aven rules` in `shop`'s channel
- **THEN** he sees the owners and every rule on `shop`, on its sessions, and on its context and node where they
  reach `shop`

#### Scenario: A container shows what the asker may see

- **WHEN** Bluefin's operators may see `node` on `laptop` and one of them asks for `rules node`
- **THEN** the list holds Bluefin's projects there and nothing of Harbor's (`wholeNodeRuleTest`)

#### Scenario: The owner reads who can get in

- **WHEN** `laptop` holds `bluefin:group:operators watch context:bluefin`, and Owen, who may not see that context,
  runs `/aven rules` for his session of `caldora`
- **THEN** the list shows that rule and who wrote it

#### Scenario: Another organisation's rules

- **WHEN** `laptop` holds `nodes:harbor call tool:notes`, and one of Bluefin's operators, who may see `node`
  there, asks from `server` for `rules node`
- **THEN** the answer lists no rule that names Harbor

### Requirement: `rules` shows each rule with its source

Each rule `rules` lists SHALL carry its source: the file or state it is derived from, or who allowed it and when.
A revoked derived rule SHALL be listed as revoked; a rule on a tool the sandbox calls directly, as not checked per
call.

#### Scenario: Derived and written

- **WHEN** `shop` has a `sources` block and Mira allowed Sam to watch one of its sessions
- **THEN** `rules` names the registry's `sources` block for the first rule, and Mira and the time for the second

### Requirement: The node records every ask

The node SHALL write one line for every ask it acted on and every ask it refused: the time, where it came from, in
whose name, the session and the speaker, the verb, the thing, the answer and the owner or rule that allowed it.
A line SHALL hold no message text and no tool input or output. Lines SHALL go to `record/<YYYY-MM>.jsonl` in the
installation directory, and SHALL be kept until the node's operator deletes a month's file.

#### Scenario: A refused call

- **WHEN** Sam's session is refused a `sources` call
- **THEN** the month's record has a line with the session, Sam as owner, the speaker, `call`, `tool:sources` and
  `refused`

#### Scenario: No text

- **WHEN** a turn's message and the tool's answer carry a marker string
- **THEN** the marker appears in no line of the record

### Requirement: Off until the installation turns it on

Without `RULES=1` there SHALL be no new command, journal, per-call check, approval or record, and every chat reply
and Slack call SHALL be today's. The five gates SHALL give today's answers, and sessions and turns SHALL still
keep their owner and speaker.

#### Scenario: Flag off

- **WHEN** `RULES` is unset and someone runs `/aven rules` in a project channel
- **THEN** it is a question to the agent, as today, and no journal or record file is created

### Requirement: A pinned peer's ask reaches the own organisation as things of none

An ask made in no organisation from a pinned peer SHALL reach the things of the node's own organisation as it reaches
the things of no organisation, so that a node's switch to an own organisation changes nothing for its pinned peers.

#### Scenario: A pinned peer after a switch-over

- **WHEN** `vm` sets `DEFAULT_ORG=harbor`, and `laptop`, pinned and in no organisation with `vm`, has a rule derived from `notes`'s accept list
- **THEN** that rule still covers `laptop`'s asks about `notes`, as before the switch
