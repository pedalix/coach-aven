# The messaging hub — operations

The hub relays agent messages between installations (`docs/agent-messaging.md`). It is a Cloudflare
Worker with one Durable Object (`hub/`; OpenSpec `messaging-hub`, opened to any installation by
`hub-open-network`).
- **Connections.** Every installation's bot keeps one outbound WebSocket to the hub and claims its name
  with a signed challenge.
- **Envelopes.** The bot sends envelopes the hub cannot read: sealed end to end between the two
  installations.
- **What the hub does.** It admits names, routes an envelope only to an installation that allows its sender, keeps
  undelivered envelopes for 7 days, and reports presence, removals and expiries.
- **What it does not decide.** Which agent may ask which: the receiving installation decides that.

Every node is untrusted by default: the hub, the installations and their sandboxes. The hub sees
installations, never agents: agent names, the method and the task id travel sealed.

## Names

- **Uniqueness.** An installation's name (`[a-z0-9-]{1,32}`) is unique on its hub.
- **Claiming.** The first key that connects with a free name gets it, and one key holds one name. New
  names are limited per address and day: per IPv4 address, or per IPv6 /64.
- **Release.** A name whose key has not connected for `idleDays` (180) is released, unless it is
  reserved. The installations that pinned it hear that it was removed, and anyone may claim it again.
- **Reserved names.** The hub's configuration reserves names, for the keys listed (an operator's own
  installations) or for nobody (`null`). `local` and `hub` are reserved for nobody on every hub. A reserved
  name is never released, and no other key can take it.
- **Bindings are stored.** The hub stores every name's binding to the key that last used it, whether the
  name was claimed or admitted as reserved. Dropping a name from `reserved` ends its protection, not its
  binding: it stays with that key, as a claimed name would.
- **The key is the identity, the name only a handle.** Peers pin keys, so a name that changes hands can
  neither read nor forge anything: its new key fails every pin, and the receiver logs `bad signature from
  <name>`.
- **Other hubs.** `<name>@<host>` is kept for addresses on other hubs (federation) and refused for now.

## Deploying it (from the operator's ops repo)

1. Copy `hub/wrangler.example.toml` to the ops repo as `wrangler.toml`, and set the route to the hub's own
   domain: `routes = [{ pattern = "hub.example.com", custom_domain = true }]`.
2. Write `HUB_CONFIG`, the registration policy, and store it as a secret (`wrangler secret put HUB_CONFIG`):
   ```json
   { "registration": "open",
     "reserved": { "home": { "sign": [{ "key": "<orch hub keygen output>" }] },
                   "bluefin": { "sign": [{ "key": "<…>" }] },
                   "northwind": null },
     "limits": { "claimsPerIpPerDay": 5, "idleDays": 180 } }
   ```
   - `registration`: `open` (the default: anyone may claim a free name) or `closed` (no new claims:
     reserved names, and names already bound to a key, keep connecting with their keys; anyone else is
     refused `closed`, whatever name it asks for).
   - `reserved`: a name maps to `{"sign": [{"key", "notAfter"?}]}`, the keys that may hold it (a list, so a
     rotation can overlap), or to `null`, nobody.
   - `limits`, all optional (defaults):
     - `claimsPerIpPerDay` (5): new names one address may claim per day;
     - `idleDays` (180): days without a connection before a claimed name is released;
     - `pairEnvelopes` (200) and `pairBytes` (10 MB): what one sender may have waiting for one recipient;
     - `backlogEnvelopes` (1000) and `backlogBytes` (50 MB): what may wait for one recipient from everyone;
     - `allowMax` (1000): installations one allow list may name.
   - A configuration in the version-1 shape (`{"installations": …}`) is refused, and so is any key the hub
     does not know, at any level: a misspelt `"registraton": "closed"` must not leave a hub open. The hub
     then admits nobody, logs `hub.config.invalid` naming the problem, and `/health` answers 503, so the
     check after a deploy fails.

   Keep the readable copy in the ops repo (`hub.config.json`). It holds public keys only.
