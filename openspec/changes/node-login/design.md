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

- A new machine joins an organisation with one admission from the node that keeps its key, and the
  other nodes reach it without anybody editing a file on them.
- One envelope and one order of checks for every ask between nodes; blocks 5 to 7 add only what
  their asks carry.
- The hub learns no person, group, rule or ask, and decides nothing.
- An installation that holds no organisation behaves exactly as today.

**Non-Goals:**

- What an entry, an admission and a sign-in are, how they are verified and how a sign-in is renewed,
  what joining and leaving do on the node, and the chat's `/aven login` and `/aven logout` (block 2);
  the rules, the check, the commands' grammar and the record (block 3).
- Retries, queues, exactly-once delivery. An ask is acted on at most once; the asker asks again.
- A lapsed sign-in does not stop the bot (the exit status of `happy-supervisor`): the node stays a
  member node, and only the asks that need that person's proof fail.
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
node it speaks as the person signed in to that organisation at the command line, or `--as <person>`
when several are. *Rejected:* a hub connection of the command line's own: the hub
would replace the bot's connection, and the command line has no table of nodes.

**D4. `aven org`, `aven login` and `aven logout` drive block 2, and need no running bot.** Block 2
makes the organisation's key, its signed entry and an admission, checks an admission, pins the key
with the entry and the node's admission, keeps nothing from a refused join or a failed sign-in, and on
leaving deletes the sign-ins and the pin; the rules that named the organisation are block 3's, taken
back when it next reads the contexts. The command adds: what it shows before it asks (the entry and
the organisation's id at a join, the name and the key at an admission), the confirmation by the node's
operator, the result line, the exit status, and telling a bot that runs to read the contexts again
(`control/`; no answer is fine), after which the bot lists itself, withdraws its listing, or
introduces itself again after a new entry (D8). While `RULES` is unset `aven org create` and `join`
refuse first, as `organisation` says, and claim no name: for as long as that flag exists, a new
machine sets `RULES=1` before its first `aven org`. On a fresh machine with `--hub`, either then makes
a key in memory (`keygen.ts`), connects once to claim the name, and only then writes the key file
(mode 0600) and `INSTALLATION_ID`, `HUB_URL` and `HUB_KEY_PATH` into the installation's `.env`. The
step sits on these two because they are the first verbs a new machine runs, and the node's code names
its name and key: neither may change once an admission names them. The name is `--name`, else the
installation's own (an `INSTALLATION_ID` other than the placeholder `local`), else the host name; an
installation that has a name claims that one only, so a claim never renames it: its rules, its record,
its messaging addresses and its admissions all carry the name. A hub with closed registration gets the
`reserved` entry printed, as `orch hub keygen` does, and the key that entry names is kept; a name
reserved for other keys is taken, like any taken name. Without `--hub` and hub settings, a node still
joins; it is then listed nowhere, and still gets its key (`hub-key.json`, `HUB_KEY_PATH`) the first
time its code is printed, because an admission and a sign-in both name the node's signing key.
`aven login` only adds a person's sign-in, on a node that holds the organisation and whose entry names
a provider; `aven logout` deletes the sign-ins made on the machine itself, every account of them, and
leaves the node in and the chat people's sign-ins alone. The code of a sign-in comes back at the
loopback address when the browser is on the node's machine. Otherwise it comes through the hub's page,
to whoever holds the node's connection: the command itself when no bot runs (it connects for the
wait), else the bot, which hands a code whose state it did not issue to the command that left a
request for that state, and to nothing else. The verifier stays in the command. *Rejected:* a separate
`aven init` (a verb before the first useful one); joining through the running bot (the first draft: a
fresh machine has no bot yet).

**D5. Listings are filed under the organisation's id.** Block 2 defines it: the organisation's public
key. The envelope's `org` is the same id. Two organisations at one provider are not listed together,
and a newcomer given another organisation under the same name is never listed with the real nodes. A
new entry (a provider named, a node removed) changes no id, so no listing. New client frame
`listing {orgs, box}` (the whole set, like `allow`, with the node's box key, which `auth` does not
carry; empty withdraws all and still names the box); new hub frame
`listed {org, nodes: [{name, sign, box, since}]}`, sent to every connected node listed under that id
on each change. Store: `listings(org, name, box, since)`; the signing key comes from `names`. At most
16 listings per name and 1000 names per id, the oldest kept. *Rejected:* the provider alone (two
organisations at one provider would be listed together); the name alone (names collide, and a captured
newcomer would be listed with the real nodes).

