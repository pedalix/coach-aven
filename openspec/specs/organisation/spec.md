# organisation Specification

## Purpose
Who a node and a person are to an organisation. An organisation is its key: the node that creates it keeps the key,
admits nodes, and signs the organisation's entry, which names the removed nodes and, where there is one, the identity
provider. A node joins by its admission and is a member node until the entry names its key as removed. Where the entry
names a provider, a person signs in on a node with a proof bound to the node's key, and any node verifies that proof.
The hub decides nothing about an organisation.

## Requirements

### Requirement: An organisation's entry is one document signed with its key

An organisation's entry SHALL hold its `name` (`[a-z0-9-]{1,32}`), `key`, `number` (a whole number from 1), `at`, the
`removed` node keys and, all or none, the provider's fields: `issuer` (an `https://` URL without user, query or
fragment), `clientId`, `operators` (one group), and optionally `groupsClaim` (default `groups`) and `signInHours` (1 to
24, default 12). `sig` SHALL be that key's signature over them all. A missing, unknown or bad field SHALL be refused,
in one sentence that names it.

#### Scenario: A complete entry

- **WHEN** `{"name": "bluefin", "key": "<Bluefin's public key>", "number": 2, "at": "<time>", "issuer": "https://id.bluefin.example", "clientId": "aven-nodes", "operators": "aven-operators", "removed": [], "sig": "<signature>"}` is read
- **THEN** it is accepted, with `groupsClaim` `groups` and `signInHours` 12

#### Scenario: An entry without a provider

- **WHEN** Harbor's entry holds none of the provider's fields
- **THEN** it is accepted, and names no provider

#### Scenario: Half a provider

- **WHEN** an entry carries `issuer` and `operators` without `clientId`, or `groupsClaim` without `issuer`
- **THEN** it is refused, and the sentence names `clientId`, or `issuer`

#### Scenario: A misspelt field

- **WHEN** an entry carries `"operator": "aven-operators"` instead of `operators`
- **THEN** it is refused, and the sentence names `operator` as unknown and `operators` as missing

#### Scenario: An issuer without TLS

- **WHEN** an entry's issuer is `http://id.bluefin.example`
- **THEN** it is refused, and the sentence names `issuer`

#### Scenario: A field changed after the signing

- **WHEN** somebody changes the `groupsClaim` of Bluefin's entry from `groups` to `roles`, or takes `stray`'s key out of its removed keys
- **THEN** the signature does not verify, and no node takes the entry

### Requirement: An organisation's name is not a word of the rules

Entry validation SHALL refuse the names `slack`, `teams`, `web`, `whatsapp`, `mcp`, `nodes`, `tool`, `session`,
`project`, `context` and `node`, the first words of a rule's text form, with a sentence that says so.

#### Scenario: A name the rules already use

- **WHEN** an entry is named `session`
- **THEN** it is refused, and the sentence says that `session` begins a rule's text form, where `session:<id>` names a session

#### Scenario: The WhatsApp chat's word

- **WHEN** an entry is named `whatsapp`
- **THEN** it is refused, and the sentence says that `whatsapp:<number>` names a person of the WhatsApp chat

### Requirement: An organisation's id is its key

An organisation's id SHALL be its public key, in unpadded base64url. It SHALL stay the same whatever the organisation's
entry says later. Where nodes name an organisation to each other or in the hub's lists, they SHALL use its id in place
of its name.

#### Scenario: One name, two keys

- **WHEN** Eve creates an organisation named `bluefin` on `stray`
- **THEN** it has another id than Bluefin, and a node that joins it meets none of Bluefin's nodes

#### Scenario: A provider named later

- **WHEN** `server` and `vm` were admitted to `bluefin` while its entry named no provider, and Owen then names one on `laptop`
- **THEN** Bluefin's id, every admission and every rule about Bluefin stay as they were; the nodes take the new entry, and people sign in from then on

### Requirement: An organisation's key is made on the node that creates it and stays there

`aven org create <name>` SHALL make the organisation's Ed25519 key pair, sign its first entry, which names no provider,
admit the node itself and pin the key, with or without a running bot. The private half SHALL stay in that node's
installation directory, in an owner-only file that is never exported, logged or sent, and no other node SHALL hold it.

#### Scenario: Creating an organisation

- **WHEN** Owen runs `aven org create bluefin` on `laptop`
- **THEN** `laptop` keeps Bluefin's key in `org-keys/bluefin.json` and holds `bluefin` with its own admission, as its first member node

#### Scenario: The key file is lost

- **WHEN** `laptop`'s `org-keys/bluefin.json` is lost
- **THEN** `laptop`, `server` and `vm` go on as member nodes of `bluefin`, and nobody can admit a node, remove one or change the entry any more; backing the file up, with `orgs.json`, was its operator's matter

#### Scenario: Restoring the key

- **WHEN** `laptop` is set up again with a new key, its `org-keys/bluefin.json` and `orgs.json` put back from a backup, and Owen removes `laptop` there, admits its new code and joins with that admission
- **THEN** `laptop` is a member node again and admits and removes as before; without `orgs.json` each of those verbs names the file that is missing, and a member node's `orgs.json` serves in its place

#### Scenario: Not in the export

