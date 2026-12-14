## Context

See `proposal.md` for why. Read on `docs/vision-target-architecture` (from `main` `026c1b6`), 2026-12-10:

- **The five gates** are listed in the proposal. Three more checks exist and stay as they are (D9).
- **A session** is a `ChatRecord` in `state.json` (`src/state.ts`), keyed by the conversation key
  (`thread:<ts>`, `dm:<conv>:<slug>`, `cmd:<user>:<slug>`, `cron:<id>:<slug>`, `a2a:…`; tenant and surface prefixes
  from `src/teamkeys.ts`). It has no owner. `TurnOpts.asker` (`src/turn.ts`) reaches only the brain's answer log;
  a queued turn (`QueuedTurn`, `src/queuejournal.ts`) loses it on replay.
- **The calls the bot sees.** `host` and `sources` are in-process MCP servers on each `claude` process's control
  channel (`src/hosttools.ts`, `src/hostrouter.ts`, `handleMcpMessage` in `src/claudeSession.ts`); the caller
  (`HostCaller`: project and conversation) is fixed at `sessionFor` (`src/turn.ts`). The project's `mcp` entries,
  the GitHub token and anything installed are used from inside the sandbox, past the bot.
- **One sandbox per project**: every session runs as root in one container; a session's control channel is a FIFO
  and a log under `/tmp/aven-sess/<key>/` (`src/sshdocker.ts`).
- **Questions**: `makeOnQuestion` (`src/turn.ts`) posts a `question` view and waits for `answer_q`
  (`src/chat/core/interactions.ts`), gated by `cleared`. Claude Code's permission prompts are off.
- **The `control/` requests** (`src/control.ts`): the CLI writes a request file, the bot takes it once. One kind
  today, one way, under the data root (`dataRoot()`), which the sources daemon also writes.
- **A node's operators** (`isOperatorNow`): with `OPERATOR_CONTROLS` off on Slack, everyone in the home workspace.
  Named people come from the driver's setting (`TEAMS_OPERATORS`, `WEB_OPERATORS`), the list kept in chat, or the
  local sign-in link, whose one person is an operator.

## Goals / Non-Goals

**Goals**
- One table and one check per node; every "who may" on the node asks it.
- Today's answers unchanged until somebody writes a rule, and a test that proves it.
- A text form, check inputs and commands exact enough for blocks 2 and 4 to 7 to quote.

**Non-Goals**
- Who a person is beyond the node's own chat (block 2); carrying asks between nodes (block 4).
- Rules with conditions, a deny or an order between them.
- Per-session limits on what the sandbox reaches directly; separating a project's sessions (R3).
- Changing who edits the sources: the registry, `/aven users`, `/aven operators`, `/aven grant`.

## Decisions

