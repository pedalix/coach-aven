# A second agent: Codex in a project's sandbox

## Why

Every project's sessions run Claude Code, and nothing else can answer in a conversation. The maintainer wants
OpenAI's Codex as a second agent: a project chooses it, the rest of the bot (doors, queues, buttons, tools, routines,
hooks, usage) works as it does for Claude. Later the same seam takes more agents, and two projects on the same
repositories with different agents can talk through agent messaging.

## What changes

- **A project may say `"agent": "codex"`.** Its sessions run `codex app-server` (the JSON-RPC protocol OpenAI's own
  clients use) as one persistent process in the project's sandbox, beside the same checkouts, tokens and inbox. No
  field, or `"claude"`, is today's session byte for byte.
- **One session interface.** The turn engine talks to an `AgentSession`; `ClaudeSession` is one, `CodexSession` the
  other. Nothing above `tasks.ts` knows which agent answers.
- **What a Codex turn does in this first part:** the answer, its steps in the trail, ✖ Cancel, the agent's questions
  as buttons, the project's MCP servers (stdio, http, the gateway's), the bot's own tools (`host`, `sources`, plugged
  tools) served by the bot over the process channel, token usage per turn, and the conversation resumed after the
  process or the bot restarts.
- **Credit as for Claude, from the installation:** `OPENAI_API_KEY`, or a ChatGPT subscription login (`codex login`'s
  `auth.json`, `~/.codex/auth.json` by default). The sandbox gets the key or the subscription's access token only.
- **Defaults:** model `gpt-6.3-astra`, effort `medium`; `CODEX_MODEL` / `CODEX_EFFORT` change them per installation.
  Codex runs without its own sandbox and without approvals (`danger-full-access`, `never`): the container is the
  boundary, as with Claude's `--dangerously-skip-permissions`.
- **A pinned CLI.** `@openai/codex` at one version (`CODEX_CLI_VERSION` in code), installed into the sandbox when a
  Codex project prepares it.

## Impact

- For the people of a running installation: nothing until an operator writes `"agent": "codex"` on a project. Claude
  projects' sessions, prompt and commands are unchanged (the prompt goldens and the spawn golden pin them).
- New access, asked of the maintainer on its own: a new model provider (OpenAI) for a project that opts in; the
  maintainer asked for it. No data is deleted. The way back is to remove the field: the next session is Claude's.
- No flag: nothing changes until a configuration names the agent.
- Block: the sandbox block of `docs/architecture.md` — a project's sandbox runs one of two agents. The bot process still
  makes no model call.

## Out of scope (the second part)

- The company brain for Codex (memory records, the mirror, the tidy), skills, background tasks and scheduled wakeups,
  messages folded into a running turn (agent messaging queues a turn instead), the adoption of a turn that was running
  when the bot restarted, subagent labels, cost in dollars, the CLI probe, the host driver, `/aven model` and
  `/aven effort` for a Codex project, the subscription's quota alerts, a bot-side refresh of the subscription login.
- Two agents in one project, and ACP (the Agent Client Protocol) as a third, generic session.
