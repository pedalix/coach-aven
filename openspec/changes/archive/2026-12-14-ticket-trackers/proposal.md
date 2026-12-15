# Proposal

## Why

A tag on a YouTrack ticket starts a read-only investigation in the project's channel. The poller, the prompt and the
cards name YouTrack throughout, so a team that plans in another tracker cannot have the same. The first such team
keeps a development board in Asana: its tickets are read by developers, not by a support desk.

## What Changes

- **A tracker interface** (`src/trackers/tracker.ts`): the tagged tickets, one ticket with its comments and files, who
  tagged it, which project owns it, and who reads the write-up. It has no method that writes.
- **YouTrack becomes a driver** of it (`src/trackers/youtrack.ts`). Its settings, routing, prompt and thread stay.
- **An Asana driver** (`src/trackers/asana.ts`): `ASANA_TOKEN`, `ASANA_TAG` and `ASANA_PING` in the installation's
  `.env`, `asanaProjects` (board gids) in the project.
- **A write-up for developers**: the verdict, the evidence with files and log entries, the smallest fix. The driver says
  which of the two write-ups its readers get.

Not in this change: posting back to a ticket. "Report to YouTrack" stays as it is until the agent can comment through
the project's own tools.

## Impact

`src/pollers.ts`, `src/prompts.ts`, the ticket cards of the three chats, `src/attachments.ts` (an address that expires is
asked for again at the download), the settings' documents. An installation without the new settings behaves as before,
but for the wording of the help line and of a ticket that could not be loaded.
