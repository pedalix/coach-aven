# Runtime config & Slack admin editing

Change a project's configuration **without a redeploy/restart** — hot-reload the registry,
and let admins edit safe fields (the project system prompt) from Slack.

> **Status: hot-reload shipped.** `/aven reload` re-reads `projects.config.json` +
> `projects.d/*.md` and swaps the live registry (everything holds a `RegistryRef` and
> reads `.current` per use); a parse failure keeps the old config. System prompts now
> live as markdown files beside the config — `projects.d/<slug>.md` (a non-empty file
> wins over the JSON `systemPrompt` field, kept as fallback) — synced by
> `npm run ops -- <slug> export`/`import`. Prompts/MCP bake into a session at `openChat`, so running
> conversations keep their setup until their persistent claude process ends.
> Still open below: the Slack **editing** half (modal + state-overrides).

## Why

Today `projects.config.json` is read **once at boot** (`loadProjects`), so any change needs
`export` + `restart` (`npm run ops -- <slug> …`). Two pains:

- restart latency for any config tweak;
- no self-serve — only an operator with the deploy machinery can change anything.

## Scope — soft vs structural

Not all fields are equal in risk. Only **soft** fields are runtime-editable from Slack;
**structural** fields stay on file + deploy (`/manage-project` skill), because they're tied to
sandbox state.

| Field | Runtime-editable from Slack? | Why |
| --- | --- | --- |
| `systemPrompt` | **yes** | read at `openChat` → `buildSystemPrompt` (`src/prompt.ts`); applies on a fresh session |
| `gitFlow` | yes (reload is enough) | `"pr"` (default) or `"direct"` — how the agent gets changes out of the sandbox, as told in the base system prompt (`src/prompt.ts`): `pr` = a dedicated worktree off the remote default branch + a pull request (code under review); `direct` = `git pull --rebase --autostash`, commit on the checkout's current branch, push, and reference the Slack thread in the commit message (a repo with no review flow, e.g. an ops ledger the agent itself keeps). Explicit only — never inferred from repo names or `sources`. Read when a session opens; running conversations keep theirs |
| `mcp` | maybe, with session recycle | `--mcp-config` is set at process spawn → needs a restart of the project session |
| `repos` | no | changes clone layout, cwd, token scope, worktrees → re-prepare the sandbox. A `bitbucket.org/<workspace>/<repo>` entry is a read-only Bitbucket Cloud repo (needs `BITBUCKET_TOKEN`, see configuration.md) |
| `githubReadOrg` | yes (reload is enough) | the GitHub organisation whose every repository the project's agent may read, with a read-only token of its own — new access for everyone who may talk to the project; new conversations get it |
| `githubAuth` | yes (reload is enough) | `"app"` or `"token"`: which of the bot's GitHub credentials the project uses — the token minted for its repositories, the account its commits and pull requests carry, the reads of its pull requests and CI. The reload refuses a credential the bot has no settings for. Running conversations keep the account they were opened with; new conversations and the pollers take the new one |
| `composerAuth` | yes (reload is enough) | composer registries for every checkout's `auth.json`, rewritten each turn |
| `cliVersion` | no (reload is enough) | the per-project Claude Code CLI pin (canary override of `CLAUDE_CLI_VERSION`) — applied in place at the next chat prep / nightly housekeeping; see `snapshot/README.md` |
| `slug` / `slackChannel` | no | routing keys (`dm:…:<slug>`, `cmd:…:<slug>`) — changing orphans live sessions |
| `sandbox` | no | `{ privileged, dind, mounts }` are `docker run` flags — they apply to a NEW container only; an existing `proj-<slug>` keeps its flags until it is removed on the sandbox host and recreated by the next turn (`docs/sandbox-drivers.md`); `dind: false` also drops the Sail/Docker-in-Docker toolchain paragraph from the base system prompt (`src/prompt.ts`, new sessions) |
| `scrubSecrets` | yes (reload is enough) | read when a session opens; `false` turns off the redaction of pasted passwords/tokens/DSNs before model input (`src/scrub.ts`). Default on |
| `sources` | partly (reload re-reads intervals/accounts for the next pull) | which mail/chat/calendar/file systems, task trackers (YouTrack, Jira, Asana, Wrike) and meeting recorders (Granola, Gemini in Meet, Wispr) the BOT pulls for this project into `data/<slug>/raw` (`docs/sources.md`); credentials are bootstrapped separately with `orch sources auth` and live under `~/.config/coach-aven/sources/<slug>/`, so adding a source needs that one-time step on the host as well; `sources.tenant` names the project's repo of decisions (people with markers, fragments → initiatives) that the bot fetches and indexes before each build; the store replica mount (`/data/sources`) is added to the project's sandbox options automatically, and that applies at container creation (recreate `proj-<slug>` after turning sources on) |

The soft/instructional needs are largely already covered by [project memory](memory.md)
("запомни для проекта: …"). So Slack editing here focuses on the deliberate
`systemPrompt`, not a full config editor.

## Design

### 1. Hot-reload (no restart)

- Re-read `projects.config.json` and **atomically swap** the in-memory `registry`.
- Trigger: `/aven reload` (admin) and/or a file watch. Removes restart latency from the
  existing `export` flow even before any Slack editing.

### 2. State-overrides (the truth-source fix)

- **File config = structural base** (deploy-managed). **Slack edits = overrides in
  `state.json`** (server-owned, *not* touched by `export`/`import`).
- Effective config = `fileConfig ⊕ stateOverride`. This is why Slack edits must NOT write
  `projects.config.json`: the next `export` would clobber them.
- `/aven prompt` → modal (`views.open`) prefilled with the current prompt → save → write
  override + apply.
