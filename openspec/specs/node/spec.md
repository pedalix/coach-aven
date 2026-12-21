# node Specification

## Purpose
How a machine becomes a node of an organisation, how the nodes of one organisation find and
recognise each other through the hub, and how an ask and its answer travel between them: one
sealed envelope, acted on once, only for a member node, only by the node that has the thing.

## Requirements

### Requirement: `aven` is the command line under a second name

`aven` and `orch` SHALL be one program: every existing command SHALL work under either name.
`aven` SHALL add `org`, `login`, `start`, `status` and `logout`. `aven start [slack|teams|web]` SHALL run
the bot as `orch <driver>` does, and as `orch web` when no driver is named.

#### Scenario: An existing command

- **WHEN** the node's operator runs `aven routines list` in an installation directory
- **THEN** it prints what `orch routines list` prints there

#### Scenario: Starting without a driver

- **WHEN** Owen runs `aven start` on `vm`
- **THEN** the bot starts with the web chat, as `orch web` would

### Requirement: `aven org` puts a machine on a hub

When the node holds no hub name and `--hub` is given, `aven org create` and `join` SHALL first claim a
name at that hub with the node's key: `--name`, else the installation's own name, else the host name.
They SHALL then write the key file and put the name, the hub and the key file's path in the
installation's settings. They SHALL claim and write nothing when the name is taken or the verb would be
refused, and SHALL NOT connect to the hub as the node while its bot holds that connection.

#### Scenario: A fresh machine

- **WHEN** Owen runs `aven org join --hub wss://hub.example` on `vm`, which has `RULES=1` and no
  hub settings
- **THEN** the hub holds the name `vm` for the new key, and the installation's settings name `vm`,
  the hub and the key file, readable by its owner only, before `vm`'s code is printed

#### Scenario: Rules off

- **WHEN** `RULES` is unset on `vm` and Owen runs `aven org join --hub wss://hub.example`
- **THEN** the command refuses as `organisation` says, naming `RULES=1`, before any name is claimed,
  and writes nothing

#### Scenario: A name already taken

- **WHEN** another installation holds `vm` on that hub
- **THEN** the command writes nothing, prints no code, and asks for another name with `--name`

#### Scenario: An installation with its own name

- **WHEN** `laptop`'s settings name it `laptop` (`INSTALLATION_ID`) and Owen runs
  `aven org join --hub wss://hub.example` there, on a machine whose host name is another
- **THEN** the name claimed is `laptop`; and with `--name vm` nothing is claimed or written, and the
  command says that the node is named `laptop`: a claim never renames an installation

#### Scenario: A closed hub

- **WHEN** the hub claims no new names
- **THEN** the command prints the entry its operator can reserve for the node's key, keeps that
  key and writes no hub name

#### Scenario: A bot already running on the hub

- **WHEN** Mira runs `aven org join` with `server`'s admission to `bluefin` while its bot is connected
  to the hub
- **THEN** the bot's connection is not replaced, and the bot lists itself for `bluefin` without a
  restart

#### Scenario: No hub at all

- **WHEN** Owen runs `aven org join` on a machine with no hub settings and no `--hub`, and later joins
  `bluefin` with the admission made for the code it printed
- **THEN** the node's key is written before its code is printed, the node joins `bluefin`, and
  `aven status` says that it is listed on no hub

### Requirement: `aven org create` makes an organisation

`aven org create <name>` SHALL make the organisation's key, keep its private half in the installation
directory, sign the organisation's first entry, which names no provider, admit the node itself and pin
the key under the name (`organisation`). It SHALL refuse a name the node already holds.

#### Scenario: An organisation of nodes

- **WHEN** Mira runs `aven org create bluefin` on `server`, which has `RULES=1`
- **THEN** `server` holds `bluefin`, with an entry that names no provider, is admitted with Bluefin's
  own key, and `aven status` there says that `server` keeps that key

#### Scenario: A name the node holds

- **WHEN** `server` holds `bluefin` and Mira runs `aven org create bluefin` there
- **THEN** it is refused, and nothing changes

### Requirement: `aven org admit` admits a node by its code

`aven org admit <organisation> <code>` SHALL show the name and the key that the code names and print
that node's admission (`organisation`), and SHALL work only on the node that keeps that organisation's
key. It SHALL refuse a name already admitted with another key and a key already admitted under another
name, and print the admission again for a code admitted before. Where the entry names the key as removed, it SHALL first write the next entry without
it.

