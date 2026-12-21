# config-writes Specification

## Purpose
How a node changes its own configuration when somebody asks: a project added to the node, the tools plugged into a
project, and a new tool defined on the node, each changed by a `change` ask that the node's rules decide and its
record keeps, with a history, undo, a proposal in the chat that waits for somebody who may make the change, also
for another node's project, and credentials named, never carried.

## Requirements

### Requirement: The bot writes its configuration only where the installation lets it
The bot SHALL write its configuration only when the installation's `.env` sets `CONFIG_WRITES=1`, `rules` are on (`RULES=1`), and `projects.config.json` lies in the installation directory. Otherwise it SHALL write no file of the configuration, and the edits, the proposals, the proposal tool and the history SHALL NOT exist.

#### Scenario: Not let
- **WHEN** an installation runs with `RULES=1` and without `CONFIG_WRITES`
- **THEN** `/aven plug` is an unknown command as it is today, no session has a proposal tool, and the bot never writes `projects.config.json`

#### Scenario: Configuration outside the installation directory
- **WHEN** `CONFIG_WRITES=1` is set and `PROJECTS_CONFIG_PATH` names a file outside the installation directory
- **THEN** the boot logs one warning that names both paths, and the bot writes no configuration

### Requirement: A change to a node's projects is one of four edits
A change to a node's projects SHALL be one of four edits: `add` a project, plug a tool into one, take one out (`unplug`), or `undo` a project's last change. Plug, unplug and the `undo` of either SHALL be a `change` ask on `project:<slug>`. Each edit SHALL be allowed by `rules`, written to their record, and carried out by the same code whether it comes from the chat, the command line or another node.

#### Scenario: From the command line
- **WHEN** Owen, an operator of `laptop`, runs `aven unplug tool:notes from project:caldora` there
- **THEN** caldora's `tools` no longer name `notes`, and the record has one line for the ask with Owen as the person and the command line as the way it came

#### Scenario: Somebody who may not
- **WHEN** Mira asks from `server` to plug `notes` into Harbor's `harborsite` on `laptop`
- **THEN** `laptop` answers `not allowed`, nothing is written, and its record keeps the refusal

### Requirement: A project is added by a change on its node
`add`, and the `undo` of one, SHALL be a `change` ask on `node`, so whoever may change the node may add a project to it. The organisation named by `in context:<org>` SHALL be a field of the edit, not the thing asked about: one the node holds, and, for an ask from another node, the one the ask is made in. Such an ask SHALL undo only the add of a project of that organisation.

#### Scenario: On the new machine
- **WHEN** Owen, the operator of `vm`, runs `aven add project:clientsite in context:bluefin repo:bluefin/clientsite plug tool:server/monitoring` there, and `server` opens `monitoring` to Bluefin
- **THEN** `vm`'s configuration has `clientsite` with that repository, `"organisation": "bluefin"`, `server/monitoring` in its `tools` and every other field at its default, and the answer says it is reached in the web room `#clientsite`

#### Scenario: A rule on a project is not enough
- **WHEN** a rule lets Sam change `shop` on `server`, and nothing more, and he types `/aven add project:clientsite in context:bluefin repo:bluefin/clientsite` in `server`'s chat
- **THEN** it is refused as a change of `node`, and nothing is proposed: an add is a change of the node, and a rule on a project covers that project and its sessions, not the node

#### Scenario: Changing a context is not adding to it
- **WHEN** Owen let Bluefin's operators change `context:bluefin` on `laptop`, and Mira asks from `server` to add `clientsite` there in `context:bluefin`
- **THEN** `laptop` answers `not allowed` and nothing is written: an add is a change of the node, which a rule on a context does not cover

#### Scenario: Not in another organisation's context
- **WHEN** a rule on `laptop` lets Bluefin's operators change `node`, and Mira asks from `server`, in Bluefin's name, to add `clientsite` in `context:harbor`
- **THEN** `laptop` refuses it and nothing is written: an add in Bluefin's name never lands in Harbor's context

