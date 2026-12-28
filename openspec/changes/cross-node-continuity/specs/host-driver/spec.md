## MODIFIED Requirements

### Requirement: Only the node's named operators drive a host project
A turn SHALL run on a host project only when its speaker is an operator the speaker's surface names as such, or one `/aven operators` lists, in the home workspace. A verified remote request by that same named operator SHALL additionally require a current personal run-host grant for the requesting node and project. Every other turn SHALL be refused before a session opens, with one line in its conversation.

#### Scenario: A person who is not an operator
- **WHEN** a person who is not a named operator mentions the bot in a host project's room
- **THEN** the conversation gets the refusal, and no session starts on the machine

#### Scenario: A Slack node that names no operator
- **WHEN** a Slack node runs without named operators, so that everyone in its home workspace counts as one
- **THEN** every turn on its host project is refused until an operator is named

#### Scenario: A client workspace
- **WHEN** a person of a client workspace writes into a conversation of a host project the workspace was given
- **THEN** the turn is refused, whatever the person's id

### Requirement: Turns nobody of the node spoke are refused on a host project
A host project SHALL refuse a turn that another agent's task, a poller, a ticket, autofix, the nightly memory tidy or a person of another node without the verified operator grant starts, before a session opens.

#### Scenario: Another agent's task
- **WHEN** another agent sends a task to a host project
- **THEN** the turn is refused, and no session starts on the machine

#### Scenario: The nightly tidy
- **WHEN** the nightly pass reaches a host project
- **THEN** it runs no housekeeping and no memory tidy for it

#### Scenario: An ordinary node rule
- **WHEN** a member node with open access to the organisation requests a host turn without a personal grant
- **THEN** the holder refuses before launching any process
