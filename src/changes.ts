// Changes from the chat (OpenSpec `chat-write-path`, block 6 of docs/architecture.md), the pure part: the edits a
// `change` ask may carry to what this node is made of, their text form, whether one fits, and what applying it
// makes of the configuration. No I/O: the store (the history, the file, the swap) and the one function every way
// in calls are built on top of this.
//
// A PROJECT FROM THE CHAT (D15, D17). `add` writes a project's slug, repositories, organisation and plugs, and no
// other field: the loader's defaults hold the rest, and whatever else the project needs its operators set in the
// files. It is a change of the node, never of a project or a context: an add chooses what the node's credential
// reaches and a sandbox on its credit. What the node knows beyond its file comes in through `FitsContext`: the
// organisations it holds, the slugs `state.json` has a sandbox for, and the organisation an ask from another node
// is made in. An ask from another node is shown nothing of a project of another organisation: a slug it cannot
// take is "not available", and another organisation's project is one the node does not have. Its undo takes the
// project out again only while it is as the add left it and has no sandbox, since what a sandbox holds cannot be
// brought back; after that, removing a project is its operators' work in the files.
//
// THE FILE'S VALUE, NOT THE REGISTRY. `fits` and `apply` read and return the JSON value of `projects.config.json`
// as the file holds it, never the registry in force (`ProjectsRegistry`). The store writes what `apply` returns
// and checks that very text with `parseRegistry` (D5), and the loaded registry is not the file: `loadProjects`
// folds `projects.d/<slug>.md` into `systemPrompt`, `parseNodeTools` writes `risky: false` into every tool, the
// checks normalise `sources`, `messaging` and `composerAuth` in place and drop a retired `dispatch` or a shared
// project's `messaging`. Written back, any of these would change a field the edit does not name. On the file's
// value an edit replaces the one field it names and carries every other through as written; the history keeps
// a project's `tools` as written too (D6), so a line compares with the file as it is. Both functions take the
// same value, so each ask is checked against the state the one before it leaves (D3: the plug against the state
// with the definition in it). Deciding on the file is deciding on the configuration in force: the store refuses
// an edit while the files on disk differ from it (D5), and the fields read here, the node's tool names and a
// project's `organisation` and `tools`, the loader keeps as written (it reads `organisation` too, to let a
// `<node>/<name>` entry load in a project of an organisation alone).
//
// THE MODEL'S QUESTION, OVER WHAT THE NODE HAS. src/rules.ts' `fits` answers aven.qnt's `fits` over `Facts`. For
// the three edits of a project's tools, this `fits` answers the same question over this node's file, its
// history and the holder's answer, and src/changes.test.ts holds the two to the model's answers on its cast.
// Term by term (the model's tool names are global; a project writes another node's tool `<node>/<name>`):
//   available(p, t), holder(t) == projectNode(p)   the node's `tools` list defines `<name>`, or `<name>` is
//                                                  `memory-<slug>` of one of its projects (shared-tools D19);
//   available(p, t), the other disjunct            `<node>/<name>`, in a project of an organisation, that the
//                                                  holder, asked for this change, lists as opened to it (its
//                                                  catalogue: the holder decides `accepts` and a `call` rule that
//                                                  `opensTo` the organisation on its own rules, shared-tools D6);
//   plugged(p).contains(t)                         the project's `tools` hold the entry as written;
//   lastToolEdit(p) is not empty                   the history has a line for the project;
//   perform's UndoLast: `before` of that edit      `apply` restores the `before` of that line.
// Not in the model: an undo also needs the project's tools to be what that line left, since a hand edit can
// change them behind the history (in the model nothing but `perform` changes `plugged`); a project's memory,
// which belongs to its project's organisation, so that only a project of that organisation or of none plugs it
// in, and no ask from another node in another organisation's name (shared-tools); and `define`, a tool the model's holders all have from the start. Every ask names a thing of
// the node that decides (the link carries an ask to the node it names), so a thing of another node does not fit.
import { BlockList, isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { TOOL_NAME } from './nodetools.js';
import { projectOrganisation } from './org/own.js';
import { formatThing, parseThing, type Thing } from './rules.js';
import { scrubText } from './scrub.js';

// ── the edits ────────────────────────────────────────────────────────────────────────────────────

/** A tool's definition as an ask carries it and the file will hold it: `fits` (D4) and the loader (`parseNodeTools`) check the rest. */
export interface ToolDefinition {
  name: string;
  [field: string]: unknown;
}

/** A project to add (D15): the fields an add writes, and no other. */
export interface AddProject {
  /** `[a-z0-9][a-z0-9-]{0,62}`: the sources daemon's and the people's endpoint's path, a container's and a directory's name. */
  slug: string;
  /** The organisation whose context holds it (`in context:<org>`); absent: a local project. */
  organisation?: string;
  /** As `repos` writes them, the primary one first. */
  repos: string[];
  /** What it plugs in, each as a project's `tools` write it; absent: nothing. */
  plug?: string[];
}

/**
 * What a `change` ask on this node's configuration asks for (D1): the model's AddTool, RemoveTool and UndoLast
 * (src/rules.ts' `addTool`, `removeTool`, `undoLast`), and a definition and a project the model does not have.
 * `plug`, `unplug` and `undo` go on `project:<slug>`, with a tool as the project's `tools` write it: `<name>` or
 * `<node>/<name>`. `define` goes on the node, and only together with its plug (D3). `add`, and the undo of an add
 * (`{undo, project}`), go on the node (D15, D17): `undoAsk` says which undo a typed `undo project:<slug>` is.
 */
export type ConfigEdit =
  | { plug: string }
  | { unplug: string }
  | { undo: true }
  | { undo: true; project: string }
  | { define: ToolDefinition }
  | { add: AddProject };

/** The undo of an add, on the node, as against the undo of a project's last change of its tools. */
const undoesAdd = (e: ConfigEdit): e is { undo: true; project: string } => 'undo' in e && 'project' in e;

/** A project as `projects.config.json` writes it. The edits read `slug`, `organisation` and `tools`; every other field is carried as written. */
export interface ProjectJson {
  slug: string;
  /** The organisation whose context holds it (`organisation-membership`); absent: a local project. */
  organisation?: unknown;
  tools?: string[];
  [field: string]: unknown;
}

/** The JSON value of `projects.config.json`. The edits read and write the node's `tools` and a project's `tools`; every other field is carried as written. */
export interface ConfigJson {
  projects: ProjectJson[];
  tools?: ToolDefinition[];
  [field: string]: unknown;
}

/**
 * One line of `projects.history.jsonl` (D6). Who asked and who applied are the record's, under the same ask id.
 * `on` is `project:<slug>`, with `before` and `after` the project's `tools` as written (an absent field: `[]`),
 * or `node`: for a definition with `before` `null` and `after` the definition; for an add and its undo with
 * `project` naming the project and `before` and `after` the project as the file has it, or `null` (none).
 */
export interface HistoryLine {
  at: string;
  ask: string;
  on: string;
  /** On `node`: the project an add, or the undo of one, is of. */
  project?: string;
  edit: ConfigEdit;
  before: string[] | ToolDefinition | ProjectJson | null;
  after: string[] | ToolDefinition | ProjectJson | null;
}

/** The history's name of what an edit is on: the node's own history names no node. */
const lineOn = (on: Thing): string => (on.kind === 'project' ? `project:${on.name}` : 'node');

/**
 * The project's last line, the model's `lastToolEdit`: the plugs, unplugs and undos on it, and the node's lines
 * that name it, its add and the add's undo (D6). A definition is the node's alone.
 */
function lastLine(history: readonly HistoryLine[], slug: string): HistoryLine | undefined {
  return history.findLast((l) => l.on === `project:${slug}` || (l.on === 'node' && l.project === slug));
}

/**
 * The ask a typed `undo project:<slug>` makes on this node (D17), decided before `allowed`, since the thing it is on
 * says whose rule counts. While the project's last line is one of the node's (its add, or the undo of its add, the
 * project gone since), it is a change of the node, which `fits` decides as the undo of that add; otherwise the undo
 * of the project's last change, on the project. Only the node the project is on knows its history (D19): a project
 * named with a node, `project:<node>/<slug>`, is left as typed, for that node to ask this of its own history with
 * its own name taken off.
 */
export function undoAsk(on: Thing, history: readonly HistoryLine[]): { on: Thing; edit: ConfigEdit } {
  if (on.kind !== 'project' || on.node !== undefined || lastLine(history, on.name)?.on !== 'node') return { on, edit: { undo: true } };
  return { on: { kind: 'node', name: '' }, edit: { undo: true, project: on.name } };
}

/**
 * A project's tools compared as the model's set: their order counts for nothing (read an absent field as `[]`).
 * Undo compares the file with its last line so; the start's completion of a line (D6) and a proposal's Apply
 * (D8) ask the same question.
 */
export function sameTools(a: readonly string[], b: unknown): boolean {
  const s = new Set(a);
  return Array.isArray(b) && new Set(b).size === s.size && b.every((x) => s.has(x));
}

/**
 * The node's tools whose definition is the one an ask wrote (task 5.3, design, Risks): those the file defines exactly
 * as the `after` of the history's last line on `node` that defined them, compared as JSON values (key order counts
 * for nothing). A definition edited by hand since is the operator's, who may point it anywhere; a tool the history
 * never defined is not one. The bot's call connects to these outside the network only (nodetools.ts' `byAsk`): the
 * ask's check saw a literal address alone (D4).
 */
export function writtenByAsk(config: ConfigJson, history: readonly HistoryLine[]): Set<string> {
  const defines = (l: HistoryLine, name: string): boolean => l.on === 'node' && !!l.edit && typeof l.edit === 'object' && 'define' in l.edit && l.edit.define?.name === name;
  return new Set((config.tools ?? []).filter((t) => isDeepStrictEqual(t, history.findLast((l) => defines(l, t.name))?.after)).map((t) => t.name));
}

// ── the text form ────────────────────────────────────────────────────────────────────────────────

/**
 * A change as a person types it: the edit, and the project it names (none: the conversation's). A `define` stands
 * for the definition with its plug. An `add` always names its project, whose node is the one that decides.
 */
export interface ChangeText {
  edit: ConfigEdit;
  project?: Thing;
}

const USAGE =
  'A change reads `plug tool:<name> [into project:<slug>]`, `unplug tool:<name> [from project:<slug>]`, ' +
  '`undo [project:<slug>]`, `plug {<definition>} [into project:<slug>]` or ' +
  '`add project:<slug> [in context:<org>] repo:<repo> [repo:<repo> …] [plug tool:<name> …]`.';
const ADD_USAGE = 'An add reads `add project:[<node>/]<slug> [in context:<org>] repo:<repo> [repo:<repo> …] [plug tool:<name> [plug tool:<name> …]]`.';
/** D15: why an add plugs in no definition (one goes only with a `plug` on the project once it exists, D3); the sentence follows "an" or "An". */
const definedThere = (node: string): string =>
  `add plugs in only a tool ${node} already defines, or one another node opens to the organisation: a new tool is defined with its plug (\`plug {…} into project:<slug>\`) once the project exists`;

class ChangeSyntax extends Error {}
const fail = (message: string): never => {
  throw new ChangeSyntax(message);
};

/** `tool:<name>` or `tool:<node>/<name>`, as a project's `tools` write it. */
function toolWord(w: string): string {
  if (!w.startsWith('tool:')) fail(`\`${w}\` is not a tool: \`tool:<name>\`, or \`tool:<node>/<name>\` for another node's.`);
  const x = parseThing(w);
  if ('error' in x) return fail(x.error);
  if (!TOOL_NAME.test(x.name)) fail(`\`${w}\`: a tool's name is letters, digits, - and _.`);
  return x.node === undefined ? x.name : `${x.node}/${x.name}`;
}

function projectWord(w: string): Thing {
  if (!w.startsWith('project:')) fail(`\`${w}\` is not a project: \`project:<slug>\`, or \`project:<node>/<slug>\` for another node's.`);
  const x = parseThing(w);
  return 'error' in x ? fail(x.error) : x;
}

/** What follows the tool: nothing, or `<prep> project:<slug>`. */
function projectAfter(verb: string, prep: string, words: readonly string[]): Thing | undefined {
  if (words.length === 0) return undefined;
  if (words[0] !== prep) fail(`\`${verb}\` names its project as \`${prep} project:<slug>\`, not \`${words[0]}\`.`);
  if (words.length === 1) fail(`\`${prep}\` needs a project: \`${prep} project:<slug>\`.`);
  if (words.length > 2) fail(`\`${words.slice(2).join(' ')}\` is more than a change says. ${USAGE}`);
  return projectWord(words[1]!);
}

/** `{…}`: a JSON object with a `name`. What else it holds is for `fits` and the loader to judge, so each gives its own message. */
function definition(json: string): ToolDefinition {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch (e) {
    return fail(`The definition is not JSON: ${e instanceof Error ? e.message : String(e)}.`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('A definition is a JSON object: `{"name": …, "url": …, "headers": {…}}`.');
  if (typeof (v as ToolDefinition).name !== 'string') fail('A definition needs a `"name"`: the new tool\'s name.');
  return v as ToolDefinition;
}

const withProject = (edit: ConfigEdit, project: Thing | undefined): ChangeText => (project ? { edit, project } : { edit });

/** What follows `add`, in the order D15 writes it. The slug's form is `fits`' to judge, as for the agent's tool's add. */
function addText(words: readonly string[]): ChangeText {
  if (words.length === 0) fail(`\`add\` needs a project. ${ADD_USAGE}`);
  const project = projectWord(words[0]!);
  let i = 1;
  let organisation: string | undefined;
  if (words[i] === 'in') {
    const w = words[i + 1] ?? fail('`in` needs a context: `in context:<org>`.');
    if (!w.startsWith('context:')) fail(`\`${w}\` is not a context: \`in context:<org>\`.`);
    const x = parseThing(w);
    if ('error' in x) return fail(x.error);
    // The project's node is the one `project:` names: a context is the organisation's on that node.
    if (x.node !== undefined) fail(`\`${w}\`: an add names its organisation as \`context:<org>\`; the node is the one \`project:<node>/<slug>\` names.`);
    organisation = x.name;
    i += 2;
  }
  const repos: string[] = [];
  for (; words[i]?.startsWith('repo:'); i++) {
    const repo = words[i]!.slice('repo:'.length);
    if (repo === '') fail('`repo:` names no repository: `repo:<owner>/<name>`, or `repo:bitbucket.org/<workspace>/<name>`.');
    repos.push(repo);
  }
  if (repos.length === 0) fail(words[i] === undefined ? `\`add\` needs a repository: \`repo:<owner>/<name>\`. ${ADD_USAGE}` : `\`${words[i]}\` is not a repository: \`repo:<owner>/<name>\`. ${ADD_USAGE}`);
  const plug: string[] = [];
  for (; words[i] === 'plug'; i += 2) {
    const w = words[i + 1] ?? fail('`plug` needs a tool: `plug tool:<name>`.');
    if (w.startsWith('{')) fail(`An ${definedThere('its node')}.`);
    plug.push(toolWord(w));
  }
  if (i < words.length) fail(`\`${words.slice(i).join(' ')}\` is more than an add says. ${ADD_USAGE}`);
  const add: AddProject = { slug: project.name, ...(organisation === undefined ? {} : { organisation }), repos, ...(plug.length ? { plug } : {}) };
  return { edit: { add }, project };
}

/** A change's text (the verbs of D8 and D10). Refused with a sentence that names what is wrong. */
export function parseChange(text: string): ChangeText | { error: string } {
  try {
    const t = text.trim();
    const verb = /^\S*/.exec(t)![0];
    const rest = t.slice(verb.length).trim();
    if (verb === 'plug' && rest.startsWith('{')) {
      // The JSON runs to its last `}`: what follows can only be `into project:<slug>`, which holds none.
      const m = /^(\{[\s\S]*\})([\s\S]*)$/.exec(rest);
      const def = definition(m ? m[1]! : rest);
      const tail = m ? m[2]!.trim() : '';
      const project = projectAfter('plug', 'into', tail === '' ? [] : tail.split(/\s+/));
      // Wrong in itself, whoever reads it: the link carries no definition (D3, D11, D19).
      if (project?.node !== undefined) {
        fail('A new tool is defined on the node that will hold its credential: `plug {…}` names a project of this node; for another node\'s project it is defined on that node.');
      }
      return withProject({ define: def }, project);
    }
    const words = rest === '' ? [] : rest.split(/\s+/);
    if (verb === 'plug' || verb === 'unplug') {
      if (words.length === 0) fail(`\`${verb}\` needs a tool: \`${verb} tool:<name>\`. ${USAGE}`);
      const tool = toolWord(words[0]!);
      const project = projectAfter(verb, verb === 'plug' ? 'into' : 'from', words.slice(1));
      return withProject(verb === 'plug' ? { plug: tool } : { unplug: tool }, project);
    }
    if (verb === 'undo') {
      const project = words.length ? projectWord(words[0]!) : undefined;
      if (words.length > 1) fail(`\`${words.slice(1).join(' ')}\` is more than a change says. ${USAGE}`);
      return withProject({ undo: true }, project);
    }
    if (verb === 'add') return addText(words);
    return fail(verb === '' ? USAGE : `\`${verb}\` is not a change: add, plug, unplug or undo. ${USAGE}`);
  } catch (e) {
    if (e instanceof ChangeSyntax) return { error: e.message };
    throw e;
  }
}

/**
 * The text `parseChange` reads back as the same change; a definition on one line. The undo of an add is typed as
 * the project's undo (`undo project:<slug>`), which `undoAsk` makes the node's again.
 */
export function formatChange(c: ChangeText): string {
  const e = c.edit;
  const project = (prep: string): string => (c.project ? ` ${prep}${formatThing(c.project)}` : '');
  // The project an add or an add's undo names, on the node `c.project` names.
  const named = (slug: string): string => formatThing({ kind: 'project', name: slug, ...(c.project?.node === undefined ? {} : { node: c.project.node }) });
  if ('plug' in e) return `plug tool:${e.plug}${project('into ')}`;
  if ('unplug' in e) return `unplug tool:${e.unplug}${project('from ')}`;
  if (undoesAdd(e)) return `undo ${named(e.project)}`;
  if ('undo' in e) return `undo${project('')}`;
  if ('add' in e) {
    const a = e.add;
    const context = a.organisation === undefined ? '' : ` in context:${a.organisation}`;
    return `add ${named(a.slug)}${context}${a.repos.map((r) => ` repo:${r}`).join('')}${(a.plug ?? []).map((t) => ` plug tool:${t}`).join('')}`;
  }
  return `plug ${JSON.stringify(e.define)}${project('into ')}`;
}

// ── fits ─────────────────────────────────────────────────────────────────────────────────────────

/** What the node knows of an ask beyond its edit and its thing. */
export interface FitsContext {
  /** This node: the one that decides (rules' `Facts.node`). */
  node: string;
  /** The node the ask comes from: `node` itself, or another node over the link. */
  from: string;
  /**
   * For `<node>/<name>`: the holder's answer, asked for this change, of what it opens to the project's
   * organisation (its catalogue's tools, shared-tools D6). Absent: no answer came by the ask's deadline (D2).
   */
  catalogue?: readonly { name: string }[];
  /** For an add, whose plugs may name several holders: each holder's answer, as `catalogue`, by the holder's name. */
  catalogues?: Readonly<Record<string, readonly { name: string }[]>>;
  /** The organisation an ask from another node is made in (rules' `Ask.org`); absent: none. Read only when `from` is another node. */
  org?: string;
  /** The organisations this node holds (`aven org join`, organisation-membership): an add names one of them, or none. Absent: none. */
  held?: readonly string[];
  /**
   * The node's own organisation (`own-organisation`): at run time a project without the field is in it. Read only for
   * an ask from another node, as the kernel's `reaches` would read the project's organisation. Absent: none.
   */
  own?: string;
  /**
   * The slugs `state.json` has a sandbox for (`projects.<slug>`). An add and the undo of one are decided only
   * knowing them: without it `fits` throws, as `apply` does on an edit that does not fit.
   */
  sandboxes?: readonly string[];
  /**
   * Whether this machine still keeps a secret for a tool of that name (`secrets/<name>/` is not empty,
   * src/secrets.ts): a definition from an ask must not inherit an earlier tool's values. Absent: not checked.
   */
  keepsSecrets?: (tool: string) => boolean;
}

export type Fit = { ok: true } | { ok: false; why: string };
const OK: Fit = { ok: true };
const no = (why: string): Fit => ({ ok: false, why });

/**
 * Whether the edit makes sense for the thing asked about, saying why not (the model's `fits`; see the head of
 * this file). Run after `allowed`, on the state the asks before it in the same change leave.
 */
export function fits(edit: ConfigEdit, on: Thing, config: ConfigJson, history: readonly HistoryLine[], ctx: FitsContext): Fit {
  // `config` and `history` are this node's: an answer about another node's thing would be about the wrong file.
  if (on.node !== undefined && on.node !== ctx.node) return no(`\`${on.node}\` decides the changes of its own configuration, not \`${ctx.node}\``);
  if ('define' in edit) return fitsDefinition(edit.define, on, config, ctx);
  if ('add' in edit) return fitsAdd(edit.add, on, config, ctx);
  if (undoesAdd(edit)) return fitsUndoAdd(edit.project, on, config, history, ctx);
  if (on.kind !== 'project') return no(`a project's tools are changed on \`project:<slug>\`, and \`${formatThing(on)}\` is no project`);
  const p = config.projects.find((x) => x.slug === on.name);
  if (!p) return no(`\`${ctx.node}\` has no project \`${on.name}\``); // fitsUndoAdd answers so too, from afar
  const tools = p.tools ?? [];
  if ('unplug' in edit) return tools.includes(edit.unplug) ? OK : no(`\`${edit.unplug}\` is not plugged into \`${p.slug}\``);
  if ('undo' in edit) {
    const last = lastLine(history, p.slug);
    if (!last) return no(`\`${p.slug}\` has no change in the history to undo`);
    // Its own undo would give back the `tools` before the add, which no file had: taking it out is the node's.
    if ('add' in last.edit) return no(`the last change of \`${p.slug}\` is its add, and taking a project out is a change of \`node\`, not of \`project:${p.slug}\``);
    if (!sameTools(tools, last.after)) {
      return no(`\`${p.slug}\` was changed outside the bot since its last change: its tools are not what that change left, so there is no change of the bot's to undo`);
    }
    return OK;
  }
  const entry = edit.plug;
  if (tools.includes(entry)) return no(`\`${entry}\` is already plugged into \`${p.slug}\``);
  // Matched whole before it is split: a definition of this same change whose name the loader refuses (`a/b`)
  // is the node's own, so the store's check refuses it with the loader's message.
  if ((config.tools ?? []).some((t) => t.name === entry)) return OK;
  const org = typeof p.organisation === 'string' ? p.organisation : '';
  const m = /^([^/]+)\/([^/]+)$/.exec(entry);
  if (!m) {
    // A project's memory is one of the node's own tools too, and belongs to its project's organisation: only a
    // project of that organisation or of none plugs it in (shared-tools). Another organisation's is refused as a
    // tool the node does not have, so the answer tells nobody of that organisation's project.
    // From another node it is the model's `reaches` too: no ask in another organisation's name reaches it, even
    // through a project of none, whose repositories that ask may have chosen (an add from afar).
    const of = /^memory-(.+)$/.exec(entry)?.[1];
    const mine = of === undefined ? undefined : config.projects.find((x) => x.slug === of);
    const its = typeof mine?.organisation === 'string' ? mine.organisation : '';
    const afar = ctx.from !== ctx.node;
    // The load's check reads the fields as written (`nodetools.ts`); the ask from afar, the memory's organisation at
    // run time: that of a project without the field is the node's own, where it has one (own-organisation D2).
    // A pinned peer's ask (from afar, in no organisation) sees the own organisation's things as things of none, as the
    // rules do (`seenOrg`): a switch to an own organisation changes nothing for it.
    const atRunTime = seenFromAfar(mine ? projectOrganisation(mine, ctx.own) : '', afar, ctx);
    if (mine && (!its || !org || its === org) && (!afar || !atRunTime || atRunTime === ctx.org)) return OK;
    return no(`\`${entry}\` is not one of \`${ctx.node}\`'s tools: a project plugs in a tool its node's \`tools\` list defines, the memory of one of its node's projects (\`memory-<slug>\`) of the same organisation or of none, or \`<node>/<name>\` that the tool's node opens to the project's organisation`);
  }
  const holder = m[1]!;
  const name = m[2]!;
  if (holder === ctx.node) return no(`\`${entry}\` names this node: plug in its own tool as \`${name}\``);
  if (!org) return no(`\`${p.slug}\` belongs to no organisation, and only a project of an organisation plugs in another node's tool`);
  if (!ctx.catalogue) return no(`\`${holder}\` did not answer whether it opens \`${name}\` to ${org}, so nothing was plugged in`);
  if (!ctx.catalogue.some((t) => t.name === name)) return no(`\`${p.slug}\` cannot have \`${entry}\`: \`${holder}\` does not open \`${name}\` to ${org}`);
  return OK;
}

/**
 * Literal addresses of this machine or a private network: loopback, "this host", RFC 1918 and unique local, link-local,
 * and the shared range (carrier NAT, Tailscale); a NAT64 address of one of them, as the call's check (mcpprobe.ts) has it.
 */
const INSIDE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10]] as const) {
  INSIDE.addSubnet(net, bits, 'ipv4');
  INSIDE.addSubnet(`64:ff9b::${net}`, 96 + bits, 'ipv6');
}
for (const [net, bits] of [['::', 128], ['::1', 128], ['fe80::', 10], ['fc00::', 7], ['64:ff9b:1::', 48]] as const) INSIDE.addSubnet(net, bits, 'ipv6');

