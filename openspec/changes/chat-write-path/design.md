# Design

## Context

See `proposal.md` for the why. What the code does today:

- `src/projects.ts` `loadProjects(path, env)` reads `projects.config.json`, checks every field (repositories,
  `gitFlow`, `driver`, `sandbox`, `sources`, `messaging`, `mcp` entries, gateway entries and their `oauth`,
  two projects asking the installation's client for one token request), reads `projects.d/<slug>.md`, and
  returns a registry. `RegistryRef.current` is swapped in place. A project needs only a `slug` and one repository
  in `repos`; every other field has a default. The loader refuses neither two projects with one slug nor a slug of
  any shape.
- `src/tasks.ts` `prepareChat` builds a project's sandbox when a session of it first needs one: it writes
  `state.json`'s `projects.<slug>` (the sandbox's name), starts the container, clones the repositories and restores
  the memory kept under the slug. Nothing of this happens at load.
- `src/channels.ts`: Slack finds a project's channel by the name `<prefix><slug>` (`SLACK_CHANNEL_PREFIX`, or a
  `workspaces` entry's own prefix); Teams binds a channel only by its id (`teamsChannel`); the web gives every
  project a room unless `webRoom` is `false`. A `workspaces` block, where there is one, lists the projects each
  Slack workspace sees, and a project it does not list is seen by none.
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
  `tools.catalogue` asks a holder what it opens to an organisation. `tools.memory` adds a project's memory,
  `memory-<slug>`, to the node's own tools, for projects of that project's organisation or of none.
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

**D1. Five edits, one function.** `src/changes.ts` adds to the ask's `edit` (block 3's `Ask`):

```ts
type ConfigEdit =
  | { plug: string }                      // '<name>' or '<node>/<name>', on project:<slug>
  | { unplug: string }                    // on project:<slug>
  | { undo: true }                        // on project:<slug>
  | { undo: true; project: string }       // on node: the undo of an add (D17)
  | { define: ToolDefinition }            // on node:<self>, only together with its plug
  | { add: { slug: string; organisation?: string; repos: string[]; plug?: string[] } }  // on node (D15)
```

`fits(edit, on, registry, history, facts)` and `apply(edit, on, registry)` are pure; for `add` and its undo, `fits`
also reads the slugs `state.json` has a sandbox for and, for an ask from another node, the organisation it is made
in. One function,
`changeConfig(asks, via)`, runs `allowed` on each ask, then `fits` on each against the state the earlier ones
leave, then the store (D5), then `rules.record` for each. The chat, the proposal's Apply, the `control/` request
and the link all call it. *Rejected:* an edit of any field (a JSON patch). Each field needs its own check, and
the model has three edits.

