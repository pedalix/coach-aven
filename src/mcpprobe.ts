// The bot as an MCP client over streamable HTTP: the exchange `infra/gateway/check.mjs` does by hand,
// `initialize` → `notifications/initialized` → one request, as plain code with `fetch` injected. Two callers:
//   • the inventory's probe (OpenSpec `agent-inventory` D11): `tools/list`, the names a route offers the
//     bot's credential — `probeTools`;
//   • a node's own tools (OpenSpec `shared-tools` D2, D3, D9): the functions its server lists — `listTools` —
//     and the holder's call of one — `callTool`. Credentials are resolved by the caller (nodetools.ts); this
//     module only carries the headers it is given and keeps nothing.
//
// Every request of one exchange shares ONE time limit: the holder's call must end five seconds before the
// link's deadline whatever the handshake took, and a probe gives up per entry. The limit is enforced here,
// not trusted to `fetch`: each step races it, so a server that never closes its stream cannot hold the bot.
// A body is read as it arrives and never past MAX_ANSWER_BYTES: the bot serves every session from one process,
// and one server streaming for the whole limit must not fill its memory. An event stream is left at the answer
// (a server SHOULD close it then, need not), and whatever is not read is cancelled when the exchange ends.
//
// No credential can leave through a failure: a reason is built from the HTTP status, the time limit, the
// error's class or a JSON-RPC error code — never from a body, a header the server sent back (a
// `www-authenticate` challenge included) or an exception's message, any of which can echo what was sent
// (agent-inventory: "A probe leaves no credential behind"). Redirects are not followed: a credential goes to
// the address its definition names and nowhere else, and a redirect cannot carry a call past the address
// checks a definition from the chat passes (chat-write-path D4).
//
// One exchange per call, no session kept: a call is rare next to a turn, and a kept MCP session would need
// a lifecycle (expiry, a server restart, a reload) for a handshake that costs two small round trips.
//
// OUTSIDE THE NETWORK ONLY (`outsideOnly`; shared-tools D2, chat-write-path D4 and its first risk). The check a
// definition from the chat passes sees a literal address only, and a public name may resolve to this machine, a
// cloud's metadata address or a service on the private network. For a tool whose definition an ask wrote, the
// exchange goes over node:http(s) with a `lookup` that resolves the name once for each connection, refuses when any
// answer is inside, and hands the socket the very answers it checked: checking a name and then letting the
// connection resolve it again would let a name that answers differently the second time through. Node's `fetch` takes no lookup without
// a dependency (its dispatcher is its own), hence a second transport, used for that option alone; without it
// nothing changes: `fetch`, or the `fetchFn` injected.
import { ADDRCONFIG, lookup as systemLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { MCP_PROTOCOL_VERSION, type JsonRpc } from './hosttools.js';

/** What `tools/list` says of one tool: the three fields a catalogue keeps (shared-tools D7). A server's own hints are dropped (D1, D11). */
export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/** An MCP `tools/call` result, unchanged as the server gave it (shared-tools D8: `content`, `isError`, and whatever else it carries). */
export interface ToolResult {
  content: unknown[];
  isError?: boolean;
  [k: string]: unknown;
}

export interface McpClientOptions {
  /** The limit for the whole exchange, handshake included. */
  timeoutMs: number;
  fetchFn?: typeof fetch;
  /**
   * Connect only outside the network (see the head of this file): set for a tool whose definition an ask wrote.
   * The exchange then goes through `fetchThrough(outsideLookup(resolve))`, never through `fetchFn`; `resolve` is
   * the resolver checked, the system's when absent.
   */
  outsideOnly?: { resolve?: Resolve };
}

/** The inventory's limit per probed entry. */
export const PROBE_TIMEOUT_MS = 10_000;

/** The most one answer's body may hold; past it the read stops and the exchange fails. */
export const MAX_ANSWER_BYTES = 4 << 20;

/** A failure whose reason is safe to show anywhere: it holds nothing the server sent, and of the caller's input the address's host alone. */
class Failure extends Error {}

const CLIENT_INFO = { name: 'coach-aven', version: '1' };

/** One event of an event stream: its `data:` lines joined, as JSON; undefined when it carries none. */
function eventMessage(event: string): unknown {
  const data = event
    .split(/\r?\n/)
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).replace(/^ /, ''))
    .join('\n');
  if (!data) return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined; // not JSON: not ours
  }
}

