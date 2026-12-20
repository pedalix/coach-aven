# Tasks

## 1. Home

- [x] 1.1 `roomDigest` in `look.ts` with a test; `renderHomeView` with `list: false` — `npm test`
- [x] 1.2 `homeProjectsHtml` and `homeManual` in `pages.ts`; Home's rows in `server.ts` (`orgCtx`); app.js opens the
  cheat-sheet on the first visit; styles — server test *Home lists the organisation's projects*, `npm test`

## 2. A thread without a page load

- [x] 2.1 `app.js`: `readMain`/`bindMain` (feeds, panel, composers, times, stream re-bound), `swapTo`, `go`, the link
  interception, `popstate` — driven in headless Chromium: a thread opens, changes and closes with the page kept (a
  marker on `window` survives), a reply and the agent's answer arrive on the reopened stream, back returns

## 3. Documents and checks

- [x] 3.1 `docs/web.md` describes Home's list and the swap
- [x] 3.2 `npm run typecheck`, `npm test`, `openspec validate web-home-and-swap --strict`
