// Rules (OpenSpec `session-authority`, design D1): the rule, its text form and the one check that
// decides every ask on a node. Pure: it imports nothing, so whatever decides an ask (the chat, the
// command line, the per-call seam, the link between nodes) and the hub can share it.
//
// THE CHECK IS THE MODEL'S. Each function of the kernel below mirrors the definition of
// `openspec/model/aven.qnt` named in the line above it, with its conditions in the model's order, so
// the two read side by side. What the model reads from its constants and its state, the check reads
// from `Facts`, which production answers from the registry, `state.json` and the verified sign-ins;
// `src/fixtures/model/cast.ts` answers it from the model's cast, and a differential test holds the two
// to the same answers. Time is a plain number the check only compares: the model's hours, production's
// milliseconds.
//
// Refinements the model does not have (design D1, D2), each marked "not in the model" where it is:
// - a thing names its node (`tool:server/orders`), none naming the deciding node's: the model's names
//   are global and it looks the node up;
// - a `local` who may be a set: `slack:*`, `slack:T0HARB/*`, `mcp:group:support`;
// - an ask in no organisation's name is heard from a pinned peer (agent messaging between
//   installations as it runs today), where the model hears nobody; it reaches the things of the
//   node's own organisation as things of none (`own-organisation`), so a switch-over changes
//   nothing for a pinned peer;
// - a derived `write` counts only in the session's own conversation;
// - the session an ask comes from has the project its node says (R5): another node's sessions are
//   known here only by the ask.

// ── the kernel's nouns ───────────────────────────────────────────────────────────────────────────

/** Action: call a tool; see a thing; change it (its tools, its rules); open a session in a project; watch, write into or approve for a session. */
export const VERBS = ['call', 'see', 'change', 'open', 'watch', 'write', 'approve'] as const;
export type Verb = (typeof VERBS)[number];
export const KINDS = ['tool', 'session', 'project', 'context', 'node'] as const;
export type Kind = (typeof KINDS)[number];

/**
 * Thing: what a rule is about. `node` names the node that has it; none: the deciding node. A
 * session's name is its conversation key, a context's is its organisation, a node's is empty.
 * `project` is set only on the session an ask comes from (`asking`): its project, as its node says.
 */
export interface Thing {
  kind: Kind;
  name: string;
  node?: string;
  project?: string;
}

/** Who: people, or sessions. `local` is `<surface>:[<tenant>/]<user>`, `<surface>:[<tenant>/]*` or `<surface>:group:<name>`. */
export type Who =
  | { local: string } // Local: a person the node knows from its own machine or chat, or a set of them
  | { member: [org: string, email: string] } // Member: confirmed by the organisation's provider
  | { group: [org: string, name: string] } // InGroup: anybody the organisation's provider puts in the group
  | { from: Thing } // From: the sessions that run in that thing
  | { nodes: string }; // NodesOf: whatever another node of the organisation asks

/** Rule: who may do what to a thing, from `since` until `until` (none: no end), and who said so. `source` is set on a derived rule only: what it is derived from. */
export interface Rule {
  who: Who;
  may: Verb;
  on: Thing;
  since: number;
  until?: number;
  by: string;
  source?: string;
}
/** A rule as its text says it: the node stamps the rest. */
export type RuleText = Pick<Rule, 'who' | 'may' | 'on' | 'until'>;

/** Edit: what a change asks for. The model's NoEdit is an ask without one. */
export type Edit =
  | { allow: RuleText }
  | { revoke: RuleText }
  | { addTool: Thing }
  | { removeTool: Thing }
  | { undoLast: true };

/** Ask: somebody wants to do something to a thing. The deciding node is `Facts.node`, the model's `to`. */
export interface Ask {
  id: string;
  /** The node it comes from: the deciding node itself when it starts there. */
  from: string;
  /** The organisation it is made in; none on the node itself, or from a pinned peer. */
  org?: string;
  /** For whom: a session's owner, or the person asking. None: nobody (a routine's session). */
  person?: string;
  /** The session that asks. `project` is its node's word; `node` is where it runs, `from` when absent (only the model's asks say otherwise). */
  session?: { id: string; project: string; node?: string };
  act: Verb;
  on: Thing;
  /** Not in the model: the conversation key where a person's ask was made. */
  conversation?: string;
  edit?: Edit;
  /** For the record: who spoke in the session, or asked in the chat. */
  speaker?: string;
  /** For the record: who approved a risky call. */
  approver?: string;
}

