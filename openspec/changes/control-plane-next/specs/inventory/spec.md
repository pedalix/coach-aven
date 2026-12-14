## ADDED Requirements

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

### Requirement: Who can reach a project is read from the rules

With `RULES=1` the inventory SHALL read who can reach a project from the node's table of rules: the thing's owners
and every rule in force on it, each with its source, a revoked derived rule shown as revoked.

#### Scenario: A written rule and a revoked one

- **WHEN** `shop` has a written rule that lets Sam watch one of its sessions, and its derived
  `project:shop call tool:sources` was revoked
- **THEN** `shop`'s entry lists the written rule with who allowed it, and the derived one as revoked
