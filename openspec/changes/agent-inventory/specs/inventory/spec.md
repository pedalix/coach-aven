## Purpose

What an installation reports about its projects' agents — what each agent can reach and who can reach it — so
that an operator sees one installation, or all of the installations whose overlays are checked out, without
opening their configuration files. Read-only, and never a secret value.

## ADDED Requirements

### Requirement: The inventory lists every project of the installation

`orch inventory` SHALL print, for every project in the installation's project registry, its slug, its
repositories, its git flow, its sandbox options, its CLI pin when it has one, its MCP entries, the tools the bot
serves it, who can reach it, and its chat-set settings. Projects SHALL appear in the registry's order.

#### Scenario: Two projects

- **WHEN** the registry lists `shop` and then `booking`
- **THEN** the inventory has an entry for `shop` followed by an entry for `booking`, each with its repositories
  and its MCP entries

#### Scenario: A project with no MCP entries

- **WHEN** `booking` declares no MCP entries
- **THEN** its entry says it has none, and the entry is still printed

### Requirement: One project can be named

`orch inventory <slug>` SHALL print the entry of that project alone. For a slug the registry does not list it
SHALL print nothing to standard output, name the slugs that exist on standard error and exit with status 2.

#### Scenario: An unknown slug

- **WHEN** `orch inventory shpo` runs and the registry lists `shop` and `booking`
- **THEN** standard output is empty, standard error names `shop` and `booking`, and the exit status is 2

### Requirement: An MCP entry is described without secret values

For each MCP entry the inventory SHALL give its name, its kind (a local command, a remote URL, or a gateway
route with minted tokens), and for a remote entry the URL without query string or user info. For a gateway
route it SHALL give the token request's server and its audience or scope. It SHALL NOT print the value of any
header, environment variable, token or client secret.

#### Scenario: A remote entry with an authorization header

- **WHEN** `shop` declares `{ "name": "gw", "url": "https://gateway.example/gw/shop/mcp", "headers": { "Authorization": "Bearer ${GATEWAY_KEY_SHOP}" } }`
- **THEN** the inventory shows `gw`, kind remote, `https://gateway.example/gw/shop/mcp`, the header name
  `Authorization` and the reference `GATEWAY_KEY_SHOP`
- **AND** neither the word after `Bearer` nor the variable's value appears anywhere in the output

#### Scenario: A value written into the config

- **WHEN** an entry's header value contains no `${…}` reference
- **THEN** the inventory marks that header as a literal value and does not print it

### Requirement: An unset credential reference is flagged

For every `${ENV_NAME}` reference in an MCP entry's headers or environment, the inventory SHALL say whether the
environment the command runs in sets that name to a non-empty value. For a gateway route it SHALL say whether a
complete client pair is set for the project or for the installation. An unset reference SHALL be marked as
such in the text output and counted in the installation's totals.

#### Scenario: A reference the environment does not set

- **WHEN** `shop`'s entry refers to `${GATEWAY_KEY_SHOP}` and the environment has no such name
- **THEN** the entry shows `GATEWAY_KEY_SHOP` as unset, and the totals count one unset reference

#### Scenario: A gateway route without a client pair

- **WHEN** `booking` has a gateway route and neither its own client pair nor the installation's is set
- **THEN** the entry shows the client pair as unset

### Requirement: The tools the bot serves are listed

For each project the inventory SHALL name the tool sets the bot would serve a new conversation of that project
over the session's control channel, by server name: for agent messaging whether the project may send, for
sources the kinds configured and whether a daemon holds the data. A project that declares its own MCP entry
under one of those names SHALL be shown with that entry instead.

#### Scenario: A messaging project that may not send

- **WHEN** `booking` has a `messaging` block without `send`
- **THEN** its entry lists the messaging tools as served, marked receive-only

### Requirement: Who can reach a project is listed

For each project the inventory SHALL list the workspaces whose entry names it, for each of those the drive
policy in force (open or allow-list, with the people it names), the installation's operators and whether the
everyone rule is in force, the agents, people and groups its `messaging.accept` admits, and whether the
people's MCP endpoint is switched on.

#### Scenario: A project two workspaces see

