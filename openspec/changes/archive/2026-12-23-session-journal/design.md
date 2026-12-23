## Context

`memjournal.ts` mirrors memory records with two execs (a hash listing, then the files that differ) and restores
them into an empty sandbox with `uploadFile`. A transcript differs from a record in two ways: it is one large
append-only file (kilobytes to megabytes a turn, megabytes in all), and it must be back *before* the session
opens, not at the next prepare.

## Decisions

### D1. Append what the turn added, verified by a digest

One exec returns the file's size, the SHA-256 of its first N bytes (N = the size of the host's copy) and the
bytes after N, base64. When the digest equals the host's own, the copy is a prefix and the rest is appended;
otherwise — the CLI rewrote the file, or the copy belongs to an earlier container's file — the whole file is
read once more. Bounded by the size read at the start, so lines appended meanwhile wait for the next turn; and
only whole lines are kept, so the copy always ends where a transcript may end. More than 64 MB in one turn is
not copied.

Rejected: a hash listing like the memory mirror's (it would re-read a multi-megabyte file after every turn),
and `rsync` or a bind mount (the first needs a daemon or ssh into the container, the second is ruled out).

### D2. After the answer, for conversations

The copy runs where the memory mirror runs: once the answer is posted. A routine's, a tidy's or a review's own
conversation is not copied by its own turns — it is rebuilt from its prompt every time and has nothing to
resume. A failure is a log line; the turn stands.

### D3. Put back at the one place that decides to resume

`tasks.ts` already checks, before `--resume`, that the sandbox holds a real transcript, and starts fresh when
it does not. The put-back goes exactly there: host copy → `uploadFile` → the same check again. Nothing else
needs to know, and a container that still has its files never asks the host.

The live check found what stood in the way: a conversation the bot still held in memory reopened its session
in the new container without preparing the project — no clone, so the process started in a directory that was
not there and the turn hung, with or without a transcript. A session that reopens now looks for the checkout
first (one `test -d`) and, when it is gone, runs the project's preparation again.

### D4. What it deliberately leaves out

- **Unpushed work.** Worktrees are large, change with every command and belong in git. The docs say that a
  container created anew loses it, and to look before removing one.
- **Two-way memory.** With one sandbox per project the sandbox is the only writer and seeding an empty one is
  enough. Merging two sandboxes' memory is a design of its own (a record one sandbox lacks is recorded as
  removed today) and belongs to the change that adds a second sandbox.
- **Codex.** Its thread files are Codex's own format and place; a Codex conversation starts fresh in a new
  container, as today.

### D5. Retention and exposure

The copy is conversation text, tool results included, on the bot's host: directory 0700, file 0600, removed 90
days after the conversation's last turn (the chat's thread binding is forgotten after 45). Checked once a day
per project.
