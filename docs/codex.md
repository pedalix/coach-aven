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
| ChatGPT subscription | `codex login` on the bot's machine; `CODEX_AUTH_FILE` names the file (default `$HOME/.codex/auth.json`) | the login's access token only, never its refresh token |

The key wins when both exist. The credit is read at every session open and again when Codex asks for a fresh token,
so a login renewed on the machine is used at once. Neither present: a Codex turn fails naming both settings; nothing
else in the bot needs them.

The subscription's access token is kept fresh by whoever runs Codex on that machine (`codex login`, any `codex` use).
On a server where nobody does, it expires: use `OPENAI_API_KEY` there. OpenAI's app-server documentation also says its
ChatGPT login is not for commercial or hosted services — an installation that serves clients should run on a key.

## Model and effort

`CODEX_MODEL` (default `gpt-6.3-astra`) and `CODEX_EFFORT` (default `medium`), per installation, for new sessions.
`/aven model` and `/aven effort` set Claude's and do not apply to a Codex project yet.

## How it runs

- One `codex app-server` process per conversation, driven over its JSON-RPC protocol on the sandbox session's
  stdin/stdout, like Claude's stream-json. Codex's own sandbox and approvals are off (`danger-full-access`, `never`):
  the container is the boundary, as with Claude's `--dangerously-skip-permissions`.
- The bot's system prompt is the thread's developer instructions, with the commit and pull-request attribution lines
  Claude gets from its settings. Codex reads each repository's `AGENTS.md` itself; the prompt asks it to read a
  repository's `AGENTS.md` or `CLAUDE.md` in a multi-repo project.
- The project's MCP servers go with the thread (`config.mcp_servers`): commands, URLs with headers, and gateway
  entries through the same headers helper Claude uses.
- The bot's own tools (`host`, `sources`, plugged tools) are the thread's dynamic tools, one namespace per server,
  answered by the bot over the process channel under the same checks. The agent asks a person through `ask_user`,
  which the conversation shows as buttons.
- A conversation keeps its Codex thread: the next process resumes it. After a restart of the bot, the old process is
  ended and the thread resumed in a new one; a turn that was running then is not recovered.
- Usage records carry each turn's tokens (cached input apart) and the credit kind; Codex reports no dollars.

## Not yet (part two)

Memory records and the company brain, skills, background commands and scheduled wakeups, a message folded into a
running turn (agent messaging queues a turn instead), recovering a running turn after a restart, subagent labels in
the trail, cost in dollars, the CLI probe, `/aven model` and `/aven effort`, quota alerts, the host driver, and a
bot-side refresh of the subscription login.
