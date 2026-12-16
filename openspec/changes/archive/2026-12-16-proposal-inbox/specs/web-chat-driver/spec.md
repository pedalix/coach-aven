## MODIFIED Requirements

### Requirement: The page Node draws the node's picture

On a node whose rules are on, the web chat SHALL serve the page `/node`: the node's picture for the signed-in
viewer, drawn as its organisations, its projects with what each agent reaches and who reaches the project, the
node's tools and the rules in force. The page SHALL change nothing but a proposal its viewer decides there. For a
viewer the node's check refuses it SHALL answer 403 with the check's sentence and nothing of the picture.

#### Scenario: An operator opens the page

- **WHEN** Owen, an operator of `server`, opens `/node`
- **THEN** the page lists `bluefin` with its nodes, the project `shop` with its MCP entries and plugged tools, and
  under `shop` the rules that are on `shop` or on the node

#### Scenario: A removed node and an unset reference

- **WHEN** `bluefin` removed `oldbox`, and `shop`'s entry `tracker` names `${TRACKER_TOKEN}`, which is not set
- **THEN** the page shows `oldbox` struck through, and `tracker` with "not set: TRACKER_TOKEN"

#### Scenario: Somebody the check refuses

- **WHEN** Sam, whom no rule lets see the node, opens `/node`
- **THEN** the answer is 403, says he may not see the node and names `allow <who> see node`, and shows nothing
  of the picture: only the navigation every page of his has

#### Scenario: Rules are off

- **WHEN** `RULES` is unset on `laptop`
- **THEN** `/node` is answered as any page that does not exist

### Requirement: The node's picture is served as JSON

On a node whose rules are on, the web chat SHALL serve `/api/node` behind its own sign-in: the document the page
draws, as JSON, decided by the same check at each request; where the node writes its configuration, with what
waits for the viewer's decision as `waiting`. It SHALL answer 403 with the reason as `error` for a
viewer the check refuses, and 401 without a redirect for a request that carries no session.

#### Scenario: The page and the JSON are one picture

- **WHEN** Owen requests `/api/node`
- **THEN** the answer is the picture's document, with the schema number, the organisations, the inventory and the rules

#### Scenario: What waits, as data

- **WHEN** `server` writes its configuration, a proposal Owen could decide waits, and Owen requests `/api/node`
- **THEN** the document's `waiting` holds that proposal as its card shows it, and for Sam, who could not, it is empty

#### Scenario: Not signed in

- **WHEN** a request for `/api/node` carries no session
- **THEN** the answer is 401 as JSON, and no redirect to the login

## ADDED Requirements

### Requirement: The page Node lists what waits for its viewer

Where the node writes its configuration, the page `/node` SHALL show, above the picture, each proposal its viewer
could decide, as its card with Apply and Dismiss, whatever surface the proposal was made on. A press SHALL decide
it as a card's press does, mark the proposal's cards where they were posted, and show the page again. A viewer with
nothing to decide SHALL see no such section.

#### Scenario: A proposal made in Slack, decided on the page

- **WHEN** the agent of `shop` proposed `tracker` in a Slack thread on `server`, and Owen, an operator in its web
  chat, opens `/node` and presses Apply
- **THEN** `tracker` is plugged into `shop`, the card in the Slack thread says Owen applied it, and the page no
  longer lists the proposal

#### Scenario: Nothing to decide

- **WHEN** a viewer whom a rule lets see the node, and nothing more, opens `/node` while a proposal waits
- **THEN** the page shows the picture and no proposal
