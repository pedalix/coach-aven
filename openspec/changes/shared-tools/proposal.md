# Proposal

## Why

A project's tools today are files in its sandbox: an MCP entry's resolved headers, a gateway token, all
readable by everything the agent runs, and every session of the project has them. Agents of two
installations can ask each other questions; they cannot use each other's tools. So a credential is
copied to every machine that needs the tool, and nobody can let one colleague's session use a tool
without giving it to the whole project.

This is block 5, Shared tools, of `docs/architecture.md`: the verb `call` across nodes. It rests on
`organisation-membership` (who), `session-authority` (the rules and the check) and `node-login` (the ask
between nodes). Consumer: the vision's "a missing tool" and "a new machine" stories; first, one person's
two installations, one holding a monitoring tool the other's project uses. Second, a person's own client (their
coding agent in a terminal), beside the node: today it reaches a project's tools only by holding their credentials
itself, and the people's endpoint lets it ask the project's agent, not use the project's tools.

## What Changes

- **A node's tools.** The project registry gains a top-level `tools` list: each a name, the address of an
  MCP server the bot itself reaches, how it authenticates (`${NAME}` references in headers, resolved on the
  bot's machine, or a gateway route), and whether its calls are risky. The bot calls it from its own host;
  no credential or token for it ever enters a sandbox, an envelope or a chat.
- **Plugging a tool in.** A project's `tools` field names the tools its sessions reach through the bot:
  `monitoring` for one of the node's own, `server/monitoring` for another node's. The bot serves each as an
  in-process MCP server, like `host` and `sources`, so every call passes the bot and is checked per
  session. Plugging in writes no rule.
- **Opening a tool is a rule** its owner writes with `allow`, for example `allow bluefin:group:staff call
  tool:monitoring`. Nothing is open by default; joining an organisation opens nothing.
- **The catalogue.** A node asks a member node what it opens to it, with the one question `node-login`
  defines (when a change plugs one of its tools in, at start and reload while a project plugs one in, and
  for `aven inventory --org`), and keeps the answer: tool names, their functions, and which are risky. The
  holder answers from its `call` rules. The change that plugs another node's tool in reads the answer asked
  for it (`config-writes` refuses a tool the answer does not list).
- **The call.** A session's call of another node's tool is one `call` ask through the link, naming the
  session and its owner. The holder checks its rules, calls the tool with its own credential and answers.
  Every failure reaches the agent as the tool's error. Both nodes record the call, without its content.
- **The picture.** The inventory shows the node's tools, each project's plugged tools with their holder,
  and the catalogue with its time.
- **A person's own client.** The people's endpoint (`agent-mcp-endpoint`) serves at `/mcp/<slug>`, behind its
  bearer and identity headers, an MCP server of the project to a person the project accepts, so that
  `cd caldora` and the person's own client have caldora's tools. It lists the functions of the tools the
  project plugs in through its `tools` field, as `<tool>_<function>`; not `host`, `sources`, the project's `mcp`
  entries or a risky tool. One person's connection to one project is a session of it, `mcp:<e-mail>:<slug>`,
  owned by that person, with no sandbox, conversation or turn; its calls are decided, sent and recorded as any
  session's, and a risky tool's call is refused as not approved. The owner is never one of the node's operators,
  and counts in an organisation only by the one sign-in made at the node's command line, where the endpoint listens
  on loopback. No new rule kind, verb or check.
- A project's memory is one more tool of its node, `memory-<slug>`, read-only over the host's copy: another
  project, another node or a person's own client reads it when it is plugged in and a rule covers them.

Out of scope, in the `chat-write-path` change (capability `config-writes`): the edit that plugs a tool in
and its check against the catalogue, writing a definition into the `tools` list from the chat, and putting a
credential's value on a machine. Also out: rules, the check and approvals (`session-authority`);
proofs and the link (`organisation-membership`, `node-login`); a tool that is a command (stdio) run by the
bot; checking per call the MCP entries a sandbox calls directly, which stay as they are; streaming results;
cancelling a call once sent; an approval for a call made in a person's own client; watching, writing into or
approving for a coding agent the node did not start (`shared-sessions`).

## Capabilities

### New Capabilities

- `shared-tools`: a node's tools, plugging them into projects, opening them by rule, the catalogue of
  what member nodes open, the call across nodes on both sides, its errors, limits and record.

### Modified Capabilities

- `host-tools`: *Served over the session's control channel* says a session registers only `host` and
  `sources`. The modified requirement adds a server per plugged tool and says it is not a host tool. Its
  scenario *Nothing is registered without the gate* is false already: `company-brain` serves `brain_history` on
  `host` in every session but a shadow conversation's. The delta restates it: without a `tools` field a
  session's servers are today's, byte for byte, whatever today's are for its project; and *A plugged tool* as
  `host` and then the tool. Touching the spec, its one requirement over 500 characters (*Host tools read state or
  exchange task messages*) is split without a change of meaning, and names `brain_history` among the tools that
  read state.
- `agent-mcp-endpoint`: six requirements added for a project's path (*A project's tools at the project's path*
  to *The owner's sign-in counts by its proven e-mail*). *Only the gateway may call the endpoint* is modified to
  name the paths it covers (today's code already answers 404 before the bearer on every other path); none of its
  other requirements changes, nor the one `session-authority` modifies.

## Impact

- New, pure and tested: `src/nodetools.ts` (the definitions, the catalogue answer, the call's input and
  the errors the agent reads). New: `src/brain/memorytool.ts` (a project's memory as a tool, read from the host's
  copy). Extended: `src/mcpprobe.ts`, `agent-inventory`'s MCP
  client over HTTP, gains `tools/call`.
- Changed: `src/projects.ts` (two `tools` fields), `src/hostrouter.ts` (a route per plugged tool),
  `src/messaging/link.ts` (the call and the catalogue question on the holder's side), `src/inventory.ts`
  (additive fields), `src/messaging/endpoint.ts` (a project's path), `src/rules.ts` (`Facts.sessionOwner` for an
  `mcp:` session). New file `catalogue.json` beside `state.json` (the kept answers).
- Docs: `docs/runtime-config.md` (*Node tools*; the endpoint's paths, and a gateway target per project's path),
  `docs/hub.md` (the call and the catalogue between nodes), `docs/agent-messaging.md` (*People in an MCP client*: a
  project's path, with a `.mcp.json` example), `docs/security.md` (where credentials live; the careful holder; what
  the endpoint's bearer reaches; another node's text in a person's own client; who opens a memory),
  `docs/memory.md` (reading another project's memory), `docs/rollout.md`.
- No chat command and no Home line: opening a tool is `allow`, seeing who may call it is `rules`.
- Rollout: **bucket 2, no flag of its own.** Nothing runs until a node's operator writes a `tools` field or a
  `call` rule on a project's memory, and nothing is reachable from another node until its owner writes a rule; anything across nodes needs a
  node that holds an organisation. It rests on the package's one flag: the `tools` fields load only with
  `RULES=1`, because the per-call check is `session-authority`'s. `src/hostrouter.test.ts` and
  `src/nodetools.test.ts` prove that a registry without `tools` gives every session today's servers and
  asks no node anything. The people's endpoint serves a project's path only for a project with a `tools` field,
  so with the endpoint off, or where no project has a `tools` field, it serves byte for byte what it serves today;
  `src/messaging/endpoint.test.ts` proves it. Ledger row: "Shared tools (OpenSpec `shared-tools`)".
