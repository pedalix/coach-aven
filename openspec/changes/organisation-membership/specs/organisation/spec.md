## Purpose

Who a person is to a node: the entry that names an organisation's identity provider, how a node joins an
organisation and pins that provider, how a person signs in on a node with a proof bound to the node's key, and how
any node verifies such a proof. The hub's directory helps a newcomer find a provider and decides nothing else.

## ADDED Requirements

### Requirement: An organisation's entry names its provider

An organisation's entry SHALL have the fields `name` (`[a-z0-9-]{1,32}`), `issuer` (an `https://` URL without user, query or
fragment), `clientId`, `operators` (one group value), and optionally `groupsClaim` (default `groups`) and
`signInHours` (a whole number from 1 to 24, default 12), and no other. An entry with a missing field, an unknown
field or a bad value SHALL be refused with one sentence that names the field.

#### Scenario: A complete entry

- **WHEN** `{"name": "bluefin", "issuer": "https://id.bluefin.example", "clientId": "aven-nodes", "operators": "aven-operators"}` is read
- **THEN** it is accepted, with `groupsClaim` `groups` and `signInHours` 12

#### Scenario: A misspelt field

- **WHEN** an entry carries `"operator": "aven-operators"` instead of `operators`
- **THEN** it is refused, and the sentence names `operator` as unknown and `operators` as missing

#### Scenario: An issuer without TLS

- **WHEN** an entry's issuer is `http://id.bluefin.example`
- **THEN** it is refused, and the sentence names `issuer`

### Requirement: An organisation's name is not a word of the rules

Entry validation SHALL refuse the names `slack`, `teams`, `web`, `mcp`, `nodes`, `tool`, `session`, `project`,
`context` and `node`, the first words of a rule's text form, with a sentence that says so.

#### Scenario: A name the rules already use

- **WHEN** an entry is named `session`
- **THEN** it is refused, and the sentence says that `session` begins a rule's text form, where `session:<id>` names a session

### Requirement: An organisation's id comes from its entry

An organisation's id SHALL be the unpadded base64url SHA-256 of its whole entry: the line `coach-aven-org/1`, then
its six values, defaults filled in, one per line, in the order name, issuer, clientId, operators, groupsClaim,
signInHours. Every node SHALL compute it from its pinned entry. Where nodes name an organisation to each other or
in the hub's lists, they SHALL use its id in place of its name.

#### Scenario: One name, two providers

- **WHEN** `hub.example` holds `bluefin` with the issuer `https://id.bluefin.example`, another hub holds `bluefin` with `https://id.eve.example`, and both name the client id `aven-nodes`
- **THEN** the two entries have different ids

#### Scenario: The directory and the file agree

- **WHEN** `laptop` pinned `bluefin` from `hub.example`, and `vm` pinned it from Bluefin's own entry file with the same six values
- **THEN** both compute the same id

#### Scenario: A directory that changes the groups claim

- **WHEN** a directory gives `vm` Bluefin's issuer and client id with the `groupsClaim` `roles`, where Bluefin's own entry says `groups`
- **THEN** `vm` computes another id than Bluefin's nodes, and is not one of them

#### Scenario: A changed entry is another organisation

- **WHEN** Bluefin changes its entry's `signInHours` from 12 to 4
- **THEN** the nodes that pin the new entry are an organisation of their own; a node moves there by leaving and joining, and its rules about Bluefin are written again

### Requirement: The hub's directory serves the entries its operator wrote

The hub SHALL answer `GET /orgs/<name>`, without authentication, with the entry its configuration holds under that
name, and with 404 for any other name. It SHALL NOT list names, and no request SHALL add or change an entry. An entry
in the configuration that is not a valid entry SHALL make the whole configuration invalid.

#### Scenario: A known organisation

- **WHEN** `HUB_CONFIG` holds `orgs.bluefin` and a node asks `GET https://hub.example/orgs/bluefin`
- **THEN** the hub answers that entry as JSON

#### Scenario: Nothing to list

- **WHEN** someone asks `GET /orgs/harbor`, which the configuration does not hold, or `GET /orgs/`
- **THEN** the hub answers 404 to both, with the same body

#### Scenario: Organisations are not installations

- **WHEN** an installation holds the hub name `bluefin` and the configuration holds no organisation `bluefin`
- **THEN** `GET /orgs/bluefin` answers 404, and the installation keeps connecting as before

