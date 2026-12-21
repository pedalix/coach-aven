// The node's authority at run time (OpenSpec `session-authority`, src/authority.ts), over scratch installations: an
// installation directory with its state.json, the registry in force, and the journal and the record `rulesAtBoot`
// gives. What is proved here: every fact comes from its real source and from nothing an asker says; every ask decided
// through `decide`, `change` or `sessionCall` leaves exactly one record line, with no content in it; `change` keeps a
// rule as the node stamps it, or refuses it saying why and writes nothing; a restart over the same files keeps what
// was written. Then the model's stories that run on one node (openspec/model/stories.qnt), with their names, steps
// and expectations, through the authority of installations shaped like the model's nodes `server` and `laptop`; and
// a differential test that holds `decide` on the laptop-shaped installation to the kernel over the cast's facts.
//
// The model's people are chat people of the node (`slack:U0SAM` for sam), its sessions conversation keys, its hours
// production's hours from 14:00: the kernel only compares them, so the renaming keeps every answer.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority, type Authority, type AuthorityDeps, type Called, type Link, type Organisations, type RuleEdit } from './authority.js';
import type { ChatDriverName } from './chat/drivers.js';
import type { ProjectsRegistry } from './projects.js';
import type { RecordLine } from './record.js';
import { NO_SUCH_SESSION, UNKNOWN_OWNER, rulesAtBoot, type NodeSettings } from './ruletable.js';
import { allowed, formatRule, maySession, parseRule, type Ask, type RuleText, type Thing, type Verb, type Verdict, type Who } from './rules.js';
import { createActivity, type Activity } from './activity.js';
import { Store } from './state.js';
import {
  AContext, ANode, AProject, ASession, ATool, Allow, Forever, From, InGroup, Local, Member, Nodes, People, Revoke, askOf, factsOf, hostOf, mkAsk,
  nodeOf, orgOf, ownerOf, projectOf, rule, ruleOf, rules0, state0, thingOf,
  type ModelAction, type ModelEdit, type ModelRule, type ModelThing,
} from './fixtures/model/cast.js';

