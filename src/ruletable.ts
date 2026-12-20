// The table of rules of a node (OpenSpec `session-authority`, design D2–D4, D11): the rules derived from today's
// configuration and state, the journal of the written ones (`rules.jsonl`), the table the check (`src/rules.ts`
// `allowed`) reads, and the one sentence the boot stops with where rules cannot know whose the node is.
//
// DERIVED RULES ARE READ, NOT RE-DECIDED (D2). `derive` calls the functions that decide today — `teamProjects` for
// who sees a project, `effectiveAccess` for who drives there, the accept parsers of `src/messaging/protocol.ts`,
// `servedServers` for the bot's own servers (the router's registration rule, which the inventory lists by too),
// `activeGrants` — and writes what they answer as rules, so the table cannot drift from them. It is computed at
// each check and never stored: a derived rule comes and goes with its source. The node's operators get no rule:
// they own every thing on the node but sessions (`nodeOperator` answers the kernel's `Facts.operator` from
// `isOperatorNow` and the home drive gate in front of it). `src/ruletable.equivalence.test.ts` holds every answer to today's, on prod- and home-shaped
// fixtures, and fails when any one derived rule is missing.
//
// A chat person is `<surface>:<user>` in the surface's home workspace and `<surface>:<tenant>/<user>` in another
// (`personOf`), so `<surface>:*` is everyone at home and `<surface>:<tenant>/*` everyone in that workspace — the
// kernel's `local` sets. A person of the people's MCP endpoint is `mcp:<e-mail>`, its groups `mcp:group:<name>`.
//
// THE JOURNAL (D3, D4) keeps what people wrote, with `RULES=1` only: one JSON line per `allow` and per `revoke`,
// appended by the bot alone, never rewritten. Replayed at start: a torn line (a crash mid-append) and an operation
// this release does not know are skipped. The fold: `allow` adds a written rule; `revoke` drops the matching
// written rules and keeps the revoked triple, which keeps every matching DERIVED rule out of the table for good,
// whatever its source does later — an `allow` writes one back as a written rule. The table = the derived rules
// minus the revoked ones, plus the written ones in force.
import { appendFileSync, readFileSync } from 'node:fs';
import { effectiveAccess, mayDrive } from './access.js';
import type { ChatDriverName } from './chat/drivers.js';
import { activeGrants } from './grants.js';
import { HOST_SERVER_NAME, servedServers } from './hostrouter.js';
import { domainOf } from './messaging/marks.js';
import { NODE_CHAT } from './chat/drivers.js';
import { parsePersonPattern, parseTarget } from './messaging/protocol.js';
import { everyoneRule, isOperatorNow } from './operators.js';
import { recordDir, rulesPath } from './paths.js';
import { projectOwnerTeam, sharingParties, teamProjects, type ProjectConfig, type ProjectsRegistry } from './projects.js';
import { RecordLog } from './record.js';
import {
  KINDS, VERBS, allowed, formatRule, formatThing, inForce, inside, orgsNamed, same, sameThing, thingOrg,
  type Ask, type Facts, type Rule, type RuleText, type Thing, type Verb, type Who,
} from './rules.js';
import type { Store } from './state.js';
import { normalizeTenant, splitTeam, withTeam } from './teamkeys.js';

/** The command line on its own node: one of the node's operators (the kernel's `Facts.operator`). */
export const CLI_PERSON = 'cli';

/** A chat surface the installation runs: its driver, its home workspace's id, and the driver's own operator setting. */
export interface Surface {
  name: ChatDriverName;
  /** The home tenant (Slack's home team, Teams' tenant, the web's organisation); undefined while unresolved. */
  home?: string;
  /** TEAMS_OPERATORS, WEB_OPERATORS (and the web's sign-in link) as the driver reads them; absent: the driver names nobody (Slack). */
  operators?: (user: string | undefined) => boolean;
}

