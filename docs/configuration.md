# Configuration reference

Everything an installation can set, in one place: the `.env` settings the bot, the sources daemon and
the `orch` CLI read, the fields of `projects.config.json`, and where each file lives. Each row says what
the code does; the linked pages explain why and how. `src/configdocs.test.ts` fails the suite when the
code reads an environment variable or grows a `ProjectConfig` field this page does not name, so the page
cannot fall behind the code without someone noticing.

Defaults are the values the code applies when the variable is unset or empty. **required** means the
boot (or the command that needs it) stops without it; **—** means there is no default: unset turns the
feature off or leaves the choice to someone else (the CLI, the image), as the row says.

## Where each file lives, and what applies when

The **installation directory** holds an installation's configuration and state: `.env`,
`projects.config.json`, `state.json`, the journals (`queue.jsonl`, `hooks.jsonl`), `data/`. It is `AVEN_DIR`, which only the process
environment can set (the compose file or the shell, never `.env`, which it locates), and which must be
absolute; unset, it is the package root. Relative path settings (`PROJECTS_CONFIG_PATH`, `AVEN_DATA_DIR`,
`MIRRORS_CONFIG`, `GITHUB_APP_PRIVATE_KEY_PATH`, `HUB_KEY_PATH`) resolve against it, never against the
working directory. `PROJECTS_CONFIG_PATH` names the projects config (default `projects.config.json` there);
beside it, `projects.d/<slug>.md` is the project's system prompt (a non-empty file wins over the
`systemPrompt` field) and `hub.peers.json` the messaging peers. See
[Installation directory](runtime-config.md#installation-directory-aven_dir).

**`.env` is read once, at boot:** any change needs a restart (`docker compose up -d --force-recreate`
under compose). **`/aven reload`** (operator-only) re-reads `projects.config.json`, `projects.d/*.md` and
`hub.peers.json` and swaps the registry in place; a config that fails validation keeps the old one. A
reload reaches what is read per use (channel bindings, `youtrackProjects`, `asanaProjects`, `deliverTo`, `webRoom`, `whatsapp`,
`messaging`, `sources`, `hooks`) at once, but a running conversation keeps the prompt, MCP servers and options its
session was opened with, and an existing container keeps the `sandbox` options it was created with. The
`projects.config.json` table below says which applies where.

## `.env` settings

### Installation directory and data

| Variable | Default | What it does |
|---|---|---|
| `AVEN_DIR` | the package root | The installation directory. Process environment only, absolute; a `.env` that sets it stops the boot. [More](runtime-config.md#installation-directory-aven_dir). |
| `AVEN_DATA_DIR` | `data` in `AVEN_DIR` | Where the sources store (`data/<slug>/`) lives. [Sources → On disk](sources.md#on-disk). |
| `PROJECTS_CONFIG_PATH` | `projects.config.json` in `AVEN_DIR` | The projects config; `projects.d/` and `hub.peers.json` are read beside it. |
| `MIRRORS_CONFIG` | `mirrors.json` in `AVEN_DIR` | The repo-mirror list `orch mirror` reads. [Repo mirrors](runtime-config.md#repo-mirrors). |
| `AVEN_TZ` | `UTC` | IANA time zone for routine schedules, the daily checks, the rate-limit status line and the sources daemon's auth check. |

### Model credit and Claude Code

| Variable | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | required: exactly one of the two | An Anthropic API key: the credit for an installation serving a team or clients. Both set, or a value with the other one's prefix, stops the boot. Neither set: the live token in `$HOME/.claude` (a dev box). [Model credit](runtime-config.md#model-credit-anthropic_api_key-claude_code_oauth_token). |
| `CLAUDE_CODE_OAUTH_TOKEN` | required: exactly one of the two | A `claude setup-token` subscription token: the quick way to try it. |
| `CLAUDE_MODEL` | — (the CLI's default) | `--model` for the sandbox Claude Code processes. New sessions only. |
| `CLAUDE_CLI_VERSION` | — (the image's CLI) | Pins the sandbox Claude Code CLI (`x.y.z`, anything else stops the boot); warm sandboxes converge at chat prep and housekeeping. A project's `cliVersion` overrides it. [Sandbox images](../snapshot/README.md), [CLI probe](cli-probe.md). |
| `OPENAI_API_KEY` | — | The credit of the projects with `"agent": "codex"`: an OpenAI API key, logged in over the session's protocol (never on a command line). Wins over the login file. Read at each Codex session open; nothing else reads it. [Codex](codex.md). |
| `CODEX_AUTH_FILE` | `$HOME/.codex/auth.json` | Without `OPENAI_API_KEY`: a `codex login` file of the bot's machine (a ChatGPT subscription). Its access token goes to the session, never its refresh token; it is re-read at each open and when Codex asks for a refresh. [Codex](codex.md). |
| `CODEX_MODEL` | `gpt-6.3-astra` | The model of a Codex project's sessions. New sessions only. |
| `CODEX_EFFORT` | `medium` | The reasoning effort of a Codex project's turns. New sessions only. |
| `REPO_SKILLS` | off | `1`: a multi-repo project's sessions load each repo's own skills (`--add-dir` per repo). New sessions only. [Repo skills](runtime-config.md#repo-skills-repo_skills). |
| `OUTBOUND_FILES` | off | `1`: files the agent saves in a turn's outbox are posted into the thread after its answer (Slack, web; not Teams yet). New sessions get the prompt paragraph, every turn the directory. [Outbound files](runtime-config.md#outbound-files-outbound_files). |
| `OPERATOR_CONTROLS` | off | `1`: operators are a named list kept in chat beside the driver's own setting (`/aven operators`), and an operator sets a project's model and effort from chat (`/aven model`, `/aven effort`; new sessions only). [Operator controls](runtime-config.md#operator-controls-operator_controls). |
| `RULES` | off | Exactly `1`: the node's written rules and their journal, the `allow`, `revoke` and `rules` commands, the check of every call the bot serves a session, approvals and the record; it also lets the `tools` fields of `projects.config.json` load. The boot stops where everyone would be the node's operator. Read once at boot. [Rules](runtime-config.md#rules-rules). |
| `DEFAULT_ORG` | — (the own organisation as marked, or the one made at the first start) | With `RULES=1`: the organisation this node holds that is its own, where a project without `organisation` belongs; it must be one the node holds, or the boot stops naming those it holds. Unset on a node that holds none: it makes its own at start, named `INSTALLATION_ID`. Ignored, with one line, without `RULES=1`. Read once at boot. [The own organisation](runtime-config.md#organisations-orgsjson-signins). |
| `CONFIG_WRITES` | off | Exactly `1`, with `RULES=1` and `projects.config.json` in the installation directory (its real path, and not a link): the bot changes its own projects config when asked (a tool plugged in or out, a project's last change undone, a new tool with its plug) and keeps `projects.history.jsonl` beside it; `orch plug`, `unplug` and `undo` ask the running bot. Set without either: off, with one boot warning. Read once at boot. [Changes from the chat](runtime-config.md#changes-from-the-chat-config_writes). |

### Sandboxes

| Variable | Default | What it does |
|---|---|---|
| `SANDBOX_IMAGE` | required | The image a project container is created from, unless the project names its own (`sandbox.image`). Read when a container is created; an existing one keeps its image until removed. |
| `SANDBOX_DRIVER` | `ssh-docker` | The installation's sandbox driver: only `ssh-docker`; any other value (`daytona`, and `host`, which is a project's choice) stops the boot. [Selecting the driver](sandbox-drivers.md#selecting-the-driver). |
| `HOST_SSH` | — (required at a host project's first turn) | The machine a project with `"driver": "host"` runs on: an ssh target (`user@host`, an `~/.ssh/config` alias) or `local` when the bot runs on that machine outside a container. [The host driver](sandbox-drivers.md#host-the-nodes-own-machine). |
| `SANDBOX_HOST` | — (required at a project's first sandbox use) | The Docker host: `local` (this machine's daemon, no sshd) or an ssh target (`user@host`, an `~/.ssh/config` alias). [Sandbox drivers](sandbox-drivers.md). |
| `SANDBOX_DIND_RUNTIME` | `privileged` | How a docker-in-docker project (`"dind": true`) runs: `privileged` or `sysbox-runc` (preferred, needs sysbox on the host); anything else stops the boot. Irrelevant for plain projects. |
| `SANDBOX_LIMIT_MEMORY` | — (no limit) | The memory one project's container may use, as a docker size (`6g`, `512m`), with no swap beyond it. The bot sets it when it creates a container and brings an existing one to it in place at its next warm-up; unset, it sets and changes no limit. A value it cannot read stops the boot. [Limits](sandbox-drivers.md#memory-and-cpu-limits). |
| `SANDBOX_LIMIT_CPUS` | — (no limit) | The CPUs one project's container may use (`4`, `0.5`); same rules. |
| `SANDBOX_LOCAL_PRIVILEGED` | — | `1` confirms a privileged project on the bot's own machine (`SANDBOX_HOST=local`); without it the boot warns. |
| `SANDBOX_AUTOSTOP_MINUTES` | `30` | Idle minutes before the bot stops a project's container (floor 10; `0` or negative = never). [Sandbox idle stop](runtime-config.md#sandbox-idle-stop-sandbox_autostop_minutes). |
| `SANDBOX_NAME_PREFIX` | `proj-` | Container names are `<prefix><slug>`. Two installations on one Docker host need distinct prefixes. [Local dev → The settings](local-dev.md#the-settings). |
| `SANDBOX_MANAGED_BY` | `coach-aven` | The `managedBy` label on every sandbox: the `/aven status` filter and the idle stop's guard. Must match the existing containers' label. |
| `SANDBOX_WORK_DIR` | `/root/work` | The directory inside the sandbox where the repos and worktrees live. |

### GitHub

| Variable | Default | What it does |
|---|---|---|
| `GITHUB_TOKEN` | — | A plain token (a PAT, `gh auth token`). Wins over the App when set, for every project that does not name its credential in `githubAuth`; not repo-scoped. |
| `GITHUB_APP_ID` | required unless `GITHUB_TOKEN` or `GITHUB_AUTH=none` | The GitHub App whose installation tokens, scoped to a project's repos, are minted before every turn. Beside `GITHUB_TOKEN` it serves the projects with `"githubAuth": "app"` (and `orch mirror`); a key that cannot be read then leaves the App out with a warning instead of stopping the boot. |
| `GITHUB_AUTH` | — | `none`: no GitHub access at all — public repositories cloned anonymously, no push, no pull requests, the API asked unauthenticated, and the agent told so (the quickstart's read-only trial). Only this value; refused beside `GITHUB_TOKEN` or `GITHUB_APP_ID`. Unset, a missing credential stops the boot as always. |
| `GITHUB_APP_INSTALLATION_ID` | — (discovered from the repo owner) | Skips the installation lookup. |
| `BITBUCKET_TOKEN` | required when a project lists a `bitbucket.org/` repo | One read credential for every Bitbucket Cloud repo of the installation: an API token with `read:repository:bitbucket`, or a workspace access token with repository read. Git sends it as `x-token-auth`; it reaches the sandbox as a file (`/root/.bb-token`) through a credential helper scoped to `bitbucket.org`, never on a command line. It does not refresh: rotate it before it expires (`.env`, then restart). Read-only on purpose — the agent never pushes there. |
| `BITBUCKET_EMAIL` | — (`x-token-auth`) | The API token's account e-mail. composer downloads a Bitbucket package's dist zip from `bitbucket.org/<ws>/<repo>/get/<ref>.zip`, and that URL takes an API token only with the account e-mail as the user name (git takes only `x-token-auth`); set it when a project's lock file downloads from Bitbucket. |
| `GITHUB_APP_PRIVATE_KEY_PATH` | — | The App's PEM file (relative = in `AVEN_DIR`). One of the two key settings is required with the App; the path wins. |
| `GITHUB_APP_PRIVATE_KEY` | — | The PEM inline, `\n`-escaped. |
| `GITHUB_BOT_LOGIN` | asked from GitHub | The GitHub login the bot acts as: the author of every commit from a sandbox, and the pull-request author the auto-review skips as its own. Unset, the bot asks GitHub who its credential is when it first resolves a token: a GitHub App → its bot user, `<app-slug>[bot]`; a personal token (`GITHUB_TOKEN`) → the token's owner; `GITHUB_AUTH=none` → `coach-aven[bot]` (nothing is pushed). Set it, with `GITHUB_BOT_USER_ID`, only to name the account by hand — when the lookup fails, its error says so. Both or neither. It names the account of the default credential (`GITHUB_TOKEN` when set, else the App); a project whose `githubAuth` picks the other one has its account asked from GitHub. |
| `GITHUB_BOT_USER_ID` | asked from GitHub | That account's numeric id (`gh api 'users/<app-slug>[bot]' --jq .id`; for a token's owner `gh api user --jq .id`), the first part of the commit e-mail `<id>+<login>@users.noreply.github.com` by which GitHub maps a commit to the account. |
| `MIRROR_SRC_<OWNER>` | — | Read tokens for repo mirrors, named by each `mirrors.json` entry's `srcTokenEnv`; unset = that mirror is skipped. [Repo mirrors](runtime-config.md#repo-mirrors). |

### Slack, Teams, the web chat and WhatsApp

One installation runs one chat driver by its run command (`orch slack`, `orch teams`, `orch web`, `orch whatsapp`) and
optionally more beside it. [Chat surfaces](runtime-config.md#chat-surfaces-chat_surfaces).

| Variable | Default | What it does |
|---|---|---|
| `CHAT_SURFACES` | — (the run mode only) | Further chat drivers beside the run mode's, comma-separated (`teams`, `web`, `whatsapp`); validated at boot. |
| `AVEN_ALERT_CHANNEL` | — (no alerts) | A channel id (Slack or Teams) the bot posts its own operator alerts to. |
| `SLACK_APP_TOKEN` | required for `orch slack` | The app-level token (`xapp-…`, Socket Mode). Unset = no Slack. |
| `SLACK_BOT_TOKEN` | required unless OAuth is set | The bot token (`xoxb-…`). With OAuth, optional: it seeds the home workspace's installation. |
| `SLACK_CLIENT_ID` | — | Multi-workspace OAuth install: set all three of these, or none (a partial set stops the boot). [Multi-workspace installs](multitenancy.md#enabling-multi-workspace-installs-operator-steps). |
| `SLACK_CLIENT_SECRET` | — | The OAuth client secret. |
| `SLACK_STATE_SECRET` | — | Signs the OAuth `state` cookie. |
| `SLACK_OAUTH_PORT` | `3000` | The OAuth install/redirect HTTP listener. |
| `SLACK_SCOPES` | the manifest's bot scopes (`src/config.ts`) | Bot scopes requested at install, comma-separated. |
| `SLACK_HOME_TEAM_ID` | — (resolved from `SLACK_BOT_TOKEN`) | The installation's own workspace (pollers, alerts, recovery run there). |
| `SLACK_ALLOWED_TEAMS` | — | Transitional extra allow-list of team ids beside the `workspaces` block. |
| `AVEN_CONTACT` | `the CoachAven team` | Who an installed-but-unconfigured workspace is told to contact. |
| `SLACK_CHANNEL_PREFIX` | `aven-` | Channel-name wildcard: `<prefix><slug>` binds to a project. A `workspaces` entry's `channelPrefix` overrides it per workspace. |
| `SLACK_COMMAND` | `/aven` | The slash command the bot answers (a dev app needs its own). |
| `SLACK_NOTE_PREFIX` | `!` | A message starting with it is a human-only note: no turn. |
| `SLACK_NOTE_REACTION` | `shushing_face` | The reaction a skipped note gets. |
| `TEAMS_APP_ID` | required for `orch teams` | The Teams bot's app id; all three ids or none (partial stops the boot). [Running a Teams installation](teams.md#running-a-teams-installation). |
| `TEAMS_APP_PASSWORD` | required for `orch teams` | The bot's client secret. |
| `TEAMS_TENANT_ID` | required for `orch teams` | The Entra tenant. |
| `TEAMS_PORT` | `3978` | The loopback listener for `/api/messages`. |
| `TEAMS_STATUS_MIN_MS` | `2000` | Minimum interval between edits of one status card. |
| `TEAMS_OPERATORS` | — | Comma-separated Teams user ids or Entra object ids: operator verbs and access admins. |
| `TEAMS_TARGETED` | off | `1`: private replies as targeted messages in the thread (1:1 chat as fallback). |
| `TEAMS_TRACE` | off | `1`: one journal line per inbound activity's shape; `full`: whole bodies and API calls, scrubbed (staging only). |
| `NODE_FILES` | empty | Comma-separated `node/project` pairs allowed to exchange files in ordinary node rooms on this holder. Requires the existing project open permission. See [web chat](web.md#private-access-between-two-machines). |
| `WEB_AUTH` | `oidc` | The web chat's login: `oidc`, `link` (a per-boot sign-in link, localhost base URL) or `none` (loopback only). Any `WEB_*` set turns the web surface's config on. [Web chat](web.md#running-a-web-installation). |
| `WEB_OIDC_ISSUER` | required with `oidc` | The issuer (https). |
| `WEB_OIDC_CLIENT_ID` | required with `oidc` | The OIDC client id. |
| `WEB_OIDC_CLIENT_SECRET` | required with `oidc` | The OIDC client secret. |
| `WEB_OIDC_GROUPS_CLAIM` | `cognito:groups` | The token claim `group:<name>` entries of `WEB_ALLOW` match. |
| `WEB_BASE_URL` | required with `oidc`; `http://localhost:<port>` with `link`; `http://127.0.0.1:<port>` with `none` | The public origin (login redirect, permalinks). |
| `WEB_SESSION_SECRET` | required with `oidc`; with `link`, generated once into `web-session.secret` in `AVEN_DIR`; with `none`, random per boot | Signs the session cookie (at least 32 characters). |
| `WEB_ORG` | the issuer's hostname; `local` with `link`/`none` | The organization behind the issuer: the web surface's tenant id. |
| `WEB_OPERATORS` | — | Comma-separated OIDC subjects or e-mails: operator verbs and access admins. |
| `WEB_ALLOW` | — (everyone the issuer lets in) | Comma-separated e-mails or `group:<name>`. |
| `WEB_PORT` | `8787` | The listener's port. |
| `WEB_BIND` | `127.0.0.1` | The listener's address (`none` requires loopback). |
| `WEB_MAX_FILE_MB` | `20` | Upload limit per file and per post. |
| `WHATSAPP_NUMBER` | required for WhatsApp | The bot's own number (country code first): the WhatsApp account the surface links to. Any `WHATSAPP_*` without it stops the boot. [WhatsApp](whatsapp.md#running-the-whatsapp-surface). |
| `WHATSAPP_OPERATORS` | — | Comma-separated numbers allowed the operator verbs; they may also write in any bound chat. |
| `WHATSAPP_STATUS_MIN_MS` | `3000` | At most one edit of a message the bot sent (an agent's question showing its picks) per this many milliseconds. |

### Turns and limits

| Variable | Default | What it does |
|---|---|---|
| `TURN_MAX_CONCURRENT` | `4` | Agent turns running at once across all conversations; the rest wait for a slot. [Multi-tenancy → capacity](multitenancy.md). |
| `STREAM_MAX_MINUTES` | `15` | Soft turn deadline: past it the user is told the turn is still working. |
| `STREAM_HARD_MAX_MINUTES` | `60` | Hard turn deadline: the turn is killed and the session retired; also how long lingering work keeps an idle sandbox up. |
| `WORKTREE_REAP_HOURS` | `12` | Idle hours before a clean, fully pushed git worktree in a sandbox is reaped. Idle counts from the worktree's own last git activity (made, checked out, committed, status), not from its commit's date. |

### Routines and housekeeping

| Variable | Default | What it does |
|---|---|---|
| `ROUTINE_GUARD` | off | `1`/`true`: missed-slot catch-up, outcome plus one retry, the "previous run" preamble. Read once at boot. [Routine delivery guard](runtime-config.md#routine-delivery-guard-routine_guard). |
| `ROUTINE_GUARD_CATCHUP_HOURS` | `6` | How long after its slot a missed run is still fired (and retried). |
| `ROUTINE_GUARD_RETRY_MINUTES` | `15` | Minimum delay before the one retry of a failed run. |
| `ROUTINE_SKIP_EMPTY` | off | `1`/`true` (needs the guard): a slot with nothing new posts one line instead of a turn. |
| `HOUSEKEEPING_DISK_PCT` | `80` | Disk-use percentage (1 to 99) at which housekeeping prunes Docker; below it, it only reports. [Housekeeping](housekeeping.md). |
| `DISPATCH` | — | Retired: still set, it earns one boot warning and changes nothing. [Dispatch](runtime-config.md#dispatch-dispatch--retired). |

### MCP gateway

| Variable | Default | What it does |
|---|---|---|
| `GATEWAY_OAUTH_ID` | — | The installation's gateway client id, used by every `gateway-m2m` entry whose project has no pair of its own. [MCP gateway](runtime-config.md#mcp-gateway-per-project). |
| `GATEWAY_OAUTH_SECRET` | — | Its secret. |
| `GATEWAY_OAUTH_<SLUG>_ID`, `GATEWAY_OAUTH_<SLUG>_SECRET` | — | A project's own client (slug upper-cased, other characters `_`); wins over the installation pair. Both halves or neither. |
| `${NAME}` in an `mcp` entry | — | Any variable an `mcp` entry's `env` or `headers` value references is resolved from the bot's environment when the sandbox's MCP config is written; unset resolves to an empty string. |

### YouTrack

The support-ticket investigation poller: on only when both `YOUTRACK_URL` and `YOUTRACK_TOKEN` are set. A ticket is
investigated once each time the tag is set: take the tag off and set it again for a new thread with a new
investigation. This works for both trackers, for a tag set within the last 24 hours; in Asana only for a tag set again
while the bot was running.

| Variable | Default | What it does |
|---|---|---|
| `YOUTRACK_URL` | — | The YouTrack base URL. |
| `YOUTRACK_TOKEN` | — | A read-only permanent token. It must read activities: they say who set the tag and when. |
| `YOUTRACK_LABEL` | `AI auto review` | The tag that triggers an investigation. |
| `YOUTRACK_PING` | — | Comma-separated chat user ids to mention with each finding. |
| `YOUTRACK_ENGLISH_TAGGERS` | — | Comma-separated logins or e-mails whose tag means the write-up comes back in English. |

### Asana

The same poller for a development board: on only when both `ASANA_TOKEN` and `ASANA_TAG` are set. The write-up is for
the project's developers (cause, evidence, smallest fix), not for a support desk.

| Variable | Default | What it does |
|---|---|---|
| `ASANA_TOKEN` | — | A personal access token. The poller only reads; what it can see is what the token's account can see. |
| `ASANA_TAG` | — | The gid of the tag that triggers an investigation: the number in the tag's own address. |
| `ASANA_PING` | — | Comma-separated chat user ids to mention with each finding. |

### Sources

| Variable | Default | What it does |
|---|---|---|
| `SOURCES_DAEMON` | off | `1` on the bot: a sources daemon on this host ingests every project; the bot pulls none. [Sources daemon](runtime-config.md#sources-daemon-sources_daemon-sourcesdaemon). |
| `SOURCES_DAEMON_TOKEN` | required for `orch sources daemon` | The daemon's bearer; the bot holds a copy under the name a project's `sources.daemon.tokenEnv` gives. [Remote access](sources.md#remote-access). |
| `SOURCES_SERVE_TOKEN` | required for `orch sources serve` | The bearer of a single project's served replica. |
| `tokenEnv` variables | — | A project's `sources.youtrack.tokenEnv`, `sources.wrike.tokenEnv` and `sources.daemon.tokenEnv` name further variables the bot reads (often `YOUTRACK_TOKEN` and `SOURCES_DAEMON_TOKEN`). [Sources → Config](sources.md#config). |
| `TZ` | `UTC` | Fallback zone of the local-activity source when `AVEN_TZ` is unset. |
| `WRIKE_API_TOKEN` | — | The Wrike permanent token a project's `sources.wrike` block reads when it names no `tokenEnv` (only such a project reads it). [Sources → Wrike](sources.md#wrike). |

### Agent messaging and the hub

| Variable | Default | What it does |
|---|---|---|
| `INSTALLATION_ID` | `local` | This installation's name in every agent address (`[a-z0-9-]{1,32}`, invalid stops the boot); must be explicit for the hub. [Agent messaging](runtime-config.md#agent-messaging-messaging-installation_id-hub_url-hub_key_path). |
| `HUB_URL` | — (no hub connection) | `wss://` URL of the messaging hub. Without an explicit `INSTALLATION_ID` and `HUB_KEY_PATH`: one error, messaging inside the installation only. [Joining a hub](hub.md#joining-a-hub). |
| `HUB_KEY_PATH` | — | The installation's key file (`orch hub keygen`; relative = in `AVEN_DIR`). |
| `AGENT_MCP_LISTEN` | off | `host:port` (a bare port binds loopback) of the agents' MCP endpoint for people; needs `AGENT_MCP_TOKEN`. [Agents' MCP endpoint](runtime-config.md#agents-mcp-endpoint-for-people-agent_mcp_listen-agent_mcp_token). |
| `AGENT_MCP_TOKEN` | required with `AGENT_MCP_LISTEN` | The bearer the installation's gateway sends to that endpoint. |

### Hooks

| Variable | Default | What it does |
|---|---|---|
| `HOOKS_LISTEN` | off | `host:port` (a bare port binds loopback) of the hooks listener, which serves `POST /hooks/<slug>/<name>` and `GET /health` and nothing else. A value that is not `host:port` or a port stops the boot; a port that is taken is logged and no listener starts. [Hooks](runtime-config.md#hooks-hooks_listen-hook_slug_name_secret). |
| `HOOK_<SLUG>_<NAME>_SECRET` | — (the hook answers 404) | The secret a sender signs a project's hook requests with (slug and name upper-cased, other characters `_`), at least 32 characters; shorter counts as missing. Never in `projects.config.json`. |

### Observability

| Variable | Default | What it does |
|---|---|---|
| `SENTRY_DSN` | — (Sentry off) | Turns on error, trace and (opt-in) log reporting. [Observability](observability.md#config-env). |
| `SENTRY_ENVIRONMENT` | `NODE_ENV`, else `production` | The Sentry environment name. |
| `SENTRY_RELEASE` | — | The release tag; the compose file sets it from the pinned version. |
| `SENTRY_TRACES_SAMPLE_RATE` | `1` | Trace sampling, 0 to 1. |
| `SENTRY_LOGS` | off | `1`: also stream structured logs (sends log content). |
| `AVEN_EVENT_LOG` | off | `1`: one metadata line per received Slack envelope into `events/<day>.jsonl`; `full`: plus the raw body (trusted workspaces only). [Fixtures](fixtures.md). |

## Operator and test-only variables

These are **not for an installation's `.env`**. They are read by the bench, the probe, one-off `orch`
commands on an operator's shell, or tests; or they are standard variables of the host.

| Variable | Default | Read by |
|---|---|---|
| `LAB_DIR` | `data/lab` | The lab bench: datasets, runs and caches. [The lab](lab.md#running-it). |
| `LAB_ENV_FILE` | `.env` | The lab: the file `CLAUDE_CODE_OAUTH_TOKEN` is read from. |
| `LAB_CLAUDE_TOKEN` | — | The lab: its model token, ahead of `LAB_ENV_FILE`. |
| `LAB_CONCURRENCY` | `4` (`6` for `synth`) | The lab: parallel model calls. |
| `LAB_OPT_<KEY>` | — | The lab: variant parameters, set from `--opt key=value`. |
| `CLI_PROBE_TOKEN` | — | The CLI probe: a subscription token for a live run. [CLI probe](cli-probe.md#running-it). |
| `CLI_PROBE_API_KEY` | — | The CLI probe: an API key instead. |
| `CLI_PROBE_CACHE` | `~/.cache/coach-aven/cli-probe` | The CLI probe: where installed CLI versions are cached. |
| `CLI_PROBE_DEBUG` | off | The CLI probe: `1` prints the stack of an error. |
| `FLEET_TOKEN` | — (required) | `npm run fleet`: the bearer of the tools it serves; it does not start without one. [The same commands as tools](../infra/deploy/README.md#the-same-commands-as-tools-npm-run-fleet). |
| `PUBLIC_GUARD_LIST` | — | `npm run fleet`: the file with the operator's private list of real names, for its `check_names` (the list `scripts/public-guard.sh` reads). |
| `SLACK_API_BASE` | `https://slack.com/api` | The Slack source's client: a test's local mock only. |
| `MSGRAPH_API_BASE` | `https://graph.microsoft.com` | The Microsoft Graph source's client: tests only. |
| `MSGRAPH_LOGIN_BASE` | `https://login.microsoftonline.com` | The same, for the login endpoint. |
| `MSGRAPH_TENANT_ID`, `MSGRAPH_CLIENT_ID` | — | `orch sources auth … msgraph`: the `--tenant` / `--client` values when the flags are absent. |
| `SLACK_XOXB`, `SLACK_XOXP`, `SLACK_XAPP` | — (prompted) | `orch sources auth … slack`: the tokens for a scripted run instead of the hidden prompt. |
| `NETRC` | `~/.netrc` | A Jira source with `fromNetrc`: where its credentials file is. |
| `XDG_CONFIG_HOME` | `~/.config` | Where source credentials live (`coach-aven/sources/<slug>/`). [Credentials](sources.md#credentials). |
| `CLAUDE_CONFIG_DIR` | — | Set (not read) for the Claude Code children of the lab and the probe: their own config directory. |
| `CLAUDE_CODE_DISABLE_CLAUDE_MDS` | — | Set to `1` (not read) for the lab's Claude Code children, so no `CLAUDE.md` reaches them. |

The probe's sandbox transport also reads `SANDBOX_DRIVER`, `SANDBOX_HOST`, `SANDBOX_DIND_RUNTIME`,
`SANDBOX_IMAGE` and `SANDBOX_NAME_PREFIX` from its own environment, and labels its containers with its
own `SANDBOX_MANAGED_BY`.

## `projects.config.json`

`{ "projects": [ … ], "workspaces": { … } }`: `projects` holds one object per project, with the
fields below. Validated at boot and at `/aven reload`; a bad value stops
the boot (or keeps the old config, on reload) naming the project. The list holds at least one project,
except where the bot writes this file ([`CONFIG_WRITES`](runtime-config.md#changes-from-the-chat-config_writes)
in force): there an empty list loads, and the first project comes from `add`.

| Field | Type | Default | What it does | Applies to |
|---|---|---|---|---|
| `slug` | string | required | The project's id: the container `<prefix><slug>`, the channel `<prefix><slug>`, `projects.d/<slug>.md`. | everything |
| `repos` | string[] | required (at least one) | Repos cloned side by side; the first is the primary. `Owner/name` is a GitHub repo, and the GitHub token is scoped to those; `bitbucket.org/<workspace>/<repo>` is a Bitbucket Cloud repo, cloned with `BITBUCKET_TOKEN` and read-only for the agent (no push, no pull request; it proposes a change as a diff). A checkout is named after the last segment, so two entries with the same name fail the load, as does any other host. | new sessions (cloned at chat prep) |
| `slackChannel` | string | — (bound by name) | An explicit Slack channel id, overriding the name wildcard. | read per message |
| `teamsChannel` | string | — | The Teams channel id (`19:…@thread.tacv2`); Teams binds by id only. [Teams](teams.md). | read per message |
| `webRoom` | boolean | `true` | `false` hides the ordinary room and private conversations. [Web chat](web.md). | read per request |
| `ensemble` | object | absent | Dedicated, operator-only [Web Chat team](ensemble.md) with a pinned input, named members, limits and optional trusted checks. Requires `webRoom: false`. | pinned per run |
| `whatsapp` | array of strings | — | The WhatsApp chats the project serves: a person's number (digits, country code first) is their 1:1 chat with the bot, a group id (`…@g.us`) a group. One project per chat; the numbers listed are the people the WhatsApp surface reads. [WhatsApp](whatsapp.md). | read per message |
| `deliverTo` | string[] | — (the default surface) | Chat drivers that background deliveries (reviews, investigations, hooks' answers) also go to. [Chat surfaces](runtime-config.md#chat-surfaces-chat_surfaces). | read per delivery |
| `hooks` | array of objects | — | Signed requests from another system (a CI job) that start a run of the project's agent: `{ "name", "prompt", "title", "channel" }` each, `name` of `a-z`, `0-9` and `-`, `title` and `channel` optional. The answer is one post in `channel` (a conversation id on the default surface) or the project's channel, copied to `deliverTo`, or nothing when it is `NOTHING_TO_REPORT`. Any other field fails the load; the secret is `HOOK_<SLUG>_<NAME>_SECRET` in `.env`. Refused on a host project. [Hooks](runtime-config.md#hooks-hooks_listen-hook_slug_name_secret). | read per request |
| `systemPrompt` | string | — | The project's prompt layer, appended after the base prompt; `projects.d/<slug>.md` wins when present. | new sessions |
| `gitFlow` | `"pr"` \| `"direct"` | `"pr"` | How changes leave the sandbox: a worktree and a pull request, or commit and push on the checkout's branch. | new sessions |
| `githubReadOrg` | string | — | A GitHub organisation whose **every** repository this project's agent may read: each turn also gets a read-only token for it in `/root/.gh-read-token` (`git` and `gh` keep the project's own). For a project that answers across an organisation, reading through the API instead of cloning. Everyone who may talk to the project can read that code through it, so name it only where they may. Needs the App as the project's credential (`GITHUB_APP_ID` without `GITHUB_TOKEN`, or `"githubAuth": "app"`); with another credential the field does nothing. Its scripts and prompt have to use the file by name. | new sessions |
| `githubAuth` | `"app"` \| `"token"` | the installation's default | Which of the bot's GitHub credentials the project uses, on an installation that holds both. `app`: a token minted per turn for the project's repositories only, commits and pull requests by the App's bot user, the `Co-Authored-By` trailer with its address. `token`: `GITHUB_TOKEN` as is, commits by its owner. Absent: `GITHUB_TOKEN` when set, else the App — as before. A credential the bot has no settings for (or `GITHUB_AUTH=none`) fails the load, naming the missing setting. Also read by the auto-review, the autofix watch, `/aven status`, `/aven grant` and the tenant sync. | new sessions |
| `composerAuth` | object | — | composer registries beyond GitHub and Bitbucket, written into every checkout's `auth.json` as `http-basic`: `{ "<host>": { "username": "…", "password": "${VAR}" } }`. `${VAR}` refs come from the bot's environment; an unknown one fails the load (naming the variable, never a value). A private registry token is readable by the agent in that file: give a read-only one. | every turn |
| `env` | object | — | Reserved for per-project sandbox variables: accepted, not read by this build. | — |
| `mcp` | `McpServerSpec[]` | — | The project's MCP servers: `name` plus `command`/`args`/`env` or `url`/`headers`; `auth: "gateway-m2m"` with an `oauth` object for the gateway; `${NAME}` references resolve from `.env`. [MCP gateway](runtime-config.md#mcp-gateway-per-project). | new sessions |
| `driver` | `"ssh-docker"` \| `"host"` | `SANDBOX_DRIVER` | The sandbox driver, or `host`: no sandbox, the sessions run on the machine `HOST_SSH` names as its user, and only the node's named operators drive the project; any other value stops the boot. [Selecting the driver](sandbox-drivers.md#selecting-the-driver), [the host driver](sandbox-drivers.md#host-the-nodes-own-machine). | boot, reload |
| `hostDir` | string | the machine user's home | A host project's working directory on its machine: absolute, or under `~/`. Only a project with `"driver": "host"` may have it. | new sessions |
| `agent` | `"claude"` \| `"codex"` | `"claude"` | The agent the project's sessions run: `codex` is OpenAI's Codex (`codex app-server`, the pinned CLI) in the same sandbox; any other value stops the boot, and so does `codex` on a host project. [Codex](codex.md). | new sessions |
| `cliVersion` | string (`x.y.z`) | `CLAUDE_CLI_VERSION` | This project's Claude Code CLI pin: the canary knob. | chat prep, housekeeping |
| `youtrackProjects` | string[] | — | YouTrack id prefixes whose tagged tickets this project investigates. | each poll |
| `asanaProjects` | string[] | — | Asana boards (project gids) whose tagged tasks this project investigates. | each poll |
| `sandbox` | object | `{ "privileged": false, "dind": false, "mounts": [] }` | How the container runs: plain by default; `"dind": true` for docker-in-docker (implies `privileged`), read-only `mounts`, its own `image` (else `SANDBOX_IMAGE`). [Sandbox drivers](sandbox-drivers.md#ssh-docker). | new containers only (`docker rm` to apply) |
| `scrubSecrets` | boolean | `true` | Redacts secrets from what people type before it reaches the model; `false` opts out. | new sessions |
| `sources` | object | — | Mail, chat, calendars, trackers and recorded calls ingested for the project, and an optional `daemon` (`url`, `tokenEnv`). [Sources → Config](sources.md#config). | each poll; the tools at session open |
| `messaging` | object | — | Agent messaging: `send`, `accept`, `description`, `skills`, caps. Refused on a project several workspaces share. [Agent messaging](agent-messaging.md#turning-it-on). | read per call |
| `tools` | string[] | — | The node's tools the project's sessions reach through the bot: `"<name>"` for one of this node's (the top-level `tools` list), `"<node>/<name>"` for another node's (only for a project of an organisation). Plugging one in writes no rule: the rules decide each call. Loads only with `RULES=1`; an unknown name, a name given twice, two entries served under one name, or the name of one of the project's `mcp` entries, `host` or `sources` fails the load. [Node tools](runtime-config.md#node-tools-tools). | new sessions |
| `organisation` | string | — | The one organisation whose context holds the project, by the name the node joined it under (`aven org join`). Absent: a local project. One name, never a list; a name the node has not joined loads and is named once in the boot log. The field gives nobody anything by itself: the rules decide what the organisation's people and nodes may do. [Organisations](runtime-config.md#organisations-orgsjson-signins). |

The top-level **`workspaces`** block (optional) maps a tenant id (the tenant the chat surface reports: a Slack
team `T…` or enterprise `E…`) to the projects it may see: either a slug list or `{ "projects": [ … ], "channelPrefix": "…" }`,
where `channelPrefix` overrides `SLACK_CHANNEL_PREFIX` for that workspace (`""` = the channel name is the
slug). Absent, the home workspace owns every project; present, membership is explicit-only, and an
unknown slug stops the boot. The first workspace listing a slug owns it for the pollers.
[Multi-workspace installs](multitenancy.md#enabling-multi-workspace-installs-operator-steps).

The top-level **`tools`** list (optional, loads only with `RULES=1`) defines the node's tools, each
`{ "name", "url", "headers" or "oauth", "risky" }`: MCP servers the bot itself calls over HTTP for the
sessions of the projects that plug them in. A tool's credential stays on the bot's machine and never enters
a sandbox, so a tool that asks the same token as a project's gateway entry on the installation's client
(`GATEWAY_OAUTH_ID`) fails the load. [Rules](runtime-config.md#rules-rules).

Settings of the deploy tooling (`deploy.env`, `compose/.env`: `CHAT_DRIVER`, the pinned version) are not
read by the bot; they are in [`infra/deploy/README.md`](../infra/deploy/README.md).
