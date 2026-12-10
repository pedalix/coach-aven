// Changes from the chat (OpenSpec `chat-write-path`, block 6 of docs/architecture.md), the pure part: the edits a
// `change` ask may carry to what this node is made of, their text form, whether one fits, and what applying it
// makes of the configuration. No I/O: the store (the history, the file, the swap) and the one function every way
// in calls are built on top of this.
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
// in (shared-tools); and `define`, a tool the model's holders all have from the start. Every ask names a thing of
// the node that decides (the link carries an ask to the node it names), so a thing of another node does not fit.
import { BlockList, isIP } from 'node:net';
import { TOOL_NAME } from './nodetools.js';
import { formatThing, parseThing, type Thing } from './rules.js';
import { scrubText } from './scrub.js';

// ── the edits ────────────────────────────────────────────────────────────────────────────────────

/** A tool's definition as an ask carries it and the file will hold it: `fits` (D4) and the loader (`parseNodeTools`) check the rest. */
export interface ToolDefinition {
  name: string;
  [field: string]: unknown;
}

/**
 * What a `change` ask on this node's configuration asks for (D1): the model's AddTool, RemoveTool and UndoLast
 * (src/rules.ts' `addTool`, `removeTool`, `undoLast`), and a definition the model does not have. `plug`, `unplug`
 * and `undo` go on `project:<slug>`, with a tool as the project's `tools` write it: `<name>` or `<node>/<name>`.
 * `define` goes on the node, and only together with its plug (D3).
 */
export type ConfigEdit = { plug: string } | { unplug: string } | { undo: true } | { define: ToolDefinition };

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
 * or `node`, with `before` `null` and `after` the definition.
 */
export interface HistoryLine {
  at: string;
  ask: string;
  on: string;
  edit: ConfigEdit;
  before: string[] | ToolDefinition | null;
  after: string[] | ToolDefinition | null;
}

/** The history's name of what an edit is on: the node's own history names no node. */
const lineOn = (on: Thing): string => (on.kind === 'project' ? `project:${on.name}` : 'node');

/** The project's last line, the model's `lastToolEdit`: plugs, unplugs and undos; a definition is the node's. */
function lastLine(history: readonly HistoryLine[], slug: string): HistoryLine | undefined {
  return history.findLast((l) => l.on === `project:${slug}`);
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

// ── the text form ────────────────────────────────────────────────────────────────────────────────

/** A change as a person types it: the edit, and the project it names (none: the conversation's). A `define` stands for the definition with its plug. */
export interface ChangeText {
  edit: ConfigEdit;
  project?: Thing;
}

const USAGE =
  'A change reads `plug tool:<name> [into project:<slug>]`, `unplug tool:<name> [from project:<slug>]`, ' +
  '`undo [project:<slug>]` or `plug {<definition>} [into project:<slug>]`.';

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
    return fail(verb === '' ? USAGE : `\`${verb}\` is not a change: plug, unplug or undo. ${USAGE}`);
  } catch (e) {
    if (e instanceof ChangeSyntax) return { error: e.message };
    throw e;
  }
}

/** The text `parseChange` reads back as the same change; a definition on one line. */
export function formatChange(c: ChangeText): string {
  const e = c.edit;
  const project = (prep: string): string => (c.project ? ` ${prep}${formatThing(c.project)}` : '');
  if ('plug' in e) return `plug tool:${e.plug}${project('into ')}`;
  if ('unplug' in e) return `unplug tool:${e.unplug}${project('from ')}`;
  if ('undo' in e) return `undo${project('')}`;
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
  if (on.kind !== 'project') return no(`a project's tools are changed on \`project:<slug>\`, and \`${formatThing(on)}\` is no project`);
  const p = config.projects.find((x) => x.slug === on.name);
  if (!p) return no(`\`${ctx.node}\` has no project \`${on.name}\``);
  const tools = p.tools ?? [];
  if ('unplug' in edit) return tools.includes(edit.unplug) ? OK : no(`\`${edit.unplug}\` is not plugged into \`${p.slug}\``);
  if ('undo' in edit) {
    const last = lastLine(history, p.slug);
    if (!last) return no(`\`${p.slug}\` has no change in the history to undo`);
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
    const of = /^memory-(.+)$/.exec(entry)?.[1];
    const mine = of === undefined ? undefined : config.projects.find((x) => x.slug === of);
    const its = typeof mine?.organisation === 'string' ? mine.organisation : '';
    if (mine && (!its || !org || its === org)) return OK;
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

/** Literal addresses of this machine or a private network: loopback, "this host", RFC 1918 and unique local, link-local, and the shared range (carrier NAT, Tailscale). */
const INSIDE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10]] as const) {
  INSIDE.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [['::', 128], ['::1', 128], ['fe80::', 10], ['fc00::', 7]] as const) INSIDE.addSubnet(net, bits, 'ipv6');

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
function fitsDefinition(d: ToolDefinition, on: Thing, config: ConfigJson, ctx: FitsContext): Fit {
  // The value of its secret is put on the machine by a person who is there anyway, and the link carries one
  // ask per envelope, so a definition could not be written together with its plug (D3).
  if (ctx.from !== ctx.node) return no(`a tool is defined only by an ask made on the node that will hold its credential, and this one came from \`${ctx.from}\``);
  if (on.kind !== 'node') return no(`a tool is defined on the node, not on \`${formatThing(on)}\``);
  if (typeof d.name !== 'string') return no('a definition needs a `"name"`: the new tool\'s name'); // the agent's tool passes what it was given
  // Unique without regard to case, as the loader has it.
  if ((config.tools ?? []).some((t) => t.name.toLowerCase() === d.name.toLowerCase())) return no(`\`${d.name}\` is already defined on \`${ctx.node}\`, and a definition is changed by hand`);
  const howToName = `name it as \`\${secret:NAME}\` in a header, its value put on \`${ctx.node}\` with \`aven secret set ${d.name} NAME\``;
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
 * file as it was. Throws on an edit that does not fit: `fits` comes first.
 */
export function apply(edit: ConfigEdit, on: Thing, config: ConfigJson, history: readonly HistoryLine[]): Applied {
  if ('define' in edit) {
    return { config: { ...config, tools: [...(config.tools ?? []), edit.define] }, line: { on: lineOn(on), edit, before: null, after: edit.define } };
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