#### Scenario: Admitting a new node

- **WHEN** Owen gives Mira `vm`'s code, and she runs `aven org admit bluefin` with it on `server`,
  which keeps Bluefin's key
- **THEN** the command shows the name `vm` and its key, which she compares with what `vm` prints, and
  one token, `vm`'s admission, with Bluefin's newest entry in it

#### Scenario: Not the node that keeps the key

- **WHEN** Owen runs `aven org admit bluefin` with a code on `laptop`, which holds `bluefin` and does
  not keep its key
- **THEN** nothing is admitted, and the sentence says that only the node that keeps Bluefin's key
  admits

#### Scenario: A name admitted with another key

- **WHEN** `vm` is admitted to `bluefin`, and Mira is given a code that names `vm` with another key
- **THEN** nothing is admitted, and the sentence says to remove `vm` first

#### Scenario: The same code again

- **WHEN** Mira admits `vm`'s code a second time
- **THEN** the command prints `vm`'s admission again, and writes no entry

#### Scenario: A removed node admitted again

- **WHEN** `vm` was removed from `bluefin`, and Mira admits `vm`'s code again on `server`
- **THEN** Bluefin's next entry no longer names `vm`'s key as removed, the admission printed has that
  entry in it, and `server` introduces itself again to every node listed with it

### Requirement: `aven org join` joins with an admission

`aven org join <admission>` SHALL check the admission (`organisation`), show its entry and the
organisation's id, and pin the key under the name once the node's operator confirms, needing no network.
It SHALL refuse an admission that names another node or key, one for a name the node holds under another
key, and any while the rules are off. Under the key already pinned it SHALL take the entry when it is
newer, keep the rest, and say so. With no argument it SHALL print the node's code.

#### Scenario: The node's code

- **WHEN** Owen runs `aven org join` on `vm` with no argument
- **THEN** it prints `vm`'s code, `vm.` followed by its public signing key, and joins nothing

#### Scenario: Joining

- **WHEN** Owen runs `aven org join` on `vm` with the admission Mira made for `vm`'s code, and confirms
- **THEN** the command showed Bluefin's entry and its id before asking, for him to compare with the id
  `server` shows, and `vm` holds `bluefin`, with its admission

#### Scenario: Without a network

- **WHEN** `vm` is connected to no network while Owen joins it with its admission
- **THEN** the join completes, and `vm` lists itself once its bot is on the hub

#### Scenario: The entry is not confirmed

- **WHEN** Owen answers no to the entry shown for `bluefin`
- **THEN** the node does not hold `bluefin`, and the command exits non-zero

#### Scenario: An admission for another node

- **WHEN** Owen runs `aven org join` on `laptop` with the admission made for `vm`
- **THEN** nothing is pinned, and the sentence says that the admission names `vm` and its key

#### Scenario: A name held under another key

- **WHEN** `vm` holds `bluefin`, and Owen runs `aven org join` with an admission to an organisation
  named `bluefin` that has another key
- **THEN** it is refused with a sentence that names the id `vm` holds, and nothing changes

#### Scenario: Back after a removal

- **WHEN** `vm` learned that it was removed from `bluefin`, Mira admitted its code again, and Owen runs
  `aven org join` on `vm` with the admission she gives him
- **THEN** the command says that `vm` holds `bluefin` already and took the newer entry, its sign-ins and
  rules there stay as they were, and `vm` lists itself there again

#### Scenario: Rules off at the join

- **WHEN** `RULES` is unset on `vm` and Owen runs `aven org join` with its admission
- **THEN** the command refuses, naming `RULES=1`, and writes nothing

### Requirement: `aven org leave` takes the node out of an organisation

`aven org leave <organisation>` SHALL make the node leave the organisation (`organisation`): delete its
sign-ins there, then the pin, and withdraw its listing there. On the node that keeps the organisation's
key it SHALL refuse while other nodes are admitted, saying that nobody could admit or remove nodes any
more; with nobody else admitted it SHALL say that the organisation ends, ask once more, and delete the
key file with the pin.

#### Scenario: Leaving

- **WHEN** Owen runs `aven org leave bluefin` on `vm`
- **THEN** `vm` no longer holds `bluefin`, its rules that name `bluefin` count no more, and the hub's
  list for Bluefin's id no longer names `vm` once its bot is connected; `server` counts `vm` as a
  member node until Mira removes it