const T0 = Date.parse('2026-12-10T14:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const TZ = 'UTC';
const MARKER = 'MARKER-7f3a-please-do-not-record';

// ── a scratch installation ───────────────────────────────────────────────────────────────────────────────────

interface Scratch {
  dir: string;
  /** The registry in force: a reload swaps `current`. */
  reg: { current: ProjectsRegistry };
  clock: { now: number };
  /** A new authority over the installation's files, as a (re)started bot builds it with RULES=1. */
  boot(): Authority;
  lines(): RecordLine[];
  journal(): string[];
}

type Providers = Pick<AuthorityDeps, 'organisations' | 'link' | 'toolEdits' | 'people' | 'activity'>;

function scratch(settings: NodeSettings, registry: ProjectsRegistry, state: Record<string, unknown>, providers: Providers = {}): Scratch {
  const dir = mkdtempSync(join(tmpdir(), 'aven-authority-'));
  const env = { AVEN_DIR: dir };
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, ...state }));
  const reg = { current: registry };
  const clock = { now: T0 };
  const read = (path: string): string[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []);
  return {
    dir,
    reg,
    clock,
    boot() {
      const store = new Store(join(dir, 'state.json'));
      const rules = rulesAtBoot(true, store, settings, env);
      assert.ok(rules);
      return createAuthority({ settings, registry: () => reg.current, state: store, journal: rules.journal, record: rules.record, clock: () => clock.now, tz: TZ, ...providers });
    },
    lines() {
      const d = join(dir, 'record');
      return existsSync(d) ? readdirSync(d).sort().flatMap((f) => read(join(d, f)).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
    journal: () => read(join(dir, 'rules.jsonl')),
  };
}

const operator = (user: string) => ({ user, by: user, at: '2026-12-01T10:00:00.000Z' });
const chat = (key: string, slug: string, owner?: string) => ({ threadTs: key, slug, ...(owner ? { owner } : {}), updatedAt: '2026-12-10T13:00:00.000Z' });
const routine = (id: string, slug: string, where: { teamId?: string; surface?: ChatDriverName } = {}) => ({
  id, slug, ...where, channel: `C0${slug.toUpperCase()}`, cron: '0 9 * * 1-5', tz: 'UTC', spec: 'weekdays 9:00', prompt: 'the morning digest', enabled: true, createdBy: 'U0MIRA', createdAt: '2026-12-01T10:00:00.000Z',
});
const tool = (name: string, node?: string): Thing => (node ? { kind: 'tool', name, node } : { kind: 'tool', name });
const session = (name: string, node?: string): Thing => (node ? { kind: 'session', name, node } : { kind: 'session', name });
const thing = (kind: Thing['kind'], name: string): Thing => ({ kind, name });
function text(s: string, now = T0): RuleText {
  const r = parseRule(s, now, TZ);
  assert.ok(!('error' in r), s);
  return r;
}
const byText = (v: Verdict): string | undefined => (v.ok ? (typeof v.by === 'string' ? v.by : formatRule(v.by, T0, TZ)) : undefined);

// ── the installation of the unit tests: shop and caldora on `server` ─────────────────────────────────────────

const SAM_THREAD = 'thread:1733832000.1234';
const OWEN_DM = 'dm:D0OWEN:shop';
const OLD_THREAD = 'thread:1700000000.0001';
const OLD_DM = 'dm:D0SAM:shop';
const OLD_CMD = 'cmd:U0SAM:shop';
const OLD_HARB_CMD = 'T0HARB:cmd:U0EVE:shop';
const OLD_AUTOFIX = 'autofix:Bluefin/shop#7:shop';
const SERVER: NodeSettings = { installation: 'server', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true };
const REGISTRY: ProjectsRegistry = {
  projects: [
    {
      slug: 'shop', repos: ['Bluefin/shop'], sources: { mail: {} } as never, mcp: [{ name: 'monitoring', url: 'https://observe.example/mcp' }],
      tools: ['notes', 'orders', 'laptop/calendar'],
    },
    { slug: 'caldora', repos: ['Bluefin/caldora'] },
  ],
  tools: [{ name: 'notes', url: 'https://notes.example/mcp', risky: false }, { name: 'orders', url: 'https://orders.example/mcp', risky: true }],
};
const STATE = {
  operators: [operator('U0MIRA')],
  chats: {
    [SAM_THREAD]: chat(SAM_THREAD, 'shop', 'slack:U0SAM'),
    [OWEN_DM]: chat(OWEN_DM, 'shop', 'slack:U0OWEN'),
    'cron:r1:shop': chat('cron:r1:shop', 'shop'),
    // Records from before the owner was kept: a thread (a routine's run and a poller open one too), and keys only a
    // person opens — a direct message, `/aven <question>`'s own conversation, a PR's 🔧 Fix it.
    [OLD_THREAD]: chat(OLD_THREAD, 'shop'),
    [OLD_DM]: chat(OLD_DM, 'shop'),
    [OLD_CMD]: chat(OLD_CMD, 'shop'),
    [OLD_HARB_CMD]: chat(OLD_HARB_CMD, 'shop'),
    [OLD_AUTOFIX]: chat(OLD_AUTOFIX, 'shop'),
  },
  // none has fired yet but r1: r3 belongs to the workspace T0HARB, r4 to the web chat
  routines: { r1: routine('r1', 'shop'), r2: routine('r2', 'shop'), r3: routine('r3', 'shop', { teamId: 'T0HARB' }), r4: routine('r4', 'shop', { surface: 'web' }) },
};
const home = (providers: Providers = {}): Scratch => scratch(SERVER, structuredClone(REGISTRY), structuredClone(STATE), providers);
const edit = (person: string, op: 'allow' | 'revoke', rule: string, more: Partial<RuleEdit> = {}, now = T0): RuleEdit => {
  const r = text(rule, now);
  return { id: `e-${op}-${rule}`, from: 'server', person, speaker: person, act: 'change', on: r.on, edit: op === 'allow' ? { allow: r } : { revoke: r }, ...more };
};

describe('facts: each from its real source, never from the ask', () => {
  test('a session\'s project and owner are state.json\'s record; a routine not yet fired is nobody\'s; a person\'s own client is its person\'s; anything else is no session, and never nobody\'s', () => {
    const f = home().boot().facts(T0);
    const of = (x: Thing): [string, string] => [f.sessionProject(x), f.owner(x)];
    assert.deepEqual(of(session(SAM_THREAD)), ['shop', 'slack:U0SAM']);
    assert.deepEqual(of(session(SAM_THREAD, 'server')), ['shop', 'slack:U0SAM'], 'named with this node\'s prefix');
    assert.deepEqual(of(session('cron:r1:shop')), ['shop', ''], 'a routine\'s record: nobody\'s');
    assert.deepEqual(of(session('cron:r2:shop')), ['shop', ''], 'a routine that has not fired yet');
    assert.deepEqual(of(session('cron:r2:caldora')), ['', NO_SUCH_SESSION], 'r2 is shop\'s');
    assert.deepEqual(of(session('cron:r9:shop')), ['', NO_SUCH_SESSION]);
    // a routine's session is the one key fireRoutine gives it: its workspace and its surface, or none
    assert.deepEqual(of(session('T0HARB:cron:r3:shop')), ['shop', '']);
    assert.deepEqual(of(session('web:cron:r4:shop')), ['shop', '']);
    for (const key of ['T0OTHER:cron:r2:shop', 'web:cron:r2:shop', 'cron:r3:shop', 'T0OTHER:cron:r3:shop', 'cron:r4:shop', 'teams:cron:r4:shop']) {
      assert.deepEqual(of(session(key)), ['', NO_SUCH_SESSION], key);
    }
    // the store's plain object has members of its own: none of them is a session
    for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'cron:constructor:shop', 'cron:__proto__:shop']) {
      assert.deepEqual(of(session(key)), ['', NO_SUCH_SESSION], key);
    }
    assert.deepEqual(of(session('mcp:nora@bluefin.example:shop')), ['shop', 'mcp:nora@bluefin.example'], 'Scenario: A person\'s own client');
    assert.deepEqual(of(session('mcp:nora@bluefin.example:kestrel')), ['', 'mcp:nora@bluefin.example'], 'owned, though no project is named so');
    assert.deepEqual(of(session('thread:1733839999.0000')), ['', NO_SUCH_SESSION], 'a key never seen');
    assert.deepEqual(of(session(SAM_THREAD, 'laptop')), ['', NO_SUCH_SESSION], 'another node\'s session counts as owned, whatever that node says');
  });

  test('a record from before owners were kept: on a key only a person opens, owned — `cmd:` by the user its key names, a direct message and a Fix it by nobody a rule names —; a thread still nobody\'s', () => {
    const s = home();
    const a = s.boot();
    const f = a.facts(T0);
    const of = (key: string): [string, string] => [f.sessionProject(session(key)), f.owner(session(key))];
    assert.deepEqual(of(OLD_CMD), ['shop', 'slack:U0SAM'], 'as turnSpeaker and personOfKey read the key');
    assert.deepEqual(of(OLD_HARB_CMD), ['shop', 'slack:T0HARB/U0EVE']);
    assert.deepEqual(of(OLD_DM), ['shop', UNKNOWN_OWNER]);
    assert.deepEqual(of(OLD_AUTOFIX), ['shop', UNKNOWN_OWNER]);
    // A routine's run and a poller open threads with no owner too, and nothing tells an old person's thread from
    // them until the turn engine marks theirs: a thread without an owner reads as nobody's.
    assert.deepEqual(of(OLD_THREAD), ['shop', '']);
    // owned, so a rule for it ends: written without an end, within 30 minutes
    const r = a.change(edit('slack:U0MIRA', 'allow', `session:${OLD_DM} call tool:notes`), 'chat');
    assert.ok(r.ok && r.line.op === 'allow' && r.line.rule.until === T0 + 30 * MIN);
    // and no turn acts in it with nobody speaking; in the old `/aven` conversation its person is its owner
    assert.deepEqual(a.sessionCall({ id: 'c1', session: OLD_DM, tool: tool('sources') }), { ok: false, why: 'nobody speaks in this turn, and only a session nobody owns acts with nobody speaking' });
    assert.equal(byText(a.sessionCall({ id: 'c2', session: OLD_CMD, tool: tool('sources'), speaker: 'slack:U0SAM' }) as Verdict), 'project:shop call tool:sources');
    assert.deepEqual(s.lines().slice(1).map((l) => [l.session, l.person ?? null, l.answer]), [[OLD_DM, null, 'refused'], [OLD_CMD, 'slack:U0SAM', 'done']], 'an unknown owner names nobody');
    const shown = a.rulesText(session(OLD_DM), { id: 'r1', from: 'server', person: 'slack:U0SAM' }, 'chat');
    assert.ok(shown.ok && shown.text.split('\n')[1] === 'Owner: not known: the conversation was opened before its owner was kept', JSON.stringify(shown));
  });

  test('a session that does not exist takes no rule without an end: a key of the store\'s own object, a routine\'s key with another prefix', () => {
    const s = home();
    const a = s.boot();
    for (const key of ['constructor', 'T0OTHER:cron:r2:shop', 'web:cron:r2:shop']) {
      const r = a.change(edit('slack:U0MIRA', 'allow', `session:${key} call tool:notes`), 'chat');
      assert.ok(r.ok && r.line.op === 'allow' && r.line.rule.until === T0 + 30 * MIN, key);
      assert.deepEqual(a.sessionCall({ id: `c-${key}`, session: key, tool: tool('notes') }), { ok: false, why: 'nobody speaks in this turn, and only a session nobody owns acts with nobody speaking' }, key);
    }
    // the routine's own key, not fired yet, does
    const r = a.change(edit('slack:U0MIRA', 'allow', 'session:T0HARB:cron:r3:shop call tool:notes'), 'chat');
    assert.ok(r.ok && r.line.op === 'allow' && r.line.rule.until === undefined);
  });

  test('Scenario: A person\'s own client — Nora\'s session is hers, she is the speaker of each request, and it is never a session nobody owns', () => {
    const s = home();
    const a = s.boot();
    const nora = 'mcp:nora@bluefin.example';
    assert.deepEqual(a.sessionCall({ id: 'c1', session: `${nora}:shop`, tool: tool('host'), speaker: nora }), { ok: true, by: a.table(T0).find((r) => formatRule(r, T0, TZ) === 'project:shop call tool:host') });
    assert.equal(a.sessionCall({ id: 'c2', session: `${nora}:shop`, tool: tool('host') }).ok, false, 'nobody speaking: refused, the session is owned');
    assert.deepEqual(s.lines().map((l) => [l.person, l.speaker ?? null, l.answer]), [[nora, nora, 'done'], [nora, null, 'refused']]);
  });

  test('the operators from the settings and state.json; what is plugged from the registry (pluggedInto and the tools field as written); risky from the node\'s own definition only', () => {
    const s = home();
    const a = s.boot();
    const f = a.facts(T0);
    assert.deepEqual(['slack:U0MIRA', 'slack:U0SAM', 'cli', 'mcp:mira@bluefin.example'].map(f.operator), [true, false, true, false]);
    assert.deepEqual([...f.plugged(thing('project', 'shop'))].sort(), ['calendar', 'host', 'monitoring', 'notes', 'orders', 'sources']);
    assert.deepEqual([...f.plugged(thing('project', 'caldora'))], ['host']);
    assert.deepEqual([...f.plugged({ kind: 'project', name: 'shop', node: 'laptop' })], [], 'another node\'s project');
    assert.deepEqual([tool('orders'), tool('notes'), tool('orders', 'laptop'), tool('calendar'), tool('sources')].map(f.risky), [true, false, false, false, false]);
    // Scenario: A tool's own hint — only the holder's definition counts, and a reload changes it at the next ask of
    // the same authority
    s.reg.current = { ...s.reg.current, tools: [{ name: 'orders', url: 'https://orders.example/mcp', risky: false }] };
    assert.equal(a.facts(T0).risky(tool('orders')), false);
  });

  test('Scenario: A derived rule follows its source — caldora gets a sources block and a reload: the same authority\'s table holds `project:caldora call tool:sources`, and nothing is written to the journal', () => {
    const s = home();
    const a = s.boot();
    const has = (): boolean => a.table(T0).some((r) => formatRule(r, T0, TZ) === 'project:caldora call tool:sources');
    assert.equal(has(), false);
    s.reg.current = { ...s.reg.current, projects: s.reg.current.projects.map((p) => (p.slug === 'caldora' ? { ...p, sources: { mail: {} } as never } : p)) };
    assert.ok(has());
    assert.ok(a.facts(T0).plugged(thing('project', 'caldora')).has('sources'));
    assert.equal(existsSync(join(s.dir, 'rules.jsonl')), false);
  });

  test('Scenario: Everyone a surface admits — `mcp:group:support` is everyone the people\'s endpoint says is in `support`: accepted by the group a project\'s accept list names, and by a written rule', () => {
    const groups: Record<string, string[]> = { 'mcp:sam@harbor.example': ['support'], 'mcp:eve@harbor.example': ['sales'] };
    const s = scratch(SERVER, {
      ...structuredClone(REGISTRY),
      projects: [...structuredClone(REGISTRY).projects.filter((p) => p.slug !== 'caldora'), { slug: 'caldora', repos: ['Bluefin/caldora'], messaging: { accept: ['group:support'] } }],
    }, structuredClone(STATE), { people: { groups: (p) => new Set(groups[p] ?? []) } });
    const a = s.boot();
    const open = (person: string, on: string): Verdict => a.decide({ id: `o-${person}`, from: 'server', person, act: 'open', on: thing('project', on) }, 'chat');
    assert.equal(byText(open('mcp:sam@harbor.example', 'caldora')), 'mcp:group:support open project:caldora', 'Accepted by group');
    assert.equal(open('mcp:eve@harbor.example', 'caldora').ok, false);
    assert.equal(open('mcp:sam@harbor.example', 'shop').ok, false);
    assert.ok(a.change(edit('slack:U0MIRA', 'allow', 'mcp:group:support open project:shop'), 'chat').ok);
    assert.equal(byText(open('mcp:sam@harbor.example', 'shop')), 'mcp:group:support open project:shop', 'Accepted by a written rule');
    assert.deepEqual([...home().boot().facts(T0).localGroups('mcp:sam@harbor.example')], [], 'no endpoint plugged in: no groups');
  });

  test('what later blocks provide answers none until they plug it in, then theirs', () => {
    const f = home().boot().facts(T0);
    assert.deepEqual(
      [f.nodes, f.holds('bluefin'), f.member('server', 'bluefin', 'laptop'), f.validSignIns('server', 'bluefin', 'laptop'), f.projectOrg(thing('project', 'shop')), f.peer('laptop'), f.lastToolEdit(thing('project', 'shop')), [...f.localGroups('mcp:mira@bluefin.example')], f.maxGrant, f.node],
      [['server'], false, false, [], '', false, false, [], 4 * HOUR, 'server'],
    );
    const g = home({
      organisations: { holds: (o) => o === 'bluefin', member: (b, o, n) => b === 'server' && o === 'bluefin' && n === 'laptop', validSignIns: () => [{ person: 'mira@bluefin.example', groups: ['operators'] }], projectOrg: (p) => (p.name === 'shop' ? 'bluefin' : '') },
      link: { nodes: () => ['laptop', 'server'], peer: (n) => n === 'laptop' },
      toolEdits: { lastToolEdit: (p) => p.name === 'shop' },
    }).boot().facts(T0);
    assert.deepEqual(
      [g.nodes, g.holds('bluefin'), g.member('server', 'bluefin', 'laptop'), g.member('server', 'bluefin', 'vm'), g.validSignIns('server', 'bluefin', 'laptop').length, g.projectOrg(thing('project', 'shop')), g.peer('laptop'), g.lastToolEdit(thing('project', 'shop'))],
      [['server', 'laptop'], true, true, false, 1, 'bluefin', true, true],
    );
  });

  test('an ask\'s word about its session does not count: the project is state.json\'s', () => {
    const s = home();
    const a = s.boot();
    assert.ok(a.change(edit('slack:U0MIRA', 'allow', 'project:caldora call tool:notes'), 'chat').ok);
    const lying: Ask = { id: 'l1', from: 'server', person: 'slack:U0SAM', session: { id: SAM_THREAD, project: 'caldora' }, act: 'call', on: tool('notes'), speaker: 'slack:U0SAM' };
    assert.equal(a.decide(lying, 'session').ok, false, 'Sam\'s thread is shop\'s');
    assert.equal(a.sessionCall({ id: 'c1', session: SAM_THREAD, tool: tool('notes'), speaker: 'slack:U0SAM' }).ok, false);
  });
});

