## MODIFIED Requirements

### Requirement: ssh-docker runs every sandbox
The bot SHALL run the sandbox of every project not on the host driver on ssh-docker: a long-lived container on the Docker host `SANDBOX_HOST` names. `SANDBOX_DRIVER` and a project's `driver` SHALL be optional; `SANDBOX_DRIVER` SHALL take only `ssh-docker`, a project's `driver` also `host` (capability `host-driver`). An empty `SANDBOX_DRIVER` SHALL count as unset, a `null` field as absent; either way the same sandbox.

#### Scenario: Every setting names ssh-docker
- **WHEN** an installation sets `SANDBOX_DRIVER=ssh-docker` and every project in its configuration has `"driver": "ssh-docker"`
- **THEN** the bot starts, and every project's sandbox is created from `SANDBOX_IMAGE` on the host that `SANDBOX_HOST` names, then woken and driven over ssh-docker

#### Scenario: Nothing names a driver
- **WHEN** neither `SANDBOX_DRIVER` nor a project's `driver` is set
- **THEN** the project's sandbox runs on ssh-docker
- **AND** without `SANDBOX_HOST`, the project's first use of its sandbox fails with an error naming `SANDBOX_HOST`

#### Scenario: SANDBOX_DRIVER names host
- **WHEN** the bot starts with `SANDBOX_DRIVER=host`
- **THEN** it does not start, and its error says the host driver is chosen per project and `SANDBOX_DRIVER` takes only ssh-docker

### Requirement: A driver other than ssh-docker is a configuration error
A non-empty `SANDBOX_DRIVER` other than `ssh-docker` or `host` SHALL stop the boot with one sentence: the value, that the Daytona driver was removed after v0.42.0, and that ssh-docker is the only sandbox driver. A project's `driver` other than `ssh-docker` or `host` SHALL fail the load with the project's name: the boot SHALL fail and `/aven reload` SHALL keep the previous configuration.

#### Scenario: SANDBOX_DRIVER still names Daytona
- **WHEN** the bot starts with `SANDBOX_DRIVER=daytona`
- **THEN** it does not start, and its error reads `SANDBOX_DRIVER=daytona: the Daytona driver was removed after v0.42.0; ssh-docker is the only sandbox driver`

#### Scenario: A project names Daytona
- **WHEN** the projects configuration gives project `acme-shop` `"driver": "daytona"`, at boot or at `/aven reload`
- **THEN** the load fails with an error that names `acme-shop` and its `driver` value
- **AND** at boot the bot does not start, a reload keeps the previous configuration active, and the `orch sources` commands refuse it in the same words

#### Scenario: A misspelt driver
- **WHEN** a project has `"driver": "ssh-dokcer"`
- **THEN** the configuration is refused with an error naming the project, and the project is not run on any driver in its place
