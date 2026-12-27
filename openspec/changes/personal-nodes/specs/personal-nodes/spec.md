## Purpose

An organisation without a sign-in provider can recognise one person's web requests from several devices. The project holder verifies the device and decides what the person may see and do. Shared nodes remain usable without an owner.

## ADDED Requirements

### Requirement: A node can have one owner per organisation
The keeper SHALL support an optional `--owner <person>` on `aven org admit <org> <code>` and `aven org owner <org> <node> [<person> | --clear]` for admitted keys. Only a named operator on the keeper SHALL be able to change the assignment.

#### Scenario: An existing pair of devices
- **WHEN** a Bluefin keeper operator assigns laptop and mini to owen@example.org and leaves server unassigned
- **THEN** both keys represent the same Bluefin person when eligible and server remains a shared node without changing any admission

#### Scenario: Admission with an owner
- **WHEN** mini supplies its name, public key and compatibility declaration and the keeper operator adds `--owner owen@example.org`
- **THEN** admission and assignment succeed together or neither is persisted

#### Scenario: An owner supplied by the applicant
- **WHEN** mini claims Owen's name in its joining request without an operator assigning Owen on the keeper
- **THEN** the claim establishes no owner and no access as Owen

#### Scenario: The device tries to name itself
- **WHEN** the operator of a member node edits local settings or runs the owner command there without the organisation key
- **THEN** no assignment is issued or recognised by other nodes

#### Scenario: Read and repeat
- **WHEN** the keeper inspects a node without a new value or repeats its current assignment
- **THEN** it displays the current owner or shared status and writes no new entry

### Requirement: Assignment changes are visible and deliberate
Before a mutation the keeper SHALL show the organisation, node, key fingerprint, old and new owner, locally known effects, disclosure to member nodes and the risk of impersonation by that machine. It SHALL require confirmation and warn that other holders may have additional matching rules.

#### Scenario: Cancel a proposed assignment
- **WHEN** the operator cancels after seeing which machine would represent the person
- **THEN** neither the entry nor the admission list changes

### Requirement: The signed entry records each assignment generation
Each owner row SHALL name a currently admitted node, its signing key, the canonical organisation person and the entry number that assigned them. A change of owner or restoration after clearing SHALL use a new generation. Unchanged rows SHALL keep theirs. Reject duplicate nodes or keys, removed keys, invalid identifiers and impossible generations before writing.

#### Scenario: A different node changes
- **WHEN** the keeper assigns a second device to Owen
- **THEN** the first device's confirmation remains valid and the new device needs its own confirmation

#### Scenario: A conflict in the roster
- **WHEN** two rows claim the same key or a generation exceeds the signed entry number
- **THEN** the entire update is rejected without changing membership or existing assignments

### Requirement: Owner evidence is scoped to the current assignment
A receiver SHALL derive the person from its current signed organisation entry, the authenticated sending key and name, and the matching assignment generation on the ask. It SHALL reject an owner claim with a mismatched identity, organisation, key, generation or source.

#### Scenario: Same device in another organisation
- **WHEN** laptop belongs to both Bluefin and Harbor but only Bluefin assigned it to Owen
- **THEN** no Harbor ask gains Owen's identity, including an ask carrying his Bluefin label

#### Scenario: Replaced or reassigned device
- **WHEN** another device has the same node name or a queued ask refers to a previous generation for the same key
- **THEN** the holder refuses it even if the current owner has the same email address

#### Scenario: Device compromise
- **WHEN** a rogue assigned device sends an otherwise valid web-owner request without a human present
- **THEN** a holder can recognise only that device's assigned person and only for the eligible conversation operation, subject to all holder checks

### Requirement: One confirmed web account may represent the owner
The origin SHALL require the named web operator to confirm the assignment in Nodes. Confirmation SHALL bind the organisation stay, device key, assignment generation, web authentication mode and either the single local account or an authenticated issuer and subject. Only a current session of that account with operator status may use it.

