# Design

## Context

The web chat is server-rendered (`src/chat/web/pages.ts`) with one stylesheet and one script
(`src/chat/web/static/app.css`, `app.js`) under a strict CSP (no inline script or style). The page scrolls as a
whole: the sidebar is `position: sticky` beside it on a desktop and a static strip above it under 760px, the composer
is `sticky` at the bottom of `main`, and `app.js` scrolls the window to the bottom once, at load. A room page lists
thread cards newest-activity first under its composer; a thread is a page of its own. Each page holds one stream
(`/stream?conv=…[&thread=…]`): a room's stream sends `thread` events (a re-rendered card), a thread's sends `msg`
events, and both send `side` events for the sidebar's unread. Organisations are collapsible `<details>` groups
(`groupedNav`), folded state in `localStorage`.

## Goals / Non-Goals

**Goals:** the layout of a team messenger on desktop and phone with the same pages, addresses and stream; every
existing feature (buttons, dialogs, files, unread, far rooms, the Node page) works in the new frame.

**Non-Goals:** client-side routing, a component framework or a build step; a native app; changing what any message
says.

## Decisions

### D1. Keep the pages server-rendered; no framework, no ready-made chat

The layout is CSS and a few hundred lines of script over the pages there are. A framework (React, a component kit)
brings a build step and a second way to render what `pages.ts` renders for the stream. A ready-made chat server
(Mattermost, Rocket.Chat, Matrix/Element) was weighed and set aside: an extra server and database per installation,
its own users and history, OIDC behind a paid plan (Mattermost, Rocket.Chat) or no message buttons (Matrix), and the
organisations and other nodes' rooms rebuilt on its API. Our driver layer still allows one as an additional surface.

### D2. The frame: a grid of the viewport's height, the feed the only scroller

`body` is a grid `rail | nav | main | panel` of height `100dvh` (fallback `100vh`) with `overflow: hidden`; each
conversation column is a flex column `header / feed / composer`, the feed `overflow-y: auto`, the composer a plain
flex item (not sticky) padded by `env(safe-area-inset-bottom)`. The viewport meta adds
`interactive-widget=resizes-content`, so a browser that honours it (Chrome on Android) shrinks the layout with the
keyboard; for one that does not (Safari on iOS) `app.js` sets `--app-h` from `visualViewport.height` on its `resize`
event, and the grid uses it. Rejected: keeping the window scroll and fixing `sticky`: the address bar's show and hide
moves a sticky composer, and the navigation still scrolls away.

### D3. Stick to the bottom with a ResizeObserver

`app.js` keeps `stuck` = "the feed is within 80px of its end", updated on the feed's `scroll`. A `ResizeObserver` on
the feed's content re-scrolls to the end while `stuck` — that covers a late font, an image or a code block, and the
keyboard (the feed shrinks). A message arriving while not `stuck` shows the "New messages" button at the feed's
bottom; pressing it, or scrolling to the end, hides it. The one-off `scrollBottom()` at load goes.

### D4. Workspaces as a pure module; every workspace in the DOM, one shown

`src/chat/web/workspaces.ts` (pure, tested) turns the projects, `OrgNav` and the far rooms into the list of
workspaces — id, title, its rooms and private conversations, its far rooms and missing lines, the buttons of its menu
— and picks the page's: the workspace of the page's project or far room, else the `aven_ws` cookie when it names one
of the viewer's, else the first. The cookie is a preference, not a credential: set on every page that has a
workspace, read only to choose among the viewer's own. The layout renders every workspace's lists and shows the
chosen one (`hidden` on the rest), so the `side` events and `paintUnread` keep working across workspaces unchanged,
and the rail's count is the sum of a workspace's link badges, as a collapsed group's heading is today. A switch goes
to the workspace's last page this browser opened (`localStorage`), else `/?ws=<id>`. A node with one workspace
renders no rail. The folded-groups key in `localStorage` is removed once by `app.js`.

### D5. The room feed and the thread panel are one page

