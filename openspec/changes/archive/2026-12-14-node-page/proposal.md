# The node's picture, and the page *Node*

## Why

What a node holds is spread over three command-line readers: `orch inventory` (the projects and what their agents
reach), `aven status` (the organisations, their nodes and sign-ins) and `rules` (who may do what). Each printed its
own text, and the first two read files, not the bot that runs. The maintainer reads such things in a browser, and the
direction agreed on 2026-12-14 is that an operation of the control plane is one function that returns data, with the
command line, a chat command, a page and a tool only showing or passing on what it returned
(`docs/architecture.md` → *One operation, four ways in*).

This change is the first step of that direction, read-only: one operation, the node's picture, and two ways in to
it from the web chat.

## What changes

- **The node's picture** (`src/picture.ts`): one document with the node's name and hub, its organisations (their
  nodes, who is signed in), its inventory (every project with what its agent reaches, the node's tools, what other
  nodes open to it) and every rule in force. The running bot answers it from the registry and the state it runs on.
- **One check.** Who may have the picture is the node's own check: `see` on the node, the ask `rules node` makes.
  The node's operators pass, and whoever a written rule lets (`allow <who> see node`). Each reading is one record
  line. A refusal says who may and which command changes it.
- **Two ways in from the web chat**: the page `/node`, linked from the navigation for the node's operators, and
  `/api/node`, the same document as JSON, both behind the web chat's own sign-in.
- **The readers return data.** `rules` has a data form (`Authority.rules`) whose text is what the chat and the
  command line print; `aven status` prints the organisations' part of the picture; `orch inventory` and the running
  bot build the inventory with one function. Their output does not change.

## What does not change, and what is left

- Nothing is written from the page: rules and tools are changed with the commands, as before.
- The command line still reads files for `orch inventory` and `aven status`; the `aven org` verbs are still its own.
- The operations as tools of the node (the fourth way in) are not built: a changing tool is access, decided on its own.
  Both stay in `control-plane-next` (5.2, 5.4).

*Rejected:* a page that asks the web chat's operator list (`WEB_OPERATORS`) who may open it. It would be a third
decider beside the check and the chat's gates; the check already knows the node's operators.

## Impact

- New: `src/picture.ts`, `src/chat/web/nodepage.ts`. Changed: `src/ruletable.ts` (the listing as data),
  `src/authority.ts`, `src/plane.ts`, `src/inventorycli.ts`, `src/avencli.ts`, `src/chat/web/server.ts`, `pages.ts`,
  `app.ts`, `webhome.ts`, `static/app.css`.
- Specs: `node` (the picture, who may have it), `web-chat-driver` (the page, the JSON, the navigation's link).
- No setting and no flag: the page exists where the rules are on (`RULES=1`), which is every installation.