export interface SignIn {
  person: string;
  groups: readonly string[];
}

/** What the check reads from the model's constants and state, as the deciding node knows it. */
export interface Facts {
  /** The deciding node: the model's `a.to`. */
  node: string;
  /** Nodes: where an ask may come from, this node included (`maySession` asks from each). */
  nodes: readonly string[];
  now: number;
  /** MaxGrant: the longest a rule for one session may last. */
  maxGrant: number;
  /** localOps.get(node): the node's operators; the command line asks as `cli`, one of them. Never asked about nobody (''): the kernel answers that itself. */
  operator(person: string): boolean;
  /** sessionProject: the project of a session of this node; '' for none. */
  sessionProject(session: Thing): string;
  /** owner: who opened a session; '' only for a session that exists and nobody owns (a routine's, a poller's, another agent's task). */
  owner(session: Thing): string;
  /** projectOrg: the organisation whose context holds a project; '' for none. */
  projectOrg(project: Thing): string;
  /** hasCtx(node, o): this node holds the organisation. */
  holds(org: string): boolean;
  /** accepts(b, o, n), in an organisation: `n` is a member node of `b`'s organisation `o` — admitted with its key, and not removed as far as `b` knows. */
  member(b: string, org: string, n: string): boolean;
  /** validSignIns(b, o, n): the sign-ins node `b` verifies for node `n` in organisation `o` (for another node `b`: what it told this one). They name people; they make no node a member. */
  validSignIns(b: string, org: string, n: string): readonly SignIn[];
  /** cfg.plugged: the names of the tools plugged into a project. */
  plugged(project: Thing): ReadonlySet<string>;
  /** Risky: the tool's holder says its calls wait for an approval. */
  risky(tool: Thing): boolean;
  /** lastToolEdit(p) is not empty: a tool edit of the project to undo. */
  lastToolEdit(project: Thing): boolean;
  /** Not in the model: a pinned peer, heard in no organisation's name. */
  peer(node: string): boolean;
  /** Not in the model (`own-organisation`): the node's own organisation; absent or '' for none. */
  ownOrg?: string;
  /** Not in the model: the groups the node's own people's endpoint says a person is in. */
  localGroups(person: string): ReadonlySet<string>;
}

export type Verdict = { ok: true; by: 'owner' | 'operator' | Rule } | { ok: false };
const NO: Verdict = { ok: false };

// ── the kernel ───────────────────────────────────────────────────────────────────────────────────

// nodeOf
export const nodeOf = (x: Thing, f: Facts): string => x.node ?? f.node;

// x == y: one thing, wherever it is named from
export const sameThing = (x: Thing, y: Thing, f: Facts): boolean =>
  x.kind === y.kind && x.name === y.name && nodeOf(x, f) === nodeOf(y, f);

// projectOf(sessionOf(x)): this node's state knows its sessions; another node's session has what that node said
export const projectOf = (x: Thing, f: Facts): string =>
  x.kind !== 'session' ? '' : nodeOf(x, f) === f.node ? f.sessionProject(x) : (x.project ?? '');

// thingOrg
export function thingOrg(x: Thing, f: Facts): string {
  if (x.kind === 'session') return f.projectOrg({ kind: 'project', name: projectOf(x, f), node: nodeOf(x, f) });
  if (x.kind === 'project') return f.projectOrg(x);
  return x.kind === 'context' ? x.name : '';
}