**D6. A listed node joins the allow list.** Routing and presence at the hub stay as they are. The
allow list puts pinned peers first, then member nodes, then listed nodes in the order they were listed, so a
flood of new listings crowds out only the newest. After authentication it is sent at once. A node in no
organisation sends a reload's list at once, as today; a node in an organisation sends a changed list (pins,
member or listed nodes) at most once a minute, so that a churn of listings and a reload together stay inside the
hub's ten lists in ten minutes, and sends none when nothing changed. A listed node
is heard only for asks in its organisation (D9, step 4). *Rejected:* a hub rule that nodes listed
under one id reach each other: a second routing rule, and the hub's code deciding who is heard.

**D7. Membership is an admission, shown once; one table of nodes is memory, not authority.** A node
shows its admission in an introduction (D8, D16), and the receiver checks it with `who.admission`: it
is signed with the key the receiver pinned for the organisation, and names both the name the envelope
came from and the key that signed it. So inside an organisation the organisation, not the hub, says
which key a node's name has, and what was left of R1 is gone for member nodes. The receiver keeps one
table, `nodes` in `state.json`: per name, the signing key it was first proved with (its admission
verified), the box key, since when, and the organisations it was admitted to. A row's node is a member
node in an organisation while the newest entry this node holds there does not name its key as removed;
no provider and no clock take part. Every envelope between member nodes carries the sender's box key,
and an ask carries the proof of its person's sign-in when that person is signed in on the sending
node, and none otherwise (field `proof`). The sign-in itself, with what renews it, never leaves its
node. The receiver verifies such a proof for that ask with `who.verify`, reads the person and their
groups from it, and keeps nothing about people: a proof proves a person, never a node. The table says
where the node may send, which keys to seal to, what `aven status` prints, and which names a rule may
use. A name keeps its first proved key beyond a removal, beyond a leave and in every other
organisation of this node, and its box key changes only in an envelope signed with that key: a rule
that names a thing of that node keeps meaning the machine it was written for. For the same reason a
rule names another node only once that node is in the table: a rule written for a name nobody proved
would wait for whoever the hub lists under it first. A name gets another key in two ways. A machine set
up again has a new one: its organisation's operator removes the old key and admits the new one, and a
node lets the old key go once every organisation in which it counted that name has removed it; an
organisation thus never changes what a name means in another one. A name that really changes hands
(released after its idle time and claimed anew) is pinned by hand in `hub.peers.json`, as peers are
today. *Rejected:*
a member table, a table of known keys and kept facts about people (the first draft: three things to
keep in step, where one row per node says it all); a sign-in's proof as the mark of a member node (the
earlier design: every organisation needed a provider with renewable sign-ins, a server dropped out
when a person's sign-in ended, and adding a node needed a browser); the admission in every envelope
(bytes on every ask to say what the table holds, while a removal is checked against the key either
way).

**D8. A node introduces itself once to the nodes listed before it, and again to every listed node
after it wrote a new entry.** An introduction is a `do` without an ask; it carries the sender's
admission and the newest entry it holds (D16). A member node is answered with the answerer's own; any
other node gets `refused: not a member` and the entry, no admission. A node introduces itself to a node listed
before it, each time the hub shows that node online until it has answered. Two new nodes still meet,
since one was listed first (ties by name). Membership has no end by time, so a pair that met never
needs to meet again, and nothing is sent when a person's sign-in is renewed. The node that keeps the
key, once it wrote a new entry (a removal, a removed node admitted again, a provider), introduces
itself again to every node listed with it, each time the hub shows that node online until it has
answered: the nodes online get the entry at once, one that was offline when it comes back. *Rejected:*
introducing oneself to every listed node (every member node would write to every stranger that lists
itself under the id); to nobody unverified (two new nodes never meet); introducing oneself again
before an ask to a node whose membership ended (the earlier design, for proofs that end: an admission
does not end, and a removed node is not asked).

