## 1. The session's conversation (pure; bucket 2)

- [ ] 1.1 `src/conversation.ts`: a session's conversation (messages by id, each with its position, speaker and
      text), `put`, and `after(conversation, {epoch, pos}, maxBytes)` returning what is past the position, the
      number missed, or `reset` for another epoch; at most 64 KiB kept, oldest dropped first (design D3). Tests in
      `src/conversation.test.ts`: a status line changed thirty times is one message in its latest version; a slow
      watcher gets what is kept and the number missed; another epoch answers `reset`; an answer is cut at a
      message's end under 256 KiB
- [ ] 1.2 `conversationText(view)` in `src/conversation.ts` for every `MessageView` kind: files by name only, a
      question or an approval with its id and options, no private view and no steps (design D4). Tests: one per
      kind, and a test that fails when `src/chat/views.ts` gains a kind with no text form
- [ ] 1.3 `events(session, after, wait)` in `src/conversation.ts`: resolves on the first `put` past `after`, or
      with nothing when `wait` runs out (design D5). Tests: a waiting read resolves on a put; a timed-out read
      returns nothing; two readers of one session both resolve
- [ ] 1.4 Feed it in `src/turn.ts` when `RULES` is on: wrap the driver the engine uses for a session's key (`post`,
      `update`, `postFiles` as names), add the person's message in `acceptTurn` through `scrubText` with the
      project's `scrubSecrets`, drop the conversation with the live session. Tests in `src/turn.conversation.test.ts`:
      a pasted password is kept replaced; a private reply and the steps dialog are not kept; with `RULES` unset
      nothing is wrapped
- [ ] 1.5 Nobody shares, nothing changes: with `RULES=1` the Slack call snapshots of `src/chat/slack/turn.record.test.ts`
      and `events.record.test.ts` are unchanged, and a turn writes nothing in the installation directory but
      `rules`' record. Test in `src/chat/slack/turn.record.test.ts`

## 2. From elsewhere: the check and the speaker (`RULES=1`)

- [ ] 2.1 `ChatRecord.conv` in `src/state.ts`, set in `src/turn.ts` when a record is created (design D8). Tests in
      `src/state.test.ts`: a thread, a direct message and a web conversation keep theirs; a record written by an
      older release reads without one
- [ ] 2.2 Where a turn came from: `via` (`watching` or a node's name) beside the speaker `rules` keeps in
      `TurnOpts.asker`, `inflight.speaker` and `QueuedTurn.speaker`, kept across the queue and a restart. Tests: a
      replayed queued turn keeps its `via`; an older line replays without one [needs: rules.session (session-authority 3.2)]
- [ ] 2.3 `src/sharing.ts`: every ask this change makes says where it was made (the watching thread's
      conversation, or none from another node), and goes to `rules`' `allowed` as it is (design D2). Tests in
      `src/sharing.test.ts` named after the stories: `watchIsNotWriteTest`, `openIsNotWriteTest`,
      `strangerCannotShareTest`, the open workspace whose derived `write` does not reach a direct-message session
      from a watching thread, a written rule on the project that does, and `revoke slack:* write project:shop`
      still one line [needs: rules.check (session-authority 1.2), rules.table (session-authority 4.2)]
- [ ] 2.4 Check every call of a turn with a `via` from where it came, in `rules`' per-call check at `sessionFor`
      (`src/turn.ts`): the turn keeps its writer and, from another node, the end of the proof that came with the
      `write`. Tests: `unshareTest` from `server`; that proof ends during the turn; a turn without `via` is
      checked as `rules` checks it [needs: rules.calls (session-authority 5.3), who.verify (organisation-membership 2.5)]

## 3. The session's side of the three asks (`RULES=1`)

- [ ] 3.1 The payloads in `src/messaging/protocol.ts`: `watch {after: {epoch, pos}}` answered by `{epoch, items,
      missed, reset}`; `write {text}` (at most 16 KiB) or `{qid, answer}`; `approve {qid, answer}`. Tests: each
      round-trips; a longer text and a file are refused before sending [needs: ask.link (node-login 5.3)]
- [ ] 3.2 `watch` in `src/sharing.ts`: checked on arrival and again before the answer leaves, answered through
      `events` with `wait` ending ten seconds before the deadline, cut under 256 KiB, recorded (design D6). Tests
      over the link's test harness: `watchFromAfarTest`, `shareIsPersonalTest`, `shareNeedsHerSignInTest`,
      `localIsLocalTest`, the owner from another machine without a rule naming him, a `revoke` while an ask waits
      [needs: ask.link (node-login 5.3), rules.record (session-authority 6.1)]
- [ ] 3.3 `write` in `src/sharing.ts`: the line naming the speaker and the node posted through the session's
      driver at `conv`, then `liveTurn` with the speaker and `via`, `ok` once queued; `{qid, answer}` into the
      `PendingQuestion` as `answer_q` would (design D8). Tests: `sharedSessionTest` (the record names Owen, speaker
      Mira); a record without `conv` is refused
- [ ] 3.4 `approve` in `src/sharing.ts` into `rules`' approval wait. Tests: `approvalNeedsARightTest` for a writer
      without `approve`; Mira's approval from `server` recorded with her as approver [needs: rules.calls (session-authority 5.3)]

## 4. Everybody in the session sees who else is in it (`RULES=1`)

- [ ] 4.1 One line per act on the session's rules (`allow`, `revoke`, the takeback after a leave), posted through the
      session's driver at `conv`: the rules, who acted, the node (design D9). Tests in `src/sharing.test.ts`:
      `operatorWritesTheRuleTest` shows the line; `operatorEntersTest` names Mira and `server`; a leave gives one
      line per session; a rule on the project gives none; a rule on a session with no conversation posts no line
      (*A session with no conversation*) [needs: rules.commands (session-authority 4.6)]
- [ ] 4.2 One line the first time a person watches a session in its epoch. Tests: a second ask by the same watcher
      adds nothing; a new epoch announces again

## 5. The watching thread (`RULES=1`)

- [ ] 5.1 `/aven watch <session>` and `/aven watch off [<session>]` in `src/chat/core/commands.ts` (`/watch` on
      Teams and the web), `session:<node>/<id>` for another node. Tests in `src/chat/core/watch.test.ts`: allowed
      opens a thread, refused opens none, with `RULES` unset it is a question to the agent; a `watch` of a session
      with no conversation (an `mcp:<e-mail>:<slug>` id) refused, saying the session has no conversation, even for
      the node's operator (*His coding agent at a project's path*) [needs: ask.remote (node-login 7.2)]
