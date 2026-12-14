# Proposal

## Why

What a project's agent may reach is written by hand: an operator edits `projects.config.json` in the
installation's ops repository, exports it to the machine and runs `/aven reload`. No chat command and no other
node can change it, and nothing records who changed what. So the vision's "a missing tool" story stops at "add
it": somebody has to leave the chat and find the file and the machine.

This is block 6 of `docs/architecture.md`, **Changes from the chat**: the kernel's verb `change`, applied to what
a node is made of. The first consumer is the operator of an installation who is asked in a project's thread for
a tool the agent lacks. The second is the vision's "a new machine" story, where a fresh node plugs in a tool that
another node opened to the organisation. The third: a node's operator, in a session on their own node, asks for a
new project on another node of the organisation with an error tracker plugged in, sees a card, applies it, and
that node has the project. The tracker is one that node already defines or another node opens to the
organisation: a tool the node lacks is defined there, by a person on that node. It stands on `session-authority`:
the rules decide who may change a
project or the node, and the record says who did. It edits the structures `shared-tools` defines (the node's
`tools` list and a project's `tools`), and it uses `node-login` for changes asked from another node.

## What Changes

- **Four edits to a node's projects.** Add a project (`add`), plug a tool into one, take one out (`unplug`), or
  `undo` a project's last change. Plug, unplug and undo are a `change` ask on the project; `add`, and its undo, one
  on the node: an add chooses repositories, and so what the node's credential reaches and a sandbox on its credit.
  The node's rules decide each like any other ask, and one implementation serves the chat, the command line and
  another node. A tool to plug in is one the node's `tools` list defines, a project's memory `memory-<slug>`
  (`shared-tools`), or `<node>/<tool>` when the holder, asked for this change, opens it to the project's
  organisation.
- **A project from the chat.** `add` names the slug, the repositories and, if any, the organisation, and may plug
  tools in, each checked as `plug` is; every other field keeps the registry's default and stays a hand edit. Whoever may
  change the node may add to it: no new verb, no new kind of rule. From another node, the project belongs to the
  organisation the ask is made in, or to none. Nothing is built until the project's first session, and the answer
  says where the project is reached, or that nothing reaches it yet. `undo` takes the project out again only before
  the node has built a sandbox for it.
- **A node may start with no project.** Where the bot writes its configuration, an empty `projects` list loads, and
  the node says how its first project is added. Everywhere else an empty list fails the load, as before.
- **A new tool comes with its plug.** Defining a tool the node does not have is a `change` on the node. It is
  asked on the node itself, together with the plug, and both must be allowed for the same person.
- **The node writes its own configuration.** It writes the same file. A change is checked by the code that
  checks the file at load. It is refused while the file on disk is not the one in force. It goes into a history,
  `projects.history.jsonl`, which holds what changed before and after and the ask id that links it to the record.
  Then it is in force for new sessions, as after a reload.
- **Undo** restores a project's tools as they were before its last change, as a new change.
- **"Add it" in the chat.** If the person who types a change may make it, it is made. Otherwise it waits in the
  thread as a proposal with *Apply* and *Dismiss*. So does anything the agent proposes through the one tool the
  bot serves for it: for its own project, another project of its node, a member node's project, or a project to
  add on either. A change typed for another node's project is the typist's own ask, answered by that node. Apply
  is the presser's own ask to the node that decides, and makes the change only if that person could have made it
  themselves. The record names the asker too. The agent never applies.
- **Secrets by name, one set per tool.** A new tool names its credentials as `${secret:NAME}` and never carries
  a value. A person puts the value on the machine with `aven secret set <tool> <NAME>`, and the bot uses it
  when it calls that tool and no other; it never enters a sandbox. A tool defined this way cannot name the
  bot's own settings, cannot be a gateway route, and cannot point inside the machine's network.
- **Apply makes what was shown.** A proposal for the session's own project keeps its tools as the card showed
  them, and Apply is refused when they changed since. For any other project the card shows only the node, the
  project and the edits: nothing of that project is read or kept, and the node that decides refuses at Apply what
  no longer fits, such as a tool plugged in meanwhile or a slug it has by then.
- **The ops repository stays the backup.** `import` carries the history into the overlay. `export` refuses while
  the machine holds changes the overlay has not imported.
- **A leave does not undo.** A change an organisation's operator made from afar stays after the node leaves
  that organisation. It is on the record, and `undo` or `unplug` is the remedy.

Out of scope:
- a project's `mcp` entries, which the sandbox calls directly: installing something in the sandbox widens the
  project for everybody, so it stays a hand edit and is not offered from the chat;
- rule edits: `allow`, `revoke` and their journal belong to `session-authority`;
- renaming or removing a project, except an `undo` of its `add` before it has a sandbox; setting an added
  project's other fields; editing an existing project's repositories, prompt, sandbox, sources or messaging;
- creating a project's Slack channel or binding a Teams channel, and listing a project in a `workspaces` block;
- changing or removing a tool's definition (a hand edit), and defining a tool from another node;
- writing a gateway's routes: the open question, answered in the design with a recommendation only;
- obtaining a credential through a service's own sign-in;
- what a tool definition holds and how the bot calls a tool, which belong to `shared-tools`.

## Capabilities

### New Capabilities

- `config-writes`: how a node changes its own configuration when asked. It covers a project added to the node,
  the edits to a project's tools, a new tool with its plug, the history, undo, the chat's proposals, also for
  another node's project, credentials by name, the installation's switch, and the ops repository as backup.

### Modified Capabilities

- `host-tools`: the proposal tool is a third kind of host tool, one that puts a change before a person and
  changes nothing itself, and the `host` server lists it while writes are let, beside `brain_history`. Without
  the switch, a session's servers are byte for byte today's. The delta restates `shared-tools`' text
  of the same two requirements, so this change is archived after that one.

`ops-overlay` and `installation-directory` stay true. The history is a file the bot writes at runtime in the
installation directory, and the bot writes the configuration only when the configuration lies there.

## Impact

- New, pure and tested: `src/changes.ts`, which holds the edits, their text form, whether an edit fits, and
  applying it to a registry. Also new: `src/confighistory.ts` for the history and `src/secrets.ts` for the
  values put on the machine.
- Changed:
  - `src/projects.ts`: the checks can run on a registry before it is written;
  - the proposal card: `src/chat/core/commands.ts`, `src/chat/core/interactions.ts`, `src/chat/views.ts` and
    the three drivers' renderers;
  - the proposal tool: `src/hostrouter.ts` and `src/hosttools.ts`;
  - also `src/state.ts`, `src/config.ts`, `src/paths.ts`, `src/cli.ts`, `infra/deploy/deploy.sh` and the ops
    template's `.gitignore`.
- Surfaces: the Home tab (`homeBullets` in `src/chat/slack/blocks.ts`), `src/chat/teams/teamshome.ts`,
  `src/chat/web/webhome.ts` and `docs/commands.md`. Docs: `docs/runtime-config.md`, `docs/security.md`,
  `docs/rollout.md` and `infra/README.md`.
- Rollout: **bucket 2**, by the setting `CONFIG_WRITES=1` in `.env`. It is off unless an installation sets
  it, and it acts only together with `RULES=1`. It is the block's one switch, and it guards the one path that
  would otherwise run without the node's operator saying so: rules written before this block existed (a managed
  node's "operators may change the context") would let people rewrite the machine's file, and a rule on the whole
  node add projects to it. Unset, the bot writes
  no file of the configuration, and no verb, tool or history exists. The base prompt and every recorded Slack
  call stay as they were, and `deploy.sh export` behaves as today; a test proves each.
- `aven secret` is not behind the switch. It only writes a file that nothing reads until a tool names the value,
  and tools exist only with `RULES=1`. The canary goes first, and the ledger row is "Changes from the chat".
