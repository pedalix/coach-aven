# Design

## Context

See proposal.md for why. What the code does today, and what this block builds on:

- **The tools a session has.** A project's `mcp` entries (`McpServerSpec` in `src/projects.ts`: a command or a
  URL with headers, or a gateway route with `auth: "gateway-m2m"` and an `oauth` object) are resolved by
  `buildMcpServers` (`src/mcp.ts`) and written by `seedMcpConfig` (`src/project.ts`) into
  `/root/.mcp-config.json` in the sandbox, every turn. Resolved header values and gateway tokens
  (`/root/.aven/gw-token-<name>`) are files the agent can read. The sandbox calls them directly: the bot never
  sees those calls (`session-authority` D8).
- **The tools the bot serves.** `createHostRouter(d).routesFor(caller, project)` (`src/hostrouter.ts`) gives a
  session its in-process servers, `host` and `sources`; `registerHostServers` (`src/claudeSession.ts`) sends
  them with `sdkMcpServers`, and each route's `timeoutMs` becomes the CLI's timeout for that server. A route is
  `{name, timeoutMs?, handle(message)}`; `mcpServer(name, tools)` (`src/hosttools.ts`) answers the handshake,
  the list and the calls. `daemonRoute` already answers the handshake and the list locally and forwards
  `tools/call` elsewhere: the precedent for a tool held somewhere else.
- **The bot as an MCP client.** `agent-inventory`'s `src/mcpprobe.ts` does `initialize`,
  `notifications/initialized` and `tools/list` over streamable HTTP with headers resolved as `buildMcpServers`
  resolves them and a gateway token from `oauthMint`, held in memory. `src/gwtoken.ts` mints and caches.
- **`session-authority`** gives the check (`allowed`, `src/rules.ts`), the rules and their text form, `allow`
  and `revoke`, the record, and the seam at `sessionFor` (its D6): every `tools/call` on a route passes
  `beforeAsking` (the speaker may write; the tool is plugged in; a risky call was approved) and then the
  check. Risky calls wait for an approval on the session's conversation (its D7). `RULES=1` is the package's
  one rollout flag.
- **`node-login`** gives the link (`src/messaging/link.ts`): one envelope per ask, `do` and `done`, the
  receiver's order (envelope, deadline, seen id, organisation, proof, the thing is here and the session is on
  the sender, then the check, the act, the record), answers `ok` or `refused: not a member | not allowed |
  too large`, `no answer` at the deadline, no retry, 256 KiB, a two-minute deadline for a `do`. A name keeps
  the key it was first proved with, so `server/monitoring` keeps meaning the machine first proved as `server`.
  It also gives the question a member node may put before it asks, what do you open to my node, answered
  from the rules with no rule of its own (its D14).
- **`organisation-membership`** gives the proof, the person (a verified e-mail) and the groups, and a
  project's `organisation` field. It keeps a chat person's sign-in only when its proof names the e-mail the chat
  reports for them (its D9), and keeps a command-line sign-in with its proven e-mail (its D4). The one local person
  of the machine's own chat counts as whoever signed the node in at its command line, when exactly one did (its D13).
