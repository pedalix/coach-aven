# Design — every installation holds its own organisation

## D1. The own organisation

At start, with `RULES=1`, after the organisations are read (`readContexts`) and before the plane is built:

| The node holds | `DEFAULT_ORG` | Own organisation |
|---|---|---|
| none | unset | created now, named `INSTALLATION_ID` |
| none | set | the start stops: `DEFAULT_ORG` names an organisation this node does not hold (never a lookalike made here) |
| some | unset | none: projects without the field stay local, as today; one boot line names `DEFAULT_ORG` |
| some | names one held | that one |
| some | names none held | the start stops, naming the organisations held |

Creating uses `aven org create`'s function (`src/org/orgs.ts create`). It needs the node's code (its name and
signing key): a node without a key file, or named `local` (the default `INSTALLATION_ID`, which the hub refuses),
stops the start with a sentence that says to name the node and make its key (`aven org join --hub`, as today).
Leaving the own organisation is refused while it is the own one. A node renamed later keeps the organisation it
created; its admission names the old name, as `admittedAsAnother` already warns.

## D1a. Switching an installation over

Setting `DEFAULT_ORG` on a node that holds organisations moves every project without the field from local into that
context. The start reads the rules and the configuration before and after the move and names, once each, in the boot
log: every rule that reached such a project and no longer does (in another organisation's name; a `from` rule
between a project with the field and one without; a memory rule), every rule of the own context that now reaches it
(`nodes:<org> open context:<org>`, a derived `see context`, a grant on the context), every plugged memory tool that
now crosses organisations (its calls are refused), and every conversation another node keeps with such a project.
Nothing is refused or rewritten: the operator reads the list in the log of the first start (`npm run ops -- <slug>
logs`) and decides.

## D2. A project without the field

`projectOrganisation(p)`: `p.organisation`; else, for a host-driver project, none; else the own organisation where
there is one; else none (local). Read at run time wherever the absence of the field is read today: the rules'
`projectOrg` and `reaches`, messaging's question from another node, the catalogue, the web's grouping, config-writes
on an existing project from afar, the inventory and the picture.

The registry's load keeps reading the literal field (`nodetools.ts`: another node's tool needs a project naming its
organisation; a memory tool's organisation check), so whether a configuration loads never depends on `RULES` or on
`DEFAULT_ORG`. An `add` from another node lands in the organisation the ask is made in, never in the own organisation
unless the ask is made in it.

## D3. A link is two installations in one organisation

No new command and no new transport. Membership counts every admitted node, so the shape matters: an owner's
installation is linked to a client's by being the second member of the client's own organisation (the client's
installation joins an organisation whose key the owner's installation keeps and has made, as today, or the owner's
installation is admitted into the client's). Two clients are never members of one organisation, so a rule
`nodes:<client-org> open …` reaches the client's installation and the owner's, and nobody else. What passes is what
the deciding installation's rules let. Pins in `hub.peers.json` keep working for agent tasks, as today.

## D4. Agent tasks between member nodes

As `control-plane-next` specified it, now built. One decider per message: a message to a member node, in the
organisation of the sending project (its `projectOrganisation`), is sealed in that organisation and is an ask to
`open` a session in the target project for the owner of the asking conversation, decided by the receiver's rules for
every message, the answers and statuses included. Any other message goes to a pinned peer, with no organisation, and
is decided by the accept list, as today. An accept entry naming another node still counts only while that node is
pinned.

In `src/messaging/service.ts`: `transportFor` and `post` route to a member node in the task's organisation; `accepted`,
`onAsk`, `onAnswer` and `reload` check a member node's message by the rules, not the accept list (a reload must not
cancel member nodes' tasks); a task's record on both sides keeps the organisation it was asked in (`state.json`).

`control-plane-next`'s MODIFIED version of the same agent-messaging requirement is rebased on this change's (it keeps
its own *Accepted by a written rule* and *Acceptance revoked*, and drops *Accepted as the organisation's nodes*, which
this change carries); this change archives first.

## D5. What else shows it

- The web: a node whose only organisation is its own shows no rail, as a node with one list does today; with more,
  the own one is an entry like the others.
- An organisation with one member and no provider shows nothing of itself: no Home line, no `login` verb (they stay
  as today's node without an organisation). Its listing at the hub is the one visible change; a pin taken out still
  leaves the hub's allow list at once.
- The formal model does not model the start-time creation; its cast keeps two organisations, and an own organisation
  is an organisation like them. The model is not changed by this.
- `docs/architecture.md`: the decisions of 2026-12-20 that said "an organisation is an optional group of links" and
  "a link is a pinned pair" are updated, and the topology model's link becomes two installations in one organisation.