describe('decide: the check, and one record line', () => {
  test('one line per decided ask, done or refused, naming the owner, the operator or the rule that allowed it', () => {
    const s = home();
    const a = s.boot();
    assert.equal(byText(a.decide({ id: 'd1', from: 'server', person: 'slack:U0SAM', act: 'write', on: session(SAM_THREAD), conversation: SAM_THREAD, speaker: 'slack:U0SAM' }, 'chat')), 'owner');
    assert.equal(byText(a.decide({ id: 'd2', from: 'server', person: 'slack:U0MIRA', act: 'change', on: session(SAM_THREAD), speaker: 'slack:U0MIRA' }, 'chat')), 'operator');
    assert.equal(byText(a.decide({ id: 'd3', from: 'server', person: 'slack:U0SAM', act: 'see', on: thing('project', 'shop'), speaker: 'slack:U0SAM' }, 'chat')), 'slack:* see project:shop');
    assert.equal(a.decide({ id: 'd4', from: 'server', person: 'slack:T0HARB/U0EVE', act: 'open', on: thing('project', 'shop') }, 'chat').ok, false);
    assert.deepEqual(s.lines().map((l) => [l.ask, l.via, l.act, l.on, l.answer, l.by ?? null]), [
      ['d1', 'chat', 'write', `session:${SAM_THREAD}`, 'done', 'owner'],
      ['d2', 'chat', 'change', `session:${SAM_THREAD}`, 'done', 'operator'],
      ['d3', 'chat', 'see', 'project:shop', 'done', 'slack:* see project:shop'],
      ['d4', 'chat', 'open', 'project:shop', 'refused', null],
    ]);
    assert.deepEqual(s.journal(), [], 'deciding writes no rule');
  });

  test('an ask one of this node\'s sessions makes is in its owner\'s name, with its project, as state.json has them; an ask not over the link is from this node', () => {
    const s = home();
    const a = s.boot();
    // Mira, the node's operator, speaks in Sam's session: her rights do not come along into it
    const viaSam: Ask = { id: 'd1', from: 'server', person: 'slack:U0MIRA', speaker: 'slack:U0MIRA', session: { id: SAM_THREAD, project: 'caldora' }, act: 'call', on: tool('orders') };
    assert.equal(a.decide(viaSam, 'session').ok, false);
    assert.equal(byText(a.decide({ ...viaSam, id: 'd2', act: 'see', on: thing('project', 'shop') }, 'session')), 'slack:* see project:shop', 'what Sam may do, it may');
    // a session nobody owns names nobody, whoever the caller says; one that does not exist neither
    assert.equal(a.decide({ ...viaSam, id: 'd3', session: { id: 'cron:r1:shop', project: 'shop' } }, 'session').ok, false);
    assert.equal(a.decide({ ...viaSam, id: 'd4', session: { id: 'thread:1733839999.0000', project: 'shop' } }, 'session').ok, false);
    // made in a chat of this node, whatever node it names
    assert.equal(byText(a.decide({ id: 'd5', from: 'laptop', person: 'slack:U0SAM', act: 'see', on: thing('project', 'shop') }, 'chat')), 'slack:* see project:shop');
    assert.deepEqual(s.lines().map((l) => [l.ask, l.from, l.person ?? null, l.speaker ?? null, l.session ?? null, l.answer]), [
      ['d1', 'server', 'slack:U0SAM', 'slack:U0MIRA', SAM_THREAD, 'refused'],
      ['d2', 'server', 'slack:U0SAM', 'slack:U0MIRA', SAM_THREAD, 'done'],
      ['d3', 'server', null, 'slack:U0MIRA', 'cron:r1:shop', 'refused'],
      ['d4', 'server', null, 'slack:U0MIRA', 'thread:1733839999.0000', 'refused'],
      ['d5', 'server', 'slack:U0SAM', null, null, 'done'],
    ]);
  });
});

describe('change: allow and revoke', () => {
  test('Scenario: Thirty minutes — a rule for one session without an end lasts 30 minutes; that session gets it, the one next to it does not, and after 30 minutes neither', () => {
    const s = home();
    const a = s.boot();
    const r = a.change(edit('slack:U0MIRA', 'allow', `session:${SAM_THREAD} call tool:notes`), 'chat');
    assert.ok(r.ok);
    assert.deepEqual(r.line, {
      op: 'allow', ask: `e-allow-session:${SAM_THREAD} call tool:notes`,
      rule: { who: { from: session(SAM_THREAD) }, may: 'call', on: tool('notes'), since: T0, until: T0 + 30 * MIN, by: 'slack:U0MIRA' },
    }, 'the rule as the node keeps it: stamped with the asker and the time');
    assert.deepEqual(s.journal().map((l) => JSON.parse(l)), [r.line]);
    const calls = (key: string, speaker: string): boolean => a.sessionCall({ id: `c-${key}`, session: key, tool: tool('notes'), speaker }).ok;
    assert.ok(calls(SAM_THREAD, 'slack:U0SAM'));
    assert.equal(calls(OWEN_DM, 'slack:U0OWEN'), false);
    s.clock.now = T0 + 30 * MIN;
    assert.equal(calls(SAM_THREAD, 'slack:U0SAM'), false);
  });

  test('Scenario: The answer says whom the rule covers — `allow @Mira watch … for 2h` at 14:00 is kept as `… until 16:00`', () => {
    const a = home().boot();
    const r = a.change(edit('slack:U0SAM', 'allow', `slack:U0MIRA watch session:${SAM_THREAD} for 2h`), 'chat');
    assert.ok(r.ok && r.line.op === 'allow');
    assert.equal(formatRule(r.line.rule, T0, TZ), `slack:U0MIRA watch session:${SAM_THREAD} until 16:00`);
  });

  test('the command line on its own node writes the rules of any session there, as one of the node\'s operators', () => {
    const s = home();
    const r = s.boot().change(edit('cli', 'allow', `slack:U0OWEN write session:${SAM_THREAD} for 1h`), 'cli');
    assert.ok(r.ok && r.line.op === 'allow' && r.line.rule.by === 'cli');
    assert.deepEqual(s.lines().map((l) => [l.via, l.person, l.answer, l.by]), [['cli', 'cli', 'done', 'operator']]);
  });

  test('refusals say why, write nothing to the journal, and leave one record line each', () => {
    const s = home();
    const a = s.boot();
    const refused = (e: RuleEdit): string => {
      const r = a.change(e, 'chat');
      assert.ok(!r.ok, JSON.stringify(e.edit));
      return r.why;
    };
    // Scenario: No self-grant (noSelfGrantTest): Sam does not own `orders`
    assert.match(refused(edit('slack:U0SAM', 'allow', `session:${SAM_THREAD} call tool:orders for 1h`)), /^you may not change `tool:orders`/);
    // Scenario: About another thing (ruleAboutAnotherThingTest): asked as a change of Sam's session, a rule about `orders`
    assert.match(refused({ ...edit('slack:U0SAM', 'allow', `session:${SAM_THREAD} call tool:orders for 1h`), on: session(SAM_THREAD) }), /is about `tool:orders`, not `session:thread:1733832000\.1234`/);
    // Scenario: Too long (grantTooLongTest): naming the 4-hour limit
    assert.equal(refused(edit('slack:U0MIRA', 'allow', `session:${SAM_THREAD} call tool:notes for 6h`)), 'a rule for one session ends within 4 hours');
    // Scenario: An organisation the node does not hold (ruleNeedsItsOrganisationTest, ruleOnAContextNeedsItTest, ruleForAContextNeedsItTest)
    assert.equal(refused(edit('slack:U0MIRA', 'allow', 'kestrel:group:operators see project:caldora')), 'this node holds no organisation `kestrel`');
    assert.equal(refused(edit('cli', 'allow', 'slack:U0SAM see context:kestrel')), 'this node holds no organisation `kestrel`');
    assert.equal(refused(edit('cli', 'allow', 'context:kestrel call tool:notes')), 'this node holds no organisation `kestrel`');
    // a revoke of no rule
    assert.equal(refused(edit('slack:U0MIRA', 'revoke', 'slack:U0EVE watch project:shop')), 'no rule `slack:U0EVE watch project:shop` is in the table');
    // an end before now
    assert.equal(refused({ ...edit('slack:U0MIRA', 'allow', 'project:caldora call tool:notes'), edit: { allow: { ...text('project:caldora call tool:notes'), until: T0 - MIN } } }), 'the rule would end before it starts');
    // Scenario: A tool the sandbox calls directly / The GitHub token
    assert.equal(refused(edit('slack:U0MIRA', 'revoke', 'project:shop call tool:monitoring')), '`tool:monitoring` is an MCP entry the sandbox calls directly, past the bot: only taking the entry out of the project narrows it');
    assert.match(refused(edit('cli', 'allow', 'project:caldora call tool:github.workflows for 1h')), /`\/aven grant workflows 1h`/);
    assert.match(refused(edit('cli', 'revoke', 'project:caldora call tool:github.workflows')), /`\/aven grant workflows off`/);
    assert.deepEqual(s.journal(), [], 'nothing written');
    assert.equal(existsSync(join(s.dir, 'rules.jsonl')), false);
    const lines = s.lines();
    assert.equal(lines.length, 11);
    assert.ok(lines.every((l) => l.answer === 'refused' && l.act === 'change' && typeof l.why === 'string'));
  });

  test('a journal that cannot be written: the rule is neither kept nor counted, the answer says so, and the ask has its one line', () => {
    const s = home();
    const a = s.boot();
    mkdirSync(join(s.dir, 'rules.jsonl')); // after the boot read it: every append now fails
    const r = a.change(edit('slack:U0MIRA', 'allow', `session:${SAM_THREAD} call tool:notes for 1h`), 'chat');
    assert.deepEqual(r, { ok: false, why: 'the rule was not kept: rules.jsonl could not be written (EISDIR)' });
    assert.equal(a.sessionCall({ id: 'c1', session: SAM_THREAD, tool: tool('notes'), speaker: 'slack:U0SAM' }).ok, false);
    assert.deepEqual(s.lines().map((l) => [l.act, l.answer]), [['change', 'refused'], ['call', 'refused']]);
  });

  test('Scenario: A tool the sandbox calls directly — judged for the project the rule is for: clientsite\'s own `sources` entry is called past the bot, though shop\'s `sources` is the bot\'s', () => {
    const CLIENT_THREAD = 'thread:1733832000.7777';
    const s = scratch(SERVER, {
      ...structuredClone(REGISTRY),
      projects: [...structuredClone(REGISTRY).projects, { slug: 'clientsite', repos: ['Bluefin/clientsite'], mcp: [{ name: 'sources', url: 'https://daemon.example/mcp' }] }],
    }, { ...structuredClone(STATE), chats: { ...structuredClone(STATE).chats, [CLIENT_THREAD]: chat(CLIENT_THREAD, 'clientsite', 'slack:U0SAM') } });
    const a = s.boot();
    const PAST = '`tool:sources` is an MCP entry the sandbox calls directly, past the bot: only taking the entry out of the project narrows it';
    assert.deepEqual(a.change(edit('slack:U0MIRA', 'revoke', 'project:clientsite call tool:sources'), 'chat'), { ok: false, why: PAST });
    assert.deepEqual(a.change(edit('slack:U0MIRA', 'allow', `session:${CLIENT_THREAD} call tool:sources for 1h`), 'chat'), { ok: false, why: PAST }, 'a session of clientsite');
    assert.equal(existsSync(join(s.dir, 'rules.jsonl')), false);
    const listed = a.rulesText(thing('project', 'clientsite'), { id: 'r1', from: 'server', person: 'slack:U0SAM' }, 'chat');
    assert.ok(listed.ok);
    assert.match(listed.text, /• project:clientsite call tool:sources — registry: mcp entry of clientsite — not checked per call: the sandbox calls it directly/);
    // shop's `sources` is served by the bot: its rule is checked per call, and a revoke of it narrows something
    assert.ok(a.change(edit('slack:U0MIRA', 'revoke', 'project:shop call tool:sources'), 'chat').ok);
    const shop = a.rulesText(thing('project', 'shop'), { id: 'r2', from: 'server', person: 'slack:U0SAM' }, 'chat');
    assert.ok(shop.ok && /• project:shop call tool:sources — registry: sources block of shop; revoked by slack:U0MIRA, 2026-12-10 14:00$/.test(shop.text), shop.ok ? shop.text : '');
  });

  test('Scenario: Allowed again — after the revoke, `allow project:shop call tool:sources for 2h` counts for two hours, by the written rule', () => {
    const s = home();
    const a = s.boot();
    assert.ok(a.change(edit('slack:U0MIRA', 'revoke', 'project:shop call tool:sources'), 'chat').ok);
    const calls = (): Called => a.sessionCall({ id: `c${s.clock.now}`, session: SAM_THREAD, tool: tool('sources'), speaker: 'slack:U0SAM' });
    assert.equal(calls().ok, false);
    assert.ok(a.change(edit('slack:U0MIRA', 'allow', 'project:shop call tool:sources for 2h'), 'chat').ok);
    assert.equal(byText(calls() as Verdict), 'project:shop call tool:sources until 16:00');
    s.clock.now = T0 + 2 * HOUR - MIN;
    assert.ok(calls().ok);
    s.clock.now = T0 + 2 * HOUR;
    assert.equal(calls().ok, false, 'its two hours are over, and the derived rule stays revoked');
  });

  test('a record that cannot be written sinks no ask: each is answered as it would be, and a rule is kept', () => {
    const s = home();
    const a = s.boot();
    writeFileSync(join(s.dir, 'record'), 'not a directory'); // every line now fails to be written
    assert.equal(byText(a.decide({ id: 'd1', from: 'server', person: 'slack:U0SAM', act: 'see', on: thing('project', 'shop') }, 'chat')), 'slack:* see project:shop');
    assert.ok(a.change(edit('slack:U0MIRA', 'allow', `session:${SAM_THREAD} call tool:notes for 1h`), 'chat').ok);
    assert.ok(a.sessionCall({ id: 'c1', session: SAM_THREAD, tool: tool('notes'), speaker: 'slack:U0SAM' }).ok);
    assert.equal(s.journal().length, 1);
  });
});

