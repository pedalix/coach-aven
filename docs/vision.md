# Vision

**Where CoachAven is going** (written 2026-12-10). What runs today is in [`why.md`](why.md). The
target on one page, the blocks it is built from and the decisions are in
[`architecture.md`](architecture.md).

## In one paragraph

An organisation already has everything a coding agent needs: its people and their accounts, its
machines, its repositories, its credentials. They are spread over laptops, servers and client
environments. CoachAven makes one network of agents out of them without moving any of it. A person
signs in on any machine with their own account, starts it, and that machine is a node of the
organisation. Its agents use the tools that other nodes open to them. Its operators see every
agent in one picture and, from the chat, change what it may do and add projects, on any node that
lets them. No key leaves the machine that holds it, no model sits in the middle, and there is no
cloud to join: the only shared piece is a relay that cannot read what it carries.

## How it holds together

Four words carry all of it ([`architecture.md`](architecture.md) has the detail):

- **who**: a person, as the node knows them or as their organisation's sign-in confirms them; or
  sessions, named by where they run;
- **what**: a thing on a node, such as a tool, a session or a project;
- **rule**: who may do what to a thing, until when, kept by the node that has the thing;
- **ask**: every action is an ask to the node that has the thing, which checks its rules and
  answers.

Giving a session one more capability for half an hour, letting a colleague into a session, opening
a tool to the organisation: each is one rule, written by the thing's owner in one line.

## The picture

```
   the organisation's key          which nodes are its own
   its identity provider           who a person is, who its operators are
   ┌─────────────┬──────────────────┐
   ▼             ▼                  ▼
 a laptop      a server        a client's VM        ← nodes: the same bot on each
 things        things          things                 (no model in it; it starts the sandboxes,
 rules         rules           rules                   keeps the rules and answers the asks)
   └─────────────┴───── hub ────────┘                ← a relay: sealed, decides nothing
```

## What it is like

Names below are fictional.

- **A new machine.** Owen gets a VM for a client project. `aven org join` prints the VM's code. Mira
  admits that code on the node that keeps Bluefin's key and sends him the admission; he pastes it,
  sees which organisation it is and confirms. `aven start`. The VM is a node of Bluefin, and stays
  one until Mira removes it. The other nodes know it without anybody editing a file on them, and
  Bluefin's operators see it in their picture. Its agent can be given any tool the organisation's
  nodes open to it, and no credential moves. Owen signs in there with his Bluefin account when he
  wants what Bluefin's rules give him by name.
- **A missing tool.** A developer asks the `caldora` agent for last night's error rate, and the
  agent has no monitoring. Another node has it, and its owner opened it to the organisation. Where
  the installation lets the bot change its configuration, "add it" in the chat is enough: the bot
  proposes plugging it in, somebody who may change the project applies the proposal, and the
  agent's next session calls the tool on the node that holds it. The credential stays there and
  every call is checked there. When no node has the tool, the same "add it" defines it on the
  node the conversation runs on: a person puts its secret there, once, and its owner says who may
  call it.
- **The operator.** Mira operates Bluefin's agents. One picture shows every node and project: the
  tools each agent really has, the credentials that are not set, who can reach what. She changes
  a rule in the chat: on her own node at once, on another node as far as its own operators let
  Bluefin's operators change things there. The node it belongs to records who changed what, and
  when.
- **Fewer rights than the operator.** A support colleague opens an investigation. The session
  acts as its owner: it reads diagnostics. To correct an order, Mira allows that one session that
  one tool for thirty minutes. The session next to it does not get it, and after half an hour it
  is gone.
- **Someone else's session.** A colleague's agent is stuck. They let Owen in: he watches it,
  writes into it or approves for it, until they take that back.
- **Two organisations, one laptop.** Sam works for Bluefin and for Harbor. His laptop holds both,
  side by side. A Bluefin project sees nothing of Harbor's, and neither organisation's operators
  see the other's.
