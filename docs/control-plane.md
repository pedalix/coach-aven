# Control plane: where it is going

**Direction, not a specification** (written 2026-12-10). Each block below becomes its own OpenSpec
change, and a block is not approved for building until its change is merged. Every decision in the
table carries its status; "proposed" means nobody has said yes yet.

## Who it is for

The operator of several installations: their own machine, a colleague's, a client's server. Today
that person cannot:

1. **See.** What each agent can reach and who can reach it is spread over a registry file, `.env`,
   the state and chat commands, one installation at a time.
2. **Change without a repository round trip.** A new tool for an agent is an edit in an ops
   repository, an export to the box and a reload — and, behind a gateway, three more edits by hand.
3. **Give the agent a missing tool from the conversation**, the way a local coding session does:
   "add it", the agent sets it up, the person signs in once — or use a tool that another
   installation of the same organisation already has.
4. **Add a machine to their organisation, sign in there, start it, and never return to its
   files** — and look into a session on it with its owner's permission.

## The model

**Organisation → people and nodes → operations.**

- An **organisation** is the answer to "sign in to what". Its trust root is its own identity
  provider: the people in it are whoever that provider confirms, with the groups it gives them, and
  its nodes are the installations those people signed in from.
- A **node** is one installation: the bot, its sandboxes and, where there is one, its gateway. The
  bot is the supervisor — no model, it starts and owns the sandboxes and serves the host's tools.
  A laptop and a server are the same kind of node.
- A person **signs in on a node with their own account** at the organisation's provider. That
  sign-in, bound to the node's key, is the node's membership: another node of the organisation
  checks it against the provider, instead of one pin per pair of installations. An account
  disabled at the provider takes its nodes out.
- An **operator** is a person in a group the organisation names at its provider. Operators see
  every node of the organisation and manage rights. Each node checks the group itself and keeps
  its own grants.
- A **tool stays on the node that holds its credential.** A node offers tools to its organisation;
  an agent on another node calls them through the hub; the offering node checks, at the call, that
  this organisation, person and project are allowed. A node offers nothing until its owner says
  so — all of its tools, some, or none; among what is offered, operators manage who gets what.
- The **hub** is the directory and the relay: it knows which provider stands behind an
  organisation's name, and it carries sealed messages between that organisation's nodes
  ([`hub.md`](hub.md)). It vouches for nobody — a node verifies the provider's signed word itself.
  Nothing here is a closed cloud: an organisation runs its own hub, or adds itself to a public one.
- The **control plane** is then not a server and not a database: it is any node of the organisation
  where an operator is signed in, asking the others. It holds no copy of their configurations.
- A node serves **named operations on itself**: read what its agents can reach; add or remove a
  project, a tool, a person's access; grant something for a time; show a session. The node checks
  who is asking, every time, and keeps the record. The operations are reached from the node's own
  chat, from the command line on its machine, and from another node of the organisation through
  the hub.

## What exists of it

| Piece | Today |
|---|---|
| A node's identity | A key pair, pinned by hand with every installation it talks to ([`hub.md`](hub.md#joining-a-hub)). |
| A person's identity | Per surface and per installation: a Slack or Teams user of a workspace; on the web an OIDC sign-in, one organisation per web surface ([`web.md`](web.md)); for people's MCP clients an e-mail address and groups from the installation's identity provider. |
| An organisation | In pieces. The web chat is already one organisation per surface behind one OIDC issuer; people's MCP clients are admitted by the e-mail address and groups of the installation's provider; the hub names "organisation keys" as a later step and has the admission seam. Nothing ties a node to an organisation, and the hub knows no organisation. |
| Starting a node | Two forms: `quickstart/coach-aven up` on one machine, the deploy tooling on a server. |
| Everything after the start | Files in an ops repository, an export, a reload. |

## `aven login`, `aven start`

The target for bringing a node up — no command of that name exists yet:

| Step | What happens |
|---|---|
| `aven login <organisation>` | The hub names the organisation's identity provider. The person signs in there with their own account: a code in the terminal, confirmed in a browser. The node's key is bound to that sign-in, and the node is in the organisation. |
| `aven start` | The bot and its sandboxes come up on this machine, and the node appears in the picture the organisation's operators see. |
| after that | Nothing on the node's disk is edited by hand. Projects, tools, people and sharing are operations, asked in the node's chat or from another node of the organisation by a person whose role allows it. |
| `aven share` | A session's owner lets a named person watch it, write into it, or approve for it. |

`login` and `start` are the thin part. They rest on the organisation, and "start it and forget it"
is true only with the write path.

## Blocks

