# Design

## Context

Block 1, *Picture* (`docs/architecture.md`): the answer to `see`, read-only. This change adds a view and a live
layer to it and decides nothing the block marks open.

- **The model.** `src/topology.ts` holds the kinds (`ENTITIES`) and the edges between them (`EDGES`). The mermaid
  diagram in `docs/architecture.md` is rendered from it and pinned by `topology.test.ts`.
- **The data.**
  - The page *Node* draws the node's picture (`src/picture.ts`, `/api/node`): the organisations, the inventory
    (projects with their MCP entries, plugged tools, served servers and reach; the node's tools; the kept answers of
    other nodes) and the rule rows (`source` for a derived rule, `by`/`since` for a written one).
  - Two things the picture does not name: which chat surfaces run and what binds a project to each, and the
    links to other installations. Today two mechanisms join installations: the messaging pairs of `hub.peers.json`
    and an organisation's member nodes. Step 2 makes them one mechanism, the link, and this change waits for it
    (D3).
  - The projects other nodes open to this one are kept by the web chat (`FarRooms.in(org).rooms`).
- **Where activity is visible today, scattered:**
  - the turn engine: a turn's start and end (`running` in `src/turn.ts`);
  - the CLI stream: every `tool_use`, including `mcp__<server>__<tool>`, in `src/claudeSession.ts`;
  - the node's check: one decided ask per call, written as a record line at `authority.ts`;
  - the messaging service: task states, and held messages (`putHeld`, `deleteHeld`).
- **The web chat's CSP** is `script-src 'self'; style-src 'self'`, with no inline script or style.

## Goals / Non-Goals

**Goals:**

- A read-only map of one node, drawn from live data, whose element kinds are the model's.
- Details on a click, which answer who may write where and through which door, where a rule comes from, and whether
  a secret is set.
- Activity drawn as it happens, from events the bot already sees, without storing anything.
- The same viewer as the page *Node*, the same CSP, no new flag.

**Non-Goals:**

- Edits from the map (step 9).
- Changing how links are made (step 2).
- History or replay, layouts kept between visits.
- Another node's inner activity.
- A map on Slack or Teams.

## Decisions

### D1. The graph is built on the server, by one pure module

`src/topologymap.ts` exports two functions:

- `topologyMap(picture, far?)` returns `{ elements, details }`;
- `activityMarks(event, map)` returns the element ids an event lights up, and how.

The page `/map` carries the map as a JSON data block (`<script type="application/json" id="map-data">`, which
the browser does not execute and the CSP does not block). `static/map.js` only draws what it reads there and applies
the marks. There is no separate JSON address: `/api/node` already hands the picture to a program, so one opened map
costs two asks, the page and its stream.
- **Other nodes' projects.** The page reads `FarRooms`' cached list and does not call `refresh()`, which asks other
  nodes and makes a page wait.

*Rejected:* building the graph in the browser from `/api/node`. It needs less server code, but the logic would live
in untested static JavaScript and drift from `topology.ts`.

### D2. Every element's kind is a model kind

- **Nodes.** Each node element has `kind`, one of `ENTITIES`' ids. Each edge has `kind` = `from>to` plus the label
  of one of `EDGES`. A test walks a full fixture map and fails on any kind outside the model. The test does not
  require that every model kind be drawn.
