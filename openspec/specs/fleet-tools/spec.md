# fleet-tools Specification

## Purpose
The checkout that holds an operator's overlays serves its own commands — what runs where, a ship, an installation's
status and log, the names guard — as tools a node holds for its projects, so an agent in a sandbox works on the
installations themselves without an overlay, a key or a deploy credential, and a ship to a release stage can wait for
a person.

## Requirements

### Requirement: The checkout serves its commands as two tools
`npm run fleet`, in the checkout that holds the overlays, SHALL serve two MCP servers over HTTP on one listener:
`/fleet/mcp` with the functions `where`, `plan`, `ship`, `progress`, `status`, `logs` and `check_names`, and
`/release/mcp` with `ship` alone. Any other path SHALL answer 404.

#### Scenario: A node lists both
- **WHEN** a node's bot asks each address for its functions, with the bearer
- **THEN** `/fleet/mcp` lists the seven functions and `/release/mcp` lists `ship`

#### Scenario: Another path
- **WHEN** a request names `/mcp`
- **THEN** the answer is 404 and nothing runs

#### Scenario: A checkout without overlays
- **WHEN** `npm run fleet` is started in a checkout that has no `infra/<slug>/deploy.env`
- **THEN** it does not start and says that it serves the checkout `ship` and `where` run in

### Requirement: Every request carries the bearer
The server SHALL answer a request that does not carry the value of `FLEET_TOKEN` as its bearer with 401 and run
nothing for it, and SHALL NOT start while `FLEET_TOKEN` is unset or empty.

#### Scenario: No bearer
- **WHEN** a request to `/fleet/mcp` has no `Authorization` header
- **THEN** the answer is 401

#### Scenario: Another value asks for a release
- **WHEN** a request to `/release/mcp` calls `ship` with a bearer that is not the server's
- **THEN** the answer is 401 and no ship is started

#### Scenario: No token
- **WHEN** `npm run fleet` is started without `FLEET_TOKEN`
- **THEN** it does not start, and says that these tools ship installations and need a bearer

### Requirement: A reading function runs the checkout's own command
`where`, `plan` and `status` SHALL each run the checkout's command — `where`, `ship --plan`, `deploy.sh <slug>
status` — in the checkout and answer with what it printed, followed by its exit status when that is not 0.

#### Scenario: What runs where
- **WHEN** an agent calls `where`
- **THEN** the answer is what `npm run where` prints there: each installation's version, commit and distance to
  `main`

#### Scenario: Where a change runs
- **WHEN** an agent calls `where` with `ref` `#142`
- **THEN** the answer says for each installation whether it runs pull request 142

#### Scenario: A plan for a release stage
- **WHEN** an agent calls `plan` for an installation that is a release stage
- **THEN** the answer is what `ship --plan` prints for it, and nothing is tagged or deployed

#### Scenario: A command that explains its own failure
- **WHEN** `where` is asked about a pull request that is not merged, and the command exits 1 with that sentence
- **THEN** the answer is that sentence with `(exit status 1)`, and it is not the tool's error

### Requirement: Arguments are checked before anything runs
The server SHALL refuse a call, as the tool's error and without running any command, when it names an installation
the checkout has no overlay for, or a version, a commit, a reference, a duration or a line count that is not of its
shape. The refusal of an installation SHALL name the installations the checkout has.

#### Scenario: An installation that is not there
- **WHEN** `status` is called for `elsewhere` in a checkout that holds `home`, `pilot` and `prod`
- **THEN** the error says there is no installation `elsewhere` and names `home`, `pilot` and `prod`

#### Scenario: Shell text as a reference
- **WHEN** `where` is called with `ref` `main; rm -rf /`
- **THEN** the error says a reference is a pull request number or a commit hash, and no command runs

#### Scenario: A version that is none
- **WHEN** `plan` is called with `version` `latest`
- **THEN** the error says what a version looks like, and no command runs

### Requirement: The fleet's ship moves canary installations only
`ship` of `/fleet/mcp` SHALL start a ship only when the overlay of every named installation has `CANARY=1`.
Otherwise it SHALL start nothing and answer with an error that names the installations that are a release stage and
the release server.

#### Scenario: Canaries
- **WHEN** an agent calls `ship` of `/fleet/mcp` for `home` and `pilot`, both canaries
- **THEN** a ship of `home pilot` is started

#### Scenario: A release stage among them
- **WHEN** an agent calls it for `home` and `prod`, and `prod` has no `CANARY=1`
- **THEN** nothing is started, `home` included, and the error names `prod` and `/release/mcp`

#### Scenario: An overlay that changed
- **WHEN** an operator takes `CANARY=1` out of an overlay while the server runs
- **THEN** the next call for that installation is refused: the mark is read at each call

### Requirement: The fleet's ship takes no release version
`ship` of `/fleet/mcp` SHALL refuse a `version` that is not `sha-<commit>`, start nothing, and name the release
server in its error: a ship that names a release tags and publishes it when there is no such tag, whatever the
installation.

