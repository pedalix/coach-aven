// The node's authority at run time (OpenSpec `session-authority`, tasks 4.2–4.4, 5.1's seam and 6.1; design D4,
// D5, D8, D10): the ONE object every later piece asks — the chat's commands, the command line through the bot, the
// per-call seam of a session's tools, the link between nodes. The composition root builds it when `RULES=1` (after
// `rulesAtBoot`); without the flag it does not exist, and nothing here is read or written.
//
// It decides nothing of its own. The check is the kernel's (`src/rules.ts`: `allowed`, `fits`, `beforeAsking`,
// `withDefaultEnd`, `stamp`), over the table of `src/ruletable.ts` (the derived rules of the registry in force and
// state.json, minus the revoked ones, plus the written ones in force — computed at each ask, so a reload or a grant
// counts at the next one). What this module adds is where each of the kernel's `Facts` comes from on a real node,
// and the bookkeeping around a decision: exactly one record line per decided ask (D10), the journal line of an
// `allow` or `revoke` the node acted on (D4).
//
// FACTS COME FROM THE NODE, NEVER FROM THE ASK. Who the node's operators are: its settings and state.json
// (`nodeOperator`). A session's project and owner: state.json's record of the conversation. What is plugged into a
// project and whether a tool is risky: the registry in force — a project's `mcp`, the bot's own servers, its `tools`
// field; the node's own tool definition's `risky`, never what a tool says of itself. An ask's `session.project` is
// its node's word, and for a session of THIS node the kernel reads `sessionProject` instead. What later blocks own
// comes from providers they plug in, each answering "none" until then: the organisations the node holds and the
// sign-ins it verified (block 2), the nodes it knows and its pinned peers (block 4), a project's tool edit to undo
// (block 6), the groups the people's endpoint says a person is in (`mcp:group:<g>`).
//
// An ask a session of this node makes is heard in its owner's name, and with its project, as state.json has them —
// never in the person or project the caller put there (the turn's speaker is no session's owner); an ask that did not
// come over the link is from this node.
//
// WHAT `session:<id>` NAMES (design D5). A session of this node is named by its conversation key, exactly as
// state.json keys it — the tenant and surface prefixes included (`thread:<ts>`, `T0HARB:thread:<ts>`,
// `web:thread:<ts>`, `dm:<conv>:<slug>`, `cron:<id>:<slug>`, `a2a:…`) — or, for a person's own client
// (`shared-tools` D15), by `mcp:<e-mail>:<slug>`. It exists when state.json has the record of exactly that key (its
// project is the record's slug, its owner the record's `owner`, see below), when it is a person's own client (owned by
// `mcp:<e-mail>`, never nobody's), or when it is a routine's `cron:<id>:<slug>` whose routine exists and has not fired
// yet — under the one key `fireRoutine` will give it, its routine's surface and workspace included (nobody's, so its
// node's operators may write it a rule without an end before the first run). Anything else — a key never seen, a
// member of the store's plain object (`constructor`), a routine's key with another prefix, another node's session —
// does not exist here: its owner is `NO_SUCH_SESSION`, which no person is and which never reads as nobody's (a session
// another node runs counts as owned, whatever that node says).
//
// A RECORD'S OWNER is its `owner` as written ('' marks a session nobody owns). A record without one is nobody's — a
// routine's or a poller's thread — unless its key is one only a person opens and it was written before owners were
// kept: `cmd:<user>:<slug>` is then the user's its key names (as turn.ts `turnSpeaker` and `personOfKey` read it), a
// direct message's or an `autofix:` conversation's is `UNKNOWN_OWNER`, owned by nobody a rule can name. An old
// `thread:` record reads as nobody's still: nothing tells it from a routine's run until the turn engine marks those.
import type { ChatDriverName } from './chat/drivers.js';
import { keyFor } from './chat/surfaces.js';
import { log } from './log.js';
import type { Proven } from './org/proof.js';
import type { ProjectsRegistry } from './projects.js';
import { recordLine, type Outcome, type RecordLog, type Via } from './record.js';
import type { ActivityBus } from './activity.js';
import {
  allowed, beforeAsking, fits, formatRule, formatThing, maySession, orgsNamed, projectOf, sameThing, stamp, thingOrg, withDefaultEnd,
  LONGEST_GRANT_MS, type Ask, type Facts, type Rule, type RuleText, type SignIn, type Thing, type Verdict,
  type Verb,
} from './rules.js';
import {
  NO_SUCH_SESSION, UNKNOWN_OWNER, calledDirectly, derive, fold, isOwnerPerson, listRules, listingText, nodeOperator, pluggedInto, staysOf, whoProject,
  type JournalLine, type NodeSettings, type RuleJournal, type RuleState, type RulesListing,
} from './ruletable.js';
import type { ChatRecord, RoutineRecord, Store } from './state.js';
import { splitTeam } from './teamkeys.js';

