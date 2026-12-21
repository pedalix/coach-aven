## ADDED Requirements

### Requirement: A pinned peer's ask reaches the own organisation as things of none

An ask made in no organisation from a pinned peer SHALL reach the things of the node's own organisation as it reaches
the things of no organisation, so that a node's switch to an own organisation changes nothing for its pinned peers.

#### Scenario: A pinned peer after a switch-over

- **WHEN** `vm` sets `DEFAULT_ORG=harbor`, and `laptop`, pinned and in no organisation with `vm`, has a rule derived from `notes`'s accept list
- **THEN** that rule still covers `laptop`'s asks about `notes`, as before the switch
