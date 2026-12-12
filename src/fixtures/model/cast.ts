// The model's cast (openspec/model/aven.qnt, "the cast" and "the beginning"), transcribed, and the
// converters from the model's JSON to the shapes of src/rules.ts. It is the fixture of the story tests
// (src/rules.test.ts) and of the differential test that holds src/rules.ts to the model's own answers.
//
// The model's JSON: a sum type with a payload is `{ tag, value }`, a tuple payload an array, a sum type
// without one its name (`"Call"`, `"NoEdit"`, `"UndoLast"`); `""` is nobody or none. The model's names
// are global and a thing's node is looked up in the cast, so `thingOf` writes the node into every
// thing it converts. Facts are a node's: decide an ask with the facts of its `to`, and check before a
// session asks with the facts of the session's node:
//
//   allowed(askOf(j), rules, factsOf(state, j.to))
//   fits(askOf(j), rules, factsOf(state, j.to, lastEdit))
//   beforeAsking(askOf(j), rules, factsOf(state, hostOf(j.session)))   // the model's hostAllows(j.session, j.on, j.speaker, j.approver)
//
// where `rules = state.rules.map(ruleOf)`.
import type { Ask, Edit, Facts, Rule, Thing, Verb, Who } from '../../rules.js';

// ── the model's JSON ─────────────────────────────────────────────────────────────────────────────
export type ModelThing =
  | { tag: 'ATool' | 'ASession' | 'AProject' | 'ANode'; value: string }
  | { tag: 'AContext'; value: [node: string, org: string] };
export type ModelWho =
  | { tag: 'Local' | 'NodesOf'; value: string }
  | { tag: 'Member' | 'InGroup'; value: [org: string, name: string] }
  | { tag: 'From'; value: ModelThing };
export type ModelAction = 'Call' | 'See' | 'Change' | 'Open' | 'Watch' | 'Write' | 'Approve';
export interface ModelRule { who: ModelWho; may: ModelAction; on: ModelThing; since: number; until: number; by: string }
export type ModelEdit =
  | 'NoEdit'
  | 'UndoLast'
  | { tag: 'AddTool' | 'RemoveTool'; value: string }
  | { tag: 'Allow' | 'Revoke'; value: ModelRule };
export interface ModelAsk {
  id: number; from: string; to: string; org: string; person: string; session: string;
  act: ModelAction; on: ModelThing; edit: ModelEdit; speaker: string; approver: string;
}
export interface ModelSignIn { provider: string; person: string; groups: string[]; node: string; until: number }
/** What a node holds of an organisation: whose key it took, the provider its newest entry names (`''`: none), and the nodes that entry removed. */
export interface ModelPin { key: string; provider: string; removed: string[] }
/** An organisation's key signed for a node. */
export interface ModelAdmission { key: string; node: string }
export interface ModelState {
  now: number;
  pins: Record<string, Record<string, ModelPin>>;
  admissions: ModelAdmission[];
  rules: ModelRule[];
  plugged: Record<string, string[]>;
  signIns: ModelSignIn[];
}

const get = <T>(m: Record<string, T>, k: string, none: T): T => (Object.hasOwn(m, k) ? m[k] : none);

// ── the cast (all names are fictional) ───────────────────────────────────────────────────────────
export const Nodes = ['laptop', 'server', 'vm', 'stray'];
export const People = ['owen', 'mira', 'sam', 'eve'];
export const Orgs = ['bluefin', 'harbor'];
export const Providers = ['idpBluefin', 'idpHarbor', 'idpEve'];
export const Groups = ['staff', 'support', 'operators'];
export const Tools = ['monitoring', 'orders', 'notes'];
export const Projects = ['caldora', 'shop', 'harborsite', 'clientsite'];
export const Sessions = ['s1', 's2', 's3', 's4', 's5', 's6', 's7'];

