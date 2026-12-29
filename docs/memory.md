# Project memory

The host keeps two kinds of state for each container project. Claude Code and Codex
share Markdown notes through **Brain**. A private **session journal** lets each
provider resume its own conversation after the container is replaced. A provider
switch carries the project's knowledge forward without exporting private conversations
into the other provider's prompt.

## Decision (TL;DR)

- Both providers use the project's existing auto-memory directory. Claude discovers
  it natively. Codex receives the exact path and a bounded index as untrusted
  reference data at the first turn and on changes. Both can read and edit the same
  topics. The host applies the same record contract, Git journal, use log and lint.
- A sandbox rebuild seeds the empty directory from the host. A machine user's own
  host project keeps its existing backup-only behavior.
- Reading is exposed via `/aven memory` (the learned layer) and read-only `/aven prompt`
  (the deliberate layer); writing memory happens through normal conversation. Editing the
  prompt is deferred to [runtime config](runtime-config.md).
- The host mirrors memory after every turn and tidies it at night when its own check finds
  problems — the [company brain](#company-brain); sandboxes stay the source of truth.

## Background: the two Claude Code memory systems

Claude Code has two memory mechanisms, both loaded at the start of every session:

| | CLAUDE.md files | **Auto memory** |
| --- | --- | --- |
| Who writes it | you | **Claude itself** |
| Contains | rules, conventions | learnings, patterns, preferences |
| Location | repo `CLAUDE.md`, `.claude/rules/`, `~/.claude/CLAUDE.md` | `~/.claude/projects/<project>/memory/MEMORY.md` |
| Scope | project / user / org | per git repo (shared across worktrees) |

We use **auto memory** — the same `MEMORY.md` + topic-file system Claude Code uses
locally. Requires Claude Code **≥ 2.1.59**, on by default.

### Where memory sits in the prompt stack

CoachAven already layers project context (`buildSystemPrompt`, `src/prompt.ts`):

1. Orchestrator base (identity, repo layout, git flow — worktree/PR or direct commits — toolchain)
2. Project `systemPrompt` from the registry — *the deliberate layer, set by us*
3. Each repo's own `CLAUDE.md` — auto-loaded by Claude Code
4. **Auto memory** — *the learned layer, written by the agent*

Layer 2 is what we curate; layer 4 is what the agent accumulates. They are complementary:
deliberate vs learned.

## How it works in CoachAven

### Location

Auto memory lives at the Claude Code default path inside the sandbox:

```
/root/.claude/projects/<normalised-cwd>/memory/MEMORY.md   # index, loaded every session
/root/.claude/projects/<normalised-cwd>/memory/<topic>.md  # detail, loaded on demand
```

The CLI replaces every non-alphanumeric character in the path with a hyphen, including dots
and underscores in repository names. Aven shares that mapping with
`sessionTranscriptValid` (`src/tasks.ts`) for the transcript path — so no new path logic
is needed.

- **Single-repo project:** `cwd` is the repo checkout → memory is keyed by that repo and
  shared across its task worktrees and all threads of the project.
- **Multi-repo project:** `cwd` is the project root (not a git repo) → memory is keyed by
  the project root.

Either way it resolves to **one memory store per project**, shared across that project's
threads — which is exactly the project-level memory we want.

### Writing memory (automatic + explicit)

- **Automatic:** Claude decides what's worth keeping (build commands, conventions,
  debugging insights) and writes it during a turn. No action needed.
- **Explicit:** anyone says, in a normal turn, e.g.
  *"запомни для проекта: правки идут только в `caldora-app`, не трогай website"* →
  it becomes a standing note.

Writing is **not** a separate Slack command — it rides on the existing turn machinery.

### Reading memory: `/aven memory`

A read-only command that surfaces what the agent remembers about the current project's
channel:

- `/aven memory` → dumps `MEMORY.md` (private/ephemeral reply).
- `/aven memory <topic>` → dumps a specific topic file.

