# Design

## Context

See proposal.md for why. What exists today:

- **The hub** (`hub/src/hub.ts`, `hub/src/store.ts`): a Worker with one Durable Object. Names are
  first come, first served, one key per name. An installation's `allow` list decides routing
  (`route()`), and two lists that name each other give presence. The hub ignores client frames it
  does not know, closes a connection that sends more than 10 lists in 10 minutes, and keeps at most
  `allowMax` (1000) names of an allow list. A newer connection for a name replaces the older one.
- **The envelope** (`src/messaging/protocol.ts`, `seal.ts`): `WireEnvelope {v, id, from, to, eph,
  ct, sig}`, protocol version 2, signed with Ed25519 over the header and the ciphertext. Inside,
  `{from, to, method, task, payload}`; methods `ask`, `answer`, `cancel`, `agents`, `cards`;
  `parseSealed` drops a method it does not know; the payload grows additively within version 2.
  `open()` checks the signature against the sender's pinned keys before it decrypts.
- **The client** (`src/messaging/hubclient.ts`): the outbox lives in `state.json`, delivery is at
  least once, an envelope from an unpinned sender is dropped without a word. Pins come from
  `hub.peers.json` (`peers.ts`), read at boot and on reload.
- **Messaging** (`src/messaging/service.ts`): each message is checked against the target's accept
  list; `agents` waits 10 s; depth, skills and a daily budget are checked too.
- **The command line** (`src/cli.ts`): one commander program, `orch`, the only `bin` in
  `package.json` and the image's entrypoint. `orch hub keygen` writes the key file.
  `src/control.ts` carries one-way requests from the command line to the running bot.
- **In flight:** `agent-inventory` (block 1: `orch inventory`, and a fleet view over SSH,
  `src/fleet.ts`); `organisation-membership` (block 2) and `session-authority` (block 3), whose
  interfaces this change consumes by id only.

## Goals / Non-Goals

**Goals:**

- A new machine joins an organisation with one command, and the other nodes reach it without
  anybody editing a file on them.
- One envelope and one order of checks for every ask between nodes; blocks 5 to 7 add only what
  their asks carry.
- The hub learns no person, group, rule or ask, and decides nothing.
- An installation that holds no organisation behaves exactly as today.

**Non-Goals:**

- What an entry and a sign-in are, how a sign-in is verified and renewed, what joining and leaving
  do on the node, and the chat's `/aven login` and `/aven logout` (block 2); the rules, the check,
  the commands' grammar and the record (block 3).
- Retries, queues, exactly-once delivery. An ask is acted on at most once; the asker asks again.
- A lapsed sign-in does not stop the bot (the exit status of `happy-supervisor`): the node keeps
  serving its own people, and only its asks to other nodes fail.
- Streams. A `watch` is block 7's, carried on this envelope.
- Hubs that talk to each other; `<name>@<host>` stays refused. One picture across organisations.

## Decisions

**D1. `aven` is a second `bin` name for `src/cli.ts`.** The new verbs are commander commands
beside the old ones; the image puts `aven` on the `PATH`. An installation run from the image under
compose types them as `docker compose exec bot aven <verb>`, in the bot's container with its files,
and the quickstart's compose file publishes the sign-in's port on the host's loopback.
*Rejected:* a second program (two release trains, the configuration read twice); renaming `orch`
(breaks runbooks and `deploy.sh`).

**D2. `aven start [driver]` runs the web chat when no driver is named,** as the quickstart's
compose file does: a new machine has no Slack or Teams app. *Rejected:* a setting that names the
default driver (one more knob); refusing to start (one more thing to learn).

**D3. The command line reaches the link through the running bot.** A command that needs the link
(an ask from afar, the picture) is `rules`' request with an answer in `control/`, with the ask's
deadline. The bot takes a request within seconds: one not taken after 5 s is withdrawn by the
command, which says `the bot is not running` (exit 2), and the bot removes a request it finds after
its deadline. On its own node the command line is one of the node's operators (`rules`); to another
node it speaks as the person who signed the node in to that organisation at the command line, or
`--as <person>` when several did. *Rejected:* a hub connection of the command line's own: the hub
would replace the bot's connection, and the command line has no table of nodes.

