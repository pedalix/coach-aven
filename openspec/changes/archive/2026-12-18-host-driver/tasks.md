# Tasks

## 1. Configuration

- [x] 1.1 `config.ts`: `HOST_SSH` → `hostSsh`; `SandboxDriverKind` takes `host`; `SANDBOX_DRIVER=host` is refused
- [x] 1.2 `hostproject.ts`: `hostProjectProblems` (the refused fields, `hostDir`), `hostCwd`, `hostClaudeProjectDir`
- [x] 1.3 `projects.ts`: `hostDir`; a host project may leave out `repos`; the load names every refused field

## 2. The driver

- [x] 2.1 `hostdriver.ts`: the probe, the session start under `nohup`, exec without `timeout`, listing, the idle stop
- [x] 2.2 `sshdocker.ts`: the session scripts take their base directory; `errTail`, `lastLine` exported
- [x] 2.3 `driver.ts`: `createDriver` picks it for `host`; the handle's optional `home` and `filesRoot`

## 3. The session

- [x] 3.1 `claudeSession.ts`: `claudeLaunch({ host: true })` without the sandbox's prefix, attribution or strict MCP
- [x] 3.2 `tasks.ts`: `prepareHost` (no seeding), the paths from the handle, the host prompt
- [x] 3.3 `prompt.ts`: `buildHostSystemPrompt`; the shared paragraphs as constants, the sandbox text byte for byte
- [x] 3.4 `attachments.ts`, `outbox.ts`, `memory.ts`: the root and the home as parameters
- [x] 3.5 `outbox.ts`, `memjournal.ts`: `base64 < file`, `sha256sum` or `shasum -a 256`

## 4. The gate and the upkeep

- [x] 4.1 `hostproject.ts` `hostTurnRefusal`; `turn.ts` asks it in `liveTurn` and `runAsk`; `chat/root.ts` passes `namedOperator`
- [x] 4.2 `pollers.ts`: housekeeping and the night pass skip a host project
- [x] 4.3 A host project's memory is mirrored into the journal; `/aven memory` and its topic buttons show it only to its drivers
- [x] 4.4 The agent's question buttons ask the gate's rule of the clicker (`PendingQuestion.mayAnswer`)
- [x] 4.5 The review's findings: the holder is `sleep` itself, the launch `exec`s claude, a stop kills children too;
  the probe resolves the home's symlinks

## 5. Proof

- [x] 5.1 `hostproject.test.ts`: the refused fields, the paths, the gate as a table
- [x] 5.2 `hostdriver.test.ts`: a real session through the machine's `sh` — start, input, stream, probe, idle stop
- [x] 5.3 `turn.host.test.ts`: the engine opens no session for a refused turn; an operator's routine runs
- [x] 5.4 `projects.test.ts`, `claudeSession.test.ts`, `prompt.test.ts` (golden `host.txt`)

## 6. Documents

- [x] 6.1 `docs/sandbox-drivers.md` → *host*; `docs/runtime-config.md` → `HOST_SSH`; `docs/security.md`; `CLAUDE.md`
