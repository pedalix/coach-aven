# attribution-items Specification

## Purpose
The item floor of the attribution layer: what the store build records, deterministically and from tenant data, about every single message, task, comment and meeting (who sent it, what it repeats, which initiative it belongs to), and the readout that serves it.

## Requirements

### Requirement: Item mode is opt-in by tenant data
The attribution layer SHALL compute the item floor only when the tenant's `annotations/attribution.json` has an `items` key (`{"days": N}`, the last N local days, default 30); without it the layer writes no item rows and the readout says item mode is off.

A team tenant MAY leave `subject` out when `items` is set (team mode): the layer then cuts no fragments and computes no pins, identities or commitments, while the item floor and the learning loop over items run.

#### Scenario: A tenant without items
- **WHEN** attribution.json has no `items` key
- **THEN** `att_items` is empty and `attribution({unit: 'item'})` answers that item mode is off

#### Scenario: A team tenant
- **WHEN** attribution.json has `items` and no `subject`
- **THEN** the build writes item rows and no fragment rows

### Requirement: The item floor
For every message, task, comment and meeting in the window the layer SHALL record, deterministically and from tenant data only: a sender class, a repeat cluster, a reuse family, an initiative, a record kind when structure decides it, and an addressee. A human item SHALL never join a bot or bulk cluster, and a scrub placeholder alone SHALL never make two items equal.

#### Scenario: A flapping alert
- **WHEN** a monitor posts warning, resolved and warning again for one rule and host within minutes
- **THEN** the posts share one cluster, and no human message joins it

### Requirement: An item's sender, repeats and reuse
The sender class SHALL be human, bot, bulk or system. The repeat cluster SHALL carry its weakest-edge confidence and join exact repeats, alert episodes and flaps, companion posts, cross-posts, forwards, and a tracker's mail with its ticket. The reuse family SHALL be the sender, the text template and the host or app token.

#### Scenario: A tracker's mail and its ticket
- **WHEN** a tracker's notification mail and the ticket it is about are both in the window
- **THEN** they share one cluster

### Requirement: An item's initiative, kind and addressee
The initiative SHALL carry its rung and a graded confidence or candidates, from: the item's own tracker key, a reply to a decided root, a host or app in the registry, an unknown host on a closed list (`unregistered`), keys in the text, tenant rules, registry channels, and a bulk sender (`none`). The record kind SHALL be `noise` for bot, bulk and system senders and for small talk. The addressee SHALL be explicit, vocative, implicit by reply, or `none` for integrations.

#### Scenario: A reply to a decided root
- **WHEN** an item replies to a message whose initiative is decided
- **THEN** it gets that initiative, by the reply rung

### Requirement: The item readout
`attribution({unit: 'item', since, until})` SHALL return the window's item rows; the call without `unit` SHALL answer exactly as before.

#### Scenario: Old callers
- **WHEN** a routine calls `attribution({since, until})`
- **THEN** it receives fragments only, byte-identical to the previous version