// inside: a node holds its tools, contexts, projects and sessions; a context its projects and their sessions; a project its sessions
export function inside(x: Thing, y: Thing, f: Facts): boolean {
  if (y.kind === 'node') return nodeOf(x, f) === nodeOf(y, f);
  if (y.kind === 'context') return nodeOf(x, f) === nodeOf(y, f) && thingOrg(x, f) === y.name;
  // not in the model: a project's name is its node's
  if (y.kind === 'project') return projectOf(x, f) === y.name && nodeOf(x, f) === nodeOf(y, f);
  return false;
}

// within
export const within = (x: Thing, y: Thing, f: Facts): boolean => sameThing(x, y, f) || inside(x, y, f);

// owns: a session's owner is who opened it; everything else on the node is its operators'. Nobody owns
// nothing: the model's `localOps` never holds "", production's operator list may say yes to anybody
// (`isOperatorNow` with no list), and a routine's session would then own the node.
export const owns = (p: string, x: Thing, f: Facts): boolean =>
  p !== '' && (x.kind === 'session' ? f.owner(x) === p : nodeOf(x, f) === f.node && f.operator(p));

// accepts: `n` is a member node of `b`'s organisation `o`; not in the model: in no organisation's name, a pinned peer of this node
export const accepts = (b: string, o: string, n: string, f: Facts): boolean =>
  o === '' ? b === f.node && f.peer(n) : f.member(b, o, n);

// proves
export const proves = (b: string, o: string, n: string, p: string, f: Facts): boolean =>
  f.validSignIns(b, o, n).some((s) => s.person === p);

// provenGroups
export const provenGroups = (b: string, o: string, n: string, p: string, f: Facts): ReadonlySet<string> =>
  new Set(f.validSignIns(b, o, n).filter((s) => s.person === p).flatMap((s) => s.groups));

// inForce
export const inForce = (r: Rule, f: Facts): boolean => r.since <= f.now && (r.until === undefined || f.now < r.until);

/**
 * Not in the model (shared-tools D19): a project's memory is the tool `memory-<slug>` of its node and belongs to its
 * project's organisation, though it is no part of that context: `inside` reads `thingOrg`, so a rule on a context
 * opens none. '' for every other thing.
 */
export const MEMORY_TOOL = 'memory-';
export const memoryOrg = (x: Thing, f: Facts): string =>
  x.kind === 'tool' && x.name.startsWith(MEMORY_TOOL)
    ? f.projectOrg({ kind: 'project', name: x.name.slice(MEMORY_TOOL.length), node: nodeOf(x, f) }) : '';
/**
 * Not in the model (`own-organisation`): a thing's organisation as an ask sees it. To a pinned peer's ask, made in no
 * organisation's name from another node, the node's own organisation's things are things of none, as they were
 * before the node had one.
 */
const seenOrg = (x: string, o: string, a: Ask, f: Facts): string =>
  o === '' && a.from !== f.node && x !== '' && x === (f.ownOrg ?? '') ? '' : x;
/** Its organisation's word reaches a memory, and so does a session of this node that speaks in no organisation's name; another organisation's never. */
const reachesMemory = (o: string, a: Ask, f: Facts): boolean => {
  const m = seenOrg(memoryOrg(a.on, f), o, a, f);
  return m === '' || m === o || (o === '' && a.from === f.node);
};

// reaches: an organisation's word counts only for its own things, and only in an ask made in its name
export const reaches = (o: string, a: Ask, f: Facts): boolean => {
  const t = seenOrg(thingOrg(a.on, f), o, a, f);
  return (t === '' || t === o) && reachesMemory(o, a, f) && (a.from === f.node || (a.org ?? '') === o);
};

/** The session an ask comes from, as a thing. */
const asking = (a: Ask): Thing | undefined =>
  a.session && { kind: 'session', name: a.session.id, node: a.session.node ?? a.from, project: a.session.project };

/** Not in the model: one person, or the set `<surface>:*` (the home tenant), `<surface>:<tenant>/*` or `<surface>:group:<g>` (as the node's endpoint says). */
function localCovers(w: string, p: string, f: Facts): boolean {
  if (w === p) return true;
  const at = w.indexOf(':') + 1;
  if (at === 0 || p.slice(0, at) !== w.slice(0, at)) return false;
  const set = w.slice(at);
  const id = p.slice(at);
  if (set === '*') return !id.includes('/');
  if (set.endsWith('/*')) return id.startsWith(set.slice(0, -1)) && !id.slice(set.length - 1).includes('/');
  return set.startsWith('group:') && f.localGroups(p).has(set.slice('group:'.length));
}

