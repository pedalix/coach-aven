# codex-agent Specification

## Purpose

A project's sessions run one of two agents: Claude Code, or OpenAI's Codex in the same sandbox behind the same session interface, with the bot's tools, questions, cancel, usage and credit working as for Claude.

## Requirements

### Requirement: A project chooses its agent
A project MAY say `"agent": "codex"`; its sessions SHALL then run Codex. Without the field, or with `"claude"`, its sessions SHALL be Claude Code's as before. The load SHALL refuse any other value, and `codex` on a project with `"driver": "host"`.

#### Scenario: A Codex project
- **WHEN** project `orchard` has `"agent": "codex"` and a person writes in its channel
- **THEN** the answer comes from a `codex app-server` process in `orchard`'s sandbox

#### Scenario: No field
- **WHEN** a project has no `agent` field
- **THEN** its session's spawn line and system prompt are byte for byte what they were before this change

#### Scenario: A host project asks for Codex
- **WHEN** a project has `"driver": "host"` and `"agent": "codex"`
- **THEN** the load refuses the project and names the `agent` field

### Requirement: A Codex session runs in the project's sandbox
A Codex project's sandbox SHALL be prepared as a Claude project's (checkouts, tokens, MCP secrets) and SHALL hold the pinned Codex CLI. The session SHALL be one persistent `codex app-server` process per conversation, without Codex's own sandbox and without approvals.

#### Scenario: The pinned CLI
- **WHEN** a Codex project's sandbox has no `codex` or another version
- **THEN** preparing it installs `@openai/codex` at the pinned version before the session starts

#### Scenario: Commands run unprompted
- **WHEN** the Codex agent runs a shell command or edits a file
- **THEN** no approval request reaches the conversation, as with Claude

### Requirement: A Codex turn answers like a Claude turn
A Codex turn SHALL post its final answer, show its commands, edits and tool calls as steps, stop on ✖ Cancel, and record its token usage. A conversation SHALL keep its thread across new processes; when the thread cannot be resumed, the turn SHALL start a fresh one and say the context was lost.

#### Scenario: Cancel
- **WHEN** a person presses ✖ Cancel during a Codex turn
- **THEN** the bot interrupts the turn and the turn ends as canceled

#### Scenario: After a restart of the bot
- **WHEN** the bot restarts between two messages of a Codex conversation
- **THEN** the second message continues the same thread in a new process

#### Scenario: Usage
- **WHEN** a Codex turn ends
- **THEN** its usage record holds the tokens of that turn only, cached input apart, and no cost in dollars

### Requirement: The bot's tools and questions reach Codex
A Codex session SHALL get the project's MCP servers and every tool the bot serves the project (`host`, `sources`, plugged tools) under the same checks as a Claude session. The agent's questions SHALL become buttons through a tool the bot serves, and the answers SHALL return to the agent.

#### Scenario: A host tool call
- **WHEN** the Codex agent calls `propose_change` in the `host` namespace
- **THEN** the bot answers it over the process channel, exactly as for a Claude session

#### Scenario: A question
- **WHEN** the Codex agent calls `ask_user` with two options
- **THEN** the conversation shows two buttons, and the chosen label is the tool's result

### Requirement: Codex credit comes from the installation
A Codex session SHALL log in with `OPENAI_API_KEY` when it is set, else with the access token of the installation's Codex login file. The sandbox SHALL never receive the login's refresh token. Without either, a Codex turn SHALL fail naming both.

#### Scenario: A subscription login
- **WHEN** `OPENAI_API_KEY` is unset and `~/.codex/auth.json` holds a ChatGPT login
- **THEN** the session logs in with that login's access token, and the sandbox holds no refresh token

#### Scenario: No credit
- **WHEN** neither `OPENAI_API_KEY` nor a login file exists and a Codex turn starts
- **THEN** the turn fails with an error naming `OPENAI_API_KEY` and `CODEX_AUTH_FILE`
