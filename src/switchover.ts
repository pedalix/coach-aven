// Switching an installation over to an own organisation (OpenSpec `own-organisation`, design D1a): what moving its
// projects without the `organisation` field from local (or from the organisation that was its own) into another
// organisation's context widens or ends. Pure: the plane hands in the table in force, the node's facts, the registry's
// projects and the conversations other nodes keep (src/plane.ts), and prints the lines at start — "would change" for
// each organisation held while DEFAULT_ORG is unset, "changed" at the first start after it named one. Nothing is
// refused or rewritten: the operator reads the list in the log of that start and decides.
//
// THE KERNEL DECIDES WHAT CHANGES. A rule is evaluated by `covers` and `within` (src/rules.ts) twice, under the facts
// before and after the move, which differ only in the organisation of the moved projects and in the own organisation;
// what it covers in one and not in the other is reported. The asks it is tried with are one per kind of asker its who
// can cover: a node of the organisation it names (`nodes:`, a member, a group, proven as the rule needs), a session of
// each of this node's projects (`from` a thing of this node), and a session of the named node in each organisation
// held where the node counts it a member (`from` another node's thing, as `Authority.proving` hears it). A rule naming local people is decided on this
// node, by no organisation, and never changes; a pinned peer's ask reaches the own organisation's things as things of
// none (the `rules` delta), so it is not tried either. The things it is tried on are the rule's own thing where it is a
// project, a session or a tool, and otherwise (the node, a context) each of the node's projects and its memory.
import { isHostDriven, projectOrganisation } from './org/own.js';
import { covers, formatRule, inForce, MEMORY_TOOL, nodeOf, within, type Ask, type Facts, type Rule, type SignIn, type Thing } from './rules.js';

export interface SwitchProject {
  slug: string;
  organisation?: unknown;
  driver?: unknown;
  /** The project's `tools` field: `memory-<slug>` is another project's memory. */
  tools?: readonly string[];
}

export interface SwitchInput {
  /** The node's facts now (src/authority.ts): its operators, its sessions' projects and owners. */
  facts: Facts;
  /** The table in force: derived and written rules. */
  rules: readonly Rule[];
  projects: readonly SwitchProject[];
  /** The own organisation before and after the move ('' for none). */
  from: string;
  to: string;
  /** The organisations the node holds: where another node's sessions may ask from. */
  held: readonly string[];
  /** Whether the node counts another node a member node of an organisation (the link's table): only such a node asks in it. */
  member(org: string, node: string): boolean;
  /** The conversations other nodes keep with this node's projects (node-chat): their keys and projects. */
  conversations: readonly { key: string; slug: string }[];
}

export interface SwitchReport {
  /** The projects that move: no `organisation` field, not on the host driver. */
  moved: string[];
  /** Rules that reach something before the move and no longer do. */
  ends: Rule[];
  /** Rules that reach something after the move that they did not before. */
  reaches: Rule[];
  /** A project's plugged memory of another project whose calls the move makes cross organisations (refused). */
  memories: { project: string; memory: string }[];
  /** Conversations other nodes keep with a moved project. */
  conversations: { key: string; slug: string }[];
}

/** A session id and a node name nothing has (no key and no name holds a NUL): the asks below are tried, never made. */
const SESSION = '\u0000switch:';
const OTHER = '\u0000other';
const PERSON = '\u0000person';

/** One kind of asker a rule's who may cover: the ask's fields but its verb and thing, and the sign-ins it shows. */
interface Asker {
  ask: Omit<Ask, 'id' | 'act' | 'on'>;
  signIns?: readonly SignIn[];
}

