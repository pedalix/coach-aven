# Design

## D1. One field, two values, the default unchanged

`githubAuth: "app" | "token"` on a project. Absent, the project gets `cfg.github` exactly as before (the token when
set, else the App), so every installation without the field runs, mints and prompts as today. Naming the default
credential is the same as naming nothing. The field is read at load, so `/aven reload` changes it for new
conversations; a running conversation keeps the account its session was spawned with.

Rejected: "the App where it is installed on the repository's owner, else the token", without a field. It would
silently move every project of every installation that has both credentials, and an App installed later would move
them again.

## D2. The bot keeps every credential it holds; the project picks one

`Config.github` stays the default credential. Beside it, `Config.githubCredentials` holds `{ app?, token? }`. When
`GITHUB_TOKEN` is set, the App is read too if `GITHUB_APP_ID` is set; a key that cannot be read leaves the App out with
one warning instead of stopping the boot — before this change such an installation started, and one without the field
still must. `projectGitHub(cfg, choice)` (pure, `src/githubaccess.ts`) returns `cfg` itself for no field or the
default credential, and otherwise a copy whose `github` is the named credential. Every GitHub function keeps taking a
`Config`, and callers pass the project's: `openChat` rebinds `cfg` once at its top, so the mint, `seedComposer`,
`seedOrgRead`, the prompt flags (`noGitHub`, `githubApp`) and the session all follow; the pollers, `/aven status`,
`/aven autofix`, `/aven grant` and the tenant sync call `projectGitHub` with the project they serve.

## D3. A credential the bot does not hold fails the load

`githubAuthFieldError(value, env)` checks against the bot's environment, like the Bitbucket check: a value that is not
`app` or `token`, `GITHUB_AUTH=none`, `token` without `GITHUB_TOKEN`, `app` without `GITHUB_APP_ID` or a key setting.
The error names the project, the field and the missing setting. The only case the load cannot see — a key setting
that points at an unreadable file beside a token — fails the project's turns with an error that says the App's key
could not be read; the pollers skip that project with a warning instead of stopping for every project.

## D4. Identity per credential, carried by the session

The identity is looked up once per credential per process (keyed by kind: an installation holds at most one App and
one token), single-flight, a failure not kept — as before, per credential. `gitIdentityOf(cfg)` gives the project's:
hand-named, else looked up, else `coach-aven[bot]`. The process-wide live bindings (`GIT_NAME`, `GIT_EMAIL`,
`ATTRIBUTION_SETTINGS`, `setGitIdentity`) are gone: `claudeLaunch` takes `identity` (author, committer and the
`--settings` attribution together), `seedGitHubAuth` takes it for the sandbox's git config, and the pollers compare
pull request and review authors with the project's login. A launch without one (the CLI probe) is the default's, byte
for byte.

## D5. Open questions, decided

- **`GITHUB_BOT_LOGIN` / `GITHUB_BOT_USER_ID`** name the account of the default credential — what they always named.
  A project on the other credential has its account asked from GitHub (`projectGitHub` drops the hand-named one). The
  alternative, binding them to the token always, would change what they mean on an App-only installation.
- **`GITHUB_AUTH=none`** stays installation-wide: there is no credential to pick, so a project naming one fails the
  load ("GITHUB_AUTH=none gives the bot none"). A project cannot ask for `none` on an installation that has access:
  not asked for, and a project without GitHub repos already gets no token.
- **`orch mirror`** is an installation job, not a project's: it writes into the App's installation and never could with
  a token. It uses the App whenever the bot holds one (`cfg.github` when that is the App, else
  `githubCredentials.app`), instead of refusing when a token is the default.
- **`githubReadOrg`** follows the project's credential: it mints only when that is the App, as before.

## D6. A seeding starts with no gh account (added after review)

gh ≥ 2.40 keeps several accounts per host: a second `gh auth login --with-token` adds an account beside the first, and
`gh auth logout --hostname github.com` with two accounts refuses ("specify `--user`") and removes nothing — checked with
gh 2.97, the image's. So a project moved to another credential kept the old token in `~/.config/gh/hosts.yml`, and the
`GITHUB_AUTH=none` branch's logout never worked against two accounts either. In the image gh has no keyring and keeps
its tokens in that file alone, so the seeding removes the file first (`GH_LOGOUT`, `src/project.ts`), with a check,
before the token is written and before any login; the branch without a token does the same instead of `gh auth logout`.
The removal does not depend on the login: after a tolerant login that fails, gh holds **no** account for that turn — git
still pushes with the new token through its helper, and a `gh` call fails visibly inside the turn, as it did before
when the login failed. The next turn logs in again. The same command removes `/root/.gh-read-token`; `seedOrgRead` runs
right after the GitHub seeding and writes it again when the turn mints one, so no extra command runs per turn.

Rejected: `gh auth logout --user <old>` — the bot does not know the old login once the project's credential changed, and
reading it from `gh auth status` is a parse of human output for what one `rm` does.

## Model

This belongs to the target's *who* (the account a project acts as) and realises no new guard: it narrows what a
sandbox holds and does not change who may drive a project.
