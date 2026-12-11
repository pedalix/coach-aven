# Spec Delta

## Purpose

How a machine becomes a node of an organisation, how the nodes of one organisation find and
recognise each other through the hub, and how an ask and its answer travel between them: one
sealed envelope, acted on once, only for a member node, only by the node that has the thing.

## ADDED Requirements

### Requirement: `aven` is the command line under a second name

`aven` and `orch` SHALL be one program: every existing command SHALL work under either name.
`aven` SHALL add `login`, `start`, `status` and `logout`. `aven start [slack|teams|web]` SHALL run
the bot as `orch <driver>` does, and as `orch web` when no driver is named.

#### Scenario: An existing command

- **WHEN** the node's operator runs `aven routines list` in an installation directory
- **THEN** it prints what `orch routines list` prints there

#### Scenario: Starting without a driver

- **WHEN** Owen runs `aven start` on `vm`
- **THEN** the bot starts with the web chat, as `orch web` would

### Requirement: `aven login` puts a machine on a hub

When the node holds no hub name and `--hub` is given, `aven login` SHALL first claim a name at that
hub with a new key: `--name`, else the installation's own name, else the host name. It SHALL then
write the key file and put the name, the hub and the key file's path in the installation's
settings. It SHALL claim and write nothing when the name is taken or the join would be refused
(`organisation`), and SHALL NOT connect to the hub as the node while its bot holds that connection.

#### Scenario: A fresh machine

- **WHEN** Owen runs `aven login bluefin --hub wss://hub.example` on `vm`, which has `RULES=1` and no
  hub settings
- **THEN** the hub holds the name `vm` for the new key, and the installation's settings name `vm`,
  the hub and the key file, readable by its owner only, before the sign-in starts

#### Scenario: Rules off

- **WHEN** `RULES` is unset on `vm` and Owen runs `aven login bluefin --hub wss://hub.example`
- **THEN** the command refuses as `organisation` says, naming `RULES=1`, before any name is claimed,
  and writes nothing

#### Scenario: A name already taken

- **WHEN** another installation holds `vm` on that hub
- **THEN** the command writes nothing, starts no sign-in, and asks for another name with `--name`

#### Scenario: An installation with its own name

- **WHEN** `laptop`'s settings name it `laptop` (`INSTALLATION_ID`) and Owen runs
  `aven login bluefin --hub wss://hub.example` there, on a machine whose host name is another
- **THEN** the name claimed is `laptop`; and with `--name vm` nothing is claimed or written, and the
  command says that the node is named `laptop`: a claim never renames an installation

#### Scenario: A closed hub

- **WHEN** the hub claims no new names
- **THEN** the command prints the entry its operator can reserve for the node's key, keeps that
  key, writes no hub name and starts no sign-in

#### Scenario: A bot already running on the hub

- **WHEN** Mira runs `aven login bluefin` on `server` while its bot is connected to the hub
- **THEN** the bot's connection is not replaced, and the bot lists itself for `bluefin` without a
  restart

#### Scenario: No hub at all

- **WHEN** Owen runs `aven login bluefin --entry bluefin.json` on a machine with no hub settings
  and no `--hub`
- **THEN** the node joins `bluefin`, its key is written for its sign-ins, and `aven status` says
  that it is listed on no hub

### Requirement: `aven login` joins an organisation or adds a sign-in

`aven login <organisation>` SHALL join the organisation when the node does not hold it, asking the
node's operator to confirm the entry shown before the sign-in, and SHALL add the person's
sign-in when the node holds it. With `--entry <file>` it SHALL take the entry from the file, and refuse one
that names another organisation. It SHALL print the organisation, the person signed in and when
that sign-in ends, and exit non-zero when nothing was joined or added.

#### Scenario: Joining

- **WHEN** Owen runs `aven login bluefin` on `vm`, confirms the entry and signs in in his browser
- **THEN** the command prints `bluefin`, `owen@bluefin.example` and the end of the sign-in

#### Scenario: The entry is not confirmed

- **WHEN** Owen answers no to the entry shown for `bluefin`
- **THEN** no sign-in starts, the node does not hold `bluefin`, and the command exits non-zero

#### Scenario: The entry in a file

