## MODIFIED Requirements

### Requirement: The host keeps a copy of a conversation's transcript
The system SHALL, after a turn of a conversation whose answer was posted, bring the host's copy of that
session's transcript up to the sandbox's file, without a mount, and SHALL let the turn stand when the copy
fails.

#### Scenario: A turn added lines
- **WHEN** a turn ends in a conversation whose transcript the host already holds in part
- **THEN** only what the file gained is read from the sandbox and appended to the host's copy

#### Scenario: The file is not a continuation
- **WHEN** the sandbox's transcript does not start with the host's copy
- **THEN** the whole file replaces the copy

#### Scenario: A line still being written
- **WHEN** the transcript ends in a line that is not complete
- **THEN** the copy ends at the last complete line, and the rest follows with a later turn

#### Scenario: The copy fails
- **WHEN** the sandbox cannot be read
- **THEN** the failure is logged, the answer stands, and the next turn copies from where the host's copy ends

#### Scenario: A Codex conversation
- **WHEN** a Codex turn ends
- **THEN** the bot mirrors the matching thread's native rollout under the project's session journal with the same retention and permissions as Claude sessions

#### Scenario: Not a container's Claude conversation
- **WHEN** a turn runs on a user's own machine
- **THEN** no transcript is copied

## ADDED Requirements

### Requirement: Resume stays private to the original provider
The system SHALL restore only a missing native transcript for the selected provider and the exact stored session id in the project's sandbox. It MUST NOT copy a login, a private database, another thread or another provider's session as project memory.

#### Scenario: A missing Codex thread
- **WHEN** the bot holds its matching rollout and the sandbox lost it
- **THEN** Codex receives the original dated file before resume, even without the old local database

#### Scenario: A provider switch
- **WHEN** a project changes agent family
- **THEN** the other provider's raw transcript stays private and only the project records are portable