/** How long a sign-in is good for. */
export const L = 3;
/** The longest a rule for one session (a grant) may last. */
export const MaxGrant = 2;
export const MaxTime = 7;
export const Forever = 1000;

export const realKey: Record<string, string> = { bluefin: 'keyBluefin', harbor: 'keyHarbor' };
/** The accounts each provider has. idpEve is run by an attacker: it confirms anybody. */
export const accounts0: Record<string, string[]> = {
  idpBluefin: ['owen', 'mira', 'sam'],
  idpHarbor: ['owen', 'eve'],
  idpEve: People,
};
/** The groups a provider puts a person in. */
export function groupsAt(pr: string, p: string): string[] {
  if (pr === 'idpEve') return Groups;
  if (pr === 'idpBluefin') return p === 'mira' ? ['staff', 'operators'] : p === 'sam' ? ['staff', 'support'] : ['staff'];
  return p === 'owen' ? ['staff', 'operators'] : ['staff'];
}

export const holder: Record<string, string> = { monitoring: 'server', orders: 'server', notes: 'laptop' };
export const Risky = ['orders'];
export const projectNode: Record<string, string> = { caldora: 'laptop', shop: 'server', harborsite: 'laptop', clientsite: 'vm' };
export const projectOrg: Record<string, string> = { caldora: 'bluefin', shop: 'bluefin', harborsite: 'harbor', clientsite: 'bluefin' };
export const sessionProject: Record<string, string> = {
  s1: 'caldora', s2: 'shop', s3: 'harborsite', s4: 'clientsite', s5: 'shop', s6: 'caldora', s7: 'shop',
};
/** Nobody opened s7: it is the session of a routine. */
export const owner: Record<string, string> = { s1: 'owen', s2: 'sam', s3: 'owen', s4: 'owen', s5: 'mira', s6: 'sam', s7: '' };
export const localOps: Record<string, string[]> = { laptop: ['owen'], server: ['mira'], vm: ['owen'], stray: ['eve'] };
export const Rogue = ['stray'];

export const projectOf = (s: string): string => get(sessionProject, s, '');
export const hostOf = (s: string): string => get(projectNode, projectOf(s), '');
export const orgOf = (s: string): string => get(projectOrg, projectOf(s), '');
export const ownerOf = (s: string): string => get(owner, s, '');

// ── the model's constructors ─────────────────────────────────────────────────────────────────────
export const ATool = (t: string): ModelThing => ({ tag: 'ATool', value: t });
export const ASession = (s: string): ModelThing => ({ tag: 'ASession', value: s });
export const AProject = (p: string): ModelThing => ({ tag: 'AProject', value: p });
export const AContext = (n: string, o: string): ModelThing => ({ tag: 'AContext', value: [n, o] });
export const ANode = (n: string): ModelThing => ({ tag: 'ANode', value: n });
export const Local = (p: string): ModelWho => ({ tag: 'Local', value: p });
export const Member = (o: string, p: string): ModelWho => ({ tag: 'Member', value: [o, p] });
export const InGroup = (o: string, g: string): ModelWho => ({ tag: 'InGroup', value: [o, g] });
export const From = (x: ModelThing): ModelWho => ({ tag: 'From', value: x });
export const NodesOf = (o: string): ModelWho => ({ tag: 'NodesOf', value: o });
export const AddTool = (t: string): ModelEdit => ({ tag: 'AddTool', value: t });
export const RemoveTool = (t: string): ModelEdit => ({ tag: 'RemoveTool', value: t });
export const Allow = (r: ModelRule): ModelEdit => ({ tag: 'Allow', value: r });
export const Revoke = (r: ModelRule): ModelEdit => ({ tag: 'Revoke', value: r });

export const nodeOf = (x: ModelThing): string => {
  switch (x.tag) {
    case 'ATool': return get(holder, x.value, '');
    case 'ASession': return hostOf(x.value);
    case 'AProject': return get(projectNode, x.value, '');
    case 'AContext': return x.value[0];
    case 'ANode': return x.value;
  }
};

