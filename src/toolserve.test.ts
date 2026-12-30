// A project's plugged tools, served (src/toolserve.ts; OpenSpec shared-tools D3, D9, D19): what an entry of a
// project's `tools` field lists and how its call runs, for the three kinds of entry — the node's own tool (through a
// fake `fetch` that plays its MCP server), a project's memory, another node's tool with and without the carrier.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MEMORY_FUNCTIONS } from './brain/memorytool.js';
import type { JsonRpc, SentCall } from './hosttools.js';
import { createNodeToolTokens, parseNodeTools, REDACTED, type NodeToolDeps } from './nodetools.js';
import type { ProjectConfig, ProjectsRegistry } from './projects.js';
import { createToolServer, entryOf, type RemoteTools } from './toolserve.js';

const MARK = 'MARKER-5b1e';
// A memory is read from the installation's copy: a scratch installation, never the checkout's.
const DIR = mkdtempSync(join(tmpdir(), 'aven-toolserve-'));
const prev = process.env.AVEN_DIR;
before(() => void (process.env.AVEN_DIR = DIR));
after(() => {
  if (prev === undefined) delete process.env.AVEN_DIR;
  else process.env.AVEN_DIR = prev;
  rmSync(DIR, { recursive: true, force: true });
});
const CALDORA = { slug: 'caldora', repos: ['Bluefin/caldora'], organisation: 'bluefin', tools: ['notes', 'memory-ops', 'server/monitoring'] } as ProjectConfig;
const OPS = { slug: 'ops', repos: ['Bluefin/ops'] } as ProjectConfig;
const tools = () => parseNodeTools([
  { name: 'notes', url: 'https://notes.example/mcp', headers: { authorization: 'Bearer ${NOTES_TOKEN}' } },
  { name: 'orders', url: 'https://orders.example/mcp', risky: true },
]);

/** The tool servers as one fake `fetch`: the handshake, then `answer` for `tools/list` and `tools/call`. */
function server(answer: (m: JsonRpc, headers: Record<string, string>) => Response) {
  const sent: { url: string; method: string; headers: Record<string, string>; body: JsonRpc }[] = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init?.headers));
    const m = JSON.parse(String(init?.body)) as JsonRpc;
    sent.push({ url: String(url), method: String(m.method), headers, body: m });
    if (m.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18' } });
    if (m.method === 'notifications/initialized') return new Response('', { status: 202 });
    return answer(m, headers);
  }) as typeof fetch;
  return { fetchFn, sent, asked: (method: string) => sent.filter((s) => s.method === method) };
}

function serve(fetchFn: typeof fetch, o: { remote?: RemoteTools; registry?: { current: Pick<ProjectsRegistry, 'tools' | 'projects'> } } = {}) {
  const registry = o.registry ?? { current: { projects: [CALDORA, OPS], tools: tools() } };
  const credentials: NodeToolDeps = { env: { NOTES_TOKEN: MARK }, secretValue: () => undefined, tokens: createNodeToolTokens({}, fetchFn), fetchFn };
  return { registry, server: createToolServer({ registry: () => registry.current, credentials, ...(o.remote ? { remote: o.remote } : {}) }) };
}

const LISTED = [{ name: 'search', description: 'search the notes', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }];
const listing = (m: JsonRpc) => Response.json({ jsonrpc: '2.0', id: m.id, result: { tools: LISTED } });

test('entryOf: `<name>` is the node\'s own, `<node>/<name>` another node\'s', () => {
  assert.deepEqual(entryOf('notes'), { name: 'notes' });
  assert.deepEqual(entryOf('server/monitoring'), { node: 'server', name: 'monitoring' });
});