/**
 * Why the address may not be a definition's, or nothing. A literal host is judged; so is a name that only this
 * machine's or a private network's resolver answers: one with no dot (a container beside the bot, `sources-daemon`,
 * or the hosts file's `ip6-localhost`) or a suffix kept for private use. A public name that resolves inside is the
 * call's to catch (task 5.3, design, Risks).
 */
function addressProblem(url: unknown): string | undefined {
  let u: URL;
  try {
    u = new URL(typeof url === 'string' ? url : '');
  } catch {
    return 'it has no address: a `"url"`, the https address of its MCP server';
  }
  if (u.protocol !== 'https:') return `its address is not https (\`${u.protocol}\`)`;
  // The URL parser has already turned `127.1`, `0x7f000001` and `[::ffff:127.0.0.1]` into their plain forms; the
  // check reads an IPv4-mapped IPv6 address as its IPv4 one.
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return `its address points at this machine (\`${host}\`)`;
  const v = isIP(host);
  if (v !== 0 && INSIDE.check(host, v === 4 ? 'ipv4' : 'ipv6')) return `its address points at this machine or a private network (\`${host}\`)`;
  if (v === 0 && (!host.includes('.') || /\.(?:localdomain|internal|local|home\.arpa)$/.test(host))) {
    return `its address is a name inside this machine or a private network (\`${host}\`)`;
  }
  return undefined;
}