export function switchReport(i: SwitchInput): SwitchReport {
  const node = i.facts.node;
  const moved = i.projects.filter((p) => (typeof p.organisation !== 'string' || p.organisation === '') && !isHostDriven(p)).map((p) => p.slug);
  const none: SwitchReport = { moved, ends: [], reaches: [], memories: [], conversations: [] };
  if (i.from === i.to || !moved.length) return none;
  const orgOf = (own: string, slug: string): string => {
    const p = i.projects.find((x) => x.slug === slug);
    return p ? projectOrganisation(p, own || undefined) : '';
  };
  /** The node's facts on one side of the move, as one asker's ask sees them. */
  const factsFor = (own: string, k: Asker): Facts => ({
    ...i.facts,
    ownOrg: own,
    // Another node's project is of the organisation its ask is made in (`Authority.proving`); this node's, as the move has it.
    projectOrg: (p) => (p.node !== undefined && p.node !== node ? (p.node === k.ask.from ? (k.ask.org ?? '') : '') : orgOf(own, p.name)),
    sessionProject: (s) => (s.name.startsWith(SESSION) && nodeOf(s, i.facts) === node ? s.name.slice(SESSION.length) : i.facts.sessionProject(s)),
    owner: (s) => (s.name.startsWith(SESSION) ? '' : i.facts.owner(s)),
    member: () => true,
    validSignIns: () => k.signIns ?? [],
    peer: () => false,
  });
  const local = i.projects.map((p) => p.slug);
  const sessionOf = (slug: string): Thing => ({ kind: 'session', name: `${SESSION}${slug}` });
  const askers = (r: Rule): Asker[] => {
    const w = r.who;
    if ('local' in w) return [];
    if ('nodes' in w) return [{ ask: { from: OTHER, org: w.nodes } }];
    if ('member' in w) return [{ ask: { from: OTHER, org: w.member[0], person: w.member[1] }, signIns: [{ person: w.member[1], groups: [] }] }];
    if ('group' in w) return [{ ask: { from: OTHER, org: w.group[0], person: PERSON }, signIns: [{ person: PERSON, groups: [w.group[1]] }] }];
    const s = w.from;
    if (nodeOf(s, i.facts) === node) {
      const ids = s.kind === 'session' ? [{ id: s.name, project: i.facts.sessionProject(s) }] : local.map((slug) => ({ id: sessionOf(slug).name, project: slug }));
      return ids.map((x) => ({ ask: { from: node, session: x } }));
    }
    const project = s.kind === 'project' ? s.name : (s.project ?? '');
    return i.held.filter((org) => i.member(org, s.node!)).map((org) => ({ ask: { from: s.node!, org, session: { id: `${SESSION}${project}`, project, node: s.node! } } }));
  };
  const things = (r: Rule): Thing[] => {
    const on = r.on;
    if (nodeOf(on, i.facts) !== node) return [];
    if (on.kind === 'project' || on.kind === 'tool' || on.kind === 'session') return [on];
    return local.flatMap((slug): Thing[] => [{ kind: 'project', name: slug }, { kind: 'tool', name: `${MEMORY_TOOL}${slug}` }]);
  };
  const covered = (r: Rule, own: string, t: Thing, k: Asker): boolean => {
    const f = factsFor(own, k);
    return within(t, r.on, f) && inForce(r, f) && covers(r.who, { id: '', ...k.ask, act: r.may, on: t, conversation: t.name }, f);
  };
  // Thing by thing and asker by asker: a rule on the node that keeps Bluefin's projects and loses `notes` ends there,
  // and one that loses one thing and gains another (the mark moved) is named both ways.
  const ends: Rule[] = [];
  const reaches: Rule[] = [];
  for (const r of i.rules) {
    let lost = false;
    let gained = false;
    for (const t of things(r)) {
      for (const k of askers(r)) {
        const before = covered(r, i.from, t, k);
        const after = covered(r, i.to, t, k);
        lost ||= before && !after;
        gained ||= !before && after;
      }
    }
    if (lost) ends.push(r);
    if (gained) reaches.push(r);
  }
  // A memory plugged into a project of another organisation is refused at each call (shared-tools, the kernel's `reachesMemory`).
  const crosses = (own: string, project: string, memory: string): boolean => {
    const m = orgOf(own, memory);
    const p = orgOf(own, project);
    return local.includes(memory) && m !== '' && p !== '' && m !== p;
  };
  const memories = i.projects.flatMap((p) =>
    (p.tools ?? []).filter((t) => t.startsWith(MEMORY_TOOL) && !t.includes('/'))
      .filter((t) => crosses(i.to, p.slug, t.slice(MEMORY_TOOL.length)) && !crosses(i.from, p.slug, t.slice(MEMORY_TOOL.length)))
      .map((t) => ({ project: p.slug, memory: t })));
  const conversations = i.conversations.filter((c) => moved.includes(c.slug));
  return { moved, ends, reaches, memories, conversations };
}

const code = (s: string): string => `\`${s}\``;
const ruleText = (r: Rule, now: number, tz: string): string => `${code(formatRule(r, now, tz))}${r.source ? ` (${r.source})` : ''}`;

/**
 * The report as boot lines: a head that says what moves where, then one line for each rule, plug and conversation,
 * once each. `would`: while DEFAULT_ORG is unset, what naming `to` would change; `changed`: what this start changed.
 */
export function switchLines(r: SwitchReport, o: { from: string; to: string; mode: 'would' | 'changed'; now: number; tz: string }): string[] {
  const would = o.mode === 'would';
  const where = o.from ? `${o.from}'s context` : 'local';
  if (!r.moved.length) return [`own organisation: ${would ? `DEFAULT_ORG=${o.to} would move` : `${o.to} moved`} no project: every project here names its organisation, or runs on the host driver.`];
  const head = `own organisation: ${would ? `DEFAULT_ORG=${o.to} would move` : `${o.to} moved`} the projects without "organisation" (${r.moved.map(code).join(', ')}) from ${where} into ${o.to}'s context.`;
  const v = would ? { ends: 'would no longer reach what it reached', reaches: `would reach what it did not`, crosses: 'would cross organisations, and its calls be refused', keeps: 'would be decided with it in' } : { ends: 'no longer reaches what it reached', reaches: 'reaches what it did not', crosses: 'crosses organisations now, and its calls are refused', keeps: 'is decided with it in' };
  const lines = [
    ...r.ends.map((x) => `  - a rule that ${v.ends}: ${ruleText(x, o.now, o.tz)}`),
    ...r.reaches.map((x) => `  - a rule that ${v.reaches}: ${ruleText(x, o.now, o.tz)}`),
    ...r.memories.map((m) => `  - the memory ${code(m.memory)} plugged into ${code(m.project)} ${v.crosses}`),
    ...r.conversations.map((c) => `  - a conversation another node keeps with ${code(c.slug)} (${c.key}) ${v.keeps} ${o.to}'s context`),
  ];
  return [head, ...(lines.length ? lines : [`  nothing else ${would ? 'would change' : 'changed'}: no rule, plugged memory or conversation of another node reaches them differently.`])];
}