#### Scenario: A new release named for a canary
- **WHEN** an agent calls `ship` of `/fleet/mcp` for the canary `home` with `version` `v9.9.9`, which no tag has
- **THEN** nothing is started, no tag is created, and the error says a release version goes through `/release/mcp`

#### Scenario: A commit's image
- **WHEN** it is called for `home` with `version` `sha-` and a commit's forty characters
- **THEN** the ship is started with that version

#### Scenario: The same as a plan
- **WHEN** `plan` is called for `home` with `version` `v9.9.9`
- **THEN** the answer is what `ship --plan` prints, a new tag included, and nothing is tagged

### Requirement: The release server ships any installation
`ship` of `/release/mcp` SHALL start a ship of the named installations whatever their stage, with the installations,
`version` and `commit` that `npm run ship` takes.

#### Scenario: A release stage
- **WHEN** `ship` of `/release/mcp` is called for `prod`
- **THEN** a ship of `prod` is started, and that ship creates the tag and waits for its workflow as it does by hand

#### Scenario: A person approves a release, and only a release
- **WHEN** a node holds `/release/mcp` as a tool marked `risky` and `/fleet/mcp` as one that is not, and an agent
  ships the canaries and then the release stage
- **THEN** the canary ship starts without a question, and the release ship starts only after a person approved that
  call in the conversation

### Requirement: A ship is started, not waited for
A `ship` function SHALL answer as soon as the ship is started. The ship SHALL run on by itself, and its lines and its
exit status SHALL be kept in the checkout, so that they outlive the call and the server.

#### Scenario: The answer comes at once
- **WHEN** a ship is started that will take ten minutes
- **THEN** the call answers within the same second, saying when it started, with which arguments, and that
  `progress` has its lines

#### Scenario: The server is restarted meanwhile
- **WHEN** the server is stopped and started again while the ship runs
- **THEN** the ship goes on, and `progress` of the new server reports it

#### Scenario: The node's own installation
- **WHEN** an agent ships the installation its conversation runs in, and that bot restarts under the turn
- **THEN** the ship goes on, and `progress` in a later turn says how it ended

### Requirement: Progress of the last ship
`progress` SHALL answer for the ship these tools started last: that it is running, has not ended yet and for how long,
that it ended with its exit status, or that it ended without one, each time with the ship's lines; and that there is
none when none was started. With `wait` in seconds, 90 at most, it SHALL give that answer as soon as the ship is not
running, or when the time is up.

#### Scenario: Running
- **WHEN** the ship is under way
- **THEN** the answer says since when it runs, for how long so far, with which arguments, and carries the lines so far

#### Scenario: A running ship says its end is still to come
- **WHEN** the ship is under way, its last line `bot-1 Recreated` for more than a minute
- **THEN** the answer says that the ship has not ended, that only `ended` with an exit status is its end so the agent
  asks again, and that the `status` and `logs` of the installation it is on prove nothing meanwhile
- **AND** the description of `progress` says the same in one sentence

#### Scenario: A failed ship
- **WHEN** the ship stopped at an installation and exited 1
- **THEN** the answer says it ended with exit status 1 and carries `ship`'s own lines: where it stopped, the version
  that installation still runs, the rollback command

#### Scenario: The ship's process is gone
- **WHEN** the ship's process is gone and it wrote no exit status
- **THEN** the answer says it ended without an exit status, and gives no status of its own making

#### Scenario: The machine restarted
- **WHEN** the machine restarted while the ship ran, and another process now has the ship's process number
- **THEN** the answer still says it ended without an exit status, and the next ship can be started

#### Scenario: The ship ends during the wait
- **WHEN** `progress` is called with `wait` 60 and the ship ends five seconds later
- **THEN** the call answers at its next look, a few seconds later, that the ship ended with its exit status

#### Scenario: The time runs out
- **WHEN** `progress` is called with `wait` 60 and the ship still runs a minute later
- **THEN** the call answers after 60 seconds that the ship has NOT ended, for how long it has run, and its lines

#### Scenario: Nothing to wait for
- **WHEN** `progress` is called without `wait`, with 0, with no ship started, or after the last one has ended
- **THEN** it answers at once

#### Scenario: Longer than the ceiling
- **WHEN** `progress` is called with `wait` 600
- **THEN** it waits 90 seconds at most, which stays under the 115 s after which the calling node ends a tool's call,
  and its description names that ceiling

#### Scenario: A wait that is not seconds
- **WHEN** `wait` is text, negative or not a finite number
- **THEN** the call is refused, saying what `wait` is, and nothing waits

#### Scenario: Another call meanwhile
- **WHEN** one `progress` waits and another function is called
- **THEN** the other call is answered at once

