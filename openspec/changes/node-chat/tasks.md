## 1. The project's node

- [ ] 1.1 Move the journal (`Conversation`, its events and `toStored`/`fromStored`) out of `src/chat/web/history.ts`
      into `src/chat/journal.ts`, unchanged, so two drivers share it. Verify: `src/chat/web/history.test.ts` and the
      web call snapshots pass untouched
- [ ] 1.2 `src/chat/node/driver.ts`: a `ChatDriver` that appends to the journal of one asking node (by name and key)
      and project; no files, no dialogs. Verify: `src/chat/node/driver.test.ts` (two nodes, one project, two
      journals; a key under a taken-over name finds nothing)
- [ ] 1.3 The surface `node-chat` (`src/chat/node/app.ts`): composed in `src/chat/root.ts` wherever the plane is, never a
      run mode nor a `CHAT_SURFACES` name; its keys in `src/teamkeys.ts`, its people in `src/ruletable.ts` with the
      one derived rule of design D6 and never operators; approvals refused with their sentence (`src/turn.ts`). Verify:
      `src/chat/node/app.test.ts`, `src/ruletable.test.ts`, and a Slack installation with `RULES` unset composing
      exactly today's surfaces (`src/chat/root.test.ts`)
- [ ] 1.4 `src/chat/node/serve.ts`: what acts on `open project`: `say` into `createMessages`, `press` for Stop and a
      question of that conversation only, `read` after a line number, waiting, status-only changes held ten seconds,
      cut at 256 KiB. Verify: `src/chat/node/serve.test.ts` with every scenario of *Only a conversation's own buttons
      act* and *The conversation is read from where the copy ends*

## 2. The link

- [ ] 2.1 `prepare` (`src/messaging/link.ts`) sends an `open project` ask for a person with no sign-in, named as this
      node knows them; every other person's ask is refused as before. Verify: `src/messaging/link.test.ts` with the
      scenarios of *A conversation's ask needs no sign-in*

## 3. The web chat

- [ ] 3.1 `src/chat/node/opened.ts`: what each member node opens, asked when a page opens and the answer is over a
      minute old, two seconds at most, in memory. Verify: `src/chat/node/opened.test.ts` (offline, silent, older
      release, two organisations)
- [ ] 3.2 The navigation (`src/chat/web/pages.ts`): other nodes' projects, offline and no longer opened, and the line
      for each reason there is nothing. Replaces the line about the `organisation` setting. Verify:
      `src/chat/web/server.test.ts`; a node that holds no organisation renders byte for byte as before
- [ ] 3.3 `src/chat/node/copy.ts`: the copy and its reader (one `read` per project, only while a room is open or a
      message is unfinished; a copy longer than the journal starts again). Verify: `src/chat/node/copy.test.ts`, a
      restart of either side included
- [ ] 3.4 The room: pages, stream, posting and the two buttons over the copy; no file button; `/` and refused
      messages answered as specified; an unknown message kind. Verify: `src/chat/web/server.test.ts`
- [ ] 3.5 Two nodes in one process, end to end (`src/fixtures/controlplane/nodes.ts`): every scenario of *A
      conversation from another node is an ordinary one* and of *The project's node decides every message*

## 4. Documents and canary

- [ ] 4.1 `docs/web.md`, `docs/rules.md` (the rule on a whole organisation), `docs/security.md` (the copy, whom the
      rule trusts), `docs/chat-drivers.md`, the web Home (`src/chat/web/webhome.ts`), the paragraph after the block
      table of `docs/architecture.md`, the ledger row in `docs/rollout.md`. Verify: `src/doclinks.test.ts`,
      `src/chat/web/webhome.test.ts`
- [ ] 4.2 Try it on a scratch pair of nodes by hand, as the person who will use it, before the pull request is ready
- [ ] 4.3 The canary of design.md (Migration Plan), with its date in the ledger row
