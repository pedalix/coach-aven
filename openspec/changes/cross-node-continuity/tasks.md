## 0. Web pilot

- [x] 0.1 Bind the viewer operator to a pinned node and an expiring holder file. Verify with src/chat/web/personal.test.ts and the read-only link preflight.
- [x] 0.2 Route personal requests to the existing web DM binding. Verify shared history, resubmission and revocation with src/chat/web/personal.test.ts.
- [x] 0.3 Exercise upload and download across chunk boundaries in src/chat/node/files.test.ts and src/chat/node/serve.test.ts and the browser fixture.

## 1. Personal access and host start

- [ ] 1.1 Model the person, node key and project checks and negative stories. Run the invariant and story checks in openspec/model/README.md.
- [ ] 1.2 Implement linking, local grants, expiry, revocation and decision records. Test identity substitution, leave and key replacement in src/authority.link.test.ts.
- [ ] 1.3 Add negotiated private listing and start, the operator settings and web switcher. Verify with src/chat/web/far.test.ts and src/hostproject.test.ts including unchanged default denial.
- [ ] 1.4 Route verified host turns and controls with provenance. Verify local-only routines and rejected automation in src/turn.host.test.ts and src/nodechat.e2e.test.ts.

## 2. File exchange

- [ ] 2.1 Implement bounded transfer and staging cleanup. Add src/chat/node/files.test.ts for quotas, duplicate chunks, corruption, interruption and restart.
- [ ] 2.2 Wire uploads and downloads to inbox and outbox for both conversation types. Test first-message files, wrong viewer and midstream revoke in src/nodechat.e2e.test.ts.
- [ ] 2.3 Enable web controls and fallback. Test mixed versions in src/chat/web/far.test.ts and manually verify paste, drop and download across Mini and Laptop.

## 3. Continuity

- [ ] 3.1 Resolve private threads to original bindings and filtered journal views. Test both directions, prior threads and isolation in src/nodechat.e2e.test.ts.
- [ ] 3.2 Implement durable deduplication, queue and pending controls. Test concurrent writes, lost acknowledgements, stale Stop and racing answers in src/nodechat.e2e.test.ts.
- [ ] 3.3 Reconnect views and recheck delayed deliveries and replay. Test offline recovery, revoke, restart and replacement sandbox with and without a transcript in src/nodechat.e2e.test.ts.

## 4. Verification

- [ ] 4.1 Document grants, trust limits, file retention and rollback in docs/security.md and docs/sandbox-drivers.md. Verify with src/doclinks.test.ts and a two-device walkthrough.
- [ ] 4.2 Run npm run typecheck, npm test and openspec validate cross-node-continuity --strict. Archive in the implementation PR and validate the resulting specs with openspec validate --specs --strict.