**D4. `aven login` and `aven logout` drive block 2, and need no running bot.** Block 2 shows the
entry and where it came from, writes the pin after the proof verified, keeps nothing from a failed
sign-in, and on leaving deletes the sign-ins and the pin; the rules that named the organisation are
block 3's, taken back when it next reads the contexts. The command adds: the confirmation by the
node's operator, the result line, the exit status, `--entry <file>` (refused when the file names
another organisation), and telling a bot that runs to read the contexts again (`control/`; no
answer is fine), after which the bot lists itself or withdraws its listing. While `RULES` is unset
the command refuses first, as `organisation` says, and claims no name: for as long as that flag
exists, a new machine sets `RULES=1` before its first `aven login`. On a fresh machine with
`--hub`, it then makes a key in memory (`keygen.ts`), connects once to claim the name, and only
then writes the key file (mode 0600) and `INSTALLATION_ID`, `HUB_URL` and `HUB_KEY_PATH` into the
installation's `.env`. The name is `--name`, else the installation's own (an `INSTALLATION_ID`
other than the placeholder `local`), else the host name; an installation that has a name claims
that one only, so a claim never renames it: its rules, its record and its messaging addresses all
carry the name. A hub with closed registration gets the `reserved` entry printed, as
`orch hub keygen` does, and the key that entry names is kept; a name reserved for other keys is
taken, like any taken name. Without `--hub` and hub settings, a node can still join from `--entry`;
it is then listed nowhere, and still gets its key (`hub-key.json`, `HUB_KEY_PATH`) at its first
login, because a sign-in commits to the node's signing key. The code of a sign-in started by the
command comes back at the loopback address, so the browser is on the node's machine; the verifier
stays in the command. A node whose machine has no browser (a server, a container) is joined, and
signed in again, in its web chat (`organisation` D14), and the command says so beside the address
it prints. The hub serves no sign-in page: the one of the first design was dropped on 2026-12-11,
before it was built. *Rejected:* a separate `aven init` (a verb before the first useful one); a
separate leave verb (one pair is enough); a join that needs the running bot (a fresh machine has
no bot yet, so the command stays).

**D5. Listings are filed under the organisation's id.** Block 2 defines it: a hash of the whole
entry the node pinned. The envelope's `org` is the same id. Two organisations at one provider are
not listed together, and a newcomer that a lying directory gave another entry (R1), in any field,
is never listed with the real nodes. New client frame `listing {orgs, box}` (the
whole set, like `allow`, with the node's box key, which `auth` does not carry; empty withdraws all and still
names the box); new hub frame `listed {org, nodes: [{name, sign,
box, since}]}`, sent to every connected node listed under that id on each change. Store:
`listings(org, name, box, since)`; the signing key comes from `names`. At most 16 listings per name
and 1000 names per id, the oldest kept. *Rejected:* the provider alone (two organisations at one
provider would be listed together); the name alone (names collide, and a captured newcomer would
be listed with the real nodes).

**D6. A listed node joins the allow list.** Routing and presence at the hub stay as they are. The
allow list puts pinned peers first, then member nodes, then listed nodes in the order they were listed, so a
flood of new listings crowds out only the newest. After authentication it is sent at once. A node in no
organisation sends a reload's list at once, as today; a node in an organisation sends a changed list (pins,
member or listed nodes) at most once a minute, so that a churn of listings and a reload together stay inside the
hub's ten lists in ten minutes, and sends none when nothing changed. A listed node
is heard only for asks in its organisation (D9, step 4). *Rejected:* a hub rule that nodes listed
under one id reach each other: a second routing rule, and the hub's code deciding who is heard.

**D7. Membership travels with every ask; one table of nodes is memory, not authority.** Every
envelope between member nodes carries the sender's box key and exactly one proof (field `proof`):
of the person's sign-in when they are signed in on the sending node, otherwise of any sign-in in
force there. The sign-in itself, with what renews it, never leaves its node. The receiver verifies
the proof for every ask with `who.verify`, reads the person and their groups from it for that ask,
and keeps nothing about people. It keeps one table, `nodes` in `state.json`: per name, the signing
key it was first proved with, the box key, since when, and per organisation until when its last
proof holds. The table says where the node may send, which keys to seal to, what `aven status`
prints, and which names a rule may use. A name keeps its first proved key beyond the proof's end
and beyond a leave, and its box key changes only in an envelope signed with that key. So the hub
names a node to each node once, as it names an organisation once (`pinnedOnceTest`): later, a hub
that lists another key under the name is not heard, even with a real member's proof behind that
key, and a rule that names a thing of that node keeps meaning the machine it was written for. For
the same reason a rule names another node only once that node is in the table: a rule written for
a name nobody proved would wait for whoever the hub lists under it first. A name that really
changes hands (released after its idle time and claimed anew) is pinned by hand in
`hub.peers.json`, as peers are today. *Rejected:* a member table, a table of known keys and kept
facts about people (the first draft: three things to keep in step, where one row per node says it
all); a handshake whose peer entry is trusted later by key alone (two states that can disagree, a
lapse to detect, renewals to keep them in step).

