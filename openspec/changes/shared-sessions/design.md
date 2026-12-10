## Context

See `proposal.md` for why. Read on `docs/vision-target-architecture` (from `main` `026c1b6`), 2026-12-10.

- **A session** is a `ChatRecord` in `state.json` (`src/state.ts`), keyed by its conversation key (`thread:<ts>`,
  `dm:<conv>:<slug>`, `cmd:<user>:<slug>`, `cron:<id>:<slug>`, `a2a:…`). It keeps no conversation id: only
  `inflight.channel`, while a turn runs. `isPrivateKey` (`src/turn.ts`) is `/^(dm|cmd):/`.
- **What a session shows** goes through the turn engine's `ChatDriver.post` and `update` (`src/chat/driver.ts`) as
  `MessageView`s (`src/chat/views.ts`): status, answer, question, notices. Private replies (`postPrivate`) and the
  steps dialog (`trail`) are off that path. Live sessions are bounded by `MAX_LIVE` (100, `src/turn.ts`).
- **Who may reply.** A thread reply is taken when the session exists and the gate clears the person
  (`src/chat/core/messages.ts`); an agent's question is answered by `answer_q`, gated by `cleared`
  (`src/chat/core/interactions.ts`), into `PendingQuestion` (`src/turn.ts`). The chat itself decides who can post
  in a thread or a direct message.
- **Scrubbing.** `scrubText` (`src/scrub.ts`) runs in `ClaudeSession` (`src/claudeSession.ts`) on what people type,
  before the agent sees it. The bot's own messages are not scrubbed.
- **History.** The web chat keeps one JSONL per conversation and streams it after `Last-Event-ID`
  (`src/chat/web/history.ts`, `server.ts`). Slack and Teams keep nothing; their history is the platform's.
- **A private place per person.** `openDirect` opens the person's direct conversation with the bot on Slack and
  Teams; the web has none and answers a private question where it was asked (`src/chat/web/driver.ts`; design D6a of `web-chat-driver`).
- **The hub** limits envelopes that wait (per sender and recipient), not throughput (`docs/hub.md`).
- **Prior art.** Happy (MIT) wraps `claude` in its own CLI, relays the session to a phone app, and shares a session
  per person as view, edit or admin with a separate right to answer permission prompts. Its server forwards
  approvals only, and records nobody as the one who decided.