#### Scenario: Joining again

- **WHEN** Owen runs `aven org join` on `vm` with its admission after leaving
- **THEN** the entry is shown afresh, as at the first join

#### Scenario: The node that keeps the key

- **WHEN** Mira runs `aven org leave bluefin` on `server`, which keeps Bluefin's key, while `vm` and
  `laptop` are admitted
- **THEN** nothing changes, and the sentence says that nobody could admit or remove Bluefin's nodes any
  more

#### Scenario: The last node

- **WHEN** Mira removed every other node of `bluefin`, runs `aven org leave bluefin` on `server`, and
  confirms that the organisation ends
- **THEN** `server` no longer holds `bluefin`, and Bluefin's key file is deleted; had she answered no,
  nothing would have changed

### Requirement: `aven org remove` removes a node

`aven org remove <organisation> <node>` SHALL work only on the node that keeps the organisation's key.
It SHALL write the organisation's next entry (`organisation`), which names that node's key as removed,
and the node SHALL then introduce itself again to every node listed with it. It SHALL refuse a node
never admitted, and a removal past the 256 keys an entry can name.

#### Scenario: Removing a node

- **WHEN** Mira runs `aven org remove bluefin stray` on `server`, which admitted `stray`, while `vm`
  and `laptop` are online
- **THEN** Bluefin's next entry names `stray`'s key as removed, `server` introduces itself again to
  `vm`, `laptop` and `stray`, and `vm` and `laptop` refuse `stray` from then on

#### Scenario: The bot stopped

- **WHEN** Mira removes `stray` while `server`'s bot is stopped, and starts the bot later
- **THEN** the entry is written at once, and the bot introduces itself again to every listed node once
  it is connected

#### Scenario: Removing on another node

- **WHEN** Owen runs `aven org remove bluefin stray` on `laptop`
- **THEN** nothing is written, and the sentence says that only the node that keeps Bluefin's key
  removes

#### Scenario: The node that keeps the key itself

- **WHEN** Mira runs `aven org remove bluefin server` on `server`, which keeps Bluefin's key
- **THEN** nothing is written, and the sentence says that `server` leaves with `aven org leave bluefin`,
  last

#### Scenario: A node never admitted

- **WHEN** Mira runs `aven org remove bluefin buildbox`, and `server` never admitted a `buildbox`
- **THEN** nothing is written, and the sentence says that `buildbox` was never admitted to `bluefin`

#### Scenario: An entry that is full

- **WHEN** Bluefin's entry names 256 keys as removed, and Mira removes one more node
- **THEN** nothing is written, and one sentence says that an entry names at most 256 removed keys

### Requirement: `aven org provider` names the organisation's provider

`aven org provider <organisation>` SHALL write the organisation's next entry (`organisation`) with the
provider that `--issuer`, `--client` and `--operators`, and optionally `--groups-claim` and
`--sign-in-hours`, name, or with none under `--none`, and the node SHALL then introduce itself again to
every node listed with it. It SHALL work only on the node that keeps the organisation's key, and refuse
a provider given in part with one sentence that names the missing field.

#### Scenario: A provider named later

- **WHEN** `bluefin` has no provider, and Mira runs `aven org provider bluefin` on `server` with
  `--issuer https://id.bluefin.example`, `--client aven-nodes` and `--operators aven-operators`
- **THEN** Bluefin's next entry names that provider, with `groupsClaim` `groups` and `signInHours` 12;
  its id, its nodes' admissions and the rules that name it stay as they were; and `aven login bluefin`
  signs a person in on `vm` once `vm` holds that entry

#### Scenario: A provider given in part

- **WHEN** Mira runs `aven org provider bluefin --issuer https://id.bluefin.example --client aven-nodes`
- **THEN** nothing is written, and the sentence names `operators` as missing

#### Scenario: Sign-ins under the old provider

- **WHEN** Mira names another issuer for `bluefin`, and `vm`, where Owen is signed in, takes the new
  entry
- **THEN** `vm` deletes Owen's sign-in there, still counts as a member node, and Owen signs in again
  with `aven login bluefin`

#### Scenario: No provider any more

- **WHEN** Mira runs `aven org provider bluefin --none` on `server`
- **THEN** Bluefin's next entry names no provider, each node that takes it deletes its sign-ins in
  `bluefin`, and `aven login bluefin` is refused there