`/r/<slug>` is the feed; `/r/<slug>/t/<id>` is the same feed with the thread in the panel (`body.has-panel`). The
far room (`/n/<org>/<node>/<slug>[/t/<id>]`) follows the same rule. A feed item is the root drawn by `messageHtml`
plus a replies line (count, the last reply's time, its plain preview, the unread badge with the same `data-news` /
`data-seen-key` the card has). The feed is ordered by the root's time, oldest first; the far room's cut keeps the
newest roots. The page's stream gains `panel=<id>`: the server then sends `thread` events for every root (the feed
item) and `msg` events for the panel's thread, so one stream still serves one page. Opening another thread is a
page load; before it `app.js` stores the feed's `scrollTop` in `sessionStorage` and restores it when the next page
is the same room. Closing the panel is a link to the room. Rejected: fetching the thread and swapping it in (a client
router, a second stream to manage) — worth it later only if the reload is felt.

Under 760px `body.has-panel` hides the feed and shows the panel full width, its header with a back arrow to the room.

### D6. The narrow screen: the navigation is a full-screen layer

Under 760px the rail and the navigation are a full-screen layer opened by the header's menu button
(`body.nav-open`) and closed by choosing a conversation or the button again; the Home page opens with it open,
because on a phone the list of rooms is the start. The workspace switcher is the row of workspaces at the top of the
layer.

### D7. The workspace menu is a `<details>` dropdown

The workspace's name heads the navigation as a `<details>`: the viewer's name, 🔔 notifications, "Sign out", and the
workspace's buttons from D4 ("Sign in", "Nodes", the link "Node", "Add organisation" — each where it is offered
today). No script opens it; `app.js` closes it on a click elsewhere. The top bar (`header.top`) goes.

### D8. Messages: avatar, name, time, no frame; runs grouped

`messageHtml` draws an avatar (the author's initials on a colour picked from a hash of the author's id; the bot's
mark for CoachAven), the name, the "App" tag on the bot's messages, the time, and drops the frame and the tinted
bubble (a private reply keeps its "only you" tag and a faint background). A message continues the one above it —
no avatar, no header, the time on hover — when both are by the same author (or both the bot's) and less than five
minutes apart: decided by a pure `continues(prev, next)` for the page and by the same rule in `app.js` for a live
append. Initials and the colour are a pure `avatar(name, id)`, and `continues` beside it, in `src/chat/web/look.ts` with tests.

### D9. Enter by input device, not by user agent

`app.js` reads `matchMedia('(pointer: coarse)')` once: on a coarse pointer Enter is a new line and the send button
sends; otherwise Enter sends and Shift+Enter is a new line, as now. Rejected: user-agent sniffing.

### D10. Plain previews

`plainText` (`webformat.ts`) drops a table's pipes and separator rows (cells joined by spaces), code fences (the code
replaced by `[code]`, as today for a block) and emphasis marks. The feed's preview and the notification text use it.

### D11. What stays

Addresses, the Home page at `/` (now the first item of the navigation), the private conversation (one feed, no
threads), the Node page (in the frame, no composer), dialogs, the toast, the copy icon, dark mode, the CSP.

## Risks / Trade-offs

- [The phone's keyboard behaves differently per browser] → D2's two paths; checked in Chromium's device mode here
  and on a real phone on the operator's installation right after the merge, before the next stages.
- [Opening a thread reloads the page] → the feed's position is restored (D5); the reload is a server render of a
  page the stream would draw anyway.
- [A room with hundreds of threads renders them all] → as today; a "load earlier" is a later change if one is felt.
- [Every workspace's lists in the DOM] → a few dozen links on the largest node; the cost of one hidden `<ul>`.
- [Snapshot and page tests pin the old markup] → re-snapshotted on purpose in this change; the behaviour tests
  (stream, unread, buttons) keep their assertions.

## Migration Plan

None: no stored data changes. Shipped to the operator's own installation first, then the rest, as every change. The
way back is reverting the pull request.
