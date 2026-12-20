## MODIFIED Requirements

### Requirement: A shared project gets no messaging configuration
A project that several parties share SHALL be refused a `messaging` configuration, because its domain would be ambiguous. The installation's own surfaces (the home of each) SHALL count as one party.

#### Scenario: Shared project
- **WHEN** a project listed for two tenants of different parties is given a `messaging` configuration
- **THEN** the configuration is refused at load with an error naming the project, and the project behaves as before

#### Scenario: Listed for the installation's own surfaces
- **WHEN** a project is listed for the installation's own Slack workspace, its web chat's organisation and its WhatsApp number, and is given a `messaging` configuration
- **THEN** the configuration loads, and the project's agent may send and accept as configured