/** Every string in a definition, with the path to it: a secret pasted anywhere is found, not only in a header. */
function* strings(v: unknown, path: readonly string[] = []): Generator<[readonly string[], string]> {
  if (typeof v === 'string') yield [path, v];
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) yield* strings(x, [...path, k]);
}

/** A reference `${…}`: the only one an ask's definition may hold is `${secret:NAME}` (nodetools.ts' REF). */
const REFERENCE = /\$\{([^}]*)\}/g;
const SECRET_REFERENCE = /^secret:[A-Z0-9_]+$/;

/**
 * Headers whose value is a credential as a whole. scrubText knows long tokens and key-named fields, not a short
 * token, a `Basic` pair or a session cookie, so here whatever is not a reference is taken for the credential: the
 * value is one `${secret:NAME}`, after its scheme (`Bearer `) or a cookie's name (`session=`) at most.
 */
const CREDENTIAL_HEADER = /^(?:authorization|proxy-authorization|cookie)$/i;
const NAMED_CREDENTIAL = /^\s*(?:[A-Za-z]+\s+|[^\s=;]+=)?\$\{secret:[A-Z0-9_]+\}\s*$/;
const PREFIX_ONLY = /^(?:[A-Za-z]+|[^\s=;]+=)?$/;

/** D4: what a definition from an ask may hold. Anything else is a hand edit of the file. */
/** The longest name a tool defined by an ask may have. */
export const TOOL_NAME_MAX = 64;
/** A header's name: a token of RFC 9110. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function fitsDefinition(d: ToolDefinition, on: Thing, config: ConfigJson, ctx: FitsContext): Fit {
  // The value of its secret is put on the machine by a person who is there anyway, and the link carries one
  // ask per envelope, so a definition could not be written together with its plug (D3).
  if (ctx.from !== ctx.node) return no(`a tool is defined only by an ask made on the node that will hold its credential, and this one came from \`${ctx.from}\``);
  if (on.kind !== 'node') return no(`a tool is defined on the node, not on \`${formatThing(on)}\``);
  if (typeof d.name !== 'string') return no('a definition needs a `"name"`: the new tool\'s name'); // the agent's tool passes what it was given
  // The name is a directory under `secrets/` and a server's name in every session's list: short, as a person would write it.
  if (d.name.length > TOOL_NAME_MAX) return no(`a tool's name is at most ${TOOL_NAME_MAX} characters, and this one has ${d.name.length}`);
  // Unique without regard to case, as the loader has it.
  if ((config.tools ?? []).some((t) => t.name.toLowerCase() === d.name.toLowerCase())) return no(`\`${d.name}\` is already defined on \`${ctx.node}\`, and a definition is changed by hand`);
  // In this order: `aven secret set` takes only a tool the configuration defines, so the value goes on after the definition.
  const howToName = `define the tool with the credential named \`\${secret:NAME}\` in a header, then put its value on \`${ctx.node}\` with \`aven secret set ${d.name} NAME\``;
  const exposed = (shown: string): Fit => no(`${shown} holds a credential: treat it as exposed (revoke or rotate it), and ${howToName}`);
  for (const [path, value] of strings(d)) {
    // A reference is a name, not a value: the scrubber reads the rest. The last key gives it its context
    // (`X-Api-Key: …`), as a pasted header line would.
    const shown = path[0] === 'headers' && path.length === 2 ? `header \`${path[1]}\`` : path[0] === 'url' ? 'its address' : `\`${path.join('.')}\``;
    if (scrubText(`${path.at(-1) ?? ''}: ${value.replace(REFERENCE, '')}`).findings.length) return exposed(shown);
  }
  if (d.oauth !== undefined) return no('it has an `oauth` object, a gateway route: such a tool is written by hand');
  const address = addressProblem(d.url);
  if (address) return no(`${address}: such a tool is written by hand`);
  const headers = d.headers && typeof d.headers === 'object' ? Object.entries(d.headers) : [];
  for (const [header, value] of headers) {
    // A header's name is a token (RFC 9110, 5.1): anything else is no header the bot could send, on any call.
    if (!HEADER_NAME.test(header)) return no(`\`${JSON.stringify(header).slice(1, -1).slice(0, 60)}\` is not a header's name: letters, digits and - (a token of RFC 9110)`);
    if (typeof value !== 'string') continue; // not a header value: the loader's to refuse
    for (const [ref, inner] of value.matchAll(REFERENCE)) {
      if (SECRET_REFERENCE.test(inner!)) continue;
      return no(/^[A-Z0-9_]+$/.test(inner!)
        ? `header \`${header}\` names \`${ref}\`, a setting of the bot: a tool defined by an ask names only its own secrets, so none of the bot's settings is ever sent to its address — ${howToName}`
        : `header \`${header}\` names \`${ref}\`: a credential is named \`\${secret:NAME}\`, NAME in capitals, digits and _`);
    }
    if (CREDENTIAL_HEADER.test(header) && !NAMED_CREDENTIAL.test(value)) {
      // Every reference left is `${secret:NAME}`. With none, the value is a literal; with one, what is left beside
      // it is a literal unless it is a scheme or a cookie's name (`Bearer ${secret:A} ${secret:B}`: two names).
      const bare = value.replace(REFERENCE, '').trim();
      if (value.includes('${') ? !PREFIX_ONLY.test(bare) : bare !== '') return exposed(`header \`${header}\``);
      return no(`header \`${header}\` carries a credential: its value is one \`\${secret:NAME}\`, after its scheme (\`Bearer \`) or a cookie's name (\`session=\`) at most`);
    }
  }
  // A tool reads `secrets/<its name>/`: a value an earlier tool of that name left there would go to this one's
  // address, set by nobody for it. `aven secret set` takes only a tool the configuration defines, so none is set
  // ahead of the definition. Last, so a token pasted into the definition is first told as exposed.
  if (ctx.keepsSecrets?.(d.name)) {
    return no(`\`${ctx.node}\` still keeps secrets of an earlier tool named \`${d.name}\`, and a new tool must not inherit them: unset them first on \`${ctx.node}\` with \`aven secret unset ${d.name} <NAME>\`, then define it`);
  }
  return OK;
}

/** D15: the form the sources daemon serves at `/mcp/<slug>` and the people's endpoint at a project's path; also a container's, a directory's and a conversation's name. */
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
/**
 * A repository an add may name: `<owner>/<name>` (GitHub) or `bitbucket.org/<workspace>/<name>`, of letters, digits,
 * `.`, `-` and `_`, no part `.` or `..`. Stricter than the loader (`repoProblems` judges the host and the checkout
 * directory, and a hand-written file keeps loading): the name goes unquoted into the sandbox's shell at the first
 * session (`git clone <url> <dir>`), so an ask may not choose more than a repository.
 */