**D9. One envelope, one order of checks.** The existing `WireEnvelope`, version 2. The sealed payload
gains `org`, `box`, `proof?` (D7), `admission?` and `entry?` (an introduction and its answer; a
refusal `not a member` carries `entry`: D16) and
`ask {deadline, person?, session?, act, on, edit?, input?, speaker?, approver?}`: the model's `Ask`,
field for field, and `input` for what a verb needs beyond its thing (a call's function and arguments,
a write's text, a watch's position). The ask's id is the envelope's id, which the signature covers.
Methods `do` and `done` are added for asks that are not agent messages; messaging keeps its methods
and carries the same fields. A thing of another node is written as block 3's text form writes it,
`<kind>:<node>/<name>`.
The receiver, in `src/messaging/link.ts` (pure, tested):
1. the envelope opens with the member node's keys, or the listing's: else drop, as today;
2. the deadline has not passed by this node's clock: else drop;
3. the id is not in the seen ids, and is written there before acting: else drop;
4. this node holds `org`: else `refused: not a member`;
5. the sender is a member node in `org` (D7), by the table or by the admission this introduction
   carries, after this node kept a newer entry the envelope carries (D16): else `refused: not a
   member`; a proof the ask carries is verified for `org`, bound to the signing key, and names the
   person for step 7, and one that does not verify names nobody;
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
each tool a `call` rule opens. It travels as today's `agents` and `cards`, with `org` and `box` like
every envelope; the receiver runs steps 1 to 5 of D9 and then answers, with no check
and no line in the record, because nothing is asked for and nothing changes. The answer names
things and says nothing of who may ask, so an `open` or a `call` can still be refused.
*Rejected:* a `see` ask that the check lets through without a rule (the first draft of
`shared-tools`: an ask that is not checked); a `see` rule per opened thing (two rules for one
opening, and the second forgotten); an answer per asking person (a second meaning of the question,
and a catalogue per person on the asking node).

**D15. The `aven org` verbs.** Creating an organisation, admitting a node, joining with an admission,
leaving, removing and naming the provider are acts of a node's operator on an organisation and its
nodes, never a person's in it. They sit under one noun,
`aven org create|admit|join|leave|remove|provider`, so the help shows them together and `login` and
`logout` stay the person's, as `/aven login` and `/aven logout` are in the chat. Join and sign-in are
two verbs now because they are two things (`organisation`): a node is in an organisation by its
admission, which needs no provider, no browser and no network, and does not end; a person's sign-in is
optional, exists only where the entry names a provider, and ends. One verb for both made every
organisation need a provider, made a server drop out when a person's sign-in ended, and made adding a
node need a browser. Nodes are admitted first and people's sign-ins come later, so `create` names no
provider and `provider` writes the next entry whenever there is one to name. `admit`, `remove` and
`provider` refuse on any node but the one that keeps the key; `leave` refuses there while others are
admitted, since nobody could admit or remove after it, and for the last node it ends the organisation.
A join is the new node's code, the admission made from it and the admission pasted back:
`organisation-membership` D16 has the reasons for that shape and its prior art. `join` under the key
already pinned takes the newer entry instead of refusing: a removed node withdrew its listing, so
nobody introduces itself to it, and its operator brings the news. *Rejected:* `aven login` for both,
with an admission as its argument (one verb whose meaning hangs on its argument, and the coupling this
change removes); six top-level verbs (`aven join`, `aven admit`, …) beside the program's other
commands; provider flags on `create` too (two ways to one entry).

**D16. An introduction carries the admission and the newest entry.** Two fields, on an introduction
and on its answer: `admission` (the node's name and key, the time and the signature; the entry its
token held is not sent a second time) and `entry` (the organisation's newest signed entry this node
holds). A refusal `not a member` carries `entry` too, so a removed node learns why from whichever
member it asks first. The receiver keeps an entry that is valid and newer than its own
(`who.admission`), beside its pin (`orgs.json`, block 2), then checks the sender (D9, step 5). Who
carries an entry does not matter: the organisation signed it. A node that finds its own key named as
removed tells its operators once, withdraws its listing there and sends no ask in that organisation;
its context stays, because only a node's own operator ends its context. No message kind of its own: an
entry is small (at most 256 removed keys, about 12 KB), and an introduction already happens whenever
two nodes meet; after a new entry the node that keeps the key introduces itself again (D8), so the
entry travels on the one path that exists, with its deadline and its answer. *Rejected:* a message of
its own pushed to every member node (a second path with its own deadline and check, and still lost for
a member that is offline); the hub keeping the entry (the hub is believed about nothing concerning an
organisation); admissions that end and are renewed (the renewal machinery this change leaves behind).

## Model