#### Scenario: A local account and a federated web account
- **WHEN** Owen confirms the loopback account on laptop and his existing web OIDC account on mini
- **THEN** both may submit eligible web requests as the same person without an organisation sign-in

#### Scenario: An additional user
- **WHEN** another user signs in on mini with a matching display name or email but a different subject, even as another web operator
- **THEN** that user sees none of the owner's personal links and cannot use the binding or silently replace it

#### Scenario: Lost local authority
- **WHEN** the browser signs out, the operator loses operator status or the configured issuer changes
- **THEN** the next operation through that session cannot use the personal identity

#### Scenario: Local disconnect
- **WHEN** the bound operator disconnects this account from an assignment
- **THEN** the device stops issuing owner requests, drops its personal views and requires a fresh confirmation without changing other devices or membership

#### Scenario: No uniquely designated operator
- **WHEN** all signed-in users are treated as operators or multiple operators could claim the same assignment
- **THEN** confirmation stays unavailable until the installation designates the intended single account

### Requirement: Personal evidence is restricted to web conversations
An origin SHALL issue owner evidence only for authenticated web discovery, reading, posting, stopping, answering an agent question or transferring a file in a permitted conversation. The receiver SHALL reject evidence attached to a session request, a privileged action or an incompatible identity.

#### Scenario: Other work on a personal node
- **WHEN** a Slack user, another chat surface, a CLI caller, a webhook, a scheduled routine, a poller or a delegated agent uses mini
- **THEN** the request keeps its established actor and acquires no owner evidence

#### Scenario: A risk decision
- **WHEN** a tool asks for approval or the agent proposes a change during a personal web turn
- **THEN** owning the device grants no approval, tool call, operator role or configuration authority

#### Scenario: No downgrade
- **WHEN** an owner request fails validation or the target release cannot recognise it
- **THEN** no client retries it as a node-only request, a local operator or a different conversation

### Requirement: A device identity does not grant project access
The holder SHALL check the actual project and operation under current rules, independently of identity. Private history SHALL require the holder's binding to that person. A remote host turn SHALL additionally require the named holder operator's explicit host permission for this source device and target.

#### Scenario: One room and one private conversation
- **WHEN** two assigned devices have permission to use the same holder project and their owner has linked its existing private conversation
- **THEN** both identify the same person and target in that organisation without a project-specific identity mapping or a new share switch

#### Scenario: An unassigned server
- **WHEN** an admitted shared server has an ordinary room rule and no other evidence
- **THEN** its node-based access still works and it obtains neither a personal conversation nor a host turn

#### Scenario: Wrong holder
- **WHEN** another holder has a project of the same slug or the organisation name is reused under a different key
- **THEN** neither the private history nor the host permission follows the name

#### Scenario: Host access has expired
- **WHEN** Owen can still prove his identity from mini but the permission to run on laptop has expired
- **THEN** laptop starts no host session and no command, including for a previously queued reply

### Requirement: Room and Private keep their audience across personal devices
For each authorised web view the holder SHALL use one journal and session per thread, identified by organisation key, holder key, project, conversation kind and thread. A room SHALL serve its permitted participants. Private SHALL additionally bind to one person. Neither view SHALL require a separate sharing switch. The holder SHALL authorise each operation before returning even metadata.

#### Scenario: Continue on another device
- **WHEN** Owen starts a room thread on laptop and posts a reply with an authorised file from mini
- **THEN** both views show one thread, one attachment and one reply in the holder's order and the same agent session continues

#### Scenario: A second person with room access
- **WHEN** Mira opens the same room from her own authorised device and follows a copied link to Owen's private thread
- **THEN** she sees the common room and receives no private title, unread count, history, file or indication that the private thread exists