// covers: judged by the deciding node, from what it can verify itself
export function covers(w: Who, a: Ask, f: Facts): boolean {
  const p = a.person ?? '';
  if ('local' in w) return a.from === f.node && localCovers(w.local, p, f);
  if ('member' in w) return w.member[1] === p && reaches(w.member[0], a, f) && proves(f.node, w.member[0], a.from, p, f);
  if ('group' in w) return reaches(w.group[0], a, f) && provenGroups(f.node, w.group[0], a.from, p, f).has(w.group[1]);
  if ('from' in w) {
    const s = asking(a);
    return s !== undefined && nodeOf(s, f) === a.from && within(s, w.from, f) && reaches(thingOrg(s, f), a, f);
  }
  return a.from !== f.node && reaches(w.nodes, a, f);
}

/** Not in the model (design D2): a derived `write` answers who may post in a conversation, so it covers only an ask made in the session's own one. */
const inItsConversation = (r: Rule, a: Ask): boolean =>
  r.source === undefined || r.may !== 'write' || a.conversation === a.on.name;

// allowed: THE CHECK
export function allowed(a: Ask, rules: readonly Rule[], f: Facts): Verdict {
  const p = a.person ?? '';
  if (nodeOf(a.on, f) !== f.node) return NO;
  if (!(a.from === f.node || accepts(f.node, a.org ?? '', a.from, f))) return NO;
  if (a.from === f.node && owns(p, a.on, f)) return { ok: true, by: 'owner' };
  if (a.from === f.node && a.act === 'change' && p !== '' && f.operator(p)) return { ok: true, by: 'operator' };
  const r = rules.find((x) => x.may === a.act && within(a.on, x.on, f) && inForce(x, f) && covers(x.who, a, f) && inItsConversation(x, a));
  return r ? { ok: true, by: r } : NO;
}

// ── what a change may ask for ────────────────────────────────────────────────────────────────────

function sameWho(v: Who, w: Who, f: Facts): boolean {
  if ('from' in v) return 'from' in w && sameThing(v.from, w.from, f);
  if ('local' in v) return 'local' in w && v.local === w.local;
  if ('nodes' in v) return 'nodes' in w && v.nodes === w.nodes;
  if ('member' in v) return 'member' in w && v.member[0] === w.member[0] && v.member[1] === w.member[1];
  return 'group' in w && v.group[0] === w.group[0] && v.group[1] === w.group[1];
}

// same
export const same = (r1: RuleText, r2: RuleText, f: Facts): boolean =>
  sameWho(r1.who, r2.who, f) && r1.may === r2.may && sameThing(r1.on, r2.on, f);

// opensTo: could this who cover an ask from node `n`, made in organisation `o`?
export function opensTo(w: Who, o: string, n: string, f: Facts): boolean {
  if ('member' in w) return w.member[0] === o;
  if ('group' in w) return w.group[0] === o;
  if ('nodes' in w) return w.nodes === o;
  if ('from' in w) return nodeOf(w.from, f) === n;
  return false;
}

// contextOrg
export const contextOrg = (x: Thing): string => (x.kind === 'context' ? x.name : '');

// namesOrg
export function namesOrg(w: Who): string {
  if ('member' in w) return w.member[0];
  if ('group' in w) return w.group[0];
  if ('nodes' in w) return w.nodes;
  return 'from' in w ? contextOrg(w.from) : '';
}

// orgsNamed
export const orgsNamed = (r: RuleText): string[] => [...new Set([namesOrg(r.who), contextOrg(r.on)])].filter((o) => o !== '');

// timeBoxed: a rule for one session ends, unless that session is nobody's and on the deciding node
export const timeBoxed = (w: Who, f: Facts): boolean =>
  'from' in w && w.from.kind === 'session' && !(f.owner(w.from) === '' && nodeOf(w.from, f) === f.node);

