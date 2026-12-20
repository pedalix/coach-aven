# The web chat laid out as a team messenger, one organisation at a time

## Why

The web chat works but reads as a draft, worst on a phone: the navigation becomes a strip at the top of the page and
scrolls away with it, a thread opens at its first message instead of its newest, the composer jumps when the browser's
address bar or keyboard comes and goes, and every organisation's rooms are listed at once. People compare it with the
team messenger they use every day; its layout is the one they already know, so the web chat takes that layout, and
only the mechanics it needs now.

## What Changes

- **One organisation at a time.** A switcher lists the organisations the node holds and the node's own projects
  under the node's name, each with its unread count; the navigation shows the rooms and private conversations of the
  one chosen, which the browser remembers. The collapsible groups go. With one to show there is no switcher. This is
  the web's context switch that `organisation-doors` (pull request 299) leaves to a separate change.
- **A fixed frame.** The navigation, the conversation's header and the composer stay in place; only the messages
  scroll. A conversation opens at its newest message, stays at the bottom as messages arrive, and offers
  "New messages" when the viewer has scrolled up.
- **A room is a feed.** A room shows its threads' first messages, oldest at the top and newest above the composer,
  each with its number of replies, the time of the last and its unread count. The room's composer starts a thread, as
  now.
- **A thread beside its room.** On a wide screen a thread opens in a panel to the right of its room, with its own
  composer; a thread's address opens the room with the panel. On a narrow screen the thread takes the screen, with a
  way back to its room.
- **The phone.** The navigation is a screen of its own, reached from the header of every page. On a touch keyboard
  Enter makes a new line and the send button sends.
- **The organisation menu.** The organisation's name at the top of the navigation opens its menu: "Sign in", "Nodes", the
  page "Node", "Add organisation" (each to whom it is offered today), notifications and "Sign out". The separate top
  bar goes.
- **Messages.** Drawn without frames: an avatar with the author's initials, the name, the time; the bot's messages
  marked as the app's; a run of one author's messages within five minutes under one header. The thread's list
  preview shows plain text, never markdown syntax.

Not in scope: search, a quick switcher, reactions, editing or deleting a message, mentions, presence, a "Threads" or
"Activity" view, creating rooms, themes beyond the light and dark ones there are. Slack, Teams and WhatsApp: their
chats are not ours to draw.

This change belongs to none of the seven blocks: it is how the web surface draws what the blocks give (block 2's
organisations are what the switcher lists), and it adds no who, what, rule or ask.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `web-chat-driver`: the navigation shows one organisation at a time (replacing the collapsible groups), the
  operator and sign-in buttons move into the organisation menu, and new requirements for the fixed frame, the room feed,
  the thread panel, the narrow screen and the composer's keys; the unread scenario names the feed's replies line
  instead of the thread card.

## Impact

- **People of a running installation:** every page of the web chat looks different the day it ships, on a phone
  and on a desktop; addresses, history, commands, buttons and logins stay as they are. A bookmark of a thread opens
  the same thread, now beside its room. Nothing changes on Slack, Teams or WhatsApp.
- **docs/rollout.md:** no new access, no data deleted, and the way back is a revert of one pull request. No flag:
  the change is the look of a surface the operator ships to their own installation first, and a flag would keep two layouts alive.
- **Code:** `src/chat/web/pages.ts` (the layout, the room feed, the thread panel), `src/chat/web/static/app.css`
  and `app.js` (the frame, the scroll, the switcher, the narrow screen), `src/chat/web/server.ts` (the organisation of a
  page, the panel's stream), a pure module for the switcher and the avatar's initials with its tests;
  `docs/web.md` and its screenshots.
- **Dependencies:** none. No framework, no build step: the pages stay server-rendered, the script stays one file.
