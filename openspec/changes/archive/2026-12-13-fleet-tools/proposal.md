## Why

An agent that works on CoachAven itself runs in a sandbox like any other project's agent, so it holds no overlay, no
SSH key and no deploy credential. It can write and test a change and open its pull request, and then it is blind: it
cannot say which installation runs a change, cannot read a bot's log after a deploy, and cannot ship. Those steps
exist only for a session on the operator's own machine, where `ship`, `where` and `deploy.sh` run with the
operator's access.

Putting that access into the sandbox is what the product tells its users not to do: an agent can read every
credential in its sandbox (`docs/security.md`, *Accepted risks*), and these credentials reach production
installations. The product already has the answer for a credential that must not enter a sandbox: a tool the node
holds (`shared-tools`), called by the bot, allowed by a rule, and approved by a person when it is marked risky. What
is missing is a server that offers the fleet's commands as such a tool.

Consumer: an operator who lets an agent work on the installations themselves — first of all on CoachAven's own
repository.

## What Changes

- **A server in the operator's checkout**, `npm run fleet`: it serves the commands of the checkout that holds the
  overlays as MCP over HTTP, behind a bearer. Each function runs one command there and answers with its text.
- **Two servers on one listener**, because a node marks a whole tool risky and not one function: `/fleet/mcp` has
  what reads (`where`, `plan`, `progress`, `status`, `logs`, `check_names`) and `ship` for canary installations,
  with a version only as a commit's image; `/release/mcp` has `ship` for any installation and any version. A node
  that marks the second one `risky` gets a person's approval for every ship to a release stage and for every new
  release tag, and asks for none otherwise.
- **`ship` is started, not waited for**: it outlives a tool's call, and a release waits for its workflow. `progress`
  gives its lines and its exit status.
- **`deploy.sh <slug> logs`** takes `--since <duration>` and `--tail <lines>`; without them it does what it did.
- **A names check**: `check_names` puts a text through the public guard with the operator's private list and answers
  with line numbers only, so an agent that has just read real installation names can check a commit or a pull
  request before it becomes public.

## Capabilities

### New Capabilities

- `fleet-tools`: the operator's checkout serves `where`, `ship`, an installation's status and log, and the names
  guard as tools a node holds for its projects.

### Modified Capabilities

None. `ship`, `where`, and the rules and the approval that decide a tool's call are used as they are.

## Impact

- New: `src/fleet.ts` (the functions, their answers, the HTTP handler; no process and no clock of its own),
  `src/fleetcli.ts` (the listener and the processes), their tests; `package.json` (`npm run fleet`). Changed:
  `infra/deploy/deploy.sh` (`logs` options) with its test.
- Documents: `infra/deploy/README.md` (*The same commands as tools*), `docs/configuration.md` (`FLEET_TOKEN`,
  `PUBLIC_GUARD_LIST`), `docs/runtime-config.md`, `docs/security.md`, `CLAUDE.md`, the `ship` skill.
- **For the people of a running installation: nothing.** No bot runs the new code; it runs only where an operator
  starts `npm run fleet`. No flag.
- **What the maintainer is asked about on its own** (`docs/rollout.md`): starting the server and plugging its tools
  into a project is new access. That project's agent then reads every installation's log and ships the canaries, and
  with a person's approval the release stages. It is done per node, by hand, on the maintainer's word; the merge
  itself gives nobody anything. Nothing is deleted. Going back is stopping the server and taking the two tools out
  of the registry.
- The target model (`openspec/model/`) does not change: the two servers are ordinary tools of a node (block 5,
  *Shared tools*). Who may call them is the existing `call` rule, and a ship to a release stage waits for the
  existing approval of a risky tool.
- Out of scope: reading an installation's state files or event log, looking into a sandbox, `restart`, `export` and
  `import`, `preview`, marking one function risky instead of a tool, and an approval given from another node's
  conversation.
