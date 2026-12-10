# Tasks

## 1. A node's tools and a project's plugged tools (pure)

- [ ] 1.1 `src/nodetools.ts`: parse the registry's top-level `tools` list (name, `url`, `headers` or `oauth`,
      `risky`) and a project's `tools` field (`<name>` or `<node>/<name>`), with the refusals of the spec: a
      `command`, a name twice, an unknown own name, a collision with an `mcp` entry, `host`, `sources` or another
      plugged tool, another node's tool in a project with no `organisation`. Done when `src/nodetools.test.ts`
      covers each refusal and the scenarios *A tool on the server* and *One name from two nodes*
      [needs: who.context (organisation-membership 6.4)]
- [ ] 1.2 `src/projects.ts`: load both fields through 1.1, only with `RULES=1` (otherwise fail naming the field
      and the flag), at boot and at `/aven reload`. Done when `src/projects.test.ts` has *Without the rules*, and
      the prod-shaped and home-shaped fixtures load unchanged [needs: rules.table (session-authority 4.2)] [provides: tools.defined]

## 2. The node's own tools, served by the bot

- [ ] 2.1 `src/mcpprobe.ts` (from `agent-inventory`; create it here if that change has not landed): add
      `tools/call` beside `tools/list`, with `fetch` injected and a time limit per call. Done when
      `src/mcpprobe.test.ts` covers a JSON answer, an event-stream answer, HTTP 401 and 502, and the time limit
- [ ] 2.2 `src/nodetools.ts`: resolve a tool's headers from the bot's environment and an `oauth` tool's token
      through `src/gwtoken.ts` with the installation's pair, kept in memory; redact every resolved value in a
      result to `[redacted]`. Done when `src/nodetools.test.ts` has *A server that echoes its credential*, and a
      test asserts no file is written under the sandbox for an `oauth` tool
- [ ] 2.3 `src/hostrouter.ts`: one route per plugged tool after `host` and `sources`, named after the tool; the
      handshake and `tools/list` answered from the functions its server last listed (asked at start, at reload,
      and while there are none); `timeoutMs` per D8. Done when `src/hostrouter.test.ts` proves a registry
      without `tools` gives every session today's routes, and has *Its own node's tool and another's* (the
      sandbox's `/root/.mcp-config.json` byte-identical) and the host-tools scenarios *Nothing is registered
      without the gate* and *A plugged tool*
- [ ] 2.4 The call of the node's own tool: `tools/call` on that route through `session-authority`'s seam, then
      2.1 with the tool's credential. Done when `src/hostrouter.test.ts` has *Plugged is not allowed* and *A rule
      for the other nodes* [needs: rules.calls (session-authority 5.3)]
- [ ] 2.5 `docs/runtime-config.md`: a section *Node tools* (the `tools` list, a project's `tools` field, where
      the credential lives, `RULES=1`), and the `host-tools` delta's split noted under *Host tools*. Done when the
      section's example loads in `src/projects.test.ts`

## 3. The catalogue

- [ ] 3.1 `src/nodetools.ts`: `opens(rules, tools, org, asker)`, the answer to a member node per D6 (a `call` rule
      in force on the tool or the node that names the organisation or a thing of the asker in it; names, risky,
      functions; no rule). Done when `src/nodetools.test.ts` has *What the VM is shown*, *Another organisation's
      rule*, *A grant for one session of the asker*, *Joining opens nothing* [needs: rules.table (session-authority 4.2)]
- [ ] 3.2 `src/messaging/service.ts`: the holder adds 3.1 to its answer to `node`'s question, the tools beside
      the cards. Done when `src/messaging/service.test.ts` answers a member node with both and a node that is
      not one with `not a member` [needs: ask.question (node-login 8.2)]
- [ ] 3.3 The asking side: `catalogue.json` (`cataloguePath` in `src/paths.ts`), asked at start and at
      `/aven reload` for each holder a project plugs, kept with its time, kept as it was when no answer comes;
      `infra/deploy/ops.example/.gitignore` names the file.
      Done when a test has *The holder does not answer*, *Taken back since* and *Nothing plugged from another
      node*, and `src/hostrouter.test.ts` serves another node's tool with the kept functions or none
      [needs: ask.peers (node-login 4.4)]
