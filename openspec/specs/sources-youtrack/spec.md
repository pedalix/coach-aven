# sources-youtrack Specification

## Purpose
Brings the issues of a project's configured YouTrack projects into its sources store as tracker tasks, so that a project appearing in or disappearing from YouTrack never stops the others or the rest of the project's sources.

## Requirements

### Requirement: One cursor per YouTrack project
Each project listed in `sources.youtrack.projects` SHALL be pulled with its own cursor and raw file under `raw/youtrack/<host>/<project>/`. A project's first pull SHALL start at `since`; its cursor SHALL advance only after that project's pull succeeded; one project's failure SHALL NOT stop the other projects of the pass.

#### Scenario: A project added to the config later
- **WHEN** a project with issues updated before the other projects' cursors is added to the config
- **THEN** its first pull starts at `since` and brings in its own history, and the other projects resume at their own cursors

#### Scenario: One project's query fails
- **WHEN** the query for one configured project fails with an error that is not re-auth
- **THEN** that project reports the error and keeps its cursor, and the projects after it in the list are pulled in the same pass

### Requirement: Projects the token cannot see are skipped
Before the projects, the puller SHALL ask YouTrack which projects the token can see. A configured project YouTrack does not list, or one it lists as archived, SHALL be skipped with a log line, SHALL NOT count as a failure of the source, and SHALL keep its cursor. When the list cannot be read, every configured project SHALL be tried.

#### Scenario: A configured project is deleted in YouTrack
- **WHEN** a configured project is no longer listed for the token
- **THEN** the pass pulls every other project, reports the source ok with no error, and logs that the project was skipped with its cursor kept

#### Scenario: The project comes back
- **WHEN** a skipped project is listed again
- **THEN** its next pull starts at its kept cursor and brings in what changed meanwhile

#### Scenario: The project list cannot be read
- **WHEN** the call that lists projects fails
- **THEN** every configured project is queried as before; a dead token makes each one report re-auth and moves no cursor

### Requirement: A tracker task keeps its newest state
When the store reads a line for a tracker task it already holds, it SHALL replace the stored row only when the line's `updated` is not older than the stored one, whatever the order in which raw files are read.

#### Scenario: A rebuild after the move to per-project files
- **WHEN** the store is rebuilt from raw and the old account-level `tasks.jsonl` (read after the per-project directories) holds an older state of an issue
- **THEN** the issue keeps the newer state from its per-project file

#### Scenario: The same stamp written again
- **WHEN** a later line carries the same `updated` as the stored row (the same issue re-scrubbed)
- **THEN** the later line replaces the row
