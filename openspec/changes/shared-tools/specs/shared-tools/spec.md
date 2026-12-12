## Purpose

A node's agents use tools that live on any node of their organisation: the holder keeps the credential,
opens a tool by a rule, and decides every call; the calling node serves the tool to its sessions through
the bot and carries each call to the holder as one ask.

## ADDED Requirements

### Requirement: A node defines its tools once

The registry's top-level `tools` list SHALL define the node's tools, each with a unique name of letters,
digits, `-` and `_`, the address of an MCP server the bot reaches over HTTP, and either headers whose
`${NAME}` references the bot resolves on its own machine or a gateway route's `oauth` object. `risky:
true` SHALL mark a tool whose every call waits for an approval. A tool SHALL belong to the node.

#### Scenario: A tool on the server

- **WHEN** `server`'s registry holds `{"name": "monitoring", "url": "https://grafana.example/mcp", "headers":
  {"Authorization": "Bearer ${MONITORING_TOKEN}"}}` in its `tools` list
- **THEN** `monitoring` is one of `server`'s tools, not risky, and belongs to no project

#### Scenario: A command

- **WHEN** an entry of the `tools` list has a `command` instead of a `url`
- **THEN** the load fails naming the tool, and says that a command runs only in a sandbox, as a project's
  `mcp` entry

#### Scenario: One name twice

- **WHEN** the `tools` list names `orders` twice
- **THEN** the load fails naming `orders`

### Requirement: The credential stays with its holder

The bot SHALL call a tool's server itself, from its own host, with the credential its own machine holds,
minting a gateway route's token as `gateway-auth` does and keeping it in memory. No credential or token of
a tool SHALL be written into a sandbox, an envelope, a chat, a log or the record; a result that contains
one SHALL carry it redacted. A tool that asks the token a project's gateway entry gets from the same client
SHALL fail the load.

#### Scenario: A call from another node

- **WHEN** a session of `caldora` on `laptop` calls `monitoring`, which `server` holds
- **THEN** the token is read only on `server`; `laptop`'s sandbox and the envelope hold the function's name,
  its arguments and its result, and nothing of the credential

#### Scenario: A token a sandbox would also hold

- **WHEN** `server`'s registry defines the tool `orders` with the `oauth` request that `shop`'s gateway entry
  `gw` also makes with the installation's client
- **THEN** the load fails naming `orders`, `shop` and `gw`: every turn writes that token into `shop`'s
  sandbox, where it would open `orders` past the rules

#### Scenario: A gateway route as a tool

- **WHEN** `server`'s tool `orders` is a gateway route with an `oauth` object, and one of its own sessions
  calls it
- **THEN** `server`'s bot mints the route's token and keeps it in memory, and no token file is written into
  any sandbox

#### Scenario: A server that echoes its credential

- **WHEN** `monitoring`'s server answers an error whose text contains the value of `MONITORING_TOKEN`
- **THEN** the result that leaves the bot carries `[redacted]` in its place

### Requirement: A project plugs tools in by name

A project's `tools` field SHALL list the tools its new sessions reach through the bot: `<name>` for one of
the node's own, `<node>/<name>` for another node's. The bot SHALL serve each as an MCP server named after
the tool. The load SHALL refuse an own name the node does not define, two tools of one name, a name of the
project's `mcp` entries, `host` or `sources`, and another node's tool in a project of no organisation.

#### Scenario: Its own node's tool and another's

- **WHEN** `caldora` on `laptop` says `"tools": ["notes", "server/monitoring"]`, and a new session of
  `caldora` opens
- **THEN** the agent sees the MCP servers `notes` and `monitoring`, and the sandbox's MCP configuration is
  what it was without them

#### Scenario: One name from two nodes

- **WHEN** a project says `"tools": ["server/monitoring", "vm/monitoring"]`
- **THEN** the load fails naming both

#### Scenario: A local project

- **WHEN** a project without an `organisation` field says `"tools": ["server/monitoring"]`
- **THEN** the load fails, saying that only a project of an organisation reaches another node's tool

#### Scenario: A running session

- **WHEN** `server/monitoring` is plugged into `caldora` and `/aven reload` runs while a session of
  `caldora` is open
- **THEN** that session's tools stay as they were, and the next new session has `monitoring`

### Requirement: Plugging a tool in writes no rule

Plugging a tool into a project SHALL write no rule and derive none. A session SHALL call one of its own
node's tools only when its owner is one of the node's operators or a rule of the node covers the call, and
another node's tool only when that node's rules allow it.

#### Scenario: Plugged is not allowed

- **WHEN** `notes` is plugged into `caldora` on `laptop`, Owen is `laptop`'s operator, and Owen and Sam each
  have a session of `caldora`
- **THEN** Owen's session may call `notes` and Sam's is refused, until `laptop` holds a rule such as
  `project:caldora call tool:notes` (`pluggedIsNotAllowedTest`)

#### Scenario: A rule for the other nodes

- **WHEN** `server` holds `nodes:bluefin call tool:orders` and Sam's session of `shop` on `server` calls
  `orders`
- **THEN** `server` decides at once, sends nothing, and refuses: that rule is for the other nodes
  (`nodesRuleIsForOtherNodesTest`)

### Requirement: Nothing is open until its owner writes a rule

Another node's session SHALL reach a tool only under a `call` rule on the tool, or on its node, written with
`allow` by somebody the check lets change it. No tool SHALL be open by default: joining an organisation,
plugging a tool in, and a rule on an organisation's context SHALL open none.

#### Scenario: Mira opens the monitoring

- **WHEN** Mira, `server`'s operator, runs `/aven allow bluefin:group:staff call tool:monitoring`
- **THEN** sessions on other member nodes whose owners `server` can prove in `staff` may call
  `monitoring`, and `/aven rules tool:monitoring` shows the rule under her name

#### Scenario: Joining opens nothing

- **WHEN** `vm` joins `bluefin` and `server` holds no `call` rule that names Bluefin or a thing of `vm`
- **THEN** `server`'s answer to `vm`'s question of what it opens lists no tool

#### Scenario: A context holds no tool

- **WHEN** `laptop` lets Bluefin's operators change its Bluefin context, and Mira asks from `server` to let
  Bluefin's staff call `notes`
- **THEN** `laptop` refuses it: its tools are not part of the context (`operatorEntersTest`)

### Requirement: A holder answers what it opens to a member node

To a member node's question of what it opens (`node`), a node SHALL add each tool on which, or on whose
node, a `call` rule in force names the question's organisation or a thing of the asking node: the tool's
name, whether it is risky, and the functions its server last listed. The answer SHALL say nothing of who
may call.

#### Scenario: What the VM is shown

- **WHEN** `server` holds `bluefin:group:operators call tool:orders` and `project:shop call tool:monitoring`,
  `orders` is risky, and `vm` asks in Bluefin's name
- **THEN** the answer lists `orders`, risky, with its functions, and not `monitoring`: a rule for `server`'s
  own project opens nothing to `vm`

#### Scenario: Another organisation's rule

- **WHEN** `laptop` holds `nodes:harbor call tool:notes` and `server` asks in Bluefin's name
- **THEN** the answer does not list `notes`

#### Scenario: A grant for one session of the asker

- **WHEN** `server` holds `session:vm/thread:1733832000.1234 call tool:orders until 16:00` and `vm` asks at
  15:00
- **THEN** the answer lists `orders`

### Requirement: A node keeps what its member nodes open to it

A node SHALL ask a member node what it opens to it before a change plugs in one of its tools, and that
change SHALL read this answer (`config-writes`); it SHALL also ask at start and at `/aven reload` while a
project plugs one in, and at `aven inventory --org`. It SHALL keep the last answer with its time. A new
session SHALL be shown another node's tool with the functions of the kept answer, or with none.

#### Scenario: The holder does not answer

- **WHEN** `vm` asks `server` at `/aven reload` and `server` does not answer before the deadline
- **THEN** `vm` keeps the answer it had, with its time, and its inventory says when that answer was taken

#### Scenario: Taken back since

- **WHEN** `server` revoked the rule that opened `monitoring`, and `vm`'s kept answer still lists it
- **THEN** new sessions on `vm` still see `monitoring`, and each call of it is refused by `server`

#### Scenario: Nothing plugged from another node

- **WHEN** no project on `vm` plugs in another node's tool and `/aven reload` runs
- **THEN** `vm` asks no member node what it opens

#### Scenario: A new machine

- **WHEN** Owen, signed in on `vm`, asks to plug `server/monitoring` into `clientsite`, and `server` lets
  Bluefin's staff call it
- **THEN** `vm` asks `server` what it opens before the change is decided, and the change reads that answer,
  which lists `monitoring` (`newMachineTest`)

### Requirement: A call of another node's tool is one ask

After the checks its node makes before a session asks (`rules`), a call of another node's tool SHALL leave
as one `call` ask through the link (`node`), in the project's organisation, naming the session and its
owner, with the tool as its thing and the function and its arguments as its input. The holder's result
SHALL be the tool's answer to the agent.

#### Scenario: The new machine's agent

- **WHEN** Owen, signed in on `vm` from its chat, asks `clientsite`'s agent for last night's error rate, and
  the agent calls `monitoring`
- **THEN** `vm` asks `server` to call `monitoring` for that session in Owen's name, carrying his proof, and
  the agent reads `server`'s result (`newMachineTest`)

#### Scenario: An owner with no sign-in

- **WHEN** Sam's session of `shop` on `server` calls `laptop/notes`, and Sam has no sign-in on `server`
- **THEN** the ask names Sam as a person of `server`, so on `laptop` a rule for Bluefin's nodes or for
  `shop`'s sessions can cover it, and a rule for a group cannot

#### Scenario: A routine

- **WHEN** the session of the routine `r1` of `shop` on `server` calls `laptop/notes`
- **THEN** the ask names no person

#### Scenario: Taken out while a session runs

- **WHEN** `server/monitoring` is taken out of `caldora` and `/aven reload` runs, and an open session of
  `caldora` then calls `monitoring`
- **THEN** the call is refused as not plugged in, and nothing is sent to `server` (`notPluggedInTest`)

### Requirement: The holder decides and runs the call

A node SHALL act on a `call` ask from another node only after the link's checks (`node`) and the check for
`call` on the tool (`rules`). It SHALL then call the tool's server with its own credential and answer `ok`
with the server's result. A server's error, or no answer from the server a few seconds before the ask's
deadline, SHALL be answered `ok` with a tool error.

#### Scenario: Taken back

- **WHEN** Mira revokes `bluefin:group:staff call tool:monitoring` and a session of `caldora` calls
  `monitoring` again
- **THEN** `server` answers `refused: not allowed` and its tool's server receives nothing
  (`missingToolTest`)

#### Scenario: A grant for a session on another node

- **WHEN** Mira runs `/aven allow session:vm/thread:1733832000.1234 call tool:orders for 2h`, and that
  session and another session on `vm` call `orders`
- **THEN** the first is served for two hours and the second is refused (`grantForAnotherNodeTest`)

#### Scenario: A rule for the organisation's nodes

- **WHEN** `laptop` holds `nodes:harbor call tool:notes`, and `stray`, a member node of Harbor, says it calls
  for Owen
- **THEN** `laptop` serves it, whatever `stray` says about who asks; with only `harbor:group:operators call
  tool:notes` it refuses (`otherOrganisationTest`, R5)

#### Scenario: Not a member node

- **WHEN** `laptop` holds `nodes:bluefin call tool:notes`, and a node with no proof that verifies asks to
  call `notes` in Bluefin's name
- **THEN** `laptop` answers `refused: not a member` and calls nothing (`notAMemberTest`)

#### Scenario: The tool's server fails

- **WHEN** `monitoring`'s server answers HTTP 502
- **THEN** `server` answers `ok` with a tool error naming the status, and the agent reads it

### Requirement: A failed call is a tool error the agent reads

Every call of a plugged tool that brings no result SHALL return to the agent as the tool's error, naming
one reason: not plugged in, not approved, not allowed, not a member, no answer, or too large. A missing tool and a missing rule SHALL read alike.

#### Scenario: Nobody is signed in on the node

- **WHEN** every sign-in on `vm` in `bluefin` has ended and a session of `clientsite` calls `monitoring`
- **THEN** the ask goes to `server` without a proof, and `server` answers it by its rules for nodes, projects and
  sessions, as for any member node

#### Scenario: A tool the holder no longer has

- **WHEN** `server` took `monitoring` out of its `tools` list, and a session on `vm` calls it
- **THEN** the agent reads `not allowed`, as for a tool it may not call

### Requirement: A refusal says when signing in could help

When a holder refuses a call and the session's owner has no sign-in in the project's organisation on the
calling node, the tool's error SHALL add that the owner is not signed in there and name `/aven login
<organisation>`; for a session at a project's path it SHALL instead name `aven login <organisation>` at the
node's command line, only where the endpoint listens on loopback and no sign-in made there is in force, and
otherwise add nothing. It SHALL add nothing the holder said.

#### Scenario: An owner who never signed in

- **WHEN** Sam's session of `shop` on `server` calls `laptop/notes`, which `laptop` opens to Bluefin's staff,
  and Sam has not signed in on `server`
- **THEN** the agent reads `not allowed`, and that Sam is not signed in to Bluefin on `server`:
  `/aven login bluefin`

#### Scenario: An owner who signed in

- **WHEN** Sam signed in on `server`, and `laptop` refuses his session's call because no rule covers him
- **THEN** the agent reads `not allowed` and nothing more

### Requirement: A call keeps to the link's limits

A call's input and its result SHALL each fit the link's 256 KiB, its deadline SHALL be two minutes, and it
SHALL be sent once: no retry and no cancel. A call still waiting when the bot restarts SHALL be answered as
a tool error saying its outcome is unknown, and SHALL NOT be sent again.

#### Scenario: A large result

- **WHEN** `monitoring` returns 400 KiB
- **THEN** `server` answers `too large`, and the agent reads that the result was too large to carry

#### Scenario: No answer

- **WHEN** `server` does not answer within two minutes
- **THEN** the agent reads `no answer`, and a later answer is dropped

#### Scenario: A restart

- **WHEN** `laptop`'s bot restarts while a call of `server/monitoring` waits for its answer
- **THEN** after reattach the agent reads that the call's outcome is unknown, and `laptop` does not send it
  again

### Requirement: Risky is the holder's word

A tool SHALL be risky only where its holder's definition says so, and the holder's answer of what it opens
SHALL carry that mark. The session's node SHALL hold the call of a risky tool for an approval (`rules`)
before it sends it, and the ask SHALL name who approved. The holder SHALL refuse a call of a risky tool that
names nobody. Whether the approval was given it cannot know: its rules alone protect it.

#### Scenario: A risky call from another node

- **WHEN** `orders` is risky on `server` and a session of `clientsite` on `vm` calls it
- **THEN** the call waits in the session's conversation, shown with its function and its arguments, for
  somebody who may approve for it, and only then goes to `server`

#### Scenario: The server's own hint

- **WHEN** `orders` is risky and its server describes a function as read-only
- **THEN** that function's calls still wait for an approval

#### Scenario: Marked risky since

- **WHEN** `server` marks `monitoring` risky after `vm` kept its answer, and a session on `vm` calls it
- **THEN** `server` answers `refused: not approved`, and `vm` asks `server` again what it opens, so the next
  call waits for an approval

#### Scenario: A node that skips the approval

- **WHEN** a member node's software sends a call of `orders` and names an approver nobody asked
- **THEN** `server` cannot tell, and serves it only if a rule covers the ask: `orders` opened to Bluefin's
  operators, or to one session by a grant, stays with people `server` can prove
  (`riskyCallNamesItsApproverTest`)

### Requirement: Both nodes record the call

The calling node SHALL record each call it sent, with its speaker, its approver and the holder's answer or
`no answer`; the holder SHALL record each call ask it decided, with the speaker and the approver the ask
named and the rule that allowed it. Neither SHALL record the input or the result. A call of a session nobody owns SHALL be recorded with no person.

#### Scenario: A routine's call

- **WHEN** `laptop` holds `project:server/shop call tool:notes` and the routine `r1` of `shop` calls `notes`
- **THEN** `server`'s record holds one line with the session, no person, no speaker, `call`,
  `tool:laptop/notes` and the answer, and `laptop`'s one line with the session, no person, `tool:notes`, the
  answer and the rule `project:server/shop call tool:notes` (`routineTest`)

#### Scenario: No content

- **WHEN** a call's arguments and its result carry a marker string
- **THEN** the marker appears in no line of either record

### Requirement: The picture shows tools and their holders

The inventory SHALL list the node's tools as it lists an MCP entry, without a credential's value; for each
project, the tools it plugs in with their holder and whether that holder's kept answer lists them; and the
kept answers with their time. These SHALL be fields added within the document's version 1.

#### Scenario: A plugged tool the holder no longer opens

- **WHEN** `clientsite` plugs in `server/monitoring` and `vm`'s kept answer from `server` does not list it
- **THEN** the inventory shows `monitoring` under `clientsite`, held by `server`, as not open to it

#### Scenario: The picture across the organisation

- **WHEN** Mira runs `aven inventory --org bluefin` on `server`
- **THEN** each member node's line also shows the tools it opens to `server` in Bluefin, as it answered now

#### Scenario: A reader of version 1

- **WHEN** a program written for version 1 of the document reads one with tools
- **THEN** every field it knew is present with its meaning

### Requirement: A project's memory is a tool of its node

The bot SHALL hold one more tool for each project of its node: `memory-<slug>`, which reads that project's
memory as the host mirrors it, with one function that lists its records and one that returns a record. It
SHALL be plugged in, opened by a rule, called and recorded as any tool of the node, shown in the picture only
where a project plugs it in or a rule names it, and SHALL NOT be risky. The `tools` list SHALL refuse a name
that begins with `memory-`.

#### Scenario: The neighbour's memory

- **WHEN** `ops` on `laptop` says `"tools": ["memory-caldora"]`, `laptop` holds `project:ops call
  tool:memory-caldora`, and Sam's session of `ops` asks for caldora's record `refunds.md`
- **THEN** the agent reads the record's text with its kind, its status and its provenance, and `laptop`'s
  record holds the call

#### Scenario: Plugged, and no rule

- **WHEN** `memory-caldora` is plugged into `ops` and no rule covers Sam's session
- **THEN** the call is refused `not allowed` and recorded, and nothing of caldora's memory is returned

#### Scenario: From another node

- **WHEN** `server` holds `bluefin:group:staff call tool:memory-shop`, `clientsite` on `vm` plugs in
  `server/memory-shop`, and Owen's session of `clientsite` lists shop's records
- **THEN** `server` answers from its own copy, and `vm` holds nothing of shop's memory but the results its
  sessions were given

#### Scenario: A name the bot keeps

- **WHEN** `laptop`'s `tools` list defines a tool named `memory-notes`
- **THEN** the load fails naming it, and says that names beginning with `memory-` are the bot's

#### Scenario: A project that wrote nothing

- **WHEN** `clientsite` never wrote a memory record and a session elsewhere lists `memory-clientsite`
- **THEN** the list is empty

### Requirement: The memory tool reads the host's copy and nothing else

The memory tool SHALL answer from the host's copy of the project's records and its index alone. It SHALL
start no turn, read no sandbox and change no record, and SHALL NOT return the project's logged answers or
which turns used a record. A record that does not exist SHALL be a tool error naming it.

#### Scenario: No logged answers

- **WHEN** a session of `ops` reads caldora's record of a ticket that has two logged answers
- **THEN** it gets the record and its provenance, and none of the questions and answers logged in caldora's
  conversations

#### Scenario: A turn that has not ended

- **WHEN** a turn of `caldora` changed `refunds.md` in its sandbox and has not ended
- **THEN** the tool returns the copy the host took after the last turn that ended

#### Scenario: The project's own sessions

- **WHEN** a session of `caldora` reads its own memory
- **THEN** it reads it in its sandbox as today, and `brain_history` answers as today

### Requirement: A project's memory stays in its organisation

The memory tool of a project of an organisation SHALL belong to that organisation, as its project does: only a
project of that organisation or of none SHALL plug it in, no rule or ask in another organisation's name SHALL reach
it, and no answer, catalogue or list of tools given in another organisation's name or to a session of another
organisation's project SHALL name it.

#### Scenario: Harbor's memory beside a Bluefin project

- **WHEN** `laptop` holds Bluefin's `caldora` and Harbor's `harborsite`, and holds `bluefin:group:staff call node`
- **THEN** the answer to Bluefin's question lists no `memory-harborsite`, a call of it in Bluefin's name is refused
  `not allowed`, a `tools` field of `caldora` that names it fails the load, and `caldora`'s `propose_change` never
  names it

### Requirement: Without tools nothing changes

A registry without a `tools` field SHALL give every session today's servers and the sandbox today's MCP
configuration, and its node SHALL ask no member node what it opens and answer that question with no tool
but a project's memory that a `call` rule opens. A `tools` field SHALL load only with `RULES=1`.

#### Scenario: Today's installation

- **WHEN** the tests run over the prod-shaped and home-shaped registries, which have no `tools` field
- **THEN** every session registers the servers it registers today, and the Slack call snapshots are unchanged

#### Scenario: Without the rules

- **WHEN** `RULES` is unset and the registry has a `tools` field
- **THEN** the load fails, naming the field and `RULES=1`
