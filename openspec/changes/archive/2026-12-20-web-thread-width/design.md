# Design

## Context

The frame of `web-messenger-layout`: a room and its thread on one page (`.split`), every thread open a page load,
`app.js` deferred, the CSP refusing inline script and style.

## Decisions

### D1. The share is a fraction in localStorage, applied by a tiny head script

The divider writes the thread's share of the split (0.25–0.8) to `aven.panel.w`; the grid track is
`clamp(340px, var(--panel-w, 55%), calc(100% - 300px))`, so the room keeps 300px and the thread 340px whatever the
window. Because a thread open is a page load and `app.js` runs after the first paint, `static/head.js` (an asset of its
own, loaded without `defer`, allowed by `script-src 'self'`) sets `--panel-w` and the `panel-full` class on `<html>`
first: no jump. Double-click resets to the default, as editors do; full width is ⤢ (and Escape leaves it).
Rejected: a server-side preference (a cookie): a per-browser layout is the browser's.

### D2. Under 1200px the thread takes the width

1200px is where the content beside a 316px rail and navigation drops under ~900px, so two panes would each be ~400px.
The same rule as the phone applies there: the room hidden, ← in the thread's header.

### D3. A thread's state is read from what is stored

`look.ts` `threadState`: a `status` or `background` view still in the thread is a turn at work (an answer replaces the
status in place), a `question` view not `done` asks a person, the root's `failed` mark is a failure. The feed item and
the stream's `thread` event carry it; nothing new is stored.

### D4. Times and days in the client

The server keeps writing `<time datetime>` (UTC); `app.js` rewrites each to the viewer's locale and inserts a day line
before a day's first message in a feed, on load and for each message the stream adds. A day line breaks a run, so a
day's first message keeps its header.

### D5. What the review proposed and this change leaves

The working message's own text and icons come from the core and are shared with Slack and Teams; Home's content is
the core's home view; swapping a thread in place needs a client router. Each is a change of its own.
