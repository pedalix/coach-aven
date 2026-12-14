# Proposal

## Why

Two installations reach each other today only when the operators of both paste each other's keys into
`hub.peers.json` and reload, by hand on both machines, for every pair (`docs/hub.md`, "Joining a
hub"). A person cannot ask another installation anything but a question to its agent, and the
picture of several installations (`agent-inventory`'s fleet view) needs SSH and a deploy overlay.
This is block 4, Node, of `docs/architecture.md` (1 Picture, 2 Organisation, 3 Rules, **4 Node**,
5 Shared tools, 6 Changes from the chat, 7 Shared sessions). It lets the organisation's admission of a
node do the pairing, with no provider and no browser, and gives every ask between nodes one envelope.

Consumer: one person's own machines first (a laptop and a VM in one organisation), then the
vision's "a new machine" story. It rests on block 2, Organisation (`organisation-membership`: the
organisation's key, its signed entry and admissions, the sign-in and how it is verified, joining and
leaving), and block 3, Rules (`session-authority`: the rules and the check). Blocks 5, 6 and 7 carry
their asks on this one.

## What Changes

- **`aven` is the command line under a second name.** `aven` and `orch` are one program. It gains
  `org create|admit|join|leave|remove|provider` (block 2's organisation key, entry, admission and pin;
  `create` and `join` claim a hub name and write a key when the machine has none), `login` and
  `logout <organisation>` (a person's sign-in on the node, and signing out), `start` (the bot, as
  `orch web` today) and `status`. None needs a running bot.
- **Listings.** A node lists itself at the hub under the id of each organisation it holds: its
  name and public keys. The hub sends that list to the nodes listed under the same id, and to
  nobody else. A listed node's envelopes open and reach the node's check, and nothing else
  follows from being listed. This replaces pasting keys into `hub.peers.json` inside an
  organisation; outside one, pins stay.
- **Membership is an admission.** A node is a member node from the admission the organisation's key
  signed for its name and key, checked under the key the receiver pinned itself, until the
  organisation's entry names that key as removed; no provider, hub or clock takes part. A newcomer
  introduces itself, with its admission and the newest entry it holds, to the nodes listed before it;
  each answers with its own. After it wrote a new entry the node that keeps the key introduces itself
  again to every listed node. A name keeps the key it was first proved with, whatever the hub lists
  later; one table of nodes holds that. An ask made for a signed-in person carries that person's
  proof.
- **One envelope for every ask.** The existing sealed envelope, protocol version 2, with the
  organisation's id, the person's proof where there is one, an id, a deadline and the kernel's ask
  (person, session, verb, thing, edit). The receiver acts on it once, before its deadline, only if a
  member node sent it and only for a thing it has; then block 3's check decides. Every ask gets one
  answer or none; the link retries nothing.
- **Asks from afar.** A command that names a thing of another node (`tool:server/monitoring`,
  `<kind>:<node>/<name>`) is sent as an ask to that node. `aven inventory --org` asks every member
  node for what the asker may see and prints one table.
- **One question before any ask.** A member node may ask another what it opens to it, and is
  answered from the rules, with no rule of its own: the projects here, the tools in block 5.
- **Agent messaging inside an organisation is an `open` ask.** Each message of a task between two
  member nodes is checked by block 3's rules as an `open` on the target project. Installations paired
  by `hub.peers.json` outside any organisation keep today's behaviour.

## Capabilities

### New Capabilities

- `node`: how a machine becomes a node of an organisation, how nodes of one organisation find
  and recognise each other, and how an ask and its answer travel between them.

### Modified Capabilities

- `agent-messaging`: two requirements would become false otherwise. *Pinned peers are the
  installation's allow list at the hub* (listed nodes join that list) and *Discovery through agent
  cards* (member nodes are listed after pinned peers). *The receiving agent decides who may ask it* is
  modified by block 3 (`session-authority`), whose wording covers member nodes; so this change is
  archived after that one.
- `messaging-hub`: *Presence* says the hub tells nobody which names it holds; the list of an
  organisation id tells the nodes listed there about each other. Routing, quotas, the frames
  already defined and the protocol version are unchanged. That spec has four requirements over
  500 characters; they are not split here, because block 2 changes the hub too and the split
  should be made once.

Not modified: `agent-inventory` is not archived, so it has no spec yet. Within an organisation,
the picture supersedes the transport of two of its requirements, *The fleet view asks every staged
installation* and *An installation that gives no inventory is still listed*. Its document, the
ops-checkout comparison and the probe stay as specified.

## Impact

- **Rollout: bucket 2, no flag of its own.** Nothing here runs on a node that holds no
  organisation, and only creating or joining one, the operator's act, makes it hold one. A test proves
  that such an installation sends the hub exactly today's frames and envelopes. The hub's new
  frames are sent only by, and only to, nodes that hold an organisation; the protocol stays at
  version 2. Ledger row: "Node link (OpenSpec `node-login`)". Canary: two nodes run by one person,
  in a test organisation (design, Migration Plan).
- **Code:** `src/cli.ts` and `package.json` (the `aven` name and verbs), `src/messaging/`
  (`protocol.ts` payload fields and two methods, `hubclient.ts` the listing frames, `peers.ts`
  listed nodes, a new pure `nodes.ts` and a new pure `link.ts` for the receiver's order,
  `service.ts` for the messaging check and the question), `hub/src/` (`store.ts` a listings table
  and its migration, `hub.ts` two frames), `src/state.ts` (the table of nodes and seen ids),
  `quickstart/compose/compose.yaml` and `quickstart/coach-aven` (the verbs in a compose installation,
  the sign-in's port on loopback).
- **Docs:** `docs/hub.md` (joining with `aven org`, listings, asks between nodes, the picture),
  `docs/agent-messaging.md`, `docs/quickstart.md` (going on: join an organisation),
  `docs/runtime-config.md`, `docs/rules.md`, `docs/rollout.md`, and one line, `<kind>:<node>/<name>`,
  in the Home tab, the Teams and web lists and `docs/commands.md`, which is rendered from the Home tab.
- **Out of scope:** what an entry, an admission and a sign-in are, how a sign-in is verified and
  renewed, what joining and leaving do on the node (block 2); the rules, the check, the commands'
  grammar and the record (block 3); what a tool call, a change or a session's stream carries (blocks
  5, 6, 7); one picture across several organisations; hubs that talk to each other; a hub that
  verifies anything.
