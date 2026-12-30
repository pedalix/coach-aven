## 1. Operator console

- [x] 1.1 Guard the page, links and APIs. Check `src/chat/web/server.test.ts` and `src/chat/web/console.test.ts`.
- [x] 1.2 Add the organisation and node directory, existing membership controls and scoped views. Check `src/installations.test.ts` and the browser fixtures.

## 2. Two nodes

- [x] 2.1 Enforce the holder-side read and change gates on the real node link. Check `src/remotechange.test.ts` and `remoteOperatorTest` in `src/controlplane.e2e.test.ts`.
- [x] 2.2 Verify stale versions, mixed organisations, malformed replies, revocation and disabled writes with `src/installations.test.ts` and `src/remotechange.test.ts`.
- [x] 2.3 Update the guide, validate the specs, run `npm run typecheck` and `npm test` and verify desktop and phone layouts in Chromium and WebKit.
