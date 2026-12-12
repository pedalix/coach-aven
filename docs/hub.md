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

**About to change.** This section describes what the code does today: a person's sign-in makes the node a member. No
installation has joined an organisation this way. It is being replaced by an admission signed with the organisation's
key, and the directory of organisations goes with it ([`architecture.md`](architecture.md#who-is-who), OpenSpec
`organisation-membership` section 10 and `node-login` section 10).

A node joins a hub, and an organisation with it, by one command on its own machine: `aven login <organisation>`. The
organisation's other nodes learn of it through the hub and its sign-in; nobody edits a file on them. An installation
that joins no organisation pins its peers by hand instead ([Outside any organisation](#outside-any-organisation-pins-by-hand)).

Run the commands on the node's machine, as the bot's user and with the bot's `AVEN_DIR`; `orch login` is the same
command as `aven login`. `login`, `logout` and `status` need no running bot. In a container installation they run in
the bot's container, whose image has `aven` on its path; from `<installation directory>/compose/`:
`docker compose exec bot aven status`.

### `aven login <organisation>`

**Rules first.** Joining needs `RULES=1` in the node's `.env` ([`rules.md`](rules.md)). Without it the command stops
before it reads, claims or writes anything. Set it and restart the bot before you join: a bot started without it does
not take the command's request, so `aven login` says `No bot runs here` and that bot counts no organisation until it
restarts.

**Where the entry comes from.** An organisation is its entry: six fields written by whoever runs its sign-in
([`runtime-config.md`](runtime-config.md#organisations-orgsjson-signins)).

| You give | The entry comes from |
| --- | --- |
| `--entry bluefin.json` | the organisation's own file; no hub is asked, and a file of another organisation is refused |
| `--hub wss://hub.example.com` | that hub's directory, `https://hub.example.com/orgs/bluefin` ([The directory](#organisations-at-the-hub)) |
| neither, on a node with `HUB_URL` | the directory of the hub the node is on |

A directory is read over TLS only, and once: from then on the node believes the entry it pinned.

**What it shows, then asks.** Before anything is claimed, written or opened:

```
$ aven login bluefin --hub wss://hub.example.com --name vm
The organisation bluefin, from hub.example.com:
  name         bluefin
  issuer       https://login.bluefin.example/realms/staff
  clientId     aven-nodes
  operators    aven-operators
  groupsClaim  groups
  signInHours  12
  id           <the organisation's id>
Signing in at login.bluefin.example: the browser opens there.
Join bluefin with this entry? [y/N]
```

Check the issuer: that provider says who is who in Bluefin on this node. Anything but `y` or `yes` joins nothing. The
id is a hash of the six fields: an entry with any field changed is another organisation.

**The key file and the name.** Every sign-in is bound to the node's signing key, in its key file. After you confirm:

| The machine has | `aven login` |
| --- | --- |
| `HUB_URL` and its key file | uses them, and claims nothing; a `--hub` naming another hub is refused |
| no `HUB_URL`, and `--hub` | claims the node's name at that hub on one connection; only then writes the key file (a new key, unless one is there) and `INSTALLATION_ID`, `HUB_URL`, `HUB_KEY_PATH` into `.env` |
| no `HUB_URL`, no `--hub` | uses the key file, or writes a new one and `HUB_KEY_PATH`: the node is on no hub, and its sign-ins still need a key |

The key file is `hub-key.json` in the installation directory unless `HUB_KEY_PATH` names another (mode 0600). The name
is `--name`, else `INSTALLATION_ID` (unless it is the placeholder `local`), else the host's name; a claim never renames
an installation that has its `INSTALLATION_ID`. `--name` goes with a claim; run again after its claim, the same command
claims nothing and passes.

| The hub answers the claim | What happens |
| --- | --- |
| the name is this key's now | `vm is this node's name at hub.example.com now: …`; the bot connects there when it starts: a bot already running connects only after a restart |
| `name taken`, or `reserved` for other keys | nothing is written: choose another `--name` |
| this key holds another name | nothing is written: give that name with `--name` |
| `closed`: it claims no new names | the `reserved` entry is printed and the key file kept; the hub's operator reserves the name ([Deploying it](#deploying-it-from-the-operators-ops-repo)), then run the command again |

**The sign-in.** The command prints the provider's address, `Open this address in a browser on this machine:`; sign
in there with your own account. The provider sends the browser back to `http://localhost:8735/signin`, which listens
on the machine's loopback only while the sign-in waits, ten minutes at most, for one answer. The hub serves no
sign-in page yet, so the browser must reach that port. (The page is specified, OpenSpec `organisation-membership`
D5 and D14: with it a sign-in finishes from any browser, and a node is joined in its web chat.) Until then:

- on a server, forward it first from the machine your browser runs on: `ssh -L 8735:localhost:8735 server.example`;
- in a container, the port is the host's only where the bot's container shares the host's network, as
  `infra/deploy/compose.yaml`'s does; the quickstart's does not, so a sign-in cannot finish there yet. On Docker
  Desktop host networking is its VM's: check that the browser reaches the port, or join from a node that runs outside
  a container.

The node keeps the sign-in only when the provider's tokens verify as a proof of this node, bound to its key, as every
other node will verify them.

**What it writes, in order.** The key file and the `.env` lines above, where the machine lacked them; the sign-in,
`signins/bluefin/<digest>.json` (the provider's ID tokens, the refresh token and the end; directory 0700, file 0600);
last the pin in `orgs.json`: the entry, where it came from, when, and who signed in to join. A join that stops before
the pin leaves no organisation. Then it prints the result and tells a running bot to read the organisations again:

```
bluefin: owen@bluefin.example is signed in on this node until 2026-12-11T21:30:00.000Z.
The running bot read the organisations again: it holds bluefin.
```

With no bot running, or one started without `RULES=1`: `No bot runs here: it reads the organisations when it starts.`
Exit status 0 when an organisation was joined or a sign-in added, 1 otherwise. A pin is final: joining a name the node
holds is refused, and only `aven logout` removes it.

**Another person on a node that holds it.** Mira runs `aven login bluefin` on the same node: no entry is shown, she signs
in, and her sign-in is kept beside Owen's. The same person signing in again replaces their own.

### `aven start`

`aven start` runs the bot with the web chat, as `orch web` does ([`web.md`](web.md)); `aven start slack` and
`aven start teams` run it with that chat; in a container installation the bot's service is what starts it. A node
that holds an organisation and is on a hub lists itself there under the organisation's id when it connects,
introduces itself to the nodes listed before it that the hub shows online, and counts each that answers with its proof
as a member node ([The link between member nodes](#the-link-between-member-nodes)).

### `aven status`

What the installation's files say, with or without a running bot; exit status 0 unless they cannot be read:

```
hub: vm at wss://hub.example.com
bluefin  <the organisation's id>
  joined 2026-12-11T09:30:00.000Z by owen@bluefin.example, entry from https://hub.example.com, provider https://login.bluefin.example/realms/staff
  owen@bluefin.example  at the command line  until 2026-12-11T21:30:00.000Z, renewing
  node server: a member node until 2026-12-11T20:10:00.000Z
```

- `hub:` the node's name and hub, `none — this node is listed on no hub`, or `none in use` with what is wrong.
- Each sign-in: whom it proves, where it was made, its end. `renewing`: the provider gave a refresh token, and the node
  renews it at half its lifetime. `ending`: an hour or less is left. For a sign-in of more than two hours, that means
  no renewal came; a one-hour sign-in (`signInHours: 1`) always reads so. `nobody is signed in`.
- Each node the bot counted as a member node of the organisation: until when, or since when no longer (its table in
  `state.json`).
- With `RULES` off, a last line says that the node counts none of these organisations; nothing is deleted.

### `aven logout <organisation>`

`aven logout bluefin` deletes the node's sign-ins there, then the pin, and tells a running bot to read the
organisations again (one that is not running reads them when it starts). The bot then withdraws the node's listing
under Bluefin at the hub, and takes back the written rules that name Bluefin: a rule that names an organisation lasts
one stay in it ([`rules.md`](rules.md#who)). The key file and the hub settings stay: the node is still on its hub.

Logging out cuts nothing off at once. The other nodes count it as a member node until the last proof of it they
verified ends, at most the entry's `signInHours` after its last sign-in or renewal; `aven status` on them shows until
when.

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

An organisation is a set of nodes and people behind one identity provider (OpenSpec `organisation-membership`,
`node-login`). The hub helps an organisation's nodes find each other. It decides nothing about them: who is a
member is proved between the nodes, with sign-in proofs the hub never sees.

- **The directory.** `HUB_CONFIG` may carry `orgs`, the entries the hub's operator wrote:
  ```json
  { "registration": "open",
    "orgs": { "bluefin": { "name": "bluefin",
                           "issuer": "https://login.bluefin.example/realms/staff",
                           "clientId": "aven-nodes",
                           "operators": "aven-operators" } } }
  ```
  - An entry has six fields: `name` (the key it is filed under), `issuer`, `clientId`, `operators` (the group
    of the organisation's operators), and the optional `groupsClaim` (default `groups`) and `signInHours`
    (default 12; 1 to 24). An unknown field, a missing one or an entry filed under another name makes the whole
    configuration invalid, like any other mistake in it.
  - `GET /orgs/<name>` answers the entry as JSON, without authentication. Any other name, and `/orgs/` itself,
    gets the 404 every unknown path gets: the directory lists nothing.
  - **Who writes it.** The hub's operator, in `HUB_CONFIG`, deployed as `reserved` is. No request adds or changes
    an entry: every other method on `/orgs/` is an unknown path. Serving the directory keeps nothing at rest.
  - **No sign-in page yet.** A sign-in goes from the node's machine to the organisation's provider and back to that
    machine ([Joining a hub](#joining-a-hub)): the hub sees none of it.
  - **What a newcomer trusts it for.** A node that joins an organisation by name reads the entry here once,
    shows it to its operator, and pins it. From then on it believes its pin, never the directory. An
    organisation that does not want to trust the hub's operator for that one read hands its nodes the entry as
    a file.
  - **What nobody trusts it for.** An entry proves nobody a member. Two nodes are in one organisation when
    they pinned the same six values, and each proves a sign-in at that provider to the other.
  - Organisation names are a namespace of their own: an installation may hold the hub name `bluefin`
    whatever `orgs` says.
- **Listings.** A node lists itself under the id of each organisation it holds. The id is a hash of the
  entry's six values, so the hub never learns which provider it names unless the entry is in its own
  directory.
  - The hub sends the list of an id (each node's name, public keys and since when) to the nodes listed
    under that id, when it changes, and to nobody else. An installation that never lists itself never
    hears of a listing.
  - A listing routes nothing and proves nothing: who reaches whom stays with the allow lists, and a listed
    node is believed a member only once its proof verifies.
  - A node sends its whole set at once. The hub takes at most 10 sets per connection in 10 minutes, a budget
    apart from the allow lists'; the next one closes the connection (`allow throttled`), and the bot sends
    its current set once after it reconnects.
  - Limits: 16 listings per name and 1000 names per id. The oldest are kept: a newer listing past a limit is
    refused and logged (`hub.listing.capped`), never an older one dropped.
  - A removed or released name's listings go with it, and the nodes listed beside it get the list without
    it. A reserved name whose key rotates is sent again to the nodes listed beside it.

## The link between member nodes

Nodes that hold one organisation ask each other through the hub without pinning each other: the link (OpenSpec
`node-login`). It needs `RULES=1`, the organisation joined (`aven login`) and a hub (`HUB_URL`). A node that holds no
organisation sends and hears exactly what it did before.

**Member nodes.** For a node, another node is a member node of an organisation while a proof of a sign-in on it, which
this node verified under the entry it pinned, has not ended: at most the entry's `signInHours` after the sign-in or its
last renewal.

- **Introductions.** On presence, a node introduces itself to each node listed before it in the organisation that the
  hub shows online and that it never counted there: an envelope with its proof and no ask, ten minutes to answer. The
  other node verifies it and answers with its own proof; from then on each counts the other. To a node whose proof here
  has ended, a node introduces itself again before its next ask. A stranger listed under the id, whose proof does not
  verify, is answered `not a member`, which carries no proof: it collects nobody's.
- **The table of nodes** in `state.json`: per name, the signing key it first proved itself with, its box key, and per
  organisation until when its proof holds. Nothing about people: who asked is the ask's proof's, for that ask alone.
- **A name keeps its first key.** A hub that later lists another key under that name is not heard, and the node's
  operators are told once (``The hub lists `server` with another key than the one it proved itself with here``). Only
  a pin in `hub.peers.json` replaces the key.
- **The allow list.** After its pins, a node in an organisation names the member nodes it counted, then the other
  nodes listed there: 1000 names at most, the newest listed left out first. A changed list goes at most once a minute.

**The envelope.** An envelope between member nodes is sealed end to end like any other (*Envelopes* above): the hub
sees the two nodes, never what is inside. Sealed inside, besides the method and its content:

| Field | What |
| --- | --- |
| `org` | the organisation's id, never its name |
| `box` | the sending node's encryption key |
| `proof` | one proof of a sign-in on the sending node: the asking person's own where they are signed in there, else the one in force that lasts longest |
| `ask` | on an ask only, as below |

An ask is the method `do`, its answer `done`. The ask carries its deadline; for whom (`person`) and from which session
(`session`); the verb (`act`) and the thing on the receiving node (`on`, `<kind>:<node>/<name>`); a change's `edit`;
what the verb needs beyond its thing (`input`: a call's function and arguments); and, for the record, who spoke
(`speaker`) and who approved (`approver`). The question what a node opens is the method `agents`, its answer `cards`
([Another node's tools](#another-nodes-tools)). A proof names a person, their e-mail and groups: a node shows it only to
member nodes, and in an introduction.

**The receiver's order.** Cheap checks first, so that a stranger's flood costs a signature check each:

| # | The receiver checks | Else |
| --- | --- | --- |
| 1 | the envelope is from another node to this one; it opens with the sender's pin, else the key the table keeps, else its listing's; unless the sender is pinned, it is made in an organisation that lists the sender or in which the table keeps it | dropped |
| 2 | it has a deadline that has not passed by this node's clock and is at most the task expiry (eight days) away; an ask's input is at most 256 KiB | dropped |
| 3 | its id is new; it is written down before anything is acted on | dropped |
| 4 | this node holds the organisation the ask is made in | `refused: not a member` |
| 5 | the proof verifies for that organisation, bound to the key that signed the envelope | `refused: not a member` |
| 6 | the thing is on this node, and the session the ask names runs on the sender | `refused: not allowed` |
| 7 | the rules' check ([`rules.md`](rules.md)), then the act | `ok`, or `refused: not allowed`; the act may still refuse `not allowed`, `not approved` or `too large` |

- Dropped is no answer at all. Steps 2 and 3 are for an ask, an introduction and the question; the question stops after
  step 5.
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
| `not a member` | the answer carries no proof that verifies here, as a refusal `not a member` never does; or this node introduced itself first, and the other node still is no member node here |
| `no answer` | nothing by the deadline; at once, with nothing sent, for a node the hub shows offline or with no hub connection |
| `not a member`, nothing sent | the other node is in no organisation with this node, or is no member node of it |
| `signed out`, nothing sent | no sign-in of this node in the organisation is in force; its text says to run `aven login bluefin` |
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
| ``not allowed; `<owner>` is not signed in to `<org>` on this node: `/aven login <org>` `` | the same, in a chat session whose owner has no sign-in of their own in the organisation on this node. `/aven login` is a chat command that is not built yet: such a person cannot sign in from the chat. The one person of a web chat without an identity provider counts as the person signed in at the command line, where exactly one is |
| ``not allowed; `mcp:<e-mail>` is not signed in to `<org>` on this node: `aven login <org>` at the node's command line`` | the same, in a person's own client's session, where the people's endpoint listens on loopback and nobody's sign-in at the command line is in force ([`agent-messaging.md`](agent-messaging.md#a-persons-own-client-at-a-projects-path)) |
| `not a member` | the holder is no member node here, or does not count this node as one; or the project's organisation is not one this node holds |
| ``this node's sign-in in `<org>` has ended`` | no sign-in of this node in the organisation is in force: nothing was sent |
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
- **A claimed name** is bound to one key. Rotating it needs key succession, which is not built yet. Until
  then the hub's operator can reserve the name for the new key, or the installation takes a new name and
  its peers re-pin it.
- **Changing an installation's name** makes its old domain foreign: marks that name it stay, and its open
  tasks fail. Change it only with no open tasks (`/aven asks`).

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
  - in `state.json`: the table of nodes (per name its first signing key, its box key, and per organisation
    until when its proof holds; nothing about people), the id of each ask it received until the ask's
    deadline, and the organisations it last listed itself under;
  - `orgs.json` and `signins/` ([`runtime-config.md`](runtime-config.md#organisations-orgsjson-signins));
  - `catalogue.json` and `calls.json` ([Another node's tools](#another-nodes-tools));
  - one record line per ask it decided, never an ask's input or its result ([`security.md`](security.md#retention)).

None of it goes to the ops repo.
- **On the hub:**
  - sealed envelopes until acknowledged or expired (7 days), each with its two installations, id, size and
    times;
  - every name's binding (name, key, when bound and last seen), the allow lists, the tombstones, and the
    claim counts per address (an IPv4 address, an IPv6 /64) per day.
  - the listings: an organisation's id, the node's name and box key, and since when. No entry, proof,
    person or group: the directory's entries are configuration, not state.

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
