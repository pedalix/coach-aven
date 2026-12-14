# messaging-hub Specification

## Purpose
A relay that lets installations of the bot reach each other without any of them accepting inbound connections. Each installation connects outbound and proves which installation it is; the hub stores and forwards envelopes it cannot read. Which agent may ask which is not the hub's decision; the receiving installation makes it (`agent-messaging`).

## Requirements

### Requirement: Installations connect outbound and prove their key
An installation SHALL reach the hub only through a connection it opens itself. The hub SHALL accept envelopes on a connection only after the installation has signed, with its signing key, a fresh challenge from the hub, bound to the hub's host and to protocol version 2, and the hub has admitted that key for the claimed name under its registration policy ("Names are claimed first come, first served").

#### Scenario: Admitted installation
- **WHEN** `bluefin` connects to `wss://hub.example.com/connect?as=bluefin` and signs the hub's challenge with the key bound to `bluefin`
- **THEN** the connection is accepted, and every envelope it sends carries `bluefin` as its sender installation, whatever installation the envelope names

#### Scenario: Enrolled installation
- **WHEN** installation `bluefin` connects under a name the hub's configuration reserves for the key it signs the challenge with
- **THEN** the connection is accepted as under *Admitted installation*, and every envelope it sends carries `bluefin` as its sender installation, whatever installation the envelope names

#### Scenario: Unknown or wrong key
- **WHEN** a client signs the challenge with a key the hub does not admit for the name it claims, or sends anything else before signing
- **THEN** the hub closes the connection before accepting any envelope and logs the refusal without key material

#### Scenario: Clocks do not matter
- **WHEN** an installation's clock is ten minutes off
- **THEN** it still connects, because the challenge carries no time to check, and the installation logs a warning, once per connection, that its clock differs from the hub's by more than 30 seconds

### Requirement: A connection is bound to one name
The connection address SHALL name the name the installation will claim. The hub SHALL refuse the connection when the claimed name differs from the one in the connection address, or when the challenge was answered for another protocol version. The hub SHALL bind the connection to that name for its lifetime. A newer authenticated connection for the same name SHALL replace the older one.

#### Scenario: Hint and claim differ
- **WHEN** a client connects with `?as=bluefin` and claims `northwind`
- **THEN** the hub closes the connection before accepting any envelope

#### Scenario: Version 1 client
- **WHEN** a client answers the challenge in the version-1 form
- **THEN** the hub closes the connection with the reason `unsupported version`, and the client logs both versions

#### Scenario: Second connection
- **WHEN** `bluefin` opens a new connection while an older one is still open
- **THEN** once the new one is authenticated the hub closes the older one with the reason `replaced`, and delivery continues on the new one

### Requirement: The hub sees routing metadata only
The sending installation SHALL encrypt envelope payloads to the receiving installation's key. The clear part of an envelope SHALL name only:
- the protocol version;
- the envelope id;
- the sending installation and the receiving installation.

Agent names, the method and the task id SHALL travel inside the encryption. The hub SHALL store and forward envelopes unread. It SHALL record only the two installations, the envelope id, the size and times.

#### Scenario: Stored envelope
- **WHEN** the hub's storage is inspected while an envelope from `home/owen-ops` to `bluefin/caldora` waits for delivery
- **THEN** it holds ciphertext, `home`, `bluefin`, the envelope id, the size and times, and no agent name, method, task id, question or answer text

#### Scenario: Hub logs
- **WHEN** the hub logs a routed, rejected or expired envelope
- **THEN** the log line names installations, the envelope id and the size, and no agent, method or task

### Requirement: Delivery survives disconnects
The hub SHALL keep every routed envelope in a per-installation outbox, with a strictly increasing sequence number, until the receiving installation acknowledges it. It SHALL replay unacknowledged envelopes in order when the installation reconnects. It SHALL drop an envelope only after its expiry (default 7 days) or when its recipient is removed. It SHALL report an expiry to the sender by envelope id, at once or on the sender's next connection.

#### Scenario: Recipient offline
- **WHEN** `home` is offline while `bluefin` sends the answer to an ask from `home`
- **THEN** the hub keeps it and delivers it once, with its sequence number, on `home`'s next connection; after `home` acknowledges it the hub deletes it

