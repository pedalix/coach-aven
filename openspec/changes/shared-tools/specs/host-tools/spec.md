## MODIFIED Requirements

### Requirement: Served over the session's control channel
The bot SHALL register its tool servers with the agent's Claude Code process at session start (`initialize`, `sdkMcpServers`). It SHALL answer every `mcp_message` control request for them, handshake and tool calls alike, on the same process channel it drives turns through. The `host` server SHALL be registered when it has a tool for the session, and after `host` and `sources` one server per tool the project plugs in (`shared-tools`).

#### Scenario: A host tool call needs no transport
- **WHEN** the agent calls a `host` or `sources` tool in a sandbox on any driver
- **THEN** the call reaches the bot over the process channel and the result returns the same way, with no mount, listener or bearer involved

#### Scenario: Nothing is registered without the gate
- **WHEN** a project has no `tools` field
- **THEN** its sessions register no server beyond today's: the servers they register today, byte for byte, whatever its `sources` block and `messaging` configuration, and the sandbox's MCP list is byte-identical to today's

#### Scenario: Messaging without dispatch
- **WHEN** the project has a `messaging` configuration
- **THEN** the session's `host` server lists the messaging tools, and no `propose` or `registry` tool exists

#### Scenario: Shadow conversation
- **WHEN** a shadow conversation's session opens for a task
- **THEN** its `host` server lists `request_input` and, if the project may send, the sending tools

#### Scenario: Retired flag
- **WHEN** an installation starts with `DISPATCH=1` in its environment
- **THEN** the bot logs one warning at boot that the flag is retired, and every session's tools and prompt are the same as without it

#### Scenario: A plugged tool
- **WHEN** the project plugs in `monitoring`, and has no `sources` block and no `messaging` configuration
- **THEN** the session registers `host`, which lists `brain_history` alone as without the field, and after it one more in-process server, `monitoring`; the sandbox's MCP list is byte-identical to today's

### Requirement: Host tools read state or exchange task messages
Host tools SHALL run deterministic code in the bot. Each host tool SHALL do one of two things:
- read bot state (`agents`, `get_task`, `brain_history`);
- exchange task messages with another agent (`send_message`, `request_input`, `cancel_task`).

No other host tool SHALL execute a side effect on its own. A plugged tool's server (`shared-tools`) SHALL NOT be a host tool: what its calls do is its holder's.

#### Scenario: Task message without a button
- **WHEN** an agent configured to send calls `send_message` with a target that accepts it, from a conversation that carries no other domain's data
- **THEN** the message is sent without any button and the reply carries the task id; a session of a project that is not configured to send has no `send_message` tool

#### Scenario: Someone else's task
- **WHEN** a session calls `cancel_task` or `get_task` with the id of a task another conversation started, or calls `request_input` outside a shadow conversation
- **THEN** the call returns an error and the task is unchanged

## ADDED Requirements

### Requirement: The gate for a task message
The gate for task messages SHALL be the caller's project configuration and the receiving agent's acceptance. When a message would carry data from one domain to another that does not have it, the gate SHALL be a person's Send in a chat conversation, and the message SHALL be refused in a shadow conversation.

#### Scenario: Another domain's data from a chat
- **WHEN** a conversation that holds northwind's data calls `send_message` to an agent of another domain
- **THEN** the thread shows the target and the text with Send and Dismiss, and nothing is sent until a person clicks Send

#### Scenario: Another domain's data from a shadow conversation
- **WHEN** a shadow conversation that holds northwind's data calls `send_message` to an agent of another domain
- **THEN** the call returns an error and nothing is sent

### Requirement: Task tools act on the caller's own tasks
Task tools SHALL act only on the caller's own tasks: `request_input` on the task of its own shadow conversation, the others on tasks its conversation started.

#### Scenario: Its own task
- **WHEN** a conversation calls `cancel_task` with the id of a task it started
- **THEN** the task is canceled
