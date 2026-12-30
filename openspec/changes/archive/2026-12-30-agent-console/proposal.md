## Why

An operator can see a project's relationships in Map without knowing what the agent is told
when a ticket arrives, which functions a server offers, or what to do when a function is
missing. Answer those questions from the configuration currently in force.

## What Changes

- Link Node and Map to a web console. Compare an ordinary new session across entry points,
  with the source of each instruction and a safe place to try a draft.
- Show a project's tools, their holders, known functions, access checks and pending decisions.
  Route a confirmed change through the existing writer.
- Let a session name a missing method on an existing connection, with an optional short goal.

## Capabilities

### New Capabilities

- `agent-console` covers launch previews and tool inspection in the web chat.

### Modified Capabilities

- `host-tools` extends `propose_change` with non-executable method requests.

## Impact

Blocks 1 (Picture), 3 (Rules), 5 (Shared tools) and 6 (Changes from the chat).
The change preserves the node's `see` gate and existing write and approval checks.
Review new visibility before rollout. Web operators can inspect the loaded project and trigger
instructions, saved function names and feedback across local projects. A node viewer can see
the tool matrix. No new installation flag, migration or deletion of existing records is
required. Earlier code can ignore the optional fields.

Out of scope are reading a person's conversations, live prompt writes, probing MCP servers,
per-member team starts, adding permissions and moving projects between nodes.
