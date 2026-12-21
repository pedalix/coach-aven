## ADDED Requirements

### Requirement: The node's picture names its doors and its links

The node's picture SHALL name the chat surfaces the bot runs, and for each project what binds it to each of them:
a Slack or Teams channel, a web room, the number of WhatsApp chats. It SHALL name each installation the node is
linked to, the organisations that group that link, and what it opens to the node, without keys or numbers.

#### Scenario: Three doors

- **WHEN** `server` runs Slack, the web and WhatsApp with the channel prefix `aven-`, and `shop` names no Slack
  channel, has a web room and two WhatsApp chats
- **THEN** the picture lists the three surfaces, and under `shop` the channel `aven-shop` bound by name, the web
  room and the count 2, and no WhatsApp number

#### Scenario: A link alone and a link in an organisation

- **WHEN** `server` is linked to `vm`, which opens its project `clientsite`, and to `box`, in `bluefin`'s group,
  which opens its tool `monitoring`
- **THEN** the picture's links name `vm` opening `clientsite`, and `box` in `bluefin` opening `monitoring`, and
  carry no key

#### Scenario: A project hidden from the web

- **WHEN** `ops` sets `webRoom: false`
- **THEN** the picture lists no web room under `ops`
