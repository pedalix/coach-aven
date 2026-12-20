# Glossary

The words these docs use, each in a sentence or two.

- **Installation.** One running bot with its configuration and state: one directory (`AVEN_DIR`), one model credit,
  one or more chat surfaces. An agency runs one per client or one for many projects.
- **Door.** How people reach an installation's agents: a chat surface (Slack, Teams, WhatsApp, the web). A person is
  who their door says they are ([`architecture.md`](architecture.md#installation-first-decided-2026-12-20)).
- **Link.** The one connection between two installations: pinned keys, sealed end to end, carried by a hub that reads
  nothing. Agent messaging, conversations with another installation's project and shared tools go over it.
- **Tenant.** A platform's workspace id as a door sees it (a Slack workspace, a Teams tenant, the web's organisation, a
  WhatsApp number). Each surface's own is its *home*; an installation's own surfaces are one party.
- **Project.** The unit of work: a slug, its repositories, its prompt, tools and sources. A channel, a Teams channel
  or a web room drives it.
- **Sandbox.** A long-running container per project, on a Docker host the installation runs, where Claude Code works.
  *Warm* means it is kept between tasks; the idle stop stops it after a while without activity, and the next turn
  wakes it.
- **Turn and session.** A turn is one message to the agent and its answer. The session is the persistent Claude Code
  conversation behind a thread, a reply chain or a private conversation.
- **Chat surface (chat driver).** Where people talk to the agent: Slack, Microsoft Teams or the web chat. An
  installation has a default surface and may add others (`CHAT_SURFACES`).
- **Routine.** A prompt the bot runs on a schedule and posts to the project's channel. A digest is read-only; a task
  may edit and commit.
- **Git flow.** `pr`: the agent works on a branch and opens a pull request. `direct`: it commits to the checkout.
- **MCP server and gateway.** An MCP server is a tool endpoint the agent can call (Grafana, Sentry, a tracker). A gateway
  is one proxy in front of several of them: it decides which caller reaches which, and hands the sandbox a short-lived
  token instead of the upstream credentials.
- **Sources and readouts** (extension). The project's mail, chat, calendar and ticket archives the bot pulls, scrubs and
  lets the agent search. A readout is a precomputed answer over them.
- **Scrubbing.** Replacing secret-shaped strings with a `[REDACTED:…]` marker before what people type, and what sources
  ingest, reaches the model.
- **Model credit.** What pays for the sandboxes' Claude Code: a subscription token (`CLAUDE_CODE_OAUTH_TOKEN`) or an
  Anthropic API key (`ANTHROPIC_API_KEY`), exactly one per installation.
- **Ops repository (overlay).** A private repository at `infra/<slug>/` holding one installation's hosts, secrets, prompts
  and project registry. This repository holds only mechanisms.
- **Canary, tag, flag.** A canary is one of the maintainer's own installations, where a change arrives first. A `vX.Y.Z`
  tag is what production runs. A flag keeps a change off where it could get in people's way; [`rollout.md`](rollout.md)
  lists every one that is not on everywhere.
- **Socket Mode.** The Slack connection the bot dials out on, so no public URL is needed. Teams dials in, so it needs one.
- **DinD and Sail.** Docker inside the sandbox, so that a Laravel Sail stack can run there. The plain sandbox image has none.
- **Quickstart.** The trial installation in `quickstart/`: the web chat and unprivileged local sandboxes, driven by
  one command, `quickstart/coach-aven up` ([`quickstart.md`](quickstart.md)).
- **Who, what, rule, ask** (the target, [`architecture.md`](architecture.md); not built). The four words the target is said
  with. *Who*: a person, as the node knows them or as their organisation's sign-in confirms them; or sessions, named by where
  they run. *What*: a thing on a node: a tool, a session, a project, an organisation's context, the node. *Rule*: who may do
  what to a thing, until when, kept by the node that has the thing. *Ask*: every action is an ask to that node, which checks
  its rules and answers.
- **Organisation, node, context** (the target; being built). An organisation is a key: the machines that key admitted
  and, where the organisation names an identity provider, the people that provider confirms. A node is one such
  machine: an installation. It may hold several
  organisations side by side, each as a *context*: that organisation's part of the node, with the projects that name
  it.
- **Owner, speaker, operators, maintainer** (the target; not built). A session's *owner* is the person who opened it;
  the session acts as its owner, whoever speaks in it. A session no person opened, a routine's, has no owner and acts
  for nobody. The *speaker* is whoever wrote the turn at hand. A *node's operators* run that machine and own
  everything on it that is not somebody's session. An *organisation's operators* are a group at its provider: on a
  node they may do what its rules give that group, and nothing more. The *maintainer* decides what CoachAven builds,
  and is nobody on a node.
- **Derived and written rules, a grant** (the target; not built). A *derived* rule is read from what the installation
  already has: its configuration, and the organisations it holds. A *written* rule was written with `allow` and is kept
  in the node's journal. A *grant* is a rule with an end.
- **Plugged, allowed, risky** (the target; not built). A tool is *plugged* into a project when the project's
  definition names it, and *allowed* when a rule covers whoever asks. Its *holder* is the node that has its definition,
  its credential and the rules on it. A *risky* tool waits, at each call, for a person who may approve for the
  session. A *secret* is a credential's value, kept for one tool on its holder and put there by a person.
- **Words the target keeps apart** (the target; being built). An organisation's *entry* is what it says about itself,
  signed with its key and numbered: its name, its provider where it has one, the nodes it *removed*. A node's *code* is its
  name and public key; its *admission* is the organisation's signature over the two. The hub's *list* holds the
  *listings* by which the nodes of one organisation find each other. A node *joins* and is *admitted*; a person *signs
  in*. A *sign-in* stays on its node; what travels with an ask is its *proof*. A person is a *member*, a machine a
  *member node*. The *link* is the sealed connection between two nodes, through
  the hub, and nothing else. Before it asks, a node may put one *question* to a member node: what do you open to me; what it
  keeps of the answers is its *catalogue*. A node's *journal* holds the rules people wrote, its *record* every ask and its
  answer, and its configuration's *history* the changes the bot made to it. A change asked in the chat by somebody who may
  not make it waits as a *proposal*, which is *applied*; only a risky call is *approved*.
- **CoachAven and `aven`.** The product is CoachAven everywhere people read it, the agent's own voice included. Two
  names keep the short form on purpose, because renaming them would break what installations already have: the
  `/aven` command (an installed Slack slash command) and the `aven-` channel prefix (`SLACK_CHANNEL_PREFIX`). The
  target adds a third: `aven`, the command line that is `orch` today, so that a person types `aven org join` and
  `aven start`.
