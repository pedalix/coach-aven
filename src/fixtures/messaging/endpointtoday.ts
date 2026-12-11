// What the people's endpoint answers today (OpenSpec agent-mcp-endpoint, shared-tools 6.6): a fixed set of requests
// — `/health`, `/mcp` and paths beside it, `/mcp/<slug>` for the projects of the prod- and home-shaped registries
// (src/fixtures/projects/) and for none, each with no bearer, a wrong one, and the right one with and without
// `x-mcp-user` — answered by `handleEndpoint` over a scripted people's service that answers every call the same way.
//
// `endpoint.today.json` beside this file was recorded ONCE, with the endpoint as it was before a project's path
// (shared-tools D14), and is never re-recorded: src/messaging/endpoint.test.ts holds today's code to it, with the
// project's path wired over a registry in which no project has a `tools` field (*Today's installation*). What is
// pinned is the endpoint's framing — status, headers, body — not the service's own text.
import type { HttpReply } from '../../mcphttp.js';
import { handleEndpoint, type EndpointDeps, type PeopleService } from '../../messaging/endpoint.js';
import { parseEmail } from '../../messaging/protocol.js';

export const TOKEN = 'gateway-bearer';
export const recordedPath = new URL('./endpoint.today.json', import.meta.url).pathname;

export interface TodayRequest {
  /** `<method> <url> <headers> <body>`, the last two by the names below. */
  label: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

const NO_IDENTITY = 'the gateway sent no identity for this call (no usable e-mail address): nothing was done';
/** The people's service, scripted: the same answer to every call of a person, an identity error without one. */
export const people: PeopleService = {
  personAgents: (p) =>
    parseEmail(p.email)
      ? { ok: true, data: { installation: 'bluefin', agents: [{ name: 'bluefin/caldora', description: 'Orders and payments of caldora', accepting: true, domain: 'bluefin', skills: [] }] } }
      : { ok: false, error: NO_IDENTITY },
  personSend: (p) => (parseEmail(p.email) ? { ok: true, data: { taskId: 'task-1', state: 'working' } } : { ok: false, error: NO_IDENTITY }),
  personGetTask: (p) => (parseEmail(p.email) ? { ok: true, data: { taskId: 'task-1', state: 'working' } } : { ok: false, error: NO_IDENTITY }),
  personCancel: (p) => (parseEmail(p.email) ? { ok: true, data: { taskId: 'task-1', state: 'canceled' } } : { ok: false, error: NO_IDENTITY }),
  personWait: async (p) => (parseEmail(p.email) ? { ok: true, data: { taskId: 'task-1', state: 'working' } } : { ok: false, error: NO_IDENTITY }),
};

const rpc = (x: unknown): string => JSON.stringify(x);
const INIT = rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a-client', version: '1' } } });
const BODIES: Record<string, string> = {
  initialize: INIT,
  initialized: rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  list: rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  agents: rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'agents', arguments: {} } }),
  function: rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'notes_search', arguments: { q: 'refunds' } } }),
  batch: `[${INIT},${rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}]`,
  junk: 'not json',
};
const AUTH = `Bearer ${TOKEN}`;
const HEADERS: Record<string, Record<string, string>> = {
  'no-bearer': {},
  'wrong-bearer': { authorization: 'Bearer nope' },
  'bearer-no-user': { authorization: AUTH },
  'bearer-mira': { authorization: AUTH, 'x-mcp-user': 'mira@bluefin.example', 'x-mcp-groups': 'support' },
  'bearer-owen': { authorization: AUTH, 'x-mcp-user': 'Owen@Harbor.example', 'x-mcp-groups': 'family', 'mcp-protocol-version': '2025-06-18' },
  'no-bearer-mira': { 'x-mcp-user': 'mira@bluefin.example' },
};
const PATHS = ['/mcp', '/mcp/caldora', '/mcp/shop', '/mcp/ops', '/mcp/clientsite', '/mcp/no-such-project', '/mcp/caldora?trace=1', '/mcp/Caldora', '/mcp/caldora/notes', '/mcp/', '/other'];

const request = (method: string, url: string, h: string, b: string): TodayRequest => ({ label: `${method} ${url} ${h} ${b}`, method, url, headers: HEADERS[h]!, body: BODIES[b] ?? '' });
/** Every request of the set, in order. */
export const REQUESTS: TodayRequest[] = [
  request('GET', '/health', 'no-bearer', 'none'),
  request('POST', '/health', 'bearer-no-user', 'list'),
  ...PATHS.flatMap((url) => [
    ...Object.keys(HEADERS).flatMap((h) => Object.keys(BODIES).map((b) => request('POST', url, h, b))),
    ...['GET', 'DELETE', 'PUT'].flatMap((method) => [request(method, url, 'no-bearer', 'none'), request(method, url, 'bearer-mira', 'none')]),
  ]),
];

/** The answers in the recording's form — each distinct answer once, then each request's label with the index of its answer — so that a test compares them to the file as text. */
export function asRecorded(replies: readonly HttpReply[]): string {
  const answers: string[] = [];
  const requests = REQUESTS.map((r, i): string => {
    const a = JSON.stringify(replies[i]);
    if (!answers.includes(a)) answers.push(a);
    return `    ${JSON.stringify([r.label, answers.indexOf(a)])}`;
  });
  return `{\n  "answers": [\n${answers.map((a) => `    ${a}`).join(',\n')}\n  ],\n  "requests": [\n${requests.join(',\n')}\n  ]\n}\n`;
}

/** The answers of the endpoint built with `deps` (today: none besides the bearer and the service), in the order of REQUESTS. */
export async function answers(deps: Omit<EndpointDeps, 'token' | 'messaging'> = {}): Promise<HttpReply[]> {
  const out: HttpReply[] = [];
  for (const r of REQUESTS) out.push(await handleEndpoint(r.method, r.url, r.headers, r.body, { token: TOKEN, messaging: () => people, ...deps }));
  return out;
}
