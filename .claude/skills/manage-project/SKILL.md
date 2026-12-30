---
name: manage-project
description: Add, edit, temporarily disable or restore a CoachAven project on a specific installation. Use for registry entries, project instructions, repository scope, workspace membership, tool connections and related configuration.
---

# Manage a CoachAven project

## Locate the active registry

Resolve the **installation** and **project slug** separately. A slug can occur on multiple installations. Use the user's target and current runtime evidence. Ask only if the target or intended access remains ambiguous.

1. From the checkout with the private overlays, inspect `infra/<installation>/deploy.env` and any installation runbook. `npm run where` lists staged installations. `npm run ops -- <installation> status` shows the pin and containers. These commands do not determine the loaded registry.
2. Check the running bot's installation directory, mounts and environment. `DEPLOY_HOST=localhost` runs locally. A compose installation usually mounts `REMOTE_DIR` at the same path inside the container. A deployment overlay may contain only `deploy.env`. The compose pin file and the bot's own `.env` serve different purposes.
3. Use the same path rules as `src/paths.ts` and `src/config.ts`. The process sets `AVEN_DIR` before the bot reads its `.env`. An absolute `PROJECTS_CONFIG_PATH` wins. Resolve a relative value against the installation directory. The default is `projects.config.json` inside that directory. Prompts and `projects.history.jsonl` live **beside the selected registry**. A file in a source checkout or overlay can be unrelated to the running bot.

The following read-only check runs in the bot's environment with its code and dependencies (typically `/app` in the bot container). It prints paths and counts only. Keep the output private. If the running process has no `AVEN_DIR`, first establish its package root and set the equivalent directory for this check.

```bash
node --import tsx --input-type=module <<'JS'
if (!process.env.AVEN_DIR?.trim()) throw new Error('Identify the installation directory first')
const { configWritesEnv } = await import('./src/config.ts')
const { installDir, settingPath, projectsConfigDefault } = await import('./src/paths.ts')
const { loadProjects } = await import('./src/projects.ts')
const registry = settingPath(process.env.PROJECTS_CONFIG_PATH) ?? projectsConfigDefault()
const mayBeEmpty = configWritesEnv(process.env, registry).on
console.log({ directory: installDir(), registry, mayBeEmpty })
try {
  const { projects } = loadProjects(registry, process.env, { mayBeEmpty })
  const unique = new Set(projects.map(p => p.slug))
  console.log({ projects: projects.length, duplicateSlugs: projects.length - unique.size })
} catch {
  console.error('Registry validation failed. Inspect the error privately on this installation.')
  process.exitCode = 1
}
JS
```

This reads the files on disk. The node inventory reports which configuration is loaded. A pending change requires reconciliation before further edits. When multiple home tenants share a project, use the same tenant identities as `src/chat/root.ts` for the loader's sharing check.

## Choose a writer

- **Supported operator action.** For a connection change, prefer the existing audited commands or a permitted Agent console action. Check the installation, organisation, project and before/after lists. The receiving node enforces inspection and change rights separately. Use the authenticated operator on the correct node. A preview or proposal has no effect until applied.
- **Standard private overlay.** Check `infra/deploy/deploy.sh` for exactly which files `import` and `export` transfer. Compare those files against the live installation without printing secrets, including the project history and prompt directory. Check for local edits and changes made by the bot. If the live files are newer and no local edits would be lost, use `npm run ops -- <installation> import` and review the private diff. Resolve conflicting edits before applying anything. Export requires a clean private overlay and guards against newer history on the host. A matching line count alone cannot establish equal contents.
- **Custom registry or local installation without a runtime overlay.** Check the actual bind mount, ownership, path and installation-specific source of truth. The standard export copies a fixed set of paths. It can miss a custom registry or overwrite unrelated files. Use the installation's writer or a narrowly scoped edit of the verified live files. Validate a candidate in the same directory, preserve permissions, compare the inputs again immediately before replacement and use an atomic rename. Stop if the target changed or a symlink would be replaced. Keep unrelated user changes intact.

