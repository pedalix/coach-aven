# node-chat Specification

## Purpose
A person in the chat of one node talks to the agent of another node's project. The project's node runs the
conversation and decides every message by its own rules; the person's node shows it.

The cast: Owen runs `laptop`, Mira runs `server`; both nodes are in the organisation Bluefin, whose project `shop`
is on `server`.

## Requirements

### Requirement: A conversation from another node is an ordinary one

A message from a member node's chat to a project a rule opens to it SHALL run a turn of that project, on the
project's node, in a session of its own per thread. Every later message of the thread SHALL continue that session.
Status, steps on the status line, Stop, the queue, an agent's questions and recovery after a restart SHALL work as
in the node's own chats.

#### Scenario: The second message

- **WHEN** Owen, in `laptop`'s chat, asks `shop`'s agent to look at a failing import, reads its answer and writes
  "now fix it"
- **THEN** the same session on `server` goes on, in `shop`'s sandbox with `shop`'s credentials

#### Scenario: A question with options

- **WHEN** the agent asks Owen to choose one of three options
- **THEN** he sees the three buttons in `laptop`'s chat, and his choice answers the agent

#### Scenario: Stop

- **WHEN** Owen presses Stop while the turn runs
- **THEN** the turn ends on `server`, and the thread says so

#### Scenario: `server` restarts during the turn

- **WHEN** `server`'s bot restarts while Owen's turn runs
- **THEN** the turn is recovered as any turn of `server`, and its answer reaches Owen's thread once

#### Scenario: A node with Slack only

- **WHEN** `server` serves its people in Slack and runs no web chat
- **THEN** Owen's conversation works the same, and nothing of it is posted to Slack

### Requirement: The project's node decides every message

Each message, each button and each read of a conversation SHALL be an ask to `open` the project, decided by the
rules of the project's node when it arrives. With no such rule the node SHALL refuse it, start no turn and say
nothing of whether the project exists.

#### Scenario: One rule for the organisation

- **WHEN** Mira runs `aven allow nodes:bluefin open context:bluefin` on `server`, where `shop` names Bluefin and
  `clientsite` names Harbor
- **THEN** Owen may talk to `shop` from `laptop`, and not to `clientsite`

#### Scenario: The rule is taken back

- **WHEN** Mira revokes that rule while Owen's turn runs
- **THEN** `laptop` gets nothing more of it, and Owen's thread says that `server` no longer opens `shop`

#### Scenario: No rule

- **WHEN** `server` holds Bluefin and has no `open` rule that names it
- **THEN** every message of `laptop` is refused, and `server` behaves as a release without this change

### Requirement: A conversation belongs to the node that opened it

A node SHALL be given only the conversations its own people opened, known by the node's name and key together.

#### Scenario: Another member node

- **WHEN** `vm`, for which `shop` is open too, asks `server` to read or continue a thread Owen opened from `laptop`
- **THEN** `server` refuses, as for a thread that does not exist

#### Scenario: A name taken over

- **WHEN** `laptop` left Bluefin for good, `server` forgot it, and another machine is admitted under the name `laptop`
- **THEN** it reads none of the first one's conversations

### Requirement: The conversation is read from where the copy ends

The person's node SHALL keep a copy of the conversation and ask for what comes after it: every entry once, in
order, also after either node restarted or was away. A change of a status line alone MAY arrive up to ten seconds
late; anything else SHALL arrive as soon as it is written.

#### Scenario: `laptop` was closed

- **WHEN** Owen closes `laptop` during a turn and opens it an hour after the answer
- **THEN** the thread shows the answer, and every entry once

#### Scenario: Nothing is going on

- **WHEN** nobody has the room open and no message in it waits for anything
- **THEN** `laptop` asks `server` nothing

### Requirement: One node cannot hold up another

A node SHALL take at most 60 messages and clicks a minute from another node, all its people together, and SHALL keep one
waiting read per conversation, a minute at most. The asking node SHALL keep at most 50 million characters of one
conversation, and SHALL go on running whatever the other node sends: a line it cannot read shows nothing, and what it
cannot keep is said in the room.

#### Scenario: Too many messages

- **WHEN** `laptop` sends a 61st message to `server` within a minute
- **THEN** `server` refuses it with the sentence "too many messages from this node: wait a minute", and `vm` is
  served as before

#### Scenario: A conversation without end

- **WHEN** the conversation with `shop` grows past what `laptop` keeps
- **THEN** its room says so, what was read stays, and nothing more is read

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

### Requirement: A person of another node has no rights of the node's own

On the project's node a person of another node SHALL own the threads they open, MAY write in the threads of their
node as anybody in a room may, and SHALL never count as an operator or as a person of its chats. A call that waits
for an approval SHALL be refused in such a conversation, with a sentence that says why.

#### Scenario: Two people in one thread

- **WHEN** Sam, who uses `laptop`'s chat too, writes in the thread Owen opened
- **THEN** the session goes on for him, its tool calls are decided as those of any thread two people share, and the
  record names each as the one who spoke

#### Scenario: A risky call

- **WHEN** the agent in Owen's conversation calls a tool of `server` marked risky
- **THEN** the call is refused, and the agent is told that nobody can approve it in this conversation

#### Scenario: The same name

- **WHEN** an operator of `server` and a person of `laptop` have the same user id
- **THEN** the person of `laptop` is no operator on `server`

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