#### Scenario: Only the ordinary node rule exists
- **WHEN** a node with an existing node-only rule gets an owner assignment
- **THEN** its ordinary node chat remains available and the holder's existing web journals stay inaccessible through that rule alone

### Requirement: Clear and remove have different effects
Clearing an assignment SHALL retain membership. Removing a member SHALL clear its assignment in the same signed update. Neither re-admission, restoring a stale entry, leaving and joining again nor deleting a provider SHALL restore an earlier local confirmation.

#### Scenario: Lost laptop
- **WHEN** the holder learns that laptop was removed
- **THEN** it refuses all laptop asks and mini retains its own independently authorised access

#### Scenario: Return to shared use
- **WHEN** the keeper clears mini's owner while retaining its admission
- **THEN** mini can use its existing node permissions and can no longer act as the former owner once the updated entry is applied

#### Scenario: Using a single local account again
- **WHEN** laptop is assigned to another person and the original local web account still has a private journal
- **THEN** the new assignment cannot bind that journal or expose it to the new person on any device

### Requirement: Revocation stops pending access
The holder SHALL recheck owner evidence and applicable rights before delayed delivery, queued execution, replay and each file chunk. On observing revocation or a local deny it SHALL stop affected streams and queued work, reject stale controls and discard incomplete transfers. Existing histories SHALL retain their original owner.

#### Scenario: An offline receiver
- **WHEN** a receiver still has an older assignment while disconnected from the keeper
- **THEN** it reports its applied entry number and honours an immediate local deny even before a newer entry arrives

#### Scenario: Reassignment while work waits
- **WHEN** a new owner replaces the old one during a pending read, queued turn and upload
- **THEN** none is delivered or started for either owner, a running turn stays controllable locally and the new owner inherits no private history

### Requirement: Identity decisions are auditable
The system SHALL record assignment changes and allowed and refused personal asks with the organisation id, entry and binding generation, origin key fingerprint, verified person if any, actor source, actual holder target, operation and outcome. Records SHALL omit credentials, raw login identifiers, message bodies and file contents.

#### Scenario: A question answered from a second device
- **WHEN** the owner answers on mini while the same session runs on laptop
- **THEN** the record distinguishes the answering device, the speaker, the session owner and the holder

### Requirement: Existing installations remain unchanged until opted in
The keeper SHALL sign an optional versioned extension bound to the exact base entry signature. Existing admission codes, tokens and membership entries SHALL remain readable on older nodes. No assignment SHALL survive receiving a newer base without matching evidence. A pilot grant SHALL never become a permanent assignment or extend its original expiry by migration.

#### Scenario: One old member
- **WHEN** a node that ignores the owner extension receives an entry removing a member
- **THEN** it still applies the removal and cannot prove an owner

#### Scenario: The extension arrives later
- **WHEN** an older member relays a newer base before the keeper sends the signed extension
- **THEN** the receiver rejects owner asks until a valid extension for that exact base arrives and never accepts a signature for the previous entry

#### Scenario: A pilot route has been replaced
- **WHEN** an operator switches a route to organisation ownership and subsequently clears the assignment
- **THEN** the old pilot grant cannot restore access even if its expiry is still in the future

#### Scenario: Adding an organisation provider later
- **WHEN** an operator tries to add a provider while assignments exist or set an owner in an organisation with a provider
- **THEN** the operation fails with the migration steps and the current entry is unchanged

### Requirement: Changing the source of identity requires fresh evidence
After assignments are cleared and a provider is configured, the organisation SHALL retain admissions and require a current provider proof for person rules. A matching address SHALL NOT transfer a private journal binding or a host grant between identity sources. Reuse SHALL require a fresh link by the local owner and renewed holder permission.

#### Scenario: The same address after sign-in
- **WHEN** Owen signs in through Bluefin's new provider with the address the keeper previously assigned to mini
- **THEN** mini stays admitted, current person rules use the verified proof and the former personal journal and host grant remain unavailable through that proof alone
