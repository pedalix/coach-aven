## MODIFIED Requirements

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

### Requirement: A project is added by a change on its node
`add`, and the `undo` of one, SHALL be a `change` ask on `node`, so whoever may change the node may add a project to it. The organisation named by `in context:<org>` SHALL be a field of the edit, not the thing asked about: one the node holds, and, for an ask from another node, none or the one the ask is made in. Such an ask SHALL undo only the add of a project of that organisation or of none.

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

## ADDED Requirements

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