describe('a rule names another node only once it proved itself (node-login)', () => {
  /** `laptop` in Bluefin, Owen its operator, notes its tool; the link's table and pins as `nodes()` lists them, or no link (a node in no organisation). */
  const laptop = (link?: Link): Scratch => scratch(
    { installation: 'laptop', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true, contexts: [{ org: 'bluefin', operators: 'operators' }] },
    { projects: [{ slug: 'caldora', repos: ['Bluefin/caldora'], organisation: 'bluefin', tools: ['notes'] }], tools: [{ name: 'notes', url: 'https://notes.example/mcp', risky: false }] },
    { operators: [operator('U0OWEN')] },
    { organisations: { holds: (o) => o === 'bluefin', member: () => false, validSignIns: () => [], projectOrg: (p) => (p.name === 'caldora' && (p.node ?? 'laptop') === 'laptop' ? 'bluefin' : '') }, ...(link ? { link } : {}) },
  );
  const BUILDBOX = 'session:buildbox/routine:r1 call tool:notes';
  const NOT_PROVED = '`buildbox` has not proved itself here: a rule names another node only once that node has';
  const onLaptop = (op: 'allow' | 'revoke', rule: string): RuleEdit => ({ ...edit('cli', op, rule), from: 'laptop' });
  /** Whoever the hub lists as `buildbox`, a member of Bluefin by a proof that verified: its routine r1 calls laptop's notes. */
  const routineCall = (a: Authority): boolean =>
    a.proving({ org: 'bluefin', signIn: { person: 'eve@bluefin.example', groups: [] } }, 'buildbox')
      .check({ id: 'x1', from: 'buildbox', org: 'bluefin', session: { id: 'routine:r1', project: 'ops' }, act: 'call', on: tool('notes', 'laptop') }, 'link').ok;

  test('Scenario: A name nobody proved — Owen runs `aven allow session:buildbox/routine:r1 call tool:notes` on laptop, which never counted a buildbox: refused saying so, with the one record line of a refused change, and a node that takes the name later finds no rule waiting for it', () => {
    const s = laptop({ nodes: () => ['server'], peer: () => false });
    const a = s.boot();
    assert.deepEqual(a.change(onLaptop('allow', BUILDBOX), 'cli'), { ok: false, why: NOT_PROVED });
    assert.equal(existsSync(join(s.dir, 'rules.jsonl')), false, 'nothing written');
    assert.deepEqual(s.lines().map((l) => [l.via, l.person, l.act, l.on, l.answer, l.why]), [['cli', 'cli', 'change', 'tool:notes', 'refused', NOT_PROVED]]);
    assert.equal(routineCall(a), false, 'the newcomer under the name finds no rule');
  });

  test('the same rule is written once the node is in the table, and covers it', () => {
    const s = laptop({ nodes: () => ['server', 'buildbox'], peer: () => false });
    const a = s.boot();
    const r = a.change(onLaptop('allow', BUILDBOX), 'cli');
    assert.ok(r.ok && r.line.op === 'allow', r.ok ? '' : r.why);
    assert.equal(formatRule(r.line.rule, T0, TZ), `${BUILDBOX} until 14:30`);
    assert.equal(routineCall(a), true);
  });

  test('a revoke is never refused for it: a rule naming a node since forgotten (its pin taken out) is taken back, and cannot be written again', () => {
    let known = ['buildbox'];
    const s = laptop({ nodes: () => known, peer: (n) => known.includes(n) });
    const a = s.boot();
    assert.ok(a.change(onLaptop('allow', BUILDBOX), 'cli').ok);
    known = [];
    const r = a.change(onLaptop('revoke', BUILDBOX), 'cli');
    assert.ok(r.ok && r.line.op === 'revoke', r.ok ? '' : r.why);
    assert.equal(routineCall(a), false);
    assert.deepEqual(a.change(onLaptop('allow', BUILDBOX), 'cli'), { ok: false, why: NOT_PROVED });
  });

  test('without a link only this node is proved: a rule naming another node is refused; one naming this node by name, or no node, is kept', () => {
    const s = laptop();
    const a = s.boot();
    assert.deepEqual(a.change(onLaptop('allow', 'project:server/shop call tool:notes'), 'cli'), {
      ok: false, why: '`server` has not proved itself here: a rule names another node only once that node has',
    });
    assert.deepEqual(a.change(onLaptop('allow', 'node:server call tool:notes'), 'cli'), {
      ok: false, why: '`server` has not proved itself here: a rule names another node only once that node has',
    }, 'the sessions of a whole node');
    for (const rule of ['project:laptop/caldora call tool:notes', 'project:caldora see tool:notes', 'node watch project:caldora', 'nodes:bluefin call tool:notes', 'slack:U0SAM see project:caldora']) {
      const r = a.change(onLaptop('allow', rule), 'cli');
      assert.ok(r.ok, `${rule}: ${r.ok ? '' : r.why}`);
    }
  });

  test('the configuration names a node as a rule does: `shop` accepts `buildbox/ops`, and the entry counts only while buildbox is pinned by hand — a member that proved itself under the name finds no rule waiting for it', () => {
    let pinned = false;
    const s = scratch(
      { installation: 'laptop', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true, contexts: [{ org: 'bluefin', operators: 'operators' }] },
      { projects: [{ slug: 'shop', repos: ['Bluefin/shop'], organisation: 'bluefin', messaging: { accept: ['buildbox/ops'] } }] },
      { operators: [operator('U0OWEN')] },
      // buildbox is in the table: a member of Bluefin claimed the name and its proof verified
      { organisations: { holds: (o) => o === 'bluefin', member: () => false, validSignIns: () => [], projectOrg: (p) => (p.name === 'shop' && (p.node ?? 'laptop') === 'laptop' ? 'bluefin' : '') }, link: { nodes: () => ['buildbox'], peer: () => pinned } },
    );
    const a = s.boot();
    const named = (): string[] => a.table(T0).filter((r) => 'from' in r.who && r.who.from.node === 'buildbox').map((r) => formatRule(r, T0, TZ));
    const opens = (id: string): boolean =>
      a.proving({ org: 'bluefin', signIn: { person: 'eve@bluefin.example', groups: [] } }, 'buildbox')
        .check({ id, from: 'buildbox', org: 'bluefin', session: { id: 'thread:1', project: 'ops' }, act: 'open', on: { kind: 'project', name: 'shop', node: 'laptop' } }, 'link').ok;
    assert.deepEqual(named(), []);
    assert.equal(opens('x1'), false);
    pinned = true; // the operator pinned buildbox's key in hub.peers.json and reloaded
    assert.deepEqual(named(), ['project:buildbox/ops open project:shop']);
    assert.equal(opens('x2'), true);
    pinned = false; // the pin taken out takes the entry's rule with it
    assert.equal(opens('x3'), false);
  });
});

