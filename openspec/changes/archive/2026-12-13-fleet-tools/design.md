## Context

`ship`, `where` and `deploy.sh` run in the checkout that holds the overlays (`infra/<slug>/deploy.env`, each an
installation's ops repository, never tracked here) and act with the operator's own access: ssh to every box, `gh`,
a git credential that can push a release's tag. A sandbox has none of it. A node's tool (`shared-tools`) is an MCP
server over HTTP that the bot calls from its own host with a credential that stays there; a rule decides each call,
and a tool marked `risky` waits for a person's approval. The calling node ends a tool's call after 115 seconds
(`shared-tools` D9).

## Goals / Non-Goals

**Goals**

- An agent in a sandbox can ask what runs where, read a bot's log, and ship, and holds no overlay, key or deploy
  credential.
- A ship to a release stage waits for a person; a canary ship, a plan and a log do not.
- Nothing changes for a running installation, and nothing is on until an operator starts the server.

**Non-Goals**

- A second way to deploy: every function is the checkout's existing command, with its checks, its lock and its
  journal.
- Deciding who may call. The server knows a bearer; the node's rules know the project.
- Everything an operator does by hand. State files, the event log, a sandbox's inside, `restart`, `export`,
  `import` and `preview` stay out until one of them is missed.

## Decisions

### D1. A server in the checkout, not code in the bot

The commands, the overlays and the access are in the operator's checkout, and a bot's image has none of them. So
the server is a process of that checkout (`npm run fleet`), and a node reaches it the way it reaches any tool.

Rejected: *the keys in the sandbox* — the agent reads every credential there, and these reach production. *A host
tool inside the bot* — that bot would need every installation's overlay and SSH key mounted into its container, and
one installation's bot is not where the fleet's access belongs.

### D2. Two servers, split by the overlay's `CANARY` mark

`risky` belongs to a tool, so the one function that needs a person is a tool of its own: `/release/mcp` with `ship`
for any installation. `/fleet/mcp` has everything else, and its `ship` refuses an installation whose overlay lacks
`CANARY=1`, naming it and the release server. The mark is read from the overlays at each call: it is the one `ship`
already uses to choose a commit's image or a tag, and the server keeps no list of its own.

A release is a version as well as an installation. `ship <canary> --version v1.2.3` creates and pushes the tag
`v1.2.3` when there is none, and the tag's workflow publishes the release, whatever the installation was. So
`/fleet/mcp`'s `ship` takes a `version` only as `sha-<commit>`, a commit's image, and refuses a release version
with the same pointer to the release server. `plan` takes any version: it changes nothing. A canary goes back to a
release's commit through its `sha-<commit>`, or through the release server with a person's approval.

Rejected: *one server whose `ship` takes a `confirm` argument* — a model's own word is not an approval. *Marking the
whole server risky* — every `where` and every log line would then wait for a person, and the approval would stop
meaning anything. *Asking git whether the tag exists, and taking an existing one* — one more thing to get wrong on
the side that needs no approval, for a case the commit's image already covers.

### D3. The bearer is the server's only check

The server cannot know which project asks: the bot calls it. Who may call is decided where that is known, by the
node's rules (`project:<slug> call tool:fleet`). The server checks the bearer (`FLEET_TOKEN`) before it reads a
request's body, does not start without one, and listens on loopback unless told otherwise. A loopback port is not
private on a machine that runs sandboxes: Docker Desktop forwards the host's loopback to every container.

### D4. A ship is started and left; three files hold its run

A ship pulls an image and waits for the bot on every installation, and a release waits for its workflow first, so
no ship is sure to fit into a call. `ship` starts `ship <slugs…>` as a process of its own session and answers at once. The run is three files in
`infra/`, beside the lock: `.fleet-ship.json` (the arguments, the start, the process), `.fleet-ship.log` (its lines)
and `.fleet-ship.exit` (its exit status, written when it ends). They outlive the call and the server; `progress`
reads them.

A run counts as running while its process is there and no exit status is: the ship lock's own rule (`shiplock.ts`).
One case is taken out of that rule's limit. A run that started before the machine did has no process, whatever
carries its number now — after a restart some process soon does — so it reads as ended without a status, and the
next ship can start. What is left: a process that died without a status while the machine stayed up, and whose
number was taken since, reads as running until the operator removes the three files. A start while a run is running
is refused, so the lines of a running ship are never written over. The real exclusion stays `ship`'s lock: a ship started by hand meanwhile makes
the other end with the lock's message, which `progress` shows.

Under systemd's default kill mode a restart of the server's unit ends every process the unit started, a running
ship included: the unit needs `KillMode=process`. The deploy README says so.

### D5. Every other function is a command that is waited for, 100 seconds

`where`, `plan`, `status`, `logs` and `check_names` run their command in the checkout and wait. The limit is 100
seconds, under the calling node's 115. The command gets a process group of its own, and the limit ends the group:
`deploy.sh`'s ssh would otherwise keep the pipes open and the call with them. A command that fails by itself is an
answer with its exit status (`where` for an open pull request explains itself and exits 1); only a command that was
ended, or could not run, is the tool's error.

### D6. Arguments are shapes, passed as arguments

An installation must be one of the checkout's overlays; a version, a commit, a reference, a duration and a line
count are checked against their shape. What passes goes to the command as separate arguments, never through a
shell. `deploy.sh` checks its `logs` options itself as well, because they end up in a remote shell's command line.

### D7. A caller's pattern runs in a process of its own

`logs`' filter is `grep -E -i` over the lines that were read, as a child with a limit of 10 seconds. A pattern in
the server's own process could hold every other call for as long as it takes; a child is ended. The two limits
together stay under the calling node's. With a pattern, `logs` reads the last 20 000 lines and keeps the last
matching ones.

### D8. What goes back is text for a model

Colour codes are removed, token-shaped strings are redacted with `scrubText` in its exact mode, and an answer longer
than 60 000 characters keeps its end with a first line that says how many lines were left out. The exact mode on
purpose: the looser rule redacts by entropy, and a commit hash in `where` is not a secret.

### D9. The names check answers with line numbers

What these tools show names real installations and hosts, and the repository an agent then writes to may be public.
`check_names` runs `scripts/public-guard.sh --text` with the operator's private list (`PUBLIC_GUARD_LIST`) and
answers `clean` or the numbers of the matching lines; the guard itself prints no text. Without a list it is the
tool's error and says that nothing was checked, never `clean`. So is a guard that fails — a list it cannot read ends
it with the status of a match and no line — and what a failing guard printed goes to the server's journal, not to
the caller: it may quote the list.

The function tells a caller whether a word is on the list. That is accepted: the caller is a project the operator
plugged the tools into, and it reads the same names in `where` and in the logs.

## Risks / Trade-offs

- **An agent ships the canaries without a person.** That is the point of the split, and the maintainer's word for
  his own nodes. It is still `ship`: the newest commit with a green build, the stage rule, one lock. Whether a
  project gets the tool at all is the operator's rule.
- **Real names reach a session that writes to a public repository.** → `check_names`, said in its description, and
  CI's guard stays the gate.
- **A log line can hold what a bot logged about its people.** → the documents say to plug the tools only into a
  project whose people may read that; token-shaped strings are redacted.
- **A ship of the installation the conversation runs in restarts its bot under the turn.** → the ship is not the
  bot's child and goes on; the answer to `ship` says so, and `progress` in the next turn says how it ended.
- **An approval cannot be given from another node's conversation** (`node-chat`). → a ship to a release stage is
  approved in a conversation on the node that holds the tool. Not changed here.
- **The bearer is one value for both servers.** A node that may call `fleet` holds the value that opens `release`
  too; the difference between them is that node's `risky` mark and its rules, not the server. Accepted: the value
  stays with the bot, and the server is the operator's own.

## Migration Plan

None for an installation. An operator who wants the tools starts `npm run fleet` in the checkout that holds the
overlays, writes the two tools into a node's registry by hand, sets their secret and their rules
(`infra/deploy/README.md`). Going back: stop the server, take the two tools out.

## Open Questions

None that this change waits for. Which further commands become functions is decided when one is missed.