| # | Block | What the operator gets | State |
|---|---|---|---|
| 1 | **Picture** | The inventory of a node: per project its tools, where each points, which credential it takes and whether it is set, the tools a server really offers the bot, who can reach the agent. One table across installations. Read-only. | Proposed: OpenSpec change `agent-inventory`. |
| 2 | **Organisation** | An organisation's name and provider at the hub, sign-in from a node, the membership a node checks, the operator group, leaving and removal. | Not specified. |
| 3 | **Node** | `aven login` + `aven start`. The link between the organisation's nodes carries block 1's read-out, so the picture covers a node nobody can reach by SSH. | Not specified. |
| 4 | **Shared tools** | A node joins the organisation and its agents can use the tools other nodes offer, without those tools' credentials leaving their nodes. Operators decide who gets what. | Not specified; the call between installations exists as a lab prototype. |
| 5 | **Inside** (the write path) | "Add this tool to that project" in the chat. The bot writes it where its installation gave it that role; a person approves; one tool definition renders the bot's entry and the gateway's route; every change is recorded and can be taken back. | Not specified. |
| 6 | **Shared sessions** | `aven share`: watch, write, approve — per session, per person, revocable. | Not specified. |

**Order.** Block 1 stands on its own: it reads one node and every later block renders or carries
its document. Block 2 is specified next, on paper, because every later block asks "who is this,
and what are they to us". Block 3 rests on 2; blocks 4 and 6 rest on 3. Block 5 needs none of them
on a single installation, so it can be built whenever the daily lack of tools there hurts most.
*Where block 5 goes is open — the operator decides.*

**What block 1 does not do.** Its table across installations asks each one over SSH, with the
deploy overlays of the operator's checkout — the transport `ship` already uses. A node without an
overlay is invisible to it. Block 3 replaces that transport, not the document.

## Decisions

| Decision | Status |
|---|---|
| No model in the control plane; a node asks, a person approves. | Settled (an invariant, [`how-we-work.md`](how-we-work.md)). |
| The hub vouches for nobody and is not a certificate authority. | Settled (2026-10-26). |
| An organisation's trust root is its identity provider. A person signs in from a node with their own account, and that adds the node to the organisation. CoachAven keeps no passwords. | Proposed by the operator (2026-12-10). |
| The hub is the directory (organisation name → provider) and the relay. Nodes verify the provider's tokens themselves, so the hub still vouches for nobody. *Rejected:* an organisation key held by one "home" node — it rebuilds what the provider already does (accounts, groups, removal) and needs that node to be up. | Proposed. |
| Who is an operator comes from a group at the provider, checked by each node. The hub keeps no list of rights. | Proposed. |
| How an organisation's name is bound to its provider so that neither the hub's operator nor a first-comer can point it elsewhere (pinned by each node at first sign-in, a proof on the organisation's domain). | Open. |
| An organisation without a provider of its own: one person, a small team. | Open. |
| A node belongs to one organisation; a person can be in several. | Proposed. |
| How a person who works in several organisations sees all of them in one picture. | Open. |
| Each node keeps its own configuration and is the authority for it; no central database and no central copy of the configs. | Proposed. |
| A bot writes project definitions only where its installation gives it that role, or gives an agent those tools. Off by default. | Proposed; the operator leans yes (2026-12-10). |
| The invariant "project definitions are files, not clicks" stands until block 5 is specified. Block 5 replaces it in words, with the history and the backup a repository gives today. | Proposed. |
| A secret's value never travels through the chat or between nodes. A person puts it on the machine that uses it; operations carry names. | Proposed. |
| A tool is used across the organisation without its credential leaving the node that holds it. The grant is checked by that node, when the call arrives — not by the caller and not by the hub. | Proposed by the operator (2026-12-10). |
| Joining an organisation gives a node the organisation's tools; it does not hand the node's own tools over. What a node offers is its owner's switch, off by default. | Proposed by the operator (2026-12-10); the default is a recommendation. |
| Anyone can run their own hub; a public one is offered. On either, the hub is a relay with a directory of names and nothing more. | Settled by the operator (2026-12-10). |
| Writes from another node have two levels: the operator's own node, and a client's production, where approval stays with the client's people. | Proposed. |
| A gateway is read only through what its routes answer (block 1). Whether the bot also renders the gateway's routes belongs to block 5. | Open. |

## What this replaces, once agreed

Not rewritten yet — these pages describe what runs today, and the model above is not agreed:

- [`how-we-work.md`](how-we-work.md): the invariant on project definitions as files; the roadmap's
  Trust and Reach directions.
- [`why.md`](why.md): who it is for gains the operator of several nodes and the person who signs in
  from their own machine.
- [`hub.md`](hub.md): pins per pair give way to membership in an organisation; the hub gains the
  directory.
- [`security.md`](security.md): the data flow gains the provider's sign-in on a node and calls
  between nodes.

They change in one pull request per block, when that block's change is merged.

## Patterns from other open projects

Read in their source on 2026-12-10; the commits are in the proposal of block 1's change.

- **A catalogue of MCP servers with bindings** — all machines, one machine, one workspace — and a
  per-session include and exclude list (Happier, `happier-dev/happier`). The shape for block 5.
- **Session sharing by level** — view, edit, admin, and "may approve" as a separate switch, with
  only the approval calls delegated to the other person (Happier). The shape for block 6.
- **A join token that becomes the node's credential**, and a revoked credential that stops the
  node with a distinct exit status (`slopus/happy-supervisor`). The shape for `aven login`.

What is not taken: in the code read, an account is a shell on each of its machines, and policy is
carried by the caller's command instead of being checked at the resource. Here the owner's node
checks.