/** What the node's rules are derived from beside the registry and the state. */
export interface NodeSettings {
  /** INSTALLATION_ID: this node's name in a messaging address. */
  installation: string;
  /** The chat surfaces the installation runs, its default one first (whose home the messaging domains use). */
  surfaces: readonly Surface[];
  /** OPERATOR_CONTROLS: the operators listed in chat count only with it. */
  operatorControls: boolean;
  /** The organisations the node holds (block 2), each with its entry's operators group, where that names a provider, and when the node's present stay in it began (the pin's `at`, ms). */
  contexts?: readonly { org: string; operators?: string; since?: number }[];
}

/** What the table reads of state.json; `Store` satisfies it, and nothing here writes it. */
export type RuleState = Pick<Store, 'getTeamAccess' | 'installerOf' | 'listGrants' | 'listOperators'>;

/** A chat person as a rule names them: bare in the surface's home workspace, `<tenant>/` before the id in another. */
export function personOf(surface: ChatDriverName, tenant: string | undefined, user: string, home: string | undefined): string {
  const tid = normalizeTenant(tenant, home);
  return `${surface}:${tid ? `${tid}/` : ''}${user}`;
}

/** The tools plugged into a project today: its MCP entries, and the bot's servers its sessions register (the kernel's `Facts.plugged`). */
export const pluggedInto = (p: ProjectConfig): ReadonlySet<string> => new Set([...(p.mcp ?? []).map((s) => s.name), ...servedServers(p)]);

/**
 * The kernel's `Facts.operator`: the command line, and a home person of a surface whose home is resolved, who is
 * an operator by `isOperatorNow` AND may drive at home. The second half is today's order of gates: the router asks
 * the actor gate before the operator one (commands.ts: `reload`, `asks` are no viewer verbs), so an operator the
 * home workspace's allow-list leaves out reloads nothing and drives nowhere today. An unresolved home fails closed
 * as the router and Slack's `servedTenant` do: nobody in chat. `<tenant>/` marks another workspace (personOf),
 * where isOperatorNow answers no.
 */
export function nodeOperator(state: Pick<RuleState, 'listOperators' | 'getTeamAccess' | 'installerOf'>, node: Pick<NodeSettings, 'surfaces' | 'operatorControls'>): (person: string) => boolean {
  return (person) => {
    if (person === CLI_PERSON) return true;
    const colon = person.indexOf(':');
    const s = colon > 0 ? node.surfaces.find((x) => x.name === person.slice(0, colon)) : undefined;
    const user = person.slice(colon + 1);
    if (s?.home === undefined || user.includes('/')) return false;
    return (
      isOperatorNow({ flag: node.operatorControls, isHome: true, ...(s.operators ? { configured: s.operators } : {}), list: state.listOperators() }, user) &&
      mayDrive(effectiveAccess(state.getTeamAccess(s.home), true, state.installerOf(s.home)), user)
    );
  };
}

const project = (name: string, node?: string): Thing => (node === undefined ? { kind: 'project', name } : { kind: 'project', name, node });

