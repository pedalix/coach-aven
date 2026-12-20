## ADDED Requirements

### Requirement: A link is a pinned pair

An installation SHALL be linked to another whose keys it pinned, or which is a member node of an organisation it
holds. A key the hub lists and nobody pinned or admitted SHALL NOT make a link.

#### Scenario: Pinned, no organisation

- **WHEN** `laptop` and `vm` pinned each other's keys and hold no organisation together
- **THEN** each is linked to the other

#### Scenario: Only listed

- **WHEN** the hub lists `stray` beside `laptop`, and `laptop` neither pinned nor admitted it
- **THEN** `laptop` is not linked to `stray`, and nothing `stray` sends is taken

### Requirement: Everything goes over any link

A conversation with a project, a call of a tool and a change of the configuration SHALL go to a linked installation
with no organisation in common as to a member node, decided by the receiving installation's rules.

#### Scenario: A conversation between two paired installations

- **WHEN** `laptop` and `vm` are paired, and `vm` runs `aven allow link:laptop open project:shop`
- **THEN** Owen, in `laptop`'s web chat, talks to `shop`'s agent on `vm`

#### Scenario: A pair without a rule

- **WHEN** `laptop` and `vm` are paired and `vm` has no rule naming `laptop`
- **THEN** every conversation, call and change from `laptop` is refused, and `vm` says nothing of what it has

### Requirement: An agent task goes over any link

An agent's task from a linked installation SHALL be accepted as its `messaging.accept` says, whether the link is a
pin or an organisation's admission.

#### Scenario: A member node's task

- **WHEN** `vm` is a member node of Bluefin beside `laptop`, not pinned, and `laptop`'s `ops` accepts `vm/*`
- **THEN** an agent of `vm` gives `ops` a task, as a pinned peer's agent would

### Requirement: Pairing is a code each way

`aven link` SHALL print the installation's code with a fingerprint to compare; `aven link <code>` SHALL show the
other's name and fingerprint, pin its keys on a yes, and reload the running bot's pins; `aven unlink <name>` SHALL
take the link back.

#### Scenario: Two pastes

- **WHEN** Owen runs `aven link` on `laptop`, pastes the code into `aven link` on `vm`, and does the same the other way
- **THEN** both are linked, each `hub.peers.json` holds the other's entry, and neither bot was restarted

#### Scenario: Unlinked

- **WHEN** Owen runs `aven unlink vm` on `laptop` while a task to `vm` is open
- **THEN** the task ends failed, and `laptop` takes nothing more from `vm`

### Requirement: A rule names a linked installation

A rule SHALL name a linked installation as `link:<name>`, everyone that installation speaks for; `link` SHALL be a
word an organisation cannot be named.

#### Scenario: A rule for a pair

- **WHEN** `vm` runs `aven allow link:laptop call tool:monitoring`
- **THEN** sessions of `laptop`'s projects may call `vm`'s `monitoring`, and no other installation's may

### Requirement: The web lists a linked installation's projects

The web chat's rail SHALL list, after the organisations, each linked installation in no held organisation that opens a
project to this one, with its projects.

#### Scenario: A client paired with the owner's installation

- **WHEN** `vm` is paired with `laptop` and opens `shop` to it
- **THEN** `laptop`'s rail shows `vm`, and under it `shop`