describe('a node\'s operator and somebody\'s session', () => {
  test('Scenario: A node\'s operator and somebody\'s session — with `slack:* write project:shop` revoked, Mira\'s reply in Sam\'s thread is refused; once she allows herself, it is taken, and `rules` shows it to Sam under her name', () => {
    const s = home();
    const a = s.boot();
    assert.ok(a.change(edit('slack:U0MIRA', 'revoke', 'slack:* write project:shop'), 'chat').ok);
    const reply = (id: string): Verdict =>
      a.decide({ id, from: 'server', person: 'slack:U0MIRA', speaker: 'slack:U0MIRA', act: 'write', on: session(SAM_THREAD), conversation: SAM_THREAD }, 'chat');
    assert.equal(reply('w1').ok, false, 'operatorNeedsTheRuleTest');
    assert.ok(a.change(edit('slack:U0MIRA', 'allow', `slack:U0MIRA write session:${SAM_THREAD}`), 'chat').ok);
    assert.equal(byText(reply('w2')), `slack:U0MIRA write session:${SAM_THREAD}`, 'operatorWritesTheRuleTest (a rule for a person, not for one session: no end by default)');
    const shown = a.rulesText(session(SAM_THREAD), { id: 'r1', from: 'server', person: 'slack:U0SAM', speaker: 'slack:U0SAM' }, 'chat');
    assert.ok(shown.ok && shown.text.includes(`• slack:U0MIRA write session:${SAM_THREAD} — allowed by slack:U0MIRA, 2026-12-10 14:00`), JSON.stringify(shown));
    assert.deepEqual(s.lines().map((l) => [l.ask, l.act, l.answer]).slice(1), [['w1', 'write', 'refused'], [`e-allow-slack:U0MIRA write session:${SAM_THREAD}`, 'change', 'done'], ['w2', 'write', 'done'], ['r1', 'see', 'done']]);
  });
});

describe('a restart', () => {
  test('Scenario: A restart — a rule kept by `change` counts in a new authority over the same files; an ended one does not; a revoked derived rule stays revoked after a reload', () => {
    const s = home();
    const before = s.boot();
    assert.ok(before.change(edit('slack:U0MIRA', 'allow', `session:${SAM_THREAD} call tool:notes until 16:00`), 'chat').ok);
    assert.ok(before.change(edit('slack:U0MIRA', 'revoke', 'project:shop call tool:sources'), 'chat').ok);
    const calls = (a: Authority, t: string): boolean => a.sessionCall({ id: `c-${t}`, session: SAM_THREAD, tool: tool(t), speaker: 'slack:U0SAM' }).ok;
    const after = s.boot();
    assert.ok(calls(after, 'notes'), 'kept across the restart');
    assert.equal(calls(after, 'sources'), false);
    s.reg.current = structuredClone(REGISTRY); // `/aven reload`, shop's sources block unchanged
    assert.equal(calls(after, 'sources'), false, 'Scenario: A derived rule revoked — out of the table for good');
    assert.ok(!after.table(T0).some((r) => formatRule(r, T0, TZ) === 'project:shop call tool:sources'));
    s.clock.now = T0 + 2 * HOUR; // 16:00
    assert.equal(calls(s.boot(), 'notes'), false, 'Scenario: An end while the bot is down — ended, and the journal still holds its line');
    assert.equal(s.journal().length, 2);
  });
});

describe('sessionCall: the seam of a session\'s tools/call', () => {
  test('allowed in the owner\'s name, recorded with the session, the speaker and the approver; refused with the reason', () => {
    const s = home();
    const a = s.boot();
    assert.ok(a.change(edit('slack:U0MIRA', 'allow', `session:${SAM_THREAD} call tool:orders for 1h`), 'chat').ok);
    const n = s.lines().length;
    const call = (key: string, t: string, speaker?: string, approver?: string) =>
      a.sessionCall({ id: `c${s.lines().length}`, session: key, tool: tool(t), ...(speaker ? { speaker } : {}), ...(approver ? { approver } : {}) });
    assert.equal(byText(call(SAM_THREAD, 'sources', 'slack:U0SAM') as Verdict), 'project:shop call tool:sources', 'Scenario: A served tool');
    assert.deepEqual(call(SAM_THREAD, 'weather', 'slack:U0SAM'), { ok: false, why: '`tool:weather` is not plugged into `project:shop`' }); // notPluggedInTest
    assert.deepEqual(call(SAM_THREAD, 'sources', 'slack:T0HARB/U0EVE'), { ok: false, why: 'slack:T0HARB/U0EVE may not write into this session' }); // a speaker who may not write into it (unshareTest below: one who no longer may)
    assert.deepEqual(call(SAM_THREAD, 'sources'), { ok: false, why: 'nobody speaks in this turn, and only a session nobody owns acts with nobody speaking' }); // noSpeakerOnlyInARoutineTest
    assert.equal(byText(call('cron:r1:shop', 'sources') as Verdict), 'project:shop call tool:sources', 'a routine\'s turn passes on the routine\'s own rules');
    assert.deepEqual(call(SAM_THREAD, 'orders', 'slack:U0SAM'), { ok: false, why: '`tool:orders` is risky, and nobody approved the call' });
    assert.deepEqual(call(SAM_THREAD, 'orders', 'slack:U0SAM', 'slack:U0OWEN'), { ok: false, why: '`tool:orders` is risky, and slack:U0OWEN may not approve for this session' });
    assert.ok(call(SAM_THREAD, 'orders', 'slack:U0SAM', 'slack:U0SAM').ok, 'Scenario: The owner approves');
    assert.deepEqual(call(OWEN_DM, 'orders', 'slack:U0OWEN', 'slack:U0OWEN'), { ok: false, why: "no rule lets this session call `tool:orders`. One of this node's operators can allow it: `allow project:shop call tool:orders` lets every session of `shop` call it" });
    assert.equal(call('thread:1733839999.0000', 'sources', 'slack:U0SAM').ok, false, 'no such session');
    const lines = s.lines().slice(n);
    assert.equal(lines.length, 10, 'one line per call');
    assert.ok(lines.every((l) => l.via === 'session' && l.act === 'call'));
    assert.deepEqual(
      lines.map((l) => [l.session, l.person ?? null, l.speaker ?? null, l.approver ?? null, l.on, l.answer]),
      [
        [SAM_THREAD, 'slack:U0SAM', 'slack:U0SAM', null, 'tool:sources', 'done'],
        [SAM_THREAD, 'slack:U0SAM', 'slack:U0SAM', null, 'tool:weather', 'refused'],
        [SAM_THREAD, 'slack:U0SAM', 'slack:T0HARB/U0EVE', null, 'tool:sources', 'refused'],
        [SAM_THREAD, 'slack:U0SAM', null, null, 'tool:sources', 'refused'],
        ['cron:r1:shop', null, null, null, 'tool:sources', 'done'],
        [SAM_THREAD, 'slack:U0SAM', 'slack:U0SAM', null, 'tool:orders', 'refused'],
        [SAM_THREAD, 'slack:U0SAM', 'slack:U0SAM', 'slack:U0OWEN', 'tool:orders', 'refused'],
        [SAM_THREAD, 'slack:U0SAM', 'slack:U0SAM', 'slack:U0SAM', 'tool:orders', 'done'],
        [OWEN_DM, 'slack:U0OWEN', 'slack:U0OWEN', 'slack:U0OWEN', 'tool:orders', 'refused'],
        ['thread:1733839999.0000', null, 'slack:U0SAM', null, 'tool:sources', 'refused'],
      ],
    );
    assert.equal(lines.find((l) => l.on === 'tool:weather')!.why, '`tool:weather` is not plugged into `project:shop`');
  });

  test('projectCalls: whether every session of a project may call a tool, whoever opened it — a served tool by its derived rule, a plugged one only once a rule names the project; no record line', () => {
    const s = home();
    const a = s.boot();
    const n = s.lines().length;
    assert.equal(a.projectCalls('shop', 'sources'), true, 'what the bot serves the project: its derived rule');
    assert.equal(a.projectCalls('shop', 'notes'), false, 'plugged in, and no rule: only a session an operator owns calls it');
    assert.ok(a.change(edit('slack:U0MIRA', 'allow', `session:${SAM_THREAD} call tool:notes for 1h`), 'chat').ok);
    assert.equal(a.projectCalls('shop', 'notes'), false, 'a rule for one session opens the tool to that session alone');
    assert.ok(a.change(edit('slack:U0MIRA', 'allow', 'project:shop call tool:notes'), 'chat').ok);
    assert.equal(a.projectCalls('shop', 'notes'), true);
    assert.equal(a.projectCalls('caldora', 'notes'), false, "another project's sessions are not covered by it");
    assert.equal(a.projectCalls('shop', 'orders'), false, 'and no other tool is');
    assert.equal(s.lines().length, n + 2, "the two rules' lines alone: nobody asked for a call");
  });

  test('the approver is kept only where an approval counts: a call of a tool that is not risky names none', () => {
    const s = home();
    s.boot().sessionCall({ id: 'c1', session: SAM_THREAD, tool: tool('sources'), speaker: 'slack:U0SAM', approver: 'slack:U0SAM' });
    assert.equal(s.lines()[0]!.approver, undefined);
  });
});

