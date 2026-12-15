## ADDED Requirements

### Requirement: A project may choose which of the bot's GitHub credentials it uses
A project MAY set `githubAuth` to `app` or `token`. With `app` the bot SHALL mint each turn's token from its GitHub App for the project's repositories only; with `token` it SHALL use `GITHUB_TOKEN`. Every GitHub read the bot makes for the project SHALL use the same credential. Without the field the project SHALL use the installation's default credential, as before.

#### Scenario: Two projects on one node
- **WHEN** an installation sets `GITHUB_TOKEN` and a GitHub App, `desk` names `"githubAuth": "app"` and `ledger` names nothing
- **THEN** the sandbox of `desk` holds an App token for `Harbor/desk` alone, and the sandbox of `ledger` holds the static token
- **AND** the auto-review and the autofix read `Harbor/desk`'s pull requests and checks with the App

#### Scenario: Prompts unchanged
- **WHEN** no project names `githubAuth`
- **THEN** every token, identity and system prompt is what it was before the field existed

#### Scenario: The default credential named
- **WHEN** an installation without `GITHUB_TOKEN` runs on its App and a project names `"githubAuth": "app"`
- **THEN** the project behaves exactly as one without the field

### Requirement: A project cannot name a credential the bot does not hold
The load SHALL fail, at boot and at `/aven reload`, for a project whose `githubAuth` is neither `app` nor `token`, names `token` without `GITHUB_TOKEN`, names `app` without `GITHUB_APP_ID` and a key setting, or names either under `GITHUB_AUTH=none`. The error SHALL name the project and the missing setting.

#### Scenario: The App is not configured
- **WHEN** `desk` names `"githubAuth": "app"` and the installation sets only `GITHUB_TOKEN`
- **THEN** the load fails with `project "desk" githubAuth "app" needs the GitHub App's settings, and GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_PATH (or GITHUB_APP_PRIVATE_KEY) not set`

#### Scenario: No GitHub access
- **WHEN** the installation sets `GITHUB_AUTH=none` and a project names `"githubAuth": "token"`
- **THEN** the load fails and says that `GITHUB_AUTH=none` gives the bot no credential

#### Scenario: A typo
- **WHEN** a project names `"githubAuth": "pat"`
- **THEN** the load fails and says the field takes `app` or `token`

### Requirement: An App beside a token is read without stopping the boot
When `GITHUB_TOKEN` and `GITHUB_APP_ID` are both set, the bot SHALL read the App's settings at boot and keep them for the projects that name `app` and for `orch mirror`. A key that cannot be read SHALL leave the App out with one warning; the boot SHALL go on.

#### Scenario: A stale App id beside a token
- **WHEN** the installation sets `GITHUB_TOKEN` and `GITHUB_APP_ID` and its key file is missing
- **THEN** the bot starts on the token as before, and warns that no project can use the App

#### Scenario: Mirrors on an installation with both
- **WHEN** the installation sets `GITHUB_TOKEN` and a readable GitHub App
- **THEN** `orch mirror` mints its write tokens from the App instead of refusing

### Requirement: A sandbox keeps no token of an earlier credential
Every turn's seeding SHALL first remove every account `gh` holds in the sandbox and the organisation-wide read token, whatever the login that follows does. After it `gh` SHALL hold at most the current credential's account, and `/root/.gh-read-token` SHALL exist only when that turn minted it.

#### Scenario: A project moved from the token to the App
- **WHEN** `desk` ran on `GITHUB_TOKEN`, then names `"githubAuth": "app"` and the operator reloads
- **THEN** after `desk`'s next turn is seeded, `gh auth status` shows one account, the App's bot, and the static token is nowhere in the sandbox

#### Scenario: The tolerant login fails
- **WHEN** the routine guard is on and `gh auth login` fails after its retries
- **THEN** `gh` holds no account for that turn, git pushes with the new token through its helper, and the old token is gone

#### Scenario: A project leaves the App
- **WHEN** a project with `githubReadOrg` moves to `"githubAuth": "token"`
- **THEN** its next turn removes `/root/.gh-read-token` and writes none
