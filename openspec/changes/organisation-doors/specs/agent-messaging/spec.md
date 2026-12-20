## REMOVED Requirements

### Requirement: A shared project gets no messaging configuration

**Reason**: a project is in one organisation by construction (`organisation-doors`); no project has an ambiguous domain.
**Migration**: none; a project the `workspaces` block listed for several of a node's own doors keeps its `messaging`.

## MODIFIED Requirements

### Requirement: Data from one domain does not reach another without a person
A domain SHALL be one organisation of one installation; the node's own organisation is the installation's domain as
before. A conversation SHALL be marked with every other domain whose content reached it, directly or through any
number of hops. Content is a task's question, an answer, an `input-required` question or a reply. States and fixed
reasons are not content.

#### Scenario: Two clients in one installation
- **WHEN** owen-ops received an answer from an agent of one client's organisation on bluefin, and then sends to an agent of another client's organisation on the same installation
- **THEN** the message waits for a person's Send, as if the two were different installations

#### Scenario: Two organisations on one node
- **WHEN** an agent of `bluefin` on home received content from an agent of `harbor` on home and sends it to a third installation
- **THEN** the conversation carries `harbor`'s mark, and the message waits for a person's Send unless that installation already holds it