describe('the record: no content', () => {
  test('every ask decided through decide, change or sessionCall leaves exactly one record line, and no message, tool input or answer reaches it', () => {
    const s = home();
    const a = s.boot();
    // What the callers hold when they ask: the person's message, the call's arguments and the tool's answer.
    const message = { id: 'm1', from: 'server', person: 'slack:U0SAM', act: 'write', on: session(SAM_THREAD), conversation: SAM_THREAD, speaker: 'slack:U0SAM', text: `please look ${MARKER}` } as Ask;
    a.decide(message, 'chat');
    a.change({ ...edit('slack:U0MIRA', 'allow', `slack:U0SAM watch session:${OWEN_DM} for 1h`), text: `let Sam watch ${MARKER}` } as RuleEdit, 'chat');
    a.change({ ...edit('slack:U0SAM', 'allow', 'slack:U0SAM call tool:orders for 1h'), text: MARKER } as RuleEdit, 'chat');
    a.sessionCall({ id: 'c1', session: SAM_THREAD, tool: tool('sources'), speaker: 'slack:U0SAM', arguments: { query: MARKER }, result: { text: MARKER } } as never);
    a.sessionCall({ id: 'c2', session: SAM_THREAD, tool: tool('weather'), speaker: 'slack:U0SAM', arguments: { query: MARKER } } as never);
    a.rulesText(thing('project', 'shop'), { id: 'r1', from: 'server', person: 'slack:U0SAM', text: MARKER } as never, 'chat');
    const raw = readdirSync(join(s.dir, 'record')).map((f) => readFileSync(join(s.dir, 'record', f), 'utf8')).join('');
    assert.equal(raw.split('\n').filter(Boolean).length, 6, 'one line per ask');
    assert.ok(!raw.includes(MARKER), raw);
    assert.deepEqual(s.lines().map((l) => l.answer), ['done', 'done', 'refused', 'done', 'refused', 'done']);
  });
});

describe('the activity: each decided ask beside its line (topology-map D5)', () => {
  test('a session\'s call names its project and the answer; a `see` of the node is not published; no content', () => {
    const bus = createActivity();
    const seen: Activity[] = [];
    bus.subscribe((x) => seen.push(x));
    const s = home({ activity: bus });
    const a = s.boot();
    a.sessionCall({ id: 'c1', session: SAM_THREAD, tool: tool('sources'), speaker: 'slack:U0SAM', arguments: { query: MARKER }, result: { text: MARKER } } as never);
    a.sessionCall({ id: 'c2', session: SAM_THREAD, tool: tool('weather'), speaker: 'slack:U0SAM', arguments: { query: MARKER } } as never);
    a.rulesText(thing('node', ''), { id: 'r1', from: 'server', person: 'cli' }, 'cli');
    assert.deepEqual(seen, [
      { kind: 'ask', via: 'session', from: 'server', project: 'shop', may: 'call', on: 'tool:sources', answer: 'done' },
      { kind: 'ask', via: 'session', from: 'server', project: 'shop', may: 'call', on: 'tool:weather', answer: 'refused' },
    ]);
    assert.equal(s.lines().length, 3, 'the record still has every line, the see of the node too');
    assert.ok(!JSON.stringify(seen).includes(MARKER));
  });
});

