## ADDED Requirements

### Requirement: The page Node draws the node's picture

On a node whose rules are on, the web chat SHALL serve the page `/node`: the node's picture for the signed-in
viewer, drawn as its organisations, its projects with what each agent reaches and who reaches the project, the
node's tools and the rules in force. The page SHALL change nothing. For a viewer the node's check refuses it SHALL
answer 403 with the check's sentence and nothing of the picture.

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
draws, as JSON, decided by the same check at each request. It SHALL answer 403 with the reason as `error` for a
viewer the check refuses, and 401 without a redirect for a request that carries no session.

#### Scenario: The page and the JSON are one picture

- **WHEN** Owen requests `/api/node`
- **THEN** the answer is the picture's document, with the schema number, the organisations, the inventory and the rules

#### Scenario: Not signed in

- **WHEN** a request for `/api/node` carries no session
- **THEN** the answer is 401 as JSON, and no redirect to the login

## MODIFIED Requirements

### Requirement: The navigation offers joining to operators and signing in to the viewer
The navigation SHALL offer "Add organisation" and the link "Node" to the node's named operators on a node whose rules are on, and to nobody else. Beside an organisation whose entry names an identity provider and in which the viewer holds no sign-in in force, it SHALL offer that viewer "Sign in".

#### Scenario: An operator
- **WHEN** Owen, an operator of `server`, opens its web chat
- **THEN** the navigation ends with the link "Node" and then "Add organisation"

#### Scenario: Somebody else
- **WHEN** Sam, who is not an operator of `server`, opens its web chat
- **THEN** he sees the organisations and their rooms, and neither "Node" nor "Add organisation"

#### Scenario: Not signed in there
- **WHEN** Sam holds no sign-in in `bluefin`, or his ended, and Owen is signed in there
- **THEN** `bluefin`'s heading offers Sam "Sign in", and offers Owen nothing

#### Scenario: An organisation without a provider
- **WHEN** `server` holds `harbor`, whose entry names no identity provider
- **THEN** `harbor`'s heading offers nobody "Sign in"

#### Scenario: Rules are off
- **WHEN** `RULES` is unset on `laptop`
- **THEN** its navigation shows neither button and no link "Node", and its pages are byte for byte what they were