For file edits, keep a private, timestamped backup outside the live prompt and registry paths. Restrict its directory and files to the owner. Include the original entry, its position, affected references, prompts and any files being changed. Confirm you can reconstruct the original before switching. Keep customer names, credentials, private prompts and configuration out of the public repository, PRs and logs.

## Change the requested scope

Use the deployed version's `src/projects.ts` for the schema. Consult `docs/runtime-config.md`, `docs/configuration.md`, `docs/sandbox-drivers.md` or `docs/ensemble.md` for the relevant mode.

- **Identity and access.** Check for duplicate slugs. A rename changes session and sandbox identity. Check the effective organisation, including `DEFAULT_ORG`, and keep personal node ownership separate. When `workspaces` exists it is explicit. Preserve both array and `{ projects, channelPrefix }` forms. Only add the requested tenants. Review any new access, data deletion or hard-to-reverse change under `docs/rollout.md`. Apply existing authorisation without asking for it twice.
- **Repositories and execution.** Check the primary repository, checkout layout, GitHub or Bitbucket access and any dependency-derived scope (`docs/project-facts.md`). Verify the agent, driver and sandbox options. A host project, an ordinary sandbox and a team profile have different constraints. A changed image or mount can require a replacement sandbox. Keep existing work and sessions safe.
- **Instructions.** A nonempty `projects.d/<project>.md` overrides `systemPrompt`. Check both. For a new prompt use the repository's actual instructions and relevant project decisions. Describe responsibilities, workflow and constraints. Avoid repeating universal instructions or copying secrets. Review the rendered result for applicable entry points when the console is available.
- **Tools and triggers.** Distinguish direct MCP entries, shared tool connections and holder-side permissions. Verify required variable names and availability privately. Gateway entries use `auth: "gateway-m2m"` with `oauth` and installation or project credentials. Check the target gateway route and scopes when relevant. Check tracker routing, pollers, webhook conditions, Slack channel bindings and source credentials only where affected. Creating grants, deploying another service or sending a test message requires appropriate authority.

## Temporarily disable or restore

Check for in-flight work, pending approvals and dependencies. A board can remain active after all members have finished. Inspect actual work before interrupting anything.

Remove only the selected entry and its explicit membership references. Archive its prompt so reusing the slug cannot silently load it. Export copies files and leaves remote files omitted locally in place. Verify the prompt on the host. For a team, inspect its brief, check labels and any dedicated access file. Archive only files proven to belong solely to this project. Preserve shared grants, personal access, ledger, conversations, worktrees, sandboxes, credentials and history.

For restoration, first check for slug conflicts and changes since the backup. Validate against the running version, which may no longer support the archived options. Reinsert just the affected records into the current registry. Verify prompt and file checksums. Reassess expiring grants, owner assignments and access separately. Avoid replaying an old grant or overwriting newer configuration.

## Apply and verify

1. Validate with `parseRegistry` or `loadProjects` from the target version using the installation's environment. Confirm other projects, tools and workspace links are unchanged. Recheck the live inputs before applying.
2. For a standard overlay, commit only the reviewed private changes and use `npm run ops -- <installation> export`. For a custom path, apply only the validated changes to the confirmed destination. Never upload bot-owned history or state.
3. For registry or prompt edits use the authorised local operator's `/reload` in Web Chat or `/aven reload` in Slack. A pending software deployment can also load the files at startup. Environment changes require the installation's restart procedure. Existing conversations keep the instructions and MCP setup they opened with.
4. Verify the loaded inventory (`/node` or `/api/node` where available), expected project count, entries, permissions and absence of pending changes. Check the affected workflow and bot logs without exposing private data. A successful upload or HTTP response alone is insufficient. Report the installation, result, backup location and any remaining action. If validation or reload fails, protect the last good configuration and reconcile any concurrent changes before trying again.
