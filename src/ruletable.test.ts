// The table of rules (OpenSpec `session-authority`, tasks 2.1, 4.1, 4.2): one test per source row of design D2 —
// what `derive` reads and the rules it writes —, the journal (`rules.jsonl`: append, replay, fold, the table), and
// the flag at boot. The answers are the kernel's (`allowed` in src/rules.ts), over the derived table and a node's
// facts as production would give them: the operators from `isOperatorNow` (`nodeOperator`), the plugged tools from
// the router's rule (`pluggedInto`). Each spec scenario's test carries its name. The equivalence with today's gates
// on whole prod- and home-shaped fixtures is src/ruletable.equivalence.test.ts.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createActorGate } from './chat/core/gates.js';
import { isWebOperator } from './chat/web/app.js';
import { deniedText, effectiveAccess } from './access.js';
import type { GrantRecord } from './grants.js';
import type { OperatorEntry } from './operators.js';
import type { ProjectConfig, ProjectsRegistry } from './projects.js';
import { recordLine } from './record.js';
import { LONGEST_GRANT_MS, allowed, formatRule, parseRule, stamp, type Ask, type Facts, type Rule, type RuleText, type Thing } from './rules.js';
import {
  CLI_PERSON, LEFT, NO_SUCH_SESSION, UNKNOWN_OWNER, calledDirectly, derive, fold, formatRules, namedOperatorsStop, nodeOperator, outlived, personOf, pluggedInto,
  readJournal, ruleTable, RuleJournal, rulesAtBoot, staysOf, whoProject,
  type NodeSettings, type RuleState, type RulesView, type Surface,
} from './ruletable.js';
import { Store } from './state.js';

const T0 = Date.parse('2026-12-10T14:00:00Z');
const MIN = 60_000;
const TZ = 'UTC';
const HOME = 'T0BLUEFIN';

/** A Store over a state.json with exactly these records (as src/inventory.test.ts). */
function stateWith(data: Record<string, unknown> = {}): Store {
  const path = join(mkdtempSync(join(tmpdir(), 'ruletable-')), 'state.json');
  writeFileSync(path, JSON.stringify({ projects: {}, ...data }));
  return new Store(path);
}
const project = (slug: string, o: Partial<ProjectConfig> = {}): ProjectConfig => ({ slug, repos: [`Bluefin/${slug}`], ...o });
const slack: Surface = { name: 'slack', home: HOME };
const node = (o: Partial<NodeSettings> = {}): NodeSettings => ({ installation: 'server', surfaces: [slack], operatorControls: false, ...o });
const texts = (rules: readonly Rule[], now = T0): string[] => rules.map((r) => formatRule(r, now, TZ));
const derivedTexts = (reg: ProjectsRegistry, state: RuleState = stateWith(), n: NodeSettings = node(), now = T0): string[] => texts(derive(reg, state, n, now), now);
const entry = (user: string): OperatorEntry => ({ user, by: user, at: '2026-12-01T10:00:00.000Z' });

const SAM_THREAD = 'thread:1733832000.1234';
const OWEN_DM = 'dm:D0OWEN:shop';
const SESSIONS: Record<string, { project: string; owner: string }> = {
  [SAM_THREAD]: { project: 'shop', owner: 'slack:U0SAM' },
  [OWEN_DM]: { project: 'shop', owner: 'slack:U0OWEN' },
};
/** A node's facts as production gives them: the operators and the plugged tools from the table's own readers. */
function factsOf(reg: ProjectsRegistry, state: RuleState, n: NodeSettings, now = T0, over: Partial<Facts> = {}): Facts {
  return {
    node: n.installation, nodes: [n.installation], now, maxGrant: LONGEST_GRANT_MS,
    operator: nodeOperator(state, n),
    sessionProject: (s) => SESSIONS[s.name]?.project ?? '',
    owner: (s) => SESSIONS[s.name]?.owner ?? '',
    projectOrg: () => '',
    holds: () => false,
    member: () => false,
    validSignIns: () => [],
    plugged: (p) => {
      const c = reg.projects.find((x) => x.slug === p.name);
      return c ? pluggedInto(c) : new Set();
    },
    risky: () => false,
    lastToolEdit: () => false,
    peer: () => false,
    localGroups: () => new Set(),
    ...over,
  };
}
const thing = (kind: Thing['kind'], name: string): Thing => ({ kind, name });
const asks = (person: string, act: Ask['act'], on: Thing, more: Partial<Ask> = {}): Ask => ({ id: 'a1', from: 'server', person, act, on, speaker: person, ...more });
const byOf = (v: ReturnType<typeof allowed>): string | undefined => (v.ok ? (typeof v.by === 'string' ? v.by : formatRule(v.by, T0, TZ)) : undefined);
function ruleText(s: string, now = T0): RuleText {
  const r = parseRule(s, now, TZ);
  assert.ok(!('error' in r), s);
  return r;
}
/** A rule the node writes for `person` at `now`: stamped as the kernel stamps it. */
const writtenBy = (person: string, s: string, f: Facts): Rule => stamp(ruleText(s, f.now), asks(person, 'change', thing('node', '')), f);

const shop = project('shop', { sources: { mail: {} } as ProjectConfig['sources'] });
const caldora = project('caldora');

// ── 2.1: one test per source row of design D2 ──────────────────────────────────────────────────────────────