#### Scenario: Not another organisation's project
- **WHEN** Owen added `harborsite` to Harbor's context on `laptop`, a rule there lets Bluefin's operators change `node`, and Mira asks from `server`, in Bluefin's name, to undo that add
- **THEN** `laptop` refuses it as for a project it does not have, and nothing is written

#### Scenario: From afar, never into the node's own organisation
- **WHEN** a rule on `laptop` lets Bluefin's operators change `node`, `laptop`'s own organisation is `laptop`, and Mira asks from `server`, in Bluefin's name, to add `clientsite` naming no context
- **THEN** `clientsite` is added with `"organisation": "bluefin"`, never into `laptop`'s own organisation

### Requirement: An added project has its slug, its repositories and its plugs
`add` SHALL write the slug, the repositories and the tools it plugs, each checked as `plug` is, and leave every other field at the registry's default. It SHALL refuse a slug the node has, or still has a sandbox for; from another node the refusal SHALL name neither. Its answer SHALL say where the project is reached, or that nothing reaches it yet.

#### Scenario: A slug the node cannot take
- **WHEN** Owen, on `laptop`, asks to add `caldora`, or a project `Client Site`
- **THEN** both are refused, the first naming the project `laptop` has, the second the form a slug takes, and nothing is written

#### Scenario: A name that still has a sandbox here
- **WHEN** `vm`'s operators took `clientsite` out of the files, `state.json` still has its sandbox, and Owen asks on `vm` to add `clientsite` again
- **THEN** the change is refused, saying that `vm` still has a sandbox of that name and to choose another slug: the new project would get what that sandbox holds

#### Scenario: A slug another organisation has
- **WHEN** a rule on `laptop` lets Bluefin's operators change `node`, and Mira asks from `server`, in Bluefin's name, to add `harborsite`, Harbor's project there
- **THEN** the change is refused with "the slug is not available on laptop", naming no project, organisation or sandbox

#### Scenario: Nothing reaches it yet
- **WHEN** Owen adds `clientsite` to `vm`, whose only surface is Teams
- **THEN** `clientsite` is added, and the answer says that no channel reaches it until `vm`'s operators bind one in the files

### Requirement: A tool is plugged in only when the project can have it
`plug` SHALL add a name to the project's `tools` only for one of the node's own tools (one its `tools` list defines, or `memory-<slug>` of one of its projects, `shared-tools`), or for `<node>/<tool>` when the project belongs to an organisation and that node, asked for this change, lists the tool as opened to the organisation (`shared-tools`). It SHALL refuse, saying why, any other tool and a tool already plugged in.

#### Scenario: Not opened
- **WHEN** Mira applies a proposal to plug `laptop/notes` into `shop` and no rule on `laptop` opens `notes` to Bluefin
- **THEN** the change is refused as a tool the project cannot have, and nothing is written

#### Scenario: The holder does not answer
- **WHEN** Owen plugs `server/monitoring` into `clientsite` on `vm` and `server` does not answer within the ask's deadline
- **THEN** the change is refused, saying `server` did not answer, and nothing is written

#### Scenario: A local project
- **WHEN** somebody asks to plug `server/monitoring` into a project that belongs to no organisation
- **THEN** the change is refused: only a project of an organisation plugs in another node's tool

### Requirement: A new tool is defined together with its plug
A tool the node does not have SHALL be defined by a `change` ask on the node, asked on the node itself, together with the ask that plugs it into a project. Both asks SHALL be allowed for the same person and fit before either is written, and they SHALL be written at once.

#### Scenario: A new tool
- **WHEN** Sam proposes a new tool `tracker` at `https://tracker.example/mcp` for `shop`, and Mira, an operator of `server`, applies it
- **THEN** server's `tools` list defines `tracker`, shop's `tools` name it, and the history and the record each have two lines, one per ask