// plugged
export const plugged = (p: Thing, f: Facts): ReadonlySet<string> => (p.kind === 'project' ? f.plugged(p) : new Set());

// available: a tool of the project's own node, or one a `call` rule opens to it, on a node that accepts it
export function available(p: Thing, t: Thing, rules: readonly Rule[], f: Facts): boolean {
  // not in the model: a memory is plugged into a project of its own organisation or of none (shared-tools D19)
  const sameOrg = memoryOrg(t, f) === '' || thingOrg(p, f) === '' || memoryOrg(t, f) === thingOrg(p, f);
  return p.kind === 'project' && sameOrg && (nodeOf(t, f) === nodeOf(p, f) || (
    accepts(nodeOf(t, f), thingOrg(p, f), nodeOf(p, f), f) &&
    rules.some((r) => within(t, r.on, f) && r.may === 'call' && inForce(r, f) && opensTo(r.who, thingOrg(p, f), nodeOf(p, f), f))));
}

// fits: the edit makes sense for the thing asked about
export function fits(a: Ask, rules: readonly Rule[], f: Facts): boolean {
  const e = a.edit;
  const change = a.act === 'change';
  if (e === undefined) return !change;
  if ('addTool' in e) return change && available(a.on, e.addTool, rules, f) && !plugged(a.on, f).has(e.addTool.name);
  if ('removeTool' in e) return change && plugged(a.on, f).has(e.removeTool.name);
  if ('undoLast' in e) return change && f.lastToolEdit(a.on);
  if ('allow' in e) {
    const r = e.allow;
    // An end is a moment: one that is no finite number (a duration past what a number holds) is kept by nobody.
    return change && sameThing(r.on, a.on, f) && (r.until === undefined || (Number.isFinite(r.until) && r.until > f.now)) &&
      orgsNamed(r).every((o) => f.holds(o)) &&
      (!timeBoxed(r.who, f) || (r.until !== undefined && r.until - f.now <= f.maxGrant));
  }
  return change && sameThing(e.revoke.on, a.on, f) && rules.some((x) => same(x, e.revoke, f));
}

// perform's stamp: the node writes who asked and when; what the ask says of them does not count
export const stamp = (r: RuleText, a: Ask, f: Facts): Rule =>
  ({ who: r.who, may: r.may, on: r.on, until: r.until, since: f.now, by: a.person ?? '' });

/** Not in the model: a rule written without an end, for one session that has to end, lasts 30 minutes (production time). */
export const DEFAULT_END_MS = 30 * 60_000;
/** Production's `Facts.maxGrant`: today's `/aven grant` limit. */
export const LONGEST_GRANT_MS = 4 * 60 * 60_000;
export const withDefaultEnd = (r: RuleText, f: Facts): RuleText =>
  r.until === undefined && timeBoxed(r.who, f) ? { ...r, until: f.now + DEFAULT_END_MS } : r;

// ── before a session asks ────────────────────────────────────────────────────────────────────────

// maySession: may this person do this to that session, from the session's own node or from a node they are signed in on?
// Not in the model: on this node a person writes in the session's own conversation, so its derived `write` counts.
export const maySession = (s: Thing | undefined, p: string, act: Verb, rules: readonly Rule[], f: Facts): boolean =>
  s !== undefined && f.nodes.some((n) => allowed({
    id: '', from: n, org: n === nodeOf(s, f) ? '' : thingOrg(s, f), person: p, act, on: s,
    conversation: s.name, speaker: p, approver: p,
  }, rules, f).ok);