#### Scenario: Naming a provider on another node

- **WHEN** Owen runs `aven org provider bluefin --none` on `laptop`, which does not keep Bluefin's key
- **THEN** nothing is written, and the sentence says that only the node that keeps Bluefin's key names
  its provider

### Requirement: `aven login` adds a person's sign-in

`aven login <organisation>` SHALL add the person's sign-in on the node in that organisation
(`organisation`). It SHALL refuse, with one sentence that says which is missing, when the node does not
hold the organisation or its entry names no provider. It SHALL print the organisation, the person
signed in and when that sign-in ends, and exit non-zero when nothing was added.

#### Scenario: Signing in

- **WHEN** Owen runs `aven login bluefin` on `vm`, which holds `bluefin`, and signs in in his browser
- **THEN** the command prints `bluefin`, `owen@bluefin.example` and the end of the sign-in

#### Scenario: A node that does not hold the organisation

- **WHEN** Owen runs `aven login bluefin` on `vm`, which does not hold `bluefin`
- **THEN** no sign-in starts, the sentence says that `vm` does not hold `bluefin`, and the command
  exits non-zero

#### Scenario: An organisation without a provider

- **WHEN** `laptop` holds `harbor`, whose entry names no provider, and Owen runs `aven login harbor`
  there
- **THEN** no sign-in starts, and the sentence says that Harbor's entry names no provider

#### Scenario: Abandoned in the browser

- **WHEN** the person closes the browser before the provider confirms them
- **THEN** the command exits non-zero, and the node keeps no sign-in of that person

#### Scenario: A node that already holds the organisation

- **WHEN** Mira runs `aven login bluefin` on `server`, which holds `bluefin`
- **THEN** no entry is shown, and her sign-in is added to the node's sign-ins in `bluefin`

### Requirement: `aven logout` signs out the machine's own accounts

`aven logout <organisation>` SHALL delete every sign-in in that organisation that was made on the
machine itself, at its command line or in its own chat (`organisation`), and no chat person's. The node
SHALL still hold the organisation, and its admission and its listing there SHALL stay as they were.

#### Scenario: Signing out

- **WHEN** Mira and Owen signed in to `bluefin` at `server`'s command line, Sam signed in with
  `/aven login bluefin` in its Slack chat, and Mira runs `aven logout bluefin` there
- **THEN** Mira's and Owen's sign-ins are deleted and Sam's stays, `server` still holds `bluefin` and is
  listed there, and `vm` still counts it as a member node

#### Scenario: Asking after signing out

- **WHEN** Mira runs a command about `project:laptop/caldora` on `server` after `aven logout bluefin`
- **THEN** nothing is sent, and she is told to sign in first

### Requirement: Joining and leaving need no running bot

Every `aven org` verb, `aven login` and `aven logout` SHALL work whether or not the node's bot runs. A bot that runs
SHALL be told to read the node's organisations again, and SHALL then list itself or withdraw its listing without a
restart. One the word did not reach SHALL read them within a minute, and one that does not run when it starts.

#### Scenario: Before the first start

- **WHEN** Owen runs `aven org join --hub wss://hub.example` on `vm`, where `RULES=1` is set and no bot ever
  ran, then `aven org join` with the admission made for the code it printed, and then `aven start`
- **THEN** the join is complete before the bot starts, and the bot lists `vm` under Bluefin's id at its first
  connection

#### Scenario: A bot that missed the word

- **WHEN** Mira runs `aven org remove bluefin vm` on `server` while its bot is busy with another request of the command line
- **THEN** the command says that no running bot answered, and within a minute the bot holds the entry that names `vm`'s key as removed and refuses `vm`

### Requirement: `aven status` shows the node's organisations

`aven status` SHALL print the node's code, once it has a signing key, and for each organisation the node
holds: its id, whether this node keeps its key, when this node was admitted, the people signed in on this
node and when each sign-in ends, and the member nodes it knows; on the node that keeps the key, also every
node admitted and every key removed. It SHALL read the installation's files only, whether or not the bot
runs.

#### Scenario: A member node's view

- **WHEN** Owen runs `aven status` on `vm`, which `server` admitted to `bluefin` and where Owen signed in
- **THEN** it prints `vm`'s code, Bluefin's id, that `vm` does not keep its key, when `vm` was admitted,
  Owen's sign-in and its end, and `server` and `laptop` as member nodes