#### Scenario: The tools teach how to wait
- **WHEN** an agent lists `fleet` and `release`
- **THEN** the descriptions of each `ship` and of `progress` say: after `ship`, call `progress` with `wait` until it
  says `ended`; do not wait by a version worked out by hand; do not end the turn while the ship runs

### Requirement: One started ship at a time
While a ship these tools started is running, a `ship` function of either server SHALL start nothing and answer with
an error that says since when that ship runs and with which arguments.

#### Scenario: A second start
- **WHEN** a release ship is called while a canary ship these tools started is running
- **THEN** nothing is started, and the running ship's lines are not written over

#### Scenario: A ship by hand holds the lock
- **WHEN** an operator runs `npm run ship` by hand, and a `ship` function is called meanwhile
- **THEN** the started ship ends with the lock's own message, and `progress` shows it

### Requirement: The bot's log, narrowed
`logs` SHALL answer with the last lines of one installation's bot log — 200 unless `lines` says how many, 2000 at
most — narrowed by `since` to a duration back, and by `grep` to the lines that match an extended regular expression,
case ignored.

#### Scenario: The end of the log
- **WHEN** an agent calls `logs` for `home`
- **THEN** the answer is the last 200 lines of that bot's log, under a first line that names the installation and the
  count

#### Scenario: A time and a pattern
- **WHEN** it is called with `since` `2h`, `grep` `error|refused` and `lines` 50
- **THEN** the answer holds the last 50 lines of the last two hours that match, and says among how many lines it
  looked

#### Scenario: A pattern that is none
- **WHEN** `grep` is `a(b`
- **THEN** the error says the pattern cannot be read, with the matcher's own words

#### Scenario: A pattern that takes too long
- **WHEN** matching a pattern takes more than ten seconds
- **THEN** the matching is ended and the call answers with an error that asks for a simpler pattern, and the
  server's other calls were never held

### Requirement: deploy.sh logs takes a time and a count
`deploy.sh <slug> logs` SHALL take `--since <duration>` and `--tail <lines>`, and SHALL refuse any other value before
anything reaches the box. Without an option it SHALL print the bot's last 100 lines, as before.

#### Scenario: No option
- **WHEN** an operator runs `deploy.sh home logs`
- **THEN** the command sent to the box is the one it sent before this requirement

#### Scenario: A time alone
- **WHEN** it is run with `--since 30m`
- **THEN** every line of the last thirty minutes is printed

#### Scenario: A value that is not a duration
- **WHEN** it is run with `--since '5m; id'`
- **THEN** it exits 1 naming the option, and nothing is sent to the box

### Requirement: A waited command has a time limit
A command a function waits for SHALL be ended, together with every process it started, after 100 seconds, and the
function SHALL then answer with an error that carries what the command printed until then.

#### Scenario: A box that does not answer
- **WHEN** `status` is called for an installation whose box accepts the connection and never answers
- **THEN** after 100 seconds the call answers that the status did not finish, the ssh process is gone, and the server
  answers its next call

### Requirement: Answers are text without colour or tokens
Every answer SHALL be text with terminal colour codes removed and token-shaped strings redacted. An answer longer
than 60 000 characters SHALL keep its end, under a first line that says how many lines were left out.

#### Scenario: A token in a log line
- **WHEN** a bot's log line holds a GitHub token
- **THEN** `logs` answers with that line, the token replaced by a redaction mark

#### Scenario: A commit hash
- **WHEN** `where` prints a forty-character commit hash
- **THEN** the hash is in the answer as printed

#### Scenario: A long log
- **WHEN** 2000 lines are longer than 60 000 characters
- **THEN** the answer keeps the newest lines and its first line says how many earlier ones were left out

#### Scenario: One line longer than the limit
- **WHEN** an answer's last line alone is longer than 60 000 characters
- **THEN** the answer keeps that line's end, and its first line says it holds the end of a longer text

### Requirement: A text is checked against the private names
`check_names` SHALL put the given text through the public guard with the operator's private list and answer `clean`,
or the numbers of the lines that match. It SHALL NOT answer with a matching name, a matching line or any part of the
list. Without a list, and when the guard fails, it SHALL answer with an error that says nothing was checked.

#### Scenario: A clean text
- **WHEN** an agent checks a pull request's text that holds invented names only
- **THEN** the answer is `clean`

#### Scenario: Two lines match
- **WHEN** lines 3 and 17 of a diff hold a real installation's name
- **THEN** the answer says two lines match and names 3 and 17, and nothing of the list

#### Scenario: No list on the machine
- **WHEN** the server runs without `PUBLIC_GUARD_LIST`
- **THEN** `check_names` answers with an error that says nothing was checked and that this is not `clean`

#### Scenario: A guard that failed
- **WHEN** `PUBLIC_GUARD_LIST` names a file that cannot be read, so the guard ends with a failure and no line number
- **THEN** the answer is an error that says nothing was checked, and what the guard printed is in the server's
  journal and not in the answer