#### Scenario: May change the project, not the node
- **WHEN** a person whom a rule lets change `shop`, and nothing more, applies the same proposal
- **THEN** both asks are refused and neither the node's `tools` nor shop's are written

#### Scenario: From afar
- **WHEN** a node asks `server` over the link to define a tool
- **THEN** `server` answers `not allowed`: a tool is defined only by an ask made on the node that will hold its credential

### Requirement: A new tool names its own secrets and carries none
A new tool's header values SHALL name credentials only as `${secret:NAME}`, which is that tool's own secret and no other tool's. The definition SHALL be refused when it names the bot's environment (`${NAME}`), holds a value detected as a secret, carries a gateway's `oauth` object, or has an address that is not `https` or points at the machine itself or a private network.

#### Scenario: A token in the chat
- **WHEN** Mira, an operator, types a new tool whose `Authorization` header holds a literal bearer token
- **THEN** the change is refused, the answer names the header, says to treat the token as exposed and to name it as `${secret:NAME}` set by `aven secret set`, and the token is in no file the bot writes

#### Scenario: The bot's own settings
- **WHEN** a new tool's header is `Bearer ${SLACK_BOT_TOKEN}`
- **THEN** the definition is refused: a tool defined by an ask names only its own secrets, so the bot never sends one of its settings to the new tool's address

#### Scenario: Two tools, one name
- **WHEN** the new tool `tracker` names `${secret:TOKEN}`, and `monitoring` has a secret of the same name
- **THEN** each tool's calls carry its own value, and `tracker`'s address never receives `monitoring`'s

#### Scenario: An address inside
- **WHEN** a new tool's address is `http://127.0.0.1:8080/mcp`
- **THEN** the definition is refused, and the answer says such a tool is written by hand

### Requirement: An edit is checked as the files are checked at load
Before it writes anything, the bot SHALL check the configuration the edit would produce with the same checks the boot and `/aven reload` apply. A configuration that fails them SHALL NOT be written, and the answer SHALL give the check's own message.

#### Scenario: A name the loader refuses
- **WHEN** a new tool's name contains `/`
- **THEN** the change is refused with the loader's message and `projects.config.json` is byte for byte what it was

#### Scenario: An added project's repositories
- **WHEN** an `add` names two repositories that would share one checkout directory
- **THEN** the change is refused with the loader's message, as a hand-written project with those two would fail the boot, and nothing is written

### Requirement: No edit over files that changed since they were loaded
The bot SHALL refuse an edit while the configuration files on disk differ from the configuration in force, and SHALL say to run `/aven reload` first.

#### Scenario: A hand edit not yet reloaded
- **WHEN** an operator edited `projects.config.json` by hand and has not reloaded, and Mira applies a change
- **THEN** the change is refused with "the configuration on disk is not the one in force: run /aven reload first", and neither file is written

### Requirement: Every change is in the node's history
For each change it makes, the bot SHALL append one line to `projects.history.jsonl` beside `projects.config.json`: the time, the ask's id, the thing changed, the edit, and before and after it the project's `tools`, the tool's definition, or for an `add` and its undo the project as the file has it. Who asked and who applied SHALL be read from the record line with the same ask id, not repeated in the history.

#### Scenario: One change, two lines
- **WHEN** Mira applies Sam's request to plug `laptop/notes` into `shop`
- **THEN** the history gains one line with shop's `tools` before and after, the record gains one line naming Mira and Sam, and both carry the same ask id

#### Scenario: Stopped between the line and the file
- **WHEN** the bot stops after appending a history line and before writing `projects.config.json`
- **THEN** at the next start the file is completed from that line, and the change is in force before the first turn

#### Scenario: An added project
- **WHEN** Owen adds `clientsite` to Bluefin's context on `vm` with `server/monitoring` plugged in
- **THEN** the history gains one line on `node` that names `clientsite`, with no project before and the project after, and the record one line for the same ask: the plug is part of the add, not a change of its own