- **WHEN** `laptop`'s operator exports the installation's configuration
- **THEN** `org-keys/` is not in the export, and no log line or envelope carries Bluefin's private key

### Requirement: An admission names one node and its key, and does not end

An admission SHALL be the organisation's signature over its own key, one node's name, that node's signing key and the
time. It SHALL be made from the node's code, `<node name>.<signing key>`, which is not a secret, and SHALL travel as one
pasteable token that carries the organisation's signed entry too. It SHALL have no end date and need no renewal.

#### Scenario: Nothing secret travels

- **WHEN** Eve reads `vm`'s admission on its way from `laptop` to `vm`
- **THEN** it gives her nothing: it names `vm`'s key, and no node counts it for an envelope signed with another key

#### Scenario: No end

- **WHEN** `vm` was admitted to `bluefin` a year ago, and nobody has signed in on it since
- **THEN** its admission counts as on its first day, for as long as Bluefin's entry does not name `vm`'s key as removed

### Requirement: Only the node that keeps the key admits a node

`aven org admit <organisation> <code>`, at the command line or in the web chat, SHALL work only on the node that keeps
that organisation's key. It SHALL show the name and the key it admits, and give the admission. It SHALL refuse a name
already admitted with another key, until that key is removed, and a key admitted under another name, always. Admitting a
removed key SHALL sign the next entry, which no longer names that key as removed.

#### Scenario: A name already admitted with another key

- **WHEN** Owen runs `aven org admit bluefin` on `laptop` with a code that names `vm` and a key other than the one `vm` was admitted with
- **THEN** it is refused, and the sentence says to remove `vm` first

#### Scenario: A key keeps its name

- **WHEN** `server` was admitted to `bluefin`, removed or not, and Owen is given a code that names `attic` and `server`'s key
- **THEN** it is refused, and the sentence says to give that machine a new key first: an admission has no end, so a key admitted under two names would stand under both, and a removal by name could take out the wrong machine

#### Scenario: A code changed on its way

- **WHEN** Eve replaces `vm`'s code on its way to Owen by one that names `vm` and her own key, and he admits it without comparing the key shown with the one `vm` shows
- **THEN** Eve's key is admitted as `vm`; the real `vm` refuses that admission, which names another key, and so shows the swap

#### Scenario: Re-admitting a removed node

- **WHEN** Owen removed `vm` from `bluefin`, and later admits `vm`'s code on `laptop` again
- **THEN** `laptop` signs the next entry, without `vm`'s key among the removed, and a member node counts `vm` again once it holds that entry

### Requirement: A node joins an organisation by its admission

A node SHALL join an organisation only by its own operator's act, with an admission, at its command line or in its web
chat. It SHALL verify the signatures of the entry and the admission under the entry's key, check that the admission
names this node's name and signing key, show the entry and the organisation's id, and pin the key once the operator
confirmed, with the entry, the time and the admission. Joining SHALL need no network and write no rule.

#### Scenario: A new machine

- **WHEN** Owen runs `aven org join` on `vm` with the admission `laptop` gave for `vm`'s code
- **THEN** `vm` shows the entry and Bluefin's id, and pins Bluefin's key once Owen confirms; no request leaves `vm`

#### Scenario: Not by anybody else

- **WHEN** Sam, who is not an operator of `vm`, asks its bot in a chat to join `bluefin`
- **THEN** nothing is joined, and the answer says that one of the node's operators joins, at its command line or in its web chat

#### Scenario: Not from Slack or Teams

- **WHEN** Owen, an operator of `server`, asks its bot in Slack to join `bluefin`
- **THEN** nothing is joined, and the answer names the two places where he can: the node's command line and its web chat

#### Scenario: Another node's admission

- **WHEN** the admission `laptop` made for `vm` is pasted on `stray`
- **THEN** `stray` refuses it, saying that it names another node and key, and pins nothing

#### Scenario: A signature made with another key

- **WHEN** an admission carries Bluefin's entry, and its own signature was made with Eve's key
- **THEN** the node refuses it, and pins nothing

#### Scenario: An admission changed on its way

- **WHEN** Eve replaces `vm`'s admission on its way by one to an organisation of her own, also named `bluefin`
- **THEN** `vm` shows that organisation's id before it asks, another than the one `laptop` shows for `bluefin`; if Owen confirms without comparing, `vm` is in Eve's organisation and meets none of Bluefin's nodes

### Requirement: A node's operator adds an organisation in its web chat

In the node's web chat, "Add organisation" SHALL offer the node's named operators, and nobody else, two things: to
paste an admission, beside this node's code, and join as at the command line; or to create an organisation by name. On
a node that keeps an organisation's key, the web chat SHALL also let them admit a node by its code, giving the
admission to copy, and remove a node. Naming a provider SHALL be the command line's.

#### Scenario: A server without a browser

- **WHEN** Owen, an operator of `server`, presses "Add organisation" in its web chat on his phone, runs `aven org admit bluefin` on `laptop` with the code shown there, and pastes the admission it prints
- **THEN** `server` shows the entry and Bluefin's id, pins Bluefin's key once he confirms, its navigation lists `bluefin`, and nobody is signed in there yet

#### Scenario: Creating an organisation in the chat

- **WHEN** Owen creates `harbor` with "Add organisation" in `server`'s web chat
- **THEN** `server` makes Harbor's key and holds `harbor` with its own admission, as at the command line

