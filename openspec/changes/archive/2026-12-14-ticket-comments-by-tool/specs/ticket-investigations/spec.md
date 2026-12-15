## ADDED Requirements

### Requirement: A comment goes through the project's tools
The bot SHALL NOT write to a tracker itself. An agent SHALL comment on a ticket only with a tool its project has, and an answer SHALL carry no control that posts to a tracker.

#### Scenario: Put this on the ticket
- **WHEN** somebody in an investigation's thread asks for a comment on the ticket, and the project's tracker server offers a comment tool
- **THEN** the agent posts it with that tool

#### Scenario: No such tool
- **WHEN** the project has no tool that comments
- **THEN** the agent gives the text in the thread and says that it cannot post it
