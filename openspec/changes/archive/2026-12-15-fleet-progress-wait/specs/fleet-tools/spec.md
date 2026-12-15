## MODIFIED Requirements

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