#### Scenario: Admitting and removing in the chat

- **WHEN** Owen pastes `vm`'s code into `laptop`'s web chat, and later removes `stray` there
- **THEN** the chat gives him `vm`'s admission to copy, and `laptop` signs the next entry, which names `stray`'s key as removed

#### Scenario: Nobody but an operator

- **WHEN** Sam, who may use `server`'s web chat and is not one of its operators, opens it
- **THEN** the chat offers him no "Add organisation", and a request he sends by hand is refused in one sentence that says who can

#### Scenario: Rules are off

- **WHEN** `RULES` is unset on `server`
- **THEN** its web chat offers no way to join, as its command line refuses to

#### Scenario: A node on no hub

- **WHEN** an operator pastes an admission in the web chat of a node that is connected to no hub
- **THEN** the node joins, and meets the organisation's other nodes once it is on a hub

### Requirement: A pin is final

What a node pins SHALL be an organisation's key under its name. A node SHALL refuse to create an organisation of a name
it holds, and to join one of that name under another key. Joining again with an admission under the pinned key SHALL
take its entry when that is newer and the admission when the one held names another name or key, keep everything else,
and say so. Only leaving SHALL remove a pin.

#### Scenario: Another key under a held name

- **WHEN** `vm` holds `bluefin`, and Owen pastes there an admission for `vm` to Eve's organisation of that name
- **THEN** it is refused with a sentence that names the id `vm` holds, and nothing changes

#### Scenario: Joining again after a removal

- **WHEN** `vm` learned that it was removed from `bluefin`, Owen admits its code again on `laptop`, and runs `aven org join` with that admission on `vm`
- **THEN** `vm` takes the newer entry, which no longer names its key as removed, keeps its pin, its time and its rules, and lists itself again

#### Scenario: A node whose key changed comes back

- **WHEN** `vm` holds `bluefin` and has a new key, and Owen removes `vm` on `laptop`, admits its new code, and runs `aven org join` with that admission on `vm`
- **THEN** `vm` holds the new admission, which its other nodes count, and keeps its pin, its time and its rules; its sign-ins there, made with the old key, are deleted

#### Scenario: A node that does not know yet

- **WHEN** `vm`'s name or key is another than the one `bluefin` admitted
- **THEN** its log at each start and `aven status` say that no other node of `bluefin` counts it, and which commands bring it back

#### Scenario: Creating a name the node holds

- **WHEN** Owen runs `aven org create bluefin` on `vm`, which holds `bluefin`
- **THEN** it is refused, and nothing is written

### Requirement: Contexts on one node stay apart

A node SHALL keep, for each organisation it holds, its own pin, its own sign-ins and its own verified facts. A
proof made for one organisation SHALL NOT verify for another, even where both entries name the same issuer and
client id.

#### Scenario: Two organisations on one laptop

- **WHEN** `laptop` holds `bluefin` and `harbor`, and a node presents Owen's Bluefin proof in Harbor's name
- **THEN** the proof is refused, and nothing Owen may do in `bluefin` counts in `harbor`

#### Scenario: One provider, two names

- **WHEN** the entries of `bluefin` and `harbor` name the same issuer and client id
- **THEN** a proof made for `bluefin` still fails in `harbor`, because its `nonce` commits to Bluefin's id

### Requirement: A project names at most one organisation

A project's optional `organisation` field SHALL name the one organisation context it belongs to; a project without
it SHALL be in the node's own organisation, or local on a node without one; a host-driver project SHALL be in none. The load SHALL refuse a value that is not
one organisation name. A project that names an organisation the node has not joined SHALL load, and the boot log
SHALL say so once.

#### Scenario: A project of the organisation

- **WHEN** `caldora` says `"organisation": "bluefin"` and `laptop` holds `bluefin`
- **THEN** `caldora` belongs to `laptop`'s Bluefin context

#### Scenario: A list is refused

- **WHEN** a project says `"organisation": ["bluefin", "harbor"]`
- **THEN** the load fails with a sentence that names the project and the field

#### Scenario: Not joined yet

- **WHEN** `shop` says `"organisation": "bluefin"` on a node that has not joined `bluefin`
- **THEN** the configuration loads, the boot log names `shop` and `bluefin` once, and no proof of `bluefin` is believed there

#### Scenario: No field

- **WHEN** `notes` names no organisation on `vm`, whose own organisation is `vm`
- **THEN** `notes` belongs to `vm`'s own context, and nothing is opened to anyone by it

### Requirement: Leaving ends the context

Only the node's own operator SHALL take a node out of an organisation, with `aven org leave` at its command line; no
chat verb and no ask from another node SHALL do it. The node SHALL delete its sign-ins there, then the pin; a project
that names the organisation SHALL stay, reported as not joined. The node that keeps the key SHALL refuse to leave while
another node is admitted; alone, it SHALL ask once more, saying that the organisation ends, and delete the key file too.

#### Scenario: Leaving and joining again

- **WHEN** Owen runs `aven org leave harbor` on `laptop`, and later joins `harbor` again with its admission
- **THEN** the second join shows the entry afresh and pins the key with a new time, so no rule written during the first stay counts

#### Scenario: Only the node's operator