- **WHEN** Owen runs `aven login bluefin --entry bluefin.json`
- **THEN** the hub's directory is not asked, and the entry from the file is the one shown

#### Scenario: A file for another organisation

- **WHEN** Owen runs `aven login bluefin --entry harbor.json`
- **THEN** the command refuses the file, joins nothing and exits non-zero

#### Scenario: Abandoned in the browser

- **WHEN** the person closes the browser before the provider confirms them
- **THEN** the command exits non-zero, and the node does not hold `bluefin`

#### Scenario: A node that already holds the organisation

- **WHEN** Mira runs `aven login bluefin` on `server`, which holds `bluefin`
- **THEN** no entry is shown, and her sign-in is added to the node's sign-ins in `bluefin`

### Requirement: Joining and leaving need no running bot

`aven login` and `aven logout` SHALL work whether or not the node's bot runs. A bot that runs SHALL be told to read
the node's organisations again, and SHALL then list itself or withdraw its listing without a restart. A bot that
does not run SHALL read them when it starts.

#### Scenario: Before the first start

- **WHEN** Owen runs `aven login bluefin --hub wss://hub.example` on `vm`, where `RULES=1` is set and no bot ever
  ran, and then `aven start`
- **THEN** the join is complete before the bot starts, and the bot lists `vm` under Bluefin's id at its first
  connection

#### Scenario: A browser on another machine, the bot running

- **WHEN** Mira runs `aven login bluefin` on `server` over a terminal, signs in on her phone, and `server`'s bot
  holds the node's connection to the hub
- **THEN** the bot hands the code that arrives to the waiting command and to nothing else, and the command
  completes the sign-in with its own verifier

### Requirement: `aven status` shows the node's organisations

`aven status` SHALL print, for each organisation the node holds: its id, the people signed in on
this node and when each sign-in ends, and every node of its table of nodes in that organisation
(the nodes that proved themselves to it) with whether it is a member node and until when. It SHALL read the installation's files only, whether or not the bot
runs.

#### Scenario: A member node whose proof ended

- **WHEN** the last proof `server` verified for `laptop` ended an hour ago
- **THEN** `aven status` on `server` lists `laptop` under `bluefin` as no member node since that time

#### Scenario: No organisation

- **WHEN** a node holds no organisation
- **THEN** `aven status` says so and exits with status 0

### Requirement: `aven logout` takes the node out of an organisation

`aven logout <organisation>` SHALL make the node leave the organisation (`organisation`), and
withdraw the node's listing there. The other nodes SHALL count it as a member node no longer
than the end of the last of its proofs they verified.

#### Scenario: Leaving

- **WHEN** Owen runs `aven logout bluefin` on `vm`
- **THEN** `vm` no longer holds `bluefin`, its rules that name `bluefin` count no more, the hub's
  list for Bluefin's id no longer names `vm` once its bot is connected, and `server` refuses `vm`'s
  asks once the proof it last verified for `vm` has ended

#### Scenario: Joining again

- **WHEN** Owen runs `aven login bluefin` on `vm` after logging out
- **THEN** the entry is shown afresh, as at the first join

### Requirement: A node lists itself for each organisation it holds

A node connected to the hub SHALL list itself, with its name and public keys, under the id of each
organisation it holds. The hub SHALL keep a listing, with the time it was first made, until the
node withdraws it or loses its name, and SHALL send the list of an organisation id to each
connected node listed there, at once and on every change, and to no other installation.

#### Scenario: A second node

- **WHEN** `server` is listed under Bluefin's id and `vm` lists itself there
- **THEN** `vm` and `server` each receive a list naming `server` and `vm`, each with its keys and
  its time

#### Scenario: A stranger

- **WHEN** an installation that is not listed under Bluefin's id is connected
- **THEN** it receives no list that names `server` or `vm`

#### Scenario: Two organisations at one provider

- **WHEN** `bluefin` and `harbor` use the same provider and client, `server` is listed under
  Bluefin's id and `stray` under Harbor's
- **THEN** neither is listed to the other

#### Scenario: A newcomer a lying directory misled

- **WHEN** `vm` pinned an entry for the name `bluefin` with another provider
- **THEN** it is listed under that entry's id, and neither `server` nor `laptop` is listed to it,
  nor it to them

#### Scenario: What the hub keeps

