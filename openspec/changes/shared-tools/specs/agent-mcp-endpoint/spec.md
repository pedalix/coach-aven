## ADDED Requirements

### Requirement: A project's tools at the project's path
The endpoint SHALL serve at `/mcp/<slug>`, behind its bearer and identity headers, an MCP server of the project `<slug>` to a person the rules let open a session with its agent, decided at each request. It SHALL check the bearer before anything that depends on `<slug>`. A request naming a person whom no project `<slug>` with a `tools` field accepts SHALL get 404 with no body. Where no project has a `tools` field, every `/mcp/<slug>` request SHALL get that 404 before the bearer is read.

#### Scenario: Owen's client
- **WHEN** `caldora` on `laptop` plugs in `notes` and `server/monitoring` and accepts `user:owen@bluefin.example`, and Owen's client sends the bearer and `x-mcp-user: owen@bluefin.example` to `/mcp/caldora`
- **THEN** the handshake is answered and the server lists `caldora`'s functions

#### Scenario: An unknown project and a refusal look the same
- **WHEN** Nora, whom `caldora` does not accept, connects to `/mcp/caldora`, and then to `/mcp/no-such-project`
- **THEN** both are answered 404 with no body, as a path the endpoint does not serve

#### Scenario: Acceptance withdrawn
- **WHEN** the operator removes `user:nora@bluefin.example` from `caldora`'s accept list and runs `/aven reload` while Nora's client is connected
- **THEN** her next request on `/mcp/caldora` is answered 404

#### Scenario: Identity missing
- **WHEN** a project of `laptop` has a `tools` field, and a request to `/mcp/caldora` carries the right bearer and no `x-mcp-user`
- **THEN** the handshake is answered and `tools/list` lists no function; a call gets the error saying the gateway sent no identity, whatever the slug, and nothing tells whether `caldora` exists

#### Scenario: Without the bearer
- **WHEN** a request without the bearer goes to `/mcp/caldora`, which has a `tools` field, and another to `/mcp/no-such-project`
- **THEN** both get the same answer, and nothing of `caldora` is read

#### Scenario: A client that holds the bearer
- **WHEN** the endpoint listens on 127.0.0.1 on Owen's own `laptop`, and his `.mcp.json` sends the bearer and `x-mcp-user: owen@bluefin.example`
- **THEN** it is served as through a gateway

#### Scenario: Today's installation
- **WHEN** the endpoint is on and no project has a `tools` field
- **THEN** requests to `/mcp/caldora` with no bearer, a wrong one, and the right one with and without `x-mcp-user` are each answered 404 with no body, and every other path answers byte for byte as today, `/mcp` with the agents' server

### Requirement: A person's own client opens one session per project
The requests of one person on one project's path SHALL be one session of that project, `mcp:<e-mail>:<slug>`, owned by that person, who is the speaker of each, and the node SHALL run no sandbox, conversation or turn for it.

#### Scenario: One session for two terminals
- **WHEN** Nora's client connects to `/mcp/caldora` on `laptop` from two terminals, and Owen, `laptop`'s operator, runs `/aven allow session:mcp:nora@bluefin.example:caldora call tool:notes for 1h`
- **THEN** her calls of `notes` from both terminals are covered by that rule until it ends, and no other person's client is

#### Scenario: Nothing kept but the record
- **WHEN** Nora's client connects to `/mcp/caldora` and calls one function
- **THEN** no sandbox starts and no chat is posted to; `state.json`, `queue.jsonl` and the usage records are unchanged, and the record holds an `open` line and a `call` line, each naming Nora as person and as speaker

#### Scenario: Never nobody's
- **WHEN** Owen runs `/aven allow session:mcp:nora@bluefin.example:caldora call tool:notes` with no end
- **THEN** the rule lasts thirty minutes, as for any session a person owns

### Requirement: A person's own client lists the project's plugged tools
The server at a project's path SHALL list the functions of each tool the project plugs in through its `tools` field, named `<tool>_<function>`: a tool of the node with the functions its server last listed, another node's with those of the kept answer. It SHALL serve nothing of `host`, `sources`, the project's `mcp` entries or a risky tool. A name two tools produce, or one outside `[A-Za-z0-9_-]{1,64}`, SHALL be listed for neither and its call refused.

#### Scenario: What Owen's agent sees
- **WHEN** `caldora` says `"tools": ["notes", "server/monitoring"]` and has a `sources` block and an `mcp` entry `tracker`, `notes`' server last listed `search`, and `server`'s kept answer lists `monitoring` with `error_rate`
- **THEN** Owen's client lists `notes_search` and `monitoring_error_rate`, and nothing of `host`, `sources` or `tracker`

#### Scenario: A neighbour's memory
- **WHEN** `ops` on `laptop` says `"tools": ["memory-caldora"]` and accepts Owen, and Owen's client lists the functions at `/mcp/ops`
- **THEN** it lists `memory-caldora_records` and `memory-caldora_record`, as for any tool of the node

#### Scenario: A risky tool is not listed
- **WHEN** `caldora` also plugs in `server/orders`, which `server`'s kept answer marks risky
- **THEN** no function of `orders` is listed

#### Scenario: One name from two tools
- **WHEN** `caldora` plugs in `notes`, with a function `index_add`, and `notes_index`, with a function `add`
- **THEN** `notes_index_add` is listed for neither, and a call of it is refused naming neither tool

