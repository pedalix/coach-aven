# Tasks

## 1. Reads

- [x] 1.1 `src/brain/uses.ts` `memoryNames`: bare names in an input that names the memory directory; not a search, not a markdown link — `uses.test.ts`

## 2. The tracker's word

- [x] 2.1 `src/trackers/`: `Ticket.resolvedAt` from YouTrack's `resolved` and Asana's `completed_at` — driver tests
- [x] 2.2 `src/brain/tickets.ts`: which tickets to ask about, what to keep, the index with the dates — `tickets.test.ts`
- [x] 2.3 `src/brain/index.ts`: `ticketResolved` per record; `src/brain/lint.ts`: `ticket-resolved` from the index, instead of `open-stale`
- [x] 2.4 `src/brain/store.ts` `refreshTickets`, `src/brain/night.ts`, `src/pollers.ts`: asked before the lint is read, by the project's own trackers — `night.test.ts`
- [x] 2.5 `src/brain/answers.ts`: `brain_history` says the date; `src/brain/tidy.ts`: how the tidy closes such a record

## 3. The index and the tidy

- [x] 3.1 `src/brain/index.ts`: the index file's bytes, lines and digest; `lint.ts`: `index-over-limit`; `tidy.ts`: the prompt, and the finding due again when the index changes
- [x] 3.2 `src/brain/tidy.ts` `tidyRuns`: one tidy for `open-stale`

## 4. The whole

- [x] 4.1 `docs/memory.md`: the lint, the use log, the tracker's word, the index limit, when the tidy stops
- [x] 4.2 `npm run typecheck` and `npm test` pass
- [x] 4.3 `openspec validate brain-signals --strict`; after the archive `openspec validate company-brain --type spec --strict`

## Workflow follow-up

- The change is archived in this pull request before the merge.
