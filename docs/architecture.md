# Target architecture

**The target, not what runs today** (written 2026-12-10; [*Installation first*](#installation-first-decided-2026-12-20), 2026-12-20, comes first and wins where they differ). How much of it runs is in
[What is built](#what-is-built) below (2026-12-14); what ran before it, in [`why.md`](why.md) and
[`security.md`](security.md); why this target, in [`vision.md`](vision.md). A part that is not built
is not approved for building until the maintainer says so for that part. Every decision in the table carries its status. Two kinds of operators appear on this
page: a *node's operators* run that machine, and an *organisation's operators* are a group at its
identity provider, where it has one. The *maintainer* is neither: whoever decides what CoachAven builds.

## Installation first (decided 2026-12-20)

This section comes before the rest and wins where they differ. The maintainer's word of 2026-12-20, after the WhatsApp
surface and a long look at tenants, organisations and doors: the network of nodes with organisations on top is more
than any use in sight needs. What CoachAven is, in three words:

- **Installation** — the unit of trust: one client, or one owner. Its projects, agents, sandboxes, memory, tools,
  secrets and rules, all decided inside it. A secret never leaves it.
- **Door** — how people reach its agents: Slack, Teams, WhatsApp, the web. Doors are interchangeable and open only
  outgoing connections where the platform allows it: Slack (Socket Mode), WhatsApp (a linked device) and the link
  dial out; a web door is reached through a tunnel, not an open port. Teams is the one that needs a public address.
  A person is who their door says they are; a project may name the people who drive it. A hook is the one door
  through which a system, not a person, starts a run: a signed request through a tunnel to a loopback port, which
  carries `/hooks/` alone (`docs/runtime-config.md` → *Hooks*).
- **Link** — the one primitive between installations: two installations in one organisation, sealed end to end, carried by a hub
  that reads nothing. Over a link go an agent's ask of another agent (agent messaging), a person's conversation with
  another installation's project (node-chat), and a call of another installation's tool (shared tools).

**An installation has an organisation of its own** (with the rules on: the one `DEFAULT_ORG` names, or one it makes at
its first start when it holds none), and **a link is membership**: two installations are linked when one is admitted into the other's
organisation, or both into a third. So an organisation is no extra layer to set up: by default it is the installation
itself, and it grows by admitting others. **An identity provider** can establish people and groups across installations.
In an organisation without one, the keeper can assign a person to a device for [web conversations](web.md#personal-nodes).
The device binds its assignment to a confirmed local account. The holder still checks access to the project.

What this changes against the target below: today messaging pairs installations one by one (`hub.peers.json`) while
node-chat and shared tools need an organisation (its key and admissions). With an organisation of its own on every
installation, membership is the one link; pins stay for agent tasks between installations that are not linked. Nothing built is removed by this decision; the parts of the
target below that only an organisation's network needs (a sign-in at a provider on every node, rules naming an
organisation's people, the picture across an organisation) are not built further until a use asks for them.

### The topology

The kinds of things and the edges between them. The diagram is rendered from `src/topology.ts` and pinned by
`src/topology.test.ts`: a change of a kind or an edge in the code fails the test until this picture shows it
(`UPDATE_SNAPSHOTS=1 npm test -- src/topology.test.ts` redraws it). The web chat's page *Map*
(OpenSpec `topology-map`, [`web.md`](web.md#the-page-map)) draws a live instance of the same kinds from the node's
picture, and a test fails if it draws a kind or an edge this model lacks. It shows this installation with its doors,
projects, tools and rule sets, the installations linked to it with what they open, and the work running over those
edges.

<!-- topology:start -->
```mermaid
flowchart LR
  subgraph installation["Installation (the unit of trust)"]
    door["Door (Slack, Teams, WhatsApp, web, hooks)"]
    project["Project (agent, sandbox, memory)"]
    tool["Tool (and its secret)"]
    rule["Rule"]
  end
  person["Person (as a door knows them)"]
  link["Link (two installations in one organisation, sealed)"]
  organisation["Organisation (a key; an installation has its own)"]
  provider["Identity provider"]
  person -->|comes in through| door
  door -->|reaches| project
  tool -->|plugged into| project
  rule -->|decides who may what on| project
  link -->|joins two| installation
  project -->|asks an agent of, over a link| project
  project -->|asks an agent of, on the same installation| project
  door -.->|reaches another installation's, over a link| project
  project -.->|calls another installation's, over a link| tool
  organisation -->|makes, by admitting a second installation| link
  provider -.->|proves on another installation| person
```
<!-- topology:end -->

### The way there

Each step is its own change, with the maintainer's go after an independent review of its spec:

| # | Step | What it gives |
|---|---|---|
| 0 | A project listed for an installation's own surfaces is one party's, not shared (`own-doors-one-party`) | An owner's assistant project keeps agent messaging |
| 1 | This section | One picture |
| 2 | Every installation holds its own organisation; a link is membership; agent tasks between member nodes by the rules (`own-organisation`) | An installation joined to the owner's window by two pastes |
| 3 | The live topology map in the web chat (a graph library; read-only, with the live stream of turns, asks and calls drawn on it; `topology-map`) | Who may do what, where, and what is running, at a glance |
| 4 | A project's people, a closed list | Slack Connect guests and other doors' people kept to their projects |
| 5 | Tenants retired: Slack OAuth installs, the `workspaces` block, the shared-project check | A smaller configuration |
| 6 | A conversation over a link does what a local one does (files, commands, steps, session, ratings) | Another installation's projects from one window, as one's own |
| 7 | A web door without an open port | A web door for a client without a public attack surface |
| 8 | An ops agent per installation, and an owner's fleet agent over links | "How are all clients doing?" in one question |
| 9 | Changes from the topology page, as proposals | Rewire tools and projects from the picture |

## The whole thing in four words

```
 who    a person, as the node knows them or as their organisation's sign-in confirms them;
        or sessions, named by where they run
 what   a thing on a node: a tool, a session, a project, an organisation's context, the node itself
 rule   who may do what to a thing, until when; kept by the node that has the thing
 ask    every action is an ask to the node that has the thing; it checks its rules and answers
```

Three sentences complete it. A thing's **owner** needs no rule and writes its rules: a session
belongs to the person who opened it, everything else on a node to the node's operators. A rule on
a container covers what is in it: a node holds everything on it, a context its projects, a project
its sessions. An **organisation** is a key: a node is in it because that key signed the node in, and
a person is known in it by a sign-in at its provider, two things that do not depend on each other.
The **hub** carries asks between nodes and lists an organisation's nodes to each other; it says
nothing about who belongs, issues no identity and manages no right.

```
   Bluefin's key, on one of its nodes                  says which nodes are Bluefin's
   Bluefin's identity provider, where it has one       says who a person is, and their groups
     ┌─────────────────┬─────────────────┐
   laptop            server         a client's VM       nodes: the same bot on each, no model in it
   things            things            things           tools, projects, sessions
   rules             rules             rules            kept where the thing is
     └───── ask ───────┴────── ask ──────┘
                      hub                               a relay: sealed, reads nothing, decides nothing
```

## A rule

```
 allow <who> <verb> <what> [until <time>]
```

A rule's end is written `until <time>`; the commands also take `for 30m` or `for 2h`.

| | Is one of | |
|---|---|---|
| **who** | a person the node knows from its own chat · a member of an organisation · a group of an organisation · one session, or the sessions of a project or a node · the organisation's other nodes | People are named by their organisation's provider; sessions by where they run. |
| **verb** | `call` · `see` · `change` · `open` · `watch` · `write` · `approve` | Call a tool. See a thing: what it has and who can reach it. Change it: its tools, its rules, a node's projects. Open a session with a project's agent. Watch a session, write into it, approve its risky call. |
| **what** | a tool · a session · a project · an organisation's context on the node · the node | Each lives on exactly one node. |

Rules only permit. There is no deny and no precedence: without a rule the answer is no. A node keeps
ONE table of them and makes ONE check, the same for an ask from its chat, its command line, one of
its own sessions or another node.

What used to be separate mechanisms are rules:

| It was called | It is |
|---|---|
| a grant | a rule with an end: for one session, or today's `/aven grant` for a whole project |
| sharing a session | a rule on the session, written by its owner |
| offering a tool to the organisation | a rule on the tool that names the organisation's people, or its nodes |
| a managed node | a rule that lets the organisation's operators change its context on the node |
| what a project's agent has (today) | a rule for the project's own sessions |
| who may drive the bot in a channel (today) | rules: those people may open sessions in the project and write into them |
| which agents may ask this one (today) | rules: who may open a session with the project's agent |
| the operators of an installation (today) | the owners of the node's things |

The last four rows are why nothing changes for an installation on the day this lands: its rules are
read from the configuration it already has. What such a rule gives, it gives where it gave it
yesterday, in the session's own conversation. Every new way into a session, from another
conversation or another node, needs the session's owner or a rule that somebody wrote.

## The check

The node that has the thing decides, in three steps:

1. Is the thing mine? A node answers only for what it has.
2. If the ask comes from another node: is that node a member of the organisation the ask is made
   in? It showed an admission that this node verified with the organisation's key it pinned itself,
   and the organisation has not removed it since.
3. Does the thing's owner ask, here on the node? Or does a rule in force cover the asker, judged
   from what this node can verify itself?

Otherwise the answer is no. In the model the check is nine lines (`allowed` in
[`openspec/model/aven.qnt`](../openspec/model/aven.qnt)).

A **session acts as its owner**, whoever speaks in it. Before a session's ask leaves, its node
checks three more things: whoever spoke may write into the session; the tool is plugged into the
session's project; a risky call was approved by somebody who may approve for the session.

Two refinements, and no more:

- **A node's operators write the rules of everything on their node, a session included.** To
  watch somebody's session, write into it or approve for it, an operator first writes a rule, and
  the session's owner reads it: `rules` shows every rule that reaches a thing, and a session's
  owner is always shown those that reach the session. From another node an operator is nobody
  special. That is why rules are turned on only where the node's operators are named: an
  installation where everybody runs the operator commands, as a Slack installation that names
  nobody does today, does not start with rules on.
- **A session no person opened** (a routine's, a poller's, one opened for another agent's task)
  acts for nobody. It has what rules give it, and it is the only kind of session that may hold a
  rule without an end, written by the operators of its own node.

One thing is not an ask. Before a node can ask, it has to learn what there is to ask for. So a
member node may put one **question** to another, the way agents discover each other today: what
do you open to my node. The answer is read from the rules, needs no rule of its own, and names
things without saying who may use them.

## Who is who

| | Its part | |
|---|---|---|
| **The organisation** | Is a key, made on the node that created it and kept on that node alone. Its operators there admit nodes and remove them. | Everything it says is one signed **entry**: its name, its provider where it has one, the nodes it removed. |
| **The organisation's identity provider**, where it names one | Authenticates a person and says which groups they are in, the organisation's operators among them. | CoachAven keeps no passwords and no registry of people. Without a provider an organisation has nodes and no people. |
| **A node** | Keeps the things and the rules. May hold several organisations' contexts, independent of each other. | A project belongs to one context, or to none. |
| **The hub** | Lists the nodes of one organisation to each other, and relays. | Believed about nothing that decides who belongs. It issues no identity and manages no right. |

- A **node joins** in two pastes, by its own operator's act. It shows its **code**, its name and
  public key. An operator on the node that keeps the organisation's key admits that code and gives
  back the **admission**, the organisation's signature over that name and key. The new node checks
  it, shows the organisation's id and pins its key. Neither paste is a secret, and no step needs a
  provider, a browser or the hub.
- A node **stays a member** until it is removed. Nothing runs out: not when a person's sign-in
  ends, and not when nobody is signed in on it. It **is removed** by an operator on the node that
  keeps the key: the organisation's next entry names its key as removed, and every node refuses it
  from the moment it has that entry. It **leaves** by its own operator's act.
- What a node pins is the organisation's **key**. The entry may change under it, a provider named
  later, a node removed; it has a number, and the newest one signed with that key counts.
- A person **signs in on a node** with their own account at the organisation's provider, always
  by a fresh authentication. The sign-in is bound to the node's key, is good for a limited time,
  and says who a person is, nothing about the node. Only a rule that names a person or a group
  needs one. Its code comes back at the machine's loopback address or through the hub's page: two
  addresses for every node, so an organisation sets its provider up once.
- A **person leaves** when their account is disabled at the provider. Nobody is told; the sign-ins
  made before run out. The nodes stay: removing one is an act of its own.
- Joining and leaving write no rule. While a node holds an organisation, that organisation's
  operators may see its context there, and no more. A rule about an organisation lasts one stay in
  it, so whoever stands behind that name the next time starts from nothing.
- A person the node knows only from its own chat is local to that node. They **sign in from the
  chat**, with the same `login`; then what the organisation's rules give them counts there. The sign-in is theirs because
  they started it: the account an organisation knows a person by need not be the one their chat
  does. The chat a machine runs for
  itself has one local person: whoever signed the node in at its command line.
- The nodes of one organisation **find each other** in a list the hub keeps. Being on the list
  proves nothing: a node introduces itself with its admission, which says which key its name has.
  An ask made for a person carries the proof of their sign-in; the receiver checks it each time,
  reads the person from it for that ask, and keeps nothing about people. The sign-in itself, with
  what renews it, never leaves its node.
- A name keeps the key it was first proved with, whatever the hub lists, and a rule names another
  node only once that node has proved itself.

## Where the check can be made

The check is real where the call passes something that can make it:

| A call to | Is checked by | Per session? |
|---|---|---|
| a tool the bot serves, a tool of another node, a route behind the bot | the bot, and the node that holds the tool | yes |
| a tool the sandbox calls directly, a command installed in the sandbox | nobody, per call. It is plugged into the project: every session of the project has it. | no |

So a tool is **plugged in** (it is in the project's definition) and, separately, **allowed** (a
rule covers whoever asks). The second means something only on the first row. "Add this tool" in a
chat is therefore two different acts: plugging in a tool that rules then govern, or installing
something in the sandbox, which widens the project for everybody who can drive it.

## What the design knowingly does not prevent

| | What happens | What limits it |
|---|---|---|
| **R1.** The code and the admission go by whatever channel the two operators use. | Whoever can change the code on its way gets their own key admitted under the new node's name. Whoever can change the admission gives a newcomer an organisation of their own under the real name. | Each side shows what it is about to accept: the name and key when a node is admitted, the organisation's id when it joins. The two operators compare. A swapped code also shows at once: the real node's join fails. |
| **R2.** A person signs in on somebody else's machine, or completes a sign-in that somebody else started in a chat. | That machine, or that chat person on their node, can ask in the person's name, for what rules give that person, until the sign-in ends and for as long as it can renew it. | It cannot ask as anybody else. The hub's page names the node and asks before a code moves; a loopback address cannot be forwarded. The organisation bounds renewal at its provider. |
| **R3.** The sessions of one project share a sandbox. | One session can use another's control channel to the bot. | A risky call still waits for a person. |
| **R4.** A removal waits. | A disabled account works until its sign-ins end. A removed node is heard by each node that has not got the new entry yet. | For a person, the sign-in lifetime; no new sign-in is given. For a node: those online get the entry at once, the others when they and the node that keeps the key are next online together. |
| **R5.** A member node may run changed software. | It gets whatever was opened to the organisation's nodes, whatever it says about who is asking. | The holder's rules: name a group, not the nodes, for what matters. |
| **R6.** One node keeps the organisation's key. | If it is lost, nobody can admit or remove a node any more; whoever takes it over can do both. | The members go on as they are. Its operator backs the key file up and chooses the machine for it. |

Each is a story in the model that passes, on purpose. The changes cite them as R1 to R6, and the
sign-in's lifetime, twelve hours unless an organisation's entry says otherwise, as L.

## Where things are kept

- Each node keeps its own configuration and rules and is the authority for them. There is no
  central database and no central copy: one of the organisation's operators, signed in on any of
  its nodes, asks the others from there.
- Every change is an ask, checked and recorded by the node it changes, and can be undone; an added
  project only before the node built a sandbox for it.
- A node writes three files of its own: the **journal**, the rules people wrote; the **record**,
  every ask and its answer, with no content; and, where the bot may write its configuration, the
  configuration's **history**, from which the last change is undone.
- The organisations a node holds, the sign-ins made on it and, on one node of each organisation,
  that organisation's key are the node's own state, not configuration: no export carries them. A
  rebuilt machine has a new key of its own and joins again; the organisation's key is its
  operator's to back up.
- A secret's value never travels through a chat or between nodes. A person puts it on the machine
  that uses it, for the one tool that uses it; asks carry names.
- A person's own client leaves nothing on the node but the record's lines: its session has no
  conversation, sandbox, queue line or usage record. A project's memory, called as the tool
  `memory-<slug>`, is read from the copy the node's host already keeps; nothing new is stored for it.

## Blocks

| # | Block | Its part | What it gives | Change |
|---|---|---|---|---|
| 1 | **Picture** | the answer to `see` | The inventory of a node: per project its tools, where each points, which credential it takes and whether it is set, who can reach the agent. Read-only. | `agent-inventory` |
| 2 | **Organisation** | who | An organisation's key and its signed entry; a node's admission, joining, removal and leaving; a node's contexts; a person's sign-in bound to the node's key, and how another node verifies it. | `organisation-membership` |
| 3 | **Rules** | rule, the check | One table and one check on a node. Its first rules are read from the configuration an installation already has, so nothing changes; a session gets an owner; `allow`, `revoke`, `rules`. Works on one installation whose operators are named. | `session-authority` |
| 4 | **Node** | ask, between nodes | `aven org create`, `admit`, `join`, `remove`, `leave`; `aven login`, `aven logout`, `aven start`, `aven status`. The organisation's nodes find each other and ask each other; `aven inventory --org` is the picture across them, for a node nobody can reach by SSH too. | `node-login` |
| 5 | **Shared tools** | `call`, across nodes | A node's agents use the tools other nodes open to them; the credential stays with its holder. A project's memory is one more tool of its node, `memory-<slug>`, and a person's own client reaches a project's plugged tools at `/mcp/<slug>` of the people's endpoint, each call decided as any session's. | `shared-tools` |
| 6 | **Changes from the chat** | `change` | "Add this tool to that project" in the chat: the bot proposes, somebody who may make the change applies it; every change is recorded and can be undone. "Add a project", on this node or another, is a change of the node that will have it, undone only before that node built a sandbox for it; the agent may propose for another project too, and its card then shows only the edits. | `chat-write-path` |
| 7 | **Shared sessions** | `watch`, `write`, `approve` | A session's owner lets somebody in, from the same node or from another. A session of the node a person runs on their own machine is shared like any other; a coding agent that node did not start cannot be watched, written into or approved for, and its connection to a project's path is a session that only calls tools (block 5). | `shared-sessions` |

The table says what each block is for. What of it runs is next.

## What is built

On 2026-12-14 the six blocks that were built were closed as built: each is a spec in `openspec/specs/` that says
what runs. What their changes specified and nobody built was moved, word for word, to one open change,
`control-plane-next`; nothing was dropped.

| # | Block | Spec | Runs | Specified, not built (`control-plane-next`) |
|---|---|---|---|---|
| 1 | Picture | `inventory`, `node`, `topology-map` | `orch inventory` on every installation: one node. With `RULES=1` the web chat's pages *Node* (tables) and *Map* (the topology, live) draw one node's picture. | The view across installations, the probe of what a remote tool offers, who can reach a project read from the rules. |
| 2 | Organisation | `organisation` | Six organisations, each a key on one node; their nodes admitted, joined and removed. With `RULES=1` an installation has an own organisation (`DEFAULT_ORG`, or made at its first start when it holds none), where its projects without the field are. A person's sign-in at a provider is built and has run in tests only: no organisation names a provider yet. | — |
| 3 | Rules | `rules` | With `RULES=1`, on every installation: the table, the journal, the record, `allow`, `revoke`, `rules`, the check of every call the bot serves, approvals. | The chat's gates and the accept lists asking the check; a person signed in on a node covered there by their organisation's rules. |
| 4 | Node | `node` | `aven`; the nodes of an organisation list themselves, introduce themselves and ask each other; an agent's task between member nodes is an `open`, decided by the receiver's rules (`own-organisation`). | `aven inventory --org`; `allow`, `revoke` and `rules` about another node's thing; a sign-in finished on another machine. |
| 5 | Shared tools | `shared-tools` | A node's tools, plugged into projects, called across nodes, and by a person's own client at `/mcp/<slug>`. | What each node opens, in the picture across the organisation. |
| 6 | Changes from the chat | `config-writes` | With `CONFIG_WRITES=1`, on two installations: plug, unplug, undo, add a project, here or on another node. | — |
| 7 | Shared sessions | — | Nothing. | All of it (`shared-sessions`), to be laid over the journal `node-chat` keeps. |
| | Conversations between nodes | `node-chat` | A person uses another node's project from their own node's web chat ([`web.md`](web.md#projects-of-other-nodes)). Built on blocks 2 to 4, outside the seven. | — |

Three things run differently from the target above, and the specs say so:

- **Two deciders, not one.** The check decides a session's calls, approvals, the rules' own edits, changes of the
  configuration and every ask from another node. Who starts a conversation, replies, reads along or runs an operator
  command in the node's own chat is still the chat's gates' to say, and who gives an agent a task its
  `messaging.accept`'s. The table derives a rule for each of those answers and `rules` shows it; revoking such a rule
  changes nothing in the chat ([`rules.md`](rules.md)).
- **Between nodes a rule names the nodes.** Every rule that opens a thing to another node reads `nodes:<org>`: the
  member nodes of the organisation, whoever asks there. A rule for a person or a group of the organisation needs its
  provider, and no organisation has named one.
- **No picture of more than one node.** Neither across the installations an operator runs nor across an
  organisation.

### One operation, four ways in

Agreed on 2026-12-14, and a direction: an operation of the control plane is one function that returns data, and the
command line, a chat command, a page of the web chat and a tool of the node only show or pass on what it returned.
Where each operation can be asked today:

| Operation | Command line | Chat command | Web chat | Another node | Tool for an agent |
|---|---|---|---|---|---|
| The inventory of a node | `orch inventory` (reads files) | — | the page *Node*, `/api/node` | — | — |
| A node's organisations, nodes and sign-ins | `aven status` (reads files) | — | the sidebar; the page *Node*, `/api/node` | — | — |
| Create, join, admit, remove, leave, name a provider | `aven org …` | — | create, join, admit a node, remove one | — | — |
| Sign in, sign out | `aven login`, `aven logout` | `login`, `logout` | as typed, and from the sidebar | — | — |
| `allow`, `revoke`, `rules` | through the running bot | yes | as typed; the rules also on the page *Node* | — | — |
| Inspect connections and preview an agent's start | — | — | [Agent console](agent-console.md) for node operators | — | — |
| Inspect an installation in one organisation | — | — | *Agent console* → *Installations* | provider operator proof and `see context`, plus `change project` for tool edits | — |
| Plug, unplug, undo, add a project | through the running bot | yes, or refused | as typed, also plug and unplug in *Agent console*. Proposal cards in *Node* and *Agent console* | yes | proposes for its own project, beyond it by a rule. A person decides |
| Suggest a missing tool function | — | — | *Agent console* → *Requests* for node operators | — | `propose_change` with `need` on an existing connection |
| What a node opens | — | — | the other nodes' projects | yes | `agents` |

The rules and the changes of the configuration are one function behind every way in. So is the node's picture
(`src/picture.ts`, OpenSpec `node`): its organisations, its inventory and its rules as one document, decided by one
check (`see` on the node), drawn by the page *Node* and served as JSON at `/api/node`; `aven status` prints its
organisations' part and `orch inventory` builds the inventory with the same function, both from files. The `aven
org` verbs are still the command line's own, and no operation is a tool of the node yet: both are in
`control-plane-next`.

## Decisions

### Settled

| Decision | Status |
|---|---|
| No model in the control plane: deterministic code; a node asks, a person approves. | Settled (an invariant, [`how-we-work.md`](how-we-work.md)). |
| Installation first: the installation is the unit of trust, doors open outgoing connections, the link is the one primitive between installations: two installations in one organisation. Every installation with the rules has an own organisation (`DEFAULT_ORG`, or made at its first start when it holds none); an owner's installation is linked to a client's as the second member of the client's organisation; an identity provider is an optional layer ([*Installation first*](#installation-first-decided-2026-12-20)). | Set by the maintainer (2026-12-20, 2026-12-21). |
| The hub vouches for nobody and is not a certificate authority. Installations outside any organisation keep pinning each other pair by pair, for agent tasks. | Settled (2026-10-26). |
| Anyone can run their own hub; a public one is offered. On either it is a relay, with a list by which an organisation's nodes find each other. | Settled by the maintainer (2026-12-10); without the directory of organisations since 2026-12-11. |
| Adding a node to an organisation and signing a person in on a node are two things. A node joins by a key, not by a person's sign-in. *Replaced:* the provider as the trust root, with a person's sign-in making the node a member, and the hub's directory that told a newcomer the provider. It made every organisation need a provider whose sign-ins renew unattended, and dropped a server whenever a person's sign-in ended. | Set by the maintainer (2026-12-11). |
| Who does what: the organisation's key says which nodes are in it; the provider authenticates people; the organisation's groups and the nodes' rules decide what a person may do; a node may hold several organisations' contexts. | Follows from the two rows around it and the maintainer's word of 2026-12-10. |
| A session acts with its owner's rights; more only by an explicit, time-boxed rule for that session. Rights per turn wait for a consumer. What every session of a project has today stays, as a rule for the project's sessions. | Direction set by the maintainer (2026-12-10); the last sentence is how the plans read it. |
| A tool is used across the organisation without its credential leaving the node that holds it; that node checks at the call. | Set by the maintainer (2026-12-10). |
| Joining gives a node the organisation's tools; it does not hand the node's own tools over. Nothing is open by default. | Set by the maintainer (2026-12-10); the default is a recommendation. |

### Proposed, waiting for the maintainer's word

| Decision | Status |
|---|---|
| The bot writes configuration only where its installation lets it. Off by default. | Proposed; the maintainer leans yes (2026-12-10). |
| **The kernel**: four words, one table of rules on each node, one check, seven verbs. A grant, sharing a session, opening a tool and a managed node are rules. | Proposed (2026-12-10). Not yet confirmed by the maintainer. |
| A node's operators write the rules of everything on their node, a session included. To enter somebody's session they first write a rule that its owner can read: `rules` lists every rule that reaches a thing, and a session's owner always reads those that reach the session. | Proposed. |
| Rules are turned on only where the node's operators are named. | Proposed. |
| A session no person opened (a routine's, a poller's, another agent's task) acts for nobody. Its node's operators may give it a rule without an end; every other rule for one session ends within four hours. | Proposed. |
| The organisation's private key stays on the node that created it. The newcomer shows its public key, and the organisation signs it. *Rejected:* giving the organisation's private key to every member: no node could then be removed, since it would admit itself again, and each machine would hold the key to all of them. *Rejected:* a one-time invitation code: a secret in transit, whose time limit a third node cannot check. | Proposed (2026-12-12). |
| An organisation is its key, and its id is that key. Everything else it says is one signed and numbered entry, the newest of which counts: the name, the provider, the removed nodes. So a provider can be named after the nodes joined. | Proposed (2026-12-12). |
| A node joins and leaves by an act of its own operator: at its command line, with or without a running bot, and joining also in its web chat. Neither writes a rule. A rule names only an organisation the node holds, and lasts one stay in it. No rule falls with the right of whoever wrote it. | Proposed. |
| The code of a sign-in comes back at one of two addresses that every node shares, the machine's loopback one or the hub's page, so an organisation sets its provider up once. *Rejected:* a return address per node's web chat. | Proposed. |
| Nodes verify a sign-in themselves, against the provider the organisation's entry names. | Proposed. |
| An organisation's operators are a group at its provider, checked by each node. The hub keeps no list of rights. | Proposed. |
| The sign-in is the provider's ordinary browser sign-in, bound to the node's key, and always a fresh authentication. It is good for twelve hours and renews silently; a renewal counts only with the first token's time of authentication. That lifetime is the only clock that removes a person, and it removes no node. | Proposed. |
| The organisations a node holds, its sign-ins and an organisation's key are the node's state: not configuration, not exported. | Proposed. |
| A chat person's sign-in is theirs because they started it: the node compares no addresses, since a person has another account in every organisation. *Rejected:* keeping it only when the provider proved the chat's e-mail. The one local person of a machine's own chat is the machine's user. | Proposed. |
| The nodes of one organisation find each other in a list at the hub, and being listed proves nothing: a node introduces itself with its admission, and an introduction also carries the newest entry it holds. An ask for a person carries the proof of their sign-in, and the receiver keeps nothing about people. A name keeps the key it was first proved with, and a rule names another node only after that. | Proposed. |
| A member node may put one question before it asks: what do you open to my node. It is answered from the rules and needs none. | Proposed. |
| While a node holds an organisation, its operators may see its context there: a rule read from the context, like those read from the configuration. Letting them change it is a rule the node's owner writes. | Proposed. |
| Rules have two sources and one table: read from the configuration an installation already has, or written at run time into a journal. Every ask and its answer go to the node's record. | Proposed. |
| What a rule read from the configuration gives, it gives in the session's own conversation. A new way into a session needs its owner or a written rule. | Proposed. |
| An ask between nodes is the ask of the check, field for field: for whom, from which session, the verb, the thing, who spoke, who approved. A risky call that names no approver is refused by the tool's node. An approval shows the tool, the function and the arguments it approves. | Proposed. |
| On its own node the command line is one of the node's operators. To another node it speaks as the person who signed the node in. It reaches the running bot through a request with a deadline; nothing waits for a bot to start. | Proposed. |
| Today's gates move to the one check in two steps: first it runs beside them and every difference is logged, then they call it. | Proposed. Neither step is built (`control-plane-next`). |
| A call is checked per session only where it passes the bot. A tool the sandbox calls directly is plugged in for the whole project. | Proposed. |
| A project belongs to one organisation's context, or to none. | Proposed. |
| A project runs in a sandbox, or on its installation's own machine as that machine's user (`"driver": "host"`): then nothing is seeded, only the installation's named operators drive it, and it belongs to no organisation. | Built (`host-driver`). |
| A project's sessions run one agent: Claude Code, or OpenAI's Codex (`"agent": "codex"`) in the same sandbox, behind one session interface; the bot process still makes no model call. | Built, part one (`codex-agent`). |
| Each node keeps its own configuration, as files with a local history, and is the authority for it. No central database. | Proposed. |
| A secret's value never travels through a chat or between nodes. A new tool is defined from the chat only on the node that will hold its credential; the value is put there by a person, and belongs to that one tool. | Proposed. |
| A change for this node asked in the chat by somebody who may not make it, and anything the agent proposes, waits as a proposal; Apply is the presser's own asks to the node that decides. A proposal for the session's own project is applied only while the project is as the proposal showed it; one for any other project shows only its edits, and the deciding node's checks at Apply are the guard. A change typed for another node is the typist's own ask. | Proposed. |
| Adding a project is a `change` on its node, never on a context or a project: it chooses repositories, and with them what the node's credential reaches, a layer of the prompt and a sandbox on the node's model credit. From another node it lands only in the organisation the ask is made in, or in none. It builds nothing itself, and is undone only before the node built a sandbox for it. *Rejected:* an add on an organisation's context: too small a right to choose what the node's credential reaches. | Proposed. |
| A project's memory is read from another project, another node or a person's own client as one more tool of its node, `memory-<slug>`: read-only over the host's copy, never risky, open only by a rule, and never across organisations. *Rejected:* `see` on the project: the rules read from today's configuration give it to whoever may read along in the project's conversations, so on the day rules are turned on a memory would be open to people nobody decided about. | Proposed. |
| A session on a person's own machine is opened in the web chat of the node they run there. Their own client, such as a coding agent in a terminal, works beside the node: at `/mcp/<slug>` of the people's endpoint it reaches the project's plugged tools that are not risky, as a session of the project with no conversation, which nobody watches, writes into or approves for. Its person is never one of the node's operators, and counts in an organisation only by the one sign-in made at the node's command line, where the endpoint listens on loopback. No terminal client of the node's own (`aven watch`, `aven open`): the web chat on the same machine already shows and drives a session. | Proposed. |
| One rollout flag for the whole target, `RULES=1`. With the flag, a node that holds no organisation makes its own at its first start (*Installation first*); joining needs the flag. Whether the bot writes its configuration is each installation's own setting, `CONFIG_WRITES=1`. | Proposed. |
| The six risks above are accepted. | Proposed. R1 is a new one since 2026-12-12: the one the maintainer accepted on 2026-12-10, a hub believed at first sight about an organisation and its nodes, is gone with the directory. |

### Open

| Question | Status |
|---|---|
| The organisation's key on a second node, so that losing one machine does not freeze the organisation. | Open. Until then its operator backs the file up. |
| One picture across several organisations. | Open. No picture across nodes is built yet. |
| Whether the bot also renders a gateway's routes. | Open. |

## The model

[`openspec/model/`](../openspec/model/README.md) states this page as a state machine in Quint, with
the attackers built in: a hub that replays and forges; whoever carries the two pastes of a join; a
provider run by an attacker; a member node that asserts what it likes; a key file taken; a person
who signs in on the wrong machine; the clock. Ninety-two stories play the scenarios of the vision and
the attacks on them; a script removes each of the sixty-eight guards in turn and checks that a story
fails. It checks the design, not the code. Adding
a project is not modelled; to the model a project's memory is one more tool, and a person's own
client one more session of the project.

## Patterns from other open projects

Read in their source on 2026-12-10 (the commits are in the proposal of block 1's change), and Happy
again on 2026-12-11 (`06ab4c3`).

- **A catalogue of MCP servers with bindings**, and a per-session include and exclude list
  (Happier, `happier-dev/happier`). The shape for plugging tools in.
- **Session sharing by level**, with "may approve" as a separate switch (Happier). Here: three
  verbs on a session.
- **A new device shows its own public key, and one that is already in answers for it** (Happy,
  `slopus/happy`). The shape for `aven org join`. Its first version answered with the account's
  secret itself; the current one sends only the account's public key, and the device makes a key of
  its own. We take the later one.
- **A revoked credential that stops the node** with a distinct exit status
  (`slopus/happy-supervisor`). Here a removed node learns it, tells its operators and stops asking.
- **A key bound to a sign-in** through the provider's `nonce` (OpenPubkey, `opkssh`). The shape of
  the sign-in a node shows to another node.
- **Deny by default, permit only** (Cedar). The shape of the table.

What is not taken: in the code read, an account is a shell on each of its machines, and what a
caller may do is carried by the caller's command instead of being checked at the resource. Here the node that has
the thing checks.
