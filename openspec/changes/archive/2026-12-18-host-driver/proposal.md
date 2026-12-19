# Sessions straight on the node's machine: the host driver

## Why

Some work is the machine itself: its files, its tools, its own git and keys, the programs that run on it. A sandbox
cannot do it by design, and an operator who wants an agent for it now opens a terminal on that machine. The operator
of a node asked for the same agent from the chat, knowing what it means: the agent sees and can do everything the
machine's user can.

## What changes

- **A project may say `"driver": "host"`.** Its sessions run on the machine `HOST_SSH` names (`local` for the bot's
  own machine when the bot runs there outside a container), as that machine's user, in the user's login shell: their
  `claude` and its login, settings and MCP servers, their git, gh and keys. Its optional `hostDir` is the working
  directory (`~` without one).
- **Nothing is seeded.** No clone, no image, no GitHub token, no credential file, no git identity, no MCP
  configuration, no CLI pin. The bot keeps one directory there, `~/.coach-aven/<sandbox name>/` (mode 700): the
  sessions' FIFOs and logs, and the turns' inbox and outbox. The bot-served tools (`host`, `sources`, plugged tools,
  the project's memory) reach the session over its control channel as everywhere else.
- **Only the node's named operators drive it.** A turn on a host project runs only when one of the node's operators
  named as such (a surface's own list, `/aven operators`; never "everyone, because nobody is named") spoke it from the
  home workspace, or when such an operator made the routine it runs for. Every other turn — another person's, a
  client workspace's, another node's person's, another agent's task, a poller's, the nightly tidy — is refused before
  a session opens, with one line in the conversation.
- **Nothing outside the node reaches it.** Its configuration may not have `organisation`, `messaging.accept`,
  `messaging.skills`, tracker prefixes, `mcp`, `sandbox`, `cliVersion`, `repos`, or the git and GitHub fields; a load
  names each one it finds. The chat's configuration edits never write a `driver`, so a proposal cannot make one.
- **Its questions and its memory are the operators' too.** Only a person who may drive it answers its agent's questions;
  its memory (the machine user's Claude Code memory for its directory) is backed up into the bot's journal and shown
  only to them.
- **The sandbox's housekeeping skips it** (it prunes Docker and pins the CLI — on a person's machine it would do both
  to theirs), and the idle stop ends its sessions instead of stopping a container.
- **Portable scripts.** The outbox read and the memory mirror no longer use GNU-only flags (`base64 -w0`,
  `sha256sum`), so they work on a Mac too; a sandbox reads the same bytes.

## Impact

- For the people of a running installation: nothing until an operator adds a host project to the configuration by
  hand. A sandbox project's sessions, prompt and commands are byte for byte what they were.
- New access, asked of the maintainer on its own: yes — a host project gives its drivers a shell on the node's
  machine. That is the point of the change, the maintainer asked for it, and it is opt-in per project and per node
  (`HOST_SSH`). No data is deleted. The way back is to remove the project from the configuration.
- No flag: nothing changes until a configuration names the driver, and only an operator writes that.
- Block: the sandbox block of `docs/architecture.md` — a project now runs either in a sandbox or on its node's
  machine. The bot process still makes no model call: the model runs in the session, on that machine.

## Out of scope

- A host project on a machine other than the node's own `HOST_SSH` (one machine per node).
- Rules finer than "the node's named operators" (who may drive, which commands); a person's own approvals of each
  call. The prompt asks the agent to confirm what is hard to undo; nothing enforces it.
- Running the bot's sandbox housekeeping, the memory tidy or the CLI probe against a host machine.
