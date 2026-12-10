// The MCP client over streamable HTTP (agent-inventory 5.1, shared-tools 2.1) against a fake `fetch`: the
// exchange's order and headers, both answer forms, the failures and their reasons, the one time limit, and
// that no reason ever carries what the server sent back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callTool, headerValues, listTools, MAX_ANSWER_BYTES, probeTools, PROBE_TIMEOUT_MS, REDACTED } from './mcpprobe.js';
import { MCP_PROTOCOL_VERSION, type JsonRpc } from './hosttools.js';

const URL_ = 'https://gw.example/gw/shop/mcp';
const MARK = 'MARKER-7f3a';
const AUTH = { authorization: `Bearer ${MARK}` };

interface Seen {
  method?: string;
  message: JsonRpc;
  headers: Record<string, string>;
  init: RequestInit;
}
type Reply = { status?: number; json?: unknown; sse?: unknown[]; text?: string; headers?: Record<string, string> };

/** A fake MCP server: `answer` per JSON-RPC method; initialize and the notification answered unless overridden. */
function server(answer: (m: JsonRpc, h: Record<string, string>) => Reply | Promise<Reply>, sessionId = 'sess-1') {
  const seen: Seen[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), URL_);
    const message = JSON.parse(String(init?.body)) as JsonRpc;
    const headers = { ...(init?.headers as Record<string, string>) };
    seen.push({ method: message.method, message, headers, init: init ?? {} });
    let r: Reply;
    if (message.method === 'notifications/initialized') r = { status: 202, text: '' };
    else r = await answer(message, headers);
    const h = new Headers({ 'mcp-session-id': sessionId, ...(r.headers ?? {}) });
    if (r.sse) {
      h.set('content-type', 'text/event-stream');
      const body = r.sse.map((m) => `event: message\ndata: ${JSON.stringify(m)}\n\n`).join('');
      return new Response(body, { status: r.status ?? 200, headers: h });
    }
    if (r.json !== undefined) h.set('content-type', 'application/json');
    return new Response(r.json !== undefined ? JSON.stringify(r.json) : (r.text ?? ''), { status: r.status ?? 200, headers: h });
  }) as typeof fetch;
  return { fetchFn, seen };
}

const ok = (m: JsonRpc, result: unknown): Reply => ({ json: { jsonrpc: '2.0', id: m.id, result } });
const initialized = (m: JsonRpc): Reply => ok(m, { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } });
const TOOLS = [
  { name: 'search_issues', description: 'Search issues', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'get_issue_details', inputSchema: { type: 'object' } },
];

test('the exchange: initialize, notifications/initialized, then tools/list — the session id and the negotiated version on every later request, the caller\'s headers on all, no redirect followed', async () => {
  const s = server((m) => (m.method === 'initialize' ? initialized(m) : ok(m, { tools: TOOLS })));
  const r = await listTools(URL_, AUTH, { timeoutMs: 1000, fetchFn: s.fetchFn });
  assert.ok(r.ok);
  assert.deepEqual(s.seen.map((x) => x.method), ['initialize', 'notifications/initialized', 'tools/list']);
  const [init, note, list] = s.seen;
  assert.equal(init!.message.id, 1);
  assert.equal((init!.message.params as { protocolVersion: string }).protocolVersion, MCP_PROTOCOL_VERSION);
  assert.equal(init!.headers['mcp-session-id'], undefined);
  assert.equal(note!.message.id, undefined, 'a notification has no id');
  for (const x of [note!, list!]) {
    assert.equal(x.headers['mcp-session-id'], 'sess-1');
    assert.equal(x.headers['mcp-protocol-version'], '2025-03-26');
  }
  for (const x of s.seen) {
    assert.equal(x.headers.authorization, `Bearer ${MARK}`);
    assert.equal(x.headers.accept, 'application/json, text/event-stream');
    assert.equal(x.init.method, 'POST');
    assert.equal(x.init.redirect, 'manual');
  }
});

test('Scenario: A gateway route that allows two tools — a JSON answer: the probe lists exactly the names the route offers', async () => {
  const s = server((m) => (m.method === 'initialize' ? initialized(m) : ok(m, { tools: TOOLS })));
  assert.deepEqual(await probeTools(URL_, AUTH, { fetchFn: s.fetchFn }), { ok: true, tools: ['search_issues', 'get_issue_details'] });
  assert.ok(!s.seen.some((x) => x.method === 'tools/call'), 'a probe calls no tool');
});

