# topology-map Specification

## Purpose

The map of a node in its web chat: a live instance of the topology model (`src/topology.ts`) drawn from the node's
picture, with the details of each element and the node's activity drawn on it, read-only.

## Requirements

### Requirement: The map is built from the node's picture

The node SHALL build its map from its picture: this installation with its doors, projects, tools and the rule sets
that reach each project, and every installation it is linked to, with what that installation opens to it. Building
the map SHALL read nothing the picture and the web chat's list of other nodes' projects do not hold.

#### Scenario: A node with two projects and a link

- **WHEN** `server` runs the web and Slack doors, the projects `shop` and `ops`, its tool `tracker` plugged into
  `shop`, and `box` is the other member of `bluefin`, whose kept answer opens `monitoring`, which `ops` plugs
- **THEN** the map has `server` holding `door:web`, `door:slack`, `project:shop`, `project:ops` and `tool:tracker`,
  an edge from `tool:tracker` to `project:shop`, and `box` joined to `server` by `bluefin`'s link, holding
  `monitoring`

#### Scenario: An own organisation nobody joined, and a pinned peer

- **WHEN** `server`'s own organisation has no other member, and `server` pins `vm` for agent tasks
- **THEN** the map draws the organisation `server` with no link, and `vm` as an installation with no link, whose
  details say it carries agent tasks only

#### Scenario: Two projects declare an entry of one name

- **WHEN** `shop` and `ops` each declare an MCP entry `github`, with different addresses
- **THEN** the map has `project:shop/mcp:github` and `project:ops/mcp:github`, one edge to each project

#### Scenario: A registry reloaded

- **WHEN** an operator adds `booking` to the registry and reloads it, and the map is opened again
- **THEN** the map has `project:booking`, with no restart

### Requirement: Every element of the map is a kind of the model

Every node element of the map SHALL carry the id of one of the model's kinds, and every edge one of the model's
edges. A map that would carry any other kind SHALL fail the build's tests.

#### Scenario: A kind the model lacks

- **WHEN** a change makes the map draw an element of kind `gateway`, which `ENTITIES` does not have
- **THEN** `npm test` fails, naming `gateway`

#### Scenario: Another node's tool

- **WHEN** `ops` plugs `box`'s `monitoring`
- **THEN** the edge from `project:ops` to `box`'s `monitoring` is of the model's edge "calls another installation's,
  over a link", drawn dashed

### Requirement: Rules are drawn as one set per project

The map SHALL draw the rules that reach a project as one element with an edge to that project, not one element per
rule. The rules on the node itself SHALL belong to the installation's details.

#### Scenario: A busy project

- **WHEN** forty rules are on `shop` and three on the node
- **THEN** the map has one rule set for `shop`, whose details list the forty and the three, and the installation's
  details list the three

### Requirement: A project's details say who may open and write into it, and through which door

The details of a project SHALL list who may open a conversation with it and who may write into it, from the rule
rows that reach it alone, each row under the door its `who` names, or under "over a link", "agents" or "other".

#### Scenario: A web rule and an open Slack workspace

- **WHEN** `web:* write project:shop` is in force, and the derived rows let `slack:*` of the home workspace open and
  write `shop`
- **THEN** `shop`'s details list `web:*` under the web door, and the Slack rows under the Slack door, `open` and
  `write` apart

#### Scenario: Another installation and an agent

- **WHEN** `nodes:bluefin open project:shop` and `project:ops open project:shop` are in force
- **THEN** the first is listed under "over a link" and the second under "agents"

### Requirement: A rule's details say where it comes from

The details of a rule SHALL say, for each row, whether it is derived from the configuration (its source) or written
by somebody (who, and since when), and its end when it has one.

#### Scenario: A derived rule and a written one

- **WHEN** `shop`'s rows are `web:* write project:shop` from the configuration and `web:sam see project:shop`
  allowed by Mira on 2026-12-19 until 2026-12-21
- **THEN** the first says it comes from the configuration, the second names Mira, its time and its end

### Requirement: A tool's details say whether its secrets are set, never their values

The details of a tool SHALL name each environment reference and secret it uses with whether it is set on this
machine, and the rule rows on it, and SHALL carry no value of any header, environment entry, token or secret.

#### Scenario: Who may call a node tool

- **WHEN** `allow project:vm/clientsite call tool:tracker` is in force
- **THEN** `tracker`'s details list that row, with who allowed it

#### Scenario: One secret set, one not

- **WHEN** `tracker` names `${secret:API_KEY}`, which this machine holds, and `${TRACKER_TEAM}`, which is unset
- **THEN** its details say `API_KEY` is set and `TRACKER_TEAM` is not, and the map's JSON holds no header value

### Requirement: A project with a turn in flight is marked

The map SHALL mark each project with a turn in flight, from the moment the turn starts until it ends, including on a
page opened while the turn runs.