| Model (`openspec/model/aven.qnt`) | Requirement (`node`) | Stories |
|---|---|---|
| `allowed`: `nodeOf(a.on) == a.to` | A node answers only for what it has | `phishedSignInTest` (last ask) |
| `allowed`: `from == to or accepts(to, org, from)` | The receiver acts once, before the deadline, for a member node; A node is a member node from its admission until it is removed | `notAMemberTest`, `otherOrganisationTest` |
| `deliver`: `hub.sent.contains(a)` | The receiver acts once (made up by the hub) | `forgeryTest` |
| `deliver`: id not in `seen` | The receiver acts once (delivered twice) | `replayTest` |
| `mkAsk`: `org` only across nodes; `sessionAsks`: local at once, else `hasCtx` | An ask names an organisation only when it crosses nodes | `nodesRuleIsForOtherNodesTest` |
| `covers(From)`: `hostOf(session) == a.from` | A node answers only for what it has | `grantTest` |
| `askAs` from afar: `proves` (the asker's sign-in on the sending node) | A person asks another node; One envelope for every ask | `localIsLocalTest`, `remoteOperatorTest`, `shareNeedsHerSignInTest` |
| `asksAgent` = `sessionAsks(s, Open, AProject(p))` | Agent messaging between member nodes is an open ask | `agentAsksAgentTest`, `openIsNotWriteTest` |
| `leave` | `aven org leave` takes the node out of an organisation | `leaveTakesItsRulesTest` |
| `join`'s see-rule on `AContext`; `reaches` | The picture across the organisation | `remoteOperatorTest`, `wholeNodeRuleTest`, `pictureNeedsARuleTest` |
| invariant `onceAndReallySent` | One envelope for every ask; The receiver acts once | all of the above |
| invariant `organisationsDoNotMix` | A listed node is heard only in its organisation; An ask names an organisation only when it crosses nodes; The picture | `otherOrganisationTest`, `wholeNodeRuleTest` |

What the model must change (a task of `organisation-membership`, not done here): a pin is the
organisation's key, and the provider and the removed keys are read from the newest entry a node holds,
so `pinOf` splits in two; `accepts(b, o, n)` reads an admission of `n`'s name and key signed with the
key `b` pinned, and the removed keys `b` knows of, in place of `validSignIns`; `join` takes an
admission, not a sign-in or the directory (`hub.directory` and `direct` go); new actions `admit`,
`remove` and `provider` write the next entry on the node that keeps the key, and one hands an entry to
a node, so that a member that has not got it still accepts the removed node; `signIn` and `proves`
stay, for persons only; invariant 3 (`hubAdmitsNobody`) speaks of the nodes the organisation's key
admitted, and invariant 5 (`removalIsBounded`) of a person's sign-ins, not of a node's membership.
`notAMemberTest`, `leaveTakesItsRulesTest` and `phishedSignInTest` follow.

Outside the model, and why that is safe: listings, introductions and who speaks first (the model
gives every node every admission at once; the order protects claims, not authority);
deadlines (a missed one is `no answer`, liveness); a hub that swaps keys (the model has no secrecy
and a node is one name in it; D7 keeps a name on the key it was first proved with, and traffic
between member nodes sealed to proved keys); answers (the model has none; D11); the question (the
model's `available` reads the holder's rules directly; D14 is how a node learns them).

## Risks / Trade-offs

- [A newcomer's introduction reaches a stranger listed earlier, or a fake listing a lying hub
  made; a stranger introduces itself and reads the refusals] → it reads the organisation's entry (its
  provider, the removed keys) and, from the list, the nodes' names and keys. None of it lets it in.
  Accepted.
- [Listing flood on an open hub: many names listed under one id] → lists grow; at 1000 a newer
  listing is refused, so a newcomer may not be listed. Oldest kept; closed registration or an own
  hub ends it. Accepted for an open hub.
- [Listing fan-out] → every change sends the whole list (up to 1000 entries) to each connected node listed
  under the id, and the listing budget (10 in 10 minutes) is per connection, so a claimed name that lists and
  withdraws itself under a public id, reconnecting, drives that traffic about ten times a connection.
  Accepted for an open hub, beside the flood; closed registration or an own hub ends it.
- [Ask flood from a listed node] → bounded by the hub's pair quota (200 envelopes, 10 MB); each
  costs a signature check, and an introduction an admission check; its id is written to
  `state.json` only once the sender is a member node, before anything is acted on, so a node that
  shows no admission cannot fill the list of ids seen. A refusal carries the entry, at most about
  12 KB, and counts in the same quota.
- [Clocks] → deadlines are minutes and a person's proof ends on the clock; membership does not.
  The hub's 30 s skew warning stays, and `aven status` shows the skew the hub reported.
