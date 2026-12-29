// The session journal's two places in a chat session (OpenSpec session-journal), pinned on the source like
// tasks.codex.test.ts: the order matters and a live sandbox is the only other way to see it (done on a preview
// stand: a container removed under a running bot, the next message resumed with its context).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./tasks.ts', import.meta.url), 'utf8');
const reopen = src.slice(src.indexOf('async function ensureSession()'), src.indexOf('session = new ClaudeSession(sandbox, {'));

test('a session reopening in a container without the checkout prepares the project again, before anything opens', () => {
  const prepared = reopen.indexOf('await prepareChat(');
  assert.ok(prepared > 0, 'the project is prepared again');
  assert.match(reopen.slice(0, prepared), /test -d '\$\{cwd\}' && echo there \|\| echo gone/);
  assert.ok(prepared < reopen.indexOf('if (codex) return openCodex();'), 'for a Codex project too, before its session opens');
  assert.ok(prepared < reopen.indexOf('await sessionTranscriptValid('), 'and before the transcript is looked for');
});

test('a transcript the sandbox lost is put back, then checked again, before the session decides to resume', () => {
  const lookedFor = reopen.indexOf('let valid = await sessionTranscriptValid(sandbox, cwd, sessionId);');
  const putBack = reopen.indexOf('await restoreTranscript(sandbox, hostTranscriptPath(opts.slug, sessionId), sandboxTranscriptPath(cwd, sessionId))');
  const decided = reopen.indexOf('if (valid) resume = sessionId;');
  assert.ok(lookedFor > 0 && lookedFor < putBack && putBack < decided);
  assert.match(reopen.slice(lookedFor, putBack), /if \(!valid && !host && isSessionId\(sessionId\)\)/, 'only when the sandbox holds none, never for a host project');
  assert.match(reopen.slice(putBack, decided), /valid = await sessionTranscriptValid\(sandbox, cwd, sessionId\);/, 'the same check decides');
  assert.match(reopen.slice(decided), /else droppedResume = true;/);
});

test('the copy after a turn covers both container providers only, and never throws', () => {
  const copy = src.slice(src.indexOf('...(host ? {} : { mirrorTranscript: async () => {'));
  assert.ok(copy.length > 0);
  assert.match(copy.slice(0, 900), /await mirrorCodexTranscript\(exec, opts.slug, id\)/);
  assert.match(copy.slice(0, 900), /try \{[\s\S]*await mirrorTranscript\([\s\S]*\} catch \(e\) \{\s*log\.warn\(/);
});
