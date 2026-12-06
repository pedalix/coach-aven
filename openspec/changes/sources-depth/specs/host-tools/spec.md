# Spec Delta

## ADDED Requirements

### Requirement: Project-bound source depth and evidence resolution
When source depth is enabled for a project and supported by its source owner, the bot SHALL serve the common depth contract over the existing session control channel and SHALL forward daemon requests according to the existing forwarding contract. The host SHALL resolve evidence versions only in the authorised scope of the record/session and SHALL NOT accept a caller-selected project or a model-asserted check as proof. Resolver failures SHALL be distinguishable from a successful match and SHALL NOT reveal data from another project.

#### Scenario: Control-channel parity
- **WHEN** an enabled `overview` or depth search is made over the control channel against the same accessible snapshot as the common source server
- **THEN** the result is equivalent to that server's result, including refs, validity and scrub restrictions

#### Scenario: Daemon-backed evidence resolution
- **WHEN** a Brain evidence check needs a version from a daemon-backed project
- **THEN** the host uses the configured authorised source owner and project scope
- **AND** the host does not treat an unavailable daemon as a successful evidence match

#### Scenario: Spoofed scope
- **WHEN** a record or tool input tries to choose another project as the basis of its authority
- **THEN** the check does not expand the project's grants or disclose restricted evidence
