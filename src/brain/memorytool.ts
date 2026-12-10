// A project's memory as a tool of its node (OpenSpec `shared-tools` D19), the part that reads: the two functions of
// `memory-<slug>` over the HOST's copy of the project's records — `memory/<slug>/`, which the mirror commits when a
// turn ends (memjournal.ts), and `brain/<slug>/index.json`, derived from it (store.ts). A route serves it without
// knowing memory: `MEMORY_FUNCTIONS` is what its `tools/list` shows, and `callMemory` answers a `tools/call` with an
// MCP result, as `callNodeTool` (nodetools.ts) answers for a tool the registry defines.
//
// What it reads, and why nothing else:
// - the host's copy, never the sandbox: a turn still running may be half way through a record, and the copy is what
//   the last turn that ended left. A call starts no turn and wakes no sandbox, and nothing here writes.
// - a record's index line as index.json holds it — kind, status, ticket, the host's dates, and its provenance, the
//   counts and dates the host derived from the use log — so another project's agent can judge how far to trust it.
// - never a line of `answers.jsonl` or `uses.jsonl`: the first quotes what people asked in the project's
//   conversations, the second names the conversations and turns that used a record. Another project needs the
//   record and its standing, not who asked what (D19: *Rejected: returning the logged answers too*).
//
// A result over the link's limit, measured as the link measures it, is the tool error `too large`: the answer a
// session on this node gets is the one a session on another node would get, whose link could not carry it.
import { MAX_CONTENT } from '../messaging/link.js';
import { memoryRepoDir, readSnapshotFile } from '../memjournal.js';
import { errorClass, toolError, type McpTool, type ToolResult } from '../mcpprobe.js';
import { readIndex } from './store.js';

const RECORDS = 'records';
const RECORD = 'record';

/** The functions of every `memory-<slug>`: the same for each project, the project being the tool's. */
export const MEMORY_FUNCTIONS: readonly McpTool[] = [
  {
    name: RECORDS,
    description:
      "The project's memory records, as the host copied them when its last turn ended: for each, its file name, kind, " +
      'status, ticket, provenance and when its content last changed. Provenance is how many turns started by a person ' +
      "used the record, when last, and when it was last revised after a person's reply: evidence of attention, not " +
      'verification. Read one with `record`.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: RECORD,
    description:
      "One record of the project's memory, as the host copied it when its last turn ended: its index line (kind, status, " +
      'ticket, when the host first saw it and when its content last changed, provenance) and its text.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: "The record's file name, as `records` lists it (e.g. `refunds.md`)" } },
      required: ['name'],
      additionalProperties: false,
    },
  },
];

const json = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
/** As the link weighs a result (messaging/link.ts' `size`). */
const size = (x: unknown): number => JSON.stringify(x)?.length ?? 0;

async function answer(slug: string, fn: string, args: unknown): Promise<ToolResult> {
  // Absent: the project never wrote a record (or the index is torn, and the next turn rebuilds it).
  const index = await readIndex(slug);
  const lines = index?.records ?? [];
  if (fn === RECORDS) {
    return json(lines.map((r) => ({ name: r.name, kind: r.kind, status: r.status, ticket: r.ticket, provenance: r.provenance, lastChange: r.lastChange })));
  }
  if (fn === RECORD) {
    const name = args && typeof args === 'object' && typeof (args as { name?: unknown }).name === 'string' ? (args as { name: string }).name : '';
    if (!name) return toolError("record: give a record's file name in `name`, as `records` lists it");
    // The index names the records; a name it does not list is no record, whatever file the copy holds.
    const line = lines.find((r) => r.name === name);
    const text = line ? await readSnapshotFile(memoryRepoDir(slug), name) : null;
    if (!line || text === null) return toolError(`no record ${JSON.stringify(name)} in the memory of ${slug}`);
    return json({ index: line, text });
  }
  return toolError(`no function ${JSON.stringify(fn)}: the memory of ${slug} has ${RECORDS} and ${RECORD}`);
}

/**
 * `tools/call` of one of `MEMORY_FUNCTIONS` on project `slug`'s memory. Always a result: a missing record, a
 * function it does not have, a copy that cannot be read and a result over the link's limit are tool errors.
 */
export async function callMemory(slug: string, fn: string, args: unknown): Promise<ToolResult> {
  let result: ToolResult;
  try {
    result = await answer(slug, fn, args);
  } catch (e) {
    return toolError(`the memory of ${slug} could not be read (${errorClass(e)})`);
  }
  return size(result) > MAX_CONTENT ? toolError(`too large: the ${fn} result is over the ${MAX_CONTENT / 1024} KiB a result may carry`) : result;
}
