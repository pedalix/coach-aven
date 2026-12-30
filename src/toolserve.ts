// A project's plugged tools, served (OpenSpec shared-tools D3, D9, D19): what one entry of a project's `tools` field
// lists, and how its call runs — whatever door the call came through: a session's route (hostrouter.ts), the people's
// endpoint at a project's path. This module alone knows the three kinds of entry:
//   • `<name>` that the registry's `tools` list defines: one of the node's own tools, which the bot calls from its
//     own host with the tool's credential (nodetools.ts `listNodeTool` / `callNodeTool`); the answer comes back
//     redacted there, so no value of the credential reaches a session, a person's client or another node;
//   • `memory-<slug>`: a project's memory, read in-process from the host's copy (brain/memorytool.ts), with no
//     credential;
//   • `<node>/<name>`: another node's tool, through the injected `remote` (the kept catalogue and the call across
//     nodes are another piece's); without it, it lists nothing and every call answers `not reachable yet`.
//
// Nothing here is a session's — no turn, no conversation, no check. Whether a call may run at all is decided before
// `call` by the door's seam (session-authority D6: the speaker, plugged, approved, then the rules), which is also
// where a risky call waits; `risky` here only tells the door which tools those are, from the holder's definition.
// For another node's tool the seam hands over what it let out (`sent`: the ask in the owner's name, its
// organisation), which `call` passes to the carrier untouched: that ask is what goes to the holder.
//
// The functions of the node's own tool are what its server last listed (D3): asked at start and at reload
// (`refresh`, for every defined tool a project plugs in), and while there are none — a session that wants them
// before any listing succeeded asks again. Kept per definition, so a reload's new definitions are asked anew; a
// failed or empty listing is not kept. One listing per definition at a time: two sessions opening at once share it.
import { log } from './log.js';
import { callMemory, MEMORY_FUNCTIONS } from './brain/memorytool.js';
import { MAX_CONTENT } from './messaging/link.js';
import { NOT_REACHABLE, type SentCall } from './hosttools.js';
import { toolError, type McpTool, type ToolResult } from './mcpprobe.js';
import { callNodeTool, listNodeTool, nodeToolsOf, type NodeTool, type NodeToolDeps } from './nodetools.js';
import type { ProjectConfig, ProjectsRegistry } from './projects.js';

/** How long the listing of a node's own tool may take: a session's handshake waits for it. */
export const LIST_MS = 10_000;

/** Another node's tool, `<node>/<name>` (shared-tools D7, D8, D11): the kept catalogue and the call as one ask. */
export interface RemoteTools {
  /** The functions the kept answer lists for the tool; none when nothing is kept. */
  functions(node: string, name: string, project: ProjectConfig): Promise<readonly McpTool[]>;
  /** Whether the kept answer marks the tool risky. */
  risky(node: string, name: string, project: ProjectConfig): boolean;
  /**
   * The call, sent once to its holder: its MCP result, or a tool error naming the reason (D10). `sent` is the ask the
   * session's node checked (absent: a door without one), and the carrier writes that node's record line (4.4).
   */
  call(node: string, name: string, fn: string, args: unknown, limit: number, project: ProjectConfig, sent?: SentCall): Promise<ToolResult>;
}

export interface ToolServerDeps {
  /** The registry in force, read at each use: a reload counts at the next listing or call. */
  registry: () => Pick<ProjectsRegistry, 'tools' | 'projects'>;
  /** What the node's own tools' credentials are resolved from (nodetools.ts). */
  credentials: NodeToolDeps;
  remote?: RemoteTools;
}

interface LastListing {
  at: string;
  functions: readonly McpTool[];
  failed?: true;
}

export interface ToolServer {
  /** Inspection never starts a probe or keeps an upstream error. Only positive listings are reused by sessions. */
  cached?(name: string): LastListing | undefined;
  /** The MCP functions of one entry of the project's `tools` field; none when they cannot be had now. */
  functions(project: ProjectConfig, entry: string): Promise<readonly McpTool[]>;
  /** The MCP functions of one of THIS node's tools, by name, whatever project plugs it: what the node tells a member node that asks what it opens. */
  ownFunctions(name: string): Promise<readonly McpTool[]>;
  /** Whether the entry's holder holds the tool risky: its definition (or the kept answer), never the server's hints. */
  risky(project: ProjectConfig, entry: string): boolean;
  /** One call of one function: always an MCP result, redacted; a failure is a tool error. `sent`: for another node's tool, to its carrier. */
  call(project: ProjectConfig, entry: string, fn: string, args: unknown, limit: number, sent?: SentCall): Promise<ToolResult>;
  /** List the functions of every defined tool a project plugs in, and keep each answer that lists some: at start and after a reload. */
  refresh(): Promise<void>;
}

