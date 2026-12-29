## ADDED Requirements

### Requirement: One team conclusion
The holder SHALL present one conclusion, uncertainty, evidence references, check outcomes and outstanding decisions. Individual submissions SHALL remain available on demand. A synthesis pass SHALL use existing limits and SHALL NOT accept work or perform a privileged check. A revised assignment or replaced evidence SHALL invalidate the earlier conclusion.

#### Scenario: An independent reader finishes
- **WHEN** a team has submitted its evidence
- **THEN** a separate bounded pass may inspect the evidence after the blind submission, without disclosing it to the blind session, and produce one assessment for the operator

#### Scenario: A report cannot run
- **WHEN** no allowance remains or the reporter fails
- **THEN** the holder shows an explicit partial status and preserves evidence without inventing agreement

### Requirement: Allowance and handover
The holder SHALL show the budget boundary, last progress, remaining work and actions that can actually be taken. Only an operator may extend time, from the later of now and the current deadline. Extension SHALL preserve consumed turns, tokens, cost, existing stops and outstanding uncertainty.

#### Scenario: Finished before timeout
- **WHEN** a complete report awaits the operator past its deadline
- **THEN** it can be accepted without starting a turn or buying more time

#### Scenario: Timeout with unfinished work
- **WHEN** the execution window ends
- **THEN** new work is blocked, the operator can inspect the handover, and a past authorisation cannot be used after extension

### Requirement: Shared retained decisions
Primary members of either family SHALL see the same owner-scoped project memory. Only explicit operator choices SHALL persist a note across runs. Memory SHALL carry provenance and SHALL NOT convey authority. Independent readers SHALL receive no shared notes before their independent result.

#### Scenario: A later assignment
- **WHEN** a member begins work on a later assignment
- **THEN** it sees retained decisions in this project with their source revision, excluding revoked notes and notes owned by others

### Requirement: Work and cost telemetry
The holder SHALL distinguish recorded price, estimated price and missing price. A configured spend limit SHALL prevent new work when cost reaches it or an executed turn cannot be priced. Mechanical loop monitoring SHALL be bounded and independent of a verifier's opinion.

#### Scenario: Mixed providers
- **WHEN** a run includes turns with native usage and turns priced from a model rate
- **THEN** each is counted once, with separate coverage and no subscription figure presented as a bill

#### Scenario: Repeated non-progress
- **WHEN** a member repeatedly submits the same progress
- **THEN** the holder gives a bounded prompt to change course and exposes a hold if it continues

### Requirement: Flexible starting team
A starting subset SHALL retain the project recruitment limit and normal capacity controls. Local branch exchange SHALL stay inside the run and goal version and SHALL give no host or remote Git credentials. An independent reader SHALL be excluded from this exchange.

#### Scenario: One member recruits
- **WHEN** an operator selects one primary member and that member invites another within budget
- **THEN** the new commitment can proceed without a further setup decision

#### Scenario: A local handoff
- **WHEN** two primary peers agree to review a branch
- **THEN** the recipient can inspect the committed snapshot without access to the other member's home

### Requirement: Advance permission for a named local check
A holder SHALL only accept advance permission for an operator-listed local subset of the immutable checks, on the selected revision, one use per selected name. Binding SHALL consume that permission and leave the ordinary interlock and last execution gate intact. No agent message alone SHALL grant permission.

#### Scenario: A peer needs the local stand
- **WHEN** the operator allowed one invocation and a primary requests it
- **THEN** the holder may run the named script once on the pinned input, records the receipt and requires separate operator approval for a second invocation

#### Scenario: A grant outlives its intended context
- **WHEN** the operator withdraws permission, pauses, stops, extends or revises, the run ends, or another check has an uncertain outcome
- **THEN** an unused permission does not authorise later work
