# Target architecture

**The target, not what runs today** (written 2026-12-10). What runs today is in [`why.md`](why.md)
and [`security.md`](security.md); why this target, in [`vision.md`](vision.md). Every block below
has its own OpenSpec change; a block is not approved for building until the maintainer says so for
that block. Every decision in the table carries its status. Two kinds of operators appear on this
page: a *node's operators* run that machine, and an *organisation's operators* are a group at its
identity provider. The *maintainer* is neither: whoever decides what CoachAven builds.

## The whole thing in four words

```
 who    a person, as the node knows them or as their organisation's sign-in confirms them;
        or sessions, named by where they run
 what   a thing on a node: a tool, a session, a project, an organisation's context, the node itself
 rule   who may do what to a thing, until when; kept by the node that has the thing
 ask    every action is an ask to the node that has the thing; it checks its rules and answers
```

Three sentences complete it. A thing's **owner** needs no rule and writes its rules: a session
belongs to the person who opened it, everything else on a node to the node's operators. A rule on
a container covers what is in it: a node holds everything on it, a context its projects, a project
its sessions. The **hub** carries asks between nodes and tells a newcomer which provider stands
behind an organisation's name: it is believed about that once, issues no identity and manages no
right.

```
              Bluefin's identity provider      says who is who, and who its operators are
                       ▲ sign-in
     ┌─────────────────┼─────────────────┐
   laptop            server         a client's VM       nodes: the same bot on each, no model in it
   things            things            things           tools, projects, sessions
   rules             rules             rules            kept where the thing is
     └───── ask ───────┴────── ask ──────┘
                      hub                               a relay: sealed, reads nothing, decides nothing
```

## A rule

```
 allow <who> <verb> <what> [until <time>]
```

A rule's end is written `until <time>`; the commands also take `for 30m` or `for 2h`.

| | Is one of | |
|---|---|---|
| **who** | a person the node knows from its own chat · a member of an organisation · a group of an organisation · one session, or the sessions of a project or a node · the organisation's other nodes | People are named by their organisation's provider; sessions by where they run. |
| **verb** | `call` · `see` · `change` · `open` · `watch` · `write` · `approve` | Call a tool. See a thing: what it has and who can reach it. Change it: its tools, its rules, a node's projects. Open a session with a project's agent. Watch a session, write into it, approve its risky call. |
| **what** | a tool · a session · a project · an organisation's context on the node · the node | Each lives on exactly one node. |

Rules only permit. There is no deny and no precedence: without a rule the answer is no. A node keeps
ONE table of them and makes ONE check, the same for an ask from its chat, its command line, one of
its own sessions or another node.

What used to be separate mechanisms are rules:

| It was called | It is |
|---|---|
| a grant | a rule with an end: for one session, or today's `/aven grant` for a whole project |
| sharing a session | a rule on the session, written by its owner |
| offering a tool to the organisation | a rule on the tool that names the organisation's people, or its nodes |
| a managed node | a rule that lets the organisation's operators change its context on the node |
| what a project's agent has (today) | a rule for the project's own sessions |
| who may drive the bot in a channel (today) | rules: those people may open sessions in the project and write into them |
| which agents may ask this one (today) | rules: who may open a session with the project's agent |
| the operators of an installation (today) | the owners of the node's things |

The last four rows are why nothing changes for an installation on the day this lands: its rules are
read from the configuration it already has. What such a rule gives, it gives where it gave it
yesterday, in the session's own conversation. Every new way into a session, from another
conversation or another node, needs the session's owner or a rule that somebody wrote.

## The check

The node that has the thing decides, in three steps:

1. Is the thing mine? A node answers only for what it has.
2. If the ask comes from another node: is that node a member of the organisation the ask is made
   in? The asking node proves it with a sign-in that this node verifies against the provider it
   pinned itself.
3. Does the thing's owner ask, here on the node? Or does a rule in force cover the asker, judged
   from what this node can verify itself?

