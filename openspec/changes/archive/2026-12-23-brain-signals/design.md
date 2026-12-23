## Context

`company-brain` (design D1–D9) derives everything on the host from the mirror and the turn's stream. This change
keeps that rule and corrects four places where a month of real use showed the derivation to be off. The
decisions continue that design's numbering.

## Decisions

### D10. The tracker's word is a date, not a verdict

What a team can rely on needs a signal that somebody outside the agent looked. People do not give one in the
memory: they never opened it, and five answers in four weeks were rated. They do close tickets. So the host asks
the trackers whether a record's ticket is resolved and keeps the date.

It deliberately says no more than that. Whether the ticket was closed *the way the record proposed* would need a
model to compare two texts, and its answer would be one more unchecked claim. The date is a fact from people's
work; `brain_history` states it beside "checked by nobody", and the reader weighs it.

- **When.** In the tidy hour, before the lint is read: host files and tracker reads only, so a stopped sandbox
  stays stopped. Bounded: 40 tickets a night per project, `open` records first, then the ones asked longest
  ago. A ticket found resolved is never asked about again; one asked in the last half day is skipped, because
  the scheduler ticks every minute of the hour while a project is busy.
- **Whose tickets.** The first tracker that serves the project, knows the id and owns the ticket for that
  project. A record naming another project's ticket learns nothing. These are the investigation poller's reads.
- **Failure.** A tracker that cannot be reached answers nothing; the ticket keeps what was known and is asked
  again the next night. The tidy runs either way.
- **What the tidy does with it.** An `open` record with a resolved ticket gets the status its own text supports,
  or `closed` and one line with the date. Never an outcome the record does not hold.
- **One finding per record.** Such a record is listed as `ticket-resolved` and not also as `open-stale`.

Rejected: a confirm button (decided against earlier; nobody presses the ones that exist), and asking the tracker
at every turn (the lint must not cost a network call per turn).

### D11. A read is a name beside the memory directory

Three reads in four name the directory once and the file bare. The shell's directory does not outlive a
command that left the working directory, so both are always in one tool input: such an input's `*.md` names are
candidates, and only names of records the host holds are kept. Left out on purpose: a search that names no file
(its hits are in the output, which the host does not parse), and a name inside a markdown link — an index being
written would otherwise count every record as read by that turn.

Rejected: parsing tool results for file names. It would count a `grep` hit as a read of the record, and the
host would have to hold tool output it does not hold today.

### D12. The index has a ceiling that is the CLI's

A session loads the first 200 lines or 25 KB of `MEMORY.md`. The lint reports an index over either (25,000
bytes: on the measured index the lines past that were absent from the session's instructions), and the tidy
shortens it. With one short line per record that fits about 200 records. Beyond that the index needs another
shape (an index of indexes); the finding then stays in the lint after three tidies, which is the honest state.

### D13. One tidy for a record that only stays open

For `open-stale` a tidy may only set the status the record itself supports. On unchanged text a second and
third reading find what the first did. The count for that finding is one; every other finding keeps three, and
a record that changes is due again as before. With D10 the records worth a turn arrive as `ticket-resolved`.

## Risks

- A tracker reports a ticket resolved that is later reopened: the record stays closed with the date. Accepted:
  a reopened ticket reaches the agent as a new investigation, which reads the record.
- The read rule counts a record whose name another record's heredoc body mentions. Accepted: rare, and it errs
  toward a use, where the old rule erred toward none.
