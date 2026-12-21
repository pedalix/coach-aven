# Documentation

Start here, then go by what you are doing. Mechanisms only: anything that names a host, a tenant
or a person lives in an installation's private ops repo (`infra/<slug>/`).

## Start here

- [Why CoachAven](why.md): what runs today — who it is for, what it does differently, what it is not.
- [How it is built and run](how-we-work.md): invariants, specs first, one go for every installation, who does what.
- [Vision](vision.md): where it is going — an organisation's network of agents: join a machine to it, start it,
  use the organisation's tools; what does not move, and what is true of it today.
- [Target architecture](architecture.md): the target on one page — who, what, rule, ask; one table of rules and one
  check on each node; what the design knowingly does not prevent; the seven blocks and the decisions, each with its
  status. The formal model of it is in [`openspec/model/`](../openspec/model/README.md).
- [Glossary](glossary.md): installation, project, sandbox, turn, surface, routine, credit and the rest, in a sentence each.
- [Commands and buttons](commands.md): everything people can do with the agent (generated from the Home tab).
- [Troubleshooting](troubleshooting.md): by symptom — the bot does not start, does not answer, the first turn fails.
- [Security: what goes where](security.md): the data flow, what a sandbox can reach, retention, accepted risks.
- [Try it on one machine](quickstart.md): the web chat and local sandboxes from one `docker compose up`, measured.
- [Self-host with Slack or Teams](../README.md#self-host-with-slack-or-teams): from the trial to Slack to a server, one installation layout.
- [Security policy](../SECURITY.md) and [contributing](../CONTRIBUTING.md); licence Apache-2.0.

## What the agent can do

- [PR review and autofix](pr-review.md).
- [Project memory](memory.md).
- [Codex as a project's agent](codex.md): `"agent": "codex"`, its credit, what it does not do yet.
- [Sources](sources.md): mail, chat, calendars and trackers into a scrubbed store the agent queries.
- [Attribution](attribution.md): which client and initiative a call, message or ticket belongs to;
  rules first, a model second, people's answers as the evidence.
- [Multi-workspace installs](multitenancy.md#enabling-multi-workspace-installs-operator-steps).

## Run an installation

- [`infra/README.md`](../infra/README.md): one installation = one ops repo at `infra/<slug>/`.
- [`infra/deploy/README.md`](../infra/deploy/README.md): deploy onto a plain Linux host; the ops repo template.
- [Configuration reference](configuration.md): every `.env` setting and `projects.config.json` field, with its default.
- [Runtime config](runtime-config.md): `.env`, `projects.config.json`, prompts, MCP, the gateway, flags.
- [Rules](rules.md): with `RULES=1`, who may call a served tool, approve a risky call and change a rule or the
  configuration on a node; the commands and what is checked per call.
- [Sandbox drivers](sandbox-drivers.md): containers on a Docker host you own; the driver seam.
- [Sandbox images](../snapshot/README.md): the `laravel` and `plain` variants, the build, the Claude Code CLI pin.
- [Microsoft Teams](teams.md) and [Teams pitfalls](teams-pitfalls.md): the second chat driver.
- [Chat drivers and their capabilities](chat-drivers.md): what Slack, Teams, the web chat and the shadow driver
  implement, in one table pinned by a test.
- [Local dev](local-dev.md): running beside a production bot without colliding with it.
- [Rollout](rollout.md): how a change reaches every installation, what is asked on its own, and the flags.
- [Observability](observability.md) and [Housekeeping](housekeeping.md).

## Under the hood

- [The stream-json contract](stream-json-contract.md) and the [CLI probe](cli-probe.md).
- [Fixtures](fixtures.md): the recorded snapshots and goldens.
- [Project facts](project-facts.md): derived, machine-written state with provenance.
- [Contributor guide](../CLAUDE.md): commands, conventions, where things live in `src/`; the rules
  for a PR are in [`CONTRIBUTING.md`](../CONTRIBUTING.md).
- [The lab](lab.md): the bench for the ingest pipeline.
- `openspec/specs/`: the behaviour of record. `openspec list`: what is in flight.
