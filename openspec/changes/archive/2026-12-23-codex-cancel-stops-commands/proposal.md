# ✖ Cancel on a Codex turn stops what the turn started

## Why

✖ Cancel on a Codex turn ends the turn and nothing else: the command the turn had started keeps running in the sandbox.
Codex's `turn/interrupt` stops the model, not the command — measured on the pinned CLI (0.179.0): a `sleep` started by
a turn was alive twenty seconds after the interrupt and ended only with the `codex app-server` process; the protocol
has no request that ends it. A person who cancels a migration or a push expects it to stop, as it does with Claude.

## What Changes

- A canceled Codex turn ends the conversation's Codex process, and with it every command the turn started. The
  conversation keeps its thread: the next message resumes it in a new process, with what was said before.
- The turn is reported as canceled once that process is gone (within a few seconds).
- The conversation's thread id is kept from the moment its session opens, not from its first finished turn: a
  conversation whose first turn was canceled still resumes its thread after a restart of the bot.
- A turn being canceled whose process ends before Codex confirms the interrupt is reported as canceled, not as a
  process that exited.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `codex-agent`: a canceled turn leaves nothing of its own running; the conversation continues in the same thread.

## Impact

- **For the people of a running installation:** on a Codex project, ✖ Cancel now stops the running command. The next
  message of that conversation starts a few seconds slower (a new process resumes the thread). A command the agent had
  deliberately left running in the background of that conversation — a dev server — ends with the cancel too.
- **Asked of the maintainer on its own:** nothing — no new access, no data deleted, the way back is the previous
  version.
- **No flag.** It repairs what the button says.
- **Code:** `src/codexSession.ts`; `src/tasks.ts` and `src/turn.ts` (the thread id at the open). `docs/codex.md`.

## Out of scope

Ending only the canceled command while keeping the process: Codex 0.179.0 offers no way to name it (the item's
`processId` is Codex's own number, not the operating system's).
