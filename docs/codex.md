# Codex as a project's agent

A project's sessions run Claude Code unless its configuration says otherwise. With `"agent": "codex"` they run
OpenAI's Codex instead, in the same sandbox, over the same checkouts, tokens and tools (OpenSpec `codex-agent`).
Everything around the agent stays the same: doors, queues, ✖ Cancel, buttons, routines, hooks, usage records.

## Turn it on

1. Give the installation a Codex credit (below).
2. Add `"agent": "codex"` to the project in `projects.config.json`, then `/aven reload` (or restart). New
   conversations run Codex; a running conversation keeps its session until it ends.
3. The first turn installs the pinned Codex CLI into the sandbox (`@openai/codex`, `CODEX_CLI_VERSION` in
   `src/codex.ts`; about a minute, once).

Back to Claude: remove the field. The next session is Claude's (a Codex thread is not carried over).

## Credit

As for Claude, from the installation, one of two:

| | How | What reaches the sandbox |
|---|---|---|
| API key | `OPENAI_API_KEY` in `.env` | the key, sent over the session's protocol |
| ChatGPT subscription | a Codex login in a file the bot may write; `CODEX_AUTH_FILE` names it (default `$HOME/.codex/auth.json`) | the login's access token only, never its refresh token |

The key wins when both exist. The credit is read at every session open. Neither present: a Codex turn fails naming
both settings and the login command; nothing else in the bot needs them.

### The subscription login

Give the bot a Codex home of its own and log in there, once:

```
CODEX_HOME=/srv/aven/codex codex login --device-auth -c 'cli_auth_credentials_store="file"'
```

with `CODEX_AUTH_FILE=/srv/aven/codex/auth.json` in `.env` (a directory the bot's container sees and may write).
`--device-auth` shows a link and a one-time code, so the machine needs no browser; the `-c` setting keeps the login in
the file instead of the system keyring. A session opened after the login uses it: no restart.

**The bot renews it.** OpenAI refuses an access token long before the date the token itself names (31 hours after the
login, measured). Codex then asks its client for a fresh one, and the bot renews the login at OpenAI's token endpoint
with the file's refresh token — the request the Codex CLI makes for itself —, writes the renewed login back to the
file and hands Codex the new access token; the turn goes on. Renewals of one file run one at a time, and a file
renewed in the last minute is used as it is.

- The file is the bot's: a refresh token is spent by its use, so a second bot, or a person's own Codex, on the same
  file would end each other's login. That is why the default `~/.codex/auth.json` of the bot's user is a poor choice
  on a machine where that user runs Codex too.
- When the renewal fails — the login expired or was revoked, the file cannot be written, OpenAI cannot be reached —
  the turn fails saying which, with the login command above.

OpenAI's app-server documentation says its ChatGPT login is not for commercial or hosted services — an installation
that serves clients should run on a key.

## Model and effort

`CODEX_MODEL` (default `gpt-6.3-astra`) and `CODEX_EFFORT` (default `medium`), per installation, for new sessions.

With `OPERATOR_CONTROLS=1` an operator sets them per project from chat, as for Claude: `/aven model <name>` and
`/aven effort <level>` in the project's conversation, `default` to return to the installation's. In a Codex project
the names are Codex's (`CODEX_MODEL_NAMES` and `CODEX_EFFORT_LEVELS` in `src/codex.ts`: the models the pinned CLI
lists, and `low`, `medium`, `high`, `xhigh`, `max`); a name it does not know is refused with the list. `CODEX_MODEL`
itself takes any model id. A value set while the project ran the other agent is not in force.

## How it runs

- One `codex app-server` process per conversation, driven over its JSON-RPC protocol on the sandbox session's
  stdin/stdout, like Claude's stream-json. Codex's own sandbox and approvals are off (`danger-full-access`, `never`):
  the container is the boundary, as with Claude's `--dangerously-skip-permissions`.
- The bot's system prompt is the thread's developer instructions, with the commit and pull-request attribution lines
  Claude gets from its settings. Codex reads each repository's `AGENTS.md` itself; the prompt asks it to read a
  repository's `AGENTS.md` or `CLAUDE.md` in a multi-repo project.
- The project's MCP servers go with the thread (`config.mcp_servers`): commands, URLs with headers, and gateway
  entries through the same headers helper Claude uses.
- **No tools of the ChatGPT account.** A session on a subscription login would otherwise load every app, connector
  and plugin of the account behind it (file storage, a code host, whatever the person connected). Every thread starts
  and resumes with them off (`features.apps` and `features.plugins`): a session's tools are Codex's own (shell, edits,
  web search), the project's MCP servers and the bot's. A project that needs a service names its server in `mcp`.
- The bot's own tools (`host`, `sources`, plugged tools) are the thread's dynamic tools, one namespace per server,
  answered by the bot over the process channel under the same checks. The agent asks a person through `ask_user`,
  which the conversation shows as buttons.
- A conversation keeps its Codex thread: the next process resumes it.
- **A restart of the bot loses no turn.** The process keeps running in the sandbox. The restarted bot reattaches to
  it: it reads the process's output from its start, serves the tool calls the old bot left unanswered, and posts the
  turn's answer when it ends — or at once, when the turn ended while no bot ran. ✖ Cancel works on the adopted turn. A
  question whose buttons were lost is answered "decide yourself". When the process is gone (the sandbox stopped), the
  conversation says the turn was not recovered and the next message resumes the thread in a new process. Only the
  turn that was running is ever handed over: each turn carries the id of its message, so a bot that stopped while it
  was still preparing a turn says the message never reached the agent instead of repeating the answer before it. A
  process started by a version before this one is ended at the restart, as it was then.
- **✖ Cancel stops what the turn started.** Codex's own interrupt stops the model and leaves the command the turn
  had started running. So a canceled turn ends the conversation's Codex process, and every command of it with it; the
  conversation says "Canceled" once that process is gone. The thread stays: the next message resumes it in a new
  process (a few seconds slower), with what was said before. A command the agent had left running in the background of
  that conversation ends with the cancel too.
- Usage records carry each turn's tokens (cached input apart) and the credit kind; Codex reports no dollars.
- A turn that fails on the credit says so in words: a usage limit names the credit, the window and when it resets; a
  refused login names why it could not be renewed and the login command.

## Not yet

Memory records and the company brain, skills, background commands and scheduled wakeups, a message folded into a
running turn (agent messaging queues a turn instead), subagent labels in the trail, cost in dollars, the CLI probe,
quota alerts, the host driver, and images as a turn's input.
