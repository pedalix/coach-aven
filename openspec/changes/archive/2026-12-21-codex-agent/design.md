# Design: Codex as a second agent

## Context

`tasks.ts` drives one `ClaudeSession` per conversation: a persistent `claude` in the sandbox, stream-json over a FIFO
session (`SandboxHandle.startSessionCommand` / `sendSessionInput` / `streamSessionCommandLogs`). The turn engine only
sees `ChatSession`. Codex 0.179.0 ships `codex app-server`: JSON-RPC 2.0 without the `jsonrpc` field, newline-delimited
on stdio — threads (`thread/start`, `thread/resume`), turns (`turn/start`, `turn/interrupt`), item notifications, and
requests from the server to the client (`item/tool/call` for client-served tools, approvals, token refresh). The
protocol was read from the CLI's own `codex app-server generate-ts` and exercised against a scripted Responses-API
server before this design (thread, turns, a namespaced client tool, interrupt, token usage, MCP servers by `config`).

## Decisions

**D1 — The agent is a project field.** `"agent": "claude" | "codex"`, absent → `claude`. The load refuses another
value, and `codex` on a host project (the host driver runs the machine user's own `claude`). Rejected: a per-conversation
switch (`/aven agent`) — the maintainer sees no use for it; two agents talk as two projects.

**D2 — One interface, two sessions.** `AgentSession` (`src/agent.ts`) is what `tasks.ts` calls on a session today;
`ClaudeSession` implements it unchanged, `CodexSession` (`src/codexSession.ts`) is new. The pure parts — the launch
line, the MCP configuration, the step labels, the usage delta, the questions — live in `src/codex.ts` with tests.

**D3 — `codex app-server`, not `codex exec` and not ACP.** One persistent process per conversation, like `claude`.
`codex exec --json` per turn cannot ask a question, take a cancel or call a tool the bot serves. ACP reaches Codex
only through an adapter that itself sits on the app server; it adds a layer and loses what the bot needs.

**D4 — The thread's settings.** `thread/start` with `cwd`, `approvalPolicy: never`, `sandbox: danger-full-access`,
`developerInstructions` (the bot's system prompt with the attribution lines Claude gets from `--settings`), the
project's MCP servers as `config.mcp_servers`, and the bot's tools as `dynamicTools`. The model on the thread; the
effort on every `turn/start`. `thread/resume` takes the stored thread id with the same `cwd`, policy, prompt and MCP;
Codex restores the dynamic tools from the thread. A failed resume starts a fresh thread and the turn says the context
was lost, as for Claude.

**D5 — The bot's tools as dynamic tools.** Each bot-served route (`host`, `sources`, a plugged tool) becomes a
namespace whose functions are the route's `tools/list`; an `item/tool/call` goes to the route's `handle` as an MCP
`tools/call` and its text content comes back as `inputText`. The authority seam wraps the routes before they reach the
session, as for Claude. Requires `experimentalApi` at `initialize`.

**D6 — Questions through a tool of our own.** Codex's `request_user_input` works in its plan mode only (the default-mode
flag is under development in 0.179.0). The session offers a top-level function `ask_user` with Claude's
AskUserQuestion shape; its call goes to the turn's `onQuestion` (buttons) and the answers return as the tool's result.

**D7 — Credit from the installation, resolved at each open.** `OPENAI_API_KEY` → `account/login/start {apiKey}`;
else the auth file (`CODEX_AUTH_FILE`, default `~/.codex/auth.json`) → `chatgptAuthTokens` with its access token and
account id, and `account/chatgptAuthTokens/refresh` re-reads the file. The refresh token never enters the sandbox: a
second holder of it could log the operator's own Codex out. Neither → the turn fails naming both. Nothing is read at
boot, so an installation without a Codex project needs nothing. On a machine where nobody runs Codex the file's token
goes stale: a bot-side refresh is part two.

**D8 — The process and a restart.** The FIFO session as for Claude. After a bot restart a Codex project's old process is
deleted and the conversation resumes its thread in a new one; a turn that was running is not adopted (part two).
A turn's deadlines and cancel are `ClaudeSession`'s: the soft and hard limits, `turn/interrupt`, a grace period.

**D9 — Usage.** `thread/tokenUsage/updated` carries the thread's running total; a turn's usage is the total at its end
minus the total at its start. Codex counts cached input inside input: `inputTokens` is input minus cached,
`cacheReadTokens` the cached part. No dollars.

**D10 — The prompt.** `buildSystemPrompt` takes `agent: 'codex'`: the question tool is `ask_user`, the paragraphs on
the brain and on background commands are left out (Codex has neither yet), and a multi-repo project reads each repo's
`AGENTS.md` or `CLAUDE.md`. Claude's text stays byte for byte (the goldens).

**D11 — The pinned CLI.** `CODEX_CLI_VERSION = 0.179.0` in `src/codex.ts`; prepare installs `@openai/codex` at that
version into `/root/.local` when `codex --version` says otherwise. The package carries a static musl binary, so the
Alpine image runs it.

## Risks

- `dynamicTools` and `chatgptAuthTokens` are experimental in the protocol: the pin holds them still; a new version is
  taken on purpose.
- OpenAI's app-server page says its ChatGPT login is not for commercial or hosted services. An installation that serves
  clients should run on `OPENAI_API_KEY`; the maintainer chose the subscription for now (docs/codex.md says so).