- **WHEN** Sam types `/aven logout bluefin` in `server`'s chat, and Mira, of Bluefin's operators group, asks from `laptop` to take `server` out of `bluefin`
- **THEN** Sam's own chat sign-in is deleted and nothing else, Mira's ask is refused, and `server` still holds `bluefin`

#### Scenario: Signing out is not leaving

- **WHEN** Mira signed in to `bluefin` at `server`'s command line and Sam from its chat, and Owen runs `aven logout bluefin` at that command line
- **THEN** Mira's sign-in is deleted and Sam's stays, and `server` still holds `bluefin` and is a member node

#### Scenario: An interrupted leave

- **WHEN** the node stops after deleting the sign-ins and before deleting the pin
- **THEN** the node still holds `harbor`, with nobody signed in, and leaving again completes

#### Scenario: The node that keeps the key, while others are admitted

- **WHEN** Owen runs `aven org leave bluefin` on `laptop`, which keeps Bluefin's key, while `server` and `vm` are admitted
- **THEN** it is refused, and the sentence says that nobody could admit or remove a node of `bluefin` any more

#### Scenario: The last node leaves

- **WHEN** every other node admitted to `harbor` was removed, and Owen runs `aven org leave harbor` on `server`, which keeps Harbor's key
- **THEN** `server` says that Harbor ends and asks once more; once he confirms, Harbor's key file and the pin are deleted

### Requirement: The newest entry counts

For each organisation it holds, a node SHALL keep the valid entry with the highest number, and ignore one with a lower
or equal number, another key, another name or a signature that does not verify. Every sign-in, renewal and verification
SHALL use the entry it keeps. When a newer entry names another issuer or client, or none, the node SHALL delete its
sign-ins made under the old one.

#### Scenario: An older entry after a newer one

- **WHEN** `server` holds Bluefin's entry number 3, which names `stray`'s key as removed, and `stray` introduces itself with entry number 2, which does not
- **THEN** `server` keeps number 3, and still refuses `stray`

#### Scenario: An entry the organisation did not sign

- **WHEN** `stray` carries an entry of `bluefin` numbered 9, signed with Eve's key
- **THEN** every member node ignores it, and keeps the entry it holds

#### Scenario: The provider changes

- **WHEN** Bluefin's next entry names another issuer, and `vm`, where Owen is signed in, takes it
- **THEN** `vm` deletes his sign-in and stays a member node, and Owen signs in again at the new provider

#### Scenario: A member that was offline when a node was removed

- **WHEN** `vm` was offline when `laptop` removed `stray`, and `stray` asks `vm` once `vm` is back
- **THEN** `vm` counts `stray` as a member node until an introduction with a member node that holds the newer entry brings it, and refuses `stray` from then on

### Requirement: Only the node that keeps the key changes the entry

`aven org remove <organisation> <node>`, at the command line or in the web chat, and `aven org provider <organisation>`,
at the command line, SHALL work only on the node that keeps the organisation's key. Each SHALL sign the next entry: the
first names that node's key as removed, never the key this node has now; the second names the provider or, with
`--none`, none. An entry SHALL name at most 256 removed keys; one more removal SHALL be refused with one sentence.

#### Scenario: Removing a node

- **WHEN** Owen runs `aven org remove bluefin stray` on `laptop`
- **THEN** `laptop` signs the next entry, which names `stray`'s key as removed, and every member node that holds it refuses `stray`

#### Scenario: Naming a provider

- **WHEN** Owen runs `aven org provider bluefin --issuer https://id.bluefin.example --client aven-nodes --operators aven-operators` on `laptop`
- **THEN** `laptop` signs the next entry with those fields and the same removed keys, and people can sign in on every node that holds it

#### Scenario: One removal too many

- **WHEN** Bluefin's entry names 256 removed keys, and Owen removes one more node
- **THEN** it is refused with one sentence that says so, and the entry stays as it is

#### Scenario: Disabling a person removes no node

- **WHEN** Bluefin disables Owen's account at its provider, and Owen was the only person signed in on `vm`
- **THEN** Owen's sign-ins end, and `vm` stays a member node until an operator of `laptop` removes it

### Requirement: An organisation without a provider has nodes and no people

Where an organisation's entry names no provider, `aven login <organisation>` and `/aven login <organisation>` SHALL be
refused in one sentence that says so, and no node SHALL prove a person of that organisation. Its member nodes SHALL
count as in any organisation, and rules name them with `nodes:<org>`.

#### Scenario: Nobody signs in

- **WHEN** Sam types `/aven login harbor` in `server`'s chat, and Harbor's entry names no provider
- **THEN** he is refused in one sentence that says that Harbor's entry names no identity provider, and nothing is written

#### Scenario: Rules name its nodes

- **WHEN** `laptop` holds `nodes:harbor open project:harborsite`, and `server`, a member node of `harbor`, asks about `harborsite`
- **THEN** the rule counts for `server`'s ask, which names nobody; a rule that names a person or a group of `harbor` matches no ask, since nobody proves one

### Requirement: A sign-in is bound to the node's key

A sign-in SHALL use the authorization code flow with PKCE against the entry's issuer and client id, with a `nonce`
that commits to the organisation's id, the node's signing key and a fresh random value. The PKCE verifier SHALL
never leave the node. The node SHALL keep a sign-in only when its ID token verifies as a proof of this node.