#### Scenario: Duplicate after reconnect
- **WHEN** a connection drops after the hub sent an envelope but before the acknowledgement arrived
- **THEN** the envelope is sent again on reconnect with the same sequence number, and the receiver processes it once

#### Scenario: Expired undelivered
- **WHEN** an envelope from `home` waits for `northwind` for longer than its expiry
- **THEN** the hub drops it and tells `home` the id of the envelope that expired, on `home`'s next connection if it is offline, and `home` finds the task by that id

### Requirement: A full outbox refuses
The hub SHALL refuse an envelope with `rejected: backlog` when the recipient's outbox holds 1000 envelopes or 50 MB, or when the envelopes from that sender waiting for that recipient number 200 or take 10 MB. The hub's configuration MAY set other limits.

#### Scenario: Backlog cap
- **WHEN** an installation's outbox holds 1000 undelivered envelopes
- **THEN** further envelopes to it are answered with `rejected: backlog` to their senders

#### Scenario: Backlog per sender
- **WHEN** 200 envelopes from `northwind` wait for `bluefin`, and `bluefin`'s outbox holds 210 in all
- **THEN** `northwind`'s next envelope for `bluefin` is answered `rejected: backlog`, and an envelope from `home` for `bluefin` is still routed

### Requirement: Idle connections cost nothing
The hub SHALL keep an idle connection without its process staying active. Keep-alive pings SHALL be answered without waking it. Its state (connection identity, outboxes, pending expiry reports) SHALL survive the process being evicted between messages.

#### Scenario: Wake on message
- **WHEN** the hub has been idle for an hour with three installations connected and one of them sends an envelope
- **THEN** the envelope is routed to its recipient over the existing connection, and no installation has to reconnect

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

### Requirement: Names are claimed first come, first served
The hub SHALL bind a name to the first signing key that claims it when the name matches `[a-z0-9-]{1,32}`, the name is free and not reserved, and the hub's registration is `open`. A bound name SHALL admit only its key.

#### Scenario: First claim
- **WHEN** a client connects with a key the hub has not seen and claims the free name `quillon` while registration is `open`
- **THEN** the hub binds `quillon` to that key and admits the connection

#### Scenario: Name taken
- **WHEN** a second key claims `quillon`
- **THEN** the hub refuses the connection with `name taken`, and `quillon` stays bound to the first key

### Requirement: A key holds one name
A key SHALL hold at most one name. When a key that holds a name claims another, the hub SHALL refuse it with `key holds a name`, whether the other name is taken or free.

#### Scenario: One name per key
- **WHEN** the key bound to `quillon` claims `quillon-2`, which is taken, or `quillon-3`, which is free
- **THEN** the hub refuses both with `key holds a name`

### Requirement: A closed hub claims no new name
Under `closed` registration, the hub SHALL claim no new name: it admits reserved names and names already bound, each for its key, and SHALL refuse any other key with `closed` before it says anything about the name, so that a taken name and a free one get the same answer.

#### Scenario: Closed registration
- **WHEN** registration is `closed`, a key claims a free name, and the key bound to `quillon` connects as `quillon`
- **THEN** the hub refuses the first with `closed` and admits the second

### Requirement: The configuration reserves names
The hub's configuration SHALL list reserved names. Each reserved name is bound either to one or more keys, each with an optional expiry for rotation, or to nobody. Another key SHALL never claim a reserved name, and a reserved name SHALL never be released. `local` and `hub` SHALL be reserved for nobody even when the configuration does not list them.

#### Scenario: Reserved name
- **WHEN** a key that the configuration does not reserve `bluefin` for claims `bluefin`, while registration is `open` and before `bluefin` has ever connected
- **THEN** the hub refuses the connection

### Requirement: The hub stores every binding
The hub SHALL store every binding: a claim, and the key a reserved name was last admitted with. A name dropped from the reserved names SHALL stay bound to the key that last used it.

#### Scenario: Reservation dropped
- **WHEN** `home`, reserved for its key and connected before, is dropped from the reserved names, and another key claims `home`
- **THEN** the hub refuses that key with `name taken`, and `home`'s own key keeps connecting as `home`

