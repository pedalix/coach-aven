## ADDED Requirements

### Requirement: An installation with the rules holds its own organisation

A node with `RULES=1` SHALL hold an organisation of its own: the one named by `DEFAULT_ORG`, else `INSTALLATION_ID`,
created at its first start if it holds none of that name. Leaving it SHALL be refused while it is the own one.

#### Scenario: The first start

- **WHEN** `vm` starts with `RULES=1`, `INSTALLATION_ID=vm` and no organisation
- **THEN** it creates the organisation `vm`, keeps its key, says so in one boot line, and the next start creates nothing

#### Scenario: A name it already holds

- **WHEN** `laptop` holds `bluefin` and starts with `DEFAULT_ORG=bluefin`
- **THEN** `bluefin` is its own organisation, and nothing is created

#### Scenario: A name that cannot be

- **WHEN** `DEFAULT_ORG=Node` is set
- **THEN** the start stops with a sentence that names `DEFAULT_ORG` and why

## MODIFIED Requirements

### Requirement: A project names at most one organisation

A project's optional `organisation` field SHALL name the one organisation context it belongs to; a project without
it SHALL be in the node's own organisation, or local on a node without one. The load SHALL refuse a value that is not
one organisation name. A project that names an organisation the node has not joined SHALL load, and the boot log
SHALL say so once.

#### Scenario: A project of the organisation

- **WHEN** `caldora` says `"organisation": "bluefin"` and `laptop` holds `bluefin`
- **THEN** `caldora` belongs to `laptop`'s Bluefin context

#### Scenario: A list is refused

- **WHEN** a project says `"organisation": ["bluefin", "harbor"]`
- **THEN** the load fails with a sentence that names the project and the field

#### Scenario: Not joined yet

- **WHEN** `shop` says `"organisation": "bluefin"` on a node that has not joined `bluefin`
- **THEN** the configuration loads, the boot log names `shop` and `bluefin` once, and no proof of `bluefin` is believed there

#### Scenario: No field

- **WHEN** `notes` names no organisation on `vm`, whose own organisation is `vm`
- **THEN** `notes` belongs to `vm`'s own context, and nothing is opened to anyone by it

### Requirement: Off unless the node holds an organisation

A node whose rules (`rules`) are off SHALL read no sign-in, count no organisation, offer no `login` or `logout` verb
in the chat, show no organisation on its Home tab and send the hub the frames it sends today. Joining and creating
SHALL be refused, with nothing written, while the rules are off.

#### Scenario: No organisation

- **WHEN** an installation without `orgs.json` and without `RULES=1` starts, reloads, and takes `/aven login bluefin` in a project channel
- **THEN** the message is a question to the agent, as today, and every recorded chat call is unchanged

#### Scenario: Rules off

- **WHEN** `RULES` is unset and Owen runs `aven org join` on `vm` with its admission to `bluefin`
- **THEN** it refuses, naming `RULES=1`, and `vm` holds no organisation

#### Scenario: Rules on, no organisation yet

- **WHEN** `vm` has `RULES=1`, held no organisation before this start, and Owen, one of its operators, opens its web chat
- **THEN** the chat shows `vm`'s own organisation, made at this start, on its rail, and "Add organisation", which only the node's operators see

#### Scenario: Rules turned off later

- **WHEN** `vm` holds `bluefin` and restarts with `RULES` unset
- **THEN** it counts no organisation and says so once in its log; nothing is deleted, and with `RULES=1` again the context and its rules are as they were