#### Scenario: The request carries the commitment

- **WHEN** `vm` starts a sign-in to `bluefin`
- **THEN** the authorization address carries the client id `aven-nodes`, an S256 code challenge and a `nonce` equal to the commitment over Bluefin's id, `vm`'s signing key and a value drawn for this sign-in

#### Scenario: A token for another key

- **WHEN** the token that comes back has a `nonce` that is not the commitment `vm` drew
- **THEN** `vm` keeps nothing and says that the sign-in did not verify

### Requirement: A sign-in is its own authentication

A sign-in SHALL ask the provider to authenticate the person anew (`prompt=login` and `max_age=0`). On the node that
keeps it and on every node that verifies it, a proof SHALL count only when its first token's `auth_time`, where it
names one, is at most five minutes before its `iat`, and a renewed token only when both tokens name the same
`auth_time`. A sign-in whose first token names none SHALL NOT be renewed.

#### Scenario: A provider that reuses its session

- **WHEN** the token that comes back names an `auth_time` an hour before its `iat`
- **THEN** `vm` keeps nothing, and says that the provider did not sign the person in anew

#### Scenario: A provider that sends no `auth_time`

- **WHEN** Owen signs in on `vm` at a provider whose tokens carry no `auth_time`, and Bluefin's entry says 12 hours
- **THEN** his sign-in counts for twelve hours from its token's issue time and then ends, whether or not the provider gave a refresh token; `vm` says at the sign-in that it will not be renewed, and it stays a member node when the sign-in ends

#### Scenario: A fresh token from another machine

- **WHEN** `stray` once held Owen's sign-in, his tokens there were revoked, and `stray` puts the token of his later sign-in on `vm` behind its own first token
- **THEN** every node refuses that proof: the two tokens name different `auth_time`s

### Requirement: The authorization code comes back to the node

The node SHALL receive the authorization code either at a fixed loopback address on its own machine or through the
hub's sign-in page. The page SHALL name the node that the state names, and SHALL hand the code and the state to that
node's live connection only after the person confirmed it there. It SHALL store and log no code, and SHALL answer
every confirmed request with the same page.

#### Scenario: At the command line

- **WHEN** Owen runs `aven login bluefin` on his laptop
- **THEN** the provider sends his browser to `http://localhost:8735/signin`, which listens only while that sign-in waits

#### Scenario: A machine without a browser

- **WHEN** Owen signs `vm` in from his phone's browser and the provider sends him to `https://hub.example/signin`
- **THEN** the page names `vm` and asks him to go on; when he does, the hub hands the code to `vm`'s connection, and `vm` completes the sign-in with its own PKCE verifier

#### Scenario: One provider set-up for every node

- **WHEN** Bluefin registered `http://localhost:8735/signin` and `https://hub.example/signin` with its provider once, and Owen signs in on `vm2`, a node on `hub.example` that joined later
- **THEN** the sign-in completes, and nothing was added at the provider for `vm2`

#### Scenario: Somebody who did not start it

- **WHEN** Mira follows a sign-in address that Sam started on `server`, and the provider sends her browser to the page
- **THEN** the page says that this finishes a sign-in on `server`, and to go on only if she started it there; when she leaves, no code reaches `server`

#### Scenario: A code for somebody else's sign-in

- **WHEN** Eve sends her own authorization code to the page with a state that names `vm`, and confirms
- **THEN** `vm` drops it, because the state is not one it issued, and a matching state would still fail the PKCE check

#### Scenario: The page tells nobody who is connected

- **WHEN** the page is confirmed with a state that names a node which is not connected, or no node at all
- **THEN** it answers the same page as when the code was handed over

### Requirement: A chat person signs in on the node from the chat

`/aven login <org>` SHALL answer the person alone with a sign-in address that expires after ten minutes and works
once. A proof the node keeps for that chat person SHALL make their membership count on that node. `/aven logout
<org>` SHALL delete it. On a node that has not joined the organisation the verb SHALL say that one of the node's
operators joins it first; on a node connected to no hub it SHALL say that a sign-in from a chat needs one.

#### Scenario: Sam's membership counts on the server

- **WHEN** the rule that gave the `shop` project's sessions the monitoring tool is taken back, Sam signs in on `server` with `/aven login bluefin`, and his session then calls the monitoring tool that Bluefin's staff may call
- **THEN** the call passes, because `server` can now prove that Sam is in `staff`

#### Scenario: Signing out

- **WHEN** Sam types `/aven logout bluefin`
- **THEN** his proof and his refresh token are deleted on `server`, and his next call that needed them is refused

### Requirement: A sign-in belongs to the chat person who started it

The node SHALL keep a sign-in for the chat person who started it when its code comes back once, within ten minutes,
and SHALL then tell that person alone who they are in the organisation. It SHALL NOT compare the address the
provider proved with any address the chat knows the person by.

#### Scenario: Another address in the organisation

- **WHEN** Sam is `sam@home.example` in `server`'s chat and signs in at Bluefin's provider as `sam@bluefin.example`
- **THEN** the sign-in is kept for Sam, and the chat tells him that he is `sam@bluefin.example` in Bluefin, and until when

