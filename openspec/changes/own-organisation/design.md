# Design — every installation holds its own organisation

## D1. The own organisation

At start, with `RULES=1`, after the organisations are read (`readContexts`) and before the plane is built: the own
organisation's name is `DEFAULT_ORG`, else `INSTALLATION_ID`. If the node holds an organisation of that name, it is
the own one. Otherwise the node creates it with the same function `aven org create` uses (`src/org/orgs.ts create`):
a key in `org-keys/`, the entry, `orgs.json`. A name that is not a valid organisation name, or a word of the rules,
stops the start with a sentence that names `DEFAULT_ORG`. One boot line says which organisation is the own one, and
whether it was created now.

Created at start, not at install: an installation that turns `RULES=1` on later gets its organisation then. Leaving
its own organisation (`aven org leave`) is refused while it is the own one; `DEFAULT_ORG` names another to change it.

## D2. A project without the field

`projectOrganisation(p) = p.organisation ?? own`, read wherever the absence of the field is read today: the rules'
`projectOrg` (what `context:` covers), messaging's question from another node, node tools (another node's tool only
in a project of an organisation; a memory tool's organisation), the catalogue, the web's grouping, config-writes
(`add` from another node, a change on an existing project from afar), the inventory. On a node without `RULES=1`
there is no own organisation, and a project without the field is local, as today.

Migration on a node that already holds organisations: a project without the field moves from "local" into the own
organisation's context. A rule written for such a project in another organisation's name (`nodes:bluefin open
project:shop` where `shop` names none) no longer reaches it, since a context's things are reached in its own
organisation's name. The boot log names each such rule once; the operator rewrites it or sets the project's
`organisation`.

## D3. Linking is membership

No new command and no new transport. Two installations are linked when one is admitted into the other's own
organisation (the owner admits a client's installation into theirs, or the reverse), or both into a third. What
passes is what the rules of the deciding installation let: `nodes:<org> open project:<slug>`, `… call tool:<name>`.
Pins in `hub.peers.json` keep working for agent tasks, as today.

## D4. Agent tasks between member nodes

As `control-plane-next` specified it, now built: each message of a task between two member nodes is an ask to `open`
a session in the target project, for the owner of the asking conversation, checked by the receiving node's rules;
`agents` lists a member node with the projects it answered that it opens. An accept entry naming another node still
counts only while that node is pinned (`node`'s *A rule names another node only once it proved itself*). The
requirement and its task move out of `control-plane-next`.

## D5. The web

The rail already shows one entry per organisation held: the own organisation is one of them, so a node with `RULES=1`
always has a rail entry for it, titled by its name. Nothing else changes.