### Requirement: A person's own client calls as any session of the project
A call on a project's path SHALL be decided, sent and recorded as a call by any session of the project, under the same rules, verbs and check: the session acts as its owner, the tool must be plugged in, the holder decides a call of another node's tool, and both nodes record it. The session's owner SHALL be none of the node's operators, whatever e-mail the headers name.

#### Scenario: A rule for the project's sessions
- **WHEN** `laptop` holds `project:caldora call tool:notes` and Nora's client calls `notes_search` on `/mcp/caldora`
- **THEN** `laptop` serves it and records one line: the session `mcp:nora@bluefin.example:caldora`, Nora as person and as speaker, `call`, `tool:notes`, `done` (`projectRuleTest`)

#### Scenario: Plugged is not allowed
- **WHEN** no rule of `laptop` covers Nora's session for `notes`
- **THEN** her call of `notes_search` is refused, and her client reads `not allowed` (`pluggedIsNotAllowedTest`, `noRuleNoCallTest`)

#### Scenario: The operator's own client
- **WHEN** `WEB_OPERATORS` names `owen@bluefin.example`, `caldora` accepts him, no rule covers `mcp:owen@bluefin.example` or `caldora`'s sessions for `notes`, and Owen, `laptop`'s operator, calls `notes_search` from his own client on `/mcp/caldora`
- **THEN** his client reads `not allowed`, and after `aven allow mcp:owen@bluefin.example call node` on `laptop` the same call is served (`pluggedIsNotAllowedTest`)

#### Scenario: Another node's tool
- **WHEN** `server` holds `project:laptop/caldora call tool:monitoring` and Owen's client calls `monitoring_error_rate` on `/mcp/caldora`
- **THEN** `laptop` sends one `call` ask naming the session `mcp:owen@bluefin.example:caldora` and Owen, `server` decides it, both nodes record it, and once Mira revokes that rule the next call reads `not allowed` (`missingToolTest`)

#### Scenario: Taken out
- **WHEN** `server/monitoring` is taken out of `caldora` and `/aven reload` runs, and Owen's client, which listed `monitoring_error_rate` before, calls it
- **THEN** the call is refused as not plugged in, and nothing is sent to `server` (`notPluggedInTest`)

### Requirement: A risky tool is refused to a person's own client
A call of a risky tool's function on a project's path SHALL be refused as not approved at once, asking nobody and sending nothing.

#### Scenario: No approval in a terminal
- **WHEN** `orders` is plugged into `caldora` and risky on `server`, and Owen's client calls `orders_refund` on `/mcp/caldora`
- **THEN** the client reads `not approved`, no chat shows an approval, and nothing is sent to `server`

#### Scenario: A grant does not make it callable
- **WHEN** `server` holds `session:laptop/mcp:owen@bluefin.example:caldora call tool:orders until 16:00` and Owen's client calls `orders_refund` at 15:00
- **THEN** the call is refused as not approved

### Requirement: The owner's sign-in counts by its proven e-mail
The owner of a session at a project's path SHALL count as a member of the project's organisation only where the endpoint listens on a loopback address and exactly one person signed the node in at its command line, with a proof that names, lower-cased, the e-mail the endpoint names (`organisation`: *The machine's own chat is the machine's user*); a sign-in made from a chat SHALL NOT count for it. Otherwise the session's asks SHALL name the owner as a person of this node.

#### Scenario: An owner with no sign-in
- **WHEN** Nora's client calls `monitoring_error_rate` on `/mcp/caldora` on `laptop`, and no sign-in on `laptop` proves `nora@bluefin.example`
- **THEN** the ask names Nora as a person of `laptop`, so on `server` a rule for Bluefin's nodes or for `caldora`'s sessions can cover it, and a rule for a group cannot

#### Scenario: An owner who never signed in
- **WHEN** `server` opens `monitoring` to Bluefin's staff only, `laptop`'s endpoint listens on 127.0.0.1, the command-line sign-in that joined `laptop` to Bluefin has ended while Sam's chat sign-in there is in force, and Owen's client calls `monitoring_error_rate` on `/mcp/caldora`
- **THEN** his client reads `not allowed`, and that Owen is not signed in to Bluefin on `laptop`: `aven login bluefin` at `laptop`'s command line

#### Scenario: An owner signed in at the command line
- **WHEN** Owen, and nobody else, signed `laptop` in with `aven login bluefin`, `laptop`'s endpoint listens on 127.0.0.1, his client names `owen@bluefin.example`, and `server` opens `monitoring` to Bluefin's staff
- **THEN** the ask carries the proof of that sign-in, and `server` serves the call when that proof shows Owen in `staff` (`newMachineTest`)

#### Scenario: A chat sign-in stays with the chat
- **WHEN** Mira signed in on `server` from its Slack with `/aven login bluefin`, and a request through `server`'s gateway to `/mcp/shop` names `x-mcp-user: mira@bluefin.example`
- **THEN** the session's asks name its owner as a person of `server`, `mcp:mira@bluefin.example`, whom no proof names whatever sign-in's proof they carry, so a rule for Bluefin's staff on `laptop` does not cover them

## MODIFIED Requirements

### Requirement: Only the gateway may call the endpoint
Every request to `/mcp`, and to `/mcp/<slug>` while some project of the registry has a `tools` field, SHALL carry the configured bearer token. Such a request without it, or with another value, SHALL be answered 401 with no body and SHALL start nothing.

#### Scenario: Wrong bearer
- **WHEN** a request to `/mcp` arrives with no `Authorization` header, or with a wrong token
- **THEN** the answer is 401 without a body and no task is created