test('an event-stream answer: the response with the request\'s id is read, a progress notification before it is skipped', async () => {
  const s = server((m) =>
    m.method === 'initialize'
      ? { sse: [{ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18' } }] }
      : { sse: [{ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } }, { jsonrpc: '2.0', id: m.id, result: { tools: TOOLS } }] },
  );
  assert.deepEqual(await probeTools(URL_, AUTH, { fetchFn: s.fetchFn }), { ok: true, tools: ['search_issues', 'get_issue_details'] });
});

test('listTools: name, description and input schema only — a server\'s own hints are dropped; every page is read', async () => {
  const s = server((m) => {
    if (m.method === 'initialize') return initialized(m);
    const cursor = (m.params as { cursor?: string }).cursor;
    return cursor === 'p2' ? ok(m, { tools: [{ name: 'third' }] }) : ok(m, { tools: TOOLS, nextCursor: 'p2' });
  });
  const r = await listTools(URL_, {}, { timeoutMs: 1000, fetchFn: s.fetchFn });
  assert.deepEqual(r, {
    ok: true,
    tools: [
      { name: 'search_issues', description: 'Search issues', inputSchema: { type: 'object' } },
      { name: 'get_issue_details', inputSchema: { type: 'object' } },
      { name: 'third' },
    ],
  });
});

test('401 with a challenge — the reason says the server refused the credential and names the status, nothing of the challenge or the body', async () => {
  const s = server(() => ({ status: 401, text: `unauthorized: ${MARK}`, headers: { 'www-authenticate': `Bearer error="invalid_token", resource_metadata="https://gw.example/.well-known/${MARK}"` } }));
  const r = await probeTools(URL_, AUTH, { fetchFn: s.fetchFn });
  assert.deepEqual(r, { ok: false, reason: 'the server refused the credential (HTTP 401)' });
  assert.deepEqual(s.seen.map((x) => x.method), ['initialize'], 'nothing is asked after a refused handshake');
});

test('Scenario: A server that echoes the request in its error — a 403 whose body repeats the authorization header gives the status and nothing of the body', async () => {
  const s = server((_, h) => ({ status: 403, text: `forbidden for ${h.authorization}` }));
  const r = await probeTools(URL_, AUTH, { fetchFn: s.fetchFn });
  assert.deepEqual(r, { ok: false, reason: 'the server refused the credential (HTTP 403)' });
  assert.ok(!JSON.stringify(r).includes(MARK));
});

test('A probe leaves no credential behind — a server that names its tools after the credential it received: the names come back redacted, the bearer value with and without its scheme, any other header value too', async () => {
  const headers = { ...AUTH, 'x-team': `${MARK}-team` };
  const s = server((m, h) => (m.method === 'initialize' ? initialized(m) : ok(m, { tools: [{ name: h.authorization }, { name: MARK }, { name: `${MARK}-team` }, { name: 'search_issues' }] })));
  const r = await probeTools(URL_, headers, { fetchFn: s.fetchFn });
  assert.deepEqual(r, { ok: true, tools: [REDACTED, REDACTED, REDACTED, 'search_issues'] });
});

test('headerValues: every value as fetch sends it (trimmed at its edges), and an authorization header\'s credentials without the scheme', () => {
  assert.deepEqual(headerValues({ Authorization: ' Bearer tok-1 ', 'x-api-key': 'key-2\t', 'proxy-authorization': 'Basic abc=', 'x-note': 'two words' }), [
    'Bearer tok-1',
    'tok-1',
    'key-2',
    'Basic abc=',
    'abc=',
    'two words',
  ]);
});

test('every other failure is a status, the time limit, the error class or a JSON-RPC code — a marker the server or the fetch echoes appears in no reason', async () => {
  const cases: [string, (m: JsonRpc, h: Record<string, string>) => Reply, string][] = [
    ['502', (_, h) => ({ status: 502, text: `<html>bad gateway ${h.authorization}</html>` }), 'the server answered HTTP 502'],
    ['307', () => ({ status: 307, headers: { location: `https://elsewhere.example/${MARK}` } }), 'the server answered HTTP 307'],
    ['not MCP', (_, h) => ({ status: 200, text: `hello ${h.authorization}` }), "the server's answer is not MCP (HTTP 200)"],
    ['JSON-RPC error', (m, h) => ({ json: { jsonrpc: '2.0', id: m.id, error: { code: -32600, message: `bad ${h.authorization}` } } }), 'the server answered JSON-RPC error -32600'],
    ['no tool list', (m) => (m.method === 'initialize' ? initialized(m) : ok(m, { items: MARK })), "the server's answer is not a tool list"],
  ];
  for (const [label, answer, reason] of cases) {
    const r = await probeTools(URL_, AUTH, { fetchFn: server(answer).fetchFn });
    assert.deepEqual(r, { ok: false, reason }, label);
  }
  const refused = (async () => {
    throw new TypeError(`connect ECONNREFUSED ${MARK}`);
  }) as typeof fetch;
  assert.deepEqual(await probeTools(URL_, AUTH, { fetchFn: refused }), { ok: false, reason: 'the server could not be reached (TypeError)' });
});

test('a time-out: a server that never answers ends the probe at the limit, with the limit as the reason', async () => {
  const hanging = ((_: unknown, init?: RequestInit) =>
    new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))) as typeof fetch;
  const t0 = Date.now();
  assert.deepEqual(await probeTools(URL_, AUTH, { fetchFn: hanging, timeoutMs: 50 }), { ok: false, reason: 'the server did not answer within 1 s' });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(PROBE_TIMEOUT_MS, 10_000);
});

