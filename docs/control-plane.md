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
   "add it", the agent sets it up, the person signs in once.
4. **Add a machine to their organisation, sign in there, start it, and never return to its
   files** — and look into a session on it with its owner's permission.

## The model

**Organisation → people and nodes → operations.**

- An **organisation** is the trust root: a key, the people in it (by the e-mail address their
  identity provider confirms) with their roles, and its nodes (by their keys). It is the answer to
  "sign in to what".
- A **node** is one installation: the bot, its sandboxes and, where there is one, its gateway. The
  bot is the supervisor — no model, it starts and owns the sandboxes and serves the host's tools.
  A laptop and a server are the same kind of node.
- One node of the organisation is its **home**: it holds the organisation's key and its list of
  people and nodes. Admitting a person or a node is an operation there, approved by a person. This
  is the control plane — a role of an installation, not a new service. It holds who is who, not
  the other nodes' configurations.
- A node pins the organisation's key once. After that it accepts what the organisation signs —
  "this node is ours", "this person is ours, with this role" — instead of one pin per pair of
  installations.
- A node serves **named operations on itself**: read what its agents can reach; add or remove a
  project, a tool, a person's access; grant something for a time; show a session. The node checks
  who is asking, every time, and keeps the record. The operations are reached from the node's own
  chat, from the command line on its machine, and from another node of the organisation through
  the hub, sealed end to end ([`hub.md`](hub.md)).
- The hub stays a relay. It vouches for nobody; the organisation does.

## What exists of it

| Piece | Today |
|---|---|
| A node's identity | A key pair, pinned by hand with every installation it talks to ([`hub.md`](hub.md#joining-a-hub)). |
| A person's identity | Per surface and per installation: a Slack or Teams user of a workspace; on the web an OIDC sign-in, one organisation per web surface ([`web.md`](web.md)); for people's MCP clients an e-mail address and groups from the installation's identity provider. |
| An organisation | Named once, as a later step of the hub ("organisation keys"), and the hub has the admission seam for it. Not specified, and nothing ties people and nodes to it. |
| Starting a node | Two forms: `quickstart/coach-aven up` on one machine, the deploy tooling on a server. |
| Everything after the start | Files in an ops repository, an export, a reload. |

## `aven login`, `aven start`

The target for bringing a node up — no command of that name exists yet:

| Step | What happens |
|---|---|
| `aven login` | On the new machine a person signs in to their organisation: a code in the terminal, confirmed where they are already signed in. The node gets its keys and the organisation's signed word that it belongs. |
| `aven start` | The bot and its sandboxes come up on this machine and the node appears in the organisation's picture. |
| after that | Nothing on the node's disk is edited by hand. Projects, tools, people and sharing are operations, asked in the node's chat or from another node of the organisation by a person whose role allows it. |
| `aven share` | A session's owner lets a named person watch it, write into it, or approve for it. |

`login` and `start` are the thin part. They rest on the organisation, and "start it and forget it"
is true only with the write path.

## Blocks

| # | Block | What the operator gets | State |
|---|---|---|---|
| 1 | **Picture** | The inventory of a node: per project its tools, where each points, which credential it takes and whether it is set, the tools a server really offers the bot, who can reach the agent. One table across installations. Read-only. | Proposed: OpenSpec change `agent-inventory`. |
| 2 | **Organisation** | People and nodes of one organisation, roles, admission and removal, the signed statements a node checks. | Not specified. |
| 3 | **Node** | `aven login` + `aven start`. The link between the organisation's nodes carries block 1's read-out, so the picture covers a node nobody can reach by SSH. | Not specified. |
| 4 | **Inside** (the write path) | "Add this tool to that project" in the chat. The bot writes it where its installation gave it that role; a person approves; one tool definition renders the bot's entry and the gateway's route; every change is recorded and can be taken back. | Not specified. |
| 5 | **Shared sessions** | `aven share`: watch, write, approve — per session, per person, revocable. | Not specified. |

**Order.** Block 1 stands on its own: it reads one node and every later block renders or carries
its document. Block 2 is specified next, on paper, because blocks 3, 4 and 5 all ask "who is this,
and what are they to us". After that blocks 3 and 4 can be built in either order: block 3 first
when the next consumer is a new machine or another person's sessions, block 4 first when it is the
daily lack of tools on installations that already run. Block 5 needs 2 and 3. *The order of 3 and
4 is open — the operator decides.*

**What block 1 does not do.** Its table across installations asks each one over SSH, with the
deploy overlays of the operator's checkout — the transport `ship` already uses. A node without an
overlay is invisible to it. Block 3 replaces that transport, not the document.

## Decisions

| Decision | Status |
|---|---|
| No model in the control plane; a node asks, a person approves. | Settled (an invariant, [`how-we-work.md`](how-we-work.md)). |
| The hub vouches for nobody and is not a certificate authority. | Settled (2026-10-26). |
| The organisation is a key held by its home node, not a registry inside the hub and not a hosted service. *Rejected:* the hub as the registry — every organisation on a hub would have to trust that hub's operator with who its people are. | Proposed. |
| People are known by the e-mail address the organisation's identity provider confirms. CoachAven keeps no passwords. | Proposed (the web chat and the people's MCP endpoint already work this way). |
| A node belongs to one organisation; a person can be in several. | Proposed. |
| How a person who works in several organisations sees all of them in one picture. | Open. |
| Each node keeps its own configuration and is the authority for it; no central database and no central copy of the configs. | Proposed. |
| A bot writes project definitions only where its installation gives it that role, or gives an agent those tools. Off by default. | Proposed; the operator leans yes (2026-12-10). |
| The invariant "project definitions are files, not clicks" stands until block 4 is specified. Block 4 replaces it in words, with the history and the backup a repository gives today. | Proposed. |
| A secret's value never travels through the chat or between nodes. A person puts it on the machine that uses it; operations carry names. | Proposed. |
| A grant is checked by the node that owns the resource, when the call arrives — not by the caller and not by the hub. | Proposed. |
| Writes from another node have two levels: the operator's own node, and a client's production, where approval stays with the client's people. | Proposed. |
| A gateway is read only through what its routes answer (block 1). Whether the bot also renders the gateway's routes belongs to block 4. | Open. |

## What this replaces, once agreed

Not rewritten yet — these pages describe what runs today, and the model above is not agreed:

- [`how-we-work.md`](how-we-work.md): the invariant on project definitions as files; the roadmap's
  Trust and Reach directions.
- [`why.md`](why.md): who it is for gains the operator of several nodes and the person who signs in
  from their own machine.
- [`hub.md`](hub.md): pins per pair give way to the organisation's key.
- [`security.md`](security.md): the data flow gains the organisation's statements and calls between
  nodes.

They change in one pull request per block, when that block's change is merged.

## Patterns from other open projects

Read in their source on 2026-12-10; the commits are in the proposal of block 1's change.

- **A catalogue of MCP servers with bindings** — all machines, one machine, one workspace — and a
  per-session include and exclude list (Happier, `happier-dev/happier`). The shape for block 4.
- **Session sharing by level** — view, edit, admin, and "may approve" as a separate switch, with
  only the approval calls delegated to the other person (Happier). The shape for block 5.
- **A join token that becomes the node's credential**, and a revoked credential that stops the
  node with a distinct exit status (`slopus/happy-supervisor`). The shape for `aven login`.

What is not taken: in the code read, an account is a shell on each of its machines, and policy is
carried by the caller's command instead of being checked at the resource. Here the owner's node
checks.