Implementation: `exec` into the project's `proj-<slug>` sandbox and `cat` the file at the
derived path. No sandbox-waking persistence layer, no `autoMemoryDirectory`. Reading a
small markdown file while the live `claude` may be mid-write is a benign race (worst case:
a momentarily truncated read), acceptable for a read-only view.

### Reading the prompt: `/aven prompt` (read-only)

The symmetric inspect command for the **deliberate** layer: `/aven prompt` shows the
current project system prompt (the `systemPrompt` from the registry — what `buildSystemPrompt`
layers in). Read-only and private, it ships **with the memory phase** so both layers of the
agent's context are inspectable. Reads straight from the in-memory `registry`, no sandbox
needed. **Editing** the prompt from Slack is a separate feature — see
[runtime config](runtime-config.md).

### Loading

The first 200 lines (or 25 KB) of `MEMORY.md` are auto-loaded into every session; topic
files are read on demand by the agent. This is Claude Code behaviour, not ours.

## Prerequisites — verified

Checked on the live `proj-caldora` sandbox via a sandbox exec script (since removed) (2026-06-26):

1. **Claude Code version** — `2.1.183` (≥ 2.1.59 required). ✓
2. **Auto memory writes files in our headless mode** (`--dangerously-skip-permissions`,
   `stream-json`) — confirmed, with no `settings.json` (so it's on by default). ✓

Observed in `caldora` (cwd `/root/work/caldora` → `/root/.claude/projects/-root-work-caldora/memory/`):

```
MEMORY.md                          # index
project_caldora_overview.md        # repos, worktree workflow
project_caldora_admin_structure.md # routes, observability, log channels, testing
project_eguma_voucher_sync.md      # sync flow + 2026-06 incident, PR #17, follow-ups
```

Content is genuinely useful (architecture, an incident with its PR, remaining actions),
in the same `MEMORY.md`-index + frontmatter-topic-file format Claude Code uses locally.

Fallback (only if this ever stops working): a self-managed `memory/<slug>.md` injected as
prompt layer 2.5. Not needed today.

## v1 scope and limitations

- **One sandbox per project.** The journal seeds an empty sandbox; it does not merge the memory
  of two sandboxes (a file one of them lacks is recorded as removed).
- **No Slack editing of memory.** Writes are conversational only; `/aven memory` is read-only.
- **No cross-project sharing.** Each `proj-<slug>` sandbox is isolated, so memory is too —
  by construction.

## Memory journal (durability + history)

After every turn the bot mirrors the project's memory dir into a **per-project git repo** at
`./memory/<slug>/` (next to `state.json`: server-owned, gitignored, deploy-excluded): one exec lists a hash per
memory file, the files that differ from the host's copy are read back and committed (`turn <id>`). A turn that
changed nothing costs that one exec; a failure is logged and the answer stands. One repo per project → no
cross-project collision.

- **History / reconstruct:** each change is a commit, so `git log` reads as a changelog and any past state is
  recoverable by checkout. `/aven memory log` shows the history.
- **Restructurable:** the journal is plain git — compact, branch, or roll back a bad edit.
- **Durability:** on the rare rebuild (image swap, a lost sandbox host), `restoreMemoryIfEmpty`
  seeds a fresh sandbox from the journal HEAD — but only when the sandbox has no memory yet,
  so a warm sandbox (the newer source of truth) is never overwritten.
- **Offline reads:** `/aven memory` serves the journaled host copy without waking the
  sandbox; `/aven memory live` forces the sandbox's current state.

The sandbox stays the working source of truth; the journal is the durable, restructurable
log. Implemented in `src/memjournal.ts` (host git + sandbox file IO; pure helpers tested).

## Session journal

A Claude session uses `~/.claude/projects/<working directory>/<session id>.jsonl`.
Codex uses a dated `~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<thread id>.jsonl`.
Both feed the session journal (OpenSpec `session-journal`, `src/sessionjournal.ts`,
`src/codexjournal.ts`). Codex retains its original rollout basename so the date directory
can be recovered. The adapter checks the UUID, path, uniqueness and first metadata record.
On a fresh profile Aven supplies the restored path with the thread id at resume.
The journal never backs up the surrounding login files or the local account database.

- **After a turn** of a conversation, once the answer is out, one exec asks the sandbox for what the transcript
  gained since the host's copy: its size, the digest of the part the host holds, and the rest. The usual case
  appends a turn's lines; a file that is not a continuation of the copy is copied whole. Whole lines only. A
  failure is logged and the answer stands.
- **Before a resume**, when the sandbox does not hold the transcript and the host does, the file is put back
  (`uploadFile`) and the session resumes. With neither, the conversation starts fresh and says so, as before.
- **A container replaced under a running bot.** A session that reopens in a container without the project's
  checkout prepares the project again first — tooling, clones, the memory from its journal. Before, the process
  started in a directory that was not there and the turn never answered.
- The installation stores native files under `sessions/<slug>/` with directory mode
  0700 and file mode 0600. A copy untouched for 90 days is removed. Treat these
  as sensitive material, including tool results. The Brain index contains no raw
  transcript. No team board exposes a CLI session id.
- A host project keeps its own history locally. A routine or review outside the
  conversation loop has no separate archive hook. Worktrees, unpushed branches
  and a Claude session moved by its CLI to another directory have no recovery guarantee.

### Web team projects

Web teams have separate Unix homes. Aven uses the same three installation roots
(`sessions`, `memory`, `brain`) with a key of `<slug>__<owner digest>` to prevent
a reassigned project from inheriting another operator's private history. The primary
participants receive a fresh working copy before a turn. Aven remembers the hashes
on dispatch, including across restart, and commits only changed Markdown files.
When two members change one topic, the later edit is kept as a linked alternative
for reconciliation. A missing file in a private home cannot delete a peer's note.

Each copy is limited to 128 Markdown files of up to 32 KiB each and 512 KiB total.
Use short ASCII topic names. The transfer skips symlinks, special files, oversized
notes and detected secrets or personal data. Transfer failures appear on the board.
Independent readers and the final reviewer have their own session journals and
receive no team Brain records. The answer log never receives private team messages.
Pinned operator decisions remain separately revocable.

To verify a deployment, use a throwaway project. Have Claude record an invented
marker in a topic, keep its value out of the index and have Codex state and revise
it in a new conversation. A fresh Claude conversation must see the revision.
Check two commits, three native transcripts and the corresponding Brain uses.
On disposable profiles, restore each CLI separately and ask for the original marker
without reading the revised note. Check continuity by id and by the appended bytes.

## Company brain

Part of every project, with no flag and no switch (OpenSpec `company-brain`). The host turns the agent's own
memory files into records a team can rely on, without a model on the host.

- **The record contract.** Every session's prompt has two paragraphs: a record carries a `kind`
  (`investigation`, `domain`, `method`, `decision`), an investigation a `status` and a `ticket`, and an answer
  that rests on a record nobody corrected says so. Claude Code documents no format for these files and rewrites
  their frontmatter — it moves a key it does not know under `metadata:` — so the host reads each key from the
  top level first and from `metadata` otherwise (the probe's `memory-keys-survive-edit`, `docs/cli-probe.md`).
- **The index.** `brain/<slug>/index.json` in the installation directory lists every record: its file, title,
  `kind`, `status` and `ticket` when its frontmatter carries them, when the host first saw it, when its
  content last changed, and when the tracker resolved its ticket (below). It also holds the size of `MEMORY.md`
  itself, in bytes and lines. No record text.
- **The lint.** `brain/<slug>/lint.json` lists what code can find: a record without a kind, an investigation
  without a status or `open` for more than 30 days, an `open` investigation whose ticket the tracker has
  resolved (listed as that, not also as stale), several records for one ticket, a file `MEMORY.md` does not
  link and a link without a file, an e-mail address or an international phone number (the pattern and a count,
  never the text), a `MEMORY.md` longer than a session loads, and a repository's `CLAUDE.md` that changed since
  the last tidy.
- **The index has a limit that is not ours.** A Claude Code session loads the first 200 lines or the first 25 KB
  of `MEMORY.md`, whichever comes first, and nothing tells the agent that the rest was dropped: on one project a
  28 KB index left its 19 newest records out of every session's start. The lint reports an index over either
  limit and the tidy shortens it to one short line per record. The ceiling stays: about 200 records per project
  before the index needs another shape.
- **The use log.** `brain/<slug>/uses.jsonl`: one line per turn that read or changed a record — the time, the
  conversation, what started the turn (a person, a routine, a poller, another agent) and the record names. No
  text. "Changed" is the mirror's diff. "Read" is a heuristic over the turn's tool inputs: a memory file named
  by its path, and a bare file name in an input that also names the memory directory (`cd …/memory && cat
  a.md`) — the way agents read three records in four, which the first version did not count. Still not counted:
  a search that names no file, whose hits are in its output. A name inside a markdown link is the index being
  written, not a record being read.
- **The tracker's word.** During the tidy hour, before the lint is read, the host asks the project's own
  trackers about the tickets its investigation records name: at most 40 a night, `open` records first, a
  ticket found resolved never again. The answers are in `brain/<slug>/tickets.json`. It is the one fact about a
  record that comes from people's own work without anyone opening the memory — and it says that the ticket
  was closed, not that the record is right. The reads are the investigation poller's: same credentials, same
  tickets (a ticket the project does not own is ignored).
- **Provenance.** From the use log the index carries per record how many turns started by a person used it,
  when last, and when it was last *revised after a person's reply* — changed by a person's turn in a
  conversation that had already used it. Nobody marks anything and the agent cannot write it. It is evidence
  of attention, not verification: a record used fifty times and never revised is still unchecked.
- **The answer log.** `brain/<slug>/answers.jsonl`: for a turn that read or changed an `investigation` record,
  the question as the sandbox received it, the answer as posted, who asked, the records, their tickets and the
  thread link. Not written for a marked (cross-domain) or shadow conversation, nor for a direct message or a
  command's own conversation — the log is read by the whole project. The nightly tidy logs no answer.
- **`brain_history`.** A host tool on the session's own channel: for a ticket id or a record's file name it
  returns the record's provenance, the date the tracker resolved its ticket when it has, and the logged answers
  oldest first, each with how many turns followed in that conversation (from the usage log). The project is the
  caller's; another project's ticket finds nothing.

### The nightly tidy

The one upkeep pass. It replaces the dream (a scheduled consolidation turn people had to switch on, which swept
session transcripts every night): there is no command, no routine and no schedule to set.

- **What starts it.** During the 03:00 hour (`AVEN_TZ`), after the project's [housekeeping](housekeeping.md)
  when that is due, the host reads each project's `lint.json`. Nothing due →
  no turn, and a stopped sandbox stays stopped. Otherwise one turn gets at most 15 findings, oldest first, so
  an existing project's backlog drains over nights.
- **What it may do.** Memory only: the prompt forbids code, branches, pull requests and edits to any
  `CLAUDE.md`, and it does not read transcripts. It resolves the findings it was given and touches no other
  record.
- **A resolved ticket.** An `open` record whose ticket the tracker resolved is closed by the tidy: with the
  status the record's own text supports, or `closed` and one line with the tracker's date. It never writes an
  outcome the record does not hold.
- **When it stops.** A finding given to three tidies and still listed no longer starts one — a false positive
  of the personal-data pattern must not buy a turn every night. An investigation that is only `open` for too
  long gets one: all a tidy can do is read the record, and a second reading of the same text finds the same
  (a month of nightly turns on one project, most of them without a change). Either stays in the lint, and a
  record someone changes later is due again.
- **`CLAUDE.md`.** The mirror also notes, per repository, git's id of `CLAUDE.md` on the default branch as last
  fetched (`origin/HEAD`) — not the file in the checkout, which conversations in worktrees never update, and
  nothing is pulled. A repository git cannot read just then keeps what was known about it. The first one is a
  baseline; a change is one finding, and the tidy that was given it brings contradicting records into
  agreement with the file. The finding is judged from the digests in `tidy.json`, so a project whose mirror
  keeps failing is not tidied for it night after night.
- **What it leaves.** Nothing in chat. The journal commit (`turn tidy-<day>`), a log line and a usage record
  under the key `cron:tidy:<slug>` (`/aven usage`); the counts live in `brain/<slug>/tidy.json`.
- **No races.** A project with a live turn is left for the next minute of the hour; a failed tidy is not
  retried that night.

The index and the lint are derived: delete them and the next turn rebuilds them from the mirror and the use
log. The two logs are not: deleting `brain/<slug>/` forgets what was answered; `tickets.json` is asked for
again over the next nights. Not there yet: the `/aven memory open` / `unchecked` forms. Implemented in
`src/brain/` (pure parts tested apart; `night.ts` runs one project's tidy, `tickets.ts` chooses what to ask
the trackers), `src/trackers/`, `src/memjournal.ts`, `src/pollers.ts` and `src/hostrouter.ts`.

## Reading another project's memory

A project's agent can read what a neighbouring project's agent recorded: each project's memory is a tool of its node,
`memory-<slug>` (OpenSpec `shared-tools`; `src/brain/memorytool.ts`). It needs `RULES=1`
([`runtime-config.md`](runtime-config.md#node-tools-tools)). Two steps, both the node's operators':

1. **Plug it in.** In `projects.config.json`, the reading project names the memory in its `tools` field. Here `ops`
   reads `caldora`'s:

   ```json
   {
     "projects": [
       { "slug": "caldora", "repos": ["Bluefin/caldora"] },
       { "slug": "ops", "repos": ["Bluefin/ops"], "tools": ["memory-caldora"] }
     ]
   }
   ```

   `/aven reload`; the next new session of `ops` has the server `memory-caldora`.
2. **Write the rule.** Plugging it in lets nobody read it: the node's operators' own sessions may, everyone else's
   needs a rule ([`rules.md`](rules.md)):

   ```
   aven allow project:ops call tool:memory-caldora
   ```

**What is returned.** Two functions. `records` lists each record: its file name, `kind`, `status`, `ticket`, its
provenance and when its content last changed. `record` with a file name (`refunds.md`) returns that record's index
line and its text. Both read the host's copy (`memory/<slug>/` and `brain/<slug>/index.json`) as the last turn that
ended left it: a call starts no turn and wakes no sandbox, and nothing is written. A project that wrote no record lists
none; a name that is not a record is a tool error naming it; a result over 256 KiB is `too large`.

**What is not.** The answer log and the use log (`answers.jsonl`, `uses.jsonl`): what people asked in the project's
conversations, and which conversations used a record. The record's provenance is the only trace of them.

**Its organisation.** A memory of an organisation's project belongs to that organisation: only a project of that
organisation, or of none, may plug it in, and nothing asked in another organisation's name reaches it. A project's own
sessions read their memory in their sandbox as before; `brain_history` is unchanged. Every call leaves a line in the
record ([`security.md`](security.md#tools-of-the-node)).

## Deferred / future

- **Editing the prompt from Slack** → [runtime config](runtime-config.md). The read-only
  `/aven prompt` ships here in the memory phase; the modal editor, `state.json` overrides,
  and `/aven prompt reset` live in that doc's phase.

## Command summary

| Command | Effect |
| --- | --- |
| *(normal turn)* "запомни для проекта: …" | write a standing memory note |
| `/aven memory` | read the project's `MEMORY.md` — journaled host copy, no sandbox wake (private) |
| `/aven memory <topic>` | read a specific memory topic file |
| `/aven memory live [topic]` | force-read the sandbox's current memory (wakes it if asleep) |
| `/aven memory log` | show the per-project memory snapshot history |
| `/aven prompt` | read the project's current system prompt (read-only; private) |
