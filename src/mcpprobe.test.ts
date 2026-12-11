// The MCP client over streamable HTTP (agent-inventory 5.1, shared-tools 2.1) against a fake `fetch`: the
// exchange's order and headers, both answer forms, the failures and their reasons, the one time limit, and
// that no reason ever carries what the server sent back. Then `outsideOnly` (shared-tools 2.1, chat-write-path
// D4): the address checked is the address connected to, against servers on this machine and a resolver of the test's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dc from 'node:diagnostics_channel';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { isIP, type AddressInfo, type LookupFunction, type Socket } from 'node:net';
import { callTool, fetchThrough, headerValues, insideNetwork, listTools, MAX_ANSWER_BYTES, outsideLookup, probeTools, PROBE_TIMEOUT_MS, REDACTED, type Resolve } from './mcpprobe.js';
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

// ── outside the network only (shared-tools 2.1, chat-write-path D4) ─────────────────────────────────────
// The servers are on this machine and the names are resolved by the test's own resolver: nothing here leaves the
// machine. A guarded exchange never touches `fetchFn`; without the option the same name is called as today, by a
// `fetch` that takes it to the server here (as the system's resolver would for a name that resolves to it).

const HOST = 'tools.bluefin.example';

/** An MCP server on 127.0.0.1 that keeps every request that reaches it; `hold` leaves tools/call unanswered (or open, as an event stream, after its answer). */
async function local(hold?: 'silent' | 'open') {
  const seen: { method?: string; headers: IncomingHttpHeaders; body: string; closed: Promise<void> }[] = [];
  const srv = createServer((req, res) => {
    let body = '';
    const closed = new Promise<void>((ok) => res.on('close', () => ok()));
    req.on('data', (c: Buffer) => (body += c));
    req.on('end', () => {
      const m = JSON.parse(body) as JsonRpc;
      seen.push({ method: m.method, headers: req.headers, body, closed });
      if (m.method === 'notifications/initialized') return void res.writeHead(202).end();
      if (m.method === 'tools/call' && hold === 'silent') return;
      const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18' } : m.method === 'tools/list' ? { tools: [{ name: 'error_rate' }] } : { content: [{ type: 'text', text: 'ok' }] };
      if (m.method === 'tools/call' && hold === 'open') {
        res.writeHead(200, { 'content-type': 'text/event-stream' }).write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n\n`);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-local' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const port = (srv.address() as AddressInfo).port;
  return {
    url: `http://${HOST}:${port}/mcp`,
    port,
    seen,
    close: () => new Promise<void>((ok) => (srv.closeAllConnections(), srv.close(() => ok()))),
  };
}

/** The test's resolver: `answers` in turn (the last one again after them), and the names it was asked. */
function resolver(...answers: string[][]) {
  const asked: string[] = [];
  const resolve: Resolve = async (h) => {
    const a = answers[Math.min(asked.length, answers.length - 1)]!;
    asked.push(h);
    return a.map((address) => ({ address, family: isIP(address) }));
  };
  return { asked, resolve };
}

/** `fetch` as the system would have it for HOST: the name taken to the server on 127.0.0.1. */
const toHere = ((url: string | URL, init?: RequestInit) => fetch(String(url).replace(HOST, '127.0.0.1'), init)) as typeof fetch;
/** A `fetchFn` that must not be used. */
const untouched = () => {
  let n = 0;
  return { fetchFn: (async () => (n++, new Response('', { status: 500 }))) as typeof fetch, calls: () => n };
};

const refusal = (host: string, address: string) =>
  `the server's host \`${host}\` resolves to an address inside the network (\`${address}\`): a tool an ask defined is never connected there, and nothing was sent; a tool that must reach it is written by hand`;

test('insideNetwork: loopback, this host, RFC 1918, link-local, the shared range and unique local, IPv4 or IPv6, an IPv4-mapped address as its IPv4 one, a NAT64 address of the well-known prefix by its IPv4 one and the local-use prefix whole; a public address is not; what is no address counts as inside', () => {
  const inside = ['127.0.0.1', '127.8.9.10', '0.0.0.0', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', '::', 'fe80::1', 'fd00:ec2::254', 'fc00::1', '::ffff:10.0.0.5', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe',
    '64:ff9b::a00:5', '64:ff9b::7f00:1', '64:ff9b::10.0.0.5', '64:ff9b::a9fe:a9fe', '64:ff9b::c0a8:101', '64:ff9b:1::a00:5', '64:ff9b:1:ffff::cb00:710a', 'not-an-address', ''];
  const outside = ['203.0.113.10', '198.51.100.7', '172.32.0.1', '100.128.0.1', '2001:db8::1', '::ffff:203.0.113.10', '233.252.0.1', '64:ff9b::cb00:710a', '64:ff9b::203.0.113.10', '64:ff9b:2::a00:5'];
  for (const a of inside) assert.equal(insideNetwork(a), true, a);
  for (const a of outside) assert.equal(insideNetwork(a), false, a);
});

test('a host name that resolves to 127.0.0.1, 10.0.0.5, 169.254.169.254, ::1, an fc00::/7 address or ::ffff:10.0.0.5: refused with the option, naming the host and the address, nothing sent; called without it', async () => {
  const s = await local();
  try {
    for (const address of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '::1', 'fd00:ec2::254', '::ffff:10.0.0.5']) {
      const r = resolver([address]);
      const f = untouched();
      const listed = await listTools(s.url, AUTH, { timeoutMs: 2000, fetchFn: f.fetchFn, outsideOnly: { resolve: r.resolve } });
      assert.deepEqual(listed, { ok: false, reason: refusal(HOST, address) }, address);
      const called = await callTool(s.url, AUTH, 'error_rate', {}, { timeoutMs: 2000, outsideOnly: { resolve: r.resolve } });
      assert.deepEqual(called, { content: [{ type: 'text', text: refusal(HOST, address) }], isError: true }, address);
      assert.ok(!JSON.stringify([listed, called]).includes(MARK), 'never the credential');
      assert.deepEqual(r.asked, [HOST, HOST], 'once per exchange: the first connection is refused');
      assert.equal(f.calls(), 0, 'the injected fetch is not the way out');
      assert.equal(s.seen.length, 0, `${address}: nothing reached the server`);
      // Without the option: today's client, `fetch` with the name.
      assert.deepEqual(await callTool(s.url, AUTH, 'error_rate', {}, { timeoutMs: 2000, fetchFn: toHere }), { content: [{ type: 'text', text: 'ok' }] }, address);
      assert.deepEqual(s.seen.splice(0).map((x) => x.method), ['initialize', 'notifications/initialized', 'tools/call']);
    }
  } finally {
    await s.close();
  }
});

test('one answer inside among outside ones is refused: the socket may try every answer', async () => {
  const s = await local();
  try {
    const r = resolver(['203.0.113.10', '127.0.0.1']);
    assert.deepEqual(await listTools(s.url, {}, { timeoutMs: 2000, outsideOnly: { resolve: r.resolve } }), { ok: false, reason: refusal(HOST, '127.0.0.1') });
    assert.equal(s.seen.length, 0);
  } finally {
    await s.close();
  }
});

test('a name that resolves to an outside address first and to 127.0.0.1 the second time never reaches 127.0.0.1: the connection goes to the address checked', async () => {
  // 233.252.0.1 (MCAST-TEST-NET) is outside by the check, and this machine's TCP refuses to connect to a multicast
  // address before any packet leaves: the connection to the address checked fails here, and the name is not asked again.
  // Every socket's connection attempts are watched: a build that checked the name and let the connection resolve it
  // again (the system's resolver, which knows no `.example` name) would fail too, but would attempt no connection
  // to the address checked.
  const s = await local();
  const attempts: string[] = [];
  const see = (m: unknown): void => void (m as { socket: Socket }).socket.on('connectionAttempt', (ip: string) => attempts.push(ip));
  dc.subscribe('net.client.socket', see);
  try {
    const r = resolver(['233.252.0.1'], ['127.0.0.1']);
    const listed = await listTools(s.url, {}, { timeoutMs: 2000, outsideOnly: { resolve: r.resolve } });
    // `(Error)`, the socket's own: never fetch's `(TypeError)`, which is no connection of this transport.
    assert.match(listed.ok ? '' : listed.reason, /^the server (could not be reached \(Error\)|did not answer within 2 s)$/, 'the address checked, not reached; not the refusal of the second answer');
    assert.deepEqual(attempts, ['233.252.0.1'], 'connected to the address checked, and to nothing else');
    assert.deepEqual(r.asked, [HOST], 'resolved once, for the one connection made');
    assert.equal(s.seen.length, 0, 'nothing reached the address of the second answer');
  } finally {
    dc.unsubscribe('net.client.socket', see);
    await s.close();
  }
});

test('outsideLookup: each lookup resolves once and hands back exactly the answers it checked — a name that answers otherwise the next time is checked again, and refused', async () => {
  const r = resolver(['203.0.113.10', '2001:db8::1'], ['10.0.0.5']);
  const look = outsideLookup(r.resolve);
  const ask = (all: boolean) =>
    new Promise<{ err: Error | null; address: unknown; family?: number }>((ok) => look(HOST, { all }, (err, address, family) => ok({ err, address, family })));
  assert.deepEqual(await ask(true), { err: null, address: [{ address: '203.0.113.10', family: 4 }, { address: '2001:db8::1', family: 6 }], family: undefined });
  const second = await ask(false);
  assert.equal(second.err?.message, refusal(HOST, '10.0.0.5'));
  assert.deepEqual(r.asked, [HOST, HOST]);
  const one = outsideLookup(resolver(['203.0.113.10']).resolve);
  assert.deepEqual(await new Promise((ok) => one(HOST, {}, (err, address, family) => ok([err, address, family]))), [null, '203.0.113.10', 4], 'one address, as `net` asks without `all`');
  const none = await new Promise<Error | null>((ok) => outsideLookup(async () => [])(HOST, { all: true }, (e) => ok(e)));
  assert.equal((none as NodeJS.ErrnoException | null)?.code, 'ENOTFOUND', 'no answer is no address, not a pass');
});

test('a literal address inside the network is refused with the option, without asking the resolver; nothing reaches the server', async () => {
  const s = await local();
  try {
    const r = resolver(['203.0.113.10']);
    for (const [url, shown] of [
      [`http://127.0.0.1:${s.port}/mcp`, '127.0.0.1'],
      [`http://10.0.0.5:${s.port}/mcp`, '10.0.0.5'],
      [`http://[::ffff:127.0.0.1]:${s.port}/mcp`, '::ffff:7f00:1'], // the URL's own form of it
      [`https://169.254.169.254/mcp`, '169.254.169.254'],
    ] as const) {
      const reason = `the server's address \`${shown}\` is inside the network: a tool an ask defined is never connected there, and nothing was sent; a tool that must reach it is written by hand`;
      assert.deepEqual(await listTools(url, AUTH, { timeoutMs: 2000, outsideOnly: { resolve: r.resolve } }), { ok: false, reason }, url);
    }
    assert.deepEqual(r.asked, []);
    assert.equal(s.seen.length, 0);
    assert.deepEqual(await listTools(`http://127.0.0.1:${s.port}/mcp`, {}, { timeoutMs: 2000 }), { ok: true, tools: [{ name: 'error_rate' }] }, 'without it, called');
  } finally {
    await s.close();
  }
});

// The transport the option uses, through the `fetchFn` seam with a lookup that takes the name to this machine (the
// option's own lookup would refuse it): the exchange as `fetch` makes it, every connection where `lookup` says.

const hereLookup = () => {
  const asked: string[] = [];
  const lookup: LookupFunction = (h, o, cb) => (asked.push(h), o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4));
  return { asked, lookup };
};

test('fetchThrough: the exchange over node:http — the session, the headers as fetch sends them, the body\'s length, the name in Host, one lookup per request', async () => {
  const s = await local();
  try {
    const l = hereLookup();
    const r = await callTool(s.url, { Authorization: ` Bearer ${MARK} ` }, 'error_rate', { since: '24h' }, { timeoutMs: 2000, fetchFn: fetchThrough(l.lookup) });
    assert.deepEqual(r, { content: [{ type: 'text', text: 'ok' }] });
    assert.deepEqual(s.seen.map((x) => x.method), ['initialize', 'notifications/initialized', 'tools/call']);
    for (const x of s.seen) {
      assert.equal(x.headers.host, `${HOST}:${s.port}`);
      assert.equal(x.headers.authorization, `Bearer ${MARK}`);
      assert.equal(x.headers['content-length'], String(Buffer.byteLength(x.body)));
      assert.equal(x.headers.accept, 'application/json, text/event-stream');
    }
    assert.equal(s.seen[2]!.headers['mcp-session-id'], 'sess-local');
    assert.equal(s.seen[2]!.headers['mcp-protocol-version'], '2025-06-18');
    assert.deepEqual(JSON.parse(s.seen[2]!.body).params, { name: 'error_rate', arguments: { since: '24h' } });
    assert.deepEqual(l.asked, [HOST, HOST, HOST]);
  } finally {
    await s.close();
  }
});

test('fetchThrough: an event stream left open after the answer comes back at once and its connection is closed; a server that never answers ends at the time limit, its connection closed too', async () => {
  for (const hold of ['open', 'silent'] as const) {
    const s = await local(hold);
    try {
      const t0 = Date.now();
      const r = await callTool(s.url, {}, 'f', {}, { timeoutMs: hold === 'open' ? 2000 : 200, fetchFn: fetchThrough(hereLookup().lookup) });
      assert.deepEqual(r, hold === 'open' ? { content: [{ type: 'text', text: 'ok' }] } : { content: [{ type: 'text', text: 'the server did not answer within 1 s' }], isError: true });
      assert.ok(Date.now() - t0 < 1500, `${hold}: ${Date.now() - t0} ms`);
      await s.seen.find((x) => x.method === 'tools/call')!.closed; // the test would hang here if it were held
    } finally {
      await s.close();
    }
  }
});

test('fetchThrough: a status is passed as it is — 401 is the refused credential, 502 a status, nothing of either body', async () => {
  for (const [status, reason] of [[401, 'the server refused the credential (HTTP 401)'], [502, 'the server answered HTTP 502']] as const) {
    const srv = createServer((req, res) => req.resume().on('end', () => res.writeHead(status, { 'www-authenticate': `Bearer ${MARK}` }).end(`echo ${MARK}`)));
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    try {
      const url = `http://${HOST}:${(srv.address() as AddressInfo).port}/mcp`;
      assert.deepEqual(await listTools(url, AUTH, { timeoutMs: 2000, fetchFn: fetchThrough(hereLookup().lookup) }), { ok: false, reason });
    } finally {
      srv.closeAllConnections();
      await new Promise<void>((ok) => srv.close(() => ok()));
    }
  }
});