#### Scenario: The node that keeps the key

- **WHEN** Mira runs `aven status` on `server`, which admitted `vm`, `laptop` and `stray` and removed
  `stray`
- **THEN** it says that `server` keeps Bluefin's key, lists the three nodes admitted, and `stray`'s key
  as removed

#### Scenario: No organisation

- **WHEN** a node holds no organisation
- **THEN** `aven status` says so and exits with status 0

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

A node SHALL introduce itself, with an ask that asks nothing, to a node listed before it that is neither a
member node to it nor removed by its entry, each time the hub shows it online; and, after it wrote a new
entry, to every node listed with it until it answered. An introduction, and the answer to a member node's,
SHALL carry the sender's admission and newest entry; an answer `refused: not a member` SHALL carry that
entry and no admission.

#### Scenario: A new machine introduces itself

- **WHEN** `vm` lists itself under Bluefin's id and the hub shows `server` online
- **THEN** `vm` introduces itself to `server`, `server` answers with its own admission, and each
  counts the other as a member node

#### Scenario: Listed later

- **WHEN** `stray` lists itself under Bluefin's id after `laptop` did, and `laptop` does not keep
  Bluefin's key
- **THEN** `laptop` never introduces itself to `stray`

#### Scenario: An introduction that ran out at the hub

- **WHEN** `server` comes back online after `vm`'s introduction to it passed its deadline
- **THEN** `vm`, which has not verified `server`, introduces itself again

#### Scenario: A member node that lost its table

- **WHEN** `server` is a member node to `laptop`, `server`'s state was restored without its table of nodes, and
  `laptop`'s ask is answered `refused: not a member`
- **THEN** `laptop` introduces itself to `server` again, and its next ask is heard

#### Scenario: A member that was offline

- **WHEN** `laptop` was offline when `server` removed `stray`, and comes back online
- **THEN** `laptop` takes the new entry from the first introduction it exchanges with a member node that
  holds it, `server`'s as soon as both are online, and refuses `stray` from then on

#### Scenario: A removed node that was not told

- **WHEN** `vm` was offline when `server` removed it, and then asks `laptop`, which holds the new entry
- **THEN** `laptop` answers `refused: not a member` with that entry, and `vm` learns of its removal from
  it

### Requirement: A node is a member node from its admission until it is removed

A node SHALL count another as a member node of an organisation from an admission that node presented
which verifies under the key it pinned (`organisation`) and names both the name the envelope came from
and the key that signed it, while the newest entry it holds does not name that key as removed. It SHALL
then use that key and the box key the envelope carried, whatever a listing says later.

#### Scenario: A hub that swaps a member node's keys

- **WHEN** the hub's list gives `server` new keys while `server` is a member node to `vm`
- **THEN** `vm` keeps sealing to the box key `server` proved, until an envelope signed with the key
  it keeps for `server` carries another

#### Scenario: A removed node

- **WHEN** `laptop` holds an entry of Bluefin's that names `vm`'s key as removed
- **THEN** `laptop` no longer counts `vm` as a member node, whatever admission or proof `vm` presents

#### Scenario: A node admitted again

- **WHEN** Mira admits `vm`'s code again after removing it, and `laptop` holds the next entry, which no
  longer names `vm`'s key as removed
- **THEN** `laptop` counts `vm` as a member node again from its admission

### Requirement: A removed node stops asking in that organisation

A node whose newest entry for an organisation names its own key as removed SHALL tell its operators
once, withdraw its listing for that organisation and send no ask in it. Its context there SHALL stay
until its own operator leaves the organisation.

#### Scenario: Told it was removed

- **WHEN** `server` removes `vm` from `bluefin` while `vm` is online
- **THEN** `vm` takes the entry from `server`'s introduction, tells its operators once that it was
  removed from `bluefin`, withdraws its listing there, and Owen's next ask from `vm` in Bluefin's name
  is not sent

#### Scenario: The context stays

- **WHEN** `vm` was removed from `bluefin`
- **THEN** `vm` still holds `bluefin` until Owen runs `aven org leave bluefin` there, and no ask from
  another node takes it out

### Requirement: A name keeps the key it was first proved with

