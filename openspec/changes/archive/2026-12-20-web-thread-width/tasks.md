# Tasks

## 1. The panel's width

- [x] 1.1 The divider between room and thread in `roomPage`, ⤢ in the thread's header; `app.js` drag, keys, double-click
  reset, ⤢ and Escape; `static/head.js` before the first paint; the 1200px rule in `app.css` — driven in headless
  Chromium at 1440×900 and 1100×800 (share kept for the next thread, whole width on and off, ← under 1200px)

## 2. The review's fixes

- [x] 2.1 A thread's header: its first message and `#room · N replies` — `npm test` (server tests) and the screenshots
- [x] 2.2 `threadState` in `look.ts` with tests; the state pill in the feed item and the stream's event — `npm test`
- [x] 2.3 Local times and day lines in `app.js`; the feed's stick-to-end ignores its own scrolls — `node --check` and the
  Chromium pass (the panel opens at its end)
- [x] 2.4 The 72-character prose, the quiet Cancel and rating, View PR stand-out, the menu's rows, the line icons, no ☰
  in a thread, a tap on a thread's message on a touch screen — the Chromium pass at 390×844 and 1440×900, light and dark

## 3. Documents and checks

- [x] 3.1 `docs/web.md` describes the divider, the whole width, the thread's state and the local times
- [x] 3.2 `npm run typecheck`, `npm test`, `openspec validate web-thread-width --strict`

## Workflow follow-up

- Archived in this pull request; after the merge, the operator's installations first.
