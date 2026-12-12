// A call of another node's tool (OpenSpec `shared-tools`, tasks 4.1 to 4.4; design D8 to D12): both ends of the `call`
// ask the link carries between member nodes, and the one record line each node writes for it.
//
// THE CALLING SIDE (`call`, the call half of toolserve.ts' `RemoteTools`). The session's node checks first, and only
// what it can (the model's `hostAllows`): the turn's seam (turn.ts `checkCall`) asks `authority.sessionAsk` — whoever
// spoke may write into the session, the tool is plugged into its project, a call the kept answer marks risky has its
// approval — and hands down the ask it gives, in the session owner's name, with the organisation of the session's
// project (`SentCall`). Whether the call is allowed is the HOLDER's to say: the thing is not here, and neither are its
// rules. So `call` sends that ask as it is, ONE `call` ask through the link (D8: `input: {function, arguments}`, the
// session, the owner, the speaker, the approver), in that organisation, and waits until its deadline. The link carries
// the owner's own proof where they are signed in here, and otherwise names them as this node does beside a proof of the
// node's (D5: then a `nodes:` or a `project:` rule can cover the ask, a group's cannot). It is never sent twice and
// never cancelled: Claude Code's `notifications/cancelled` never reaches a call (hosttools.ts' relay answers no
// notification), so a sent call runs to its answer, which is then dropped. A call that comes with no checked ask (a
// door that checked nothing) is refused here, and nothing is sent.
//
// WHAT THE AGENT READS (D10): the holder's result unchanged, or a tool error naming ONE reason, the same words for the
// same reason wherever it stopped — the holder's refusal, the link's, a deadline. One result is changed: a text that
// opens with `not reachable yet:` is the seam's sign of a call that never left, for which it writes its own refused
// line (turn.ts `checkCall`), so a holder's result that opens so reads with the holder's name in front — a call that
// was sent keeps its one line, whatever another node answers. A missing tool and a missing rule
// read alike (`not allowed`); the holder's own sentence is never added. Where the holder refused and the session's
// owner has no sign-in in the organisation on THIS node, the text adds that signing in could help: a fact of this node
// alone, which it knows without asking anyone. On `refused: not approved` the holder holds the tool risky though the
// kept answer did not say so (*Marked risky since*): this node asks the holder again what it opens (`reask`, the
// catalogue's), so that the next call waits for an approval at the seam; this piece asks nobody for an approval.
//
// A RESTART (*A restart*). A restarted bot reattaches to the running session and serves a call the old bot never
// answered again, through the same seam (claudeSession.ts `McpCallBook`). One that the old bot had already sent must not
// go a second time: before each send, its key is written to a small journal, and taken out once the outcome is in. The
// key is the CLI's request id of the call, which the call served again carries again (hosttools.ts `CallContext`); where
// the route passes none on, a digest of the tool, the function and the arguments, as McpCallBook pairs a call with its
// tool_use — not of the session, which a recovered turn may name otherwise (a routine's run by its thread). No content
// either way. What a new process finds there was in flight when the old one stopped: a call with that key is
// answered `outcome unknown; not sent again`, once per entry. An entry lasts until the session stops waiting for it
// (the deadline and the CLI's ten seconds, D8); nothing is read or written until a call of another node's tool is made.
//
// THE HOLDER'S SIDE (`handler`, registered on the link as what acts on a `call tool` ask). The link has run the
// receiver's order before it — step 7 is the check, `authority.proving(proven, from).check(ask, 'link')`: who may call
// `tool:<name>` — and writes the holder's ONE record line after it, refused with the handler's sentence when it refuses:
// the handler never decides or records. What is left is the tool itself: one the node no longer has is `not allowed`
// (as a missing rule); a risky one called by an ask that names no approver is `not approved` (the check lets it through
// on purpose, so that the answer can say so, D11); then the node's own tool runs with its own credential
// (nodetools.ts), under a limit five seconds before the ask's deadline, and a server's error or that limit is a tool
// error, which the answer carries as `ok`; a project's memory is read in-process (brain/memorytool.ts). A credential
// this node cannot resolve now is a tool error that names nothing of it: the environment's names, the secret's hint and
// the token endpoint are this node's configuration, told in its own log, not to another node's agent. A result over the
// link's 256 KiB the link answers `too large`, and records done by the rule that allowed it: the tool ran.
//
// THE RECORD (D12, 4.4): the calling node's line is `session-authority`'s for the ask it sent — `via: session`, the
// session, the owner, the speaker, the approver — written once the answer, or `no answer`, is in: done on the holder's
// word (`by: node:<holder>`, record.ts' `Outcome`: the holder's own line names the rule), or refused with the reason.
// The holder's line is the link's (`via: link`, the speaker and the approver the ask named, the rule). The record's
// line builder copies an ask's fields alone, so neither line holds the function's arguments or its result.
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Authority } from './authority.js';
import { callMemory } from './brain/memorytool.js';
import { NOT_REACHABLE, type SentCall } from './hosttools.js';
import { log } from './log.js';
import { toolError, type ToolResult } from './mcpprobe.js';
import { DO_MS } from './messaging/link.js';
import { Refused, type NodeLink, type Sent } from './messaging/nodelink.js';
import { formatNodeThing } from './messaging/protocol.js';
import { severalText } from './org/chat.js';
import type { Proven } from './org/proof.js';
import { callNodeTool, nodeToolsOf, type NodeToolDeps } from './nodetools.js';
import type { ProjectsRegistry } from './projects.js';
import type { Ask } from './rules.js';
import type { RemoteTools } from './toolserve.js';

