# Home lists the projects and what they are doing; a thread opens without a page load

## Why

Home was a manual: a long cheat-sheet a person reads once, then scrolls past every day, and a bare list of projects.
Opening a thread of the room on screen was a page load: the page flashed, the navigation and the room were drawn again,
the room's place was restored from storage. Both were the last items of the UX review left after `web-thread-width`.

## What Changes

- **Home lists the projects** of the organisation shown: per project its room, how many threads are at work and wait
  for a person, its private conversation, and its most recently active thread (who, what about, where it stands,
  when) a click away; projects of other nodes the organisation opens too. The cheat-sheet stays, from the same source
  as Slack's Home, folded under the list: open on a browser's first visit.
- **A thread opens without a page load.** Opening, changing or closing a thread of the room on screen fetches that page
  and puts its content in place: the navigation, the rail, the room's scroll and the browser's history (back and
  forward) stay; the page's stream is reopened for the new thread. Anything else, or a swap that fails, is a page load.

Not in scope: rooms and private conversations of another project without a page load; Home's cheat-sheet text.

This change belongs to none of the seven blocks: it is how the web surface draws.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `web-chat-driver`: *Home page* lists the organisation's projects with their activity and folds the cheat-sheet; a new
  requirement for opening a thread without a page load.

## Impact

- **People of a running installation:** Home shows their projects' activity first; threads open at once. Addresses,
  bookmarks, the stream and every button are as before. Slack, Teams and WhatsApp unchanged.
- **docs/rollout.md:** no new access, no data deleted, a revert is the way back; no flag.
- **Code:** `src/chat/web/server.ts` (Home's rows, `orgCtx`), `pages.ts` (`homeProjectsHtml`, `homeManual`),
  `look.ts` (`roomDigest`), `webviews.ts` (`renderHomeView` without its list), `static/app.js` (`bindMain`, `swapTo`),
  `static/app.css`; `docs/web.md`.