### Requirement: Undo restores the project's tools before its last change
`undo` SHALL restore the project's `tools` to what they were before its last change in the history, as a new change with its own line. It SHALL be refused when the project has no change in the history, or when its `tools` differ from what that change left. It SHALL NOT remove a tool's definition from the node.

#### Scenario: Undone
- **WHEN** `laptop/notes` was plugged into `shop` and Mira applies `undo` for `shop`
- **THEN** shop's `tools` are `monitoring` and `orders` again, and the history has two lines for shop

#### Scenario: Undo an undo
- **WHEN** the last line for `shop` is an undo, and somebody who may change `shop` runs `undo` again
- **THEN** shop's `tools` are what the undone change had made them

#### Scenario: Changed by hand since
- **WHEN** shop's `tools` were edited by hand and reloaded after its last change in the history
- **THEN** `undo` is refused, saying the project was changed outside the bot

#### Scenario: A tool defined with its plug
- **WHEN** `tracker` was defined and plugged into `shop` together, and Mira applies `undo` for `shop`
- **THEN** shop's `tools` no longer name `tracker`, and `tracker` stays defined on `server`, plugged in nowhere

### Requirement: An added project is taken out only before it has a sandbox
`undo` of an `add` SHALL take the project out only while the project is as the add left it and the node has built no sandbox for it; a session of a person's own client builds none. Once a sandbox exists it SHALL be refused, saying that removing a project is the work of its node's operators in the files.

#### Scenario: Before it has a sandbox
- **WHEN** `clientsite` was added to `vm`, nobody has written in its conversation, and Owen runs `aven undo project:clientsite` on `vm`
- **THEN** `clientsite` is gone from `vm`'s configuration, and the history holds the add and the undo

#### Scenario: Only a person's own client used it
- **WHEN** after `clientsite` was added to `vm`, Nora's own coding agent called its tools at `/mcp/clientsite` as the session `mcp:nora@bluefin.example:clientsite`, no conversation of it ran, and Owen runs the same `undo`
- **THEN** `clientsite` is gone from `vm`'s configuration: that session built no sandbox

#### Scenario: Once it has a sandbox
- **WHEN** Sam's message in the room `#clientsite` opened a session that built its sandbox, and Owen then runs the same `undo`
- **THEN** the undo is refused, saying that removing `clientsite` is the work of `vm`'s operators in the files, and nothing is written

#### Scenario: Asked as a change of the project
- **WHEN** a rule lets Sam change `clientsite` on `vm`, and nothing more, the project's last line is its add, and Sam types `/aven undo` in the room `#clientsite`
- **THEN** it is refused as a change of `node`, and nothing is proposed: the undo of an add is a change of the node, not of the project

#### Scenario: Undo once the add is undone
- **WHEN** the add of `clientsite` was undone on `vm`, and Owen runs `aven undo project:clientsite` again
- **THEN** it is refused, saying `vm` has no project `clientsite`: `aven add` makes it again

### Requirement: A node may hold no project where the bot writes its configuration
Where the bot writes its configuration, a `projects.config.json` whose `projects` list is empty SHALL load: at a start, at `/aven reload` and as the outcome of a change. The node then holds no project, and says how the first one is added. Everywhere else an empty list SHALL fail the load as it always did, with a message that says where it loads.

#### Scenario: A node started with no project
- **WHEN** `server` runs with `CONFIG_WRITES=1` in force and its `projects.config.json` is `{"projects": []}`
- **THEN** the bot starts with no project, and the Home of its own workspace says that one of its operators adds the first with `add`

#### Scenario: The first project
- **WHEN** Owen then runs `aven add project:shop repo:owen/shop` on `server`
- **THEN** `shop` is `server`'s project, the history holds the add, and the answer says where `shop` is reached