const REPO = /^(?:bitbucket\.org\/(?!\.\.?\/)[A-Za-z0-9._-]+|[A-Za-z0-9][A-Za-z0-9-]*)\/(?!\.\.?$)[A-Za-z0-9._-]+$/;

/** The fact an add and its undo cannot be decided without: a missing one is the caller's error, not an answer. */
function sandboxesOf(ctx: FitsContext): readonly string[] {
  if (!ctx.sandboxes) throw new Error('fits: an add, or the undo of one, needs the slugs state.json has a sandbox for');
  return ctx.sandboxes;
}

/** D15: a project the node can take, of an organisation the ask may name, with plugs each as `plug` would take them. */
/** As the rules' `seenOrg`: to a pinned peer's ask (from afar, in no organisation), the own organisation reads as none. */
const seenFromAfar = (o: string, afar: boolean, ctx: { org?: string; own?: string }): string => (afar && !ctx.org && ctx.own && o === ctx.own ? '' : o);

function fitsAdd(a: AddProject, on: Thing, config: ConfigJson, ctx: FitsContext): Fit {
  if (on.kind !== 'node') return no(`a project is added by a change of \`node\`, not of \`${formatThing(on)}\``);
  const sandboxes = sandboxesOf(ctx);
  // What the agent's tool passes is not parsed text: its shape is judged here too, as a definition's name is.
  const { slug, repos, plug = [] } = a;
  const afar = ctx.from !== ctx.node;
  // From afar an add lands in the organisation the ask is made in (own-organisation D2), never in none: a project
  // without the field would be this node's own organisation's at run time. One that names no context is judged, and
  // written (`inAsksOrganisation`), as of that organisation.
  const org = a.organisation ?? (afar ? ctx.org : undefined);
  // A pinned peer's add (in no organisation) on a node with an own organisation would land in it at run time, where
  // that organisation's other members reach it: refused, as the design says an add from afar never lands there
  // unless the ask is made in it.
  if (afar && !ctx.org && ctx.own) return no(`an add from another installation is made in an organisation both hold: \`${ctx.node}\` keeps its projects without one in its own organisation`);
  if (typeof slug !== 'string' || !SLUG.test(slug)) {
    return no(`\`${String(slug)}\` is not a slug: a project's slug is 1 to 63 of a-z, 0-9 and -, the first a letter or a digit`);
  }
  if (!Array.isArray(repos) || !repos.length || !repos.every((r) => typeof r === 'string' && r !== '')) return no('an add names its repositories, one at least: `repo:<owner>/<name>`');
  const odd = repos.find((r) => !REPO.test(r));
  if (odd !== undefined) return no(`\`${odd}\` is not a repository: \`<owner>/<name>\` or \`bitbucket.org/<workspace>/<name>\`, of letters, digits, \`.\`, \`-\` and \`_\``);
  if (!Array.isArray(plug) || !plug.every((t) => typeof t === 'string')) return no(`an ${definedThere(`\`${ctx.node}\``)}`);
  if (org !== undefined) {
    // The model's `reaches`, applied to the project the edit names: an add in Bluefin's name never lands in
    // Harbor's context, whatever rule on the node let the ask through. Checked first, so the answer says nothing
    // of the organisations this node holds.
    if (afar && org !== ctx.org) {
      return no(`an ask from another node made in ${ctx.org === undefined ? "no organisation's name adds only a project of none" : `${ctx.org}'s name adds a project of ${ctx.org}`}, not of \`${org}\``);
    }
    if (!(ctx.held ?? []).includes(org)) return no(`\`${ctx.node}\` holds no organisation \`${org}\`: a project goes into the context of an organisation its node joined`);
  }
  // Without regard to case: the loader takes a hand-written `Shop`, and on a filesystem that ignores case (macOS's
  // by default) `memory/Shop/` and `facts/Shop.json` are `shop`'s too.
  const same = (s: unknown): boolean => typeof s === 'string' && s.toLowerCase() === slug;
  const taken = config.projects.find((p) => same(p.slug))?.slug;
  const kept = sandboxes.find(same);
  // To another node the slug is only not available: neither the project, nor its organisation, nor a sandbox is
  // named to an ask that may be in another organisation's name (`organisationsDoNotMix`).
  if (afar && (taken !== undefined || kept !== undefined)) return no(`the slug \`${slug}\` is not available on \`${ctx.node}\``);
  if (taken !== undefined) return no(`\`${ctx.node}\` already has a project \`${taken}\`: choose another slug`);
  if (kept !== undefined) return no(`\`${ctx.node}\` still has a sandbox of the name \`${kept}\`: choose another slug, or the new project would get what that sandbox holds`);
  // Each plug as `plug` would have it, against the configuration with the project in it and the plugs before it.
  let added: ProjectJson = { slug, repos, ...(org === undefined ? {} : { organisation: org }) };
  for (const entry of plug) {
    const holder = /^([^/]+)\//.exec(entry)?.[1];
    const ask = { ...ctx, catalogue: holder === undefined ? undefined : ctx.catalogues?.[holder] };
    const f = fits({ plug: entry }, { kind: 'project', name: slug }, { ...config, projects: [...config.projects, added] }, [], ask);
    if (!f.ok) return f;
    added = { ...added, tools: [...(added.tools ?? []), entry] };
  }
  return OK;
}

