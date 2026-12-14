## Why

Today five unrelated places decide "who may", each with its own words, storage and command:

| Who may… | Decided by | Kept in |
|---|---|---|
| run the operator commands | `isOperatorNow` (`src/operators.ts`) | config names, `state.json` `operators` |
| drive the agent, press its buttons, read along | `createActorGate` (`src/chat/core/gates.ts`), `mayDrive` (`src/access.ts`), `teamProjects` (`src/projects.ts`) | `state.json` `teamAccess`, the registry's `workspaces` |
| ask a project's agent | `accepts`, `acceptsPerson` (`src/messaging/protocol.ts`) | `messaging.accept` in the registry |
| use a tool in a session | `routesFor` (`src/hostrouter.ts`), the `mcp` list | the registry |
| widen the GitHub token for a while | `githubExtras` (`src/grants.ts`) at the mint | `state.json` `grants` |

None of them knows who a session belongs to: a session has no owner, and the person who speaks reaches nothing but
the brain's answer log. So nobody can have fewer rights than the node's operators in a conversation, and every
later block of `docs/architecture.md` would add a sixth place.

This is block 3, Rules, of `docs/architecture.md`. It works on one installation that never joins an organisation,
and the other blocks stand on it: they quote its text form, call its check and use its commands. Consumer: the
operator of an installation that already runs, who wants a colleague in a project's channel without that
colleague's conversations reaching what only the installation's operator should (the vision's story "Fewer
rights than the operator").

## What Changes

- **One table of rules per node.** A rule reads `<who> <verb> <what> [until <time>]`, for example `project:shop
  call tool:sources` or `slack:U0MIRA write session:thread:1733832000.1234`. Rules have two sources: those
  **derived** from today's configuration and state, which reproduce the five places above exactly, and those
  **written** at run time, kept in an append-only journal (`rules.jsonl`).
- **One check.** A pure function decides every ask on the node, from a chat, the command line, one of the node's
  own sessions or another node: on the node itself, the thing's owner, or one of the node's operators writing its
  rules; else a rule in force that covers the asker; otherwise no. The five places move to it in two steps: first
  it runs beside them and logs any difference, then they call it.
- **A session has an owner and a turn has a speaker**, both kept by the node. A session acts as its owner, whoever
  speaks in it. A node's operators write the rules of every session on their node, and to enter somebody's session
  they write one first, which its owner reads. A session nobody owns (a routine, a poller, another agent's task)
  acts for nobody and has only what rules give it; its node's operators may give it a rule without an end.
- **The calls the bot sees are checked per session**: the tools it serves over the session's control channel. A
  risky tool's call waits for an approval in the conversation by somebody who may approve; block 5, Shared tools,
  is the first to have risky tools.
- **`allow`, `revoke`, `rules`** in every chat and on the command line. A `revoke` works on a derived rule too, so
  fewer rights than the node's operators take two lines: `revoke project:shop call tool:sources` (only sessions
  the node's operators own keep it) and `revoke slack:* write project:shop` (nobody writes into somebody else's
  conversation unless allowed). `rules` shows every rule that reaches a thing, so a session's owner reads who can
  get in.
- **Named operators first.** `RULES=1` does not start on an installation where everyone runs the operator
  commands: rules need to know whose the node is.
- **The record**: one line per ask the node acted on or refused, without message text.
- `/aven grant` stays as it is, and is shown as a rule of the project with its end.

Out of scope: proofs and membership (2 Organisation: this change takes verified facts and the node's contexts as
inputs, and keeps a rule about an organisation to one stay in it); the link between nodes (4 Node); tools across
nodes (5 Shared tools); plugging tools in and the configuration store (6 Changes from the chat); watching a
session and writing into it from elsewhere (7 Shared sessions: `allow … write <session>` already works here); rights per turn; separating the sessions of one sandbox (accepted risk R3); per-session checks on
tools the sandbox calls directly; `/aven users`, which stays the editor of its own source.

## Capabilities

### New Capabilities

- `rules`: the rule and its text form, the table and its two sources, the check, a session's owner and a turn's
  speaker, what a session's node checks before the session asks, approvals, the commands, the record.

### Modified Capabilities

- `agent-messaging`: "The receiving agent decides who may ask it" said the agent's configuration decides; with
  written rules the receiving node's rules decide, the accept list being one source of them.
- `agent-mcp-endpoint`: "A project accepts people by name or by group" said only `messaging.accept` admits a
  person; a written rule naming the person or the group admits them too.

## Impact

- New, pure and tested: `src/rules.ts` (rule, text form, check), `src/ruletable.ts` (derivation, journal). New:
  `src/record.ts`, `src/rulescli.ts`.
- Callers: `src/operators.ts`, `src/chat/core/gates.ts`, `src/chat/core/commands.ts`,
  `src/chat/core/interactions.ts`, `src/messaging/service.ts`, `src/hostrouter.ts`, `src/turn.ts`. Kept:
  `src/state.ts` (a session's owner), `src/queuejournal.ts` and `src/turn.ts` (a turn's speaker), `src/control.ts`
  (one more request kind), `src/paths.ts`, `src/config.ts`.
- Surfaces: the Home tab (`homeBullets`, `src/chat/slack/blocks.ts`), `src/chat/teams/teamshome.ts`,
  `src/chat/web/webhome.ts`, the ⚙️ Session card (its owner). Docs: `docs/rules.md` (new), `docs/commands.md`,
  `docs/security.md`, `docs/runtime-config.md`, `docs/rollout.md`.
- Rollout: **bucket 2** for the derived table, the five callers and the owner and speaker kept: no flag. A test
  shows every answer is today's on the prod and home shapes, and the check runs beside the gates for a release on
  the canary and one on production before they call it. **Bucket 3** for everything a person can see: the journal,
  the commands, the per-call check, approvals and the record, behind `RULES=1`, off by default, canary first.
