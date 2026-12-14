## ADDED Requirements

### Requirement: The picture across the organisation shows what each node opens

`aven inventory --org` SHALL ask each member node what it opens to this node in the same round as the picture,
and show the answer on that node's line.

#### Scenario: The picture across the organisation

- **WHEN** Mira runs `aven inventory --org bluefin` on `server`
- **THEN** each member node's line also shows the tools it opens to `server` in Bluefin, as it answered now