/** JSON or an event stream: the JSON-RPC messages an answer holds, in order. */
function messagesOf(text: string): unknown[] {
  try {
    const j: unknown = JSON.parse(text);
    return Array.isArray(j) ? j : [j];
  } catch {
    /* an event stream: each event's `data:` lines joined are one message */
  }
  return text.split(/\r?\n\r?\n/).map(eventMessage).filter((m) => m !== undefined);
}

/** An error's class, the one thing of an exception a reason may carry: its message can quote a URL or a body. */
export const errorClass = (e: unknown): string => {
  const n = e instanceof Error ? e.name : '';
  return /^[A-Za-z]{1,40}$/.test(n) ? n : 'Error';
};

// ── Redaction: what a server echoes of the credential it was sent ─────────────────────────────────────

export const REDACTED = '[redacted]';

/**
 * The forms a value commonly takes when a server echoes it: as it is, URL-encoded (an upstream URL quoted in an
 * error), inside a JSON string, with `/` escaped as `\/` (PHP's json_encode), and base64 without padding (a debug
 * dump). A value split across two fields, or encoded twice, gets through: only a deliberate echo does that.
 */
function echoForms(v: string): string[] {
  const json = JSON.stringify(v).slice(1, -1);
  return [v, encodeURIComponent(v), json, json.replaceAll('/', '\\/'), Buffer.from(v).toString('base64').replace(/=+$/, '')];
}

/**
 * Every string of `x` (object keys too) with each value, in each of its echo forms, replaced by `[redacted]`, the
 * longest first, so a value inside another goes with it.
 */
export function redact<T>(x: T, values: readonly string[]): T {
  const vs = [...new Set(values.filter((v) => v !== '').flatMap(echoForms))].filter((v) => v !== '').sort((a, b) => b.length - a.length);
  if (!vs.length) return x;
  const text = (s: string): string => vs.reduce((t, v) => t.split(v).join(REDACTED), s);
  const walk = (v: unknown): unknown =>
    typeof v === 'string'
      ? text(v)
      : Array.isArray(v)
        ? v.map(walk)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, w]) => [text(k), walk(w)]))
          : v;
  return walk(x) as T;
}

/**
 * What a request's headers give away when a server echoes them: every value as `fetch` sends it (white space at
 * its edges stripped), a credential written literally included, and in an `authorization` header — `<scheme>
 * <credentials>` (RFC 9110 §11.4) — the credentials alone too, since a server may echo the token without its scheme.
 */
export function headerValues(headers: Record<string, string>): string[] {
  return Object.entries(headers).flatMap(([k, v]) => {
    const sent = v.trim();
    const credentials = /^(proxy-)?authorization$/i.test(k) ? /^\S+\s+(\S.*)$/.exec(sent)?.[1] : undefined;
    return credentials ? [sent, credentials] : [sent];
  });
}

// ── Outside the network only (see the head of this file) ───────────────────────────────────────────

/** A host name's addresses, as `dns.lookup` with `all` answers them. */
export type Resolve = (hostname: string) => Promise<readonly LookupAddress[]>;

/** The system's resolver, asked as `net` asks it (`ADDRCONFIG`: no IPv6 answer where the machine has no IPv6 address). */
const resolveBySystem: Resolve = (hostname) => new Promise((ok, fail) => systemLookup(hostname, { all: true, hints: ADDRCONFIG }, (e, a) => (e ? fail(e) : ok(a))));

