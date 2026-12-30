## MODIFIED Requirements

### Requirement: The console uses the node's access check
The web chat SHALL require a current local operator and `see` on this node to open the console or use any of its operations. Links SHALL be hidden from other readers. The console SHALL serve uncached responses and require the chat's same-origin and CSRF checks on POST.

#### Scenario: An operator becomes a viewer
- **WHEN** an operator loses that role while the console is open but retains `see`
- **THEN** the next request, including one for the catalogue, is refused and the link disappears from Map and Node

#### Scenario: A reader opens the map
- **WHEN** a reader opens Node, Map or the initial console document
- **THEN** project and trigger prompt text is absent from the document and the node JSON

## ADDED Requirements

### Requirement: Installations are grouped by organisation
The console SHALL show locally known installations by organisation, distinguishing membership and presence from inspection rights. It SHALL make no remote request until an operator selects a target. It SHALL use the web chat's existing sign-in and membership controls.

#### Scenario: An organisation without a provider
- **WHEN** a local operator holds the organisation key on a node with another member
- **THEN** membership management is available and the other node's project data stays private

### Requirement: An organisation operator reads one context
A holder SHALL answer an installation inspection only on a `see context` ask for the same organisation, with a verified person in that organisation's operators group. The answer SHALL be limited to that context's project and connection summary. A session, device assignment or membership alone SHALL NOT authorise inspection.

#### Scenario: Two organisations on one holder
- **WHEN** an operator for one organisation inspects a holder shared by two
- **THEN** only the selected organisation's projects appear, without instructions, credentials, conversations or unrelated tool definitions

### Requirement: A holder decides each remote console change
A console connection change SHALL require confirmation, the local operator, the holder's inspection gate and `change` permission on the project. The holder SHALL check the reviewed version and eligible tool, use the existing configuration writer and refuse a stale request. No automatic retry is allowed.

#### Scenario: Revocation between inspection and confirmation
- **WHEN** the person loses inspection rights or the project's change rule expires
- **THEN** the holder refuses the edit without writing the configuration