// hostAllows: what the session's node checks before the session asks; `f` is that node's.
// Whoever spoke may write into the session (nobody speaks only in nobody's session); a tool is
// plugged into its project; a risky call has the approval of somebody who may approve for it.
export function beforeAsking(a: Ask, rules: readonly Rule[], f: Facts): boolean {
  const s = asking(a);
  const speaker = a.speaker ?? '';
  const tool = a.on.kind === 'tool';
  return ((speaker === '' && (s === undefined || f.owner(s) === '')) || maySession(s, speaker, 'write', rules, f)) &&
    (!tool || (s !== undefined && f.plugged({ kind: 'project', name: projectOf(s, f), node: nodeOf(s, f) }).has(a.on.name))) &&
    (!(tool && f.risky(a.on)) || maySession(s, a.approver ?? '', 'approve', rules, f));
}

// ── the text form: `<who> <verb> <what> [until <time>]` ──────────────────────────────────────────

/** The chat drivers (`src/chat/drivers.ts`; `node-chat` is people of other nodes, as those name them) and the people's endpoint: the first word of a person the node knows. */
const SURFACES: readonly string[] = ['slack', 'teams', 'web', 'whatsapp', 'node-chat', 'mcp'];
/** No organisation is named like these (block 2 refuses such names): the text form would read it as something else. */
const RESERVED = new Set<string>([...SURFACES, ...KINDS, 'nodes']);
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const EMAIL_RE = /^[^\s@:/]+@[^\s@:/]+$/;
const USAGE = 'A rule reads `<who> <verb> <what> [until <time>]`.';
const THINGS = '`tool:<name>`, `session:<id>`, `project:<slug>`, `context:<org>` or `node`, with `<node>/` before the name of another node\'s';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

class RuleSyntax extends Error {}
const fail = (message: string): never => {
  throw new RuleSyntax(message);
};

function orgName(s: string): string {
  if (RESERVED.has(s)) fail(`\`${s}\` cannot name an organisation: the word is taken.`);
  if (!NAME_RE.test(s)) fail(`\`${s}\` is not an organisation's name.`);
  return s;
}
function nodeName(s: string): string {
  if (!NAME_RE.test(s)) fail(`\`${s}\` is not a node's name.`);
  return s;
}

/** `<kind>:[<node>/]<name>`, `node` or `node:<node>`. A `<node>/` prefix is a segment without `:` before the first `/`. */
function thingFrom(s: string): Thing {
  if (s === 'node') return { kind: 'node', name: '' };
  const colon = s.indexOf(':');
  const kind = KINDS.find((k) => k === s.slice(0, colon));
  let name = s.slice(colon + 1);
  if (colon < 0 || kind === undefined || name === '') return fail(`\`${s}\` is not a thing: ${THINGS}.`);
  if (kind === 'node') return { kind, name: '', node: nodeName(name) };
  const slash = name.indexOf('/');
  const node = slash > 0 && !name.slice(0, slash).includes(':') ? nodeName(name.slice(0, slash)) : undefined;
  if (node !== undefined) name = name.slice(slash + 1);
  if (name === '') fail(`\`${s}\` is not a thing: ${THINGS}.`);
  if (kind === 'context') orgName(name);
  return node === undefined ? { kind, name } : { kind, name, node };
}

/** The first word before `:` is a surface, a kind, `nodes`, or else an organisation. */
function parseWho(s: string): Who {
  const colon = s.indexOf(':');
  const head = colon < 0 ? s : s.slice(0, colon);
  const rest = s.slice(colon + 1);
  if (SURFACES.includes(head)) return colon > 0 && rest !== '' ? { local: s } : fail(`\`${s}\` names nobody: \`${head}:<id>\`, \`${head}:*\` or \`${head}:group:<name>\`.`);
  if ((KINDS as readonly string[]).includes(head)) return { from: thingFrom(s) };
  if (colon < 0 || rest === '') return fail(`\`${s}\` is not a who: a person (\`slack:<id>\`, \`<org>:<e-mail>\`), a group (\`<org>:group:<name>\`), a thing's sessions or \`nodes:<org>\`.`);
  if (head === 'nodes') return { nodes: orgName(rest) };
  const org = orgName(head);
  if (rest.startsWith('group:') && rest.length > 'group:'.length) return { group: [org, rest.slice('group:'.length)] };
  return EMAIL_RE.test(rest) ? { member: [org, rest] } : fail(`\`${s}\` is not a who: \`${org}:<e-mail>\` or \`${org}:group:<name>\`.`);
}