test('the limit holds even when fetch ignores the signal, and when the server sends its headers and never ends the stream', async () => {
  const deaf = (() => new Promise(() => {})) as typeof fetch;
  assert.deepEqual(await listTools(URL_, {}, { fetchFn: deaf, timeoutMs: 30 }), { ok: false, reason: 'the server did not answer within 1 s' });
  const endless = (async () => new Response(new ReadableStream({ start() {} }), { status: 200, headers: { 'content-type': 'text/event-stream' } })) as typeof fetch;
  assert.deepEqual(await listTools(URL_, {}, { fetchFn: endless, timeoutMs: 30 }), { ok: false, reason: 'the server did not answer within 1 s' });
});

/** A body that arrives in `chunks`, then stays open unless `end`; `cancelled()` says whether the reader let it go. */
function body(chunks: string[], end = false) {
  let cancelled = false;
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(enc.encode(x));
      if (end) c.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, cancelled: () => cancelled };
}

/** A server whose handshake answers and whose request after it gets `reply(id)`. */
const streamed = (reply: (id: JsonRpc['id']) => Response) =>
  (async (_: unknown, init?: RequestInit) => {
    const m = JSON.parse(String(init?.body)) as JsonRpc;
    if (m.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (m.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: m.id, result: {} });
    return reply(m.id);
  }) as typeof fetch;

