# Spec Delta

## Purpose

A session's owner lets somebody else watch it, write into it or approve its risky calls, on the session's node or
from another node, by rules on the session; and a session a person runs on their own machine is a session of their
node like any other.

## ADDED Requirements

### Requirement: Letting somebody into a session is a rule on it

Letting a person watch a session, write into it or approve for it SHALL be one rule per verb on that session,
written with `allow` and taken back with `revoke` (`rules`), by whoever may change the session: its owner on its
node, one of the node's operators, or whom a rule lets change it. A session nobody owns SHALL be shared by its
node's operators only. This capability SHALL add no other command that writes such a rule.

#### Scenario: Owen lets Mira in

- **WHEN** Owen runs `/aven allow bluefin:mira@bluefin.example watch session:thread:1733832000.1234` on `laptop`,
  and the same line with `write`
- **THEN** the session holds two rules by Owen, and `rules session:thread:1733832000.1234` lists both with their
  writer and time

#### Scenario: Somebody with no word over the session

- **WHEN** Owen, from `laptop`, asks `server` to let himself write into Sam's session there
- **THEN** it is refused and no rule is written (`strangerCannotShareTest`)

#### Scenario: A routine's session

- **WHEN** Sam asks to let himself watch the session of the routine `r1` on `server`, and then Mira, an operator of
  `server`, asks the same for herself
- **THEN** Sam is refused, and Mira's rule is written

#### Scenario: The node leaves the organisation

- **WHEN** `laptop` leaves Bluefin while rules let `bluefin:mira@bluefin.example` and `slack:U0SAM` watch Owen's
  session
- **THEN** Mira's rule counts no more and is taken back on the journal (`rules`), and Sam's stays

### Requirement: Watching shows the session's conversation

`watch` SHALL show the session's conversation as it happens: each message that started a turn, with its speaker
and as the agent received it, and each message the bot posts there, in its latest version, an agent's question or
an approval with its options. It SHALL NOT show private replies, files beyond their names, a turn's steps beyond
its status line, the sandbox or the agent's transcript.

#### Scenario: A pasted password

- **WHEN** Owen's message carries a password that his project's scrubber removes before the agent sees it
- **THEN** Mira's watching thread shows the message with the password replaced, as the agent received it

#### Scenario: A file

- **WHEN** Owen attaches `report.pdf` to a message in his session
- **THEN** a watcher sees the file's name and not its content

#### Scenario: A status line that ticks

- **WHEN** the status line of a running turn changes thirty times before a watcher asks again
- **THEN** the watcher gets the line once, in its latest version

### Requirement: Writing from elsewhere needs the owner or a written rule

A `write` or `approve` from a watching thread or another node SHALL be decided as `rules` decide an ask made
outside the session's own conversation: for the session's owner or by a written rule, never by a rule derived
from the configuration. Every call of a turn it starts SHALL be checked again the same way, from where it came
and, from another node, with the proof that came with it.

#### Scenario: An open workspace

- **WHEN** the home workspace is open, so Sam may write into the threads of `shop`, and Owen lets him watch his
  direct-message session of `shop`, and Sam replies in his watching thread
- **THEN** the `write` is refused, until Owen writes a rule that lets Sam write there

#### Scenario: Watching only

- **WHEN** Owen lets Mira watch his session and she replies in her watching thread
- **THEN** the `write` is refused and the session starts no turn (`watchIsNotWriteTest`)

#### Scenario: Opening is not writing

- **WHEN** Owen, on `vm`, may open sessions in `shop` on `server`, and asks to watch or write into Sam's session there
- **THEN** both are refused (`openIsNotWriteTest`)

#### Scenario: Taken back during the turn

- **WHEN** Owen revokes Mira's `write` while a turn she wrote from `server` is running, and the turn calls `sources`
- **THEN** the call is refused (`unshareTest`)

#### Scenario: Her proof ends

- **WHEN** the proof that came with Mira's `write` from `server` ends while the turn it started still runs
- **THEN** the turn's next call is refused

### Requirement: Everybody in the session sees who else is in it

The session's conversation SHALL get one line for each act that writes or takes back rules on the session, naming
them, who acted and, from another node, that node; and one line when somebody starts watching it. A rule on what
holds the session SHALL show in `rules` and not in the conversation. A session with no conversation, as a person's
own client's, SHALL get no line; `rules` shows its rules.

