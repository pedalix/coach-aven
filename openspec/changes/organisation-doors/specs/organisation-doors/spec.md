## ADDED Requirements

### Requirement: Every project is in one organisation

Every project SHALL be in exactly one organisation: the one its `organisation` names, else the node's own, named
by the registry's top-level `organisation`, else the installation's id. The name SHALL be configuration; joining the
organisation SHALL NOT be needed for it.

#### Scenario: Nothing written yet

- **WHEN** an installation's registry names no organisation anywhere
- **THEN** every project is in an organisation named after the installation, the boot log says so once, and nobody sees anything new or less

#### Scenario: Two organisations on one node

- **WHEN** the registry says `"organisation": "bluefin"` and the project `sketchbook` says `"organisation": "harbor"`
- **THEN** `sketchbook` is in `harbor` and every other project in `bluefin`

### Requirement: A project of an organisation the node has not joined is local

A project of an organisation the node has not joined SHALL behave as a local project does: other nodes reach it
only as the rules for local projects allow.

#### Scenario: Joined later

- **WHEN** the node joins the organisation `harbor` after `sketchbook` was put in it
- **THEN** `sketchbook` is in `harbor`'s context from then on, as a project naming a joined organisation is

### Requirement: Every door is in one organisation

A door SHALL be in one organisation for a conversation: a Slack workspace's mapped one (the node's own workspace:
the node's organisation), Teams' the node's, a WhatsApp chat's the organisation of its project, an ask from another
node the organisation it is made in.

#### Scenario: A client's workspace

- **WHEN** `slackWorkspaces` maps the workspace `T0CLIENT` to `client-x`
- **THEN** a mention there reaches only projects in `client-x`

#### Scenario: An unmapped foreign workspace

- **WHEN** the bot is installed in a workspace the map does not name
- **THEN** that workspace is served no project, as an unserved workspace is today

### Requirement: A door shows the projects of its organisation

A door SHALL offer, bind and deliver only the projects of its organisation: channel names, the project picker,
routines, reviews and investigations. The web SHALL show the organisations its person may see, each with its own.

#### Scenario: Another organisation's projects stay out of Slack

- **WHEN** the node's Slack workspace is in `bluefin` and `sketchbook` is in `harbor`
- **THEN** the Slack picker and channel names never offer `sketchbook`, while the web lists it under `harbor`

### Requirement: The workspaces block is read as before

A registry with a `workspaces` block SHALL show, on each door, what it showed before: the block's entry still
narrows the door's projects. A home workspace's entry SHALL be in the node's organisation, another workspace's in an
organisation named after it; the boot log SHALL name the lines to write instead, once.

#### Scenario: A project listed for a node's own Slack and web

- **WHEN** `workspaces` lists `owen-ops` under the home Slack workspace and the web's organisation
- **THEN** both doors show `owen-ops` as before, it is in the node's organisation once, and its `messaging` configuration loads

#### Scenario: A project listed for one door only

- **WHEN** `workspaces` lists `sketchbook` under the node's WhatsApp number alone
- **THEN** Slack and the web do not offer `sketchbook`, as before