#### Scenario: A bad entry

- **WHEN** the configuration's `orgs.bluefin` has an `http` issuer
- **THEN** the hub admits no connection, logs an error that names the entry, and its health check fails, as for any configuration that does not parse

### Requirement: A node joins an organisation by its own operator's act

A node SHALL join an organisation only by an act of its own operator: at its command line, with or without a
running bot, or in its web chat. Before the sign-in it SHALL show every field of the entry, its id and where it
came from. It SHALL pin the entry in `orgs.json`, with the time, only after the sign-in's proof verified against
that entry; a sign-in that fails or is abandoned SHALL leave no pin. Joining SHALL write no rule.

#### Scenario: A new machine

- **WHEN** Owen joins `vm` to `bluefin` at `vm`'s command line, using the directory of `hub.example`
- **THEN** `vm` shows the entry's six fields, its id and "from hub.example" before the browser opens, and pins the entry once the proof of Owen's sign-in verified

#### Scenario: Before the bot ever ran

- **WHEN** Owen joins `vm` to `bluefin` before its bot was started for the first time
- **THEN** the sign-in and the pin are written, and the bot reads them at its first start; a bot that runs is told to read them again

#### Scenario: Not by anybody else

- **WHEN** Sam, who is not an operator of `vm`, asks its bot in a chat to join `bluefin`
- **THEN** nothing is joined, and the answer says that one of the node's operators joins, at its command line or in its web chat

#### Scenario: Not from Slack or Teams

- **WHEN** Owen, an operator of `server`, asks its bot in Slack to join `bluefin`
- **THEN** nothing is joined, and the answer names the two places where he can: the node's command line and its web chat

#### Scenario: A sign-in that does not verify

- **WHEN** the token that comes back names another issuer than the entry shown, or nobody completes the sign-in within ten minutes
- **THEN** `orgs.json` is unchanged and no sign-in is kept

### Requirement: A node's operator joins an organisation in its web chat

In the node's web chat, one of the node's named operators SHALL be able to join an organisation by its name in the
directory of the node's hub. The chat SHALL show the entry's fields, its id and its source, and SHALL give the
provider's address only after the operator confirmed that entry. The sign-in kept SHALL be that operator's own, so
that joining signs them in.

#### Scenario: A server without a browser

- **WHEN** Owen, an operator of `server`, presses "Add organisation" in its web chat on his phone, types `bluefin`, confirms the entry shown, signs in at Bluefin's provider and goes on at the hub's page
- **THEN** `server` pins the entry once the proof of his sign-in verified, its navigation lists `bluefin`, and Owen is signed in there without a second sign-in

#### Scenario: The entry confirmed is the entry pinned

- **WHEN** the directory serves another entry for `bluefin` after Owen was shown one and before he confirmed it
- **THEN** the sign-in is made against the entry he was shown, and no other entry is pinned

#### Scenario: Nobody but an operator

- **WHEN** Sam, who may use `server`'s web chat and is not one of its operators, opens it
- **THEN** the chat offers him no way to join, and a request he sends by hand is refused in one sentence that says who can

#### Scenario: Rules are off

- **WHEN** `RULES` is unset on `server`
- **THEN** its web chat offers no way to join, as its command line refuses to

#### Scenario: A node on no hub

- **WHEN** an operator presses "Add organisation" on a node that is connected to no hub
- **THEN** the chat says that a name is read from a hub's directory, and that this node joins from the organisation's entry file at its command line

#### Scenario: The operator's address in the organisation is another one

- **WHEN** Owen is `owen@home.example` in `server`'s web chat and signs in at Bluefin's provider as `owen@bluefin.example`
- **THEN** the join completes, the pin names `owen@bluefin.example` as the person who joined, and in Bluefin's context Owen acts as `owen@bluefin.example`

### Requirement: A pin is final

A node that holds a context SHALL refuse to join that organisation again. Every later sign-in, renewal and
verification in that organisation SHALL use the pinned entry, and the node SHALL NOT ask any directory about that
name again. Only leaving SHALL remove a pin.

#### Scenario: The directory changes later

- **WHEN** `hub.example`'s entry for `bluefin` comes to name `https://id.eve.example` after `laptop` pinned `https://id.bluefin.example`, and Owen signs in on `laptop` again
- **THEN** the sign-in goes to `https://id.bluefin.example`, and no request reaches the directory