/** The rules derived from the configuration and the state at `now` (design D2). The order is the table's: it decides nothing. */
export function derive(reg: ProjectsRegistry, state: RuleState, node: NodeSettings, now: number): Rule[] {
  const out: Rule[] = [];
  const add = (who: Who, may: Verb, on: Thing, source: string, more: Pick<Rule, 'since' | 'until' | 'by'> = { since: 0, by: '' }): void => {
    out.push({ who, may, on, ...more, source });
  };

  // An organisation the node holds: its operators group sees its context (changing it is a rule the node's owners write).
  // One whose entry names no provider has no people, so no group.
  for (const c of node.contexts ?? []) if (c.operators !== undefined) add({ group: [c.org, c.operators] }, 'see', { kind: 'context', name: c.org }, `organisation ${c.org} held`);

  // Whoever writes from another node's chat speaks in the conversation they write in (node-chat D6), as a chat's own
  // people do. A derived `write` counts only in the session's own conversation (`rules.ts`), and who reaches one is
  // asked at every message: an `open` of the project. They get no other rule, and `nodeOperator` knows no such surface.
  if (node.contexts?.length) add({ local: `${NODE_CHAT}:*` }, 'write', { kind: 'node', name: '' }, "other nodes' conversations");

  // Who reads along (`teamProjects`) and who drives (`effectiveAccess`), per surface and workspace: the home one and
  // every other workspace of the registry that is no surface's home. A surface whose home is unresolved (an OAuth
  // installation's first boot) serves nobody today — the router and Slack's `servedTenant` fail closed, where
  // `teamProjects` would hand every caller the home's projects —, so it gets no rule.
  const homes = new Set(node.surfaces.map((s) => s.home).filter((h): h is string => h !== undefined));
  const others = Object.keys(reg.workspaces ?? {}).filter((t) => !homes.has(t));
  for (const s of node.surfaces) {
    if (s.home === undefined) continue;
    for (const tenant of [s.home, ...others]) {
      const tid = normalizeTenant(tenant, s.home);
      const rec = tenant ? state.getTeamAccess(tenant) : undefined;
      const access = effectiveAccess(rec, tid === undefined, tenant ? state.installerOf(tenant) : undefined);
      const drivers = access.mode === 'open' ? ['*'] : [...new Set([...access.users, ...access.admins])];
      const driveSource = rec ? `state: teamAccess of ${tenant} (${access.mode})` : `access default of ${tid ?? 'the home workspace'} (${access.mode})`;
      for (const p of teamProjects(reg, tenant, s.home)) {
        add({ local: personOf(s.name, tenant, '*', s.home) }, 'see', project(p.slug), reg.workspaces ? `registry: workspaces of ${tenant}` : 'registry: no workspaces block (the home workspace sees every project)');
        for (const u of drivers) for (const may of ['open', 'write'] as const) add({ local: personOf(s.name, tenant, u, s.home) }, may, project(p.slug), driveSource);
      }
    }
  }

  // Who may ask a project's agent (`messaging.accept`): the agents it names, `*` as every project of its own domain,
  // and people. The domains are the messaging service's, read the way it reads them: the receiving project's is its
  // owning workspace's (`ownDomain`); the asking session's is the tenant its conversation key carries (`domainOfKey`)
  // — which is not always its project's: a non-default surface's key carries no tenant (`web:thread:…`), and a web
  // organisation or a Teams tenant never parses as one, so a project served there asks from the bare installation
  // even when the `workspaces` block lists it under that organisation. A rule on a project covers all its sessions,
  // so `*` names a project only when every key its sessions carry — each chat workspace that serves it, and its
  // shadow conversations (`tenantOfProject`) — is of the receiving project's domain. A project several workspaces
  // share has no messaging block (projects.ts drops it), so it asks nobody.
  const home = node.surfaces[0]?.home;
  const keyDomain = (tenant: string | undefined, surfaceHome: string | undefined): string =>
    domainOf(node.installation, normalizeTenant(splitTeam(withTeam(tenant, surfaceHome, 'thread:0')).tenantId, home));
  const ownDomain = (slug: string): string => domainOf(node.installation, normalizeTenant(projectOwnerTeam(reg, slug, home), home));
  const askingDomains = (slug: string): Set<string> => {
    const out = new Set([keyDomain(projectOwnerTeam(reg, slug, home), home)]); // its shadow conversations' keys
    for (const s of node.surfaces) {
      if (s.home === undefined) continue;
      for (const t of [s.home, ...others]) if (teamProjects(reg, t, s.home).some((x) => x.slug === slug)) out.add(keyDomain(t, s.home));
    }
    return out;
  };
  for (const p of reg.projects) {
    for (const e of p.messaging?.accept ?? []) {
      const source = `registry: messaging.accept of ${p.slug} (${e})`;
      const agent = e === '*' ? undefined : parseTarget(e, node.installation);
      const person = parsePersonPattern(e);
      if (e === '*') {
        for (const q of reg.projects) {
          if (sharingParties(reg, q.slug).length <= 1 && [...askingDomains(q.slug)].every((d) => d === ownDomain(p.slug))) add({ from: project(q.slug) }, 'open', project(p.slug), source);
        }
      } else if (agent) {
        add({ from: agent.installation === node.installation ? project(agent.agent) : project(agent.agent, agent.installation) }, 'open', project(p.slug), source);
      } else if (person) {
        add({ local: 'user' in person ? `mcp:${person.user}` : `mcp:group:${person.group}` }, 'open', project(p.slug), source);
      }
    }
  }

  // The tools plugged into a project today, and the GitHub capabilities its live grants lend (`/aven grant`).
  for (const p of reg.projects) {
    const served = servedServers(p);
    for (const name of pluggedInto(p)) {
      const source = !served.includes(name) ? `registry: mcp entry of ${p.slug}` : name === HOST_SERVER_NAME ? "the bot's host server" : `registry: sources block of ${p.slug}`;
      add({ from: project(p.slug) }, 'call', { kind: 'tool', name }, source);
    }
    for (const g of activeGrants(state.listGrants(), p.slug, now)) {
      const by = `${g.surface ?? node.surfaces[0]?.name ?? 'slack'}:${g.teamId ? `${g.teamId}/` : ''}${g.by}`;
      add({ from: project(p.slug) }, 'call', { kind: 'tool', name: `github.${g.capability}` }, `state: /aven grant by ${by}`, { since: Date.parse(g.at), until: Date.parse(g.until), by });
    }
  }
  return out;
}

