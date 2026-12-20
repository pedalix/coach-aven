# The map: the node's topology, live, in the web chat

## Why

Block 1, *Picture*, in its target form, and step 3 of *Installation first* (`docs/architecture.md` → *The way there*): who may do what, where, at a glance. The
page *Node* lists the same facts as tables. A table answers "what does project `shop` plug in?" and does not answer
"which door reaches `shop`, which tools sit between it and the outside, and what is moving right now?" The kinds
and edges are already one model (`src/topology.ts`), and the document's diagram is drawn from it. This change draws a
live instance of that model from the node's own data: the installation, its doors, projects, tools and rules, its
links to other installations and what they open, with the work that runs over those edges animated on top.

The maintainer chose this on 2026-12-20, out of three readings: a live map of the real state (like a service mesh's
traffic graph). The other two were a hand-drawn animated diagram for presentations and a board one edits like a
whiteboard. Changes made from the map are step 9, not this one.

## What Changes

- **The picture names the doors and the links.** `NodePicture` (`src/picture.ts`) gains two parts within schema 1:
  `doors` and `links`. `doors` lists the chat surfaces this bot runs and, for each project, what binds it to each
  one: a Slack channel, a Teams channel, a web room, and a count of WhatsApp chats (never the numbers). `links`
  lists the installations this node is joined to, with how they are joined: a messaging pair (`hub.peers.json`) or
  an organisation's member node, and the tools a member node's kept answer lists. Both parts are read from what the
  bot already loads. Nothing new is stored.
- **One pure module builds the map** (`src/topologymap.ts`). It turns the picture into graph elements, plus the
  projects other nodes open to this one where the web chat already keeps that list. Every element and every edge
  carries a kind from `topology.ts`: a kind the model lacks fails a test. The module also builds each element's
  details:
  - for a project: who may open and write into it, and through which door, read from the rule rows alone;
  - for a rule: whether it comes from the configuration or someone wrote it (who and when);
  - for a tool: whether each secret it names is set, yes or no, never the value, and the rule rows on it.

  `topology.ts` gains one edge, an agent asking an agent of the same installation, so that local asks are not drawn
  as the over-a-link edge.
- **Activity, in memory only** (`src/activity.ts`, one instance per node passed through deps). The running bot
  publishes small events:
  - a turn started or ended in a project;
  - a session called one of its project's own MCP servers;
  - the node decided an ask (a node tool, a task between agents, a conversation from another node), or refused it;
  - a message was held for a person's Send, or released.

  A pure function maps each event to map element ids and a mark kind, and only that reaches the browser: no text,
  no conversation key.
- **The page `/map` in the web chat.**
  - It draws the graph, which it carries as a JSON data block, with Cytoscape.js.
  - It lights up the activity as it arrives over its own stream (`/map/stream`).
  - Clicking an element opens its details.
  - The page is linked from the page *Node* and from the Home's line about it.
  - Who may open the page and its stream is decided by the same check as for the page *Node*: `see` on the node.
    That is two record lines per opened map, and the stream is checked again at least every ten minutes.
- **Cytoscape.js 3.35.1** (MIT, no dependencies) becomes a runtime dependency, served as the web chat's own script.
  It works under the unchanged CSP: checked in headless Chromium, see the design (D6).

## Capabilities

### New Capabilities

- `topology-map`: the map of a node: its graph from the picture, the kinds it uses, the details of an element, the
  activity drawn on it, the page and its stream, and who may have them.

### Modified Capabilities

- `node`: the node's picture names the doors and the links (a new requirement; the existing ones do not change).

## Impact

- **People of a running installation.** Nothing changes for a project's people: no command, no message, no Slack or
  Teams surface. The page exists where the page *Node* exists (`RULES=1`), and only for whoever may see the node.
  Those are the node's operators and whoever a rule `allow <who> see node` names.
- **New information for those viewers.** Besides what the page *Node* already shows, the stream shows *when* work
  happens in each project (turns, tool calls, asks), without content. This is new reach for an existing grant
  (`see node`). `docs/rollout.md` asks the maintainer about new access, so this is named here for that decision
  (design D4).
- **No data is deleted, no flag is added, and the way back is simple:** revert the pull request. Nothing is stored
  that would outlive it.
- **Code.**
  - New: `src/topologymap.ts`, `src/activity.ts` (both pure, each with a test), `src/chat/web/mappage.ts`,
    `src/chat/web/static/map.js`.
  - Changed:
    - `src/topology.ts` (the local agent edge; the document's diagram is redrawn);
    - `src/picture.ts` (doors, links) and `src/plane.ts`;
    - `src/turn.ts`, `src/tasks.ts` and `src/claudeSession.ts` (they publish turns and tool calls);
    - `src/authority.ts` (it publishes decided asks);
    - `src/messaging/service.ts` (held and released messages, task states);
    - the composition roots that pass the activity instance;
    - `src/chat/web/server.ts`, `app.ts`, `nodepage.ts`, `webhome.ts`, `static/app.css`;
    - `package.json` and the lock file (`cytoscape`).
- **Step 2 (`one-link`, in another session).** Merge order: step 2 first, if it is ready. This change then reads
  its link table in `linksPart` and groups `link:<name>` rows. If this change lands first, step 2 replaces
  `linksPart`'s body. The second pull request says which (design D3).
- **Documents:** `docs/web.md` (*The map*), `docs/architecture.md` (step 3 and the topology section's "a later
  change"), `docs/rules.md` (what `see node` shows).
- **Model** (`openspec/model/`): every reading is one ask, `see` on the node, decided by the node's check and
  recorded. This realises invariant 1 (`nothingWithoutARule`) for the map as the node-page change did for the
  picture. The map shows only this node's things and what other nodes opened to it, as it already keeps them
  (invariant 6, `organisationsDoNotMix`). No guard or story changes.

## Out of scope

- Changing anything from the map: plugging a tool, writing a rule, adding a project (step 9).
- The link mechanism itself (step 2, another change). `links` reads today's two sources through one function, and
  step 2 rewrites that function. What a pair opens is not kept today, so a pair is drawn without tools.
- Other installations' inner activity: a call inside another node shows only as the ask over the link.
- History or replay of activity, a timeline, positions kept between visits, a map for Slack or Teams.