test('the node\'s own tool: its functions as its server lists them to its credential (no hint kept), asked once per definition; a reload\'s new definition is asked again', async () => {
  const w = server((m) => listing(m));
  const s = serve(w.fetchFn);
  assert.equal(s.server.cached!('notes'), undefined);
  assert.equal(w.asked('tools/list').length, 0, 'inspection must never start a listing');
  const fns = await s.server.functions(CALDORA, 'notes');
  assert.deepEqual(s.server.cached!('notes')?.functions, fns);
  assert.ok(Date.parse(s.server.cached!('notes')!.at));
  assert.deepEqual(fns, [{ name: 'search', description: 'search the notes', inputSchema: { type: 'object' } }]);
  assert.equal(w.asked('tools/list')[0]!.headers.authorization, `Bearer ${MARK}`, 'listed with the tool\'s credential');
  await s.server.functions(OPS, 'notes');
  assert.equal(w.asked('tools/list').length, 1, 'kept: the next session is not a round trip');
  s.registry.current = { ...s.registry.current, tools: tools() }; // /aven reload parses the definitions anew
  assert.equal(s.server.cached!('notes'), undefined, 'a previous definition has no bearing on the new one');
  await s.server.functions(CALDORA, 'notes');
  assert.equal(w.asked('tools/list').length, 2);
});

test('refresh, at start and after a reload: every defined tool a project plugs in is listed and kept, so the first session\'s list asks nothing; a tool nobody plugs in, a memory and another node\'s tool are not asked', async () => {
  const w = server(listing);
  const s = serve(w.fetchFn); // caldora plugs `notes`, `memory-ops` and `server/monitoring`; `orders` is defined, plugged nowhere
  await s.server.refresh();
  assert.deepEqual(w.asked('tools/list').map((x) => x.url), ['https://notes.example/mcp']);
  const before = w.sent.length;
  assert.equal((await s.server.functions(CALDORA, 'notes')).length, 1);
  assert.equal(w.sent.length, before, 'the first session sends nothing');
  s.registry.current = { ...s.registry.current, tools: tools() }; // /aven reload parses the definitions anew
  await s.server.refresh();
  assert.equal(w.asked('tools/list').length, 2, 'a reload\'s definitions are asked again');
});

test('one listing per definition at a time: two sessions opening at once share it', async () => {
  const w = server(listing);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow = (async (url: string | URL | Request, init?: RequestInit) => (await gate, w.fetchFn(url, init))) as typeof fetch;
  const s = serve(slow);
  const both = Promise.all([s.server.functions(CALDORA, 'notes'), s.server.functions(OPS, 'notes'), s.server.refresh()]);
  release();
  const [a, b] = await both;
  assert.equal(a.length, 1);
  assert.equal(b, a);
  assert.equal(w.asked('tools/list').length, 1);
});

test('a listing that failed or listed nothing is not kept: the next session asks again, and sees none meanwhile', async () => {
  let up = false;
  const w = server((m) => (up ? listing(m) : new Response(MARK, { status: 502 })));
  const s = serve(w.fetchFn);
  assert.deepEqual(await s.server.functions(CALDORA, 'notes'), []);
  assert.equal(s.server.cached!('notes')?.failed, true);
  assert.doesNotMatch(JSON.stringify(s.server.cached!('notes')), new RegExp(MARK));
  up = true;
  assert.equal((await s.server.functions(CALDORA, 'notes')).length, 1);
  assert.equal(w.asked('tools/list').length, 2);
});

test('the call of the node\'s own tool: sent once with the tool\'s credential from this machine, within the limit, and back redacted; the server down is the tool error D10 names', async () => {
  let down = false;
  const w = server((m, h) => (down ? new Response(MARK, { status: 502 }) : Response.json({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: `3 notes; you sent ${h.authorization}` }] } })));
  const s = serve(w.fetchFn);
  const r = await s.server.call(CALDORA, 'notes', 'search', { q: 'Harbor' }, 5000);
  assert.deepEqual(r, { content: [{ type: 'text', text: `3 notes; you sent ${REDACTED}` }] }, 'the header\'s value as sent');
  const sent = w.asked('tools/call');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.url, 'https://notes.example/mcp');
  assert.equal(sent[0]!.headers.authorization, `Bearer ${MARK}`);
  assert.deepEqual(sent[0]!.body.params, { name: 'search', arguments: { q: 'Harbor' } });
  down = true;
  const failed = await s.server.call(CALDORA, 'notes', 'search', {}, 5000);
  assert.equal(failed.isError, true);
  assert.ok(JSON.stringify(failed).includes('HTTP 502'), JSON.stringify(failed));
  assert.ok(!JSON.stringify(failed).includes(MARK), 'never the server\'s body');
});

test('risky is the holder\'s definition: `orders` is, `notes` and a memory are not, whatever a server says', () => {
  const s = serve(server(listing).fetchFn);
  assert.deepEqual(['orders', 'notes', 'memory-ops', 'gone', 'server/monitoring'].map((e) => s.server.risky(CALDORA, e)), [true, false, false, false, false]);
});

