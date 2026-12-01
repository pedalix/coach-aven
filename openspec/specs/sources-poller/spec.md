# sources-poller Specification

## Purpose
Decides when a project's sources pass is due again after failures, and what the operator hears about a source that keeps failing — for the bot's poller and the sources daemon alike.

## Requirements

### Requirement: Backoff only for a pass that fails as a whole
The wait before a project's next sources pass SHALL double (capped at two hours) only after a pass that threw or in which every kind it tried failed; a pass in which any kind worked SHALL reset it. A kind that fails while others work SHALL be tried again in the next pass at the project's interval.

#### Scenario: One tracker broken, mail and chat fine
- **WHEN** a project's tracker source fails every pass with an HTTP 400 while its mail and chat sources succeed
- **THEN** the next pass is due after `intervalMinutes`, and it pulls the tracker again together with the others

#### Scenario: No network
- **WHEN** every kind a pass tried fails
- **THEN** the next pass waits twice as long as the last wait, up to two hours

#### Scenario: A re-auth kind is not a failing kind
- **WHEN** a kind reports re-auth
- **THEN** it is parked and probed every two hours as before, and it neither counts toward the backoff nor as a failing kind

### Requirement: The operator hears about a failing source once, and once on recovery
A kind that has failed (not re-auth) in every pass for an hour SHALL raise one operator alert naming the project, the kind, how long, how many passes and the first error line; no further alert SHALL follow while it keeps failing, across restarts too. When that kind reports ok again, one alert SHALL say it recovered.

#### Scenario: A tracker broken for an hour
- **WHEN** a project's tracker source has failed in every pass since 10:00 and a pass ends at 11:00
- **THEN** the alert channel gets "sources *<slug>*: youtrack has been failing for 1 h (5 passes in a row): <error> — the other kinds keep their interval." and the passes after it add nothing

#### Scenario: The tracker comes back
- **WHEN** the alerted kind reports ok
- **THEN** the alert channel gets "sources *<slug>*: youtrack recovered after <how long>." once

#### Scenario: A short hiccup
- **WHEN** a kind fails for less than an hour and then reports ok
- **THEN** no alert is raised, neither for the failure nor for the recovery

#### Scenario: The status line
- **WHEN** someone reads the sources status while a kind is failing
- **THEN** the line ends with "| failing: <kind> (<how long>)"
