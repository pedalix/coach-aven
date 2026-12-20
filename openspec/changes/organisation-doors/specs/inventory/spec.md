## REMOVED Requirements

### Requirement: Who can reach a project is listed

**Reason**: reach is read by organisation and doors, not by the tenants of a `workspaces` entry (`organisation-doors`).
**Migration**: replaced by "Who can reach a project is listed by its organisation".

## ADDED Requirements

### Requirement: Who can reach a project is listed by its organisation

For each project the inventory SHALL list its organisation and the doors in it (for Slack, the workspaces), for
each the drive policy in force (open or allow-list, with the people it names), the installation's operators and
whether the everyone rule is in force, the agents, people and groups its `messaging.accept` admits, and whether the
people's MCP endpoint is switched on.

#### Scenario: A project of a client's organisation

- **WHEN** `monitoring` is in `client-x`, which `slackWorkspaces` maps from `T0CLIENT`, on an allow-list of two people
- **THEN** the entry names `client-x`, the workspace `T0CLIENT`, the allow-list mode and its two people

#### Scenario: Nothing mapped

- **WHEN** the registry maps no workspace and names no organisation
- **THEN** every entry names the node's organisation and its own doors
