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
A Codex session SHALL log in with `OPENAI_API_KEY` when it is set, else with the access token of the installation's Codex login file. The sandbox SHALL never receive the login's refresh token. Without either, a Codex turn SHALL fail naming both, and the command that writes the login file the bot reads.

#### Scenario: A subscription login
- **WHEN** `OPENAI_API_KEY` is unset and `~/.codex/auth.json` holds a ChatGPT login
- **THEN** the session logs in with that login's access token, and the sandbox holds no refresh token

#### Scenario: No credit
- **WHEN** neither `OPENAI_API_KEY` nor a login file exists and a Codex turn starts
- **THEN** the turn fails with an error naming `OPENAI_API_KEY` and `CODEX_AUTH_FILE`

#### Scenario: The refusal names the right login command
- **WHEN** `CODEX_AUTH_FILE` is `/srv/aven/codex/auth.json`, the file does not exist, and a Codex turn starts
- **THEN** the error names the command `CODEX_HOME=/srv/aven/codex codex login`, which writes that file

### Requirement: The bot renews the subscription login
When Codex reports that OpenAI refused its access token, the bot SHALL renew the installation's ChatGPT login with the login file's refresh token, write the renewed login to that file, and give Codex the new access token. Renewals of one file SHALL run one at a time, and a file renewed within the last minute SHALL be used as it is.

#### Scenario: A token refused during a turn
- **WHEN** OpenAI refuses the access token of a Codex session on a subscription login and the login's refresh token is good
- **THEN** the turn continues on a new access token, the login file holds the renewed login, and the person sees no error

#### Scenario: Two sessions ask at once
- **WHEN** two Codex sessions report a refused token in the same second
- **THEN** OpenAI receives one renewal request, and both sessions continue on its token

#### Scenario: A session on an API key
- **WHEN** a session logged in with `OPENAI_API_KEY` is asked for a fresh token
- **THEN** the bot answers that there is no login to renew, and calls nobody

### Requirement: A login that cannot be renewed says how to log in again
When the renewal fails, the Codex turn SHALL fail with a text that says the login could not be renewed, why (the login expired or was revoked, the file cannot be written, OpenAI could not be reached), and the command that logs in again.

#### Scenario: The refresh token is no longer accepted
- **WHEN** OpenAI answers the renewal with `refresh_token_expired`
- **THEN** the turn fails saying that the installation's Codex login expired and naming `CODEX_HOME=<the file's directory> codex login`

#### Scenario: OpenAI refuses the token again
- **WHEN** a Codex turn fails because OpenAI refused the session's login
- **THEN** the turn's error says the login was refused and names the login command, instead of the bare status text

### Requirement: A Codex session carries no tools of the ChatGPT account
Every Codex thread the bot starts or resumes SHALL have the apps, connectors and plugins of the ChatGPT account behind the login switched off. The session's tools SHALL be Codex's own, the project's MCP servers and the tools the bot serves.

#### Scenario: An account with connectors
- **WHEN** the installation's subscription login belongs to an account with a file-storage connector, and a Codex turn asks which tools it has
- **THEN** no tool of that connector is among them

#### Scenario: A resumed thread
- **WHEN** a conversation's thread is resumed in a new process
- **THEN** the account's apps and plugins are off in it as in a new thread

### Requirement: A running Codex turn is adopted after a restart of the bot
A Codex turn that was running when the bot restarted SHALL keep running in its sandbox; the restarted bot SHALL reattach to the process and post the turn's answer in the conversation, as for a Claude turn. A turn that ended while the bot was away SHALL have its answer posted from what the process recorded.

#### Scenario: The turn is still running
- **WHEN** the bot restarts while project `orchard`'s Codex turn runs a ten-minute test suite
- **THEN** the suite is not interrupted, the conversation says the bot reconnected, and the answer is posted when the turn ends

#### Scenario: The turn ended during the restart
- **WHEN** the Codex turn ends while no bot is running
- **THEN** the restarted bot posts that turn's answer

#### Scenario: The process is gone
- **WHEN** the sandbox stopped during the restart and no Codex process is left
- **THEN** the conversation says the turn could not be recovered, and its next message resumes the thread in a new process

#### Scenario: Cancel after the restart
- **WHEN** a person presses ✖ Cancel on the adopted turn
- **THEN** the bot interrupts it and the turn ends as canceled

### Requirement: Only the turn that was running is adopted
The restarted bot SHALL post, as a recovered turn's answer, only the result of that same turn. When the process never received the turn — the bot stopped while it was preparing it — the conversation SHALL be told that the message did not reach the agent, and the answer to an earlier message SHALL NOT be posted again.

#### Scenario: The bot stops while it prepares a turn
- **WHEN** the first message of a conversation was answered, a second message is accepted, and the bot restarts before the second reaches the Codex process
- **THEN** the conversation says the second message never reached the agent, and the first answer is not posted under it

#### Scenario: A process started before this capability
- **WHEN** the bot restarts onto this version while a Codex process of the earlier version runs a turn
- **THEN** that process is ended and the conversation says the turn was not recovered, as before

#### Scenario: A recovered turn that failed
- **WHEN** an adopted Codex turn ends because the usage limit is reached
- **THEN** the conversation's recovery notice carries the worded reason, not only the status

### Requirement: Tool calls and questions left unanswered by a restart are answered
A tool call of the bot's that the Codex agent made and the old bot never answered SHALL be served by the restarted bot. A question whose buttons were lost with the old bot SHALL be answered by telling the agent to decide itself and say what it chose.

#### Scenario: A host tool call during the restart
- **WHEN** the Codex agent calls a `host` tool one second before the bot restarts
- **THEN** the restarted bot serves that call once and the turn goes on

#### Scenario: A question during the restart
- **WHEN** the agent's `ask_user` call was waiting for a button when the bot restarted
- **THEN** the agent is told nobody can answer, and the turn goes on instead of waiting forever

### Requirement: Model and effort set from chat apply to a Codex project
`/aven model` and `/aven effort` in a Codex project's conversation SHALL accept Codex's model names and effort levels and apply to the project's sessions that start afterwards, under the same rules as for Claude: operators only, `default` returns to the installation's `CODEX_MODEL` or `CODEX_EFFORT`. A stored value the project's agent does not accept SHALL not be in force.

#### Scenario: Setting a Codex model
- **WHEN** an operator runs `/aven model gpt-6.2-sol` in the channel of Codex project `orchard`
- **THEN** the next conversation started in `orchard` runs on that model

#### Scenario: A Claude name in a Codex project
- **WHEN** an operator runs `/aven model opus` in `orchard`'s channel
- **THEN** the command is refused, listing Codex's model names, and nothing is stored

#### Scenario: The project changes its agent
- **WHEN** project `atlas` has the chat-set model `opus` and its configuration changes to `"agent": "codex"`
- **THEN** its Codex sessions start on the installation's Codex model, and `/aven model` shows that one

### Requirement: A Codex turn stopped by a usage limit says so
When a Codex turn fails because the credit's usage limit is reached, the turn's error SHALL say that Codex's usage limit is reached, whether the credit is the installation's ChatGPT subscription or its API key, and, when Codex reported it, when the limit resets.

#### Scenario: The subscription's weekly limit
- **WHEN** a Codex turn on a subscription login fails with the usage limit reached, and Codex last reported the limit's reset for Friday 09:00 UTC
- **THEN** the turn's error names the subscription's usage limit and that reset time

#### Scenario: No reset time known
- **WHEN** the limit is reached and Codex reported no reset time
- **THEN** the error still names the usage limit and the credit, without a time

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
