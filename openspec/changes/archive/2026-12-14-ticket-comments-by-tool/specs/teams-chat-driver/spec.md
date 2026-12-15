## MODIFIED Requirements

### Requirement: Background deliveries
Scheduled routines, auto-reviews, autofix notices with the Fix button, YouTrack investigations with the ticket card and the Full ticket dialog, and ops alerts SHALL be delivered into the bound Teams channel of their project, with the same content and actions as on Slack.

#### Scenario: Routine fires
- **WHEN** a routine's schedule fires
- **THEN** a new thread with the routine's answer appears in the project's channel and replies there continue its session

#### Scenario: YouTrack ticket
- **WHEN** a tagged ticket is picked up
- **THEN** the ticket card and the investigation appear in a new thread and the configured owners are mentioned
