// Host tools — MCP servers the BOT implements and serves to the agent over the session's own
// control channel (OpenSpec `host-tools`, docs/runtime-config.md → "Host tools"). Claude Code lets
// the controlling process register in-process MCP servers at `initialize` (`sdkMcpServers`) and then
// routes their handshake and every tools/call back as `control_request{mcp_message}`; the reply
// travels in `control_response.response.mcp_response` (the Agent SDK's own mechanism, verified on
// the pinned CLI with scripts/host-tools-smoke.mjs). No mount, no listener, no credential in the
// sandbox: a call rides the pipe the bot already drives turns through, so the CALLER IS THE
// SESSION — its project and conversation come from the channel, never from a field in the input.
// claudeSession.ts speaks the framing; hostrouter.ts composes the per-session routes; this module
// is the pure part — the JSON-RPC server over a tool table. The `host` tools themselves are agent
// messaging's (messaging/tools.ts), the brain's, and, where the bot may write its configuration,
// `propose_change` (below; OpenSpec chat-write-path D9), which only ever puts a change before a person;
// the dispatch primitive's propose/registry were retired (OpenSpec `retire-agent-dispatch`).
//
// With the rules on (OpenSpec session-authority D6, D7) every route a session registers is wrapped at
// turn.ts' `sessionFor` by `checkedRoute`: a tools/call is put to the node's check before the route sees
// it. A route serving a risky tool (shared-tools: the holder's definition says so) holds the call for a
// person's approval, shown by `approvalQuestion` exactly as it will be sent. A plugged tool's server is
// `relayServer`: its functions are its holder's, listed and called through toolserve.ts.
import type { AskQuestion } from './claudeSession.js';
import type { McpTool, ToolResult as McpResult } from './mcpprobe.js';
import type { Ask } from './rules.js';

/** A JSON-RPC 2.0 message as MCP carries it (request, notification or response). */
export interface JsonRpc {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

/** Who is calling: the session's project and conversation (turn.ts fixes them when the session opens). */
export interface HostCaller {
  slug: string;
  conversationKey: string;
}

/** One in-process server as the session registers it: a name the CLI addresses, and the handler for its messages. */
export interface HostServerRoute {
  name: string;
  /** Per-server tools/call timeout the CLI enforces (sdkMcpServerConfigs); unset → the CLI default. */
  timeoutMs?: number;
  /** The node that holds the tool this server is (a project plugs in `<node>/<name>`, shared-tools D3); absent: this one. */
  node?: string;
  /**
   * Every tools/call waits for a person's approval first (session-authority D7): the holder's definition says so,
   * never the server's own hints. None of the bot's own servers (`host`, `sources`) is risky.
   */
  risky?: true;
  /**
   * A tool the project plugs in (shared-tools D3), served by toolserve.ts with the node's credential: only ever given
   * to a session through the per-call seam. turn.ts drops such a route where there is no authority to check it.
   */
  plugged?: true;
  /** A request → its response; a notification → undefined (the session acknowledges it). */
  handle: (message: JsonRpc, ctx?: CallContext) => Promise<JsonRpc | undefined> | JsonRpc | undefined;
}

/**
 * The control request a message came in: its `request_id` is a fresh UUID per call and the same when
 * a restarted bot serves a pending call again — what a tool with an effect derives its ids from
 * (agent-messaging D9 step 4). The JSON-RPC id inside is a per-process counter and is not.
 */
export interface CallContext {
  requestId?: string;
  /** A call of another node's tool the seam let out of this node: what the carrier sends (shared-tools D8). */
  sent?: SentCall;
}

/**
 * What the session's node checked before a call of ANOTHER node's tool goes out (session-authority D6 with
 * `sessionAsk`, shared-tools D8): the ask in the session owner's name, with the speaker and the approver, and the
 * organisation it is made in ('' for none). The holder decides it; what carries it there writes this node's record
 * line with the holder's answer (shared-tools 4.4). Opaque to everything between the seam and the carrier.
 */
export interface SentCall {
  ask: Ask;
  org: string;
  /** The CLI's request id of the call (`CallContext.requestId`): the same when a restarted bot serves it again, so the carrier's key across a restart. */
  requestId?: string;
}
/**
 * The reason a call of another node's tool reads when nothing carries calls between nodes yet (toolserve.ts
 * `notReachable`): the call never left this node, whose seam then writes its record line itself.
 */
export const NOT_REACHABLE = 'not reachable yet';

export interface ToolResult {
  text: string;
  isError?: boolean;
}
export interface HostToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * What the server tells the agent about this tool when the session opens (MCP's `instructions`, which the CLI
   * puts into the system prompt). For a tool the agent would not look for by its name: the CLI lists a server's
   * tools by name alone and loads a description only when the agent asks for that tool.
   */
  instructions?: string;
  call: (args: Record<string, unknown>, ctx?: CallContext) => Promise<ToolResult> | ToolResult;
}

