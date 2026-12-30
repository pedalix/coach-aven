# agent-console Specification

## Purpose

Let a node's operators inspect how CoachAven starts an agent and act on gaps in its tool connections while preserving the node's visibility and change checks.

## Requirements

### Requirement: The console uses the node's access check
The web chat SHALL require a current local operator and `see` on this node to open the console or use any of its operations. Links SHALL be hidden from other readers. The console SHALL serve uncached responses and require the chat's same-origin and CSRF checks on POST.

#### Scenario: An operator becomes a viewer
- **WHEN** an operator loses that role while the console is open but retains `see`
- **THEN** the next request, including one for the catalogue, is refused and the link disappears from Map and Node

#### Scenario: A reader opens the map
- **WHEN** a reader opens Node, Map or the initial console document
- **THEN** project and trigger prompt text is absent from the document and the node JSON

### Requirement: Show the start of an ordinary new session
For a local single-agent project the console SHALL show the loaded project instruction, its source, built-in instructions, entry conditions and a synthetic first turn. It SHALL use the session and trigger prompt builders. It SHALL distinguish configured entries, inactive entries and templates and explain what is omitted.

#### Scenario: A webhook and a tracker on one project
- **WHEN** the operator compares a configured hook and a mapped tracker
- **THEN** the preview uses that hook's framing and the tracker's audience with fictional data, without reading a prior delivery or ticket

#### Scenario: An edited file awaits reload
- **WHEN** a project loaded its prompt from Markdown and the file then changes
- **THEN** the preview still uses the loaded text and identifies the Markdown source

### Requirement: Trying a draft is reversible
The console SHALL let the operator preview, reset and download project and trigger drafts. It SHALL keep a project draft across entry points in the tab and isolate each trigger draft and sample by project and entry. Rendering SHALL neither write the configuration nor invoke the agent.

#### Scenario: A trigger has a fixed template
- **WHEN** the selected entry has no configurable trigger instruction
- **THEN** the service rejects a trigger draft for that entry

### Requirement: Saved sessions identify their last open
On starting a process for a saved chat the bot SHALL record the time and fingerprints of the project and system instructions. The console SHALL distinguish project instruction matches, earlier versions and unknown versions without identifying conversations.

#### Scenario: Reattach after a reload
- **WHEN** the bot reattaches to an existing process after its project instruction changed
- **THEN** its previous fingerprints remain in place and an older unstamped record remains unknown

### Requirement: Show the origin and use of tools
The matrix SHALL distinguish direct MCP, built-in, memory, local shared and remote connections, showing the responsible holder and the call policy separately. It SHALL make no discovery calls. Only operators SHALL receive method names from saved MCP replies. A local file import SHALL stay in the tab and be scoped to one row.

#### Scenario: Duplicate names
- **WHEN** a direct MCP, a shared tool and two organisations' remote entries have the same name
- **THEN** their connections and saved listings stay separate

#### Scenario: No usable answer
- **WHEN** a local server has never answered, reported no functions or failed during discovery
- **THEN** the console distinguishes those states without displaying the server's error text

### Requirement: Changes go through the existing writer
The console SHALL send a confirmed local connection change through the existing configuration writer with the web person as speaker, the reviewed version and the previous tool list. It SHALL reject stale input. Proposal decisions SHALL use the existing signed cards available to that viewer.

#### Scenario: A remote check takes time
- **WHEN** another edit changes the reviewed list before the write
- **THEN** the operator must review a fresh snapshot and the stale edit is refused

#### Scenario: A proposal about another node
- **WHEN** the user may decide a proposal for a project on another node
- **THEN** the card appears in requests without marking a local namesake's cell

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