- **Nothing new.** An installation that joins no organisation and writes no rule answers on
  Monday as it did on Friday. Its rules are read from the configuration it already has. What it
  newly keeps is small: which configuration it loaded, who opened each session and who spoke in
  it and, once rules are turned on, the record of what was asked.

Each of these, and the attack on each, is a story in the formal model
([`openspec/model/`](../openspec/model/README.md)).

## What does not move

1. **Control, not thinking.** The control plane is deterministic code. Every piece of thinking
   happens in a sandbox, on the organisation's own model credit.
2. **No closed cloud.** You run the nodes. The hub between them is a relay that cannot read what
   it carries, with a list by which an organisation's nodes find each other. It issues no identity,
   decides no right and has no say in who belongs to an organisation. Run your own, or use a public
   one.
3. **The organisation's identity, not ours.** Which machines belong to an organisation is signed
   with its own key, on its own machine. Who a person is comes from its own identity provider.
   CoachAven keeps no passwords and no registry of people.
4. **A key stays where it is.** A credential lives on the machine that uses it. Other nodes call
   the tool; they never receive the key.
5. **The node that has the thing decides, when it is asked.** Not the caller, not the hub. Without
   a rule on that node the answer is no.
6. **A session acts as its owner**, whoever speaks in it. It also has what the rules give every
   session of its project, as today. More for one session comes only by a rule with an end,
   written by somebody entitled to write it.
7. **A person approves what is risky, and authority is earned.** What runs on its own starts in
   shadow and leaves a receipt. The measure is the cost of a result someone trusted.
8. **Public mechanism, private specifics.** This repository holds mechanisms under fictional
   names. What names a host, a client or a person stays with the installation.

## What is true today

| The vision says | Today |
|---|---|
| Sign in, start, forget | Starting is one command on one machine. Joining other installations is four steps by hand, and everything after the start is files in a repository and a reload. |
| One picture | Per installation, spread over files and commands. |
| One table of rules, one check | "Who may" is decided in several unrelated places: the operator list, who may drive in a channel, which agents may ask, the grants. |
| The organisation's tools on every node | Each project declares its own tools. Agents of two installations can ask each other questions; they cannot call each other's tools. |
| A session acts as its owner | A session has no recorded owner. The bot is one identity for everybody, and a grant is per project. |
| The organisation's identity | The web chat and people's MCP clients use an OIDC provider per installation. Nothing ties a node to an organisation. |
| A key stays where it is | True for the orchestrator's own credentials and for what sits behind a gateway. The credentials a project declares are files in its sandbox. |
| No cloud in the middle | True: self-hosted, and the relay is sealed end to end. |

All seven blocks are specified, and most of blocks 1 to 6 is built, behind two flags
([`rollout.md`](rollout.md)). The table describes an installation that turned none of them on.

## How we get there

Seven blocks, each its own OpenSpec change, each built only when the maintainer says so and a
consumer is named ([`architecture.md`](architecture.md#blocks)). The build follows six scenarios,
in this order:

1. **The picture.** `orch inventory` shows what each project's agent has and who can reach it
   (block 1).
2. **A tool or a project from the chat, on one node.** "Add this tool to that project", "add this
   project": the bot proposes, somebody who may make the change applies it, and the change is
   recorded and can be undone, an added project until it has a sandbox (blocks 3 and 6, and the
   one-node half of 5).
3. **Another project's memory.** A project reads its neighbour's memory as the tool
   `memory-<slug>`, when a rule lets it (block 5).
4. **A new machine.** `aven org join`, `aven start`: the organisation's key admits the node, and its
   people are known by the organisation's provider, where it has one (blocks 2 and 4).
5. **A tool on another node.** A project plugs `<node>/<tool>`, and the node that holds it decides
   each call. A person's own coding agent uses the same tools beside the node, at a project's path
   (block 5).
6. **A project on another node.** From a session here, add a project there and plug tools into it;
   the node that has it decides (block 6 over the link).

Shared sessions (block 7) come after these. The blocks share one formal model, so they can be
built in parallel: every task says which task of another block it waits for, and most wait for
none.
