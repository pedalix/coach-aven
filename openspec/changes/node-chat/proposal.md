# Proposal

## Why

Owen runs a node of his own, `laptop`, and his organisation Bluefin has another, `server`, with the project
`shop`. `laptop`'s web chat shows Bluefin, and nothing under it: a chat shows the projects of its own node only.
To work on `shop` he opens `server`'s own chat, where it has one he may reach. With five organisations that is
five chats, and a project's `organisation` setting gives him nothing he can see.

Moving the projects to `laptop` is no answer: their credentials, their sandboxes and their people are where they are.

## What Changes

- **A fourth chat driver, `node-chat`.** Beside Slack, Teams and the web, a node serves the chats of the organisation's
  other nodes. A conversation that comes from one is an ordinary conversation of the project: the same session
  that goes on from message to message, the same steps, Stop button and questions with their options, in the
  project's sandbox with the project's credentials. The driver writes into a journal, as the web chat's does, and
  the asking node reads that journal.
- **The projects of other nodes in the web chat.** Under each organisation the navigation lists, beside the node's
  own projects, those the organisation's other nodes open to this one, each with its node's name. A click opens a
  room like any other.
- **One rule on the project's node, off until it is written.** `aven allow nodes:bluefin open context:bluefin` on
  `server` opens every project of `server` that names Bluefin to the nodes of Bluefin;
  `… open project:shop` opens one. This is what the `organisation` setting of a project is for.

## Capabilities

### New Capabilities

- `node-chat`: how a person in one node's chat talks to the agent of another node's project.

### Modified Capabilities

- `web-chat-driver`: the navigation lists other nodes' projects, and their rooms.

## Impact

- **Rollout: bucket 2, no flag of its own.** Nothing exists without `RULES=1` and an organisation the node holds,
  and a node answers no conversation until its operator writes an `open` rule that names the organisation. No
  installation has such a rule. Ledger row in `docs/rollout.md`.
- **Code:** `src/chat/node/` (the driver, its surface, what it answers the link), `src/chat/web/` (the list, the
  rooms, the reader), `src/messaging/link.ts` (one kind of ask that needs no sign-in). The hub and the wire format
  stay as they are.
- **What leaves the project's node:** the conversation. The asking node keeps a copy, and whoever may use its web
  chat reads it there (`docs/security.md`).
- **Relation to other changes.** It uses `node-login`'s link and its question of what a node opens. It is not block
  7 (`shared-sessions`): that lets a person into a session somebody else opened. Its journal, position and
  waiting read are what block 7 needs between nodes and can be built on.

## Out of scope

- Files in either direction, `/` commands, private conversations, the steps dialog and ratings in such a room.
- Other nodes' projects in Slack and Teams. The project's own node may run any chat, or none.
- Agents that ask agents across nodes (`node-login` task 8.1).
- Rights per person before the organisation names an identity provider: until then a rule names the nodes.