describe('derive (task 2.1): the node\'s operators', () => {
  test('no rule names them: they own every thing on the node but sessions, as isOperatorNow says', () => {
    const reg: ProjectsRegistry = { projects: [shop] };
    const named = stateWith({ operators: [entry('U0OWEN')] });
    const rules = derive(reg, named, node({ operatorControls: true }), T0);
    assert.ok(rules.every((r) => !('local' in r.who) || r.who.local.endsWith('*')), texts(rules).join('\n'));
    const op = nodeOperator(named, node({ operatorControls: true }));
    assert.equal(op('slack:U0OWEN'), true);
    assert.equal(op('slack:U0SAM'), false);
    assert.equal(op(CLI_PERSON), true, 'the command line on its own node');
    const f = factsOf(reg, named, node({ operatorControls: true }));
    assert.equal(byOf(allowed(asks('slack:U0OWEN', 'change', thing('node', '')), rules, f)), 'owner');
    assert.equal(byOf(allowed(asks('slack:U0OWEN', 'see', thing('project', 'shop')), rules, f)), 'owner');
    assert.equal(allowed(asks('slack:U0SAM', 'change', thing('node', '')), rules, f).ok, false);
    assert.equal(allowed(asks('slack:U0OWEN', 'write', thing('session', SAM_THREAD), { conversation: OWEN_DM }), rules, f).ok, false, 'not somebody\'s session');
  });

  test('isOperatorNow per surface: home people only, the chat list with OPERATOR_CONTROLS, the driver\'s own setting, never the endpoint\'s people', () => {
    const list = stateWith({ operators: [entry('U0MIRA')] });
    const teams: Surface = { name: 'teams', home: 'tenant-bluefin', operators: (u) => u === '29:owen' };
    const web: Surface = { name: 'web', home: 'local', operators: (u) => u === 'local' }; // WEB_AUTH=link: the link's one person
    const off = nodeOperator(list, node({ surfaces: [slack, teams, web] }));
    assert.equal(off('slack:U0SAM'), true, 'Slack names nobody: everyone at home, the list not read without the flag');
    assert.equal(off('slack:T0HARB/U0HSAM'), false, 'another workspace: never');
    assert.equal(off('teams:29:owen'), true);
    assert.equal(off('teams:29:sam'), false);
    assert.equal(off('web:local'), true);
    assert.equal(off('mcp:mira@bluefin.example'), false, 'the people\'s endpoint is no chat surface of the node');
    const on = nodeOperator(list, node({ surfaces: [slack, teams], operatorControls: true }));
    assert.equal(on('slack:U0MIRA'), true);
    assert.equal(on('slack:U0SAM'), false, 'a named list: everyone else is no operator');
    assert.equal(on('teams:29:owen'), true);
    assert.equal(nodeOperator(stateWith(), node({ operatorControls: true }))('slack:U0SAM'), true, 'the flag on and nobody listed: still everyone on Slack');
  });

  test('Scenario: Everyone is the node\'s operator — OPERATOR_CONTROLS unset, Sam of the home workspace reloads, by owning the node', () => {
    const reg: ProjectsRegistry = { projects: [shop] };
    const state = stateWith();
    const rules = derive(reg, state, node(), T0);
    assert.equal(byOf(allowed(asks('slack:U0SAM', 'change', thing('node', '')), rules, factsOf(reg, state, node()))), 'owner');
    assert.match(namedOperatorsStop(state, node()) ?? '', /^RULES=1 needs named operators/, 'RULES=1 does not start there (Rules need named operators)');
  });

  test('a home workspace on an allow-list: an operator it leaves out is none, as the router asks the drive gate before the operator one', () => {
    const reg: ProjectsRegistry = { projects: [shop] };
    const state = stateWith({ operators: [entry('U0OWEN')], teamAccess: { [HOME]: { mode: 'allowlist', users: ['U0MIRA'], admins: [] } } });
    assert.equal(createActorGate(state, HOME)(HOME, 'U0SAM').ok, false, 'today: Sam drives nowhere and `/aven reload` is refused him');
    const off = nodeOperator(state, node());
    assert.deepEqual(['slack:U0OWEN', 'slack:U0MIRA', 'slack:U0SAM'].map(off), [false, true, false], 'without OPERATOR_CONTROLS: everyone at home by isOperatorNow, only Mira past the drive gate');
    const on = nodeOperator(state, node({ operatorControls: true }));
    assert.deepEqual(['slack:U0OWEN', 'slack:U0MIRA', 'slack:U0SAM'].map(on), [false, false, false], 'with it: Owen is named, but not on the list');
    const rules = derive(reg, state, node(), T0);
    const f = factsOf(reg, state, node());
    assert.equal(allowed(asks('slack:U0SAM', 'open', thing('project', 'shop')), rules, f).ok, false, 'Sam opens nothing by owning it');
    assert.equal(allowed(asks('slack:U0SAM', 'change', thing('node', '')), rules, f).ok, false);
    assert.equal(byOf(allowed(asks('slack:U0SAM', 'see', thing('project', 'shop')), rules, f)), 'slack:* see project:shop', 'he still reads along');
    assert.equal(byOf(allowed(asks('slack:U0MIRA', 'change', thing('node', '')), rules, f)), 'owner');
  });

  test('home unresolved: no person rule, nobody an operator in chat, the command line still one', () => {
    const reg: ProjectsRegistry = { projects: [shop, project('harborsite')], workspaces: { [HOME]: ['shop'], T0HARB: ['harborsite'] } };
    const n = node({ surfaces: [{ name: 'slack' }] }); // an OAuth installation's first boot: the home team not yet known
    const state = stateWith();
    const rules = texts(derive(reg, state, n, T0));
    assert.deepEqual(rules.filter((t) => t.startsWith('slack:')), [], 'the router answers "not configured" to everyone, and Slack serves nobody');
    assert.ok(rules.includes('project:shop call tool:sources'), 'what is not the chat\'s is derived as ever');
    const op = nodeOperator(state, n);
    assert.deepEqual(['slack:U0SAM', 'slack:T0HARB/U0HSAM', CLI_PERSON].map(op), [false, false, true]);
  });
});

describe('derive (task 2.1): an organisation the node holds', () => {
  const n = node({ installation: 'vm', contexts: [{ org: 'bluefin', operators: 'aven-operators' }] });
  const reg: ProjectsRegistry = { projects: [caldora] };

  test('Scenario: The organisation\'s operators see, and change nothing', () => {
    const state = stateWith();
    const rules = derive(reg, state, n, T0);
    assert.ok(derivedTexts(reg, state, n).includes('bluefin:group:aven-operators see context:bluefin'));
    const f = factsOf(reg, state, n, T0, {
      nodes: ['vm', 'server'],
      holds: (o) => o === 'bluefin',
      member: (b, o, from) => b === 'vm' && o === 'bluefin' && from === 'server',
      validSignIns: (b, o, from) => (b === 'vm' && o === 'bluefin' && from === 'server' ? [{ person: 'mira@bluefin.example', groups: ['aven-operators'] }] : []),
    });
    const mira = (act: Ask['act'], on: Thing): Ask => ({ id: 'm', from: 'server', org: 'bluefin', person: 'mira@bluefin.example', act, on });
    assert.equal(byOf(allowed(mira('see', thing('context', 'bluefin')), rules, f)), 'bluefin:group:aven-operators see context:bluefin');
    assert.equal(allowed(mira('change', thing('context', 'bluefin')), rules, f).ok, false, 'changing it is a rule vm\'s operators write');
  });

  test('an organisation whose entry names no provider has no operators group: it gets no derived rule, and the node still holds it', () => {
    const none = node({ installation: 'vm', contexts: [{ org: 'bluefin' }, { org: 'harbor', operators: 'aven-operators' }] });
    const texts = derivedTexts(reg, stateWith(), none);
    assert.ok(texts.includes('harbor:group:aven-operators see context:harbor'));
    assert.deepEqual(texts.filter((t) => t.includes('context:bluefin')), []);
  });

  test("node-chat \"Two people in one thread\", \"An operator's command\": Sam of laptop speaks in the session Owen of laptop opened there, and is nobody's operator; a node in no organisation derives nothing for them", () => {
    const state = stateWith();
    const [owen, sam] = ['node-chat:web.owen@laptop', 'node-chat:web.sam@laptop'];
    const there = thing('session', 'node-chat:thread:m1');
    const elsewhere = thing('session', SAM_THREAD);
    const rules = derive(reg, state, n, T0);
    const f = factsOf(reg, state, n, T0, { sessionProject: () => 'caldora', owner: (s) => (s.name === there.name ? owen! : 'slack:U0MIRA') });
    const speaks = (who: string, on: Thing, conversation: string): boolean => allowed(asks(who, 'write', on, { from: 'vm', conversation }), rules, f).ok;
    assert.equal(speaks(sam!, there, there.name), true);
    assert.equal(speaks(sam!, elsewhere, there.name), false, "a session of vm's own chat");
    assert.equal(speaks(sam!, there, elsewhere.name), false, 'a session is spoken in where it is');
    for (const act of ['change', 'see', 'approve'] as const) for (const on of [thing('node', ''), thing('project', 'caldora'), there]) assert.equal(allowed(asks(sam!, act, on, { from: 'vm' }), rules, f).ok, false, `${act} ${on.kind}`);
    assert.equal(nodeOperator(state, n)(sam), false);
    assert.deepEqual(derivedTexts(reg, state, node({ installation: 'vm' })).filter((t) => t.includes('node-chat')), []);
  });

  test('Scenario: Revoked like any derived rule', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ruletable-'));
    const state = stateWith();
    const f = factsOf(reg, state, n);
    const j = new RuleJournal(join(dir, 'rules.jsonl'));
    j.revoke(ruleText('bluefin:group:aven-operators see context:bluefin'), 'cli', T0, 'r1');
    assert.ok(!texts(j.table(derive(reg, state, n, T0), f)).includes('bluefin:group:aven-operators see context:bluefin'));
    assert.deepEqual(fold(j.read(), f).revoked.map((r) => r.by), ['cli'], 'rules lists it as revoked by Owen at the command line');
  });
});