/**
 * Inside the network: loopback, "this host", RFC 1918 and unique local, link-local (a cloud's metadata address among
 * them) and the shared range (carrier NAT, Tailscale) — the ranges the chat's check refuses as a literal (changes.ts).
 * BlockList applies the IPv4 ranges to an IPv4-mapped IPv6 address, so `::ffff:10.0.0.5` is judged as `10.0.0.5`.
 * A NAT64 address is one IPv4 address too, and a gateway may deliver it inside (a cloud's NAT gateway reaches its
 * private network): in the well-known prefix (`64:ff9b::/96`, RFC 6052) the IPv4 ranges are judged in its last 32
 * bits, so a public address behind DNS64 still passes; the local-use prefix (`64:ff9b:1::/48`, RFC 8215) places the
 * IPv4 address where its operator chose, and is inside whole.
 */
const INSIDE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10]] as const) {
  INSIDE.addSubnet(net, bits, 'ipv4');
  INSIDE.addSubnet(`64:ff9b::${net}`, 96 + bits, 'ipv6');
}
for (const [net, bits] of [['::', 128], ['::1', 128], ['fe80::', 10], ['fc00::', 7], ['64:ff9b:1::', 48]] as const) INSIDE.addSubnet(net, bits, 'ipv6');

/** Whether an address is inside the network. What is no address cannot be judged, and counts as inside. */
export function insideNetwork(address: string): boolean {
  const v = isIP(address);
  return v === 0 || INSIDE.check(address, v === 4 ? 'ipv4' : 'ipv6');
}