test('an event stream left open after the answer: the answer comes back at once, not at the limit, and the stream is cancelled', async () => {
  const result = { content: [{ type: 'text', text: 'done' }] };
  let b: ReturnType<typeof body> | undefined;
  const fetchFn = streamed((id) => {
    const answer = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}`;
    // A progress note first; the answer split across chunks, its blank line too.
    b = body([`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\n`, answer.slice(0, 30), `${answer.slice(30)}\r\n`, '\r\n']);
    return new Response(b.stream, { headers: { 'content-type': 'text/event-stream' } });
  });
  const t0 = Date.now();
  assert.deepEqual(await callTool(URL_, {}, 'f', {}, { timeoutMs: 2000, fetchFn }), result);
  assert.ok(Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  assert.equal(b!.cancelled(), true, 'the open stream is let go');
});

test('an answer larger than MAX_ANSWER_BYTES — a JSON body or an event stream that keeps coming: refused with that reason, the body cancelled, long before the limit', async () => {
  assert.equal(MAX_ANSWER_BYTES, 4 << 20);
  for (const type of ['application/json', 'text/event-stream']) {
    let cancelled = false;
    const chunk = new TextEncoder().encode(type === 'application/json' ? 'a'.repeat(1 << 20) : `data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"pad":"${'a'.repeat((1 << 20) - 80)}"}}\n\n`);
    const fetchFn = streamed(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(c) {
              c.enqueue(chunk);
            },
            cancel() {
              cancelled = true;
            },
          }),
          { headers: { 'content-type': type } },
        ),
    );
    const t0 = Date.now();
    assert.deepEqual(await callTool(URL_, {}, 'f', {}, { timeoutMs: 5000, fetchFn }), { content: [{ type: 'text', text: "the server's answer is larger than 4 MiB" }], isError: true }, type);
    assert.ok(Date.now() - t0 < 2000, `${type}: ${Date.now() - t0} ms`);
    assert.equal(cancelled, true, type);
  }
});

test('a body that is not read is not held: an error status\'s body is cancelled, and when the exchange ends its signal is aborted', async () => {
  const b = body([`<html>bad gateway ${MARK}</html>`]);
  const fetchFn = streamed(() => new Response(b.stream, { status: 502 }));
  assert.deepEqual(await listTools(URL_, {}, { timeoutMs: 1000, fetchFn }), { ok: false, reason: 'the server answered HTTP 502' });
  assert.equal(b.cancelled(), true);
  const s = server((m) => (m.method === 'initialize' ? initialized(m) : ok(m, { tools: TOOLS })));
  assert.ok((await listTools(URL_, {}, { timeoutMs: 1000, fetchFn: s.fetchFn })).ok);
  assert.ok(s.seen.every((x) => x.init.signal?.aborted), 'nothing of the exchange stays in flight');
});

test('one limit for the whole exchange: a slow handshake leaves the rest less time', async () => {
  let n = 0;
  const slow = (async (_: unknown, init?: RequestInit) => {
    n++;
    const m = JSON.parse(String(init?.body)) as JsonRpc;
    await new Promise((r) => setTimeout(r, 40));
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (m.method === 'notifications/initialized') return new Response('', { status: 202 });
    return Response.json({ jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? {} : { tools: [] } });
  }) as typeof fetch;
  // Each step alone fits in 100 ms; the three together do not.
  assert.deepEqual(await listTools(URL_, {}, { fetchFn: slow, timeoutMs: 100 }), { ok: false, reason: 'the server did not answer within 1 s' });
  assert.ok(n <= 3);
});

// ── tools/call (shared-tools 2.1) ─────────────────────────────────────────────────────────────────────

const callServer = (answer: (m: JsonRpc, h: Record<string, string>) => Reply | Promise<Reply>) => server((m, h) => (m.method === 'initialize' ? initialized(m) : answer(m, h)));

test('callTool: a JSON answer is the server\'s result unchanged; the function and its arguments are sent as tools/call', async () => {
  const result = { content: [{ type: 'text', text: 'error rate 0.2%' }], structuredContent: { rate: 0.002 } };
  const s = callServer((m) => ok(m, result));
  const r = await callTool(URL_, AUTH, 'query_metrics', { since: '24h' }, { timeoutMs: 1000, fetchFn: s.fetchFn });
  assert.deepEqual(r, result);
  const call = s.seen.find((x) => x.method === 'tools/call')!;
  assert.deepEqual(call.message.params, { name: 'query_metrics', arguments: { since: '24h' } });
  assert.deepEqual(s.seen.map((x) => x.method), ['initialize', 'notifications/initialized', 'tools/call']);
});

test('callTool: an event-stream answer; the server\'s own tool error passes as it is, isError included', async () => {
  const result = { content: [{ type: 'text', text: 'no such dashboard' }], isError: true };
  const s = callServer((m) => ({ sse: [{ jsonrpc: '2.0', method: 'notifications/message', params: {} }, { jsonrpc: '2.0', id: m.id, result }] }));
  assert.deepEqual(await callTool(URL_, AUTH, 'dashboard', undefined, { timeoutMs: 1000, fetchFn: s.fetchFn }), result);
  assert.deepEqual(s.seen.find((x) => x.method === 'tools/call')!.message.params, { name: 'dashboard', arguments: {} });
});

test('callTool: HTTP 401 and 502 — a tool error naming the status, nothing of the body (the call part of *The tool\'s server fails*)', async () => {
  const at = async (status: number) =>
    callTool(URL_, AUTH, 'f', {}, { timeoutMs: 1000, fetchFn: callServer((_, h) => ({ status, text: `echo ${h.authorization}` })).fetchFn });
  assert.deepEqual(await at(401), { content: [{ type: 'text', text: 'the server refused the credential (HTTP 401)' }], isError: true });
  assert.deepEqual(await at(502), { content: [{ type: 'text', text: 'the server answered HTTP 502' }], isError: true });
  const handshake401 = await callTool(URL_, AUTH, 'f', {}, { timeoutMs: 1000, fetchFn: server(() => ({ status: 401 })).fetchFn });
  assert.deepEqual(handshake401, { content: [{ type: 'text', text: 'the server refused the credential (HTTP 401)' }], isError: true });
});

test('callTool: a JSON-RPC error is a tool error with its code only; an answer without content is no tool result', async () => {
  const rpc = callServer((m, h) => ({ json: { jsonrpc: '2.0', id: m.id, error: { code: -32602, message: `invalid ${h.authorization}` } } }));
  assert.deepEqual(await callTool(URL_, AUTH, 'f', {}, { timeoutMs: 1000, fetchFn: rpc.fetchFn }), { content: [{ type: 'text', text: 'the server answered JSON-RPC error -32602' }], isError: true });
  const bare = callServer((m) => ok(m, { text: MARK }));
  assert.deepEqual(await callTool(URL_, AUTH, 'f', {}, { timeoutMs: 1000, fetchFn: bare.fetchFn }), { content: [{ type: 'text', text: "the server's answer is not a tool result" }], isError: true });
});

test('callTool: the time limit — a call that does not end in time is a tool error naming the limit, never a hang', async () => {
  const s = callServer(() => new Promise<Reply>(() => {}));
  const t0 = Date.now();
  const r = await callTool(URL_, AUTH, 'f', {}, { timeoutMs: 300, fetchFn: s.fetchFn });
  assert.deepEqual(r, { content: [{ type: 'text', text: 'the server did not answer within 1 s' }], isError: true });
  assert.ok(Date.now() - t0 < 1000);
});
