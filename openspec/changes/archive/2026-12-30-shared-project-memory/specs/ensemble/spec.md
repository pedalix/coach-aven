## MODIFIED Requirements

### Requirement: Shared retained decisions
Primary members of both providers SHALL see the same owner-scoped project memory. Only the operator SHALL pin decisions. Learned records SHALL use the project Brain and SHALL NOT grant authority. Independent readers and the final evidence reviewer SHALL receive neither shared notes nor Brain records.

#### Scenario: A later assignment
- **WHEN** a member begins work on a later assignment
- **THEN** it sees retained decisions in this project with their source revision, excluding revoked notes and notes owned by others

#### Scenario: A private team turn
- **WHEN** a team member finishes a turn
- **THEN** its native session is journalled privately, and only primary members contribute learned records, without publishing private questions or answers

#### Scenario: Members write concurrently
- **WHEN** two members update a record from the same starting version
- **THEN** the second writer cannot overwrite the first writer's revision silently and each writer's new topics remain available

#### Scenario: A different operator
- **WHEN** the operator of a project changes
- **THEN** the new operator's team cannot read private records or transcripts of the previous operator