describe('A rule about an organisation lasts one stay in it (design D3; the model\'s `leave`, invariant 10)', () => {
  const HOUR = 60 * MIN;
  const reg: ProjectsRegistry = { projects: [caldora] };
  const state = stateWith();
  const held = (stays: Record<string, number>): NodeSettings =>
    node({ installation: 'laptop', contexts: Object.entries(stays).map(([org, since]) => ({ org, operators: 'operators', since })) });
  const journalPath = (): string => join(mkdtempSync(join(tmpdir(), 'ruletable-')), 'rules.jsonl');
  const journal = (): RuleJournal => new RuleJournal(journalPath());
  let n = 0;
  const id = (): string => `leave-${++n}`;
  /** A rule Owen wrote at `at`. */
  const write = (j: RuleJournal, s: string, at: number, f: Facts): void => j.allow({ ...writtenBy('slack:U0OWEN', s, f), since: at }, `w${at}`);
  const table = (j: RuleJournal, s: NodeSettings, now: number): string[] => {
    const f = factsOf(reg, state, s, now, { node: 'laptop', holds: (o) => staysOf(s).has(o) });
    return texts(j.table(derive(reg, state, s, now), f, staysOf(s)), now);
  };

  test('Scenario: Leaving (`leaveTakesItsRulesTest`, `leaveTakesTheContextsRulesTest`) — the journal gets a revoke of each, and no rule on laptop names Harbor', () => {
    const during = held({ harbor: T0 });
    const f = factsOf(reg, state, during, T0 + HOUR, { node: 'laptop', holds: () => true });
    const j = journal();
    write(j, 'harbor:group:operators change context:harbor', T0 + MIN, f);
    write(j, 'slack:U0SAM see context:harbor', T0 + 2 * MIN, f);
    write(j, 'slack:U0SAM see project:caldora', T0 + 3 * MIN, f);
    assert.equal(j.takeBack(staysOf(during), f, T0 + HOUR, id), 0, 'while the node holds Harbor nothing falls');
    assert.ok(table(j, during, T0 + HOUR).includes('harbor:group:operators change context:harbor'));

    const after = held({}); // Owen took laptop out of Harbor
    // even before the take-back is written, neither rule counts
    assert.deepEqual(table(j, after, T0 + HOUR).filter((r) => /harbor/.test(r)), []);
    assert.equal(j.takeBack(staysOf(after), f, T0 + HOUR, id), 2);
    assert.deepEqual(j.read().filter((l) => l.op === 'revoke').map((l) => [formatRule(l.rule, T0, TZ), l.op === 'revoke' && l.by]), [
      ['harbor:group:operators change context:harbor', LEFT],
      ['slack:U0SAM see context:harbor', LEFT],
    ]);
    assert.equal(j.takeBack(staysOf(after), f, T0 + 2 * HOUR, id), 0, 'taken back once');
    assert.deepEqual(table(j, after, T0 + 2 * HOUR).filter((r) => /harbor/.test(r)), []);
    assert.ok(table(j, after, T0 + 2 * HOUR).includes('slack:U0SAM see project:caldora'), 'a rule that names no organisation stays');
    assert.deepEqual(fold(j.read(), f, staysOf(after)).revoked, [], 'the node\'s own take-back is no revocation `rules` lists');
  });

  test('Scenario: Leaving and joining again while the bot is down — the first stay\'s rules are taken back at that start, and the context has its one derived rule', () => {
    const first = held({ harbor: T0 });
    const f = factsOf(reg, state, first, T0 + HOUR, { node: 'laptop', holds: () => true });
    const path = journalPath();
    const j = new RuleJournal(path);
    write(j, 'harbor:group:staff see project:caldora', T0 + MIN, f);
    // one more rule of the first stay, and the derived one revoked by Owen during it
    write(j, 'slack:U0SAM change context:harbor', T0 + 2 * MIN, f);
    j.revoke(ruleText('harbor:group:operators see context:harbor'), 'slack:U0OWEN', T0 + 3 * MIN, 'r1');
    assert.ok(!table(j, first, T0 + 4 * MIN).includes('harbor:group:operators see context:harbor'), 'revoked like any derived rule, for that stay');

    const second = held({ harbor: T0 + 2 * HOUR }); // logout and login while the bot was stopped
    const start = T0 + 3 * HOUR;
    assert.equal(new RuleJournal(path).takeBack(staysOf(second), f, start, id), 2);
    const again = new RuleJournal(path); // the bot started
    assert.equal(again.takeBack(staysOf(second), f, start, id), 0);
    assert.deepEqual(table(again, second, start).filter((r) => /harbor/.test(r)), ['harbor:group:operators see context:harbor']);
    // a rule written in the second stay counts, and a revoke made in it hides the derived rule again
    write(again, 'harbor:group:staff see project:caldora', start + MIN, f);
    assert.ok(table(again, second, start + 2 * MIN).includes('harbor:group:staff see project:caldora'));
    again.revoke(ruleText('harbor:group:operators see context:harbor'), 'slack:U0OWEN', start + 3 * MIN, 'r2');
    assert.ok(!table(again, second, start + 4 * MIN).includes('harbor:group:operators see context:harbor'));
  });

  test('Scenario: What its people wrote stays — a rule that names nobody of the organisation does not fall with it', () => {
    const during = held({ bluefin: T0 });
    const f = factsOf(reg, state, during, T0 + HOUR, { node: 'laptop', holds: () => true });
    const j = journal();
    // Mira, of Bluefin's operators, wrote it from server: the rule itself names a chat person of laptop and a session there
    j.allow({ ...stamp(ruleText(`slack:U0SAM write session:${SAM_THREAD}`, f.now), { id: 'm1', from: 'server', org: 'bluefin', person: 'mira@bluefin.example', act: 'change', on: thing('session', SAM_THREAD) }, f), since: T0 + MIN }, 'm1');
    const after = held({});
    assert.deepEqual(outlived(fold(j.read(), f).written, staysOf(after)), []);
    assert.equal(j.takeBack(staysOf(after), f, T0 + HOUR, id), 0);
    assert.equal(fold(j.read(), f, staysOf(after)).written.length, 1);
  });

  test('a node in no organisation, with no rule that names one, writes nothing; without the stays the fold is what it was', () => {
    const j = journal();
    const s = held({});
    const f = factsOf(reg, state, s, T0, { node: 'laptop' });
    write(j, 'slack:U0SAM see project:caldora', T0, f);
    const before = j.read().length;
    assert.equal(j.takeBack(staysOf(s), f, T0 + HOUR, id), 0);
    assert.equal(j.read().length, before);
    assert.deepEqual(fold(j.read(), f), fold(j.read(), f, staysOf(s)));
  });
});

describe('derive (task 2.1): workspaces and teamProjects — who reads along', () => {
  test('no workspaces block: the home workspace sees every project, as `<surface>:*`', () => {
    assert.deepEqual(derivedTexts({ projects: [shop, caldora] }).filter((t) => / see /.test(t)), ['slack:* see project:shop', 'slack:* see project:caldora']);
  });

  test('a workspaces block: each workspace its own projects — home bare, another workspace as `<surface>:<tenant>/*`, an unlisted one nothing', () => {
    const reg: ProjectsRegistry = { projects: [shop, caldora, project('harborsite')], workspaces: { [HOME]: ['shop', 'caldora'], T0HARB: { projects: ['harborsite', 'shop'], channelPrefix: '' } } };
    assert.deepEqual(derivedTexts(reg).filter((t) => / see /.test(t)), [
      'slack:* see project:shop', 'slack:* see project:caldora', 'slack:T0HARB/* see project:shop', 'slack:T0HARB/* see project:harborsite',
    ]);
    const n = node({ surfaces: [slack, { name: 'web', home: 'bluefin.example', operators: () => false }] });
    const withWeb: ProjectsRegistry = { ...reg, workspaces: { ...reg.workspaces, 'bluefin.example': ['caldora'] } };
    assert.ok(derivedTexts(withWeb, stateWith(), n).includes('web:* see project:caldora'), 'each surface its own home');
    assert.ok(!derivedTexts(withWeb, stateWith(), n).some((t) => t.startsWith('slack:bluefin.example/')), 'another surface\'s home is no workspace of this one');
  });

  test('personOf: bare at home, the tenant before a `/` elsewhere — the spelling the derived sets cover', () => {
    assert.equal(personOf('slack', HOME, 'U0SAM', HOME), 'slack:U0SAM');
    assert.equal(personOf('slack', 'T0HARB', 'U0HSAM', HOME), 'slack:T0HARB/U0HSAM');
    assert.equal(personOf('web', 'local', 'local', 'local'), 'web:local');
  });
});