/** Block 2 (organisation-membership): the organisations the node holds, their member nodes, the sign-ins it verified, a project's organisation. */
export interface Organisations {
  holds(org: string): boolean;
  member(by: string, org: string, node: string): boolean;
  validSignIns(by: string, org: string, node: string): readonly SignIn[];
  projectOrg(project: Thing): string;
  /** The node's own organisation (`own-organisation`); '' or absent for none. */
  own?(): string;
}
/** Block 4 (node): the nodes the node knows besides itself, and its pinned peers. */
export interface Link {
  nodes(): readonly string[];
  peer(node: string): boolean;
}
/** Block 6 (config-writes): whether a project has a tool edit to undo. */
export interface ToolEdits {
  lastToolEdit(project: Thing): boolean;
}
/** The people's endpoint (agent-mcp-endpoint): the groups it says a person (`mcp:<e-mail>`) is in, for `mcp:group:<g>`. */
/** Block 5 (shared-tools): what another node said of its tools, as this node keeps it (the catalogue). Risky is the holder's word. */
export interface RemoteTools {
  risky(tool: Thing): boolean;
}
export interface PeopleGroups {
  groups(person: string): ReadonlySet<string>;
}

/** What the authority reads of state.json; `Store` satisfies it, and nothing here writes it. */
export type AuthorityState = RuleState & Pick<Store, 'getChat' | 'getRoutine'>;

export interface AuthorityDeps {
  settings: NodeSettings;
  /** The registry in force: read at each ask, so `/aven reload` (which swaps it) counts at the next one. */
  registry: () => ProjectsRegistry;
  state: AuthorityState;
  journal: RuleJournal;
  record: Pick<RecordLog, 'write'>;
  /** The node's activity (activity.ts, OpenSpec topology-map D5): each decided ask, beside its record line, except a `see` of the node. */
  activity?: ActivityBus;
  clock: () => number;
  /** The installation's time zone (AVEN_TZ): the ends and the dates `rules` shows. */
  tz: string;
  organisations?: Organisations;
  link?: Link;
  toolEdits?: ToolEdits;
  remote?: RemoteTools;
  people?: PeopleGroups;
}

/** An `allow` or a `revoke`: a change of the rule's thing. */
export type RuleEdit = Ask & { act: 'change'; edit: { allow: RuleText } | { revoke: RuleText } };
/** A change's answer: the journal line as the node kept it, or the refusal's reason. */
export type Changed = { ok: true; line: JournalLine } | { ok: false; why: string };
/** A session's `tools/call`, as the per-call seam (task 5.1) sees it. */
export interface SessionCall {
  id: string;
  /** The session's conversation key. */
  session: string;
  tool: Thing;
  /** Who spoke the turn, as the rules name a person (`<surface>:[<tenant>/]<user>`, turn.ts personOfKey); none: nobody. */
  speaker?: string;
  /** Who approved the call, for a risky tool. */
  approver?: string;
}
export type Called = { ok: true; by: 'owner' | 'operator' | Rule } | { ok: false; why: string };

