## ADDED Requirements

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
