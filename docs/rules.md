# Rules

With `RULES=1` a node answers some questions from one table of rules: who may call a tool the bot serves to a session,
who may approve a risky call, and who may change a rule or the node's configuration. This page is for the node's
operators: how to read a rule, where rules come from, the commands, and what the rules decide today. The settings
and files are in [`runtime-config.md`](runtime-config.md#rules-rules); what the node keeps is in
[`security.md`](security.md#retention).

## Before `RULES=1`: name the node's operators

The node's **operators** own every thing on the node except a session, which is its owner's. They need no rule. So
the rules need to know who they are, and a node where everyone is an operator does not start with `RULES=1`. On Slack
without named operators the boot stops with:

> RULES=1 needs named operators, and everyone in the home workspace of slack is one here: start without RULES, set
> OPERATOR_CONTROLS=1 and name one with `/aven operators add @person`, then set RULES=1 again

So, on Slack: start without `RULES`, set `OPERATOR_CONTROLS=1`, run `/aven operators add @Owen`, then set `RULES=1`
and restart. On Teams and in the web chat the driver's own setting names them (`TEAMS_OPERATORS`, `WEB_OPERATORS`;
[`runtime-config.md`](runtime-config.md#operator-controls-operator_controls)).

## A rule's text

```
<who> <verb> <what> [until <time>]
```

Three words, or five with an end. For example `slack:U0MIRA approve session:thread:1733832000.1234 until 18:00`: Mira
may approve risky calls in that session until 18:00.

A rule's names carry no backtick, bracket, parenthesis, `|`, backslash or control character.

**The end.** `until HH:MM` is the next such minute; `until YYYY-MM-DDTHH:MM` is a date and time. Both are read in the
installation's time zone (`AVEN_TZ`). In a command, `for <n>m` or `for <n>h` counts from now. A rule without an end
lasts until it is revoked, with one exception: a rule whose **who** is one session ends within 4 hours, and one written
without an end lasts 30 minutes. A routine's session, which nobody owns, may have a rule without an end.

### Who

| Who | Covers |
| --- | --- |
| `slack:U0MIRA` | one person of the chat's home workspace (`teams:<id>`, `web:<id>` alike) |
| `slack:T0HARB/U0EVE` | one person of another workspace |
| `slack:*` | everyone of the home workspace |
| `slack:T0HARB/*` | everyone of that workspace |
| `mcp:nora@bluefin.example` | a person at the agents' MCP endpoint, as `messaging.accept` names them |
| `bluefin:nora@bluefin.example` | a person signed in through Bluefin's provider, or a verified personal device for an authorised web conversation |
| `bluefin:group:staff` | anyone so signed in whom Bluefin's provider puts in the group |
| `nodes:bluefin` | whatever another node of Bluefin asks |
| `project:shop` | the sessions of a project |
| `session:thread:1733832000.1234` | one session |
| `context:bluefin`, `node` | the sessions of Bluefin's projects; every session of the node |

For [personal nodes](web.md#personal-nodes), only a named person's rule to open a project can match
device evidence. Group rules, tool calls, approvals and configuration changes gain no authority from it.
Host access needs a separate expiring grant on the holder.

The parser also takes `<surface>:group:<name>`, and `messaging.accept`'s `group:` entries show as `mcp:group:<name>`.
The check knows no such person's groups yet, so a written one covers nobody. `node:vm` names every session of the
node `vm`; `tool:<name>` parses as a who but covers nobody.

A thing of another node is written `<kind>:<node>/<name>`: `project:vm/clientsite` is the sessions of `clientsite` on
`vm`. A rule names another node only once that node has proved itself here (a member node this one counts, or a
pinned peer; `aven status` lists them): before that it is refused, "`vm` has not proved itself here", because a rule
written for a name nobody proved would wait for whoever takes the name first. The organisation forms need the node to hold the organisation (`aven org join`,
[`runtime-config.md`](runtime-config.md#organisations-orgsjson-signins)); a rule that names one the node does not hold is
refused, and a rule that names an organisation lasts as long as the node's stay in it.

### Verbs

| Verb | Lets the who |
| --- | --- |
| `call` | call a tool |
| `see` | see a thing: its rules with `rules` |
| `change` | change a thing: its rules, and its tools when the bot writes its configuration |
| `open` | open a session in a project (below) |
| `write` | write into a session: a turn they speak may use its tools |
| `approve` | approve a risky call in a session |
| `watch` | watch a session; kept, and asked by nothing yet |

`open` decides which of the node's projects a member node is shown and may hold conversations in
([below](#opening-projects-to-other-nodes)), which open tasks a `revoke` ends, and whether a person's own client is let
in at a project's path of the people's endpoint
([`agent-messaging.md`](agent-messaging.md#a-persons-own-client-at-a-projects-path)). Who starts a conversation in this
node's own chat is still the chat's gates' to say, and who gives an agent a task `messaging.accept`'s: a rule admits no
task.

### What

| What | Is |
| --- | --- |
| `tool:sources` | one of the node's tools: `host`, `sources`, a tool of the `tools` list, a project's memory `memory-<slug>` |
| `session:thread:1733832000.1234` | one session, named by its conversation: `thread:<ts>`, `dm:<conversation>:<slug>`, a routine's `cron:<id>:<slug>`; another workspace's or surface's with its prefix (`T0HARB:thread:…`, `web:thread:…`) |
| `project:shop` | a project, and so every session in it |
| `context:bluefin` | an organisation's projects on this node |
| `node` | the whole node: every thing on it |
| `node:vm` | another node, `vm`, as a whole (a rule about it is written on `vm`) |

A project's `mcp` entries and the GitHub token's capabilities (`tool:github.workflows`) show in `rules` as tools too,
and no rule can be written about them (below).

A rule is written on the node that holds its thing. To open `server`'s tool `monitoring` to Bluefin, `server`'s
operator writes the rule on `server`.

## Where rules come from

**Derived.** Most of the table is computed at each check from what already decides today, and stored nowhere: the
workspaces that see a project, a workspace's access list, `messaging.accept`, the tools the bot serves a project (its
`mcp` entries, `host`, its `sources` block), a live `/aven grant`, and an organisation the node holds. A reload or a
grant counts at the next check. The full list is in [`runtime-config.md`](runtime-config.md#rules-rules). A project's
`tools` field derives no rule: plugging a tool in does not let anyone call it. The answer to the plug says so while no
rule opens the tool to the project's sessions, and names the rule that would (`allow project:shop call tool:notes`).

**Written.** `allow` writes a rule into `rules.jsonl`, with who wrote it and when. The table is the derived rules,
minus the revoked ones, plus the written rules still in force.

## The commands

| Where | Write a rule | Take one out | Read them |
| --- | --- | --- | --- |
| Slack | `/aven allow …` | `/aven revoke …` | `/aven rules [<what>]` |
| Teams, web | `/allow …` | `/revoke …` | `/rules [<what>]` |
| Command line | `aven allow …` | `aven revoke …` | `aven rules [<what>]` |

On Teams a command in a channel starts with the bot's mention (`@CoachAven /allow …`), and `/aven allow …` works on
both. The web chat has no mentions: a person is written `web:<id>`, the id `webUsers` in `state.json` keeps beside
their name and e-mail (the identity provider's subject under `WEB_AUTH=oidc`, `local` for the one person of the
sign-in link). The commands exist only with `RULES=1`. `allow` takes
`<who> <verb> <what> [for <n>m|<n>h | until <time>]`; `revoke` takes the rule without its end.

In the web chat the rules of the whole node are also on the page *Node* (`/node`, and as JSON at `/api/node`), beside
the node's organisations and projects: the rows `rules node` lists, behind the same `see` of the node
([`web.md`](web.md#the-page-node)). The page *Map* (`/map`) is decided by the same `see` of the node. Besides the
picture it shows *when* work happens in each project: turns, tool calls, asks and tasks, without their content. A
rule that lets somebody see the node lets them watch that too (decided 2026-12-21).

The entire [Agent console](agent-console.md) also requires a local node operator. Its installation
directory sends a `see context` ask only when the operator inspects a member. The member requires
a verified sign-in in that organisation's operators group and the rule to see that context.
A console edit also needs `change` on the project there. A rule covering nodes alone cannot
substitute for the organisation operator's proof.

**Who may.** Writing or revoking a rule changes the rule's thing. That is allowed to the node's operators, to a
session's owner for the session, and to whom a `change` rule on the thing covers. The answer, a refusal included, is
shown to the person who typed the command only.

**In the chat** a mention becomes the person it names in your own workspace:

```
/aven allow @Mira approve session:thread:1733832000.1234 for 2h
```

```
Kept: `slack:U0MIRA approve session:thread:1733832000.1234 until 16:00` (@Mira), allowed by slack:U0OWEN.
A chat person is covered on this node only, never by an ask from another node that names them.
A mention is read in your own workspace: for somebody of another one, write `slack:<workspace>/<id>`.
```

**On the command line** a person is written as the rules name one:

```
aven allow slack:U0NORA see node
```

`aven allow`, `aven revoke` and `aven rules` talk to the running bot: each leaves a request in `control/` and prints the
bot's answer (`orch allow …` is the same command). The bot keeps the rule as the command line's own ask, by `cli`, one
of the node's operators. Exit status
0 is done, 1 refused, 2 the bot is not running (after five seconds; nothing was written). In a container installation
the image has `aven` on its path: `docker compose exec bot aven rules` in the quickstart's. Run them as the bot's user,
with the bot's `AVEN_DIR`: the bot serves only a `control/` of its own with mode 0700, and only requests it owns. Run
any other way, the request is never taken and the command says the bot is not running.

**`rules`** lists every rule that reaches a thing: its owner, the rules on it, on what holds it, on what it holds, what
the sessions in it may do, and the derived rules revoked. With no thing it shows the project of the conversation it
is typed in, else the node. A part of it:

```
What the sessions in it may do:
• project:shop call tool:tracker — registry: mcp entry of shop — not checked per call: the sandbox calls it directly
• project:shop call tool:sources — registry: sources block of shop
• session:thread:1733832000.1234 call tool:sources until 14:25 — allowed by slack:U0OWEN, 2026-12-10 13:55
```

**`revoke` on a derived rule.** A revoke works on a derived rule too. The rule stays out of the table, whatever its
source says later (a reload, a new grant), until an `allow` writes it back. A revoke of an `open` also ends the open
agent-messaging tasks whose sender it covered and no other rule lets in: `canceled: not accepted`. It ends them once:
a new task is still accepted by `messaging.accept`. To stop new ones, take the entry out of `accept` and
`/aven reload`.

**What is refused.** A rule about a project's `mcp` entry is refused: the sandbox calls the entry directly, and only
taking it out of the project narrows it. A rule about the GitHub token (`tool:github.workflows`) is refused with the
`/aven grant` that does it. A revoke of a rule that is not in the table is refused.

## Fewer rights than an operator, in two lines

By default every session of a project may call what the bot serves the project, and the people of the home workspace
may write into each other's conversations. Two revokes narrow that (here for a `shop` with a `sources` block, in a
Slack home workspace open to everyone; where yours differ, `rules project:shop` shows the derived rules to revoke:
`teams:*` or `web:*`, or one per listed person on an allow-list):

```
/aven revoke project:shop call tool:sources
/aven revoke slack:* write project:shop
```

After the first, only sessions whose owner is one of the node's operators call `sources` in `shop`. After the second, a
turn somebody speaks in another person's conversation calls no tool the bot serves; the session's owner still does.
Give one back, for a while:

```
/aven allow session:thread:1733832000.1234 call tool:sources for 30m
```

A routine's session, which nobody owns, gets a rule without an end:

```
/aven allow session:cron:r1:shop call tool:sources
```

## What is checked per call, and what is not

**Checked per call:** every call a session makes of a tool the bot serves it: `host`, `sources`, and each tool the
project plugs in, a project's memory included. It is asked in the session owner's name. In order: whoever spoke the turn
may write into the session; the tool is plugged into the project; a risky call was approved by somebody who may approve
(the conversation shows *Approve* and *Refuse* for 10 minutes); and the owner owns the tool or a rule covers the session.
A refusal reaches the agent as a tool error, and each call leaves one line in the record.

**Not checked per call:** a project's `mcp` entries and the GitHub token: the sandbox uses them directly, and they stay
with the whole project. `rules` marks them "not checked per call". The same holds for everything else a sandbox
reaches ([`security.md`](security.md#accepted-risks)).

**Still the chat's gates:** who may drive the agent, start a conversation or see a project are answered as without
`RULES`: by the workspace's access and `workspaces` (`/aven users`); and who may give a project's agent a task, by
`messaging.accept`. The rules decide the calls above, approvals, their own commands, changes of the configuration
(`CONFIG_WRITES`), and what another node may ask of this one.

## What a project's agent may propose

Where the node writes its configuration, a project's agent proposes a change of its own project without any rule:
the proposal changes nothing, and reaches the node's operators
([`runtime-config.md`](runtime-config.md#changes-from-the-chat-config_writes)). To let one project's agent propose
changes of the node — other projects' tools, a project to add — write a rule for its sessions:

```
/aven allow project:ops change node
```

`rules node` lists it. The rule is asked for a session nobody owns, so a conversation one of the node's operators
opened in another project proposes no more than its project. A person still presses Apply.

## `/aven users allow` is not a rule

`/aven users allow @Sam` adds Sam to a workspace's own list of who may drive. That list is not a rule: it is changed
with `/aven users`, and the table derives `open` and `write` rules from it (`rules` shows them as `teamAccess`). A
rule is written with `/aven allow`.

## A chat person is covered on this node only

`slack:U0MIRA` covers Mira when she asks on this node: in its chat, and in her sessions here. An ask from another node
that names her is not covered. To open something to a person on other nodes, name them through the organisation,
whose provider confirms them on the asking node:

```
aven allow bluefin:group:staff call tool:monitoring
```

## Opening projects to other nodes

One rule, written on the node that has the projects, opens every project of an organisation to the organisation's other
nodes, those added later included:

```
aven allow nodes:bluefin open context:bluefin
```

Their people then see the projects in their web chat and talk to the agents there
([`web.md`](web.md#projects-of-other-nodes)). `aven allow nodes:bluefin open project:shop` opens one project,
`aven revoke …` takes it back: the next message, and the next read of an answer, is refused.

`aven allow nodes:bluefin change node` lets those nodes add projects here and change their tools: from their chat,
or with Apply on a proposal this node's agent makes in such a conversation
([`runtime-config.md`](runtime-config.md#changes-from-the-chat-config_writes)). It counts as the node's word only
while the organisation names no identity provider; with one, a change from afar needs the person's sign-in.

`nodes:bluefin` takes the word of any Bluefin node for who is asking. A rule for one person
(`bluefin:mira@bluefin.example`) counts only where the organisation names an identity provider and that person signed in
([`security.md`](security.md#conversations-between-nodes)). Such a person is `node-chat:<id>@<node>` here: the owner of
the threads they open, never an operator, and they approve nothing.

## Opening the node's tools to other nodes

A tool is open to other nodes only under a `call` rule on the tool or on the node. Joining an organisation, plugging a
tool in, and a rule on an organisation's context open none. `aven allow nodes:bluefin call tool:monitoring` takes the
word of any Bluefin node; a group or one person rests on the person's own sign-in ([`security.md`](security.md#tools-of-the-node)).

A `call` rule on `node` opens every tool of the node, and so every project's memory:

```
/aven allow project:ops call node
```

lets every session of `ops` call each tool its project plugs in, any project's memory `memory-<slug>` included
([`memory.md`](memory.md#reading-another-projects-memory)). Only a session of an organisation's project is kept from
the memory of another organisation's project.
