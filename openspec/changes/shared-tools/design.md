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
  project's `organisation` field.

## Goals / Non-Goals

**Goals:** a tool's credential lives on one node; any member node's sessions call it there; the holder
decides each call by rules its owner wrote; every call that leaves a node is one ask and leaves one line in
each node's record; a node without a `tools` field behaves byte for byte as today.

**Non-Goals:** checking per call what the sandbox calls directly (the project's `mcp` entries stay as they
are); a command (stdio) server run by the bot; rights per function of a server; streaming or progress;
cancelling a sent call; calls longer than the link's deadline or larger than its 256 KiB; the edit that
plugs a tool in and the chat's "add this tool" (`chat-write-path`); putting a credential's value on a node
(`chat-write-path`).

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
`[redacted]`). *Rejected:* making a project's `mcp` entry the holder's tool: an entry belongs to a project,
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
`agents` and `cards`, after the link's checks, with no check and no line in the record). This block adds the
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
| the same, and the session's owner has no sign-in in the organisation on this node | not allowed; `<owner>` is not signed in to `<org>` on this node: `/aven login <org>` |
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
node's operator writes a `tools` field, and a tool's owner writes a `call` rule. Without both, nothing runs:
no route, no question to another node, no file. The `tools` fields load only with `RULES=1`: the per-call
check they rely on is `session-authority`'s, and a node that holds an organisation already has it.

## New words

- **catalogue**: what a node's member nodes open to it, as it kept their answers to `node`'s question.
  `directory` (the hub's) and `listing` (a node's at the hub) are other things.
- **holder**: the node that has a tool: its definition, its credential and the rules on it.
- **function**: one callable inside a tool. MCP calls it a "tool"; here a tool is the server (D1), and a rule
  names the server.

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

Not in the model: the question (`available` reads the holder's rules directly), functions, sizes,
deadlines and restarts, and the hint that signing in could help.

## Risks / Trade-offs

- **[R5] A member node that lies about who asks.** A `nodes:` or `project:` rule trusts the calling node's
  word about the session and about the approval. → D5's table goes into `docs/security.md`, with the
  advice for risky tools.
- **[Stale risky mark] A tool marked risky after other nodes kept their answer.** Their next call names no
  approver, is refused `not approved`, and makes the calling node ask again what the holder opens. → One
  refused call per node; the holder's rules still decide every call.
- **[Upstream text] Function descriptions and results are another node's text in the agent's context.** →
  The same trust as any MCP server a project plugs in today; the inventory names the holder of each tool.
- **[Two minutes] A slow tool times out.** → `no answer`, and the holder still records what it ran. A tool
  that needs longer is out of scope; say so in the docs.
- **[No cancel] A person stops a turn while a call is out.** → The call completes on the holder and is
  recorded; its answer is dropped.
- **[A holder away] Sessions see the functions of the last answer.** → The inventory shows its time; every
  call is decided afresh by the holder.

## Migration Plan

1. Land behind nothing: without a `tools` field nothing of this block runs (`Without tools nothing changes`).
2. Canary between two installations of one operator, both holding one organisation, with `RULES=1`: one
   defines a read-only tool and opens it to the organisation's group; the other plugs it into one project.
   The canary proves the credential is only on the holder (look into the caller's sandbox), a call by a
   signed-in owner is served, a call by an owner without a sign-in is refused, a `revoke` stops the next
   call, and both records hold one line per call. Then a risky tool opened to one session by a grant.
3. Rollback: take the `tools` fields out and reload. `catalogue.json` can be deleted.

## Open Questions

- Should a tool whose functions need more than two minutes or 256 KiB wait for a later change, or is there
  already a first tool that needs it? (It changes nothing here: the link's limits stand.)
