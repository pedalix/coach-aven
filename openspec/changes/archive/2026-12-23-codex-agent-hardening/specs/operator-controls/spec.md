# Spec Delta

## MODIFIED Requirements

### Requirement: An operator sets a project's effort from chat

`/aven effort <level>` in a project's conversation, by an operator, SHALL make that project's agent start
with that effort in every conversation that starts afterwards. The level SHALL be one the project's agent accepts
(`low`, `medium` or `high` for Claude Code); any other value, a non-operator, or a conversation with no project
SHALL be refused with nothing stored.

#### Scenario: Setting
- **WHEN** an operator runs `/aven effort high` in `atlas`'s channel
- **THEN** the next conversation started in `atlas` starts with high effort

#### Scenario: Unknown level
- **WHEN** an operator runs `/aven effort extreme`
- **THEN** the command is refused, listing `low`, `medium` and `high`
