## Context

See `proposal.md` for why. Read on `main` `6138ed2`, 2026-12-13.

- **A chat driver** (`src/chat/driver.ts`) is what the core and the turn engine post to. The web one
  (`src/chat/web/driver.ts`) sends nothing anywhere: each `post`, `update` and `mark` is a line in the
  conversation's journal (`Conversation`, `src/chat/web/history.ts`), numbered from 1, and a browser that
  reconnects asks for the lines after the last number it has (`since`).
- **Surfaces** (`src/chat/root.ts`): one engine, one set of pollers, and each running driver a plugin with its own
  conversation keys (`web:thread:…`). A question's buttons, Stop and the queue are the core's.
- **The link** (`src/messaging/nodelink.ts`): `send(to, ask)` carries an ask with `input` to a member node and
  returns its one answer, at most 256 KiB, by a deadline; `onAsk('<verb> <kind>', handler)` says what acts on it.
  Nothing acts on `open project` yet, so such an ask is answered `refused: not allowed`.
- **What a node opens** to another is already answered (`node-login` D14): a card per project that an `open` rule
  opens to the organisation. A rule on `context:bluefin` covers every project that names Bluefin.
- **A person's ask** is sent only for somebody signed in at the organisation's identity provider
  (`prepare`, `src/messaging/link.ts`). An organisation may name none, and then nobody can sign in.

## Goals / Non-Goals

**Goals:**
- From the web chat of one node, see the projects the organisation's other nodes open to it and talk to their
  agents as to the node's own.
- The project's node decides, with its own rules, at every message.
- Nothing new on an installation in no organisation, or with no `open` rule.

**Non-Goals:** what `proposal.md` puts out of scope.

## Decisions