#### Scenario: A chat that reports no e-mail

- **WHEN** Sam types `/aven login bluefin` in a Slack workspace whose app cannot read e-mail addresses
- **THEN** he gets his sign-in address as anybody else does

#### Scenario: Somebody else follows the address

- **WHEN** Sam forwards his sign-in address, and Mira completes it and goes on at the hub's page, which named `server`
- **THEN** `server` keeps her proof for Sam, and his chat tells him that he is `mira@bluefin.example` in Bluefin: the accepted risk R2, on an honest node

#### Scenario: Too late

- **WHEN** nobody completes the sign-in within ten minutes, or the bot restarted while it waited
- **THEN** nothing is kept, and a code that arrives later is dropped; a chat that still waits says that the sign-in ended and how to start again

#### Scenario: The same answer twice

- **WHEN** the code of one sign-in reaches the node a second time
- **THEN** nothing changes: a state works once

#### Scenario: Signing in as another account

- **WHEN** Sam, signed in to Bluefin as `sam@bluefin.example`, signs in again as `sam.admin@bluefin.example`
- **THEN** the node keeps the new sign-in for Sam in place of the earlier one

### Requirement: The machine's own chat is the machine's user

Where the chat signs in one local person and tells nobody apart (the local sign-in link, the loopback harness),
that person SHALL count in an organisation as the machine's user: whoever signed in at its command line or in that
chat, when exactly one person did. With several, that person SHALL count as nobody of the organisation, and the
chat SHALL say why.

#### Scenario: A new machine's chat

- **WHEN** Owen ran `aven login bluefin` on `vm`, and asks its agent in the web chat that `aven start` opened
- **THEN** his session's asks to other nodes name him and carry the proof of that sign-in

#### Scenario: Signing in from the local chat

- **WHEN** nobody is signed in to `bluefin` on `vm`, which holds it, and its local person signs in from the chat
- **THEN** the sign-in is kept as the machine's user's, the one `aven status` lists and the command line asks with

#### Scenario: Two people signed the node in

- **WHEN** Mira and Owen both ran `aven login bluefin` on `server`, and somebody asks in its local web chat
- **THEN** that session's asks name nobody of Bluefin, and `/aven login bluefin` there says why

### Requirement: Sign-ins stay on the node

The node SHALL keep each sign-in, its proof and its refresh token, in an owner-only file in the installation
directory, SHALL never export or log them, and SHALL send a proof only inside a sealed envelope, in its
organisation's name. A refresh token SHALL never leave the node.

#### Scenario: Export

- **WHEN** the node's operator exports the installation's configuration
- **THEN** neither `orgs.json` nor any sign-in file is in the export: a node rebuilt from its ops repository joins again

#### Scenario: Logs

- **WHEN** a sign-in succeeds, is renewed or fails
- **THEN** no line names a token; the line of a sign-in, of a renewal and of a failed renewal names the
  organisation, the person's e-mail and a fingerprint, and the line of a failed new sign-in names the organisation
  and why, since it proved nobody

### Requirement: A node renews its sign-ins before they end

Where the provider gave a refresh token, the node SHALL renew a sign-in once half its lifetime has passed, for as
long as the provider answers, keeping the first token and the newest. A renewal the provider refuses SHALL end
renewing, and the sign-in SHALL lapse at its end. For a sign-in made at its command line, the node SHALL tell its
operators when an hour is left without a renewal, and when it lapsed.

#### Scenario: A server stays signed in

- **WHEN** Mira's sign-in on `server` reaches six of its twelve hours and the provider answers the refresh
- **THEN** the proof keeps its first token, gains the new one, and lasts twelve hours from the new one

#### Scenario: A disabled account gets no new sign-in

- **WHEN** Bluefin disables Sam's account, and `server` tries to renew Sam's sign-in
- **THEN** the provider refuses, `server` stops renewing it, and the sign-in lapses at its end without any new one

#### Scenario: A rogue node renews too

- **WHEN** Sam signed in on `stray`, and Bluefin's provider lets refresh tokens live 30 days
- **THEN** `stray` keeps a proof of Sam that verifies for up to those 30 days: only the provider ends it sooner (Sam disabled, his tokens revoked), and no node keeps a clock of its own (R2)

#### Scenario: The organisation shortens its sign-ins

- **WHEN** Bluefin's next entry says 4 hours instead of 12, and `vm` holds a sign-in an hour old
- **THEN** on `vm` too it ends at four hours, as every node that holds that entry counts it, and is renewed from two

#### Scenario: The provider cannot be reached

- **WHEN** renewing fails because the provider does not answer
- **THEN** the node tries again with a growing delay, and its operators are told once when an hour of the sign-in is left

#### Scenario: A node with no alert channel

- **WHEN** `vm`, which runs only the web chat, has an hour of its sign-in left without a renewal
- **THEN** its log says so once, and `aven status` shows the sign-in as ending

### Requirement: A proof is believed only when bound, signed by the entry's provider and in time

A node SHALL accept a proof only when: each of its tokens carries exactly the issuer of the entry the node holds, an
audience that includes the entry's client id, and one same subject; each signature verifies under the provider's key;
the first token's `nonce` equals the commitment recomputed from the organisation's id, the presenting node's signing
key and the proof's random value; and its newest token was issued less than `signInHours` ago.

