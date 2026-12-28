## MODIFIED Requirements

### Requirement: A conversation's ask needs no sign-in

A node SHALL send conversation asks for people without organisation sign-in, naming them as it knows them. The holder SHALL count only the node unless a verified personal web ask identifies the assigned person. A failed owner claim SHALL be refused. Other cross-node human asks still require sign-in except providerless organisation configuration changes under `config-writes`.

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

#### Scenario: A web account and a chat bot on the same machine

- **WHEN** Bluefin assigns mini to Owen and shop opens only to that person
- **THEN** his confirmed web account may open shop and a Slack user on mini cannot use that assignment

### Requirement: A conversation belongs to the node that opened it

Ordinary node conversations SHALL remain isolated by originating node name and key. A separate authorised web view SHALL resolve the holder's project room or the verified person's private conversation independently of the viewing device. It SHALL never convert or expose the ordinary node's isolated journal.

#### Scenario: Another member node

- **WHEN** `vm`, for which `shop` is open too, asks `server` to read or continue an ordinary node thread Owen opened from `laptop`
- **THEN** `server` refuses, as for a thread that does not exist

#### Scenario: A name taken over

- **WHEN** `laptop` left Bluefin for good, `server` forgot it, and another machine is admitted under the name `laptop`
- **THEN** it reads none of the first one's conversations

#### Scenario: Separate existing histories

- **WHEN** Owen enables a personal web view after opening an ordinary node thread
- **THEN** the existing node thread stays separate and no message is copied into the holder's project room or private conversation

### Requirement: Only a conversation's own buttons act

Ordinary node controls SHALL accept only Stop, question answers and Apply or Dismiss for a matching turn, question or proposal in a conversation that node opened. A personal web view SHALL allow only Stop and question answers for an authorised holder conversation and a current target. The holder SHALL check the request again and apply each control at most once.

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

#### Scenario: The owner answers elsewhere

- **WHEN** an agent asks a question in Owen's private session on laptop and Owen answers from an authorised mini
- **THEN** the same question closes on both screens and a second answer has no effect
