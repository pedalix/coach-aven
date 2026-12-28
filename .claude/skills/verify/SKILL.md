---
name: verify
description: Check a change to CoachAven's code by running it and trying to break it, before you call it done or open a pull request. Use for any change to what the bot does (src/, hub/, scripts/). Not for a change to docs, OpenSpec text or tests alone, and not for a read-only investigation (it checks its conclusion, not a change).
user-invocable: true
---

# Verify a change

Green tests are where this starts, not where it ends: the question is whether the bot now does what the change says,
in the surfaces it touches, and still does what it did. Work in the change's worktree. After `main` added a
dependency, run `npm ci` there first.

## 1. What must pass

```bash
npm run typecheck
node --import tsx --test src/<touched>.test.ts   # the files beside what you changed, first
npm test                                         # then all of it
```

If the full run fails only in `src/chat/slack/turn.record.test.ts` → "shadow — incoming burst", or hangs after it
with `ECONNREFUSED` lines, that test is flaky under load: run that file alone a few times and let CI's `verify` decide.
Anything else red is yours.

When the change touches a spec: `openspec validate <change> --strict` (install with
`npm install -g @fission-ai/openspec`).

## 2. Snapshots changed on purpose only

These fail when output changes. Re-snapshot with `UPDATE_SNAPSHOTS=1` only when the change means to change that
output, then read the diff of the fixtures line by line: every changed line is one the change explains.

- Slack, Teams and web calls: `src/fixtures/chat/` (the record tests drive the real app through `src/chat/slack/twin.ts`).
- The system prompt: `src/fixtures/prompt/*.txt`, byte-exact, reaches every production session.
- The topology: `docs/architecture.md`'s diagram (`src/topology.test.ts`).

A new command, button or interaction needs a record test of its own, and the Slack Home tab, Teams' and the web's
lists (`CLAUDE.md`).

## 3. Run it and try to break it

Run what the change touches, the way people reach it, and try the cases below that apply. Write the run as a test
when it can be one; otherwise say what you ran.

- **A turn, a queue, a session:** Cancel halfway, the same message twice, a message while a turn runs, a restart in
  the middle (recovery replays it), a project whose agent is Codex, a host-driver project.
- **A chat surface:** the same flow on Slack, Teams, the web chat and WhatsApp, where it exists there; a DM and a
  channel; a thread reply.
- **The web chat's look:** headless Chromium against a local demo server built like `harness()` in
  `src/chat/web/server.test.ts`; screenshots at 390×844 and 1280×820, light and dark. Headless has no hover and no
  phone keyboard: say so when the change depends on them.
- **What the bot does with the CLI** (stream-json, flags, a new event): the CLI probe's recordings in
  `src/fixtures/cli/<version>/`, replayed in `npm test`; a new behaviour needs a scenario (`docs/cli-probe.md`).
- **A flag or a config field:** off, on, missing, wrong (a bad value fails at boot and at `/aven reload`, not mid-turn).
- **Input:** empty, huge, odd characters, a name of another project, a user who may not drive this project.
- **Names:** a fixture or a doc that gained a name: invented ones only, `.example` domains.

## 4. What this sandbox cannot do

No Slack workspace, no overlays, no `npm run preview` (it needs the operator's laptop). After the merge the change
reaches the canary installation first: `fleet`'s `ship`, then its `status` and `logs` (skill `ship`). Say which part
only the canary will show.

## 5. Say what you ran

In the reply or the pull request: each command or run, and what it showed. If something did not build, start or pass,
give the error, not a summary of it. "Not checked" is only for what this sandbox cannot show, with the reason.
