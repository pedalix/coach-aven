## ADDED Requirements

### Requirement: Agent messaging between member nodes is an open ask

A message of a task to a member node that is not pinned, made in the organisation of the sending project, SHALL be an
ask to `open` a session in the target project, for the owner of the asking conversation, checked by the receiving node's rules for
each message. `agents` SHALL list a member node with the projects it answered that it opens. Any other task message
SHALL work as it does today.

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

#### Scenario: A local sending project

- **WHEN** `laptop` and `server` are both members of `bluefin`, pinned, and `laptop/notes` is a host project
- **THEN** a task from `notes` to `server/shop` goes as a pinned message and is decided by `shop`'s accept list

## MODIFIED Requirements

### Requirement: An ask names an organisation only when it crosses nodes

An ask about a thing on the asking node SHALL be decided there and never sent. An ask to another
node SHALL be made in one organisation: for a session, its project's, its node's own organisation for a project
without the field; for a person, one they are signed in to that both nodes hold, named with `--org` when there are
several. A session of a local project or of a host-driver project SHALL ask nothing in an organisation's name.

#### Scenario: A tool on the session's own node

- **WHEN** `server` lets the organisation's nodes call `orders`, and Sam's session on `server`
  calls `orders`
- **THEN** `server` decides at once by its own rules, which do not cover its own sessions, and
  nothing is sent

#### Scenario: Two organisations in common

- **WHEN** Owen on `laptop`, which holds `bluefin` and `harbor`, asks a node that holds both and
  names no organisation
- **THEN** nothing is sent, and Owen is asked to name one with `--org`
