## ADDED Requirements

### Requirement: The node's picture names its doors and its links

The node's picture SHALL name the chat surfaces the bot runs, and for each project what binds it to each of them:
a Slack or Teams channel, a web room, the number of WhatsApp chats. It SHALL name each installation the node is
linked to, how (a messaging pair, an organisation's member node) and the tools its kept answer lists, without keys
or numbers.

#### Scenario: Three doors

- **WHEN** `server` runs Slack, the web and WhatsApp with the channel prefix `aven-`, and `shop` names no Slack
  channel, has a web room and two WhatsApp chats
- **THEN** the picture lists the three surfaces, and under `shop` the channel `aven-shop` bound by name, the web
  room and the count 2, and no WhatsApp number

#### Scenario: A pair and an organisation

- **WHEN** `server` is paired with `vm` in `hub.peers.json`, and has met `box` in `bluefin`, whose kept answer opens
  `monitoring`
- **THEN** the picture's links name `vm` as a pair and `box` as a member of `bluefin` opening `monitoring`, and
  carry no key

#### Scenario: A project hidden from the web

- **WHEN** `ops` sets `webRoom: false`
- **THEN** the picture lists no web room under `ops`
