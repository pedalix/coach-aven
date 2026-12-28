## MODIFIED Requirements

### Requirement: Other nodes' projects in the navigation

Each organisation SHALL list opened remote projects after local ones with the holder name. Ordinary node conversations stay listed with offline or revoked status. Authorised web views SHALL show the holder's room in Rooms and the person's conversation in Private, independently by access. Hide personal content on loss of access. Pages SHALL wait at most two seconds for other nodes.

#### Scenario: Two nodes of one organisation

- **WHEN** `laptop` and `server` are in Bluefin, `server` opens `shop` to Bluefin's nodes, and Owen opens
  `laptop`'s web chat
- **THEN** Bluefin lists `shop` with `server` beside it, and a click opens its room

#### Scenario: A rule written a moment ago

- **WHEN** Mira opens another project of `server`, and Owen loads a page of `laptop`'s web chat over a minute after
  its last one
- **THEN** the project is listed on that page

#### Scenario: `server` is offline

- **WHEN** `server` is offline and Owen has an ordinary node conversation in `shop`
- **THEN** `shop` is listed as offline and its threads can be read

#### Scenario: A host with private access only

- **WHEN** Owen can continue a laptop host conversation from mini in Bluefin but lacks room access
- **THEN** the link appears under Bluefin's Private with a laptop badge and no room is created

#### Scenario: Revoked during a read

- **WHEN** the current web user loses personal access on mini
- **THEN** personal links, content, previews and unread counts disappear and the former address reveals nothing

### Requirement: A room of another node's project

A remote room SHALL have threads, live updates, history and unread counts. File controls SHALL appear only when both peers support transfer and the holder authorises it. Answer a message starting with `/` to its author alone with the node where commands are typed. A message that was not taken SHALL stay in the composer with the reason.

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

#### Scenario: File access is separate

- **WHEN** Owen may use the room on both devices but the holder refuses remote transfer
- **THEN** mini offers text only and never sends a message with an omitted attachment
