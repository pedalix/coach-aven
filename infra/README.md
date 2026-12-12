# infra/ — deploy tooling, infrastructure modules, and your installations

```
deploy/     deploy.sh <slug> <command>, systemd unit templates, nginx example, ops.example/ (the
            template for an ops repo)                                              → deploy/README.md
teams/      Terraform module: a Teams installation's bot identity (Entra app, Azure Bot, Teams
            channel) + the app package; publish.sh for the org catalog               → teams/README.md
gateway/    An MCP gateway as one container (agentgateway): a route and a key per project, an
            allow-list of tools, upstream credentials that stay on its host        → gateway/README.md
<slug>/     YOUR installations — each a private ops repo checked out here (projects, prompts,
            deploy.env, secrets, notes). Gitignored by allow-list: nothing under infra/ is tracked
            except the three directories above and this file, whatever the slug.
```

One installation = one ops repo = one `infra/<slug>/`. Every deploy command names the slug
(`npm run ops -- <slug> deploy`); there is no default. The product repo documents mechanisms;
anything that names a host, a tenant, a customer or a person belongs in the ops repo.

**When the bot writes its own configuration** (`CONFIG_WRITES=1`, `docs/runtime-config.md`), the box's
`projects.config.json` can be newer than the ops repo's. Import before you change anything: run
`npm run ops -- <slug> import`, commit what it pulled, then edit and `export`. `import` also pulls
`projects.history.jsonl`, the bot's own record of the changes it made; `export` never uploads that
file, and it refuses while the box's copy has more lines than the checkout's, because its
`projects.config.json` would put back what the bot changed. The refusal names the two counts and the
way out: import, commit, export.

**What stays on the machine.** `secrets/` (a tool's credentials, set with `aven secret set` on the
box), `rules.jsonl`, `record/`, `control/`, `orgs.json`, `org-keys/`, `signins/`,
`catalogue.json` and `calls.json` are the node's own state:
`export` and `import` never carry them, and `deploy/ops.example/.gitignore` keeps them out of an ops
repo whose checkout is the installation directory.