// ── the journal (design D3, D4) ─────────────────────────────────────────────────────────────────────────────

/** A rule's who, verb and thing: what a `revoke` names. */
export type RuleKey = Pick<Rule, 'who' | 'may' | 'on'>;

/** One line of `rules.jsonl`: a written rule as the node stamped it, or a revoke with who made it and when. */
export type JournalLine = { op: 'allow'; rule: Rule; ask: string } | { op: 'revoke'; rule: RuleKey; by: string; at: number; ask: string };

export interface Revoked {
  rule: RuleKey;
  by: string;
  at: number;
  ask: string;
}

/** The journal folded: the written rules (in force or not) and the revoked triples, the latest revoke of each. */
export interface Written {
  written: Rule[];
  revoked: Revoked[];
}

const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === 'string';
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const pair = (x: unknown): boolean => Array.isArray(x) && x.length === 2 && x.every(str);
const isThing = (x: unknown): x is Thing => obj(x) && (KINDS as readonly unknown[]).includes(x.kind) && str(x.name) && (x.node === undefined || str(x.node));
const isWho = (x: unknown): x is Who => obj(x) && (str(x.local) || pair(x.member) || pair(x.group) || isThing(x.from) || str(x.nodes));
const isKey = (x: unknown): x is RuleKey => obj(x) && isWho(x.who) && (VERBS as readonly unknown[]).includes(x.may) && isThing(x.on);
// A written rule carries no `source`: the kernel tells a derived rule by it.
const isRule = (x: unknown): x is Rule => obj(x) && num(x.since) && str(x.by) && (x.until === undefined || num(x.until)) && x.source === undefined && isKey(x);
const isLine = (x: unknown): x is JournalLine =>
  obj(x) && str(x.ask) && ((x.op === 'allow' && isRule(x.rule)) || (x.op === 'revoke' && isKey(x.rule) && str(x.by) && num(x.at)));

/** Pure: the journal's text → its lines in order, skipping a torn line and an unknown operation; `torn` when the text ends mid-line. */
export function readJournal(text: string): { lines: JournalLine[]; torn: boolean } {
  const lines: JournalLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let x: unknown;
    try {
      x = JSON.parse(raw);
    } catch {
      continue; // torn: a crash mid-append
    }
    if (isLine(x)) lines.push(x);
  }
  return { lines, torn: text !== '' && !text.endsWith('\n') };
}

/** Who a `revoke` line names when the node itself took a rule back at a read of its contexts (D3): no person is called this. */
export const LEFT = 'leave';

/** The organisations the node holds, each with when its present stay began (ms): the pin's `at`. */
export type Stays = ReadonlyMap<string, number>;
export const staysOf = (node: Pick<NodeSettings, 'contexts'>): Stays => new Map((node.contexts ?? []).map((c) => [c.org, c.since ?? 0]));
/** Whether something stamped at `at` that names these organisations belongs to the node's present stay in each of them. */
const inStay = (orgs: readonly string[], at: number, stays: Stays): boolean => orgs.every((o) => at >= (stays.get(o) ?? Infinity));