// ── what the agent reads (D10) ──────────────────────────────────────────────────────────────────────────

/** The reasons a call that brought no result reads (D10); `not plugged in` is the seam's, which sends nothing. */
export const NOT_APPROVED = 'not approved';
export const NOT_ALLOWED = 'not allowed';
export const NOT_A_MEMBER = 'not a member';
export const NO_ANSWER = 'no answer';
export const TOO_LARGE = 'too large';
export const OUTCOME_UNKNOWN = 'outcome unknown; not sent again';
/** The holder's tool error, carried as `ok`, for a tool whose credential it cannot resolve now: nothing of it said. */
export const CANNOT_BE_CALLED = 'the tool cannot be called on its holder now';
/** Every sign-in of this node in the organisation ended: nothing was sent. */
export const signInEnded = (org: string): string => `this node's sign-in in \`${org}\` has ended`;
/**
 * `not allowed`, and that signing in could help (D10, D18): in a chat, `/aven login <org>`; for a person's own
 * client's session, `aven login <org>` at the node's command line, the only sign-in that counts for it.
 */
export const notSignedIn = (owner: string, org: string, where: 'chat' | 'command line'): string =>
  `${NOT_ALLOWED}; \`${owner}\` is not signed in to \`${org}\` on this node: ${where === 'chat' ? `\`/aven login ${org}\`` : `\`aven login ${org}\` at the node's command line`}`;

/**
 * The reason a call reads when no result came, from what the link said (D10); undefined for a result. `org` is the
 * organisation the ask was made in. Nothing sent for want of a member node there, or of an organisation, is `not a
 * member`; the hub's rejection is `no answer` (none can come); a thing of this node never goes, and reads as a refusal.
 */
export function reasonOf(s: Sent, org: string): string | undefined {
  if ('ok' in s) return undefined;
  if ('here' in s) return NOT_ALLOWED;
  if ('rejected' in s) return NO_ANSWER;
  if ('unsent' in s) {
    if (s.unsent === 'signed out') return signInEnded(org);
    if (s.unsent === 'too large') return TOO_LARGE;
    if (s.unsent === 'no answer') return NO_ANSWER;
    return NOT_A_MEMBER;
  }
  if (s.ended === 'refused: not approved') return NOT_APPROVED;
  if (s.ended === 'refused: too large') return TOO_LARGE;
  if (s.ended === 'refused: not allowed') return NOT_ALLOWED;
  return s.ended === 'not a member' ? NOT_A_MEMBER : NO_ANSWER;
}

const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/**
 * The holder's result as the agent reads it: an MCP tool result unchanged (`content`, `isError`), or a tool error saying
 * it is none. A first text that opens with `not reachable yet:` gets the holder's name in front: the seam reads that
 * opening as a call that never left and records it so (turn.ts `checkCall`), and this call was sent.
 */
export function resultOf(x: unknown, holder: string): ToolResult {
  if (!obj(x) || !Array.isArray(x.content)) return toolError(`the answer of \`${holder}\` is not a tool result`);
  const r = x as ToolResult;
  const first: unknown = r.content[0];
  return obj(first) && typeof first.text === 'string' && first.text.startsWith(`${NOT_REACHABLE}:`)
    ? { ...r, content: [{ ...first, text: `${holder}: ${first.text}` }, ...r.content.slice(1)] }
    : r;
}

// ── the calls in flight, across a restart ─────────────────────────────────────────────────────────────────