- **WHEN** the `workspaces` block lists `monitoring` under two tenants, one of them on an allow-list of two people
- **THEN** the entry names both tenants, and for the second the allow-list mode and its two people

#### Scenario: No workspaces block

- **WHEN** the registry has no `workspaces` block
- **THEN** every entry says the home workspace alone sees the project

### Requirement: Chat-set settings and grants are shown with their source

For each project the inventory SHALL show the model and the effort in force and where each comes from (set in
chat, the installation's setting, or the CLI's default), every active grant with its capability, its end and
who gave it, and the project's routines with whether each is on. An expired grant SHALL NOT be shown as active.

#### Scenario: A model set in chat

- **WHEN** an operator set `shop`'s model in chat and the installation names another model
- **THEN** the entry shows the chat-set model, marked as set in chat, with who set it and when

#### Scenario: A grant whose time has passed

- **WHEN** `shop` holds a grant record whose end is in the past
- **THEN** the entry lists no active grant

### Requirement: The inventory runs without the bot and changes nothing

`orch inventory` SHALL read the installation directory's files and the process environment, and SHALL work
whether or not a bot process is running. It SHALL NOT write any file. Without `--probe` it SHALL NOT contact a
sandbox, a chat platform, an MCP server or a token endpoint, or mint a token.

#### Scenario: The bot is stopped

- **WHEN** no bot process runs and `orch inventory` is started in the installation directory
- **THEN** it prints the inventory from the files on disk and exits with status 0

#### Scenario: Nothing is written

- **WHEN** `orch inventory` has run
- **THEN** no file of the installation directory has changed

### Requirement: A probe lists the tools each remote entry offers

With `--probe`, for every MCP entry that has a URL, `orch inventory` SHALL ask the server as the bot would for a
new conversation — the same headers, and for a gateway route a token minted with the client pair that project
uses — and list the names of the tools the server offers that credential. It SHALL NOT call any tool.

#### Scenario: A gateway route that allows two tools

- **WHEN** `shop`'s gateway route allows `search_issues` and `get_issue_details` of a server that has ten tools
- **THEN** the probed entry lists those two names and no others

#### Scenario: No probe asked for

- **WHEN** `orch inventory` runs without `--probe`
- **THEN** no entry lists tools, and each remote entry is marked not probed

### Requirement: A probe that fails is shown on its entry

When a probed server does not answer within the time limit, answers with an HTTP error, or the gateway token
cannot be minted, the inventory SHALL show that entry with the reason and no tools, probe the other entries
all the same, count the failure in the totals, and still exit with status 0.

#### Scenario: A route that refuses the credential

- **WHEN** `booking`'s route answers 401 and `shop`'s answers with its tools
- **THEN** `booking`'s entry says the server refused the credential, `shop`'s lists its tools, and the totals
  count one failed probe

### Requirement: A probe says where it asked from and what it skipped

Probed results SHALL be marked as seen from the machine the command ran on, with the time. An entry that is a
local command SHALL be marked not probed, with the reason that it exists only inside a sandbox.

#### Scenario: A local-command entry

- **WHEN** a project declares an entry with a `command` and no URL
- **THEN** the entry is marked not probed and names the reason

### Requirement: A probe leaves no credential behind

A token minted for a probe SHALL be used for that probe only: it SHALL NOT be written to a file, to the state
or to a sandbox, and neither it nor any header value SHALL appear in the output or in a failure's reason.

#### Scenario: A server that echoes the request in its error

- **WHEN** a server answers 403 with a body that repeats the authorization header it received
- **THEN** the entry's reason gives the status and nothing of the body

### Requirement: A registry that does not load is reported

When the project registry fails to load, `orch inventory` SHALL print the same message the bot prints at start,
on standard error, print no inventory, and exit with a non-zero status.

#### Scenario: A malformed registry

- **WHEN** `projects.config.json` names a project without repositories
- **THEN** standard error carries the registry's own message, standard output is empty and the status is not 0

### Requirement: The JSON form is versioned

`orch inventory --json` SHALL print one JSON document that carries a schema version, the installation's name
when it has one, the time it was produced, the totals and the same entries as the text form. A field added later
SHALL NOT change the meaning of an existing one without a new schema version.

