# Spec Delta

## Purpose

How a node changes its own configuration when somebody asks: the tools plugged into a project, and a new tool
defined on the node, each changed by a `change` ask that the node's rules decide and its record keeps, with a
history, undo, a proposal in the chat that waits for somebody who may make the change, and credentials named,
never carried.

## ADDED Requirements

### Requirement: The bot writes its configuration only where the installation lets it
The bot SHALL write its configuration only when the installation's `.env` sets `CONFIG_WRITES=1`, `rules` are on (`RULES=1`), and `projects.config.json` lies in the installation directory. Otherwise it SHALL write no file of the configuration, and the edits, the proposals, the proposal tool and the history SHALL NOT exist.

#### Scenario: Not let
- **WHEN** an installation runs with `RULES=1` and without `CONFIG_WRITES`
- **THEN** `/aven plug` is an unknown command as it is today, no session has a proposal tool, and the bot never writes `projects.config.json`

#### Scenario: Configuration outside the installation directory
- **WHEN** `CONFIG_WRITES=1` is set and `PROJECTS_CONFIG_PATH` names a file outside the installation directory
- **THEN** the boot logs one warning that names both paths, and the bot writes no configuration

### Requirement: A change to a project is one of three edits
A change to what a project is made of SHALL be one of three edits to its `tools`: plug a tool in, take one out (`unplug`), or `undo` its last change. Each SHALL be a `change` ask on `project:<slug>`, allowed by `rules`, written to their record, and carried out by the same code whether it comes from the chat, the command line or another node.

#### Scenario: From the command line
- **WHEN** Owen, an operator of `laptop`, runs `aven unplug tool:notes from project:caldora` there
- **THEN** caldora's `tools` no longer name `notes`, and the record has one line for the ask with Owen as the person and the command line as the way it came

#### Scenario: Somebody who may not
- **WHEN** Mira asks from `server` to plug `notes` into Harbor's `harborsite` on `laptop`
- **THEN** `laptop` answers `not allowed`, nothing is written, and its record keeps the refusal

### Requirement: A tool is plugged in only when the project can have it
`plug` SHALL add a name to the project's `tools` only for a tool the node's own `tools` list defines, or for `<node>/<tool>` when the project belongs to an organisation and that node, asked for this change, lists the tool as opened to the organisation (`shared-tools`). It SHALL refuse, saying why, any other tool and a tool already plugged in.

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
- **WHEN** Sam proposes a new tool whose `Authorization` header holds a literal bearer token
- **THEN** the proposal is refused, the answer names the header, says to treat the token as exposed and to name it as `${secret:NAME}` set by `aven secret set`, and the token is in no file the bot writes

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

### Requirement: No edit over files that changed since they were loaded
The bot SHALL refuse an edit while the configuration files on disk differ from the configuration in force, and SHALL say to run `/aven reload` first.

#### Scenario: A hand edit not yet reloaded
- **WHEN** an operator edited `projects.config.json` by hand and has not reloaded, and Mira applies a change
- **THEN** the change is refused with "the configuration on disk is not the one in force: run /aven reload first", and neither file is written

### Requirement: Every change is in the node's history
For each change it makes, the bot SHALL append one line to `projects.history.jsonl` beside `projects.config.json`: the time, the ask's id, the thing changed, the edit, and before and after it the project's `tools` or the tool's definition. Who asked and who applied SHALL be read from the record line with the same ask id, not repeated in the history.

#### Scenario: One change, two lines
- **WHEN** Mira applies Sam's request to plug `laptop/notes` into `shop`
- **THEN** the history gains one line with shop's `tools` before and after, the record gains one line naming Mira and Sam, and both carry the same ask id

#### Scenario: Stopped between the line and the file
- **WHEN** the bot stops after appending a history line and before writing `projects.config.json`
- **THEN** at the next start the file is completed from that line, and the change is in force before the first turn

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

### Requirement: A change reaches new sessions
A change SHALL be in force for every session that starts after it, as after `/aven reload`. A running session SHALL keep the tools it started with. The answer SHALL say so and name how to restart the session.

#### Scenario: A running conversation
- **WHEN** `notes` is taken out of `caldora` while a conversation in caldora runs
- **THEN** the answer says running conversations keep their tools until they restart, and a conversation started after the change has no `notes`

### Requirement: A change asked in the chat is made by somebody who may make it
A change typed in the chat by somebody whom `rules` let make it SHALL be made at once. Any other change asked in the chat SHALL become a proposal. Apply SHALL make it only when `rules` let the person who pressed it make every ask it needs then and they still fit; the record SHALL name that person and the asker.

