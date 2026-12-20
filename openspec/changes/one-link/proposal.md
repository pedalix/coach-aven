# One link between installations

## Why

*Installation first* (docs/architecture.md) makes the link the one primitive between installations. Today there are
two: agent messaging trusts a peer whose keys an operator pasted into `hub.peers.json`, and it carries agent tasks
only; conversations with another installation's project, calls of its tools and changes of its configuration need
both installations in one organisation (its key, admissions, `RULES=1`). Both already share the installation's key,
its one connection to the hub, the envelope and the seal. What separates them is where trust comes from and what may
pass.

## What changes

- **A link is a pinned pair.** An installation whose keys this one pinned is linked to it. A member node of an
  organisation this installation holds is linked too: the organisation is one way of making links, not the only one.
- **Everything goes over any link.** A conversation with the other's project (node-chat), a call of its tool and a
  change of its configuration may go to a linked installation with no organisation in common, as they go to a member
  node today; agent tasks go to a member node as to a pinned peer.
- **Pairing by a code each way.** `aven link` prints this installation's code (its name and public keys, with a short
  fingerprint to compare by eye); `aven link <code>` pins the other's. Both sides do it once. `aven unlink <name>`
  takes a link back. No JSON is edited by hand; the pins stay in `hub.peers.json`.
- **A rule names a linked installation** as `link:<name>`: `aven allow link:vm open project:shop`. `nodes:<org>` stays
  for an organisation's member nodes.
- **The web lists a linked installation's projects** under its own entry on the rail, as an organisation's are.

## What does not change

The hub, the transport, the envelope, the seal, `messaging.accept`, the outbox. A link carries nothing until a rule (or
an accept list) on the deciding installation lets it: linking writes no rule. Conversations, tool calls and changes
are still decided by the rules, so the installation that decides needs `RULES=1`; agent tasks still do not.
Organisations, admissions and providers stay as they are.

## Not built here

Trusting a key the hub lists (the hub vouches for nobody). Removing anything of organisations.
