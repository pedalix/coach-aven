# Hooks: an outside system starts a run with a signed request

## Why

An installation's CI wants the agent to look at an event and say something only when it matters: a summary after a
production deploy, a word when a check needs a person. Today the only ways in are a person in a chat, a routine on a
clock and a ticket poller; a CI job can neither mention the bot (bots' mentions are not commands) nor wait for a
schedule. The consumer is a client installation's CI: its production deploy workflow, which today asks another vendor's
agent for a model-written post and wants one that stays silent when all is well. Direction: *Reach*.

## What Changes

- **A listener of its own, `HOOKS_LISTEN`** (loopback by default), serving only `POST /hooks/<slug>/<name>` and
  `GET /health`. Not the agents' MCP endpoint: that listener treats loopback as the machine itself, and a tunnel to it
  would carry internet traffic onto a door that trusts its callers.
- **A project declares its hooks**: `hooks: [{ name, title?, prompt, channel? }]` in its configuration. The secret
  lives in `.env` as `HOOK_<SLUG>_<NAME>_SECRET` (at least 32 characters); a hook without one answers 404, so a
  configuration written from the chat cannot make a hook that works.
- **A signed, timestamped request.** Three headers: `X-Aven-Timestamp` (unix seconds), `X-Aven-Delivery` (the
  sender's id) and `X-Aven-Signature: v1=<hex>`, the HMAC-SHA256 under the hook's secret of
  `v1:<timestamp>:<delivery>:<raw body>`, compared in constant time. A timestamp more than five minutes away is
  refused; a delivery id seen in the last day answers 200 `duplicate` and starts nothing.
- **Accepted means recorded.** 202 only after the delivery's line is on disk in `hooks.jsonl`. A body over 64 KiB is
  refused (413); a hook over its rate or queue cap answers 429 with `Retry-After`.
- **A run is a turn with no chat**: a fresh session per delivery, nothing posted while it works. The model gets the
  hook's prompt, then the payload quoted line by line as data from a system, never as an instruction.
- **One post per event, or none.** An answer whose first line is `NOTHING_TO_REPORT` posts nothing; any other answer
  is one top-level message in the hook's channel (default: the project's), copied to the project's other delivery
  surfaces. A failed run goes to the operators' alert channel, never to the hook's channel.
- **One run at a time per hook, in order; a restart loses nothing.** An unfinished delivery runs again at boot; one
  started twice without finishing is dropped with an alert, so a payload that crashes the bot cannot loop it.

## Capabilities

### New Capabilities
- `hooks`: inbound signed requests that start an agent run for a project and post its answer, or nothing.

### Modified Capabilities
None.

## Impact

- Code: new `src/hooks.ts` (pure: signature, timestamp, delivery id, admission, the prompt frame, the silence marker,
  the cut of a long answer, the entry check), `src/hookjournal.ts` (the journal), `src/hookserve.ts` (the listener and
  the per-hook worker); touched `src/mcphttp.ts` (a byte cap per listener), `src/projects.ts`, `src/config.ts`,
  `src/paths.ts`, `src/chat/root.ts`, `src/pollers.ts` (one delivery function), `src/topology.ts` (the door label).
  Docs: `configuration.md`, `runtime-config.md`, `security.md`, `how-we-work.md`, `architecture.md`.
- For the people of a running installation: nothing until an operator sets `HOOKS_LISTEN`, adds a hook to a project
  and puts its secret in `.env`. No chat surface, command or Home tab changes.
- **New access, asked of the maintainer on its own:** yes. Switching a hook on at an installation gives an outside
  system the power to start agent work on that project, with the project's tools and the grants active at that
  moment. That is the point of the change, and it is the operator's separate step per installation and per hook, never
  part of a ship. No data is deleted. The way back is to remove the hook (`/aven reload`), its secret, or
  `HOOKS_LISTEN`.
- No flag: nothing changes until a configuration names a hook, and only an operator writes the secret.
- Block: none of the seven; a door in the sense of `docs/architecture.md` → *Installation first*, the first one through
  which a system, not a person, reaches an agent. The model's words: the *who* is a system that holds the hook's
  secret; the *what* is a run of the project's agent; there is no *rule* to write (the hook entry is the operator's)
  and no *ask* between nodes. No guard, invariant or story of `openspec/model/` changes.

## Out of scope

- A reduced tool set for a source that carries outside text (a form, a third party's webhook) with nobody watching.
  Noted, not built: today's consumers send internal CI data, and fewer modes are easier to watch and debug.
- Per-hook options (rate, caps, timeout), a `skill` field, GitHub's body-only signature, a thread under the post,
  `/aven hooks` and a status line, a usage kind of its own.
- Special handling of an operator grant that is active when a hook run starts: the run holds it like any turn.