const pad = (n: number): string => String(n).padStart(2, '0');
/** The wall clock in `tz` at `t`, to the minute, as if it were UTC. */
function wall(t: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(t);
  const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
}
/** The moment the wall clock in `tz` reads `w` (a wall-clock time written as UTC). */
function zoned(w: number, tz: string): number {
  const t = w - (wall(w, tz) - w);
  return w - (wall(t, tz) - t);
}

/** `HH:MM` (the next such minute after `now`), `YYYY-MM-DDTHH:MM` (in `tz`), or the command's `for <n>m|<n>h`. */
function parseEnd(word: string, value: string, now: number, tz: string): number {
  if (word === 'for') {
    const m = /^([1-9]\d*)(m|h)$/.exec(value);
    return m ? now + Number(m[1]) * (m[2] === 'h' ? 60 : 1) * MINUTE : fail(`\`for ${value}\`: a duration reads \`<n>m\` or \`<n>h\`.`);
  }
  const m = /^(?:(\d{4})-(\d{2})-(\d{2})T)?(\d{2}):(\d{2})$/.exec(value);
  if (word !== 'until' || !m || Number(m[4]) > 23 || Number(m[5]) > 59) return fail(`${USAGE} A time reads \`HH:MM\` or \`YYYY-MM-DDTHH:MM\`.`);
  if (m[1] !== undefined) {
    const w = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
    const d = new Date(w);
    return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? zoned(w, tz) : fail(`\`${value}\` is no date.`);
  }
  const today = new Date(wall(now, tz));
  const w = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), Number(m[4]), Number(m[5]));
  const t = zoned(w, tz);
  return t > now ? t : zoned(w + DAY, tz);
}
/** `HH:MM` within the next day, else `YYYY-MM-DDTHH:MM`, in `tz`. */
function formatEnd(t: number, now: number, tz: string): string {
  const d = new Date(wall(t, tz));
  const hm = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  return t > now && t - now < DAY ? hm : `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${hm}`;
}

function parsed<T>(read: () => T): T | { error: string } {
  try {
    return read();
  } catch (e) {
    if (e instanceof RuleSyntax) return { error: e.message };
    throw e;
  }
}

/** The text of a rule: `<who> <verb> <what> [until <time>]`; the command's `for <n>m|<n>h` is read as its end. Refused with a sentence that says why. */
export const parseRule = (text: string, now: number, tz: string): RuleText | { error: string } =>
  parsed(() => {
    const w = text.trim().split(/\s+/);
    if (w.length !== 3 && w.length !== 5) fail(USAGE);
    const may = VERBS.find((v) => v === w[1]) ?? fail(`\`${w[1]}\` is no verb: ${VERBS.slice(0, -1).join(', ')} or ${VERBS.at(-1)}.`);
    const r: RuleText = { who: parseWho(w[0]), may, on: thingFrom(w[2]) };
    return w.length === 5 ? { ...r, until: parseEnd(w[3], w[4], now, tz) } : r;
  });

/** A thing's text, as `rules [<what>]` names it. */
export const parseThing = (text: string): Thing | { error: string } => parsed(() => thingFrom(text.trim()));

export const formatThing = (x: Thing): string =>
  x.kind === 'node' ? (x.node === undefined ? 'node' : `node:${x.node}`) : `${x.kind}:${x.node === undefined ? '' : `${x.node}/`}${x.name}`;

export function formatWho(w: Who): string {
  if ('local' in w) return w.local;
  if ('member' in w) return `${w.member[0]}:${w.member[1]}`;
  if ('group' in w) return `${w.group[0]}:group:${w.group[1]}`;
  return 'from' in w ? formatThing(w.from) : `nodes:${w.nodes}`;
}

export const formatRule = (r: RuleText, now: number, tz: string): string =>
  `${formatWho(r.who)} ${r.may} ${formatThing(r.on)}${r.until === undefined ? '' : ` until ${formatEnd(r.until, now, tz)}`}`;
