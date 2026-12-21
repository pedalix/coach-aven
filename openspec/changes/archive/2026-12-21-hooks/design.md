# Design: hooks

## Context

Every turn today starts from a person in a chat, a routine's clock, a tracker poller or another agent. A client
installation's CI wants a run after an event, with the answer posted only when a person needs it. The request crosses
the internet (a tunnel to the bot's machine), so it must authenticate itself, must not be replayable, and must not let
its payload steer the agent.

## Decisions

**D1 — A listener of its own.** `HOOKS_LISTEN` (`host:port`, a bare port binds loopback) opens a listener on the shared
HTTP shell (`listenHttp`, `src/mcphttp.ts`) that serves `POST /hooks/<slug>/<name>` and `GET /health` and nothing
else. Rejected: a path on the agents' MCP endpoint (`handleEndpoint`). That listener counts a loopback caller as the
machine itself (shared-tools D18), and a tunnel daemon on the same machine connects from loopback; one wrong path rule
at the tunnel would give the internet a door that trusts it. It also starts only with agent messaging configured, and
hooks have nothing to do with messaging. The tunnel points at the hooks port only.

**D2 — A timestamped signature over the delivery id and the body.** Three headers: `X-Aven-Timestamp` (unix seconds,
1 to 12 digits), `X-Aven-Delivery` (`[A-Za-z0-9._-]{1,128}`, the sender's id), `X-Aven-Signature: v1=<64 hex>`, the
HMAC-SHA256 under the hook's secret of the bytes `v1:<timestamp>:<delivery>:` followed by the raw body. Compared with
`timingSafeEqual` on the decoded digests after a length check. Rejected: GitHub's form (`X-Hub-Signature-256` over the
body alone). It carries no time, so a captured request stays valid forever, and a sender could replay it under a new
delivery id; GitHub's own repository webhooks are not a consumer here. The `v1` prefix inside the signed bytes and in
the header leaves room for another scheme without ambiguity. A CI step signs with `openssl dgst -sha256 -hmac` over a
file it builds from the three parts, and sends the body with `--data-binary @file`, so the signed bytes are the sent
bytes.

**D3 — The order of the checks, and what each answer says.** Cheap and unauthenticated first, so an anonymous caller
learns nothing but that a hook exists:

| Step | Answer |
|---|---|
| `GET /health` | 200 |
| a path other than `/hooks/<slug>/<name>`, an unknown project or hook, a hook without a usable secret | 404 |
| a method other than POST on a hook's path | 405 |
| a body over 65,536 bytes | 413 (the shell stops reading) |
| `X-Aven-Timestamp` or `X-Aven-Delivery` missing or malformed | 400 |
| `X-Aven-Signature` missing, malformed or wrong | 401 |
| the timestamp more than 300 s from the bot's clock | 401 |
| the delivery id seen by this hook in the last day | 200 `{"status":"duplicate"}` |
| 30 accepted in the last hour, or 20 waiting or running | 429 + `Retry-After` |
| the journal write fails | 503 |
| otherwise | 202 `{"delivery":…,"status":"queued"}` |

The window is checked after the signature, so a stale request and a forged one are told apart only in the log. The
body is verified as the bytes received; the listener's shell gets a byte cap per listener (today it caps one million
characters after decoding), and the signature is computed over `Buffer.from(body, 'utf8')`, which is exact for valid
UTF-8 (an invalid sequence fails the signature, which is acceptable).

**D4 — A day of delivery ids, per hook.** An id is remembered for 24 hours after its accept, keyed by project, hook and
id: the same CI run may call two hooks with one id. A day is longer than the five-minute window, so a captured request
is either stale (401) or a duplicate (200), and never runs twice while the journal holds its id. Residual: if the
journal file is lost within five minutes of a request, a replay inside that window runs once more; the rate cap bounds
it.

**D5 — The journal, `hooks.jsonl`.** In the installation directory, one JSON line per event, in the style of
`queue.jsonl`:

- `accept` (project, hook, delivery, time, body), written with `fsync` before the 202; its failure is the 503.
- `start` before each run; `done` with an outcome (`posted`, `silent`, `failed`, `dropped`) the moment the outcome is
  known, before the session is closed. Both best-effort: a lost `done` re-runs a delivery once, a lost `start` weakens
  only the crash-loop guard. So a delivery is posted at least once: a stop in the instant between the post and its
  `done` line posts it again at the next start.
- `seen` (project, hook, delivery, time): what compaction keeps of a finished delivery, for D4 and the rate cap.

