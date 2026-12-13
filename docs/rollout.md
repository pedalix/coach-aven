# Rollout

A change is done when every installation runs it. One go from the maintainer covers the whole way: the merge, and the
deploy to every installation, production included.

## How a change ships

1. **Say the idea** in a few lines before the code: what it does, where it lives, what else was considered. A fix needs
   none of this.
2. **One pull request** carries all of it: the OpenSpec change (already archived into the specs), the code, the tests
   and the documents. A change larger than a fix gets one independent review before the go.
3. **Merge, then ship everywhere** with one command: `npm run ship -- <every slug>`. It goes in `STAGE` order, the
   operator's own installations first, and stops at the first one that does not come up. So production still runs only
   what another installation already started ([`infra/deploy/README.md`](../infra/deploy/README.md)). A change that can
   only be proved live is tried on the first installations before the same go takes it further.

Documents alone are merged and travel with the next ship. `npm run where` shows what each installation runs,
`npm run where -- <PR#>` where a change is. There is no table of dates to keep.

## Ask first

A go for a change does not cover these; each is asked for on its own:

- **Access.** Somebody, or another node, gets to a project, a tool or data they could not reach before.
- **Deleting data.**
- **A change with no simple way back**: after it the earlier version cannot read what is stored, or an installation's
  `.env` has to change first.

## Going back

`npm run ship -- <slug> --version <earlier>`. The earlier image is still on the box, so it takes about a minute, and a
turn that was running is recovered at the next start. Then fix `main`: the next ship brings the newest `main` again.

## Flags

A new thing is on when it ships. It gets a flag only where it could get in the way of a client's people while they
work. Such a flag is off by default, has a row here from the pull request that adds it, and goes away with its row once
it is on everywhere. What an installation chooses for good, such as its chat or its model credit, is a setting and
belongs in [`configuration.md`](configuration.md).

| Flag | What it turns on | On |
|---|---|---|
| `RULES=1` | the table of rules, organisations and what stands on them ([`rules.md`](rules.md)); needs a named operator | every installation |
| `OPERATOR_CONTROLS=1` | operators by name, a project's model and effort from the chat | every installation with Slack |
| `OUTBOUND_FILES=1` | the agent hands files back | every installation with Slack |
| `CONFIG_WRITES=1` | changes of the configuration from the chat | one of the operator's own |
| `ROUTINE_GUARD=1` | a missed routine is caught up, a failed one retried once | the operator's own |
| `ROUTINE_SKIP_EMPTY=1` | a routine with nothing new costs no model turn | the operator's own |
| `REPO_SKILLS=1` | every repository's own skills in a project of several | nowhere |
| `learn: {mode: "shadow"}` in `attribution.json` | the attribution's learning loop, showing only | the operator's own project |

Until v0.65.0 this page was a ledger with a row per change: [the last
one](https://github.com/pedalix/coach-aven/blob/v0.65.0/docs/rollout.md).
