# Target architecture

**The target, not what runs today** (written 2026-12-10). What runs today is in [`why.md`](why.md)
and [`security.md`](security.md); why this target, in [`vision.md`](vision.md). Each block below
becomes its own OpenSpec change, and a block is not approved for building until its change is
merged. Every decision in the table carries its status; "proposed" means nobody has said yes yet.

## The model

```
 organisation ── its identity provider says who is who
   ├─ people    a person signs in with their own account; operators are a group at the provider
   └─ nodes     one installation each: a laptop, a server, a client's VM
        ├─ bot        the supervisor: no model; owns the sandboxes, serves the host's tools
        ├─ projects   one sandbox each, a coding agent inside
        │    └─ sessions   each has an owner and acts with the owner's rights
        └─ tools      some offered to the organisation; a credential never leaves its node

 hub ── a relay and a directory of names between nodes; reads nothing, vouches for nobody
```

| Entity | In the target | Today |
|---|---|---|
| **Organisation** | The answer to "sign in to what". Its trust root is its own identity provider. | In pieces: the web chat is one organisation per surface behind one OIDC issuer ([`web.md`](web.md)); people's MCP clients are admitted by e-mail address and groups; the hub names "organisation keys" as a later step. Nothing ties a node to an organisation. |
| **Person** | Whoever the organisation's provider confirms, with the groups it gives them. | Per surface and per installation: a Slack or Teams user of a workspace, an OIDC sign-in on the web. |
| **Operator** | A person in a group the organisation names at its provider. Sees every node, manages rights. | A list per installation. |
| **Node** | One installation. A laptop and a server are the same kind of node. | An installation, defined by files in an ops repository. |
| **Project** | The unit of work, data, tools, memory and usage; one sandbox. | The same. |
| **Session** | The conversation behind a thread. It has an owner. | It has no owner: the bot is a service identity and the person asking is never the caller. |
| **Tool** | An MCP entry, a tool the bot serves, a gateway route. A node can offer it to its organisation. | Declared per project in a file; not offered to anyone else. |
| **Grant** | An explicit, time-boxed widening for one session. | Per project, and it widens new GitHub tokens only. |
| **Hub** | The relay and the directory of names. | The relay; installations pin each other pair by pair ([`hub.md`](hub.md)). |

## Identity

- A person **signs in on a node with their own account** at the organisation's provider. That
  sign-in, bound to the node's key, is the node's membership: another node of the organisation
  checks it against the provider, instead of one pin per pair of installations. An account
  disabled at the provider takes its nodes out.
- A routine or a poller runs as a **named service principal** with a limited, written-down set of
  rights — not as whoever configured it.
- A node belongs to one organisation; a person can be in several. Memberships are separate:
  nothing a person may do in one organisation follows them into another.
- CoachAven keeps no passwords and no registry of people.

## Authority

```
 what a session may do, at each protected call =
       the project's ceiling                  what this project's sandbox and tools can reach at all
     ∩ the resource owner's policy            the node, gateway or system that holds the resource
     ∩ ( the session owner's standing rights  ∪  explicit, time-boxed grants to this session )
```

- A session's **owner** is the person who opened it, or a named service principal. It is not
  whoever spoke last, and an operator who joins a session changes nothing by joining.
- A **grant** names a capability, a session, who gave it and when it ends. The session's
  participants see it. It is checked at every protected call, not at the start of a turn; when it
  ends no new call passes. What was already read stays read — a grant fits a write on something
  the participants may already see better than a look at something they may not.
- A **turn** is the unit of execution, attribution and audit, not a holder of rights. Who started
  a turn is recorded; rights per turn wait for a consumer who needs them.

## Where a rule is enforced

