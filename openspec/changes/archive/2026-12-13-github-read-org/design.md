# Design

## D1. A second token, not a wider first one

An App token is minted for one installation, and the project's own repository may live in another organisation than the
one it reads. One token could not cover both. Two tokens also keep the rule simple: what can write is scoped to the
project, what is wide can only read.

## D2. The same permissions, every level read

The list is the sandbox token's standing set with each level lowered to read, within what the installation granted. Code,
pull requests, checks, branch protection and Dependabot alerts are all there; secret scanning alerts and webhooks stay
out, as they do for the first token. An operator's grant never widens it.

## D3. A file the scripts name

`git` and `gh` do not know about it. A script reads the file and calls the API. That keeps a push or a pull request on the
project's token without any rule about which command uses what.

## D4. A failed mint is reported, and the turn goes on

The project's own work does not need the wide token. The failure goes where every GitHub credential failure goes (the log
and the error tracker), and the script that reads the organisation gets GitHub's refusal.

## Rejected

- **Pulling the organisation as a source** (`sources.github`): the sandbox would hold no wide token, which is safer, but
  every new column in a report would be a release of CoachAven. The agent can add one to its own script in a minute.
- **Every repository in `repos`**: more than a hundred clones in one sandbox, with write access to each.