/**
 * An add asked from another node in an organisation's name, naming no context: in that organisation (own-organisation
 * D2, config-writes "From afar, never into the node's own organisation"). Every other edit as it is.
 */
export function inAsksOrganisation(edit: ConfigEdit, afar: boolean, org: string | undefined): ConfigEdit {
  return afar && org && 'add' in edit && edit.add.organisation === undefined ? { add: { ...edit.add, organisation: org } } : edit;
}

/** The project as its add left it (that line's `after`): its `tools` as the model's set, every other field as written. */
function asAdded(p: ProjectJson, after: HistoryLine['after']): boolean {
  if (!after || typeof after !== 'object' || Array.isArray(after)) return false;
  const { tools: now = [], ...rest } = p;
  const { tools: then = [], ...was } = after as ProjectJson;
  return sameTools(now, then) && isDeepStrictEqual(rest, was);
}

/** D17: the undo of an add, while the project is as the add left it and has no sandbox. */
function fitsUndoAdd(slug: string, on: Thing, config: ConfigJson, history: readonly HistoryLine[], ctx: FitsContext): Fit {
  if (on.kind !== 'node') return no(`the undo of an add is a change of \`node\`, not of \`${formatThing(on)}\``);
  const sandboxes = sandboxesOf(ctx);
  const p = config.projects.find((x) => x.slug === slug);
  // `reaches`, as for the add: to an ask from another node, another organisation's project is one the node does
  // not have, word for word as the undo of a slug with no history (`fits`' project route), so nothing tells it was
  // ever added. On the node itself the answer says how it comes back.
  const afar = ctx.from !== ctx.node;
  // A project without the field is the own organisation's at run time (own-organisation D2), so from afar it is undone
  // only in that organisation's name; one of none (no own organisation) in no organisation's name, as before.
  if (!p || (afar && seenFromAfar(projectOrganisation(p, ctx.own), afar, ctx) !== (ctx.org ?? ''))) {
    return no(afar ? `\`${ctx.node}\` has no project \`${slug}\`` : `\`${ctx.node}\` has no project \`${slug}\`: \`aven add\` makes it again`);
  }
  const operators = `removing \`${slug}\` is the work of \`${ctx.node}\`'s operators in the files`;
  const last = lastLine(history, slug);
  if (!last || !('add' in last.edit)) return no(`the last change of \`${slug}\` in the history is not its add: ${operators}`);
  if (!asAdded(p, last.after)) return no(`\`${slug}\` was changed outside the bot since its add, so it is not what the add left: ${operators}`);
  // `prepareChat` writes `projects.<slug>` before it starts the container. A session of a person's own client
  // builds none and is kept only in the record, so it does not count.
  if (sandboxes.includes(slug)) return no(`\`${ctx.node}\` has built the sandbox of \`${slug}\`, and what a sandbox holds cannot be brought back: ${operators}`);
  return OK;
}