A node SHALL keep the signing key with which it first counted a name as a member node, beyond the
removal of that node and beyond leaving the organisation. Under a kept name it SHALL count no other
key as that node: an envelope signed with another SHALL be dropped, and the node's operators told
once. A kept key SHALL give way only to keys pinned for the name in `hub.peers.json`, or once every
organisation in which the node counted it names it as removed.

#### Scenario: A member under another node's name

- **WHEN** `vm` has counted `server` as a member node, and later the hub's list gives the name
  `server` the keys of `stray`, whose envelope carries a real admission to Bluefin for `stray`'s own
  key
- **THEN** `vm` drops the envelope, does not count `stray` as `server`, and tells its operators
  once that `server` showed another key

#### Scenario: After leaving and joining again

- **WHEN** `laptop` leaves `bluefin`, joins it again, and a node listed as `server` proves itself
  with a key other than the one `laptop` kept
- **THEN** `laptop` does not count it as `server`, and a rule that names `project:server/shop` gives it
  nothing

#### Scenario: A machine set up again

- **WHEN** `vm` is installed anew with a new key, and Mira removes `vm` from `bluefin` on `server` and
  admits its new code
- **THEN** `laptop`, which knew the old key only from Bluefin, counts the new machine as `vm` from its
  admission once it holds the entry that names the old key as removed

#### Scenario: Removed in one organisation of two

- **WHEN** `laptop` counted `vm` in `bluefin` and in `harbor`, and only Harbor's entry names `vm`'s key
  as removed
- **THEN** `laptop` keeps that key for the name `vm`, and drops an envelope of `vm` signed with another

#### Scenario: A name that changed hands

- **WHEN** the hub released the name `server` after its idle time, another machine claimed it, and
  `vm`'s operator pins that machine's keys in `hub.peers.json` and reloads
- **THEN** `vm` counts that machine as `server` once its admission verifies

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
the organisation's id, the sending node's box key, an id, a deadline and the ask:
for whom, from which session, the verb, the thing, the edit or the input, and who spoke and who
approved. It SHALL carry the proof of the person's sign-in when they are signed in on the sending
node, and no proof otherwise.

#### Scenario: What the hub sees

- **WHEN** `vm` asks `server` anything
- **THEN** the hub sees the two names, the envelope id and its size, as for an agent message today

#### Scenario: Who spoke and who approved

- **WHEN** Mira's turn in Owen's session on `laptop` calls a tool of `server`, and Owen approved the call
- **THEN** the ask names Owen as the person, Mira as the speaker and Owen as the approver, and `server`
  records all three

#### Scenario: A session whose owner never signed in

- **WHEN** Sam's session on `server` asks `laptop`, and only Mira is signed in on `server`
- **THEN** the ask names Sam as a person of `server` and carries no proof, so `laptop` counts
  `server` as a member node by its admission but cannot prove Sam

### Requirement: An ask names an organisation only when it crosses nodes

An ask about a thing on the asking node SHALL be decided there and never sent. An ask to another
node SHALL be made in one organisation: for a session, its project's, its node's own organisation for a project
without the field; for a person, one they are signed in to that both nodes hold, named with `--org` when there are
several. A session of a local project or of a host-driver project SHALL ask nothing in an organisation's name.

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
the ask's organisation. Otherwise it SHALL send nothing and tell the asker why. An ask that is no agent
message SHALL NOT be sent to a node the hub shows offline: it ends at once as `no answer`.

#### Scenario: An address that never proved itself

- **WHEN** an agent on `vm` sends a message to `stray/notes`, and `stray` is listed but never
  sent an admission that verified
- **THEN** nothing leaves `vm`, and the agent is told that `stray` is not a member node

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
  no admission that verifies, asks to call `notes` with a valid proof of Sam's sign-in on `stray`
- **THEN** `laptop` answers `refused: not a member` and calls nothing, whatever the proof says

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
sentence saying why the ask was not carried out. An asker SHALL use only an answer from a member node.
The link SHALL retry nothing and SHALL NOT send content over 256 KiB.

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

- **WHEN** Mira asked `stray`, and before `stray`'s answer arrives with a result her node takes an
  entry that names `stray`'s key as removed
- **THEN** Mira's node shows `not a member` for `stray` and does not use the result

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

- **WHEN** `stray`, listed under Bluefin's id with no admission that verifies, asks `server` what it opens
- **THEN** `server` answers `refused: not a member`

### Requirement: The node's picture is one document

