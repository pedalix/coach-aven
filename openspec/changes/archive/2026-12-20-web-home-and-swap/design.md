# Design

## D1. Home's rows come from the room pages' own data

A row is what the room's page would show this viewer, summed: `threadsOf` (visibility, state per thread) through
`look.ts` `roomDigest` (the most recently active thread, the counts at work and waiting). Another node's project reads
its copy kept here, as its room does. Nothing new is stored or asked. The cheat-sheet is `renderHomeView` with
`list: false` (Slack's and Teams' Homes keep their own list), in a `<details>` app.js opens once per browser.

## D2. A swap is the page, fetched

`swapTo(path)` fetches the address as a page load would, takes its `<main>`, its `stream` and `now` metas, its title
and its `has-panel` class, and runs `bindMain` again: what the page shows is read afresh (sections, the thread, the
key of what is seen), the feeds, the panel's divider, the composers and the times are bound to the new elements, the
old stream is closed and the new page's opened. Only an address of the room on screen is swapped (a thread of it, or
the room itself); a failure, a redirect (signed out) or a page without the room falls back to a page load.
`history.pushState` records it; `popstate` swaps back within the room and reloads otherwise; a hash jump (the thread's
title) changes nothing. Rejected: a client renderer of the thread — the server already renders it, and the stream's
fragments are the same markup.

## D3. The room's place survives a swap without storage

The room's scroll and "at the end" are taken before the swap and handed to `bindFeeds`, as the page load does from
`sessionStorage`.