describe('derive (task 2.1): teamAccess — who drives', () => {
  const reg: ProjectsRegistry = { projects: [shop, project('harborsite')], workspaces: { [HOME]: ['shop'], T0HARB: ['harborsite'], T0KELP: ['harborsite'] } };
  const state = stateWith({
    teamAccess: { T0HARB: { mode: 'allowlist', users: ['U0HEVE'], admins: ['U0HNORA'] } },
    installations: { T0KELP: { user: { id: 'U0KNORA' } } },
  });

  test('open: `<surface>:[<tenant>/]* open` and `write`; an allow-list: the same per listed user and admin; a client\'s default seeds its installer and is open', () => {
    const drive = derivedTexts(reg, state).filter((t) => / (open|write) /.test(t));
    assert.deepEqual(drive, [
      'slack:* open project:shop', 'slack:* write project:shop',
      'slack:T0HARB/U0HEVE open project:harborsite', 'slack:T0HARB/U0HEVE write project:harborsite',
      'slack:T0HARB/U0HNORA open project:harborsite', 'slack:T0HARB/U0HNORA write project:harborsite',
      'slack:T0KELP/* open project:harborsite', 'slack:T0KELP/* write project:harborsite',
    ]);
    const sources = derive(reg, state, node(), T0).filter((r) => r.may === 'open').map((r) => r.source);
    assert.deepEqual(sources, ['access default of the home workspace (open)', 'state: teamAccess of T0HARB (allowlist)', 'state: teamAccess of T0HARB (allowlist)', 'access default of T0KELP (open)']);
  });

  test('Scenario: An open workspace — Sam mentions the bot in shop\'s channel and replies in Owen\'s thread', () => {
    const named = stateWith({ operators: [entry('U0OWEN')] });
    const n = node({ operatorControls: true }); // Sam is no operator
    const rules = derive(reg, named, n, T0);
    const f = factsOf(reg, named, n);
    assert.equal(byOf(allowed(asks('slack:U0SAM', 'open', thing('project', 'shop')), rules, f)), 'slack:* open project:shop');
    const reply = asks('slack:U0SAM', 'write', thing('session', OWEN_DM), { conversation: OWEN_DM });
    assert.equal(byOf(allowed(reply, rules, f)), 'slack:* write project:shop');
  });

  test('Scenario: An allow-list — Sam of T0HARB is not on it: no turn and today\'s denial text, while /aven status still answers him', () => {
    const rules = derive(reg, state, node(), T0);
    const f = factsOf(reg, state, node());
    const sam = 'slack:T0HARB/U0HSAM';
    assert.equal(allowed(asks(sam, 'open', thing('project', 'harborsite')), rules, f).ok, false);
    assert.equal(byOf(allowed(asks(sam, 'see', thing('project', 'harborsite')), rules, f)), 'slack:T0HARB/* see project:harborsite');
    const gate = createActorGate(state, HOME)('T0HARB', 'U0HSAM');
    assert.deepEqual(gate, { ok: false, denial: deniedText(effectiveAccess(state.getTeamAccess('T0HARB'), false)) }, 'the gate, and its text, as today');
    assert.equal(byOf(allowed(asks('slack:T0HARB/U0HEVE', 'open', thing('project', 'harborsite')), rules, f)), 'slack:T0HARB/U0HEVE open project:harborsite');
  });
});

describe('derive (task 2.1): messaging.accept — who may ask a project\'s agent', () => {
  test('Scenario: Accepted agents and people — `server/shop`, `*` and `user:mira@bluefin.example`', () => {
    const reg: ProjectsRegistry = {
      projects: [
        project('caldora', { messaging: { send: true, accept: ['server/shop', '*', 'user:mira@bluefin.example', 'group:Support', 'laptop/ops'] } }),
        project('ops', { messaging: { send: true } }),
        project('notes'), // of caldora's domain too
        project('harborsite', { messaging: { send: true } }),
        project('clientsite'), // no messaging block: accepts nobody; shared by two workspaces: of no one domain
      ],
      workspaces: { [HOME]: ['caldora', 'ops', 'notes', 'clientsite'], T0HARB: ['harborsite', 'clientsite'] },
    };
    const accept = derivedTexts(reg, stateWith(), node({ installation: 'laptop' })).filter((t) => / open project:caldora$/.test(t) && !t.startsWith('slack:'));
    assert.deepEqual(accept, [
      'project:server/shop open project:caldora',
      'project:caldora open project:caldora', 'project:ops open project:caldora', 'project:notes open project:caldora', // `*`: caldora's own domain — not harborsite, not the shared clientsite
      'mcp:mira@bluefin.example open project:caldora',
      'mcp:group:support open project:caldora',
      'project:ops open project:caldora', // `laptop/ops` names this node's own agent
    ]);
    assert.ok(!derivedTexts(reg, stateWith(), node({ installation: 'laptop' })).some((t) => / open project:(ops|notes|harborsite|clientsite)$/.test(t) && !t.startsWith('slack:')), 'an accept list absent or without entries: nobody');
  });

  test('`*` reads the asking side from the keys a project\'s sessions carry: served on a second surface, it asks from the bare installation though the workspaces block lists it under the organisation', () => {
    const reg: ProjectsRegistry = {
      projects: [project('caldora', { messaging: { send: true, accept: ['*'] } }), project('shop', { messaging: { send: true, accept: ['*'] } })],
      workspaces: { [HOME]: ['caldora'], 'bluefin.example': ['shop'] },
    };
    const n = node({ installation: 'laptop', surfaces: [slack, { name: 'web', home: 'bluefin.example', operators: () => false }] });
    // shop's web keys (`web:thread:…`) and its shadow keys (`bluefin.example:a2a:…`) carry no tenant the service
    // parses: it asks from `laptop`, caldora's domain; it receives in the organisation's, where nobody asks from.
    assert.deepEqual(derivedTexts(reg, stateWith(), n).filter((t) => t.startsWith('project:') && / open /.test(t)), ['project:caldora open project:caldora', 'project:shop open project:caldora']);
  });
});

describe('derive (task 2.1): the tools plugged into a project', () => {
  test('its MCP entries, the bot\'s host server, its sources block: `project:<p> call tool:<name>`; a declared `sources` entry once; a `tools` field derives none', () => {
    const reg: ProjectsRegistry = {
      projects: [
        project('shop', { sources: { mail: {} } as ProjectConfig['sources'], mcp: [{ name: 'monitoring', url: 'https://observe.example/mcp' }] }),
        project('caldora', { mcp: [{ name: 'sources', url: 'https://daemon.example/mcp' }] }),
        { ...project('clientsite'), tools: ['server/orders'] } as ProjectConfig,
      ],
    };
    const calls = derive(reg, stateWith(), node(), T0).filter((r) => r.may === 'call');
    assert.deepEqual(texts(calls), [
      'project:shop call tool:monitoring', 'project:shop call tool:host', 'project:shop call tool:sources',
      'project:caldora call tool:sources', 'project:caldora call tool:host',
      'project:clientsite call tool:host',
    ]);
    assert.deepEqual(calls.map((r) => r.source), [
      'registry: mcp entry of shop', "the bot's host server", 'registry: sources block of shop',
      'registry: mcp entry of caldora', "the bot's host server",
      "the bot's host server",
    ]);
  });

  test('Scenario: A derived rule follows its source — caldora gets a sources block and a reload; nothing is written to the journal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ruletable-'));
    const state = stateWith();
    const j = new RuleJournal(join(dir, 'rules.jsonl'));
    const before: ProjectsRegistry = { projects: [caldora] };
    const after: ProjectsRegistry = { projects: [{ ...caldora, sources: { mail: {} } as ProjectConfig['sources'] }] };
    const table = (reg: ProjectsRegistry) => texts(j.table(derive(reg, state, node(), T0), factsOf(reg, state, node())));
    assert.ok(!table(before).includes('project:caldora call tool:sources'));
    assert.ok(table(after).includes('project:caldora call tool:sources'));
    assert.equal(existsSync(join(dir, 'rules.jsonl')), false, 'derived, never stored');
  });

  test('A rule on the project covers its sessions; a session of another project is not covered (the plugged set is the same reading)', () => {
    const reg: ProjectsRegistry = { projects: [shop, caldora] };
    const state = stateWith();
    const rules = derive(reg, state, node(), T0);
    const f = factsOf(reg, state, node(), T0, { sessionProject: (s) => (s.name === 'thread:c' ? 'caldora' : SESSIONS[s.name]?.project ?? '') });
    const call = (session: string, project: string): Ask => ({ id: 'c', from: 'server', session: { id: session, project }, act: 'call', on: thing('tool', 'sources') });
    assert.equal(byOf(allowed(call(SAM_THREAD, 'shop'), rules, f)), 'project:shop call tool:sources');
    assert.equal(allowed(call('thread:c', 'caldora'), rules, f).ok, false);
    assert.deepEqual([...pluggedInto(shop)], ['host', 'sources']);
  });
});

