## ADDED Requirements

### Requirement: An installation with the rules has an own organisation

A node with `RULES=1` SHALL take as its own the organisation `DEFAULT_ORG` names, which it SHALL hold, else the one
it marked own. A node that holds none and has no `DEFAULT_ORG` SHALL create its own at start, named `INSTALLATION_ID`,
and mark it. A node that holds others and has no `DEFAULT_ORG` SHALL have none.

#### Scenario: The first start

- **WHEN** `vm` starts with `RULES=1`, `INSTALLATION_ID=vm`, no `DEFAULT_ORG` and no organisation
- **THEN** it creates the organisation `vm`, keeps its key, marks it own, says so in one boot line, and the next start creates nothing and keeps `vm` as its own

#### Scenario: An installation that already holds one

- **WHEN** `vm` holds `harbor`, which `laptop` created and admitted it into, and starts with no `DEFAULT_ORG`
- **THEN** it creates nothing, has no own organisation, its projects without the field stay local, and one boot line names `DEFAULT_ORG`

#### Scenario: Switched over

- **WHEN** `vm`'s operator sets `DEFAULT_ORG=harbor` and restarts it
- **THEN** `harbor` is `vm`'s own organisation, and the boot log names every rule, plug and conversation the move of its projects without the field widens or ends

#### Scenario: A name it does not hold

- **WHEN** `vm` starts with `DEFAULT_ORG=bluefin` and does not hold `bluefin`
- **THEN** the start stops, naming the organisations `vm` holds, and nothing is created

#### Scenario: A node that cannot create

- **WHEN** `vm` holds no organisation, has no `DEFAULT_ORG`, and its `INSTALLATION_ID` is unset (`local`), or it has no key file
- **THEN** it starts with no own organisation, as a node that holds none does today, and one boot line says how to get one

#### Scenario: Before switching over

- **WHEN** `vm` holds `harbor` and has no `DEFAULT_ORG`
- **THEN** each start prints what `DEFAULT_ORG=harbor` would change: the rules, plugs and conversations it would widen or end

### Requirement: The own organisation is not left

`aven org leave` SHALL refuse the node's own organisation, saying that `DEFAULT_ORG` names another to change it.

#### Scenario: Leaving the own one

- **WHEN** Owen runs `aven org leave vm` on `vm`, whose own organisation it is
- **THEN** it is refused, and `vm` still holds `vm`

### Requirement: A project without the field is checked by the field at load

Where a requirement speaks of a project of no organisation, or a local project, about what the registry's load checks
(another node's tool, a memory's organisation, a plug from the chat), it SHALL mean a project without the
`organisation` field; at run time such a project SHALL be in the node's own organisation where there is one.

#### Scenario: Another organisation's memory

- **WHEN** `notes` names no organisation on `vm`, whose own organisation is `bluefin`, and plugs `memory-harborsite`, a project of `harbor`
- **THEN** the configuration loads, as today, and each call of that memory from `notes` is refused

## MODIFIED Requirements

### Requirement: A project names at most one organisation

A project's optional `organisation` field SHALL name the one organisation context it belongs to; a project without
it SHALL be in the node's own organisation, or local on a node without one; a host-driver project SHALL be in none. The load SHALL refuse a value that is not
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
SHALL be refused, with nothing written, while the rules are off. An organisation with no other member and no provider
SHALL be named neither on the Home tab nor by a `login` verb.

#### Scenario: No organisation

- **WHEN** an installation without `orgs.json` and without `RULES=1` starts, reloads, and takes `/aven login bluefin` in a project channel
- **THEN** the message is a question to the agent, as today, and every recorded chat call is unchanged

#### Scenario: Rules off

- **WHEN** `RULES` is unset and Owen runs `aven org join` on `vm` with its admission to `bluefin`
- **THEN** it refuses, naming `RULES=1`, and `vm` holds no organisation

#### Scenario: Rules on, no organisation yet

- **WHEN** `vm` has `RULES=1`, held no organisation before this start, and Owen, one of its operators, opens its web chat
- **THEN** `vm` holds its own organisation, made at this start, the chat is as before but for "Add organisation" and "Nodes", which only the node's operators see, and no Home line or `login` verb names the organisation while it has no other member and no provider

#### Scenario: Rules turned off later

- **WHEN** `vm` holds `bluefin` and restarts with `RULES` unset
- **THEN** it counts no organisation and says so once in its log; nothing is deleted, and with `RULES=1` again the context and its rules are as they were
