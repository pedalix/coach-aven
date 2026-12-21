# What the control plane does not do yet

## Why

Six blocks of the control plane were closed on 2026-12-14 as they were built (`inventory`, `organisation`, `rules`,
`node`, `shared-tools`, `config-writes` in `openspec/specs/`). Their changes specified more than was built. Nothing
of that was dropped: it is here, word for word, so that the specs of record say what runs and this change says what
does not. Their designs are in `openspec/changes/archive/2026-12-14-*`.

Nothing here is approved for building. Each part is built as its own pull request, on the maintainer's word for
that part, and leaves this change when it does.

## What Changes

**One picture.** Nobody sees more than one installation at a time.
- The fleet view over the overlays a checkout holds, and `--probe`, which lists the tools a remote entry offers
  (`inventory`). `src/mcpprobe.ts` exists and no command calls it. The command needs a name: `npm run fleet` now
  serves the fleet tools (`fleet-tools`).
- `aven inventory --org`, the picture across an organisation's nodes, with what each opens (`node`,
  `shared-tools`).
- Who can reach a project read from the rules' table, not from the configuration (`inventory`).

**One decider.** The check decides a session's calls, approvals, rule edits, configuration changes and asks from
other nodes. The chat's gates and `messaging.accept` still decide who drives the chat and who gives an agent a task.
- The gates ask the check; a message is recorded (`rules`). The two-step migration of `session-authority`'s design
  (D2, D9) stands: beside the gates with a `rules differ` log line first, then instead of them.
- A task is accepted by a rule, derived or written, between pinned installations and between member nodes alike
  (`agent-messaging`, `agent-mcp-endpoint`; between member nodes built by `own-organisation`). Built already: a `revoke` of an `open` ends the open tasks it
  covered.

**People across nodes.** No organisation names a provider yet, so every rule between nodes names `nodes:<org>`.
- A person signed in on a node is covered there by their organisation's rules (`rules`); across nodes that is
  built, the proof travelling with the ask.
- `allow`, `revoke` and `rules` about a thing of another node, sent as the person's ask, with `--as` where several
  signed in (`node`). Built already for changes of the configuration (`config-writes`).
- A sign-in started at the command line and finished in a browser on another machine (`node`).

**One operation, four ways in.** Agreed with the maintainer on 2026-12-14; the first requirements are those of the node's picture (`node-page`, specs `node` and `web-chat-driver`).
- An operation of the control plane is one function that returns data, not text. The command line, a chat command,
  a page and a tool only show or pass on what it returned. Today the rules and the configuration changes are built
  so, and since `node-page` the node's picture: its organisations, inventory and rules as one document. The command
  line still reads files for `orch inventory` and `aven status`, and the `aven org` verbs are its own.
- **Built in `node-page`:** the page *Node* in the web chat and `/api/node`, behind the web chat's own sign-in and
  the node's check. *Rejected:* a public HTTP API with a sign-in of its own, while the only client is that page.
- The same operations as tools of the node (`shared-tools`), each call decided by the check, a changing one marked
  risky. A project that plugs them in is an organisation's control plane as an agent.

## Impact

- Specs: `inventory`, `rules`, `node`, `shared-tools`, `agent-messaging`, `agent-mcp-endpoint`.
- `shared-sessions` stays its own change; it was written before `node-chat` and is to be laid over its journal.
- Requirements and scenarios whose statement was written on 2026-12-14, not moved: in `inventory` *Who can reach a
  project is read from the rules*; in `rules` the three requirements (their scenarios *A node's operator and
  somebody's session* and *A message is an ask* are moved); in `node` *A sign-in's code reaches the waiting command
  through the bot* (its scenario is moved); in `shared-tools` the requirement's statement. In `node`, the scenario
  *The organisation's operators see, and change nothing* is moved from `rules` under *The picture across the
  organisation*.
