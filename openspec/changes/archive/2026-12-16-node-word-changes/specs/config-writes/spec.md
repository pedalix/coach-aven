## ADDED Requirements

### Requirement: Without an identity provider a change from afar is the asking node's word
In an organisation that names no identity provider, a person's change of another node's configuration SHALL be sent without a sign-in and decided as the asking node's: only a rule that names the organisation's nodes SHALL cover it, and the record SHALL name the node and whom it says asked. Where the organisation names a provider, the change SHALL be the proven person's. A session's ask SHALL change nothing on another node.

#### Scenario: No rule for the organisation's nodes
- **WHEN** Bluefin names no identity provider, and Owen on `laptop` asks to add `docs` to `server`
- **THEN** the ask is sent, `server` refuses it, and Owen reads that `server`'s rules decide and which rule its operators write

#### Scenario: A project added on the node's word
- **WHEN** Mira wrote on `server` the rule `nodes:bluefin change node`, and Owen on `laptop` asks to add `docs` to `server`
- **THEN** `server` adds `docs`, and its record holds one change from `laptop` under that rule, with Owen as `laptop` names him

#### Scenario: An organisation with a provider
- **WHEN** Bluefin names an identity provider, `server` has the rule `nodes:bluefin change node`, and Owen, not signed in, asks from `laptop`
- **THEN** nothing is sent, and Owen is told to sign in

#### Scenario: A borrowed name
- **WHEN** the ask from `laptop` names one of `server`'s operators as the person
- **THEN** `server` decides it as `laptop`'s word, and with no rule for Bluefin's nodes refuses it

#### Scenario: A rule of another node
- **WHEN** Owen, not signed in, asks from `laptop` to write a rule on `server`
- **THEN** nothing is sent

### Requirement: A proposal in another node's conversation is decided from there
An agent's proposal made in a conversation another node holds with its project SHALL be shown there with Apply and Dismiss. A press from that node SHALL be decided by the project's node as a change asked from it: its word where the organisation names no provider, the proven person's where it names one. A refusal SHALL say to the presser alone which rule would let it, and leave the card. The project's node's own people SHALL decide it as any proposal.

#### Scenario: Applied from the other node
- **WHEN** `shop`'s agent on `server` proposes in Owen's conversation from `laptop`, `server` has the rule `nodes:bluefin change node`, and Owen presses Apply in `laptop`'s chat
- **THEN** `server` makes the change, the card says it was applied, and `server`'s record holds it as `laptop`'s under that rule

#### Scenario: No rule yet
- **WHEN** Owen presses Apply and no rule of `server` lets Bluefin's nodes change `shop`
- **THEN** nothing changes, Owen alone reads the rule to ask `server`'s operators for, and the card still waits

#### Scenario: Decided on the project's node
- **WHEN** Mira, an operator of `server`, applies the same proposal on `server`'s page *Node*
- **THEN** the change is made as hers, and the card in Owen's conversation says so

#### Scenario: A third node's project
- **WHEN** the proposal is for a project of `vm`, which `server` does not decide, and Owen presses Apply from `laptop`
- **THEN** nothing is sent to `vm`, and Owen reads that one of `server`'s people sends it