### Requirement: Claims are limited and a silent name is released
Claims of new names SHALL be limited per address per day (default 5): per IPv4 address, or per IPv6 /64. A name whose key has not connected for the configured number of days (default 180) SHALL be released. A released name, and a name the configuration revokes, SHALL be reported as removed, as an installation removed from the hub is. A released name SHALL be free to claim again.

#### Scenario: Silent name
- **WHEN** the key of `quillon` has not connected for 180 days
- **THEN** the hub releases the name, drops its outbox and reports `quillon` removed to the installations whose allow list names it; a later claim by any key binds the name anew

#### Scenario: Claim flood
- **WHEN** one IP address makes its sixth claim of a new name within a day
- **THEN** the hub refuses that claim, and the names already bound keep working

### Requirement: A configuration the hub cannot read admits nobody
A configuration in the version-1 shape (a map of `installations`), or with a key the hub does not know at any level, SHALL stop the hub from admitting anyone and SHALL be logged as an error, so that a stale or misspelt configuration never opens a hub. The hub's health check SHALL fail while the configuration does not parse.

#### Scenario: Old configuration
- **WHEN** the hub starts with a configuration in the version-1 shape, or with a misspelt key such as `registraton`
- **THEN** it admits no connection, logs an error that names the problem, and its health check fails

### Requirement: Each installation tells the hub whom it hears from
After authenticating, an installation SHALL send the hub its allow list: the installations from which it accepts envelopes. The hub SHALL keep the latest list for each installation across connections and deploys. A new list SHALL apply to envelopes routed after it arrives; envelopes already in the outbox SHALL stay. An installation that has never sent a list SHALL have an empty one. An unchanged list SHALL change nothing and tell nobody anything.

#### Scenario: Peer added
- **WHEN** `bluefin` sends an allow list that adds `home`
- **THEN** `home`'s next envelope for `bluefin` is routed

#### Scenario: Peer dropped
- **WHEN** `bluefin` sends an allow list without `northwind`
- **THEN** later envelopes from `northwind` for `bluefin` are answered `rejected: unknown installation`, and `northwind` stops seeing `bluefin`'s presence

#### Scenario: Before any list
- **WHEN** a newly named installation has not sent an allow list yet
- **THEN** every envelope for it is answered `rejected: unknown installation`

### Requirement: An allow list has a size and a rate
The hub SHALL keep at most `allowMax` installations of a list. A connection that sends lists faster than the hub's limit SHALL be closed with the reason `allow throttled`, never left with a list the hub silently ignored.

#### Scenario: Lists sent too fast
- **WHEN** a connection sends allow lists faster than the hub's limit
- **THEN** the hub closes it with the reason `allow throttled`

### Requirement: The hub routes only to installations that accept the sender
The hub SHALL route an envelope only when its recipient holds a name on the hub and that installation's allow list names the sender. The hub SHALL answer every envelope with `routed`, or with `rejected` and a reason. It SHALL give the same answer, `rejected: unknown installation`, to an envelope for any of these:
- a name that is free;
- a name that was released or revoked;
- an installation that does not allow the sender.

It SHALL NOT decide which agent may ask which.

#### Scenario: Routed
- **WHEN** `home` sends an envelope for `bluefin`, and `bluefin`'s allow list names `home`
- **THEN** the hub stores it in `bluefin`'s outbox, delivers it when `bluefin` is connected, and answers `home` with `routed`

#### Scenario: Recipient does not allow the sender
- **WHEN** `northwind` sends an envelope for `bluefin`, whose allow list does not name `northwind`
- **THEN** nothing is stored, and `northwind` receives `rejected: unknown installation`, the same answer as for a name nobody holds

#### Scenario: Installation removed
- **WHEN** the operator revokes the name `northwind` in the hub's configuration and redeploys, while `northwind` is connected or not
- **THEN** the hub refuses `northwind`'s connections, drops its outbox, answers envelopes for it with `rejected: unknown installation`, and reports `northwind` as removed to every installation whose allow list names it, at once or when that installation next connects, even if `northwind`'s outbox was empty
