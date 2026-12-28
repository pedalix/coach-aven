## Why

I start work in a private web thread on Laptop. At Mini I want to drop in a screenshot, answer the pending question and keep working. Back at Laptop I expect one thread, one agent and the answer. Today node chat isolates threads by originating node, rejects attachments and cannot drive a host project.

## What Changes

- Let a named Laptop operator explicitly give their verified identity on a particular Mini access to a selected host project over the existing link.
- Transfer attachments both ways for ordinary node chat and private sessions.
- Open the same private web threads from either machine, including existing eligible Laptop threads and new ones started from Mini. Cover host and sandbox projects.

## Capabilities

### New Capabilities

- `private-session-access` — an owner's private web conversations across trusted nodes.
- `node-files` — authorized file transfer for web conversations across nodes.

### Modified Capabilities

- `host-driver` — narrowly admit a verified operator through a personal grant.

## Impact

This extends block 7, Shared sessions, using rules and node asks. Changes touch authority, project discovery, node protocol, web switcher, journals, turn routing, attachments and recovery. No Slack or Teams changes.

New access includes running as the machine user and reading prior private history and files. Only a deliberate grant on Laptop enables private access. Existing node chats gain file exchange only where the holder explicitly enables it. No new global flag, data deletion or irreversible migration. Revocation stops further access, but cannot recall downloaded data or undo commands. Drain transfers before downgrade. Old peers keep existing chat behaviour.

Out of scope are colleague delegation (pending shared-sessions), changing ownership of existing node rooms, merging histories, moving execution between machines, per-project SSH and importing external CLI sessions.
