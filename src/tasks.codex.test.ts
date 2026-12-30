// A Codex project on openChat's paths (OpenSpec codex-agent), structurally — like tasks.credit.test.ts: openChat runs
// over a real sandbox driver, so what is pinned here is the wiring; the session itself is tested over a fake server
// (codexSession.test.ts) and the pure parts in codex.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./tasks.ts', import.meta.url), 'utf8');
const openCodex = src.slice(src.indexOf('async function openCodex('), src.indexOf('async function ensureSession('));

test('openChat — a Codex project opens a CodexSession: the thread resumed, the credit read at open, the model in force', () => {
  assert.ok(openCodex.length > 0);
  assert.match(openCodex, /resumeSessionId: sessionId/);
  assert.match(openCodex, /credit: \(\) => resolveCodexCredit\(process\.env, process\.env\.HOME,/);
  // The operators' chat-set model and effort, else the installation's (codexSessionModel, tasks.wiring.test.ts).
  assert.match(openCodex, /\.\.\.codexSessionModel\(cfg, store, opts\.slug\),/);
  assert.match(openCodex, /if \(s\.resumeDropped\(\)\) droppedResume = true/);
});

// OpenSpec codex-agent-hardening.
test('openChat — a Codex process left by a restart is reattached to once; one that is gone, or is not Codex\'s, is ended', () => {
  // The reattach comes first and returns; only when it throws does the old session get deleted and a new process start.
  // Only a process of this version's making (CODEX_REATTACH_PREFIX): one started before it marks no turn and has the
  // account's apps on.
  assert.match(openCodex, /if \(old\.sessionKey\.startsWith\(CODEX_REATTACH_PREFIX\)\) \{\n\s+try \{\n\s+const s = make\(old\);\n\s+await s\.open\(\);\n\s+session = s;\n\s+emitOpen\(\);\n\s+return s;\n\s+\} catch \{/);
  assert.match(openCodex, /attach = undefined;\n\s+if \(old\.sessionKey\.startsWith/); // consumed before the attempt: tried once
  assert.match(src, /tagsTurns: \(\) => codex,/); // the engine then gives every Codex turn a message id
  assert.match(openCodex, /await sandbox\.deleteSession\(old\.sessionKey\)[\s\S]*restoreCodexTranscript\(sandbox, opts\.slug, sessionId\)[\s\S]*const s = make\(\);/);
  assert.match(openCodex, /\.\.\.\(reattach \? \{ attach: reattach \} : \{\}\),/);
});

test('openChat — the Codex session renews the installation\'s login file and names the login command of that file', () => {
  assert.match(openCodex, /const authFile = codexAuthFile\(process\.env, process\.env\.HOME\);/);
  assert.match(openCodex, /renew: \(\) => renewCodexLogin\(authFile\),/);
  assert.match(openCodex, /loginHint: codexLoginHint\(authFile\),/);
});

test('openChat — a Codex session gets no Claude token or MCP file on a warm turn, its gateway tokens and repo auth still', () => {
  assert.match(src, /if \(!codex\) await seedClaudeAuth\(sandbox, cfg\.credit\);/);
  assert.match(src, /if \(!codex\) await seedMcpConfig\(sandbox, mcp\);/);
  assert.match(src, /if \(!codex\) mcpConfigPath = await seedMcpConfig\(sandbox, mcp\);\n\s+await seedGatewayAuth\(sandbox, opts\.slug, mcp\);\n\s+\}\n\s+if \(codex\) return openCodex\(\);/);
});

test('openChat — the pinned Codex CLI at preparation, the Codex prompt and the common memory mirror', () => {
  assert.match(src, /if \(agent === 'codex'\) await provisionCodex\(sandbox, \{ upgrade: upgradeCli, where: proj\.sandboxName \}\);/);
  // The Codex prompt is built at open, after seedRepoAuth knows the project's account.
  assert.match(src, /\.\.\.\(codexPrompt \? \{ codex: attributionSettings\(gitIdentityOf\(cfg\)\) \} : \{\}\)/);
  assert.match(openCodex, /systemPrompt: buildPrompt\(true\)/);
  assert.match(src, /^    mirrorMemory: async/m);
  assert.match(src, /memoryExcerpt\(await readSnapshotFile\(memoryRepoDir\(opts.slug\), 'MEMORY.md'/);
});

test('openChat — a model-refused Codex turn is not resent; a dead process is deleted before the reopen', () => {
  assert.match(src, /if \(r\.status === 'error' && !r\.started && !signal\?\.aborted && \(!codex \|\| s\.isDead\(\)\)\) \{\n\s+if \(codex\) await s\.close\(\);/);
});

test('openChat — a Claude reattach never adopts a Codex process (the project changed its agent)', () => {
  assert.match(src, /if \(attach\?\.sessionKey\.startsWith\(CODEX_SESSION_PREFIX\)\) \{\n\s+await sandbox\.deleteSession\(attach\.sessionKey\)/);
});


// OpenSpec codex-cancel-stops-commands: a canceled first turn ends its process, so the thread id is kept from the open.
test('openChat — a Codex session\'s thread id is handed to the engine at the open and only a fresh process records the instructions', () => {
  assert.match(src, /const thread = codex \? session!\.sessionId\(\) : undefined;\n\s+if \(a\) opts\.onOpen\?\.\(\{\s+\.\.\.a, ledger: session!\.hasLedger\(\), \.\.\.\(thread \? \{ sessionId: thread \} : \{\}\),\s+\.\.\.\(started \? \{ instructions:/);
  assert.equal(src.match(/emitOpen\(true\);/g)?.length, 2);
  assert.equal(src.match(/emitOpen\(\);/g)?.length, 2);
  const turn = readFileSync(new URL('./turn.ts', import.meta.url), 'utf8');
  assert.match(turn, /onOpen: \(info\) => store\.patchChat\(key, project\.slug, \{ sessionKey: info\.sessionKey, cmdId: info\.cmdId, \.\.\.\(info\.sessionId \? \{ sessionId: info\.sessionId \} : \{\}\),/);
  assert.match(turn, /\.\.\.\(info\.instructions \? \{ instructions: info\.instructions \} : \{\}\)/);
});
