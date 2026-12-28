# Security: what goes where

What an installation sends to whom, what the sandbox can reach, how long things are kept, and the risks the design
accepts. To report a vulnerability, see [`SECURITY.md`](../SECURITY.md); the invariants behind this page are in
[`how-we-work.md`](how-we-work.md#invariants).

## The boundary

The **sandbox is the untrusted side**. Claude Code runs there as root with its permission prompts off, next to
whatever the project's repositories, dependencies and tools bring, and it reads text from people and documents. So
everything that enters a sandbox is treated as readable by the model and by any code that runs there.

The **orchestrator** (the bot) keeps its own long-lived credentials out of every sandbox: the GitHub App private key,
the chat platform's tokens, the gateway client secret, the sources' refresh tokens, the hub keys. It mints short-lived
tokens on the host and hands only those to a sandbox.

## Data flow

| From → to | What crosses | Enforced by |
|---|---|---|
| Chat → bot | mentions, direct messages, replies in threads the bot is in, commands, buttons, attachments. The chat driver never reads a channel's history (the sources extension does, for the channels you list) | Slack Socket Mode / Teams Bot Framework / the web chat's own login; a Slack mention written by a bot or an incoming webhook starts no turn and gets no reply; the core's gates decide who may drive |
| Bot → sandbox, per turn | the model credit (`/root/.cc-token`), a GitHub token for the project's repositories and the same-organization dependency repositories its manifests name (`/root/.gh-token`: an App installation token, about an hour; or your `GITHUB_TOKEN` as is, with whatever scopes it has — per project, the one its `githubAuth` names, else the token when set), for a project with `githubReadOrg` a second App token, read-only, for every repository of that organisation (`/root/.gh-read-token`), for a project with Bitbucket Cloud repos the installation's `BITBUCKET_TOKEN` (`/root/.bb-token`, read-only by its own scope, behind a credential helper scoped to `bitbucket.org`), the MCP configuration with the credentials the project declares and a gateway token with the lifetime its OAuth server issues, composer `auth.json` for private packages (with the Bitbucket token and the project's `composerAuth` registries when it has them), attachments under `/root/inbox/`, the scrubbed message, the system prompt, the project's memory files | files written through the driver, owner-only; the scrubber (`src/scrub.ts`) on what people type, unless the project sets `scrubSecrets: false` |
| Sandbox → Anthropic | the whole Claude Code session: the system prompt and the repository's `CLAUDE.md`, the code it reads, build and test output, MCP results, attachments | your model credit and Anthropic's terms for it |
| Sandbox → GitHub | clone, fetch, push, pull requests — with an App token: `contents: write`, `pull_requests: write`, `checks: read`, `actions: read` (workflow runs and their logs), `metadata: read`, and read-only `deployments`, `environments`, `administration` (settings and branch protection), `vulnerability_alerts` (Dependabot), `security_events` (code scanning), `packages` and `actions_variables` (CI variables, not secrets) on those repositories — never secret scanning alerts (they carry the secret) or webhooks (their URLs can embed tokens); `workflows: write` or `actions: write` only while an operator's `/aven grant` is active | the token's scope (the App mint intersects with what the installation granted; a `GITHUB_TOKEN` is used as is); **branch protection** on your side |
| Sandbox → the internet | unrestricted egress, with the MCP credentials and the gateway token it holds | nothing in CoachAven — see *Accepted risks* |
| Bot → GitHub API | the App's JWT, installation tokens per turn and per poll, pull request and CI reads | the App's permissions |
| Bot → Docker host | container lifecycle, exec, file uploads — over SSH, or the local socket | the SSH key or the socket's group |
| Bot → error tracker (only with a DSN) | errors and traces (sampled at 1.0 by default); logs only with `SENTRY_LOGS` | the event message, exception text and log lines are scrubbed of token-shaped strings; breadcrumbs, contexts and traces are not |
| Bot → relay hub (only with `HUB_URL`) | sealed envelopes between installations; the hub sees installation names, sizes, times and allow-lists, and keeps an undelivered envelope 7 days | end-to-end sealing (`src/messaging/seal.ts`) |
| Sources (extension, only when configured) | mail, chat, calendars, trackers pulled with refresh tokens under `~/.config/coach-aven/sources/<slug>/`; raw and indexed data under `data/<slug>/`; the agent reaches it only through the bot's host tools | scrubbed at ingest; read-only tools |
| Teams (only on a Teams installation) | an inbound HTTPS endpoint behind your proxy; tenant-wide consent for the files people share | Microsoft's bot authentication |
| Another system → bot (only with `HOOKS_LISTEN` and a hook's secret) | a signed request through your tunnel or proxy to a listener on loopback; its body becomes part of one run's prompt, quoted as data, and the run's answer is posted in the project's channel | HMAC-SHA256 under the hook's own secret over the timestamp, the delivery id and the body; a five-minute window; a day of delivery ids; a 64 KiB body, 30 an hour and 20 waiting per hook ([Hooks](runtime-config.md#hooks-hooks_listen-hook_slug_name_secret)) |

Nothing goes to this project: an installation has **no telemetry**.

## Calls checked per session (`RULES=1`)

With `RULES=1` ([`rules.md`](rules.md)) the bot checks each call a session makes of a tool it serves the session:
`host`, `sources`, and each tool the project plugs in, a project's memory included. The call is asked in the session
owner's name: whoever spoke the turn may write into the session, the tool is plugged into the project, a risky call
was approved, and the owner owns the tool or a rule covers the session. Each call leaves one line in the record.

What a sandbox uses directly stays with the whole project, whoever's session it is: the project's `mcp` entries and
their credentials or gateway token, the GitHub token and its grants, the model credit, the network. A rule cannot
narrow those; taking an entry out of the project does.

## Tools of the node

A tool of the node (the registry's `tools` list, [`runtime-config.md`](runtime-config.md#node-tools-tools)) is an MCP server
the bot calls itself, from its own host. **Its credential stays with the bot, never in a sandbox**, in one of three
places:

- the bot's environment, named `${NAME}` in a header: `.env`, which `deploy.sh` also keeps in the ops checkout, out of
  git;
- `secrets/<tool>/<NAME>` in the installation directory, named `${secret:NAME}`, put there with `aven secret set`
  (directories 0700, the file 0600);
- for a gateway route (`oauth`), a token the bot mints with the installation's client pair and keeps in memory.

The loader also takes a value written literally in `headers`; that value is then in `projects.config.json`, and so in
the ops repository: name it instead.

The credential never reaches a sandbox, a chat or another node, and no log, record line or history line holds it: a
session, a chat and another node see the function's name, its arguments and its result. A result in which the
server repeats a credential carries `[redacted]` in its place. A tool whose `oauth` request is the one a project's
gateway entry makes fails the load, because that token is in the project's sandbox every turn. `secrets/` is not in
the ops repository, and `deploy.sh` `export` and `import` never carry it.

**The fleet's tools.** `npm run fleet`
([`infra/deploy/README.md`](../infra/deploy/README.md#the-same-commands-as-tools-npm-run-fleet)) makes an operator's
checkout such a tool: its functions run `ship`, `where` and `deploy.sh` with the operator's own access to every
installation of that checkout, and the sandbox that asks holds none of it. The server checks its bearer and nothing
else, so it listens on loopback and does not start without one; which project may call it is the node's rules, and a
ship to a release stage is a second tool, to be marked `risky`. Its answers name the operator's installations and
carry their bots' log lines with token-shaped strings taken out: a line can still hold what a bot logged about its
people, so the tools belong in a project whose people may read that.

**An exposed value.** A credential that was typed into a chat, a proposal, a sandbox or a log is exposed: revoke or
rotate it at its issuer, then put the new value on the machine with `aven secret set <tool> <NAME>`. A definition the
bot is asked to write (with `CONFIG_WRITES=1`) that carries a value instead of a `${secret:NAME}` name is refused, and
the answer says to treat the value as exposed. The web chat keeps such a typed line in its history without the
definition's JSON; Slack keeps no slash command, unless `AVEN_EVENT_LOG=full` is set: then the raw envelope of the
command is in `events/`, with whatever was pasted into it.

**Who may add a project.** A rule that lets somebody `change node` lets them add a project, and so choose which
repositories the node clones with its own GitHub access and which of the node's tools the project plugs in. Give it
as you would give the files themselves.

**Who may call it.** Plugging a tool into a project lets nobody call it: the node's operators may, and anyone else
needs a `call` rule. From another node the holder decides every call, and the rule's who says how much it trusts:

| Who | What the holder relies on |
| --- | --- |
| `<org>:group:<g>`, `<org>:<e-mail>` | the owner's own sign-in on the calling node, proved in the ask. A session whose owner has no sign-in there is not covered |
| `nodes:<org>` | the calling node's word about who asks and what was approved. For reading |
| `project:<node>/<slug>` | the calling node's word that the session is in that project. Covers its routines |
| `session:<node>/<id>` | one session, a grant, at most four hours |

A careful holder opens a risky tool to a group, or to one session by a grant, never to `nodes:`. A rule on an
organisation's context (`context:`) covers no tool: a tool belongs to its node.

**What a refused call reads.** A call that brings no result is a tool error with one of these reasons:

| Where it stops | The agent reads |
| --- | --- |
| the tool is not plugged into the project (a reload took it out) | `not plugged in` |
| the approval was refused or timed out, or the bot restarted before it; the holder holds the tool risky and the ask named no approver | `not approved` |
| the holder's check, or a tool the holder no longer has | `not allowed` |
| the same, and the session's owner has no sign-in in the organisation on this node | `not allowed; <owner> is not signed in to <org> on this node`, with how to sign in |
| the holder is no member node, or does not count the sender as one | `not a member` |
| no answer by the deadline (two minutes) | `no answer` |
| input or result over 256 KiB | `too large` |
| the bot restarted after the call was sent | `outcome unknown; not sent again` |

**A project's memory** is one tool of its node, `memory-<slug>` ([`memory.md`](memory.md#reading-another-projects-memory)).
Its node's operators open it, by a `call` rule; whoever the rule covers reads it record by record, from the host's
copy. A memory of an organisation's project is never opened in another organisation's name.

## Conversations between nodes

A rule `nodes:bluefin open …` lets people of Bluefin's other nodes talk to this node's agents from their own web chat
([`web.md`](web.md#projects-of-other-nodes)).

- **Personal devices.** In an organisation without a provider, the keeper can sign an assignment of a device key
  to a person for [web chat](web.md#personal-nodes). Members can see that name. A compromised device can act as
  that person within the grants the holder accepts. Keep shared servers unassigned. Direct access binds both
  device keys, the organisation and both assignment generations to a project and expiry. A host grant allows
  commands as the holder's machine user. It covers the project's room and that account's private conversation.
  To contain a lost device, block its key locally on the holder and remove the grant. Clear the assignment or
  remove the device at the keeper. Verify every holder has received the new entry before downgrading any of them.
  A running command can finish and downloaded files remain with the recipient.
- **Whom the rule trusts.** The asking node's word for who is asking, and so everybody its operator lets into its
  chat. Such a person gets what the project's agent can do with the project's credentials, as a person in this node's
  own chat does, less approvals and changes of the configuration. Name a project instead of the whole organisation to
  open less; with an identity provider, name people.
- **Changes of the configuration need a rule of their own.** `nodes:bluefin change node` (or `change project:<slug>`)
  lets every node of Bluefin add projects here and change their tools, from its chat or by Apply on a proposal in
  such a conversation. Where the organisation names no identity provider that is the only way from afar, and it
  trusts the same as above: every admitted node, and whoever it lets in. The record names the node and whom it says
  asked. A name another node gives is never one of this node's people: its operators and its own rules for people
  do not count. With a provider, a change from afar is a signed-in person's, never a node's word.
- **Checked at every step.** Each message, button and read is an ask of its own, decided here by the rules of that
  moment and left in the record with the node and the person, never with the text.
- **Limits.** A node sends at most 60 messages and clicks a minute, all its people together, and one read waits per
  conversation. The asking node keeps at most 50 million characters of one conversation, then reads no more of it.
- **The copy stays.** The asking node keeps what it has read. Taking the rule back stops what comes next.
- **What the hub sees.** Two names, sizes and times; the contents are sealed end to end.

## Retention

| What | Where | Kept |
|---|---|---|
| Thread → session bindings, each with its owner (who opened the conversation, as `<surface>:<user id>`; none for a routine's, a poller's or another agent's) and, while a turn runs, its speaker's user id | `state.json` | 45 days after a thread's last activity; the speaker until the turn settles |
| Reviewed pull requests | `state.json` | 90 days |
| Agent-messaging tasks and held messages | `state.json` | 30 days after a task ends or a message was held |
| Usage and answer ratings | `usage/<month>.jsonl`, `feedback/<month>.jsonl` | until you delete them |
| Web chat history and uploads | `<data dir>/web/<slug>/` (`AVEN_DATA_DIR`, default `data/`) | until you delete them (no policy yet) |
| Conversations that people of other nodes hold with this node's agents, one folder per asking node (its name and key) and project | `<data dir>/node-chat/served/` | until you delete them (no policy yet) |
| This node's copies of its people's conversations in other nodes' projects | `<data dir>/node-chat/copies/` | until you delete them; read again from the other node, while it still opens the project |
| Chat event metadata | `events/` | only with `AVEN_EVENT_LOG=1` (raw bodies only with `=full`); until you delete them |
| Queued turns (each with its speaker's user id), agent-messaging journals | `queue.jsonl`, `shadow/` | until the turn runs / you delete them |
| Hook deliveries: project, hook, the sender's delivery id, when, and the body as sent (file 0600) | `hooks.jsonl` | the body until the delivery's run ends; then its id and time for a day (the dedupe and the hourly cap), then nothing. Rewritten at start and every hundred lines |
| Session transcripts | inside the sandbox (`/root/.claude/projects/`), and a copy of each Claude conversation's on the bot's host: `sessions/<slug>/<session id>.jsonl` (directory 0700, file 0600; the whole conversation as the CLI wrote it, tool results included) | in the sandbox until the container is recreated; the host's copy until 90 days after the conversation's last turn |
| Project memory | `memory/<slug>/` (a git repository) | until you delete it |
| Company brain | `brain/<slug>/` — an index and a lint report derived from project memory (no record text), the nightly tidy's counts, a use log (record names per turn, no text) and an answer log: for turns about an investigation, the question as the sandbox received it and the answer as posted, with the asker's user id (never for a direct message). Answers are not scrubbed, so the log can hold what an answer held | until you delete it; the index and lint are rebuilt at the next turn, the logs are not |
| Sources | `<data dir>/<slug>/` | until you delete them |
| Written rules and revokes, each with who wrote it and when (`RULES=1`) | `rules.jsonl` | until you delete it; appended, never rewritten |
| The record: one line per ask the node decided — when, the way it came, the node, the person, session, speaker and approver, the verb, the thing, the answer and the rule that allowed it; never a message's text, a tool's input or its result (`RULES=1`) | `record/<YYYY-MM>.jsonl` | until you delete a month's file |
| Requests from the command line to the running bot, and its answers | `control/` | a request until the bot takes it (five seconds); an answer until it is read or its deadline passes |
| The organisations the node is in: each one's key, its newest entry and this node's admission | `orgs.json` | until `aven org leave <organisation>` |
| An organisation's private key and the admissions made with it, on the one node that created it (directory 0700, file 0600) | `org-keys/<organisation>.json` | until that node, the last one in it, leaves |
| Sign-ins: whose it is, the provider's ID tokens, the refresh token and the end, one file each (directory 0700, file 0600) | `signins/<org>/` | until `/aven logout` or `aven logout <organisation>` where it was made, `aven org leave`, or an entry that names another provider |
| The node's key pair, which its admissions and sign-ins are bound to; `aven org` writes it on a machine without one (file 0600) | `hub-key.json`, or the file `HUB_KEY_PATH` names | until you delete it; without it the node is admitted and signs in again |
| What other nodes open to this one, with their tools' functions (`RULES=1`, and a project that plugs in another node's tool) | `catalogue.json` | until you delete it; a cache, asked again at start and at `/aven reload` |
| Calls of another node's tool still waiting for their answer: a key each (the call's request id or a digest), never the call's content | `calls.json` | until the answer comes, or the session stops waiting for it |
| Tools' credentials (directories 0700, files 0600) | `secrets/<tool>/` | until `aven secret unset <tool> <NAME>` |
| Changes the bot made to its configuration: a project's tools, a tool's definition or an added project, before and after (`CONFIG_WRITES=1`) | `projects.history.jsonl`, beside `projects.config.json` | until you delete it |

Back up `state.json` and the directories above together; delete a project's directories to forget it. `orgs.json`,
`org-keys/`, `signins/`, the key file and `secrets/` are not in the ops repository and `deploy.sh` does not carry them: a
node rebuilt from its ops repository has a new key, is admitted to its organisations again (`aven org join`) and gets its
tools' values again (`aven secret set`). **`org-keys/` is the one of them nothing else can make again: back it up, with `orgs.json`** ([how to restore](runtime-config.md#organisations-orgsjson-signins)).

## Accepted risks

- **The agent can read every credential in its sandbox**, the model credit included, and so can any code it runs
  (package scripts, a client repository's tooling). Mitigation: per-project, short-lived GitHub tokens; on an API key, a
  dedicated key in its own Anthropic workspace with a monthly spend limit; MCP credentials behind the gateway, which
  hands the sandbox a token instead of the upstream secret.
- **A project with `githubReadOrg` can read a whole organisation's code**, and with the two risks around this one (an
  agent can be talked into things, and egress is open) so could whoever reaches its agent through a message or a ticket.
  The token cannot write and ends within the hour. Give it to one project with a small channel, never to one that
  outsiders write to.
- **A project on `GITHUB_TOKEN` hands its sandbox every repository the token reaches**, and its commits carry the
  token owner's address. On an installation that holds both credentials, give `"githubAuth": "app"` to every project
  the App is installed for: its sandbox then holds a token for its own repositories only, for about an hour, and its
  commits are the App's bot's. Keep the token for the projects that need it. Moving a project between credentials
  leaves nothing behind: every turn's seeding first removes every account `gh` holds in the sandbox and the
  organisation read token, then writes the current ones (gh keeps several accounts, and its `logout` removes none of
  them when it holds two).
- **No egress filtering.** A sandbox can reach any host, and a prompt-injected agent could send what it can read
  anywhere. CoachAven does not filter outbound traffic and has no plan to yet. Why it is not a quick add: GitHub,
  Anthropic and the registries sit behind rotating CDN addresses, so an IP allow-list (`DOCKER-USER` rules) does not
  hold; DNS stays open and IPv6 needs its own rules; Docker Desktop has neither. A proxy allow-list holds only with
  `HTTPS_PROXY` set inside the sandbox and direct egress dropped.
- **The `pr` git flow is an instruction, not a permission.** The token can push to any branch it is scoped to; require
  reviews on the default branch so that GitHub, not the prompt, enforces "people merge".
- **A host project is a shell on its node's machine** (`"driver": "host"`, [sandbox-drivers.md](sandbox-drivers.md#host-the-nodes-own-machine)):
  its agent runs as the machine's user, with every file and credential that user has, and a secret it reads can reach
  the chat (the scrub catches known formats only). Only the node's named operators drive one, from the home workspace;
  a project with an `organisation`, accepting other agents or tickets, cannot be one; no chat edit makes one. The prompt
  asks the agent to confirm what is hard to undo, and nothing enforces that. Add one only on a machine whose user you
  would hand the chat's operators anyway.
- **Privileged docker-in-docker** is what a project gets with `"sandbox": { "dind": true }`, and only then: a
  project without it runs as a plain, unprivileged container. Such a container is root-equivalent on its Docker host.
  Prefer sysbox (`SANDBOX_DIND_RUNTIME=sysbox-runc`) and keep the sandbox host separate from the bot's in production. On the bot's
  own machine a privileged project needs `SANDBOX_LOCAL_PRIVILEGED=1`, or the boot says why it should not run there.
- **Local sandboxes share the bot's machine.** With `SANDBOX_HOST=local` the bot holds the Docker socket
  (root-equivalent) and the sandboxes are its siblings. The quickstart runs them unprivileged; keep this mode for trials
  and single-operator installations.
- **Only what people type is scrubbed** (and sources at ingest), unless a project sets `scrubSecrets: false`. Attachments,
  MCP results, files the agent reads, build output and the agent's answers are not.
- **The agents' MCP endpoint trusts its gateway for identity** (`AGENT_MCP_LISTEN`, off by default). Whoever can
  reach that port with the bearer can name any person; the listener binds loopback unless told otherwise, and the
  gateway must overwrite the identity headers. A person a project lists in `messaging.accept` gets what its agent
  answers, in a client outside the installation, and their address is written to `state.json`, the event log and
  the usage records.
  With `RULES=1` the bearer also reaches a project's path, `/mcp/<slug>`: whoever holds it can call, in any accepted
  person's name, the tools that person's session may call. So the gateway stays the bearer's only holder. The one
  exception is a person's own machine, with the listener on loopback: there the bearer is that person's, and only
  there does a call of another node's tool carry the proof of their sign-in at the machine's command line. A client
  that connects a project's path takes what its tools answer into its context: connect a project whose tools'
  holders you trust as you trust a local MCP server
  ([`agent-messaging.md`](agent-messaging.md#a-persons-own-client-at-a-projects-path)).
- **A hook lets another system start the agent** (`HOOKS_LISTEN`, off by default). Whoever holds a hook's secret
  starts a run of its project's agent, with the project's tools, and nobody watches the run. The payload is text from
  that system: the run's prompt quotes it line by line as data under the operator's instruction, but a model can
  still be persuaded by what it reads. Send a hook what your own systems produce, never text a third party wrote; a
  reduced tool set for such a source is noted, not built. A hook run started while an operator's `/aven grant` is
  active holds the grant like any turn: its GitHub token carries the granted permission. Replays are refused (the
  window and a day of delivery ids); if `hooks.jsonl` is lost within five minutes of a request, that request can run
  once more. The signature covers the timestamp, the delivery id and the body, not the hook: give every hook its own
  secret, or a request captured for one hook is accepted by another that shares it (the boot log names such a pair).
- **The web chat's sign-in link** (`WEB_AUTH=link`, the quickstart) is in the bot's log until the next restart; anyone
  who can read that log can sign in. A shared host uses OIDC.
- **The sessions of one project share a sandbox** (`RULES=1`). They run as one UNIX user in one container, so one
  session can write into another's control channel, and the bot charges the call to the other session, in its owner's
  name. What still holds: only the tools plugged into the project are reachable, and a risky call waits for a person
  in the other session's thread.
- **A sign-in renews for as long as the provider lets it.** A node renews a person's sign-in in an organisation at half
  its lifetime, for as long as the provider lets the refresh token live (days or months, per provider), not only for the
  entry's `signInHours`. A node gone rogue can keep a sign-in it holds alive that long. The organisation bounds it at
  its provider: the refresh token's lifetime, the sign-in frequency, revoking the person's sessions. CoachAven adds no
  second clock.
- **Removing a person rests on the provider.** A removed person's sign-ins stop renewing only when the provider refuses
  a refresh for the disabled account; each then lapses at its end, within the entry's `signInHours`. Cognito documents
  that disabling a user revokes its refresh tokens; check what your provider does. The person's nodes stay: removing
  one is an act of its own (`aven org remove`).
- **Who joins an organisation rests on two people comparing.** The node's code and the admission go by whatever channel
  the two operators use. Whoever can change the code on its way gets their own key admitted under the new node's name;
  whoever can change the admission gives the newcomer an organisation of their own under the real name. Each side is
  shown what it accepts, the key when it admits and the organisation's id when it joins: compare both over another
  channel.
- **A removal reaches a node when it is next online** together with the node that keeps the organisation's key. Until
  then it still hears the removed one.
- **One node keeps the organisation's key.** Lost, nobody admits or removes a node any more; taken, whoever has it does.
  Choose the machine for it and back its files up (`org-keys/` and `orgs.json`).

## Before you adopt it

- Who may drive the agent, and which projects each workspace sees (`workspaces`, the access commands)?
- Which repositories does each project's token reach, and is the default branch protected?
- Which MCP servers does each project declare, with what credentials — and can they sit behind a gateway?
- Where do the sandboxes run, privileged or not, and on which host relative to the bot?
- Which model credit, with what spend limit?
- Is an error tracker or the relay hub configured, and do you accept what they see?
- Who backs up and deletes the installation directory's data?