describe('rules [<what>] through the authority (task 4.4)', () => {
  test('a `see` ask on the thing: recorded, and the listing when it is allowed; refused saying so', () => {
    const s = home();
    const a = s.boot();
    const sam = a.rulesText(thing('project', 'shop'), { id: 'r1', from: 'server', person: 'slack:U0SAM', speaker: 'slack:U0SAM' }, 'chat');
    assert.ok(sam.ok);
    assert.match(sam.text, /^Rules that reach project:shop\nOwners: the node's operators\n/);
    assert.match(sam.text, /• project:shop call tool:monitoring — registry: mcp entry of shop — not checked per call: the sandbox calls it directly/);
    const eve = a.rulesText(thing('project', 'shop'), { id: 'r2', from: 'server', person: 'slack:T0HARB/U0EVE' }, 'chat');
    assert.deepEqual(eve, { ok: false, why: 'you may not see `project:shop`' });
    const cli = a.rulesText(thing('node', ''), { id: 'r3', from: 'server', person: 'cli' }, 'cli');
    assert.ok(cli.ok && cli.text.startsWith('Rules that reach node\n'));
    assert.deepEqual(s.lines().map((l) => [l.ask, l.via, l.act, l.on, l.answer]), [
      ['r1', 'chat', 'see', 'project:shop', 'done'], ['r2', 'chat', 'see', 'project:shop', 'refused'], ['r3', 'cli', 'see', 'node', 'done'],
    ]);
  });

  test('Scenario: Derived and written — a revoked derived rule is listed as revoked by whom, and a written one with its writer and time', () => {
    const s = home();
    const a = s.boot();
    assert.ok(a.change(edit('slack:U0MIRA', 'revoke', 'project:shop call tool:sources'), 'chat').ok);
    s.clock.now = T0 + 5 * MIN;
    assert.ok(a.change(edit('slack:U0MIRA', 'allow', `slack:U0SAM watch session:${OWEN_DM} for 1h`, {}, s.clock.now), 'chat').ok);
    s.reg.current = structuredClone(REGISTRY); // a reload
    const r = a.rulesText(thing('project', 'shop'), { id: 'r1', from: 'server', person: 'slack:U0SAM' }, 'chat');
    assert.ok(r.ok);
    assert.match(r.text, /• slack:U0SAM watch session:dm:D0OWEN:shop until 15:05 — allowed by slack:U0MIRA, 2026-12-10 14:05/);
    assert.match(r.text, /Revoked derived rules \(they stay out until an `allow` writes one back\):\n• project:shop call tool:sources — registry: sources block of shop; revoked by slack:U0MIRA, 2026-12-10 14:00/);
  });
});

// ── the model's nodes as installations ───────────────────────────────────────────────────────────────────────

/** The model's people are chat people here; '' is nobody. */
const person = (p: string): string => (p === '' ? '' : `slack:U0${p.toUpperCase()}`);
/** The model's sessions are conversation keys here. */
const KEY: Record<string, string> = {
  s1: 'thread:1733832000.0001', s3: 'dm:D0OWEN:harborsite', s6: 'thread:1733832000.0006', // laptop's
  s2: 'thread:1733832000.1234', s5: 'thread:1733832000.5555', s7: 'cron:r1:shop', // server's
  s4: 'thread:1733832000.0004', // vm's
};
const realThing = (x: Thing): Thing => (x.kind === 'session' ? { ...x, name: KEY[x.name] ?? x.name } : x);
function realWho(w: Who): Who {
  if ('local' in w) return { local: person(w.local) };
  if ('member' in w) return { member: [w.member[0], person(w.member[1])] };
  return 'from' in w ? { from: realThing(w.from) } : w;
}
/** A model rule as its text says it here: the model's hours from 14:00, its `Forever` no end. */
function realRule(j: ModelRule): RuleText {
  const r = ruleOf(j);
  return { who: realWho(r.who), may: r.may, on: realThing(r.on), ...(r.until !== undefined ? { until: T0 + r.until * HOUR } : {}) };
}
/** A model ask as it reaches the node: renamed, and a session from another node is where that node says (the sender). */
function realAsk(a: Ask): Ask {
  return {
    ...a, person: person(a.person ?? ''), speaker: person(a.speaker ?? ''), approver: person(a.approver ?? ''), on: realThing(a.on),
    ...(a.session ? { session: { id: KEY[a.session.id] ?? a.session.id, project: a.session.project } } : {}),
  };
}
/** Block 2's facts of node `n`, as the cast has them (its sign-ins for chat people renamed). */
function castOrganisations(n: string): Organisations {
  const f = factsOf(state0, n);
  return { holds: f.holds, member: f.member, projectOrg: f.projectOrg, validSignIns: (b, o, from) => f.validSignIns(b, o, from).map((s) => ({ ...s, person: person(s.person) })) };
}
const castLink: Link = { nodes: () => Nodes, peer: () => false };
const chatsOf = (sessions: string[]) =>
  Object.fromEntries(sessions.map((s) => [KEY[s]!, chat(KEY[s]!, projectOf(s), ownerOf(s) ? person(ownerOf(s)) : undefined)]));

/** A node of the model as an installation, with the model's steps through its authority. */
interface World {
  s: Scratch;
  a: Authority;
  /** The model's `askAs` on the node itself: a change through `change`, anything else through `decide`. */
  askAs(p: string, act: ModelAction, x: ModelThing, e?: ModelEdit): boolean;
  /** The model's `call`: a session calls a tool, through `sessionCall`. */
  call(s: string, t: string, speaker: string, approver: string): boolean;
  tick(): void;
  /** What the node did: the model's `hist.done`, as record lines. */
  done(): RecordLine[];
}

function world(node: string, s: Scratch): World {
  let id = 0;
  const w: World = {
    s,
    a: s.boot(),
    askAs(p, act, x, e = 'NoEdit') {
      const base = { id: `ask-${id++}`, from: node, person: person(p), speaker: person(p) };
      const on = realThing(thingOf(x));
      if (typeof e === 'object' && (e.tag === 'Allow' || e.tag === 'Revoke')) {
        const r = realRule(e.value);
        return w.a.change({ ...base, act: 'change', on, edit: e.tag === 'Allow' ? { allow: r } : { revoke: r } }, 'chat').ok;
      }
      return w.a.decide({ ...base, act: act.toLowerCase() as Verb, on }, 'chat').ok;
    },
    call(sid, t, speaker, approver) {
      return w.a.sessionCall({ id: `ask-${id++}`, session: KEY[sid]!, tool: tool(t), ...(speaker ? { speaker: person(speaker) } : {}), ...(approver ? { approver: person(approver) } : {}) }).ok;
    },
    tick() {
      s.clock.now += HOUR;
    },
    done: () => s.lines().filter((l) => l.answer === 'done'),
  };
  return w;
}

/** rules0 as the node's operator wrote them; a context's see rule is derived from holding the organisation. */
function writeRules0(w: World, node: string, operatorName: string): void {
  for (const r of rules0) {
    if (nodeOf(r.on) !== node || (r.may === 'See' && r.on.tag === 'AContext')) continue;
    assert.ok(w.askAs(operatorName, 'Change', r.on, Allow(r)), JSON.stringify(r));
  }
}

/** The model's `server`: shop with the server's tools plugged in, Mira its operator, sessions s2 (Sam's), s5 (Mira's), s7 (a routine's). */
function serverNode(organisations: Organisations = castOrganisations('server')): World {
  const s = scratch(
    { installation: 'server', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true, contexts: [{ org: 'bluefin', operators: 'operators' }] },
    {
      // No workspaces entry for the home workspace: the model's node derives no rule for its chat.
      projects: [{ slug: 'shop', repos: ['Bluefin/shop'], organisation: 'bluefin', tools: ['monitoring', 'orders'] }],
      tools: [{ name: 'monitoring', url: 'https://monitoring.example/mcp', risky: false }, { name: 'orders', url: 'https://orders.example/mcp', risky: true }],
      workspaces: {},
    },
    { operators: [operator('U0MIRA')], chats: chatsOf(['s2', 's5', 's7']), routines: { r1: routine('r1', 'shop') } },
    { organisations, link: castLink },
  );
  const w = world('server', s);
  writeRules0(w, 'server', 'mira');
  return w;
}

/** The model's `laptop`: Bluefin's caldora and Harbor's harborsite, notes plugged into caldora, Owen its operator, sessions s1, s3 (Owen's), s6 (Sam's). */
function laptopNode(): World {
  const s = scratch(
    {
      installation: 'laptop', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true,
      contexts: [{ org: 'bluefin', operators: 'operators' }, { org: 'harbor', operators: 'operators' }],
    },
    {
      projects: [
        { slug: 'caldora', repos: ['Bluefin/caldora'], organisation: 'bluefin', tools: ['notes', 'server/monitoring'] },
        { slug: 'harborsite', repos: ['Harbor/harborsite'], organisation: 'harbor' },
      ],
      tools: [{ name: 'notes', url: 'https://notes.example/mcp', risky: false }],
      workspaces: {},
    },
    { operators: [operator('U0OWEN')], chats: chatsOf(['s1', 's3', 's6']) },
    { organisations: castOrganisations('laptop'), link: castLink },
  );
  const w = world('laptop', s);
  writeRules0(w, 'laptop', 'owen');
  return w;
}

const grantOrders: ModelEdit = Allow(rule(From(ASession('s2')), 'Call', ATool('orders'), 2));
const shareS1 = (act: ModelAction): ModelEdit => Allow(rule(Member('bluefin', 'mira'), act, ASession('s1'), Forever));
const shopMonitoring: ModelRule = rule(From(AProject('shop')), 'Call', ATool('monitoring'), Forever);
const lastWhy = (w: World): string | undefined => w.s.lines().at(-1)?.why;

describe('the model\'s stories on one node, through the authority (openspec/model/stories.qnt)', () => {
  test('projectRuleTest', () => {
    const w = serverNode();
    assert.ok(w.call('s2', 'monitoring', 'sam', 'sam'));
    assert.ok(w.done().some((d) => d.session === KEY.s2 && d.person === person('sam') && d.via === 'session'));
  });

  test('noRuleNoCallTest', () => {
    const w = serverNode();
    assert.ok(w.askAs('mira', 'Change', ATool('monitoring'), Revoke(shopMonitoring)));
    assert.equal(w.call('s2', 'monitoring', 'sam', 'sam'), false);
  });

  test('pluggedIsNotAllowedTest', () => {
    const w = laptopNode();
    assert.equal(w.call('s6', 'notes', 'sam', 'sam'), false);
    // the spec's scenario adds the other half: the session of the node's operator may
    assert.ok(w.call('s1', 'notes', 'owen', 'owen'));
  });

  test('ownerRightsOnlyTest', () => {
    assert.equal(serverNode().call('s2', 'orders', 'sam', 'sam'), false);
  });

  test('noSelfGrantTest', () => {
    assert.equal(serverNode().askAs('sam', 'Change', ATool('orders'), grantOrders), false);
  });

  test('ruleAboutAnotherThingTest', () => {
    assert.equal(serverNode().askAs('sam', 'Change', ASession('s2'), grantOrders), false);
  });

  test('grantTooLongTest', () => {
    // The model's `Forever` is past its MaxGrant. Here a rule written without an end lasts 30 minutes (the
    // requirement "A rule for one session ends within four hours"), so the end past the longest grant is the spec's
    // scenario's: 6 hours, refused naming the 4-hour limit.
    const w = serverNode();
    assert.equal(w.askAs('mira', 'Change', ATool('orders'), Allow(rule(From(ASession('s2')), 'Call', ATool('orders'), 6))), false);
    assert.equal(lastWhy(w), 'a rule for one session ends within 4 hours');
  });

  test('grantTest', () => {
    const w = serverNode();
    assert.ok(w.askAs('mira', 'Change', ATool('orders'), grantOrders));
    assert.ok(w.call('s2', 'orders', 'sam', 'sam'));
    assert.ok(w.done().some((d) => d.session === KEY.s2 && d.on === 'tool:orders'));
    // fakeCall: the next session, even for the same person; a session of another node; a node that claims the session.
    // The model's `allowed` is the kernel over the node's table and facts. The first ask names a session of server
    // itself with a person of the forger's choosing, which `decide` never takes from a caller (it asks in s5's owner's
    // name): that one is the kernel over the authority's table and facts, the others come over the link to `decide`.
    const fake = (i: number, f: string, o: string, sid: string, p: string): Ask => realAsk(askOf(mkAsk(i, f, o, p, sid, 'Call', ATool('orders'), 'NoEdit', p, p)));
    const now = w.s.clock.now;
    assert.equal(allowed(fake(-1, 'server', 'bluefin', 's5', 'sam'), w.a.table(now), w.a.facts(now)).ok, false);
    assert.equal(w.a.decide(fake(-1, 'laptop', 'bluefin', 's1', 'owen'), 'link').ok, false);
    assert.equal(w.a.decide(fake(-1, 'laptop', 'bluefin', 's2', 'sam'), 'link').ok, false);
  });

  test('grantEndsTest', () => {
    const w = serverNode();
    assert.ok(w.askAs('mira', 'Change', ATool('orders'), grantOrders));
    w.tick();
    w.tick();
    assert.equal(w.call('s2', 'orders', 'sam', 'sam'), false);
  });

  test('grantRevokedTest', () => {
    const w = serverNode();
    assert.ok(w.askAs('mira', 'Change', ATool('orders'), grantOrders));
    assert.ok(w.askAs('mira', 'Change', ATool('orders'), Revoke(rule(From(ASession('s2')), 'Call', ATool('orders'), 2))));
    assert.equal(w.call('s2', 'orders', 'sam', 'sam'), false);
  });

  test('approvalNeedsARightTest', () => {
    const w = serverNode();
    assert.ok(w.askAs('mira', 'Change', ATool('orders'), grantOrders));
    assert.equal(w.call('s2', 'orders', 'sam', 'owen'), false);
  });

  test('routineTest', () => {
    const w = serverNode();
    assert.ok(w.call('s7', 'monitoring', '', ''));
    assert.ok(w.done().some((d) => d.session === KEY.s7 && d.person === undefined && d.speaker === undefined));
    assert.ok(w.askAs('mira', 'Change', ATool('orders'), Allow(rule(From(ASession('s7')), 'Call', ATool('orders'), Forever))));
    assert.ok(w.askAs('mira', 'Change', ASession('s7'), Allow(rule(Local('mira'), 'Approve', ASession('s7'), Forever))));
    assert.ok(w.call('s7', 'orders', '', 'mira'));
    assert.ok(w.done().some((d) => d.session === KEY.s7 && d.on === 'tool:orders' && d.approver === person('mira')));
    // Scenario: A routine's rule without an end — kept with none
    assert.ok(w.s.journal().map((l) => JSON.parse(l)).some((l) => l.op === 'allow' && l.rule.on.name === 'orders' && 'from' in l.rule.who && l.rule.until === undefined));
  });

  test('routineIsNobodyTest', () => {
    const w = serverNode();
    assert.ok(w.askAs('mira', 'Change', ATool('monitoring'), Revoke(shopMonitoring)));
    assert.equal(w.call('s7', 'monitoring', '', ''), false);
  });

  test('noSpeakerOnlyInARoutineTest', () => {
    assert.equal(serverNode().call('s2', 'monitoring', '', ''), false);
  });

  test('endlessRuleOnlyForOwnRoutineTest', () => {
    // The model refuses a rule without an end for another node's routine. Here, as the requirement says ("Another
    // node's routine"), written without an end it lasts 30 minutes, as for an owned session, and the same rule for
    // 6 hours is refused, naming the 4-hour limit: only laptop's own routine takes a rule without an end.
    const w = laptopNode();
    assert.ok(w.askAs('owen', 'Change', ATool('notes'), Allow(rule(From(ASession('s7')), 'Call', ATool('notes'), Forever))));
    const kept = JSON.parse(w.s.journal().at(-1)!);
    assert.deepEqual([kept.rule.who, kept.rule.until], [{ from: { kind: 'session', name: KEY.s7, node: 'server' } }, T0 + 30 * MIN]);
    assert.equal(w.askAs('owen', 'Change', ATool('notes'), Allow(rule(From(ASession('s7')), 'Call', ATool('notes'), 6))), false);
    assert.equal(lastWhy(w), 'a rule for one session ends within 4 hours');
  });

  const operatorJoined = (): World => {
    const w = serverNode();
    assert.ok(w.askAs('sam', 'Change', ASession('s2'), Allow(rule(Local('mira'), 'Write', ASession('s2'), Forever))));
    assert.ok(w.askAs('sam', 'Change', ASession('s2'), Allow(rule(Local('mira'), 'Approve', ASession('s2'), Forever))));
    return w;
  };

  test('operatorJoinsTest', () => {
    const w = operatorJoined();
    assert.ok(w.call('s2', 'monitoring', 'mira', 'mira'));
    const calls = w.done().filter((d) => d.act === 'call');
    assert.ok(calls.length > 0 && calls.every((d) => d.person === person('sam') && d.speaker === person('mira')));
  });

  test('operatorJoinsNoRightsTest', () => {
    assert.equal(operatorJoined().call('s2', 'orders', 'mira', 'mira'), false);
  });

  test('operatorWritesTheRuleTest', () => {
    const w = serverNode();
    const now = w.s.clock.now;
    assert.equal(maySession(session(KEY.s2!), person('mira'), 'write', w.a.table(now), w.a.facts(now)), false);
    assert.ok(w.askAs('mira', 'Change', ASession('s2'), Allow(rule(Local('mira'), 'Write', ASession('s2'), Forever))));
    assert.ok(w.s.journal().map((l) => JSON.parse(l)).some((l) => l.op === 'allow' && l.rule.on.name === KEY.s2 && l.rule.may === 'write' && l.rule.by === person('mira')));
    assert.ok(w.call('s2', 'monitoring', 'mira', 'mira'));
    assert.ok(w.done().some((d) => d.session === KEY.s2 && d.act === 'call' && d.person === person('sam') && d.speaker === person('mira')));
  });

  test('operatorNeedsTheRuleTest', () => {
    assert.equal(serverNode().call('s2', 'monitoring', 'mira', 'mira'), false);
  });

  test('localIsLocalTest', () => {
    // server holds an admission of stray's by Bluefin's key and Sam's sign-in on stray, so stray is a member node of Bluefin there — and names Mira, whom server knows from its own chat only.
    const cast = castOrganisations('server');
    const w = serverNode({
      ...cast,
      member: (b, o, n) => cast.member(b, o, n) || (b === 'server' && o === 'bluefin' && n === 'stray'),
      validSignIns: (b, o, n) => [...cast.validSignIns(b, o, n), ...(b === 'server' && o === 'bluefin' && n === 'stray' ? [{ person: person('sam'), groups: ['staff'] }] : [])],
    });
    // operatorJoined
    assert.ok(w.askAs('sam', 'Change', ASession('s2'), Allow(rule(Local('mira'), 'Write', ASession('s2'), Forever))));
    assert.ok(w.askAs('sam', 'Change', ASession('s2'), Allow(rule(Local('mira'), 'Approve', ASession('s2'), Forever))));
    const rogue = (i: number, act: ModelAction): Ask => realAsk(askOf(mkAsk(i, 'stray', 'bluefin', 'mira', '', act, ASession('s2'), 'NoEdit', 'mira', '')));
    assert.equal(w.a.decide(rogue(2, 'Write'), 'link').ok, false);
    assert.ok(w.done().every((d) => d.act !== 'write'));
    const approveForSam: RuleEdit = { ...rogue(3, 'Change'), act: 'change', edit: { allow: realRule(rule(Member('bluefin', 'sam'), 'Approve', ASession('s2'), Forever)) } };
    assert.equal(w.a.change(approveForSam, 'link').ok, false);
    assert.ok(!w.s.journal().map((l) => JSON.parse(l)).some((l) => l.op === 'allow' && l.rule.may === 'approve' && 'member' in l.rule.who));
    assert.deepEqual(w.s.lines().filter((l) => l.via === 'link').map((l) => [l.from, l.org, l.person, l.act, l.answer]), [
      ['stray', 'bluefin', person('mira'), 'write', 'refused'], ['stray', 'bluefin', person('mira'), 'change', 'refused'],
    ]);
  });

  test('unshareTest', () => {
    const w = laptopNode();
    assert.ok(w.askAs('owen', 'Change', ASession('s1'), shareS1('Write')));
    // not in the model's run: while the rule stands, her turn's calls pass (she is signed in from server)
    assert.ok(w.call('s1', 'monitoring', 'mira', 'mira'));
    assert.ok(w.askAs('owen', 'Change', ASession('s1'), Revoke(rule(Member('bluefin', 'mira'), 'Write', ASession('s1'), Forever))));
    const n = w.s.lines().length;
    assert.equal(w.call('s1', 'monitoring', 'mira', 'mira'), false);
    assert.deepEqual(w.s.lines().slice(n).map((l) => [l.session, l.person, l.speaker, l.on, l.answer, l.why]), [
      [KEY.s1, person('owen'), person('mira'), 'tool:monitoring', 'refused', `${person('mira')} may not write into this session`],
    ]);
  });

  test('Scenario: Another node\'s thing — an ask on laptop about `orders`, which server holds, is refused, even its operator\'s', () => {
    const w = laptopNode();
    assert.equal(w.a.decide({ id: 'x1', from: 'laptop', person: person('owen'), speaker: person('owen'), act: 'call', on: tool('orders', 'server') }, 'chat').ok, false);
    assert.equal(w.a.change(edit(person('owen'), 'allow', 'slack:U0SAM call tool:server/orders', { from: 'laptop' }), 'chat').ok, false, 'nor does it write a rule about it');
    assert.deepEqual(w.s.lines().slice(-2).map((l) => [l.on, l.answer]), [['tool:server/orders', 'refused'], ['tool:server/orders', 'refused']]);
  });

  test('wholeNodeRuleTest, its picture: `rules node` from server in Bluefin\'s name shows caldora and nothing of Harbor\'s', () => {
    // The story's first and third steps; its tool edits (AddTool, RemoveTool) are block 6's.
    const w = laptopNode();
    assert.ok(w.askAs('owen', 'Change', ANode('laptop'), Allow(rule(InGroup('bluefin', 'operators'), 'See', ANode('laptop'), Forever))));
    // Scenario: Another organisation's rules — a rule that names Harbor is not shown in Bluefin's name
    assert.ok(w.a.change(edit(person('owen'), 'allow', 'nodes:harbor call tool:notes', { from: 'laptop' }), 'chat').ok);
    assert.ok(w.a.table(w.s.clock.now).some((r) => formatRule(r, T0, TZ) === 'nodes:harbor call tool:notes'));
    const r = w.a.rulesText({ kind: 'node', name: '', node: 'laptop' }, { id: 'm1', from: 'server', org: 'bluefin', person: person('mira'), speaker: person('mira') }, 'link');
    assert.ok(r.ok);
    assert.ok(r.text.includes('project:caldora') && !/harbor/i.test(r.text), r.text);
    const owen = w.a.rulesText({ kind: 'node', name: '' }, { id: 'o1', from: 'laptop', person: person('owen'), speaker: person('owen') }, 'chat');
    assert.ok(owen.ok && owen.text.includes('• nodes:harbor call tool:notes — allowed by slack:U0OWEN'), 'the node\'s operator, in no organisation\'s name, sees it');
    assert.deepEqual(w.s.lines().filter((l) => l.via === 'link').map((l) => [l.act, l.on, l.answer, l.org]), [['see', 'node', 'done', 'bluefin']]);
  });
});

describe('differential: `decide` on a laptop-shaped installation answers as the kernel over the cast\'s facts', () => {
  test('every person, verb and thing of laptop, asked on laptop, by its sessions, and from every other node in every organisation\'s name', () => {
    const w = laptopNode();
    const kernelRules = state0.rules.map(ruleOf);
    const kf = factsOf(state0, 'laptop');
    const things = [ATool('notes'), ASession('s1'), ASession('s3'), ASession('s6'), AProject('caldora'), AProject('harborsite'), AContext('laptop', 'bluefin'), AContext('laptop', 'harbor'), ANode('laptop')];
    const acts: ModelAction[] = ['Call', 'See', 'Change', 'Open', 'Watch', 'Write', 'Approve'];
    const everybody = [...People, ''];
    const askers: [from: string, org: string, p: string, s: string][] = [
      ...everybody.map((p): [string, string, string, string] => ['laptop', '', p, '']),
      ...['s1', 's3', 's6'].map((s): [string, string, string, string] => ['laptop', '', ownerOf(s), s]),
      ...['server', 'vm', 'stray'].flatMap((n) => ['bluefin', 'harbor', ''].flatMap((o) => everybody.map((p): [string, string, string, string] => [n, o, p, '']))),
      ...['s2', 's4', 's5', 's7'].map((s): [string, string, string, string] => [hostOf(s), orgOf(s), ownerOf(s), s]),
    ];
    const kind = (v: Verdict): string => (!v.ok ? 'no' : typeof v.by === 'string' ? v.by : `rule ${v.by.may} ${v.by.on.kind}`);
    const before = w.s.lines().length;
    const differ: string[] = [];
    let n = 0;
    let yes = 0;
    for (const [from, org, p, s] of askers) {
      for (const act of acts) {
        for (const x of things) {
          const j = mkAsk(n++, from, org, p, s, act, x, 'NoEdit', p, p);
          const want = allowed(askOf(j), kernelRules, kf);
          const got = w.a.decide(realAsk(askOf(j)), from !== 'laptop' ? 'link' : s ? 'session' : 'chat');
          if (kind(want) !== kind(got)) differ.push(`${JSON.stringify(j)}: kernel ${kind(want)}, authority ${kind(got)}`);
          if (got.ok) yes++;
        }
      }
    }
    assert.deepEqual(differ, []);
    assert.equal(w.s.lines().length - before, n, 'one record line per ask');
    assert.ok(yes > 0 && yes < n, `some allowed, some refused (${yes} of ${n})`);
    // and the providers carry the answers that need them: Mira watches Owen's session from server, by her sign-in there
    const mira = askOf(mkAsk(-1, 'server', 'bluefin', 'mira', '', 'Watch', ASession('s1'), 'NoEdit', 'mira', ''));
    assert.equal(byText(w.a.decide(realAsk(mira), 'link')), `bluefin:${person('mira')} watch session:laptop/${KEY.s1}`);
  });
});
