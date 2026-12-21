# Tasks

## 1. The picture and the model

- [x] 1.0 Before any code: step 2 is merged (PR 308); this design is checked against it and corrected (links are member nodes of an organisation, a pin is agent tasks only, `nodes:<org>` stays the rule form, `far` stays per organisation)
- [x] 1.1 `doorsPart` in `src/picture.ts`: the surfaces run and each project's bindings (an explicit channel, or the resolver's name binding through `prefixFor`; WhatsApp as a count); `src/picture.test.ts`
- [x] 1.2 `pins` (names of `hub.peers.json`, no keys) and `own` on the own organisation's part; `src/picture.test.ts`
- [x] 1.3 `Plane.picture` fills them from what the bot loaded; a registry reload shows in the next picture; `src/picture.test.ts`, `src/chat/web/server.test.ts` (`/api/node` unchanged otherwise)
- [x] 1.4 `topology.ts`: the edge "asks an agent of, on the same installation"; `UPDATE_SNAPSHOTS=1 npm test -- src/topology.test.ts` redraws `docs/architecture.md`'s diagram, and `npm test` passes on it

## 2. The map, pure

- [x] 2.1 `src/topologymap.ts` `topologyMap(picture, far?)`: elements with the model's kinds and stable ids (`project:<slug>/mcp:<name>` for a project's own entries), rule sets per project, rows on a tool in its details, links (one per organisation and other member node) and organisations as elements, pinned peers as installations without a link, the details (who opens and writes through which door from the rule rows alone; a rule's source; a secret's set/unset; the warning mark of an unset one); `src/topologymap.test.ts` over a fictional fixture node
- [x] 2.2 The kinds test: every element and edge kind of a full fixture map is in `ENTITIES`/`EDGES`, and a foreign kind fails naming it; `src/topologymap.test.ts`
- [x] 2.3 The no-value test: a fixture with header, environment and secret values set produces a map whose JSON holds none of them; `src/topologymap.test.ts`

## 3. Activity

- [x] 3.1 `src/activity.ts`: `createActivity()`, the closed `Activity` union, `publish`, `subscribe`; `src/activity.test.ts`. `activityMarks(event, map)` in `src/topologymap.ts`: edge, nearest drawn element (project, link), held, error, nothing for an unknown thing, a session reduced to its project, no field of the event in the output; `src/topologymap.test.ts`
- [x] 3.2 The turn engine publishes `turn` at `current.set`/`current.delete` and for `asking` turns, and answers `busyProjects()`; new `src/turn.activity.test.ts`
- [x] 3.3 The session's `onTool` option (set in `src/tasks.ts`) publishes `tool` for a server the bot does not serve; `src/claudeSession.test.ts`
- [x] 3.4 The authority publishes `ask` beside `record.write`, with the asking session's project, and not for a `see` of the node; `src/authority.test.ts`
- [x] 3.5 The messaging service publishes `task` (submitted, ended) and `held` (held, released); `src/messaging/service.test.ts`
- [x] 3.6 The instance is passed through the composition roots; two nodes of `src/fixtures/controlplane/nodes.ts` do not see each other's activity; `src/controlplane.e2e.test.ts`

## 4. The web chat

- [x] 4.1 `cytoscape@3.35.1` as an exact dependency, served at `/static/vendor/cytoscape-3.35.1.min.js` from `node_modules` with an immutable cache header; `src/chat/web/server.test.ts` (200, JavaScript, the package's bytes, the header)
- [x] 4.2 `/map` (the graph as a JSON data block) and `/map/stream` behind `see node`: 403 with the sentence, 401 for a stream without a session (`isApi`), 404 with rules off, two record lines per open, 429 at `STREAMS_PER_PERSON`; the stream's snapshot (busy projects, held reduced to projects, no text or key in the frame), a published event reaching it as element ids, its end after ten minutes (injected clock); `src/chat/web/server.test.ts`
- [x] 4.3 `src/chat/web/mappage.ts` (the shell, the container, the panel, the stylesheet link with id `__________cytoscape_stylesheet`, the data block) and `static/map.js` (draw, layout, details by `textContent`, marks); `app.css` rules; a test pins the id on the page and that `map.js` uses no `innerHTML`; `src/chat/web/server.test.ts`
- [x] 4.4 The link "Map" on the page Node; the Home line in `src/chat/web/webhome.ts`; `src/chat/web/server.test.ts` (the link), `src/chat/web/webhome.test.ts`
- [x] 4.5 Headless Chromium over a demo server with fictional projects, one tool named `<img src=x onerror=alert(1)>`: the graph draws, a published turn and tool call animate, a click fills the panel with that name as text, the console has no CSP violation (screenshots in the pull request)

## 5. Documents and archive

- [x] 5.1 `docs/web.md` (*The map*), `docs/architecture.md` (step 3, the topology section's "a later change", *What is built*), `docs/rules.md` (what `see node` shows, the timing)
- [x] 5.2 `npm run typecheck`, `npm test`, `openspec validate topology-map --strict`; archive into `openspec/specs/`, then `openspec validate node --type spec --strict` and `openspec validate topology-map --type spec --strict`
