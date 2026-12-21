# Every installation holds its own organisation

## Why

*Installation first* makes the link the one primitive between installations. There are two today: a pin in
`hub.peers.json` carries agent tasks only; an organisation's admission carries conversations with another
installation's project, calls of its tools and changes of its configuration, under the rules. A review of making the
pin a full link found that nearly everything between installations is built on organisations (the link's receiving
order, the rules' `nodes:<org>`, node-chat's keys, the web's rail, the tool catalogue, the formal model). The smaller
step is the other way round: let every installation hold an organisation of its own from its first start, so that
linking two installations is admitting one into the other's organisation — two pastes that exist today.

## What changes

- **An installation with `RULES=1` holds its own organisation.** At its first start it creates it (its key stays on
  it, as any creator's), named by `DEFAULT_ORG`, else by `INSTALLATION_ID`. Where the node already holds an
  organisation of that name, that one is its own.
- **A project without `organisation` is in the installation's own organisation**, not local. Nothing is opened by it:
  what other nodes may do there is still written as rules.
- **Linking is membership.** Two installations are linked when one is admitted into the other's organisation
  (`aven org join` / `aven org admit`), or both into a third.
- **Agent tasks between member nodes go by the rules**: each message of a task between two member nodes is an ask to
  `open` a session in the target project (moved here from `control-plane-next`). Pinned peers keep their accept
  lists, as today.

## What does not change

Installations without `RULES=1` (no organisation, as today). Organisations, admissions, removal, providers, the
rules, node-chat, shared tools and the hub: an installation's own organisation is an organisation like any other.

## The cost

Linking needs `RULES=1` on both installations. Every installation runs with it already (each boot log says
`rules: on`, and each already holds one organisation), so `DEFAULT_ORG` can name that one where it is the
installation's own.
