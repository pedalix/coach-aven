# web-chat-driver Specification

## Purpose
Lets people reach a project's coding agent through a web chat that the installation serves itself, behind a login, with the Slack feature set and no third-party workspace or tenant in between.

## Requirements

### Requirement: Other nodes' projects in the navigation

Under each organisation the navigation SHALL list, after the node's own projects, those its other member nodes open
to this node, each with its node's name. A project with a conversation here SHALL stay listed when its node is
offline or no longer opens it, marked so. A page SHALL wait for other nodes at most two seconds.

#### Scenario: Two nodes of one organisation

- **WHEN** `laptop` and `server` are in Bluefin, `server` opens `shop` to Bluefin's nodes, and Owen opens
  `laptop`'s web chat
- **THEN** Bluefin lists `shop` with `server` beside it, and a click opens its room

#### Scenario: A rule written a moment ago

- **WHEN** Mira opens another project of `server`, and Owen loads a page of `laptop`'s web chat over a minute after
  its last one
- **THEN** the project is listed on that page

#### Scenario: `server` is offline

- **WHEN** `server` is offline and Owen has a conversation in `shop`
- **THEN** `shop` is listed as offline and its threads can be read

### Requirement: An organisation with nothing to show says what is missing

An organisation with no project to list SHALL show one line per reason: no other node yet, a node that is offline,
or a node that opens nothing, with the rule to write there.

#### Scenario: Nothing is opened yet

- **WHEN** `server` is online in Bluefin and opens nothing to `laptop`
- **THEN** Bluefin shows that `server` opens no project, and the line `aven allow nodes:bluefin open
  context:bluefin` to run on `server`

#### Scenario: A node alone

- **WHEN** `laptop` created Harbor and admitted nobody
- **THEN** Harbor shows that it has no other node, and where one is admitted

### Requirement: A room of another node's project

The room SHALL have threads, live updates, history and unread counts as any room. It SHALL offer no file button.
A message starting with `/` SHALL be answered, to its author alone, with the node where commands are typed. A
message that was not taken SHALL stay in the composer, with the reason.

#### Scenario: A thread

- **WHEN** Owen writes in `shop`'s room on `laptop`
- **THEN** a thread opens, its status changes as the agent works, and the answer lands in it

#### Scenario: The node is offline

- **WHEN** Owen writes while `server` is offline
- **THEN** he reads that `server` is offline and nothing was sent, and his text is still in the composer

#### Scenario: A command

- **WHEN** Owen types `/status` there
- **THEN** he reads that commands for `shop` are typed on `server`, and nothing is sent

#### Scenario: A message kind this release does not know

- **WHEN** `server` runs a newer release and the conversation holds a kind of message `laptop` cannot draw
- **THEN** its place shows its text, or a line saying that `server` runs another release, and the rest of the thread
  is drawn

### Requirement: Web surface
An installation SHALL serve its projects through the web chat as its default surface (web mode) or as an additional surface beside Slack or Teams, and SHALL refuse to start the web surface without its login settings.

#### Scenario: Web mode
- **WHEN** an installation starts in web mode and names no other surface
- **THEN** it serves the web chat and opens no Slack or Teams connection

#### Scenario: Web beside Teams
- **WHEN** a Teams installation names the web as an additional surface
- **THEN** its projects with a room are reachable on the web, and a conversation started on the web stays on the web

#### Scenario: Missing login settings
- **WHEN** web mode starts without its identity provider settings and is not bound to localhost with login explicitly disabled
- **THEN** it refuses to start with an error naming the missing setting

### Requirement: Login and access
Every page, stream and action SHALL require a logged-in user from the configured identity provider. Who may use the chat SHALL be an allow-list of e-mail addresses or identity provider groups; operators listed in the config are admins.

#### Scenario: Not logged in
- **WHEN** a request without a valid session reaches any page or endpoint
- **THEN** pages redirect to login and endpoints answer 401