**D8. A node introduces itself once to the nodes listed before it, and again only when it has
something to ask.** A proof carries the person's name, mail and groups, so a node shows it to
member nodes, and otherwise only in an introduction: to a node listed before it, each time the hub
shows that node online until it has answered; and to a node of the table whose proof in that
organisation has ended, before an ask to it. An introduction is a `do` without an ask; its answer
carries the answerer's proof to a member node, and `refused: not a member` otherwise. Two new
nodes still meet, since one was listed first (ties by name). Nothing is sent when a sign-in is
renewed: the next ask or answer carries the newer proof, and a pair that exchanged nothing for
longer than a sign-in lasts meets again at its next ask. *Rejected:* introducing oneself again to
every member node after each renewal (the first draft: traffic for pairs that never talk, to keep
a table fresh that the next ask refreshes anyway); introducing oneself to every listed node (a
stranger who lists itself collects every member node's claims); to nobody unverified (two new
nodes never meet).

**D9. One envelope, one order of checks.** The existing `WireEnvelope`, version 2. The sealed
payload gains `org`, `box`, `proof` and `ask {deadline, person?, session?, act, on, edit?, input?,
speaker?, approver?}`: the model's `Ask`, field for field, and `input` for what a verb needs beyond
its thing (a call's function and arguments, a write's text, a watch's position). The
ask's id is the envelope's id, which the signature covers. Methods `do` and `done` are added for
asks that are not agent messages; messaging keeps its methods and carries the same fields. A thing
of another node is written as block 3's text form writes it, `<kind>:<node>/<name>`.
The receiver, in `src/messaging/link.ts` (pure, tested):
1. the envelope opens with the member node's keys, or the listing's: else drop, as today;
2. the deadline has not passed by this node's clock: else drop;
3. the id is not in the seen ids, and is written there before acting: else drop;
4. this node holds `org`: else `refused: not a member`;
5. the proof verifies for `org`, bound to the signing key: else `refused: not a member`;
6. the thing is on this node, and the session named is on the sender: else `refused: not allowed`;
7. `rules.check`, then the act and `rules.record`: `done ok` or `refused: not allowed`.
Cheap checks come first, so a flood costs a signature check each. *Rejected:* protocol version 3
(the hub and every installation would move at once); HTTPS between nodes (inbound ports, a second
transport and a second seal).

**D10. Once, by a deadline, no retries.** Seen ids live in `state.json` until their deadline; a
deadline beyond `TASK_EXPIRY_MS` (`expiry.ts`) is dropped, which bounds them. Defaults: a `do`
2 min, an introduction 10 min, each line of the picture 30 s, an agent message its task's expiry
(its task's seen ids still dedupe it). The receiver's clock alone judges a deadline. A `do` to a
node the hub shows offline is not sent: nobody waits two minutes for a machine that is switched
off; an agent message waits in the outbox as today. *Rejected:* retries with the same id: the
receiver would have to keep every answer to repeat it.

**D11. Answers say little.** `done` carries `ok` with a result, or `refused` with one of `not a
member`, `not allowed`, `too large`, and for a call `not approved` (the holder holds the tool risky and the
ask names nobody who approved: `shared-tools` D11). A missing thing and a missing rule are both `not allowed`, so
nobody maps a node by asking. A refusal by the act itself, after the check let the ask through, may add one
sentence for the asker (`why`, at most 500 characters: a change that no longer fits, `chat-write-path` D15),
kept in the record too; a refusal before the check, or by it, says nothing more. What an ask carries beyond its
thing (`input`: a call's function and arguments, a project to add, which the kernel has no edit for) is read by
the act alone. Content over 256 KiB (`MAX_TEXT`) is refused before sealing and
dropped on arrival. The asker uses an answer only from a member node. *Rejected:* telling `no such thing`
apart.

**D12. Asks from afar and the picture.** `<kind>:<node>/<name>` works in block 3's `allow`, `revoke` and
`rules`, and in what blocks 5 to 7 add; `--org` when the two nodes share several organisations.
`aven inventory --org [<organisation>]` (the name may be left out on a node that holds one) runs
`orch inventory` here and sends each member node a `see` of
`AContext(node, organisation)` at once, rendering block 1's document per line. Within an
organisation this supersedes `agent-inventory`'s *The fleet view asks every staged installation* and
*An installation that gives no inventory is still listed*; the ops-checkout comparison and `--probe`
stay with `ship`. *Rejected:* SSH (a deploy overlay and a key per box, and only boxes in one ops checkout).

**D13. Agent messaging between member nodes is `open`.** Each message of a task carries `ask {act: open,
on: <node>/<project>, person: owner of the asking conversation, session}`, and the receiver calls
`rules.check`, where block 3's derived rules carry the accept lists. Depth, skills and the daily
budget stay. `agents` lists a member node with the projects it opens (D14). *Rejected:* accept
lists and rules side by side for member nodes: two answers to one question.
An accept entry that names another node (`<node>/<agent>`) counts only while that node's key is pinned
by hand, in the rule it derives and in the service's acceptance alike: a member node proves a key under a
name nobody here chose, so an entry for a name nobody pinned would wait for whoever takes it first. A
member node is opened by a written rule, checked when it is written (*A rule names another node only
once it proved itself*). *Rejected:* checking the entry when the configuration loads: the first claimant
is in the table by the next reload, and the entry would count for it.

**D14. A question is not an ask.** Before a node can ask, it has to learn what there is to ask
for, and no rule can be written for that: the answer is the rules. So a member node may put one
question, what do you open to my node in this organisation, and the holder answers it from the
rules in force that name the organisation or a thing of the asking node (the model's `opensTo`,
which `available` reads): here a card for each project an `open` rule opens, and in `shared-tools`
each tool a `call` rule opens. It travels as today's `agents` and `cards`, with `org`, `box` and
`proof` like every envelope; the receiver runs steps 1 to 5 of D9 and then answers, with no check
and no line in the record, because nothing is asked for and nothing changes. The answer names
things and says nothing of who may ask, so an `open` or a `call` can still be refused.
*Rejected:* a `see` ask that the check lets through without a rule (the first draft of
`shared-tools`: an ask that is not checked); a `see` rule per opened thing (two rules for one
opening, and the second forgotten); an answer per asking person (a second meaning of the question,
and a catalogue per person on the asking node).

## Model

| Model (`openspec/model/aven.qnt`) | Requirement (`node`) | Stories |
|---|---|---|
| `allowed`: `nodeOf(a.on) == a.to` | A node answers only for what it has | `phishedSignInTest` (last ask) |
| `allowed`: `from == to or accepts(to, org, from)` | The receiver acts once, before the deadline, for a member node; A node is a member node while its proof verifies | `notAMemberTest`, `otherOrganisationTest` |
| `deliver`: `hub.sent.contains(a)` | The receiver acts once (made up by the hub) | `forgeryTest` |
| `deliver`: id not in `seen` | The receiver acts once (delivered twice) | `replayTest` |
| `mkAsk`: `org` only across nodes; `sessionAsks`: local at once, else `hasCtx` | An ask names an organisation only when it crosses nodes | `nodesRuleIsForOtherNodesTest` |
| `covers(From)`: `hostOf(session) == a.from` | A node answers only for what it has | `grantTest` |
| `askAs` from afar: `proves` (the asker's sign-in on the sending node) | A person asks another node; One envelope for every ask | `localIsLocalTest`, `remoteOperatorTest`, `shareNeedsHerSignInTest` |
| `asksAgent` = `sessionAsks(s, Open, AProject(p))` | Agent messaging between member nodes is an open ask | `agentAsksAgentTest`, `openIsNotWriteTest` |
| `leave` | `aven logout` takes the node out of an organisation | `leaveTakesItsRulesTest` |
| `join`'s see-rule on `AContext`; `reaches` | The picture across the organisation | `remoteOperatorTest`, `wholeNodeRuleTest`, `pictureNeedsARuleTest` |
| invariant `onceAndReallySent` | One envelope for every ask; The receiver acts once | all of the above |
| invariant `organisationsDoNotMix` | A listed node is heard only in its organisation; An ask names an organisation only when it crosses nodes; The picture | `otherOrganisationTest`, `wholeNodeRuleTest` |

Outside the model, and why that is safe: listings, introductions and who speaks first (the model
gives every node every sign-in at once, `live.signIns`; the order protects claims, not authority);
deadlines (a missed one is `no answer`, liveness); a hub that swaps keys (the model has no secrecy
and a node is one name in it; D7 keeps a name on the key it was first proved with, and traffic
between member nodes sealed to proved keys); answers (the model has none; D11); the question (the
model's `available` reads the holder's rules directly; D14 is how a node learns them).

## Risks / Trade-offs

- [A newcomer's introduction reaches a stranger listed earlier, or a fake listing a lying hub
  made] → that holder reads the newcomer's claims, but cannot use the proof: it is bound to the
  newcomer's key. Ask the provider for few claims (block 2). Accepted, beside R1.
- [Listing flood on an open hub: many names listed under one id] → lists grow; at 1000 a newer
  listing is refused, so a newcomer may not be listed. Oldest kept; closed registration or an own
  hub ends it. Accepted for an open hub.
- [Listing fan-out] → every change sends the whole list (up to 1000 entries) to each connected node listed
  under the id, and the listing budget (10 in 10 minutes) is per connection, so a claimed name that lists and
  withdraws itself under a public id, reconnecting, drives that traffic about ten times a connection.
  Accepted for an open hub, beside the flood; closed registration or an own hub ends it.
- [Ask flood from a listed node] → bounded by the hub's pair quota (200 envelopes, 10 MB); each
  costs a signature check and a proof verification; its id is written to `state.json` only once
  the sender's proof verifies, before anything is acted on, so a node that proves nothing cannot
  fill the list of ids seen.
- [Clocks] → deadlines are minutes and proofs end on the clock; the hub's 30 s skew warning
  stays, and `aven status` shows the skew the hub reported.
- [A hub that lies about a node at first sight] → a node that never met `server` takes the key the
  hub lists, if a real member's proof is bound to it: a member of the organisation who also runs
  the hub can be met as `server` by a newcomer. It keeps that key, so the real `server` is then
  refused and reported: the lie shows. Accepted, as R1's second face: the hub is believed once
  about an organisation and once about each node.
- [R2, R4, R5] → a phished sign-in gives that node the person's rights for as long as the sign-in
  lasts and nothing it does not have; a removal waits as long; a rogue member node skips its own
  checks. Accepted, unchanged.
- [The question shows names] → every member node learns which projects and tools a node opens to
  anybody of the organisation, whoever on it may use them. Accepted: a node cannot use what it
  cannot find, and the answer holds no rule and no person.
- [A rule for a node not met yet is refused] → the owner writes it after the two nodes met, or
  names the organisation's nodes instead (`nodes:<org>`).
- [A proof in every envelope] → one to two KB, far below 256 KiB; verification is cached by the
  proof's hash until it ends.

## Migration Plan

- **Bucket 2, no flag of its own.** Nothing here runs on a node that holds no organisation, and
  only joining, the operator's act, creates one. `hubclient.test.ts` pins the frames
  of an installation without one byte for byte, and `service.test.ts` its accept decisions.
- **Order:** the hub first (`listings` is the store's third migration, `SCHEMA_VERSION` 3: its
  `migrate()` runs nothing on a store already at the current version, so a table added without a
  version would never be created on a hub that exists; old bots never send or receive the new
  frames); then bots in any order. An old hub ignores `listing`; the node then sees no list, and
  `aven status` says the hub lists nothing.
- **Protocol:** stays 2. An older release drops `do` and `done`, and is never sent them: only a
  release that lists itself can be a member node.
- **Canary:** two nodes run by one person, a canary installation and a scratch VM, on a hub of
  their own, in a test organisation at a test provider. It proves: a fresh machine joins with `aven login`; both are
  listed and introduce themselves; `aven status` shows each a member node to the other; `aven inventory
  --org` shows both; an `allow` from afar is refused, then allowed after the owner's rule; an agent
  message between them is decided as `open`; a pair left silent past a sign-in's hours meets again
  at its next ask; `aven logout` lapses within the sign-in's hours and a new `aven login` shows the
  entry afresh; a third installation outside the organisation sends and receives the same frames
  as before (hub log).
- **Rollback:** `aven logout` on each node, then the earlier release; the listings table stays
  empty, and an earlier hub release runs on a store at version 3 as it is.

## Open Questions

- Should `aven login` fall back to a built-in public hub address when the node has none and no
  `--hub` is given? Assumed: no.
- Once all the installations one person runs are in one organisation, may `agent-inventory` drop its SSH
  fleet view (its task group 4) instead of building it?

## New words

- **listing**: a node's name and public keys at the hub under an organisation's id. It is not a
  *who* (being listed proves nothing), not a *what* (it lives at the hub, not on a node), and not a
  *rule*.
- **introduction**: an ask that asks nothing and carries the sender's proof. No verb fits: every
  verb is checked against rules, and an introduction must work before any rule can name its sender.
- **question**: what a member node puts before it asks: what do you open to my node. Not an ask: it
  has no verb, needs no rule and changes nothing (D14).
