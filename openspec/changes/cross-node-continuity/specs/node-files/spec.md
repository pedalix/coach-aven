## ADDED Requirements

### Requirement: Attach across the link
When enabled by the holder and supported by both peers, the web chat SHALL offer file selection, drop and image paste in authorized ordinary node rooms and private host and sandbox threads. The holder SHALL deliver verified attachments with their intended turn exactly once.

#### Scenario: First message
- **WHEN** Mini pastes a screenshot into a new Laptop host conversation and submits it
- **THEN** Laptop makes the screenshot available through that turn's host inbox and both views show the attachment

#### Scenario: Unsupported peer
- **WHEN** the remote room lacks file support
- **THEN** text remains usable, the reason is visible and a dropped file is never silently discarded with a sent message

### Requirement: Downloads follow conversation access
The holder SHALL authorize each file read against the originating conversation, message and viewer, including each resumed chunk. An opaque reference alone SHALL grant nothing.

#### Scenario: Agent output
- **WHEN** Laptop posts a chart from the outbox and the owner switches to Mini
- **THEN** Mini can download the same bytes with the original safe filename

#### Scenario: Access withdrawn
- **WHEN** a download resumes after revocation or from a different conversation
- **THEN** no further bytes or metadata are returned

### Requirement: Incomplete files stay out of turns
Peers SHALL enforce size, count, type and staging limits, validate chunk order and integrity and discard expired partial transfers. Failure SHALL leave the draft available for retry without starting the turn.

#### Scenario: Interrupted upload
- **WHEN** a chunk is retried and a later chunk fails verification
- **THEN** no partial file reaches the agent and a successful retry delivers one complete attachment
