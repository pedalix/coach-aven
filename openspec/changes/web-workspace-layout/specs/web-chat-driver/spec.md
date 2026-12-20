## MODIFIED Requirements

### Requirement: The navigation offers joining to operators and signing in to the viewer
The workspace menu SHALL offer "Add organisation" and the link "Node" to the node's named operators on a node whose rules are on, and to nobody else. In the menu of an organisation whose entry names an identity provider and in which the viewer holds no sign-in in force, it SHALL offer that viewer "Sign in".

#### Scenario: An operator
- **WHEN** Owen, an operator of `server`, opens its web chat
- **THEN** the workspace menu ends with the link "Node" and then "Add organisation"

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
- **THEN** its workspace menu shows neither "Add organisation" nor the link "Node", and no "Sign in"

### Requirement: History
Rooms, threads, private conversations and every bot message, including its final edited state, SHALL be stored by the installation and survive restarts. Opening a room SHALL show its threads by their first message, the newest last; opening a thread SHALL show its full history.

#### Scenario: Reload after restart
- **WHEN** the installation restarts and a user reopens a thread
- **THEN** the thread shows every message and the final state of every status entry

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

## ADDED Requirements

### Requirement: Organisations are workspaces
On a node that holds an organisation, each organisation SHALL be a workspace, and the node's other projects one more under the node's name. The navigation SHALL show the rooms and private conversations of one workspace; a switcher SHALL list every workspace with the count of its unread. A page of a room SHALL show that room's workspace; elsewhere the browser's last choice. On a node that holds none, there SHALL be one workspace and no switcher.

#### Scenario: Two organisations and a project of the node's own
- **WHEN** `server` holds `bluefin` and `harbor`, its project `shop` is of `bluefin`, `clientsite` is of `harbor`, and `ops` names no organisation
- **THEN** the switcher lists `bluefin`, `harbor` and `server`, and with `bluefin` chosen the navigation shows `shop`'s room and private conversation and neither `clientsite` nor `ops`

#### Scenario: Unread in another workspace
- **WHEN** Sam is in `bluefin` and an answer arrives in `clientsite`
- **THEN** `harbor` in the switcher shows one unread at once, without a reload, and `bluefin`'s navigation is unchanged

#### Scenario: The choice is kept
- **WHEN** Sam switches to `harbor` and later opens the root page in the same browser
- **THEN** the navigation shows `harbor`

#### Scenario: A link into another workspace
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
On a narrow screen the navigation, a room and a thread SHALL each take the whole screen. Every page SHALL have a way to the navigation in its header, and a thread a way back to its room.

#### Scenario: From a thread to another room
- **WHEN** Mira, on her phone, is in a thread of `shop` and wants `clientsite`
- **THEN** one tap in the header shows the navigation, and a tap on `clientsite` opens its room

#### Scenario: Back to the room
- **WHEN** Mira is in a thread of `shop` on her phone
- **THEN** the header's back arrow opens `shop`'s room

### Requirement: The workspace menu holds the person's controls
The workspace's name at the top of the navigation SHALL open a menu with the viewer's name, the browser notifications and "Sign out", and the buttons the navigation offers that viewer in that workspace. No other bar SHALL hold them.

#### Scenario: Signing out
- **WHEN** Sam opens the workspace menu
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

## REMOVED Requirements

### Requirement: Organisations in the navigation
**Reason**: The navigation no longer lists every organisation as a collapsible group; each organisation is a workspace, shown one at a time.
**Migration**: *Organisations are workspaces* replaces it. A group a browser had collapsed has nothing to restore: the switcher shows each workspace's unread instead.