/**
 * A session's call that no rule lets through. `noRule` is the reason, which the record line keeps alone; `noRuleSaid`
 * is what the session's agent reads, and through it the person: the reason, who decides, and a rule that would let
 * the call. A bare "no rule" left a person guessing whether the bot had failed. Operators' sessions need no rule;
 * `project` is the session's own, absent for a session no project is known for.
 */
export const noRule = (tool: Thing): string => `no rule lets this session call \`${formatThing(tool)}\``;
export const noRuleSaid = (tool: Thing, project: string | undefined): string =>
  project ? `${noRule(tool)}. One of this node's operators can allow it: \`allow project:${project} call ${formatThing(tool)}\` lets every session of \`${project}\` call it` : noRule(tool);
/** Who asks `rules`: an ask without its verb and thing. */
export type Asker = Omit<Ask, 'act' | 'on' | 'edit'>;

export interface Authority {
  /** The kernel's facts for this node at `now`, each from its real source. */
  facts(now: number): Facts;
  /** The table the check reads at `now`. */
  table(now: number): Rule[];
  /** The check, and the ask's one record line. */
  decide(ask: Ask, via: Via): Verdict;
  /** `allow` / `revoke`: the check, the edit's fit, the node's stamp, the journal, the record line. */
  change(ask: RuleEdit, via: Via): Changed;
  /** A session calls a tool: the session's node checks first (`beforeAsking`), then the call is asked in its owner's name. */
  sessionCall(c: SessionCall): Called;
  /**
   * Whether every session of one of this node's projects may call one of its tools, whoever opened it: asked as a
   * session of the project that nobody owns, which has only what the rules give it. False where only a session that
   * one of the node's operators owns calls the tool. For the answer to a plug (changeconfig.ts `callsNeedRule`):
   * plugging a tool in lets nobody call it. Nobody asked, so no record line is written.
   */
  projectCalls(project: string, tool: string): boolean;
  /**
   * Whether a rule lets every session of `project` do `act` on a thing of this node, asked as `projectCalls` asks: for
   * a session of the project that nobody owns. False where only a session one of the node's operators owns may. What
   * a project's agent may propose beyond its own project (src/chat/core/changecommands.ts). No record line.
   */
  projectMay(project: string, act: Verb, on: Thing): boolean;
  /** `rules <what>` as data: a `see` ask on the thing (one record line), and the listing when it is allowed, with the facts it was read at. */
  rules(what: Thing, asker: Asker, via: Via): { ok: true; listing: RulesListing; facts: Facts } | { ok: false; why: string };
  /** The same ask, answered as the text the chat and the command line print. */
  rulesText(what: Thing, asker: Asker, via: Via): { ok: true; text: string } | { ok: false; why: string };
  /**
   * The check alone, with no record line: for a caller that acts on what it lets through and then writes the ask's
   * one line with `record` (the link's step 7, src/messaging/link.ts; a change of the configuration,
   * src/changeconfig.ts). It is `allowed`; an edit belongs to a change; and a rule's edit fits (the kernel's `fits`,
   * as `change` asks it). The model's `deliver` asks two things more, and each is the ACT's to refuse, because its
   * answer has to say so: a tool plugged or taken out, an undo or a project added fits or not where it is made
   * (`changeConfig`: src/changes.ts asks the holder's catalogue, which the kernel's `available` cannot see from
   * here), and a risky call that names nobody who approved is answered `not approved` by the call itself
   * (`shared-tools` D11).
   */
  check(ask: Ask, via: Via): Verdict;
  /**
   * The one record line of an ask its caller checked with `check` or prepared with `sessionAsk`, once it is acted on,
   * refused or unanswered. An ask another node decided and did is `{ ok: true, by: 'node:<name>' }` (record.ts' `Outcome`).
   */
  record(ask: Ask, v: Outcome, via: Via, why?: string): void;
  /**
   * The authority as ONE ask from node `from` sees it: `from` is a member node of the organisation the ask was made in
   * (the link checked its admission), the person the ask's proof names (`p`) is signed in there, or nobody is, and a
   * project of the asking node is of that organisation. Over the same journal, record and state; for that ask, and no longer.
   */
  proving(p: Proven, from: string): Authority;
  /**
   * A session of this node calls a tool ANOTHER node holds: what the session's node checks before the session asks
   * (`beforeAsking`: whoever spoke may write into the session, the tool is plugged into its project, a risky call has
   * its approval), and the ask to send, in the session owner's name and in its project's organisation (`org`, ''
   * for none). Whether the call is allowed is the holder's to say: nothing is decided here, and an ask that goes out
   * leaves no line until its caller writes this node's one line with `record`, with the answer or with none. A
   * refusal here is recorded here.
   */
  sessionAsk(c: SessionCall): { ok: true; ask: Ask; org: string } | { ok: false; why: string };
}

