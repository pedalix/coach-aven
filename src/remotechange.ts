// A change of the configuration asked from another node (OpenSpec `chat-write-path`, tasks 6.2 and 6.4, and the
// link's half of 6.3 and 6.5; design D11, D15, D17, D19): both ends of the `change` asks the link carries between
// member nodes. Built only where CONFIG_WRITES is in force, over the node's link (RULES=1); nothing calls it otherwise.
//
// THE SENDING SIDE (`createRemoteChanges`) fills the chat's one seam for another node's project (`RemoteChanges`):
// a typed verb for `project:<node>/<slug>`, an Apply of a proposal that another node decides, an add on a member
// node. Each is ONE `change` ask over the link, the asker's own: a person's ask, never a session's, so the link sends
// it only while that person is signed in on this node, in the organisation the ask is made in (an add's own, else
// the one the person shares with the other node), and otherwise answers to sign in and sends nothing. The answer is
// awaited until the ask's deadline (`no answer` after it) and one envelope is never sent twice: both are the link's.
// One ask is not sent twice either: the same ask handed over again while it waits (a second press of Apply) sends
// nothing, for the other node would make the change twice (an undo, redone); once answered, an applied proposal is
// the chat's to close. Nothing of the other node's project is read here (D19): what travels is the edit alone, and
// the other node's `fits` has the last word. This node writes its one record line for each ask it sent, with the
// other node's answer, `refused` with the sentence for none by the deadline (the record's line for an ask
// unanswered, authority.ts `record`): the other node decided, so the line has no rule that allowed it, as a call's
// line on the calling node (`shared-tools`). Its id is the ask's here; the other node's line has the envelope's.
//
// ON THE WIRE (D11) a plug, an unplug and an undo are the kernel's edits on `project:<node>/<slug>` (`addTool`,
// `removeTool`, `undoLast`); the undo of an add, too, travels as the project's undo, for the deciding node routes an
// undo by its own history (changeconfig.ts). An add has no kernel edit: it is a `change` of `node:<node>` with the
// project in the ask's input. A definition never travels: a tool is defined on the machine that will hold its
// credential (D3).
//
// THE RECEIVING SIDE (`receiveChanges`) is what acts on a `change project` or `change node` ask the link let through.
// The link has run steps 1 to 7 of the receiver's order before it (step 7: the authority, as THAT ask's proof shows
// it, says who may change the thing) and writes this node's one record line after it. Two things the check does not
// say are refused first, with no sentence. The ask must be the person's own, the one its proof proves (D19: Apply is
// the presser's own asks, and an agent never applies), for a rule that binds no person (`nodes:<org>`, `from`) lets
// an ask through whatever person or session it names. THE NODE'S WORD (`node-word-changes`): in an organisation that
// names no identity provider nobody can be proven, so a person's ask there counts for the node that sent it, as a
// conversation's does (node-chat): the kernel covers it by a rule that names nodes and by no other (`covers`: a
// local rule, the owner and the operator are this node's own; a member and a group need a proof), and the person it
// names is that node's word for who asked, kept in the record. Still never a session's.
// And a project this node does not have is refused as Harbor's is,
// by the rules (D17, `organisationsDoNotMix`): under a rule on the whole node a missing project passes the check, and
// its misfit sentence would tell an asker in Bluefin's name which projects of Harbor's exist here. What is left is
// whether the edit fits, and the write: `change` (createChange), with `via: link` and the authority the handler was
// given, which asks each holder a plug names and checks every ask it makes itself (an undo routed to the node is a
// change of the node, which the link's check of the project did not cover), and writes no record line of its own
// for the link. Its refusal goes back as `not allowed`: with its one sentence when the change did not fit (already
// plugged in, the slug not available here, changed since: the misfit, written for an asker from afar, D15), and with
// none when the rules refused it, as the link says every refusal by the rules (D11). An add lands only in the
// organisation the ask is made in (`fits`, the model's `reaches` applied to the edit): one that names no context is
// put there (`inAsksOrganisation`), never in this node's own organisation unless the ask is made in it, nor in none.
//
// A GAP the link's record leaves, outside this file: the line the link writes is on the thing it checked, with that
// check's rule. For the undo of an add from afar that is `project:<node>/<slug>`, while the history line is on `node`
// (changeConfig routed it there, and checked the node with the same authority): the record does not say it was a
// change of the node, and its `by` names the rule the project's check matched. Closing it needs nodelink.ts to let a
// handler's result name the thing and the verdict it acted on.
import type { Authority } from './authority.js';
import type { Change, ConfigAsk, RemoteChanges } from './changeconfig.js';
import type { AddProject, ConfigEdit, HistoryLine } from './changes.js';
import { Refused, type AskHandler, type NodeLink, type Sent } from './messaging/nodelink.js';
import { formatNodeThing, parseNodeThing, type WireEdit } from './messaging/protocol.js';
import type { ProjectsRegistry } from './projects.js';
import { recordLine, type RecordLog, type Via } from './record.js';
import { formatThing, type Ask, type Thing } from './rules.js';
import { secretValue } from './secrets.js';