#### Scenario: Not allowed
- **WHEN** a user logs in successfully but is not on the allow-list
- **THEN** they see an access-denied page and no room

#### Scenario: Forged action
- **WHEN** a state-changing request arrives without the session's CSRF token
- **THEN** it is rejected and nothing changes

### Requirement: Rooms, threads and private conversations
Each project SHALL appear as a room to every allowed user. A top-level post in a room SHALL start a thread and a turn, unless it starts with `!`. Replies in a thread SHALL continue that thread's session. Each user SHALL have one private conversation per project, invisible to others.

#### Scenario: New thread
- **WHEN** a user posts a top-level message in a room
- **THEN** a thread opens with the message, a status entry appears, and the answer arrives in that thread

#### Scenario: Shared view
- **WHEN** two users have the same room open
- **THEN** both see new threads, status updates and answers live

#### Scenario: Private conversation
- **WHEN** a user writes in their private conversation of a project
- **THEN** only that user sees the messages and the answers

#### Scenario: Note
- **WHEN** a post starts with `!`
- **THEN** it is stored and shown, and no turn starts

### Requirement: The navigation offers joining to operators and signing in to the viewer
The organisation menu SHALL offer "Add organisation" and the link "Node" to the node's named operators on a node whose rules are on, and to nobody else. In the menu of an organisation whose entry names an identity provider and in which the viewer holds no sign-in in force, it SHALL offer that viewer "Sign in".

#### Scenario: An operator
- **WHEN** Owen, an operator of `server`, opens its web chat
- **THEN** the organisation menu ends with the link "Node" and then "Add organisation"

#### Scenario: Somebody else
- **WHEN** Sam, who is not an operator of `server`, opens its web chat
- **THEN** he sees the organisations and their rooms, and neither "Node" nor "Add organisation"

#### Scenario: Not signed in there
- **WHEN** Sam holds no sign-in in `bluefin`, or his ended, and Owen is signed in there
- **THEN** `bluefin`'s menu offers Sam "Sign in", and offers Owen nothing, and `bluefin` in the switcher is marked for Sam

#### Scenario: An organisation without a provider
- **WHEN** `server` holds `harbor`, whose entry names no identity provider
- **THEN** `harbor`'s menu offers nobody "Sign in"

#### Scenario: Rules are off
- **WHEN** `RULES` is unset on `laptop`
- **THEN** its organisation menu shows neither "Add organisation" nor the link "Node", and no "Sign in"

### Requirement: History
Rooms, threads, private conversations and every bot message, including its final edited state, SHALL be stored by the installation and survive restarts. Opening a room SHALL show its threads by their first message, the newest last; opening a thread SHALL show its full history.

#### Scenario: Reload after restart
- **WHEN** the installation restarts and a user reopens a thread
- **THEN** the thread shows every message and the final state of every status entry

### Requirement: Live status and controls
While a turn is queued or running, its status entry SHALL update live for everyone viewing the thread, with Cancel, Show steps and Restart session. Long and background turns SHALL behave as on Slack.

#### Scenario: Cancel
- **WHEN** a user presses Cancel
- **THEN** the turn is aborted and the status entry says it was canceled for every viewer

#### Scenario: Show steps
- **WHEN** a user presses Show steps
- **THEN** a dialog shows the step trail, live while the turn runs

#### Scenario: Reconnect
- **WHEN** a viewer's connection drops and comes back
- **THEN** the thread catches up to the current state without a page reload

### Requirement: Answers and feedback
Answers SHALL render as sanitized markdown (no raw HTML, only http, https and mailto links), with PR links, Helped / Missed showing a live count, a reason dialog on Missed, and a Session panel.

#### Scenario: Hostile markdown
- **WHEN** an answer contains a `<script>` tag, an `onerror` attribute or a `javascript:` link
- **THEN** it is shown as text or dropped, and no script runs

#### Scenario: Rating
- **WHEN** a user presses Missed
- **THEN** the count updates for every viewer, a dialog asks what went wrong, and one feedback record is written

