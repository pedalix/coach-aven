# session-journal Specification

## Purpose

The session journal keeps a private host copy of each container conversation in its provider's native format so that Claude Code and Codex can each resume their own conversations in a replacement sandbox.

## Requirements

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

### Requirement: A transcript the sandbox lost is put back before a resume
The system SHALL, when a conversation is resumed and the sandbox does not hold its transcript, put the host's
copy back into the sandbox first and resume the session; with no copy it SHALL start a fresh session and say
that the earlier context was lost.

#### Scenario: A container created anew
- **WHEN** a message arrives in a conversation whose sandbox was created anew since its last turn
- **THEN** the transcript is written back and the session resumes with its context

#### Scenario: The sandbox still holds it
- **WHEN** the sandbox holds the transcript
- **THEN** the host's copy is not read

#### Scenario: The container was replaced while the bot ran
- **WHEN** a conversation the bot still holds reopens its session in a container without the project's checkout
- **THEN** the project is prepared again — its tooling, its clones, its memory — before the transcript goes back
  and the session resumes

#### Scenario: Neither holds it
- **WHEN** neither the sandbox nor the host holds the transcript
- **THEN** a fresh session starts and the conversation is told that the earlier context was lost

### Requirement: The copies are private and do not pile up
The system SHALL keep the copies readable by the bot's user only, and SHALL remove a copy that was not touched
for 90 days.

#### Scenario: A conversation long over
- **WHEN** a copy was last written more than 90 days ago
- **THEN** it is removed at the project's next copy, at most once a day

#### Scenario: A conversation in use
- **WHEN** a copy was written within 90 days
- **THEN** it stays

### Requirement: Resume stays private to the original provider
The system SHALL restore only a missing native transcript for the selected provider and the exact stored session id in the project's sandbox. It MUST NOT copy a login, a private database, another thread or another provider's session as project memory.

#### Scenario: A missing Codex thread
- **WHEN** the bot holds its matching rollout and the sandbox lost it
- **THEN** Codex receives the original dated file before resume, even without the old local database

#### Scenario: A provider switch
- **WHEN** a project changes agent family
- **THEN** the other provider's raw transcript stays private and only the project records are portable