/** `<node>/<name>` or `<name>`, as a project's `tools` field writes an entry (nodetools.ts `parsePluggedTools`). */
export function entryOf(entry: string): { name: string; node?: string } {
  const slash = entry.indexOf('/');
  return slash > 0 ? { node: entry.slice(0, slash), name: entry.slice(slash + 1) } : { name: entry };
}

/** What a call carries, measured as the link measures it (messaging/link.ts). */
const size = (x: unknown): number => (x === undefined ? 0 : (JSON.stringify(x)?.length ?? 0));

/**
 * The node's own tool, called as its holder runs any call (D9), the link's limits included: an input over 256 KiB is
 * not sent, a result over it does not come back — each `too large`, as from another node.
 */
async function callOwn(tool: NodeTool, fn: string, args: unknown, limit: number, credentials: NodeToolDeps): Promise<ToolResult> {
  if (size(args) > MAX_CONTENT) return toolError(`too large: the arguments are over the ${MAX_CONTENT / 1024} KiB a call may carry`);
  const r = await callNodeTool(tool, fn, args, limit, credentials);
  return size(r) > MAX_CONTENT ? toolError(`too large: the ${fn} result is over the ${MAX_CONTENT / 1024} KiB a result may carry`) : r;
}

/** What a call of another node's tool reads when nothing carries calls between nodes yet: it never left this node. */
export const notReachable = (entry: string): ToolResult =>
  toolError(`${NOT_REACHABLE}: \`${entry}\` is another node's tool, and this node does not call other nodes' tools yet`);

export function createToolServer(d: ToolServerDeps): ToolServer {
  const listed = new WeakMap<NodeTool, LastListing>();
  const listing = new WeakMap<NodeTool, Promise<readonly McpTool[]>>();
  /** The node's own tool or memory an entry names, in the registry in force. */
  const own = (name: string) => nodeToolsOf(d.registry()).find((t) => t.name === name);

  /** What the definition's server lists: the kept answer, or one listing, shared by whoever asks while it runs. */
  function functionsOf(tool: NodeTool): Promise<readonly McpTool[]> {
    const kept = listed.get(tool);
    if (kept?.functions.length) return Promise.resolve(kept.functions);
    const running = listing.get(tool);
    if (running) return running;
    const asked = listNodeTool(tool, LIST_MS, d.credentials)
      .then((r) => {
        const at = new Date().toISOString();
        if (!r.ok) {
          listed.set(tool, { at, functions: [], failed: true });
          log.warn(`tool "${tool.name}": its functions could not be listed (${r.reason}); a session that opens now sees none`);
          return [];
        }
        listed.set(tool, { at, functions: r.functions });
        return r.functions;
      })
      .finally(() => listing.delete(tool));
    listing.set(tool, asked);
    return asked;
  }

  async function ownFunctions(name: string): Promise<readonly McpTool[]> {
    const t = own(name);
    if (!t) return [];
    return t.kind === 'memory' ? MEMORY_FUNCTIONS : functionsOf(t.tool);
  }

  return {
    cached(name) {
      const t = own(name);
      return t?.kind === 'defined' ? listed.get(t.tool) : undefined;
    },
    async functions(project, entry) {
      const { node, name } = entryOf(entry);
      if (node !== undefined) return d.remote ? d.remote.functions(node, name, project) : [];
      return ownFunctions(name);
    },

    ownFunctions,

    risky(project, entry) {
      const { node, name } = entryOf(entry);
      if (node !== undefined) return d.remote?.risky(node, name, project) ?? false;
      return own(name)?.risky === true;
    },

    async call(project, entry, fn, args, limit, sent) {
      const { node, name } = entryOf(entry);
      if (node !== undefined) return d.remote ? d.remote.call(node, name, fn, args, limit, project, sent) : notReachable(entry);
      const t = own(name);
      // A tool the node no longer has reads as one it may not call (D10).
      if (!t) return toolError('not allowed');
      return t.kind === 'memory' ? callMemory(t.slug, fn, args) : callOwn(t.tool, fn, args, limit, d.credentials);
    },

    async refresh() {
      const reg = d.registry();
      const plugged = new Set(reg.projects.flatMap((p) => p.tools ?? []));
      await Promise.all(nodeToolsOf(reg).flatMap((t) => (t.kind === 'defined' && plugged.has(t.name) ? [functionsOf(t.tool)] : [])));
    },
  };
}
