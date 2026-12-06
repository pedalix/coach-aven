# Spec Delta

## ADDED Requirements

### Requirement: Versioned basis for source-derived experience
When the source depth capability is enabled, the system SHALL extend the existing typed record contract to identify the raw evidence revisions, applicability scope, observation time and explicit review condition or deadline of source-derived experience. Existing record kinds, investigation status, host-derived use provenance and ordinary Brain operation SHALL remain intact. Evidence references SHALL NOT be summary identifiers. The host SHALL validate the claimed revision against authorised observed evidence metadata, independently of any semantic verification claim.

#### Scenario: Record created from sources
- **WHEN** an agent records a conclusion based on source evidence
- **THEN** its basis identifies the raw refs and observed revisions, scope and review trigger
- **AND** the host distinguishes a validated basis from a claim of correctness

#### Scenario: Legacy unversioned record
- **WHEN** a source-derived record has a raw ref but its historical revision is not known
- **THEN** it remains readable subject to access, with an unversioned/unchecked basis
- **AND** the host does not fabricate a historical fingerprint from today's revision

#### Scenario: CLI moves record keys
- **WHEN** the CLI relocates the evidence metadata under its `metadata` block
- **THEN** the host parses the supported representation and derives the same evidence state

### Requirement: Independent evidence and verification status
The system SHALL distinguish source basis validity, existing use provenance, and verification of a particular claim/record version in a scope. A verification status SHALL be derived only from an authorised independent check receipt linked to the checked version, method and time; without such a check it SHALL be unchecked. Repeated use, silence, revision after a reply, a model's own assertion or a refreshed summary SHALL NOT establish verification. A change to the checked evidence, record or review condition SHALL require review of current applicability without erasing permitted historical check history.

#### Scenario: Frequently reused unchecked record
- **WHEN** a record is read many times and revised after a person's reply without an independent check
- **THEN** its use provenance may change and its verification remains unchecked

#### Scenario: Historical check no longer applicable
- **WHEN** a source-derived verified record's evidence or applicable conditions change
- **THEN** the previous verification is not reported as proof of current applicability
- **AND** a review requirement is visible

#### Scenario: Summary regeneration
- **WHEN** a summary is regenerated from corrected sources
- **THEN** no Brain record is automatically verified, rewritten or created by that regeneration

### Requirement: Targeted evidence review through Brain upkeep
The system SHALL refresh source-derived evidence state independently of user turns and before reliance, and SHALL pass scoped resolved evidence data into deterministic lint. Changed, missing, unversioned, due or unavailable evidence SHALL be distinguishable. The existing nightly tidy SHALL remain bounded to at most 15 due findings and SHALL NOT promote verification, edit source/code/policy or retire security rules automatically. Three unchanged unsuccessful review attempts SHALL stop automatic initiation for that finding but SHALL NOT clear it; a material new evidence or record change SHALL re-arm it.

#### Scenario: Evidence changes while no agent turn runs
- **WHEN** an indexed raw revision used by a Brain record changes between turns
- **THEN** the evidence check and lint mark review required before the record is relied on again
- **AND** a matching summary version is not used as the dependency

#### Scenario: Resolver outage
- **WHEN** the underlying source owner is unavailable
- **THEN** evidence validity is unknown and a prior unresolved finding is not silently cleared

#### Scenario: Three unsuccessful tidies
- **WHEN** three completed tidy attempts leave an identical evidence finding unresolved
- **THEN** the finding stays observable and does not by itself start another tidy until materially relevant state changes

#### Scenario: Independent investigation needed
- **WHEN** resolution requires an authorised external test or new investigation
- **THEN** tidy preserves the unresolved review requirement instead of fabricating a verification result

### Requirement: Durable evidence respects authority
The system SHALL NOT persist or reuse source-derived experience outside its authorised durable scope. Source refs and review metadata SHALL NOT expand rights. Access revocation SHALL prevent sensitive derived text from being reused, including from directly read auto-memory files; if that boundary cannot be enforced, source-derived durable reuse SHALL remain disabled for the affected scope. Existing cross-domain restrictions SHALL continue to apply.

#### Scenario: Revoked basis or unauthorised delegated material
- **WHEN** the source-derived record would expose evidence that the current project/caller may not durably reuse
- **THEN** the record is not available for that reuse, including through direct memory reads
- **AND** an index warning alone does not count as enforcement
