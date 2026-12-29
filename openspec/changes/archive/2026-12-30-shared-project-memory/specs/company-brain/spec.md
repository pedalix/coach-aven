## ADDED Requirements

### Requirement: One Brain for both providers
Claude Code and Codex SHALL read and write the same project memory directory, record format and index. The host SHALL apply the same mirror, use accounting, answer privacy, lint and recovery rules for either provider.

#### Scenario: Round trip between providers
- **WHEN** one provider records a durable finding and another starts after a sandbox rebuild
- **THEN** the second can read and revise that record and the first can see its revision on return

#### Scenario: Codex opens a record
- **WHEN** a Codex command or file change names a known topic in memory
- **THEN** Brain attributes the record to the turn with no names inferred from command output or assistant messages

#### Scenario: An existing private conversation
- **WHEN** the turn is private or crosses domains
- **THEN** the shared answer log excludes its question and answer
