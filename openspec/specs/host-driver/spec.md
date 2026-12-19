# host-driver Specification

## Purpose

A project whose sessions run on its node's own machine instead of a sandbox: as the machine's user, on that user's own configuration, with nothing seeded — and who may drive it, what it may not be configured with, and what the bot keeps and leaves on the machine.

## Requirements

### Requirement: A project may run on its node's machine
A project with `"driver": "host"` SHALL run its sessions on the machine `HOST_SSH` names, as that machine's user, in the user's login shell, starting in the project's `hostDir` (absolute or under `~/`), or in the user's home without one. Without `HOST_SSH`, its first turn SHALL fail naming `HOST_SSH`.

#### Scenario: A host project's first turn
- **WHEN** `HOST_SSH=mira@desk.example` and project `desk` has `"driver": "host", "hostDir": "~/code"`, and one of the node's named operators writes to it
- **THEN** a `claude` session starts on `desk.example` as `mira`, in `/home/mira/code`, and answers in the conversation

#### Scenario: HOST_SSH is not set
- **WHEN** a host project's turn starts on a node without `HOST_SSH`
- **THEN** the turn fails with an error that names `HOST_SSH`, and the bot and its other projects run on

#### Scenario: The machine has no claude
- **WHEN** the machine user's login shell finds no `claude`
- **THEN** the turn fails saying that the user's login shell has no `claude`, and no session starts

### Requirement: A host session runs on the machine's own configuration
The bot SHALL seed nothing on the machine for a host project: no clone, image, token, credential file, git identity, MCP configuration or CLI pin. The session SHALL use the user's own `claude`, login, settings, MCP servers, git, gh and keys, and SHALL still get the tools the bot serves over its control channel.

#### Scenario: The user's own MCP servers and identity
- **WHEN** a host session starts on a machine whose user has MCP servers in `~/.claude.json` and a git identity
- **THEN** the session lists those servers beside the bot-served `host` tools, and a commit it makes carries the user's identity, not the bot's

#### Scenario: Nothing written outside the project's directory
- **WHEN** a host project's turn runs and ends
- **THEN** the bot has written nothing on the machine outside `~/.coach-aven/<sandbox name>/`

### Requirement: The bot keeps one directory per host project
The bot SHALL keep a host project's sessions and its turns' inbox and outbox in `~/.coach-aven/<sandbox name>/` on the machine, mode 700. A session there SHALL outlive a restart of the bot and be reattached, and SHALL leave no process behind when it ends.

#### Scenario: A file in and a file out
- **WHEN** a person attaches a file to a host project's turn and the agent saves a chart in the outbox the turn names
- **THEN** the file lands in `~/.coach-aven/<name>/inbox/<turn>/`, the chart is posted after the answer, and the outbox directory is removed

#### Scenario: A home behind a symlink
- **WHEN** the machine user's home is `/home/mira` and `/home` links to `/var/home`
- **THEN** a running session reads as running, and a restarted bot reattaches to it instead of starting another

#### Scenario: The bot restarts during a turn
- **WHEN** the bot restarts while a host project's session runs a turn
- **THEN** the new bot reattaches to the running session and posts its answer

### Requirement: Only the node's named operators drive a host project
A turn SHALL run on a host project only when its speaker is an operator the speaker's surface names as such, or one `/aven operators` lists, in the home workspace. Every other turn SHALL be refused before a session opens, with one line in its conversation.

#### Scenario: A person who is not an operator
- **WHEN** a person who is not a named operator mentions the bot in a host project's room
- **THEN** the conversation gets the refusal, and no session starts on the machine

#### Scenario: A Slack node that names no operator
- **WHEN** a Slack node runs without named operators, so that everyone in its home workspace counts as one
- **THEN** every turn on its host project is refused until an operator is named

#### Scenario: A client workspace
- **WHEN** a person of a client workspace writes into a conversation of a host project the workspace was given
- **THEN** the turn is refused, whatever the person's id

### Requirement: Only a person who may drive a host project answers its agent's questions
A click on the options of a question a host project's agent asked SHALL count only when the clicker may drive the project under the turn gate's rule; another person's click SHALL change nothing and get the refusal.