#### Scenario: Another provider

- **WHEN** a proof signed by `https://id.eve.example` is presented in Bluefin's name to `server`, whose entry of `bluefin` names `https://id.bluefin.example`
- **THEN** it is refused, whatever its claims say

#### Scenario: Another node presents it

- **WHEN** `stray` presents a proof that Sam made on `server`
- **THEN** it is refused, because the commitment recomputed from `stray`'s key differs

#### Scenario: Removal waits for the end

- **WHEN** Bluefin disabled Sam's account an hour after his newest token, whose own `exp` has passed, and the entry says 12 hours
- **THEN** the proof verifies until twelve hours after that token's issue time, and never after

#### Scenario: Clocks

- **WHEN** a token's issue time is three minutes ahead of the verifying node's clock, or ten minutes ahead
- **THEN** the first is accepted and the second refused

#### Scenario: Shapes the node refuses

- **WHEN** a token is signed with `alg: none` or a shared-secret algorithm, or its audience names several clients and its `azp` is not the entry's client id
- **THEN** the proof is refused

### Requirement: A proof names one person and their groups

A verified proof SHALL name its person by the e-mail in its newest token, lower-cased; a token without an e-mail, or
with one marked unverified, SHALL be refused. The person's groups SHALL be the values of the entry's groups claim in
that token, or none when the claim is absent. A token that says its groups are elsewhere (a groups overage) SHALL be
refused, with a sentence that says so.

#### Scenario: Groups in the token

- **WHEN** Bluefin's entry names `cognito:groups` and the token carries `"cognito:groups": ["staff", "support"]` and `"email": "Sam@Bluefin.example"`
- **THEN** the person is `sam@bluefin.example`, in `staff` and `support`

#### Scenario: Too many groups for the token

- **WHEN** the token has no groups claim and names the groups' place in `_claim_names` instead
- **THEN** the proof is refused, and the sentence says to give the client only the groups assigned to it

#### Scenario: No groups claim

- **WHEN** the token carries a verified e-mail and no groups claim
- **THEN** the person is a member in no group, and the sign-in tells the person that the token carries no `groups`

### Requirement: The provider's keys come from the entry's issuer

A node SHALL read the provider's discovery document under the issuer of the entry it holds and its signing keys only
on that issuer's origin, following no redirect, and SHALL refuse a discovery document whose `issuer` is not exactly
the entry's. It SHALL keep the keys by key id, read them again at least hourly, and on an unknown key id at most once
per five minutes.

#### Scenario: The provider rotates its keys

- **WHEN** Bluefin's provider starts signing with a new key id
- **THEN** the node reads the keys again once and verifies the new tokens; a proof whose first token was signed with a key the provider no longer lists fails, and its node signs in again

#### Scenario: Made-up key ids

- **WHEN** a node presents twenty proofs with key ids the provider never had, within a minute
- **THEN** the verifier reads the provider's keys once, and refuses all twenty

#### Scenario: A discovery document for another issuer

- **WHEN** `https://id.bluefin.example/.well-known/openid-configuration` says its issuer is `https://id.bluefin.example/tenant`
- **THEN** the node refuses the document and names both values

### Requirement: Off unless the node holds an organisation

A node whose rules (`rules`) are off SHALL read no sign-in, count no organisation, offer no `login` or `logout` verb
in the chat, show no organisation on its Home tab and send the hub the frames it sends today. Joining and creating
SHALL be refused, with nothing written, while the rules are off. An organisation with no other member and no provider
SHALL be named neither on the Home tab nor by a `login` verb.

#### Scenario: No organisation

- **WHEN** an installation without `orgs.json` and without `RULES=1` starts, reloads, and takes `/aven login bluefin` in a project channel
- **THEN** the message is a question to the agent, as today, and every recorded chat call is unchanged

#### Scenario: Rules off

- **WHEN** `RULES` is unset and Owen runs `aven org join` on `vm` with its admission to `bluefin`
- **THEN** it refuses, naming `RULES=1`, and `vm` holds no organisation

#### Scenario: Rules on, no organisation yet

- **WHEN** `vm` has `RULES=1`, held no organisation before this start, and Owen, one of its operators, opens its web chat
- **THEN** `vm` holds its own organisation, made at this start, the chat is as before but for "Add organisation" and "Nodes", which only the node's operators see, and no Home line or `login` verb names the organisation while it has no other member and no provider

#### Scenario: Rules turned off later

- **WHEN** `vm` holds `bluefin` and restarts with `RULES` unset
- **THEN** it counts no organisation and says so once in its log; nothing is deleted, and with `RULES=1` again the context and its rules are as they were

### Requirement: Member nodes and proven groups

A node SHALL count another as a member node of an organisation it holds from an admission that node presented which
verifies under the pinned key and names both the name the envelope came from and the key that signed it, while the
entry it holds does not name that key as removed. It SHALL refuse every ask there from any other node, and prove a
person a member, in the proof's groups, only from a valid proof of that person on the ask at hand, keeping no fact
about a person between asks.

#### Scenario: A new machine is a member node

- **WHEN** Owen joined `vm` to `bluefin` with its admission, `vm` presented it to `server` and `laptop`, and Owen then signed in on `vm`
- **THEN** both count `vm` as a member node of `bluefin` from its admission, and prove Owen's groups for each ask from `vm` that carries his proof

