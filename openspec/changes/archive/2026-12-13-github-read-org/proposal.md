# A project that reads a whole GitHub organisation

## Why

A project's GitHub token covers that project's repositories and nothing else. That is right for an agent that changes
code, and it stops the one project whose job is the overview: which repositories changed this week, what each site runs
on, which ones have no checks. Today such a question goes to every project's agent in turn, which is slow, costs a
conversation each, and misses the repositories no project holds. Cloning all of them into one sandbox is slow and large.

## What Changes

- A project may name one GitHub organisation in `githubReadOrg`. Every turn then also gets a read-only token for all of
  its repositories, in a file of its own: `/root/.gh-read-token`.
- `git` and `gh` keep the token scoped to the project's repositories, so nothing is pushed on the wide one.
- `orch inventory` shows the field.

## Capabilities

### Modified Capabilities

- `github-access`: a second, read-only credential over one organisation, for a project that asks for it.

## Impact

- Nobody's behaviour changes until a project names an organisation.
- **New access, asked on its own:** everyone who may talk to such a project can read all of that organisation's code
  through it. So can a text that manages to instruct its agent.
- The way back is to remove the field and reload; the last token ends within an hour.

Out of scope: several organisations, a list of repositories, other hosts, and scripts that use the token (they belong to
the project's own repository).