/** The MCP revision this server speaks when the client names none; a named one is echoed (the CLI's client picks). */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

/**
 * Pure: the MCP JSON-RPC subset an in-process server needs — initialize, ping, tools/list,
 * tools/call — over a fixed tool table. A notification (no id) returns undefined; a tool that
 * throws answers as a tool error (the agent must read it), never as a JSON-RPC error.
 */
export function mcpServer(name: string, tools: readonly HostToolDef[], version = '1.0.0'): (message: JsonRpc, ctx?: CallContext) => Promise<JsonRpc | undefined> {
  const instructions = tools.flatMap((t) => (t.instructions ? [t.instructions] : [])).join('\n\n');
  return async (m, ctx) => {
    if (!m || typeof m !== 'object' || typeof m.method !== 'string') return undefined; // a response or junk: nothing to answer
    const id = m.id;
    if (id === undefined || id === null) return undefined; // notification
    const ok = (result: unknown): JsonRpc => ({ jsonrpc: '2.0', id, result });
    const err = (code: number, message: string): JsonRpc => ({ jsonrpc: '2.0', id, error: { code, message } });
    switch (m.method) {
      case 'initialize':
        return ok(handshake(m, name, version, instructions));
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: tools.map(({ name: n, description, inputSchema }) => ({ name: n, description, inputSchema })) });
      case 'tools/call': {
        const wanted = m.params?.name;
        const tool = tools.find((t) => t.name === wanted);
        if (!tool) return err(-32602, `unknown tool ${JSON.stringify(wanted ?? null)}`);
        const raw = m.params?.arguments;
        const args = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
        try {
          const r = await tool.call(args, ctx);
          return ok({ content: [{ type: 'text', text: r.text }], isError: r.isError === true });
        } catch (e) {
          return ok({ content: [{ type: 'text', text: `${tool.name} failed: ${e instanceof Error ? e.message : String(e)}` }], isError: true });
        }
      }
      default:
        return err(-32601, `method not found: ${m.method}`);
    }
  };
}

/**
 * The answer to `initialize`: the client's MCP revision echoed (the CLI's client picks), tools only; `instructions`
 * only where one of the server's tools has some, so a server without such a tool answers as it always did.
 */
function handshake(m: JsonRpc, name: string, version: string, instructions = ''): unknown {
  const pv = m.params?.protocolVersion;
  return { protocolVersion: typeof pv === 'string' && pv ? pv : MCP_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name, version }, ...(instructions ? { instructions } : {}) };
}

/**
 * An in-process server whose functions are somebody else's (shared-tools D3): the handshake answered here,
 * `tools/list` from `functions` (what the tool's server listed: name, description, schema — never its hints), and a
 * `tools/call` handed to `call` with the call's context (what the seam let out, for another node's tool), whose MCP
 * result goes back as it came. `call` answers every failure as a tool error; one that throws anyway is a tool error
 * naming only the error's class, never its message.
 */
