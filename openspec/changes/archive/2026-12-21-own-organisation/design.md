# Design — every installation holds its own organisation

## D1. The own organisation

At start, with `RULES=1`, after the organisations are read (`readContexts`) and before the plane is built:

| The node holds | `DEFAULT_ORG` | Own organisation |
|---|---|---|
| none | unset | created now, named `INSTALLATION_ID`, and marked own (`"own": true` on its entry in `orgs.json`) |
| one marked own | unset | that one |
| some, none marked | unset | none: projects without the field stay local, as today; the switch-over report (D1a) is printed as "would change" for each organisation held |
| any | names one held | that one (the mark, if another has it, is moved) |
| any | names none held | the start stops, naming the organisations held; nothing is created (never a lookalike made here) |

The mark lives in the node's state, not in `.env` (an export of the ops repo would overwrite `.env`), so `aven org
leave` at the command line, without a bot, knows which organisation is the own one and refuses it.

Creating uses `aven org create`'s function (`src/org/orgs.ts create`), which needs the node's code (its name and
signing key). A node without a key file, named `local` (the default `INSTALLATION_ID`, which `npm run preview` also
runs as) or named by a word of the rules gets no own organisation: one boot line says why, and it runs as a node that
holds none today. `DEFAULT_ORG` with `RULES` unset is ignored, with one boot line. A node renamed later keeps the
organisation it created; its admission names the old name, as `admittedAsAnother` already warns.

## D1a. Switching an installation over

Setting `DEFAULT_ORG` on a node that holds organisations moves every project without the field from local into that
context. While it is unset, every start prints the report below as "would change" for each organisation held (a
client's installation holds one); once it is set, the first start prints it as "changed". The report names, once
each: every rule that reached such a project and no longer does (in another organisation's name; a `from` rule
between a project with the field and one without; a memory rule), every rule of the own context that now reaches it
(`nodes:<org> open context:<org>`, a derived `see context`, a grant on the context), every plugged memory tool that
now crosses organisations (its calls are refused), and every conversation another node keeps with such a project.
A pinned peer's agent tasks are not in it: the accept list still decides them, and a pinned peer's ask reaches the
own organisation's things as it reaches things of none (`rules` delta).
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

As `control-plane-next` specified it, now built. One decider per message: a message to a member node that is not
pinned, in the organisation of the sending project (its `projectOrganisation`), is sealed in that organisation and is an ask to
`open` a session in the target project for the owner of the asking conversation, decided by the receiver's rules for
every message. On the asking side an answer or a status is taken only from the member node the task went to, in the
task's organisation. Any other message goes to a pinned peer, with no organisation, and
is decided by the accept list, as today, whether or not the pinned peer is also a member node: every existing link
keeps its decider, and an asker on this release talking to a pinned peer still on the previous one gets its answers
(which come with no organisation). An accept entry naming another node still counts only while that node is
pinned.

In `src/messaging/service.ts`: `transportFor` and `post` route to a member node in the task's organisation; `accepted`,
`onAsk` and `reload` check a member node's message by the rules, not the accept list (a reload must not cancel member
nodes' tasks); `onAnswer` takes an answer from the member node and organisation the task was sent to; a task's record
on both sides keeps the organisation it was asked in (`state.json`). This applies at once to projects that name their
organisation, whatever `DEFAULT_ORG` says; for a pinned member node the outcome is the same as today, since the rules
derived from its accept entries cover a task made in the organisation.

`control-plane-next`'s MODIFIED version of the same agent-messaging requirement stays as it is: its text (the rules
decide every task, derived from the accept list or written) is a superset of this change's, and it keeps the scenario
*Accepted as the organisation's nodes*, which this change adds with the same words. This change archives first; the
node requirement and task 2.5 have moved out of `control-plane-next`.

## D5. What else shows it

- The web: the own organisation is an organisation like the others in the switcher. A node whose only list is its
  own organisation's shows no rail, as a node with one list does today; host projects keep their own list (they are in
  no organisation), so a node with host projects shows a rail of two. Operators see "Nodes" for the own organisation,
  which is how they admit the owner's installation (`webjoin.ts`).
- An organisation with one member and no provider names itself nowhere in the chat: no Home line, no `login` verb (the
  `Off unless` requirement). Its listing at the hub is the one visible change; a pin taken out still leaves the hub's
  allow list at once.
- The formal model does not model the start-time creation; its cast keeps two organisations, and an own organisation
  is an organisation like them. The model is not changed by this.
- `docs/architecture.md` and `src/topology.ts`: the link is two installations in one organisation; an installation
  with the rules has an own organisation when `DEFAULT_ORG` names it or it held none.
- Wording in the specs of record: where `shared-tools`, `config-writes` and `node` say "a project of no organisation"
  or "a local project" about what the registry's load checks, it means a project without the `organisation` field
  (a requirement of `organisation` says so); at run time a project without the field is in the own organisation where
  there is one.

## Built as

- D1: decided by `src/org/own.ts` (pure) and applied by `settleOwn` in `src/plane.ts`, after the rules' boot stop and
  before the authority, so a start that stops for its operators creates nothing. The start's line for a creation is the
  plane's (`create`'s own line is left out). The report (D1a) is printed for a creation too, as "changed" from local.
- D1a: `src/switchover.ts` evaluates each rule with the kernel's `covers` and `within` under the facts before and
  after; another node's sessions are tried only in the organisations where the link's table counts that node a member.
- D2: the catalogue reads `projectOrganisation` too, which for every project that may plug another node's tool (the load
  wants the field) is its field. A no-context add from afar is judged and written as of the ask's organisation
  (`inAsksOrganisation`, in `changeconfig.ts`); the undo of an add from afar takes only a project whose run-time
  organisation is the ask's, so a project of none on a node without an own organisation is no longer undone from afar
  in an organisation's name (the spec's "only the add of a project of that organisation").
- D4: the link hands the service what a member node's task message proved (`Delivery.proven`), and the service asks the
  rules through `MemberNodes.opens` (`proving(…).decide`, one record line per message), the asking session named by the
  task's id as `rulescommands.ts` names it. Such a task needs no `messaging` block on the target (default limits). A
  reload skips member nodes' tasks altogether, so a revoke ends one at its next message, not at the revoke.
- D5: an organisation with no other member is `Context.alone` (the node keeps its key and admitted nobody else in
  force); one joined from elsewhere never is. The web's `OrgNav` marks the own organisation. `orch inventory` reads the
  organisations whenever `RULES=1`, to know the own one.
- The formal model is not extended: `Facts.ownOrg` is optional and the model's cast leaves it out, so the comparison
  test reads as before.

## Built as (after the code review)

- A pinned peer, member node or not, is asked as before (no organisation, its accept list); only a member node that is
  not pinned is asked in the organisation, by the rules.
- A pinned peer's ask from afar sees the own organisation as none in config-writes too (plug, undo), as in the rules;
  its `add` (in no organisation) is refused on a node with an own organisation rather than landing in it.
- The start's create writes the own mark with the pin, in one write.