### Requirement: Agent questions
Agent questions SHALL render with their options, accept single- and multi-select answers and resume the turn. An already answered question SHALL show the answer and accept no second one.

#### Scenario: Answered twice
- **WHEN** a second user submits an already answered question
- **THEN** they are told it was answered and the turn is not affected

### Requirement: Commands
Every `/aven` verb except `autofix` SHALL be available by typing `/<verb> …` in a room or private conversation, with the same arguments, permissions and effects; the Home SHALL name `autofix` as missing. Replies that are ephemeral on Slack SHALL be visible only to the caller. `/` followed by text that is not a verb SHALL be a private question answered where it was asked, visible only to the caller.

#### Scenario: Status privately
- **WHEN** a user types `/status` in a room
- **THEN** only that user sees the report

#### Scenario: Command list
- **WHEN** a user types `/`
- **THEN** the composer suggests the available verbs

### Requirement: Background deliveries
Routines, auto-reviews, the held-message card of agent messaging, and ops alerts SHALL be delivered into the project's room with the same content and actions as on Slack. Mentioned users SHALL see the thread highlighted. The autofix notice with its Fix button and YouTrack investigations SHALL NOT be delivered on the web.

#### Scenario: Routine fires
- **WHEN** a routine fires
- **THEN** a new thread with its answer appears in the project's room and replies there continue its session

### Requirement: Files
Users SHALL be able to attach files to a post. Attached files SHALL be passed to the turn as on Slack, within a configured size limit, and a rejected file SHALL be named with the reason.

#### Scenario: Too large
- **WHEN** a user attaches a file above the limit
- **THEN** the post is not sent and the user sees which file is too large

### Requirement: Home page
The web chat SHALL have a Home page listing the chosen organisation's projects, each with its room, its private conversation, how many of its threads are at work or wait for a person, and its most recently active thread, then the cheat-sheet built from the same source as the Slack App Home tab, folded after a browser's first visit.

#### Scenario: Landing
- **WHEN** an allowed user opens the root URL
- **THEN** the Home page shows their rooms and the cheat-sheet

#### Scenario: A project at work
- **WHEN** the agent works on Bob's question in `shop` and Sam opens Home
- **THEN** `shop`'s row says one thread is working and shows Bob's question as its latest thread, a click from it

#### Scenario: The second visit
- **WHEN** Sam opens Home again in the same browser
- **THEN** the cheat-sheet is folded under the projects

### Requirement: Restart recovery
Turns running or queued when the installation stops SHALL resume after restart and deliver into the original thread.

#### Scenario: Restart mid-turn
- **WHEN** the installation restarts while a turn runs
- **THEN** after boot the turn is reattached or finalized and its answer or error appears in the original thread

### Requirement: Actions and dialogs act only on what was shown
A click SHALL be taken only for an action and value the server rendered for a page the person could open, and a dialog submission only for a dialog the server opened for that person, once, with the handler and metadata the server kept. Neither SHALL be taken from what the browser sends.

#### Scenario: A forged button value
- **WHEN** a signed-in person posts a cancel, restart, answer or steps action with another person's turn, question or conversation as its value
- **THEN** it is rejected and nothing runs

#### Scenario: Someone else's dialog
- **WHEN** a person submits a dialog opened for another person, a dialog already submitted, or a form with metadata of their own
- **THEN** it is rejected, or runs with the server's metadata only

### Requirement: Sessions end when they should
A sign-out SHALL end every session of that person issued before it, in every browser, and the allow-list SHALL be checked on every request, so taking someone off it takes effect without waiting for their cookie to expire.

#### Scenario: A copied cookie after sign-out
- **WHEN** a person signs out and a copy of an earlier session cookie is used afterwards
- **THEN** pages redirect to login and endpoints answer 401

#### Scenario: Taken off the allow-list
- **WHEN** a signed-in person's e-mail and groups are no longer on the allow-list
- **THEN** every page and endpoint answers 403