- **How each kind is drawn:**
  - **The installation.** This node is a compound element. Doors, projects, tools and rule sets sit inside it.
  - **Another installation.** Each one met through a link is its own compound element. Inside it are the projects
    and tools it opens to this node, as kept.
  - **A link.** A small element between the two installations, with two `link>installation` edges ("joins two"),
    as the model has it. An organisation is an element with a `groups` edge to each of its links.
  - **Tools.** Two kinds of element, both of kind `tool`:
    - the node's own tools (the registry's `tools` list), id `tool:<name>`, with a `tool>project` edge to each
      project that plugs one;
    - a project's own MCP entries, id `project:<slug>/mcp:<name>`, one per project. Two projects may each declare
      an entry `github` with different addresses, so they must not merge into one element.

    The servers the bot serves itself (`host`, `sources`, `memory-<slug>`) are not drawn. They are listed in the
    project's details.
  - **Rules.** No element per rule: a busy node has hundreds. One rule-set element per project that rules reach,
    with the edge `rule>project`. Its details list the rows of `reaching(rules, slug)` in `picture.ts`. Rules on
    the node itself go in the installation's details. Rows on a tool (`tool:<name>`: the derived `call` rows of MCP
    entries, and written ones such as `allow project:vm/clientsite call tool:tracker`) go in that tool's details.
    Who may call a node tool is decided only by those rows.
  - **People.** People are not elements. A door's details and a project's details list who may come in. That
    list comes from the rule rows alone: the derived rows already are the per-door lists of who may open and write
    (`ruletable.ts`), and a second source (the inventory's `reach`) could disagree with them. Rows are grouped by the
    door their `who` names:
    - a door's people under that door;
    - `mcp:` under the people's MCP endpoint;
    - `node-chat:*`, `nodes:<org>` and step 2's `link:<name>` under "over a link";
    - a session or a project under "agents";
    - anything else under "other".

    `open` (starting a conversation, which is what `messaging.accept` gives) and `write` are listed apart.
  - **Edges between agents.** The model's `project>project` edge is "asks an agent of, over a link". It is drawn
    where a project's `messaging.accept` admits an agent of another installation. Agents of one installation also
    ask each other. `topology.ts` gains the edge `project>project` "asks an agent of, on the same installation",
    and `topology.test.ts` redraws the document's diagram. The map does not stretch the over-a-link edge to cover
    local asks. (The maintainer left this to the design, 2026-12-21.)
  - **Doors to other nodes' projects.** `door>project` edges over a link are drawn from the web door to each
    project another node opens to this one, where the web chat lists it.
  - **Other nodes' tools.** `project>tool` edges over a link are drawn to each plugged tool another node holds,
    marked when that node's kept answer no longer lists it.
- **Ids** are stable strings that do not depend on order: `project:shop`, `project:shop/mcp:github`,
  `tool:tracker`, `door:web`, `node:vm`, `node:vm/tool:monitoring`, `link:vm`, `org:bluefin`, `rules:shop`. Marks address them across reconnects.

### D3. The picture gains `doors` and `links`, read from what is loaded

- **`doors`.** It lists the surfaces the bot runs: its run mode's surface plus `CHAT_SURFACES`. For each project it
  gives what binds the project to each surface:
  - Slack: `slackChannel` when set, or else the name the resolver binds, `prefixFor(tenant)` + slug
    (`src/channels.ts`), taken from the resolver's own function so that the two cannot differ;
  - Teams: `teamsChannel`, or else the name binding, as for Slack;
  - the web room, unless `webRoom: false`;
  - the number of entries in `whatsapp` (a number or a group id is a person's or a group's: never shown).
- **`links`** lists one entry per linked installation, in the words of *Installation first*:
  - its name;
  - the organisations whose group of links it is in, if any;
  - what it opens to this node: its projects and its tools.

  It carries no key.
- **Built on step 2. Merge order: step 2 first** (the maintainer, 2026-12-21: step 2 is being rewritten, and this
  change waits for it).
  - `linksPart` reads step 2's one answer to "which installations are linked, and what does each open". It does not
    read `hub.peers.json` and the organisations' member nodes as two sources.
  - What a linked installation opens, including one linked outside any organisation, is kept by step 2. This change
    stores nothing of it.
  - The other nodes' projects (`far`) are keyed by link, not by organisation, as step 2 lists them.
  - A rule's `who` that names a linked installation goes under "over a link" (D2), in whatever form step 2 gives it.
  - When step 2 is merged, this design is checked against it before the code starts: a name of a function, file or
    rule form used here is step 2's, not this text's.
- Both are fields added within `PICTURE_SCHEMA` 1. A reader that does not know them ignores them, as the head
  comment of `inventory.ts` promises for its own additions.

### D4. Who may have the map: `see` on the node, at each page, each JSON read and each stream

- `/map` and `/map/stream` each ask `nodePicture` (one `see` of the node, one record line), exactly as `/node`
  does. One opened map is two record lines. A refusal answers 403 with the check's sentence.
- `/map/stream` joins the session gate's API paths (`isApi` in `server.ts`), so that a request without a session gets
  401 rather than a redirect.
- A `see` of the node is not published as activity: map viewers do not watch each other open the map.
- **New reach for an existing grant.** The stream shows *when* work happens per project, which the picture does not.
  We let `see node` cover it: the node's operators already read the record and the logs, and a rule that lets
  somebody see the node is written by them on purpose.
  - *Rejected:* a new verb or thing (`watch node`). `watch` is a session's verb in the model; a second rule for the
    same viewer is machinery nobody asked for.
  - **Decided** by the maintainer on 2026-12-21: `see node` covers it.
- **A rule revoked while a page is open.** The stream is checked when it opens and closes itself after ten minutes.
  The browser's `EventSource` reconnects, and the reconnect is a new check.
  - *Rejected:* a check per event, which would write a record line per event.
  - *Rejected:* a subscription to rule changes, which is machinery for a ten-minute window.

### D5. Activity: a bus in memory, events without text

`src/activity.ts` defines `createActivity()`, an instance passed through the composition roots' deps to the turn
engine, the authority, the messaging service and the web server. It is not a module global: the control-plane
end-to-end tests build several nodes in one process (`src/fixtures/controlplane/nodes.ts`), and their activity
must not mix (invariant 6). An instance has:

- `type Activity`, a closed union:
  - `{ kind: 'turn', project, state: 'started' | 'ended', failed? }`
  - `{ kind: 'tool', project, server }`
  - `{ kind: 'ask', via, from, project?, may, on, answer: 'done' | 'refused' }`. `project` is the asking session's
    project when the session is this node's; `from` is the node an ask over the link came from.
  - `{ kind: 'task', from, to, state }`
  - `{ kind: 'held', project, target, released? }`
- `publish(a)`;
- `subscribe(fn): () => void`.

A publish with no subscriber does nothing. The fields are names, verbs and states. The type has no field for a
message, an input or a result, as `record.ts` builds its line from named fields only.

**The stream sends marks, never events.** Even a name can be personal: `ask.on` can be `session:<conversation key>`,
and a key carries a channel id, a thread time, a web user id or a WhatsApp chat id. So the stream sends only what
`activityMarks` returns: element ids of the map and a mark kind (`working`, `pulse`, `held`, `error`). A session
thing reduces to its project. The snapshot's held messages reduce the same way (a `listHeld` record holds `text` and
`key`; only its project's id goes out). An event the map has no element for sends nothing.

**Who publishes:**

- **The turn engine**, where a turn really starts and ends: `current.set` and `current.delete` in `doTurn`, and
  `asking` for `runAsk` turns (one-off answers, tidies). `running` is not used: it is filled when a turn is
  accepted, queued ones included, and it carries no project. A turn recovered at boot is marked from the moment it
  passes through `current`.
- **The session's stream**, at each `tool_use` whose name is `mcp__<server>__<tool>`: `tool` with the server's name,
  only for a server the bot does not serve itself (a project's own MCP entry). A call the bot serves (a node tool,
  `host`) reaches the node's check and arrives as `ask`, so it is not counted twice: no success pulse plus an error
  mark for one refused call. The hook is a session-level `onTool` option, set where `tasks.ts` builds the session.
  The positional `onStep` signatures do not change.
- **The authority**, beside `record.write`: `ask`, built from the same fields as the record line, except a `see` of
  the node.
- **The messaging service**: a task submitted or ended (`task`; `failed` and `rejected` leave the error mark), a
  message held or released (`held`).

**On connect, a snapshot.** The stream starts with the current state, so that a page opened in the middle of a turn
shows it:

- the projects with a turn in flight, from `current` and `asking`, through a new engine function `busyProjects()`
  (the same reading as `projectBusy`, without the queued turns);
- the held messages, from `listHeld`, reduced to their projects.

There is no replay: a reconnect gets a fresh snapshot.

*Rejected:* tailing the record file. It covers asks only, and reading a growing file is more machinery than a
function call.

### D6. Cytoscape.js as the web chat's own script, under the unchanged CSP

- **The package.** `cytoscape@3.35.1` (MIT, no dependencies; `npm view cytoscape`) is an exact runtime dependency.
  The server serves `node_modules/cytoscape/dist/cytoscape.min.js` at a versioned path,
  `/static/vendor/cytoscape-<version>.min.js`, resolved with `createRequire`. The version is read from the
  package's own `package.json`. That one route answers `Cache-Control: public, max-age=31536000, immutable`
  instead of the web chat's global `no-store`, so the 443 KB file is not downloaded on every open. The image runs
  `npm ci`, so the file is there.
  - *Rejected:* a 443 KB copy in the repository. The lock file pins the version, and Dependabot updates it. (The maintainer left
    this to the design, 2026-12-21.)
- **The CSP.** Its renderer inserts one `<style>` (`.__________cytoscape_container { position: relative }`)
  unless the document already holds an element with the id `__________cytoscape_stylesheet`. All its other styling
  is CSSOM (`el.style.x = …`), which `style-src` does not govern.
  - The page's own stylesheet link carries that id, and `app.css` has the rule.
  - Checked on 2026-12-20 in headless Chromium, under the web chat's exact CSP header.
    - Without the id: one `style-src-elem` violation.
    - With it: none, a drawn graph with three canvases, and an animated edge.
  - A test pins the id on the page, so that a change of the layout cannot bring the violation back silently.
- **Not chosen:**
  - ELK (layout): its licence.
  - vis-network: not needed, since Cytoscape passes.
  - React Flow: it needs React, and the web chat is server HTML with plain scripts.

### D7. What the page draws and how activity looks

- **The page.** `/map` is the shell page (navigation, title "Map") with a full-size container, a side panel for
  details, and `map.js`. The graph comes from `/api/topology` and is laid out by a built-in layout (`cose`).
  Positions are not kept.
- **Activity marks:**
  - A project with a turn in flight carries `working`, an outlined pulse, until the turn ends.
  - A `tool`, `ask` or `task` event animates its edge for about two seconds: a dashed line whose dash offset runs
    toward the target.
  - A refused ask, a failed turn, or a task that ended `failed` or `rejected` leaves an error mark on its element.
  - A tool with a reference or secret that is not set carries a warning mark drawn from the picture, as the page
    *Node* says "not set".
  - A held message leaves a ✋ mark on its project until it is released.
  - Error marks stay until the page is reloaded.
- **An event that matches no element** lights the nearest element that is drawn, and nothing is added to the graph:
  - a server the project does not declare lights its project;
  - an ask over a link lights the link element and the thing asked for;
  - an event with neither sends nothing.
- **Details.** The panel is filled with `textContent` from the details' fields, never with HTML from data. An
  element name cannot inject markup.

### D8. Entry points

- **From the page *Node*:** a link "Map" at its top.
- **The web Home:** the line about the page *Node* names the map too.
- The navigation does not change: its "Node" link already leads to the page that links the map.
- **Where the requirement lives.** "The page Node links the map" is in `topology-map`, not in `web-chat-driver`.
  Touching `web-chat-driver` would mean splitting its long requirements in the same change. That is real work
  unrelated to this step, and it can be done in a change of its own.
- **Slack and Teams:** their Homes do not change, because they have no map. The web's Home test needs only the
  verbs the Slack Home teaches.

## Risks / Trade-offs

- **Clutter on a big node.** Mitigations: grouped rule sets (D2), people kept in details, and compound
  installations. If a node still draws badly, collapsing an installation is a later change.
- **Hidden tool calls.** A tool call the CLI makes but does not stream (a subagent's own MCP call) lights nothing.
  Subagents' `tool_use` events stream with `parent_tool_use_id`, so most do appear.
- **Timing as a signal** (D4): a viewer who may see the node learns when each project works. This is accepted for
  `see node` and named in the proposal.
- **The stream counts toward `STREAMS_PER_PERSON`**: a map tab is an open page.
- **The layout is not deterministic** between visits: an element can move. Kept positions are out of scope.