#### Scenario: Joining again

- **WHEN** Owen asks `laptop`, which holds `bluefin`, to join `bluefin`
- **THEN** it is refused with a sentence that names the pinned issuer, and nothing changes

### Requirement: An organisation can be connected directly

The node's operator SHALL be able to join with the entry itself, from a file, instead of a name to look up. The
node SHALL validate, show and pin that entry exactly as one from a directory, and SHALL NOT contact any hub to
join.

#### Scenario: A lying directory is not asked

- **WHEN** `hub.example`'s directory names `https://id.eve.example` for `bluefin`, and Owen joins `vm` with Bluefin's own entry file
- **THEN** `vm` pins `https://id.bluefin.example`, its proofs verify on `server`, and the directory saw no request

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
it SHALL be local. The load SHALL refuse a value that is not one organisation name. A project that names an
organisation the node has not joined SHALL load, and the boot log SHALL say so once.

#### Scenario: A project of the organisation

- **WHEN** `caldora` says `"organisation": "bluefin"` and `laptop` holds `bluefin`
- **THEN** `caldora` belongs to `laptop`'s Bluefin context

#### Scenario: A list is refused

- **WHEN** a project says `"organisation": ["bluefin", "harbor"]`
- **THEN** the load fails with a sentence that names the project and the field

#### Scenario: Not joined yet

- **WHEN** `shop` says `"organisation": "bluefin"` on a node that has not joined `bluefin`
- **THEN** the configuration loads, the boot log names `shop` and `bluefin` once, and no proof of `bluefin` is believed there

### Requirement: Leaving ends the context

Only the node's own operator SHALL take a node out of an organisation, at its command line, with or without a
running bot; no chat verb and no ask from another node SHALL do it. The node SHALL delete its sign-ins there, then
the pin. A project that names the organisation SHALL stay as it is and SHALL be reported as not joined. What becomes
of the rules that named the organisation is the rules' own (`rules`).

#### Scenario: Leaving and joining again

- **WHEN** Owen runs `aven logout harbor` on `laptop`, and later joins `harbor` again
- **THEN** the second join shows the entry afresh and pins it with a new time, so no rule written during the first stay counts

#### Scenario: Only the node's operator

- **WHEN** Sam types `/aven logout bluefin` in `server`'s chat, and Mira, of Bluefin's operators group, asks from `laptop` to take `server` out of `bluefin`
- **THEN** Sam's own chat sign-in is deleted and nothing else, Mira's ask is refused, and `server` still holds `bluefin`

#### Scenario: An interrupted leave

- **WHEN** the node stops after deleting the sign-ins and before deleting the pin
- **THEN** the node still holds `harbor`, with nobody signed in, and leaving again completes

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

A sign-in SHALL ask the provider to authenticate the person anew (`prompt=login` and `max_age=0`). A proof SHALL
count, on the node that keeps it and on every node that verifies it, only when its first token's `auth_time` is at
most five minutes before its `iat` and its newest token names the same `auth_time`.

#### Scenario: A provider that reuses its session

- **WHEN** the token that comes back names an `auth_time` an hour before its `iat`, or none
- **THEN** `vm` keeps nothing, and says that the provider did not sign the person in anew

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

- **WHEN** Bluefin registered `http://localhost:8735/signin` and `https://hub.example/signin` with its provider once, and a new node `vm2` on `hub.example` joins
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
- **THEN** nothing is kept or pinned, and a code that arrives later is dropped; a chat that still waits says that the sign-in ended and how to start again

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

#### Scenario: Joined in the local chat itself

- **WHEN** Owen joined `vm` to `bluefin` with "Add organisation" in the web chat that `aven start` opened, and then asks its agent there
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

#### Scenario: The provider cannot be reached

- **WHEN** renewing fails because the provider does not answer
- **THEN** the node tries again with a growing delay, and its operators are told once when an hour of the sign-in is left

#### Scenario: A node with no alert channel

- **WHEN** `vm`, which runs only the web chat, has an hour of its sign-in left without a renewal
- **THEN** its log says so once, and `aven status` shows the sign-in as ending

### Requirement: A proof is believed only when bound, signed by the pinned provider and in time