### Requirement: Untrusted names stay names
Conversation ids SHALL consist of plain names (no path, no `..`), and history files SHALL stay under the data directory. The post-login redirect SHALL stay on the site. An e-mail the identity provider marks unverified SHALL NOT count for the allow-list or the operators.

#### Scenario: A path in a conversation id
- **WHEN** a request or a metadata field names a conversation `room:../../outside`
- **THEN** it is not a web conversation and nothing is written

#### Scenario: A redirect off the site
- **WHEN** the login is started with `next=/\evil.example` or `next=//evil.example`
- **THEN** the person lands on the Home page after signing in

### Requirement: The local modes and the stream are bounded
Under `WEB_AUTH=none` and `link` the server SHALL answer only to a loopback host name or the base URL's host. A person SHALL hold at most ten live streams at once. An upload's body SHALL be read only after the session and CSRF checks.

#### Scenario: DNS rebinding
- **WHEN** a request reaches the local listener with `Host: rebind.evil.example`
- **THEN** it is refused

#### Scenario: Too many pages
- **WHEN** a person opens an eleventh live stream
- **THEN** it is refused until one of the open ones closes

### Requirement: Unread counts
The web chat SHALL show, per browser, how many threads of each room and how many messages of each thread are new since the viewer last opened that thread. News SHALL be another person's post or a bot message holding something to read, never a running status. Opening a thread SHALL mark it seen; opening the room SHALL NOT.

#### Scenario: An answer lands while the viewer is elsewhere
- **WHEN** the bot answers in a thread the viewer opened earlier, and the viewer is on another page
- **THEN** the room's sidebar link counts that thread at once, on whatever page the viewer has open, without a reload, and the thread's replies line in the room shows "1 new"

#### Scenario: Status ticks are quiet
- **WHEN** a turn's status line keeps updating and no answer has landed yet
- **THEN** no count changes, and the answer that replaces the status counts once when it lands

#### Scenario: Own posts and private replies
- **WHEN** the viewer posts in a thread, types a command, or gets a reply only they can see
- **THEN** none of these count as new for them

#### Scenario: Entering the room is not reading
- **WHEN** the viewer opens the room and leaves without opening the thread with news
- **THEN** the thread still shows its count, and the sidebar still counts it

#### Scenario: A new browser starts clean
- **WHEN** a browser loads the web chat for the first time
- **THEN** news older than that load is not counted

### Requirement: The page Node draws the node's picture

On a node whose rules are on, the web chat SHALL serve the page `/node`: the node's picture for the signed-in
viewer, drawn as its organisations, its projects with what each agent reaches and who reaches the project, the
node's tools and the rules in force. The page SHALL change nothing but a proposal its viewer decides there. For a
viewer the node's check refuses it SHALL answer 403 with the check's sentence and nothing of the picture.

#### Scenario: An operator opens the page

- **WHEN** Owen, an operator of `server`, opens `/node`
- **THEN** the page lists `bluefin` with its nodes, the project `shop` with its MCP entries and plugged tools, and
  under `shop` the rules that are on `shop` or on the node

#### Scenario: A removed node and an unset reference

- **WHEN** `bluefin` removed `oldbox`, and `shop`'s entry `tracker` names `${TRACKER_TOKEN}`, which is not set
- **THEN** the page shows `oldbox` struck through, and `tracker` with "not set: TRACKER_TOKEN"

#### Scenario: Somebody the check refuses

- **WHEN** Sam, whom no rule lets see the node, opens `/node`
- **THEN** the answer is 403, says he may not see the node and names `allow <who> see node`, and shows nothing
  of the picture: only the navigation every page of his has

#### Scenario: Rules are off

- **WHEN** `RULES` is unset on `laptop`
- **THEN** `/node` is answered as any page that does not exist

### Requirement: The node's picture is served as JSON

On a node whose rules are on, the web chat SHALL serve `/api/node` behind its own sign-in: the document the page
draws, as JSON, decided by the same check at each request; where the node writes its configuration, with what
waits for the viewer's decision as `waiting`. It SHALL answer 403 with the reason as `error` for a
viewer the check refuses, and 401 without a redirect for a request that carries no session.

