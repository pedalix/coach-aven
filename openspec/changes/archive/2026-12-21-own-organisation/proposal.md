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

- **An installation with `RULES=1` has an own organisation.** `DEFAULT_ORG` names one it holds. A node that holds no
  organisation creates its own at start, named by `INSTALLATION_ID`. A node that holds organisations and has no
  `DEFAULT_ORG` has none, and changes nothing until its operator sets it (one boot line says so).
- **A project without `organisation` is in the own organisation**, where there is one, not local. Switching an
  installation over is its operator's act (`DEFAULT_ORG`), and its start names every rule, plug and conversation the
  switch widens or ends.
- **A link is two installations in one organisation.** The way to link an owner's installation to a client's is the
  one in use: the client's installation has its own organisation, and the owner's installation is its other member.
  Clients are not members of each other's organisations, so a rule for one client's organisation reaches nobody else.
- **Agent tasks between member nodes go by the rules**: a message of a task to a member node, in the organisation of
  the sending project, is an ask to `open` a session in the target project, decided by the receiver's rules (moved
  here from `control-plane-next`, whose wider change of the same requirement is rebased on this one). Any other task
  goes to a pinned peer and is decided by its accept list, as today.

## What does not change

Installations without `RULES=1` (no organisation, as today). For installations that hold organisations, which
projects are local, until their operator sets `DEFAULT_ORG` (their start meanwhile says what setting it would change).
Agent tasks to member nodes go by the rules at once, with the same outcome for pinned member nodes, since the rules
derived from their accept entries cover them; an `add` from another node always lands in the ask's organisation. Host-driver projects (in no organisation, as their spec says). Organisations, admissions, removal, providers, the
rules, node-chat, shared tools and the hub: an installation's own organisation is an organisation like any other.

## The cost

Linking needs `RULES=1` on both installations. Every installation runs with it already (each boot log says
`rules: on`, and each already holds one organisation), so `DEFAULT_ORG` can name that one where it is the
installation's own.
