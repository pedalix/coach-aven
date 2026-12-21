## MODIFIED Requirements

### Requirement: The receiving agent decides who may ask it
A task message SHALL reach an agent only when that agent's configuration accepts the sender, or, for a message between two member nodes in the organisation of the sending project, when the receiving node's rules let the sender open a session there (`node`); any other message is decided by the accept list. The receiving installation SHALL check this for every message of a task, new or reply, SHALL answer anything else with `rejected: not accepted` and SHALL start no turn.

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