type Env = Record<string, string | undefined>;

/** The one sentence a definition from afar gets, on either side (D3). */
export const DEFINED_HERE = 'a tool is defined only by an ask made on the node that will hold its credential, by a person there';

const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** An add as it is written and travels: the four fields an add has, and nothing else a caller put beside them. */
const addOf = (a: Record<string, unknown>): AddProject =>
  ({ slug: a.slug, ...(a.organisation !== undefined ? { organisation: a.organisation } : {}), repos: a.repos, ...(a.plug !== undefined ? { plug: a.plug } : {}) }) as AddProject;

/** What one change carries to node `node`: its thing there, and the kernel's edit or the project to add. */
export type WireChange = { on: string; edit?: WireEdit; input?: { add: AddProject } };

/**
 * The ask's change as the link carries it to `node` (see the head of this file), or why it is not one to send. The
 * project is the one the ask is on, or for the undo of an add the one the edit names; a project named with another
 * node is no project of `node`.
 */
export function wireOf(node: string, ask: Pick<ConfigAsk, 'on' | 'edit'>): WireChange | { why: string } {
  const e = ask.edit;
  if (ask.on.node !== undefined && ask.on.node !== node) return { why: `\`${formatThing(ask.on)}\` is a thing of \`${ask.on.node}\`, not of \`${node}\`` };
  if ('define' in e) return { why: DEFINED_HERE };
  if ('add' in e) return { on: formatNodeThing({ kind: 'node', name: '', node }), input: { add: addOf(e.add as unknown as Record<string, unknown>) } };
  const slug = 'project' in e ? e.project : ask.on.kind === 'project' ? ask.on.name : undefined;
  if (slug === undefined) return { why: `a project's tools are changed on \`project:${node}/<slug>\`, and \`${formatThing(ask.on)}\` is no project` };
  const on = formatNodeThing({ kind: 'project', name: slug, node });
  if ('plug' in e) return { on, edit: { addTool: `tool:${e.plug}` } };
  if ('unplug' in e) return { on, edit: { removeTool: `tool:${e.unplug}` } };
  return { on, edit: { undoLast: true } };
}

// ── the sending side ─────────────────────────────────────────────────────────────────────────────

export interface RemoteChangesDeps {
  /** The node's link (`createNodeLink`): it proves the person, seals, sends once and awaits the answer until the deadline. */
  link: Pick<NodeLink, 'send'>;
  /** This node's record: one line for each ask it sent. */
  record: Pick<RecordLog, 'write'>;
  /** How the changes this sender carries come in on this node: `chat` for the chat's verbs, an Apply and the agent's proposals; `cli` for the command line's. */
  via: Via;
  clock?: () => number;
}

/** What an asker reads after another node's rules refused their change: whose rule it takes. */
export const rulesDecide = (node: string): string =>
  `: its rules let no such change through. One of \`${node}\`'s operators writes the rule there; where the organisation names no identity provider, a rule for its nodes, as \`allow nodes:<organisation> change node\``;

