# Tasks

## 1. The own organisation
- [ ] 1.1 `DEFAULT_ORG` (validated), else `INSTALLATION_ID`; at start with `RULES=1`, the held one of that name or a new one (D1)
- [ ] 1.2 Leaving the own organisation refused; one boot line

## 2. A project without the field
- [ ] 2.1 `projectOrganisation` and every reader of the absence moved to it (D2)
- [ ] 2.2 The boot log names rules that no longer reach a project that moved into the own organisation

## 3. Agent tasks between member nodes
- [ ] 3.1 Each message of a task between member nodes checked as an `open` (D4); `agents` lists member nodes' opened projects
- [ ] 3.2 Remove the requirement and task 2.5 from `control-plane-next`

## 4. Documents and proof
- [ ] 4.1 `docs/architecture.md` (*Installation first*: an own organisation, linking is membership), `docs/runtime-config.md` (`DEFAULT_ORG`), `docs/configuration.md`, `docs/hub.md` (linking two installations), the plan's step 2
- [ ] 4.2 Tests: first start creates and a second start reuses; a held name is the own one; an invalid `DEFAULT_ORG` stops the start; a project without the field in the own context; a rule that no longer reaches it named; a task between member nodes accepted by a rule and refused without one; the formal model's samples where they read "local"
