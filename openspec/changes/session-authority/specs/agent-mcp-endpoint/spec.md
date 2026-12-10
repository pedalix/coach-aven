## MODIFIED Requirements

### Requirement: A project accepts people by name or by group
An agent SHALL take a person's task only when the installation's rules let the person open a session with it: `user:<e-mail>` matching the person or `group:<name>` matching one of their groups in its `messaging.accept`, or a rule written with `allow` naming `mcp:<e-mail>` or `mcp:group:<name>` (`rules`). E-mails and group names SHALL compare case-insensitively. The entry `*` and every agent entry SHALL NOT match a person, and a person entry SHALL NOT match an agent.

#### Scenario: Accepted by e-mail
- **WHEN** caldora accepts `user:nora@bluefin.example` and that person asks it
- **THEN** the task is taken

#### Scenario: Accepted by group
- **WHEN** caldora accepts `group:support` and a person whose groups include `Support` asks it
- **THEN** the task is taken

#### Scenario: A star is not people
- **WHEN** caldora accepts only `*` and a person asks it
- **THEN** the person is told no such agent accepts them, and no turn starts

#### Scenario: Malformed entry
- **WHEN** a project's accept list holds `user:` with no address, or `group:` with no name
- **THEN** the configuration is refused at load with an error naming the entry

#### Scenario: Accepted by a written rule
- **WHEN** caldora's accept list names no person, and an operator of caldora's installation runs `/aven allow mcp:group:support open project:caldora`
- **THEN** a person whose groups include `support` may give caldora a task, and the person's open tasks end `canceled: not accepted` when the rule is revoked
