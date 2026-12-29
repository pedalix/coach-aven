## ADDED Requirements

### Requirement: Editable prepared assignment
The Web operator MAY start from a holder-prepared draft bound to the project, owner and input revision. A draft MUST NOT grant checks, set a spending allowance, send commands or start work by itself.

#### Scenario: An old or reassigned brief
- **WHEN** the current operator or pinned input differs from the draft
- **THEN** the form opens without it

#### Scenario: Selecting a draft
- **WHEN** an operator uses the draft
- **THEN** the goal and proposed starting members are editable and only explicit submission starts work

### Requirement: Completion across a configuration change
The same owner MAY accept sealed evidence after a profile change without exercising any new permission, altering shared notes or dispatching work. The holder SHALL retain the explanation of retired checks with matching evidence and SHALL NOT offer them as new actions.

#### Scenario: A completed run used a retired script
- **WHEN** the owner inspects its report
- **THEN** the recorded outcome remains inspectable and accepting the report cannot run a script

### Requirement: Archive a completed review on explicit new launch
The holder SHALL permit a new assignment to archive an explicitly selected completed review without a verdict only in the same transaction as the new start, after checking ownership, version and sequence. A replay SHALL return the same result.

#### Scenario: A user wants to defer a verdict
- **WHEN** the user starts a new assignment with explicit archival of the previous completed report
- **THEN** its evidence remains in history without acceptance, without transfer of permissions and without a second active run

#### Scenario: A stale tab or invalid assignment
- **WHEN** the previous run changed or a new assignment is invalid
- **THEN** the previous run stays open

### Requirement: Owner can inspect learned records
Only the current operator of the same private project SHALL be able to inspect its bounded shareable Brain topics through the workspace. Learned records SHALL be distinguished from explicit decisions.

#### Scenario: A topic is inspected
- **WHEN** the operator selects a learned topic
- **THEN** the Web client shows its text and revision time, without access to a native session, arbitrary files or another owner's notes
