## RENAMED Requirements

- FROM: `### Requirement: Host tools read state or exchange task messages`
- TO: `### Requirement: Host tools run no side effect on their own`

## MODIFIED Requirements

### Requirement: Served over the session's control channel
The bot SHALL register its tool servers with the agent's Claude Code process at session start (`initialize`, `sdkMcpServers`). It SHALL answer every `mcp_message` control request for them, handshake and tool calls alike, on the same process channel it drives turns through. The `host` server SHALL be registered when it has a tool for the session (`config-writes` adds `propose_change`), and after `host` and `sources` one server per tool the project plugs in (`shared-tools`).

#### Scenario: A host tool call needs no transport
- **WHEN** the agent calls a `host` or `sources` tool in a sandbox on any driver
- **THEN** the call reaches the bot over the process channel and the result returns the same way, with no mount, listener or bearer involved

#### Scenario: Nothing is registered without the gate
- **WHEN** a project has no `tools` field and the bot may not write its configuration
- **THEN** its sessions register no server or tool beyond today's: the servers they register today, byte for byte, whatever its `sources` block and `messaging` configuration, and the sandbox's MCP list is byte-identical to today's

#### Scenario: Messaging without dispatch
- **WHEN** the project has a `messaging` configuration
- **THEN** the session's `host` server lists the messaging tools, and the retired `propose` and `registry` tools do not exist

#### Scenario: Shadow conversation
- **WHEN** a shadow conversation's session opens for a task
- **THEN** its `host` server lists `request_input` and, if the project may send, the sending tools

#### Scenario: Retired flag
- **WHEN** an installation starts with `DISPATCH=1` in its environment
- **THEN** the bot logs one warning at boot that the flag is retired, and every session's tools and prompt are the same as without it

#### Scenario: A plugged tool
- **WHEN** the project plugs in `monitoring`, has no `sources` block and no `messaging` configuration, and the bot may not write its configuration
- **THEN** the session registers `host`, which lists `brain_history` alone as without the field, and after it one more in-process server, `monitoring`; the sandbox's MCP list is byte-identical to today's

#### Scenario: The proposal tool beside the brain's
- **WHEN** the bot may write its configuration and the project has no `messaging` configuration
- **THEN** the session's `host` server lists `brain_history` and `propose_change` and nothing else, and a shadow conversation's lists no `propose_change`

### Requirement: Host tools run no side effect on their own
Host tools SHALL run deterministic code in the bot. Each host tool SHALL do one of three things:
- read bot state (`agents`, `get_task`, `brain_history`);
- exchange task messages with another agent (`send_message`, `request_input`, `cancel_task`);
- put a change before a person, who applies it or not (`propose_change`).

No other host tool SHALL execute a side effect on its own. A plugged tool's server (`shared-tools`) SHALL NOT be a host tool: what its calls do is its holder's.

#### Scenario: Task message without a button
- **WHEN** an agent configured to send calls `send_message` with a target that accepts it, from a conversation that carries no other domain's data
- **THEN** the message is sent without any button and the reply carries the task id; a session of a project that is not configured to send has no `send_message` tool

#### Scenario: Someone else's task
- **WHEN** a session calls `cancel_task` or `get_task` with the id of a task another conversation started, or calls `request_input` outside a shadow conversation
- **THEN** the call returns an error and the task is unchanged

#### Scenario: A proposal changes nothing
- **WHEN** a session calls `propose_change`
- **THEN** a proposal waits in the session's conversation, and no file of the configuration is written until a person who may make the change applies it
