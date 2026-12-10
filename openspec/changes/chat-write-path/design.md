# Design

## Context

See `proposal.md` for the why. What the code does today:

- `src/projects.ts` `loadProjects(path, env)` reads `projects.config.json`, checks every field (repositories,
  `gitFlow`, `driver`, `sandbox`, `sources`, `messaging`, `mcp` entries, gateway entries and their `oauth`,
  two projects asking the installation's client for one token request), reads `projects.d/<slug>.md`, and
  returns a registry. `RegistryRef.current` is swapped in place.
- `src/chat/core/operate.ts` `reload` runs the loader, swaps the registry, keeps the old one on failure, and
  answers that new prompts and tools apply to new sessions only.
- Nothing writes the configuration. The ops repository is the source: `deploy.sh export` pushes the overlay and
  copies `RUNTIME_FILES` and `OPTIONAL_RUNTIME_FILES` to the machine, and never deletes. `import` copies them back
  and prints `git status` (`infra/deploy/deploy.sh`, pinned by `src/chat/teams/deploy.test.ts`'s `runtime-files`
  test). The compose file mounts the installation directory read-write, so the bot can write there.
- `src/control.ts` is the command line's way into the running bot: a request file in `control/` (0600, in a
  0700 directory) that the bot claims by renaming. `session-authority` adds a request with an answer, in the
  installation directory; `node-login` and this change use it.
- Held messages are the pattern for a card that waits for a person: the `heldAsk` view (`src/chat/views.ts`), the
  `held_send` and `held_dismiss` interactions (`src/chat/core/interactions.ts`), and a record in `state.json`
  that survives restarts. `src/state.ts` drops a `proposals` key on every load, left from the retired dispatch.
- `src/hostrouter.ts` serves in-process MCP servers (`host`, `sources`) over the session's control channel. A
  call belongs to its session (`host-tools`).
- `src/scrub.ts` `scrubText` finds secrets by shape, deterministically.

What the other blocks give this one:
- `session-authority`: `allowed` (`rules.check`); the record (`rules.record`), one line per decided ask with `via`,
  `person`, `speaker` and no content; the speaker of a turn (`rules.session`); the commands' shape
  (`rules.commands`); and `RULES=1`.
- `shared-tools`: the registry's top-level `tools` list holds the node's tools, `{name, url, headers, risky?}`,
  with header values naming `${NAME}`, the bot's environment (or a gateway route's `oauth`). The bot calls them from its own host and
  serves each plugged one to a session as an in-process server, so no value reaches a sandbox. A project's
  `tools` field names what is plugged in: `<name>` or `<node>/<name>`. Plugging writes no rule and derives none.
  `tools.catalogue` asks a holder what it opens to an organisation.
- `node-login`: the link (`ask.link`), asks from afar (`ask.remote`), the `aven` command (`ask.cli`), and a name
  that keeps the key it was first proved with.
- `agent-inventory`: the picture (`inventory.document`) and the loaded configuration's fingerprint
  (`inventory.loaded-config`).

## Goals / Non-Goals

**Goals:**
- One code path for a change, whoever asks and from wherever; the rules decide and the record keeps.
- The smallest set of edits the stories need.
- Nothing new for an installation that does not set the switch.

**Non-Goals:**
- A general editor of the configuration. Every other field stays a hand edit in the ops repository.
- A project's `mcp` entries (see the proposal).
- Any change to how a tool is defined or called (`shared-tools`) or how a rule is written (`session-authority`).

## Decisions

**D1. Four edits, one function.** `src/changes.ts` adds to the ask's `edit` (block 3's `Ask`):

```ts
type ConfigEdit =
  | { plug: string }            // '<name>' or '<node>/<name>', on project:<slug>
  | { unplug: string }          // on project:<slug>
  | { undo: true }              // on project:<slug>
  | { define: ToolDefinition }  // on node:<self>, only together with its plug
```

`fits(edit, on, registry, history, facts)` and `apply(edit, on, registry)` are pure. One function,
`changeConfig(asks, via)`, runs `allowed` on each ask, then `fits` on each against the state the earlier ones
leave, then the store (D5), then `rules.record` for each. The chat, the proposal's Apply, the `control/` request
and the link all call it. *Rejected:* an edit of any field (a JSON patch). Each field needs its own check, and
the model has three edits.

**D2. Plugging asks the holder.** A name in the node's own `tools` list is available to any of its projects (the
model's `holder(t) == projectNode(p)`). `<node>/<tool>` is available only to a project of an organisation, and
only when the holder, asked through `tools.catalogue` for this change, lists the tool as opened to that
organisation. The bot asks before it decides and refuses when no answer comes by the ask's deadline. Plugging
writes no rule (`shared-tools`), so a session still needs a rule to call the tool. *Rejected:* deciding from a
kept catalogue answer, because a rule the holder took back would still let the plug through.

