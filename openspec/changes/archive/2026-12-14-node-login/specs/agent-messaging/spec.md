# Spec Delta

## MODIFIED Requirements

### Requirement: Discovery through agent cards
`agents(installation?)` SHALL return the agents of that installation that the caller may ask. Without an argument, it SHALL return every installation the caller can reach: the caller's own first, then each peer pinned in `hub.peers.json`, then each member node of its project's organisation (`node`), each with its cards or `offline`. That way an agent learns its peers' names from the tool rather than having to guess them.

#### Scenario: Listing a peer
- **WHEN** owen-ops calls `agents("bluefin")` while `bluefin` is connected, and `home` and `bluefin` allow each other
- **THEN** it receives one card for each bluefin agent that accepts `home/owen-ops`, and none for the others

#### Scenario: Every reachable installation
- **WHEN** owen-ops on `home`, which has pinned `bluefin` and `northwind`, calls `agents()` without an argument
- **THEN** it receives `home` with its own accepting agents first, then `bluefin` and `northwind`, each with its cards or `offline`

#### Scenario: Member nodes of the organisation
- **WHEN** a conversation of `caldora` on `laptop` calls `agents()`, and `server` is a member node of Bluefin that lets Bluefin's nodes open sessions in `shop`
- **THEN** it receives `laptop` first, then `server` with a card for `shop` and no card for a project that no rule opens to Bluefin or to a thing of `laptop`

### Requirement: Pinned peers are the installation's allow list at the hub
An installation connected to the hub SHALL send the hub, as its allow list, the installations pinned in its `hub.peers.json` and the nodes listed with it under the ids of its organisations (`node`), and nothing else. It SHALL send the list after every authentication, after every `/aven reload` that changes its pinned peers, and, at most once a minute, when its listed nodes change. Which agent of a pinned installation may ask which local agent SHALL stay with the agents' accept lists.

#### Scenario: Peer pinned on reload
- **WHEN** the operator of `bluefin` pins `home` in `hub.peers.json` and runs `/aven reload`
- **THEN** `bluefin` sends the hub a list that names `home`, and asks from `home/owen-ops` reach caldora's accept check

#### Scenario: Accept lists stay on the installation
- **WHEN** caldora accepts only `home/owen-ops`
- **THEN** the hub learns only that `bluefin` hears from `home`, and never an agent name from caldora's accept list

#### Scenario: A listed node
- **WHEN** the hub lists `vm` to `server` under Bluefin's id
- **THEN** `server`'s next allow list names `vm`, and says nothing of Bluefin, its people or its rules
