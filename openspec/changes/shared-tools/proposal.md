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
two installations, one holding a monitoring tool the other's project uses.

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

Out of scope, in the `chat-write-path` change (capability `config-writes`): the edit that plugs a tool in
and its check against the catalogue, writing a definition into the `tools` list from the chat, and putting a
credential's value on a machine. Also out: rules, the check and approvals (`session-authority`);
proofs and the link (`organisation-membership`, `node-login`); a tool that is a command (stdio) run by the
bot; checking per call the MCP entries a sandbox calls directly, which stay as they are; streaming results;
cancelling a call once sent.

## Capabilities

### New Capabilities

- `shared-tools`: a node's tools, plugging them into projects, opening them by rule, the catalogue of
  what member nodes open, the call across nodes on both sides, its errors, limits and record.

### Modified Capabilities

- `host-tools`: *Served over the session's control channel* says a session registers only `host` and
  `sources`, and its scenario *Nothing is registered without the gate* would become false for a project
  that plugs a tool in. The modified requirement adds a server per plugged tool and says it is not a host
  tool. Touching the spec, its one requirement over 500 characters (*Host tools read state or exchange task
  messages*) is split without a change of meaning.

## Impact

- New, pure and tested: `src/nodetools.ts` (the definitions, the catalogue answer, the call's input and
  the errors the agent reads). Extended: `src/mcpprobe.ts`, `agent-inventory`'s MCP
  client over HTTP, gains `tools/call`.
- Changed: `src/projects.ts` (two `tools` fields), `src/hostrouter.ts` (a route per plugged tool),
  `src/messaging/link.ts` (the call and the catalogue question on the holder's side), `src/inventory.ts`
  (additive fields). New file `catalogue.json` beside `state.json` (the kept answers).
- Docs: `docs/runtime-config.md` (*Node tools*), `docs/hub.md` (the call and the catalogue between nodes),
  `docs/security.md` (where credentials live; the careful holder), `docs/rollout.md`.
- No chat command and no Home line: opening a tool is `allow`, seeing who may call it is `rules`.
- Rollout: **bucket 2, no flag of its own.** Nothing runs until a node's operator writes a `tools` field,
  and nothing is reachable from another node until its owner writes a rule; anything across nodes needs a
  node that holds an organisation. It rests on the package's one flag: the `tools` fields load only with
  `RULES=1`, because the per-call check is `session-authority`'s. `src/hostrouter.test.ts` and
  `src/nodetools.test.ts` prove that a registry without `tools` gives every session today's servers and
  asks no node anything. Ledger row: "Shared tools (OpenSpec `shared-tools`)".