const NO: Verdict = { ok: false };
/** A person's own client's session (shared-tools D15): `mcp:<e-mail>:<slug>`. */
const CLIENT_SESSION = /^mcp:([^\s@:/]+@[^\s@:/]+):([^\s:/]+)$/;
/** A routine's session: `cron:<id>:<slug>` (pollers.ts fireRoutine), behind its tenant and surface prefixes. */
const ROUTINE_SESSION = /^cron:([^:]+):([^:]+)$/;
const HOUR = 3_600_000;
const MINUTE = 60_000;

/** `1h`, `90m`: a duration as `/aven grant` reads it. */
const grantDuration = (ms: number): string => (ms % HOUR === 0 ? `${ms / HOUR}h` : `${Math.ceil(ms / MINUTE)}m`);

export function createAuthority(deps: AuthorityDeps): Authority {
  const { settings, state, journal, record, clock, tz } = deps;
  const node = settings.installation;
  const operator = nodeOperator(state, settings);
  const own = (x: Thing): boolean => x.node === undefined || x.node === node;
  const defaultSurface = settings.surfaces[0];

  /** A record's owner (see the header). */
  function recordOwner(rec: ChatRecord): string {
    if (rec.owner !== undefined) return rec.owner;
    const { surface, tenantId, base } = splitTeam(rec.threadTs);
    const user = base.startsWith('cmd:') ? base.slice('cmd:'.length, base.lastIndexOf(':')) : '';
    const named = surface ?? defaultSurface?.name;
    if (user && named) return `${named}:${tenantId ? `${tenantId}/` : ''}${user}`;
    return /^(dm|cmd|autofix):/.test(base) ? UNKNOWN_OWNER : '';
  }

  /** The key `fireRoutine` (src/pollers.ts) gives a routine's session: its surface unless the default, its workspace unless the default surface's home. */
  const routineKey = (r: RoutineRecord): string =>
    keyFor(r.surface && r.surface !== defaultSurface?.name ? (r.surface as ChatDriverName) : undefined, r.teamId, defaultSurface?.home, `cron:${r.id}:${r.slug}`);

  /** A session of this node: its project and owner, or none known (see the header). */
  function session(x: Thing, reg: ProjectsRegistry): { project: string; owner: string } {
    const none = { project: '', owner: NO_SUCH_SESSION };
    if (!own(x)) return none;
    // The record of exactly this key: the store indexes a plain object, where `constructor` finds Object's own.
    const rec = state.getChat(x.name);
    if (rec?.threadTs === x.name) return { project: rec.slug, owner: recordOwner(rec) };
    const client = CLIENT_SESSION.exec(x.name);
    if (client) return { project: reg.projects.some((p) => p.slug === client[2]) ? client[2]! : '', owner: `mcp:${client[1]}` };
    const id = ROUTINE_SESSION.exec(splitTeam(x.name).base)?.[1];
    const r = id === undefined ? undefined : state.getRoutine(id);
    if (r && r.id === id && routineKey(r) === x.name) return { project: r.slug, owner: '' };
    return none;
  }

  function factsIn(reg: ProjectsRegistry, now: number): Facts {
    const orgs = deps.organisations;
    return {
      node,
      nodes: [...new Set([node, ...(deps.link?.nodes() ?? [])])],
      now,
      maxGrant: LONGEST_GRANT_MS,
      operator,
      sessionProject: (s) => session(s, reg).project,
      owner: (s) => session(s, reg).owner,
      projectOrg: (p) => orgs?.projectOrg(p) ?? '',
      holds: (o) => orgs?.holds(o) ?? false,
      member: (b, o, n) => orgs?.member(b, o, n) ?? false,
      validSignIns: (b, o, n) => orgs?.validSignIns(b, o, n) ?? [],
      // What `pluggedInto` gives (its MCP entries, the bot's own servers), and its `tools` field as written: `notes`
      // or `server/monitoring`, served under the tool's own name (shared-tools D3).
      plugged: (p) => {
        const c = own(p) ? reg.projects.find((x) => x.slug === p.name) : undefined;
        return new Set(c ? [...pluggedInto(c), ...(c.tools ?? []).map((t) => t.slice(t.lastIndexOf('/') + 1))] : []);
      },
      // The holder's word: this node's own definition; another node's tool as that node said it, in the kept catalogue.
      risky: (t) => (own(t) ? (reg.tools ?? []).some((x) => x.name === t.name && x.risky) : (deps.remote?.risky(t) ?? false)),
      lastToolEdit: (p) => deps.toolEdits?.lastToolEdit(p) ?? false,
      peer: (n) => deps.link?.peer(n) ?? false,
      ownOrg: orgs?.own?.() ?? '',
      // The people's endpoint's word about a person's groups, once it plugs it in.
      localGroups: (p) => deps.people?.groups(p) ?? new Set(),
    };
  }

  /** One read of the registry per ask: its facts, the rules derived from it and the table. */
  function snapshot(now: number): { reg: ProjectsRegistry; f: Facts; derived: Rule[]; rules: Rule[] } {
    const reg = deps.registry();
    const f = factsIn(reg, now);
    // The configuration names another node (`messaging.accept`: `<node>/<agent>`) as a written rule does, and counts
    // only for a node whose key was pinned by hand, as it always did: a member node proves a key under a name nobody
    // here chose, so an entry for a name nobody pinned would wait for whoever proves itself under it first (node-login,
    // "A rule names another node only once it proved itself"). A member node is opened by a written rule, which
    // `change` checks when it is written. Read at every ask: a pin taken out takes the entry's rule with it.
    const derived = derive(reg, state, settings, now).filter((r) => !('from' in r.who) || r.who.from.node === undefined || r.who.from.node === node || f.peer(r.who.from.node));
    return { reg, f, derived, rules: journal.table(derived, f, staysOf(settings)) };
  }

  // A thing of this node is written without its node, as this node's own sessions and rules name it: an ask that came
  // over the link names `tool:<this node>/notes`, and its line reads `tool:notes` like every other line about that tool.
  const write = (a: Ask, v: Outcome, via: Via, at: number, why?: string): void => {
    const { node: holder, ...on } = a.on;
    record.write(recordLine(holder === node ? { ...a, on } : a, v, { via, at, ...(why ? { why } : {}) }));
    // A map's own reading (`see node`) is not activity: its viewers would watch each other open it.
    if (deps.activity && !(a.act === 'see' && a.on.kind === 'node')) {
      const mine = a.session && (a.session.node ?? a.from) === node ? a.session.project : undefined;
      deps.activity.publish({ kind: 'ask', via, from: a.from, ...(mine !== undefined ? { project: mine } : {}), may: a.act, on: formatThing(holder === node ? (on as Thing) : a.on), answer: v.ok ? 'done' : 'refused' });
    }
  };

  /**
   * The ask as this node hears it (see the header): from this node unless it came over the link; made by one of this
   * node's sessions, in that session's owner's name and with its project as state.json has them — no person for a
   * session nobody owns or none known here.
   */
  function heard(ask: Ask, via: Via, f: Facts): Ask {
    const a: Ask = via === 'link' ? ask : { ...ask, from: node };
    if (!a.session || a.from !== node || (a.session.node ?? node) !== node) return a;
    const s: Thing = { kind: 'session', name: a.session.id };
    const owner = f.owner(s);
    const { person: _, ...rest } = a;
    return { ...rest, ...(isOwnerPerson(owner) ? { person: owner } : {}), session: { ...a.session, project: f.sessionProject(s) } };
  }

  /**
   * Design D8: a rule about a tool the sandbox calls directly would change nothing the bot sees; where it changes
   * instead. Judged for the project whose sessions the rule is for, when it names one: its own MCP entry is called
   * past the bot even where the bot serves another project a tool of that name.
   */
  function calledPastTheBot(e: RuleEdit['edit'], reg: ProjectsRegistry, f: Facts): string | undefined {
    const now = f.now;
    const r = 'allow' in e ? e.allow : e.revoke;
    if (r.on.kind !== 'tool' || !own(r.on) || !calledDirectly(reg, r.on.name, whoProject(r, f))) return undefined;
    if (r.on.name.startsWith('github.')) {
      const cap = r.on.name.slice('github.'.length);
      const how = 'revoke' in e ? ' off' : r.until !== undefined ? ` ${grantDuration(r.until - now)}` : '';
      return `\`tool:${r.on.name}\` is the GitHub token's, which the sandbox uses directly: a project borrows it for a while with \`/aven grant ${cap}${how}\`, not by a rule`;
    }
    return `\`tool:${r.on.name}\` is an MCP entry the sandbox calls directly, past the bot: only taking the entry out of the project narrows it`;
  }

  /** Why `fits` said no, for the answer; the decision stays `fits`'. */
  function misfit(a: RuleEdit, f: Facts): string {
    const e = a.edit;
    const r = 'allow' in e ? e.allow : e.revoke;
    if (!sameThing(r.on, a.on, f)) return `a rule is written about the thing it changes: this one is about \`${formatThing(r.on)}\`, not \`${formatThing(a.on)}\``;
    if ('revoke' in e) return `no rule \`${formatRule(r, f.now, tz)}\` is in the table`;
    if (r.until !== undefined && r.until <= f.now) return 'the rule would end before it starts';
    const notHeld = orgsNamed(r).filter((o) => !f.holds(o));
    if (notHeld.length) return `this node holds no organisation ${notHeld.map((o) => `\`${o}\``).join(' or ')}`;
    return `a rule for one session ends within ${f.maxGrant / HOUR} hours`;
  }

  /** Why `beforeAsking` said no, for the tool error and the record; the decision stays `beforeAsking`'. */
  function notBefore(a: Ask, rules: readonly Rule[], f: Facts): string {
    const s: Thing = { kind: 'session', name: a.session!.id };
    const speaker = a.speaker ?? '';
    if (!((speaker === '' && f.owner(s) === '') || maySession(s, speaker, 'write', rules, f))) {
      return speaker === '' ? 'nobody speaks in this turn, and only a session nobody owns acts with nobody speaking' : `${speaker} may not write into this session`;
    }
    const project = projectOf(s, f);
    if (!f.plugged({ kind: 'project', name: project }).has(a.on.name)) return `\`${formatThing(a.on)}\` is not plugged into ${project ? `\`project:${project}\`` : 'this session\'s project'}`;
    return `\`${formatThing(a.on)}\` is risky, and ${a.approver ? `${a.approver} may not approve for this session` : 'nobody approved the call'}`;
  }

  /**
   * A session's call as an ask: in the owner's name, never the speaker's; a session nobody owns, or none known here,
   * names nobody. The approver is kept only where an approval counts, as the model's `sessionAsks` keeps it.
   */
  function callOf(c: SessionCall, f: Facts): Ask {
    const s: Thing = { kind: 'session', name: c.session };
    const owner = f.owner(s);
    return {
      id: c.id, from: node,
      ...(isOwnerPerson(owner) ? { person: owner } : {}),
      session: { id: c.session, project: f.sessionProject(s) },
      act: 'call', on: c.tool,
      ...(c.speaker ? { speaker: c.speaker } : {}),
      ...(c.approver && f.risky(c.tool) ? { approver: c.approver } : {}),
    };
  }

  const api: Authority = {
    facts: (now) => factsIn(deps.registry(), now),
    table: (now) => snapshot(now).rules,

    decide(asked, via) {
      const now = clock();
      const { f, rules } = snapshot(now);
      const ask = heard(asked, via, f);
      const v = allowed(ask, rules, f);
      write(ask, v, via, now);
      return v;
    },

    change(ask, via) {
      const now = clock();
      const { reg, f, rules } = snapshot(now);
      const refuse = (why: string, a: Ask = ask): Changed => {
        write(a, NO, via, now, why);
        return { ok: false, why };
      };
      const v = allowed(ask, rules, f);
      if (!v.ok) return refuse(`you may not change \`${formatThing(ask.on)}\`: only its owner, or whom a rule lets change it`);
      const past = calledPastTheBot(ask.edit, reg, f);
      if (past) return refuse(past);
      // The default end comes before the fit: a rule for one session written without an end lasts 30 minutes, and
      // `fits` asks every such rule for an end within the longest grant.
      const a: RuleEdit = 'allow' in ask.edit ? { ...ask, edit: { allow: withDefaultEnd(ask.edit.allow, f) } } : ask;
      if (!fits(a, rules, f)) return refuse(misfit(a, f), a);
      // Block 4 (node-login, "A rule names another node only once it proved itself"): a rule's who names the sessions
      // of another node only once that node proved itself here — a row of the link's table or a pinned peer, which
      // `f.nodes` lists beside this node. Written for a name nobody proved, it would wait for whoever the hub lists
      // under that name first. A revoke only takes away; the rule's thing is this node's already (`allowed` refuses a
      // change of another node's thing).
      const named = 'allow' in a.edit && 'from' in a.edit.allow.who ? a.edit.allow.who.from.node : undefined;
      if (named !== undefined && !f.nodes.includes(named)) return refuse(`\`${named}\` has not proved itself here: a rule names another node only once that node has`, a);
      try {
        if ('allow' in a.edit) journal.allow(stamp(a.edit.allow, a, f), a.id);
        else journal.revoke(a.edit.revoke, a.person ?? '', now, a.id);
      } catch (e) {
        log.error(`rules: the journal could not be written: ${e instanceof Error ? e.message : String(e)}`);
        return refuse(`the rule was not kept: rules.jsonl could not be written${(e as NodeJS.ErrnoException).code ? ` (${(e as NodeJS.ErrnoException).code})` : ''}`, a);
      }
      write(a, v, via, now);
      return { ok: true, line: journal.read().at(-1)! };
    },

    sessionCall(c) {
      const now = clock();
      const { f, rules } = snapshot(now);
      const ask = callOf(c, f);
      if (!beforeAsking(ask, rules, f)) {
        const why = notBefore(ask, rules, f);
        write(ask, NO, 'session', now, why);
        return { ok: false, why };
      }
      const v = allowed(ask, rules, f);
      write(ask, v, 'session', now, v.ok ? undefined : noRule(c.tool));
      return v.ok ? v : { ok: false, why: noRuleSaid(c.tool, ask.session?.project) };
    },

    projectCalls(project, tool) {
      return api.projectMay(project, 'call', { kind: 'tool', name: tool });
    },

    projectMay(project, act, on) {
      const { f, rules } = snapshot(clock());
      // A session id nothing has (no key holds a NUL): the facts answer for it alone, as a session of `project` that
      // nobody owns; every other session keeps its own answer.
      const probe = '\u0000any';
      const g: Facts = { ...f, sessionProject: (s) => (s.name === probe ? project : f.sessionProject(s)), owner: (s) => (s.name === probe ? '' : f.owner(s)) };
      return allowed({ id: probe, from: f.node, act, on, session: { id: probe, project } }, rules, g).ok;
    },

    check(asked, via) {
      const { f, rules } = snapshot(clock());
      const ask = heard(asked, via, f);
      const v = allowed(ask, rules, f);
      const e = ask.edit;
      if (!v.ok || e === undefined) return v;
      if (ask.act !== 'change') return NO;
      if (!('allow' in e || 'revoke' in e)) return v;
      // The default end before the fit, as `change` has it.
      return fits('allow' in e ? { ...ask, edit: { allow: withDefaultEnd(e.allow, f) } } : ask, rules, f) ? v : NO;
    },

    record(asked, v, via, why) {
      const now = clock();
      write(heard(asked, via, factsIn(deps.registry(), now)), v, via, now, why);
    },

    proving(p, from) {
      const base = deps.organisations;
      const holds = (o: string): boolean => base?.holds(o) ?? false;
      const asked = (b: string, o: string, n: string): boolean => b === node && n === from && o === p.org && holds(o);
      const scoped = createAuthority({
        ...deps,
        organisations: {
          holds,
          member: (b, o, n) => asked(b, o, n) || (base?.member(b, o, n) ?? false),
          validSignIns: (b, o, n) => (asked(b, o, n) ? (p.signIn ? [p.signIn] : []) : (base?.validSignIns(b, o, n) ?? [])),
          projectOrg: (x) => (from !== node && x.node === from ? p.org : (base?.projectOrg(x) ?? '')),
          own: () => base?.own?.() ?? '',
        },
      });
      const owner=p.webOwner;
      if (!owner) return scoped;
      // Use this evidence for a named person rule on this conversation only. No synthetic sign-in
      // reaches tool calls, config writes, group membership, approvals, or future asks.
      return {...scoped, check(ask,via) {
        if(via!=='link' || ask.from!==from || ask.person!==owner.person || ask.org!==p.org || ask.act!=='open' ||
          ask.on.kind!=='project' || ask.session || ask.edit || ask.approver) return NO;
        const {f, rules}=snapshot(clock());
        return allowed(ask,rules.filter(r=>'member' in r.who),{
          ...f,
          member:(b,o,n)=>asked(b,o,n),
          validSignIns:(b,o,n)=>asked(b,o,n)?[{person:owner.person,groups:[]}]:[],
        });
      }};
    },

    sessionAsk(c) {
      const now = clock();
      const { f, rules } = snapshot(now);
      const ask = callOf(c, f);
      if (!beforeAsking(ask, rules, f)) {
        const why = notBefore(ask, rules, f);
        write(ask, NO, 'session', now, why);
        return { ok: false, why };
      }
      return { ok: true, ask, org: thingOrg({ kind: 'session', name: c.session }, f) };
    },

    rules(what, asker, via) {
      const now = clock();
      const { reg, f, derived, rules } = snapshot(now);
      const ask = heard({ ...asker, act: 'see', on: what }, via, f);
      const v = allowed(ask, rules, f);
      write(ask, v, via, now);
      if (!v.ok) return { ok: false, why: `you may not see \`${formatThing(what)}\`` };
      const view = { table: rules, derived, revoked: fold(journal.read(), f, staysOf(settings)).revoked };
      return { ok: true, listing: listRules(ask, view, f, (t, p) => calledDirectly(reg, t, p)), facts: f };
    },
    rulesText(what, asker, via) {
      const r = api.rules(what, asker, via);
      return r.ok ? { ok: true, text: listingText(r.listing, r.facts, tz) } : r;
    },
  };
  return api;
}