#### Scenario: The only project taken out
- **WHEN** `shop` is `server`'s only project, as its add left it and with no sandbox, and Owen runs `aven undo project:shop`
- **THEN** `server` holds no project again, and the history holds the add and the undo

#### Scenario: Not where the bot does not write
- **WHEN** an installation without `CONFIG_WRITES` finds an empty `projects` list at a start, or at `/aven reload` after a hand edit
- **THEN** the start stops, or the reload keeps the registry in force, with the loader's message, which names `CONFIG_WRITES=1` with `RULES=1`

### Requirement: A change reaches new sessions
A change SHALL be in force for every session that starts after it, as after `/aven reload`. A running session SHALL keep the tools it started with. The answer SHALL say so and name how to restart the session.

#### Scenario: A running conversation
- **WHEN** `notes` is taken out of `caldora` while a conversation in caldora runs
- **THEN** the answer says running conversations keep their tools until they restart, and a conversation started after the change has no `notes`

#### Scenario: Nothing is built when a project is added
- **WHEN** `clientsite` is added to `vm`
- **THEN** the bot creates no channel, sandbox or clone; the first message in its conversation opens a session, which builds the sandbox and the clone as for a project its operators added in the files

### Requirement: A change asked in the chat is made by somebody who may make it
A change for this node typed in the chat SHALL be the typist's own ask: made at once when `rules` let them make it, and otherwise refused, with one record line, saying who can make it; it SHALL NOT become a proposal. One typed for another node SHALL be the typist's own ask to that node. Apply SHALL be the presser's own asks to the node that decides, made only when that node's `rules` let the presser make every one of them then and they still fit; the record SHALL name the presser and the asker.

#### Scenario: Asked by one, applied by another
- **WHEN** Owen opened `notes` to Bluefin's nodes, Sam asks the agent of `shop` for `laptop/notes` in a thread of `shop`, the agent proposes it, and Mira, an operator of `server`, presses Apply
- **THEN** `notes` is plugged into `shop` and the record line names Mira as the person and Sam as the speaker

#### Scenario: Applying one's own proposal
- **WHEN** Sam presses Apply on the proposal he asked the agent for
- **THEN** Sam alone is told the change is not his to make, nothing is written, and the proposal keeps waiting

#### Scenario: Typed for another node
- **WHEN** Sam types `/aven plug tool:laptop/notes into project:vm/clientsite` in a thread of `shop` on `server`, and `vm`'s rules do not let him
- **THEN** `vm` answers `not allowed`, Sam reads it, and no proposal is made

#### Scenario: Typed by somebody the rules do not let
- **WHEN** Sam, whom no rule lets change `shop`, types `/aven plug tool:tracker` in shop's channel
- **THEN** he alone reads that the change is not his to make, that an operator can make it and that the agent can propose it; no card appears, and the record has one refused line

### Requirement: A proposal waits in its conversation
A proposal SHALL be shown in its conversation with the node, the project, the edits, the asker and Apply and Dismiss, and SHALL survive a restart. The asker, or anybody who could apply it, SHALL be able to dismiss it; for a proposal another node decides, the asker or one of this node's operators. After seven days it SHALL expire. An expired, dismissed or applied proposal SHALL NOT apply.

#### Scenario: After a restart
- **WHEN** the bot restarts while the proposal Sam asked for waits, and Mira then presses Apply
- **THEN** the change is made as if there had been no restart

#### Scenario: Stale
- **WHEN** Mira presses Apply eight days after the proposal
- **THEN** she is told it has expired, and the card says so

### Requirement: Apply makes what the proposal showed
A proposal for the session's own project SHALL keep that project's `tools` as they were when it was shown and what they would become. Apply SHALL be refused, saying that the project changed since, when the project's `tools` then differ from those kept.