describe('derive (task 2.1): live grants', () => {
  const grant: GrantRecord = { slug: 'caldora', capability: 'workflows', at: new Date(T0).toISOString(), until: new Date(T0 + 30 * MIN).toISOString(), by: 'U0OWEN', channel: 'C0CALDORA' };

  test('Scenario: A grant — `/aven grant workflows` at 14:00 is `project:caldora call tool:github.workflows until 14:30`', () => {
    const state = stateWith({ grants: { 'caldora:workflows': grant } });
    const rules = derive({ projects: [caldora] }, state, node(), T0).filter((r) => r.on.name.startsWith('github.'));
    assert.deepEqual(texts(rules), ['project:caldora call tool:github.workflows until 14:30']);
    assert.deepEqual({ since: rules[0]!.since, by: rules[0]!.by, source: rules[0]!.source }, { since: T0, by: 'slack:U0OWEN', source: 'state: /aven grant by slack:U0OWEN' });
    assert.deepEqual(derive({ projects: [caldora] }, state, node(), T0 + 30 * MIN).filter((r) => r.on.name.startsWith('github.')), [], 'ended: gone with its source');
  });
});

describe('what the configuration gives, it gives in the conversation (derived write)', () => {
  const reg: ProjectsRegistry = { projects: [shop] };
  const state = stateWith({ operators: [entry('U0MIRA')] });
  const n = node({ operatorControls: true });

  test('Scenario: Somebody\'s direct-message session — Sam asks from another conversation to write into Owen\'s DM session', () => {
    const rules = derive(reg, state, n, T0);
    assert.ok(texts(rules).includes('slack:* write project:shop'));
    const f = factsOf(reg, state, n);
    assert.equal(allowed(asks('slack:U0SAM', 'write', thing('session', OWEN_DM), { conversation: SAM_THREAD }), rules, f).ok, false);
  });

  test('Scenario: A written rule reaches it — Owen allows Sam to write into his DM session', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ruletable-'));
    const f = factsOf(reg, state, n);
    const j = new RuleJournal(join(dir, 'rules.jsonl'));
    j.allow(writtenBy('slack:U0OWEN', `slack:U0SAM write session:${OWEN_DM} for 1h`, f), 'a2');
    assert.equal(byOf(allowed(asks('slack:U0SAM', 'write', thing('session', OWEN_DM), { conversation: SAM_THREAD }), j.table(derive(reg, state, n, T0), f), f)), `slack:U0SAM write session:${OWEN_DM} until 15:00`);
  });
});

// ── 4.2: the journal ───────────────────────────────────────────────────────────────────────────────────────

describe('the journal (task 4.2): rules.jsonl', () => {
  const state = stateWith({ operators: [entry('U0MIRA')] });
  const n = node({ operatorControls: true });
  const fresh = (): string => join(mkdtempSync(join(tmpdir(), 'ruletable-')), 'rules.jsonl');
  // shop without a sources block: only a written rule lets its sessions call `sources`
  const bare: ProjectsRegistry = { projects: [project('shop')] };
  const reg: ProjectsRegistry = { projects: [shop] };
  const call = { id: 'c', from: 'server', person: 'slack:U0SAM', session: { id: SAM_THREAD, project: 'shop' }, act: 'call' as const, on: thing('tool', 'sources') };
  /** Sam's session calls `sources` at `now`, the journal replayed from `path` as a restarted bot would. */
  const callsAt = (path: string, now: number, r: ProjectsRegistry = bare): boolean => {
    const f = factsOf(r, state, n, now);
    return allowed(call, new RuleJournal(path).table(derive(r, state, n, now), f), f).ok;
  };

  test('Scenario: A restart — `session:… call tool:sources until 16:00` counts until 16:00 after the restart, as before', () => {
    const path = fresh();
    new RuleJournal(path).allow(writtenBy('slack:U0MIRA', `session:${SAM_THREAD} call tool:sources until 16:00`, factsOf(bare, state, n)), 'a1');
    assert.ok(callsAt(path, T0 + 119 * MIN));
    assert.equal(callsAt(path, T0 + 120 * MIN), false);
    assert.deepEqual(readJournal(readFileSync(path, 'utf8')).lines.map((l) => l.op), ['allow']);
  });

  test('Scenario: An end while the bot is down — no ask after 16:00 counts by it, and the journal still holds its line', () => {
    const path = fresh();
    new RuleJournal(path).allow(writtenBy('slack:U0MIRA', `session:${SAM_THREAD} call tool:sources until 16:00`, factsOf(bare, state, n)), 'a1');
    const at1620 = T0 + 140 * MIN; // the bot starts at 16:20
    assert.equal(callsAt(path, at1620), false);
    assert.deepEqual(new RuleJournal(path).table([], factsOf(bare, state, n, at1620)), [], 'not in force: not in the table');
    assert.equal(readFileSync(path, 'utf8').split('\n').filter(Boolean).length, 1);
  });

  test('Scenario: A torn line — every complete line counts, the torn one is skipped, and the next append follows on a new line', () => {
    const path = fresh();
    const one = writtenBy('slack:U0MIRA', `session:${SAM_THREAD} call tool:sources for 1h`, factsOf(bare, state, n));
    writeFileSync(path, `${JSON.stringify({ op: 'allow', rule: one, ask: 'a1' })}\n{"op":"allow","rule":{"who":{"local":"slack:U0SA`);
    const j = new RuleJournal(path);
    assert.equal(j.read().length, 1);
    assert.ok(callsAt(path, T0));
    j.revoke(ruleText(`session:${SAM_THREAD} call tool:sources`), 'slack:U0MIRA', T0 + MIN, 'r1');
    const lines = readFileSync(path, 'utf8').split('\n');
    assert.equal(lines.length, 4, 'the complete line, the torn one, the revoke on a line of its own, and the final newline');
    assert.deepEqual(new RuleJournal(path).read().map((l) => l.op), ['allow', 'revoke'], 'the revoke counts after another restart');
    assert.equal(callsAt(path, T0 + 2 * MIN), false);
  });

  test('a failed append that left part of its line (a full disk): it throws and counts for nothing, and the next append starts on a line of its own', () => {
    const path = fresh();
    const f = factsOf(reg, state, n);
    const j = new RuleJournal(path);
    j.allow(writtenBy('slack:U0MIRA', 'slack:U0SAM watch session:dm:D0OWEN:shop for 1h', f), 'a1');
    const fsx = fs as unknown as Record<string, unknown>;
    const real = fs.appendFileSync;
    fsx.appendFileSync = (p: string, data: string) => {
      real(p, data.slice(0, 30));
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => j.allow(writtenBy('slack:U0MIRA', 'slack:U0SAM write session:dm:D0OWEN:shop for 1h', f), 'a2'), /ENOSPC/);
    } finally {
      fsx.appendFileSync = real;
      syncBuiltinESMExports();
    }
    assert.deepEqual(j.read().map((l) => l.ask), ['a1'], 'the failed allow is neither kept nor counted');
    j.revoke(ruleText('slack:U0SAM watch session:dm:D0OWEN:shop'), 'slack:U0MIRA', T0 + MIN, 'r1');
    assert.deepEqual(new RuleJournal(path).read().map((l) => [l.op, l.ask]), [['allow', 'a1'], ['revoke', 'r1']], 'after a restart: every acknowledged line, the fragment skipped');
  });

  test('an unknown operation, and a line that is no rule, are skipped; the rest counts', () => {
    const f = factsOf(reg, state, n);
    const one = writtenBy('slack:U0MIRA', `session:${SAM_THREAD} call tool:monitoring for 1h`, f);
    const text = [
      JSON.stringify({ op: 'grant', rule: one, ask: 'x1' }), // an operation of a later release
      JSON.stringify({ op: 'allow', rule: { ...one, source: 'forged' }, ask: 'x2' }), // a written rule never carries a source
      JSON.stringify({ op: 'allow', rule: { ...one, may: 'use' }, ask: 'x3' }),
      JSON.stringify({ op: 'revoke', rule: { who: one.who, may: one.may, on: one.on }, ask: 'x4' }), // no `by`, no `at`
      JSON.stringify({ op: 'allow', rule: one, ask: 'a1' }),
      '',
    ].join('\n');
    assert.deepEqual(readJournal(text), { lines: [{ op: 'allow', rule: one, ask: 'a1' }], torn: false });
    assert.equal(readJournal('{"op":"allow"').torn, true);
    assert.deepEqual(readJournal(''), { lines: [], torn: false });
  });

  test('constructing the journal reads and never creates; the first append creates the file', () => {
    const path = fresh();
    const j = new RuleJournal(path);
    assert.deepEqual(j.read(), []);
    assert.equal(existsSync(path), false);
    j.allow(writtenBy('slack:U0MIRA', 'slack:U0SAM watch session:dm:D0OWEN:shop for 1h', factsOf(reg, state, n)), 'a1');
    assert.ok(existsSync(path));
  });

  test('Scenario: A derived rule revoked — Mira revokes `project:shop call tool:sources`, then reloads with the sources block unchanged', () => {
    const path = fresh();
    const f = factsOf(reg, state, n);
    new RuleJournal(path).revoke(ruleText('project:shop call tool:sources'), 'slack:U0MIRA', T0, 'r1');
    const reloaded = derive(reg, state, n, T0 + MIN); // the reload reads the same registry
    assert.ok(texts(reloaded).includes('project:shop call tool:sources'), 'the source still gives it');
    const j = new RuleJournal(path);
    assert.ok(!texts(j.table(reloaded, f)).includes('project:shop call tool:sources'), 'out of the table for good');
    assert.deepEqual(fold(j.read(), f).revoked.map((r) => [formatRule(r.rule, T0, TZ), r.by]), [['project:shop call tool:sources', 'slack:U0MIRA']], 'rules lists it as revoked by Mira');
    assert.equal(allowed(call, j.table(reloaded, f), f).ok, false);
    assert.equal(callsAt(path, T0 + MIN, reg), false);
  });

  test('Scenario: Allowed again — `allow project:shop call tool:sources for 2h` counts for two hours, by the written rule', () => {
    const path = fresh();
    const f = factsOf(reg, state, n);
    const j = new RuleJournal(path);
    j.revoke(ruleText('project:shop call tool:sources'), 'slack:U0MIRA', T0, 'r1');
    j.allow(writtenBy('slack:U0MIRA', 'project:shop call tool:sources for 2h', f), 'a1');
    const at = (now: number) => {
      const g = factsOf(reg, state, n, now);
      return allowed(call, new RuleJournal(path).table(derive(reg, state, n, now), g), g);
    };
    const v = at(T0 + 119 * MIN);
    assert.ok(v.ok && typeof v.by !== 'string' && v.by.source === undefined && v.by.by === 'slack:U0MIRA', 'the written rule, not the derived one');
    assert.equal(at(T0 + 120 * MIN).ok, false, 'after two hours: neither, the derived one staying revoked');
  });

  test('a revoke drops the matching written rules, whatever their end; an allow after it writes one back', () => {
    const f = factsOf(reg, state, n);
    const r = writtenBy('slack:U0MIRA', 'slack:U0SAM watch session:dm:D0OWEN:shop for 1h', f);
    const key = { who: r.who, may: r.may, on: r.on };
    const lines = [
      { op: 'allow' as const, rule: r, ask: 'a1' },
      { op: 'allow' as const, rule: { ...r, until: T0 + 2 * 60 * MIN }, ask: 'a2' },
      { op: 'revoke' as const, rule: key, by: 'slack:U0OWEN', at: T0 + MIN, ask: 'r1' },
    ];
    assert.deepEqual(fold(lines, f).written, []);
    assert.deepEqual(fold([...lines, { op: 'allow', rule: r, ask: 'a3' }], f).written, [r]);
    assert.deepEqual(ruleTable([], fold([...lines, { op: 'allow', rule: r, ask: 'a3' }], f), f), [r]);
  });
});

