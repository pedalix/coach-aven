# Spec Delta

## ADDED Requirements

### Requirement: Derived evidence summaries
The system SHALL derive two summary lengths from eligible scrubbed raw source records within one project and source authority boundary, never from accumulated Brain records or earlier generated summaries. Each entry SHALL identify its stable group key, supporting raw refs, complete input membership with revisions, fingerprint and generation metadata. Each factual claim SHALL be supported by raw refs. Summaries SHALL remain navigational aids rather than independent evidence.

#### Scenario: Summary of a work unit
- **WHEN** a thread, call or task is summarized
- **THEN** the entry identifies the unit, its complete eligible input, two lengths and resolvable supporting raw refs
- **AND** no Brain record is used as input or automatically written

#### Scenario: Oversized group
- **WHEN** a complete group cannot fit the generation budget
- **THEN** the group is reported as a coverage gap and raw retrieval remains available, rather than silently publishing a partial summary as complete

### Requirement: Deterministic ledger indexing
The system SHALL generate summaries outside the store build and SHALL index a validated ledger using the same raw snapshot as the derived validity state, without a model or network call. The build SHALL reject malformed, foreign, or unsupported entries and SHALL preserve existing raw retrieval independently of ledger availability.

#### Scenario: Identical inputs
- **WHEN** the same effective archive, grouping rules and ledger are built twice
- **THEN** indexed summary content, validity and ordering are equal and no model or network call occurs

#### Scenario: Torn ledger or failed generation
- **WHEN** generation fails or a ledger entry is incomplete
- **THEN** invalid text is not published and the previous safe version or the raw fallback remains available

### Requirement: Membership-aware staleness
The system SHALL compare the fingerprint of the complete current group membership and effective raw revisions with the entry's recorded input fingerprint. It SHALL preserve previously valid accessible stale summaries for navigation only and SHALL distinguish source-pull freshness from summary validity.

#### Scenario: New comment
- **WHEN** a new comment joins a summarized unit without changing its prior records
- **THEN** the summary is stale at the next visible build, before regeneration

#### Scenario: Corrected raw content
- **WHEN** an effective source revision changes without changing access or scrub safety
- **THEN** affected summaries become stale and unaffected groups retain their validity

#### Scenario: Record moves between groups
- **WHEN** a record's grouping identity or time changes
- **THEN** both affected groups require refresh

#### Scenario: Source pull is overdue
- **WHEN** the summary fingerprint matches but the underlying pull is overdue
- **THEN** the system distinguishes snapshot validity from external freshness and does not imply the external source is current

#### Scenario: Unknown evidence state
- **WHEN** the current evidence snapshot cannot be resolved consistently
- **THEN** the system does not report a summary as current and returns a scoped availability failure or raw fallback

### Requirement: Access and scrub safety of derived content
The system SHALL validate the authority and scrub safety of all input members, not merely the cited refs. If any input is revoked, deleted, withheld, foreign or unsafe to expose, or if safety cannot be established, the system SHALL NOT expose the corresponding derived text, refs or existence metadata to the affected caller. Historical ledger versions SHALL follow existing retention, scrub and access restrictions.

#### Scenario: Evidence revoked
- **WHEN** an input member becomes inaccessible or its text becomes withheld
- **THEN** the old derived text is suppressed even when its supporting refs still resolve

#### Scenario: Foreign record supplied
- **WHEN** an entry or caller names a ref from another project without authority
- **THEN** the system rejects it without disclosing foreign content or existence

### Requirement: Agent-controlled retrieval depth
When enabled, the source tools SHALL provide `overview` over period summaries and optional `search.depth` values `index`, `summary` and `record`. The existing record path SHALL remain the default. The system SHALL use consistent filters and bounds, preserve raw resolution and explicitly signal coverage gaps, staleness, truncation and estimated token cost. Summary filters that cannot be implemented SHALL NOT silently widen the query.

#### Scenario: Index and expansion
- **WHEN** the agent uses `overview` or `search` with summary depth
- **THEN** each eligible result exposes its group key, window, text at the requested length, raw refs, stale state, generation time and estimated token costs
- **AND** the agent can inspect the referenced raw evidence through existing tools

#### Scenario: Unsupported or missing coverage
- **WHEN** a filter is unsupported for summary rows or the relevant group is not available
- **THEN** the system explicitly reports the limitation or uses the record path, without claiming the absence of matching evidence

### Requirement: Raw citations and explicit fallback
The system SHALL instruct the agent that summaries are navigation only, that factual citations use raw evidence after inspection, and that exact, contradictory, stale, rare or incompletely covered evidence requires direct record/transcript search. Existing deterministic readouts and scrub warnings SHALL be preserved.

#### Scenario: Decisive evidence in a stale summary
- **WHEN** the agent encounters a stale summary relevant to a conclusion
- **THEN** the prompt requires fresh raw inspection before citing or relying on that conclusion

### Requirement: Bounded generation by the source owner
The system SHALL generate only dirty/new keys under explicit per-project work, token, call and time budgets using the existing source-owner coordination and authorised processing boundary. Generation SHALL be isolated from Brain and shall not perform unrelated side effects. Publication SHALL be validated, idempotent and consistent with the source snapshot.

#### Scenario: No work or budget exhausted
- **WHEN** no key is due or the project reaches its configured budget
- **THEN** no further model generation starts and the existing raw tools remain available

#### Scenario: Concurrent source change
- **WHEN** the underlying source or scope changes during generation
- **THEN** the result is not published as current against the changed snapshot

### Requirement: Disabled compatibility
The system SHALL default `SOURCES_DEPTH` to off. When disabled, the new summary tools, evidence-specific contracts, prompt additions and generation/review jobs SHALL NOT activate, while existing Company Brain remains active and existing tool results retain their prior shape.

#### Scenario: Flag off
- **WHEN** a previously supported project is run without `SOURCES_DEPTH=1`
- **THEN** existing source tools, schemas, results and prompt are byte-identical to the baseline
- **AND** no summary generation or new evidence upkeep runs and ordinary Brain upkeep is unchanged
