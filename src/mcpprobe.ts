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
}

/** The inventory's limit per probed entry. */
export const PROBE_TIMEOUT_MS = 10_000;

/** The most one answer's body may hold; past it the read stops and the exchange fails. */
export const MAX_ANSWER_BYTES = 4 << 20;

/** A failure whose reason is safe to show anywhere: it holds nothing the server or the caller supplied. */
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

/**
 * One exchange with one server under one time limit: the handshake, then `run(request)` for the requests the
 * caller makes. Every failure is a `Failure` with a safe reason.
 */
async function exchange<T>(url: string, headers: Record<string, string>, o: McpClientOptions, run: (request: (method: string, params: Record<string, unknown>) => Promise<JsonRpc>) => Promise<T>): Promise<T> {
  const fetchFn = o.fetchFn ?? fetch;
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
        throw ac.signal.aborted ? late() : new Failure(`the server could not be reached (${errorClass(e)})`);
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