| Path | Enforced by | Today |
|---|---|---|
| A tool behind a gateway | The gateway and the system behind it, at each call. | One identity per project; an allow-list of tools per route. |
| A tool the bot serves: messaging, sources, memory | The bot, at each call. | Per project and conversation; no policy check. |
| A tool on another node | That node, when the call arrives. | Agents of two installations can ask each other questions, by accept list; they cannot call tools. |
| Files, shell, anything installed in the sandbox | The sandbox itself: its filesystem, its network, the credentials present in it. | One sandbox per project, shared by its sessions; its credentials are readable and its egress is open ([`security.md`](security.md#accepted-risks)). |
| What leaves: a chat post, a tracker comment, a message to another agent | The bot's own checks and the recipient's rules. | A person's button for side effects; accept lists for messages. |

Two kinds of tool follow, and the difference is the honest limit of this design:

- **Mediated** — behind a gateway, served by the bot, or on another node. The policy is checked
  per call against the session, and the credential is not in the sandbox. Session rights and
  grants are real here.
- **Inside the sandbox** — a command-line tool the agent installed, a sign-in made there, a local
  MCP server. It is bounded by the project's ceiling only, and every session of the project has
  it. The coding agent's own hooks can explain and ask; they do not contain.

"Add this tool" from the conversation is therefore two different acts: adding a mediated tool,
which the organisation's rules then govern, or installing something in the sandbox, which widens
the project for everyone who can drive it.

## Operations

A node serves **named operations on itself**: read what its agents can reach; add or remove a
project, a tool, a person's access; grant something for a time; show a session. The node checks
who is asking, every time, and keeps the record. The operations are reached from the node's own
chat, from the command line on its machine, and from another node of the organisation through the
hub.

The **control plane** is then not a server and not a database: it is any node of the organisation
where an operator is signed in, asking the others. It holds no copy of their configurations.

## Shared tools

A **tool stays on the node that holds its credential.** A node offers tools to its organisation;
an agent on another node calls them through the hub; the offering node checks, at the call, the
organisation, the session's owner and the project. A node offers nothing until its owner says so
— all of its tools, some, or none; among what is offered, operators manage who gets what.

## The hub

The hub knows which provider stands behind an organisation's name, and it carries sealed messages
between that organisation's nodes ([`hub.md`](hub.md)). It vouches for nobody: a node verifies the
provider's signed word itself. Nothing here is a closed cloud — an organisation runs its own hub,
or adds itself to a public one.

## Where things are kept

- Each node keeps its own configuration and is the authority for it. There is no central database
  and no central copy.
- What people flip at runtime lives in the node's state and changes live, as today. A project's
  definition moves from a repository file to the node's own store, with the history and the
  backup a repository gives today (block 6).
- A secret's value never travels through the chat or between nodes. A person puts it on the
  machine that uses it; operations carry names.

## `aven login`, `aven start`

No command of that name exists yet.

| Step | Target | Today |
|---|---|---|
| `aven login <organisation>` | The hub names the organisation's provider. The person signs in there with their own account: a code in the terminal, confirmed in a browser. The node's key is bound to that sign-in, and the node is in the organisation. | Four steps by hand over two machines ([`hub.md`](hub.md#joining-a-hub)). |
| `aven start` | The bot and its sandboxes come up, and the node appears in the picture the organisation's operators see. | Two forms: `quickstart/coach-aven up` on one machine, the deploy tooling on a server. |
| after that | Nothing on the node's disk is edited by hand. Projects, tools, people and sharing are operations. | Files in an ops repository, an export, a reload. |
| `aven share` | A session's owner lets a named person watch it, write into it, or approve for it. | Not there. |

## Blocks

| # | Block | What it gives | State |
|---|---|---|---|
| 1 | **Picture** | The inventory of a node: per project its tools, where each points, which credential it takes and whether it is set, the tools a server really offers the bot, who can reach the agent. One table across installations. Read-only. | Specified: OpenSpec change `agent-inventory`. Not built. |
| 2 | **Organisation** | An organisation's name and provider at the hub, sign-in from a node, the membership a node checks, the operator group, leaving and removal. | Next to be specified. |
| 3 | **Session authority** | A session has an owner and acts with the owner's rights; a grant widens one session for a time; the gateway and the bot check at each call. Works on one installation. | Not specified. |
| 4 | **Node** | `aven login` + `aven start`. The link between the organisation's nodes carries block 1's read-out, so the picture covers a node nobody can reach by SSH. | Not specified. |
| 5 | **Shared tools** | A node's agents use the tools other nodes offer, without those tools' credentials leaving their nodes. | Not specified; the call between installations exists as a lab prototype. |
| 6 | **Inside** (the write path) | "Add this tool to that project" in the chat. The bot writes it where its installation gave it that role; a person approves; one tool definition renders the bot's entry and the gateway's route; every change is recorded and can be taken back. | Not specified. |
| 7 | **Shared sessions** | `aven share`: watch, write, approve — per session, per person, revocable. | Not specified. |

**Order.** Block 1 stands on its own: it reads one node, and every later block renders or carries
its document. Block 2 is specified next, on paper, because every later block asks "who is this,
and what are they to us". Blocks 3 and 6 work on a single installation and serve the ones that
already run: people with fewer rights than the operator, and the daily lack of tools. Block 4
rests on 2; blocks 5 and 7 rest on 2, 3 and 4. *What is built after block 2 is open — the operator
decides by which consumer is next.*

**What block 1 does not do.** Its table across installations asks each one over SSH, with the
deploy overlays of the operator's checkout — the transport `ship` already uses. A node without an
overlay is invisible to it. Block 4 replaces that transport, not the document.

## Decisions

| Decision | Status |
|---|---|
| No model in the control plane; a node asks, a person approves. | Settled (an invariant, [`how-we-work.md`](how-we-work.md)). |
| The hub vouches for nobody and is not a certificate authority. | Settled (2026-10-26). |
| Anyone can run their own hub; a public one is offered. On either, the hub is a relay with a directory of names and nothing more. | Settled by the operator (2026-12-10). |
| An organisation's trust root is its identity provider. A person signs in from a node with their own account, and that adds the node to the organisation. | Proposed by the operator (2026-12-10). |
| Nodes verify the provider's tokens themselves, so the hub's directory vouches for nobody. *Rejected:* an organisation key held by one "home" node — it rebuilds what the provider already does (accounts, groups, removal) and needs that node to be up. | Proposed. |
| Who is an operator comes from a group at the provider, checked by each node. The hub keeps no list of rights. | Proposed. |
| How an organisation's name is bound to its provider so that neither the hub's operator nor a first-comer can point it elsewhere. | Open. |
| An organisation without a provider of its own: one person, a small team. | Open. |
| A node belongs to one organisation; a person can be in several, with separate memberships. | Proposed. |
| How a person in several organisations sees them in one picture. No shared authority between organisations in any case. | Open. |
| A session acts with its owner's rights inside the project's ceiling; more only by an explicit, time-boxed grant to that session. Rights per turn come later, if a consumer needs them. | Direction set by the operator (2026-12-10); not specified. |
| Session rights are promised only where a call is mediated. What is installed inside a sandbox is bounded by the project's ceiling. | Proposed. |
| Each node keeps its own configuration and is the authority for it; no central database and no central copy. | Proposed. |
| A bot writes project definitions only where its installation gives it that role, or gives an agent those tools. Off by default. | Proposed; the operator leans yes (2026-12-10). |
| A secret's value never travels through the chat or between nodes. | Proposed. |
| A tool is used across the organisation without its credential leaving the node that holds it. The grant is checked by that node, when the call arrives. | Proposed by the operator (2026-12-10). |
| Joining an organisation gives a node the organisation's tools; it does not hand the node's own tools over. What a node offers is its owner's switch, off by default. | Proposed by the operator (2026-12-10); the default is a recommendation. |
| Writes from another node have two levels: the operator's own node, and a client's production, where approval stays with the client's people. | Proposed. |
| A gateway is read only through what its routes answer (block 1). Whether the bot also renders the gateway's routes belongs to block 6. | Open. |

## What changes in the other pages

The rules of today that this target replaces, and the block that replaces each, are listed in
[`how-we-work.md`](how-we-work.md#rules-of-today-that-the-target-replaces). [`hub.md`](hub.md) and
[`security.md`](security.md) describe what runs and change with the block that changes it.

## Patterns from other open projects

Read in their source on 2026-12-10; the commits are in the proposal of block 1's change.

- **A catalogue of MCP servers with bindings** — all machines, one machine, one workspace — and a
  per-session include and exclude list (Happier, `happier-dev/happier`). The shape for block 6.
- **Session sharing by level** — view, edit, admin, and "may approve" as a separate switch, with
  only the approval calls delegated to the other person (Happier). The shape for block 7.
- **A join token that becomes the node's credential**, and a revoked credential that stops the
  node with a distinct exit status (`slopus/happy-supervisor`). The shape for `aven login`.

What is not taken: in the code read, an account is a shell on each of its machines, and policy is
carried by the caller's command instead of being checked at the resource. Here the owner's node
checks.
