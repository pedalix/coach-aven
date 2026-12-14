## MODIFIED Requirements

### Requirement: One setting names the installation directory
The bot SHALL keep every file it writes at runtime under the installation directory, named by `AVEN_DIR`. That covers `state.json`, `queue.jsonl`, `usage/`, `facts/`, `memory/`, `feedback/`, `events/`, `shadow/` and the mirror job's `mirrors/`, and `data/` unless `AVEN_DATA_DIR` names another place.

#### Scenario: Directory set
- **WHEN** the bot runs with `AVEN_DIR=/srv/acme` and a turn completes
- **THEN** `state.json`, the month's usage file and the event journal are written under `/srv/acme`, and nothing is written beside the code

#### Scenario: Data directory set apart
- **WHEN** both `AVEN_DIR=/srv/acme` and `AVEN_DATA_DIR=/data/acme` are set
- **THEN** the sources store and the routine run requests live under `/data/acme`, and every other runtime file under `/srv/acme`
