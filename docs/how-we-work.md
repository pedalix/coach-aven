# How CoachAven is built and run

The working rules of this project in one place. Most are enforced by a test, a script, a CI job
or a file you can open, and the page that holds the mechanism is linked; the rest are decisions
you can read in `openspec/`. [`why.md`](why.md) is the story of what runs,
[`vision.md`](vision.md) is where it is going, [`architecture.md`](architecture.md) is the target
on one page; this is the method.

## Invariants

Decided once and not renegotiated per feature. They hold today and they hold in the target.

- **The unit is the project.** Data, tools, prompts, memory, usage and billing are per project.
  People belong to many projects; who may drive is decided per workspace, and a workspace sees
  the projects its `workspaces` entry lists.
- **Control, not thinking: no model in the control plane.** The orchestrator and the sources
  daemon run deterministic code. Thinking happens in sandboxes, on the installation's own model
  credit. The bench (`src/lab/`) and the CLI probe may call a model on the operator's machine;
  production never does.
- **A credential stays where it is used.** The orchestrator's own credentials never enter a
  sandbox: tokens are minted on the host per project, before every turn for GitHub (an hour) and
  at most daily for the gateway (a day); only the token enters a sandbox, never the App key or the
  client secret. The Claude credential and the MCP credentials a project declares are files inside
  its sandbox, so treat them as readable by the model. Every turn and every ingested message,
  ticket, transcript and activity record is scrubbed of secret-shaped strings first
  (`src/scrub.ts`).
- **The reach is the guard, and the owner of a resource sets it.** What an agent may reach is
  decided outside its sandbox: by the installation, its tokens, its gates and its gateway policy.
  What it does inside that reach is instruction (the git flow, the read-only review): Claude Code
  runs in the sandbox with its permission prompts off.
- **No closed cloud.** You run it. Between installations there is only a relay that cannot read
  what it carries and vouches for nobody ([`hub.md`](hub.md)); anyone can run their own.
- **Public mechanism, private specifics.** This repository documents and tests mechanisms under
  fictional names. Anything that names a host, a tenant, a customer or a person lives in an
  installation's private ops repo. CI enforces it (`scripts/public-guard.sh`, gitleaks).
- **A change is done when every installation runs it.** One go covers the merge and every deploy,
  the operator's own installations first; access, deleted data and a change with no simple way back
  are asked for on their own ([`rollout.md`](rollout.md)).
- **Learn in shadow before deciding live.** A feature that learns from people derives and shows
  first. It earns the right to hold a decision before it earns the right to make one, and it audits
  its own confident calls ([`attribution.md`](attribution.md)).

### Rules of today that the target replaces