**D3. A new tool is two asks and one write.** The definition is `change node:<self>` with `{define}`. The plug is
`change project:<p>` with `{plug: <name>}`. `changeConfig` gets both. Both must be allowed for the same person,
and both must fit, the plug against the state with the definition in it. Then one write of the file adds both,
with two history lines and two record lines. `fits` refuses a `define` whose ask came from another node: the
value must be put on this machine by a person who is here anyway, and the link carries one ask per envelope, so
the two could not be written together. *Rejected:* one edit on the project that needs both rights (a record line
names one thing); defining a tool on its own (nothing in the stories asks for a tool that is plugged nowhere).

**D4. What a definition from an ask may hold.** An `https` address whose host is not `localhost` and not a literal
loopback, link-local or private address; header values that name credentials only as `${secret:NAME}`; no `oauth`
object. `${secret:NAME}` is the tool's own secret (D12): the bot attaches it to that tool's address and to no
other, so a definition cannot reach a value that is not its own. `${NAME}`, the bot's environment, is for
definitions an operator writes by hand, and is refused here: otherwise the chat could send the bot's own token
anywhere. A value that `scrubText` flags is refused with "treat it as exposed". A tool that needs any of this is
written by hand. *Rejected:* letting a definition name the environment unless the name is set there or used by
another tool (the first draft: two checks that go stale with every new setting, where a namespace per tool needs
none); a deny-list of the bot's setting names; a shared name with a warning (a warning is not a guard).

**D5. The store is the same file.** The loader is split into `parseRegistry(json, dir, env)` and the file read. An
edit runs `parseRegistry` on the candidate, so boot, reload and edits share one set of checks. Before that, the
bot computes `inventory.loaded-config`'s fingerprint of the files on disk. If it differs from the one in force,
the edit is refused with "run /aven reload first". The file is written to a temporary name in the same
directory and renamed, as two-space JSON with a final newline, keeping the file's mode. *Rejected:* a separate
file of the bot's changes beside the hand-written one. That gives one field two sources, and both the picture and
the export would have to merge them.

**D6. The history is a line per change.** `projects.history.jsonl` lies beside the configuration:

```json
{"at":"2026-12-10T09:00:00Z","ask":"a-17","on":"project:shop","edit":{"plug":"laptop/notes"},
 "before":["monitoring","orders"],"after":["monitoring","orders","laptop/notes"]}
```

For `node`, `before` and `after` are the definition, or `null`. The order is:
1. append the lines and flush them;
2. write the file;
3. swap the registry;
4. update the loaded-configuration record (`by` is the person);
5. write the record lines.

At start, before turns and pollers, a last line whose `after` is not in the file while its `before` is gets
written (completed). A torn last line is dropped, as `queue.jsonl` does. `undo` reads the project's last line and
refuses when the project's `tools` differ from its `after`. An undo is a line too, so a second undo redoes.

*Rejected:* commits in a git repository. Git is in the image and
`src/memjournal.ts` uses it. But a repository beside the ops repository is a second history that the backup does
not carry. A repository in a directory that holds `.env` needs ignore rules. And an installation directory that
is itself an ops checkout would get the bot's commits inside the operator's repository. Here the line is the
commit: `import` carries it into the ops repository, where a person commits it.

**D7. Reach is the reload's.** After the write, the bot swaps the registry as `reload` does. The plugged tools of a
running session are the ones registered when it started (block 3's "plugged holds by registration", the model's
`everPlugged`), so the session keeps them. The answer says so and names *Restart session*. *Rejected:* restarting
the project's sessions, which loses a turn in flight.

**D8. The chat path.** The verbs are `/aven plug tool:<name> [into project:<slug>]`, `/aven unplug tool:<name>
[from project:<slug>]` and `/aven undo [project:<slug>]`, the same text on the command line. The project
defaults to the conversation's. A new tool is `/aven plug {json definition}`. If every ask the change needs is
allowed for the person who typed it, it is made at once (`via: chat`). Otherwise it becomes a proposal:
- It is kept in `state.json` under `changeProposals` (not `proposals`, which the loader drops) as
  `{id, project, conversation, asks: [{on, edit}], shown: {before, after}, asker?, at, card?, state}`.
- The card is the view `proposal`, with buttons `proposal_apply` and `proposal_dismiss` whose value is the id
  alone.