export const rule = (w: ModelWho, may: ModelAction, x: ModelThing, until: number): ModelRule =>
  ({ who: w, may, on: x, since: 0, until, by: '' });
export const ruleBy = (w: ModelWho, may: ModelAction, x: ModelThing, by: string): ModelRule =>
  ({ who: w, may, on: x, since: 0, until: Forever, by });

export function mkAsk(i: number, f: string, o: string, p: string, s: string, act: ModelAction, x: ModelThing, e: ModelEdit,
  speaker: string, approver: string): ModelAsk {
  return { id: i, from: f, to: nodeOf(x), org: f === nodeOf(x) ? '' : o, person: p, session: s, act, on: x, edit: e, speaker, approver };
}

// ── the beginning ────────────────────────────────────────────────────────────────────────────────
export const plugged0: Record<string, string[]> = {
  caldora: ['notes', 'monitoring'], shop: ['monitoring', 'orders'], harborsite: [], clientsite: [],
};

/** What the nodes' owners said before the story starts. */
export const rules0: ModelRule[] = [
  // the server opens its monitoring to everybody in Bluefin, and its orders tool to Bluefin's operators
  ruleBy(InGroup('bluefin', 'staff'), 'Call', ATool('monitoring'), 'mira'),
  ruleBy(InGroup('bluefin', 'operators'), 'Call', ATool('orders'), 'mira'),
  // how it works today: what is plugged into the shop project, its sessions may use, whoever owns them
  ruleBy(From(AProject('shop')), 'Call', ATool('monitoring'), 'mira'),
  // how it works today: the shop project's agent answers the organisation's other nodes
  ruleBy(NodesOf('bluefin'), 'Open', AProject('shop'), 'mira'),
  // Owen lets Mira watch his session
  ruleBy(Member('bluefin', 'mira'), 'Watch', ASession('s1'), 'owen'),
  // holding an organisation lets its operators see its context on the node...
  ruleBy(InGroup('bluefin', 'operators'), 'See', AContext('server', 'bluefin'), 'mira'),
  ruleBy(InGroup('bluefin', 'operators'), 'See', AContext('laptop', 'bluefin'), 'owen'),
  ruleBy(InGroup('harbor', 'operators'), 'See', AContext('laptop', 'harbor'), 'owen'),
  // ...and the server lets them change it too: a managed node
  ruleBy(InGroup('bluefin', 'operators'), 'Change', AContext('server', 'bluefin'), 'mira'),
];

/** What a node that joins now holds of an organisation: its key, the provider its entry names, nobody removed. */
export const pin = (o: string, provider = o === 'bluefin' ? 'idpBluefin' : 'idpHarbor'): ModelPin => ({ key: realKey[o]!, provider, removed: [] });
export const pins0: ModelState['pins'] = {
  laptop: { bluefin: pin('bluefin'), harbor: pin('harbor') },
  server: { bluefin: pin('bluefin') },
  vm: {},
  stray: {},
};
export const admissions0: ModelAdmission[] = [
  { key: 'keyBluefin', node: 'server' }, { key: 'keyBluefin', node: 'laptop' }, { key: 'keyHarbor', node: 'laptop' },
];
export const signIns0: ModelSignIn[] = [
  { provider: 'idpBluefin', person: 'owen', groups: groupsAt('idpBluefin', 'owen'), node: 'laptop', until: L },
  { provider: 'idpHarbor', person: 'owen', groups: groupsAt('idpHarbor', 'owen'), node: 'laptop', until: L },
  { provider: 'idpBluefin', person: 'mira', groups: groupsAt('idpBluefin', 'mira'), node: 'server', until: L },
];
/** The model's `init`, as far as the check reads it. */
export const state0: ModelState = { now: 0, pins: pins0, admissions: admissions0, rules: rules0, plugged: plugged0, signIns: signIns0 };