- [ ] 3.4 `askCatalogue(holder, org)` for a change: asks afresh, keeps the answer, and returns it, or "did not
      answer", for `config-writes` to decide the plug-in. Done when a test over two nodes on the local transport
      has *A new machine* (`newMachineTest`) and a holder that does not answer [provides: tools.catalogue]

## 4. The call across nodes

- [ ] 4.1 The calling side: the route of another node's tool sends one `call` ask (`input: {function,
      arguments}`, the session, the owner, the speaker, the approver of a risky call) after `session-authority`'s
      seam, and waits until the deadline. Done when a route test has *The new machine's agent*, *An owner with
      no sign-in*, *A routine* and *Taken out while a session runs* [needs: ask.link (node-login 5.3), rules.calls (session-authority 5.3)]
- [ ] 4.2 What the agent reads when no result comes: every outcome mapped to D10's texts, the hint that signing
      in could help built on the calling node alone; on `not approved` from the holder, the question asked
      again; `notifications/cancelled` ignored; after a restart "outcome unknown", not sent again. Done when
      `src/nodetools.test.ts` covers D10's table and a route test has *The node's sign-in ended*, *No answer*,
      *A restart*, *An owner who never signed in* and *An owner who signed in*
- [ ] 4.3 The holder's side in `src/messaging/link.ts`: after the receiver's order, the check as `call` on
      `tool:<name>`, then 2.1 with the tool's credential and a limit five seconds before the deadline; a server
      error or that limit as a tool error; over 256 KiB as `too large`; a risky tool's call that names no
      approver as `not approved`. Done when `src/messaging/link.test.ts` has *Marked risky since*, *Taken back*, *A grant for a session on another node*, *A rule for the organisation's nodes*, *Not a
      member node*, *The tool's server fails*, *A large result*, *A tool the holder no longer has*
      [needs: rules.check (session-authority 1.2)]
- [ ] 4.4 The record on both nodes: the calling node's line (`via: session`, speaker, approver, the answer or
      `no answer`) and the holder's (`via: link`, the speaker and the approver the ask named, the rule), no input and
      no result. Done when a test over two
      nodes on the local transport has *A routine's call* and *No content*, and *A risky call from another node*
      waits for the approval before anything is sent [needs: rules.record (session-authority 6.1)] [provides: tools.call]
- [ ] 4.5 `docs/hub.md`: the call between nodes and the tools in the answer to the question (what each carries,
      limits, errors);
      `docs/security.md`: where a tool's credential lives, D5's table and the careful holder. Done when both pages
      name every reason of D10's table

## 5. The picture

- [ ] 5.1 `src/inventory.ts`: the node's tools (as an MCP entry, no credential's value), each project's plugged
      tools with their holder and whether the kept answer lists them, and the kept answers with their time, as
      fields added in version 1. Done when the inventory's golden test has *A plugged tool the holder no longer
      opens* and *A reader of version 1* [needs: inventory.document (agent-inventory 1.6)]
- [ ] 5.2 `aven inventory --org`: ask each member node what it opens in the same round as the picture and show
      it on its line. Done when the picture's test has *The picture across the organisation* [needs: ask.remote (node-login 7.2)]

## 6. Rollout

- [ ] 6.1 `docs/rollout.md`: the ledger row "Shared tools (OpenSpec `shared-tools`)": bucket 2, no flag of its
      own, loads only with `RULES=1`, off until a `tools` field and a `call` rule exist; what to watch: the
      record's call lines on both nodes. No chat command changes, so the Home tab, `teamshome.ts` and `webhome.ts`
      stay as they are. Done when `src/chat/slack/blocks.test.ts` and the cheat-sheet tests pass unchanged
- [ ] 6.2 An end-to-end test over two in-process nodes on the local transport: `server` defines `monitoring` and
      opens it to Bluefin's staff, `vm` plugs it into `clientsite`, Owen's session calls it, Mira revokes, the
      next call is refused (`newMachineTest`, `missingToolTest`). Done when `npm test` and `npm run typecheck` pass

## Workflow follow-up

- Canary per design's Migration Plan, between two installations of one operator, with `RULES=1`; the operator
  gives the go for each `ship`.
- Archive the change after the merge with `/openspec-archive-change`, and verify the archived `host-tools` spec
  passes `openspec validate host-tools --type spec --strict`.
