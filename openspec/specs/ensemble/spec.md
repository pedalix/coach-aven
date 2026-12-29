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
