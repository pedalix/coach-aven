# Spec Delta

## MODIFIED Requirements

### Requirement: The host keeps an index and a lint report
The system SHALL derive, from the mirrored records alone and without a model, an index of every record (name,
kind, status, ticket, provenance, last change, the date the tracker resolved its ticket), the size of the index
file, and a lint report.

#### Scenario: What the lint reports
- **WHEN** the index is rebuilt
- **THEN** the lint lists records without a kind, investigations without a status, investigations `open` for more
  than 30 days, several records for one ticket, index lines without a file and files without an index line, and
  records in which a personal-data pattern (an e-mail address, a phone number) is found

#### Scenario: An index longer than a session loads
- **WHEN** `MEMORY.md` is over 25,000 bytes or over 200 lines
- **THEN** the lint lists one finding on the index file, with its size and the limit

#### Scenario: An open record whose ticket is resolved
- **WHEN** an investigation is `open` and the tracker has resolved its ticket
- **THEN** the lint lists it as resolved in the tracker, with the date
- **AND** it is not also listed as open for too long

### Requirement: The agent can ask for a ticket's history
The system SHALL serve the agent a host tool that, for a ticket or a record name, returns the record's
provenance, the date the tracker resolved its ticket when it has, and the logged answers oldest first, each with
its date, its thread link, its text and the number of later turns in that conversation.

#### Scenario: A ticket answered before
- **WHEN** the agent asks for the history of a ticket with two logged answers
- **THEN** both are returned, and the second shows that the first conversation had no later turn

#### Scenario: Another project's ticket
- **WHEN** the agent asks for a ticket whose answers were logged for a different project
- **THEN** nothing is returned

#### Scenario: A resolved ticket
- **WHEN** the agent asks for a record whose ticket the tracker has resolved
- **THEN** the answer states that date beside whether a person ever revised the record

### Requirement: The host logs which records a turn used
The system SHALL append one entry to the project's use log for every turn that read or changed a memory record:
the time, the conversation, what started the turn (a person, a routine, a poller) and the record names, without
any message or answer text.

#### Scenario: A turn read a method record
- **WHEN** a turn started by a person reads a `method` record and changes none
- **THEN** the use log gains an entry naming that record as read

#### Scenario: A turn touched no record
- **WHEN** a turn neither reads nor changes a record
- **THEN** nothing is logged

#### Scenario: Another conversation changed a record
- **WHEN** a turn ends and the mirror finds a changed record that no tool input of that turn named
- **THEN** the record is mirrored and the turn's entry does not name it as changed

#### Scenario: The first mirror of a project
- **WHEN** a project's first mirror copies every existing record
- **THEN** only the records that turn named are logged as used

#### Scenario: A record read by its bare name
- **WHEN** a tool input of the turn names the memory directory and, apart from it, a record's file name alone
- **THEN** the use log names that record as read

#### Scenario: A search names no record
- **WHEN** a turn searches the memory directory without naming a file
- **THEN** no record is logged as read for that search

#### Scenario: The index is rewritten
- **WHEN** a turn writes `MEMORY.md` with a link to every record
- **THEN** the linked records are not logged as read

### Requirement: The host tidies memory at night from the lint
The system SHALL start, once a night per project and only when that project's lint holds a finding still due,
one tidy turn that is given at most 15 findings, oldest first, and asked to resolve them in memory only.

#### Scenario: Nothing to tidy
- **WHEN** the night's check finds a project's lint empty
- **THEN** no turn starts and a stopped sandbox stays stopped

#### Scenario: Two records for one ticket
- **WHEN** the lint lists two records for one ticket
- **THEN** the tidy is asked to merge them or to state in each what the other covers

#### Scenario: Personal data
- **WHEN** the lint lists a record with a personal-data pattern
- **THEN** the tidy is asked to remove the personal data and keep the finding

#### Scenario: Memory only
- **WHEN** a tidy runs
- **THEN** its prompt forbids changing code, branches, pull requests and the repositories' instruction files
- **AND** it does not read session transcripts

#### Scenario: Nobody is told
- **WHEN** a tidy ends
- **THEN** nothing is posted to a chat; the journal holds what changed and the usage record holds its cost

#### Scenario: A resolved ticket
- **WHEN** the lint lists an `open` record whose ticket the tracker has resolved
- **THEN** the tidy is asked to set the status the record's own text supports, or `closed` with one line that
  carries the tracker's date
- **AND** never to write an outcome the record does not hold

#### Scenario: An index over the limit
- **WHEN** the lint lists the index file as longer than a session loads
- **THEN** the tidy is asked to shorten it to one short line per record, keeping a line for every record

### Requirement: A finding that survives three tidies stops starting them
The system SHALL count, per finding, the tidy turns it was given to, and SHALL NOT start a tidy for findings
given three times and still present — once, for an investigation that is only `open` for too long; they stay in
the lint report.

#### Scenario: A false positive
- **WHEN** a personal-data finding is still listed after three tidies were given it
- **THEN** it no longer starts a tidy, and the lint still lists it

#### Scenario: The record changes
- **WHEN** a record with such a finding is changed by a later turn
- **THEN** the finding is due again

#### Scenario: An investigation that stays open
- **WHEN** a tidy was given an investigation `open` for more than 30 days and left it open
- **THEN** that finding starts no further tidy until the record changes

## ADDED Requirements

### Requirement: The host asks the trackers about the tickets records name
The system SHALL ask, once a night before the lint is read and without a sandbox, the project's own trackers
whether the tickets its investigation records name are resolved, and SHALL keep the date of a resolved ticket
for the index.

#### Scenario: A ticket resolved since last night
- **WHEN** a tracker reports a record's ticket resolved
- **THEN** the index carries that date on every record of the ticket
- **AND** the ticket is not asked about again

#### Scenario: A bounded number a night
- **WHEN** a project's records name more tickets than one night's share of 40
- **THEN** those of `open` records are asked about first and the rest on later nights

#### Scenario: A ticket of another project
- **WHEN** a record names a ticket that no tracker of the project owns for it
- **THEN** nothing is kept as resolved for it

#### Scenario: A tracker that cannot be reached
- **WHEN** a tracker gives no answer about a ticket
- **THEN** the tidy still runs from what was known, and the ticket is asked about again the next night

#### Scenario: A project without a tracker
- **WHEN** a project takes tickets of no tracker
- **THEN** no tracker is asked
