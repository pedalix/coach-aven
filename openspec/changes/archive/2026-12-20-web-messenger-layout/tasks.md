# Tasks

## 1. Pure pieces

- [x] 1.1 `src/chat/web/switcher.ts`: the viewer's organisations from the projects, `OrgNav` and the far rooms (id,
  title, rooms, private conversations, far rooms, missing lines, menu buttons) and the page's choice (page's project
  → cookie → first); `switcher.test.ts` covers the spec's scenarios *Two organisations and a project of the node's
  own*, *A node that holds no organisation*, *An organisation with no project yet*, a cookie naming a organisation the
  viewer lacks, and the menu buttons per viewer (operator, signed in or not, rules off) — `npm test`
- [x] 1.2 `src/chat/web/look.ts`: `avatar(name, id)` (initials, a stable colour) and `continues(prev, next)` (same
  author or both the bot's, under five minutes); `look.test.ts` — `npm test`
- [x] 1.3 `plainText` drops table pipes and separator rows, fences and emphasis marks; cases in `webformat.test.ts`
  for *A thread's preview is plain text* — `npm test`

## 2. Pages

- [x] 2.1 `layout()` in `pages.ts`: the grid frame (rail when more than one organisation, navigation with the organisation
  menu as a `<details>`, every organisation's lists with the unchosen hidden, Home as the first item), no `header.top`;
  the viewport meta with `interactive-widget=resizes-content`; the conversation header with the menu button and, in a
  thread, the back arrow — server tests assert the switcher, the hidden lists and the menu per viewer (*The navigation
  offers joining…* scenarios) — `npm test`
- [x] 2.2 `messageHtml`: avatar, name, "App" tag, time, no frame; a continued message drawn without its header; the
  stream's `msg` carries the author and time the client needs to decide a continuation — `webviews.test.ts` and the
  page tests re-snapshotted on purpose (`UPDATE_SNAPSHOTS=1 npm test`, the diff read before commit), then `npm test`
- [x] 2.3 The room feed: roots oldest first, each with its replies line (count, last time, plain preview, unread
  badge with `data-news` / `data-seen-key`), the composer under the newest; `threadCardHtml` replaced by the feed
  item; the far room's cut keeps the newest roots — server tests for *Two threads* and *A reply in an older thread*
  — `npm test`
- [x] 2.4 The thread panel: `/r/<slug>/t/<id>` and the far room's thread render the feed with the panel
  (`has-panel`), its close link to the room; the stream takes `panel=<id>` and sends `thread` events for every root
  and `msg` events for the panel's thread — server tests for *A bookmark of a thread* and for the stream's two kinds of
  event on one page — `npm test`
- [x] 2.5 The server sets and reads `aven_org` (`/?org=<id>` switches; a room's page sets its organisation) — server tests
  for *The choice is kept* and *A link into another organisation* — `npm test`
- [x] 2.6 The private conversation and the Node page in the same frame (one feed; the Node page without a
  composer) — their existing server tests pass — `npm test`

## 3. Stylesheet and script

- [x] 3.1 `app.css`: the grid of `100dvh` / `--app-h`, the feed the only scroller, the composer with the safe-area
  padding, the rail, the organisation menu, messages without frames, the feed's replies line, the panel; under 760px the
  navigation layer (`nav-open`) and the panel full width; dark mode kept — checked in headless Chromium at 390×844 and
  1280×900 on the pages of 3.4
- [x] 3.2 `app.js`: `stuck` + `ResizeObserver` + "New messages"; `visualViewport` → `--app-h`; the feed's position
  kept in `sessionStorage` across opening a thread; the menu button and the back arrow; the switcher's last page per
  organisation in `localStorage`; the rail's unread sums; continuation of a live-appended message; Enter by
  `pointer: coarse`; the folded-groups key removed; the menu closed on an outside click — `node --check
  src/chat/web/static/app.js` and the Chromium pass of 3.4
- [x] 3.3 The live paths still work in the new frame: an answer lands in the panel and moves the feed's replies
  line, a status ticks, Cancel and the dialogs open, the sidebar and rail counts change — the existing stream and
  unread tests in `server.test.ts` and `unread.test.ts` pass — `npm test`
- [x] 3.4 Screenshots in headless Chromium (a phone 390×844 and a desktop 1280×900; Home, a room, a room with a
  thread panel, a private conversation, the navigation layer, light and dark) reviewed, and the live paths driven
  there (a reply sticks to the bottom, "New messages" while reading up); a phone's keyboard cannot be opened headless,
  so the `visualViewport` path is checked on a real phone (Workflow follow-up)

## 4. Documents and checks

- [x] 4.1 `docs/web.md`: *The model* describes organisations, the feed and the panel; the screenshots in `docs/img/`
  (`web-room-*`, `web-thread-*`) replaced by the new ones from 3.4
- [x] 4.2 The web chat's Home cheat-sheet (`webhome.ts`) says where the rooms, threads and the organisation menu are,
  if a bullet names the sidebar or the top bar; `webhome.test.ts` — `npm test`
- [x] 4.3 `npm run typecheck` and `npm test` pass; `openspec validate web-messenger-layout --strict` passes

## Workflow follow-up

- Archive the change into `openspec/specs/` in this pull request (`/openspec-archive-change`), then `openspec validate
  web-chat-driver --type spec --strict`.
- After the merge and the maintainer's go: ship the operator's installation first and check a real phone there before the
  next stages.
