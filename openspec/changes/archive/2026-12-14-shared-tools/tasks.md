> **Closed 2026-12-14.** Built. 6.4 is ticked on 2026-12-14: its code is `src/messaging/projectpath.ts` and its scenarios are tests of `src/messaging/endpoint.test.ts`. 5.2, the picture across the organisation, was not built and moved to `control-plane-next`.

# Tasks

## 1. A node's tools and a project's plugged tools (pure)

- [x] 1.1 `src/nodetools.ts`: parse the registry's top-level `tools` list (name, `url`, `headers` or `oauth`,
      `risky`) and a project's `tools` field (`<name>` or `<node>/<name>`), with the refusals of the spec: a
      `command`, a name twice, an unknown own name, a collision with an `mcp` entry, `host`, `sources` or another
      plugged tool, another node's tool in a project with no organisation (the project's organisation is the
      caller's argument: 3.3 reads it from the project, and until then every project has none). Done when
      `src/nodetools.test.ts` covers each refusal and the scenarios *A tool on the server* and *One name from two
      nodes*
- [x] 1.2 `src/projects.ts`: load both fields through 1.1, only with `RULES=1` (otherwise fail naming the field
      and the flag), at boot and at `/aven reload`. Done when `src/projects.test.ts` has *Without the rules*, and
      the prod-shaped and home-shaped fixtures load unchanged, and has *A token a sandbox would also hold* [needs: rules.table (session-authority 4.2)] [provides: tools.defined]

## 2. The node's own tools, served by the bot

- [x] 2.1 `src/mcpprobe.ts` (from `agent-inventory`; create it here if that change has not landed): add
      `tools/call` beside `tools/list`, with `fetch` injected and a time limit per call, and an option that refuses
      to connect when the address's host name resolves to a loopback, link-local or private address (the address
      it connects to is checked, not only the name). Done when `src/mcpprobe.test.ts` covers a JSON answer, an
      event-stream answer, HTTP 401 and 502, the time limit, and a host name that resolves to 127.0.0.1 or
      10.0.0.5: refused with the option, nothing sent, and called without it
- [x] 2.2 `src/nodetools.ts`: resolve a tool's headers from the bot's environment and an `oauth` tool's token
      through `src/gwtoken.ts` with the installation's pair, kept in memory; redact every resolved value in a
      result to `[redacted]`; set 2.1's connect-time check for each tool whose definition an ask wrote
      (`config-writes` says which; none until then), and answer its refusal as a tool error naming the address.
      Done when `src/nodetools.test.ts` has *A server that echoes its credential*, a tool marked as written by an
      ask whose host name resolves to 127.0.0.1 is refused at its call with nothing sent while a hand-written one
      at the same address is called, and a test asserts no file is written under the sandbox for an `oauth` tool
- [x] 2.3 `src/hostrouter.ts`: one route per plugged tool after `host` and `sources`, named after the tool; the
      handshake and `tools/list` answered from the functions its server last listed (asked at start, at reload,
      and while there are none); `timeoutMs` per D8. Done when `src/hostrouter.test.ts` proves a registry
      without `tools` gives every session today's routes (`host` with `brain_history` included), and has *Its own
      node's tool and another's* (the sandbox's `/root/.mcp-config.json` byte-identical; the project built in the
      test, since another node's tool loads nowhere before 3.3) and the host-tools
      scenarios *Nothing is registered without the gate* (restated: a session's routes are today's) and *A plugged tool*
- [x] 2.4 The call of the node's own tool: `tools/call` on that route through `session-authority`'s seam, then
      2.1 with the tool's credential. Done when `src/hostrouter.test.ts` has *Plugged is not allowed* and *A rule
      for the other nodes* [needs: rules.calls (session-authority 5.3)]
- [x] 2.5 `docs/runtime-config.md`: a section *Node tools* (the `tools` list, a project's `tools` field, where
      the credential lives, `RULES=1`), and the `host-tools` delta's split noted under *Host tools*. Done when the
      section's example loads in `src/projects.test.ts`

## 3. The catalogue

- [x] 3.1 `src/nodetools.ts`: `opens(rules, tools, org, asker)`, the answer to a member node per D6 (a `call` rule
      in force on the tool or the node that names the organisation or a thing of the asker in it; names, risky,
      functions; no rule). Done when `src/nodetools.test.ts` has *What the VM is shown*, *Another organisation's
      rule*, *A grant for one session of the asker*, *Joining opens nothing* [needs: rules.table (session-authority 4.2)]
- [x] 3.2 `src/messaging/service.ts`: the holder adds 3.1 to its answer to `node`'s question, the tools beside
      the cards. Done when `src/messaging/service.test.ts` answers a member node's question with the tools 3.1
      opens to it, beside whatever that answer carried before, and a node that is not one with `not a member`
      [needs: ask.question (node-login 8.2)]
- [x] 3.3 The asking side: a project's `organisation` field (`organisation-membership`) handed to 1.1's refusal,
      so another node's tool loads only in a project of an organisation; `catalogue.json` (`cataloguePath` in
      `src/paths.ts`), asked at start and at `/aven reload` for each holder a project plugs, in that project's
      organisation, kept with its time, kept as it was when no answer comes; the question sent through
      `src/messaging/link.ts`'s sending side, which seals it as it seals every envelope to a member node (the
      organisation, the holder's box key from the table of nodes, one proof: `node-login` 5.2);
      `infra/deploy/ops.example/.gitignore` names the file. Done when `src/projects.test.ts` has *A local
      project* and a project of Bluefin that plugs `server/monitoring` loads, a test has *The holder does not
      answer*, *Taken back since* and *Nothing plugged from another node*, and `src/hostrouter.test.ts` serves
      another node's tool with the kept functions or none
      [needs: ask.peers (node-login 4.4), ask.link (node-login 5.3)] [needs: who.context (organisation-membership 6.4)]