#### Scenario: The page and the JSON are one picture

- **WHEN** Owen requests `/api/node`
- **THEN** the answer is the picture's document, with the schema number, the organisations, the inventory and the rules

#### Scenario: What waits, as data

- **WHEN** `server` writes its configuration, a proposal Owen could decide waits, and Owen requests `/api/node`
- **THEN** the document's `waiting` holds that proposal as its card shows it, and for Sam, who could not, it is empty

#### Scenario: Not signed in

- **WHEN** a request for `/api/node` carries no session
- **THEN** the answer is 401 as JSON, and no redirect to the login

### Requirement: The page Node lists what waits for its viewer

Where the node writes its configuration, the page `/node` SHALL show, above the picture, each proposal its viewer
could decide, as its card with Apply and Dismiss, whatever surface the proposal was made on. A press SHALL decide
it as a card's press does, mark the proposal's cards where they were posted, and show the page again. A viewer with
nothing to decide SHALL see no such section.

#### Scenario: A proposal made in Slack, decided on the page

- **WHEN** the agent of `shop` proposed `tracker` in a Slack thread on `server`, and Owen, an operator in its web
  chat, opens `/node` and presses Apply
- **THEN** `tracker` is plugged into `shop`, the card in the Slack thread says Owen applied it, and the page no
  longer lists the proposal

#### Scenario: Nothing to decide

- **WHEN** a viewer whom a rule lets see the node, and nothing more, opens `/node` while a proposal waits
- **THEN** the page shows the picture and no proposal

### Requirement: Blocks copy whole

The web chat SHALL draw a copy icon on every code block and quote it renders from markdown and on every card with
content. A click on it SHALL put the block's text as shown, without the icon, on the clipboard and say so.

#### Scenario: A code block in an answer

- **WHEN** Mira opens an answer with a fenced `ts` block and presses its copy icon
- **THEN** the clipboard holds the block's code and nothing else, and the page says "Copied"

#### Scenario: A ticket's card

- **WHEN** Mira presses the copy icon of a ticket's card
- **THEN** the clipboard holds the card's text as shown — the ticket, its summary and description — and not the
  buttons below the card

#### Scenario: Inline code and the background notice

- **WHEN** an answer holds `inline` code, and a turn shows the background notice
- **THEN** neither carries a copy icon

### Requirement: One organisation at a time
The navigation SHALL show the rooms and private conversations of one organisation at a time: an organisation the node holds, or the node's other projects under the node's name. A switcher SHALL list each of them with the count of its unread. A room's page SHALL show the room's organisation; another page the browser's last choice. With one to show, there SHALL be no switcher.

#### Scenario: Two organisations and a project of the node's own
- **WHEN** `server` holds `bluefin` and `harbor`, its project `shop` is of `bluefin`, `clientsite` is of `harbor`, and `ops` names no organisation
- **THEN** the switcher lists `bluefin`, `harbor` and `server`, and with `bluefin` chosen the navigation shows `shop`'s room and private conversation and neither `clientsite` nor `ops`

#### Scenario: Unread in another organisation
- **WHEN** Sam is in `bluefin` and an answer arrives in `clientsite`
- **THEN** `harbor` in the switcher shows one unread at once, without a reload, and `bluefin`'s navigation is unchanged

#### Scenario: The choice is kept
- **WHEN** Sam switches to `harbor` and later opens the root page in the same browser
- **THEN** the navigation shows `harbor`

#### Scenario: A link into another organisation
- **WHEN** Sam is in `harbor` and opens a link to a thread of `shop`
- **THEN** the thread opens with `bluefin` chosen

#### Scenario: An organisation with no project yet
- **WHEN** `server` has just joined `bluefin` and none of its projects names it
- **THEN** `bluefin` is in the switcher, and when chosen says what is missing (`node-chat`, *An organisation with nothing to show says what is missing*)

