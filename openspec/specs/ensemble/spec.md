# ensemble Specification

## Purpose

A person can direct, observe and review a small team of persistent Claude Code and Codex peers in Web Chat. A single holder keeps the versioned assignment, evidence, reservations and execution authority across reconnects and restarts.

## Requirements

### Requirement: One protected Web Chat workspace
An ensemble SHALL be reachable only through Web Chat by its configured operator locally or through a separately granted, owner-bound route. A normal project conversation SHALL NOT open an ensemble session.

#### Scenario: An existing grant for another project
- **WHEN** a signed-in viewer has a personal grant for a different project
- **THEN** it grants no access to the board or the controls

#### Scenario: A binding changes
- **WHEN** the person, node key, generation, expiry or project permission ceases to match on a linked request
- **THEN** the holder refuses the request before reading or writing run data

### Requirement: Shared trusted environment
Each run SHALL pin an input revision and a configuration. Its members share a project sandbox, each with a separate working directory, OS identity, home and provider session. A member SHALL NOT receive the host Docker socket, host repository credentials or raw privileged check output.

#### Scenario: Two peers edit the same file
- **WHEN** a second member opens the project
- **THEN** it starts from the pinned input and sees none of the first member's uncommitted edits

### Requirement: Durable coordination
The holder SHALL order and persist run changes, attributable messages and delivery progress. An identical retried command SHALL have its original effect once. Stale commands SHALL NOT mutate the current assignment.

#### Scenario: A reply arrives during a turn
- **WHEN** a member receives a message while busy
- **THEN** the next turn receives the outstanding message and records the delivery boundary

#### Scenario: Restart during a turn
- **WHEN** the coordinator restarts with a member in flight
- **THEN** it recovers the turn or exposes an uncertain outcome to the operator without blindly replaying it

### Requirement: Bounded self-organisation
Peers SHALL be able to communicate, request help, recruit within configured limits, wait, challenge and submit evidence. A named exclusive resource SHALL have at most one holder and a fair queue. A second look SHALL require a fresh member of the other model family with a clean assignment.

#### Scenario: Two claims
- **WHEN** two members ask for one resource
- **THEN** the later eligible claimant waits for release and can see the order

#### Scenario: Independent input
- **WHEN** an independent reader starts
- **THEN** it receives the pinned input and review question without the author's private working notes or board discussion

### Requirement: Persistent work with a finite budget
The coordinator SHALL resume productive work across provider turns within the run's concurrency, time, turn, membership and usage limits. Idle peers SHALL wait for a reason to run. Loss of provider credit SHALL be visible.

#### Scenario: An agent returns prose without finishing
- **WHEN** no explicit disposition is recorded
- **THEN** the coordinator requests concrete progress within limits or exposes the need for intervention

### Requirement: Human decisions
The operator SHALL be able to speak to one or all, take and answer questions, revise a goal, pause, stop, resume and explicitly accept a report. A message SHALL NOT by itself authorise an action. A goal change SHALL invalidate stale results.

#### Scenario: A paused team
- **WHEN** the operator pauses
- **THEN** new work cannot start and already issued work is accounted for

#### Scenario: A changed assignment
- **WHEN** a new version is confirmed
- **THEN** old evidence remains in history and cannot complete the new version

### Requirement: Restricted checks
Privileged work SHALL be limited to configured named checks, separately authorised by the operator for one invocation. A lost outcome SHALL block another invocation until reconciled.

#### Scenario: An interrupted connection
- **WHEN** confirmation succeeds and the caller loses its connection
- **THEN** the result or uncertainty is visible and repeating confirmation cannot launch a duplicate

### Requirement: Inspectable history
The operator SHALL have an ordered, paginated record of authorised communications, state transitions, model activity, usage, decisions and check outcomes. It SHALL exclude private model reasoning, credentials and raw command transcripts.

#### Scenario: Return to the workspace
- **WHEN** the browser reconnects or selects an earlier run
- **THEN** it can read retained events from the holder without creating provider turns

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

### Requirement: Editable prepared assignment
The Web operator MAY start from a holder-prepared draft bound to the project, owner and input revision. A draft MUST NOT grant checks, set a spending allowance, send commands or start work by itself.

#### Scenario: An old or reassigned brief
- **WHEN** the current operator or pinned input differs from the draft
- **THEN** the form opens without it

#### Scenario: Selecting a draft
- **WHEN** an operator uses the draft
- **THEN** the goal and proposed starting members are editable and only explicit submission starts work

### Requirement: Completion across a configuration change
The same owner MAY accept sealed evidence after a profile change without exercising any new permission, altering shared notes or dispatching work. The holder SHALL retain the explanation of retired checks with matching evidence and SHALL NOT offer them as new actions.

#### Scenario: A completed run used a retired script
- **WHEN** the owner inspects its report
- **THEN** the recorded outcome remains inspectable and accepting the report cannot run a script

### Requirement: Archive a completed review on explicit new launch
The holder SHALL permit a new assignment to archive an explicitly selected completed review without a verdict only in the same transaction as the new start, after checking ownership, version and sequence. A replay SHALL return the same result.

#### Scenario: A user wants to defer a verdict
- **WHEN** the user starts a new assignment with explicit archival of the previous completed report
- **THEN** its evidence remains in history without acceptance, without transfer of permissions and without a second active run

#### Scenario: A stale tab or invalid assignment
- **WHEN** the previous run changed or a new assignment is invalid
- **THEN** the previous run stays open

### Requirement: Owner can inspect learned records
Only the current operator of the same private project SHALL be able to inspect its bounded shareable Brain topics through the workspace. Learned records SHALL be distinguished from explicit decisions.

#### Scenario: A topic is inspected
- **WHEN** the operator selects a learned topic
- **THEN** the Web client shows its text and revision time, without access to a native session, arbitrary files or another owner's notes
