## MODIFIED Requirements

### Requirement: The deciding node judges who a rule covers

The deciding node SHALL match `<surface>:` people only locally, `nodes:<org>` only remotely and a thing's sessions only when running in it on the sending node. An organisation rule for a person or group SHALL require that organisation's thing and ask and a provider proof valid here. Only a named person rule for an eligible web conversation may also match a verified owner assignment in that same organisation.

#### Scenario: A chat person from afar

- **WHEN** `slack:U0MIRA write session:thread:1733832000.1234` holds and an ask from another node says it is Mira
- **THEN** the rule does not cover it (`localIsLocalTest`)

#### Scenario: A share is personal

- **WHEN** a rule names `bluefin:mira@bluefin.example` and Sam, signed in on Mira's node, asks
- **THEN** the rule does not cover Sam (`shareIsPersonalTest`)

#### Scenario: Contexts stay apart

- **WHEN** a rule on `laptop` lets `project:caldora` open `project:harborsite`, and caldora is Bluefin's and
  harborsite Harbor's
- **THEN** a session of caldora cannot open harborsite (`contextsStayApartTest`)

#### Scenario: A rule for the other nodes

- **WHEN** `server` holds `nodes:bluefin call tool:orders` and a session on `server` calls `orders`
- **THEN** that rule does not cover it (`nodesRuleIsForOtherNodesTest`)

#### Scenario: A node claims a session it does not run

- **WHEN** a rule lets `session:server/thread:1733832000.1234` call `orders` and `laptop` sends a call for a
  session of that id
- **THEN** the rule does not cover it (`grantTest`)

#### Scenario: Only the named person matches

- **WHEN** mini sends a verified web ask for Owen to open Bluefin's shop
- **THEN** a rule for that Bluefin person can cover the ask, a group rule cannot and an Owen rule for a different organisation cannot

#### Scenario: A session cannot borrow a device

- **WHEN** an agent started from that web conversation makes a tool call
- **THEN** the deciding node evaluates the session's own rights without Owen's device evidence
