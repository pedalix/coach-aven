// A Codex project on openChat's paths (OpenSpec codex-agent), structurally — like tasks.credit.test.ts: openChat runs
// over a real sandbox driver, so what is pinned here is the wiring; the session itself is tested over a fake server
// (codexSession.test.ts) and the pure parts in codex.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./tasks.ts', import.meta.url), 'utf8');
const openCodex = src.slice(src.indexOf('async function openCodex('), src.indexOf('async function ensureSession('));

test('openChat — a Codex project opens a CodexSession: the old process ended, the thread resumed, the credit read at open', () => {
  assert.ok(openCodex.length > 0);
  assert.match(openCodex, /await sandbox\.deleteSession\(old\.sessionKey\)/);
  assert.match(openCodex, /resumeSessionId: sessionId/);
  assert.match(openCodex, /credit: \(\) => resolveCodexCredit\(process\.env, process\.env\.HOME,/);
  assert.match(openCodex, /model: cfg\.codexModel \?\? CODEX_DEFAULT_MODEL/);
  assert.match(openCodex, /if \(s\.resumeDropped\(\)\) droppedResume = true/);
});

test('openChat — a Codex session gets no Claude token or MCP file on a warm turn, its gateway tokens and repo auth still', () => {
  assert.match(src, /if \(!codex\) await seedClaudeAuth\(sandbox, cfg\.credit\);/);
  assert.match(src, /if \(!codex\) await seedMcpConfig\(sandbox, mcp\);/);
  assert.match(src, /if \(!codex\) mcpConfigPath = await seedMcpConfig\(sandbox, mcp\);\n\s+await seedGatewayAuth\(sandbox, opts\.slug, mcp\);\n\s+\}\n\s+if \(codex\) return openCodex\(\);/);
});

test('openChat — the pinned Codex CLI at preparation, the Codex prompt, no memory mirror', () => {
  assert.match(src, /if \(agent === 'codex'\) await provisionCodex\(sandbox, \{ upgrade: upgradeCli, where: proj\.sandboxName \}\);/);
  assert.match(src, /\.\.\.\(codex \? \{ codex: attributionSettings\(gitIdentityOf\(cfg\)\) \} : \{\}\)/);
  assert.match(src, /\.\.\.\(codex \? \{\} : \{ mirrorMemory:/);
});