/** The asker's answer to what the link said, and the outcome this node records (none when nothing was sent). */
function told(node: string, s: Sent): { answer: { ok: true; answer: string } | { ok: false; why: string }; line?: { done: boolean; why?: string } } {
  if ('here' in s) return { answer: { ok: false, why: `\`${node}\` is this node: its changes are made here, not over the link` } };
  if ('unsent' in s) {
    const why = s.unsent === 'signed out' ? `nothing was sent to \`${node}\`: you are not signed in on this node (${s.why})` : `nothing was sent to \`${node}\`: ${s.why}`;
    return { answer: { ok: false, why } };
  }
  const refused = (why: string) => ({ answer: { ok: false as const, why }, line: { done: false, why } });
  if ('rejected' in s) return refused(`the hub did not carry the change to \`${node}\`: ${s.rejected}`);
  if ('ok' in s) {
    const text = obj(s.result) && typeof s.result.text === 'string' ? s.result.text : `Done on \`${node}\`.`;
    return { answer: { ok: true, answer: text }, line: { done: true } };
  }
  if (s.ended === 'no answer') return refused(`no answer from \`${node}\` by the deadline: the change may have been made there or not`);
  if (s.ended === 'not a member') return refused(`\`${node}\` is no member node of the organisation the change was asked in, so its answer is not used`);
  // A refusal by the other node's rules comes with no sentence (D11): the asker also reads who decides, and how;
  // this node's record line keeps the answer as it came.
  const bare = `${s.ended.slice('refused: '.length)} on \`${node}\`${s.why ? `: ${s.why}` : ''}`;
  const byRules = s.ended === 'refused: not allowed' && !s.why;
  return { answer: { ok: false, why: byRules ? bare + rulesDecide(node) : bare }, line: { done: false, why: bare } };
}

/** The chat's seam for another node's project (`RemoteChanges`): one `change` ask over the link, the asker's own. */
export function createRemoteChanges(deps: RemoteChangesDeps): RemoteChanges {
  const clock = deps.clock ?? Date.now;
  /** The ids of the asks on their way: sent, and not answered yet nor past their deadline. */
  const waiting = new Set<string>();
  return {
    async change(node, ask) {
      const w = wireOf(node, ask);
      if ('why' in w) return { ok: false, why: w.why };
      if (waiting.has(ask.id)) return { ok: false, why: `this change is already on its way to \`${node}\`: nothing was sent again` };
      // An add is made in its own organisation's name: in another, the other node would refuse it (`reaches`).
      const org = ask.org || ('add' in ask.edit && typeof ask.edit.add.organisation === 'string' ? ask.edit.add.organisation : undefined);
      waiting.add(ask.id);
      let sent: Sent;
      try {
        sent = await deps.link.send(
          node,
          { act: 'change', on: w.on, ...(w.edit ? { edit: w.edit } : {}), ...(w.input ? { input: w.input } : {}), ...(ask.speaker ? { speaker: ask.speaker } : {}) },
          { ...(org ? { org } : {}), ...(ask.person ? { person: ask.person } : {}) },
        );
      } finally {
        waiting.delete(ask.id);
      }
      const t = told(node, sent);
      if (t.line) {
        const k: Ask = {
          id: ask.id, from: ask.from, ...(org ? { org } : {}), ...(ask.person ? { person: ask.person } : {}), ...(ask.speaker ? { speaker: ask.speaker } : {}),
          act: 'change', on: parseNodeThing(w.on)!,
        };
        // Done on the other node's word: this node's line names that node, whose own record names the rule (record.ts' `Outcome`).
        deps.record.write(recordLine(k, t.line.done ? { ok: true, by: `node:${node}` } : { ok: false }, { via: deps.via, at: clock(), ...(t.line.why ? { why: t.line.why } : {}) }));
      }
      return t.answer;
    },
  };
}

// ── the receiving side ───────────────────────────────────────────────────────────────────────────

export interface ReceiveChangesDeps {
  /** A reviewed installation edit carries its own version and no legacy wire edit. */
  installation?: AskHandler<'change project'>;
  /** The way in every change takes (`createChange`), over this node's store, its facts and the holders' answers. */
  change: Change;
  /** The registry in force: the projects this node has, and the definitions of its own tools, whose unset secrets an answer names. */
  registry: () => Pick<ProjectsRegistry, 'tools' | 'projects'>;
  /** The environment that names the installation directory: where `secrets/` is. */
  env: Env;
  /** Whether the organisation this node holds under that name names an identity provider: where it does, a change is a proven person's. */
  provider(org: string): boolean;
}

/**
 * Whose a change from another node is, or that it is nobody's to make (see the head of this file). With an identity
 * provider: the person the proof proves, and the ask must name them. Without: the asking node's, whoever it names.
 */
export function farAsker(ask: Pick<Ask, 'person' | 'session'>, proven: { signIn?: { person: string } }, provider: boolean): boolean {
  if (ask.session) return false;
  return provider ? proven.signIn !== undefined && ask.person === proven.signIn.person : proven.signIn === undefined || ask.person === proven.signIn.person;
}