- **WHEN** the hub's storage is read while `server` and `vm` are listed
- **THEN** its listings hold their names, the organisation ids, their public keys and the times,
  and no proof, person, group or ask

#### Scenario: A node in no organisation

- **WHEN** an installation that holds no organisation connects to the hub
- **THEN** it sends the hub exactly the frames it sends today

### Requirement: A listed node is heard only in its organisation

A node SHALL open envelopes from a node listed under the id of one of its organisations with the
keys of its listing, add that node to its allow list at the hub, and hear it only for asks made in
that organisation. Being listed SHALL NOT make a node a member node.

#### Scenario: Outside the organisation's asks

- **WHEN** `stray` is listed under Bluefin's id and sends `server` an agent message made in no
  organisation
- **THEN** `server` drops it and starts no turn

#### Scenario: Another key under a listed name

- **WHEN** an envelope from `vm` is signed with a key that is neither in `vm`'s listing nor the one
  `vm` proved
- **THEN** the receiver discards it as a bad signature

### Requirement: A newcomer introduces itself to the nodes listed before it

A node SHALL send its proof to a node that is not a member node to it only in an introduction, an
ask that asks nothing: to a node listed before it, each time the hub shows that node online; and to
a node it once counted as a member node in that organisation, before it sends that node an ask.

#### Scenario: A new machine introduces itself

- **WHEN** `vm` lists itself under Bluefin's id and the hub shows `server` online
- **THEN** `vm` introduces itself to `server`, `server` answers with its own proof, and each
  counts the other as a member node

#### Scenario: Listed later

- **WHEN** `stray` lists itself under Bluefin's id after `server` did
- **THEN** `server` never sends `stray` its proof

#### Scenario: An introduction that ran out at the hub

- **WHEN** `server` comes back online after `vm`'s introduction to it passed its deadline
- **THEN** `vm`, which has not verified `server`, introduces itself again

#### Scenario: A pair that fell silent

- **WHEN** `vm` and `server` exchanged nothing for longer than a sign-in lasts, and Owen on `vm` then
  asks `server/shop`
- **THEN** `vm` first introduces itself to `server`, `server` answers with its proof, and the ask follows

#### Scenario: A renewed sign-in

- **WHEN** `vm` renews its sign-in in `bluefin`
- **THEN** it sends nothing for that: its next ask or answer carries the renewed proof

### Requirement: A node is a member node while its proof verifies

A node SHALL count another as a member node of an organisation from an envelope whose proof verifies
against the entry it pinned for that organisation, is bound to the key that signed the envelope,
and has not ended; and only until it ends. It SHALL then use that key and the box key the envelope
carried, whatever a listing says later. It SHALL answer a member node's introduction with its own
proof.

#### Scenario: A proof under another entry

- **WHEN** `stray` is listed under Bluefin's id and introduces itself with a proof from a provider
  that is not the one in the entry `server` pinned for `bluefin`
- **THEN** `server` does not count `stray` as a member node and answers without its own proof

#### Scenario: A proof copied from another node

- **WHEN** an envelope from `stray` carries a proof bound to `laptop`'s key
- **THEN** the receiver does not count `stray` as a member node

#### Scenario: A hub that swaps a member node's keys

- **WHEN** the hub's list gives `server` new keys while `server` is a member node to `vm`
- **THEN** `vm` keeps sealing to the box key `server` proved, until an envelope signed with the key
  it keeps for `server` carries another

#### Scenario: A proof that ended

- **WHEN** the last proof `server` verified for `vm` ends and no newer one has arrived
- **THEN** `server` no longer counts `vm` as a member node

### Requirement: A name keeps the key it was first proved with

A node SHALL keep the signing key with which it first counted a name as a member node, beyond the
end of that proof and beyond leaving the organisation. Under a kept name it SHALL count no other
key as that node: an envelope signed with another SHALL be dropped, and the node's operators told
once. Only keys pinned for the name in `hub.peers.json` SHALL replace a kept key.

#### Scenario: A member under another node's name

- **WHEN** `vm` has counted `server` as a member node, and later the hub's list gives the name
  `server` the keys of `stray`, whose envelope carries the proof of a real sign-in bound to
  `stray`'s own key