/** The CLI waits for a plugged tool's call the deadline and ten seconds (D8, hostrouter.ts' `TOOL_TIMEOUT_MS`): after that it has answered the call itself. */
const CLI_WAITS_MS = 10_000;

/** One call sent and not answered yet: its key (a digest, no content) and until when the session may still wait for it. */
interface Out {
  key: string;
  until: number;
}

/**
 * A call's key where the route passes no request id on: the tool, the function and the arguments, as McpCallBook pairs
 * a call served again. Not the session: the turn a restart recovers may name it otherwise (a routine's run by its thread).
 */
const keyOf = (node: string, name: string, fn: string, args: unknown): string =>
  createHash('sha256').update(JSON.stringify([node, name, fn, args ?? {}])).digest('hex').slice(0, 32);

/**
 * What the seam hands down (hosttools.ts `SentCall`), and the CLI's request id of the call where the route passes it on
 * (`CallContext.requestId`): the same when a restarted bot serves the call again, so it is the key of choice.
 */
export type CarriedCall = SentCall;

/**
 * The journal of the calls this process sent and waits on, and of those the previous process left (read on first use,
 * so a node that never calls another node's tool reads and writes nothing). Written whole, through a rename; a write
 * that fails is told and the call goes on: the record keeps the call either way.
 */
function journal(path: string, clock: () => number) {
  let left: Out[] | undefined;
  const flying: Out[] = [];
  const valid = (o: unknown): o is Out => obj(o) && typeof o.key === 'string' && typeof o.until === 'number';
  const leftover = (): Out[] => {
    if (left) return left;
    let read: unknown = [];
    try {
      read = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      /* none yet, or unreadable: nothing was left */
    }
    const now = clock();
    return (left = (Array.isArray(read) ? read : []).filter((o): o is Out => valid(o) && o.until > now));
  };
  const write = (): void => {
    const now = clock();
    left = leftover().filter((o) => o.until > now);
    try {
      writeFileSync(`${path}.tmp`, JSON.stringify([...left, ...flying]));
      renameSync(`${path}.tmp`, path);
    } catch (e) {
      log.error(`calls: the journal of calls in flight could not be written (${(e as NodeJS.ErrnoException).code ?? 'error'}): a restart now may send one of them again`);
    }
  };
  return {
    /** A call the previous process sent and never heard back about: taken, once. */
    left(key: string): boolean {
      const i = leftover().findIndex((o) => o.key === key && o.until > clock());
      if (i < 0) return false;
      left!.splice(i, 1);
      write();
      return true;
    },
    sent(o: Out): void {
      leftover();
      flying.push(o);
      write();
    },
    settled(o: Out): void {
      const i = flying.indexOf(o);
      if (i >= 0) flying.splice(i, 1);
      write();
    },
  };
}

// ── both sides ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * What acts on a `call tool` ask from another node: nodelink.ts' `AskHandler`, with the ask's own deadline as the link
 * hands it over (link.ts `Seams.act`); none given, the limit counts two minutes from receipt.
 */
export type CallHandler = (ask: Ask, authority: Authority, proven: Proven, input?: unknown, deadline?: number) => Promise<ToolResult>;

export interface RemoteCallsDeps {
  /** The node's link (`createNodeLink`): it seals the ask to the member node, sends it once and waits until the deadline. */
  link: Pick<NodeLink, 'send'>;
  /** This node's authority: the calling side writes its one line with `record`. */
  authority: Pick<Authority, 'record'>;
  /** The registry in force, read at each call: the holder's own tools and its projects' memories. */
  registry: () => Pick<ProjectsRegistry, 'tools' | 'projects'>;
  /** What the node's own tools' credentials are resolved from (nodetools.ts): the holder runs its tool with them. */
  credentials: NodeToolDeps;
  /** Whether `person` has a sign-in of their own in force in the organisation `org` (by name) on this node: the proof their asks carry. */
  signedIn: (person: string, org: string) => boolean;
  /** Where the machine's own chat acts for nobody because several accounts are signed in (organisation-membership D13): those accounts. */
  several?: (person: string, org: string) => string[];
  /**
   * For a person's own client's session (an owner `mcp:<e-mail>`): whether `aven login <org>` at the node's command line
   * could help — the people's endpoint listens on loopback and no sign-in made there is in force (D18). Absent: never.
   */
  commandLine?: (org: string) => boolean;
  /** Ask `node` again what it opens in `org` (by name): the catalogue's, after `refused: not approved`. */
  reask?: (node: string, org: string) => void;
  /** The journal of the calls in flight (`calls.json` in the installation directory). */
  journal: string;
  clock?: () => number;
}

