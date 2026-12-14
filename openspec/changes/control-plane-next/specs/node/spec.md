## ADDED Requirements

### Requirement: A person asks another node

A command that names a thing of another node, written `<kind>:<node>/<name>` as `rules` writes it,
SHALL be sent as an ask to that node, in the chat and on the command line alike. The asker SHALL be
a person the asking node can prove in the ask's organisation (`organisation`): at the command line
the one who signed in there, or the one `--as` names when several did. Anybody else SHALL be refused
before anything is sent.

#### Scenario: Mira changes another node

- **WHEN** Mira, signed in on `server`, runs a command about `project:laptop/caldora`
- **THEN** it travels to `laptop` as Mira's ask in `bluefin`, and `laptop`'s rules decide

#### Scenario: Known only to the chat

- **WHEN** a chat person on `stray` who has not signed in asks to write into
  `session:server/thread:1733832000.1234`
- **THEN** nothing is sent, and they are told to sign in first

#### Scenario: Two people signed in at the command line

- **WHEN** Mira and Owen both ran `aven login bluefin` on `server`, and one of them runs a command about
  `project:laptop/caldora` without `--as`
- **THEN** nothing is sent, and the command asks which of the two it speaks for

### Requirement: The picture across the organisation

`aven inventory --org [<organisation>]` SHALL ask every member node at once to `see` the organisation's
context on it, each until a deadline, and print one table: this node first, then each member node's
inventory, limited to what the asker may see in that organisation. A node that refused, did not
answer, or is listed but no member node SHALL appear with that reason.

#### Scenario: The picture for one of Bluefin's operators

- **WHEN** Mira runs `aven inventory --org bluefin` on `server`, and `laptop` lets Bluefin's
  operators see its Bluefin context
- **THEN** `laptop`'s line shows `caldora` and not `harborsite`

#### Scenario: Somebody who is not one of Bluefin's operators

- **WHEN** Owen runs `aven inventory --org bluefin` on `laptop`, and `server` has no rule that lets
  him see its context
- **THEN** `server`'s line says refused

#### Scenario: A rule on the whole node

- **WHEN** `laptop` lets Bluefin's operators see the whole node, and Mira asks for the picture
- **THEN** `laptop`'s line still shows Bluefin's projects only

#### Scenario: One organisation

- **WHEN** `vm` holds only `bluefin` and Owen runs `aven inventory --org`
- **THEN** the picture is Bluefin's

#### Scenario: The organisation's operators see, and change nothing

- **WHEN** `vm` joins `bluefin`, whose operators group is `aven-operators`, and Mira of that group asks from
  `server` first for `vm`'s picture and then to change a project there
- **THEN** she is shown the context, by `bluefin:group:aven-operators see context:bluefin`, and her change is
  refused until `vm`'s operators write a rule

### Requirement: Agent messaging between member nodes is an open ask

Every message of a task between two member nodes of an organisation SHALL be an ask to `open` a session
in the target project, for the owner of the asking conversation, checked by the receiving node's
rules for each message. `agents` SHALL list a member node with the projects it answered that it opens.
Between installations outside an organisation, messaging SHALL work as it does today.

#### Scenario: One project's agent asks another's

- **WHEN** `server` lets the organisation's nodes open sessions in `shop`, and Owen's session on
  `laptop` asks `server/shop`
- **THEN** `shop` answers in a session of its own, and the same ask to `laptop/caldora` from `server`
  is refused until `laptop` lets `shop`'s sessions open one there

#### Scenario: Opening is not writing

- **WHEN** Owen, on `vm`, may open sessions in `shop` but has no rule on Sam's session there
- **THEN** his `open` is answered and his `write` into Sam's session is refused

#### Scenario: Paired installations

- **WHEN** two installations pinned in each other's `hub.peers.json` hold no organisation in common
- **THEN** their agents' messages are accepted or rejected by the accept lists, as today

### Requirement: A sign-in's code reaches the waiting command through the bot

Where the browser of a sign-in started at the command line runs on another machine, the code SHALL come back at
the hub's page: on the command's own connection when no bot holds the node's, and through the bot otherwise, to
the request that names the sign-in's state and to nothing else.

#### Scenario: A browser on another machine, the bot running

- **WHEN** Mira runs `aven login bluefin` on `server` over a terminal, signs in on her phone, and `server`'s bot
  holds the node's connection to the hub
- **THEN** the bot hands the code that arrives to the waiting command and to nothing else, and the command
  completes the sign-in with its own verifier
