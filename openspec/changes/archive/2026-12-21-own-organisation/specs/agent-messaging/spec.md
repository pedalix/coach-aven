## MODIFIED Requirements

### Requirement: The receiving agent decides who may ask it
A task message SHALL reach an agent only when that agent's configuration accepts the sender, or, for a message to a member node that is not pinned, in the organisation of the sending project, when the receiving node's rules let the sender open a session there (`node`); any other message is decided by the accept list. The receiving installation SHALL check this for every message of a task, new or reply, SHALL answer anything else with `rejected: not accepted` and SHALL start no turn.

#### Scenario: Accepted in the same installation
- **WHEN** a person's own agent `bluefin/nora`, configured to send, asks `bluefin-ops`, which accepts `nora`
- **THEN** the task runs in a shadow conversation of bluefin-ops on `bluefin`, and the hub plays no part in it

#### Scenario: Acceptance withdrawn
- **WHEN** the operator removes `home/owen-ops` from caldora's accepted senders and runs `/aven reload` while a task from owen-ops is open
- **THEN** that task ends `canceled: not accepted`, a shadow turn running for it is canceled, and owen-ops is told

#### Scenario: Accepting is trust
- **WHEN** an agent accepts a sender
- **THEN** the sender, and whoever may drive it, get what the accepting agent answers

#### Scenario: Accepted as the organisation's nodes
- **WHEN** caldora's installation holds `nodes:bluefin open project:caldora` and an agent on another member node of Bluefin asks caldora in Bluefin's name
- **THEN** the task is taken, though caldora's accept list does not name that agent

### Requirement: A target names an agent
A target SHALL be `<installation>/<agent>`, or `<agent>` for an agent of the caller's own installation. Another installation SHALL be a known peer: pinned, or a member node in the organisation of the sending project.

#### Scenario: Unknown installation
- **WHEN** the target names an installation that is not a known peer
- **THEN** the tool returns an error naming the valid forms and the known peers, and nothing is sent

#### Scenario: Agent that does not accept the caller
- **WHEN** the target names an agent that does not exist or does not accept the caller
- **THEN** one of two things happens, and the answer does not say whether the agent exists:
  - in the caller's own installation, the tool returns an error listing the local agents that accept the caller;
  - at a peer, the task ends `rejected: not accepted`