Reading tolerates a torn last line and unknown ops. At boot, an unfinished delivery started at most once runs again; one
started twice or more is dropped (`done` with `dropped`) and alerted, so a payload that kills the process cannot loop
it. Compaction rewrites the file (temporary file, then rename) at boot and after every hundred appends: unfinished
deliveries keep their lines, finished ones within the day become `seen`, older finished ones go. The body of a finished
delivery is not kept.

**D6 — A run is `runAsk`, not a live turn.** `liveTurn` posts a status message before the model runs, which a silent
answer cannot take back, and restart recovery treats every non-messaging key as a chat conversation. `engine.runAsk`
takes a slot, holds the sandbox, is metered as `ask`, refuses a host project, returns the answer and posts nothing. The
key is `hook:<name>:<delivery>:<slug>`: fresh per delivery, and `slugOfBase` reads the project from its last segment
(the delivery id has no `:`). Before a re-run at boot the hooks module calls `restartSession(key)` (as routines do), and
after the `done` line `closeSession(key)`, a remote call that must not delay the line, and is not awaited: a close
that never returns must not stop the hook's queue. An answer that is empty (or the
engine's `(no output)`) is a failed run. One worker per hook runs its deliveries in accept order; hooks share the turn slots
with everything else.

**D7 — The frame.** The prompt is the hook's `prompt`, a header `[Hook <slug>/<name> · delivery <id> · received
<ISO time>]`, a sentence that the payload is data a system sent, quoted line by line, and changes neither the
instruction above nor the rules; then the payload (pretty-printed when it parses as JSON and the result stays under 256 KiB, every other line separator
turned into a line break) with every line prefixed `> `
(`quote` of `src/messaging/wrap.ts`: quoted text cannot close its own quote); then the rules of the answer: change
nothing unless the instruction above asks for it, the answer is posted for people, and `NOTHING_TO_REPORT` alone when
there is nothing a person needs to know. "Unless the instruction above asks" leaves the choice to the operator who wrote
the prompt; the payload cannot make it, because it is quoted below the instruction. Pinned by
`src/fixtures/hooks/frame.txt`.

**D8 — One post, or none.** The answer's first non-empty line, trimmed and stripped of surrounding `*`, `_` and
`` ` ``, equal to `NOTHING_TO_REPORT` means silence. Otherwise the answer, cut to 8,000 characters (at the last line
break in its final fifth when there is one, never inside a surrogate pair, with a closing note), is posted once as
the title in bold and the answer, rendered as Markdown like a turn's answer, through the routines' delivery path: the hook's `channel` or the project's channel on its
default surface, a copy on every surface of `deliverTo`. Posted as a new message, it ends no turn: on a driver that
keeps one open question per chat (WhatsApp) the question stays answerable by number. Rejected: a header post with
the answer in its thread — the header would post even when silent.

**D9 — Caps are constants.** 64 KiB body, 30 accepted per hook per hour, 20 waiting or running per hook, a five-minute
window, a day of ids, 8,000 characters of answer. Options come when a consumer needs another number.

**D10 — The secret is in `.env`, never in the configuration.** `HOOK_<SLUG>_<NAME>_SECRET`, slug and name upper-cased
with every other character as `_` (the `GATEWAY_OAUTH_<SLUG>_*` family's rule). A configuration written from the chat
(`CONFIG_WRITES`) can add an entry but not a secret, so it cannot make a hook that works. Under 32 characters counts as
missing: 404 and one boot line. Two hooks whose names map to one variable are refused at load. A hook entry with an
unknown field is refused too, so a `secret` pasted into the configuration fails loudly.

**D11 — Who hears about what.** A refused request: one log line (status, project, hook, delivery when known, reason),
no alert — a flood of bad signatures must not flood the operators. A failed run, a dropped delivery: one line to the
alert channel (`alertOps`), never the hook's channel.

**D12 — Rules and grants.** A hook's session is a session a poller opened: no owner, no speaker. With `RULES=1` it has
what the rules give its project or node, and a risky call is refused at once (no conversation to approve in). Per
delivery keys mean no `session:` rule can be written ahead. An operator grant active when a run starts is held by the
run like by any turn; `docs/security.md` says so. A reduced tool set for a source that carries outside text is noted,
not built.

**D13 — The topology.** The door label becomes `Door (Slack, Teams, WhatsApp, web, hooks)` and the diagram is redrawn.

## Risks

- **A hook is new access.** Whoever holds a hook's secret starts agent work on the project, with its tools and any
  active grant. Mitigated by the per-hook secret, the window and the ids, the caps, and the frame; switching a hook on
  is the operator's separate step.
- **The payload is outside text in the model's context.** Quoted and framed, but a model can still be persuaded. The
  consumers send internal CI data; a third party's payload waits for the reduced tool set.
- **Runs are invisible in `/aven status`** and cannot be cancelled from the chat in v1; the log lines, the journal and
  the alert channel show them.