const SECRET_REF = /\$\{secret:([A-Z0-9_]+)\}/g;

/** A tool as a project's `tools` write it: `<name>` for this node's own, `<node>/<name>` for another's. */
const entryOf = (t: Thing): string => (t.node === undefined ? t.name : `${t.node}/${t.name}`);

/** The edit an ask from another node asks for (see the head of this file), or its refusal in words the asker may read. */
function editOf(ask: Ask, input: unknown): ConfigEdit {
  const e = ask.edit;
  if (ask.on.kind === 'project') {
    if (e && 'addTool' in e) return { plug: entryOf(e.addTool) };
    if (e && 'removeTool' in e) return { unplug: entryOf(e.removeTool) };
    if (e && 'undoLast' in e) return { undo: true };
    throw new Refused('not allowed', "from another node a project's configuration changes by a plug, an unplug or an undo of its tools");
  }
  if (e === undefined && obj(input) && Object.keys(input).length === 1 && obj(input.add)) return { add: addOf(input.add) };
  if (obj(input) && 'define' in input) throw new Refused('not allowed', DEFINED_HERE);
  throw new Refused('not allowed', 'from another node a change of the node is a project to add, `{ "add": { "slug", "organisation", "repos", "plug" } }`, and nothing else');
}

/**
 * Registers what acts on a `change project` and a `change node` ask from another node (see the head of this file).
 * What a made change answers is `changeConfig`'s answer, and for each of this node's own tools it plugged in, the
 * secrets its definition names that have no value on this machine: only `aven secret set` run here sets one.
 */
export function receiveChanges(link: Pick<NodeLink, 'onAsk'>, deps: ReceiveChangesDeps): void {
  const isSet = (tool: string, name: string): boolean => {
    try {
      return secretValue(tool, name, deps.env) !== undefined;
    } catch {
      return false;
    }
  };
  /** For each of this node's tools the lines plug in, the sentence for each of its secrets not set here: names, never a value. */
  const unset = (lines: readonly HistoryLine[], here: string): string[] => {
    const plugged = lines.flatMap((l) => ('plug' in l.edit ? [l.edit.plug] : 'add' in l.edit ? (l.edit.add.plug ?? []) : []));
    const out = new Set<string>();
    for (const tool of new Set(plugged)) {
      const headers = (deps.registry().tools ?? []).find((t) => t.name === tool)?.headers ?? {};
      for (const v of Object.values(headers)) {
        for (const m of v.matchAll(SECRET_REF)) if (!isSet(tool, m[1]!)) out.add(`Calls of \`${tool}\` will fail until somebody runs \`aven secret set ${tool} ${m[1]}\` on \`${here}\`.`);
      }
    }
    return [...out];
  };
  const handle: AskHandler<'change project' | 'change node'> = async (ask, authority, proven, input, deadline) => {
    // The person's own ask, as its proof proves them: never a session's, never a person named beside another's proof.
    // Where the organisation has no provider, the asking node's word (the head of this file).
    if (!farAsker(ask, proven, deps.provider(proven.org))) throw new Refused('not allowed');
    // A project this node does not have, refused as one of another organisation is: by the rules, with nothing said.
    if (ask.on.kind === 'project' && !deps.registry().projects.some((p) => p.slug === ask.on.name)) throw new Refused('not allowed');
    if (ask.on.kind === 'project' && deps.installation && obj(input) && 'installation' in input)
      return deps.installation(ask, authority, proven, input, deadline);
    const edit = editOf(ask, input);
    // The check `changeConfig` makes itself: a refusal by it is the rules', and says nothing more than the link's would.
    let byRules = false;
    const view: Pick<Authority, 'check' | 'record'> = {
      check: (a, via) => {
        const v = authority.check(a, via);
        if (!v.ok) byRules = true;
        return v;
      },
      record: (a, v, via, why) => authority.record(a, v, via, why),
    };
    const { act: _, edit: __, ...who } = ask;
    const r = await deps.change([{ ...who, edit }], 'link', view);
    if (!r.ok) throw byRules ? new Refused('not allowed') : new Refused('not allowed', r.why);
    return { text: [r.text, ...unset(r.lines, ask.on.node ?? '')].join('\n') };
  };
  link.onAsk('change project', handle);
  link.onAsk('change node', handle);
}
