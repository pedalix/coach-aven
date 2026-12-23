# Design

## Context

`codex-agent` (archived 2026-12-21) left three things for later that the first two days of a real project turned into
failures: see proposal.md — Why. The facts below were measured against `codex app-server` 0.179.0 on 2026-12-23,
with a subscription login, by driving the process over its protocol the way `codexSession.ts` does:

- A session whose access token OpenAI refuses sends `account/chatgptAuthTokens/refresh` (`reason: "unauthorized"`)
  once, and a turn started on the refused token completes when the answer carries a good one. The same answer as
  before ends the turn with `unauthorized (401)`.
- The CLI's own renewal (its source at the `rust-v0.179.0` tag, `codex-rs/login/src/auth/manager.rs` and
  `oauth/client.rs`) is a JSON `POST` to `<issuer>/oauth/token` — the issuer and client id of the login's
  `oauth_provenance`, else `https://auth.openai.com` and the CLI's public client id — with `grant_type:
  refresh_token`, `client_id`, `refresh_token`. The answer may carry a new `id_token`, `access_token` and
  `refresh_token`; the file gets them and `last_refresh`. Failure codes `refresh_token_expired`, `refresh_token_reused`
  and `refresh_token_invalidated`, a 401, and a 400 `invalid_grant` are final.
- A thread started with `config.features.apps = false` has no `codex_apps` server (390 tools without it). With `apps`
  off alone, two MCP servers of the account's plugins still start; `features.plugins = false` removes them.
- A server request (`item/tool/call`) is not followed by `serverRequest/resolved` when it is answered — only when the
  server clears it. What tells an answered dynamic tool call is the `item/completed` of the item whose id is the
  request's `callId`.
- `initialize` takes `capabilities.optOutNotificationMethods`: with the streaming notifications the bot never reads
  opted out, the same turn wrote 27 lines instead of 60.
- `model/list` names nine models; `low`, `medium`, `high`, `xhigh` and `max` are the effort levels all of them accept.

## Goals / Non-Goals

**Goals:** a subscription login that keeps working unattended; a session whose tools are only what the project's
configuration and the bot give it; a restart that loses no Codex turn; the operators' model and effort commands on a
Codex project; credit and quota failures a person can act on.

**Non-Goals:** quota alerts in the operators' channel, a proactive renewal before the token is refused, and a model
list read from OpenAI at run time.

## Decisions

**D1 — The bot renews on Codex's request, with the CLI's own request.** `account/chatgptAuthTokens/refresh` is the
trigger: OpenAI is the only one that knows a token is dead (the token of 2026-12-22 named an expiry ten days later and
was refused after 31 hours). The renewal lives in `src/codexlogin.ts`: read the file, post, write the file (a temporary
file beside it, mode 600, renamed over it), return the credit; the request, the merge of the answer into the file and
the reading of a failure are pure functions in `src/codex.ts`. This replaces `codex-agent` D7's "the file is only
re-read".
*Rejected: hand the whole login file to the sandbox and let Codex renew itself* — the refresh token is the account's
long-lived credential, and the agent runs any code there. *Rejected: run the CLI in the bot's container* — the bot
image has no Codex, and a renewal would cost a model call.

**D2 — One renewal at a time, and a fresh file is used as it is.** A refresh token is spent by its use. Renewals of one
file share one promise inside the bot; a file whose `last_refresh` is under 60 seconds old is returned without a
request, which covers the sessions that asked a moment later and a login somebody just renewed by hand. Two bots on
one file are not supported: an installation gives the bot a Codex home of its own (`docs/codex.md`).

**D3 — A failed renewal is the turn's error, in words.** The session answers Codex's request with an error and keeps
the reason; the turn then ends `failed` with `unauthorized`, and its text is the kept reason with the login command
(`CODEX_HOME=<directory of the file> codex login`). The same command replaces `codex login` in the no-credit refusal.
A `usageLimitExceeded` failure is worded from the credit kind and the last `account/rateLimits/updated` snapshot (the
window that reached 100 %, else the primary one; `resetsAt` in UTC). Both texts are pure functions of the failure.

**D4 — Apps and plugins are off in the thread's configuration, always.** `config.features.{apps,plugins} = false`
beside `mcp_servers`, on `thread/start` and `thread/resume`. No option: a project's tools are named in its
configuration, and an account's connectors are not the installation's to hand to everybody who may write in a
conversation. Web search and image generation are Codex's own tools and stay.

**D5 — Reattach as Claude's: the snapshot, then the live stream.** A restarted bot finds the chat's Codex process,
reads the process's whole output once and rebuilds from it, in a pure function: the thread id, what the process logged
in with, the running token total, the turn in progress (a `turn/started` without its `turn/completed`) or the last
turn's result, the total at that turn's start, the calls of `item/tool/call` whose item never completed — of any
thread: the bot serves a subagent's calls too —, an unanswered token refresh, and the highest request id seen. It then
follows the stream past the snapshot's complete lines. Unanswered calls are served for real at once (a bot tool is
idempotent on its call id); `ask_user` gets "decide yourself". Request ids continue 1000 above the highest seen, so an
answer to a request of the old bot never meets a new one. A process that is gone falls back to today's path: a new
process resumes the thread and the engine tells the conversation the turn was not recovered. This replaces D8's "ended,
not adopted".
*Rejected: end the process and start a turn that says "continue"* — it kills the command that was running (a test
suite, a migration) and the model has to find its place again.

**D5a — Only the turn the engine asks about is handed over.** The engine marks a turn in flight before the process
hears of it (the sandbox is prepared, attachments are fetched), so the last turn of a reattached process can be the
message before — answered long ago. Every Codex turn therefore carries an id of the bot's: the engine gives the turn's
message a uuid, as it does with the message ledger, keeps it in the in-flight marker, and the session sends it as
`clientUserMessageId`; Codex echoes it on the turn's user-message item. `adoptInflight` hands over the finished turn
or adopts the running one only when that id matches (a running turn whose first item is not out yet is the one asked
about); otherwise, and for a marker without an id, it answers that the message never reached the agent. A turn that
begins on the stream after the snapshot is tracked the same way. A turn nobody adopted and that still runs makes a
new message wait (`busy`) instead of starting a second turn beside it. The engine's recovery text repeats a Codex
turn's worded error.
*Rejected: compare the turn's start time with the marker's* — two clocks (the bot's and the sandbox host's), and a
whole second of resolution.

**D5b — Only a process of this version's making is reattached to.** Its sandbox session key starts `codex-sess-2-`.
A process started by the version before (key `codex-sess-<time>`) marks no turn and runs with the account's apps on:
it is ended at the restart, as before this change — so the release's own restart costs the turns running then, once,
and leaves no session with the connectors.

**D6 — The session opts out of the notifications it never reads.** Text and output deltas, moderation metadata and
read-state changes are most of a process's output; the snapshot of D5 is read whole, so it should hold what is used.

**D7 — Model and effort per agent, one store.** The accepted names are a list per agent (`operators.ts`): Claude's as
before, Codex's the nine `model/list` names and the five common effort levels, as constants beside the CLI pin. The
command, the Home's and the Session card's menus and their checks take the list of the project's agent. The stored
value keeps its two keys; one that the project's agent does not accept is treated as not set — a project that changes
agents needs no migration and no second pair of keys. For a Codex project "the installation's default" is
`CODEX_MODEL` / `CODEX_EFFORT` or the built-in defaults, so it is always known by name.
*Rejected: any model id, unchecked* — a typing mistake would fail every turn of the project until someone noticed.

## Risks / Trade-offs

- [The renewal request is read from the CLI's source, not from a documented API] → it is the request the pinned CLI
  sends; `CODEX_CLI_VERSION` moves on purpose, and the bump re-reads those two files. A refused renewal fails the turn
  with the login command — the state before this change, with a clearer text.
- [The default login file is the operator's own `~/.codex/auth.json`, which their CLI also renews] → both write the
  same file, so each sees the other's renewal; the 60-second rule covers the common overlap. Documented: give the bot
  its own Codex home.
- [A turn the old bot had answered whose marker it had not cleared yet] → the answer is posted twice, as for a Claude
  turn; the marker is cleared in the same step that posts, so the window is one write. A turn of another message is
  never handed over (D5a).
- [The process keeps the login it started with] → after a reattach its usage is labelled, and its token renewed, by
  what the process logged in with (read from the snapshot), not by what the configuration says now.
- [The model list ages] → `CODEX_MODEL` takes any id for the installation; the list changes with the CLI pin.
- [OpenAI's terms keep the subscription login for personal use] → unchanged from `codex-agent`: `docs/codex.md` says an
  installation that serves clients runs on `OPENAI_API_KEY`.

## Migration Plan

Nothing to migrate: no stored shape changes. Rollback is the previous version — a login file the bot renewed stays a
valid Codex login file.