export function relayServer(
  name: string,
  functions: () => Promise<readonly McpTool[]>,
  call: (fn: string, args: unknown, ctx?: CallContext) => Promise<McpResult>,
  version = '1.0.0',
): (message: JsonRpc, ctx?: CallContext) => Promise<JsonRpc | undefined> {
  return async (m, ctx) => {
    if (!m || typeof m !== 'object' || typeof m.method !== 'string') return undefined;
    const id = m.id;
    if (id === undefined || id === null) return undefined;
    const ok = (result: unknown): JsonRpc => ({ jsonrpc: '2.0', id, result });
    switch (m.method) {
      case 'initialize':
        return ok(handshake(m, name, version));
      case 'ping':
        return ok({});
      case 'tools/list':
        // MCP asks every tool for an input schema; a server that gave none takes any object.
        return ok({ tools: (await functions()).map((f) => ({ name: f.name, ...(f.description !== undefined ? { description: f.description } : {}), inputSchema: f.inputSchema ?? { type: 'object' } })) });
      case 'tools/call': {
        const fn = m.params?.name;
        if (typeof fn !== 'string' || !fn) return { jsonrpc: '2.0', id, error: { code: -32602, message: 'tools/call names no function' } };
        try {
          return ok(await call(fn, m.params?.arguments ?? {}, ctx));
        } catch (e) {
          const cls = e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error';
          return ok({ content: [{ type: 'text', text: `${name}: the call failed (${cls})` }], isError: true });
        }
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${m.method}` } };
    }
  };
}

// ── the per-call seam and the approval (OpenSpec session-authority D6, D7) ────────────────────────────

/**
 * What the seam answers for one tools/call: let it through — for another node's tool with what goes out (`sent`),
 * and `answered` shown the route's answer once it came — or the reason the agent reads instead.
 */
export type CallVerdict = { ok: true; sent?: SentCall; answered?: (answer: JsonRpc | undefined) => void } | { ok: false; why: string };

/**
 * The route with every tools/call put to `check` first (session-authority D6), shown the function and the
 * arguments the call carries: a refusal is answered as a tool error naming the reason, and the route never sees the
 * call; a call let through reaches the route as the very message the check was shown. The handshake, the list and
 * everything else pass untouched, as do the route's name, timeout and marks. A `tools/call` that is no request (no
 * id, or a null one) and anything that is no JSON object never reach the route: a call is a request, the session
 * acknowledges a notification itself, and a route that ran such a "call" would run it unchecked (the agent can write
 * one into the process's output inside its sandbox).
 */
export function checkedRoute(route: HostServerRoute, check: (fn: string, args: unknown) => Promise<CallVerdict> | CallVerdict): HostServerRoute {
  return {
    ...route,
    handle: async (m, ctx) => {
      if (!m || typeof m !== 'object' || Array.isArray(m)) return undefined;
      if (m.method !== 'tools/call') return route.handle(m, ctx);
      if (m.id === undefined || m.id === null) return undefined;
      const fn = m.params?.name;
      const v = await check(typeof fn === 'string' ? fn : '', m.params?.arguments ?? {});
      if (!v.ok) return { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: v.why }], isError: true } };
      const answer = await route.handle(m, v.sent ? { ...ctx, sent: v.sent } : ctx);
      v.answered?.(answer);
      return answer;
    },
  };
}

// ── the agent's one tool to propose a change of the configuration (OpenSpec chat-write-path D9, D18, D19) ──────────

export const PROPOSE_CHANGE = 'propose_change';

/**
 * What makes a proposal of the agent's call (src/chat/core/changecommands.ts `agentProposals`): the call's words as
 * the agent wrote them, judged there, and the session that made it, which names the project unless the call names
 * another and whose conversation the card waits in. The answer is what the agent reads. Nothing is ever applied.
 */
export type Propose = (caller: HostCaller, args: Record<string, unknown>) => Promise<ToolResult>;

const TOOL_ENTRY = { type: 'string', description: "A tool as a project's `tools` write it: `<name>`, this node's own, or `<node>/<name>`, one that node opens to the project's organisation." };

/**
 * What the agent is told when its session opens, where it has the tool: a person asks for a project or a tool in
 * their own words, and neither is a file of the repository the agent works in, so without this it looks there.
 */
export const PROPOSE_INSTRUCTIONS =
  'When a connected MCP lacks a function, you may report the missing method once with `propose_change` and `need`. Give only a short goal, without conversation text, customer data or secrets. This records a suggestion only. ' +
  'Projects, the tools plugged into them and the nodes that hold them are the configuration of the bot this session runs in (a node), not files of a repository. ' +
  'When this project lacks a tool, or one of its tools should go, call this server\'s `propose_change`: nothing in the sandbox can make such a change, and the call only puts a card before the node\'s operators, who apply it or not. ' +
  'A change beyond this project (another project, a project to add, on this node or on another) is proposed the same way only where the node\'s operators let this project propose it; where they do not, the call says so and what would let it.';

/**
 * `propose_change` on `host` (D9): feedback about a missing method goes to the operator console.
 * A configuration edit always waits in this conversation for a person who may make the
 * change to press Apply, even when the person who spoke could make it. The router gives it to a session only where
 * the installation lets the bot write its configuration, and never in a shadow conversation.
 */
export function proposeChangeTool(caller: HostCaller, propose: Propose): HostToolDef {
  return {
    name: PROPOSE_CHANGE,
    description:
      "Propose a change of this node's configuration: a tool plugged into a project or taken out of it, a project's last change undone, a new tool of this node defined with its plug, or a project added. " +
      "Configuration edits wait for a person to press Apply. A missing method on an existing tool can be reported with need. It goes to the local operators without a change or an approval. " +
      "A change of this session's own project is always proposed; one beyond it only where a rule of the node lets this project's sessions change that thing. " +
      'Give exactly one of `plug`, `unplug`, `undo`, `define`, `add` or `need`. The project is this session\'s own unless `project` names another of this node (`<slug>`) or a member node\'s (`<node>/<slug>`). ' +
      'An add names its own project in `add`: for a project on ANOTHER node give `add.node`, or it is added to this node.',
    instructions: PROPOSE_INSTRUCTIONS,
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: "Another project than this session's own: `<slug>` on this node, `<node>/<slug>` on a member node. Not with `add`." },
        plug: TOOL_ENTRY,
        unplug: TOOL_ENTRY,
        goal: { type: 'string', maxLength: 240, description: 'Optional one-line purpose for the local operators. Omit private details, pasted messages and credentials.' },
        need: {
          type: 'object', additionalProperties: false, required: ['tool', 'method'],
          description: 'A missing method on a connected tool of this project, including host and sources when served. Records a suggestion without a change or an approval. Do not combine with project or an edit.',
          properties: { tool: TOOL_ENTRY, method: { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,100}$' } },
        },
        undo: { type: 'boolean', description: "true: the project's last change undone (its tools as they were before it)." },
        define: {
          type: 'object',
          description: "A new tool of this node, plugged into the project: {\"name\", \"url\": its https address, \"headers\"}. A credential is named `${secret:NAME}` in a header, never written: its value is put on this machine with `aven secret set <tool> <NAME>`. Never for another node's project.",
        },
        add: {
          type: 'object',
          description: 'A project to add. It is added to THIS node unless `node` names the member node that will hold it. Nothing is built until its first conversation.',
          properties: {
            node: { type: 'string', description: 'The member node that will hold the project, by its name (when the person asks for a project "on <node>"). Absent: this node.' },
            slug: { type: 'string', description: '1 to 63 of a-z, 0-9 and -, the first a letter or a digit.' },
            organisation: { type: 'string', description: 'The organisation whose context holds it; absent: a local project.' },
            repos: { type: 'array', items: { type: 'string' }, description: '`<owner>/<name>` or `bitbucket.org/<workspace>/<name>`, the primary one first.' },
            plug: { type: 'array', items: TOOL_ENTRY, description: 'The tools it plugs in.' },
          },
          required: ['slug', 'repos'],
        },
      },
    },
    call: (args) => propose(caller, args),
  };
}

/** How long a risky call waits for its approval; a risky tool's server gets as much more CLI timeout. */
export const APPROVAL_MS = 10 * 60_000;
/** The approval's two answers, in this order: the button pressed is the option's index. */
export const APPROVE = 'Approve';
export const REFUSE = 'Refuse';
/**
 * The longest approval question shown: the `question` view puts it in one Slack section (3000 characters at most,
 * the strictest of the three drivers) with its header and options. Past it the call is refused, never approved unseen.
 */
export const APPROVAL_TEXT_MAX = 2800;

// Inside a JSON string, what one of the chats would not show as the text it is:
//   • markup in one of their dialects: Slack's `<…|…>` links, mentions and `&` entities; the code span's backtick;
//     bold, italic and strike-through (`*`, `_`, `~`); and the Markdown link `[text](url)`, which a Teams Adaptive
//     Card renders as its text alone — its TextBlock has no code span to keep the arguments out of the markup;
//   • a backslash before a quote or a backslash, JSON's own `\"` and `\\`: Markdown reads it as an escape and drops it;
//   • what moves or hides text, or shows as a plain space: the controls (JSON escapes C0, not C1), the format
//     characters (bidi controls, zero-width ones, the soft hyphen, the tag characters), private-use and unassigned
//     code points, the line and paragraph separators, every space but the ASCII one, the variation selectors and the
//     Hangul fillers.
// Outside its strings JSON has none of them, and no line start: only `{}[],:`, numbers and its three words.
const UNSHOWN = /\\["\\]|[<>&`*_~()[\]]|[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|[^\P{Zs} ]|[\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u115F\u1160\u3164\uFFA0]/gu;
/** A JSON string literal: its quotes, and characters or escapes between them. */
const JSON_STRING = /"(?:[^"\\]|\\.)*"/g;
/** Each UTF-16 unit of `s` as a JSON escape: what it means inside a JSON string is `s` itself. */
const escaped = (s: string): string => Array.from({ length: s.length }, (_, i) => `\\u${s.charCodeAt(i).toString(16).padStart(4, '0')}`).join('');

/**
 * A value as the JSON a call sends, each UNSHOWN character of its strings (keys included) written as its JSON
 * escape: the same value — `JSON.parse` gives it back —, which no chat renders as anything but its text.
 */
export const shownJson = (x: unknown): string =>
  (JSON.stringify(x) ?? 'null').replace(JSON_STRING, (s) => `"${s.slice(1, -1).replace(UNSHOWN, (c) => escaped(c.length === 2 && c[0] === '\\' ? c[1]! : c))}"`);

/**
 * The approval a risky call waits for, as the `question` view shows it on every driver (session-authority D7): the
 * tool, the function and the arguments exactly as they will be sent, and *Approve* or *Refuse*. Undefined when the
 * text would not fit the view whole: such a call is refused and nobody is asked.
 */
export function approvalQuestion(tool: string, fn: string, args: unknown): AskQuestion | undefined {
  const question = `The agent calls \`${tool}\`, which waits for an approval: function \`${shownJson(fn)}\` with the arguments \`${shownJson(args)}\`, sent exactly as shown`;
  if (question.length > APPROVAL_TEXT_MAX) return undefined;
  return { question, header: 'Risky call', multiSelect: false, options: [{ label: APPROVE, description: 'send this call' }, { label: REFUSE, description: 'the agent is told it was not approved' }] };
}
