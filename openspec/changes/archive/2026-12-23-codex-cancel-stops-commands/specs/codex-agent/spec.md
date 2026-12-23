# Spec Delta

## ADDED Requirements

### Requirement: A canceled Codex turn leaves nothing running
When a Codex turn is canceled, the commands that turn started SHALL be ended with it, and the conversation SHALL be told the turn is canceled only after they are. The conversation SHALL keep its thread: its next message continues with what was said before.

#### Scenario: A long command is canceled
- **WHEN** a Codex turn in project `orchard` runs a ten-minute migration and a person presses ✖ Cancel
- **THEN** the migration's process is gone from the sandbox when the conversation says "Canceled"

#### Scenario: The conversation goes on
- **WHEN** the person writes again in that conversation after the cancel
- **THEN** the agent answers in the same thread and knows what was said before the cancel

#### Scenario: The first turn is canceled and the bot restarts
- **WHEN** the first turn of a conversation is canceled, the bot restarts, and the person writes again
- **THEN** the agent answers in the same thread, with what was said in the canceled turn
