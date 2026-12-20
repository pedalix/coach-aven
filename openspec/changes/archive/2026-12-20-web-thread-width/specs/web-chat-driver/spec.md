## MODIFIED Requirements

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

## ADDED Requirements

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
