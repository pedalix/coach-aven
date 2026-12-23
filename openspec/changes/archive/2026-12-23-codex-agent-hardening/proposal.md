# Codex: a login that lasts, no tools from the account, and a turn that survives a restart

## Why

The first Codex project ran for two days and showed what stops a second one. OpenAI refused the subscription's access
token 31 hours after the login although the token named a later date, and the bot answered Codex's request for a fresh
one with the same file: every turn failed until somebody ran the CLI by hand. A session on a subscription also loaded
every app and connector of the ChatGPT account behind the login (390 tools of 20 apps, measured) — tools the project's
configuration never gave it. And each restart of the bot, a ship included, lost the Codex turn that was running.

## What Changes

- **The bot renews the subscription login.** When Codex reports its access token refused, the bot renews the login at
  OpenAI with the login file's refresh token, the way the Codex CLI does, rewrites the file and hands Codex the new
  access token. One renewal at a time per file. The refresh token still never enters a sandbox.
- **No tools of the ChatGPT account.** Every thread starts and resumes with the account's apps, connectors and plugins
  off. A Codex session's tools are the project's MCP servers and the bot's own, as for Claude.
- **A running turn is adopted after a restart of the bot.** The Codex process keeps running in the sandbox; the
  restarted bot reattaches to it, answers the tool calls nobody answered, and posts the turn's answer when it ends —
  what a Claude turn has had. Until now the process was ended and the turn lost.
- **`/aven model` and `/aven effort` work in a Codex project**, with Codex's model names and effort levels. A value
  that belongs to the other agent is not in force.
- **A failed turn says why.** A usage limit names whose limit it is and when it resets; a refused login names the
  command that logs in again. The no-credit refusal names that command too (it advised a plain `codex login`, which
  writes another file than the one the bot reads).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `codex-agent`: the login is renewed by the bot; the account's own tools are off; a running turn is adopted after a
  restart; model and effort set from chat apply; failures of credit and quota explain themselves.
- `operator-controls`: the effort levels `/aven effort` accepts are those of the project's agent (it named Claude's
  three).

## Impact

- **For the people of a running installation:** nothing on a project without `"agent": "codex"`. On a Codex project:
  a turn no longer fails a day after the login; a restart of the bot no longer loses the running turn; the agent no
  longer sees the connectors of the ChatGPT account whose login the installation uses (an installation that relied on
  them names the servers in the project's `mcp` list instead); operators can set its model and effort.
- **Asked of the maintainer on its own — none of the three:** no person or node reaches anything new, no data is
  deleted, and the way back is the previous version. One thing changes hands inside the bot: it now calls OpenAI's
  token endpoint itself and writes the login file it only read before. A file the bot cannot write gives a turn error
  that says so.
- **No flag.** Each point repairs a behaviour of a project that already opted into Codex.
- **Code:** `src/codex.ts` (the pure half), a new `src/codexlogin.ts` (the renewal), `src/codexSession.ts`,
  `src/tasks.ts`, `src/operators.ts` and the chat surfaces' help texts. `docs/codex.md`. No new dependency.
- **Block:** the sandbox block of `docs/architecture.md`, unchanged in shape; the bot process still makes no model call.

## Out of scope

Memory records and the company brain for Codex, skills, background commands and wakeups, a message folded into a
running turn, subagent labels, cost in dollars, a CLI probe for Codex, quota alerts to the operators' channel, the host
driver, images as turn input, and a newer CLI pin (0.180.0 came out on the day of this change; everything here was
measured on 0.179.0).
