## MODIFIED Requirements

### Requirement: `aven org provider` names the organisation's provider

`aven org provider <organisation>` SHALL run only on the keeper. It SHALL refuse enabling a provider while owner assignments remain and name any missing provider field in one sentence. Otherwise it SHALL sign the next entry with `--issuer`, `--client`, `--operators` and optional `--groups-claim` and `--sign-in-hours`, or no provider under `--none`, then introduce itself again to every node listed with it.

#### Scenario: A provider named later

- **WHEN** `bluefin` has neither a provider nor assignments, and Mira runs `aven org provider bluefin` on `server` with
  `--issuer https://id.bluefin.example`, `--client aven-nodes` and `--operators aven-operators`
- **THEN** Bluefin's next entry names that provider, with `groupsClaim` `groups` and `signInHours` 12;
  its id, its nodes' admissions and the rules that name it stay as they were; and `aven login bluefin`
  signs a person in on `vm` once `vm` holds that entry

#### Scenario: A provider given in part

- **WHEN** Mira runs `aven org provider bluefin --issuer https://id.bluefin.example --client aven-nodes`
- **THEN** nothing is written, and the sentence names `operators` as missing

#### Scenario: Sign-ins under the old provider

- **WHEN** Mira names another issuer for `bluefin`, and `vm`, where Owen is signed in, takes the new
  entry
- **THEN** `vm` deletes Owen's sign-in there, still counts as a member node, and Owen signs in again
  with `aven login bluefin`

#### Scenario: No provider any more

- **WHEN** Mira runs `aven org provider bluefin --none` on `server`
- **THEN** Bluefin's next entry names no provider, each node that takes it deletes its sign-ins in
  `bluefin`, and `aven login bluefin` is refused there

#### Scenario: Naming a provider on another node

- **WHEN** Owen runs `aven org provider bluefin --none` on `laptop`, which does not keep Bluefin's key
- **THEN** nothing is written, and the sentence says that only the node that keeps Bluefin's key names
  its provider

#### Scenario: An owner still exists

- **WHEN** Mira tries to add an organisation provider while mini represents Owen
- **THEN** the command explains how to clear assignments and review person rules, and writes nothing

### Requirement: One envelope for every ask

Between nodes each ask SHALL travel in the existing sealed envelope with organisation id, sender's box key, id, deadline, whom it is for, session if any, verb, thing, edit or input, speaker and approver. Carry the person's provider proof when signed in. An eligible personal web ask SHALL instead carry a distinct owner marker and assignment generation. Other asks SHALL carry neither form of evidence.

#### Scenario: What the hub sees

- **WHEN** `vm` asks `server` anything
- **THEN** the hub sees the two names, the envelope id and its size, as for an agent message today

#### Scenario: Who spoke and who approved

- **WHEN** Mira's turn in Owen's session on `laptop` calls a tool of `server`, and Owen approved the call
- **THEN** the ask names Owen as the person, Mira as the speaker and Owen as the approver, and `server`
  records all three

#### Scenario: A session whose owner never signed in

- **WHEN** Sam's session on `server` asks `laptop`, and only Mira is signed in on `server`
- **THEN** the ask names Sam as a person of `server` and carries no proof, so `laptop` counts
  `server` as a member node by its admission but cannot prove Sam

#### Scenario: No web credential leaves mini

- **WHEN** Owen opens a private conversation on laptop through mini
- **THEN** laptop verifies the marker and generation against mini's signing key and its own current entry without receiving a browser token or a local OIDC subject

### Requirement: An ask names an organisation only when it crosses nodes

Local asks SHALL be decided locally and never sent. A remote ask SHALL use one shared organisation. A session uses its project's organisation or the node's own when omitted. Local and host project sessions SHALL make no organisation asks. A person uses a signed-in organisation, naming it with `--org` if ambiguous, or the selected organisation of a verified personal web request. Node-only exceptions retain their existing scope.

#### Scenario: A tool on the session's own node

- **WHEN** `server` lets the organisation's nodes call `orders`, and Sam's session on `server`
  calls `orders`
- **THEN** `server` decides at once by its own rules, which do not cover its own sessions, and
  nothing is sent

#### Scenario: Two organisations in common

- **WHEN** Owen on `laptop`, which holds `bluefin` and `harbor`, asks a node that holds both and
  names no organisation
- **THEN** nothing is sent, and Owen is asked to name one with `--org`

#### Scenario: A web user and an agent

- **WHEN** Owen uses mini to send a permitted web turn to a host on laptop under Bluefin
- **THEN** the human ask uses Bluefin and the resulting host session cannot make an organisation ask
