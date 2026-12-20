# The thread's width is the viewer's, and the frame after a UX review

## Why

A thread holds most of what a person reads (the agent's code, tables, the steps), yet the panel beside the room took
the smaller share of the screen, and nothing let a person widen it. A UX review of the web chat as it shipped found more
to fix cheaply: a thread's header did not say what the thread is about, the room did not show which threads are at work
or wait for an answer, times were the server's clock with no day, prose ran to 150 characters a line, and on a phone a
thread's header carried two controls where one is needed.

## What Changes

- **The thread panel's width.** A divider between a room and its thread: dragged (or ← → / Home / End) to share the
  width, double-clicked back to the default (the thread 55%); ⤢ in the thread's header gives the thread the whole width
  and gives it back. The browser keeps both, applied before the first paint. Where both would not fit (under 1200px),
  the thread takes the width with ← to its room, as on a phone.
- **A thread's header** shows its first message on one line and `#room · N replies`, the room linked.
- **A thread's line in the room** says *Working*, *Needs you* (an agent question waits) or *Failed*.
- **Times** in the viewer's clock, a line at each day's first message.
- **Reading and acting:** prose at most ~72 characters a line (code, tables, cards keep the width); View PR the
  stand-out button, Cancel and the rating quiet until pointed at; the organisation menu as plain rows; the frame's
  emoji replaced by line icons; on a phone no ☰ in a thread (← is there) and a tap on a thread's message opens it.

Not in scope (the review's other points, each its own change): the working message's text (shared with Slack and
Teams), Home as a list of projects with their activity, swapping a thread in without a page load.

This change belongs to none of the seven blocks: it is how the web surface draws.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `web-chat-driver`: the narrow-screen requirement also covers a screen too narrow for both panes and a thread's header
  without ☰; new requirements for the panel's width, the thread's header, a thread's state in the feed, the viewer's
  times and the tap on a touch screen.

## Impact

- **People of a running installation:** the web chat's thread panel opens wider and can be resized or made full width;
  rooms show which threads work or wait; times change to each viewer's clock. Nothing else moves; Slack, Teams and
  WhatsApp are unchanged.
- **docs/rollout.md:** no new access, no data deleted, a revert is the way back; no flag.
- **Code:** `src/chat/web/pages.ts`, `look.ts` (`threadState`), `server.ts` (the state per thread, the `head.js`
  asset), `static/app.css`, `static/app.js`, the new `static/head.js`; `docs/web.md`.