- **THEN** `vm` drops the envelope, does not count `stray` as `server`, and tells its operators
  once that `server` showed another key

#### Scenario: After leaving and joining again

- **WHEN** `laptop` leaves `bluefin`, joins it again, and a node listed as `server` proves itself
  with a key other than the one `laptop` kept
- **THEN** `laptop` does not count it as `server`, and a rule that names `project:server/shop` gives it
  nothing

#### Scenario: A name that changed hands

- **WHEN** the hub released the name `server` after its idle time, another machine claimed it, and
  `vm`'s operator pins that machine's keys in `hub.peers.json` and reloads
- **THEN** `vm` counts that machine as `server` once its proof verifies

### Requirement: A rule names another node only once it proved itself

A rule SHALL name a session or a project of another node only when the node that keeps the rule
keeps a key for that node's name. Otherwise writing it SHALL be refused, saying that the node has
not proved itself here. An entry of the configuration that names another node (`messaging.accept`)
SHALL count only while that node's key is pinned by hand.

#### Scenario: A name nobody proved

- **WHEN** Owen runs `aven allow session:buildbox/routine:r1 call tool:notes` on `laptop`, which never
  counted a `buildbox` as a member node
- **THEN** the rule is refused, and a node that takes the name `buildbox` later finds no rule waiting
  for it

#### Scenario: An entry waiting for a name

- **WHEN** `shop` on `server` accepts `buildbox/ops`, nobody pinned a `buildbox` there, and a member
  of Bluefin names a node `buildbox` and proves itself to `server`
- **THEN** no rule opens `shop` to it and its task is not accepted; the entry counts once `server`'s
  operator pins `buildbox`'s key, and no longer when the pin is taken out

### Requirement: One envelope for every ask

Between nodes of an organisation every ask SHALL travel in the existing sealed envelope, carrying
the organisation's id, the sending node's box key and one proof, an id, a deadline and the ask:
for whom, from which session, the verb, the thing, the edit or the input, and who spoke and who
approved. The proof SHALL be of the person's sign-in when they are signed in on the sending node,
and otherwise of any sign-in in force there.

#### Scenario: What the hub sees

- **WHEN** `vm` asks `server` anything
- **THEN** the hub sees the two names, the envelope id and its size, as for an agent message today

#### Scenario: Who spoke and who approved

- **WHEN** Mira's turn in Owen's session on `laptop` calls a tool of `server`, and Owen approved the call
- **THEN** the ask names Owen as the person, Mira as the speaker and Owen as the approver, and `server`
  records all three

#### Scenario: A session whose owner never signed in

- **WHEN** Sam's session on `server` asks `laptop`, and only Mira is signed in on `server`
- **THEN** the ask names Sam as a person of `server` and carries the proof of Mira's sign-in, so
  `laptop` can tell that `server` is a member node but cannot prove Sam

### Requirement: An ask names an organisation only when it crosses nodes

An ask about a thing on the asking node SHALL be decided there and never sent. An ask to another
node SHALL be made in one organisation: for a session, its project's; for a person, one they are
signed in to that both nodes hold, named with `--org` when there are several. A session of a
project in no organisation SHALL ask nothing in an organisation's name.

#### Scenario: A tool on the session's own node

- **WHEN** `server` lets the organisation's nodes call `orders`, and Sam's session on `server`
  calls `orders`
- **THEN** `server` decides at once by its own rules, which do not cover its own sessions, and
  nothing is sent

#### Scenario: Two organisations in common

- **WHEN** Owen on `laptop`, which holds `bluefin` and `harbor`, asks a node that holds both and
  names no organisation
- **THEN** nothing is sent, and Owen is asked to name one with `--org`

### Requirement: A node sends asks only to member nodes

A node SHALL send an ask other than an introduction only to a node that is a member node to it in
the ask's organisation, and only while one of its own sign-ins there is in force. Otherwise it SHALL
send nothing and tell the asker why. An ask that is no agent message SHALL NOT be sent to a node the
hub shows offline: it ends at once as `no answer`.

#### Scenario: An address that never proved itself

- **WHEN** an agent on `vm` sends a message to `stray/notes`, and `stray` is listed but never
  sent a proof that verified
- **THEN** nothing leaves `vm`, and the agent is told that `stray` is not a member node

#### Scenario: The node's own sign-ins ended