#### Scenario: Changed in between
- **WHEN** Sam's proposal showed `shop` going from `monitoring` and `orders` to those two and `laptop/notes`, Mira then takes `orders` out of `shop`, and Owen presses Apply
- **THEN** nothing is written, and Owen is told that `shop` changed since the proposal and to ask again

### Requirement: A proposal for another project shows only its edits
For a project other than the session's own, on its node or another, the proposal SHALL show the node, the project and the edits and nothing the project has, and the tool SHALL answer nothing about that project but whether the proposal was made. Nothing of that project SHALL be asked or kept for the proposal: at Apply, the deciding node's own checks SHALL refuse what no longer fits, to the presser alone.

#### Scenario: Another organisation's project on the same node
- **WHEN** `laptop` holds Bluefin's `caldora` and Harbor's `harborsite`, and the agent of `caldora` proposes plugging `notes` into `harborsite`
- **THEN** the card in caldora's thread shows `laptop`, `harborsite` and `plug notes`, and neither the card nor the tool's answer names a tool `harborsite` has or could plug in

#### Scenario: Another node's project changed in between
- **WHEN** a proposal to plug `server/orders` into `vm/clientsite` waits, `server/orders` is plugged into `clientsite` on `vm` meanwhile, and Owen presses Apply
- **THEN** `vm` refuses it as already plugged in, Owen alone reads that, and nothing is written

#### Scenario: The slug taken in between
- **WHEN** a proposal to add `clientsite` to `vm` waits, and `vm`'s operators add a project `clientsite` in the files and reload
- **THEN** Apply is refused, saying the slug `clientsite` is not available on `vm`, and nothing is written

### Requirement: The agent proposes and never applies
With writes let, the bot SHALL give a session one tool to propose a change. A change of the session's own project SHALL always be proposed. A change beyond it SHALL be proposed only where a rule lets that project's sessions change the thing, and otherwise refused with the rule that would. The proposal SHALL name the turn's speaker as the asker, or nobody in a session nobody owns. The tool SHALL NOT be given where no person sees the conversation, and SHALL NOT apply anything.

#### Scenario: "Add it"
- **WHEN** Sam asks the agent of `shop` to add `notes`, and the agent proposes plugging `laptop/notes`
- **THEN** a proposal appears in Sam's thread naming Sam, and `notes` is not plugged in until somebody who may presses Apply

#### Scenario: Another agent's task
- **WHEN** a session answers a task another agent sent
- **THEN** it has no proposal tool

#### Scenario: A project on another node
- **WHEN** Owen wrote `allow project:caldora change node` on `laptop`, and in a session of `caldora` asks the agent to add `clientsite` on `vm` with server's monitoring plugged in
- **THEN** the card in Owen's thread shows `vm`, `clientsite` in Bluefin's context, its repository and `server/monitoring`, and nothing reaches `vm` until a person presses Apply

#### Scenario: Beyond its project without a rule
- **WHEN** no rule names `shop`'s sessions, and the agent of `shop`, in a thread Mira the operator opened, proposes to add a project `clientsite`
- **THEN** the call is refused, naming `allow project:shop change node`; no card appears and nothing is kept

#### Scenario: A project that manages the node
- **WHEN** Mira wrote `allow project:ops change node` on `server`, and the agent of `ops` proposes to plug `tracker` into `shop`
- **THEN** the card appears, showing `server`, `shop` and `plug tracker`, and `shop` is unchanged until a person presses Apply

### Requirement: A change from another node is decided where the project is
A change asked from another node SHALL be decided by the node that has the project, or will have it for an `add`, with its `rules` and the same checks as a local change. The node asking SHALL be taken as the one its name was first proved as (`node`). A leave SHALL NOT undo the changes made from afar: they stay on the record, and `undo` or `unplug` is the remedy.

#### Scenario: An organisation's operator from afar
- **WHEN** Owen let Bluefin's operators change Bluefin's context on `laptop`, and Mira asks from `server` to take `notes` out of `caldora`
- **THEN** `laptop` takes it out, and its history and record hold the change with Mira as the person and `server` as the node it came from