- `/aven prompt reset` → drop the override, fall back to the file value (so a later
  file+deploy change isn't silently shadowed).

### 3. Apply semantics

- `systemPrompt` is baked at `openChat` → to apply, **evict the project's live sessions**
  from the `live` map so the next turn rebuilds with the new prompt.
- **To verify when building:** whether `--resume` carries the old system prompt from the
  transcript — if so, a prompt change should start a fresh session rather than resume.

### 4. Guardrails

- **Authz:** admins only — allowlist of Slack user ids / emails (`users:read.email`).
- **Validation:** validate before applying (valid JSON / non-empty prompt).
- **Audit:** record who changed what (the traceability theme — Slack user → change).

## Boundaries

- **Structural changes** (add a repo, new project) → file + deploy via the `/manage-project` skill, not here.
- **Memory** (the learned layer) → [memory.md](memory.md). `/aven prompt` edits the
  deliberate layer; `/aven memory` reads the learned one.

## Open decisions

- Hot-reload trigger: explicit `/aven reload` vs. file watch (or both)?
- Beyond `systemPrompt`, is `mcp` worth making runtime-editable (with session recycle)?
- Modal UX details for multi-line prompt editing.

## Related

- [Project memory](memory.md) — read-only `/aven prompt` lands there; soft instructions via memory.
- Config loading: `loadProjects` / `registry` in `src/projects.ts`, `src/chat/slack/app.ts`.
- Server-owned state that survives deploy: `state.json` (`src/state.ts`).

## Installation directory (`AVEN_DIR`)

Everything an installation **has** lives in one directory, the installation directory (OpenSpec
`installation-directory`): the configuration the bot reads — `.env`, `projects.config.json` with
`projects.d/<slug>.md` and `hub.peers.json` beside it, `mirrors.json`, the GitHub App key under the name
`.env` gives it — and every file the bot writes at runtime: `state.json`, `queue.jsonl`, `hooks.jsonl`, `usage/`,
`facts/`, `memory/`, `feedback/`, `events/`, `shadow/`, the mirror job's `mirrors/`, and `data/`
unless `AVEN_DATA_DIR` names another place. The layout is the ops overlay's (`infra/<slug>/`), so an
overlay checkout with its two secret files in place is a complete installation directory.

- **`AVEN_DIR`** names it. Unset or empty = the package root, which is where every unit and npm script
  runs today, so nothing moves until an installation sets it. A compose installation sets it to the
  directory it mounts (`infra/deploy/README.md`).
- **Relative path settings resolve against it**, never against the working directory: `PROJECTS_CONFIG_PATH`,
  `AVEN_DATA_DIR`, `MIRRORS_CONFIG`, `GITHUB_APP_PRIVATE_KEY_PATH`, `HUB_KEY_PATH`. An absolute value is used
  as it is. A path given on a command line keeps resolving against the shell's directory, as with any tool.
- **It comes from the process environment only** — the compose file or the shell — and must be
  absolute. It says where `.env` is, so `.env` cannot set it: a `.env` that does, or a relative value, stops
  the boot with one sentence naming the setting. The boot logs `installation directory: …` once, before the
  chat driver starts.
- Only the bot's own assets (fixtures, static files, workers) are located beside the code; `src/paths.test.ts`
  fails the suite when code under `src/` locates a runtime file through its own location or the working
  directory. The error tracker's release is `SENTRY_RELEASE`, which the compose file sets from the pinned version.

## MCP gateway (per project)

A project can reach all its MCP sources through the gateway (bluefin-infra `engine/`, agentgateway at
`https://<gateway-host>/gw/<slug>/mcp`) instead of listing each upstream. A gateway to start from, with a key per
project instead of an identity provider, is in [`infra/gateway/`](../infra/gateway/README.md). The entry names the
route and how the bot asks for its token:

```json
"mcp": [{
  "name": "gw",
  "url": "https://<gateway-host>/gw/<slug>/mcp",
  "auth": "gateway-m2m",
  "oauth": { "tokenUrl": "https://<tenant>/oauth/token", "audience": "https://<gateway-host>/gw/<slug>/mcp" }
}]
```

- The bot is a machine client of the installation's identity provider and holds one token **per route**. The
  orchestrator mints it with a standard OAuth 2.0 client-credentials request (RFC 6749 §4.4, `src/gwtoken.ts`),
  caches it, and writes only the token into the sandbox (`/root/.aven/gw-token-gw`, 600) every turn. Claude Code
  reads it through the server's `headersHelper` (`/root/.aven/gw-headers.sh`), which also sends `x-aven-session`
  (the chat key) — the gateway logs it as `aven_session`, joining its audit to our event log. Nothing of `oauth`
  and no credential reaches the sandbox.
- What the bot may do is decided by the gateway's route policy, not here. Tool names become
  `<source>_<tool>` (e.g. `youtrack_search_issues`); the project prompt should map them.
- Name the entry `gw` — `steps.ts` renders `mcp__gw__<target>_<tool>` by target.

### Credentials: one pair per installation

- `GATEWAY_OAUTH_ID` / `GATEWAY_OAUTH_SECRET` in the bot's `.env`: the installation's bot client, used by every
  `oauth` entry whose project has no pair of its own.
- `GATEWAY_OAUTH_<SLUG>_ID` / `_SECRET` (the slug upper-cased, other characters → `_`): a project's own client,
  which wins — for a project on another identity provider, or one you want to revoke at the provider on its own.
  Set both halves or neither: a half pair fails that project and never falls back to the installation pair.
- One client is enough because the isolation is the token, not the client: every pair would sit in the same
  `.env`, and only a project's own route token enters its sandbox. So **each entry asks for its own route's token**
  (its own `audience` or `scope`): two projects on the installation pair asking for the same token fail the config
  load (boot, `/aven reload`), naming both — a copied entry would otherwise hand one project a token that works on
  the other's route. And **the gateway binds each token to its route** (see the provider notes below).
- Revoking one project's bot: take `<slug>:bot` (or whatever the route policy grants the bot) out of that route's
  policy — immediate. At the provider, removing the route's grant only stops new tokens; issued ones live out their
  lifetime. Rotating the secret: one value in `.env`, then a restart (credentials are read at first use).

### The `oauth` object

- Fields: `tokenUrl` (https only), and optionally `scope` (sent as is), `audience` (servers that take Auth0's
  parameter), `resource` (RFC 8707), `clientAuth` (`basic`, the default: HTTP Basic as RFC 6749 §2.3.1 wants; or
  `post`: id and secret in the form body). A malformed object, or one carrying a credential, fails the config load
  naming the project.
- Lifetime: the bot replaces a cached token once less than min(1 h, half its lifetime) is left. A **1-day** access
  token gives one mint per route per day (plus one per route after a restart); a shorter lifetime works, with more
  mints.

**Auth0.** `"oauth": { "tokenUrl": "https://<tenant>/oauth/token", "audience": "<the route URL>" }`.

- In the tenant: one API per route (identifier = the route URL) and ONE machine-to-machine client for the bot with
  a grant on every route API. A free tenant caps applications (M2M clients included) and APIs at 10 each, so a
  client per project runs out early. Claims for the route policy (e.g. `<slug>:bot`) can come from a
  credentials-exchange Action that reads the requested audience.
- `audience`, not `resource`: Auth0 answers RFC 8707 `resource` on client credentials with 400 `invalid_request`.
- The gateway's half: the route's authentication pins `audiences` to the route URL, so a token for another route
  gets 401. Auth0's default API token lifetime is 24 h; a free tenant allows 1000 M2M tokens a month.

**Amazon Cognito** (or any server whose tokens carry no `aud`). `"oauth": { "tokenUrl": "https://idp.example/oauth2/token", "scope": "gw-<slug>/bot" }`.

- `scope` is `<resource-server>/<scope>`, one per route; HTTP Basic (the default) is what Cognito wants. App-client
  access-token lifetime: 5 minutes to 1 day, default 1 hour — set 1 day.
- The gateway's half: Cognito's client-credentials tokens carry `client_id` and a space-delimited `scope` and **no
  `aud`**, so leave `audiences` out of the route's authentication (agentgateway: issuer + JWKS only) and authorize in
  the route policy by **the route's own scope** (`jwt.scope` contains `gw-<slug>/bot`). With one installation
  client, `jwt.client_id` alone no longer tells the projects apart; check it in addition if you like.

### Upgrading from an entry without `oauth`

Until v0.44.0 a `gateway-m2m` entry without `oauth` minted with an Auth0-specific request (a JSON body,
`AUTH0_M2M_TOKEN_URL` + `AUTH0_M2M_<SLUG>_ID/_SECRET`). That request is gone: such an entry now fails the config
load, naming the projects. To move an installation:

1. Every gateway entry gets `"oauth": { "tokenUrl": "<the value of AUTH0_M2M_TOKEN_URL>", "audience": "<the entry's url>" }`.
2. `.env`: `GATEWAY_OAUTH_ID` / `GATEWAY_OAUTH_SECRET` = the bot client (when all projects use one), or a
   `GATEWAY_OAUTH_<SLUG>_*` pair per project; the `AUTH0_M2M_*` lines can go (nothing reads them).
3. `npm run ops -- <slug> export`, then `restart` (the env is read at boot); each project's next turn mints once.

**Rollback of the gateway itself** (one edit): in `projects.config.json` move the project's `mcpDirectBackup` list back
to `mcp` (a project may keep its pre-gateway list there), `npm run ops -- <slug> export`, `/aven reload`; running
conversations keep the old config until their claude process ends (or restart the bot to recycle).

### A `sources` entry with a `url`

A project whose `mcp` list declares `{ "name": "sources", "url": …, "auth": "gateway-m2m" }` reaches its
store through the gateway (`orch sources serve`, docs/sources.md → *Remote access*) and gets **no**
replica mount — the sandbox may live on another host. Everything else about the project (pullers,
builds, the prompt paragraph) stays as for a mounted project.

## Inventory (`orch inventory`)

What each project's agent can reach and who can reach it, read from the installation directory's files and the
environment — whether or not a bot runs (OpenSpec `inventory`; the document `src/inventory.ts`, the command
`src/inventorycli.ts`). It writes nothing, opens no connection and prints no secret value.

- `orch inventory` — the table: per project, in the registry's order, its repositories and git flow, the sandbox
  options, the CLI pin, every MCP entry (its kind, where it points, which credential references it takes and whether
  each is set), the tools the bot serves it (`host`, `sources`; on `host` also `propose_change` where the bot may
  write its configuration, [below](#changes-from-the-chat-config_writes)), who can reach it (the workspaces that see it and who
  may drive there, the operators, what `messaging.accept` admits, the people's MCP endpoint), the model and the effort
  a new conversation starts with and where each comes from, the active grants and the routines. The header counts
  projects, MCP entries, unset references and active grants; the line before the last says whether the config on disk
  is the one the bot loaded; the last line says what the inventory does not cover.
- `orch inventory <slug>` — that project alone. A slug the registry does not list prints nothing, names the projects
  that exist on standard error and exits with status 2.
- `--json` — the same as one document: `schema` (1), `installation` (`INSTALLATION_ID`, when set), `at`, `config`,
  `totals` and `projects`. A program reads the fields it knows: later releases add fields within version 1 and change
  the meaning of none without a new schema number.
- A registry that does not load prints the message the bot would stop its start with, on standard error, and exits 1.

Run it where the bot's `.env` is in effect — the installation directory, or inside the bot's container — so the
references are checked against the environment the bot has. What the words mean:

- **set / UNSET** — a `${NAME}` reference in a header or `env` value, and whether the environment gives `NAME` a
  non-empty value. The bot puts an empty string in place of an unset reference (`src/mcp.ts`), so that tool fails at
  its first call and nothing else says why; every unset reference is counted in the header.
- **literal value** — a header or `env` value with no `${…}` reference: written into the config as it is, and not
  shown. A credential belongs in `.env`, behind a reference.
- **client pair** — a gateway route's token is minted with `GATEWAY_OAUTH_<SLUG>_ID` + `_SECRET`, else the
  installation's `GATEWAY_OAUTH_ID` + `_SECRET` ([above](#credentials-one-pair-per-installation)). UNSET when neither
  pair is complete, or when only one half of the project's pair is set (a half pair never falls back); counted as one
  unset reference.
- URLs are shown without user info, query string or fragment; a local command shows its program, not its arguments.
- **Config: in force / RELOAD PENDING / unknown** — the bot records what it loaded at every start and every successful
  `/aven reload` (`configLoaded` in `state.json`: a SHA-256 over `projects.config.json` and every `projects.d/*.md`
  beside it, the time, and for a reload who asked; a reload that fails keeps the earlier record). The inventory hashes
  the files on disk the same way: the same value is *in force*, another is *pending* — a file changed after that load,
  and `/aven reload` applies it to new conversations — and no record is *unknown*: a bot that has not started on a
  release that records one, never read as in force. The line says when the recorded load happened. The record never
  stops a start or a reload: when a prompt file cannot be read (one of a slug the registry does not list, which the
  load skips), the start or reload goes on, logs a warning and removes the record — `orch inventory` exits 1 with
  the file's error while it stays unreadable, and says *unknown* until the next start or reload after that.
- What it does not show: what an agent installed or signed in to inside its sandbox, and which tools a remote entry or
  a gateway route really offers. It is what each agent is configured with.

The ids and e-mail addresses it prints are the installation's own configuration: keep the output, the JSON form above
all, out of public places. For example, an installation `harbor` with this `projects.config.json`

```json
{
  "projects": [
    {
      "slug": "shop",
      "repos": ["Harbor/shop", "Harbor/shop-theme"],
      "cliVersion": "2.1.314",
      "mcp": [
        { "name": "gw", "url": "https://gateway.example/gw/shop/mcp", "headers": { "Authorization": "Bearer ${GATEWAY_KEY_SHOP}" } },
        { "name": "grafana", "command": "npx", "args": ["-y", "mcp-grafana"], "env": { "GRAFANA_URL": "https://grafana.harbor.example", "GRAFANA_TOKEN": "${GRAFANA_TOKEN}" } }
      ],
      "messaging": { "send": true }
    },
    {
      "slug": "booking",
      "repos": ["Harbor/booking"],
      "gitFlow": "direct",
      "mcp": [
        {
          "name": "tracker",
          "url": "https://gateway.example/gw/booking/mcp",
          "auth": "gateway-m2m",
          "oauth": { "tokenUrl": "https://login.harbor.example/oauth2/token", "scope": "gateway/booking" }
        }
      ],
      "messaging": { "accept": ["shop", "user:mira@harbor.example"] }
    }
  ]
}
```

and these lines in its `.env` (`GRAFANA_TOKEN` and the gateway client pair are missing)

```sh
INSTALLATION_ID=harbor
SLACK_APP_TOKEN=xapp-…
SLACK_HOME_TEAM_ID=T0HARBOR
CLAUDE_MODEL=claude-opus-5-5
GATEWAY_KEY_SHOP=…
```

answers

```sh
orch inventory
```

with

```text
Inventory of harbor at 2026-12-10 09:00 UTC — 2 projects, 3 MCP entries, 2 unset references, 0 active grants

shop
  repos     Harbor/shop, Harbor/shop-theme · git flow pr
  sandbox   plain container · the installation's image
  cli       2.1.314 (the project's pin)
  mcp       gw — remote https://gateway.example/gw/shop/mcp
              header Authorization: GATEWAY_KEY_SHOP (set)
            grafana — local command npx
              env GRAFANA_URL: literal value (not shown)
              env GRAFANA_TOKEN: GRAFANA_TOKEN (UNSET)
  served    host — brain_history; messaging, may send
  reach     workspace T0HARBOR (home) — open
            operators — everyone in the home workspace (nobody named)
            accepts — no agent and no person
            people's MCP endpoint — off
  model     claude-opus-5-5, the installation's setting
  effort    medium, the CLI's default
  grants    none
  routines  none

booking
  repos     Harbor/booking · git flow direct
  sandbox   plain container · the installation's image
  mcp       tracker — gateway route https://gateway.example/gw/booking/mcp
              token from https://login.harbor.example/oauth2/token · scope gateway/booking
              client pair UNSET — neither GATEWAY_OAUTH_BOOKING_ID + GATEWAY_OAUTH_BOOKING_SECRET nor GATEWAY_OAUTH_ID + GATEWAY_OAUTH_SECRET
  served    host — brain_history; messaging, receive-only
  reach     workspace T0HARBOR (home) — open
            operators — everyone in the home workspace (nobody named)
            accepts — agents shop; people mira@harbor.example
            people's MCP endpoint — off
  model     claude-opus-5-5, the installation's setting
  effort    medium, the CLI's default
  grants    none
  routines  none

Config: unknown — state.json holds no recorded load (the bot records one at each start and reload since the release with `orch inventory`)
Not covered: what an agent installed or signed in to inside its sandbox, and which tools a remote entry or a gateway route offers — this is what each agent is configured with, not what it has done.
```

and

```sh
orch inventory booking --json
```

with (the totals count `booking` alone)

```json
{
  "schema": 1,
  "installation": "harbor",
  "at": "2026-12-10T09:00:00.000Z",
  "config": { "status": "unknown", "diskFingerprint": "dd485c5b40d1afa1b04e82ff226dd241bfbeb6e489e2e0c0bcf2d2b2d8a9ecf1" },
  "totals": { "projects": 1, "mcpEntries": 1, "unsetReferences": 1, "activeGrants": 0 },
  "projects": [
    {
      "slug": "booking",
      "repos": ["Harbor/booking"],
      "gitFlow": "direct",
      "sandbox": { "privileged": false, "dind": false, "mounts": [] },
      "mcp": [
        {
          "name": "tracker",
          "kind": "gateway",
          "url": "https://gateway.example/gw/booking/mcp",
          "token": { "url": "https://login.harbor.example/oauth2/token", "scope": "gateway/booking", "client": { "set": false } }
        }
      ],
      "served": [{ "server": "host", "brain": true, "messaging": "receive-only" }],
      "reach": {
        "workspaces": [{ "tenant": "T0HARBOR", "home": true, "drive": { "mode": "open", "users": [], "admins": [] } }],
        "operators": { "named": [], "chat": [], "everyone": true },
        "accept": { "agents": ["shop"], "people": ["mira@harbor.example"], "groups": [] },
        "endpoint": false
      },
      "settings": { "model": { "value": "claude-opus-5-5", "source": "installation" }, "effort": { "value": "medium", "source": "default" } },
      "grants": [],
      "routines": []
    }
  ]
}
```

In the document an MCP entry's `headers` and `env` are lists of `{ key, refs: [{ name, set }] }`, or
`{ key, refs: [], literal: true }`; a gateway route's `token.client` is `{ set, pair: "project" | "installation" }` or
`{ set: false, half?: true }`. A workspace's `tenant` is `null` when the settings do not name the home workspace's id
(`SLACK_HOME_TEAM_ID`, `TEAMS_TENANT_ID`, `WEB_ORG`): a static-token Slack installation learns its own only by asking
Slack, which the inventory does not do. `settings.model.source` and `settings.effort.source` are `chat` (an operator
set it, with `by` and `at`; read only with `OPERATOR_CONTROLS=1`), `installation` (`CLAUDE_MODEL`) or `default` (the
CLI's own, named in `value` when known). `served` lists `host` and, with a `sources` block, `sources`; an entry with
`declared: true` means the project declares its own MCP entry of that name, and that one serves instead. `config` is
the whole installation's, also beside one project: `status` (`in-force`, `pending`, `unknown`), `diskFingerprint` (the
files on disk now) and, once the bot recorded a load, `loaded`: `{ fingerprint, at, by? }`, `by` being the user id of
whoever ran the reload (none after a start). The example's directory holds no `state.json`, hence `unknown`.

## Repo mirrors

Some repos a project needs live outside the App's installations (the HSX studio in the old
`BluefinAG` org, the Vallora studio in `vendor-labs/omni-cms-v2`). A project's GitHub
token is minted from ONE installation, so they can't simply be listed in `repos[]`. Instead
`orch mirror` keeps a **one-way, read-only mirror** of each in BluefinOrg, and the
project lists the mirror. Upstream stays the source of truth — the project prompt tells the
agent not to push or open PRs there.

- **Where it runs:** the deployer's crontab on the prod box, every 30 min —
  `*/30 * * * * cd /var/www/coach-aven/compose && docker compose --progress quiet run --rm --no-deps bot mirror >> /var/www/coach-aven/mirrors/mirror.log 2>&1`
  (`orch mirror` from the pinned version's image, with the bot's mounts and environment; `--progress quiet`
  keeps compose's container lines out of the log). Not GitHub Actions: the write side needs the App key, which
  must not leave the box.
- **Credentials:** read = `MIRROR_SRC_<OWNER>` fine-grained PATs (Contents:read, that repo only)
  in the runtime `.env`; write = an App token minted per run, scoped to the one mirror repo with
  `contents` + `workflows` write. Failures go to Sentry (tag `mirror`) and `mirrors/mirror.log`.
- **Adding a mirror:** create the private repo in BluefinOrg, **disable its Actions**
  (`gh api -X PUT repos/<mirror>/actions/permissions -F enabled=false` — upstream deploy
  workflows would otherwise run on every sync), add an entry to the installation's
  `mirrors.json`, add the repo to the owner's PAT (or a new `MIRROR_SRC_*` line in the runtime
  `.env`), export.
- **The list is data:** `mirrors.json` in the installation's ops overlay (`infra/<slug>/mirrors.json`,
  uploaded beside `.env` by `npm run ops -- <slug> export`, pulled back by `import`) — an array of
  `{"src": "<owner>/<repo>", "dst": "<your-org>/<repo>", "srcTokenEnv": "MIRROR_SRC_<OWNER>", "note": "…"}`
  (`note` is a comment; example: `infra/deploy/ops.example/mirrors.example.json`). The job reads
  `MIRRORS_CONFIG` (a path) when set, else `mirrors.json` in the installation directory (`AVEN_DIR`, above);
  the bare repos are cached in `mirrors/` beside it. A missing or malformed list fails the run (exit 1,
  Sentry tag `mirror: config`) — it never mirrors nothing quietly.
- **No token → snapshot:** a mirror whose `MIRROR_SRC_*` is unset is skipped (logged, no alert).
  `BluefinAG` is a *user* account where we're only collaborators — fine-grained PATs can't
  target it — so the HSX mirror stays a manual snapshot until those repos move into the org.
- Dependabot is enforced by the org's security configuration and can't be turned off per mirror;
  close any PR it opens there.

## Routine delivery guard (`ROUTINE_GUARD`)

Off by default. `ROUTINE_GUARD=1` in the runtime `.env` (read once at boot) makes a scheduled
routine **land or say why not**. With the switch unset the scheduler, the routine prompt and the
Slack output are byte for byte what they were before the guard existed — `src/routineguard.test.ts`
pins that — so production keeps the historical behaviour until the guard has proven itself on the
home bot. Everything is `src/routineguard.ts` (pure decisions, tested) wired by `src/pollers.ts`.

| Env | Default | Meaning |
| --- | --- | --- |
| `ROUTINE_GUARD` | unset (off) | `1` turns the four behaviours below on |
| `ROUTINE_GUARD_CATCHUP_HOURS` | `6` | how long after its cron slot a missed run is still fired, and a retry still allowed |
| `ROUTINE_GUARD_RETRY_MINUTES` | `15` | minimum delay before the one automatic retry of a failed run |
| `ROUTINE_SKIP_EMPTY` | unset (off) | `1` (with the guard on) adds the **empty-slot skip** below |

What it does (report/task routines):

1. **Missed-fire catch-up.** The scheduler used to match the live wall-clock minute only, so a
   slot the process did not observe (laptop asleep, restart or deploy across the minute, a fire
   skipped because the previous run was still in flight) was lost. Now every tick — the first one
   at boot included — also fires a routine whose most recent cron occurrence is later than its
   `lastRunAt` and no older than the grace window, as a **late run**: the parent message reads
   `📋 Morning brief · late run (missed 08:30) · running…`. `lastRunAt` is stamped at fire, so a run
   that fired and failed is not re-fired by this path (that is the retry's job), and a routine that
   never ran is owed only slots after its `createdAt`.
2. **Outcome on record + one retry.** When the run's turn settles, the routine record gets
   `lastOutcome` (`ok` / `error` / `canceled`), `lastDeliveredAt` + `lastSummary` (the answer's
   headline) on success, `lastReason` on error — and a failed run's parent is rewritten to
   `⚠️ <label> — failed: <reason>` instead of staying at `running…` forever. A **scheduled or late**
   run that errored is re-fired ONCE, ≥ `ROUTINE_GUARD_RETRY_MINUTES` later, provided the retry
   still falls inside the slot's grace window; the pending retry lives on the record (`retry:
   { at, slot }`), so it survives a restart, and is consumed by whatever fire of the routine comes
   first (a manual `/aven routines run` counts). A retry's own failure, a manual run's failure and a
   cancel are recorded, not re-fired. The scheduler logs every fire with its kind and every skip
   with its reason (in flight / no client / tenant lost / project gone / already fired this minute
   by a previous process / retry dropped: disabled, window passed, last run did not fail).
3. **Deterministic "previous run" line.** Every routine prompt is prefixed with one bot-rendered
   line from state — `[Routine state] Previous run of this routine: ok at 2026-10-13T05:31:12Z
   (08:31 Europe/Moscow) (delivered: …)` / `error at … (not delivered: <reason>)` / `missed at …
   — the scheduled run did not fire` / `started at …, outcome not recorded` (the bot restarted
   mid-run) / `none recorded` — plus, for a late run or a retry, what this run is. The LLM never
   decides whether yesterday's run happened.
4. **Tolerant GitHub preflight.** `gh auth login --with-token` (the one network round-trip in
   `seedGitHubAuth`, `src/project.ts`) is retried on transient output (`src/gitretry.ts`) and, if it
   still fails, logged as a warning and skipped — git itself needs no network at seed time, and a
   later `gh` call fails visibly inside the turn. With the guard off it stays fatal, as before.

Not gated (no-ops in prod by construction): the `ssh-docker` mount probe now **fails** `ensureSandbox`
when a bind mount is still empty after the recycle (prod projects mount nothing), and every usage
record of a routine turn carries `routineId` / `routineLabel` (additive).

### Empty-slot skip (`ROUTINE_SKIP_EMPTY`)

A scheduled run costs a full model turn even when the world did not move (the 2026-10-14 09:04
brief spent one to say "almost nothing new since 08:31"). With `ROUTINE_SKIP_EMPTY=1` (needs
`ROUTINE_GUARD=1`; read at boot) a **scheduled or late** fire of a report/task routine whose project
has `sources` first asks the host, deterministically (`routineguard.ts emptySkipDecision`, tested):

- **delta** — the raw-record count of the project's replica (`data/<slug>/replica/store.sqlite`,
  `raw_records`: one row per pulled line, inserts only) minus the count recorded when this routine
  was last delivered (`lastDeliveredRawCount` on the record, written at settle). A lower count
  means the store was rebuilt → fire;
- **due** — the tenant checkout's ledgers (`annotations/escalations.jsonl` with status `open`,
  `ledger/commitments.jsonl` still `proposed`/`confirmed` with `due` on or before today in the
  routine's tz; last line per id wins, `src/sources/tenant.ts readDueNow`). No tenant → nothing due;
  a checkout that is not there yet → fire;
- **freshness** — every configured source's last pass must be ok and younger than two
  `intervalMinutes` (`sources_sync` facts); a stale or failed source turns the skip into a normal
  fire, the same rule the prompt gives the agent.

When delta is 0, nothing is due and every source is fresh, the host posts one parent line —
`📋 Morning brief — ⏭ nothing new since 2026-10-14T05:31:40Z (08:31 Europe/Moscow) (sources: slack 3 min,
youtrack 12 min)` — stamps the routine `lastRunAt` + `lastOutcome: skipped` (the slot counts as served:
no minute re-fire, no catch-up), keeps the last *delivered* run's fields, and runs no turn: no
sandbox call, no usage record. Everything else fires as before and the log says why (`not skipped —
7 new raw record(s) …` / `due: 1 open escalation(s) …` / `stale source(s): slack 31 min`). A manual
`/aven routines run` and a retry never skip; a routine opts out with
`skipEmpty: false` on its record (`state.json`). `/aven routines` shows `⏭ skipped (nothing new)`
and the next real run's preamble reads `skipped at … (last delivered: …)`. Nothing is judged by
content — "nothing interesting" stays the agent's call.

**State fields added** to `RoutineRecord` (`state.json`, written only while the guard is on; absent
on prod records): `lastOutcome`, `lastReason`, `lastDeliveredAt`, `lastFire`
(`scheduled|late|retry|manual`), `retry: { at, slot }`; `lastSummary` is reused for the delivered
headline; with the empty-slot skip also `lastOutcome: 'skipped'`, `lastDeliveredRawCount` and the opt-out
`skipEmpty`. All are cleared at every fire and set at settle. Nothing to migrate: old records simply
have none of them, and the first guarded fire renders `none recorded` / `outcome not recorded`.

**Restarting the home bot.** The code is read at boot, so a change needs
`systemctl --user restart coach-aven-home`. Do it in the **20:30–08:00 Europe/Moscow window**, and
never at **08:30 / 18:30 / 19:30 ±1 min** (the r1/r2/r3 fire minutes): without the guard a bot down
across the minute loses the fire (no catch-up) and a restart inside the minute right after the fire
double-fires it (`firedThisMinute` is in-memory); with the guard on both are covered (late run;
`lastRunAt` dedupe), but a restart *during* a run still leaves its parent at `running…` — recovery
re-posts the answer, not the headline — so keep the window anyway. The Home tab (`homeBlocks`,
`src/chat/slack/blocks.ts`) needs no change: the guard adds no command or button. To switch it on at home:
add `ROUTINE_GUARD=1` to the checkout's `.env`, restart in the window, then watch the next 08:30
run — its thread starts with the `[Routine state]` line and the journal shows `routine r1
(owen-ops): fired — scheduled` … `delivered — <headline>`.

## Host tools (the session control channel)

The bot serves some MCP servers to the agent **itself**, over the stream-json channel it already
drives every turn through — no mount, no listener, no credential in the sandbox, the same on
a remote Docker host and in local mode (OpenSpec `host-tools`; pure part `src/hosttools.ts`, routes
`src/hostrouter.ts`, framing `src/claudeSession.ts`). This is Claude Code's in-process MCP
mechanism, the one the Agent SDK uses: right after spawn the bot writes
`control_request{initialize, sdkMcpServers: [names], sdkMcpServerConfigs: {timeouts}}`; the CLI then
sends each server's handshake and every `tools/call` back as `control_request{mcp_message}`, and the
bot answers in `control_response.response.mcp_response`. The agent sees ordinary MCP tools
(`mcp__host__send_message`, `mcp__sources__search`, …) and the session's `init` lists them with
`source: "sdk"`. The CLI probe's `host-tool` contract scenario proves the round trip against every
probed CLI version (`docs/cli-probe.md`); `scripts/host-tools-smoke.mjs` remains for a manual check
inside a project's sandbox.

- **The caller is the session.** A tool call is attributed to the project and conversation of the
  session it arrived on; a project or thread named in the input is ignored.
- **`host`** — for a project with a `messaging` block: the messaging tools (below). Absent otherwise.
- **`sources`** — for a project with a `sources` block: the same twelve tools as before, answered
  from the replica on the bot host's disk on a worker thread (`src/sources/worker.mjs` — a heavy
  `unanswered` over a 200 MB personal store takes about a second and must not stall Slack acks).
  The sandbox holds no copy of the server and mounts nothing for it. See `docs/sources.md`.
- **Plugged tools** — for a project with a `tools` field (`RULES=1`, *Node tools* below): after `host` and
  `sources`, one more server per tool, named after it. The sandbox's MCP configuration stays as it was.
- **Three kinds.** The bot's own host tools read its state (`agents`, `get_task`, `brain_history`), exchange task
  messages with another agent (`send_message`, `request_input`, `cancel_task`), or, where the bot writes its
  configuration (`CONFIG_WRITES=1`), put a change before a person (`propose_change`). A plugged tool's server is no
  host tool: what its calls do is its holder's. With `RULES=1` every call of a served server, host tools included, is
  checked for the session that makes it ([`rules.md`](rules.md#what-is-checked-per-call-and-what-is-not)).
- **A project's own server wins.** A project that declares an MCP server named `host` or `sources`
  keeps it; the bot registers nothing under that name.
- **Restarts.** A reattached session keeps its registration (the CLI process is the same); a call the
  old bot never answered is answered by the new one. Every stdin write of a session is serialised —
  a tool answer can be tens of KB and two writes over `PIPE_BUF` to one FIFO could interleave.

## Node tools (`tools`)

A tool the node holds for its projects: an MCP server the bot reaches over HTTP and calls itself, from its own host,
with a credential that stays on that host. Define it once in the registry's top-level `tools` list, then plug it into
a project with the project's `tools` field. The bot serves each plugged tool to the project's new sessions as an MCP
server named after it (*Host tools* above); the sandbox's MCP configuration does not change, and no credential goes
into the sandbox. OpenSpec `shared-tools`; the parts are `src/nodetools.ts` and `src/toolserve.ts`.

```json
{
  "tools": [
    { "name": "monitoring", "url": "https://grafana.example/mcp", "headers": { "Authorization": "Bearer ${secret:MONITORING_TOKEN}" } },
    { "name": "orders", "url": "https://gw.example/gw/orders/mcp", "oauth": { "tokenUrl": "https://id.example/oauth2/token", "scope": "gw/orders" }, "risky": true }
  ],
  "projects": [
    { "slug": "shop", "repos": ["Bluefin/shop"], "tools": ["monitoring", "orders"] }
  ]
}
```

| Field of a `tools` entry | What |
| --- | --- |
| `name` | letters, digits, `-` and `_`; unique on the node; not beginning with `memory-` |
| `url` | the `http(s)` address of the MCP server; no user or password in it |
| `headers` | header values, naming credentials as `${NAME}` or `${secret:NAME}` |
| `oauth` | instead of `headers`: a gateway route, as a project's `mcp` entry's (*The `oauth` object* above) |
| `risky` | `true`: every call waits for a person's *Approve* in the conversation (ten minutes) |

The load refuses an entry with a `command` (a command runs only in a sandbox, as a project's `mcp` entry), an unknown
field, both `headers` and `oauth`, and a name used twice. It also refuses a tool whose `oauth` request is the one a
project's `gateway-m2m` entry makes with the installation's client: that token is in the project's sandbox every turn.

**A project's `tools` field.** `"<name>"` plugs in one of the node's own tools, `"<node>/<name>"` another node's, which
only a project with an `organisation` may (*Organisations* below). The load refuses a name the node does not define, a
name of the project's `mcp` entries, `host` or `sources`, and two tools of one name. Every project's memory is a tool
of the node too, `memory-<slug>`: see [`memory.md`](memory.md#reading-another-projects-memory). A reload reaches new
sessions; a running one keeps the servers it registered at its start, and a call of a tool the reload took out is
refused `not plugged in`. The bot asks each plugged tool's server for its functions at start and at `/aven reload`,
and again while it has none. Another node's tool lists the functions that node last said it opens to this one (kept in
`catalogue.json`), and each of its calls is sent to that node, which decides it
([`security.md`](security.md#tools-of-the-node)).

**Where the credential lives.** At each call the bot resolves the headers on its own machine: `${NAME}` from its
environment (`.env`), `${secret:NAME}` from the tool's own secret, `secrets/<tool>/<NAME>` in the installation
directory. Put that one there on the machine that holds the tool:

```
orch secret set monitoring MONITORING_TOKEN
```

It asks for the value without echoing it (or reads it piped in); `orch secret unset monitoring MONITORING_TOKEN`
takes it off (*A tool's secrets* below). An `oauth` tool's token is minted with the installation's pair
(`GATEWAY_OAUTH_ID`/`_SECRET`) and kept in memory. A header whose value is not set fails the call before anything is
sent, naming the reference. Whatever the server answers is passed on with every credential value taken out
(`[redacted]`). See [`security.md`](security.md#tools-of-the-node).

**A server of your own.** A tool need not be somebody else's service. The checkout that holds an operator's overlays
serves `where`, `ship` and the bots' logs as two such tools, for an agent that works on the installations themselves:
[`infra/deploy/README.md`](../infra/deploy/README.md#the-same-commands-as-tools-npm-run-fleet).

**`RULES=1`.** Both the list and the field load only with the rules on; otherwise the load fails, naming the field
(here the list; a project's field alone reads `project "shop" "tools"`):

> /srv/aven/projects.config.json: the registry's "tools" list loads only with RULES=1 — whether a session may call a
> tool is decided by the rules, and they are off

Plugging a tool in lets nobody call it. The node's operators may; for everyone else whose sessions should, an
operator writes one rule ([`rules.md`](rules.md)):

```
aven allow project:shop call tool:monitoring
```

With `CONFIG_WRITES=1` the bot can also plug a tool in or take it out when asked (*Changes from the chat* below).

## Sources daemon (`SOURCES_DAEMON`, `sources.daemon`)

A project's sources can live with a daemon instead of the bot (`orch sources daemon`, docs/sources.md →
*Remote access*, OpenSpec `sources-daemon`). Two switches, both off by default:

- `SOURCES_DAEMON=1` in the bot's env — a daemon on THIS host ingests: the bot's sources poller and
  the 06:00 auth check run for no project. Set it (and restart the bot) before starting a daemon on the
  bot host; the daemon refuses to start while a live bot holds a project's data lock.
- `sources.daemon: { url, tokenEnv }` per project — the data lives with that daemon: the bot never
  pulls the project (whatever `SOURCES_DAEMON` says), forwards the agent's `sources` calls to it and
  reads its status. `tokenEnv` names the bot's env variable holding the daemon's bearer (the daemon
  reads its own copy from `SOURCES_DAEMON_TOKEN`).

Without either, everything is as before: the bot ingests and answers from its own replica.

## Agent messaging (`messaging`, `INSTALLATION_ID`, `HUB_URL`, `HUB_KEY_PATH`)

Agents asking agents — `docs/agent-messaging.md` (what it does, the `messaging` block), `docs/hub.md`
(between installations). Off unless configured:

| Setting | Where | What |
|---|---|---|
| `messaging` | per project, `projects.config.json` | `send`, `accept`, `description`, `skills` (the project's Claude Code skills its card offers: names, `*` globs and `!` exclusions, e.g. `["*", "!openspec-*"]`; none by default — `docs/agent-messaging.md` → *Skills*), daily caps, `maxRounds`, `costWarnUsd`. Read at call time; `/aven reload` applies it (open tasks whose asker is no longer accepted end `canceled: not accepted`). Refused on a project several tenants share. |
| `INSTALLATION_ID` | `.env` | This installation's name in every address (default `local`, enough inside one installation; must be explicit for the hub, where it is claimed by this installation's key or reserved for it — `local` and `hub` never can be). Invalid → the boot fails. |
| `HUB_URL` | `.env` | `wss://<hub>` — the bot keeps one outbound connection to the hub. Unset: no connection. Set without an explicit `INSTALLATION_ID` or `HUB_KEY_PATH`: a loud error, and messaging inside the installation only. |
| `HUB_KEY_PATH` | `.env` | The installation's key file (`orch hub keygen`, mode 0600). |
| `hub.peers.json` | beside `projects.config.json` | The peer installations this one may reach and their pinned public keys (lists, for rotation). `/aven reload` re-reads it; `deploy.sh export`/`import` carry it. |

Sessions are spawned with the message ledger (`--replay-user-messages`) only for projects with a
`messaging` block; a session opened before a reload keeps the mode it was spawned with.

## Agents' MCP endpoint for people (`AGENT_MCP_LISTEN`, `AGENT_MCP_TOKEN`)

People ask the installation's agents from an MCP client of their own — `docs/agent-messaging.md` →
*People in an MCP client* (OpenSpec `agent-mcp-endpoint`). Off unless both settings are set:

| Setting | Where | What |
|---|---|---|
| `AGENT_MCP_LISTEN` | `.env` | `host:port` the bot listens on; a bare port binds loopback. The path is `/mcp` (`GET /health` answers without a token); with `RULES=1`, also `/mcp/<slug>` for each project with a `tools` field: that project's tools for a person's own client ([`agent-messaging.md`](agent-messaging.md#a-persons-own-client-at-a-projects-path)). A non-loopback host is allowed and logged as a warning. |
| `AGENT_MCP_TOKEN` | `.env` | The bearer the gateway sends. Every other request gets 401 with no body. |
| `user:<e-mail>`, `group:<name>` | a project's `messaging.accept` | Who of the people may ask this agent. Nobody by default; `*` does not cover people. |

One set without the other opens no listener and logs which one is missing. With neither, nothing changes.

**The gateway's part.** The bot authenticates nobody: it trusts its one caller. The gateway (yours —
[`infra/gateway/`](../infra/gateway/README.md) is one to start from) must, on a route for people:

1. verify the person's token at your identity provider (the route's `mcpAuthentication`);
2. send the bot's bearer, and **set** — not append — the two identity headers from the verified token:
   `x-mcp-user` (the e-mail address) and `x-mcp-groups` (group names, comma-separated). A copy of either
   header sent by the client must not reach the bot.

A target that sets the three headers (agentgateway 1.5.0; checked on a bench with a signed test token, then
in production). The target's policies **overwrite** `Authorization`, `x-mcp-user` and `x-mcp-groups`, so a
client cannot spoof them. The claim names are your identity provider's (`id.example` is invented):

```yaml
    - name: agents
      mcp: { host: "http://<bot-host>:<port>/mcp" }
      policies:
        requestHeaderModifier: { set: { Authorization: "Bearer ${AGENT_MCP_TOKEN}" } }
        transformations:
          request:
            set:
              x-mcp-user: 'jwt["https://id.example/email"]'
              x-mcp-groups: 'jwt["https://id.example/groups"].map(g, g.replace(":", "-")).join(",")'
```

Beside it: the backend `mcp: { prefixMode: always, statefulMode: stateless }` (the endpoint keeps no session),
and an authorization rule that requires a non-empty e-mail claim, so a machine token without a person sees
no tool. With `prefixMode: always` and a target named `agents` the tools appear to clients as
`agents_agents`, `agents_send_message`, `agents_get_task` and `agents_cancel_task`. The bot's port must be
reachable from the gateway and from nothing else; in a container deployment publish it to the gateway's
network only.

**A project's path** is one more target of the same shape, with the same three headers: `mcp: { host:
"http://<bot-host>:<port>/mcp/caldora" }`. With `prefixMode: always` and a target named `caldora`, clients see its
functions as `caldora_notes_search`. This target was not run through a gateway yet: the path was checked with the
bearer and the headers sent straight to the listener.

**Group names.** A group name may not contain `:`, `/` or `,`, nor start with whitespace (`GROUP_RE` in
`src/messaging/protocol.ts`; compared lower-cased). A group in the header that breaks this is dropped
silently; in an `accept` entry it fails the configuration load. An identity provider whose group claim looks
like `<project>:<role>` is therefore mapped at the gateway, as `:` → `-` above: the entry is
`group:caldora-dev`, never `group:caldora:dev`.

**Gateway and bot on different hosts, no private network.** Keep the listener on loopback and publish one
exact path through the bot host's existing TLS reverse proxy, passed to the listener's `/mcp` (and one more exact
path per project whose path the gateway serves, passed to `/mcp/<slug>`). Allow only the gateway's egress
address, turn buffering off, and give the proxy a read timeout above the endpoint's longest hold. A call is
held up to 50 seconds (`waitSeconds`, `MAX_WAIT_MS` in `src/messaging/service.ts`); 75 s was used.

**What clients did** (first rollout, 2026-11-25). A `send_message` held for 40 s and for 50 s through gateway,
CDN and reverse proxy without a drop. A client whose answer was not ready after the wait called `get_task`
by itself until the task ended (two calls for a 126 s task). One question runs in a cold session, so a broad
code question cost about four to six times a short one: watch the cost per task in `/aven asks`.

**Choosing the identity provider.** Client registration is per client. Some MCP clients use a separate client
id for each connector unless the authorization server returns the `iss` parameter (RFC 9207) and advertises
`authorization_response_iss_parameter_supported`. A server that accepts only pre-registered
metadata-document clients then needs one registration per connector. Check both before choosing.

## Hooks (`HOOKS_LISTEN`, `HOOK_<SLUG>_<NAME>_SECRET`)

Another system, such as a CI job after a production deploy, starts a run of a project's agent with a signed request.
The answer is posted once, or not at all; a stop at the wrong instant can post it twice (*A restart loses nothing*,
below; OpenSpec `hooks`). Off unless all three are set:

| Setting | Where | What |
|---|---|---|
| `HOOKS_LISTEN` | `.env` | `host:port` of a listener of its own; a bare port binds loopback. It serves `POST /hooks/<slug>/<name>` and `GET /health`, nothing else. A non-loopback host is allowed and logged as a warning. |
| `hooks` | the project in `projects.config.json` | `[{ "name": "deploy-summary", "title": "Deploy summary", "prompt": "Follow shop-api/.claude/skills/deploy-summary/SKILL.md for the deploy described below.", "channel": "C0SHOPCI" }]`. Read per request: `/aven reload` adds or removes a hook at once. |
| `HOOK_<SLUG>_<NAME>_SECRET` | `.env` | The hook's secret, at least 32 characters (`openssl rand -hex 32`). Missing or shorter, the hook answers 404 and the boot log names it once. `.env` is read at boot, so a new secret needs a restart. Give every hook its own secret: the signature covers the timestamp, the delivery id and the body, not the hook, so two hooks with one secret accept each other's requests (the boot log names such a pair). |

The secret is never a configuration field: a configuration written from the chat (`CONFIG_WRITES`) can add a hook but
cannot make one that works. Switching a hook on gives whoever holds its secret the power to start the project's agent,
with its tools: that is the operator's step, per installation and per hook ([`rollout.md`](rollout.md#ask-first),
*Access*). There are three ways to switch one off: remove the entry and `/aven reload` (at once), remove the secret
and restart, or unset `HOOKS_LISTEN` and restart.

**The request.** Three headers and the body:

- `X-Aven-Timestamp`: unix seconds.
- `X-Aven-Delivery`: the sender's id for this delivery, 1 to 128 of `A-Z a-z 0-9 . _ -`. A CI job sends
  `<run id>-<attempt>`, so a re-run of the job is a new delivery and a retry of the same step is not.
- `X-Aven-Signature: v1=<hex>`: the HMAC-SHA256 under the hook's secret of `v1:<timestamp>:<delivery>:` followed by
  the body's bytes as sent.

| Answer | When |
|---|---|
| 200 | `GET /health` |
| 404 | any other path, an unknown project or hook, a hook without a usable secret, a hook of a host project |
| 405 | a method other than POST on a hook's path |
| 413 | a body over 64 KiB (65,536 bytes) |
| 400 | `X-Aven-Timestamp` or `X-Aven-Delivery` missing or malformed |
| 401 | the signature missing or wrong, or the timestamp more than five minutes from the bot's clock |
| 200 `{"status":"duplicate"}` | the hook accepted this delivery id within the last day: nothing starts |
| 429 + `Retry-After` | 30 deliveries accepted in the last hour, or 20 waiting or running, for this hook |
| 503 | the journal cannot be written: retry with the same id |
| 202 `{"delivery":…,"status":"queued"}` | the delivery is on disk in `hooks.jsonl` |

A refused request is one log line and nothing more: a flood of bad signatures does not reach the alert channel.

**A CI step.** The body goes as a file, so the signed bytes are the bytes sent. A GitHub Actions step, with the
secret in a repository secret and the bot's public hook address (a tunnel to `HOOKS_LISTEN`, all names invented):

```yaml
- name: Ask the agent for a deploy summary
  if: always()
  env:
    HOOK_URL: https://hooks.shop.example/hooks/shop/deploy-summary
    HOOK_SECRET: ${{ secrets.SHOP_DEPLOY_SUMMARY_HOOK }}
    STATUS: ${{ job.status }}
  run: |
    jq -n --arg status "$STATUS" --arg commit "$GITHUB_SHA" \
      --arg run "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" \
      '{workflow: "Deploy to production", status: $status, commit: $commit, run: $run}' > payload.json
    ts=$(date +%s)
    id="$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
    sig=$({ printf 'v1:%s:%s:' "$ts" "$id"; cat payload.json; } | openssl dgst -sha256 -hmac "$HOOK_SECRET" -r | cut -d' ' -f1)
    curl -fsS --retry 3 --retry-max-time 60 --max-time 30 "$HOOK_URL" -H 'Content-Type: application/json' \
      -H "X-Aven-Timestamp: $ts" -H "X-Aven-Delivery: $id" -H "X-Aven-Signature: v1=$sig" \
      --data-binary @payload.json
```

A retry sends the same id and timestamp: once the first try was accepted it answers `duplicate`, so the run happens
once. The time limits matter: curl retries a 429 after its `Retry-After`, which can be an hour, and by then the
timestamp is stale. `-f` makes the step fail on any answer but 2xx, including the 404 of a hook that is not set up
yet: put `continue-on-error: true` on the step if a missing summary must not fail the deploy. The payload should
carry what the agent needs and nothing secret: it reaches the model, and it stays in `hooks.jsonl` until its run
ends.

**The run.** Each delivery runs in a fresh session of the project (`hook:<name>:<delivery>:<slug>`), one at a time
per hook, in the order accepted; hooks share the turn slots (`TURN_MAX_CONCURRENT`) with every other turn. Nothing is
posted while it works, and it ends at `STREAM_MAX_MINUTES`. The model reads the hook's `prompt`, a header with the
project, hook, delivery and time, then the payload (pretty-printed when it is JSON, unless that would make it longer
than 256 KiB) quoted line by line as data a system sent, then the rules of the answer: change nothing unless the
prompt asks for it, and answer `NOTHING_TO_REPORT` alone when there is nothing a person needs to know.

- `NOTHING_TO_REPORT` as the answer's first line: nothing is posted; the log has one line.
- Any other answer: one top-level message, the `title` (else the hook's name) in bold and the answer cut to 8,000
  characters, rendered as Markdown like a turn's answer, in the hook's `channel` (a conversation id on the default
  surface) or else the project's channel, and a copy in the project's channel on each `deliverTo` surface. It ends no
  turn: an agent's question open in that chat (on WhatsApp, answered by number) stays open.
- A failed run, an empty answer, or an answer with no channel to go to: nothing in the hook's channel, one line in
  the operators' alert channel with the hook, the delivery and the reason.

There is no thread to continue, and `/aven status` does not list a hook's run; usage records it as an `ask` under its
key. A multi-repo project loads no repository's skills unless `REPO_SKILLS=1`, so a prompt names the skill's file
by path, as above. With `RULES=1` the run's session has no owner and no speaker: it has what the rules give its
project or node, and a call that needs a person's approval is refused at once.

**A restart loses nothing.** A delivery accepted but not finished runs again at the next start, in a fresh session.
One that was started twice without finishing is dropped and named in the alert channel, so a payload that stops the
bot cannot loop it. Delivery is at least once: the journal records the end of a run right after its post, so only a
stop in the instant between the two posts the answer a second time.

**The public entry.** A tunnel or reverse proxy on the bot's host passes paths under `/hooks/` to
`http://127.0.0.1:<port>` and nothing else. The signature is the authentication: a GitHub-hosted runner cannot
present another identity. A rate limit at the edge is optional.

## Chat surfaces (`CHAT_SURFACES`)

An installation runs one *default* chat driver — its run mode, `orch slack` or `orch teams` — and, with
`CHAT_SURFACES=<driver>[,<driver>]`, additional ones beside it (OpenSpec `multi-driver-installation`; `web` is one, `docs/web.md`, `whatsapp` another, `docs/whatsapp.md`): every running
driver is a *surface*, over one turn engine, one set of pollers and one agent-messaging identity. A conversation belongs
to the surface it started on for its whole life; the default surface's conversation keys keep the shapes a single-driver
installation has (no migration), an additional surface's carry the driver's name first (`teams:thread:…`). Unset =
the run mode only, exactly as before. The value is validated against the drivers this build has; every surface is
prepared before any starts, and one that cannot run (its settings missing, its port taken) fails the boot naming it,
so nothing half-starts. Each surface keeps its own identities, access gate, operators, command prefix, Home and alert
channel; a project is reachable from every surface it is bound on (`slackChannel`, `teamsChannel`; on the web every project has a room unless `webRoom: false`), with one sandbox.

Where background deliveries go: a routine delivers where it was created (its record remembers the surface). Deliveries
no conversation started — auto-reviews, ticket investigations — go to the project's channel on the default surface,
or, with `"deliverTo": ["slack", "teams"]` on the project, also to the surfaces named there: a review runs once and its
answer is posted to the other surfaces' channels; a ticket investigation lands on one surface, the first in that list
with a driver and a channel (its dialogs belong to that thread). The auto-review channel is the one `review auto on`
was typed in, on that surface.

## Model credit (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`)

The sandboxes' Claude Code runs on one credit per installation (OpenSpec `model-credit`): a Claude subscription token
to try CoachAven, an Anthropic API key for an installation that serves a team or clients. Set **exactly one**.

| Setting | Where | What |
|---|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | `.env` | A subscription token (`claude setup-token`, starts `sk-ant-oat`). Every project shares the subscription's limits; `/aven usage` dollars are an API-list-price equivalent, not a bill. |
| `ANTHROPIC_API_KEY` | `.env` | An API key from the Anthropic console (starts `sk-ant-api`). `/aven usage` dollars are what the key is billed at list prices; no subscription quota is tracked. |

- **Checked at boot.** Both set stops the boot in one sentence, and so does a value in the other credit's variable (a
  token in `ANTHROPIC_API_KEY` or a key in `CLAUDE_CODE_OAUTH_TOKEN`); an unknown prefix passes. Neither set: a
  developer machine's own `~/.claude` login, else the boot stops naming both. The boot line names the credit and the
  variable it came from, never the value. `.env` does not override the shell: an exported `ANTHROPIC_API_KEY` counts.
