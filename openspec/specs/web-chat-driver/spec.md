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

### Requirement: Organisations in the navigation
On a node that holds an organisation, the navigation SHALL list each organisation with the rooms and private conversations of its projects under it, then the node's other projects under the node's name. A group SHALL collapse and stay collapsed in that browser, showing the count of its unread on its heading. On a node that holds none, the navigation SHALL list the rooms as before.

#### Scenario: Two organisations and a project of the node's own
- **WHEN** `server` holds `bluefin` and `harbor`, its project `shop` is of `bluefin`, `clientsite` is of `harbor`, and `ops` names no organisation
- **THEN** the navigation shows `bluefin` with `shop`'s room and private conversation, `harbor` with `clientsite`'s, and `ops` under `server`

#### Scenario: A collapsed group
- **WHEN** Sam collapses `harbor`, an answer arrives in `clientsite`, and he reloads the page
- **THEN** `harbor` is still collapsed, and its heading shows one unread

#### Scenario: An organisation with no project yet
- **WHEN** `server` has just joined `bluefin` and none of its projects names it
- **THEN** `bluefin` is listed, and says what is missing (`node-chat`, *An organisation with nothing to show says what is missing*)

#### Scenario: A node that holds no organisation
- **WHEN** `laptop` holds no organisation
- **THEN** its navigation lists rooms and private conversations exactly as before

### Requirement: The navigation offers joining to operators and signing in to the viewer
The navigation SHALL offer "Add organisation" and the link "Node" to the node's named operators on a node whose rules are on, and to nobody else. Beside an organisation whose entry names an identity provider and in which the viewer holds no sign-in in force, it SHALL offer that viewer "Sign in".

#### Scenario: An operator
- **WHEN** Owen, an operator of `server`, opens its web chat
- **THEN** the navigation ends with the link "Node" and then "Add organisation"

#### Scenario: Somebody else
- **WHEN** Sam, who is not an operator of `server`, opens its web chat
- **THEN** he sees the organisations and their rooms, and neither "Node" nor "Add organisation"

#### Scenario: Not signed in there
- **WHEN** Sam holds no sign-in in `bluefin`, or his ended, and Owen is signed in there
- **THEN** `bluefin`'s heading offers Sam "Sign in", and offers Owen nothing

#### Scenario: An organisation without a provider
- **WHEN** `server` holds `harbor`, whose entry names no identity provider
- **THEN** `harbor`'s heading offers nobody "Sign in"

#### Scenario: Rules are off
- **WHEN** `RULES` is unset on `laptop`
- **THEN** its navigation shows neither button and no link "Node", and its pages are byte for byte what they were

### Requirement: History
Rooms, threads, private conversations and every bot message, including its final edited state, SHALL be stored by the installation and survive restarts. Opening a room SHALL show its threads newest first; opening a thread SHALL show its full history.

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
The web chat SHALL have a Home page listing the user's rooms and the cheat-sheet, built from the same source as the Slack App Home tab.

#### Scenario: Landing
- **WHEN** an allowed user opens the root URL
- **THEN** the Home page shows their rooms and the cheat-sheet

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
- **THEN** the room's sidebar link counts that thread at once, on whatever page the viewer has open, without a reload, and the thread's card in the room shows "1 new"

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
