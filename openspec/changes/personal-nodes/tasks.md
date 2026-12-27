## Rollout of the first device pair

- [x] Sign a bounded, sorted list of assignments tied to the membership entry. Check legacy entries, late extensions, tampering, duplicate keys and names, size, self-assignment, no-op, provider conflict, removal and readmission in `src/org/owner.test.ts`.
- [x] Add keeper CLI commands and local confirmation in Nodes. Check CLI help, browser confirmation and the issuer, account, stay, generation and block cases in `src/org/owner.test.ts`.
- [x] Authenticate the envelope signer and restrict owner evidence to web project conversations. Check replay, stale generation, a shared server, identity conflict and named rules with `src/messaging/owner.test.ts` and `src/authority.link.test.ts`.
- [x] Route an existing expiring grant to the actual holder project. Exercise Room and Private, duplicate posts, blocked threads, controls, files and queued work in `src/chat/web/personal.test.ts` and `src/chat/node/files.test.ts`.
- [x] Test the device checks in isolation with `npx -y @informalsystems/quint@0.35.0 test personalNodes.qnt` in `openspec/model`. Run `node check-kernel.mjs` there against the unchanged rule kernel.
- [x] Check navigation and existing history in both web views on two installations. Repeat owner assignment and deployment and verify the entries and running containers are unchanged.

The full model and wider integration matrix below are tracked independently of the first pair.

## 1. Identity and model

- [ ] 1.1 Model per-organisation owner assignments, generation, eligibility and a rogue device. Add stories for two devices, a shared server, reassignment, membership loss, identity conflict and automation. Run `cd openspec/model && npx -y @informalsystems/quint@0.35.0 test stories.qnt`, the invariant run in the model README and `node check-guards.mjs`.
- [ ] 1.2 Update the rule oracle and regenerate differential samples using the model README. Verify with `node --import tsx --test src/rules{,.model}.test.ts` and `node openspec/model/check-kernel.mjs`.

## 2. Organisation and local confirmation

- [ ] 2.1 Implement versioned entry parsing, signing and compatibility checks. Exercise legacy fixtures, altered rows, duplicate or removed keys, a full entry and size rejection in `src/org/entry.test.ts` and `src/org/admission.test.ts`.
- [ ] 2.2 Implement atomic keeper operations, owner inspection, confirmation, clear and admission with owner. Exercise keeper self-assignment, unsolicited owner claims, no-op, provider conflict, removal and re-admission in `src/org/orgs.test.ts` and `src/aven.test.ts`.
- [ ] 2.3 Implement local web-account confirmation and disconnect in Nodes using the existing authenticated operator flow. Verify two logins, sign-out, issuer change, operator loss and loopback in `src/org/webjoin.test.ts` and `src/chat/web/server.test.ts`.

## 3. Requests and holder checks

- [ ] 3.1 Add a pure source resolver with positive and negative cases in `src/org/owner.test.ts`. Check shared nodes, other surfaces, explicit proof failure and unsolicited identity fields.
- [ ] 3.2 Transport typed owner evidence with capability negotiation. Verify the actual envelope signer, org, generation, request kind, target, replay and downgrade handling in `src/messaging/link.test.ts` and `src/authority.link.test.ts`.
- [ ] 3.3 Integrate holder-side decisions, source attribution and audit redaction. Verify no tool, rule edit, approval or host rights derive from ownership with `src/rules.test.ts`, `src/turn.authority.test.ts` and `src/turn.host.test.ts`.
- [ ] 3.4 Recheck queued work, reads, controls and file transfers on loss of rights. Test an offline holder, local deny, stale generation and a replacement device in `src/controlplane.e2e.test.ts` and `src/nodechat.e2e.test.ts`.

## 4. Integration and documentation

- [ ] 4.1 Reuse the private and file flows in `cross-node-continuity`. Address the real holder project and switch an authorised route without importing or reviving pilot grants. Test two assigned devices, an unassigned server and a provider switch with a matching email in `src/chat/web/personal.test.ts` and `src/chat/web/far.test.ts`.
- [ ] 4.2 Resolve the holder's web room and private thread independently. Keep ordinary node conversations separate. Test a retry, an attachment, a competing answer, a different room participant and a copied private address in `src/nodechat.e2e.test.ts` and `src/chat/web/server.test.ts`.
- [ ] 4.3 Check navigation, holder badges, reconnect and loss of access in two browser profiles against a local test fixture. Verify one room, one private thread per person, one running session per thread and no stale preview after sign-out. Repeat with an expired host grant and verify no process starts.
- [x] 4.4 Document the changed trust model, exact CLI syntax, local consent, incident response, compatibility, pilot transition and downgrade in the architecture, rules, web, security and runtime configuration docs. Check `src/doclinks.test.ts`, `src/rulesdoc.test.ts` and CLI help. No Slack interaction changes.
- [ ] 4.5 Run `npm run typecheck`, `npm test` and `openspec validate personal-nodes --strict`. Archive in the implementation PR and check each changed spec with `openspec validate <name> --type spec --strict`.