/**
 * Pure: the written rules a read of the contexts takes back (D3; the model's `leave`, invariant 10) — each one that
 * names an organisation, as who or as the context it is about, which the node does not hold or which was written
 * before the node's present stay there began. A rule that names no organisation never falls with one.
 */
export const outlived = (written: readonly Rule[], stays: Stays): Rule[] => written.filter((r) => !inStay(orgsNamed(r), r.since, stays));

/**
 * Pure: the lines in order. `f` names the node, so a thing named with this node's prefix is the same thing as without.
 * With `stays`, a rule about an organisation lasts one stay in it (D3): a written rule that outlived its stay is not
 * among the written ones even before a `revoke` line says so, and a revoke made in an earlier stay hides nothing in
 * this one — the context starts with the one rule of holding it. The node's own take-back (`LEFT`) drops what was
 * written and hides no derived rule.
 */
export function fold(lines: readonly JournalLine[], f: Facts, stays?: Stays): Written {
  let written: Rule[] = [];
  let revoked: Revoked[] = [];
  for (const l of lines) {
    if (l.op === 'allow') {
      written.push(l.rule);
      continue;
    }
    written = written.filter((r) => !same(r, l.rule, f));
    if (l.by === LEFT) continue;
    revoked = [...revoked.filter((r) => !same(r.rule, l.rule, f)), { rule: l.rule, by: l.by, at: l.at, ask: l.ask }];
  }
  if (!stays) return { written, revoked };
  return { written: written.filter((r) => inStay(orgsNamed(r), r.since, stays)), revoked: revoked.filter((r) => inStay(orgsNamed(r.rule), r.at, stays)) };
}

/** Pure: the table the check reads — the derived rules minus the revoked ones, plus the written ones in force. */
export const ruleTable = (derived: readonly Rule[], w: Written, f: Facts): Rule[] => [
  ...derived.filter((d) => !w.revoked.some((r) => same(d, r.rule, f))),
  ...w.written.filter((r) => inForce(r, f)),
];

/**
 * `rules.jsonl`, replayed when constructed (a missing file is an empty journal, and is not created); the bot is its
 * one writer. An append that fails throws, and the rule is then neither kept nor counted: the caller answers the
 * `allow` or `revoke` with the failure. After a torn last line, or a failed append, the next append starts on a line
 * of its own.
 */
export class RuleJournal {
  private readonly lines: JournalLine[];
  private torn: boolean;

