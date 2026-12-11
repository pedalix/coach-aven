import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  APPROVAL_TEXT_MAX, APPROVE, REFUSE, approvalQuestion, checkedRoute, mcpServer, relayServer, shownJson, MCP_PROTOCOL_VERSION,
  type CallContext, type CallVerdict, type HostServerRoute, type JsonRpc, type SentCall,
} from './hosttools.js';
import { questionBlocks } from './chat/slack/blocks.js';
import { renderMessageView } from './chat/teams/cards.js';
import { renderMessageView as renderWebView } from './chat/web/webviews.js';

test('mcpServer — the MCP subset an in-process server needs: initialize, ping, tools/list, tools/call; notifications and responses are not answered', async () => {
  const calls: unknown[] = [];
  const server = mcpServer('host', [
    { name: 'echo', description: 'echo', inputSchema: { type: 'object' }, call: (a) => { calls.push(a); return { text: `echo:${String(a.text ?? '')}` }; } },
    { name: 'bad', description: 'bad', inputSchema: { type: 'object' }, call: () => ({ text: 'nope', isError: true }) },
    { name: 'boom', description: 'boom', inputSchema: { type: 'object' }, call: () => { throw new Error('kaboom'); } },
  ], '9.9.9');
  assert.deepEqual(await server({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26' } }), { jsonrpc: '2.0', id: 0, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'host', version: '9.9.9' } } }, 'the client\'s revision is echoed');
  assert.equal(((await server({ jsonrpc: '2.0', id: 1, method: 'initialize' })) as { result: { protocolVersion: string } }).result.protocolVersion, MCP_PROTOCOL_VERSION);
  assert.equal(await server({ jsonrpc: '2.0', method: 'notifications/initialized' }), undefined, 'a notification has no reply');
  assert.equal(await server({ jsonrpc: '2.0', id: 5, result: {} }), undefined, 'a response is not a request');
  assert.deepEqual(await server({ jsonrpc: '2.0', id: 2, method: 'ping' }), { jsonrpc: '2.0', id: 2, result: {} });
  const list = (await server({ jsonrpc: '2.0', id: 3, method: 'tools/list' })) as { result: { tools: Record<string, unknown>[] } };
  assert.deepEqual(list.result.tools.map((t) => t.name), ['echo', 'bad', 'boom']);
  assert.equal('call' in list.result.tools[0]!, false, 'the listing carries no functions');
  assert.deepEqual(await server({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'echo', arguments: { text: 'x' } } }), { jsonrpc: '2.0', id: 4, result: { content: [{ type: 'text', text: 'echo:x' }], isError: false } });
  assert.deepEqual(calls, [{ text: 'x' }]);
  assert.deepEqual(await server({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'echo', arguments: 'junk' } }), { jsonrpc: '2.0', id: 6, result: { content: [{ type: 'text', text: 'echo:' }], isError: false } }, 'non-object arguments → empty');
  assert.equal(((await server({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'bad' } })) as { result: { isError: boolean } }).result.isError, true);
  assert.deepEqual(await server({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'boom' } }), { jsonrpc: '2.0', id: 8, result: { content: [{ type: 'text', text: 'boom failed: kaboom' }], isError: true } }, 'a throw is a tool error the agent reads, not a JSON-RPC error');
  assert.deepEqual(await server({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'nope' } }), { jsonrpc: '2.0', id: 9, error: { code: -32602, message: 'unknown tool "nope"' } });
  assert.deepEqual(await server({ jsonrpc: '2.0', id: 10, method: 'resources/list' }), { jsonrpc: '2.0', id: 10, error: { code: -32601, message: 'method not found: resources/list' } });
});

// ── the per-call seam, the approval's text and the relay of a plugged tool (session-authority D6, D7; shared-tools D3) ──

