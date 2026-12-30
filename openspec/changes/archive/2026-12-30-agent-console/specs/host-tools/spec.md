## MODIFIED Requirements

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

## ADDED Requirements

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