- Apply runs `changeConfig` with the presser as person and the asker as speaker, after one more check: the
  project's `tools` are still `shown.before`. Whoever applies agrees to what the card shows, so a project that
  changed since is asked about again. A refusal is told to the presser alone, and the card stays.
- Dismiss is for the asker, or a presser who could apply.
- At seven days the proposal expires. Apply then answers so and marks the card. The held messages' sweep prunes
  it.

*Rejected:* block 3's `PendingQuestion`, which lives in memory for ten minutes, while a change waits for a person
who may be away. Also rejected: the edits in the button value, which a web client can forge.

**D9. The agent's one tool.** `propose_change` on the `host` server takes
`{plug?, define?, unplug?, undo?}`. The project is the session's own. The tool is offered only when writes are
let and the conversation is one a person reads, never a shadow conversation. It always makes a proposal, even
when the speaker could make the change, and answers "proposed: it waits for a person". The asker is the turn's
speaker (`rules.session`), or nobody in a session nobody owns. An unknown name answers with what the project can
plug in: the node's tools, and what the catalogue answers that `shared-tools` keeps list. *Rejected:* the agent
writing the command for the person to type. That needs no host tool and no change to `host-tools`, but it adds
a step to the story and puts a definition's JSON in a message. Also rejected: applying when the speaker may (no
model decides in the control plane, and the model's `chat` needs the applier's `allowed`).

**D10. The command line goes through the bot.** `aven plug|unplug|undo … project:<slug>` writes a `control/`
request and waits for the answer, as block 3's commands do (its request with an answer). The bot stays the only
writer of the file. On its own node the command line is one of the node's operators (`rules`); to another node it
speaks as the person `node-login`'s D3 names. `project:<node>/<slug>` sends the ask
over the link (`ask.remote`). A new tool is `--define <file.json>`. *Rejected:* the command writing the file itself:
two writers, no swap, no record.

**D11. From another node: the link's order, then the same function.** Block 4's envelope carries a plug, unplug
or undo in `edit`, never a `define`. The node that has the project runs block 4's checks, including the name's
first key, and then `changeConfig` with `via: link`. A leave takes rules back (`organisation`, `rules`) and leaves
the file alone. *Rejected:* undoing changes at a leave. That rewrites projects with nobody looking, and the
record already names who changed what.

**D12. A secret is a file on the machine, kept per tool.** `aven secret set <tool> <NAME>` reads the value without
echo (or from standard input when piped) and writes `secrets/<tool>/<NAME>` in the installation directory: the
directories 0700, the file 0600, the name `[A-Z0-9_]+`. `aven secret unset` deletes it. Neither needs the bot.
This is not an ask: it is the machine's own file, as `.env` is, and whoever can run it can already edit `.env`.
`secretValue(tool, name)` reads the file at each call without a cache, so a set or an unset takes effect at the
next call; `shared-tools`' call resolves `${secret:NAME}` through it and `${NAME}` from the environment as
before. `import` and `export` never carry `secrets/`, and the ops template's `.gitignore` names it, since an
overlay may be the installation directory. "Sign in once on the machine where the credential will live" means
`aven secret set` on the node that holds the tool. *Rejected:* one flat `secrets/<NAME>` beside the environment
(the first draft: every tool could name every value, which D4 then had to forbid case by case). *Rejected:* a
saved secret in an encrypted account store (prior art: happier, MIT), because the value would travel. Writing
`.env` needs a restart and mixes settings with tools' credentials. Passing the value through `control/` leaves it
in a file.

**D13. The ops repository.** `import` also pulls `projects.history.jsonl` when the machine has it. Before
uploading, `export` counts the machine's history lines over SSH, and refuses when there are more than in the
overlay's copy. It never uploads the history. `runtime-files` gains a fourth line,
`pulled projects.history.jsonl`. *Rejected:* `export` merging the two histories (two writers of one file); the
bot pushing to the ops repository (a credential for it on every machine).

**D14. The switch is a setting, not a rule.** `CONFIG_WRITES=1`, off unless set. It never becomes a default (the
bot writes configuration only where its installation lets it), so it is a bucket 2 setting like
`AGENT_MCP_LISTEN`, not a rollout stage. It does nothing without
`RULES=1`, and nothing when the configuration lies outside the installation directory, because
`installation-directory` keeps every file the bot writes there. A rule cannot be the switch: the node's operators
need no rule, and the question is whether the process may write the machine's file at all, which `.env` answers
where no ask writes. It guards one path: with `RULES=1` alone, a rule written before this block for another
purpose ("Bluefin's operators may change Bluefin's context on `server`") would start to mean "may rewrite the
file". One switch covers the writes and the agent's tool, which has nothing to propose without them. *Rejected:*
resting on `RULES=1` alone (that path); two switches.