test('a project\'s memory: `records` and `record`, read in-process — no server, no credential', async () => {
  const w = server(listing);
  const s = serve(w.fetchFn);
  assert.deepEqual(await s.server.functions(CALDORA, 'memory-ops'), MEMORY_FUNCTIONS);
  const r = await s.server.call(CALDORA, 'memory-ops', 'records', {}, 5000);
  assert.ok(Array.isArray(r.content));
  assert.equal(w.sent.length, 0);
});

test('a tool the node no longer has (a reload took it out) lists nothing and reads `not allowed`, as one it may not call', async () => {
  const w = server(listing);
  const s = serve(w.fetchFn);
  assert.deepEqual(await s.server.functions(CALDORA, 'gone'), []);
  const r = await s.server.call(CALDORA, 'gone', 'f', {}, 5000);
  assert.deepEqual(r, { content: [{ type: 'text', text: 'not allowed' }], isError: true });
  assert.equal(w.sent.length, 0);
});

test('another node\'s tool without the carrier: no function, and every call the tool error `not reachable yet`', async () => {
  const s = serve(server(listing).fetchFn);
  assert.deepEqual(await s.server.functions(CALDORA, 'server/monitoring'), []);
  const r = await s.server.call(CALDORA, 'server/monitoring', 'error_rate', {}, 5000);
  assert.equal(r.isError, true);
  assert.match((r.content[0] as { text: string }).text, /^not reachable yet: `server\/monitoring` is another node's tool/);
});

test('another node\'s tool with the carrier: its kept functions and mark, and the call handed over whole with the limit', async () => {
  const asked: unknown[] = [];
  const remote: RemoteTools = {
    functions: async (node, name) => (asked.push(['functions', node, name]), [{ name: 'error_rate', inputSchema: { type: 'object' } }]),
    risky: (node, name) => node === 'server' && name === 'orders',
    call: async (node, name, fn, args, limit, project, sent) => (asked.push(['call', node, name, fn, args, limit, project.slug, sent]), { content: [{ type: 'text', text: 'error rate 0.2%' }] }),
  };
  const s = serve(server(listing).fetchFn, { remote });
  assert.deepEqual(await s.server.functions(CALDORA, 'server/monitoring'), [{ name: 'error_rate', inputSchema: { type: 'object' } }]);
  assert.equal(s.server.risky(CALDORA, 'server/orders'), true);
  // What the session's seam let out: handed to the carrier untouched.
  const sent: SentCall = { ask: { id: 'c1', from: 'laptop', person: 'slack:U0OWEN', session: { id: 'thread:1', project: 'caldora' }, act: 'call', on: { kind: 'tool', name: 'monitoring', node: 'server' }, speaker: 'slack:U0OWEN' }, org: 'bluefin' };
  assert.deepEqual(await s.server.call(CALDORA, 'server/monitoring', 'error_rate', { since: '24h' }, 115_000, sent), { content: [{ type: 'text', text: 'error rate 0.2%' }] });
  assert.deepEqual(asked, [['functions', 'server', 'monitoring'], ['call', 'server', 'monitoring', 'error_rate', { since: '24h' }, 115_000, 'caldora', sent]]);
  assert.equal(asked[1]![7], sent, 'the very object');
});

test('the link\'s limits on the node\'s own tool (D9): an input over 256 KiB is not sent, a result over it does not come back — each `too large`', async () => {
  const big = 'x'.repeat(256 * 1024);
  const w = server((m) => Response.json({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: big }] } }));
  const s = serve(w.fetchFn);
  const input = await s.server.call(CALDORA, 'notes', 'append', { text: big }, 5000);
  assert.deepEqual(input, { content: [{ type: 'text', text: 'too large: the arguments are over the 256 KiB a call may carry' }], isError: true });
  assert.equal(w.sent.length, 0, 'nothing sent');
  const result = await s.server.call(CALDORA, 'notes', 'search', {}, 5000);
  assert.deepEqual(result, { content: [{ type: 'text', text: 'too large: the search result is over the 256 KiB a result may carry' }], isError: true });
  assert.equal(w.asked('tools/call').length, 1, 'sent once');
});
