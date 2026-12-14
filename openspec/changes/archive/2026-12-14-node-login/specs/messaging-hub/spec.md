# Spec Delta

## MODIFIED Requirements

### Requirement: Presence
The hub SHALL tell an authenticated installation which installations are connected now, among those that it allows and that allow it. It SHALL notify it when one of those connects or disconnects. It SHALL report a removal to the installations whose allow list names the removed one. It SHALL NOT tell an installation which other installations hold names on the hub, except those listed under an organisation id where it is listed too (`node`).

#### Scenario: Peer goes away
- **WHEN** `northwind` disconnects while `northwind` and `home` allow each other
- **THEN** `home` receives a presence event, and an `agents` request from `home` for `northwind` answers `offline` at once instead of waiting

#### Scenario: One-sided allow list
- **WHEN** `home` allows `northwind`, and `northwind` does not allow `home`
- **THEN** `home` never sees `northwind` connect or disconnect

#### Scenario: Listed by a stranger
- **WHEN** `quillon` lists `home`, `home` does not allow `quillon`, and `quillon` reconnects and sends its list again
- **THEN** `home` receives no frame because of it

#### Scenario: Nothing about strangers
- **WHEN** a newly named installation connects
- **THEN** its `hello` names no other installation

#### Scenario: Listed under one organisation id
- **WHEN** `vm` lists itself under the organisation id where `server` is listed
- **THEN** `vm` learns the name `server` from the hub's list, and an installation not listed there learns neither name