  constructor(private readonly path: string = rulesPath()) {
    let text = '';
    try {
      text = readFileSync(path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    ({ lines: this.lines, torn: this.torn } = readJournal(text));
  }

  /** The lines replayed and appended since, in order. */
  read(): readonly JournalLine[] {
    return this.lines;
  }

  /** Keep a written rule as the node stamped it (`stamp`, `withDefaultEnd`). */
  allow(rule: Rule, ask: string): void {
    const { who, may, on, since, until, by } = rule;
    this.append({ op: 'allow', rule: { who, may, on, since, ...(until !== undefined ? { until } : {}), by }, ask });
  }

  /** Revoke what the rule names, written or derived; `by` and `at` are the node's stamp, not the ask's word. */
  revoke(rule: RuleText, by: string, at: number, ask: string): void {
    this.append({ op: 'revoke', rule: { who: rule.who, may: rule.may, on: rule.on }, by, at, ask });
  }

  /** The table over these derived rules; with `stays`, a rule about an organisation counts for one stay in it (`fold`). */
  table(derived: readonly Rule[], f: Facts, stays?: Stays): Rule[] {
    return ruleTable(derived, fold(this.lines, f, stays), f);
  }

  /**
   * Take back, with a line each, the written rules that outlived the node's stay in an organisation they name (D3):
   * called at each read of the contexts. Returns how many fell. Nothing is appended when none did, so a node in no
   * organisation, with no rule that names one, never writes here.
   */
  takeBack(stays: Stays, f: Facts, at: number, newId: () => string): number {
    const fell = outlived(fold(this.lines, f).written, stays);
    for (const r of fell) this.append({ op: 'revoke', rule: { who: r.who, may: r.may, on: r.on }, by: LEFT, at, ask: newId() });
    return fell.length;
  }

  private append(l: JournalLine): void {
    try {
      appendFileSync(this.path, `${this.torn ? '\n' : ''}${JSON.stringify(l)}\n`);
    } catch (e) {
      // A failed append may have left part of its line (ENOSPC mid-write): the next one starts on a line of its
      // own, or it would be glued to the fragment and lost at the next replay. An extra blank line is skipped.
      this.torn = true;
      throw e;
    }
    this.torn = false;
    this.lines.push(l);
  }
}

// ── the flag at boot (design D11) ───────────────────────────────────────────────────────────────────────────

/**
 * Pure: the one sentence the boot stops with when `RULES=1` meets a surface where everyone in the home workspace is
 * the node's operator — `isOperatorNow`'s everyone rule: the driver names nobody (Slack) and no operator is listed in
 * chat (or the list does not count, OPERATOR_CONTROLS being off). There every home person would own the node and
 * could let themselves into a colleague's session. Undefined when every surface names its operators; a driver that
 * names nobody at all (an empty TEAMS_OPERATORS) has no operator in chat, and the command line remains one.
 */
export function namedOperatorsStop(state: Pick<RuleState, 'listOperators'>, node: Pick<NodeSettings, 'surfaces' | 'operatorControls'>): string | undefined {
  const list = node.operatorControls ? state.listOperators() : [];
  const everyone = node.surfaces.filter((s) => everyoneRule({ ...(s.operators ? { configured: s.operators } : {}), list }));
  if (!everyone.length) return undefined;
  return (
    `RULES=1 needs named operators, and everyone in the home workspace of ${everyone.map((s) => s.name).join(' and ')} is one here: ` +
    'start without RULES, set OPERATOR_CONTROLS=1 and name one with `/aven operators add @person`, then set RULES=1 again'
  );
}

/**
 * What the composition root calls once at boot. `RULES` off → undefined, and nothing is read or created. On → the
 * stop above as an Error, or the journal replayed and the record's appender; neither file nor directory is created
 * before its first line.
 */
export function rulesAtBoot(
  on: boolean,
  state: Pick<RuleState, 'listOperators'>,
  node: Pick<NodeSettings, 'surfaces' | 'operatorControls'>,
  env: Record<string, string | undefined> = process.env,
): { journal: RuleJournal; record: RecordLog } | undefined {
  if (!on) return undefined;
  const stop = namedOperatorsStop(state, node);
  if (stop) throw new Error(stop);
  return { journal: new RuleJournal(rulesPath(env)), record: new RecordLog(recordDir(env)) };
}

// ── `rules [<what>]` (task 4.4) ─────────────────────────────────────────────────────────────────────────────

/**
 * What `Facts.owner` answers for a session that does not exist on this node (src/authority.ts), or that another node
 * runs. Never '': that would read as a session nobody owns, which takes a rule without an end and acts with nobody
 * speaking. Never a person either: it holds spaces, so no who names it and no surface spells it.
 */
export const NO_SUCH_SESSION = '(no such session)';

/**
 * What `Facts.owner` answers for a session of this node whose record was written before owners were kept, on a key
 * only a person opens (a direct message, a PR's `autofix:` conversation): owned, by nobody a rule or a surface can
 * name. Never '' either — a person's old conversation is no routine's.
 */
export const UNKNOWN_OWNER = '(owner not known)';

/** An owner `Facts.owner` answered that is a person: not nobody (''), and neither sentinel. */
export const isOwnerPerson = (owner: string): boolean => owner !== '' && owner !== NO_SUCH_SESSION && owner !== UNKNOWN_OWNER;

/**
 * A tool the sandbox calls directly, past the bot (design D8): a GitHub capability a grant lends to the whole
 * project, or a project's MCP entry. For the sessions of one `project`: whether ITS `mcp` declares the tool —
 * `servedServers` serves no name the project declares, so a project's own `sources` entry is called past the bot even
 * where another project's `sources` is the bot's. Without a project (a rule for people, for a context's or the node's
 * sessions, or for another node's): any project's MCP entry, unless the bot serves a tool of that name itself
 * (`host`, `sources`, one of the node's tools). Its rules come and go with their source; `allow` and `revoke` refuse
 * them and `rules` lists them as not checked per call.
 */
export function calledDirectly(reg: ProjectsRegistry, tool: string, project?: string): boolean {
  if (tool.startsWith('github.')) return true;
  const declares = (p: ProjectConfig): boolean => (p.mcp ?? []).some((m) => m.name === tool);
  if (project !== undefined) return reg.projects.some((p) => p.slug === project && declares(p));
  const served = reg.projects.some((p) => servedServers(p).includes(tool)) || (reg.tools ?? []).some((t) => t.name === tool);
  return !served && reg.projects.some(declares);
}

/** The project of this node whose sessions a rule's who names — `project:<p>`, or one session's project —, if any. */
export function whoProject(r: Pick<RuleKey, 'who'>, f: Facts): string | undefined {
  if (!('from' in r.who) || (r.who.from.node ?? f.node) !== f.node) return undefined;
  const x = r.who.from;
  return x.kind === 'project' ? x.name : x.kind === 'session' ? f.sessionProject(x) || undefined : undefined;
}

/** What `rules` lists from: the table in force, the rules derived now (a revoked one is listed as revoked) and the journal's revokes. */
export interface RulesView {
  table: readonly Rule[];
  derived: readonly Rule[];
  revoked: readonly Revoked[];
}

/** `2026-12-10 14:00` in `tz`: when a rule was written or revoked. */
function whenText(t: number, tz: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(t)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/**
 * Pure: the answer to `rules <what>` for an ask `a`, the asker's `see` on the thing, which the check allowed. The
 * thing's owners first; then every rule in force that reaches it: on it, on what holds it (a session's project,
 * context and node; a project's context and node; anything's node) and on what it holds; then the rules FOR the
 * sessions in it — those whose who is the thing's sessions, or a thing that holds it or that it holds (`project:shop
 * call tool:sources` is what shop's sessions may do). A held thing counts only when the asker may see it, asked one by
 * one as the model's `shown` asks (part of this one ask: no record line of their own). What holds the thing is never
 * filtered: a session's owner reads every rule that reaches the session, one on a context he may not see included —
 * nobody enters a session by a rule its owner cannot read. An ask made in an organisation's name is shown no rule
 * that names another organisation, or that is about another organisation's things or their sessions. Each rule
 * carries its source: what it is derived from, or who wrote it and when; a rule on a tool the sandbox calls directly
 * (`direct`, asked for the project whose sessions the rule's who names: `whoProject`) is marked as not checked per
 * call; a revoked derived rule is listed as revoked, by whom and when, as long as its source still gives it.
 */
export function formatRules(a: Ask, v: RulesView, f: Facts, direct: (tool: string, project: string | undefined) => boolean, tz: string): string {
  return listingText(listRules(a, v, f, direct), f, tz);
}

/** A rule as `rules` lists it. `direct`: on a tool the sandbox calls directly, so no call of it is checked. */
export interface ListedRule {
  rule: Rule;
  direct: boolean;
}
/** A derived rule somebody revoked, while its source still gives it. */
export interface ListedRevoke {
  rule: RuleKey;
  source: string;
  by: string;
  at: number;
  direct: boolean;
}
/**
 * What `rules <what>` answers, as data: `formatRules` above says which rules and why; `listingText` is its text, and
 * a page draws the same rows. `owner` is set for a session only (ruletable's NO_SUCH_SESSION and UNKNOWN_OWNER included).
 */
export interface RulesListing {
  on: Thing;
  owner?: string;
  /** Rules on the thing, on what holds it, on what it holds, and for the sessions in it: each in the table's order. */
  reach: { on: ListedRule[]; holds: ListedRule[]; held: ListedRule[]; for: ListedRule[] };
  revoked: ListedRevoke[];
}

/** Pure: the rows of `rules <what>` for an ask the check allowed (see `formatRules`). */
export function listRules(a: Ask, v: RulesView, f: Facts, direct: (tool: string, project: string | undefined) => boolean): RulesListing {
  type Section = keyof RulesListing['reach'];
  const on = a.on;
  const org = a.org ?? '';
  // In an organisation's name, nothing of another one: no rule that names it, as who or as its context, and none
  // whose who or thing is of its context (`project:harborsite call tool:notes` is Harbor's, though it names no org).
  const ownOrg = (r: RuleKey): boolean =>
    org === '' || [...orgsNamed(r), 'from' in r.who ? thingOrg(r.who.from, f) : '', thingOrg(r.on, f)].every((o) => o === '' || o === org);
  const shown = new Map<string, boolean>();
  const mayShow = (x: Thing): boolean => {
    const k = formatThing(x);
    if (!shown.has(k)) shown.set(k, allowed({ ...a, on: x }, v.table, f).ok);
    return shown.get(k)!;
  };
  const where = (x: Thing): 'on' | 'holds' | 'held' | undefined =>
    sameThing(x, on, f) ? 'on' : inside(on, x, f) ? 'holds' : inside(x, on, f) && mayShow(x) ? 'held' : undefined;
  /** The section a rule is listed in, if it reaches the thing: by its thing, else by the sessions its who names. */
  const section = (r: RuleKey): Section | undefined =>
    !ownOrg(r) ? undefined : where(r.on) ?? ('from' in r.who && where(r.who.from) ? 'for' : undefined);
  const isDirect = (r: RuleKey): boolean => r.on.kind === 'tool' && direct(r.on.name, whoProject(r, f));

  const reach: RulesListing['reach'] = { on: [], holds: [], held: [], for: [] };
  for (const r of v.table) {
    const s = section(r);
    if (s) reach[s].push({ rule: r, direct: isDirect(r) });
  }
  const revoked: ListedRevoke[] = [];
  for (const x of v.revoked) {
    const d = v.derived.find((r) => same(r, x.rule, f));
    if (d && section(x.rule)) revoked.push({ rule: x.rule, source: d.source ?? '', by: x.by, at: x.at, direct: isDirect(x.rule) });
  }
  return { on, ...(on.kind === 'session' ? { owner: f.owner(on) } : {}), reach, revoked };
}

/** Pure: a listing as the chat and the command line print it. */
export function listingText(l: RulesListing, f: Facts, tz: string): string {
  const { on, owner } = l;
  const notChecked = (direct: boolean): string => (direct ? ' — not checked per call: the sandbox calls it directly' : '');
  const line = ({ rule: r, direct }: ListedRule): string =>
    `• ${formatRule(r, f.now, tz)} — ${r.source ?? `allowed by ${r.by || 'nobody'}, ${whenText(r.since, tz)}`}${notChecked(direct)}`;
  const revoked = l.revoked.map((x) => `• ${formatRule(x.rule, f.now, tz)} — ${x.source}; revoked by ${x.by || 'nobody'}, ${whenText(x.at, tz)}${notChecked(x.direct)}`);
  const out = [
    `Rules that reach ${formatThing(on)}`,
    owner === undefined
      ? "Owners: the node's operators"
      : owner === ''
        ? "Owner: nobody (a routine's, a poller's or another agent's session): it has only what rules give it"
        : owner === NO_SUCH_SESSION
          ? 'Owner: none known: no such session on this node'
          : owner === UNKNOWN_OWNER
            ? 'Owner: not known: the conversation was opened before its owner was kept'
            : `Owner: ${owner}`,
  ];
  const put = (title: string, lines: string[]): void => {
    if (lines.length) out.push('', title, ...lines);
  };
  put(`On ${formatThing(on)}:`, l.reach.on.map(line));
  put('On what holds it:', l.reach.holds.map(line));
  put('On what it holds:', l.reach.held.map(line));
  put(on.kind === 'session' ? 'What this session may do:' : 'What the sessions in it may do:', l.reach.for.map(line));
  put('Revoked derived rules (they stay out until an `allow` writes one back):', revoked);
  if (!Object.values(l.reach).some((g) => g.length)) out.push('', 'No rule in force reaches it.');
  return out.join('\n');
}