/** The refusal: the host, and the address inside the network it gave; never anything else of the call. */
const insideRefusal = (host: string, address: string): Failure =>
  new Failure(
    `${host === address ? `the server's address \`${host}\` is inside the network` : `the server's host \`${host}\` resolves to an address inside the network (\`${address}\`)`}: ` +
      'a tool an ask defined is never connected there, and nothing was sent; a tool that must reach it is written by hand',
  );

/**
 * A `lookup` for node:http(s) that lets a connection go outside the network only: it resolves the name once,
 * refuses when ANY answer is inside (the socket may try each), and hands back exactly the answers it checked —
 * the addresses the socket then connects to. A literal address is its own answer.
 */
export function outsideLookup(resolve: Resolve = resolveBySystem): LookupFunction {
  return (hostname, options, callback) => {
    const v = isIP(hostname);
    (v ? Promise.resolve([{ address: hostname, family: v }]) : resolve(hostname)).then(
      (answers) => {
        const inside = answers.find((a) => insideNetwork(a.address));
        if (inside) return callback(insideRefusal(hostname, inside.address), []);
        const first = answers[0];
        if (!first) return callback(Object.assign(new Error('no address'), { code: 'ENOTFOUND' }), []);
        return options.all ? callback(null, [...answers]) : callback(null, first.address, first.family);
      },
      (e: unknown) => callback(e instanceof Error ? e : new Error('the lookup failed'), []),
    );
  };
}

/**
 * `fetch` as the exchange uses it (a POST with a string body, no redirect followed) over node:http(s), every
 * connection to an address `lookup` hands back. `net` looks no literal address up, so one in the URL is put to
 * `lookup` first. Headers go as `fetch` sends them (through `Headers`: names lower-cased, values trimmed), with
 * the body's length; each request on a connection of its own (`agent: false`), shared with nothing this check
 * did not make.
 */
export function fetchThrough(lookup: LookupFunction): typeof fetch {
  return (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host)) await new Promise<void>((ok, fail) => lookup(host, { all: true }, (e) => (e ? fail(e) : ok())));
    const body = typeof init.body === 'string' ? init.body : '';
    const options = {
      method: init.method ?? 'GET',
      headers: { ...Object.fromEntries(new Headers(init.headers)), 'content-length': String(Buffer.byteLength(body)) },
      lookup,
      agent: false as const,
      ...(init.signal ? { signal: init.signal } : {}),
    };
    const res = await new Promise<IncomingMessage>((ok, fail) => {
      const req = url.protocol === 'https:' ? httpsRequest(url, options, ok) : httpRequest(url, options, ok);
      req.on('error', fail); // left on: the exchange's abort after the answer is no unhandled error
      req.end(body);
    });
    const headers = new Headers();
    for (const [k, v] of Object.entries(res.headers)) for (const x of [v ?? []].flat()) headers.append(k, x);
    const status = res.statusCode ?? 0;
    if (status === 204 || status === 205 || status === 304) {
      res.resume(); // no body by definition, and a Response takes none
      return new Response(null, { status, headers });
    }
    return new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status, headers });
  }) as typeof fetch;
}

/**
 * One exchange with one server under one time limit: the handshake, then `run(request)` for the requests the
 * caller makes. Every failure is a `Failure` with a safe reason.
 */
async function exchange<T>(url: string, headers: Record<string, string>, o: McpClientOptions, run: (request: (method: string, params: Record<string, unknown>) => Promise<JsonRpc>) => Promise<T>): Promise<T> {
  const fetchFn = o.outsideOnly ? fetchThrough(outsideLookup(o.outsideOnly.resolve)) : (o.fetchFn ?? fetch);
  const ac = new AbortController();
  const late = (): Failure => new Failure(`the server did not answer within ${Math.ceil(o.timeoutMs / 1000)} s`);
  const expired = new Promise<never>((_, reject) => ac.signal.addEventListener('abort', () => reject(late())));
  expired.catch(() => {}); // raced below; unobserved when the exchange ends first
  const timer = setTimeout(() => ac.abort(), Math.max(0, o.timeoutMs));
  let session: string | undefined;
  let version: string | undefined;
  let id = 0;

  const post = async (message: JsonRpc): Promise<Response> => {
    const res = await Promise.race([
      fetchFn(url, {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(session ? { 'mcp-session-id': session } : {}),
          ...(version ? { 'mcp-protocol-version': version } : {}),
        },
        body: JSON.stringify(message),
        redirect: 'manual',
        signal: ac.signal,
      }).catch((e: unknown) => {
        // A Failure here is `outsideLookup`'s refusal: `fetch` and a `fetchFn` cannot make one.
        throw e instanceof Failure ? e : ac.signal.aborted ? late() : new Failure(`the server could not be reached (${errorClass(e)})`);
      }),
      expired,
    ]);
    session = res.headers.get('mcp-session-id') ?? session;
    return res;
  };

  /**
   * The response to request `mine` in a body, read as it arrives under the time limit and MAX_ANSWER_BYTES. An
   * event stream is parsed event by event and left at that response: a server that keeps the stream open after
   * it must not turn a call it ran, and answered, into "did not answer". The rest is cancelled, not left held.
   */
  const answerOf = async (res: Response, mine: number): Promise<JsonRpc | undefined> => {
    const isAnswer = (m: unknown): m is JsonRpc => !!m && typeof m === 'object' && (m as JsonRpc).id === mine && ('result' in m || 'error' in m);
    const reader = res.body?.getReader();
    if (!reader) return undefined;
    const stream = /^\s*text\/event-stream/i.test(res.headers.get('content-type') ?? '');
    const decoder = new TextDecoder();
    let text = ''; // a JSON body whole; of an event stream, the event not complete yet
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await Promise.race([reader.read(), expired]);
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_ANSWER_BYTES) throw new Failure(`the server's answer is larger than ${MAX_ANSWER_BYTES >> 20} MiB`);
        text += decoder.decode(value, { stream: true });
        if (!stream) continue;
        const events = text.split(/\r?\n\r?\n/);
        text = events.pop() ?? '';
        const answer = events.map(eventMessage).find(isAnswer);
        if (answer) return answer;
      }
      return messagesOf(text + decoder.decode()).find(isAnswer);
    } finally {
      void reader.cancel().catch(() => {});
    }
  };

  const request = async (method: string, params: Record<string, unknown>): Promise<JsonRpc> => {
    const mine = ++id;
    const res = await post({ jsonrpc: '2.0', id: mine, method, params });
    if (res.status !== 200) void res.body?.cancel().catch(() => {}); // a body we do not read must not hold the connection
    if (res.status === 401 || res.status === 403) throw new Failure(`the server refused the credential (HTTP ${res.status})`);
    if (res.status !== 200) throw new Failure(`the server answered HTTP ${res.status}`);
    const answer = await answerOf(res, mine);
    if (!answer) throw new Failure(`the server's answer is not MCP (HTTP ${res.status})`);
    if (answer.error !== undefined) {
      const code = (answer.error as { code?: unknown })?.code;
      throw new Failure(`the server answered JSON-RPC error ${Number.isInteger(code) ? code : '(no code)'}`);
    }
    return answer;
  };

  try {
    const init = await request('initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO });
    const pv = (init.result as { protocolVersion?: unknown } | undefined)?.protocolVersion;
    version = typeof pv === 'string' && pv ? pv : MCP_PROTOCOL_VERSION;
    // Its answer says nothing a caller needs (202 when accepted): its body, if any, is cancelled unread.
    const note = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    void note.body?.cancel().catch(() => {});
    return await run(request);
  } catch (e) {
    if (e instanceof Failure) throw e;
    throw ac.signal.aborted ? late() : new Failure(`the server could not be reached (${errorClass(e)})`);
  } finally {
    clearTimeout(timer);
    ac.abort(); // ends whatever is still in flight; `expired`'s rejection is already absorbed
  }
}