- **The people's endpoint** (`agent-mcp-endpoint`, `src/messaging/endpoint.ts`). `handleEndpoint` answers `GET
  /health`, then the one path `/mcp` (`MCP_PATH`, `src/mcphttp.ts`), and 404 with no body for every other path. At
  `/mcp` it checks the bearer (`gate`), reads the person from `x-mcp-user` and `x-mcp-groups` (`personOf`) and
  serves the agents' server, built per request by `mcpServer` (`src/hosttools.ts`): stateless, no MCP session.
  `session-authority` makes its acceptance an `open` on `project:<p>` by `mcp:<e-mail>`, from `messaging.accept` or
  a written rule. The sources daemon already routes `/mcp/<slug>` behind one bearer (`handleDaemonHttp`,
  `src/sources/daemon.ts`).

## Goals / Non-Goals

**Goals:** a tool's credential lives on one node; any member node's sessions call it there; the holder
decides each call by rules its owner wrote; every call that leaves a node is one ask and leaves one line in
each node's record; a node without a `tools` field and without a `call` rule on a memory behaves byte for byte as
today. A person's own client (their
coding agent in a terminal) reaches a project's plugged tools at one address per project, each call decided as any
session's.

**Non-Goals:** checking per call what the sandbox calls directly (the project's `mcp` entries stay as they
are); a command (stdio) server run by the bot; rights per function of a server; streaming or progress;
cancelling a sent call; calls longer than the link's deadline or larger than its 256 KiB; the edit that
plugs a tool in and the chat's "add this tool" (`chat-write-path`); putting a credential's value on a node
(`chat-write-path`); an approval for a call made in a person's own client; serving `host`, `sources` or a
project's `mcp` entries to it.

## Decisions

**D1. The unit is one MCP server, named once on its node.** `tool:<name>` names it in a rule, in a project's
`tools` field, in the catalogue and in the record; `risky` marks it. What the server lists inside it are its
**functions**. *Rejected:* rights per function: three units where one does, rules that list function names
that change with the server's release, and MCP's own read-only hints are not to be trusted from another
node. A holder who needs a read-only part and a writing part defines two tools, two routes of its gateway.

**D2. A node's tools are a top-level `tools` list in the registry, HTTP only.** Each entry is a name, a `url`,
and either `headers` (`${NAME}` references, resolved on the bot's machine by one function from its
environment, as `resolveEnvRefs` does; `config-writes` adds `${secret:NAME}`, a tool's own secret, to that
function) or an `oauth` object, minted with the installation's pair
(`GATEWAY_OAUTH_ID/_SECRET`); `risky` defaults to false. `config-writes` may also write a new definition
into the list from the chat; this block reads the list as it loads.
The bot calls the server from its own host; tokens stay in `createTokenCache` in memory; a result is passed
through a redaction of the tool's own resolved values before it leaves the bot (any match becomes
`[redacted]`). A tool whose `oauth` request (token address, scope, audience, resource) equals a project's
`gateway-m2m` entry's on the installation's pair fails the load: that project's sandbox holds the same token every
turn, and the tool's server would take it without the bot's check (`toolTokensInSandboxes`). For a definition an ask wrote (`config-writes`, whose check sees only a literal address), the call
also refuses to connect when the host name resolves to a loopback, link-local or private address; a definition an
operator wrote by hand may point anywhere. *Rejected:* making a project's `mcp` entry the holder's tool: an entry belongs to a project,
and its credential is in that project's sandbox, where this block wants none. *Rejected:* stdio servers run by the
bot: the bot process runs deterministic code only, and a command it starts runs outside every sandbox.

**D3. A project plugs tools in with a `tools` field; the bot serves each one.** `"tools": ["notes",
"server/monitoring"]`. `routesFor` adds one route per name, named after the tool, after `host` and
`sources`. Its handshake and `tools/list` are answered locally: for the node's own tool from the functions
its server last listed (asked at start, at reload, and while the bot has none), for another node's from the
kept catalogue answer. Its `tools/call` passes `session-authority`'s seam and then goes to the server (own
tool) or the link (another node's). The sandbox's MCP configuration does not change. The load refuses a
name collision with `mcp` entries, `host`, `sources` or another plugged tool, and another node's tool in a
project with no `organisation`. *Rejected:* a URL entry in the sandbox pointing at the holder: the sandbox
would need a credential, which must not leave its holder, and the call would not pass the bot, so no node
could check it per session. *Rejected:* one server for all plugged tools: function names collide, and a rule
names one tool.

**D4. Plugging in writes no rule.** The model's `pluggedIsNotAllowedTest`: a colleague's session does not get
the laptop owner's tools until a rule says so. `session-authority`'s D2 derives `project:<p> call
tool:<name>` for the tools plugged in today (`mcp` entries, `host`, `sources`); the `tools` field is not one
of its sources. An operator who wants every session of a project to have a tool writes
`project:<p> call tool:<name>` once. *Rejected:* deriving that rule: it is the whole project again, which
is what a per-session check is for.

**D5. Opening a tool is `allow`, and the who says how much the holder trusts.** No new command. For a tool:

| Who | What the holder relies on |
|---|---|
| `<org>:group:<g>`, `<org>:<e-mail>` | the owner's own sign-in on the calling node, proved in the ask. A session whose owner has no sign-in there is not covered. |
| `nodes:<org>` | the calling node's word about who asks and what was approved (R5). For reading. |
| `project:<node>/<slug>` | the calling node's word that the session is in that project. Covers its routines. |
| `session:<node>/<id>` | one session, a grant, at most four hours (`session-authority`). |

A careful holder opens a risky tool to a group, or to one session by a grant, never to `nodes:`.
`context:` covers no tool (`operatorEntersTest`): a tool belongs to the node.

**D6. The catalogue is `node`'s question, with the tools in its answer.** `node` defines the one question a
member node may put before it asks: what do you open to my node in this organisation (its D14; it travels as
`agents` and `cards`, sealed by the link's sending side as every envelope to a member node, after the link's
checks, with no check and no line in the record). This block adds the
tools: each one on which, or on whose node, a `call` rule in force names that organisation or a thing of the
asking node, with its name, the risky mark and the functions, and no rule. A `call` rule shows its tool to
the nodes it opens it to; it shows nothing else. *Rejected:* an ask of its own, a `see` on the holder's node
that the check lets through without a rule (the first draft: the one ask that was not checked). *Rejected:*
a `see` rule per opened tool: two rules for one opening, and the second forgotten. *Rejected:* the hub's
listing: the hub would read tool names, and a listing is seen by nodes that are not member nodes yet.
*Rejected:* listing functions with a `call` ask per session start: a round trip before every session, and a
holder that is away stalls it.

**D7. A node asks when it needs the answer, and keeps it in `catalogue.json`.** It asks a holder before a
change plugs in one of its tools (`config-writes` reads that answer for the model's `available` and owns the
refusal), at start and at `/aven reload` while a project plugs in one of its tools, and for
`aven inventory --org`, in the same round as the picture. No timer. The file sits beside `state.json`: `{"<node>": {"<org id>": {"at", "tools": [{"name", "risky",
"functions": [{"name", "description", "inputSchema"}]}]}}}`. It is a cache: deleting it loses only the
functions shown until the next answer. *Rejected:* `state.json`: rewritten at every binding change, and
schemas weigh tens of KiB. *Rejected:* checking the catalogue when the registry loads: a holder that is away
would break a reload. So a hand edit that plugs in a tool nobody opened loads; the inventory shows it as not
open, and its calls are refused by the holder.

**D8. A call is one `call` ask, its input inside the ask.** The calling side, in order: `session-authority`'s
seam (the speaker may write, or nobody speaks in nobody's session; plugged; a risky call approved, waiting
up to its ten minutes); then the link (a member node, one of its sign-ins in force, `node`'s envelope with
the owner's proof); then wait until the deadline. The check itself is not run on the calling node: the
thing is not there. The ask is `{act: "call", on: "tool:server/monitoring", session, person, input:
{function, arguments}}`; `done ok` carries the MCP `tools/call` result unchanged (`content`, `isError`). The
route's `timeoutMs` is the deadline plus ten seconds, plus the approval wait for a risky tool. Claude Code's
`notifications/cancelled` is ignored: a sent call runs to its answer, which is then dropped. *Rejected:* the
arguments in `edit`: an edit is what a `change` asks for. *Rejected:* streaming and progress: the link
carries one answer.

**D9. The holder runs the call under the ask's deadline.** After the receiver's order and the check (`call`
on `tool:<name>`), the bot calls the server through `src/mcpprobe.ts` with its own credential, with a time
limit ending five seconds before the deadline. A server's error, an HTTP failure or that time limit become
`ok` with `isError: true` and a short reason (the status, never the server's body). A result over 256 KiB is
`too large`. The holder's own sessions call its tools the same way, without the link.

**D10. Errors the agent reads.** One tool error text per reason, built in `src/nodetools.ts`:

| Where it stops | The agent reads |
|---|---|
| the tool is not plugged in (a reload took it out) | not plugged in |
| the approval was refused or timed out, or the bot restarted before it (`session-authority`); the holder holds the tool risky and the ask named no approver | not approved |
| the holder's check, or a tool the holder no longer has | not allowed |
| the same, and the session's owner has no sign-in in the organisation on this node | not allowed; `<owner>` is not signed in to `<org>` on this node: `/aven login <org>` (for a session at a project's path, `aven login <org>` at the node's command line, D18) |
| the holder is no member node, or does not count the sender as one | not a member |
| every sign-in of this node in the organisation ended | this node's sign-in in `<org>` has ended |
| no `done` by the deadline | no answer |
| input or result over 256 KiB | too large |
| the bot restarted after the call was sent | outcome unknown; not sent again |

**D11. Risky is in the holder's definition and travels in the catalogue.** The route of another node's tool
is risky when the kept answer says so, and `session-authority`'s seam holds the call for an approval, which
shows the tool, the function and the arguments as they will be sent. The ask
names who approved (`node`'s envelope), and the holder refuses a risky call that names nobody (`not approved`);
on that answer the calling node asks the holder again what it opens. So a tool marked risky after other nodes
kept their answer costs one refused call. Whether a named approval was given the holder cannot see (R5,
`riskyCallNamesItsApproverTest`); D5 says what a careful holder does.

**D12. Both records, no content.** The calling node writes `session-authority`'s record line for the call it
sent (`via: session`, the speaker, the approver, the holder's answer or `no answer`); the holder writes the
line for the ask it decided (`via: link`, the rule that allowed it). The ask carries the speaker and the
approver, so the holder's line has both, as the calling node named them. A routine's call has no person on either side. Neither line
holds the function's arguments or its result.

**D13. Rollout: bucket 2, no flag of its own.** Every path of this block starts from an act of a person: a
node's operator writes a `tools` field, and a tool's owner writes a `call` rule. Without both, nothing runs (no
route, no question to another node, no file), except that a `call` rule on a project's memory, `memory-<slug>`,
opens it to whom it names (D19). The `tools` fields load only with `RULES=1`: the per-call
check they rely on is `session-authority`'s, and a node that holds an organisation already has it. The people's
endpoint serves a project's path only for a project with a `tools` field (D14), so with the endpoint off, or where
no project of the registry has a `tools` field, it answers byte for byte as today.

**D14. A person's own client reaches a project at `/mcp/<slug>` of the people's endpoint.** The same listener,
bearer and identity headers; `/mcp` stays the agents' server. `handleEndpoint` gains one branch before today's 404,
for `/mcp/<slug>` with the slug pattern of the sources daemon's, taken only while some project of the registry has a
`tools` field; otherwise every path but `/health` and `/mcp` answers 404 before the bearer is read, as today. In the
branch the bearer comes first, before anything that depends on the slug, so a request without it learns nothing of
which projects exist. Then a request that names no usable person is answered with an empty function list, and a
call with the error naming the missing identity, whatever the slug. Otherwise every request is admitted afresh,
stateless as the endpoint is: an `open` on `project:<slug>` by `mcp:<e-mail>` with the header's groups, the
acceptance `session-authority` gives a task. The handshake's admission is the session's `open` ask; at a later
request the admission is part of the session's own check before it asks (`session-authority`), not an ask of its
own, and only a refusal is recorded, as a refused `open`. A project that does not exist, does not accept the person
or has no `tools` field answers 404 with no body, as a path the endpoint does not serve: the three look alike, as
`agents` and `send_message` make an unknown and an unaccepted agent look today, and a withdrawn acceptance shows at
the next request. The per-sender cap counts tasks; this session starts none (Risks: [No cap on calls]).
*Rejected:* a second listener with its own port and bearer: a second setting and a second door. The gateway's route
names the exact path `/mcp` today (`docs/runtime-config.md`), so each project's path is one more target,
`mcp: { host: "http://<bot-host>:<port>/mcp/<slug>" }`, whose functions clients see as `<target>_<tool>_<function>`.
On a person's own machine, with the listener on loopback, their client holds the bearer and sets `x-mcp-user`
itself: it stands where *Only the gateway may call the endpoint* puts the gateway, and a node others use keeps a
gateway in front. *Rejected:* the project in a header or a tool argument at `/mcp`: the agents' server would
change, and one address could not stand for one project in a client's configuration.

**D15. The connection is a session, kept nowhere but in the record.** Its id is `mcp:<e-mail>:<slug>`, the e-mail
lower-cased, in the style of `cmd:<user>:<slug>` and `dm:<conv>:<slug>` (`session-authority`'s Context): a rule names
it `session:mcp:nora@bluefin.example:caldora`, another node `session:laptop/mcp:nora@bluefin.example:caldora`. The
endpoint's e-mail holds no `:` or `/` (`EMAIL_RE`, `src/messaging/protocol.ts`), so the id parses one way; `mcp` is
no chat driver's name, so `splitTeam` reads no surface or tenant in it, and `slugOfBase` reads its slug
(`src/teamkeys.ts`). Its owner is `mcp:<e-mail>`, read from the id: `Facts.sessionOwner` answers it for an `mcp:`
id that has no `ChatRecord`, never "nobody's", so a rule for this session ends within four hours like any owned
session's. Every request's speaker is the owner. The owner is never one of the node's operators, whatever e-mail
the headers name (`Facts.operator` answers no `mcp:` person), so on one's own machine one line opens the node's
tools to one's own client: `aven allow mcp:<e-mail> call node`. No sandbox, `claude` process, conversation, prompt,
project memory, queue line or usage record: no turn runs. One person's two terminals on one project are one
session. The record holds the handshake as the session's `open`, each call as its `call`, each refused admission as
a refused `open` (D14). `shared-sessions` (*A session on a person's own machine is a session of their node*) says
that nobody watches, writes into or approves for this session: the node runs no conversation for it, so there is
nothing of it to show. *Rejected:* a `ChatRecord` per connection in `state.json`: a binding with no conversation to
resume, where the id already names the owner and the project. *Rejected:* a session per client process: the
endpoint is stateless and cannot tell two terminals apart, and a grant would not outlast a reconnect.

**D16. One server per project lists `<tool>_<function>`.** The server at `/mcp/<slug>` lists, for each tool of the
project's `tools` field that is not risky, the functions D3 serves the project's sessions: a tool of the node with
those its server last listed, another node's with those of the kept answer (D7). Each is named
`<tool>_<function>`, as the gateway's `prefixMode: always` names the agents' tools (`docs/runtime-config.md`). A
call's name is looked up among the names built for the list, never split at `_`, and the lookup also knows the
risky tools' names (D17). A name two tools would both produce, or one outside MCP's tool-name form
`[A-Za-z0-9_-]{1,64}`, is listed for neither, and a call of it is refused naming neither tool: function names come
from another node's server (R5), so a holder's new answer can neither take over a name the client listed for
another tool nor hide one, and a malformed name cannot make the client reject the whole list. Not served: `host` (an
agent's task messages, which the person has at `/mcp` in their own form), `sources` (the project's archive, which an
accepted person today reads only through the agent's answer) and the project's `mcp` entries (they run in the
sandbox with their credentials, and the bot never calls them, `session-authority` D8). `propose_change` is a `host`
tool (`chat-write-path`), so it is not served here either: from a person's own client a change is typed at the
command line (`aven add …`, `aven plug …`), or asked in a conversation the node runs. *Rejected:* one address per
tool (`/mcp/<slug>/<tool>`): a person's configuration would list every tool, and plugging one in would need an edit
on every machine that uses the project. *Rejected:* the functions under their own names: two tools of one project
may each have a `search`.

**D17. A call is any session's call; a risky one is refused.** A `tools/call` on `/mcp/<slug>` passes
`session-authority`'s seam with the session of D15 (the speaker, its owner, may write; the tool is plugged in; the
check as `call` on `tool:<name>` in the owner's name), then goes to the tool's server (D9's path for the node's own
tool) or as one `call` ask through the link (D8). D10's texts reach the client as the tool's error. A tool a reload
took out is refused `not plugged in`, though the client may still list it from an earlier `tools/list`. A risky
tool is not listed, and a call of one of its functions is refused `not approved` at once, nothing sent:
`session-authority` refuses a risky call in a session with no conversation, and an approval is shown only in a
conversation the node runs. So no grant makes a risky tool callable from a person's own client. *Rejected:* an
approval card in the node's chat for a call made in a terminal the approver cannot see: the approver would judge
arguments out of a context they cannot read, for a session no conversation shows.

**D18. The owner counts in an organisation only on the machine's own endpoint.** The endpoint's person is a person
of the node. Their membership counts, here and for another node's tool, only where the endpoint listens on a
loopback address and exactly one person signed the node in at its command line, with a proof that names,
lower-cased, the e-mail the endpoint names: the answer `organisation` gives the machine's own chat (*The machine's
own chat is the machine's user*, its D13), on the same trust, the node's own word about its own machine. A sign-in
made from a chat never counts for it, even one whose proof names that e-mail: it stays with the chat identity that
made it (`organisation` D9). Otherwise the session's asks name the owner as a person of the node, as for Nora in
*An owner with no sign-in*. Where signing in could help (the endpoint listens on loopback and no sign-in made at
the node's command line is in force), D10's hint names `aven login <org>` at the node's command line: an endpoint person
may have no chat on the node. The groups of `x-mcp-groups` stay the endpoint's (`mcp:group:<g>`). *Rejected:* any
kept sign-in whose proof names the e-mail: the headers are the bearer holder's word, checked by no provider of the
organisation, so whoever holds the bearer, a gateway or a process that has it, could carry a chat person's proof to
other nodes.
*Rejected:* the header's groups as the organisation's: they are the installation's gateway's word, not the
organisation's provider's, and no other node could check them.

**D19. A project's memory is one more tool of the node.** Reading another project's memory needs no new verb,
thing or path. The bot holds, for each project of its node, the tool `memory-<slug>`: two functions over the
host's copy of the project's records (`memory/<slug>/`, which `company-brain` mirrors after every turn) and its
index (`brain/<slug>/index.json`): `records` lists them (name, kind, status, ticket, provenance, last change) and
`record` returns one with its index line. It is in-process, has no credential and is never risky. It belongs to its
project's organisation, not to the node at large, so `reaches` keeps one organisation's memory from another's, and
no list given to another organisation names it; it is still no part of the context, so a rule on a context opens
none (D5). A session of the same node whose project is of no organisation speaks in no organisation's name: a rule
may let it in, as a project of none may plug the memory; from another node only the memory's own organisation's
word reaches it. The model has no thing a tool belongs to, so the check carries this as clauses of its own, each
with a test that fails without it. Everything else
is what this change already says of a node's tool: a project plugs it in by name, nothing is open until a `call`
rule covers the asker, another node plugs `<node>/memory-<slug>` and the holder decides each call, both nodes
record, the picture shows it, and a person's own client lists it at the project's path. The name stays inside the
alphabet of a tool's name because it is the name of the MCP server the agent sees; the prefix is kept for the bot,
as `host` and `sources` are. *Rejected:* `see project:<slug>` as the rule, with a `project` argument on
`brain_history`. `see` is derived today for whoever may read along in the project's conversations, so on the day
`RULES=1` is set a memory would be open to people nobody decided about. *Rejected:* returning the logged answers
too. They quote what people asked in the project's conversations; another project's agent needs the record and how
far it can be trusted. *Not replaced:* asking the project's agent (agent messaging) stays the way when judgement is
needed; reading is for what is already written down.

## New words

- **catalogue**: what a node's member nodes open to it, as it kept their answers to `node`'s question.
  `directory` (the hub's) and `listing` (a node's at the hub) are other things.
- **holder**: the node that has a tool: its definition, its credential and the rules on it.
- **function**: one callable inside a tool. MCP calls it a "tool"; here a tool is the server (D1), and a rule
  names the server.
- **a person's own client**: an MCP client a person runs themselves, such as a coding agent in a terminal,
  connected to a **project's path**, `/mcp/<slug>` of the people's endpoint (D14). The client is no session of the
  node; its connection to a project's path is one, with no conversation (D15, `shared-sessions`).

## Model

| Model | Requirement |
|---|---|
| `available` (its second half: what the holder's rules open to the project's organisation); `newMachineTest` | A holder answers what it opens to a member node; A node keeps what its member nodes open to it. `fits(AddTool)` and `addNeedsAnOpenToolTest` are `config-writes`' |
| `deliver` of a `Call`; invariant 1 `nothingWithoutARule`; `missingToolTest`, `grantForAnotherNodeTest`, `notAMemberTest` | The holder decides and runs the call |
| invariant 7 `sessionActsAsOwner`; observation `aCallCrossedNodes`; `newMachineTest` | A call of another node's tool is one ask |
| invariant 8 `onlyWhatIsPlugged`; `notPluggedInTest` | A call of another node's tool is one ask; A failed call is a tool error |
| invariant 8 `riskyWasApproved`, `onlySpeakersCause` | Risky is the holder's word |
| invariant 4 `onceAndReallySent` | A call keeps to the link's limits |
| invariant 6 `organisationsDoNotMix`; `otherOrganisationTest` | A holder answers what it opens to a member node; The holder decides and runs the call |
| `pluggedIsNotAllowedTest`, `nodesRuleIsForOtherNodesTest` | Plugging a tool in writes no rule |
| `operatorEntersTest` (the laptop's tool is no part of its context) | Nothing is open until its owner writes a rule |
| `routineTest` | Both nodes record the call |
| `holder` (a tool belongs to a node) | A node defines its tools once; The credential stays with its holder |
| invariant 7 `sessionActsAsOwner`; `projectRuleTest`, `noRuleNoCallTest`, `pluggedIsNotAllowedTest` | A person's own client calls as any session of the project (with *The operator's own client*) |
| invariant 8 `onlyWhatIsPlugged`; `notPluggedInTest` | A person's own client calls as any session of the project (*Taken out*) |
| `missingToolTest` | A person's own client calls as any session of the project (*Another node's tool*) |
| invariant 8 `riskyWasApproved` | A risky tool is refused to a person's own client |
| `newMachineTest` (the one command-line sign-in counts for the machine's own person) | The owner's sign-in counts by its proven e-mail |

Not in the model: the question (`available` reads the holder's rules directly), functions, sizes,
deadlines and restarts, and the hint that signing in could help. A session opened from a person's own client is
one of the model's sessions, an owner and a project that asks; the project's path, the functions it lists, the
id form and which sign-in counts for an endpoint person (the model's person is who they are; the headers and the
loopback listener are not modelled) are not. A project's memory is one of the model's tools; that it belongs to its
project's organisation, which no tool of the model does, is not modelled.

## Risks / Trade-offs

- **[R5] A member node that lies about who asks.** A `nodes:` or `project:` rule trusts the calling node's
  word about the session and about the approval. → D5's table goes into `docs/security.md`, with the
  advice for risky tools.
- **[Stale risky mark] A tool marked risky after other nodes kept their answer.** Their next call names no
  approver, is refused `not approved`, and makes the calling node ask again what the holder opens. → One
  refused call per node; the holder's rules still decide every call.
- **[Upstream text] Function descriptions and results are another node's text in the agent's context.** →
  The same trust as any MCP server a project plugs in today; the inventory names the holder of each tool.
- **[Upstream text outside the sandbox] At a project's path, another node's function descriptions, schemas and
  results reach the person's own client**, a coding agent that runs with the person's own rights, outside any
  sandbox. → Only tools the project plugs in are listed; the inventory names each one's holder;
  `docs/agent-messaging.md` and `docs/security.md` say to connect a project whose tools' holders one trusts as one
  trusts a local MCP server.
- **[Two minutes] A slow tool times out.** → `no answer`, and the holder still records what it ran. A tool
  that needs longer is out of scope; say so in the docs.
- **[No cancel] A person stops a turn while a call is out.** → The call completes on the holder and is
  recorded; its answer is dropped.
- **[A holder away] Sessions see the functions of the last answer.** → The inventory shows its time; every
  call is decided afresh by the holder.
- **[Direct calls] A person the project accepts for tasks now also calls its tools from their own client**, every
  plugged tool a rule lets the project's sessions call, without the agent in between. → Only where the project has
  a `tools` field; risky tools are never served there (D17); a rule for the project's sessions is the operator's
  word that every session of the project may call the tool, and this session is one. `docs/agent-messaging.md`
  says so where it says what accepting a person gives.
- **[No cap on calls] An accepted person calls the project's tools as often as the holders answer**: the per-sender
  cap counts tasks, and this session starts none (D14). → The holders' rules and both records; the operator
  withdraws the acceptance.
- **[The bearer names anybody] Whoever holds the endpoint's bearer names any person**, as today, and now also
  reaches what that person's session may call. → The gateway is the bearer's only holder, as `docs/security.md` says
  today; on a person's own machine the listener stays on loopback and the bearer is theirs, and only there does the
  machine's own sign-in count for the person named (D18). `docs/security.md` adds this.

## Migration Plan

1. Land behind nothing: without a `tools` field and a `call` rule on a project's memory nothing of this block runs
   (`Without tools nothing changes`).
2. Canary between two installations of one operator, both holding one organisation, with `RULES=1`: one
   defines a read-only tool and opens it to the organisation's group; the other plugs it into one project.
   The canary proves the credential is only on the holder (look into the caller's sandbox), a call by a
   signed-in owner is served, a call by an owner without a sign-in is refused, a `revoke` stops the next
   call, and both records hold one line per call. Then a risky tool opened to one session by a grant. Then, on
   the operator's own machine with the people's endpoint on loopback, a `.mcp.json` in a project's checkout that
   names `/mcp/<slug>`, and `aven allow mcp:<e-mail> call node` (D15): the client lists the project's functions; a
   call of the node's own tool is refused before that line and served after it, and one of the other
   installation's is served; a risky one is refused `not approved`; and the record holds the `open` line and one
   line per call.
3. Rollback: take the `tools` fields out and reload, which also closes every project's path of the people's
   endpoint. `catalogue.json` can be deleted.

## Open Questions

- Should a tool whose functions need more than two minutes or 256 KiB wait for a later change, or is there
  already a first tool that needs it? (It changes nothing here: the link's limits stand.)