#### Scenario: Asked by one, applied by another
- **WHEN** Owen opened `notes` to Bluefin's nodes, Sam types `/aven plug tool:laptop/notes` in a thread of `shop`, and Mira, an operator of `server`, presses Apply
- **THEN** `notes` is plugged into `shop` and the record line names Mira as the person and Sam as the speaker

#### Scenario: Applying one's own proposal
- **WHEN** Sam presses Apply on his own proposal
- **THEN** Sam alone is told the change is not his to make, nothing is written, and the proposal keeps waiting

### Requirement: A proposal waits in its conversation
A proposal SHALL be shown in its conversation with the project, the edits, the asker and Apply and Dismiss, and SHALL survive a restart. The asker, or anybody who could apply it, SHALL be able to dismiss it. After seven days it SHALL expire. An expired, dismissed or applied proposal SHALL NOT apply.

#### Scenario: After a restart
- **WHEN** the bot restarts while Sam's proposal waits, and Mira then presses Apply
- **THEN** the change is made as if there had been no restart

#### Scenario: Stale
- **WHEN** Mira presses Apply eight days after the proposal
- **THEN** she is told it has expired, and the card says so

### Requirement: Apply makes what the proposal showed
A proposal SHALL keep the project's `tools` as they were when it was shown, and what they would become. Apply SHALL be refused, saying that the project changed since, when the project's `tools` then differ from those kept.

#### Scenario: Changed in between
- **WHEN** Sam's proposal showed `shop` going from `monitoring` and `orders` to those two and `laptop/notes`, Mira then takes `orders` out of `shop`, and Owen presses Apply
- **THEN** nothing is written, and Owen is told that `shop` changed since the proposal and to ask again

### Requirement: The agent proposes and never applies
With writes let, the bot SHALL offer a session one tool to propose a change to its own project. The proposal SHALL name the turn's speaker as the asker, or nobody in a session nobody owns, and SHALL wait for a person. The tool SHALL take no project as input, SHALL NOT be offered where no person sees the conversation, and SHALL NOT apply anything.

#### Scenario: "Add it"
- **WHEN** Sam asks the agent of `shop` to add `notes`, and the agent proposes plugging `laptop/notes`
- **THEN** a proposal appears in Sam's thread naming Sam, and `notes` is not plugged in until somebody who may presses Apply

#### Scenario: Another agent's task
- **WHEN** a session answers a task another agent sent
- **THEN** it has no proposal tool

### Requirement: A change from another node is decided where the project is
A change asked from another node SHALL be decided by the node that has the project, with its `rules` and the same checks as a local change. The node asking SHALL be taken as the one its name was first proved as (`node`). A leave SHALL NOT undo the changes made from afar: they stay on the record, and `undo` or `unplug` is the remedy.

#### Scenario: An organisation's operator from afar
- **WHEN** Owen let Bluefin's operators change Bluefin's context on `laptop`, and Mira asks from `server` to take `notes` out of `caldora`
- **THEN** `laptop` takes it out, and its history and record hold the change with Mira as the person and `server` as the node it came from

#### Scenario: After a leave
- **WHEN** Harbor's operators changed `harborsite` from afar, `laptop` then left Harbor and joined it again, and a node under Harbor's name asks to plug `notes` into `harborsite`
- **THEN** the ask is refused, because the rule that let Harbor's operators change the context went with the leave, and their earlier changes are still in force and on the record

### Requirement: A secret's value is put on the machine by a person
A person SHALL put a tool's secret on the machine that holds the tool with `aven secret set <tool> <NAME>` and remove it with `aven secret unset <tool> <NAME>`; no chat and no other node SHALL carry a value. When the bot calls a tool it SHALL read `${secret:NAME}` from that tool's own secrets, at each call, so a value set is used from the next call.

#### Scenario: Set once, used at the next call
- **WHEN** `tracker` names `${secret:TOKEN}` and Mira runs `aven secret set tracker TOKEN` on `server`, typing the value at a prompt that does not echo it
- **THEN** the bot's next call of `tracker` carries the value, no reload is needed, and the value appears in no sandbox, chat, record, history or export

#### Scenario: The bot is stopped
- **WHEN** Mira runs `aven secret set tracker TOKEN` while `server`'s bot is stopped
- **THEN** the value is kept, and the bot's first call of `tracker` after its start carries it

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