export interface RemoteCalls {
  /** The calling side: toolserve.ts' `RemoteTools.call`. */
  call: RemoteTools['call'];
  /** The holder's side: what acts on a `call tool` ask the link let through (`link.onAsk('call tool', handler)`). */
  handler: CallHandler;
}

/** Five seconds before the ask's deadline the holder stops waiting for its tool (D9). */
const BEFORE_DEADLINE_MS = 5_000;

export function createRemoteCalls(deps: RemoteCallsDeps): RemoteCalls {
  const clock = deps.clock ?? Date.now;
  const calls = journal(deps.journal, clock);

  /** D10's hint, on this node's facts alone: where signing in could help the session's owner, and how. */
  const hint = (owner: string | undefined, org: string): string | undefined => {
    if (!owner || !org) return undefined; // a routine's session: nobody to sign in
    if (owner.startsWith('mcp:')) return deps.commandLine?.(org) ? notSignedIn(owner, org, 'command line') : undefined;
    if (deps.signedIn(owner, org)) return undefined;
    const many = deps.several?.(owner, org) ?? [];
    return many.length > 1 ? `${NOT_ALLOWED}; ${severalText(org, many, '/aven')}` : notSignedIn(owner, org, 'chat');
  };

  return {
    async call(node, name, fn, args, _limit, _project, sent?: CarriedCall) {
      // A door that checked nothing: nothing is sent, and there is no ask to record.
      if (!sent) return toolError(NOT_ALLOWED);
      const { ask, org } = sent;
      const fail = (why: string, text = why): ToolResult => {
        deps.authority.record(ask, { ok: false }, 'session', why);
        return toolError(text);
      };
      const key = sent.requestId ?? keyOf(node, name, fn, args);
      if (calls.left(key)) return fail(OUTCOME_UNKNOWN);
      const deadline = clock() + DO_MS;
      const out: Out = { key, until: deadline + CLI_WAITS_MS };
      calls.sent(out);
      let s: Sent;
      try {
        s = await deps.link.send(
          node,
          {
            act: 'call', on: formatNodeThing({ kind: 'tool', name, node }), deadline,
            ...(ask.session ? { session: { id: ask.session.id, project: ask.session.project } } : {}),
            input: { function: fn, arguments: args },
            ...(ask.speaker ? { speaker: ask.speaker } : {}),
            ...(ask.approver ? { approver: ask.approver } : {}),
          },
          { org, ...(ask.person ? { person: ask.person } : {}) },
        );
      } catch {
        s = { ended: 'no answer' }; // the link resolves by contract; should it throw, the call still ends in one line
      } finally {
        calls.settled(out);
      }
      if ('ok' in s) {
        deps.authority.record(ask, { ok: true, by: `node:${node}` }, 'session');
        return resultOf(s.result, node);
      }
      const reason = reasonOf(s, org) ?? NO_ANSWER;
      if (reason === NOT_APPROVED) deps.reask?.(node, org);
      return fail(reason, reason === NOT_ALLOWED ? (hint(ask.person, org) ?? reason) : reason);
    },

    async handler(ask, _authority, _proven, input, deadline) {
      const start = clock();
      if (!obj(input) || typeof input.function !== 'string' || input.function === '') {
        throw new Refused('not allowed', 'a call carries the function it calls and its arguments: `{ "function", "arguments" }`');
      }
      const fn = input.function;
      const args = input.arguments ?? {};
      // A tool the node no longer has reads as one the asker may not call (D10).
      const tool = nodeToolsOf(deps.registry()).find((t) => t.name === ask.on.name);
      if (!tool) throw new Refused('not allowed');
      if (tool.risky && !ask.approver) throw new Refused('not approved');
      const limit = Math.max(1, (deadline ?? start + DO_MS) - BEFORE_DEADLINE_MS - clock());
      if (tool.kind === 'memory') return callMemory(tool.slug, fn, args);
      const result = await callNodeTool(tool.tool, fn, args, limit, deps.credentials);
      // A credential this node cannot resolve now (nodetools.ts `toolCredentials`): its reason names this node's
      // configuration — the environment's names, the secret's hint, the token endpoint — and stays in this node's log.
      const first: unknown = result.isError ? result.content[0] : undefined;
      if (obj(first) && typeof first.text === 'string' && first.text.startsWith(`tool "${tool.name}" cannot be called:`)) {
        log.warn(`calls: a call from ${ask.from}: ${first.text}`);
        return toolError(CANNOT_BE_CALLED);
      }
      return result; // over the link's 256 KiB, the link answers `too large` and records the call done: it ran
    },
  };
}