// ── apply ────────────────────────────────────────────────────────────────────────────────────────

/** A fitting edit applied: the configuration to write, and the history line of the change but for `at` and `ask`, which the store stamps. */
export interface Applied {
  config: ConfigJson;
  line: Omit<HistoryLine, 'at' | 'ask'>;
}

/**
 * The configuration the edit makes (the model's `perform`), as a new value: the input is left as it was. Only the
 * field the edit names changes: a project's `tools`, or the node's `tools` gaining the definition. An undo restores
 * the `before` of the project's last line, and is a line of its own, so a second undo redoes; it never takes a
 * definition away. A project's `tools` left empty are written as no field: an undo of a first plug gives back the
 * file as it was. An add appends the project with its slug, repositories, organisation when named and plugs when
 * any, and no other field (D15); its undo takes that project out, so the file is again what it was before the add.
 * Throws on an edit that does not fit: `fits` comes first.
 */
export function apply(edit: ConfigEdit, on: Thing, config: ConfigJson, history: readonly HistoryLine[]): Applied {
  if ('define' in edit) {
    return { config: { ...config, tools: [...(config.tools ?? []), edit.define] }, line: { on: lineOn(on), edit, before: null, after: edit.define } };
  }
  if ('add' in edit) {
    const { slug, organisation, repos, plug = [] } = edit.add;
    // The order D6 writes it in; copies, so the file and the edit share no array.
    const p: ProjectJson = { slug, repos: [...repos], ...(organisation === undefined ? {} : { organisation }), ...(plug.length ? { tools: [...plug] } : {}) };
    return { config: { ...config, projects: [...config.projects, p] }, line: { on: 'node', project: slug, edit, before: null, after: p } };
  }
  if (undoesAdd(edit)) {
    const p = config.projects.find((x) => x.slug === edit.project);
    if (!p) throw new Error(`apply: no project ${edit.project} to take out`);
    return { config: { ...config, projects: config.projects.filter((x) => x !== p) }, line: { on: 'node', project: p.slug, edit, before: p, after: null } };
  }
  const p = on.kind === 'project' ? config.projects.find((x) => x.slug === on.name) : undefined;
  if (!p) throw new Error(`apply: no project ${formatThing(on)} to change`);
  const before = [...(p.tools ?? [])];
  let after: string[];
  if ('plug' in edit) after = [...before, edit.plug];
  else if ('unplug' in edit) after = before.filter((t) => t !== edit.unplug);
  else {
    const last = lastLine(history, p.slug);
    if (!last || !Array.isArray(last.before)) throw new Error(`apply: project ${p.slug} has no change to undo`);
    after = [...last.before];
  }
  const { tools: _, ...rest } = p;
  const next: ProjectJson = after.length ? { ...p, tools: after } : rest;
  return {
    config: { ...config, projects: config.projects.map((x) => (x === p ? next : x)) },
    line: { on: lineOn(on), edit, before, after },
  };
}
