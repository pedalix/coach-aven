> **2026-12-14.** Written before `node-chat`. Its journal, position and waiting read (`src/chat/journal.ts`,
> `openspec/specs/node-chat`) are what this change designs as `src/conversation.ts`: before it is built, the design
> and the tasks are to be laid over that journal. The requirements stand.

# Proposal

## Why

A session's conversation lives in one chat thread, and only the chat decides who reads it. Nobody on another
node can follow a colleague's session, and a person cannot let a colleague into a private conversation with the
agent. The vision's story "someone else's session" needs both: a colleague's agent is stuck, they let Owen in,
and he watches it, writes into it or approves for it until they take that back.

This is block 7, Shared sessions, of `docs/architecture.md`: `watch`, `write` and `approve` on a session that
exists. It adds no table, no check and no transport. The rules are `rules`' (`allow`, `revoke`, the check, the
owner and the speaker), the asks between nodes are `node`'s (one envelope, one answer), and who a person is
from afar is `organisation`'s. This change adds what the three verbs need and nothing else: something to watch
and a place in the watcher's own chat to show it.

## What Changes

- **Sharing is a rule.** `allow <who> watch|write|approve session:<id>` and `revoke`, written by the session's
  owner or the node's operators. No `share` command.
- **Every new way in needs the owner or a written rule.** What the configuration gives, it gives in the session's
  own conversation, as yesterday: that is `rules`' requirement. A watching thread or another node is outside that
  conversation, so it gets in only as the session's owner or by a rule written with `allow`. This change only
  says where each of its asks was made.
- **What each verb gives.** `watch`: the session's conversation as it happens, the people's messages as the agent
  received them (scrubbed), the bot's messages in their latest version. `write`: a turn in the session with the
  writer as speaker; the session still acts as its owner. `approve`: the answer to a risky call's approval, and
  nothing else.
- **Everybody in the session sees who else is in it.** One line in the conversation when a rule on it is written
  or taken back, and when somebody starts watching it. A turn written from elsewhere first shows its text and its
  speaker there.
- **The watching thread.** `/aven watch <session>` shows the session in a thread only the asker sees, in their
  own chat. A reply there is a `write` ask, a button there a `write` or `approve` ask. It stops when told, when
  refused, or after an hour without news.
- **From another node.** `session:<node>/<id>` works the same between nodes that hold the organisation: the
  watcher's node asks for the conversation after the position it has seen, one ask at a time, and the session's
  node answers with what changed or, near the deadline, with nothing. Every ask is checked again, so a `revoke` or
  a leave ends watching at the next ask. The hub sees sizes and times only.
- **On a person's own machine.** The node they run there is where their sessions live: `aven start` gives them
  the web chat, and its sessions are shared like any other. A coding agent the node did not start cannot be
  watched, written into or approved for: the node runs no conversation for it and mounts nothing of the machine;
  its connection to a project's path is a session for `call` (`shared-tools`).

## Capabilities

### New Capabilities

- `shared-sessions`: watching, writing into and approving for a session by rules, on its node and from another
  node; the watching thread; a session on a person's own machine.

### Modified Capabilities

None. `rules` (`session-authority`) already lets a rule name `watch`, `write` and `approve` on a session and keeps
a turn's speaker; `node` (`node-login`) already carries any ask. This change uses both as they are specified.

## Impact

- Code: a new pure `src/conversation.ts` (a session's conversation, positions, text forms), `src/sharing.ts` (the
  session's side of the three asks), `src/watching.ts` (the watching thread), `src/turn.ts` (the conversation fed
  where the engine posts; where a turn came from), `src/state.ts` (where a session's conversation is),
  `src/chat/core/commands.ts`, `messages.ts` and `interactions.ts`, the link's payloads
  (`src/messaging/protocol.ts`).
- Surfaces: the Home tab (`src/chat/slack/blocks.ts`), `src/chat/teams/teamshome.ts`, `src/chat/web/webhome.ts`,
  the ⚙️ Session card (who may watch, write, approve). Docs: `docs/rules.md`, `docs/commands.md`, `docs/hub.md`,
  `docs/security.md`, `docs/rollout.md`.
- **Rollout: bucket 2, no flag of its own.** Every path starts with an explicit act of a person (a rule on a
  session, a `watch`) and rests on the package's one flag, `RULES=1` (`rules`); asks go only to member nodes of an
  organisation the node holds, and a node holds none until its operator joins one. A test proves that with
  `RULES=1` and nobody sharing, a turn's Slack calls are today's and nothing is written but `rules`' record.
  Ledger row "Shared sessions (OpenSpec `shared-sessions`)".
- Out of scope: the table, the check and `allow` (`rules`); the link (`node`); a session another node's person or
  agent opens, which answers through task messages (`node`); rights per turn; separating the sessions of one
  sandbox (R3); a coding agent started outside the node; a terminal client (the web chat on the same machine shows
  and drives the session); a session's history before the node last started.