#### Scenario: A turn runs

- **WHEN** Mira has the map open and somebody writes to `shop`
- **THEN** `project:shop` is marked working until the answer is posted, and then the mark goes

#### Scenario: Opened in the middle of a turn

- **WHEN** a turn in `ops` is running and Owen opens the map
- **THEN** `project:ops` is marked working on his page from the start

### Requirement: An edge is animated when work goes over it

The map SHALL animate an edge when work goes over it: a session's call of a tool, an ask the node decided, a task
between agents. An event that matches no drawn edge SHALL light the nearest drawn element (its project, or the link it
came over) and add nothing to the map.

#### Scenario: A tool call

- **WHEN** `shop`'s agent calls `mcp__tracker__search`, and `tracker` is the node's tool, which the check lets it call
- **THEN** the edge from `tool:tracker` to `project:shop` is animated once for that call, not twice

#### Scenario: An ask over a link

- **WHEN** `box` opens a conversation with `shop` and the check lets it
- **THEN** the link to `box` and `project:shop` light for a moment

#### Scenario: A server the map does not draw

- **WHEN** `shop`'s agent calls a server named `scratch` that no element stands for
- **THEN** `project:shop` lights for a moment, and no element is added

### Requirement: Held messages and failures are marked

The map SHALL mark a project while it has a message held for a person's Send, until the message is released, and
SHALL mark the element of a refused ask, a failed turn or a failed task until the page is loaded again.

#### Scenario: A held task

- **WHEN** `shop`'s agent sends a task to `vm/clientsite` that is held for a person's Send
- **THEN** `project:shop` carries the held mark until somebody sends or drops it

#### Scenario: A refused call

- **WHEN** a session of `ops` calls `tool:tracker`, which no rule lets it call
- **THEN** `project:ops` is marked as refused, and no success is animated for that call

### Requirement: The map's stream carries marks only, and nothing is stored

The map's stream SHALL send only element ids of the map and a mark kind, never a message's text, a tool call's input
or result, or a conversation's key, and the activity SHALL be kept in no file or table: a closed page misses it.

#### Scenario: A tool call with secrets in its input

- **WHEN** `shop`'s agent calls `tracker` with a query that holds a token
- **THEN** the stream's frame holds the ids `tool:tracker` and `project:shop` and a mark kind, and nothing else

#### Scenario: A held message in the snapshot

- **WHEN** Owen opens the map while a reply of `shop` is held, keyed by a Slack thread
- **THEN** the snapshot holds `project:shop` with the held mark, and neither the reply's text nor the thread's key

#### Scenario: A page opened later

- **WHEN** a task between `shop` and `ops` ended while no map was open
- **THEN** a map opened afterwards shows nothing of it

### Requirement: The web chat serves the map behind the node's check

On a node whose rules are on, the web chat SHALL serve the page `/map`, with its graph inside it, and its activity at
`/map/stream`, each decided by `see` on the node as the page Node is, with 403 and the check's sentence for a viewer
it refuses, and 401 for a stream request without a session.

#### Scenario: An operator opens the map

- **WHEN** Owen, an operator of `server`, opens `/map`
- **THEN** he sees the map, the record has two lines, his `see` of `node` for the page and for its stream, both
  done, and no map open elsewhere shows his reading

#### Scenario: Somebody the check refuses

- **WHEN** Sam, whom no rule lets see the node, requests `/map/stream`
- **THEN** the answer is 403 with the check's sentence, and no event reaches him

#### Scenario: Rules are off

- **WHEN** `RULES` is unset on the node
- **THEN** `/map` and `/map/stream` are answered as addresses that do not exist

### Requirement: A stream is checked again at least every ten minutes

The map's stream SHALL end itself ten minutes after it was opened, so that the browser's reconnect is decided by the
check again.

#### Scenario: A rule revoked while the map is open

- **WHEN** Sam opened the map under `allow web:sam see node`, and Mira revokes that rule
- **THEN** within ten minutes his stream ends, and its reconnect is refused

### Requirement: The map keeps the web chat's content policy

The page `/map` SHALL run under the web chat's unchanged Content-Security-Policy, with its scripts served from the
web chat itself and no inline script or style, and SHALL draw its details as text, never as markup from data.

#### Scenario: The drawing library's stylesheet

- **WHEN** the map's page loads its drawing library in a browser that enforces the policy
- **THEN** the browser reports no violation of it

#### Scenario: A name with markup

- **WHEN** a tool is named `<img src=x onerror=alert(1)>`
- **THEN** its details show that text as written, and no element is created from it

### Requirement: The page Node and the Home lead to the map

The page Node SHALL link to `/map`, and the web chat's Home line about the page Node SHALL name the map.

#### Scenario: From the page Node

- **WHEN** Owen opens `/node`
- **THEN** its top has the link "Map" to `/map`