Otherwise the answer is no. In the model the check is nine lines (`allowed` in
[`openspec/model/aven.qnt`](../openspec/model/aven.qnt)).

A **session acts as its owner**, whoever speaks in it. Before a session's ask leaves, its node
checks three more things: whoever spoke may write into the session; the tool is plugged into the
session's project; a risky call was approved by somebody who may approve for the session.

Two refinements, and no more:

- **A node's operators write the rules of everything on their node, a session included.** To
  watch somebody's session, write into it or approve for it, an operator first writes a rule, and
  the session's owner reads it: `rules` shows every rule that reaches a thing, and a session's
  owner is always shown those that reach the session. From another node an operator is nobody
  special. That is why rules are turned on only where the node's operators are named: an
  installation where everybody runs the operator commands, as a Slack installation that names
  nobody does today, does not start with rules on.
- **A session no person opened** (a routine's, a poller's, one opened for another agent's task)
  acts for nobody. It has what rules give it, and it is the only kind of session that may hold a
  rule without an end, written by the operators of its own node.

One thing is not an ask. Before a node can ask, it has to learn what there is to ask for. So a
member node may put one **question** to another, the way agents discover each other today: what
do you open to my node. The answer is read from the rules, needs no rule of its own, and names
things without saying who may use them.

## Who is who

| | Its part | |
|---|---|---|
| **The organisation's identity provider** | Authenticates a person and says which groups they are in. | CoachAven keeps no passwords and no registry of people. |
| **The organisation** | Decides what a person may do: by the groups its provider puts them in, and by the rules on its nodes. | Its operators are a group at its provider. |
| **A node** | Keeps the things and the rules. May hold several organisations' contexts, independent of each other. | A project belongs to one context, or to none. |
| **The hub** | A directory: which provider stands behind an organisation's name. And the relay. | Believed once about an organisation, when a node joins it. It issues no identity and manages no right. |

- A person **signs in on a node** with their own account at the organisation's provider, always
  by a fresh authentication. The sign-in is bound to the node's key and is good for a limited
  time. It is the node's membership: another node checks it against the provider it pinned at its
  own first sign-in, and never asks the hub again.
- To a node an organisation is **its entry**: the name, the provider, the client, the operators
  group, the groups claim and the sign-in's hours. Two nodes are in one organisation when they
  pinned the same entry, field for field; a changed entry is another organisation.
- An organisation can be **connected directly**, with its entry in a file. The hub is then not
  part of the identity system at all.
- A **person leaves** when their account is disabled at the provider. Nobody is told; the sign-ins
  made before run out.
- A **node joins** an organisation with the first sign-in made by one of its own operators: at
  its command line, whether or not its bot runs, or in its web chat (specified, not built yet).
  The code of a sign-in comes back at the machine's loopback address or through the hub's page:
  two addresses for every node, so an organisation sets its provider up once. It **leaves** by
  `aven logout`. Neither writes a
  rule. While a node holds an organisation, that organisation's operators may see its context
  there, and no more. A rule about an organisation lasts one stay in it, so whoever stands behind
  that name the next time starts from nothing.
- A person the node knows only from its own chat is local to that node. They **sign in from the
  chat**, with the same `login`; then their membership counts there. The sign-in is theirs because
  they started it: the account an organisation knows a person by need not be the one their chat
  does. The chat a machine runs for
  itself has one local person: whoever signed the node in at its command line.
- The nodes of one organisation **find each other** in a list the hub keeps. Being on the list
  proves nothing: every ask carries the proof of a sign-in made on the sending node, and the
  receiver checks it each time, reads the person from it for that ask, and keeps nothing about
  people. The sign-in itself, with what renews it, never leaves its node.
- A node believes the hub **once**: about an organisation when it joins, and about another node
  when that node first proves itself. After that a name keeps its key, whatever the hub lists, and
  a rule names another node only once that node has proved itself.

## Where the check can be made

The check is real where the call passes something that can make it:

| A call to | Is checked by | Per session? |
|---|---|---|
| a tool the bot serves, a tool of another node, a route behind the bot | the bot, and the node that holds the tool | yes |
| a tool the sandbox calls directly, a command installed in the sandbox | nobody, per call. It is plugged into the project: every session of the project has it. | no |

So a tool is **plugged in** (it is in the project's definition) and, separately, **allowed** (a
rule covers whoever asks). The second means something only on the first row. "Add this tool" in a
chat is therefore two different acts: plugging in a tool that rules then govern, or installing
something in the sandbox, which widens the project for everybody who can drive it.

## What the design knowingly does not prevent

| | What happens | What limits it |
|---|---|---|
| **R1.** The hub is believed at first sight: of an organisation, and of each node in it. | A lying directory makes a newcomer join an attacker's organisation under the real name. A member who also runs the hub can be met under another node's name by a node that never met the real one. | It gets nobody into the real organisation. The entry is shown before it is pinned, and connecting directly avoids the directory. A name keeps its first key, so the real node is then refused and reported: the lie shows. |
| **R2.** A person signs in on somebody else's machine, or completes a sign-in that somebody else started in a chat. | That machine, or that chat person on their node, can ask in the person's name, for what rules give that person, until the sign-in ends and for as long as it can renew it. | It cannot ask as anybody else. The hub's page names the node and asks before a code moves; a loopback address cannot be forwarded. The organisation bounds renewal at its provider. |
| **R3.** The sessions of one project share a sandbox. | One session can use another's control channel to the bot. | A risky call still waits for a person. |
| **R4.** A removal waits. | A disabled account works until its sign-ins end. | The sign-in lifetime; no new sign-in is given. |
| **R5.** A member node may run changed software. | It gets whatever was opened to the organisation's nodes, whatever it says about who is asking. | The holder's rules: name a group, not the nodes, for what matters. |

Each is a story in the model that passes, on purpose. The changes cite them as R1 to R5, and the
sign-in's lifetime, twelve hours unless an organisation's entry says otherwise, as L.

## Where things are kept

- Each node keeps its own configuration and rules and is the authority for them. There is no
  central database and no central copy: one of the organisation's operators, signed in on any of
  its nodes, asks the others from there.
- Every change is an ask, checked and recorded by the node it changes, and can be undone; an added
  project only before the node built a sandbox for it.
- A node writes three files of its own: the **journal**, the rules people wrote; the **record**,
  every ask and its answer, with no content; and, where the bot may write its configuration, the
  configuration's **history**, from which the last change is undone.
- The organisations a node pinned and the sign-ins made on it are the node's own state, not
  configuration: no backup carries them, and a rebuilt machine joins again.
- A secret's value never travels through a chat or between nodes. A person puts it on the machine
  that uses it, for the one tool that uses it; asks carry names.
- A person's own client leaves nothing on the node but the record's lines: its session has no
  conversation, sandbox, queue line or usage record. A project's memory, called as the tool
  `memory-<slug>`, is read from the copy the node's host already keeps; nothing new is stored for it.

## Blocks

| # | Block | Its part | What it gives | Change |
|---|---|---|---|---|
| 1 | **Picture** | the answer to `see` | The inventory of a node: per project its tools, where each points, which credential it takes and whether it is set, who can reach the agent. Read-only. | `agent-inventory` |
| 2 | **Organisation** | who | An organisation's entry, in the hub's directory or given directly; a node's contexts; the sign-in bound to the node's key; how another node verifies it; leaving. | `organisation-membership` |
| 3 | **Rules** | rule, the check | One table and one check on a node. Its first rules are read from the configuration an installation already has, so nothing changes; a session gets an owner; `allow`, `revoke`, `rules`. Works on one installation whose operators are named. | `session-authority` |
| 4 | **Node** | ask, between nodes | `aven login`, `aven logout`, `aven start`, `aven status`. The organisation's nodes find each other and ask each other; `aven inventory --org` is the picture across them, for a node nobody can reach by SSH too. | `node-login` |
| 5 | **Shared tools** | `call`, across nodes | A node's agents use the tools other nodes open to them; the credential stays with its holder. A project's memory is one more tool of its node, `memory-<slug>`, and a person's own client reaches a project's plugged tools at `/mcp/<slug>` of the people's endpoint, each call decided as any session's. | `shared-tools` |
| 6 | **Changes from the chat** | `change` | "Add this tool to that project" in the chat: the bot proposes, somebody who may make the change applies it; every change is recorded and can be undone. "Add a project", on this node or another, is a change of the node that will have it, undone only before that node built a sandbox for it; the agent may propose for another project too, and its card then shows only the edits. | `chat-write-path` |
| 7 | **Shared sessions** | `watch`, `write`, `approve` | A session's owner lets somebody in, from the same node or from another. A session of the node a person runs on their own machine is shared like any other; a coding agent that node did not start cannot be watched, written into or approved for, and its connection to a project's path is a session that only calls tools (block 5). | `shared-sessions` |

All seven are specified: proposal, requirements, design and tasks, in `openspec/changes/`. None is
built, and none is approved for building.

### Building them in parallel

A task that completes something another block builds on is tagged `[provides: …]` in its
`tasks.md`. A task that cannot be done without it is tagged `[needs: … (<change> <task>)]`. A task
without a `needs` tag can be built on one installation today.
`node openspec/model/check-tasks.mjs` checks that every need has exactly one providing task and
that the tasks can be put in an order.

| # | Change | Tasks | Need no other block | Waits for |
|---|---|---|---|---|
| 1 | `agent-inventory` | 25 | 25 | nothing |
| 2 | `organisation-membership` | 42 | 41 | block 4 |
| 3 | `session-authority` | 30 | 27 | block 1, block 2 |
| 4 | `node-login` | 34 | 25 | block 1, block 2, block 3 |
| 5 | `shared-tools` | 30 | 16 | block 1, block 2, block 3, block 4 |
| 6 | `chat-write-path` | 44 | 23 | block 1, block 2, block 3, block 4, block 5 |
| 7 | `shared-sessions` | 28 | 19 | block 2, block 3, block 4 |

On 2026-12-11: 233 tasks, 176 of which need no other block. Which task completes which
interface, and which of the other 57 wait for it, is in
[`openspec/model/README.md`](../openspec/model/README.md#the-tasks-across-the-blocks).

## Decisions

### Settled

| Decision | Status |
|---|---|
| No model in the control plane: deterministic code; a node asks, a person approves. | Settled (an invariant, [`how-we-work.md`](how-we-work.md)). |
| The hub vouches for nobody and is not a certificate authority. Installations outside any organisation keep pinning each other pair by pair. | Settled (2026-10-26). |
| Anyone can run their own hub; a public one is offered. On either it is a relay with a directory of organisations. | Settled by the maintainer (2026-12-10). |
| An organisation's trust root is its identity provider. A person signs in on a node with their own account, and that makes the node a member. | Set by the maintainer (2026-12-10). |
| The hub's directory is trusted when an organisation is first looked up. It issues no identity and manages no right. *Not taken:* anchoring the name in the organisation's DNS domain. | Settled by the maintainer (2026-12-10), knowing the first risk above. |
| Who does what: the hub keeps the directory of organisations and their providers; the provider authenticates; the organisation decides what a person may do; a node may hold several organisations' contexts. | Settled by the maintainer (2026-12-10). |
| An organisation can be connected directly, without the directory. | Settled by the maintainer (2026-12-10). |
| A session acts with its owner's rights; more only by an explicit, time-boxed rule for that session. Rights per turn wait for a consumer. What every session of a project has today stays, as a rule for the project's sessions. | Direction set by the maintainer (2026-12-10); the last sentence is how the plans read it. |
| A tool is used across the organisation without its credential leaving the node that holds it; that node checks at the call. | Set by the maintainer (2026-12-10). |
| Joining gives a node the organisation's tools; it does not hand the node's own tools over. Nothing is open by default. | Set by the maintainer (2026-12-10); the default is a recommendation. |

### Proposed, waiting for the maintainer's word

| Decision | Status |
|---|---|
| The bot writes configuration only where its installation lets it. Off by default. | Proposed; the maintainer leans yes (2026-12-10). |
| **The kernel**: four words, one table of rules on each node, one check, seven verbs. A grant, sharing a session, opening a tool and a managed node are rules. | Proposed (2026-12-10). Not yet confirmed by the maintainer. |
| A node's operators write the rules of everything on their node, a session included. To enter somebody's session they first write a rule that its owner can read: `rules` lists every rule that reaches a thing, and a session's owner always reads those that reach the session. | Proposed. |
| Rules are turned on only where the node's operators are named. | Proposed. |
| A session no person opened (a routine's, a poller's, another agent's task) acts for nobody. Its node's operators may give it a rule without an end; every other rule for one session ends within four hours. | Proposed. |
| A node joins and leaves by an act of its own operator: at its command line, with or without a running bot, and joining also in its web chat. The code of a sign-in comes back at one of two addresses that every node shares, the machine's loopback one or the hub's page, so an organisation sets its provider up once. *Rejected:* a return address per node's web chat. Neither writes a rule. A rule names only an organisation the node holds, and lasts one stay in it. No rule falls with the right of whoever wrote it. | Proposed. |
| Nodes verify a sign-in themselves, against the provider each pinned. *Rejected:* an organisation key held by one "home" node: it rebuilds what the provider already does and needs that node to be up. | Proposed. |
| An organisation's operators are a group at its provider, checked by each node. The hub keeps no list of rights. | Proposed. |
| The sign-in is the provider's ordinary browser sign-in, bound to the node's key, and always a fresh authentication. It is good for twelve hours and renews silently; a renewal counts only with the first token's time of authentication. That lifetime is the only removal clock. | Proposed. |
| The organisation's entry is shown at the first sign-in and pinned. An organisation is its whole entry: its id is a hash of every field, so a changed entry is another organisation. Only the node's own operator signs a node in. | Proposed. |
| The organisations a node pinned and its sign-ins are the node's state: not configuration, not exported. | Proposed. |
| The hub's directory is written by the hub's operator. Nobody registers an organisation over the network. | Proposed. |
| A chat person's sign-in is theirs because they started it: the node compares no addresses, since a person has another account in every organisation. *Rejected:* keeping it only when the provider proved the chat's e-mail. The one local person of a machine's own chat is the machine's user. | Proposed. |
| The nodes of one organisation find each other in a list at the hub, and being listed proves nothing: every ask carries the proof of a sign-in on the sending node, and the receiver keeps nothing about people. A name keeps the key it was first proved with, and a rule names another node only after that. A newcomer introduces itself once; after that the proofs travel with the asks. | Proposed. |
| A member node may put one question before it asks: what do you open to my node. It is answered from the rules and needs none. | Proposed. |
| While a node holds an organisation, its operators may see its context there: a rule read from the context, like those read from the configuration. Letting them change it is a rule the node's owner writes. | Proposed. |
| Rules have two sources and one table: read from the configuration an installation already has, or written at run time into a journal. Every ask and its answer go to the node's record. | Proposed. |
| What a rule read from the configuration gives, it gives in the session's own conversation. A new way into a session needs its owner or a written rule. | Proposed. |
| An ask between nodes is the ask of the check, field for field: for whom, from which session, the verb, the thing, who spoke, who approved. A risky call that names no approver is refused by the tool's node. An approval shows the tool, the function and the arguments it approves. | Proposed. |
| On its own node the command line is one of the node's operators. To another node it speaks as the person who signed the node in. It reaches the running bot through a request with a deadline; nothing waits for a bot to start. | Proposed. |
| Today's gates move to the one check in two steps: first it runs beside them and every difference is logged, then they call it. | Proposed. |
| A call is checked per session only where it passes the bot. A tool the sandbox calls directly is plugged in for the whole project. | Proposed. |
| A project belongs to one organisation's context, or to none. | Proposed. |
| Each node keeps its own configuration, as files with a local history, and is the authority for it. No central database. | Proposed. |
| A secret's value never travels through a chat or between nodes. A new tool is defined from the chat only on the node that will hold its credential; the value is put there by a person, and belongs to that one tool. | Proposed. |
| A change for this node asked in the chat by somebody who may not make it, and anything the agent proposes, waits as a proposal; Apply is the presser's own asks to the node that decides. A proposal for the session's own project is applied only while the project is as the proposal showed it; one for any other project shows only its edits, and the deciding node's checks at Apply are the guard. A change typed for another node is the typist's own ask. | Proposed. |
| Adding a project is a `change` on its node, never on a context or a project: it chooses repositories, and with them what the node's credential reaches, a layer of the prompt and a sandbox on the node's model credit. From another node it lands only in the organisation the ask is made in, or in none. It builds nothing itself, and is undone only before the node built a sandbox for it. *Rejected:* an add on an organisation's context: too small a right to choose what the node's credential reaches. | Proposed. |
| A project's memory is read from another project, another node or a person's own client as one more tool of its node, `memory-<slug>`: read-only over the host's copy, never risky, open only by a rule, and never across organisations. *Rejected:* `see` on the project: the rules read from today's configuration give it to whoever may read along in the project's conversations, so on the day rules are turned on a memory would be open to people nobody decided about. | Proposed. |
| A session on a person's own machine is opened in the web chat of the node they run there. Their own client, such as a coding agent in a terminal, works beside the node: at `/mcp/<slug>` of the people's endpoint it reaches the project's plugged tools that are not risky, as a session of the project with no conversation, which nobody watches, writes into or approves for. Its person is never one of the node's operators, and counts in an organisation only by the one sign-in made at the node's command line, where the endpoint listens on loopback. No terminal client of the node's own (`aven watch`, `aven open`): the web chat on the same machine already shows and drives a session. | Proposed. |
| One rollout flag for the whole target, `RULES=1`. Organisations are off until a node joins one, and joining needs the flag. Whether the bot writes its configuration is each installation's own setting, `CONFIG_WRITES=1`. | Proposed. |
| The five risks above are accepted. | R1: accepted by the maintainer (2026-12-10), without its second half, a node met under another's name, which is proposed with the other four. |

### Open

| Question | Status |
|---|---|
| An organisation without a provider of its own: one person, a small team. | Open. Pairwise pins stay. |
| One picture across several organisations. | Open. One picture per organisation for now. |
| Whether the bot also renders a gateway's routes. | Open. |

## The model

[`openspec/model/`](../openspec/model/README.md) states this page as a state machine in Quint, with
the attackers built in: a hub that lies, replays and forges; a provider run by an attacker; a
member node that asserts what it likes; a person who signs in on the wrong machine; the clock. Sixty-six
stories play the scenarios of the vision and the attacks on them; a script removes each of the
forty-nine guards in turn and checks that a story fails. It checks the design, not the code. Adding
a project is not modelled; to the model a project's memory is one more tool, and a person's own
client one more session of the project.

## Patterns from other open projects

Read in their source on 2026-12-10; the commits are in the proposal of block 1's change.

- **A catalogue of MCP servers with bindings**, and a per-session include and exclude list
  (Happier, `happier-dev/happier`). The shape for plugging tools in.
- **Session sharing by level**, with "may approve" as a separate switch (Happier). Here: three
  verbs on a session.
- **A join token that becomes the node's credential**, and a revoked credential that stops the
  node with a distinct exit status (`slopus/happy-supervisor`). The shape for `aven login`.
- **A key bound to a sign-in** through the provider's `nonce` (OpenPubkey, `opkssh`). The shape of
  the sign-in a node shows to another node.
- **Deny by default, permit only** (Cedar). The shape of the table.

What is not taken: in the code read, an account is a shell on each of its machines, and what a
caller may do is carried by the caller's command instead of being checked at the resource. Here the node that has
the thing checks.