## Model

Against the model of 2026-12-10 (66 stories).

| In `openspec/model/aven.qnt` | Realised by the requirement |
|---|---|
| `Edit`: `AddTool`, `RemoveTool`, `UndoLast` | A change to a project is one of three edits |
| `fits`, `AddTool`: `available` and not plugged. Guard: *a tool nobody opened is plugged in* | A tool is plugged in only when the project can have it |
| `fits`, `UndoLast`: `lastToolEdit`; `perform` restores its `before`; an undo is a tool edit | Undo restores the project's tools before its last change |
| `chat(b, asker, applier, x, e)`: the person is the applier, the speaker the asker; `allowed`, `fits`. Guard: *a change in the chat is applied by anybody* | A change asked in the chat is made by somebody who may make it |
| `deliver` checks `fits`. Guard: *a change from afar is not checked for sense* | A change from another node is decided where the project is |
| `leave` changes `rules`, never `plugged` | A change from another node… (after a leave) |
| 8 `onlyWhatIsPlugged`, over `everPlugged` | A change reaches new sessions |
| 9 `changesAreRecorded` | Every change is in the node's history (one history line and one record line per ask, one id) |
| 1, 2, 6 | through `rules.check`; nothing of this block's own |

Not in the model: the switch, a new tool, secrets, proposals that wait, keep what they showed and expire, the
agent's tool, the refusal over unloaded files, the ops repository.

Stories, each a test of the same name in `src/changes.test.ts`, over a registry fixture and block 3's `allowed`:
`writeAndUndoTest`, `addNeedsAnOpenToolTest`, `addNeedsAnApplierTest`; the plug in `newMachineTest`; the changes in
`remoteOperatorTest` and `wholeNodeRuleTest`; the refused plug in `leaveTakesItsRulesTest`.

## Risks / Trade-offs

- [A definition's host name can resolve inside the network] → D4 sees literals only. Whoever applies sees the
  address, and the connect-time check belongs to `shared-tools`' call (asked of it).
- [Prompt injection makes the agent propose a tool that carries data out] → it only proposes. A definition needs
  `change` on the node (its operators by default), the card shows the address and the credential names, and a
  session still needs a rule to call the tool.
- [The first change reformats a hand-formatted file] → two-space JSON as the overlays use; the first import shows
  the diff once.
- [A stop between the history lines and the record lines] → a window of milliseconds. The history still says
  what and when, and only the record's who is missing for that change. Accepted.
- [`export` refuses in the middle of an operator's work] → the message says: import, commit, then export. With no
  history, nothing changes.
- [A credential that two tools need] → each has its own secret; a person sets the value twice.
- [A proposal goes stale when its project changes] → Apply says so, and the asker asks again: one more message,
  instead of a change nobody was shown.

## Migration Plan

1. Release with `CONFIG_WRITES` unset everywhere. Tests prove today's shape: no verb on the Home tab or in the
   recorded calls, no tool in a session's list, the file never written, `runtime-files` and `export` unchanged
   without a history.
2. Canary: an installation with `RULES=1` and its configuration in its installation directory sets
   `CONFIG_WRITES=1`. It proves:
   - a proposal asked by one person and applied by another after a restart;
   - two undos;
   - a new tool with an unset name, then `aven secret set` and a working next call;
   - a hand edit that refuses the next change until a reload;
   - `export` refused, then import, commit and export;
   - a history line and a record line sharing one id.
3. Other installations set it only on their operator's word.
4. Rollback: unset it. The file keeps what was written, which is a valid configuration. The history and the
   proposals stay on disk, unread, and a proposal's buttons answer that changes are off.

## Open Questions

- Should the bot render a gateway's routes? Recommended: no. The gateway's configuration is another machine's
  files with their own owner, and a gateway behind the bot is `shared-tools`' route.
- Is seven days the right time for a proposal to wait?
- Which installation canaries this, given that it needs `RULES=1` and its configuration inside its installation
  directory?

## New words

- **proposal**: a change asked in the chat, held until a person who may make it presses Apply. No kernel word
  fits: an *ask* is decided when it arrives, and *approve* is the verb for a session's risky call, not a thing
  that waits. A proposal is *applied*; only a risky call is *approved*. The retired dispatch used the word for
  something else. Its key is gone, and this one's is `changeProposals`.
- **secret**: a credential's value kept for one tool on the node that holds it, named `${secret:NAME}` in that
  tool's definition and nowhere else.
