## ADDED Requirements

### Requirement: Agent messaging between member nodes is an open ask

Every message of a task between two member nodes of an organisation SHALL be an ask to `open` a session
in the target project, for the owner of the asking conversation, checked by the receiving node's
rules for each message. `agents` SHALL list a member node with the projects it answered that it opens.
Between installations outside an organisation, messaging SHALL work as it does today.

#### Scenario: One project's agent asks another's

- **WHEN** `server` lets the organisation's nodes open sessions in `shop`, and Owen's session on
  `laptop` asks `server/shop`
- **THEN** `shop` answers in a session of its own, and the same ask to `laptop/caldora` from `server`
  is refused until `laptop` lets `shop`'s sessions open one there

#### Scenario: Opening is not writing

- **WHEN** Owen, on `vm`, may open sessions in `shop` but has no rule on Sam's session there
- **THEN** his `open` is answered and his `write` into Sam's session is refused

#### Scenario: Paired installations

- **WHEN** two installations pinned in each other's `hub.peers.json` hold no organisation in common
- **THEN** their agents' messages are accepted or rejected by the accept lists, as today
