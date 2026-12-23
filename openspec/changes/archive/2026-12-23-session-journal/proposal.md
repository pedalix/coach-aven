## Why

A project's sandbox is created once and kept, because everything a conversation needs lives in the container's
writable layer. The memory records already have a journal on the bot's host. The conversations do not: `claude
--resume` needs the session's transcript, a file in the sandbox, and a container created anew — an image
change, a move to another machine, a repair after a host fault — starts every conversation of the project from
nothing ("Lost the previous session context"). So containers are never recreated, images are never changed
under a project, and a sandbox host cannot be replaced without losing every open thread.

It is also the first step towards more than one sandbox for a project: a conversation that can be resumed
wherever its transcript is put is no longer tied to one container.

## What Changes

- **A copy after each turn.** Once a conversation's answer is out, the bot asks the sandbox for what the
  session's transcript gained and appends it to `sessions/<slug>/<session id>.jsonl` in the installation
  directory: one exec, only the turn's own lines in the usual case.
- **Put back before a resume.** When a conversation is resumed and the sandbox does not hold its transcript, the
  host's copy goes back first and the session resumes. With no copy either, the conversation starts fresh and
  says so, as today.
- **A container replaced under a running bot is prepared again.** A session that reopens where the project's
  checkout is missing runs the project's preparation first; until now such a turn hung.
- **Kept 90 days** after a conversation's last turn; file mode 0600.

With the exec and upload the memory journal uses — no mounts. No flag.

Not in this change: work that was not pushed (worktrees and branches are not copied), a Codex thread, a host
project, and merging the memory of two sandboxes — the memory journal still seeds only an empty sandbox.

## Impact

- New `src/sessionjournal.ts`; `src/tasks.ts` (the copy, the put-back before `--resume`), `src/turn.ts` (after
  the answer), `src/paths.ts` (`sessions/`).
- The bot's host now holds conversation text of every Claude conversation (it already holds the web chat's
  history, the answer log and, where switched on, raw chat events): `docs/security.md` names it.
- `docs/memory.md`, `docs/sandbox-drivers.md`: what a container created anew keeps and what it still loses.
