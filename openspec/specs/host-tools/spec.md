# host-tools Specification

## Purpose
Tools implemented by the bot and served to the agent over the session's own control channel: no mount, no network path, no credential in the sandbox.

## Requirements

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

### Requirement: A pending call survives a bot restart
A host tool call left unanswered when the bot stops SHALL be answered after reattach by the new bot, so the agent's turn continues. Every unanswered call of the turn SHALL be answered, not only the last one. A call that the old bot already executed SHALL return the same result again, without executing twice.

#### Scenario: Restart mid-call
- **WHEN** the bot restarts while a `sources` call is pending
- **THEN** the reattached session answers it and the agent's turn finishes without a hang

#### Scenario: Several calls pending
- **WHEN** the bot restarts while three `send_message` calls of one turn are pending, one of which it had already executed
- **THEN** after reattach all three are answered, the executed one with its existing task, and the turn finishes without a hang

### Requirement: Sources over the same channel
For a project with a `sources` block the bot SHALL serve the sources tool table (search, get, transcript, tasks, meetings, calendar, activity, fragments, people, stats, unanswered, stuck) over the control channel from the replica on its own disk, off the bot's main thread, with inputs, outputs and scrub markers identical to the stdio server's.

#### Scenario: Parity
- **WHEN** the same `search` call is made through the control channel and against the stdio server over the same replica
- **THEN** the results are identical

### Requirement: A host tool call belongs to its session
The bot SHALL attribute every host tool call to the project and conversation of the session the call arrived on, and SHALL ignore any project, agent or thread named in the call's input as its sender.

#### Scenario: Spoofed sender
- **WHEN** a `send_message` input names another project as the sender
- **THEN** the task is recorded for the session's project and conversation, and the receiving agent sees the session's agent as the sender

### Requirement: Host tools run no side effect on their own
Host tools SHALL run deterministic code in the bot. They may only read bot state, exchange task messages or put a change or suggestion before a person. They SHALL NOT apply changes. A plugged tool's server belongs to its holder and is outside this set.

#### Scenario: Task message without a button
- **WHEN** an agent configured to send calls `send_message` with a target that accepts it, from a conversation that carries no other domain's data
- **THEN** the message is sent without any button and the reply carries the task id; a session of a project that is not configured to send has no `send_message` tool

#### Scenario: Someone else's task
- **WHEN** a session calls `cancel_task` or `get_task` with the id of a task another conversation started, or calls `request_input` outside a shadow conversation
- **THEN** the call returns an error and the task is unchanged

#### Scenario: A proposal changes nothing
- **WHEN** a session calls `propose_change` for a configuration edit
- **THEN** a proposal waits in the session's conversation, and no file of the configuration is written until a person who may make the change applies it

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

### Requirement: The agent is told what a proposal is for
Where a session's `host` server lists `propose_change`, its answer to the session's handshake SHALL carry instructions: a project, or a tool plugged into a project or taken out of it, on this node or on another, is asked for with that tool. A `host` server without the tool SHALL answer the handshake as today.

#### Scenario: Asked in a person's own words
- **WHEN** the bot may write its configuration, and Owen asks `clientsite`'s agent on `vm` to add a project on `server` with the monitoring tool, naming neither the tool nor a command
- **THEN** the agent calls `propose_change` with the project's node, and a card waits for a person

#### Scenario: Nothing is said without the tool
- **WHEN** the bot may not write its configuration, or the conversation is a shadow conversation
- **THEN** `host` answers the handshake without instructions, byte for byte as today

### Requirement: A session can identify a missing function
Where `propose_change` is available, a session MAY submit `need` with a tool of its own project and a method name. The bot SHALL reject any target project or edit alongside it. An optional short goal on a suggestion or proposal SHALL be for local operators only and SHALL NOT form part of a change ask.

#### Scenario: A method request
- **WHEN** the agent of `shop` asks for `issue_history` on its connected `tracker`
- **THEN** local operators can plan or dismiss the suggestion without an Apply action, a call or a grant

#### Scenario: A tool on another project
- **WHEN** the sender names a project or a tool absent from its own project
- **THEN** the suggestion is refused without looking up another project

### Requirement: Requests for a method stay bounded
The bot SHALL group repeated suggestions for the same method and connection within the workspace, organisation and project. It SHALL count repeats, expire entries after 90 days of inactivity, limit distinct entries to 50 per such project and 1,000 per node, and include them in workspace export and purge.

#### Scenario: A second session needs the same method
- **WHEN** the same workspace and project repeat a planned suggestion
- **THEN** its count increases and the plan remains in place
