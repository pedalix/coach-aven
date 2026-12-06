# Spec Delta

## ADDED Requirements

### Requirement: Enabled source depth tool parity
For an enabled source owner the system SHALL expose the same `overview`, `search.depth` and optional raw-revision evidence metadata contracts through the common source tool table for stdio and HTTP. Existing read-only, scrub, authentication and snapshot-consistency requirements SHALL continue to apply. An unsupported or disabled remote endpoint SHALL NOT be treated as enabled by a local flag alone.

#### Scenario: Same snapshot and access scope
- **WHEN** equivalent enabled summary or evidence requests reach stdio and HTTP against the same snapshot with the same authority
- **THEN** the responses and restrictions are identical

#### Scenario: Remote endpoint not enabled
- **WHEN** a bot enables source depth locally but its external source owner has not enabled the new contract
- **THEN** the bot does not assume summary support or copy remote evidence to generate summaries locally
- **AND** existing raw retrieval remains usable