- [ ] 5.2 `src/watching.ts`: the watching threads in memory (at most ten per person), the loop over `events` here
      or `watch` asks there, each message posted once and edited in place (design D7). Tests with a fake driver
      and a fake link: a message that changes is edited, not posted again; a restart of the session's node goes on
- [ ] 5.3 How a watching thread ends, each with its last line: `watch off` or ✖ Stop, a refusal, two asks without
      an answer, an hour without a change. Tests: a `revoke` ends it with its line; two asks without an answer; an
      hour without a change; the session's node leaves Bluefin
- [ ] 5.4 Replies and buttons in a watching thread: `src/chat/core/messages.ts` sends a reply as a `write` ask and
      refuses a file; `src/chat/core/interactions.ts` sends a question's or an approval's button as a `write` or an
      `approve` ask, and ✖ Stop ends it. Tests in `src/chat/core/watch.test.ts`: `watchIsNotWriteTest` from the
      thread, a file refused, a writer pressing Approve; a write or an approve of a session with no conversation
      refused alike [provides: share.stream]
- [ ] 5.5 Where the thread opens: `openDirect` on Slack and Teams; on the web the private conversation the command
      was typed in, refused in a room. Tests: the Slack twin records one direct conversation and one thread; the
      web refuses in a room
- [ ] 5.6 The ⚙️ Session card (`src/chat/slack/blocks.ts`, `src/chat/teams/cards.ts`, `src/chat/web/pages.ts`): who
      may watch, write and approve the session, and the `allow` line to copy. Done when: snapshots updated on purpose
      with `UPDATE_SNAPSHOTS=1`, and with `RULES` off the card is what it was [needs: rules.commands (session-authority 4.6)]
      [provides: share.rules]
- [ ] 5.7 The Home tab (`homeBullets`, `src/chat/slack/blocks.ts`), `src/chat/teams/teamshome.ts` and
      `src/chat/web/webhome.ts`: one bullet for `watch` when `RULES` is on. Done when: snapshots updated with
      `UPDATE_SNAPSHOTS=1`, `docs/commands.md` regenerated, and with `RULES` off the Home is what it was

## 6. A session on a person's own machine

- [ ] 6.1 No code of its own: prove in `src/chat/web/watch.test.ts` that a session of the local web chat `aven
      start` runs (`orch web` today; its owner the chat's one local person) is shared by its owner, watched from another node
      through a fake link, written into and approved for like a Slack thread (design D10)
      [provides: share.local-session]

## 7. Docs and the ledger

- [ ] 7.1 `docs/rules.md`, a section "Letting somebody into a session": the three verbs and what each shows,
      every new way in needs the owner or a written rule, the lines in the conversation, a session on your own
      machine (`aven start`), one person under two names. Done when: each command runs as written against a
      scratch installation
- [ ] 7.2 `docs/hub.md`: watching another node, one ask at a time, its deadline, what the hub sees. Verify with
      `src/doclinks.test.ts`
- [ ] 7.3 `docs/security.md`: a watching thread copies the session into the watcher's chat; the conversation is
      kept in memory only; one record line per watch ask
- [ ] 7.4 `docs/rollout.md`: the ledger row "Shared sessions (OpenSpec `shared-sessions`)": bucket 2, no flag,
      rests on `RULES=1`; watch: the record's size and the bot's memory; stages: merged, canary, production

## 8. Canary

- [ ] 8.1 Run the canary of design.md (Migration Plan, step 2) on the stage-1 installation and between two nodes
      one person runs in a test organisation; write what it proved into the ledger row

## Workflow follow-up

- Before review, run `node openspec/model/check-tasks.mjs --write` once all seven changes have their tasks, so
  every `needs` tag names the task it waits for.
- Archive this change after `session-authority` and `node-login`, whose specs it relies on.