// ── 4.1: the flag at boot ──────────────────────────────────────────────────────────────────────────────────

describe('RULES at boot (task 4.1)', () => {
  const installation = (): { dir: string; env: Record<string, string> } => {
    const dir = mkdtempSync(join(tmpdir(), 'aven-install-'));
    return { dir, env: { AVEN_DIR: dir } };
  };
  const created = (dir: string): boolean[] => [existsSync(join(dir, 'rules.jsonl')), existsSync(join(dir, 'record'))];

  test('Scenario: Flag off — nothing is read or created, even where everyone is the node\'s operator', () => {
    const { dir, env } = installation();
    assert.equal(rulesAtBoot(false, stateWith(), node(), env), undefined);
    assert.deepEqual(created(dir), [false, false]);
    // A journal that cannot be read: with the flag off nothing touches it; with it on the boot reads it and fails.
    const unreadable = installation();
    mkdirSync(join(unreadable.dir, 'rules.jsonl'));
    assert.equal(rulesAtBoot(false, stateWith(), node(), unreadable.env), undefined);
    assert.throws(() => rulesAtBoot(true, stateWith({ operators: [entry('U0OWEN')] }), node({ operatorControls: true }), unreadable.env), /EISDIR/);
  });

  test('Scenario: Nobody named — a Slack installation whose operators list is empty stops with one sentence and creates neither file', () => {
    const { dir, env } = installation();
    const sentence =
      'RULES=1 needs named operators, and everyone in the home workspace of slack is one here: start without RULES, set OPERATOR_CONTROLS=1 and name one with `/aven operators add @person`, then set RULES=1 again';
    assert.throws(() => rulesAtBoot(true, stateWith(), node({ operatorControls: true }), env), { message: sentence });
    assert.throws(() => rulesAtBoot(true, stateWith({ operators: [entry('U0OWEN')] }), node(), env), { message: sentence }, 'a list kept in chat counts only with OPERATOR_CONTROLS');
    assert.deepEqual(created(dir), [false, false]);
    assert.equal(namedOperatorsStop(stateWith({ operators: [entry('U0OWEN')] }), node({ operatorControls: true })), undefined);
  });

  test('Scenario: The trial installation — the web chat\'s local sign-in link names its one person: it starts, and each file comes with its first line', () => {
    const { dir, env } = installation();
    const web: Surface = { name: 'web', home: 'local', operators: (u) => u === 'local' };
    const started = rulesAtBoot(true, stateWith(), node({ surfaces: [web] }), env);
    assert.ok(started);
    assert.deepEqual(created(dir), [false, false], 'nothing before a first line');
    const f = factsOf({ projects: [shop] }, stateWith(), node({ surfaces: [web] }));
    started.journal.allow(writtenBy('web:local', `web:local watch session:${SAM_THREAD} for 1h`, f), 'a1');
    started.record.write(recordLine(asks('web:local', 'see', thing('node', '')), { ok: true, by: 'owner' }, { via: 'chat', at: T0 }));
    assert.deepEqual(created(dir), [true, true]);
    assert.ok(existsSync(join(dir, 'record', '2026-12.jsonl')));
  });

  test('the surfaces as the composition root will build them: Teams and web hand over their own operator setting and start, even when it names nobody; Slack hands none and stops', () => {
    const teamsCfg = { tenantId: 'tenant-bluefin', operators: [] as string[] }; // TEAMS_OPERATORS unset
    const webCfg = { auth: 'oidc' as const, operators: [] as string[] }; // WEB_OPERATORS unset
    // teams/app.ts's `isOperator` (its Entra-id half needs an activity first) and web/app.ts's `isWebOperator`
    const teams: Surface = { name: 'teams', home: teamsCfg.tenantId, operators: (u) => !!u && teamsCfg.operators.includes(u) };
    const web: Surface = { name: 'web', home: 'bluefin.example', operators: (u) => isWebOperator(webCfg, u) };
    for (const surfaces of [[teams], [web], [teams, web]]) {
      const { dir, env } = installation();
      assert.ok(rulesAtBoot(true, stateWith(), { surfaces, operatorControls: false }, env), surfaces.map((s) => s.name).join('+'));
      assert.deepEqual(created(dir), [false, false]);
    }
    assert.throws(() => rulesAtBoot(true, stateWith(), { surfaces: [slack, web], operatorControls: false }, installation().env), /home workspace of slack is one/);
    const bare: Surface = { name: 'teams', home: teamsCfg.tenantId };
    assert.match(namedOperatorsStop(stateWith(), { surfaces: [bare], operatorControls: false }) ?? '', /home workspace of teams is one/, 'a Teams surface handed over without its setting would stop: the root must pass it');
  });

  test('every surface is asked: Slack beside a named web list still stops; a driver that names nobody (an empty TEAMS_OPERATORS) does not', () => {
    const web: Surface = { name: 'web', home: 'local', operators: (u) => u === 'owen' };
    assert.match(namedOperatorsStop(stateWith(), node({ surfaces: [slack, web] })) ?? '', /home workspace of slack is one/);
    assert.equal(namedOperatorsStop(stateWith(), node({ surfaces: [{ name: 'teams', home: 'tenant-bluefin', operators: () => false }] })), undefined);
  });
});

