# Proposal

## Why

A finished investigation offers "Report to YouTrack": a dialog for instructions, a draft turn, a second dialog to edit it,
a store for drafts. In five months it served one investigation in twenty-three. It knows one tracker, and the bot holds a
write path to it that no project setting governs. A project's own tools can do the same from the conversation: "put this
on the ticket".

## What Changes

- **The button goes**, with both dialogs, the draft turn, the drafts on disk and the bot's own write to YouTrack.
- **A comment on a ticket is a tool of the project**, from its MCP server. The server decides what it may write and who
  sees it; the bot's poller only reads.

## Impact

An installation that used the button needs a comment tool on its YouTrack MCP server first. Buttons in old threads stop
answering. The `drafts/` directory is no longer written; what is in it can be deleted.