#### Scenario: After a leave
- **WHEN** Harbor's operators changed `harborsite` from afar, `laptop` then left Harbor and joined it again, and a node under Harbor's name asks to plug `notes` into `harborsite`
- **THEN** the ask is refused, because the rule that let Harbor's operators change the context went with the leave, and their earlier changes are still in force and on the record

#### Scenario: A project added from afar
- **WHEN** Owen wrote on `vm` the rule `bluefin:owen@bluefin.example change node`, and on `laptop` presses Apply on his agent's proposal to add `clientsite` to `vm`
- **THEN** `vm` decides the ask with its own rules and checks, asks `server` whether it opens `monitoring` to Bluefin, adds `clientsite`, and its history and record hold one change on `node` with Owen as the person and `laptop` as the node it came from

### Requirement: A secret's value is put on the machine by a person
A person SHALL put a tool's secret on the machine that holds the tool with `aven secret set <tool> <NAME>` and remove it with `aven secret unset <tool> <NAME>`; no chat and no other node SHALL carry a value. When the bot calls a tool it SHALL read `${secret:NAME}` from that tool's own secrets, at each call, so a value set is used from the next call.

#### Scenario: Set once, used at the next call
- **WHEN** `tracker` names `${secret:TOKEN}` and Mira runs `aven secret set tracker TOKEN` on `server`, typing the value at a prompt that does not echo it
- **THEN** the bot's next call of `tracker` carries the value, no reload is needed, and the value appears in no sandbox, chat, record, history or export

#### Scenario: The bot is stopped
- **WHEN** Mira runs `aven secret set tracker TOKEN` while `server`'s bot is stopped
- **THEN** the value is kept, and the bot's first call of `tracker` after its start carries it

#### Scenario: Added from afar, its secret not set
- **WHEN** Owen adds `clientsite` to `vm` from `laptop` with `vm`'s own tool `tracker` plugged in, and `tracker`'s `TOKEN` has no value on `vm`
- **THEN** the answer and `vm`'s picture list `TOKEN` as unset on `vm`, and only `aven secret set tracker TOKEN` run on `vm` sets it: no chat command and no ask from `laptop` can

### Requirement: The picture shows names without values
Wherever the bot shows a tool's definition, in a proposal or in the node's picture (`inventory`), it SHALL list the credential names the definition uses and say which have no value on the machine that holds the tool. It SHALL NOT show a value.

#### Scenario: Not set yet
- **WHEN** Mira applies the new tool `tracker` naming `${secret:TOKEN}`, which has no value on `server`
- **THEN** the answer says calls of `tracker` will fail until somebody runs `aven secret set tracker TOKEN` on `server`, and the picture lists the name as unset

### Requirement: The ops repository stays the backup
`deploy.sh import` SHALL bring `projects.history.jsonl` into the overlay. `deploy.sh export` SHALL never upload it, and SHALL refuse while the machine's history has changes the overlay's copy lacks, saying to import first. Neither SHALL carry a credential's value. With no history anywhere, both SHALL behave as today.

#### Scenario: A change made on the machine
- **WHEN** Mira plugged a tool in from the chat, and an operator runs `deploy.sh bluefin export` without importing
- **THEN** the export uploads nothing and says one change was made on the machine since the last import

#### Scenario: Today's installation
- **WHEN** an installation that never let the bot write runs `export`
- **THEN** the export does exactly what it does today

### Requirement: A proposal reaches the node's operators
A proposal's card SHALL also be shown to each operator the node names in the chat, in that operator's direct conversation with the bot on the surface the proposal was made on, the asker left out. A press there SHALL decide the proposal as a press in its conversation does, and a decision SHALL mark every card of the proposal. An operator that cannot be reached SHALL NOT stop the proposal.

