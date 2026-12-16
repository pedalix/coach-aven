## MODIFIED Requirements

### Requirement: A conversation's ask needs no sign-in

A node SHALL send a conversation's asks for a person who is not signed in to the organisation, naming them as it
knows them. The project's node SHALL count such an ask for the node alone, so only a rule that names nodes covers
it. Every other ask a person makes of another node SHALL still need their sign-in, but for a change of the
configuration in an organisation that names no identity provider (`config-writes`).

#### Scenario: An organisation without a provider

- **WHEN** Bluefin names no identity provider, and a rule of `server` opens `shop` to `nodes:bluefin`
- **THEN** Owen talks to `shop`, and `server`'s record names him as `laptop` does

#### Scenario: A rule that names a person

- **WHEN** `server` opens `shop` only to `bluefin:mira@bluefin.example`, and somebody not signed in writes from
  `laptop`, calling themselves Mira
- **THEN** `server` refuses

#### Scenario: Another command

- **WHEN** Owen, not signed in, runs `/aven allow … project:server/shop` in `laptop`'s chat
- **THEN** nothing is sent, as before this change

### Requirement: Only a conversation's own buttons act

The project's node SHALL take from another node only Stop, an answer to an agent's question, and Apply and Dismiss
of a proposed change, each only for a turn, a question or a waiting proposal of a conversation that node opened.

#### Scenario: A made-up button

- **WHEN** a member node sends the Apply of a proposal that is in no message of its conversations, or the Stop of
  a turn somebody runs in `server`'s own chat
- **THEN** `server` refuses it, and nothing happens

#### Scenario: A question of before a restart

- **WHEN** `server` restarts while a question waits, its agent asks somebody else another one, and Owen clicks the old
  question's button
- **THEN** the click answers nothing

#### Scenario: A decided proposal

- **WHEN** a proposal in Owen's conversation was applied, and Owen clicks its Apply again
- **THEN** `server` refuses the click, and nothing changes