#### Scenario: A bystander clicks Yes
- **WHEN** an operator's turn on a host project asks "Delete the build dir?" in a channel thread, and a person who is not a named operator clicks Yes
- **THEN** the question stays open, the person is told why, and the turn waits for the operator

### Requirement: A host project's memory is backed up and shown only to its drivers
The bot SHALL copy a host project's Claude Code memory for its working directory into its journal after each turn, never writing to it on the machine. `/aven memory` and its topic buttons SHALL show it only to a person who may drive the project, and refuse anybody else.

#### Scenario: An operator asks for the memory
- **WHEN** a named operator runs `/aven memory` in a host project's room after a turn that wrote a record
- **THEN** the answer shows the journal's copy of the record

#### Scenario: Somebody else asks
- **WHEN** a person who is not a named operator runs `/aven memory` or clicks one of its topic buttons in that room
- **THEN** the answer is the refusal, and nothing of the memory is shown

### Requirement: Turns nobody of the node spoke are refused on a host project
A host project SHALL refuse a turn that another agent's task, a poller, a ticket, autofix, the nightly memory tidy or a person of another node starts, before a session opens.

#### Scenario: Another agent's task
- **WHEN** another agent sends a task to a host project
- **THEN** the turn is refused, and no session starts on the machine

#### Scenario: The nightly tidy
- **WHEN** the nightly pass reaches a host project
- **THEN** it runs no housekeeping and no memory tidy for it

### Requirement: A routine on a host project runs only when a named operator made it
A routine's run on a host project SHALL start only when the routine's creator is a named operator of the home workspace on the routine's surface; any other routine's run SHALL be refused in its thread, and settle as failed with the refusal as its reason.

#### Scenario: An operator's routine
- **WHEN** a named operator scheduled `weekdays 9:00 | disk usage` in a host project's room
- **THEN** it runs on the machine every weekday at nine

#### Scenario: Somebody else's routine
- **WHEN** a person who is not a named operator scheduled a routine in a host project's room
- **THEN** each run's thread gets the refusal, no session starts, and with the routine delivery guard on the run is recorded as failed with the refusal as its reason

### Requirement: A host project's configuration keeps the outside out
A load SHALL refuse a host project that has `organisation`, `messaging.accept`, `messaging.skills`, tracker prefixes, `mcp`, `sandbox`, `cliVersion`, non-empty `repos`, `gitFlow`, `githubAuth`, `githubReadOrg` or `composerAuth`, naming each, and SHALL refuse a `hostDir` on any other project. `repos` MAY be left out.

#### Scenario: An organisation's project on the host driver
- **WHEN** a project has `"driver": "host"` and `"organisation": "bluefin"`, at boot or at `/aven reload`
- **THEN** the load fails naming the project and `"organisation"`, and a reload keeps the previous configuration

#### Scenario: A hostDir that leaves its directory
- **WHEN** a host project has `"hostDir": "~/../etc"`
- **THEN** the load fails naming `"hostDir"`

### Requirement: The chat's configuration edits never make a host project
The configuration edits the chat applies (`add`, `plug`, `unplug`, `undo`) SHALL NOT write a project's `driver`, so that only a hand edit of the configuration makes a host project.

#### Scenario: A proposal from another node
- **WHEN** a node allowed to `change node` proposes to add a project here, and an operator applies it
- **THEN** the added project runs in a sandbox

### Requirement: Sandbox upkeep skips a host project
Housekeeping SHALL do nothing for a host project and record that it skipped it. The idle stop SHALL end a host project's idle sessions (their processes and directories) instead of stopping a container, and the next turn SHALL resume its conversation.

#### Scenario: An idle host project
- **WHEN** a host project's sessions have been idle for `SANDBOX_AUTOSTOP_MINUTES`
- **THEN** their processes end — claude and the FIFO's holder, none left behind — the machine and the project's files stay, and the next message resumes the conversation with its context

### Requirement: A CLI version the probe has not measured is named
When a host machine's `claude` reports a version not in the probed list, the bot SHALL log one warning per version naming it, and the turn SHALL go on.

#### Scenario: The machine updated its CLI
- **WHEN** a host machine's `claude --version` says `9.9.9`
- **THEN** one warning names `9.9.9` and the probed versions, and the project's turns run
