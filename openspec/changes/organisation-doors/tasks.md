# Tasks

## 1. Organisations in the registry
- [ ] 1.1 Top-level `organisation` (the node's), default `INSTALLATION_ID` with one boot line; a project's `organisation` defaults to it
- [ ] 1.2 "Local project" = of an organisation the node has not joined, in messaging, node tools, catalogue, web grouping, `add`
- [ ] 1.3 `slackWorkspaces` map; `workspaces` read as before (it still narrows each door), its organisations derived, one boot line (D3)

## 2. Doors
- [ ] 2.1 `orgOfDoor` (pure, tested) and `doorProjects`; every `teamProjects` caller moved
- [ ] 2.2 Slack, Teams, WhatsApp, web, node-chat resolve their organisation (D2)

## 3. Messaging and inventory
- [ ] 3.1 `domainOf` by organisation (D4); the shared-project refusal removed
- [ ] 3.2 Inventory's reach by doors and organisation (D5)

## 4. Documents and proof
- [ ] 4.1 `docs/configuration.md`, `docs/runtime-config.md`, `docs/glossary.md` (organisation, door), `docs/multitenancy.md` rewritten around organisations
- [ ] 4.2 Tests: the home- and prod-shaped registry fixtures load with no change of who sees what on any door; a project listed for two own doors keeps `messaging`