/** `tools/list`, every page: the tools a server offers the credential sent, or the reason there are none. */
export async function listTools(url: string, headers: Record<string, string>, o: McpClientOptions): Promise<{ ok: true; tools: McpTool[] } | { ok: false; reason: string }> {
  try {
    const tools = await exchange(url, headers, o, async (request) => {
      const out: McpTool[] = [];
      let cursor: string | undefined;
      do {
        const page = (await request('tools/list', cursor ? { cursor } : {})).result as { tools?: unknown; nextCursor?: unknown } | undefined;
        if (!Array.isArray(page?.tools)) throw new Failure("the server's answer is not a tool list");
        for (const t of page.tools as { name?: unknown; description?: unknown; inputSchema?: unknown }[]) {
          if (!t || typeof t.name !== 'string') continue;
          out.push({ name: t.name, ...(typeof t.description === 'string' ? { description: t.description } : {}), ...(t.inputSchema !== undefined ? { inputSchema: t.inputSchema } : {}) });
        }
        cursor = typeof page.nextCursor === 'string' && page.nextCursor ? page.nextCursor : undefined;
      } while (cursor); // a server that pages forever is stopped by the time limit
      return out;
    });
    return { ok: true, tools };
  } catch (e) {
    return { ok: false, reason: (e as Error).message };
  }
}

/**
 * The inventory's probe (agent-inventory D11): the names only — descriptions and schemas are an upstream's text.
 * A server can name a tool after what it received, so the names pass the redaction of every header value sent
 * ("A probe leaves no credential behind").
 */
export async function probeTools(url: string, headers: Record<string, string>, o: Partial<McpClientOptions> = {}): Promise<{ ok: true; tools: string[] } | { ok: false; reason: string }> {
  const listed = await listTools(url, headers, { timeoutMs: o.timeoutMs ?? PROBE_TIMEOUT_MS, ...(o.fetchFn ? { fetchFn: o.fetchFn } : {}) });
  return listed.ok ? { ok: true, tools: redact(listed.tools.map((t) => t.name), headerValues(headers)) } : listed;
}

/** A tool error the agent reads: one text, `isError`. */
export const toolError = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

/**
 * `tools/call` of one function. Always a result (shared-tools D9): the server's own, unchanged — its
 * `isError` included — or a tool error whose text is the safe reason (an HTTP status, the time limit, a
 * JSON-RPC error code), never anything of the server's body.
 */
export async function callTool(url: string, headers: Record<string, string>, name: string, args: unknown, o: McpClientOptions): Promise<ToolResult> {
  try {
    return await exchange(url, headers, o, async (request) => {
      const result = (await request('tools/call', { name, arguments: args ?? {} })).result as ToolResult | undefined;
      if (!result || typeof result !== 'object' || !Array.isArray(result.content)) throw new Failure("the server's answer is not a tool result");
      return result;
    });
  } catch (e) {
    return toolError((e as Error).message);
  }
}
