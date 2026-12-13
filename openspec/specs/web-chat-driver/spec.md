# web-chat-driver Specification

## Purpose
Lets people reach a project's coding agent through a web chat that the installation serves itself, behind a login, with the Slack feature set and no third-party workspace or tenant in between.

## Requirements

### Requirement: Other nodes' projects in the navigation

Under each organisation the navigation SHALL list, after the node's own projects, those its other member nodes open
to this node, each with its node's name. A project with a conversation here SHALL stay listed when its node is
offline or no longer opens it, marked so. A page SHALL wait for other nodes at most two seconds.

#### Scenario: Two nodes of one organisation

- **WHEN** `laptop` and `server` are in Bluefin, `server` opens `shop` to Bluefin's nodes, and Owen opens
  `laptop`'s web chat
- **THEN** Bluefin lists `shop` with `server` beside it, and a click opens its room

#### Scenario: A rule written a moment ago

- **WHEN** Mira opens another project of `server`, and Owen loads a page of `laptop`'s web chat over a minute after
  its last one
- **THEN** the project is listed on that page

#### Scenario: `server` is offline

- **WHEN** `server` is offline and Owen has a conversation in `shop`
- **THEN** `shop` is listed as offline and its threads can be read

### Requirement: An organisation with nothing to show says what is missing

An organisation with no project to list SHALL show one line per reason: no other node yet, a node that is offline,
or a node that opens nothing, with the rule to write there.

#### Scenario: Nothing is opened yet

- **WHEN** `server` is online in Bluefin and opens nothing to `laptop`
- **THEN** Bluefin shows that `server` opens no project, and the line `aven allow nodes:bluefin open
  context:bluefin` to run on `server`

#### Scenario: A node alone

- **WHEN** `laptop` created Harbor and admitted nobody
- **THEN** Harbor shows that it has no other node, and where one is admitted

### Requirement: A room of another node's project

The room SHALL have threads, live updates, history and unread counts as any room. It SHALL offer no file button.
A message starting with `/` SHALL be answered, to its author alone, with the node where commands are typed. A
message that was not taken SHALL stay in the composer, with the reason.

#### Scenario: A thread

- **WHEN** Owen writes in `shop`'s room on `laptop`
- **THEN** a thread opens, its status changes as the agent works, and the answer lands in it

#### Scenario: The node is offline

- **WHEN** Owen writes while `server` is offline
- **THEN** he reads that `server` is offline and nothing was sent, and his text is still in the composer

#### Scenario: A command

- **WHEN** Owen types `/status` there
- **THEN** he reads that commands for `shop` are typed on `server`, and nothing is sent

#### Scenario: A message kind this release does not know

- **WHEN** `server` runs a newer release and the conversation holds a kind of message `laptop` cannot draw
- **THEN** its place shows its text, or a line saying that `server` runs another release, and the rest of the thread
  is drawn
