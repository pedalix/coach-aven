## ADDED Requirements

### Requirement: Personal access is granted on the holder
The holder SHALL let the local owner grant and revoke time-limited private access for their verified identity, one admitted node key and one project. Host access SHALL require a named local operator and explicit run-host consent. Sandbox access SHALL also require open. Only authorized projects SHALL appear in the remote private switcher.

#### Scenario: Enable a host
- **WHEN** the named operator links their verified identity on Laptop and grants Mini access after seeing the machine privileges and history scope
- **THEN** Mini shows that host project with its node and driver and can start a private turn running as Laptop's machine user without a container

#### Scenario: Wrong identity or device
- **WHEN** another login on Mini, an unsigned user or a replacement Mini with the same name requests access
- **THEN** it learns no project, thread or file metadata and cannot start a turn

### Requirement: Same private thread from either device
The holder SHALL list and continue only the verified owner's private web threads of the authorized project, using their original journal, thread binding and session. A new remote thread SHALL appear in the same owner's local private chat.

#### Scenario: Laptop to Mini and back
- **WHEN** the owner opens a pre-grant Laptop thread on Mini, replies and returns to Laptop
- **THEN** both views show the earlier exchange and the new answer once in order and the same agent retains context

#### Scenario: Start on Mini
- **WHEN** Mini starts a new private sandbox thread and Laptop replies locally
- **THEN** Mini receives the reply in that thread and only one session exists

#### Scenario: Guessed reference
- **WHEN** a caller supplies another owner's root, a shared room or a different project's cursor
- **THEN** the holder returns the same result as for an unknown reference

### Requirement: One queue and one decision per action
The holder SHALL serialize both views through one queue, deduplicate retried mutations across reconnects and restarts and apply Stop or a question answer only to its current target. Private access SHALL confer no approval or administrative power.

#### Scenario: Concurrent use
- **WHEN** Laptop and Mini submit different turns while a turn runs and Mini retries after losing the acknowledgement
- **THEN** both views show the holder's queue order and each accepted turn runs once

#### Scenario: Racing answers
- **WHEN** both views answer the same question
- **THEN** only the first accepted answer acts and both views close the question

### Requirement: Access ends at the holder
The holder SHALL recheck proof, membership, ownership and current grants on every remote operation, before delivery and before queued work starts. Loss of access SHALL end remote reads and reject pending remote work. A running turn SHALL remain controllable locally.

#### Scenario: Revoke during a turn
- **WHEN** Laptop revokes Mini while a read waits and a remote reply is queued
- **THEN** Mini clears its view, receives no further content and the queued reply never starts, including after restart

### Requirement: Reconnect to the original execution
A disconnected view SHALL show offline status and reconnect from its last confirmed position or a fresh authorized snapshot. Only the holder SHALL recover execution. Raw agent transcripts SHALL stay on the holder and its execution environment.

#### Scenario: Restart and sandbox replacement
- **WHEN** Mini reconnects after Laptop restarts and the Claude sandbox was recreated with a recoverable transcript
- **THEN** Laptop restores context before resume and both views converge without replaying the previous turn

#### Scenario: Recovery unavailable
- **WHEN** the original session cannot be resumed
- **THEN** the owner sees the failure and starting a replacement requires an explicit choice

### Requirement: Private host conversations are grouped by organisation
Web navigation SHALL place local host projects in the node's own organisation when present and a remote personal link under Private in the grant's organisation. Navigation SHALL confer no rights. The remote link SHALL identify the holder, select the correct organisation and never create a room.

#### Scenario: An operator switches devices
- **WHEN** an operator with a host project on Laptop opens it from Mini, which holds the same organisation
- **THEN** the same conversation appears under Private on both devices, with a Laptop badge on Mini and an active selection on each

#### Scenario: Only the private conversation is available
- **WHEN** the viewer has a private grant in an organisation with no rooms
- **THEN** the organisation displays Private without an empty Rooms heading or a claim that nothing is available

#### Scenario: An old bookmark
- **WHEN** the viewer follows a holder and project link after the grant has changed to another project
- **THEN** the previous address returns not found and never opens the replacement

#### Scenario: An unread answer
- **WHEN** the holder posts an answer while the viewer is on another page
- **THEN** only the latest activity time is requested for the private unread indicator and the browser clears it when the conversation is opened