**D2. Plugging asks the holder.** A name in the node's own `tools` list, or `memory-<slug>` of one of its projects,
is available to any of its projects of the same organisation or of none (the model's `holder(t) == projectNode(p)`). `<node>/<tool>` is available only to a project of an organisation, and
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

**D5. The store is the same file.** The loader is split into `parseRegistry(json, path, env)` and the file read (`path` only labels its messages: it
reads no file, so the `projects.d/` prompts stay with the file read, and the store writes the candidate's text,
never a loaded registry, which is normalised). An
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

For `node`, `before` and `after` are the definition, or `null`. An `add`, and its undo, is a line on `node` that
names the project; `before` and `after` are the project as the file has it, or `null`:

```json
{"at":"2026-12-10T10:00:00Z","ask":"a-23","on":"node","project":"clientsite",
 "edit":{"add":{"slug":"clientsite","organisation":"bluefin","repos":["bluefin/clientsite"],
 "plug":["server/monitoring"]}},
 "before":null,"after":{"slug":"clientsite","repos":["bluefin/clientsite"],"organisation":"bluefin",
 "tools":["server/monitoring"]}}
```

A project's lines are those on `project:<slug>` and those that name it. The order is:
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
[from project:<slug>]`, `/aven undo [project:<slug>]` and `/aven add project:<slug> [in context:<org>]
repo:<repo> [repo:<repo> …] [plug tool:<name> [plug tool:<name> …]]` (D15), the same text on the command line. The
project defaults to the conversation's, except for `add`, which names its own. A new tool is `/aven plug {json
definition}`. A change for this node is made at once (`via: chat`) when every ask it needs is allowed for the
person who typed it; otherwise it becomes a proposal. A change typed for another node's project
(`project:<node>/<slug>`) is the typist's own ask to that node, answered by that node, and never a proposal (D10):
a proposal for another node comes only from the agent's tool (D18). A proposal:
- It is kept in `state.json` under `changeProposals` (not `proposals`, which the loader drops) as
  `{id, node?, project, conversation, asks: [{on, edit}], shown?: {before, after}, asker?, at, card?, state}`;
  `node` names the node that decides when it is not this one, and `shown` is there only for the session's own
  project (D19).
- The card is the view `proposal`, with buttons `proposal_apply` and `proposal_dismiss` whose value is the id
  alone. It shows the node, the project and the edits; for an `add`, the slug, the organisation, the repositories
  and the tools plugged in. For an edit another node decides, it names each tool with its holder as that node will
  read it: a bare name as that node's own (`vm`'s `tracker`), `server/monitoring` as written. For the session's own
  project it also shows the project's `tools` before and after.
- Apply runs `changeConfig`, or sends the asks to the node that decides (D19), with the presser as person and the
  asker as speaker. For the session's own project it first checks that the project's `tools` are still
  `shown.before`: whoever applies agrees to what the card shows, so a project that changed since is asked about
  again. For any other project the card shows nothing of the project, and the deciding node's `fits` is the check.
  A refusal is told to the presser alone, and the card stays.
- Dismiss is for the asker, or a presser who could apply; for a proposal another node decides, which this node
  cannot judge, the asker or one of this node's operators.
- At seven days the proposal expires. Apply then answers so and marks the card. The held messages' sweep prunes
  it.

*Rejected:* block 3's `PendingQuestion`, which lives in memory for ten minutes, while a change waits for a person
who may be away. Also rejected: the edits in the button value, which a web client can forge.

**D9. The agent's one tool.** `propose_change` on the `host` server takes
`{project?, plug?, define?, unplug?, undo?, add?}`. The project is the session's own unless the call names
another (D18). The tool is served only when writes are let and the conversation is one a person reads, never a
shadow conversation. It always makes a proposal, even
when the speaker could make the change, and answers "proposed: it waits for a person". The asker is the turn's
speaker (`rules.session`), or nobody in a session nobody owns. An unknown name, for the session's own project only
(D19), answers with what the project can plug in: the node's tools it may have (D2), and what the catalogue answers that
`shared-tools` keeps list. *Rejected:* the agent
writing the command for the person to type. That needs no host tool and no change to `host-tools`, but it adds
a step to the story and puts a definition's JSON in a message. Also rejected: applying when the speaker may (no
model decides in the control plane, and the model's `chat` needs the applier's `allowed`).

The agent's CLI lists a server's tools by name and loads a tool's description only when the agent asks for that
tool, so the description alone does not reach an agent asked in a person's own words ("add a project on `server`"):
on the stand it searched the repository instead. So the `host` server says what the tool is for in its handshake's
`instructions`, which the CLI puts into the session's prompt, and only where it lists the tool: a `host` server
without it answers the handshake as today. *Rejected:* a paragraph of the base prompt, which reaches every
session of every installation and is pinned byte for byte.

**D10. The command line goes through the bot.** `aven plug|unplug|undo|add … project:<slug>` writes a `control/`
request and waits for the answer, as block 3's commands do (its request with an answer). The bot stays the only
writer of the file. On its own node the command line is one of the node's operators (`rules`); to another node it
speaks as the person `node-login`'s D3 names. `project:<node>/<slug>` sends the ask
over the link (`ask.remote`), for `add` too: `aven add project:vm/clientsite in context:bluefin
repo:bluefin/clientsite plug tool:server/monitoring` asks `vm`, and `vm`'s answer is the command's, with no
proposal. A new tool is `--define <file.json>`. *Rejected:* the command writing the file itself:
two writers, no swap, no record.

**D11. From another node: the link's order, then the same function.** Block 4's envelope carries a plug, unplug
or undo in `edit` (the kernel's `addTool`, `removeTool`, `undoLast`) and an add beside it, in `input` (the kernel
has no edit for a project), never a `define`. The link's check says who may change the thing, `changeConfig` whether
the edit fits, and its refusal travels back as `not allowed` with its one sentence (`node` D11); the link writes
the ask's one record line, so `changeConfig` writes none for `via: link`. The node that has the project, or will have it for an `add`, runs block
4's checks, including the name's first key, and then `changeConfig` with `via: link`. From afar a node's own
operator is nobody special there (block 3): Owen, who runs `vm`, adds a project there from `laptop` only after he
wrote on `vm` a rule such as `bluefin:owen@bluefin.example change node` (D15). A leave takes rules back (`organisation`, `rules`) and leaves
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
file", and one on the whole node "may add projects to it". One switch covers the writes and the agent's tool, which has nothing to propose without them. *Rejected:*
resting on `RULES=1` alone (that path); two switches.

**D15. Adding a project is a change on its node.** `{add: {slug, organisation?, repos, plug?}}` is always a
`change` ask on `node`, so whoever may change the node may add a project to it: the node's operators on the node
itself, anybody else by a rule such as `bluefin:owen@bluefin.example change node`. An add chooses repositories,
and with them the scope of the node's GitHub credential (`src/github.ts` mints a project's token for its
repositories), the third layer of the prompt (the repository's `CLAUDE.md`) and a sandbox on the node's model
credit. The right to change one organisation's context, or one project, is too small a right for that: a rule on
a context covers its projects and their sessions, a rule on a project that project and its sessions, and neither
covers the node. `in context:<org>` names the organisation the project belongs to (`"organisation": "<org>"`,
`organisation`): a field of the edit, not the thing asked about. The command is `add project:[<node>/]<slug> [in
context:<org>] repo:<repo> [repo:<repo> …] [plug tool:<name> [plug tool:<name> …]]`, one `plug` per tool: the first
repository is the primary one, and without `in context:` the project belongs to no organisation. `fits` refuses:
- a slug not of the form `[a-z0-9][a-z0-9-]{0,62}`, the form the sources daemon serves at `/mcp/<slug>`
  (`handleDaemonHttp`) and the people's endpoint at a project's path (`shared-tools` D14), so an added project is
  reachable at both; the slug also becomes a container's name, directories and a conversation's name;
- a slug the registry has. The loader refuses neither this nor a malformed slug, and stays so: a file that loads
  today keeps loading;
- a slug `state.json` still has a sandbox for (`projects.<slug>`): the new project would get that sandbox, with
  the memory kept under the same slug;
- an organisation the node does not hold;
- for an ask from another node, an organisation other than none or the one the ask is made in. This is the
  model's `reaches`, applied to the project the edit names instead of the thing asked about: an add in Bluefin's
  name never lands in Harbor's context, whatever rule on the node let the ask through;
- a `define`: a new tool is defined with its plug once the project exists (D3). So an add plugs in only a tool the
  deciding node already defines, or one another node opens to the organisation; a tool that node lacks is defined
  there, by a person on that node;
- each plug that `plug` would refuse, against the registry with the project in it. Its names are the deciding
  node's: `tracker` is that node's own tool, `server/monitoring` the one `server` holds.

To an ask from another node a refused slug is answered "the slug is not available on `<node>`", naming no project,
organisation or sandbox: an ask in one organisation's name is shown nothing of another's (`organisationsDoNotMix`).
On the node itself the answer names what holds the slug.

Then `parseRegistry` checks the candidate as for every edit (D5): the repositories' hosts and checkout
directories, and a Bitbucket repository without the installation's credential. Every other field keeps the
registry's default: the `pr` flow, the installation's sandbox, a web room, no sources, no messaging. A prompt in
`projects.d/<slug>.md` is the operators' file and is read as for any project. Whatever else the project needs, its
operators set in the files. *Rejected:* an add on `context:<org>` (the first draft), with a rule about repository
owners for an add from another node: a second check beside the one check, and still the scope of the node's
credential chosen by somebody who may change only one organisation's context. *Rejected:* a verb or a kind of rule
for creating projects: the kernel's `change` on the node already says who may. *Rejected:* an add that sets any
field: the JSON patch that D1 rejects.

**D16. An add builds nothing; its answer says where the project is reached.** The change writes the file and
nothing else: no channel, no sandbox, no clone. The first message in the project's conversation opens a session,
and `prepareChat` builds the sandbox and clones the repositories, as for a project its operators added in the
files. The answer is the deciding node's, for its own surfaces: the Slack channel `<prefix><slug>`, which a person
creates and invites the bot to (`src/channels.ts`), and the web room `#<slug>`. Where a surface binds a channel
only by its id (Teams), or a `workspaces` block lists each workspace's projects, the answer says the project is
reached there only once its node's operators bind or list it in the files: neither is a field of the project, and
an add writes only the project. *Rejected:* creating the channel or building the sandbox at once: a channel is a
person's to name, and a sandbox nobody uses holds a container on the host.

**D17. Undoing an add, before the node built a sandbox for it.** When a project's last line is its add, `undo
project:<slug>` is a `change` on `node`, `{undo: true, project}`. It fits while the project is as the add left it,
as for any undo (D6), and while `state.json` has no sandbox for the slug: `prepareChat` writes `projects.<slug>`
before it starts the container. A session of a person's own client (`agent-mcp-endpoint`) builds no sandbox and is
kept nowhere but in the record, so it does not stop the undo. To an ask from another node it fits only for a
project of none or of the organisation the ask is made in (`reaches`, as for the add), and is otherwise answered as
for a project the node does not have. A tool `undo` asked on `project:<slug>` whose last line is its add is
refused, naming `node`: taking a project out is a change of the node, not of the project. The project then leaves
the file, with a line whose `before` is the project and `after` `null`. A project taken out is not there to undo
again; `add` makes it anew. Once a sandbox exists the refusal says that removing a project is the work of its
node's operators in the files. *Rejected:* removing a project that has a sandbox from the chat: what the sandbox
holds cannot be brought back. *Rejected:* also refusing once the record holds an `open` of the project since the
add (a reviewer's fix, so that a person's own client counts as a first session): a second source for one
question, where the sandbox is what an undo could not bring back.

**D18. The agent proposes for other projects too.** `propose_change` may name, in `project`, another project of
its node or a member node's `<node>/<slug>`, or, in `add`, a project to add (`{node?, slug, organisation?, repos,
plug?}`), on its node or a member node. Without either it proposes for the session's own project, as before.
Everything else of D9 stays: always a proposal, the turn's speaker or nobody as the asker, never in a shadow
conversation, nothing applied. The card shows the node, the project and the edits, and Apply is the presser's own
`change` ask to the node that decides (D19). An unknown tool name is answered with what can be plugged only for the
session's own project (D9). *Rejected:* keeping the tool to its own project: then a person can add a project
elsewhere only by typing the command, and the conversation is what the maintainer wants as the interface.

**D19. A proposal for another project shows only its edits.** For any project other than the session's own,
another of its node, a member node's `<node>/<slug>` or one to add, the bot reads nothing of that project. The tool
makes the proposal from the call's own words and answers only whether it was made: it refuses a call that is wrong
in itself (a slug not of the form, a node that is no member node, a `define` for another node, D3), and says
nothing about whether that project exists, what it has or what it could plug in. The card shows the node, the
project and the edits (D8), no `see` is asked, nothing of that project is kept, and Apply carries no `before`. The
guard is the deciding node's own checks at Apply: a tool already plugged in, a slug it has, an edit that no longer
fits are refused then, to the presser alone. Apply for another node's project sends the presser's own asks
(`ask.remote`) and relays that node's answer. So no ask is made in anybody's name before Apply, and a session's
agent learns nothing of a project of another organisation on its own node. *Rejected:* a `see` of the project
before the proposal (the first draft, in the speaker's name; the reviewers' fix, in the session owner's): an ask
per proposal and a `before` on three edits, and it fails where nobody expects it, since a rule to `change` is not
one to `see`: Owen, who may change `vm`'s node, could apply a change there that his agent could not propose. The
card claims nothing about the project, so there is nothing for a node to confirm, and `fits` has the last word.

**D20. A node may hold no project, where the bot writes its configuration.** The loader takes an empty
`projects` list exactly where `CONFIG_WRITES` is in force (D14): at a start, at a reload, and as the candidate of a
change, so the undo of a node's only project (D17) is no longer refused with the loader's "at least one project".
The callers say so (`loadProjects(path, env, {mayBeEmpty})`): the loader cannot import `config.ts`, which loads
`.env`. A node that holds none tells its own workspace how the first is added, `add project:<slug>
repo:<owner>/<name>`: in any channel on Slack, to the bot on Teams, and on the command line for the web chat, where
a command needs a room and there is none yet. A file without the list, and a project without a repository, fail as
before. *Rejected:* a project every node starts with, such as `ops`: a project is its repositories (its sandbox
clones them, its GitHub token is minted for them), a fresh node has none to give it, and a project without
repositories would be a second change, through every session's start. *Rejected:* an empty list everywhere: a list
emptied by a hand edit would take every project out at the next reload, where today the reload is refused and the
registry in force stays. *Rejected:* a missing file read as an empty one: the store would have to invent the file
it completes and fingerprints, for the sake of one line, `{"projects": []}`.

## Model

Against the model of 2026-12-10 (66 stories).

| In `openspec/model/aven.qnt` | Realised by the requirement |
|---|---|
| `Edit`: `AddTool`, `RemoveTool`, `UndoLast` | A change to a node's projects is one of four edits (the three on a project) |
| `remoteOperatorTest`: Mira's change from `server` to a project of `laptop`'s Bluefin context is refused until Owen lets Bluefin's operators change that context, and never reaches Harbor's project | A change from another node is decided where the project is |
| `wholeNodeRuleTest`: a rule on the whole node gives Bluefin's operators nothing of Harbor's there | A project is added by a change on its node (an add in Bluefin's name never lands in Harbor's context) |
| `fits`, `AddTool`: `available` and not plugged. Guard: *a tool nobody opened is plugged in* | A tool is plugged in only when the project can have it |
| `fits`, `UndoLast`: `lastToolEdit`; `perform` restores its `before`; an undo is a tool edit | Undo restores the project's tools before its last change |
| `chat(b, asker, applier, x, e)`: the person is the applier, the speaker the asker; `allowed`, `fits`. Guard: *a change in the chat is applied by anybody* | A change asked in the chat is made by somebody who may make it |
| `deliver` checks `fits`. Guard: *a change from afar is not checked for sense* | A change from another node is decided where the project is |
| `leave` changes `rules`, never `plugged` | A change from another node… (after a leave) |
| 8 `onlyWhatIsPlugged`, over `everPlugged` | A change reaches new sessions |
| 9 `changesAreRecorded` | Every change is in the node's history (one history line and one record line per ask, one id) |
| 1, 2, 6 | through `rules.check`; nothing of this block's own |

Not in the model: the switch, a new tool, secrets, proposals that wait, keep what they showed of the session's own
project and expire, the agent's tool and what it may name, the refusal over unloaded files, the ops repository.
Nor is `add`: the model's edits are `AddTool`, `RemoveTool` and `UndoLast` on a project, `fits` and `perform` know
no other, and projects are static (`Projects`, `projectNode`, `projectOrg`), so a project that appears, and its
undo, are not modelled. The authority for it is the model's `change` on the node, which `wholeNodeRuleTest`
exercises with a rule on the whole node for projects already there; an add is checked by the same `allowed`, and
its organisation by `reaches` applied to the edit (D15), which no story exercises. The repositories an add names,
and the GitHub credential they scope, are outside the model, as a sandbox's direct calls are.

Stories, each a test of the same name in `src/changes.test.ts`, over a registry fixture and block 3's `allowed`,
first on one node with the node's own `tracker` where the story plugs `laptop/notes`, then as written once the
catalogue is there: `writeAndUndoTest`, `addNeedsAnOpenToolTest` (as written only), `addNeedsAnApplierTest`; the plug in `newMachineTest`; the changes in
`remoteOperatorTest` and `wholeNodeRuleTest`; the refused plug in `leaveTakesItsRulesTest`. The add's own tests are
named after its scenarios, since no story has one.

## Risks / Trade-offs

- [A definition's host name can resolve inside the network] → D4 sees literals only. Whoever applies sees the
  address, and `shared-tools`' call refuses to connect to a loopback, link-local or private address for each tool
  whose definition an ask wrote: the history says which (its last line on `node` for the tool wrote what the file
  holds). A definition edited by hand since is the operator's, and may point anywhere.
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
- [Prompt injection makes the agent propose a project whose repository carries data in or out] → it only
  proposes; the card shows the node, the organisation and the repositories, and whoever applies needs `change` on
  the node, which on another node is a rule its operators wrote.
- [An add starts code on the node] A rule that lets somebody `change node` lets them choose repositories: the
  node's GitHub App or Bitbucket credential reaches them, on a node of two organisations possibly both
  organisations' repositories; their `CLAUDE.md` becomes a prompt; a sandbox runs on the node's model credit and
  network → that is why an add asks `change node` (D15). The node's operators write it only for people they would
  let read what the credential reaches, and name a project or a context to let people change tools only; never
  `nodes:<org> change node`, which R5 would hand to a member node's changed software. `docs/security.md` says so.
- [An added repository that the node's GitHub App or Bitbucket credential cannot read] → the first session fails
  to clone it, as for a project added in the files; the load checks the host, not the access, and so does `add`.
- [What a slug keeps outlives its sandbox] `memory/<slug>/`, `facts/<slug>.json` and `drafts/<slug>/` stay when
  only `state.json`'s entry is gone (a hand clean-up, a rebuilt box with its data copied), and an add under that
  slug starts with them → the add refuses only a slug `state.json` still has a sandbox for; whoever removes a
  project by hand removes what is kept under its slug with it.
- [Rules written on a slug outlive its project] → a project added again under that slug is covered by the rules
  written on `project:<slug>`, as one re-added in the files is; `rules project:<slug>` shows them and `revoke`
  takes them out. The add does not refuse them: a session's rule names its thread, not the slug, so the refusal
  could not be whole.
- [An undo races the first message of an added project] → `changeConfig` reads `state.json` and writes the file
  with no wait in between, in the bot's one process; a message after that finds no project, as after a hand edit
  and a reload. A first session already preparing (`prepareChat` waits for the image before it writes
  `projects.<slug>`) still builds its sandbox after the undo: the slug then has a sandbox and no project, and `add`
  refuses it until the node's operators remove the sandbox.
- [An added project on an installation with a `workspaces` block, or on Teams, is reached by nobody] → the answer
  says so, and its node's operators list or bind it in the files.

## Migration Plan

1. Release with `CONFIG_WRITES` unset everywhere. Tests prove today's shape: no verb on the Home tab or in the
   recorded calls, no new tool in a session's list, the file never written, `runtime-files` and `export` unchanged
   without a history.
2. Canary: an installation with `RULES=1` and its configuration in its installation directory sets
   `CONFIG_WRITES=1`. It proves:
   - a proposal asked by one person and applied by another after a restart;
   - two undos;
   - a new tool with an unset name, then `aven secret set` and a working next call;
   - a hand edit that refuses the next change until a reload;
   - `export` refused, then import, commit and export;
   - a history line and a record line sharing one id;
   - a project added from the chat and undone before it has a sandbox, and one whose undo is refused once it has
     one;
   - a project added on another node from a session on this one, by the agent's proposal and Apply.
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
