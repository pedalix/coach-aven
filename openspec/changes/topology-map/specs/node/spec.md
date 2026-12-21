## ADDED Requirements

### Requirement: The node's picture names its doors, its pinned peers and its own organisation

The node's picture SHALL name the chat surfaces the bot runs, and for each project what binds it to each of them: a
Slack or Teams channel, a web room, the number of WhatsApp chats. It SHALL name the pinned peers of `hub.peers.json`
and mark the node's own organisation, without keys or numbers.

#### Scenario: Three doors

- **WHEN** `server` runs Slack, the web and WhatsApp with the channel prefix `aven-`, and `shop` names no Slack
  channel, has a web room and two WhatsApp chats
- **THEN** the picture lists the three surfaces, and under `shop` the channel `aven-shop` bound by name, the web
  room and the count 2, and no WhatsApp number

#### Scenario: A pinned peer and an own organisation

- **WHEN** `server` pins `vm` in `hub.peers.json`, and created its own organisation `server` at its first start
- **THEN** the picture names `vm` as a pinned peer, with no key, and marks `server` as the node's own organisation

#### Scenario: A project hidden from the web

- **WHEN** `ops` sets `webRoom: false`
- **THEN** the picture lists no web room under `ops`
