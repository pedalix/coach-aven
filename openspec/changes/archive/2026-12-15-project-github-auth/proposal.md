# A project chooses which of the bot's GitHub credentials it uses

## Why

An installation has one GitHub access for all its projects: a `GITHUB_TOKEN` wins over the App, and the git identity
and the `Co-Authored-By` trailer are one per process. So on a node where one project needs a personal token and another
would do with the App, both get the token: the sandbox holds a token that reaches every repository of its owner, and
the commits carry that owner's address (which a project's own name check may reject).

## What Changes

- A project may say `"githubAuth": "app"` or `"githubAuth": "token"` in `projects.config.json`.
- `app`: a token minted per turn for the project's repositories only (the existing App path), commits and pull
  requests by the App's bot user, the attribution trailer with its address. `token`: the static token and its owner.
- Absent: the installation's default, as today — the token when set, else the App. Prompts stay byte for byte.
- A project that names a credential the bot has no settings for fails the load (boot and `/aven reload`), with the
  setting that is missing.
- The git identity and the attribution become a property of the project's session, not of the process. Everything
  that read `cfg.github` for a project reads the project's credential: the mint, the PR and CI reads, the auto-review
  and autofix pollers, `/aven status`, `/aven grant`, composer's `auth.json`, the prompt's GitHub flags, the tenant sync.
- The App, beside a token, is read at boot; `orch mirror` uses it whenever the bot holds one.
- `orch inventory` shows the field.

## Capabilities

### Modified Capabilities

- `github-access`: a project picks one of the bot's credentials.
- `bot-git-identity`: the identity belongs to a credential, and so to the project's session; the hand-named account is
  the default credential's.

## Impact

- Nobody's behaviour changes until a project names a credential: no field → the same token, identity and prompt.
- A project moved to `app` gets less access, not more: its sandbox holds a token for its own repositories, about an
  hour. Moving one to `token` on an App installation is not possible unless the operator sets `GITHUB_TOKEN`.
- No flag: the field is the switch. The way back is to remove it and `/aven reload`.
- No data is deleted.
- An installation with `GITHUB_TOKEN` and a `GITHUB_APP_ID` whose key cannot be read still starts, with a warning.
- `orch mirror` on an installation with both credentials now runs with the App instead of refusing.

Out of scope: retiring the static token mode (it stays), several Apps or several tokens per installation, a project
choosing `none`, other hosts (Bitbucket keeps its one credential), and per-installation special cases.