#### Scenario: Another node's admission

- **WHEN** `stray` presents `vm`'s admission in an envelope signed with `stray`'s own key
- **THEN** `server` does not count `stray` as a member node: the admission names another key

#### Scenario: Another node's name

- **WHEN** the hub gives `stray`, a member node of `bluefin`, the name `server`, and `vm` gets an envelope from `server` with the admission and the signature of `stray`
- **THEN** `vm` does not count it as `server`: the organisation admitted that key under the name `stray`

#### Scenario: An admission of another organisation of the same name

- **WHEN** `stray` presents to `server` an admission to Eve's organisation named `bluefin`
- **THEN** it does not verify under the key `server` pinned for `bluefin`, and `server` does not count `stray` as a member node

#### Scenario: A removed node keeps asking

- **WHEN** `server` holds an entry that names `stray`'s key as removed, and `stray` asks it in Sam's name with a valid proof of Sam
- **THEN** `server` refuses the ask, whatever proof it carries

#### Scenario: A proof from a node that is no member node

- **WHEN** `stray`, which holds no admission to `bluefin`, asks `server` in Sam's name with a valid proof of Sam
- **THEN** `server` refuses the ask

#### Scenario: After signing out

- **WHEN** Sam typed `/aven logout bluefin` on `server`, and a session of his there then asks `laptop`
- **THEN** the ask carries no proof of Sam, and `laptop` proves nothing about him, whatever it verified a minute before

#### Scenario: A phished sign-in proves one person

- **WHEN** Sam signed in on `stray`, a member node of `bluefin`, and `stray` then asks `server` once in Sam's name and once in Mira's
- **THEN** `server` proves Sam's groups for the first ask and nothing for the second

#### Scenario: A member in no group

- **WHEN** Owen's rule on `server` lets `bluefin:mira@bluefin.example` watch his session, and Mira asks from `laptop` with a proof that names no group
- **THEN** `server` proves Mira a member and lets her watch while that proof is valid, and refuses her once it ended

#### Scenario: A sign-in ends and the node stays a member

- **WHEN** every sign-in on `vm` in `bluefin` has ended
- **THEN** `server` still counts `vm` as a member node, and proves nobody of Bluefin on its asks until somebody signs in on `vm` again

### Requirement: An installation with the rules has an own organisation

A node with `RULES=1` SHALL take as its own the organisation `DEFAULT_ORG` names, which it SHALL hold, else the one
it marked own. A node that holds none and has no `DEFAULT_ORG` SHALL create its own at start, named `INSTALLATION_ID`,
and mark it. A node that holds others and has no `DEFAULT_ORG` SHALL have none.

#### Scenario: The first start

- **WHEN** `vm` starts with `RULES=1`, `INSTALLATION_ID=vm`, no `DEFAULT_ORG` and no organisation
- **THEN** it creates the organisation `vm`, keeps its key, marks it own, says so in one boot line, and the next start creates nothing and keeps `vm` as its own

#### Scenario: An installation that already holds one

- **WHEN** `vm` holds `harbor`, which `laptop` created and admitted it into, and starts with no `DEFAULT_ORG`
- **THEN** it creates nothing, has no own organisation, its projects without the field stay local, and one boot line names `DEFAULT_ORG`

#### Scenario: Switched over

- **WHEN** `vm`'s operator sets `DEFAULT_ORG=harbor` and restarts it
- **THEN** `harbor` is `vm`'s own organisation, and the boot log names every rule, plug and conversation the move of its projects without the field widens or ends

#### Scenario: A name it does not hold

- **WHEN** `vm` starts with `DEFAULT_ORG=bluefin` and does not hold `bluefin`
- **THEN** the start stops, naming the organisations `vm` holds, and nothing is created

#### Scenario: A node that cannot create

- **WHEN** `vm` holds no organisation, has no `DEFAULT_ORG`, and its `INSTALLATION_ID` is unset (`local`), or it has no key file
- **THEN** it starts with no own organisation, as a node that holds none does today, and one boot line says how to get one

#### Scenario: Before switching over

- **WHEN** `vm` holds `harbor` and has no `DEFAULT_ORG`
- **THEN** each start prints what `DEFAULT_ORG=harbor` would change: the rules, plugs and conversations it would widen or end

### Requirement: The own organisation is not left

`aven org leave` SHALL refuse the node's own organisation, saying that `DEFAULT_ORG` names another to change it.

#### Scenario: Leaving the own one

- **WHEN** Owen runs `aven org leave vm` on `vm`, whose own organisation it is
- **THEN** it is refused, and `vm` still holds `vm`

### Requirement: A project without the field is checked by the field at load

Where a requirement speaks of a project of no organisation, or a local project, about what the registry's load checks
(another node's tool, a memory's organisation, a plug from the chat), it SHALL mean a project without the
`organisation` field; at run time such a project SHALL be in the node's own organisation where there is one.

#### Scenario: Another organisation's memory

- **WHEN** `notes` names no organisation on `vm`, whose own organisation is `bluefin`, and plugs `memory-harborsite`, a project of `harbor`
- **THEN** the configuration loads, as today, and each call of that memory from `notes` is refused