// ── 4.4: `rules [<what>]` ─────────────────────────────────────────────────────────────────────────────────

describe('rules [<what>] (task 4.4): the listing', () => {
  const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rules');
  /** A golden text: re-snapshot on purpose with UPDATE_SNAPSHOTS=1, then review the diff like any golden file. */
  function golden(name: string, text: string): void {
    const path = join(GOLDEN, name);
    if (process.env.UPDATE_SNAPSHOTS === '1') {
      mkdirSync(GOLDEN, { recursive: true });
      writeFileSync(path, text + '\n');
    }
    assert.equal(text + '\n', readFileSync(path, 'utf8'), `${name} differs — UPDATE_SNAPSHOTS=1 re-snapshots it on purpose`);
  }
  const view = (reg: ProjectsRegistry, state: RuleState, n: NodeSettings, j: RuleJournal, f: Facts): RulesView => {
    const derived = derive(reg, state, n, f.now);
    return { table: j.table(derived, f), derived, revoked: fold(j.read(), f).revoked };
  };
  const listing = (a: Ask, reg: ProjectsRegistry, state: RuleState, n: NodeSettings, j: RuleJournal, f: Facts): string => {
    assert.ok(allowed(a, view(reg, state, n, j, f).table, f).ok, 'the see ask itself is allowed');
    return formatRules(a, view(reg, state, n, j, f), f, (t, p) => calledDirectly(reg, t, p), TZ);
  };

  test('calledDirectly: a GitHub capability and a project\'s MCP entry — for one project, its own entry, though the bot serves that name elsewhere; for no project, not the bot\'s own servers or the node\'s tools', () => {
    const reg: ProjectsRegistry = {
      projects: [
        project('shop', { sources: { mail: {} } as ProjectConfig['sources'], mcp: [{ name: 'monitoring', url: 'https://observe.example/mcp' }] }),
        project('caldora', { mcp: [{ name: 'sources', url: 'https://daemon.example/mcp' }, { name: 'notes', url: 'https://notes.example/mcp' }] }),
      ],
      tools: [{ name: 'notes', url: 'https://notes.example/mcp', risky: false }],
    };
    const names = ['github.workflows', 'monitoring', 'sources', 'host', 'notes', 'orders'];
    assert.deepEqual(names.map((t) => calledDirectly(reg, t, 'caldora')), [true, false, true, false, true, false], 'caldora calls its own `sources` and `notes` entries past the bot');
    assert.deepEqual(names.map((t) => calledDirectly(reg, t, 'shop')), [true, true, false, false, false, false], 'shop\'s `sources` is the bot\'s');
    assert.deepEqual(names.map((t) => calledDirectly(reg, t, 'kestrel')), [true, false, false, false, false, false], 'a project the registry does not have declares nothing');
    assert.deepEqual(names.map((t) => calledDirectly(reg, t)), [true, true, false, false, false, false], 'for no project');
  });

  test('whoProject: the project of this node whose sessions a rule is for — `project:<p>`, a session\'s project —, else none', () => {
    const f = factsOf({ projects: [shop] }, stateWith(), node());
    const of = (s: string): string | undefined => whoProject(ruleText(s), f);
    assert.deepEqual(
      [of('project:shop call tool:sources'), of(`session:${SAM_THREAD} call tool:sources`), of('session:thread:9 call tool:sources'), of('project:laptop/shop call tool:sources'), of('slack:U0SAM call tool:sources'), of('context:bluefin call tool:sources'), of('node call tool:sources')],
      ['shop', 'shop', undefined, undefined, undefined, undefined, undefined],
    );
  });

  test('Scenario: A container shows what the asker may see — the node\'s operator reads `rules project:shop`, which she owns, and is shown no rule on Sam\'s session, which she may not see; Sam is', () => {
    const reg: ProjectsRegistry = { projects: [shop] };
    const state = stateWith({ operators: [entry('U0MIRA')] });
    const n = node({ operatorControls: true });
    const f = factsOf(reg, state, n);
    const j = new RuleJournal(join(mkdtempSync(join(tmpdir(), 'ruletable-')), 'rules.jsonl'));
    j.revoke(ruleText('slack:* see project:shop'), 'slack:U0MIRA', T0, 'r1');
    j.allow(writtenBy('slack:U0SAM', `slack:U0EVE watch session:${SAM_THREAD} for 1h`, f), 'a1');
    const table = view(reg, state, n, j, f).table;
    assert.equal(allowed(asks('slack:U0MIRA', 'see', thing('session', SAM_THREAD)), table, f).ok, false, 'she may not see Sam\'s session');
    const mira = listing(asks('slack:U0MIRA', 'see', thing('project', 'shop')), reg, state, n, j, f);
    assert.ok(!mira.includes('U0EVE'), mira);
    assert.ok(mira.includes('• project:shop call tool:sources'), 'what is on shop itself she is shown');
    const sam = listing(asks('slack:U0SAM', 'see', thing('session', SAM_THREAD)), reg, state, n, j, f);
    assert.ok(sam.includes(`• slack:U0EVE watch session:${SAM_THREAD} until 15:00 — allowed by slack:U0SAM, 2026-12-10 14:00`), sam);
  });

  test('golden: Sam runs `rules` in shop\'s channel — owners, every rule on shop, on what holds it and on its sessions, what its sessions may do, each with its source; revoked derived rules; not checked per call', () => {
    // Scenario: A project's rules, and Scenario: Derived and written — shop has a sources block and Mira allowed Sam
    // to watch one of its sessions: the first rule names the registry's sources block, the second Mira and the time.
    const reg: ProjectsRegistry = {
      projects: [project('shop', { sources: { mail: {} } as ProjectConfig['sources'], mcp: [{ name: 'monitoring', url: 'https://observe.example/mcp' }] }), caldora],
    };
    const grant: GrantRecord = { slug: 'shop', capability: 'workflows', at: new Date(T0 - 10 * MIN).toISOString(), until: new Date(T0 + 20 * MIN).toISOString(), by: 'U0MIRA', channel: 'C0SHOP' };
    const state = stateWith({ operators: [entry('U0MIRA')], grants: { 'shop:workflows': grant } });
    const n = node({ operatorControls: true });
    const j = new RuleJournal(join(mkdtempSync(join(tmpdir(), 'ruletable-')), 'rules.jsonl'));
    const at = (now: number): Facts => factsOf(reg, state, n, now);
    j.allow(writtenBy('slack:U0MIRA', `slack:U0SAM watch session:${OWEN_DM} for 2h`, at(T0 - 30 * MIN)), 'a1');
    j.revoke(ruleText('slack:* write project:shop'), 'slack:U0MIRA', T0 - 20 * MIN, 'r1');
    j.allow(writtenBy(CLI_PERSON, 'slack:U0NORA see node', at(T0 - 15 * MIN)), 'a2');
    j.allow(writtenBy('slack:U0SAM', `slack:U0EVE watch session:${SAM_THREAD} for 1h`, at(T0 - 5 * MIN)), 'a3');
    j.allow(writtenBy('slack:U0MIRA', `session:${SAM_THREAD} call tool:sources for 30m`, at(T0 - 5 * MIN)), 'a4');
    // on caldora, which shop neither holds nor is held by: never listed for shop
    j.allow(writtenBy('slack:U0MIRA', 'slack:U0EVE see project:caldora', at(T0 - 5 * MIN)), 'a5');
    j.revoke(ruleText('slack:* open project:caldora'), 'slack:U0MIRA', T0 - 5 * MIN, 'r2');
    const text = listing(asks('slack:U0SAM', 'see', thing('project', 'shop')), reg, state, n, j, at(T0));
    golden('project-shop.txt', text);
    assert.ok(!text.includes('caldora'), 'nothing of a project shop neither holds nor is held by');
  });

  test('a session\'s owner: the owner first, and every rule that reaches the session — on it, on its project and node, and what it may do', () => {
    const reg: ProjectsRegistry = { projects: [shop] };
    const state = stateWith({ operators: [entry('U0MIRA')] });
    const n = node({ operatorControls: true });
    const f = factsOf(reg, state, n);
    const j = new RuleJournal(join(mkdtempSync(join(tmpdir(), 'ruletable-')), 'rules.jsonl'));
    j.allow(writtenBy('slack:U0MIRA', `slack:U0MIRA write session:${SAM_THREAD} for 1h`, f), 'a1');
    const text = listing(asks('slack:U0SAM', 'see', thing('session', SAM_THREAD)), reg, state, n, j, f);
    assert.deepEqual(text.split('\n').slice(0, 2), [`Rules that reach session:${SAM_THREAD}`, 'Owner: slack:U0SAM']);
    assert.match(text, new RegExp(`On session:${SAM_THREAD.replace('.', '\\.')}:\\n• slack:U0MIRA write session:${SAM_THREAD.replace('.', '\\.')} until 15:00 — allowed by slack:U0MIRA, 2026-12-10 14:00`), 'who got in, and who let them, for the owner to read');
    assert.match(text, /On what holds it:\n• slack:\* see project:shop — /);
    assert.match(text, /What this session may do:\n• project:shop call tool:host — the bot's host server\n• project:shop call tool:sources — registry: sources block of shop/);
    const nobody = formatRules(asks(CLI_PERSON, 'see', thing('session', 'cron:r1:shop')), view(reg, state, n, j, f), { ...f, owner: () => '' }, () => false, TZ);
    assert.match(nobody.split('\n')[1]!, /^Owner: nobody \(a routine's, a poller's or another agent's session\)/);
    const unknown = formatRules(asks(CLI_PERSON, 'see', thing('session', 'thread:9')), view(reg, state, n, j, f), { ...f, owner: () => NO_SUCH_SESSION }, () => false, TZ);
    assert.equal(unknown.split('\n')[1], 'Owner: none known: no such session on this node');
    const old = formatRules(asks(CLI_PERSON, 'see', thing('session', 'dm:D0SAM:shop')), view(reg, state, n, j, f), { ...f, owner: () => UNKNOWN_OWNER }, () => false, TZ);
    assert.equal(old.split('\n')[1], 'Owner: not known: the conversation was opened before its owner was kept');
  });

  // The laptop of the model's cast: Bluefin's caldora and Harbor's harborsite, both organisations held.
  const laptopReg: ProjectsRegistry = { projects: [caldora, project('harborsite')], workspaces: {} };
  const laptop = node({ installation: 'laptop', contexts: [{ org: 'bluefin', operators: 'operators' }, { org: 'harbor', operators: 'operators' }], operatorControls: true });
  const laptopState = stateWith({ operators: [entry('U0OWEN')] });
  const S6 = 'thread:1733832000.0006';
  const laptopFacts = (): Facts => factsOf(laptopReg, laptopState, laptop, T0, {
    nodes: ['laptop', 'server'],
    sessionProject: (s) => (s.name === S6 ? 'caldora' : ''),
    owner: (s) => (s.name === S6 ? 'slack:U0SAM' : NO_SUCH_SESSION),
    projectOrg: (p) => ({ caldora: 'bluefin', harborsite: 'harbor' })[p.name] ?? '',
    holds: (o) => o === 'bluefin' || o === 'harbor',
    member: (b, o, from) => b === 'laptop' && o === 'bluefin' && from === 'server',
    validSignIns: (b, o, from) => (b === 'laptop' && o === 'bluefin' && from === 'server' ? [{ person: 'mira@bluefin.example', groups: ['operators'] }] : []),
  });

  test('Scenario: A container shows what the asker may see — Bluefin\'s operators see `node` on laptop: Bluefin\'s projects, nothing of Harbor\'s (wholeNodeRuleTest)', () => {
    const f = laptopFacts();
    const j = new RuleJournal(join(mkdtempSync(join(tmpdir(), 'ruletable-')), 'rules.jsonl'));
    j.allow(writtenBy(CLI_PERSON, 'bluefin:group:operators see node', f), 'a1');
    j.allow(writtenBy(CLI_PERSON, 'slack:U0SAM open project:caldora', f), 'a2');
    j.allow(writtenBy(CLI_PERSON, 'slack:U0SAM open project:harborsite', f), 'a3');
    j.allow(writtenBy(CLI_PERSON, 'project:caldora call tool:notes', f), 'a4');
    j.allow(writtenBy(CLI_PERSON, 'project:harborsite call tool:notes', f), 'a5');
    // Scenario: Another organisation's rules — a rule on a thing she may see, that names Harbor
    j.allow(writtenBy(CLI_PERSON, 'nodes:harbor call tool:notes', f), 'a6');
    const mira: Ask = { id: 'm1', from: 'server', org: 'bluefin', person: 'mira@bluefin.example', act: 'see', on: thing('node', '') };
    const text = listing(mira, laptopReg, laptopState, laptop, j, f);
    assert.ok(text.includes('• slack:U0SAM open project:caldora'), text);
    assert.ok(text.includes('• project:caldora call tool:notes'), text);
    assert.ok(text.includes('• bluefin:group:operators see context:bluefin'), text);
    assert.ok(!/harbor/i.test(text), `nothing of Harbor's, and no rule that names Harbor:\n${text}`);
    // Owen, the node's operator, asking on the node itself sees all of it
    const owen = listing(asks('slack:U0OWEN', 'see', thing('node', ''), { from: 'laptop' }), laptopReg, laptopState, laptop, j, f);
    for (const r of ['slack:U0SAM open project:harborsite', 'project:harborsite call tool:notes', 'nodes:harbor call tool:notes', 'harbor:group:operators see context:harbor']) assert.ok(owen.includes(`• ${r} `), r);
  });

  test('Scenario: The owner reads who can get in — a rule on the context of his session, which he may not see otherwise', () => {
    const f = laptopFacts();
    const j = new RuleJournal(join(mkdtempSync(join(tmpdir(), 'ruletable-')), 'rules.jsonl'));
    j.allow(writtenBy('slack:U0OWEN', 'bluefin:group:operators watch context:bluefin', f), 'a1');
    const table = view(laptopReg, laptopState, laptop, j, f).table;
    assert.equal(allowed(asks('slack:U0SAM', 'see', thing('context', 'bluefin'), { from: 'laptop' }), table, f).ok, false, 'Sam may not see the context');
    const text = listing(asks('slack:U0SAM', 'see', thing('session', S6), { from: 'laptop' }), laptopReg, laptopState, laptop, j, f);
    assert.match(text, /On what holds it:\n(• .*\n)*• bluefin:group:operators watch context:bluefin — allowed by slack:U0OWEN, 2026-12-10 14:00/);
  });

  test('Scenario: Revoked like any derived rule — `rules` lists it as revoked, by whom and when; a revoked rule nothing derives any more is not listed', () => {
    const n = node({ installation: 'vm', contexts: [{ org: 'bluefin', operators: 'aven-operators' }] });
    const reg: ProjectsRegistry = { projects: [caldora] };
    const state = stateWith();
    const f = factsOf(reg, state, n);
    const j = new RuleJournal(join(mkdtempSync(join(tmpdir(), 'ruletable-')), 'rules.jsonl'));
    j.revoke(ruleText('bluefin:group:aven-operators see context:bluefin'), CLI_PERSON, T0, 'r1');
    j.revoke(ruleText('project:caldora call tool:sources'), CLI_PERSON, T0, 'r2'); // caldora has no sources block
    const text = formatRules(asks(CLI_PERSON, 'see', thing('node', ''), { from: 'vm' }), view(reg, state, n, j, f), f, () => false, TZ);
    assert.match(text, /Revoked derived rules \(they stay out until an `allow` writes one back\):\n• bluefin:group:aven-operators see context:bluefin — organisation bluefin held; revoked by cli, 2026-12-10 14:00$/);
    assert.ok(!text.includes('tool:sources'));
  });
});
