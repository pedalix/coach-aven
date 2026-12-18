# sandbox-drivers Specification

## Purpose
Which driver runs a project's sandbox, how an installation selects it, what a setting that names another driver does, and what `/aven status` says about the sandboxes. ssh-docker is the only sandbox driver (a project may instead run on its node's machine, capability `host-driver`), and the bot never moves a project to another sandbox on a guess.

## Requirements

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

### Requirement: Settings only the removed driver read change nothing
The settings that only the Daytona driver or its SDK read — every variable whose name starts with `DAYTONA_`, `SNAPSHOT_NAME`, `SANDBOX_CPU`, `SANDBOX_MEMORY` and `SANDBOX_DISK` — SHALL change nothing, and the bot SHALL NOT warn about them. `SANDBOX_AUTOSTOP_MINUTES` is not one of them: it SHALL keep setting the idle stop of ssh-docker containers (capability `sandbox-idle-stop`).

#### Scenario: Leftover Daytona keys
- **WHEN** the bot starts with `SANDBOX_DRIVER=ssh-docker` and `DAYTONA_API_URL`, `SNAPSHOT_NAME` and `SANDBOX_CPU` still set
- **THEN** it starts with the same configuration as without them, and logs nothing about them

#### Scenario: A leftover URL without SANDBOX_DRIVER
- **WHEN** the bot starts with `DAYTONA_API_URL` set and `SANDBOX_DRIVER` unset
- **THEN** every project without a `driver` field runs on ssh-docker

### Requirement: The status report names sandboxes, not a provider
`/aven status` SHALL report whether the sandbox listing answered, under a name that is not a provider's: on Slack "Sandboxes", as the Teams status card already says "sandboxes". A listing whose Docker host cannot be reached, or whose command exits non-zero, SHALL count as a failed listing, not as an empty one: each project's sandbox SHALL then read as unknown, never as not created.

#### Scenario: The sandbox host cannot be reached
- **WHEN** `/aven status` runs on Slack and the sandbox listing fails: its Docker host cannot be reached, or the listing exits non-zero
- **THEN** the health line reads `Sandboxes ⚠️`, followed by the GitHub and Slack flags as before
- **AND** each project's sandbox reads `unknown`, not `not created`

#### Scenario: The listing answers
- **WHEN** `/aven status` runs on Slack and the sandbox listing answers
- **THEN** the health line reads `Sandboxes ✅`
- **AND** each project shows its sandbox as started, stopped or not created, as before

### Requirement: A project chooses its image and its privilege
A project's `sandbox.image` SHALL name the image its container is created from; without it the container SHALL use `SANDBOX_IMAGE`. A project's `"dind": true` SHALL make its container privileged docker-in-docker even without `privileged`. A project without a `sandbox` block, or without `dind`, SHALL run as a plain container: no `--privileged`, no runtime flag, no dockerd guard, no Sail paragraph in its prompt.

#### Scenario: A project without a block
- **WHEN** a project has no `sandbox` block
- **THEN** its container is created from `SANDBOX_IMAGE` without `--privileged` or a runtime flag, and no dockerd guard runs for it at chat preparation, in housekeeping or at the idle stop

#### Scenario: Prod's projects
- **WHEN** eleven projects say `"sandbox": { "dind": true }` and `SANDBOX_DIND_RUNTIME=sysbox-runc`
- **THEN** each runs docker-in-docker under sysbox exactly as before the change

#### Scenario: A project with its own image
- **WHEN** a project's block is `{ "dind": true, "image": "registry.example/laravel:1" }`
- **THEN** its container is created privileged from that image, and other projects keep the installation image

### Requirement: The sandbox settings have SANDBOX_ names
The installation SHALL read `SANDBOX_IMAGE`, `SANDBOX_HOST` and `SANDBOX_DIND_RUNTIME`, and SHALL NOT read their retired names (`SNAPSHOT_IMAGE`, `SSHDOCKER_HOST`, `SSHDOCKER_RUNTIME`).

#### Scenario: An installation not yet renamed
- **WHEN** `.env` sets only `SNAPSHOT_IMAGE`
- **THEN** the boot stops naming `SANDBOX_IMAGE`

### Requirement: A privileged sandbox on the bot's machine is confirmed
With `SANDBOX_HOST=local`, when some project resolves to privileged and `SANDBOX_LOCAL_PRIVILEGED` is not `1`, the boot SHALL log one warning saying the container is root-equivalent on the machine that holds the bot's secrets and Docker socket.

#### Scenario: Local mode with plain projects
- **WHEN** `SANDBOX_HOST=local` and every project resolves to `privileged: false`
- **THEN** nothing is logged about privilege

### Requirement: An installation caps what one project's container uses
The system SHALL keep every project container at the memory and CPU limits the installation sets with
`SANDBOX_LIMIT_MEMORY` and `SANDBOX_LIMIT_CPUS`, on a container it creates and on one that already exists,
without recreating a container. With a setting unset the system SHALL NOT set or change that limit.

#### Scenario: A new container
- **WHEN** both settings are set and the driver creates a project's container
- **THEN** the container has that memory limit, no swap beyond it, and that CPU limit

#### Scenario: A container created before the setting
- **WHEN** a setting is set and the driver prepares an existing container whose limit differs
- **THEN** the driver changes the limit in place, and the container keeps its files, its processes and its id

#### Scenario: A container already at the limit
- **WHEN** the driver prepares a container whose limits equal the settings
- **THEN** it changes nothing

#### Scenario: Nothing is set
- **WHEN** neither setting is set
- **THEN** the commands the driver runs are the ones it ran before this requirement, and a limit an operator
  set by hand stays

#### Scenario: Only one is set
- **WHEN** only the memory setting is set
- **THEN** the driver keeps the memory limit and leaves the CPU limit as it finds it

#### Scenario: The limit cannot be applied to a running container
- **WHEN** the in-place change fails, for example because the container already uses more memory than the
  new limit
- **THEN** the turn goes on in the container as it is, the failure is logged with the project, and the driver
  tries again the next time it prepares the container

#### Scenario: A value that is not a size or a number
- **WHEN** `SANDBOX_LIMIT_MEMORY` is not a size such as `6g` or `512m`, or `SANDBOX_LIMIT_CPUS` is not a
  positive number
- **THEN** the bot does not start and names the setting and the value

### Requirement: The inner dockerd starts with its cgroups nested
Before the bot's guard starts the inner dockerd of a docker-in-docker container on a cgroup-v2 host, it SHALL move the container's processes out of its root cgroup and enable the available controllers for the subtree, unless the subtree already has every controller. A running dockerd SHALL be left as it is.

#### Scenario: A privileged container on a cgroup-v2 host
- **WHEN** the guard starts dockerd in a `--privileged` container that was just started, and the agent then runs `docker run -m 64m alpine true`
- **THEN** the inner container starts and exits 0 (without the step: `cannot enter cgroupv2 "/sys/fs/cgroup/docker" with domain controllers`)

#### Scenario: A sysbox container
- **WHEN** the guard runs in a sysbox container, whose subtree already has every controller
- **THEN** no process is moved and no cgroup file is written

#### Scenario: A cgroup-v1 host
- **WHEN** `/sys/fs/cgroup/cgroup.controllers` does not exist
- **THEN** the guard starts dockerd as before

#### Scenario: A container whose dockerd once started without the step
- **WHEN** the guard restarts dockerd in a container where an earlier dockerd left child cgroups behind, and the write is refused
- **THEN** the guard still starts dockerd and reports its marker; the container gets the nesting at its next start