#### Scenario: A node that holds no organisation
- **WHEN** `laptop` holds no organisation
- **THEN** its navigation lists all its rooms and private conversations and shows no switcher

### Requirement: Only the messages scroll
On every page of a conversation the navigation, the conversation's header and the composer SHALL stay in place while its messages scroll. The page SHALL open at the newest message.

#### Scenario: A long thread on a phone
- **WHEN** Mira opens a thread of forty messages on her phone
- **THEN** she sees its newest message and the composer under it, and the header with the way to the navigation above

#### Scenario: The keyboard opens
- **WHEN** Mira taps the composer and the phone's keyboard opens
- **THEN** the composer sits above the keyboard and the newest message above the composer

### Requirement: New messages keep the view at the bottom
A message arriving while the viewer is at the bottom SHALL keep the newest one in view, also when it grows (an image, a code block). While the viewer has scrolled up, an arriving message SHALL leave the view where it is and offer "New messages", which scrolls to the newest.

#### Scenario: At the bottom
- **WHEN** Owen reads the newest message of a thread and the agent's answer lands
- **THEN** the answer is in view without his scrolling

#### Scenario: Reading further up
- **WHEN** Owen has scrolled up to an earlier answer and a new one lands
- **THEN** his view does not move, "New messages" shows, and pressing it brings the new answer into view

### Requirement: A room shows its threads as a feed
A room SHALL show each thread by its first message, with its number of replies, the time of its last reply and its unread count, and SHALL put the composer under the newest. A post there SHALL start a thread at the bottom. A thread's replies and status SHALL change its line, not its place.

#### Scenario: Two threads
- **WHEN** `shop`'s room holds a thread Owen started yesterday with three replies and one Sam started today
- **THEN** Owen's is above Sam's, its line says "3 replies" and the time of the last, and the composer is under Sam's

#### Scenario: A reply in an older thread
- **WHEN** the agent answers in Owen's thread from yesterday
- **THEN** its line says "4 replies" and counts one new, and the thread stays where it was

### Requirement: A thread opens beside its room on a wide screen
On a wide screen a thread SHALL open in a panel to the right of its room, with its own composer and a way to close it. The panel and the room SHALL both stay live. The thread's address SHALL open the room with the panel open.

#### Scenario: Opening a thread
- **WHEN** Owen, on a laptop, opens the replies of a thread in `shop`'s room
- **THEN** the thread opens beside the room, and the room stays in view

#### Scenario: A bookmark of a thread
- **WHEN** Owen opens a link to a thread of `shop`
- **THEN** `shop`'s room opens with that thread in the panel

#### Scenario: Closing the panel
- **WHEN** Owen closes the panel
- **THEN** the room takes the width, and the address is the room's

### Requirement: On a narrow screen one part at a time
On a narrow screen the navigation, a room and a thread SHALL each take the whole screen, and where a room and its thread would not both fit, the thread SHALL take the width. A room's header SHALL have a way to the navigation, a thread's a way back to its room.

#### Scenario: From a thread to another room
- **WHEN** Mira, on her phone, is in a thread of `shop` and wants `clientsite`
- **THEN** the header's back arrow opens `shop`'s room, one tap in its header shows the navigation, and a tap on `clientsite` opens its room

#### Scenario: Back to the room
- **WHEN** Mira is in a thread of `shop` on her phone
- **THEN** the header's back arrow opens `shop`'s room

#### Scenario: A small laptop
- **WHEN** Owen opens a thread in a window 1100px wide
- **THEN** the thread takes the width beside the navigation, with the back arrow to its room

### Requirement: The organisation menu holds the person's controls
The organisation's name at the top of the navigation SHALL open a menu with the viewer's name, the browser notifications and "Sign out", and the buttons the navigation offers that viewer in that organisation. No other bar SHALL hold them.

#### Scenario: Signing out
- **WHEN** Sam opens the organisation menu
- **THEN** it shows his name, the notifications button and "Sign out"