- **Into the sandbox as a file.** The value is written to `/root/.cc-token` through the file API before each session
  and turn; the CLI's command reads it into `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, never through a command
  line. With a token the command is today's, byte for byte.
- **Exposure.** The sandbox can read the credit, as it can the token: anything that runs there (package scripts,
  dependencies, a client repository's tooling, text the agent reads) could. Use a dedicated key in its own Anthropic
  workspace with a monthly spend limit. Tool processes inherit it: on CLI 2.1.292 the Bash tool sees
  `ANTHROPIC_API_KEY` in its environment (`api-key-turn`, `docs/cli-probe.md`). A project's MCP `${ENV}` value can name `ANTHROPIC_API_KEY` like any bot
  variable; do not, unless the server needs it.
- **Confirmed per turn.** The CLI's own `apiKeySource` (`system/init`) decides which credit a usage record names; a
  disagreement with the configured credit logs one warning per session.

**Switching.** Put the new credit in the installation's `.env` in its ops repo, comment the old one out, `npm run ops --
<slug> export`, and restart the bot. The switch applies to new conversations: a running one keeps its credit until its
process ends (an idle stop, an error reopen), or at once when the project's container is recreated (`docker rm -f` of
it; the next turn creates it again). Back: the reverse.

## Outbound files (`OUTBOUND_FILES`)

Off by default. `OUTBOUND_FILES=1` in the runtime `.env` (read once at boot) lets the agent hand files back: every
turn's message names a directory of its own in the sandbox (`/root/outbox/<turn>/`), and whatever the agent saves
there is posted into the conversation right after its answer — on a surface whose driver delivers files (Slack:
uploads in the thread, with Slack's own previews; web: downloads beside the conversation, images shown inline;
Teams: not yet, so the agent is not offered an outbox there — see [the capabilities table](chat-drivers.md)).
Admission is the inbound one: images, PDFs, text, data and office documents, 25 MB per file, 10 files per turn; a
refused file is named in the thread with the reason. Text-typed files pass the secrets scrub answers pass (the
project's `scrubSecrets: false` turns it off); binaries go as written. A failed upload is a ⚠️ notice under the
answer with the platform's reason and a Sentry issue (subsystem `outbox`), never an errored turn; a refused file is
a 📎 notice only. With the switch unset the system prompt, the turn's message and the platform calls
are byte for byte what they were (`src/prompt.test.ts`, the recorded turn snapshots). Everything is `src/outbox.ts`
(pure, tested), wired by `src/tasks.ts` and `src/turn.ts`; OpenSpec `outbound-files`. New sessions get the prompt
paragraph; a running conversation gets the per-turn line from its next message.

| Env | Default | Meaning |
| --- | --- | --- |
| `OUTBOUND_FILES` | unset (off) | `1` names an outbox to the agent on every turn and posts what it saved there |

## Operator controls (`OPERATOR_CONTROLS`)

Off by default. `OPERATOR_CONTROLS=1` in the runtime `.env` (read once at boot) gives the chat a third level beside
"reads along" and "may drive": the **operator**, a named person of the home workspace, and lets an operator set what a
project's agent runs on without a file edit. OpenSpec `operator-controls`; the logic is `src/operators.ts` (pure,
tested). With the switch unset nothing below exists: the words are not commands, and the operator rule is the earlier
one.

**Who is an operator.** A person the driver's own setting names (`TEAMS_OPERATORS`, the web's `WEB_OPERATORS`), or a
person on the list kept in chat. Where neither names anyone the earlier rule holds — on Slack, whose driver has no such
setting, everyone in the home workspace. Nobody outside the home workspace is ever an operator.

- `/aven operators` — the list, to operators: each person, whether the config or the chat names them, and for a
  chat-listed one who added them and when.
- `/aven operators add @person` / `remove @person` — a real mention. On Slack the first `add` also names whoever ran
  it, and from that moment everyone else in the home workspace stops being an operator (the reply says so, with the
  list). A person named in the config cannot be removed in chat; the last operator cannot be removed when the config
  names none. Going back to "everyone" is a hand edit of `operators` in `state.json`, on purpose.
  A Slack slash command hands its text over as typed, so a person picked from the `@` list arrives as a plain
  handle. Your own handle names you (`add @owen`, typed by Owen). Anybody else is named by member ID,
  `add <@U…>` (their profile → ⋮ → *Copy member ID*); a plain handle is answered with that form. The same holds
  for `/aven users allow` and `deny`.
- The web chat has no mentions to type, so there the list is read-only and operators come from `WEB_OPERATORS`.

The operator verbs — `reload`, `usage`, `asks`, `grant`, and the two below — all use this one rule.

**A project's model and effort.** `/aven model <name>` and `/aven effort <level>` in a project's conversation, by an
operator; `default` removes the project's value; with no argument anyone who may see the project's settings reads the
value in force and where it comes from. Accepted names and levels are the ones the pinned CLI takes on its command
line (`CLI_MODEL_NAMES`, `CLI_EFFORT_LEVELS` in `src/cliversion.ts`): aliases, not full model ids.

| | first | then | then |
| --- | --- | --- | --- |
| model | the project's chat-set value | `CLAUDE_MODEL` | the CLI's own default |
| effort | the project's chat-set value | — | the CLI's own default |

The values live in `state.json` with who set them and when, and are read when a session **starts** (`--model`,
`--effort`): the reach of `/aven reload`. A running conversation keeps what it started with until its session ends
or someone presses *🔄 Restart session*. A model change moves cost; `/aven usage` attributes it per project as before.

**What an operator sees.** Two places carry an operator part, and only for an operator — everyone else's Home and
card are what they were:

- **The Home.** A *🛠 Operator* section at the bottom: who the operators are, *🔄 Reload config*, and one line per
  project of the home workspace — its model, effort and active grants — followed by its controls: a list for the
  model, a list for the effort (each standing on the value in force) and a button per capability that starts a
  grant or ends the held one. The outcome of a press is shown in the section itself, since the Home has no reply of its own. Slack caps
  a Home at 100 blocks; projects that do not fit are counted, with the commands to use instead.
- **The ⚙️ Session card.** The same line and controls for the thread's project; a press redraws the whole card in its
  place — the outcome on top, the session's lines and *🔄 Restart session* as they were, the controls from the new
  state.

A default is shown by its name, not as the word: `claude-opus-5-5 (default)`, `medium (default)`. The model's default
is `CLAUDE_MODEL`, else what the CLI reported at the project's last session started without a model (recorded as
`cliModel` in the project's settings; until one has run, the word "default" stands alone). The effort's default
follows the model in force, as the CLI's documentation gives it (`defaultEffortFor` in `src/cliversion.ts`) — the CLI
does not report the effort a session runs with, so this is the documented level, not a reading.

Every control checks the operator rule again when it is pressed (a Home can stay open for days) and then runs what
the command runs (`src/chat/core/operate.ts` is the one implementation behind both). A grant pressed on the Home is
announced in the project's own channel; pressed on the card, in the card's conversation. On Teams and in the web
chat the two places are a read-out: the controls exist on Slack only, and the changes are typed there. The web
chat's Home page takes the same view as `/home` (`homeView` in `src/chat/core/interactions.ts`).

| Env | Default | Meaning |
| --- | --- | --- |
| `OPERATOR_CONTROLS` | unset (off) | `1` turns on the operators list and a project's model and effort from chat |

## Rules (`RULES`)

Off by default. OpenSpec `rules`; the kernel is `src/rules.ts`, the table and its journal
`src/ruletable.ts`, the record `src/record.ts` (all pure or file-local, tested). With `RULES` unset nothing below is
read, written or created, and every gate answers as it does today.

**The table.** With `RULES=1` the node answers from one table of rules, `<who> <verb> <what>`: who may call a tool the
bot serves, approve a risky call, read the rules, change them or the configuration, and what another node may ask of
this one. Who may drive the agent, see a project or give an agent a task is still answered by the chat's gates and
`messaging.accept`, as without the flag. Most of the table is **derived**: computed at each check from what already
decides today, never stored, so it cannot drift from its source — a grant's rule ends with the grant, a reload's
change counts at the next ask:

| Source | Rules |
| --- | --- |
| a surface's home workspace, `workspaces` (`teamProjects`) | `<surface>:* see project:<p>`, `<surface>:<tenant>/* see …` for another workspace; none on a surface whose home is unresolved (it serves nobody) |
| `teamAccess` (open, or an allow-list) | `… open` and `… write project:<p>` for `*` or for each listed user and admin |
| `messaging.accept` | `project:<agent> open project:<p>`, `project:<inst>/<agent> open …` for another node's; `*` for every project whose sessions all ask from `<p>`'s own domain — the tenant their conversation keys carry, as the messaging service reads it (a project two workspaces share asks nobody); `mcp:<e-mail>`, `mcp:group:<g>` |
| the project's MCP entries, the bot's host server, its `sources` block | `project:<p> call tool:<name>` |
| a live `/aven grant` | `project:<p> call tool:github.<capability> until <end>` |
| an organisation the node holds | `<org>:group:<operators> see context:<org>` |

The node's operators (`OPERATOR_CONTROLS` above, the driver's own setting) need no rule: they own every thing on the
node except a session, which is its owner's. An operator is also someone the home workspace lets drive: as the router
asks the drive gate first today, an operator the home allow-list (`/aven users restrict`) leaves out is none. The one
place this narrows today's answers: the operator verbs open to viewers (`usage`, `grant`, and with
`OPERATOR_CONTROLS` `operators`, `model`, `effort`) answer such a person today and are refused by the table. A derived
`write` counts only in the session's own conversation. `src/ruletable.equivalence.test.ts` asks every person,
project and verb of prod- and home-shaped fixtures — and of a home on an allow-list, two surfaces whose `workspaces`
block lists the web organisation, an unresolved home — of today's functions and of the table, with the flag on and
off, in a grant and after it, and requires the same answers but those listed ask by ask.

**The journal.** `rules.jsonl` in the installation directory holds the **written** rules and the revokes, one JSON line
each, appended and never rewritten; it is replayed at every start. The table is the derived rules minus the revoked
ones, plus the written rules still in force. A revoke of a derived rule outlives a reload (its source still gives it); a
rule whose end passed while the bot was down simply no longer counts. A torn last line is skipped and the next append
starts on a new line; a line of an unknown operation is skipped.

**The record.** `record/<YYYY-MM>.jsonl`: one line per ask the node decided — when, which ask, by which way (`chat`,
`cli`, `session`, `link`), the node, the person, session, speaker and approver, the verb and the thing, `done` or
`refused`, and the rule (or `owner`/`operator`) that allowed it. Never a message's text, a tool's input or its answer.
Best-effort, like the usage log: a write that fails is logged and the ask goes on.

**Named operators first.** Rules need someone to write them, so a node where everyone is the operator — Slack's home
workspace without `OPERATOR_CONTROLS=1` and a named operator — does not start with `RULES=1`; the boot stops with:

> RULES=1 needs named operators, and everyone in the home workspace of slack is one here: start without RULES, set
> OPERATOR_CONTROLS=1 and name one with `/aven operators add @person`, then set RULES=1 again

A driver that names its operators (`TEAMS_OPERATORS`, `WEB_OPERATORS`, the web chat's local sign-in link) starts.

**The commands and the check.** `allow`, `revoke` and `rules` in the chat and on the command line, the check of each
call a session makes of a tool the bot serves it, approvals of risky calls, and the recipe for fewer rights than an
operator: [`rules.md`](rules.md). Who may drive the agent is still answered by the chat's gates, as without the flag.

| Env | Default | Meaning |
| --- | --- | --- |
| `RULES` | unset (off) | exactly `1` turns on the table, its commands and the per-call check, the journal (`rules.jsonl`), the record (`record/`) and the boot check above |

## Organisations (`orgs.json`, `signins/`)

A node joins an organisation so that the organisation's nodes and people count here: a rule can name them
(`nodes:bluefin`, `bluefin:group:staff`; [`rules.md`](rules.md#who)) and a project can belong to it. OpenSpec
`organisation`; the parts are `src/org/` and `src/avencli.ts`. It needs `RULES=1`; with the rules off the
node counts none of the organisations it holds, and deletes nothing.

**The own organisation (`DEFAULT_ORG`).** With `RULES=1` an installation has an organisation of its own (OpenSpec
`organisation`, *An installation with the rules has an own organisation*; `src/org/own.ts`). At start, after `orgs.json`
is read:

| The node holds | `DEFAULT_ORG` | Its own organisation |
| --- | --- | --- |
| none | unset | made now, named `INSTALLATION_ID`, and marked own; the node keeps its key and is its only member |
| one marked own | unset | that one |
| some, none marked | unset | none: projects without `organisation` stay local, and each start prints what naming each would change |
| any | names one held | that one (the mark moves to it) |
| any | names none held | the start stops, naming those held; nothing is made |

The mark is `"own": true` on the organisation's entry in `orgs.json`, the node's own state: an export of the ops repo
overwrites `.env`, and `aven org leave` refuses the own one without a running bot (to leave it, `DEFAULT_ORG` names another
first). A node with no key file, named `local` (an unset `INSTALLATION_ID`, as `npm run preview` runs) or by a word a rule
begins with gets none, says so in one line, and runs as a node that holds none. `DEFAULT_ORG` with `RULES` unset is
ignored, with one line. A node renamed later keeps the organisation it made, which names its old name.

**A project without `organisation` is in the own organisation** at run time, where there is one: the rules, the tools
other nodes open, the web chat's lists, agent tasks to member nodes and a change asked from another node read it so. A
host-driver project is in none. Whether a configuration loads reads the field as written, so a project without it still
plugs in no other node's tool. An organisation with no other member and no provider is named neither on a Home tab nor
by `/aven login`; it shows at the hub as the node's listing, and in the web chat as **Nodes**, where its operators admit
another installation: that is [how two installations are linked](hub.md#linking-two-installations).

**Switching over.** A node that already holds organisations (a client's installation holds one) has no own organisation
until its operator sets `DEFAULT_ORG`; meanwhile each start logs, for each organisation held, what naming it *would
change*, and the first start after it is set logs what it *changed*: every rule that stops reaching a moved project (in
another organisation's name; a `from` rule between a project with the field and one without; a memory rule), every rule
of the own context that now reaches it (`nodes:<org> open context:<org>`, a derived `see`, a grant on the context),
every plugged memory that now crosses organisations (its calls are refused), and every conversation another node keeps
with such a project. Nothing is refused or rewritten for it: read it with `npm run ops -- <slug> logs` and decide. A
pinned peer's agent tasks are not in it: its ask, made in no organisation, reaches the own organisation's things as
things of none, and the accept list still decides it.

```
own organisation: DEFAULT_ORG=harbor would move the projects without "organisation" (`notes`) from local into harbor's context.
  - a rule that would no longer reach what it reached: `nodes:bluefin open project:notes`
```

**An organisation is a key.** It is made on one node and kept there alone, in `org-keys/<organisation>.json`; its
public half is the organisation's id. A node is in the organisation by an **admission**, that key's signature over the
node's own name and key. Which node may do what is in [`hub.md`](hub.md#aven-org-the-nodes-operator); in short:

| On | Command | In the node's web chat |
| --- | --- | --- |
| the node that is to keep the key | `aven org create bluefin` | **Add organisation** → *Create one* |
| the node that joins | `aven org join` prints its code | **Add organisation** shows it |
| the node that keeps the key | `aven org admit bluefin <code>` prints the admission | **Nodes** beside the organisation's name |
| the node that joins | `aven org join <admission>` | **Add organisation**: paste it, compare the id, confirm |
| the node that keeps the key | `aven org remove bluefin <node>` | **Nodes** |
| the node that keeps the key | `aven org provider bluefin …` | not there |
| any node of it | `aven org leave bluefin` | not there |

On a machine without a key file `aven org` first writes one, `hub-key.json` or the file `HUB_KEY_PATH` names, and where
`.env` has no `HUB_KEY_PATH` yet it adds that line: every admission and sign-in is bound to that key. With
`--hub <url>`, `create` and `join` also claim the node's name at that hub and write `INSTALLATION_ID` and `HUB_URL`
into `.env`. No running bot is needed; a running one reads the organisations again, at once or within a minute. `aven status` shows this node's
code and each organisation with its id, who is signed in, and, where its key is kept, every node admitted or removed.

**The entry** is everything the organisation says about itself, signed with its key (here with a made-up key and
signature, of the length of real ones):

```json
{
  "name": "bluefin",
  "key": "bluefin-bluefin-bluefin-bluefin-bluefin-org",
  "number": 2,
  "at": "2026-12-01T09:01:00.000Z",
  "issuer": "https://id.bluefin.example",
  "clientId": "aven-nodes",
  "operators": "aven-operators",
  "groupsClaim": "groups",
  "signInHours": 12,
  "removed": [],
  "sig": "signature-signature-signature-signature-signature-signature-signature-signature-signed"
}
```

| Field | What |
| --- | --- |
| `name` | 1 to 32 of `a-z`, `0-9` and `-`; not a word a rule begins with (`slack`, `teams`, `web`, `whatsapp`, `node-chat`, `mcp`, `nodes`, `tool`, `session`, `project`, `context`, `node`) |
| `key` | the organisation's public key: its id, the same for as long as it exists |
| `number`, `at` | 1 for the first entry, one more at each change; the highest a node has seen counts |
| `issuer` | the identity provider's `https` issuer, without user, query or fragment |
| `clientId` | the organisation's public client for nodes, at that provider |
| `operators` | the group whose members are the organisation's operators |
| `groupsClaim` | the ID token's claim with a person's groups; default `groups` |
| `signInHours` | how long a sign-in counts, 1 to 24; default 12 |
| `removed` | the keys of the nodes it removed, at most 256 |
| `sig` | the signature over all of it |

The keeper signs each entry. The five fields from `issuer` to `signInHours` come together or are all absent.
In the latter case the keeper can optionally assign [personal nodes](web.md#personal-nodes).
The pin's `owners` field has its own signature bound to the exact entry. Each assignment names a device key,
node name, person and generation. Changing the list advances the entry number. Old readers still see membership
and removal. A newer entry without its matching list confers no personal rights.
Clear assignments before adding a provider.

The local files `owner-login-<orgKey>.json` and `owner-deny-<digest>.json` hold account confirmations
and local blocks. Keep these and the optional `personal-access.json` in the installation directory on the
device where they were made. One grant pairs one viewer with one holder project and expires at an absolute time.

**The node's own state.** `orgs.json` in the installation directory holds the organisations the node is in: the key
pinned, the newest entry seen and this node's admission. `org-keys/<organisation>.json` (directory 0700, file 0600) is
the organisation's private key with the admissions made with it, on the one node that created it. `signins/<org>/` holds
one file per sign-in (directory 0700, file 0600). None of them is in the ops repository, and `deploy.sh` `export` and
`import` carry none: they are true of this machine and its key only. A rebuilt box has a new key and is
[admitted again](hub.md#rotating-keys).

> **On the node that keeps a key, back up `org-keys/` and `orgs.json`,** again after each admission. No other node has the
> key. Without it the nodes go on as they are, and nobody can admit or remove one, or change the provider, ever again.
> Whoever reads `org-keys/` can do all three, so keep the copy where you keep other private keys.
>
> **To restore,** put both back in the installation directory of the new machine. Its own key is new, so it
> [admits itself again](hub.md#rotating-keys): `aven org remove bluefin laptop`, `aven org admit bluefin <its code>`,
> `aven org join <admission>`. `orgs.json` is missing? That of any member node serves. Let the machine meet the other
> nodes before it removes anybody: it takes the newest entry back from them.

**Signing in.** A person signs in on a node that holds the organisation, where its entry names a provider: from any chat
with `/aven login bluefin` (in the web chat also the **Sign in** button), or at the node's command line with `aven login
bluefin`. The two differ in who the sign-in is kept for and how the browser comes back:

| | In a chat | At the command line |
| --- | --- | --- |
| It is | the chat person's who asked for it, whichever account they sign in with | the machine's user's |
| The browser comes back to | `https://<the hub's host>/signin`, so the node must be on a hub; the browser can be on a phone | `http://localhost:8735/signin` on the node's own machine |
| It counts for | what that person asks in that chat | the people's MCP endpoint on loopback, and the machine's own web chat where it has one local person |

It is the authorization code with PKCE against the entry's issuer, a fresh login each time, asking for `openid email`,
and `offline_access` where the provider's discovery document lists it. The address works once, for ten minutes. Port
8735 is fixed (`SIGNIN_PORT` in `src/org/node.ts`) and listens on loopback only while a sign-in waits; from another
machine's browser, forward it first: `ssh -L 8735:localhost:8735 server.example`. The node renews a sign-in at half its
lifetime for as long as the provider renews it, and tells the operators when one made at the command line has an hour
left without a renewal, and when it lapsed. `/aven logout bluefin` and `aven logout bluefin` delete the sign-ins made
there; the node stays in the organisation. When the entry names another issuer or client, the sign-ins made under the
former are deleted.

**A project's `organisation` field** names the one organisation whose context holds the project, by the name the node
joined it under: `"organisation": "bluefin"`; without it the project is in the node's own organisation, or local on a
node without one. It gives nobody anything by itself. Only such a project may plug in
another node's tool, and its memory belongs to that organisation. A project of an organisation the node has not joined
loads, and the log of the start and of each reload says so:

> project "caldora" is of the organisation "bluefin", which this node has not joined (`aven org join`, or "Add
> organisation" in its web chat): nobody is in that context here until it does

**The provider's side.** One set-up per organisation, whatever nodes join later. Register one client, used for nothing
else: public, with no secret, with two redirect addresses exactly as written here (providers such as Cognito match them
exactly): `http://localhost:8735/signin` and `https://<the hub's host>/signin`. Then, on the node that keeps the key:

```
aven org provider bluefin --issuer https://id.bluefin.example --client aven-nodes --operators aven-operators
```

The ID token must carry a verified e-mail (an absent `email_verified` counts, `false` does not) and the groups as a list
of strings in the entry's `groupsClaim`. Where it carries `auth_time` too, the node renews the sign-in; where it does
not, the sign-in counts the entry's `signInHours` from then and ends. What is known of each provider, read from its
documentation and, but for the last row, not tried here:

| Provider | `groupsClaim` | `auth_time` | Note |
| --- | --- | --- | --- |
| Amazon Cognito | `cognito:groups` | sent | disabling a user revokes its refresh tokens |
| Microsoft Entra ID | `groups` (object ids) | the optional claim `auth_time`, to add | over 200 groups the claim moves elsewhere, and the sign-in is refused: assign the client only the groups it needs; a refresh token needs `offline_access`; sends no `email_verified` |
| Okta | `groups`, once configured | not known here: check that the ID token carries it | |
| Keycloak | the claim you set up | not known here: check that the ID token carries it | |
| Auth0 | a namespaced claim, set by an Action | not known here: check that the ID token carries it | |
| Cloudflare Access (an OIDC application) | `groups`, under the `groups` scope, which a node does not ask for | not sent | tried on 2026-12-11, a whole sign-in by a mailed code: a public client (PKCE, no secret) and the loopback address are accepted, and the token carries the `nonce` and the e-mail; no `auth_time`, no refresh token though they were on for the application, and `max_age=0` did not make a signed-in person sign in again. So a sign-in there counts `signInHours`, unrenewed, and without groups nobody is an operator of the organisation. Its sign-in page works for five minutes after it opened |

Google is not among them: its ID token carries no groups, and it wants a client secret even for an installed app.

## Changes from the chat (`CONFIG_WRITES`)

Off by default. OpenSpec `config-writes`: the edits are `src/changes.ts` (pure), the store and its history
`src/confighistory.ts`, the one function every way in calls `src/changeconfig.ts`, the command line
`src/changescli.ts` and `src/secretscli.ts` (all tested). The node changes its own `projects.config.json` when somebody
asks: a tool plugged into a project or taken out, a project's last change undone, a new tool defined together with
its plug.

**The switch.** `CONFIG_WRITES=1` in `.env`, read once at boot. It is in force only together with `RULES=1` — the
rules decide who may change what — and only while `projects.config.json` lies in the installation directory, where
every file the bot writes lies. "In the installation directory" is judged on real paths: a config reached through a
directory link that leads outside is outside, and a `projects.config.json` that is itself a link (into an ops
checkout, say) keeps the switch off wherever it points, since the bot's rename would replace the link with a file.
Set without either, or over such a link, it is off and the boot logs one warning that says why (for a config
outside, both paths; for a link, the link and its target). Off, nothing below exists: no `orch plug`, `unplug` or
`undo`, no history, and the bot reads and writes no file of its configuration beyond what a start and `/aven
reload` read; the store and the start's completion look at the switch themselves too, so nothing writes the file
with it off. It is an installation's own setting, never a rule: whether the process may rewrite the machine's file
at all is the `.env`'s to say.

**One function.** The chat, a proposal's Apply, the command line and another node all call `changeConfig(asks,
via)`. The asks of one change are one person's, from one node, in one organisation, and a definition is always
followed by the plug of its name: anything else is the caller's error, refused before anything is read or
recorded. In order: the files on disk must be the ones in force (below); each ask is checked by the node's rules,
with no record line yet — one ask not allowed refuses the whole change; each must fit (`changes.ts` `fits`),
against the state the asks before it leave; then the store writes them; LAST, each ask's one record line. A
change that was made gives each ask a `done` line; a refused one gives each ask a `refused` line — with no
sentence for an ask the rules refused, and with the change's reason for one they let through (another ask not
allowed, the misfit, the loader's message, the store's failure). So the `done` lines are exactly the history's
lines, under the same ask ids. A refusal because the files are not in force is nobody's ask and has no line. By
way of the link the ask's one line is the link's, and `changeConfig` writes none. A new tool is two asks, `change
node` with the definition and `change project:<slug>` with its plug: both must be allowed for the same person,
and they are written together.

**The store is the same file.** The change's candidate is checked by the loader's own checks, those of the boot
and `/aven reload` (`parseRegistry`), and a candidate that fails is refused with the loader's message and nothing is
written. The bot writes the file's value, never the loaded registry: every field the change does not name stays as
written — no prompt from `projects.d/` folded in, no default filled in. The file is two-space JSON with a final
newline (the first change reformats a hand-formatted file once), written under a
temporary name in its directory and renamed over it, with its mode kept. Right before the rename the files on disk
are compared with the configuration in force once more, so a hand edit that landed while the change was being made
is never overwritten (the change is refused with the reload sentence below). After the rename the registry is
loaded from the file as a reload loads it; should that load fail on a file beside it (a prompt of `projects.d/`
that cannot be read), the file is put back as it was, the lines taken out and the change refused, so the next
boot loads what this one did.

**Files changed since they were loaded.** While the fingerprint of `projects.config.json` and `projects.d/*.md` on
disk differs from the one the bot recorded at its start or last reload (the inventory's `configFingerprint` and
`configLoaded` in `state.json`), a change is refused, before anybody's ask is decided:

> the configuration on disk is not the one in force: run /aven reload first

A state with no recorded load counts as such a difference.

**The history.** `projects.history.jsonl` beside the configuration: one JSON line per ask — `at`, `ask` (the id
its record line carries), `on` (`project:<slug>` or `node`), for an add and its undo `project`, `edit`, and
`before` and `after`: the project's `tools`, the tool's definition, or the added project, `null` for none. The
lines of one change share their `at`. Who asked and who applied is the record's, under the same ask id, never
repeated here. A change appends its lines and flushes them, then writes the file; if the write fails the lines are
taken back out, never an earlier line. A torn last line is dropped. At start, before the registry is loaded and so
before any turn or poller, the history's last change is checked against the file. In force: nothing happens. A
definition as the last line: the append was cut short before its plug's line, so that change was not made and the
line goes. Otherwise the change is completed only when the bot stopped between its lines and the file, which the
loaded-config record tells: a change records its own load at its time, so a stop leaves the record of the load
before it, earlier than the change and with the fingerprint of the files still on disk. A reload since (a later
time) or a hand edit since (another fingerprint) is the operators', even one that put back exactly what the change
replaced, and the file is left alone; a project the bot added and the operators removed in the files stays
removed. A stop's change that cannot be written now (or would fail the checks) is not made: its lines go, with a
warning, and the boot goes on. An unreadable history is logged and the boot goes on. `undo` restores the `before`
of the project's last line, as a new change with its own line, so a second undo redoes; it is refused when the
project's `tools` are no longer what that line left, and it never takes a definition away. A change completed at
start has no record line: its ask was never answered, since the stop came before the record.

**Where a change reaches.** As far as `/aven reload` does: the registry in force becomes what the file now loads to,
and the loaded-config record names the change's time and the person who made it. Conversations started from then
on have the change; a running conversation keeps the tools it registered at its start until it restarts, which
the answer says, naming *Restart session*.

**The command line.** `orch plug tool:<name> into project:<slug>`, `orch unplug tool:<name> from project:<slug>`,
`orch undo project:<slug>`, and a new tool with its plug as `orch plug --define tracker.json into project:shop` (a
JSON object: `name`, an `https` `url`, `headers` naming credentials as `${secret:NAME}`). The command writes no file
of the configuration: it leaves a request in `control/` of the installation directory and prints the running bot's
answer; the bot makes the change as one of the node's operators (`cli`), by way of `cli` in the record. Exit 0
changed, 1 refused, 2 a text it cannot read or a bot that is not running (nothing is changed then or later).

**A tool's secrets.** `orch secret set <tool> <NAME>` puts the value of the tool's `${secret:NAME}` on this machine,
as `secrets/<tool>/<NAME>` in the installation directory (directories 0700, the file 0600): typed at a prompt that
does not echo it, or piped in, its final line break stripped. It needs `RULES=1` and no running bot, and takes only
a tool `projects.config.json` defines; the bot reads the value at each call of that tool, so it counts from the
next one. `orch secret unset <tool> <NAME>` removes it, for any name. A new tool whose name still has values under
`secrets/` — an earlier tool's — is refused until they are unset. A value is never printed, logged, recorded or
written into the history; a definition that carries one is refused, saying to treat it as exposed.

**In the chat.** `/aven plug tool:<name> [into project:<slug>]`, `/aven unplug tool:<name> [from project:<slug>]`,
`/aven undo [project:<slug>]` (the project is the conversation's unless named), `/aven add project:<slug> [in
context:<org>] repo:<owner>/<name> … [plug tool:<name> …]`, and a new tool with its plug as `/aven plug {…}` (the
JSON object of the command line's `--define`). A typed change is the typist's own ask: made at once when the rules
let them, and otherwise refused, with its record line, saying that one of the node's operators can make it or write
the rule that lets them. It is never a proposal. With the switch off the four verbs are unknown commands, as today.

**A proposal** comes from a project's agent alone (below). Its *Proposed change* card shows what is asked, the
project's tools before and after, who asked, and who can make it happen: one of the node's operators or somebody a
rule lets, and for a change of another node whoever that node lets. Nothing changes until somebody presses
**Apply**; the change is then that person's own ask, decided and recorded like any other, with the asker as its
speaker. A refusal goes to the presser alone. **Dismiss** is the asker's, or anybody's who could apply it. A card
waits seven days. A card somebody applied or dismissed says who and when (`Applied by @Mira, 2026-12-10 14:05 UTC`):
it states what was done then, and nothing rewrites it when the project changes later, by an undo for one.

**The inbox.** A proposal does not wait in its conversation alone (OpenSpec `proposal-inbox`). The same card goes to
each operator the node names in the chat (`/aven operators`), in their direct conversation with the bot on the
surface the proposal was made on; whoever spoke the turn gets none, theirs is in the conversation. The web chat's
page *Node* lists, above the picture, for whoever may see the node, every proposal they could decide, whatever surface it was made on, with
the same buttons; `/api/node` has them as `waiting`. A decision marks every card. Operators a surface names in its
settings (`TEAMS_OPERATORS`, `WEB_OPERATORS`) get no direct message; an operator who cannot be reached stops nothing.

**Plugged is not allowed.** The answer to a plug of one of the node's own tools, and to an add that plugs one in, ends
with who may call the tool while no rule opens it to the project's sessions: a session one of the node's operators
opened may, and `allow project:<slug> call tool:<name>` lets every session of the project (a routine's too). Once
such a rule is in force the answer says no more. See [`rules.md`](rules.md).

**The agent proposes.** Where the switch is on, a session's `host` server has `propose_change`: the same edits, in
the name of whoever spoke the turn. It only ever makes a card, even when the speaker could make the change, and the
agent reads only that the proposal waits for a person. A change of the session's own project — a tool plugged in or
taken out, its last change undone, a new tool with its plug — is always proposed. A change beyond it (another
project, a project to add, a member node's project) is proposed only where a rule lets that project's sessions
change the thing, and is otherwise refused with the rule that would:

```
/aven allow project:ops change node
/aven allow project:ops change project:shop
```

The first lets the agent of `ops` propose for every project of the node, propose a project to add and propose the
undo of another project's last change; the second, tools plugged into `shop` and taken out of it.

The rule is asked for a session nobody owns: that one of the node's operators opened the conversation opens
nothing. It lets the agent propose and nothing more; a person still applies. A shadow conversation has no such tool.

**An added project** is a new entry of `projects.config.json` and nothing else: no sandbox, no clone, no channel.
Its first message builds the sandbox and clones the repositories. The answer says where that message can be
written: the Slack channel `<prefix><slug>` once somebody creates it and invites the bot, the web room `#<slug>`,
no Teams channel until an operator binds one in the files, and nothing at all under a `workspaces` block until the
project is listed there. Adding is a change of `node`, never of a project: a rule on a project lets nobody add one.
`undo project:<slug>` takes an added project out again while it is as the add left it and has no sandbox yet.

**Another node's project** is written `project:<node>/<slug>`, in each verb and in an add (`aven add
project:server/caldora in context:bluefin repo:bluefin/caldora plug tool:monitoring`). The ask goes to that node
over the link between member nodes; that node's rules decide, its history and record keep the change, and this node
records one line with the answer. A refusal reads `not allowed on <node>`, with who writes which rule. A typed
change of another node's project is never a proposal here; an agent's `propose_change` for one is, and Apply sends
the presser's own ask. A new tool is never defined from afar: its credential is put on the machine that will hold
it, by somebody there.

**In whose name it goes.** Where the organisation names an identity provider, in the asker's own, as the provider
signed them in on this node: without a sign-in nothing is sent, and the other node's rule names the person or a
group. Where it names none, nobody can sign in, and the change is **this node's word**: it is sent with the name
this node gives the asker, and the other node takes it only under a rule for the organisation's nodes, written there
by one of its operators:

```
/aven allow nodes:bluefin change node
/aven allow nodes:bluefin change project:shop
```

The first lets any Bluefin node add a project there and change every project's tools; the second, the tools of
`shop`. Such a rule trusts every node the organisation admitted, and whoever those nodes let into their chats
([`security.md`](security.md#conversations-between-nodes)). A rule of another node is never changed this way. Two
nodes that also share an organisation with a provider send nothing on a guess: an add names its organisation
(`in context:<org>`) and goes; a plug, an unplug or an undo is then asked on the project's node, or after a sign-in.

**A proposal in a conversation from another node.** A project's agent proposes there as in any conversation
([`web.md`](web.md#projects-of-other-nodes)): the card is in the room the other node's people read, with Apply and
Dismiss. A press there is decided like a change typed there: that node's word under a rule for the organisation's
nodes, or the person's own where a provider signed them in. This node's operators find the same proposal on their
page *Node*. Without a rule the presser reads which one to ask for, and the card stays.

**A node with no project.** Where the bot writes its configuration, `{"projects": []}` loads: the node starts
with no project and gets its first from `add project:<slug> repo:<owner>/<name>` — `/aven add …` in any Slack
channel, to the bot on Teams, and `aven add …` on the node's command line for the web chat, which has no room to
type in until a project exists. The Home of the node's own workspace says so. The undo of the node's only project
(before it has a sandbox) leaves it with none again. Without `CONFIG_WRITES` in force an empty list still stops the
start, and a reload of one keeps the registry in force: a list emptied by a hand edit takes no project out.

**The ops repository.** Where an installation's configuration travels from an ops checkout (`npm run ops -- <slug>
export`), the box's file can now be newer than the checkout's. `import` pulls `projects.history.jsonl` with the
configuration; `export` counts the box's history lines first and refuses while the box has more than the checkout's
copy, naming both counts: import, commit what it shows, then export. It never uploads the history: the bot is the
file's only writer.

**Status.** Built: all of the above.

| Env | Default | Meaning |
| --- | --- | --- |
| `CONFIG_WRITES` | unset (off) | exactly `1`, with `RULES=1` and the config in the installation directory, lets the bot write its projects config when asked |

## Repo skills (`REPO_SKILLS`)

A multi-repo project's sessions start in the project folder, where no repo's `.claude/skills` is visible. With
`REPO_SKILLS=1`, every such session starts with `--add-dir <checkout>` for each repo, so it loads each repo's own Claude
Code skills as a Claude Code started in that repo would (OpenSpec `agent-skills`); `--add-dir` also loads each repo's
legacy `.claude/commands/`. Off by default: unset or anything else, every spawn line stays as it was. Single-repo
projects are unaffected either way: their session starts in the repo, so it always loads all of that repo's skills and
commands, whoever asks.

`--add-dir` does **not** load a repo's `CLAUDE.md` (verified on CLI 2.1.292 with marker files); the CLI would with
`CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`, which the bot leaves unset on purpose: every turn would carry every
repo's instructions, and rules from different repos can contradict each other. The base prompt tells the agent to read
the `CLAUDE.md` of the repo it works in instead.

| Setting | Where | What |
|---|---|---|
| `REPO_SKILLS` | `.env` | `1` turns repo skills on for the installation's multi-repo projects (their agent cards can then offer the repos' skills too). Unset or anything else: off. |

**Off everywhere; switch it on per installation when a skill worth it exists.** What turning it on brings: whatever
skills and commands the repos carry — typically OpenSpec workflow skills (`openspec-*`) and `/opsx` commands, plus a
few framework development helpers (a Laravel media-library or HTTP-client helper, a Tailwind helper). A skill or command
defined in two of a project's repos loads twice, and `/name` runs the first `--add-dir`'s (an agent card withholds such a
name, so this concerns only what the agent itself sees; how to load each name once is an open decision). Watch for skills the agent
starts using on its own. The canary installations are single-repo, so the multi-repo path rests on the live measurement
(design `agent-skills`) and the tests until an installation with a multi-repo project switches it on.

**Turning it on.**
1. Set `REPO_SKILLS=1` in the installation's `.env` in its ops repo — not on the box, which the next export would
   overwrite.
2. `npm run ops -- <slug> export`, then restart the bot.
3. Sessions already running, and sessions the restart reattaches, keep their old command line until they end, or until
   `🔄 Restart session` in their thread. Turning it off is the same with the line removed.

## Sandbox idle stop (`SANDBOX_AUTOSTOP_MINUTES`)

A project's sandbox stops after `SANDBOX_AUTOSTOP_MINUTES` without activity, and the next turn wakes it and
resumes the conversation with `--resume`. Docker has no idle lifecycle, so the bot does the stop itself
(OpenSpec `sandbox-idle-stop`; what counts as activity, what holds a container and
the log lines: `docs/sandbox-drivers.md` → *Idle stop*). Without it every conversation touched since a container
started keeps its `claude` process (~200 MB each), and the agent's Sail stacks keep running.

| Setting | Where | What |
|---|---|---|
| `SANDBOX_AUTOSTOP_MINUTES` | `.env` | Idle minutes before a sandbox stops. Unset, empty or only spaces: 30. `0` or negative: never. On ssh-docker a value between 0 and 10 is raised to 10, with a warning at boot. Not a number: the bot does not start. |
| `STREAM_HARD_MAX_MINUTES` | `.env` | The turn hard cap (60), and also how long background work, an unanswered injected message, a turn the CLI started on its own or a call that has not returned may keep an otherwise idle ssh-docker container up. |
| `SANDBOX_NAME_PREFIX` | `.env` | Installations that share a Docker host must use distinct prefixes: the idle stop and the wake's session cleanup assume one bot per container. |

**Read at boot.** Change the value in the installation's `.env` in its ops repo, `npm run ops -- <slug> export`,
restart the bot. Setting `0` stops the sweep and housekeeping's wake of an asleep container; a container it
already stopped wakes on its next turn. It does not turn off what every ssh-docker warm-up and reattach now does
regardless (the boot step, the session identity check, the `docker start` retry; `docs/sandbox-drivers.md` →
*Idle stop*, *Off switch*) — a revert does. Every installation gets an idle stop from this key, 30 minutes when
it is unset — decide the value on purpose. The canary log line at boot: `idle stop: sandboxes without
an idle stop of their own (ssh-docker) stop after <m> min without activity`.

## Dispatch (`DISPATCH`) — retired

The dispatch primitive (`propose`, `registry`, proposals with Send / Dismiss) was retired by OpenSpec
`retire-agent-dispatch`; agent messaging (`docs/agent-messaging.md`) is the way to reach beyond a thread. `DISPATCH` and a
project's `dispatch` block are ignored with a warning at boot.
