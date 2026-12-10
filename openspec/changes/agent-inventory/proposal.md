## Why

An operator who runs several installations has no picture of them. What each project's agent can reach — its
repositories, its MCP servers, which credentials those take — and who can reach the agent is spread over
`projects.config.json`, `.env`, `state.json` and the chat commands of each installation, one installation at a
time. Three things are invisible today:

- **What an agent has.** `/aven access` prints the names of a project's repositories and MCP entries and nothing
  else: not where an entry points, not which credential it takes, not who may drive the project.
- **A credential reference that resolves to nothing.** An `${ENV_NAME}` that the bot's environment does not set
  becomes an empty string in the sandbox's MCP config (`src/mcp.ts`), so the tool fails at the first call and
  nothing says why.
- **Whether the running bot has the config on its disk.** A file changed after the last `/aven reload` is not
  in force, and no command says so; comparing an installation with its ops checkout is a manual step before
  every edit.

Consumer: the operator of several installations (observed 2026-12-10: six staged installations, and every
question of the form "which tools does that agent have" answered by opening files). First the operator's canary
installation, then the others through the fleet view.

This is the read side only. It is also the view that any later way of changing these things — from chat, or
from another installation — has to show first.

This is block 1 of `docs/architecture.md` (picture → organisation → rules → node → shared tools → changes from
the chat → shared sessions): it reads
one node, depends on none of the later blocks, and is the read-out each of them renders or carries. The prior art that page names was read on 2026-12-10 at `happier-dev/happier`
`925f6a19`, `slopus/happy` `20ec693`, `slopus/happy-agent` `8d78c58` and `slopus/happy-supervisor` `eb5559c`.

## What Changes

- **An inventory of one installation**: `orch inventory [slug] [--json]`, run in the installation directory
  with or without a running bot. Per project: repositories and git flow, sandbox options, the CLI pin, every
  MCP entry (kind, where it points, which credential references it takes and whether each is set — never a
  value), the tools the bot itself serves (messaging, sources, brain), who can reach the agent (workspaces,
  who may drive, operators, accepted agents and people), the model and effort in force, active grants and
  routines.
- **The bot records the config it loaded**: a fingerprint and a time at start and at every successful reload.
  The inventory compares it with the files on disk and says when a reload is pending.
- **The tools each remote entry really offers, on request**: `orch inventory --probe` asks every MCP entry
  that has a URL — a gateway route included — as the bot would, and lists the tool names that credential is
  offered. What a gateway's rules hide is absent from the list, so this is the agent's effective tool set
  without reading the gateway's own config. No tool is called.
- **A fleet view**: `npm run fleet [slug…] [--json]` in the checkout that holds the overlays asks every staged
  installation for its inventory, in parallel, and prints one table: version, projects, MCP entries, unset
  references, active grants, pending reload, and whether the ops checkout matches the installation. An
  installation that does not answer is listed as such. With `--probe` each line also counts the tools offered
  and the entries that did not answer.
- `deploy.sh <slug> inventory`: the one step the fleet view runs per installation.

Out of scope: changing anything (no writes to config or state beyond the loaded-config record); a chat surface
(the Home, `/aven access` and the web chat keep what they show); changing a gateway's routes, rules or
credentials, or reading its config; calling a tool; the tools of a local-command entry, which exists only inside
a sandbox; what a sandbox holds beyond its declared config (tools an agent installed, logins it made); a
database or a central store; installations the checkout has no overlay for.

## Capabilities

### New Capabilities

- `inventory`: what an installation reports about its projects' agents — what each can reach and who can reach
  it, without secret values; the record of the config the bot loaded; the fleet view over the installations
  whose overlays are checked out.

### Modified Capabilities

None. `ship` keeps `where` as it is; the fleet view is a separate command over the same overlays.

## Impact

- `src/inventory.ts` (new, pure, tested): the inventory document from a registry, the state and the presence of
  environment names; the config fingerprint; the text table.
- `src/inventorycli.ts` (new) and `src/cli.ts`: the `inventory` command.
- `src/mcpprobe.ts` (new, tested with a fake `fetch`): the MCP handshake and tool listing over HTTP that
  `infra/gateway/check.mjs` does by hand; the gateway token comes from the existing mint (`src/gwtoken.ts`).
- `src/state.ts`: one record, the loaded config (fingerprint, time, who reloaded). `src/chat/root.ts` and
  `src/chat/core/operate.ts`: write it at start and after a successful reload.
- `infra/deploy/deploy.sh`: the `inventory` command. `src/fleet.ts` (new, pure, tested) and `src/shipcli.ts`:
  `npm run fleet`; `package.json`: the script.
- Docs: `docs/commands.md`, `docs/runtime-config.md`, `infra/README.md`, `docs/rollout.md` (the ledger row).
- No Slack, Teams or web surface changes, so the Home tab and the other cheat-sheets stay as they are.
- Rollout bucket: **2 — default-preserving.** No flag: the commands are new and read-only, and the bot's one
  new act is writing the loaded-config record, which nothing reads but the inventory. A test proves that a
  start and a reload behave as today apart from that record. The probe is the only part that uses the network,
  and only when asked for.