- [x] 3.4 `askCatalogue(holder, org)` for a change: asks afresh, keeps the answer, and returns it, or "did not
      answer", for `config-writes` to decide the plug-in. Done when a test over two nodes on the local transport
      has *A new machine* (`newMachineTest`) and a holder that does not answer [provides: tools.catalogue]

## 4. The call across nodes

- [x] 4.1 The calling side: the route of another node's tool sends one `call` ask (`input: {function,
      arguments}`, the session, the owner, the speaker, the approver of a risky call) after `session-authority`'s
      seam, and waits until the deadline. Done when a route test has *The new machine's agent*, *An owner with
      no sign-in*, *A routine* and *Taken out while a session runs* [needs: ask.link (node-login 5.3), rules.calls (session-authority 5.3)]
- [x] 4.2 What the agent reads when no result comes: every outcome mapped to D10's texts, the hint that signing
      in could help built on the calling node alone; on `not approved` from the holder, the question asked
      again; `notifications/cancelled` ignored; after a restart "outcome unknown", not sent again. Done when
      `src/nodetools.test.ts` covers D10's table and a route test has *The node's sign-in ended*, *No answer*,
      *A restart*, *An owner who never signed in* and *An owner who signed in*
- [x] 4.3 The holder's side in `src/messaging/link.ts`: after the receiver's order, the check as `call` on
      `tool:<name>`, then 2.1 with the tool's credential and a limit five seconds before the deadline; a server
      error or that limit as a tool error; over 256 KiB as `too large`; a risky tool's call that names no
      approver as `not approved`. Done when `src/messaging/link.test.ts` has *Marked risky since*, *Taken back*, *A grant for a session on another node*, *A rule for the organisation's nodes*, *Not a
      member node*, *The tool's server fails*, *A large result*, *A tool the holder no longer has*
      [needs: rules.check (session-authority 1.2)]
- [x] 4.4 The record on both nodes: the calling node's line (`via: session`, speaker, approver, the answer or
      `no answer`) and the holder's (`via: link`, the speaker and the approver the ask named, the rule), no input and
      no result. Done when a test over two
      nodes on the local transport has *A routine's call* and *No content*, and *A risky call from another node*
      waits for the approval before anything is sent [needs: rules.record (session-authority 6.1)] [provides: tools.call]
- [x] 4.5 `docs/hub.md`: the call between nodes and the tools in the answer to the question (what each carries,
      limits, errors);
      `docs/security.md`: where a tool's credential lives, D5's table and the careful holder. Done when both pages
      name every reason of D10's table

## 5. The picture

- [x] 5.1 `src/inventory.ts`: the node's tools (as an MCP entry, no credential's value), each project's plugged
      tools with their holder and whether the kept answer lists them, and the kept answers with their time, as
      fields added in version 1. Done when the inventory's golden test has *A plugged tool the holder no longer
      opens* and *A reader of version 1* [needs: inventory.document (agent-inventory 1.6)]
- [ ] 5.2 `aven inventory --org`: ask each member node what it opens in the same round as the picture, the
      question sealed by the link's sending side as in 3.3 (`node-login` 5.2), and show it on its line. Done when
      the picture's test has *The picture across the organisation* [needs: ask.remote (node-login 7.2)]

## 6. A person's own client

- [x] 6.1 `src/messaging/endpoint.ts`: the path `/mcp/<slug>` per D14, taken only while a project has a `tools` field
      (today's 404 before the bearer otherwise); in it the bearer first, before anything that depends on the slug;
      a request with no usable person answered with an empty list and, for a call, the error naming the missing
      identity, whatever the slug; otherwise an `open` on `project:<slug>` by `mcp:<e-mail>` with the header's
      groups, checked at every request; a project that does not exist, does not accept the person or has no `tools`
      field answered 404 with no body. Done when `src/messaging/endpoint.test.ts` has *Owen's client*, *An unknown
      project and a refusal look the same*, *Acceptance withdrawn*, *Identity missing*, *Without the bearer* and
      *A client that holds the bearer* [needs: rules.table (session-authority 4.2)]
- [x] 6.2 The session per D15: the id `mcp:<e-mail>:<slug>` with the e-mail lower-cased, its owner read from the
      id by `Facts.sessionOwner` (`src/rules.ts`), the owner as every request's speaker; no `ChatRecord`, queue
      line, usage record or sandbox; the record's lines: the handshake as `open`, each call as `call`, a refused
      admission as a refused `open`, and no line for a later admission that passes. Done when
      `src/messaging/endpoint.test.ts` has *One session for two terminals* and *Nothing kept but the record*, and
      `src/rules.test.ts` has *Never nobody's* [needs: rules.session (session-authority 3.2), rules.record (session-authority 6.1)]
- [x] 6.3 What a project's path lists, per D16: for each tool of the project's `tools` field that is not risky,
      the functions 2.3 and 3.3 serve the project's sessions, named `<tool>_<function>`, and a call's name looked
      up among the names built for the list; a name two tools produce, or one outside `[A-Za-z0-9_-]{1,64}`, listed
      for neither and its call refused naming neither tool; nothing of `host`, `sources` or the `mcp` entries.
      Done when `src/messaging/endpoint.test.ts` has *What Owen's agent sees*, *A risky tool is not listed* and
      *One name from two tools*, its call included
- [x] 6.4 The calls per D17 and D18: a `tools/call` resolved by 6.3 passes `session-authority`'s seam with 6.2's
      session, then 2.4's call of the node's own tool or 4.1's ask; a risky tool's function refused `not approved`
      with nothing sent; a tool taken out refused `not plugged in`; the owner none of the node's operators,
      whatever e-mail the headers name; the owner's membership only where the endpoint listens on loopback and
      exactly one person signed the node in at its command line with a proof that names the endpoint's e-mail,
      never by a chat's sign-in; where it does not count, the ask names the owner as a person of this node and
      takes its proof from `proofFor(org)` with no person (`organisation-membership` 5.6): the proof shows the node a
      member node and proves no person, since none names `mcp:<e-mail>`; the hint of 4.2, naming
      `aven login <org>` at the node's command line, only where the endpoint listens on loopback and no
      command-line sign-in is in force, and no hint otherwise. Done when a test over two nodes on the local
      transport has *A rule for the project's sessions*, *Plugged is not allowed*, *The operator's own client*,
      *Another node's tool*, *Taken out*, *No approval in a terminal*, *A grant does not make it callable*, *An
      owner with no sign-in*, *An owner who never signed in*, *An owner signed in at the command line* and *A chat
      sign-in stays with the chat*
      [needs: rules.calls (session-authority 5.3), who.sign-in (organisation-membership 5.5), ask.link (node-login 5.3)]
- [x] 6.5 `docs/agent-messaging.md` → *People in an MCP client*: a project's path, what it lists and what it
      refuses, one session per person and project, what accepting a person now gives, that its person is never one
      of the node's operators and counts in an organisation only by `aven login <org>` at the command line, that
      `propose_change` is not served (a change from a terminal is typed at the command line), and a `.mcp.json`
      example under invented names (`caldora`, `owen@bluefin.example`, a loopback port, the bearer as
      `${AGENT_MCP_TOKEN}`) with the line `aven allow mcp:owen@bluefin.example call node` beside it, and the
      project's `messaging.accept` naming that e-mail. The page calls it "a person's own client", never "own agent",
      which that page uses for a project named after a person. The example is for a loopback listener on one's own
      machine; a node whose endpoint a gateway serves never hands
      its bearer to a client: there a person's client goes through the gateway. `docs/runtime-config.md`'s endpoint
      table names `/mcp/<slug>`, its gateway recipe gains a target per project's path, and its reverse-proxy note
      one published path per project; `docs/security.md`'s endpoint paragraph says what the bearer now reaches and
      that only a loopback listener's own person holds it besides the gateway; both `docs/agent-messaging.md` and
      `docs/security.md` say to connect a project whose tools' holders one trusts as one trusts a local MCP server.
      Done when `src/messaging/endpoint.test.ts` sends the example's address and headers and lists the example's
      functions
- [x] 6.6 Default-preserving: with the endpoint off nothing listens, and where no project has a `tools` field
      every path answers byte for byte as today (`/mcp`'s handshake, list and calls; `/mcp/<slug>` 404 with no
      body, before the bearer). Done when `src/messaging/runtime.test.ts` passes unchanged and
      `src/messaging/endpoint.test.ts` has *Today's installation*, with no bearer, a wrong one, and the right one
      with and without `x-mcp-user`, over the prod-shaped and home-shaped registries

## 7. A project's memory

- [x] 7.1 `src/nodetools.ts`: the tools `memory-<slug>` for the registry's projects, joined to the node's own
      tools wherever those are looked up (the load's check of a project's `tools` field, the routes, the
      answer to a member node, the picture, which lists a memory tool only where a project plugs it in or a
      `call` rule names it, so a registry without a `tools` field and with no such rule shows the picture it
      showed), never risky; each carries its project's organisation, read by the check's `reaches`, the load, the
      answer to a member node and `propose_change`'s list; the `tools` list refuses a name beginning with
      `memory-`. Done when `src/nodetools.test.ts` has *A name the bot keeps* and *Harbor's memory beside a
      Bluefin project*, and a project that plugs its neighbour's memory loads [provides: tools.memory]
- [x] 7.2 `src/brain/memorytool.ts`: `records` and `record` over `readIndex` (`src/brain/store.ts`) and the
      mirrored files, read with `readSnapshotFile` from `memoryRepoDir(slug)` (`src/memjournal.ts`), a missing
      record as a tool error, a result over the link's limit as `too large`; a record's index line as
      `index.json` holds it, its `provenance` included (counts and dates, derived by `company-brain`), and no line
      of `answers.jsonl` or `uses.jsonl` itself. Done when `src/brain/memorytool.test.ts` has *No logged
      answers*, *A project that wrote nothing* and *A turn that has not ended* over a temporary installation
      directory
- [x] 7.3 The route and the holder's side: `memory-<slug>` served as any plugged tool of the node (2.3, 2.4)
      with 7.2 in place of the call to a server, and likewise when the call comes over the link (4.3). Done
      when `src/hostrouter.test.ts` has *The neighbour's memory* and *Plugged, and no rule*,
      `src/messaging/endpoint.test.ts` has *A neighbour's memory* (6.3's list), and the test over two nodes of 8.2
      has *From another node*
      [needs: rules.record (session-authority 6.1), ask.link (node-login 5.3)]
- [x] 7.4 `docs/memory.md`: reading another project's memory (plug it in, write the rule, what is returned and
      what is not) and `docs/security.md`: that a memory is opened by its node's operators, record by record
      to whoever the rule covers. Done when the page's example loads in `src/projects.test.ts`, and a registry
      without a `tools` field registers no memory route (the default-shape test of 2.3), and the inventory's golden
      test of a registry without a `tools` field is unchanged

## 8. Rollout

- [x] 8.1 `docs/rollout.md`: the ledger row "Shared tools (OpenSpec `shared-tools`)": bucket 2, no flag of its
      own, loads only with `RULES=1`, off until a `tools` field, or a `call` rule on a `memory-<slug>`, exists; a
      project's path of the people's endpoint serves only a project with a `tools` field; what to watch: the
      record's call lines on both nodes, and the `open` lines of project paths. No chat command changes, so the
      Home tab, `teamshome.ts` and `webhome.ts` stay as they are. Done when `src/chat/slack/blocks.test.ts` and the
      cheat-sheet tests pass unchanged
- [x] 8.2 An end-to-end test over two in-process nodes on the local transport: `server` defines `monitoring` and
      opens it to Bluefin's staff, `vm` plugs it into `clientsite`, Owen's session calls it, Mira revokes, the
      next call is refused (`newMachineTest`, `missingToolTest`). Done when `npm test` and `npm run typecheck` pass

## Workflow follow-up

- Canary per design's Migration Plan, between two installations of one operator, with `RULES=1`; the operator
  gives the go for each `ship`.
- Archive the change after the merge with `/openspec-archive-change`, and verify the archived `host-tools` spec
  passes `openspec validate host-tools --type spec --strict`.
- At archive, extend `agent-mcp-endpoint`'s Purpose with: "At a project's path, the same person's own client calls
  the tools that project plugs in, each call decided as any session's."