#### Scenario: Asked by a colleague
- **WHEN** Mira is the operator of `server` named with `/aven operators`, and the agent of `shop` proposes `tracker` in Sam's thread
- **THEN** the card is in Sam's thread and in Mira's direct messages from the bot, and Mira's Apply there marks both cards as applied by her

#### Scenario: Asked by the operator
- **WHEN** the agent proposes in a thread where Mira herself spoke the turn
- **THEN** Mira gets no second card: hers is the one in the thread

### Requirement: What waits for a person is one list
The bot SHALL answer, for one person, the proposals that wait and that this person could decide: not expired, and every ask of each theirs to make by the node's rules, or for a proposal another node decides, the person one of this node's operators. Reading the list SHALL ask nobody and record nothing.

#### Scenario: An operator and a colleague
- **WHEN** two proposals wait on `server`, and Mira is its operator while no rule lets Sam change anything
- **THEN** Mira's list has both, the older first, and Sam's has none

### Requirement: Without an identity provider a change from afar is the asking node's word
In an organisation that names no identity provider, a person's change of another node's configuration SHALL be sent without a sign-in and decided as the asking node's: only a rule that names the organisation's nodes SHALL cover it, and the record SHALL name the node and whom it says asked. Where the organisation names a provider, the change SHALL be the proven person's. A session's ask SHALL change nothing on another node.

#### Scenario: No rule for the organisation's nodes
- **WHEN** Bluefin names no identity provider, and Owen on `laptop` asks to add `docs` to `server`
- **THEN** the ask is sent, `server` refuses it, and Owen reads that `server`'s rules decide and which rule its operators write

#### Scenario: A project added on the node's word
- **WHEN** Mira wrote on `server` the rule `nodes:bluefin change node`, and Owen on `laptop` asks to add `docs` to `server`
- **THEN** `server` adds `docs`, and its record holds one change from `laptop` under that rule, with Owen as `laptop` names him

#### Scenario: An organisation with a provider
- **WHEN** Bluefin names an identity provider, `server` has the rule `nodes:bluefin change node`, and Owen, not signed in, asks from `laptop`
- **THEN** nothing is sent, and Owen is told to sign in

#### Scenario: A borrowed name
- **WHEN** the ask from `laptop` names one of `server`'s operators as the person
- **THEN** `server` decides it as `laptop`'s word, and with no rule for Bluefin's nodes refuses it

#### Scenario: A rule of another node
- **WHEN** Owen, not signed in, asks from `laptop` to write a rule on `server`
- **THEN** nothing is sent

### Requirement: A proposal in another node's conversation is decided from there
An agent's proposal made in a conversation another node holds with its project SHALL be shown there with Apply and Dismiss. A press from that node SHALL be decided by the project's node as a change asked from it: its word where the organisation names no provider, the proven person's where it names one. A refusal SHALL say to the presser alone which rule would let it, and leave the card. The project's node's own people SHALL decide it as any proposal.

#### Scenario: Applied from the other node
- **WHEN** `shop`'s agent on `server` proposes in Owen's conversation from `laptop`, `server` has the rule `nodes:bluefin change node`, and Owen presses Apply in `laptop`'s chat
- **THEN** `server` makes the change, the card says it was applied, and `server`'s record holds it as `laptop`'s under that rule

#### Scenario: No rule yet
- **WHEN** Owen presses Apply and no rule of `server` lets Bluefin's nodes change `shop`
- **THEN** nothing changes, Owen alone reads the rule to ask `server`'s operators for, and the card still waits

#### Scenario: Decided on the project's node
- **WHEN** Mira, an operator of `server`, applies the same proposal on `server`'s page *Node*
- **THEN** the change is made as hers, and the card in Owen's conversation says so

#### Scenario: A third node's project
- **WHEN** the proposal is for a project of `vm`, which `server` does not decide, and Owen presses Apply from `laptop`
- **THEN** nothing is sent to `vm`, and Owen reads that one of `server`'s people sends it