#### Scenario: A node's operator lets herself in

- **WHEN** Mira, an operator of `server`, runs `/aven allow @Mira write session:thread:1733832000.1234` on Sam's
  session
- **THEN** Sam's thread shows that Mira let `slack:U0MIRA` write there, and her next reply starts a turn
  (`operatorWritesTheRuleTest`); before the rule it started none (`operatorNeedsTheRuleTest`)

#### Scenario: An organisation's operator from another node

- **WHEN** `laptop` lets Bluefin's operators change its Bluefin context, and Mira, on `server`, lets herself write
  into Owen's session there
- **THEN** Owen's thread shows the rule, Mira and `server`, and `laptop`'s record holds her ask (`operatorEntersTest`)

#### Scenario: A watcher arrives

- **WHEN** Mira opens a watching thread on Owen's session
- **THEN** Owen's thread shows one line saying that Mira of Bluefin, on `server`, is watching

#### Scenario: A session with no conversation

- **WHEN** Owen, `laptop`'s operator, runs `/aven allow session:mcp:nora@bluefin.example:caldora call tool:notes
  for 1h`
- **THEN** no line is posted anywhere, and `/aven rules session:mcp:nora@bluefin.example:caldora` shows the rule

### Requirement: A turn written from elsewhere shows its speaker

A turn written from a watching thread or another node SHALL first appear in the session's conversation
as the bot's message with its text, naming its speaker and, from another node, that node. Its text SHALL be at most
16 KiB, with no file. The writer SHALL get `ok` once the turn is queued, and its outcome only by watching.

#### Scenario: Mira writes from another node

- **WHEN** Owen lets Mira of Bluefin watch and write into his session on `laptop`, and she replies in her watching
  thread on `server`
- **THEN** Owen's thread shows her text under her name and `server`, the turn runs, and what the session then asks
  names Owen with Mira as speaker (`sharedSessionTest`)

#### Scenario: A file in the watching thread

- **WHEN** Mira attaches a file to her reply in a watching thread
- **THEN** nothing is sent, and she is told that files cannot be written into a session from elsewhere

### Requirement: The watching thread

`watch <session>` in a chat SHALL be a `watch` ask on the session. When it is allowed, the asker's node SHALL show
the conversation in a thread only the asker sees and keep it up to date. A reply there SHALL be a `write` ask, and
an answer to a question or an approval there a `write` or an `approve` ask, each decided by the session's node.

#### Scenario: A private session on one node

- **WHEN** Owen lets `slack:U0SAM` watch his direct-message session of `shop`, and Sam runs
  `/aven watch session:dm:D0OWEN:shop`
- **THEN** a thread in Sam's direct conversation with the bot shows Owen's session, and changes with it

#### Scenario: Not allowed

- **WHEN** Sam runs `/aven watch session:dm:D0OWEN:shop` without a rule
- **THEN** he is told that he may not watch it, and no thread is opened

#### Scenario: A writer presses Approve

- **WHEN** Mira may watch and write into Sam's session but not approve for it, and presses Approve in her watching
  thread on a risky call
- **THEN** she is told that she may not approve, and the call keeps waiting (`approvalNeedsARightTest`)

### Requirement: A watching thread ends and says why

A watching thread SHALL stop when its person runs `watch off`, when an ask about the session is refused, when the
session's node does not answer two asks in a row, or after one hour without a change; its last line SHALL say which.
It SHALL also stop, without a last line, when the watcher's node restarts.

#### Scenario: The rule is taken back

- **WHEN** Owen revokes Sam's `watch` while Sam's watching thread is open
- **THEN** the next ask is refused, nothing more of the session reaches the thread, and its last line says that
  Sam may no longer watch

#### Scenario: The session's node leaves

- **WHEN** `laptop` leaves Bluefin while Mira watches Owen's session from `server`
- **THEN** her next ask is refused, and her watching thread stops, saying so

#### Scenario: Quiet for an hour

- **WHEN** nothing in the session changes for an hour
- **THEN** the watching thread stops, saying so, and `/aven watch` opens a new one

### Requirement: Watching another node is one ask at a time

Between nodes the watcher's node SHALL send one `watch` ask at a time, naming the position it has seen. The
session's node SHALL check every such ask with its rules, and answer with what changed after that position, at most
256 KiB, as soon as there is any, or with nothing ten seconds before the ask's deadline.

#### Scenario: Mira watches from her node

- **WHEN** Owen lets `bluefin:mira@bluefin.example` watch his session on `laptop`, and Mira, signed in on `server`,
  runs `/aven watch session:laptop/thread:1733832000.1234`
- **THEN** her watching thread shows Owen's session; Sam, signed in on `server` too, is refused the same ask
  (`watchFromAfarTest`, `shareIsPersonalTest`)

#### Scenario: A node that names her without her sign-in

- **WHEN** `stray`, where only Sam is signed in, asks `laptop` to write into Owen's session in Mira's name
- **THEN** `laptop` refuses it (`shareNeedsHerSignInTest`)

#### Scenario: A person the node knows from its own chat

- **WHEN** a rule lets `slack:U0MIRA` write into Sam's session on `server`, and another node asks in Mira's name
- **THEN** `server` refuses it (`localIsLocalTest`)

#### Scenario: The owner on another machine

- **WHEN** Owen, signed in on `vm`, asks to watch his own session on `laptop`
- **THEN** it is refused until a rule on that session names `bluefin:owen@bluefin.example`

#### Scenario: Approving from afar

- **WHEN** Owen lets Mira of Bluefin watch and approve his session on `laptop`, and she presses Approve in her
  watching thread on `server`
- **THEN** `laptop` takes the answer, and its record names Mira of Bluefin as approver

#### Scenario: What the hub learns

- **WHEN** Mira watches Owen's session for an hour
- **THEN** the hub sees `server`, `laptop`, the envelopes' ids, sizes and times, and nothing of the conversation

### Requirement: The session's node keeps a short conversation in memory

The session's node SHALL keep, for each live session, its newest messages in their latest version, up to 64 KiB, in
memory only. A watcher behind what is kept SHALL get what is kept and the number of messages it missed. After the
node restarts, a watcher SHALL be told so and SHALL go on from what is kept since.

#### Scenario: A slow watcher

- **WHEN** a watcher asks after a position whose messages were dropped to stay within 64 KiB
- **THEN** it gets the messages kept and how many it missed

#### Scenario: A restart

- **WHEN** `laptop` restarts while Mira watches Owen's session
- **THEN** her next answer says that the session's node restarted, and her thread goes on with what follows

### Requirement: A session on a person's own machine is a session of their node

A coding-agent session a person runs on their own machine SHALL be a session of the node they run there, opened in
its web chat (the one `aven start` runs when it names no driver) and shared by rules like any other. A coding agent
the node did not start SHALL be no session of the node. Its connection to a project's path of the people's endpoint
is one (`agent-mcp-endpoint`) with no conversation: nobody SHALL watch, write into or approve for it.

#### Scenario: Owen shares from his laptop

- **WHEN** Owen runs `aven start` on `laptop`, asks `caldora` in the web chat why the nightly import fails, and lets
  Mira of Bluefin watch that conversation's session
- **THEN** Mira watches it from `server` as she would watch a Slack thread there

#### Scenario: A coding agent the node did not start

- **WHEN** Owen runs `claude` himself in a terminal on `laptop`, with no `.mcp.json` that names the node
- **THEN** no session of the node exists for it, and no rule or watch can name it

#### Scenario: His coding agent at a project's path

- **WHEN** Owen's `claude` connects to `/mcp/caldora` on `laptop`, and Owen types
  `/watch session:mcp:owen@bluefin.example:caldora` in `laptop`'s web chat
- **THEN** the connection is that session, a `call` rule can name it, and the watch is refused: the session has no
  conversation

### Requirement: Nothing changes until somebody shares or watches

An installation where nobody writes a rule on a session or watches one SHALL post and send exactly what it does
today, and this capability SHALL keep nothing on disk. Without `RULES=1` there SHALL be no `watch` command, no
notice and no kept conversation; a node SHALL send an ask about a session only to a member node of an organisation
it holds.

#### Scenario: Nobody shares

- **WHEN** `RULES=1` is set and a turn runs in a thread that nobody watches and no rule names
- **THEN** its Slack calls match the recorded snapshots, and nothing is written but the lines of `rules`' record

#### Scenario: Flag off

- **WHEN** `RULES` is unset and somebody types `/aven watch session:thread:1733832000.1234`
- **THEN** it is a question to the agent, as today