3. Sentry, optional: `wrangler secret put SENTRY_DSN` (the bots' DSN will do), and a `SENTRY_ENVIRONMENT`
   var that tells the hub's events apart (default `hub`). `--var SENTRY_RELEASE:<git sha>` on the deploy
   tags them with the version.
4. `wrangler deploy` (from the ops repo, with `hub/` of this repo as the source).

The hub's state lives in the object's SQLite and survives deploys: outboxes, names, allow lists, tombstones
and the schema version. A deploy drops every socket, and the bots reconnect.

## Joining a hub

A node is in an organisation by an admission: the organisation's own signature over the node's name and signing key. It
has no end date, needs no hub, no identity provider and no browser, and a sign-in of a person neither makes nor keeps a
node a member. An installation that joins no organisation pins its peers by hand instead
([Outside any organisation](#outside-any-organisation-pins-by-hand)).

Run the commands on the node's machine, as the bot's user and with the bot's `AVEN_DIR`. They need no running bot. In a
container installation they run in the bot's container, whose image has `aven` on its path; from
`<installation directory>/compose/`: `docker compose exec bot aven status`. Every one needs `RULES=1` in the node's
`.env` ([`rules.md`](rules.md)); without it the command stops before it reads or writes anything.

### `aven org`: the node's operator

The organisation is a key. It is made on one node, whose operator is the organisation's operator, and its private half
never leaves that node (`org-keys/<name>.json`).

1. **Create.** `aven org create bluefin` on `laptop` makes the key, signs the first entry (it names no provider) and
   admits `laptop` itself. Nothing is sent anywhere.
2. **Admit.** On `vm`, `aven org join` with nothing after it prints `vm`'s code: its name and signing key, which is no
   secret (`aven status` shows it too). On `laptop`, `aven org admit bluefin <code>` shows the name and key it admits
   and prints one admission, a token. The
   admission names one key, so it is useless on any other node.
3. **Join.** On `vm`, `aven org join <admission>` checks both signatures, checks that the admission names `vm`'s own name
   and key, shows the entry and the organisation's id, and pins the key once its operator confirms. Compare the key at
   step 2 and the id at step 3 with the other operator: that is what stands against a code or an admission changed on its
   way.
4. **Remove, name a provider.** On the node that keeps the key, `aven org remove bluefin stray` names `stray`'s key as
   removed, and `aven org provider bluefin --issuer … --client … --operators …` names the identity provider where
   people are to sign in (`--none` takes it away). Each signs the next entry, one number up; the newest a node holds
   counts. A node removed is no member node to the others from then on, and admitting its key again takes it off the
   list.
5. **Leave.** `aven org leave bluefin` takes this node out. On the node that keeps the key it is refused while another
   node is admitted, since nobody could then admit or remove; for the last node it ends the organisation. The node's own
   organisation is never left: `DEFAULT_ORG` names another one first ([Linking two installations](#linking-two-installations)).

Losing the key file freezes the organisation: its nodes go on, and nobody can admit, remove or change the entry. Back it
up; no node copies it.

Steps 1 to 4 are in the node's web chat too, for its operators, but for the provider: **Add organisation** at the end of
its navigation, **Nodes** beside the name of an organisation whose key it keeps ([`web.md`](web.md#organisations)).

The node has no hub in all of this. It is the next part that needs one: a node that holds an organisation and is on a hub
lists itself under the organisation's id, and its peers find it there ([Organisations at the hub](#organisations-at-the-hub)).

### Linking two installations

With `RULES=1` every installation has an organisation of its own: the one `DEFAULT_ORG` names, or one it made at its
first start when it held none, named by its `INSTALLATION_ID` ([`runtime-config.md`](runtime-config.md#organisations-orgsjson-signins)).
A link between two installations is membership: both in one organisation. No other command and no other transport.

An owner's installation is linked to a client's as **the second member of the client's organisation**, so that a rule
the client writes for its organisation (`nodes:caldora open project:shop`) reaches the client's installation and the
owner's, and nobody else. Either way round works, with the steps above:

- the client's installation keeps its own organisation (it made it at its first start), and the owner's is admitted into
  it: on the owner's machine `aven org join` prints its code, the client's operator admits it there (`aven org admit
  caldora <code>`, or **Nodes** in its web chat), and the owner's machine joins with the admission;
- or the owner's installation makes the client's organisation and keeps its key, admits the client's installation, which
  joins and sets `DEFAULT_ORG=caldora` so that it is its own there.

Two clients are never members of one organisation: a rule for one client's organisation would reach the other. What
passes over the link is what the deciding installation's rules let; agent tasks between the two are asks to `open` a
session there, decided by those rules. Pins in `hub.peers.json` keep working for agent tasks between installations in no
common organisation.

### `aven login <organisation>`: a person

A person signs in on a node only where the organisation's entry names a provider. The command prints the provider's
address; open it in a browser on the same machine and sign in with your own account: it comes back to
`http://localhost:8735/signin`.

In a chat it is `/aven login bluefin` (in the web chat also the **Sign in** button), and the browser can be anywhere:
the provider sends it back to the hub's page `/signin` with the answer, and the hub hands it to the node that asked, on
its live connection. The page names the node and asks before it passes anything on: go on only if you started the
sign-in yourself. The hub keeps no code and logs none.

Either way the sign-in is the person's own, kept on that node (`signins/bluefin/…`, directory 0700, file 0600);
`aven logout bluefin`, or `/aven logout bluefin` in the chat it was made in, deletes it.
Neither moves the node: it stays a member node. Where the provider's first token carries no `auth_time`, the sign-in
counts the entry's `signInHours` from then and is never renewed.

A sign-in names a person to the nodes that receive an ask: the ask carries it, and a rule that names a person or a group
needs it ([`rules.md`](rules.md#who)).

### `aven start`

`aven start` runs the bot with the web chat, as `orch web` does ([`web.md`](web.md)); `aven start slack` and
`aven start teams` run it with that chat; in a container installation the bot's service is what starts it. A node
that holds an organisation and is on a hub lists itself there under the organisation's id when it connects,
introduces itself to the nodes listed before it that the hub shows online, and counts each that answers with its
admission as a member node ([The link between member nodes](#the-link-between-member-nodes)).

### `aven status`

What the installation's files say, with or without a running bot; exit status 0 unless they cannot be read. It shows the
hub the node is on (or that it is on none), each organisation it holds with its id, the entry's number and the provider
if one is named, the sign-ins on this node with their ends, and the nodes the bot counts as member nodes. With `RULES`
off, a last line says that the node counts none of these organisations; nothing is deleted.

### Outside any organisation: pins by hand

1. On the installation's box:
   - set `INSTALLATION_ID` (its name: not `local` or `hub`) and `HUB_KEY_PATH` in `.env`;
   - run `orch hub keygen`. It writes the key file (mode 0600; the private keys never leave the box) and
     prints the public halves: a `reserved` entry for the hub's configuration, and the peers' entry.
2. At the hub:
   - **open hub:** nothing to do — the bot claims its name when it first connects;
   - **protecting the name** (an operator's own installations, or any hub with closed registration): add
     the printed `reserved` entry to `HUB_CONFIG` and deploy, *before* the bot first connects.
3. Pin both ways:
   - add `{"<name>": {"keys": [{"sign": "…", "box": "…"}]}}` to the `hub.peers.json` of every installation
     that should talk to it, and its peers' entries to its own;
   - the file sits beside `projects.config.json`, and `deploy.sh export`/`import` carry it;
   - run `/aven reload` on each.
4. Set `HUB_URL=wss://hub.example.com` on the new installation and restart its bot. The log says
   `agent messaging: hub client for <name> → …`. A missing name or key file is a loud error, and messaging
   inside the installation keeps working without the hub.

## Who hears from whom

- **Pins are the allow list.** An installation's pinned peers (`hub.peers.json`) are its allow list at
  the hub — for a node in an organisation, also its member nodes and listed nodes after them
  ([The link between member nodes](#the-link-between-member-nodes)). The bot sends them after every connect, and
  again when a `/aven reload` changes them.
  - The hub routes an envelope only to an installation whose list names its sender. These are exactly the
    senders whose envelopes the installation can verify; the hub just drops the others before they take a
    place in the mailbox.
  - Which agent may ask which stays with the agents' `accept` lists, which never leave the installation.
- **`unknown installation`** is the same answer for three cases: a name nobody holds, a removed one, and
  one whose allow list does not name the sender. So the hub does not tell a sender who exists. When it is your own
  peer, check that it pinned you: the asking agent is told so.
- **Presence and removals.**
  - An installation sees another online only when each is on the other's allow list: pinned, or listed in an
    organisation both hold.
  - A removal reaches the installations whose allow list names the removed name.
  - No installation learns the list of names on the hub, beyond the nodes listed under an organisation it holds.
- **Allow lists are cheap.** An unchanged list changes nothing and tells nobody anything. A changed one
  sends a fresh view only where a relationship changed: an installation that does not allow the sender
  hears nothing. The hub takes at most 10 lists per connection in 10 minutes. The next one closes the
  connection (`allow throttled`), so that the bot reconnects after its backoff and sends its current list
  once, under a fresh budget. A bot sends one list per connection and one per reload that changed its pins,
  so this happens only as fast as an operator reloads. A node in an organisation sends any changed list at most
  once a minute, which stays under that budget.
- **Quotas.** If either limit is reached, the envelope is refused `rejected: backlog`:
  - 1000 envelopes or 50 MB waiting for one recipient;
  - 200 envelopes or 10 MB from one sender to one recipient, so one peer cannot fill a mailbox for the
    others.
- **Why pins and installation keys.** An agent is not a cryptographic principal — the installation that runs it
  is — so keys per agent, group keys and the hub as a certificate authority were rejected: the hub never vouches for
  anyone. Pins grow with pairs (50 installations in a full mesh are 1225 pairs, and one key rotation touches up to 49
  peers); the steps after them are pairing codes, then organisation keys, then well-known names (OpenSpec
  `hub-open-network`).

## Organisations at the hub

An organisation is a key (OpenSpec `organisation`, `node`). The hub helps its nodes find each other.
It decides nothing about them and holds nothing about an organisation but its id and the nodes listed under it. Who is a
member is proved between the nodes, with admissions the hub never sees.

- **No directory.** The hub keeps no list of organisations, serves no entry and takes no setting for one: a `HUB_CONFIG`
  with an `orgs` key is refused like any other unknown key, and `GET /orgs/<name>` is the 404 every unknown path gets. A
  newcomer gets the organisation's entry with its admission, signed by the organisation, so the hub is believed about
  nothing concerning an organisation.
- **The id.** An organisation's id is its public key. To the hub it is an opaque string: the hub does not know a name, a
  provider or a member.
- **Listings.** A node lists itself under the id of each organisation it holds.
  - The hub sends the list of an id (each node's name, public keys and since when) to the nodes listed under that id,
    when it changes, and to nobody else. An installation that never lists itself never hears of a listing.
  - A listing routes nothing and proves nothing: who reaches whom stays with the allow lists, and a listed node is
    counted a member node only once it shows its admission.
  - Two organisations never share an id, whatever their names or their provider: an id is a key. A new entry (a node
    removed, a provider named) changes no id, so it changes no listing.
  - A node sends its whole set at once. The hub takes at most 10 sets per connection in 10 minutes, a budget apart from the
    allow lists'; the next one closes the connection (`allow throttled`), and the bot sends its current set once after it
    reconnects.
  - Limits: 16 listings per name and 1000 names per id. The oldest are kept: a newer listing past a limit is refused and
    logged (`hub.listing.capped`), never an older one dropped.
  - A removed or released name's listings go with it, and the nodes listed beside it get the list without it. A reserved
    name whose key rotates is sent again to the nodes listed beside it.
  - A node the organisation removed withdraws its listing, so nobody introduces themselves to it.
- **The sign-in page.** `/signin` is answered by the Worker alone. It names the node a sign-in is for, asks whether to go
  on, and only a confirmed answer reaches the object, which hands it to that node's live connection and keeps nothing. A
  node that is connected, one that is not and a malformed request get the same page, so the page tells nobody who is
  online.
- **What the hub cannot do.** It cannot make a node a member, remove one or name a provider: it has no key of the
  organisation. A hub that lists a stranger under an id gets nothing from it: a listed node is heard only once its
  admission verifies.

## The link between member nodes

Nodes that hold one organisation ask each other through the hub without pinning each other: the link (OpenSpec
`node`). It needs `RULES=1`, the organisation joined (`aven org join`) and a hub (`HUB_URL`). A node that holds no
organisation sends and hears exactly what it did before.

**Member nodes.** For a node, another node is a member node of an organisation when it showed an admission that verifies
under the key this node pinned for the organisation and names both the name the envelope came from and the key that signed
it, and the newest entry this node holds does not name that key as removed. No provider, no hub and no clock take part, so
a member node stays one when nobody is signed in on it. Inside an organisation, the organisation and not the hub says which
key a name has.

- **Introductions.** On presence, a node introduces itself to each node listed before it in the organisation that the hub
  shows online and has not answered yet: an envelope with its admission and the newest entry it holds, and no ask, ten
  minutes to answer. The other node verifies it and answers with its own admission and entry; from then on each counts the
  other. Nothing is sent again when a person's sign-in is renewed. A stranger listed under the id, whose admission does not
  verify, is answered `not a member`, which carries the entry and no admission: it collects nobody's.
- **A new entry travels the same way.** After the node that keeps the key signs the next entry, it introduces itself again
  to every node listed with it, each time the hub shows that node online until it answered. A node keeps the valid entry
  with the highest number, whoever carried it, because the organisation signed it. A removed node learns why from the
  `not a member` of the first member it asks, tells its operators once, withdraws its listing and asks nothing more there.
- **The table of nodes** in `state.json`: per name, the signing key it first proved itself with, its box key, since when,
  and the organisations it was admitted to. Nothing about people: who asked is the ask's proof's, for that ask alone.
- **A name keeps its first key.** A hub that later lists another key under that name is not heard, and the node's
  operators are told once (``The hub lists `server` with another key than the one it proved itself with here``). A machine
  set up again has a new key: its organisation's operator removes the old key and admits the new one
  ([A node of an organisation](#rotating-keys)). Only a pin in
  `hub.peers.json` replaces the key of a name that really changed hands.
- **The allow list.** After its pins, a node in an organisation names the member nodes it counted, then the other
  nodes listed there: 1000 names at most, the newest listed left out first. A changed list goes at most once a minute.

**The envelope.** An envelope between member nodes is sealed end to end like any other (*Envelopes* above): the hub
sees the two nodes, never what is inside. Sealed inside, besides the method and its content:

| Field | What |
| --- | --- |
| `org` | the organisation's id, never its name |
| `box` | the sending node's encryption key |
| `admission`, `entry` | on an introduction and its answer, and `entry` on a refusal `not a member` |
| `proof` | on an ask: a proof of the asking person's sign-in on the sending node, where they are signed in there, else none |
| `ask` | on an ask only, as below |

An ask is the method `do`, its answer `done`. The ask carries its deadline; for whom (`person`) and from which session
(`session`); the verb (`act`) and the thing on the receiving node (`on`, `<kind>:<node>/<name>`); a change's `edit`;
what the verb needs beyond its thing (`input`: a call's function and arguments); and, for the record, who spoke
(`speaker`) and who approved (`approver`). The question what a node opens is the method `agents`, its answer `cards`
([Another node's tools](#another-nodes-tools)). A proof names a person, their e-mail and groups: a node shows it only to
member nodes. It proves a person, never a node.

**The receiver's order.** Cheap checks first, so that a stranger's flood costs a signature check each:

| # | The receiver checks | Else |
| --- | --- | --- |
| 1 | the envelope is from another node to this one; it opens with the sender's pin, else the key the table keeps, else its listing's; unless the sender is pinned, it is made in an organisation that lists the sender or in which the table keeps it | dropped |
| 2 | it has a deadline that has not passed by this node's clock and is at most the task expiry (eight days) away; an ask's input is at most 256 KiB | dropped |
| 3 | its id is new; it is written down before anything is acted on | dropped |
| 4 | this node holds the organisation the ask is made in | `refused: not a member` |
| 5 | the sender is a member node there, by the table or by the admission the envelope carries, and the organisation did not remove its key; then the ask's proof, if any, names its person | `refused: not a member` |
| 6 | the thing is on this node, and the session the ask names runs on the sender | `refused: not allowed` |
| 7 | the rules' check ([`rules.md`](rules.md)), then the act | `ok`, or `refused: not allowed`; the act may still refuse `not allowed`, `not approved` or `too large` |

- Dropped is no answer at all. Steps 2 and 3 are for an ask, an introduction and the question; the question stops after
  step 5.
- A proof that does not verify names nobody: the ask is decided without a person, and only a rule that needs none can let
  it through.
- One line in the node's record for every ask it refused at step 6 or later, or acted on (`via: link`). An envelope
  refused `not a member` leaves none.
- A proof the node cannot verify for want of the provider's keys refuses nothing: the ask is left without an answer.
- What a node acts on today: a call of one of its tools ([Another node's tools](#another-nodes-tools)), and, where the
  bot writes its configuration, a change of one of its projects or of the node
  ([`runtime-config.md`](runtime-config.md#changes-from-the-chat-config_writes)). Any other ask the check lets through is
  answered `refused: not allowed`. A rule is written on the node that holds its thing ([`rules.md`](rules.md#what)).

**Deadlines.** Each ask is sent once, never again.

- An ask: two minutes by default; never further than the task expiry, less 30 s for clocks that differ. The receiver's
  clock judges it.
- An introduction: ten minutes. The question: two minutes.
- The asker ends an ask `no answer` at its deadline, by its own clock, whatever was sent: the other node may have acted
  on it.
- The receiver keeps each ask's id until its deadline (in `state.json`), so an ask delivered twice, around a restart
  too, is acted on once.

**Answers.** An answer is `ok` with a result, or `refused` with one of four reasons, and nothing else: a thing that is
not there and a rule that is missing read alike, so nobody maps a node by asking.

| Reason | Means |
| --- | --- |
| `not a member` | the receiver does not count the sender as a member node of the organisation the ask is made in |
| `not allowed` | the thing is not on the receiver, no rule covers the ask, or the act refused it |
| `not approved` | a call of a tool its holder holds risky named nobody who approved it |
| `too large` | the answer's result would be over 256 KiB |

A refusal by the act may carry `why`: one sentence for the asker, at most 500 characters, such as why a change no
longer fits. A refusal before the check, or by it, carries none. An answer carries the answerer's proof only to a member
node, and the asker uses an answer only from a member node.

**How an ask ends for the asker.**

| Outcome | When |
| --- | --- |
| `ok` | answered, with the result |
| `refused: <reason>` | a member node answered `not allowed`, `not approved` or `too large`, perhaps with its `why` |
| `not a member` | the answer comes from a node that is no member node here, as a refusal `not a member` always does; or this node introduced itself first, and the other node still is no member node here |
| `no answer` | nothing by the deadline; at once, with nothing sent, for a node the hub shows offline or with no hub connection |
| `not a member`, nothing sent | the other node is in no organisation with this node, is no member node of it, or this node was removed from the organisation |
| `signed out`, nothing sent | the ask is a person's and no sign-in of theirs on this node is in force; its text says to run `aven login bluefin`, or, where the entry names no provider, that the organisation has nodes and no people |
| `no organisation`, nothing sent | the session's project is in no organisation, or the node does not hold the one named |
| `which organisation`, nothing sent | the ask names no organisation, and the asking person is signed in to several the other node is in too. Its text names `--org`, which no command takes yet; only `add project:<node>/<slug> in context:<org>` names the organisation |
| `too large`, nothing sent | the ask's input is over 256 KiB |
| `rejected: <reason>` | the hub refused the envelope |

## Another node's tools

A project of an organisation plugs another node's tool as `"<node>/<name>"` in its `tools` field (`"server/monitoring"`,
[`runtime-config.md`](runtime-config.md#node-tools-tools)). The tool and its credential stay on the node that holds it,
which decides every call ([`security.md`](security.md#tools-of-the-node)) and opens a tool only by a `call` rule
written there ([`rules.md`](rules.md#opening-the-nodes-tools-to-other-nodes)). Two things travel over the link: the
question what a node opens, and the calls.

**The question.** What do you open to my node in this organisation?

- **When it is asked:** at the start and at `/aven reload`, of each node a project plugs from, in that project's
  organisation; afresh before a change plugs one of its tools in; and when an agent calls `agents`
  ([`agent-messaging.md`](agent-messaging.md#between-member-nodes)). No timer.
- **The answer:** each tool a `call` rule in force opens to the organisation, to one of its groups or to a thing of the
  asking node, with its name, whether its holder holds it risky, and its functions as its server last listed them
  (name, description, input schema); beside them a card for each project an `open` rule opens likewise. No rule and no
  person is in it, and a project of another organisation is never shown in this one's name.
- **The holder** answers after steps 1 to 5 of the receiver's order, with no check and no line in its record: nothing
  is asked for and nothing changes. A node that is no member node gets `not a member`. An answer over 256 KiB is not
  sent.
- **The asker** uses the answer only from the node it asked, in the organisation it asked in. For a plugged tool it
  waits 30 s and keeps the tools of the answer in `catalogue.json`, with its time, per node and organisation; no answer
  leaves the kept one as it was. A session's server for that tool lists the kept functions, and nothing is asked per
  session. The file is a cache: deleting it loses only what is shown until the next answer. An agent's `agents` waits
  10 s, and keeps no tools.

**A call** is one ask:

1. The calling node checks what it can: whoever spoke may write into the session, the tool is plugged into the project,
   and a call the kept answer marks risky was approved in the conversation (ten minutes).
2. It sends `call` on `tool:server/monitoring`, with the session, its owner as `person`, the speaker, the approver and
   `input: {function, arguments}`, in the project's organisation, with a two-minute deadline. The ask carries the
   owner's own proof where the owner is signed in on this node; otherwise it names the owner beside a proof of the
   node, which a `nodes:` or a `project:` rule can cover and a group's cannot.
3. The holder runs the receiver's order and its check of `call` on `tool:monitoring`, then its tool with its own
   credential, and stops five seconds before the deadline. A server's error or that limit is a tool error inside an
   `ok` answer; a credential the holder cannot resolve now reads `the tool cannot be called on its holder now`, and
   only its own log says why.
4. The answer carries the MCP result as the server gave it (`content`, `isError`), but for the tool's credential
   values, which read `[redacted]`.

A call is never sent twice: `calls.json` keeps a key of each call in flight, never its content. Both nodes write one
record line for the call, without its arguments or its result.

**What a call that brings no result reads.** A tool error with one reason:

| The agent reads | Where it stopped |
| --- | --- |
| `not plugged in` | this node: a reload took the tool out of the project |
| `not approved` | this node: the approval was refused or timed out; or the holder holds the tool risky and the call named no approver, and then this node asks it again what it opens, so that the next call waits for an approval |
| `not allowed` | the holder's check, or a tool the holder no longer has |
| ``not allowed; `<owner>` is not signed in to `<org>` on this node: `/aven login <org>` `` | the same, in a chat session whose owner has no sign-in of their own in the organisation on this node. They sign in there and ask again. The one person of a web chat without an identity provider counts as the person signed in at the command line, where exactly one is |
| ``not allowed; `mcp:<e-mail>` is not signed in to `<org>` on this node: `aven login <org>` at the node's command line`` | the same, in a person's own client's session, where the people's endpoint listens on loopback and nobody's sign-in at the command line is in force ([`agent-messaging.md`](agent-messaging.md#a-persons-own-client-at-a-projects-path)) |
| `not a member` | the holder is no member node here, or does not count this node as one; or the project's organisation is not one this node holds |
| `no answer` | nothing by the deadline; the holder offline, or no hub connection; the hub refused the envelope |
| `too large` | the input or the result is over 256 KiB |
| `outcome unknown; not sent again` | the bot restarted after the call was sent |

## Removing an installation

To cut an installation off, reserve its name for nobody (`"northwind": null`) and deploy. On its first
request the hub does all of this, whether the installation is connected or not, and with or without
envelopes waiting for it:
- tombstones the name (`revoked`);
- drops its outbox and allow list, and closes its connection;
- reports it removed to the installations whose allow list names it, whose open tasks with it end
  `failed: peer removed` (an offline one hears of it when it next connects).

Reserving a name for another key does the same to whoever holds it now, and the new key takes the name
when it connects.

Dropping a name from `reserved` cuts nobody off. It ends the protection: the name stays bound to the
key that last used it, and is released like any claimed name after `idleDays` without a connection.

Dropping a peer from one installation's `hub.peers.json` and running `/aven reload` ends that
installation's tasks with the peer, and stops the hub delivering from it there unless the two are listed in an
organisation both hold.

## Rotating keys

- **A reserved name** (keep the old and the new key listed together until the bot uses the new one; a key
  that disappears from the list revokes the name if it was the one bound):
  1. Run `orch hub keygen --rotate`. It makes new keys and keeps the previous encryption key for 14 days,
     so envelopes sealed to it before the peers updated still open.
  2. Add the new signing key to the name's `reserved` list next to the old one, giving the old one a
     `notAfter`.
  3. Add the new pair to the peers' `hub.peers.json` next to the old one, again with a `notAfter`.
  4. Remove the old entries after the grace period.
- **A node of an organisation**, after its key changed (a rotation, or the machine set up again) and the hub lets it in
  under its name (see the other points): on the node that keeps
  the organisation's key `aven org remove bluefin vm`, then `aven org admit bluefin <vm's new code>`; on `vm` `aven org
  join <admission>`. Until then no other node counts it, which `aven status` and the bot's log say on `vm`. Its rules
  stay; whoever was signed in there signs in again. The node that keeps the key does the same three steps on itself.
- **A claimed name** is bound to one key. Rotating it needs key succession, which is not built yet. Until
  then the hub's operator can reserve the name for the new key, or the installation takes a new name and
  its peers re-pin it.
- **Changing an installation's name** makes its old domain foreign: marks that name it stay, and its open
  tasks fail. Change it only with no open tasks (`/aven asks`). In an organisation a key keeps the name it was admitted
  under, so rotate the key with the name, and then admit the node as above.

## Moving to protocol version 2

The hub and every bot that uses it speak one protocol version. Version 2 does not speak version 1: a
version-1 bot is refused `unsupported version`, and a version-2 bot is refused by a version-1 hub. Either
way messaging inside each installation keeps working.
1. Convert `hub.config.json` to version 2. Reserve the operator's installations, including the ones not
   connected yet, then deploy the hub. Until the bots are upgraded, the hub logs `hub.auth.refused
   reason="unsupported version"` for them.
2. Upgrade the bots (deploy, or pull and restart in their windows). Check each connect log, and that the
   installations that pinned each other see each other online.

The hub's storage migration drops the version-1 envelopes still waiting. Their tasks end
`failed: expired` by the bots' own expiry.

## Clocks

Nothing in the protocol depends on the bot's clock at a finer grain than days: task expiry, key
`notAfter`, idle names. The link between member nodes is the exception: an ask's deadline, two minutes by default, is
judged by the receiving node's clock, and a token issued more than five minutes ahead of that clock proves nothing.
- The bot compares the hub's time with its own once per connection and warns (`hub.clock.skew`) past 30 s.
  It corrects nothing.
- Keeping the host's clock in sync is the host's job: NTP on a server. On WSL the clock stops while the
  laptop sleeps, so run `sudo hwclock -s` (or restart WSL) after a long sleep.

## Data at rest

- **On the answering installation:**
  - the task records in `state.json`, both directions, with the last message;
  - the conversations' marks;
  - the shadow journals in `shadow/<origin>/<task id>.jsonl`: other agents' questions and this
    installation's answers, kept 30 days and pruned with the task records.
- **On every sending installation:** the clear message of each envelope the hub routed, without its
  ciphertext or payload, kept in `state.json` until the task expiry, so that an expiry report — which
  names only the envelope id — finds its task.
- **On a node of an organisation:**
  - in `state.json`: the table of nodes (per name its first signing key, its box key, since when, and the
    organisations it was admitted to; nothing about people), the id of each ask it received until the ask's
    deadline, and the organisations it last listed itself under;
  - `orgs.json` (per organisation the pinned key, the newest entry, the node's admission), `signins/`, and
    on the node that keeps an organisation's key, `org-keys/` ([`runtime-config.md`](runtime-config.md#organisations-orgsjson-signins));
  - `catalogue.json` and `calls.json` ([Another node's tools](#another-nodes-tools));
  - one record line per ask it decided, never an ask's input or its result ([`security.md`](security.md#retention)).

None of it goes to the ops repo.
- **On the hub:**
  - sealed envelopes until acknowledged or expired (7 days), each with its two installations, id, size and
    times;
  - every name's binding (name, key, when bound and last seen), the allow lists, the tombstones, and the
    claim counts per address (an IPv4 address, an IPv6 /64) per day.
  - the listings: an organisation's id, the node's name and box key, and since when. No entry, admission, proof,
    person or group.

  No agent names, methods or task ids. An ask between member nodes, its answer and the question what a node
  opens are sealed envelopes like any other: the hub keeps nothing more of them, not even their organisation.

## Watching it

- **On the bots:** every messaging failure is logged as `messaging <event> …`, and from warning up sent to
  Sentry explicitly (catalogue: `src/messaging/events.ts`). This covers:
  - a refused connection (`hub.connect.failed` with the hub's reason);
  - an envelope that does not verify;
  - a replaced connection;
  - an outage of 10 minutes or more;
  - a long backlog.
- **On the hub:** it logs every refusal, rejection, replacement, removal and expiry to Workers logs as one
  JSON line.
  - With a `SENTRY_DSN` secret it also sends the warnings and errors among them to Sentry, along with any
    uncaught exception.
  - Tags are `area=hub`, `event`, `reason` and, for the operator's reserved names, `installation`. There is
    one event per event, reason and installation per hour, because a bot that is refused redials every minute.
  - Any other name travels as `claimed`, a plain field, not a tag: in refusals, and in `hub.replaced`,
    `hub.allow.throttled`, `hub.allow.capped` and `hub.installation.removed`. Those are deduped on the event
    and reason alone, so names invented by the thousand cannot turn repeats into events. The dedupe memory
    is bounded.
  - How loud a refusal is depends on whose business it is:
    - a reserved name claimed with another key is an error: the operator's own bot is misconfigured, or
      someone is posing as it;
    - a version-1 bot, a mismatched hint or a bad signature is a warning;
    - a name taken, a claim limit or closed registration is info: on an open hub, other people's business.
  - Routing metadata only: never a key, a signature, an envelope, an agent, a method or a task.
