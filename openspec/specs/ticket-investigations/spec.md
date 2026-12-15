# ticket-investigations Specification

## Purpose
A tag on a ticket asks the agent to look into it: how the bot notices the tag in any tracker, whose project takes the ticket, and what the people who read the answer get.

## Requirements

### Requirement: A tag starts one investigation
A ticket that is open and carries the installation's trigger tag SHALL get one thread in the channel of the project that owns it: the ticket's card, then a read-only investigation. A ticket SHALL be investigated once each time the tag is set, also across restarts; what counts is the time the tracker gives for the tag, not whether the poller saw the ticket without it.

#### Scenario: A tagged task
- **WHEN** somebody sets the trigger tag on a task of a board that the project `caldora` names
- **THEN** within a few minutes a thread with the task's card and an investigation opens in caldora's channel

#### Scenario: The tag is still there
- **WHEN** the poller finds a ticket it has already investigated, and the tag was not set again since that investigation started
- **THEN** it starts nothing

#### Scenario: The tag is set again
- **WHEN** somebody takes the tag off an investigated ticket and sets it again, even within seconds
- **THEN** a new thread with a new investigation opens, and the earlier thread stays as it is

#### Scenario: The ticket is closed and reopened
- **WHEN** an investigated ticket is closed and opened again with the tag still on it
- **THEN** it starts nothing

#### Scenario: The history cannot be read
- **WHEN** the tracker lists the tagged tickets but refuses to say when the tag was set
- **THEN** new tickets are investigated as usual, no ticket is investigated again, and the failure is reported under the tracker's name

### Requirement: Trackers are drivers
The poller SHALL reach every tracker through one interface, and a tracker SHALL be on only when the installation holds its credentials. A tracker that fails SHALL NOT delay another one.

#### Scenario: One tracker is down
- **WHEN** Asana refuses the token while YouTrack answers
- **THEN** YouTrack's tickets are investigated as usual and the failure is reported under Asana's name

### Requirement: The project says which tickets are its own
A project SHALL name its tickets by `youtrackProjects` (id prefixes) and `asanaProjects` (board gids). A tagged ticket that no project names SHALL be left alone.

#### Scenario: A board nobody named
- **WHEN** a task on a board that no project lists gets the tag
- **THEN** no thread opens

### Requirement: The write-up fits its readers
The write-up of a support desk's ticket SHALL use plain words without code. The write-up of a development board's task SHALL give the verdict, the evidence, the smallest fix, how sure the agent is of the cause and of the fix and on what grounds, and the next step: ready to be done, a question to decide first, or not ready. It SHALL say which claims of the task were confirmed.

#### Scenario: The task already names a cause
- **WHEN** a task on a development board describes a cause that another agent wrote
- **THEN** the investigation checks it in the code and the logs, and says whether it holds

#### Scenario: Do it
- **WHEN** somebody in the thread of a development board's task tells the agent to make the fix
- **THEN** it first writes a test that fails because of the bug, then the fix, and opens a draft pull request with the test before and after

#### Scenario: The test does not fail
- **WHEN** the agent cannot make a test fail because of the bug
- **THEN** it stops and says that the analysis was wrong, and opens no pull request

### Requirement: The poller only reads
A tracker driver SHALL NOT write to the tracker, and a token SHALL NOT be sent to the host that stores a ticket's files.

#### Scenario: A screenshot on a task
- **WHEN** a tagged Asana task has an image attached
- **THEN** the agent can read the image, and the file host receives no token

### Requirement: A comment goes through the project's tools
The bot SHALL NOT write to a tracker itself. An agent SHALL comment on a ticket only with a tool its project has, and an answer SHALL carry no control that posts to a tracker.

#### Scenario: Put this on the ticket
- **WHEN** somebody in an investigation's thread asks for a comment on the ticket, and the project's tracker server offers a comment tool
- **THEN** the agent posts it with that tool

#### Scenario: No such tool
- **WHEN** the project has no tool that comments
- **THEN** the agent gives the text in the thread and says that it cannot post it