This change rests on `rules` as drafted: `allow`, `revoke` and `rules` in every chat; `allowed(ask, rules, facts)`
over the derived and the written rules; a session's owner and a turn's speaker (`TurnOpts.asker`,
`inflight.speaker`, `QueuedTurn.speaker`); the per-call check of the speaker; risky calls waiting for an
approval in the session's conversation; the record. And on `node` as drafted: an ask `{deadline, person,
session?, act, on}` with one answer or none, at most 256 KiB, another node's thing written kind first
(`session:<node>/<id>`) in any command. A name keeps the key it was first proved with, so "from `server`" means
that machine; this change checks nothing of its own about it.

## Goals / Non-Goals

**Goals:**
- `watch`, `write` and `approve` on one session, given and taken back by rules, on the session's node and from
  another node, with the record naming who did what.
- Today's behaviour, byte for byte, wherever nobody shares or watches.

**Non-Goals:**
- A second way to write a rule, rights per turn, or a session's history before the node last started.
- Separating the sessions of one sandbox (R3). A writer's turn reaches the sandbox as any turn of the session does.
- A session another node's person or agent opens: it answers through task messages (`node`).
- Watching, writing into or approving for a coding agent the node did not start; its connection to a project's
  path is a session with no conversation (`shared-tools` D15). A terminal client of the node's own (D10).

## Decisions

**D1. Sharing is a rule on the session.** `allow <who> watch|write|approve session:<id> [for <n>m|<n>h | until
<time>]`, as `rules` defines it, by whoever may `change` the session: its owner, the node's operators, or whom a rule lets.
The ⚙️ Session card, which already shows the session's id and owner, adds who may watch, write and approve, and the
`allow` line to copy. A routine's session is shared by its node's operators only: no owner clause applies to it.
*Rejected:* a `share` command (a second spelling of one rule, and a second thing to revoke); one level that
bundles the verbs (Happy's view/edit/admin): the three verbs are the levels.

**D2. Every new way in needs the owner or a written rule, and that is `rules`' own requirement.** What the
configuration gives, it gives in the session's own conversation (`rules`: the chat still decides who can post in
a thread or a direct message). An ask from a watching thread or another node is made outside that conversation,
so `allowed` counts the owner and the written rules for it, and nothing derived. This change adds nothing to the
check: it only says where each ask was made (`Ask.conversation`: the watching thread's, or none from another
node). No derived rule gives `watch` or `approve`, so this matters for `write`; `revoke slack:* write
project:<p>` stays one line and a written rule on a project still covers its sessions. A turn started this way
keeps where it came from and, from another node, the proof that came with it, and every call of it is checked
the same way. *Rejected:* a check of this change's own, `rules`' `allowed` called over the written rules only (the
first draft: a second caller with other inputs is a second meaning of the check, and the rule belongs where
rules are derived). *Rejected:* an exception in `rules`' derived table for private sessions (it breaks "a rule on
a project covers its sessions" and is wrong for a private channel's thread); a list of private keys (a second
notion).

**D3. One conversation per session, in memory, fed where the engine already posts.** A new pure
`src/conversation.ts` keeps, per session, messages by id, each with its position, its speaker (for a person's
message) and its text (D4). Every change takes the next position, so a message's latest version moves it forward
and a watcher gets each message once, in its latest version. It is fed by a wrapper around the driver the engine
uses for the session's key (`post`, `update`; `postFiles` as file names) and by `acceptTurn`, which adds the
person's message scrubbed as the agent receives it. It keeps up to 64 KiB, oldest dropped first; a watcher behind
that gets what is kept and the number missed. It lives while the session is in the engine's live map and starts
again, under a new epoch, when the session or the bot starts again. *Rejected:* a journal per session on disk
(writes for everybody, a retention question, and the web already has one); reading back the platform's history
(three platforms, three APIs, Slack's rate limits, and a direct message the bot may not show anyone else).

**D4. Text, not views.** A pure `conversationText(view)` turns a `MessageView` into lines any chat can
show. A question or an approval also carries its id and options, so the watcher's side can offer them. *Rejected:*
sending views across nodes (they carry platform references and action ids, and the other node may run another
release or another chat).

**D5. One read, two readers.** `events(session, after, wait)` returns what is past `after`, as soon as there is
any, or nothing when `wait` runs out. A watching thread on the session's node calls it in process; another node
through a `watch` ask. *Rejected:* a push from the session's node
(subscriptions to keep and to end on revoke, and envelopes that wait at the hub while the watcher is away).

**D6. Between nodes, one `watch` ask at a time.** The ask names the session and `{epoch, pos}`, with a 60 s
deadline. The session's node checks it when it arrives (the link's order) and again before the answer leaves,
answers as soon as anything is past the position or ten seconds before the deadline, and cuts at a message's end
under 256 KiB. So a `revoke`, a leave or a proof's end stops watching within one ask. Each ask is recorded as any
ask: about 60 lines an hour per watcher, with no text. *Rejected:* a lease (state on both nodes, and a revoke that
waits for the lease); one ask per message (a hub envelope per status tick).

**D7. The watching thread.** `/aven watch <session>` (`session:<node>/<id>` for another node) asks `watch` once.
When allowed, the asker's node opens a thread in the asker's direct conversation with the bot (`openDirect`) under
a first line naming the session, its node and a ✖ Stop button. On the web, which has none, the thread is opened in
the private conversation the command was typed in; in a room the command says so and opens nothing. Each message
is posted once and edited in place when it changes (a map from the message's id to the posted reference). A
question or an approval is posted as today's `question` view, whose buttons send `write` or `approve` asks. It
stops on ✖ Stop or `/aven watch off`, on a refusal, on two asks without an answer, after one hour without a
change, each with a last line saying which, and silently when the watcher's node restarts: it lives in memory, at
most ten per person. *Rejected:* keeping watching threads in `state.json` (a restart is rare, and `/aven watch`
opens a new one); posting into a channel (others there would see what only the asker may).

**D8. Writing and answering from elsewhere.** A `write` ask carries `{text}` (at most 16 KiB, no files) or `{qid,
answer}`; an `approve` ask `{qid, answer}`. The session's node checks it (D2), posts the text into the session's
conversation as the bot's message naming the speaker and, from afar, the node ("Mira of Bluefin, from `server`:
…"), and starts the turn with `liveTurn`, the speaker being that person with where they wrote from. It answers
`ok` once the turn is queued; the outcome reaches the writer by watching. An answer goes to the `PendingQuestion`
as `answer_q` would; an approval to `rules`' approval wait. To post, a `ChatRecord` gains `conv`, its
conversation, set when it is created; a session created by an older release has none, and a write into it is
refused until it has a turn in its own chat. *Rejected:* the turn's outcome in the answer (a turn takes minutes,
longer than any deadline); a write that skips the line in the conversation (the others in the session would not
see who spoke).

**D9. Everybody in the session sees who else is in it.** The session's node posts one line into the session's
conversation for each act that writes or takes back rules on the session (an `allow`, a `revoke`, the takeback
after a leave),
naming the rules, who acted and from which node; and one line the first time a person starts watching it in the
conversation's epoch. A rule on what holds the session is not announced there; `rules` shows it. This is what
makes a node's operator letting herself in visible to the owner. A session with no conversation, as a person's own
client's (`shared-tools` D15), gets no line; `rules` shows its rules. *Rejected:* a private note to the owner (the
others in a thread would not know); announcing every watch ask (60 lines an hour).

**D10. A session on a person's own machine is opened in its web chat.** `aven start` runs the web chat when it
names no driver; its sessions are the node's, shared by rules like any other. A coding agent the person starts in a
terminal is no session of the node; its connection to a project's path of the people's endpoint is one with no
conversation (`shared-tools` D15), so a `watch`, `write` or `approve` of it is refused: there is nothing to show
or write into. *Rejected:* a terminal client (`aven watch`, `aven open`): no story of `docs/vision.md` needs it, the
web chat on the same machine already shows and drives the session, and it asks who the command line is, which
`rules` (the node's operators) and `node` (the person signed in there) answer differently. Wrapping a host
`claude` as Happy does: the process would act outside every rule, the bot cannot see it, and it would need the
person's tree mounted into the sandbox.

**D11. No flag of its own.** Nothing here runs without a person's act: a rule on a session, a `watch`, a write
from a watching thread. All of it rests on `RULES=1`: without it there is no `watch` command, no
wrapper and no kept conversation. Asks go only to member nodes of an organisation the node holds, and a node holds
none until its operator joins one. With `RULES=1` and nobody sharing, the wrapper keeps the conversation in memory
and changes no call. *Rejected:* a `SHARING` flag (a second switch for paths that already need a rule).

## New words

- **watching thread**: the place in a person's own chat where a session they watch is shown and answered. No
  kernel word names a place; "session" is the thing watched, not where it is shown.
- **position**: how far a watcher has read a session's conversation (an epoch and a count). The link gives one
  answer per ask, so the next ask must say where to go on from.

## Model

| Model (`openspec/model/`) | Here | Stories |
|---|---|---|
| `maySession(s, p, Watch)`; guard "a rule for one member serves any member" | D6; *Watching another node is one ask at a time* | `watchFromAfarTest`, `shareIsPersonalTest` |
| guard "anybody may write into a session" | D2; *Writing from elsewhere needs the owner or a written rule* | `watchIsNotWriteTest`, `openIsNotWriteTest` |
| guard "a session asks in the speaker's name"; invariants 7, 8 (`rules`) | D8: every write is a turn through `liveTurn` with its speaker | `sharedSessionTest` |
| guard "a member is proved by somebody else's sign-in on the node" | the link's order; D6 | `shareNeedsHerSignInTest` |
| guard "a person known only locally is believed from afar" | D6 | `localIsLocalTest` |
| guard "an owner is believed from afar" | the owner from another machine needs a rule naming him | *The owner on another machine* |
| guard "a rule taken back stays"; R4 | D2, D6: checked per call and per ask | `unshareTest` |
| `Change` on a session; `fits` | D1 | `strangerCannotShareTest` |
| guards "a node's operator enters a session without writing a rule", "… is believed from afar" | D1, D9 | `operatorWritesTheRuleTest`, `operatorNeedsTheRuleTest`, `operatorEntersTest` |
| guard "a risky call needs no approval" | D7, D8: Approve is an `approve` ask | `approvalNeedsARightTest` |
| a rule about an organisation lasts one stay in it: the model's `leave` drops such rules (invariant 10) | D6, D9 | *The node leaves the organisation* |

Not in the model: the conversation, positions and the watching thread (the model's `watch` is one ask); `rules`'
"what the configuration gives, it gives in the conversation" (the model has no chat that keeps people out of a
direct message).

## Risks / Trade-offs

- **[R4] A leave or a removal on the watcher's side** reaches the session's node only when the proof ends, at most
  the sign-in's hours later. → Accepted, as for every ask; a `revoke` on the session's node stops watching within
  one ask.
- **[R5] A rogue member node** can show what it watches to anybody on it. → Accepted; the rule names one person,
  and only that person's node can be held to it.
- **[What leaves the node]** A watching thread copies the session into the watcher's chat, under that chat's
  retention. → `docs/security.md` says so beside the retention table.
- **[A node's operators can let themselves in]** by writing a rule on the session. → The owner sees the line in
  the conversation (D9) and reads every rule that reaches the session (`rules`); and `RULES=1` starts only where
  the operators are named, so "the node's operators" is never everybody.
- **[The record]** about 60 lines an hour per watcher. → No text in them; a person watches a few sessions at most.
- **[Memory]** up to 64 KiB for each of up to 100 live sessions. → Bounded; nothing on disk.
- **[The hub sees timing]** of a watch: two node names, sizes, times. → Accepted; contents are sealed. One ask at
  a time keeps one envelope waiting per watcher.
- **[One person, two names]** Owen in his laptop's web chat (`web:local`) and Owen on `vm` (`bluefin:owen@…`) are
  two whos, and an owner is nobody special from afar. → A rule on the session names the second; `docs/rules.md`
  shows the line.

## Migration Plan

1. Merge: bucket 2. Without `RULES=1` nothing new exists; with it and nobody sharing, the Slack call snapshots and
   the files on disk are today's. Ledger row "Shared sessions (OpenSpec `shared-sessions`)" in `docs/rollout.md`:
   no flag, rests on `RULES=1`; watch: the record's size and the bot's memory.
2. Canary, on the stage-1 installation with `RULES=1`, and between two nodes one person runs in a test organisation
   at a test provider. It proves: a direct-message session shared with a second test account is watched, a reply
   from the watching thread is refused, then taken after a `write` rule; from the other node the same, an
   approval of a test tool marked risky, a `revoke` and a leave ending the watching thread at the next ask, a
   restart on each side; the session's conversation shows each rule and each watcher.
3. Production: nothing to switch. It starts when somebody writes a rule.
4. Rollback: the earlier release. Nothing is kept on disk but `rules`' journal and record.

## Open Questions

- Should the owner also get a private note when a node's operator lets herself into his session? Recommended: no,
  the line in the conversation is enough.
- Is one hour without a change the right end for a watching thread? Recommended: yes.