**D1. The check is the model's `allowed`, pure, in `src/rules.ts`.** With it: the text form (parse, format),
`fits` (a rule edit makes sense) and `beforeAsking` (the model's `hostAllows`). The tests carry the model's story
names. The shapes other blocks quote:

```ts
type Verb = 'call' | 'see' | 'change' | 'open' | 'watch' | 'write' | 'approve';
type Thing = { kind: 'tool' | 'session' | 'project' | 'context' | 'node'; name: string; node?: string }; // no node: this one
type Who = { local: string } | { member: [org: string, email: string] } | { group: [org: string, name: string] }
         | { from: Thing } | { nodes: string };
interface Rule { who: Who; may: Verb; on: Thing; since: number; until?: number; by: string; source?: string } // source: a derived rule's
interface Ask { id: string; from: string; org?: string; person?: string;      // person: a session's owner, or the asker
                session?: { id: string; project: string }; act: Verb; on: Thing; // project: the sending node's word
                conversation?: string;                                           // where a person's ask was made
                edit?: { allow: Rule } | { revoke: Rule } }                       // block 6 adds its edits
interface Facts {                                               // `src/rules.ts` is the reference
  node: string; nodes: readonly string[]; now: number; maxGrant: number;
  operator(person: string): boolean;                           // the node's operators, and `cli`; never an `mcp:` person
  sessionProject(session: Thing): string;                      // this node's sessions; '' for none
  owner(session: Thing): string;                               // '' only for a session nobody owns (D5)
  projectOrg(project: Thing): string;                          // who.context; '' for a local project
  holds(org: string): boolean;                                 // who.context: the node holds the organisation
  validSignIns(by: string, org: string, node: string): readonly SignIn[]; // who.verify: what `by` verified for `node`
  plugged(project: Thing): ReadonlySet<string>;                // the tools plugged into a project
  risky(tool: Thing): boolean;                                 // the holder's word
  lastToolEdit(project: Thing): boolean;                       // block 6: a tool edit to undo
  peer(node: string): boolean;                                 // a pinned peer, heard in no organisation's name
  localGroups(person: string): ReadonlySet<string>;            // what the node's own endpoint said of the person
}
allowed(ask: Ask, rules: Rule[], facts: Facts): { ok: true; by: 'owner' | 'operator' | Rule } | { ok: false };
```

`allowed` is the model's three clauses: the thing is here; from elsewhere only a member node; then the owner asking
on the node, an operator asking there to `change` a session, which is how its rules are written (`by: 'operator'`),
or a rule in force that covers the asker. `fits` adds the model's two conditions on a rule: one that names an
organisation, as who or as the context it is about, needs `holds(org)` (`orgsNamed`), and a who that is one session
ends within the longest grant unless that session is nobody's and on this node (`timeBoxed`).

A `local` who may be a set (`slack:*`, `slack:T0HARB/*`, `mcp:group:support`); it covers what the union of the
model's `Local(p)` over its people would. Text form: who `<surface>:[<tenant>/]<user>|*|group:<name>`,
`<org>:<e-mail>`, `<org>:group:<name>`, a thing, `nodes:<org>`; a thing `<kind>:[<node>/]<name>`, where a session's
name is its conversation key and a `<node>/` prefix is a segment without `:` before the first `/`. The first word
before `:` is a surface (`slack`, `teams`, `web`, `mcp`), a kind, `nodes`, or else an organisation.
*Rejected:* Cedar (`@cedar-policy/cedar-wasm` 4.15.0, Apache-2.0, per the prior-art study): conditions, `forbid`
and a schema, run in WASM, for a check of nine lines over rows; its verified analysis needs native cvc5 and is
not in that package. *Rejected:* Biscuit or UCAN tokens: the caller carries the authority and narrows it offline;
here the holder checks its own table, and a revoke is one journal line, with no revocation list to hand out.

**D2. Derived rules are computed at each check, never stored.** `derive(registry, state)` in `src/ruletable.ts`
calls the functions that decide today, so it cannot drift from them:

| Source | Derived rules |
|---|---|
| the node's operators (`isOperatorNow`, and the home drive gate in front of it) | none: they own everything on the node but sessions, and write a session's rules by the check's second clause. An operator the home allow-list leaves out is none, as the router asks the actor gate before the operator one |
| an organisation the node holds (`who.context`) | `<org>:group:<its operators group> see context:<org>` |
| `workspaces`, `teamProjects` | `<s>:[<T>/]* see project:<p>` for each project `p` tenant `T` serves |
| `teamAccess` (`effectiveAccess`) | open: `<s>:[<T>/]* open project:<p>` and `… write project:<p>`; allow-list: the same per listed user and admin |
| `messaging.accept` of `p` | `<inst>/<agent>` → `project:<inst>/<agent> open project:<p>`; `<agent>` → `project:<agent> open …`; `*` → `project:<q> open …` per project `q` all of whose sessions' conversation keys (each chat workspace serving it, its shadow conversations) carry `p`'s domain, as `domainOfKey` reads them; `user:<e>` → `mcp:<e> open …`; `group:<g>` → `mcp:group:<g> open …` |
| tools plugged into `p` today (`mcp` entries; `host`, `sources` as `routesFor` registers them) | `project:<p> call tool:<name>`; a `tools` field (`shared-tools`) derives none |
| live grants (`activeGrants`) | `project:<p> call tool:github.<capability> until <end>` |

A rule derived for the people of a chat surface answers the question today's gates answer: who may post here. So
a derived `write` covers an ask only when it is made in the session's own conversation (`Ask.conversation` is the
session's key). An ask from anywhere else, which only `shared-sessions` and `node` bring, finds the owner and the
written rules. A written rule on a project still covers its sessions, and `revoke slack:* write project:<p>` stays
one line. *Rejected:* marking some sessions private in the derived table (a second notion, and wrong for a private
channel's thread).

Bucket 2 rests on one table-driven test (over the prod-shaped and home-shaped registries and states, with
`OPERATOR_CONTROLS` on and off, every person × project × verb gets the same answer from today's function and from
`allowed` over `derive`) and on two steps. First the check runs beside each gate that answers an ask (the operator,
viewer and drive levels, `cleared`, `accept`): the gate still decides, and a difference is one log line (`rules
differ`: gate, verb, thing, both answers, no text), for one release on the canary and one on production. Then those
gates call the check; the tools and grants gates stay sources of derived rules, whose calls meet the check per call
with `RULES=1` (D6). *Rejected:* one step (a fixture can miss a shape that prod has); moving the configuration into
the journal (a second copy that drifts, and not default-preserving).

**D3. A `revoke` works on derived rules.** The journal keeps the revoked triple (who, verb, what), and the table
leaves out every derived rule that matches it, whatever its source does later. This is the model's
`noRuleNoCallTest`, and it gives fewer rights than the node's operators in two lines without block 6.
*Rejected:* derived rules changed only at their source: narrowing the bot's own tools would need a new config field.

**D4. The journal has one writer.** `rules.jsonl` beside `queue.jsonl`: `{"op":"allow","rule":{…},"ask":"<id>"}` and
`{"op":"revoke","rule":{"who","may","on"},"by","at","ask"}`. The fold: `allow` adds a written rule; `revoke` drops
the matching written rules and adds the triple to the revoked set. Replay tolerates a torn line as
`pendingFromJournal` does. The bot alone writes it: the command line asks with a request that has an answer.
`control/ask-<id>.json` in the installation directory (directory 0700; not the data root, which the sources daemon
writes) holds the ask and its deadline (two minutes for the commands of this change, never more than ten), and the
bot answers in `ask-<id>.answer.json`. The bot takes a request by renaming it, within seconds: one not taken after
5 s is withdrawn by the command, which says `the bot is not running` and exits 2. A request the bot finds after
its deadline is removed and never acted on, so nothing waits for the bot to start. Every later command that
asks the bot (`node`, `config-writes`) is this one kind; today's one-way `run-<id>.json` stays where it is. `aven
rules` asks the bot like the other two: the table is the bot's.

Organisations write nothing here. The table reads the node's contexts (`who.context`) at start and at reload, and
derives each one's see rule (D2). A written rule that names an organisation counts only if the node holds it and
the rule's `since` is not before the context's `at`, the moment of the join. At each read the table appends a
`revoke`, `by: leave`, for every written rule that fails this (`leaveTakesItsRulesTest`,
`leaveTakesTheContextsRulesTest`, invariant 10). So joining and leaving (`organisation`) write no rule and need no
running bot, and a leave followed by a join while the bot was down still starts the context clean. Nothing else
falls with a leave or a `revoke`: a rule stands by what it names, not by the right of whoever wrote it.
*Rejected:* the CLI appending itself (two writers); `state.json` (not append-only, and the journal keeps who
allowed what); a request that waits for the bot to start (a file left behind would act with the operator's
authority at some later boot).

**D5. Owner and speaker, always written.** `ChatRecord.owner` (a `<surface>:<id>`) is set when a person's message
creates the `ChatRecord` and never changes; `restartSession` keeps it; a `ChatRecord` a routine, a poller or another
agent's task creates gets none, and its turns no speaker. A turn the bot starts in an owned session (a queued turn,
restart recovery) carries the speaker of the turn it continues. A session of a person's own client
(`shared-tools` D15) has no `ChatRecord`: its owner `mcp:<e-mail>` is read from its id `mcp:<e-mail>:<slug>`, and
each of its requests has that owner as its speaker. The speaker is `TurnOpts.asker`, now also kept in
the engine's `current` map, `inflight.speaker` and `QueuedTurn.speaker` (replay passes it). Bucket 2: nothing reads
them without the flag, and sessions opened before it is turned on have owners. *Rejected:* an owner per turn
(rights per turn wait for a consumer).

**D6. One seam for the calls the bot sees.** At `sessionFor`, each host route's `handle` is wrapped: a `tools/call`
passes `beforeAsking` (the speaker may write, or nobody speaks in nobody's session; plugged holds by registration;
a risky call was approved) and `allowed` as a `call` on `tool:<server>` (`host`, `sources`) in the owner's name; it is recorded, and
a refusal is a tool error that names the reason. Handshake and the tool list pass untouched. A messaging tool's task
is also an `open` or `write` ask that the receiving side decides, as `accept` does today. *Rejected:* a check inside
each tool: several places again.

**D7. Approval reuses the agent question.** Risky calls and their approval are this block's; block 5, Shared tools,
is their first consumer: no tool the bot serves today is risky. Risky is the word of the route that serves the tool,
which takes it from the holder's definition. A
routine's session has nobody to approve for it but who a rule names, written by its node's operators. A risky call
holds its MCP answer and registers a `PendingQuestion` with *Approve* and *Refuse*, shown by the `question` view on
all three drivers with the tool, the function and the arguments as they will be sent; arguments past the view's
text limit refuse the call, so nothing is approved unseen. `answer_q` asks `allowed(approve on the session)`
instead of `cleared`. Ten minutes; the route's
per-call timeout is raised only for a server with risky tools. After a restart the pending call is answered "not
approved", which keeps host-tools' "every pending call is answered". *Rejected:* Claude Code's permission prompt:
the sessions run with it off, and its state lives in the CLI, outside the record.

**D8. What the bot does not see stays with the project.** MCP entries in the registry (stdio or URL, gateway routes
included), the GitHub token and anything installed are plugged in for the whole project: the bot does not see
their calls. `rules` shows their
derived rules as not checked per call; `allow` and `revoke` refuse rules about them. So `/aven grant` is not
re-spelled as `allow`: it lends a GitHub capability to a whole project, byte for byte as today, and each live grant
shows as a rule with an end. *Rejected:* routing `allow … tool:github.*` to the grant: two defaults for one command,
and a second answer to "who may grant" beside project-grants' "whoever may run `/aven reload`".

**D9. Today's three chat levels become three asks.** Texts stay as they are.

| Today | Ask |
|---|---|
| viewer verbs (`VIEWER_VERBS`, `src/chat/core/commands.ts`): status, access, memory, prompt, home, the list verbs | `see project:<p>`; a verb outside a project's conversation: some project of the caller's workspace |
| drive (`createActorGate`): a mention, a DM, `/aven <question>`, the drive verbs | `open project:<p>`; a reply or a button (`cleared`): `write session:<key>` |
| operator (`isOperatorNow`): reload, usage, asks, operators, model and effort, grant | `change node`; its list verbs `see node` |
| `accepted`, `acceptsWho` (`src/messaging/service.ts`) | `open project:<p>` from an agent's session or an endpoint person |

So the node's operators, and whoever a rule lets `change node`, run the operator commands and write any rule on the
node, a session's included. To watch, write into or approve for somebody's session a node's operator writes a rule
first, and the owner reads it in `rules`; from another node she is nobody special. Not callers in this change:
`guardTeam` (an unresolved home tenant fails closed: health, not authority); `/aven users` (it edits a source; a
client workspace's admins are that source's owners by the registry's `workspaces` entry); `review auto`'s owner
workspace (where reviews are posted). `/aven users allow @person` keeps its meaning, a client workspace's list;
`docs/rules.md` and the Home bullet say so, since `allow` now also begins a rule.

**D10. The record.** `record/<YYYY-MM>.jsonl` in the installation directory, one line per decided ask:
`{at, ask, via: chat|cli|session|link, from, org?, person?, session?, speaker?, approver?, act, on,
answer: done|refused, by?: 'owner'|'operator'|<rule text>, why?}`. No text, no tool input or output. Every ask
gets its line: a message in a chat is a `write` or an `open`. A month's file stays until the node's operator
deletes it; nothing reads old months. *Rejected:* the event log (optional, raw bodies) and the usage log (one line
per turn, not per ask).

**D11. One flag, and named operators first.** `RULES=1` turns on the journal, the commands, the per-call check,
approvals and the record. At boot it stops, with one sentence, on an installation where everyone is the node's
operator: rules need to know whose the node is. The stages without the flag (D2) still answer as today there.
*Rejected:* two flags: commands without the per-call check would write rules that nothing enforces. *Rejected:* a
special case in the check for an installation that names nobody: it kept a session's rules with its owner, and
leaked through a rule on the session's project or node.

## New words

None of this block's own. `speaker`, `risky` and the longest grant come from the model; `derived` and `written`
rules, the `journal` and the `record` are in `docs/glossary.md`; `surface` comes from the code.

## Model

Against the model of 2026-12-10 (66 stories).

| In `openspec/model/aven.qnt` | Realised by the requirement |
|---|---|
| `allowed`: `nodeOf(a.on) == a.to`; `accepts` for another node | The node that has the thing decides |
| `allowed`, first clause: the owner on the node itself; `inForce`; `within`/`inside` | Without a rule the answer is no |
| `allowed`, second clause: a node's operator asking there to `change` (guards: she enters a session without writing a rule; she is believed from afar) | Without a rule…; A session has an owner and a turn has a speaker |
| `covers`, `reaches` (orgs, members, local, claimed session, nodes) | The deciding node judges who a rule covers |
| `owns`, `owner` (none for `s7`); the speaker of `Ask` | A session has an owner and a turn has a speaker |
| `sessionAsks` names the owner, or nobody | A session acts as its owner |
| `hostAllows`: the speaker writes, or nobody speaks in nobody's session; plugged; risky approved | The session's node checks before the session asks; A risky call waits for an approval |
| `fits` for `Allow`/`Revoke`: about the thing, later than now, `orgsNamed` held (`hasCtx`), revoke matches | Writing a rule is a change of its thing |
| `timeBoxed`, `MaxGrant` | A rule for one session ends within four hours |
| `perform`: the node stamps; `Revoke` removes | Writing a rule…; The journal keeps the written rules; The table has two sources |
| `join` writes the see rule; `leave` takes the organisation's rules back | Holding an organisation lets its operators see its context; A rule about an organisation lasts one stay in it |
| `perform`'s `shown`: a container shows what may be seen, one by one | `rules` lists every rule that reaches a thing |
| `rules0` "how it works today" | Derived rules answer as today |
| 1 `nothingWithoutARule`, 2 `rulesComeFromOwners` | the check's four requirements; Writing a rule…; A rule for one session… |
| 7 `sessionActsAsOwner` | A session acts as its owner |
| 8 `onlyWhatIsPlugged`, `riskyWasApproved`, `onlySpeakersCause` | The session's node checks…; A risky call waits…; Only the calls the bot sees… |
| 10 `rulesKeepToTheirPin` | Writing a rule… (held organisation); A rule about an organisation lasts one stay in it |

Stories, each a unit test of the same name in `src/rules.test.ts`: `projectRuleTest`, `noRuleNoCallTest` (without a
rule); `operatorWritesTheRuleTest`, `operatorNeedsTheRuleTest`, `localIsLocalTest` (a node's operators and
sessions); `pluggedIsNotAllowedTest`, `ownerRightsOnlyTest`, `operatorJoinsTest`, `operatorJoinsNoRightsTest` (acts
as owner); `routineTest`, `routineIsNobodyTest`, `noSpeakerOnlyInARoutineTest`, `endlessRuleOnlyForOwnRoutineTest`
(nobody's session); `noSelfGrantTest`, `ruleAboutAnotherThingTest`, `ruleNeedsItsOrganisationTest`,
`ruleOnAContextNeedsItTest`, `ruleForAContextNeedsItTest` (writing a rule); `grantTooLongTest`, `grantTest`,
`grantEndsTest`, `grantRevokedTest` (a rule for one session); `approvalNeedsARightTest`,
`neighbourCannotApproveTest` (a risky call); `contextsStayApartTest`; `sandboxNeighbourTest` (R3: the borrowed call
passes). The rules part of `leaveTakesItsRulesTest` and `leaveTakesTheContextsRulesTest`, and the cross-node parts of `grantTest`,
`otherOrganisationTest`, `wholeNodeRuleTest` and `notAMemberTest`, run against `allowed` and the journal with
fixture facts; delivery is block 4's.

Refinements the model does not have: a `local` who naming a set; a session another agent's task opened is nobody's,
like a routine's (the `open` of each task message was checked instead); the check beside the gates before it
replaces them; tools the sandbox calls directly are outside the model, as `borrow` is; a derived `write` counts
only in the session's own conversation (the model does not tell a derived rule from a written one); the model's
`join` and `leave` write and take back rules at once, where the table derives one and takes the others back when
it reads the contexts; the model's nodes always name their operators.

## Risks / Trade-offs

- **[R3] The sessions of one project share a sandbox.** They run as one UNIX user in one container, so one session
  can write into another's control channel and the bot charges the call to the other session, in its owner's name
  (`sandboxNeighbourTest`). What still holds: only tools plugged into the project, and a risky call waits for a
  person in the other session's thread (`neighbourCannotApproveTest`). → Accepted and written in `docs/security.md`.
  What would reduce it later: a UNIX user per session owning its channel, or a sandbox per owner.
- **[A node's operators in a session] A node's operator may let herself into any session on her node.** → Only by a
  rule: it shows in `rules` under her name for the owner to read and is on the record. From another node the same
  person is a member like any other (`localIsLocalTest`).
- **[Named operators first] `RULES=1` does not start where everyone is the node's operator.** There every home
  user would own the node's things and could let themselves into a colleague's direct-message session. → One
  sentence at boot; `docs/rules.md` says how to name them. The two stages without the flag run there unchanged.
- **[The owner reads more] `rules` shows a session's owner the rules on its project, context and node that reach
  it**, with who wrote them. → That is the point: nobody enters a session by a rule its owner cannot read.
- **[Client admins] A client workspace's admins write derived drive rules but own nothing on the node.** → Their
  source is listed as such; the registry's `workspaces` entry is the owner's word that delegates it.
- **[Revoked for good] A revoked derived rule stays out when its source comes back.** → `rules` lists it as revoked
  with who and when; an `allow` writes it back.
- **[Another node's word] The project of a remote session is what its node says** (R5). → The holder's rules are
  its only protection, as the model states. A session of another node is never nobody's here: its rules end.
- **[A routine's rule without an end] It outlives whoever wrote it.** → It is in `rules` with its writer and date, and a
  `revoke` ends it; a routine's risky call still waits for a person a rule names.
- **[Volume] One record line per message and per served tool call.** → Monthly files, no text, the usage log's
  retention.
- **[Refactor] Five gates move to the check.** → Two steps (D2): a release beside them on the canary and one on
  production with no `rules differ` line, then the switch; every existing test and Slack call snapshot unchanged.
- **[Names] An organisation named like a surface or a kind cannot be named in a rule.** → Block 2 refuses such
  names (assumed of `who.entry`).
- **[Viewer-level operator verbs] With the home workspace on an allow-list, an operator it leaves out runs `usage`
  and `grant` (and with `OPERATOR_CONTROLS` `operators`, `model`, `effort`) today; the table, which has one operator
  level, refuses them.** → Accepted as a narrowing at step 2: it takes rights away and gives none. The equivalence
  test lists these asks one by one (`RESTRICTED.known`), so nothing else can hide behind it.

## Migration Plan

1. Beside (no flag): the derived table and the check run beside the five gates, the gates decide, a difference is a
   `rules differ` log line; owners and speakers are kept. One release on the canary, one on production; the ledger
   row's first stage.
2. Switch (no flag): with no difference logged, the gates call the check. The equivalence test and the snapshots
   show nothing changed.
3. Canary: operators named, then `RULES=1` on a release that has step 2. It shows that `rules` lists who may do what today (against `/aven
   users`, `/aven operators`, `/aven access`); that after `revoke project:<p> call tool:sources` a second test
   account's session is refused and the node's operator's is not; that a 30-minute grant to one session works and
   ends; that a node's operator enters a session only after writing a rule; that a restart keeps all of it; and that
   the record holds the lines. A scratch node that serves nobody may run `RULES=1` on a release that has step 2
   ahead of this canary, to build and smoke-test the other blocks' scenarios; an installation that serves people
   follows these steps.
4. Prod: `RULES=1` after the canary. Nothing to migrate: an empty journal is today.
5. Rollback: unset `RULES`; the journal and the record stay on disk, unread. Steps 1 and 2 roll back with the
   release; older releases ignore the new fields.

## Open Questions

- Is 4 hours, today's `/aven grant` limit, the right longest grant for one session? Recommended: yes.
- Should `/aven users` in a client workspace be retired when `RULES` becomes the default, so that only owners write
  rules? Recommended: yes, with the flag's retirement.
- `rules <who>`, everything one person holds on the node, is not in this change: the inventory's "who can reach
  it" answers per project. Wanted?