#### Scenario: A reader of the first version

- **WHEN** a program reads the document and finds schema version 1
- **THEN** every field this specification names is present with the meaning given here

### Requirement: The bot records the config it loaded

At start and after every successful reload the bot SHALL record a fingerprint of the project registry file and
of the prompt files beside it, with the time, and for a reload the person who asked for it. A reload that fails
SHALL leave the earlier record in place.

#### Scenario: A reload that fails

- **WHEN** an operator reloads and the registry does not load
- **THEN** the record still carries the fingerprint and time of the last successful load

#### Scenario: A start

- **WHEN** the bot starts with a registry that loads
- **THEN** the record carries that registry's fingerprint and the start's time, and no person

### Requirement: The inventory says when a reload is pending

The inventory SHALL compare the fingerprint of the files on disk with the recorded one and report one of three
states: in force, reload pending, or unknown when no record exists. The text form SHALL say when the recorded
load happened.

#### Scenario: A prompt file edited after the last reload

- **WHEN** a project's prompt file changed after the recorded load
- **THEN** the inventory reports a pending reload

#### Scenario: An installation that never recorded a load

- **WHEN** the state holds no record
- **THEN** the inventory reports the state as unknown, not as in force

### Requirement: The fleet view asks every staged installation

`npm run fleet` SHALL ask each installation whose overlay names a stage for its inventory, where that
installation runs, all at once and each within a time limit, and print one line per installation in stage
order: the pinned version, the number of projects and MCP entries, unset references, active grants and the
reload state. Named slugs SHALL limit it to those installations.

#### Scenario: Three installations

- **WHEN** three overlays name stages 1, 2 and 3 and all three answer
- **THEN** the table has three lines, in that order, each with its counts

#### Scenario: One installation named

- **WHEN** `npm run fleet shop-prod` runs
- **THEN** only that installation is asked and listed

### Requirement: An installation that gives no inventory is still listed

When an installation cannot be reached, does not answer in time, or runs a release without the inventory
command, the fleet view SHALL list it with that reason in place of its counts, list the others normally, and
exit with a non-zero status.

#### Scenario: A host that is off

- **WHEN** one of three installations cannot be reached
- **THEN** the table has three lines, the unreachable one says so, and the exit status is not 0

#### Scenario: An older release

- **WHEN** an installation runs a release that has no `inventory` command
- **THEN** its line gives its pinned version and says the release has no inventory

### Requirement: The fleet view compares each installation with its ops checkout

For each installation that answers, the fleet view SHALL compare the fingerprint of the registry and prompt
files in `infra/<slug>/` of the checkout with the fingerprint of the files on the installation, and report
whether they are the same, differ, or the checkout holds none.

#### Scenario: The checkout is behind the installation

- **WHEN** a prompt file on the installation differs from the one in `infra/<slug>/`
- **THEN** that installation's line says the checkout differs

### Requirement: The fleet view only reads

`npm run fleet` and `deploy.sh <slug> inventory` SHALL NOT change any file, container or setting of an
installation or of the checkout, and SHALL NOT take the ship lock.

#### Scenario: A ship is running

- **WHEN** a `ship` holds its lock and `npm run fleet` starts
- **THEN** the fleet view runs and prints its table

### Requirement: The fleet view can ask for a probe

`npm run fleet --probe` SHALL ask each installation for its inventory with the probe, where that installation
runs, and add to each line the number of tools offered and the number of entries whose probe failed. Without
`--probe` no installation SHALL be asked to contact an MCP server.

#### Scenario: One installation with a failing route

- **WHEN** `npm run fleet --probe` runs and one installation has an entry that does not answer
- **THEN** that installation's line counts one failed probe and the tools of its other entries

### Requirement: The fleet view has a JSON form

`npm run fleet --json` SHALL print one JSON document: for each installation its slug, stage, pinned version,
the checkout comparison and either its inventory document unchanged or the reason there is none.

#### Scenario: A mixed fleet

- **WHEN** two installations answer and one does not
- **THEN** the document has three entries, two with an inventory and one with a reason