- **WHEN** every sign-in on `vm` in `bluefin` has ended and Owen asks `server/shop`
- **THEN** nothing is sent, and Owen is told to run `aven login bluefin`

#### Scenario: The other node is offline

- **WHEN** Mira runs a command about `project:laptop/caldora` while the hub shows `laptop` offline
- **THEN** nothing is sent, and she is told at once that `laptop` is offline

### Requirement: The receiver acts once, before the deadline, for a member node

A node SHALL act on an ask from another node only if the envelope opens with the sender's keys,
its deadline has not passed, its id was not acted on, the node holds the ask's organisation and the
sender is a member node there; then it SHALL hand the ask to its rules' check. It SHALL keep each id
until the deadline, and drop an ask whose deadline lies beyond the bot's task expiry.

#### Scenario: Delivered twice

- **WHEN** the hub delivers `vm`'s ask to `server` twice, before and after a restart of `server`
- **THEN** `server` acts on it once

#### Scenario: Made up by the hub

- **WHEN** the hub delivers an ask that names `laptop` as its sender but that `laptop` did not sign
- **THEN** `server` drops it and acts on nothing

#### Scenario: Too late

- **WHEN** an ask reaches `server` after its deadline
- **THEN** `server` drops it without acting or answering

#### Scenario: Too late by the time it is proved

- **WHEN** an ask reaches `server` in time, and its deadline passes while `server` waits for the
  provider's keys to verify its proof
- **THEN** `server` does not act on it, answers nothing and records no line, as for one that arrived
  too late

#### Scenario: Listed but no member node

- **WHEN** `laptop` lets Bluefin's nodes call `notes`, and `stray`, listed under Bluefin's id with
  no proof that verifies, asks to call `notes`
- **THEN** `laptop` answers `refused: not a member` and calls nothing

#### Scenario: Asked in the other organisation's name

- **WHEN** `laptop` holds `bluefin` and `harbor`, and `stray`, a member node of `harbor` only, asks
  `laptop` in Bluefin's name
- **THEN** `laptop` answers `refused: not a member` and acts on nothing

### Requirement: A node answers only for what it has

A node SHALL refuse an ask about a thing that is not on it, and an ask from a session that is not
on the node that sent it.

#### Scenario: A thing on another node

- **WHEN** `stray`, signed in by Sam, asks `laptop` to call `monitoring`, which is on `server`
- **THEN** `laptop` refuses it

#### Scenario: A session the sender does not run

- **WHEN** `laptop` asks `server` for a call on behalf of `session:server/thread:1733832000.1234`
- **THEN** `server` refuses it

### Requirement: Every ask gets one answer or none

A node SHALL answer an ask it opened at most once: `ok` with its result, or `refused` with a reason
that does not tell whether the thing exists. Only to an asker its check let through MAY it add one
sentence saying why the ask was not carried out. An answer to a member node SHALL carry the answerer's
proof, and an asker SHALL use only an answer from a member node. The link SHALL retry nothing and SHALL
NOT send content over 256 KiB.

#### Scenario: What the asker sees

- **WHEN** an ask ends
- **THEN** the asker sees one of `ok`, `refused: <reason>`, `not a member`, `no answer` at the
  deadline, `too large`, or the hub's rejection

#### Scenario: No rule and no thing look alike

- **WHEN** Owen asks `server` about a project that does not exist, and about one he has no rule for
- **THEN** both answers are `refused` with the same reason

#### Scenario: Why a change was not made

- **WHEN** a rule on `vm` lets Owen change its node, and Owen asks from `laptop` to add a project whose slug `vm` already has
- **THEN** `vm` answers `refused: not allowed` with one sentence saying that the slug is not available there, and Sam, whom no rule lets change `vm`, gets `refused: not allowed` and nothing more for the same ask

#### Scenario: An answer from a node that is no member node

- **WHEN** `stray` answers Mira's ask with a result but no valid proof
- **THEN** Mira's node shows `not a member` for `stray` and does not use the result

### Requirement: A person asks another node

A command that names a thing of another node, written `<kind>:<node>/<name>` as `rules` writes it,
SHALL be sent as an ask to that node, in the chat and on the command line alike. The asker SHALL be
a person the asking node can prove in the ask's organisation (`organisation`): at the command line
the one who signed in there, or the one `--as` names when several did. Anybody else SHALL be refused
before anything is sent.

