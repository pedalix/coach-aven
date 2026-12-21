# Tasks

## 1. The pure parts

- [x] 1.1 `hooks.ts`: the signature (`v1:<timestamp>:<delivery>:<body>`, constant time), the timestamp window, the
  delivery id's shape, the request check in D3's order — `hooks.test.ts`
- [x] 1.2 `hooks.ts`: the admission (duplicate, rate with `Retry-After`, queue) — `hooks.test.ts`
- [x] 1.3 `hooks.ts`: the frame, golden `src/fixtures/hooks/frame.txt`; the silence marker; the cut of a long answer —
  `hooks.test.ts`
- [x] 1.4 `hooks.ts`: a hook entry's check (name, prompt, title, channel, unknown fields, unique names) —
  `hooks.test.ts`
- [x] 1.5 `hookjournal.ts`: `accept` (fsync) / `start` / `done` / `seen`, the fold, what to run and to drop at boot, a
  day of ids, compaction; `paths.ts` `hooksPath` — `hookjournal.test.ts`

## 2. The listener and the worker

- [x] 2.1 `mcphttp.ts`: an optional byte cap per listener — `mcphttp.test.ts`
- [x] 2.2 `hookserve.ts`: `handleHook` (the answers of D3, tested without a socket), the listener, the per-hook worker on
  `runAsk` (`restartSession` before a re-run, `closeSession` after the `done` line), the post or the silence, the alert —
  `hookserve.test.ts` with a scripted engine: silent answer, one post plus `deliverTo` copies, a failure, a re-run at
  boot, a drop
- [x] 2.3 The secret's name `HOOK_<SLUG>_<NAME>_SECRET`, at least 32 characters, read per request; the collision check
  — `hooks.test.ts`, `projects.test.ts`

## 3. Wiring

- [x] 3.1 `projects.ts`: the `hooks` field and its check; refused on a host project — `projects.test.ts`
- [x] 3.2 `config.ts`: `HOOKS_LISTEN` — `config.test.ts`
- [x] 3.3 `pollers.ts`: one `deliver(project, title, markdown, channel?)` over the existing channel resolution and
  `mirror` — `chat/surfaces.record.test.ts` (one post in the hook's or the project's channel, one copy on `deliverTo`)
- [x] 3.4 `chat/root.ts`: start the listener after the pollers, the boot catch-up after the queued turns —
  `npm run typecheck`, `npm test`

## 4. Documents and the topology

- [x] 4.1 `docs/configuration.md` (`HOOKS_LISTEN`, `HOOK_<SLUG>_<NAME>_SECRET`, field `hooks`) — `configdocs.test.ts`
- [x] 4.2 `docs/runtime-config.md` → *Hooks* with the CI step; `docs/security.md` (data flow, retention of
  `hooks.jsonl`, accepted risks, grants); `docs/how-we-work.md` (the public endpoint) — read through
- [x] 4.3 `src/topology.ts` door label; `docs/architecture.md` redrawn — `UPDATE_SNAPSHOTS=1 npm test -- src/topology.test.ts`

## 5. Archive

- [x] 5.1 `openspec validate hooks --strict`; archive into `openspec/specs/hooks`; `openspec validate hooks --type spec
  --strict`