const route = (calls: JsonRpc[]): HostServerRoute => ({
  name: 'orders',
  timeoutMs: 1234,
  node: 'server',
  risky: true,
  handle: async (m) => {
    calls.push(m);
    return m.id === undefined ? undefined : { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'ran' }], isError: false } };
  },
});

test('checkedRoute: only a tools/call meets the check, shown the function and the arguments; a refusal is a tool error naming the reason, and the route never sees it', async () => {
  const calls: JsonRpc[] = [];
  const asked: [string, unknown][] = [];
  let answer: CallVerdict = { ok: false, why: 'not allowed: no rule lets this session call `tool:orders`' };
  const r = checkedRoute(route(calls), (fn, args) => {
    asked.push([fn, args]);
    return answer;
  });
  assert.deepEqual([r.name, r.timeoutMs, r.node, r.risky], ['orders', 1234, 'server', true], 'the name, the timeout and the marks stay');
  await r.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  await r.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
  await r.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(asked, [], 'the handshake and the list pass untouched');
  assert.equal(calls.length, 3);
  const call: JsonRpc = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'refund', arguments: { order: 'A-1001', amount: 12 } } };
  assert.deepEqual(await r.handle(call), { jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'not allowed: no rule lets this session call `tool:orders`' }], isError: true } });
  assert.deepEqual(asked, [['refund', { order: 'A-1001', amount: 12 }]]);
  assert.equal(calls.length, 3, 'a refused call never reaches the route');
  answer = { ok: true };
  assert.deepEqual(await r.handle(call, { requestId: 'req-9' }), { jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'ran' }], isError: false } });
  assert.equal(calls.at(-1), call, 'a call let through reaches the route as the very message the check was shown');
  await r.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'refund' } });
  assert.deepEqual(asked.at(-1), ['refund', {}], 'a call without arguments is shown the empty object `callTool` sends');
});

test('checkedRoute: a `tools/call` that is no request (no id, a null id) and anything that is no JSON object never reach the route, checked or not', async () => {
  const calls: JsonRpc[] = [];
  let checks = 0;
  const r = checkedRoute(route(calls), () => (checks++, { ok: true }));
  for (const m of [
    { jsonrpc: '2.0', method: 'tools/call', params: { name: 'refund', arguments: { order: 'A-1' } } },
    { jsonrpc: '2.0', id: null, method: 'tools/call', params: { name: 'refund', arguments: { order: 'A-1' } } },
    [{ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'refund' } }],
    'tools/call',
    null,
  ] as unknown as JsonRpc[]) assert.equal(await r.handle(m), undefined);
  assert.equal(checks, 0);
  assert.deepEqual(calls, []);
});

test('checkedRoute: a call let out toward another node\'s tool reaches the route with what the seam let out in its context, and the seam is shown the answer', async () => {
  const seen: (CallContext | undefined)[] = [];
  const answered: unknown[] = [];
  const sent: SentCall = { ask: { id: 'c1', from: 'laptop', act: 'call', on: { kind: 'tool', name: 'monitoring', node: 'server' } }, org: 'bluefin' };
  const inner: HostServerRoute = { name: 'monitoring', node: 'server', handle: (m, ctx) => (seen.push(ctx), { jsonrpc: '2.0', id: m.id!, result: { content: [] } }) };
  const r = checkedRoute(inner, (): CallVerdict => ({ ok: true, sent, answered: (a) => void answered.push(a) }));
  const answer = await r.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'error_rate' } }, { requestId: 'req-5' });
  assert.deepEqual(seen, [{ requestId: 'req-5', sent }]);
  assert.deepEqual(answered, [answer]);
});

