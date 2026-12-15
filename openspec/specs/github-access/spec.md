# github-access Specification

## Purpose
How an installation reaches GitHub: a plain token, a GitHub App's installation tokens minted per turn, or — said explicitly — no access at all.

## Requirements

### Requirement: An installation may run without GitHub access
With `GITHUB_AUTH=none`, the bot SHALL start without a GitHub credential: it SHALL seed no token into a sandbox, ask the GitHub API without authentication, write no composer `auth.json`, and tell the agent in its system prompt that nothing can be pushed. Any other value, or `none` beside `GITHUB_TOKEN` or `GITHUB_APP_ID`, SHALL stop the boot. Unset, a missing credential SHALL stop the boot as before.

#### Scenario: The quickstart's read-only trial
- **WHEN** the installation sets `GITHUB_AUTH=none` and a project lists a public repository
- **THEN** the sandbox clones it anonymously, `gh` stays logged out, and the agent, asked for a change, shows the diff and names the token that would let it open a pull request

#### Scenario: A forgotten token
- **WHEN** neither `GITHUB_TOKEN`, `GITHUB_APP_ID` nor `GITHUB_AUTH` is set
- **THEN** the boot stops, as it always did

#### Scenario: Prompts unchanged
- **WHEN** `GITHUB_AUTH` is unset
- **THEN** every system prompt is byte-identical to today's golden fixtures

### Requirement: A project may read a whole GitHub organisation
For a project that names an organisation in `githubReadOrg`, the bot SHALL write a token for every repository its GitHub App sees in that organisation into `/root/.gh-read-token` before each turn. A project without the field SHALL get no such token.

#### Scenario: The overview project
- **WHEN** the project `desk` holds `Harbor/desk`, names `Harbor` in `githubReadOrg`, and Mira asks what changed this week
- **THEN** its agent reads commits and pull requests of every `Harbor` repository through the API, with none of them cloned

#### Scenario: Every other project
- **WHEN** a project does not name an organisation
- **THEN** its sandbox gets the token for its own repositories and no second one

#### Scenario: A typo
- **WHEN** `githubReadOrg` is a path, a list or blank
- **THEN** the load fails and names the project and the field

### Requirement: The organisation-wide token cannot change anything
The token of `githubReadOrg` SHALL carry read permissions only, whatever the App's installation granted and whatever grants are active, and SHALL never carry secret scanning alerts or webhooks. `git` and `gh` in the sandbox SHALL keep using the token scoped to the project's repositories.

#### Scenario: A push to a repository the project does not hold
- **WHEN** the agent of `desk` tries to push to `Harbor/shop`
- **THEN** GitHub refuses it: the token git uses does not cover that repository, and the other one cannot write

#### Scenario: The installation granted write
- **WHEN** the App's installation holds `contents: write`
- **THEN** the organisation-wide token asks for `contents: read`

### Requirement: A missing organisation-wide token does not stop a turn
When the token of `githubReadOrg` cannot be minted, the bot SHALL report a GitHub credential failure and go on with the turn. Without App authentication the field SHALL have no effect.

#### Scenario: The App is not installed there
- **WHEN** `githubReadOrg` names an organisation the App is not installed on
- **THEN** the operators see the failure with GitHub's answer, and the project's conversation works as before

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
