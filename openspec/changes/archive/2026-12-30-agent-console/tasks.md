## 1. Session starts

- [x] 1.1 Share the prompt builder, record the source and fingerprint actual opens. Verify with `src/tasks.codex.test.ts` and `src/agentstart.test.ts`.
- [x] 1.2 Render synthetic triggers, distinguish inactive entry points and scope drafts. Verify with `src/agentstart.test.ts` and the browser preview.

## 2. Tools and proposals

- [x] 2.1 Project existing MCP listings, authority and project links without probes. Verify with `src/toolserve.test.ts`, `src/toolmatrix.test.ts` and `src/chat/web/tool-list.test.ts`.
- [x] 2.2 Route suggestions to bounded workspace storage and keep signed configuration proposals. Verify with `src/toolneeds.test.ts` and `src/hostrouter.test.ts`.
- [x] 2.3 Guard every view and edit, recheck stale writes and preserve proposal decisions. Verify with `src/chat/web/console.test.ts` and `src/chat/web/server.test.ts`.

## 3. Web experience

- [x] 3.1 Link Map and Node, update the web help and operator documentation. Verify with `src/chat/web/webhome.test.ts`, `src/topology.test.ts` and `openspec validate agent-console --type change --strict`.
- [x] 3.2 Check the matrix, comparison, draft and confirmation flows with `npm run preview` and browser fixtures in Chromium and WebKit, including 390 × 844 and 1280 × 820 in light and dark modes.
- [x] 3.3 Run `npm run typecheck` and `npm test`.