**D1. The project's node runs an ordinary conversation, on a driver named `node-chat`.** Its surface (`src/chat/node/`)
is the web chat's without pages: the same journal, one per asking node and project, under the node's data
directory. The turn engine does the rest, so the session, its continuation, the queue, the steps,
Stop, questions and recovery after a restart are the ones every chat has. The journal's folder is named by the
asking node's name and key, so a node that takes a freed name later finds nothing. It runs wherever `RULES=1`
does, beside any other chat, and opens no connection: it is reached through the hub connection the node has.
*Rejected:* messages between agents as the carrier (`agent-messaging`, this change's first draft). They survive
restarts and offline nodes, but each is a closed task with one final answer: no steps, no Stop, questions as
text, a daily limit, and a session that would have to be stretched over several tasks. *Rejected:* opening the
other node's own web chat in a frame or a link: a node may run Slack only, or keep its chat closed.

**D2. Three things travel, each an `open project:<node>/<slug>` ask.** `say` (the text, and the thread it
continues, or none for a new one), `press` (a button of a message), `read` (D3). The project's node draws the id
of every message and answers `say` with it. So every step is checked by the same rule, a `revoke` ends the
conversation at the next of them, and the rules gain no verb. *Rejected:* `write` and `watch` on the session for
what follows the first message: those are block 7's verbs for somebody else's session, and here they would take
three rules where the operator means one.

**D3. The asking node's copy is the journal itself.** `read` names how many lines the asking node has. The other
node answers with the lines after that, cut at 256 KiB, as soon as there are any, or with none ten seconds before
the ask's deadline of one minute. The copy has the same lines under the same numbers, so it needs no position of
its own, its pages are rendered as the web chat's own, and after a restart of either node the next `read` goes on
where the copy ends. A person's message reaches the copy the same way; until `say` is answered the composer
keeps the text. A copy longer than the journal (a node restored from a backup) is dropped and read again.
*Rejected:* a push from the project's node: what is sent while the other node is away has to be kept and resent,
and a revoke would have to stop it.

**D4. Who reads when.** The asking node has one `read` waiting per project, while somebody has its room open or
while the copy holds a message that is not finished (a status line, the card of work that goes on, an open
question). A status line that only changed is held back up to ten seconds, so a turn of five minutes costs about
thirty asks. Each `read` is recorded as any ask, with no text.

**D5. The rule names nodes, until there is a provider.** `nodes:bluefin` trusts the other nodes of Bluefin, and so
whoever their operators let into their chats. The ask names the person as the asking node knows them, with their
display name; the agent and the conversation show both the name and the node, and the project's node holds them for
what they are: that node's word. So the link sends these asks for a person who is not signed in; every other
person's ask still needs a sign-in. A person who is signed in is named with the proof, and then a rule may name
them (`bluefin:mira@bluefin.example`). *Rejected:* waiting for an identity provider: none of the organisations in
use names one, and between nodes of one operator the node is the right word.

**D6. Somebody from another node is nobody special.** On the project's node they are `node-chat:<id>@<asking node>`
(in a rule `node:` alone already means the sessions of a node): the owner of the threads they open, never an
operator. One derived rule, `node-chat:* write node`, lets whoever writes in a thread speak in it, as a chat's own
people do; a derived `write` counts only in the conversation it is made in (`rules`), and a conversation is reached
only from its node (D1). A call that waits for an approval is refused there with a sentence that says so, as in any
conversation where nobody could approve it. *Rejected:* approvals from afar: that is block 7's `approve`.

**D7. The list is asked when a page opens.** The web chat puts the question of `node-login` D14 to each online
member node whose last answer is over a minute old, waits at most two seconds, and draws what it has. Kept in
memory, no timer. A project this chat already has a conversation with stays listed when its node is offline or no
longer opens it, so the conversation can be read. *Rejected:* `catalogue.json`, which keeps the tools a
configuration depends on; nothing here depends on an old list.

**D8. Only what works is shown.** The room renders the messages every web room renders, with two kinds of button:
Stop and a question's. The other node takes no other button, whatever it is sent, and only for a turn or a
question of that conversation. A message kind this release does not know is shown as its text, or as a line
saying that the other node runs another release. There is no file button, and `/` answers with one line that
names the node where commands are typed.

## Model

| Model (`openspec/model/`) | Here |
|---|---|
| `Open` on a project; `NodesOf` | D2, D5: every ask of the conversation |
| guard "a member node", the receiver's order | the link's, unchanged |
| `opensTo` | D7: what the navigation lists |
| guard "a person known only locally is believed from afar" | D5: such a person is shown, and no rule counts them |
| guard "a node's operator … is believed from afar" | D6 |
| `openIsNotWriteTest` | a conversation is reached only from the node that opened it |

## Risks / Trade-offs

- **[A node lets in whom it likes]** Whoever may use `laptop`'s web chat talks to `shop` with `shop`'s credentials.
  → The operator of `server` writes the rule and can name a project instead of the organisation; with a provider
  the rule can name people.
- **[The copy stays]** A `revoke` stops what comes next; what `laptop` already read is on `laptop`. → Said in
  `docs/security.md`.
- **[The other node is offline]** Nothing is sent and nothing waits: the person is told at once and the text stays
  in the composer. An answer that was on its way is in the journal, and is read when the link is back.
- **[Two releases]** The journal's lines are another release's. → D8; the fixture of one release is read by the
  tests of the next.
- **[A node that sends without end, or what nobody can read]** It is a member, not a friend. → What it may send a minute,
  what is kept and what one page draws are bounded; a bad line shows nothing; a button it wrote is signed for its own
  conversation and passes for none of this node's.
- **[The hub sees timing]** of a conversation: two names, sizes, times. → Accepted; contents are sealed.

## Migration Plan

1. Merge: bucket 2. Both nodes need this release; a node that runs an older one lists its projects and refuses the
   first message, and the person reads that.
2. Canary between two nodes one person runs: on the node with the project `aven allow nodes:<organisation> open
   context:<organisation>`, then from the other node's web chat a conversation of several messages, a question with
   options, Stop, a restart of each node during a turn, and `revoke`.
3. Production installations: the rule, written by their operator.

Rollback: `aven revoke` the rule, or the earlier release; the journals are then read by nobody.