- [The code and the admission travel by whatever channel the two operators use] → who can change the
  code on its way gets their own key admitted, and the real node's join then fails, which shows it;
  who can change the admission can give a newcomer an organisation of their own under the same name.
  So `admit` shows the name and the key it admits, `join` shows the organisation's id before it asks,
  and the two operators compare. Accepted.
- [A machine set up again, in two organisations] → a node that counted its name in both keeps the old
  key until both have removed it (D7), and drops the machine meanwhile, telling its operators. Pinning
  the new key in `hub.peers.json` ends that at once. Accepted.
- [A removal reaches a member only with the entry] → a removed node is refused by a member once that
  member holds the entry that names it: at once for the members online when the removal is made,
  otherwise from its next introduction with any member that holds it. A hub that drops envelopes
  delays this and nothing else. Accepted.
- [No removal by itself] → disabling a person at the provider ends that person's sign-ins, as
  before, and takes no node out; a node that leaves stays a member node to the others. An operator
  of the node that keeps the key removes a node.
- [One node keeps the key] → if its key file is lost or its operator is gone, nobody can admit,
  remove or name a provider: the entry is frozen, and the members go on. Backing the key up is the operator's matter;
  nothing copies it between nodes.
- [R2, R4, R5] → a phished sign-in gives that node the person's rights for as long as the sign-in
  lasts and nothing it does not have; a removal waits as long; a rogue member node skips its own
  checks. Accepted, unchanged.
- [The question shows names] → every member node learns which projects and tools a node opens to
  anybody of the organisation, whoever on it may use them. Accepted: a node cannot use what it
  cannot find, and the answer holds no rule and no person.
- [A rule for a node not met yet is refused] → the owner writes it after the two nodes met, or
  names the organisation's nodes instead (`nodes:<org>`).
- [A proof in every ask made for a signed-in person] → one to two KB, far below 256 KiB;
  verification is cached by the proof's hash until it ends.

## Migration Plan

- **Bucket 2, no flag of its own.** Nothing here runs on a node that holds no organisation, and
  only creating or joining one, the operator's act, makes it hold one. `hubclient.test.ts` pins the frames
  of an installation without one byte for byte, and `service.test.ts` its accept decisions.
- **Order:** the hub first (`listings` is the store's third migration, `SCHEMA_VERSION` 3: its
  `migrate()` runs nothing on a store already at the current version, so a table added without a
  version would never be created on a hub that exists; old bots never send or receive the new
  frames); then bots in any order. An old hub ignores `listing`; the node then sees no list, and
  `aven status` says the hub lists nothing.
- **Protocol:** stays 2. An older release drops `do` and `done`, and is never sent them: only a
  release that lists itself can be a member node.
- **Canary:** two nodes run by one person, a canary installation and a scratch VM, on a hub of their
  own, in a test organisation the canary creates. It proves: a fresh machine joins with
  `aven org join` and the admission the canary made from its code; both are listed and introduce
  themselves; a test provider named afterwards reaches the VM, and a person signs in there;
  `aven status` shows each a member node to the other; `aven inventory --org` shows both; an `allow`
  from afar is refused, then allowed after the owner's rule; an agent message between them is decided
  as `open`; `aven logout` on the VM leaves both member nodes; the canary removes the VM, which is
  refused at once and tells its operator, and which comes back with `aven org join` once it is
  admitted again; `aven org leave` and a new `aven org join` show the entry afresh; a third
  installation outside the organisation sends and receives the same frames as before (hub log).
- **Rollback:** `aven org leave` on each node, the one that keeps the key last, then the earlier
  release; the listings table stays empty, and an earlier hub release runs on a store at version 3
  as it is.

## Open Questions

- Should `aven org create` and `join` fall back to a built-in public hub address when the node has
  none and no `--hub` is given? Assumed: no.
- Once all the installations one person runs are in one organisation, may `agent-inventory` drop its SSH
  fleet view (its task group 4) instead of building it?

## New words

- **listing**: a node's name and public keys at the hub under an organisation's id. It is not a
  *who* (being listed proves nothing), not a *what* (it lives at the hub, not on a node), and not a
  *rule*.
- **introduction**: an ask that asks nothing and carries the sender's admission and the newest entry
  it holds. No verb fits: every verb is checked against rules, and an introduction must work before
  any rule can name its sender.
- **question**: what a member node puts before it asks: what do you open to my node. Not an ask: it
  has no verb, needs no rule and changes nothing (D14).