A node whose rules are on SHALL answer its picture as one document: its name and hub, the organisations it holds
with their nodes and the sign-ins kept here, its inventory from the registry and the state the bot runs on, and
every rule in force with the derived rules somebody revoked. The document SHALL carry no value of a credential.

#### Scenario: A node in one organisation

- **WHEN** `server` holds `bluefin` and runs the projects `shop` and `ops`
- **THEN** its picture names `server`, lists `bluefin` with where its key is kept, has an inventory entry for
  `shop` and for `ops`, and lists the rules in force on the node and on what it holds

#### Scenario: A reference the environment does not set

- **WHEN** `shop` declares an MCP entry whose header names `${TRACKER_TOKEN}`, and the bot's environment sets none
- **THEN** the picture names `TRACKER_TOKEN` as not set, and holds no value of any header

#### Scenario: A registry reloaded

- **WHEN** an operator adds `booking` to the registry and reloads it
- **THEN** the next picture has an entry for `booking`, with no restart

### Requirement: Who may have the picture is the node's check

The node SHALL decide each reading of its picture by its check: the asker's `see` on the node, recorded as one
line. For an asker the check refuses it SHALL read nothing of the picture, and SHALL answer with a sentence that
says who may have it and which command lets somebody else.

#### Scenario: An operator reads the picture

- **WHEN** Mira, an operator of `server`, asks for its picture
- **THEN** she gets the document, and the record has one line: her `see` of `node`, done

#### Scenario: Somebody else is refused

- **WHEN** Sam, who is no operator of `server` and whom no rule lets see the node, asks for its picture
- **THEN** he gets no part of it, the answer says the node's operators see it and names `allow <who> see node`,
  and the record has one line: his `see` of `node`, refused

#### Scenario: A rule lets somebody see the node

- **WHEN** Mira writes `allow web:sam see node`, and Sam asks again
- **THEN** he gets the document, and it lists that rule with who allowed it

### Requirement: A reader of the node prints what an operation returned

`rules`, `aven status` and `orch inventory` SHALL each print a document that a function returned as data: the
listing of rules, the organisations' part of the picture, the inventory. The same function SHALL serve the picture.

#### Scenario: The same rows in the chat and in the picture

- **WHEN** Mira types `rules node` in a room, and then asks for the node's picture
- **THEN** the rules the picture lists are the rules the command's answer listed, each with the same source

#### Scenario: The command line and the picture agree on an organisation

- **WHEN** `server` keeps the key of `bluefin`, which admitted `laptop` and removed `oldbox`
- **THEN** `aven status` and the picture both say the key is kept here, and both name `oldbox` as removed

### Requirement: Agent messaging between member nodes is an open ask

A message of a task to a member node that is not pinned, made in the organisation of the sending project, SHALL be an
ask to `open` a session in the target project, for the owner of the asking conversation, checked by the receiving node's rules for
each message. `agents` SHALL list a member node with the projects it answered that it opens. Any other task message
SHALL work as it does today.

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

#### Scenario: A local sending project

- **WHEN** `laptop` and `server` are both members of `bluefin`, pinned, and `laptop/notes` is a host project
- **THEN** a task from `notes` to `server/shop` goes as a pinned message and is decided by `shop`'s accept list

### Requirement: The node's picture names its doors, its pinned peers and its own organisation

The node's picture SHALL name the chat surfaces the bot runs, and for each project what binds it to each of them: a
Slack or Teams channel, a web room, the number of WhatsApp chats. It SHALL name the pinned peers of `hub.peers.json`
and mark the node's own organisation, without keys or numbers.

#### Scenario: Three doors

- **WHEN** `server` runs Slack, the web and WhatsApp with the channel prefix `aven-`, and `shop` names no Slack
  channel, has a web room and two WhatsApp chats
- **THEN** the picture lists the three surfaces, and under `shop` the channel `aven-shop` bound by name, the web
  room and the count 2, and no WhatsApp number

#### Scenario: A pinned peer and an own organisation

- **WHEN** `server` pins `vm` in `hub.peers.json`, and created its own organisation `server` at its first start
- **THEN** the picture names `vm` as a pinned peer, with no key, and marks `server` as the node's own organisation

#### Scenario: A project hidden from the web

- **WHEN** `ops` sets `webRoom: false`
- **THEN** the picture lists no web room under `ops`
