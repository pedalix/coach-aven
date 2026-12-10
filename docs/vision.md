# Vision

**Where CoachAven is going** (written 2026-12-10). What runs today is in [`why.md`](why.md). The
target in parts, the order of building it and the decisions are in
[`architecture.md`](architecture.md).

## In one paragraph

An organisation already has everything a coding agent needs — its people and their accounts, its
machines, its repositories, its credentials — spread over laptops, servers and client
environments. CoachAven makes one network of agents out of them without moving any of it. A person
signs in from any machine with their own account, starts it, and that machine is a node of the
organisation. Its agents use the tools the organisation's other nodes offer. Its operators see
every agent in one picture and change what it may do from the chat. No key leaves the machine that
holds it, no model sits in the middle, and there is no cloud to join: the only shared piece is a
relay that cannot read what it carries.

## The picture

```
            the organisation's identity provider
                 │  who is who, who is an operator
   ┌─────────────┼──────────────────┐
   ▼             ▼                  ▼
 a laptop      a server        a client's VM        ← nodes: the same bot on each
 bot           bot             bot                    (no model; it starts the sandboxes
 sandboxes     sandboxes       sandboxes               and serves the machine's tools)
 its tools     its tools       its tools
   └─────────────┴───── hub ────────┘                ← a relay: sealed, vouches for nobody
```

## What it is like

Names below are fictional.

- **A new machine.** Owen gets a VM for a client project. `aven login bluefin` prints a code; he
  confirms it in a browser with his Bluefin account. `aven start`. The VM is a node of Bluefin:
  its agent answers in the chat with the tools the organisation offers, and nobody edited a file
  on it.
- **A missing tool.** A developer asks the `caldora` agent for last night's error rate. The
  monitoring sits behind another node's gateway, and that node offers it to the organisation, so
  the agent calls it there: the credential stays there and the call is checked there. When nobody
  has the tool, "add it" in the chat is enough — the bot writes the definition, a person
  approves, and signs in once on the machine where the credential will live.
- **The operator.** Mira operates Bluefin's agents. One table shows every node and project: the
  tools each agent really has, the credentials that are not set, who can reach what. She changes
  a right in the chat, and the node records who changed what, and when.
- **Fewer rights than the operator.** A support colleague opens an investigation. The session has
  their rights: it reads diagnostics. To correct an order, Mira gives that one session one
  capability for thirty minutes. The session next to it does not get it, and at the end of the
  half hour it is gone.
- **Someone else's session.** A colleague's agent is stuck. They share the session: Owen watches
  it, writes into it or approves for it, until they take that back.

## What does not move

1. **Control, not thinking.** The control plane is deterministic code. Every piece of thinking
   happens in a sandbox, on the organisation's own model credit.
2. **No closed cloud.** You run the nodes. The hub between them is a relay that cannot read what
   it carries and vouches for nobody; run your own, or use a public one.
3. **The organisation's identity, not ours.** Who is who comes from the organisation's own
   identity provider. CoachAven keeps no passwords and no registry of people.
4. **A key stays where it is.** A credential lives on the machine that uses it. Other nodes call
   the tool; they never receive the key.
5. **The owner of a resource decides, at the call.** Not the caller, not the hub. A node offers
   nothing to its organisation until its owner says so.
6. **A session acts with its owner's rights.** More only by an explicit grant, to that session,
   for a time, given by someone entitled to give it.
7. **A person approves what is risky, and authority is earned.** What runs on its own starts in
   shadow and leaves a receipt. The measure is the cost of a result someone trusted.
8. **Public mechanism, private specifics.** This repository holds mechanisms under fictional
   names. What names a host, a client or a person stays with the installation.

## What is true today

| The vision says | Today |
|---|---|
| Sign in, start, forget | Starting is one command on one machine. Joining other installations is four steps by hand, and everything after the start is files in a repository and a reload. |
| One picture | Per installation, spread over files and commands. The first block is specified, not built. |
| The organisation's tools on every node | Each project declares its own tools. Agents of two installations can ask each other questions; they cannot call each other's tools. |
| A session acts with its owner's rights | The bot is a service identity; a grant is per project. |
| The organisation's identity | The web chat and people's MCP clients use an OIDC provider per installation. Nothing ties a node to an organisation. |
| A key stays where it is | True for the orchestrator's own credentials and for what sits behind a gateway. The credentials a project declares are files in its sandbox. |
| No cloud in the middle | True: self-hosted, and the relay is sealed end to end. |

## How we get there

Seven blocks, each its own OpenSpec change, each with a named consumer before it is built:
picture → organisation → session authority → node → shared tools → inside → shared sessions
([`architecture.md`](architecture.md#blocks)). The first is specified; the second is next.