A node SHALL accept a proof only when: each of its tokens carries the pinned entry's issuer exactly, an audience
that includes the entry's client id, and one same subject; each signature verifies under the provider's key; the first
token's `nonce` equals the commitment recomputed from the organisation's id, the presenting node's signing key and
the proof's random value; and its newest token was issued less than `signInHours` ago.

#### Scenario: Another provider

- **WHEN** a proof signed by `https://id.eve.example` is presented in Bluefin's name to `server`, which pinned `https://id.bluefin.example`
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

### Requirement: The provider's keys come from the pinned issuer

A node SHALL read the provider's discovery document under the pinned entry's issuer and its signing keys only
on that issuer's origin, following no redirect, and SHALL refuse a discovery document whose `issuer` is not exactly the entry's. It SHALL keep the keys by key id, read
them again at least hourly, and on an unknown key id at most once per five minutes.

#### Scenario: The provider rotates its keys

- **WHEN** Bluefin's provider starts signing with a new key id
- **THEN** the node reads the keys again once and verifies the new tokens; a proof whose first token was signed with a key the provider no longer lists fails, and its node signs in again

#### Scenario: Made-up key ids

- **WHEN** a node presents twenty proofs with key ids the provider never had, within a minute
- **THEN** the verifier reads the provider's keys once, and refuses all twenty

#### Scenario: A discovery document for another issuer

- **WHEN** `https://id.bluefin.example/.well-known/openid-configuration` says its issuer is `https://id.bluefin.example/tenant`
- **THEN** the node refuses the entry and names both values

### Requirement: Off unless the node holds an organisation

A node that holds no organisation, or whose rules (`rules`) are off, SHALL read no sign-in, count no organisation,
offer no `login` or `logout` verb in the chat, show no organisation on its Home tab and send the hub the frames it
sends today. Joining SHALL be refused, with nothing written, while the rules are off.

#### Scenario: No organisation

- **WHEN** an installation without `orgs.json` starts, reloads, and takes `/aven login bluefin` in a project channel
- **THEN** the message is a question to the agent, as today, and every recorded chat call is unchanged

#### Scenario: Rules off

- **WHEN** `RULES` is unset and Owen runs `aven login bluefin` on `vm`
- **THEN** it refuses before a browser opens, naming `RULES=1`, and `vm` holds no organisation

#### Scenario: Rules on, no organisation yet

- **WHEN** `vm` has `RULES=1`, holds no organisation, and Owen, one of its operators, opens its web chat
- **THEN** the chat is as before but for "Add organisation" in its navigation, which only the node's operators see

#### Scenario: Rules turned off later

- **WHEN** `vm` holds `bluefin` and restarts with `RULES` unset
- **THEN** it counts no organisation and says so once in its log; nothing is deleted, and with `RULES=1` again the context and its rules are as they were

### Requirement: Member nodes and proven groups

For each organisation it holds, a node SHALL count another node as a member node from a valid proof that node
presented, until that proof ends. It SHALL prove a person a member, in the proof's groups and whatever those are,
only from a valid proof of that person that the ask at hand carries, and SHALL keep no fact about a person between
asks. In an organisation it holds no pin for, a node SHALL prove nothing.

#### Scenario: A new machine is a member node

- **WHEN** Owen joined `vm` to `bluefin` and `vm` presented his proof to `server` and `laptop`
- **THEN** both count `vm` as a member node of `bluefin`, and prove Owen's groups for each ask from `vm` that carries his proof

#### Scenario: After signing out

- **WHEN** Sam typed `/aven logout bluefin` on `server`, and a session of his there then asks `laptop`
- **THEN** the ask carries no proof of Sam, and `laptop` proves nothing about him, whatever it verified a minute before

#### Scenario: A phished sign-in proves one person

- **WHEN** Sam signed in on `stray`, and `stray` then asks `server` once in Sam's name and once in Mira's
- **THEN** `server` proves Sam's groups for the first ask and nothing for the second

#### Scenario: A member in no group

- **WHEN** Owen's rule on `server` lets `bluefin:mira@bluefin.example` watch his session, and Mira asks from `laptop` with a proof that names no group
- **THEN** `server` proves Mira a member and lets her watch while that proof is valid, and refuses her once it ended

#### Scenario: A lapsed node

- **WHEN** every sign-in on `vm` in `bluefin` has ended
- **THEN** `server` no longer counts `vm` as a member node, and refuses its asks in Bluefin's name until somebody signs in on `vm` again