### Requirement: Enter sends where there is a keyboard
In the composer Enter SHALL send and Shift+Enter make a new line on a device with a physical keyboard. On a touch keyboard Enter SHALL make a new line and the send button send.

#### Scenario: A laptop
- **WHEN** Owen types a line and presses Enter
- **THEN** the message is sent

#### Scenario: A phone
- **WHEN** Mira types a line on her phone and presses Enter
- **THEN** a new line starts, and the message is sent when she taps the send button

### Requirement: A thread's preview is plain text
Wherever the web chat shows a message shortened (a room's thread line, a notification), it SHALL show its text without markdown syntax: no table pipes, no code fences, no emphasis marks.

#### Scenario: An answer with a table
- **WHEN** the last reply in a thread is an answer holding a table and a code block
- **THEN** the thread's preview reads as words, without `|`, `---` or backticks

### Requirement: The thread panel's width is the viewer's
The border between a room and its thread SHALL be dragged, or moved with the keyboard, to share the width within limits that leave both readable, and double-clicked back to the default. A button in the thread's header SHALL give the thread the whole width and give it back. The browser SHALL keep both for the next thread, drawn from the first paint.

#### Scenario: Wider
- **WHEN** Owen drags the border to the left and opens another thread
- **THEN** that thread opens at the width he left, without first drawing at another

#### Scenario: The whole width
- **WHEN** Owen presses the whole-width button
- **THEN** the room is hidden and the thread takes the width, its prose still at a readable length; pressing it again, or Escape, brings the room back

#### Scenario: Back to the default
- **WHEN** Owen double-clicks the border
- **THEN** the thread takes its default share again

### Requirement: A thread's header names it
A thread's header SHALL show its first message's text on one line and, under it, its room as a link and its number of replies.

#### Scenario: Two threads in two tabs
- **WHEN** Owen has two threads of `shop` open in two tabs
- **THEN** each header shows the task its thread was started with

### Requirement: A thread's line says where it stands
A thread's line in its room SHALL say when the agent is at work in it, when an agent question there waits for a person, and when its turn failed; once answered it SHALL say none of these.

#### Scenario: At work, then answered
- **WHEN** Sam posts a task in `shop` and the agent starts on it
- **THEN** the thread's line says it is working, and once the answer lands it says the replies and the answer's first words instead

#### Scenario: A question waits
- **WHEN** the agent asks Sam a question in the thread
- **THEN** the thread's line says it needs him until he answers

### Requirement: Times are the viewer's
Times SHALL be shown in the viewer's own clock, with the whole date on pointing, and a feed SHALL mark the first message of each day.

#### Scenario: Yesterday and today
- **WHEN** a room holds a thread from yesterday and one from today
- **THEN** a line reading "Yesterday" stands before the first and "Today" before the second, and each time is the viewer's local time

### Requirement: A tap on a thread opens it on a touch screen
On a touch screen a tap on a thread's message in its room, away from its links and buttons, SHALL open the thread.

#### Scenario: A task with no reply yet
- **WHEN** Mira taps a task in `shop`'s room on her phone that has no reply yet
- **THEN** its thread opens, with the composer to reply

### Requirement: A thread opens without a page load
Opening, changing or closing a thread of the room on screen SHALL replace the page's content and its address without loading the page again, keeping the navigation, the room's scroll and the browser's back and forward; the page SHALL stay live for the new thread. A swap that fails SHALL load the page.

#### Scenario: From one thread to another
- **WHEN** Owen has a thread of `shop` open beside the room and opens another thread of it
- **THEN** the second thread takes the panel at once, the room keeps its scroll, the address is the second thread's, and an answer landing there shows live

#### Scenario: Back
- **WHEN** Owen presses the browser's back button after that
- **THEN** the first thread is back in the panel, without a page load

#### Scenario: Signed out meanwhile
- **WHEN** Owen's session ended and he opens another thread
- **THEN** the page loads, and the sign-in follows as for any page