#### Scenario: Mira changes another node

- **WHEN** Mira, signed in on `server`, runs a command about `project:laptop/caldora`
- **THEN** it travels to `laptop` as Mira's ask in `bluefin`, and `laptop`'s rules decide

#### Scenario: Known only to the chat

- **WHEN** a chat person on `stray` who has not signed in asks to write into
  `session:server/thread:1733832000.1234`
- **THEN** nothing is sent, and they are told to sign in first

#### Scenario: Two people signed in at the command line

- **WHEN** Mira and Owen both ran `aven login bluefin` on `server`, and one of them runs a command about
  `project:laptop/caldora` without `--as`
- **THEN** nothing is sent, and the command asks which of the two it speaks for

### Requirement: The picture across the organisation

`aven inventory --org [<organisation>]` SHALL ask every member node at once to `see` the organisation's
context on it, each until a deadline, and print one table: this node first, then each member node's
inventory, limited to what the asker may see in that organisation. A node that refused, did not
answer, or is listed but no member node SHALL appear with that reason.

#### Scenario: The picture for one of Bluefin's operators

- **WHEN** Mira runs `aven inventory --org bluefin` on `server`, and `laptop` lets Bluefin's
  operators see its Bluefin context
- **THEN** `laptop`'s line shows `caldora` and not `harborsite`

#### Scenario: Somebody who is not one of Bluefin's operators

- **WHEN** Owen runs `aven inventory --org bluefin` on `laptop`, and `server` has no rule that lets
  him see its context
- **THEN** `server`'s line says refused

#### Scenario: A rule on the whole node

- **WHEN** `laptop` lets Bluefin's operators see the whole node, and Mira asks for the picture
- **THEN** `laptop`'s line still shows Bluefin's projects only

#### Scenario: One organisation

- **WHEN** `vm` holds only `bluefin` and Owen runs `aven inventory --org`
- **THEN** the picture is Bluefin's

### Requirement: A member node may ask what a node opens to it

A node SHALL answer a member node's question of what it opens with each project on which, or on what
holds it, an `open` rule in force names the question's organisation or a thing of the asking node.
The question SHALL need no rule of its own and SHALL change nothing, and the answer SHALL say nothing
of who may ask. A node that is no member node SHALL get `refused: not a member`.

#### Scenario: What `laptop` is shown

- **WHEN** `server` holds `nodes:bluefin open project:shop` and `bluefin:group:operators open
  project:billing`, and `laptop` asks in Bluefin's name
- **THEN** the answer has a card for `shop` and one for `billing`, and none for a project that no rule
  opens to Bluefin or to a thing of `laptop`

#### Scenario: Another organisation's rule

- **WHEN** `laptop` holds `nodes:harbor open project:harborsite` and `server` asks in Bluefin's name
- **THEN** the answer has no card for `harborsite`

#### Scenario: Listed but no member node

- **WHEN** `stray`, listed under Bluefin's id with no proof that verifies, asks `server` what it opens
- **THEN** `server` answers `refused: not a member`

### Requirement: Agent messaging between member nodes is an open ask

Every message of a task between two member nodes of an organisation SHALL be an ask to `open` a session
in the target project, for the owner of the asking conversation, checked by the receiving node's
rules for each message. `agents` SHALL list a member node with the projects it answered that it opens.
Between installations outside an organisation, messaging SHALL work as it does today.

#### Scenario: One project's agent asks another's

- **WHEN** `server` lets the organisation's nodes open sessions in `shop`, and Owen's session on
  `laptop` asks `server/shop`
- **THEN** `shop` answers in a session of its own, and the same ask to `laptop/caldora` from `server`
  is refused until `laptop` lets `shop`'s sessions open one there

#### Scenario: Opening is not writing

- **WHEN** Owen, on `vm`, may open sessions in `shop` but has no rule on Sam's session there
- **THEN** his `open` is answered and his `write` into Sam's session is refused

#### Scenario: Paired installations

- **WHEN** two installations pinned in each other's `hub.peers.json` hold no organisation in common
- **THEN** their agents' messages are accepted or rejected by the accept lists, as today
