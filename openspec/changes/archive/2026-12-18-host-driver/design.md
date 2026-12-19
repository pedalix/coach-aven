# Design: the host driver

## Context

`SandboxDriver` (`src/driver.ts`) is the bot's one seam to where a session runs: a warm named place, exec, upload,
persistent FIFO sessions. ssh-docker maps it onto containers on a Docker host. A node's operator asked for sessions
on the node's machine itself, as its user, the way a terminal there runs `claude` — and offered to discuss
guardrails. The bot runs in a container on that machine (laptop/WSL, a Mac mini), so "local" for the bot is its own
container, not the machine.

## Decisions

**D1 — A driver, chosen per project; the machine by one setting per node.** `"driver": "host"` on a project, and
`HOST_SSH` (an ssh target, or `local`) on the node. Not a project type: a host project is an ordinary project (rooms,
prompt, routines, tools, memory) whose sessions run elsewhere. `SANDBOX_DRIVER=host` is refused: the whole node on its
machine is not something to switch on by one variable. Rejected: a `host` field per project naming a machine — the
driver must reach the machine from a peek that knows only a sandbox name (idle stop, `/aven memory`, Restart
session), and one machine per node is the use asked for.

**D2 — The ssh-docker transport and sessions, without the container.** The scripts go to `sh -s` on the machine
instead of `docker exec -i <c> sh -s`; the FIFO session, the stream (replay + follow), the running probe (pid alive and
its stdin this session's FIFO, else the pid file) are ssh-docker's, under `~/.coach-aven/<name>/sess`. What differs is
what an ssh session needs to let go of its children: both processes of a session have every descriptor on a file or
the FIFO and run under `nohup`; the FIFO's write-end holder is a shell loop (GNU and BSD `sleep`/`tail` differ). The
session's command runs in the user's login shell (`$SHELL -lc`), with the usual install directories appended to PATH,
so `claude` is found as in a terminal.

**D3 — Nothing seeded; the machine's own configuration.** `claudeLaunch({ host: true })` drops what the bot imposes
in a sandbox: the pinned CLI on PATH, the credit variable, the git identity, the attribution `--settings`,
`IS_SANDBOX`/`DISABLE_AUTOUPDATER`, `--strict-mcp-config`. It keeps what the bot reads the session by: stream-json both
ways, `--permission-prompt-tool stdio` with `--dangerously-skip-permissions` (the bot answers AskUserQuestion), model,
effort, prompt, resume, the ledger flag. The credit is the machine user's login, as the operator chose; a turn's usage
record carries no credit kind (it counts as a subscription's). The bot-served tools need nothing on the machine: they
are registered over the control channel.

**D4 — Paths from the handle.** `SandboxHandle` gains optional `home` and `filesRoot` (absent: `/root`, a container's).
The host handle's are the user's `$HOME`, learnt by the warm-up's probe, and `~/.coach-aven/<name>`. The inbox, the
outbox, the transcript check and the memory directory are built from them; a sandbox's are unchanged. The transcript's
directory uses the CLI's full rule (every character but a letter or a digit as `-`): a machine's paths have dots and
underscores a `/root/work` path never had.

**D5 — The gate is in the engine, on who spoke.** Every way a turn starts reaches `liveTurn` or `runAsk`; both ask
`hostTurnRefusal` (pure, `src/hostproject.ts`) before anything else, so a refused turn opens no session. A turn runs
when its speaker (`turnSpeaker`: a person's conversation only) is an operator the speaker's surface names
(`namedOperator` from the composition root: a surface's `isOperator`, else `/aven operators` with
`OPERATOR_CONTROLS`), in the home workspace; or when it runs a routine such an operator created. The "everyone is an
operator" default of a Slack node that names nobody does not count: on such a node nobody drives a host project until
one is named. Refused: another agent's task (`origin`), a poller's or autofix's (`automatic`), a turn without a
speaker, another node's person (node-chat names no operators), a client workspace's. Rejected: gating in each chat
handler — the engine is the one place every entry passes.

**D6 — The configuration keeps the outside out.** A load refuses, on a host project, every field that lets something
outside the node start a turn or that the driver never acts on: `organisation`, `messaging.accept`/`skills`, tracker
prefixes, `mcp`, `sandbox`, `cliVersion`, non-empty `repos`, `gitFlow`/`githubAuth`/`githubReadOrg`/`composerAuth`;
and a `hostDir` anywhere else. `repos` may be left out. The chat's configuration edits (`add`, `plug`, `unplug`,
`undo`) write no `driver`, so no proposal makes a project a host one; only a hand edit does.

**D7 — What a sandbox does that a machine must not.** Housekeeping (Docker prune, CLI pin, worktree reap) and the
nightly memory tidy skip a host project; the memory restore never runs (nothing is written into the user's `~/.claude`); the mirror
reads it into the journal (D9). The idle stop ends the project's sessions (the processes and their directories) and parks
the project; the next turn resumes with `--resume`, as after a container's stop.

**D9 — What a review of the branch found.** (1) A session must leave nothing behind when it ends: the FIFO's holder is
`sleep` itself (a shell loop's `sleep` child kept the write end open after the shell was killed), the launch `exec`s
claude through the login shell so the recorded pid is claude, and a stop also kills the recorded processes' children.
(2) An answer to the agent's question steers the turn on the machine: its buttons ask the turn gate's rule of the
clicker (`PendingQuestion.mayAnswer`). (3) The probe resolves the home's symlinks (`pwd -P`), or the running probe never
matches the FIFO's path the kernel reports. (4) `/aven memory` and its buttons served the machine user's auto memory
(the bot's journal copy, or the live file) to whoever may run commands in the room. The maintainer wants the copy —
it is a backup of that memory — so the mirror runs, read-only on the machine, and the two reads ask the turn gate's
rule of the reader (`engine.hostRefusal` with the reader's `cmd:` key). Other projects and nodes reach the journal
only through `memory-<slug>`, which an operator plugs in and a rule opens.

**D8 — A Mac.** No `/proc`: the running probe falls back to the pid file (ssh-docker's rule where the link cannot be
read). No coreutils `timeout`: the host exec runs without it, and the transport's kill 30 s later ends the call. The
outbox read and the memory mirror use `base64 < file` and `sha256sum`-or-`shasum -a 256`, in a sandbox too: the bytes
read are the same.

## Risks

- **Whoever drives it has the machine.** The gate (D5) and the configuration (D6) keep it to the node's named
  operators; the prompt asks the agent to confirm what is hard to undo, which nothing enforces. A secret the agent
  reads can reach the chat: the scrub catches known formats only.
- **The CLI floats.** The machine's `claude` updates itself; a version the probe has not measured warns once.
- **The machine sleeps or reboots.** A turn fails with the transport's error; after a reboot the sessions are gone and
  the next turn resumes with `--resume`.
- **macOS privacy.** A process started by sshd may lack Full Disk Access to `~/Documents`, `~/Desktop` or Mail until
  the operator grants it; the operator's docs say so.