// ── converters ───────────────────────────────────────────────────────────────────────────────────
export function thingOf(j: ModelThing): Thing {
  switch (j.tag) {
    case 'ATool': return { kind: 'tool', name: j.value, node: nodeOf(j) };
    case 'ASession': return { kind: 'session', name: j.value, node: nodeOf(j) };
    case 'AProject': return { kind: 'project', name: j.value, node: nodeOf(j) };
    case 'AContext': return { kind: 'context', name: j.value[1], node: j.value[0] };
    case 'ANode': return { kind: 'node', name: '', node: j.value };
  }
}

export function whoOf(j: ModelWho): Who {
  switch (j.tag) {
    case 'Local': return { local: j.value };
    case 'Member': return { member: [j.value[0], j.value[1]] };
    case 'InGroup': return { group: [j.value[0], j.value[1]] };
    case 'From': return { from: thingOf(j.value) };
    case 'NodesOf': return { nodes: j.value };
  }
}

const verbOf = (j: ModelAction): Verb => j.toLowerCase() as Verb;

/** A rule; the model's `Forever` (and anything past it: its time never gets there) is no end. */
export function ruleOf(j: ModelRule): Rule {
  const r: Rule = { who: whoOf(j.who), may: verbOf(j.may), on: thingOf(j.on), since: j.since, by: j.by };
  return j.until >= Forever ? r : { ...r, until: j.until };
}

export function editOf(j: ModelEdit): Edit | undefined {
  if (j === 'NoEdit') return undefined;
  if (j === 'UndoLast') return { undoLast: true };
  switch (j.tag) {
    case 'AddTool': return { addTool: thingOf(ATool(j.value)) };
    case 'RemoveTool': return { removeTool: thingOf(ATool(j.value)) };
    case 'Allow': return { allow: ruleOf(j.value) };
    case 'Revoke': return { revoke: ruleOf(j.value) };
  }
}

/** An ask, without its `to`: that is whose facts decide it. Its session says where it really runs, which only a claim from another node can belie. */
export function askOf(j: ModelAsk): Ask {
  return {
    id: String(j.id), from: j.from, org: j.org, person: j.person,
    session: j.session === '' ? undefined : { id: j.session, project: projectOf(j.session), node: hostOf(j.session) },
    act: verbOf(j.act), on: thingOf(j.on), edit: editOf(j.edit), speaker: j.speaker, approver: j.approver,
  };
}

/**
 * The facts of node `node` in a model state, as aven.qnt reads them. `lastEdit` names the projects
 * that have a last tool edit (the model's `lastToolEdit`, read from its history), for `UndoLast`.
 */
export function factsOf(st: Omit<ModelState, 'rules'>, node: string, lastEdit: Record<string, true> = {}): Facts {
  const held = (b: string, o: string): ModelPin | undefined => get<ModelPin | undefined>(get(st.pins, b, {}), o, undefined);
  return {
    node,
    nodes: Nodes,
    now: st.now,
    maxGrant: MaxGrant,
    operator: (p) => get(localOps, node, []).includes(p),
    sessionProject: (s) => projectOf(s.name),
    owner: (s) => ownerOf(s.name),
    projectOrg: (p) => get(projectOrg, p.name, ''),
    holds: (o) => held(node, o) !== undefined,
    member: (b, o, n) => {
      const p = held(b, o);
      return p !== undefined && !p.removed.includes(n) && st.admissions.some((a) => a.key === p.key && a.node === n);
    },
    validSignIns: (b, o, n) =>
      st.signIns.filter((s) => s.provider === held(b, o)?.provider && s.node === n && st.now < s.until),
    plugged: (p) => new Set(Projects.includes(p.name) ? get(st.plugged, p.name, []) : []),
    risky: (t) => Risky.includes(t.name),
    lastToolEdit: (p) => Object.hasOwn(lastEdit, p.name),
    peer: () => false,
    localGroups: () => new Set(),
  };
}
