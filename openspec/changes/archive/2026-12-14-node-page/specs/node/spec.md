## ADDED Requirements

### Requirement: The node's picture is one document

A node whose rules are on SHALL answer its picture as one document: its name and hub, the organisations it holds
with their nodes and the sign-ins kept here, its inventory from the registry and the state the bot runs on, and
every rule in force with the derived rules somebody revoked. The document SHALL carry no value of a credential.

#### Scenario: A node in one organisation

- **WHEN** `server` holds `bluefin` and runs the projects `shop` and `ops`
- **THEN** its picture names `server`, lists `bluefin` with where its key is kept, has an inventory entry for
  `shop` and for `ops`, and lists the rules in force on the node and on what it holds

#### Scenario: A reference the environment does not set

- **WHEN** `shop` declares an MCP entry whose header names `${TRACKER_TOKEN}`, and the bot's environment sets none
- **THEN** the picture names `TRACKER_TOKEN` as not set, and holds no value of any header

#### Scenario: A registry reloaded

- **WHEN** an operator adds `booking` to the registry and reloads it
- **THEN** the next picture has an entry for `booking`, with no restart

### Requirement: Who may have the picture is the node's check

The node SHALL decide each reading of its picture by its check: the asker's `see` on the node, recorded as one
line. For an asker the check refuses it SHALL read nothing of the picture, and SHALL answer with a sentence that
says who may have it and which command lets somebody else.

#### Scenario: An operator reads the picture

- **WHEN** Mira, an operator of `server`, asks for its picture
- **THEN** she gets the document, and the record has one line: her `see` of `node`, done

#### Scenario: Somebody else is refused

- **WHEN** Sam, who is no operator of `server` and whom no rule lets see the node, asks for its picture
- **THEN** he gets no part of it, the answer says the node's operators see it and names `allow <who> see node`,
  and the record has one line: his `see` of `node`, refused

#### Scenario: A rule lets somebody see the node

- **WHEN** Mira writes `allow web:sam see node`, and Sam asks again
- **THEN** he gets the document, and it lists that rule with who allowed it

### Requirement: A reader of the node prints what an operation returned

`rules`, `aven status` and `orch inventory` SHALL each print a document that a function returned as data: the
listing of rules, the organisations' part of the picture, the inventory. The same function SHALL serve the picture.

#### Scenario: The same rows in the chat and in the picture

- **WHEN** Mira types `rules node` in a room, and then asks for the node's picture
- **THEN** the rules the picture lists are the rules the command's answer listed, each with the same source

#### Scenario: The command line and the picture agree on an organisation

- **WHEN** `server` keeps the key of `bluefin`, which admitted `laptop` and removed `oldbox`
- **THEN** `aven status` and the picture both say the key is kept here, and both name `oldbox` as removed