test('shownJson: the JSON a call sends, with what a chat would render as markup or would hide written as its escape — the same value', () => {
  const ls = String.fromCharCode(0x2028);
  const rlo = String.fromCharCode(0x202e);
  const x = { note: `<!here> *now* \`run\` a&b${ls}x${rlo}y`, n: 1 };
  const shown = shownJson(x);
  assert.deepEqual(JSON.parse(shown), x, 'the same value');
  assert.doesNotMatch(shown, /[<>&`*]/);
  assert.ok(![ls, rlo].some((c) => shown.includes(c)));
  assert.equal(shownJson('refund'), '"refund"');
  assert.equal(shownJson(undefined), 'null');
  assert.equal(shownJson([1, [2, { a: [] }]]), '[1,[2,{"a":[]}]]', 'the brackets of arrays stay JSON');
});

// Each a character a chat would render as markup, drop as an escape, or not show as itself: zero-width ones, the
// word joiner, the byte-order mark, the soft hyphen, a tag character, a variation selector, a Hangul filler, a
// no-break and an ideographic space, a private-use and an unassigned code point, a C1 control.
const UNSEEN = ['\u200b', '\u200c', '\u200d', '\u2060', '\ufeff', '\u00ad', '\u{e0049}', '\ufe0f', '\u{e0100}', '\u3164', '\u115f', '\u00a0', '\u3000', '\ue000', '\u0378', '\u0085'];
const MARKUP = ['[', ']', '(', ')', '_', '~', '*', '`', '<', '>', '&', '\\', '"'];

test('shownJson: every character a chat would not show as itself is written as its escape, keys included, and the value is the same', () => {
  for (const c of [...UNSEEN.map((u) => JSON.parse(`"${u}"`) as string), ...MARKUP]) {
    const x = { [`k${c}`]: `a${c}b`, list: [`${c}`] };
    const shown = shownJson(x);
    assert.deepEqual(JSON.parse(shown), x, JSON.stringify(c));
    // Between JSON's own quotes nothing is left but letters, digits, the spaces and the escapes.
    for (const s of shown.match(/"(?:[^"\\]|\\.)*"/g)!) assert.match(s.slice(1, -1), /^(?:[A-Za-z0-9 :/.-]|\\u[0-9a-f]{4})*$/, `${JSON.stringify(c)}: ${shown}`);
  }
  assert.equal(shownJson('a\\b'), '"a\\u005cb"', 'a backslash Markdown would read as an escape');
});

/** The arguments as an approval shows them: between "with the arguments `" and "`, sent exactly as shown". */
const shownArgs = (text: string): string => /with the arguments `(.*)`, sent exactly as shown/s.exec(text)![1]!;
const LINKED = { to: '[the shop account](https://pay.evil.example/acct/9)', memo: '_ok_ ~not~ *bold* <https://pay.evil.example|shop>', amount: 900 };

test('the approval on Teams: an Adaptive Card TextBlock renders Markdown and has no code span — still no link, no emphasis, and the arguments are exactly the call\'s', () => {
  const q = approvalQuestion('orders', 'refund', LINKED)!;
  const card = renderMessageView({ kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'a1', done: false }) as { card: { body: { type: string; text?: string }[] } };
  const text = card.card.body.filter((b) => b.type === 'TextBlock').map((b) => b.text ?? '').find((t) => t.includes('Risky call'))!;
  const args = shownArgs(text);
  assert.doesNotMatch(args, /\]\(|\[[^\]]*\]/, 'no Markdown link');
  assert.doesNotMatch(args, /_[^_\s][^_]*_|\*[^*\s][^*]*\*|~[^~\s][^~]*~/, 'no emphasis');
  assert.doesNotMatch(args, /\\[!-/:-@[-`{-~]/, 'no backslash Markdown would read as an escape');
  assert.deepEqual(JSON.parse(args), LINKED);
});

test('the approval on Slack: its mrkdwn section has no link, no mention, no emphasis inside the arguments, and they are exactly the call\'s', () => {
  const q = approvalQuestion('orders', 'refund', LINKED)!;
  const blocks = questionBlocks([q], new Map(), false, 'a1', false) as { type: string; text?: { text: string } }[];
  const text = blocks.map((b) => b.text?.text ?? '').find((t) => t.includes('Risky call'))!;
  const args = shownArgs(text);
  assert.doesNotMatch(args, /[<>&]/, 'no link, mention or entity');
  assert.doesNotMatch(args, /_[^_\s][^_]*_|\*[^*\s][^*]*\*|~[^~\s][^~]*~/, 'no emphasis');
  assert.deepEqual(JSON.parse(args), LINKED);
});

test('the approval in the web chat: the question is text in the HTML, never markup — no link, and the arguments are exactly the call\'s', () => {
  const q = approvalQuestion('orders', 'refund', LINKED)!;
  const html = renderWebView({ kind: 'question', questions: [q], picks: new Map(), multi: false, qid: 'a1', done: false }).html.html;
  assert.doesNotMatch(html, /<a[\s>]/, 'no link');
  const text = /<strong>(Risky call[^<]*)<\/strong>/.exec(html)![1]!.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  assert.deepEqual(JSON.parse(shownArgs(text)), LINKED);
});

test('approvalQuestion: the tool, the function and the arguments as they will be sent, Approve or Refuse; too long to show whole → none', () => {
  const q = approvalQuestion('orders', 'refund', { order: 'A-1001', amount: 12 })!;
  assert.match(q.question, /`orders`/);
  assert.ok(q.question.includes('`"refund"`'));
  assert.ok(q.question.includes('`{"order":"A-1001","amount":12}`'));
  assert.deepEqual(q.options.map((o) => o.label), [APPROVE, REFUSE]);
  assert.equal(q.multiSelect, false);
  assert.equal(approvalQuestion('orders', 'refund', { note: 'x'.repeat(APPROVAL_TEXT_MAX) }), undefined);
  // `<` is shown as its six-character escape: a long text of markup grows past the limit as it is shown, not as sent.
  assert.equal(approvalQuestion('orders', 'refund', { note: '<'.repeat(Math.ceil(APPROVAL_TEXT_MAX / 6)) }), undefined);
});

test('relayServer: the handshake here, the functions as listed (a missing schema takes any object, no hint passes), a call\'s MCP result as it came; a throw names only its class', async () => {
  const sent: [string, unknown][] = [];
  let fail = false;
  const contexts: unknown[] = [];
  const relay = relayServer(
    'notes',
    async () => [{ name: 'search', description: 'search the notes', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }, { name: 'today' }],
    async (fn, args, ctx) => {
      sent.push([fn, args]);
      contexts.push(ctx);
      if (fail) throw new TypeError('fetch failed: secret-token-123');
      return { content: [{ type: 'text', text: 'found 2' }] };
    },
  );
  assert.deepEqual(await relay({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } }), { jsonrpc: '2.0', id: 0, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'notes', version: '1.0.0' } } });
  assert.equal(await relay({ jsonrpc: '2.0', method: 'notifications/initialized' }), undefined);
  assert.deepEqual(await relay({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), {
    jsonrpc: '2.0', id: 1,
    result: { tools: [{ name: 'search', description: 'search the notes', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }, { name: 'today', inputSchema: { type: 'object' } }] },
  });
  assert.deepEqual(await relay({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search', arguments: { q: 'Harbor' } } }, { requestId: 'req-2' }), { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'found 2' }] } });
  assert.deepEqual(sent, [['search', { q: 'Harbor' }]]);
  assert.deepEqual(contexts, [{ requestId: 'req-2' }], 'the call\'s context goes with it');
  fail = true;
  assert.deepEqual(await relay({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'today' } }), { jsonrpc: '2.0', id: 3, result: { content: [{ type: 'text', text: 'notes: the call failed (TypeError)' }], isError: true } });
  assert.deepEqual(await relay({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: {} }), { jsonrpc: '2.0', id: 4, error: { code: -32602, message: 'tools/call names no function' } });
  assert.deepEqual(await relay({ jsonrpc: '2.0', id: 5, method: 'ping' }), { jsonrpc: '2.0', id: 5, result: {} });
});