These are how the code works now. Each stands until the block of
[`architecture.md`](architecture.md#blocks) that replaces it is built and shipped; none is
worked around in the meantime.

- **The bot is a service identity.** The person asking is never the caller: the bot's tools see
  the project and the conversation, the person is recorded where they act (a rating, a Send, the
  envelope journal when it is on), and a turn's cost and the gateway's audit line join on the
  conversation. *Replaced by the rules (block 3):* a session has an owner and acts as its owner,
  among the tools plugged into its project; more only by a rule for that session, with an end.
  The places that decide "who may" today (the operator list, who may drive, which agents may ask,
  the grants) become one table of rules and one check.
- **Project definitions are files, not clicks.** What describes a project, its repositories,
  prompt, tools and sources, is a file in a repository, and what can be derived is rendered: the
  system prompt from three layers, project facts from scanners. What people flip at runtime, an
  auto-review, a watched pull request, a routine, who may drive, lives in `state.json`, which the
  bot owns. *Replaced by changes from the chat (block 6):* a definition is changed by an ask
  that somebody entitled to make the change made or applied, and lives in the node's own store,
  with the history and the backup a repository gives today.
- **Installations trust each other pair by pair.** Each pins the other's keys by hand
  ([`hub.md`](hub.md#joining-a-hub)). *Replaced by the organisation (blocks 2 and 4):* the
  organisation's key admits a machine once, and every node of the organisation knows it from then
  on. A person's sign-in at the organisation's identity provider is a separate thing.

## Specs first

Shared-code work larger than a fix starts with the idea in a few lines and the maintainer's OK. It is
then written as an OpenSpec change in `openspec/changes/<name>/`: a proposal with a *Why*, a spec
delta with requirements and scenarios, a design, and tasks. The same pull request carries the code and
archives the change (`openspec/changes/archive/`), which merges its spec deltas into
`openspec/specs/`, the behaviour of record. `openspec list` shows what is in flight. The *Why* sections are the project's decision history; [`why.md`](why.md) and this page
are distilled from them.

Two rules keep the backlog honest.

- **A proposal names its consumer** (proposed with this page, 2026-10-17; it becomes a rule in
  `openspec/config.yaml` once adopted). Which installation runs it first, and who asked. A change
  without a consumer is a note on a direction, not a change. Implementation is cheap here;
  validated demand is not (see *Roadmap*).
- **An installation's plan records its decisions; this repository records behaviour.** An
  operator's or a client's plan lives in their ops repo; the public repo keeps the mechanism and
  its tests.

## Shipping

- **One go, every installation.** After the maintainer's go the change is merged and deployed with one
  command, the operator's own installations first and production last, and the command stops at the
  first one that does not come up. Production runs a tag, cut on the way, of the very image the others
  already started ([`rollout.md`](rollout.md)).
- **A flag is the exception.** A new thing is on when it ships. Only what could get in the way of a
  client's people while they work gets a flag, off by default, listed until it is on everywhere.
  Until v0.65.0 every change named a rollout bucket and had a row in a ledger; waiting and paperwork
  took hours where the deploy takes minutes.
- **Release notes are pull request titles.** Label `feature`, `fix`, `ci` or `docs`; the tag
  triggers CI (typecheck, tests, the public guard, gitleaks) and the GitHub Release. No changelog
  edits, no version bumps.
- **Installations deploy themselves.** The product repository publishes a release; an
  installation's ops repo deploys it (`npm run ops -- <slug> deploy`, or its own GitHub Action).
  The product repository holds no deploy secret for anyone.

## Tests as contracts

- **Pure logic in its own module with a test beside it.** Parsing, matching, scheduling and
  rendering never live inside a chat handler, and an import test keeps platform SDKs out of the
  core.
- **Golden fixtures for what reaches people.** The base system prompt is pinned byte-exact; Slack
  output is pinned by recorded call snapshots and Teams cards by goldens. A change to any of them is
  made on purpose and re-snapshotted ([`fixtures.md`](fixtures.md)).
- **The protocol we depend on is probed, not assumed.** The headless Claude Code stream-json
  protocol has no published schema, so every fact the bot relies on is a scenario with a verdict
  per CLI version, replayed in the test suite where a recording exists. A version bump starts
  with a probe
  ([`cli-probe.md`](cli-probe.md)).
- **Data decisions are measured.** The lab scores every variant of the ingest pipeline on the same
  units and the same gold, including a synthetic agency with exact truth; a variant reaches
  production by being ported into the deterministic layer behind an opt-in ([`lab.md`](lab.md)).
- **A twin, not a mock.** The Slack driver is exercised through a twin, the real Bolt app and
  handlers fed recorded envelopes with every Web API call recorded, and the turn path runs the
  real engine over a scripted session in place of the sandbox, so the chat side is tested end to
  end without a workspace.

## Installations

One installation is one bot process with a default chat driver, optional additional
[chat surfaces](runtime-config.md#chat-surfaces-chat_surfaces), and one private **ops repo**, checked out at
`infra/<slug>/` of a product checkout and addressed by its slug in every command. The ops repo
holds the project registry, the prompts, the deploy target, the secrets, a Terraform root for the
Teams identity, the operator's notes, and, if the operator keeps them in Terraform, the hosts and
the gateway, there or in an infrastructure repository of their own. The
product repository holds the mechanisms those roots call (`infra/deploy/`, `infra/teams/`), a
gateway to copy and adapt (`infra/gateway/`) and a template for a new ops repo
(`infra/deploy/ops.example/`). See [`infra/README.md`](../infra/README.md).

| In the product repository | In an ops repo |
|---|---|
| mechanisms, modules, templates, tests, docs under fictional names | hosts, tenants, ids, people, credentials, prompts with real context |
| the flags that are not on everywhere yet | the plan: what this installation decided, and when |
| runbooks for operations every installation has | notes on this installation's quirks |

This is how an installation is defined today. The target — sign in, start, and change everything
else from the chat — is in [`vision.md`](vision.md).

## Who does what

| Role | Responsible for |
|---|---|
| **The product** (this repository) | the orchestrator, the chat drivers, the sandbox images, the sources store and the attribution layer, the modules and templates, the tests, the release |
| **The operator** (runs an installation) | the bot host and its service, the ops repo, secrets and their rotation, deploys and rollbacks, the sources daemon where the data lives, the MCP gateway if the installation has one, the canary before a tag |
| **The team or client** | the chat workspace and its one-time admin steps, the repositories and the GitHub App, the identities of its people, the credentials of its own systems, answers to the questions the agent asks |
| **The agent vendor** | Claude Code and the credit it runs on (a subscription token or an API key) |

The one-time admin steps, honestly:

- **Slack.** Create the app from `slack-app-manifest.json` and note two tokens. Minutes. Slack
  dials out, so the bot host needs no public endpoint for the chat. Only hooks, another system starting a run with a
  signed request, need one: a tunnel to a loopback port that carries `/hooks/` alone
  ([`runtime-config.md`](runtime-config.md#hooks-hooks_listen-hook_slug_name_secret)).
- **Microsoft Teams.** One Entra tenant per installation; people from other organisations join it
  as guests. An Entra app registration, an Azure Bot and a Teams app package, created by the
  `infra/teams/` Terraform module under an `az login` that may create app registrations.
  Uploading the package to the organisation's catalog needs custom app upload allowed and an
  administrator with a Teams licence; the team owner consents to the app's resource-specific
  permissions when adding it; the Graph permission for channel documents (`supports_files`) needs
  one admin consent. Teams dials in, so the bot host needs a public HTTPS endpoint behind a
  reverse proxy, which Slack never needed. Hours, and a calendar slot ([`teams.md`](teams.md)).
- **GitHub.** A GitHub App with *Contents* and *Pull requests* read and write, *Checks* read and
  *Metadata* read (the full set the agent can use, with the grants' *Actions* / *Workflows* write: [`security.md`](security.md)), installed on the organisation or on the project's repositories and on the
  repositories its private packages come from, with its private key on the bot host. It is created by hand in GitHub's settings (there is no manifest for it), and
  installing it on a client's organisation needs an owner of that organisation, so for a client
  project this is the client's step. Grant less and that capability degrades with a warning in
  the log (without *Checks*, autofix cannot see CI), never a failed token. A personal token works
  for a trial.
- **Claude Code.** Exactly one credit per installation. To try it, `claude setup-token` on a Claude
  subscription: one command, and every project of the installation shares that subscription's
  limits. For a team or clients, an Anthropic API key: a console account, billing and a workspace;
  the key is billed and limited on its own, and `/aven usage` shows what it was billed at list
  prices. The sandbox can read either, so a key belongs in its own workspace with a spend limit.
- **Sandboxes.** A Docker host you own, which can be the bot host to start
  ([`sandbox-drivers.md`](sandbox-drivers.md)).

## Roadmap: a vector, not a queue

Implementation is not the constraint in this project; knowing what is worth building is. So the
roadmap sets directions, each with a "done when", and the "now" column holds only work with a
named consumer. Everything else waits for someone to ask, on purpose.

One rule sits above every direction: **authority is earned, not switched on.** The project does not
count output — pull requests, tasks per person; the measure is the cost of a result someone
trusted. An automatic operation (a review, a fix, one day a merge) starts in shadow and decides
live once its precision has been measured on that installation, and whatever runs in the
background leaves a receipt: what it checked, what it changed, how to undo it.

The directions say why. What is built for them next — seven blocks and the decisions taken so far
— is in [`architecture.md`](architecture.md#blocks); the order of the build, six scenarios, is in
[`vision.md`](vision.md#how-we-get-there).

- **Reach.** An organisation's agents, reachable from where its people already work and from any
  machine that joined it. Our own surfaces are Slack and the web chat (Teams where a
  tenant lives there); another one only when a consumer cannot be served otherwise. MCP and A2A
  make the same operations answer from Claude, another MCP client or another installation's
  agent. A machine becomes a node by an admission and a start, and its agents use the tools the
  organisation's other nodes open to them. Done when a client installation is stood up without anyone
  having to rediscover a step, a second machine joins an organisation with an admission, and one of
  its agents answers a question asked from a client this project did not build.
- **Context.** The agent reads what the team reads, with exact readouts instead of guesses,
  wherever the data is allowed to live. Done when a tenant's store runs on the tenant's own
  infrastructure with the bot only forwarding calls.
- **Understanding.** The team still knows what its system does while it changes faster than
  anyone reads. Every change leaves a plain-language record of what is different for the people
  who use and support the product, and why; the agent answers from it. A record to ask, not a
  digest to read. Done when someone in support answers "what changed last month, and why"
  without asking a developer.
- **Judgement.** Decisions with receipts. A figure comes with its source, period and definition,
  and an estimate says so in its first line. A change is approved as an intent — a short spec a
  person reads — before it is a diff. Attribution learns from people, audits itself and stays in
  shadow until it has earned a decision. Done when the loop decides live for one tenant with
  measured precision, and one project's changes are approved as specs.
- **Trust.** Keys, data and decisions where a client's security reviewer expects them: the
  organisation's own identity provider says who is who, a credential stays on the machine that
  uses it, a session acts with its owner's rights and gets more only by a named grant for a time,
  the owner of a resource checks every call, and nothing is in the sandbox that should not be
  there (not true yet: [`security.md`](security.md#accepted-risks)). Its visible half is the
  operator's: what each agent can reach is seen in one picture and changed from the chat, not in
  a repository. Done when the gateway kit is public and canaried on a client-shaped installation,
  and a risky action is a named call a person approved.

Proactive work is the work that lowers the cost of the first consumer: the install path, the
documentation, a demo, the probe of a new CLI version. It never presumes which feature that
consumer will need.
