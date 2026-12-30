## Why

Operators want to work from one trusted web chat. Reading the topology alone should confer
no console access. A node can belong to several organisations with different administrators.

## What Changes

Restrict all console surfaces to operators of the local node. Group known installations by
organisation. Reuse the web membership dialogs. Let a signed-in organisation operator inspect
one context at a time and confirm a scoped tool change where that installation allows it.

## Capabilities

### Modified Capabilities

- `agent-console` covers the operator gate, installation directory and scoped asks.

## Impact

Blocks 1 (Picture), 2 (Organisation), 3 (Rules), 4 (Node), 5 (Shared tools) and 6 (Changes
from the chat). A reader of the topology loses console access. An operator of the organisation
with `see` on its context can see a limited inventory from a member node. Review this new
visibility before rollout. Existing `change` rules and the target's `CONFIG_WRITES` still
govern edits. No new flag, persistent data or migration.

Out of scope are remote prompt text, conversations, project transfers, grants based on
device ownership and trusting a node's claim that its user is an organisation administrator.
