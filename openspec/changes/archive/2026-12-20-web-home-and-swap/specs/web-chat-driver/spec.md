## MODIFIED Requirements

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

## ADDED Requirements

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
