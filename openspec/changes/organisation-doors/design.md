# Design — organisation doors

## D1. The node's organisation, and a project's

`projects.config.json` gains a top-level `organisation`: the node's own organisation, by name. A project's
`organisation` names its own; absent, the project is in the node's. So every project has exactly one. Until an
installation's registry names it, the node's organisation is its `INSTALLATION_ID` (else the host name), and the
boot log says so once: nothing changes for an installation that does nothing.

The name is configuration, not membership. Joining (the organisation's key and admission, `aven org join`) stays
what it is: what lets other nodes reach this one and believe its people. A project of an organisation the node has
not joined is **local to the node**, exactly as a project without `organisation` is today, in the five places that
read the absence today (messaging's question from another node, other nodes' tools, the catalogue, the web's
grouping, `add` from another node): they read "the node has not joined the project's organisation" instead. A
node that joins the organisation of that name later turns those projects into its context, as today.

Rejected: requiring a joined organisation for every project — it would make the control plane (`RULES=1`, a key) a
prerequisite of any installation, the production ones included.

## D2. Doors to organisations

One function, `orgOfDoor(surface, platformId)`, pure:

| Surface | Organisation |
|---|---|
| Slack | `slackWorkspaces[teamId]`; the home workspace, unmapped, → the node's organisation; any other unmapped workspace → none (not served, as an unserved tenant today) |
| Teams | the node's organisation (one tenant per installation) |
| Web | every organisation of the node (the local person, or anyone the web lets in) until the web's context switch picks one |
| WhatsApp | the organisation of the project the chat is bound to |
| Node-chat | the organisation of the ask |

`teamProjects(reg, tenant, home)` becomes `doorProjects(reg, org)`: the projects whose organisation is the door's.
"Tenant" stays in the code as a platform's workspace id (keys, OAuth tokens, the Teams check), and nothing decides
scope by it any more.

## D3. The `workspaces` block, read as before

A registry with `workspaces` loads and behaves exactly as before: each entry still narrows what its door shows, on
top of the door's organisation, so a project listed under the node's WhatsApp number alone stays out of its Slack.
What changes is only what the block decides about organisations: a home tenant's entry is in the node's
organisation; another workspace's entry maps that workspace to an organisation named after its id (lowercased), and
its projects that name none are put in it. The "shared project" refusal no longer follows from the block. The boot
log names the block once, with the `organisation`, project `organisation` and `slackWorkspaces` lines that say the
same without it. A project the block lists under two different organisations is named and kept in the first.

"Read as before" is a step, not a place to stay: the block's narrowing goes when no installation has one.

## D4. Messaging's domain

`domainOf(installation, org)`: the node's own organisation is the plain installation name (so the domains every
installation has today do not change, and stored marks keep their meaning); another organisation is
`installation~<hash of its name>`. A conversation's domain is its project's organisation. The "shared project"
refusal goes.

## D5. Inventory

"Who can reach a project" lists the doors whose organisation is the project's (and, for Slack, which workspaces),
instead of the tenants of a `workspaces` entry.
