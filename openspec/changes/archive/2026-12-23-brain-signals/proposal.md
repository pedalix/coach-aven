## Why

A month after the company brain became part of every project, its use was measured on the production
installation: the transcripts of all ten sandboxes over four weeks, 517 turns, beside the host's own files.

- The records are read. In 175 turns the agent read a record written in another session; a follow-up on a ticket
  the poller had investigated took 5 tool calls where the investigation had taken 31.
- The host does not see most of it. On one project the use log holds 21 turns with a read; the transcripts hold
  71. Agents read records with `cd <memory> && cat a.md`, and the log counts only a full path. Provenance ("used
  in N turns started by a person") and what `brain_history` tells the agent rest on that count.
- Nobody checks a record. Of about 220 records, 8 were revised after a person's reply, and of the 12 `/aven`
  commands people gave in those weeks none opened the memory. A signal that waits for people to come to the
  memory does not arrive.
- One project's `MEMORY.md` is 28.3 KB in 152 lines. A session loads the first 25 KB: its 19 newest records are
  in no session's start, and nothing says so.
- The nightly tidy runs without effect. On that project it took 28 turns in four weeks; all 17 findings left are
  investigations `open` for more than 30 days, which the tidy may only close when the record itself says how it
  ended. Each one buys three turns before it stops.

## What Changes

- **Reads are counted the way they happen.** A bare file name in a tool input that also names the memory
  directory is a read. A search that names no file is not, and neither is a name inside a markdown link.
- **The tracker's word.** Once a night, before the lint is read, the host asks the project's own trackers
  whether the tickets its investigation records name are resolved — a bounded number, with the reads the
  investigation poller already makes. The index carries the date, `brain_history` says it, and an `open` record
  with a resolved ticket is a finding the tidy can act on: it closes the record with the tracker's date.
- **An index over the load limit is a finding**, and the tidy shortens it to one short line per record.
- **An investigation that only stays open buys one tidy, not three.**

No flag: a host-side change of what is counted and when a turn starts. No new access: the tracker reads are
those of the investigation poller, for tickets the project owns.

## Impact

- `src/brain/` (`uses.ts`, `index.ts`, `lint.ts`, `tidy.ts`, `night.ts`, `store.ts`, `answers.ts`, new
  `tickets.ts`), `src/trackers/` (a ticket says when it was resolved), `src/pollers.ts`.
- `brain/<slug>/tickets.json` is new; `index.json` gains two optional fields. Both are derived.
- `docs/memory.md`.
