// The rule, its text form and the one check (OpenSpec `session-authority`, tasks 1.1–1.4).
//
// The story tests carry the names of openspec/model/stories.qnt, with its steps and expectations, over
// the model's cast (src/fixtures/model/cast.ts): an ask is built in the model's shape and converted, the
// node that has the thing decides it with `allowed` and `fits`, and a session's node checks first with
// `beforeAsking` (the model's `hostAllows`). The steps the kernel does not own are done here directly,
// each where it happens: a join and a sign-in (block 2) set the pins, the admissions and the sign-ins; a delivery over
// the hub (block 4) is the receiving node deciding the ask as sent; performing a change (the journal,
// task 4.2; plugging, block 6) stamps or drops a rule or sets what is plugged. Each story that ends in the
// model's `expect(safe)` ends here in `safe`: the invariants of aven.qnt that a test world can state.
//
// The other tests are the spec's scenarios that the model does not have (it has no derived rules, no
// chat surfaces, no pinned peers): over `home()`, a node as an installation runs today.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LONGEST_GRANT_MS, VERBS, accepts, allowed, beforeAsking, fits, formatRule, maySession, orgsNamed, parseRule,
  parseThing, same, sameThing, stamp, thingOrg, timeBoxed, within, withDefaultEnd,
  type Ask, type Facts, type Rule, type RuleText, type Thing,
} from './rules.js';
import {
  AContext, ANode, AProject, ASession, ATool, AddTool, Allow, Forever, From, InGroup, L, Local, MaxGrant, Member, NodesOf,
  Projects, RemoveTool, Revoke, Risky, Rogue, accounts0, askOf, factsOf, groupsAt, hostOf, mkAsk, orgOf, ownerOf, pin,
  plugged0, projectOf, rule, ruleOf, state0, thingOf,
  type ModelAction, type ModelAsk, type ModelEdit, type ModelState, type ModelThing,
} from './fixtures/model/cast.js';

// ── a world of the model's cast ──────────────────────────────────────────────────────────────────

interface World extends Omit<ModelState, 'rules'> {
  rules: Rule[];
  /** What the nodes did: the model's `hist.done`, as the asks. */
  done: ModelAsk[];
  /** Per project, what was plugged in before its last tool edit: the history `UndoLast` reads. */
  before: Record<string, string[]>;
  everPlugged: Record<string, string[]>;
  nextId: number;
}

function init(): World {
  const { rules, ...st } = structuredClone(state0);
  return { ...st, rules: rules.map(ruleOf), done: [], before: {}, everPlugged: structuredClone(plugged0), nextId: 0 };
}
const factsIn = (w: World, node: string): Facts =>
  factsOf(w, node, Object.fromEntries(Object.keys(w.before).map((p) => [p, true as const])));
const tick = (w: World): void => {
  w.now += 1;
};

/**
 * The node that has the thing decides the ask (the model's `askAs` on the node itself, `deliver` from
 * another node, `chat`); then it performs it as the model's `perform` does: stamps a new rule, drops a
 * revoked one, sets what is plugged in.
 */
function deliver(w: World, j: ModelAsk): boolean {
  const f = factsIn(w, j.to);
  const a = askOf(j);
  if (!allowed(a, w.rules, f).ok || !fits(a, w.rules, f)) return false;
  const e = a.edit;
  if (e && 'allow' in e) w.rules.push(stamp(e.allow, a, f));
  if (e && 'revoke' in e) w.rules = w.rules.filter((x) => !same(x, e.revoke, f));
  if (e && ('addTool' in e || 'removeTool' in e || 'undoLast' in e)) {
    const p = a.on.name;
    const was = w.plugged[p];
    w.plugged[p] = 'addTool' in e ? [...was, e.addTool.name] : 'removeTool' in e ? was.filter((t) => t !== e.removeTool.name) : w.before[p];
    w.before[p] = was;
    w.everPlugged[p] = [...new Set([...w.everPlugged[p], ...w.plugged[p]])];
  }
  w.done.push(j);
  return true;
}

const askAs = (w: World, f: string, p: string, o: string, act: ModelAction, x: ModelThing, e: ModelEdit = 'NoEdit'): boolean =>
  deliver(w, mkAsk(w.nextId++, f, o, p, '', act, x, e, p, ''));
const chat = (w: World, b: string, asker: string, applier: string, x: ModelThing, e: ModelEdit): boolean =>
  deliver(w, mkAsk(w.nextId++, b, '', applier, '', 'Change', x, e, asker, ''));

/** The model's `sessionAsks`: the session's node checks first, then the node that has the thing decides (to another node, delivered at once). */
function sessionAsks(w: World, s: string, act: ModelAction, x: ModelThing, speaker: string, approver: string): boolean {
  const risky = x.tag === 'ATool' && Risky.includes(x.value);
  const j = mkAsk(w.nextId++, hostOf(s), orgOf(s), ownerOf(s), s, act, x, 'NoEdit', speaker, risky ? approver : '');
  return beforeAsking({ ...askOf(j), approver }, w.rules, factsIn(w, hostOf(s))) && deliver(w, j);
}
const call = (w: World, s: string, t: string, speaker: string, approver: string): boolean =>
  sessionAsks(w, s, 'Call', ATool(t), speaker, approver);
const asksAgent = (w: World, s: string, p: string, speaker: string): boolean => sessionAsks(w, s, 'Open', AProject(p), speaker, '');

/**
 * The model's `borrow` (R3): a session writes into the control channel of another session of its
 * project. The bot sees a call of the victim's session during the victim's own turn; the record would
 * name the thief's owner, whom nothing tells apart.
 */
function borrow(w: World, thief: string, victim: string, t: string, approver: string): boolean {
  if (thief === victim || projectOf(thief) !== projectOf(victim)) return false;
  const j = mkAsk(w.nextId++, hostOf(victim), orgOf(victim), ownerOf(victim), victim, 'Call', ATool(t), 'NoEdit',
    ownerOf(thief), Risky.includes(t) ? approver : '');
  const seen: Ask = { ...askOf(j), speaker: ownerOf(victim), approver };
  return beforeAsking(seen, w.rules, factsIn(w, hostOf(victim))) && deliver(w, j);
}

/** The model's `admit` and `join` (block 2): the organisation's key signs for the node, which pins that key and gets the see rule. `admitted: false`: a rogue node that nobody admitted. */
function join(w: World, n: string, p: string, o: string, admitted = true): void {
  w.pins[n] = { ...w.pins[n], [o]: pin(o) };
  if (admitted) w.admissions.push({ key: pin(o).key, node: n });
  w.rules.push(ruleOf({ who: InGroup(o, 'operators'), may: 'See', on: AContext(n, o), since: w.now, until: Forever, by: p }));
}
/** The model's `signIn` (block 2). */
function signIn(w: World, n: string, p: string, o: string): void {
  const pr = w.pins[n][o].provider;
  assert.ok(accounts0[pr].includes(p), `${p} has no account at ${pr}`);
  w.signIns.push({ provider: pr, person: p, groups: groupsAt(pr, p), node: n, until: w.now + L });
}

const isAllowed = (w: World, j: ModelAsk): boolean => allowed(askOf(j), w.rules, factsIn(w, j.to)).ok;
const maySessionIn = (w: World, s: string, p: string, act: 'write' | 'approve'): boolean =>
  maySession(thingOf(ASession(s)), p, act, w.rules, factsIn(w, hostOf(s)));
const nodeOfRule = (r: Rule): string => r.on.node ?? '';

/** The model's `expect(safe)`, as far as a test world states it. */
function safe(w: World): void {
  for (const d of w.done) {
    const f = factsIn(w, d.to);
    // 6. organisationsDoNotMix: an ask from another node touched nothing of another organisation
    if (d.from !== d.to) assert.ok(['', d.org].includes(thingOrg(thingOf(d.on), f)), `organisationsDoNotMix: ${d.id}`);
    // 7. sessionActsAsOwner
    assert.ok(d.session === '' || Rogue.includes(d.from) || d.person === ownerOf(d.session), `sessionActsAsOwner: ${d.id}`);
    // 8. onlyWhatIsPlugged
    const fromHere = d.session !== '' && !Rogue.includes(d.from);
    if (fromHere && d.act === 'Call' && d.on.tag === 'ATool') assert.ok(w.everPlugged[projectOf(d.session)].includes(d.on.value), `onlyWhatIsPlugged: ${d.id}`);
  }
  for (const r of w.rules) {
    const f = factsIn(w, nodeOfRule(r));
    // 2. rulesComeFromOwners: a grant ends within the longest grant
    if (timeBoxed(r.who, f)) assert.ok(r.until !== undefined && r.until - r.since <= MaxGrant, 'rulesComeFromOwners');
    // 10. rulesKeepToTheirPin
    assert.ok(orgsNamed(r).every((o) => f.holds(o)), 'rulesKeepToTheirPin');
  }
}

const bluefinOps = InGroup('bluefin', 'operators');
const bluefinAll = InGroup('bluefin', 'staff');
const grantOrders = Allow(rule(From(ASession('s2')), 'Call', ATool('orders'), 2));
const shopMonitoring = rule(From(AProject('shop')), 'Call', ATool('monitoring'), Forever);
const openNotes = Allow(rule(bluefinAll, 'Call', ATool('notes'), Forever));
const shareS1 = (act: ModelAction): ModelEdit => Allow(rule(Member('bluefin', 'mira'), act, ASession('s1'), Forever));
const fakeCall = (i: number, f: string, o: string, s: string, p: string, t: string): ModelAsk =>
  mkAsk(i, f, o, p, s, 'Call', ATool(t), 'NoEdit', p, p);
function operatorJoined(): World {
  const w = init();
  assert.ok(askAs(w, 'server', 'sam', '', 'Change', ASession('s2'), Allow(rule(Local('mira'), 'Write', ASession('s2'), Forever))));
  assert.ok(askAs(w, 'server', 'sam', '', 'Change', ASession('s2'), Allow(rule(Local('mira'), 'Approve', ASession('s2'), Forever))));
  return w;
}

// ── a node as an installation runs today ─────────────────────────────────────────────────────────

const TZ = 'Europe/Zurich';
/** 2026-12-10, 14:00 in Zurich. */
const T0 = Date.UTC(2026, 11, 10, 13, 0);
const MIN = 60_000;
const SAM_THREAD = 'thread:1733832000.1234';
const OWEN_THREAD = 'thread:1733832000.5678';
const OWEN_DM = 'dm:D0OWEN:shop';
const ROUTINE = 'cron:r1:shop';
const SESSIONS: Record<string, { project: string; owner: string }> = {
  [SAM_THREAD]: { project: 'shop', owner: 'slack:U0SAM' },
  [OWEN_THREAD]: { project: 'shop', owner: 'slack:U0OWEN' },
  [OWEN_DM]: { project: 'shop', owner: 'slack:U0OWEN' },
  [ROUTINE]: { project: 'shop', owner: '' },
};
/** `server`, whose operator is Mira (and the command line), with the project `shop` and no organisation; `laptop` is a pinned peer. */
function home(over: Partial<Facts> = {}): Facts {
  return {
    node: 'server', nodes: ['server'], now: T0, maxGrant: LONGEST_GRANT_MS,
    operator: (p) => p === 'slack:U0MIRA' || p === 'cli',
    sessionProject: (s) => SESSIONS[s.name]?.project ?? '',
    owner: (s) => SESSIONS[s.name]?.owner ?? 'slack:U0SOMEBODY',
    projectOrg: () => '',
    holds: () => false,
    member: () => false,
    validSignIns: () => [],
    plugged: (p) => new Set(p.name === 'shop' ? ['sources', 'host'] : []),
    risky: () => false,
    lastToolEdit: () => false,
    peer: (n) => n === 'laptop',
    localGroups: (p) => new Set(p === 'mcp:mira@bluefin.example' ? ['support'] : []),
    ...over,
  };
}
function text(s: string, now = T0): RuleText {
  const r = parseRule(s, now, TZ);
  assert.ok(!('error' in r), `${s}: ${'error' in r ? r.error : ''}`);
  return r;
}
function thing(s: string): Thing {
  const x = parseThing(s);
  assert.ok(!('error' in x), s);
  return x;
}
const derived = (s: string, source: string): Rule => ({ ...text(s), since: 0, by: '', source });
const written = (s: string, by: string, since = T0): Rule => ({ ...text(s), since, by });
const asks = (person: string, act: Ask['act'], on: string, more: Partial<Ask> = {}): Ask =>
  ({ id: 'a1', from: 'server', person, act, on: thing(on), speaker: person, ...more });
const byOf = (v: ReturnType<typeof allowed>): string | undefined =>
  v.ok ? (typeof v.by === 'string' ? v.by : formatRule(v.by, T0, TZ)) : undefined;

// ── 1.1 the text form ────────────────────────────────────────────────────────────────────────────

describe('a rule has one text form (task 1.1)', () => {
  const SPEC = [
    'project:shop call tool:sources',
    'slack:U0MIRA write session:thread:1733832000.1234',
    'slack:* open project:shop',
    'slack:* write project:shop',
    'slack:T0HARB/* open project:shop',
    'mcp:group:support open project:caldora',
    'project:server/shop open project:caldora',
    'project:caldora call tool:sources',
    'project:shop open project:caldora',
    'mcp:mira@bluefin.example open project:caldora',
    'project:caldora call tool:github.workflows until 14:30',
    'slack:U0SAM write session:dm:D0OWEN:shop',
    'session:thread:1733832000.1234 call tool:sources until 16:00',
    'bluefin:group:aven-operators see context:bluefin',
    'harbor:group:operators change context:harbor',
    'slack:U0SAM see context:harbor',
    'nodes:bluefin call tool:notes',
    'bluefin:mira@bluefin.example write session:thread:1733832000.1234',
    'project:caldora open project:harborsite',
    'nodes:bluefin call tool:orders',
    'session:server/thread:1733832000.1234 call tool:orders',
    'session:thread:1733832000.1234 call tool:orders',
    'kestrel:group:operators see project:caldora',
    'kestrel:group:operators see context:kestrel',
    'context:kestrel open project:caldora',
    'project:shop call tool:monitoring',
    'project:caldora call tool:github.workflows',
    'slack:U0MIRA approve session:cron:r1:shop',
    'session:cron:r1:shop call tool:sources',
    'session:server/cron:r1:shop call tool:notes',
    'slack:U0MIRA watch session:thread:1733832000.1234',
    'slack:U0MIRA watch session:thread:1733832000.1234 until 16:00',
    'bluefin:group:operators watch context:bluefin',
    'nodes:harbor call tool:notes',
    'bluefin:group:operators see node',
    'bluefin:group:operators change context:bluefin',
    'slack:U0OWEN watch session:a2a:home/owen-ops:task-1',
    'session:a2a:home/owen-ops:task-1 call tool:sources',
    'node:laptop call tool:notes',
    'slack:U0MIRA see node:server',
    'slack:U0MIRA call tool:sources until 2026-12-12T09:00',
  ];
  for (const s of SPEC) test(`round-trips: ${s}`, () => assert.equal(formatRule(text(s), T0, TZ), s));

  test('a set of people, another node\'s project, a session key holding `:` and `/`', () => {
    assert.deepEqual(text('slack:* open project:shop').who, { local: 'slack:*' });
    assert.deepEqual(text('slack:T0HARB/* open project:shop').who, { local: 'slack:T0HARB/*' });
    assert.deepEqual(text('mcp:group:support open project:caldora').who, { local: 'mcp:group:support' });
    assert.deepEqual(text('project:server/shop open project:caldora').who, { from: { kind: 'project', name: 'shop', node: 'server' } });
    assert.deepEqual(text('slack:U0OWEN watch session:a2a:home/owen-ops:task-1').on, { kind: 'session', name: 'a2a:home/owen-ops:task-1' });
    assert.deepEqual(text('slack:U0OWEN watch session:server/thread:1733832000.1234').on, { kind: 'session', name: 'thread:1733832000.1234', node: 'server' });
    assert.deepEqual(text('bluefin:group:operators see node').on, { kind: 'node', name: '' });
    assert.deepEqual(text('bluefin:mira@bluefin.example see context:bluefin').who, { member: ['bluefin', 'mira@bluefin.example'] });
    assert.deepEqual(text('nodes:harbor call tool:notes').who, { nodes: 'harbor' });
  });

  test('an end: `HH:MM` is the next such minute, `for` counts from now', () => {
    assert.equal(text('slack:U0MIRA watch session:thread:1 until 16:00').until, T0 + 120 * MIN);
    assert.equal(text('slack:U0MIRA watch session:thread:1 until 13:00').until, T0 + 23 * 60 * MIN);
    assert.equal(text('slack:U0MIRA watch session:thread:1 for 2h').until, T0 + 120 * MIN);
    assert.equal(text('slack:U0MIRA watch session:thread:1 for 30m').until, T0 + 30 * MIN);
    // the answer to `/aven allow @Mira watch session:thread:1733832000.1234 for 2h` at 14:00
    assert.equal(formatRule(text('slack:U0MIRA watch session:thread:1733832000.1234 for 2h'), T0, TZ),
      'slack:U0MIRA watch session:thread:1733832000.1234 until 16:00');
  });

  const refused = (s: string, says: RegExp): void => {
    const r = parseRule(s, T0, TZ);
    assert.ok('error' in r, s);
    assert.match(r.error, says);
  };
  test('a word that is no verb is refused, naming the seven verbs', () => {
    refused('slack:U0MIRA use tool:sources', new RegExp(`\`use\` is no verb: ${VERBS.slice(0, -1).join(', ')} or approve`));
  });
  test('an organisation spelled like a reserved word is refused', () => {
    refused('nodes:slack call tool:notes', /`slack` cannot name an organisation/);
    refused('slack:U0MIRA see context:project', /`project` cannot name an organisation/);
    refused('nodes:nodes call tool:notes', /`nodes` cannot name an organisation/);
  });
  test('what is not a rule is refused', () => {
    refused('slack:U0MIRA call', /A rule reads/);
    refused('slack:U0MIRA call sources', /`sources` is not a thing/);
    refused('bluefin:mira call tool:sources', /`bluefin:mira` is not a who/);
    refused('slack: call tool:sources', /names nobody/);
    refused('slack:U0MIRA call tool:sources until 25:00', /A time reads/);
    refused('slack:U0MIRA call tool:sources until 2026-02-30T10:00', /is no date/);
    refused('slack:U0MIRA call tool:sources for ever', /a duration reads/);
    refused('slack:U0MIRA call tool:sources since 16:00', /A rule reads/);
    refused('slack:U0MIRA call tool:Server/x', /`Server` is not a node's name/);
  });
});

// ── 1.2 the check ────────────────────────────────────────────────────────────────────────────────

describe('the check (task 1.2): the model\'s stories', () => {
  test('projectRuleTest', () => {
    const w = init();
    assert.ok(call(w, 's2', 'monitoring', 'sam', 'sam'));
    assert.ok(w.done.some((d) => d.session === 's2' && d.person === 'sam' && d.from === d.to));
    safe(w);
  });

  test('noRuleNoCallTest', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('monitoring'), Revoke(shopMonitoring)));
    assert.equal(call(w, 's2', 'monitoring', 'sam', 'sam'), false);
  });

  test('grantEndsTest', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), grantOrders));
    tick(w);
    tick(w);
    assert.equal(call(w, 's2', 'orders', 'sam', 'sam'), false);
  });

  test('contextsStayApartTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', AProject('harborsite'),
      Allow(rule(From(AProject('caldora')), 'Open', AProject('harborsite'), Forever))));
    assert.equal(asksAgent(w, 's6', 'harborsite', 'sam'), false);
  });

  test('localIsLocalTest', () => {
    const w = operatorJoined();
    join(w, 'stray', 'eve', 'bluefin');
    signIn(w, 'stray', 'sam', 'bluefin');
    assert.equal(deliver(w, mkAsk(2, 'stray', 'bluefin', 'mira', '', 'Write', ASession('s2'), 'NoEdit', 'mira', '')), false);
    assert.ok(w.done.every((d) => d.act !== 'Write'));
    assert.equal(deliver(w, mkAsk(3, 'stray', 'bluefin', 'mira', '', 'Change', ASession('s2'),
      Allow(rule(Member('bluefin', 'sam'), 'Approve', ASession('s2'), Forever)), 'mira', '')), false);
    assert.ok(!w.rules.some((r) => r.may === 'approve' && 'member' in r.who && r.who.member[1] === 'sam'));
    safe(w);
  });

  test('shareIsPersonalTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ASession('s1'), shareS1('Write')));
    signIn(w, 'server', 'sam', 'bluefin');
    assert.equal(askAs(w, 'server', 'sam', 'bluefin', 'Write', ASession('s1')), false);
    assert.ok(w.done.every((d) => d.act !== 'Write'));
    safe(w);
  });

  // not one of task 1.2's stories: the member's proof is hers, not another sign-in on her node
  test('shareNeedsHerSignInTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ASession('s1'), shareS1('Write')));
    join(w, 'stray', 'eve', 'bluefin');
    signIn(w, 'stray', 'sam', 'bluefin');
    assert.equal(deliver(w, mkAsk(1, 'stray', 'bluefin', 'mira', '', 'Write', ASession('s1'), 'NoEdit', 'mira', '')), false);
    assert.ok(w.done.every((d) => d.act !== 'Write'));
    safe(w);
  });

  test('nodesRuleIsForOtherNodesTest', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('orders'), Forever))));
    assert.equal(call(w, 's2', 'orders', 'sam', 'sam'), false);
  });

  test('notAMemberTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    join(w, 'stray', 'eve', 'bluefin', false);
    assert.equal(deliver(w, fakeCall(1, 'stray', 'bluefin', 's1', 'owen', 'notes')), false);
    // a person signed in on it does not make it a member
    signIn(w, 'stray', 'sam', 'bluefin');
    assert.equal(deliver(w, fakeCall(2, 'stray', 'bluefin', 's2', 'sam', 'monitoring')), false);
    assert.ok(w.done.every((d) => d.act !== 'Call'));
    safe(w);
  });

  test('operatorWritesTheRuleTest', () => {
    const w = init();
    assert.equal(maySessionIn(w, 's2', 'mira', 'write'), false);
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ASession('s2'), Allow(rule(Local('mira'), 'Write', ASession('s2'), Forever))));
    const s2 = thingOf(ASession('s2'));
    assert.ok(w.rules.some((r) => sameThing(r.on, s2, factsIn(w, 'server')) && r.may === 'write' && r.by === 'mira'));
    assert.ok(call(w, 's2', 'monitoring', 'mira', 'mira'));
    assert.ok(w.done.some((d) => d.session === 's2' && d.act === 'Call' && d.person === 'sam' && d.speaker === 'mira'));
    safe(w);
  });

  test('grantTest', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), grantOrders));
    assert.ok(call(w, 's2', 'orders', 'sam', 'sam'));
    assert.ok(w.done.some((d) => d.session === 's2' && d.on.tag === 'ATool' && d.on.value === 'orders'));
    assert.equal(isAllowed(w, fakeCall(-1, 'server', 'bluefin', 's5', 'sam', 'orders')), false);
    assert.equal(isAllowed(w, fakeCall(-1, 'laptop', 'bluefin', 's1', 'owen', 'orders')), false);
    assert.equal(isAllowed(w, fakeCall(-1, 'laptop', 'bluefin', 's2', 'sam', 'orders')), false);
    safe(w);
  });

  test('otherOrganisationTest', () => {
    const w = init();
    join(w, 'stray', 'eve', 'harbor');
    assert.ok(accepts('laptop', 'harbor', 'stray', factsIn(w, 'laptop')) && !accepts('laptop', 'bluefin', 'stray', factsIn(w, 'laptop')));
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ATool('notes'), Allow(rule(NodesOf('bluefin'), 'Call', ATool('notes'), Forever))));
    // in Harbor's name: the rule is for Bluefin's nodes
    assert.equal(deliver(w, fakeCall(1, 'stray', 'harbor', 's3', 'owen', 'notes')), false);
    // in Bluefin's name: the stray node is no member of Bluefin
    assert.equal(deliver(w, fakeCall(2, 'stray', 'bluefin', 's1', 'owen', 'notes')), false);
    assert.ok(w.done.every((d) => d.act !== 'Call'));
    // for Harbor's operators: it names one, and cannot prove him
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ATool('notes'), Allow(rule(InGroup('harbor', 'operators'), 'Call', ATool('notes'), Forever))));
    assert.equal(deliver(w, fakeCall(4, 'stray', 'harbor', 's3', 'owen', 'notes')), false);
    assert.ok(w.done.every((d) => d.act !== 'Call'));
    // for Harbor's nodes: served, whatever it says about the owner
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ATool('notes'), Allow(rule(NodesOf('harbor'), 'Call', ATool('notes'), Forever))));
    assert.ok(deliver(w, fakeCall(6, 'stray', 'harbor', 's3', 'owen', 'notes')));
    assert.ok(w.done.some((d) => d.act === 'Call' && d.from === 'stray'));
    safe(w);
  });

  test('wholeNodeRuleTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ANode('laptop'), Allow(rule(bluefinOps, 'See', ANode('laptop'), Forever))));
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ANode('laptop'), Allow(rule(bluefinOps, 'Change', ANode('laptop'), Forever))));
    const see = mkAsk(2, 'server', 'bluefin', 'mira', '', 'See', ANode('laptop'), 'NoEdit', 'mira', '');
    assert.ok(deliver(w, see));
    // seeing a container shows the projects in it that the asker may see, one by one (the model's
    // `perform`; the listing is task 4.4's): Bluefin's operators see caldora, not Harbor's harborsite
    const f = factsIn(w, 'laptop');
    const shown = Projects.filter((p) => within(thingOf(AProject(p)), thingOf(see.on), f) &&
      allowed({ ...askOf(see), on: thingOf(AProject(p)) }, w.rules, f).ok);
    assert.deepEqual(shown, ['caldora']);
    assert.ok(deliver(w, mkAsk(3, 'server', 'bluefin', 'mira', '', 'Change', AProject('caldora'), RemoveTool('notes'), 'mira', '')));
    assert.ok(!w.plugged.caldora.includes('notes'));
    assert.equal(deliver(w, mkAsk(4, 'server', 'bluefin', 'mira', '', 'Change', AProject('harborsite'), AddTool('notes'), 'mira', '')), false);
    assert.deepEqual(w.plugged.harborsite, []);
    safe(w);
  });
});

describe('the check (task 1.2): what the spec adds', () => {
  test('another node\'s thing: the node answers only for its own, whatever its rules say', () => {
    const f = home();
    const rules = [written('slack:* call tool:laptop/notes', 'slack:U0MIRA', 0)];
    assert.equal(allowed(asks('slack:U0MIRA', 'call', 'tool:laptop/notes'), rules, f).ok, false);
    assert.equal(allowed(asks('slack:U0MIRA', 'see', 'node:laptop'), rules, f).ok, false);
    assert.equal(byOf(allowed(asks('slack:U0MIRA', 'see', 'node:server'), rules, f)), 'owner');
  });

  test('a rule on a context covers its projects and their sessions, not the node\'s tools or another organisation\'s projects', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', AContext('laptop', 'bluefin'), Allow(rule(bluefinOps, 'Change', AContext('laptop', 'bluefin'), Forever))));
    const change = (x: ModelThing): boolean => isAllowed(w, mkAsk(-1, 'server', 'bluefin', 'mira', '', 'Change', x, 'NoEdit', 'mira', ''));
    assert.ok(change(AProject('caldora')) && change(ASession('s1')) && change(AContext('laptop', 'bluefin')));
    assert.ok(!change(ATool('notes')) && !change(AProject('harborsite')) && !change(ANode('laptop')));
  });

  test('a rule for the sessions of another node\'s project covers them, not this node\'s project of that name', () => {
    const f = home({ node: 'laptop', peer: (n) => n === 'server', sessionProject: (s) => (s.name === 'thread:9' ? 'shop' : '') });
    const rules = [derived('project:server/shop open project:caldora', 'messaging.accept of caldora')];
    const opens = (from: string, session: string, org?: string): boolean =>
      allowed({ id: 'a', from, org, session: { id: session, project: 'shop' }, act: 'open', on: thing('project:caldora') }, rules, f).ok;
    assert.ok(opens('server', 'a2a:shop:task-1'));
    assert.equal(opens('laptop', 'thread:9'), false);
  });

  test('from another node: a member node of the organisation the ask is made in, or a pinned peer in no organisation\'s name', () => {
    const f = home({ node: 'laptop', peer: (n) => n === 'server' });
    const rules = [derived('nodes:bluefin open project:caldora', 'test'), derived('project:server/shop open project:caldora', 'test'), derived('project:vm/shop open project:caldora', 'test')];
    const ask = (from: string, org?: string): Ask => ({ id: 'a', from, org, session: { id: 'a2a:x', project: 'shop' }, act: 'open', on: thing('project:caldora') });
    assert.ok(allowed(ask('server'), rules, f).ok); // a pinned peer
    assert.equal(allowed(ask('vm'), rules, f).ok, false); // nobody pinned it
    assert.equal(allowed(ask('server', 'bluefin'), rules, f).ok, false); // in Bluefin's name: nobody signed in on it
  });

  test('a share with a member of one organisation reaches nothing of another organisation\'s', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ASession('s3'), Allow(rule(Member('bluefin', 'mira'), 'Watch', ASession('s3'), Forever))));
    assert.equal(isAllowed(w, mkAsk(-1, 'server', 'bluefin', 'mira', '', 'Watch', ASession('s3'), 'NoEdit', 'mira', '')), false);
    assert.ok(isAllowed(w, mkAsk(-1, 'server', 'bluefin', 'mira', '', 'Watch', ASession('s1'), 'NoEdit', 'mira', '')));
  });

  test('everyone a surface admits: `slack:*`, `slack:T0HARB/*`, `mcp:group:support`', () => {
    const f = home();
    const covered = (who: string, person: string): boolean =>
      allowed(asks(person, 'open', 'project:shop'), [written(`${who} open project:shop`, 'slack:U0MIRA', 0)], f).ok;
    assert.ok(covered('slack:*', 'slack:U0SAM'));
    assert.ok(!covered('slack:*', 'slack:T0HARB/U0SAM') && !covered('slack:*', 'teams:sam') && !covered('slack:*', 'mcp:sam@bluefin.example'));
    assert.ok(covered('slack:T0HARB/*', 'slack:T0HARB/U0SAM'));
    assert.ok(!covered('slack:T0HARB/*', 'slack:U0SAM') && !covered('slack:T0HARB/*', 'slack:T0OTHER/U0SAM'));
    assert.ok(covered('mcp:group:support', 'mcp:mira@bluefin.example'));
    assert.ok(!covered('mcp:group:support', 'mcp:sam@bluefin.example') && !covered('mcp:group:support', 'slack:U0SAM'));
    assert.ok(covered('mcp:mira@bluefin.example', 'mcp:mira@bluefin.example') && !covered('slack:U0SAM', 'slack:U0SAMUEL'));
  });

  test('an open workspace: whoever may drive opens and writes in the conversations, as today', () => {
    const rules = [derived('slack:* open project:shop', 'teamAccess: open'), derived('slack:* write project:shop', 'teamAccess: open')];
    const f = home();
    assert.equal(byOf(allowed(asks('slack:U0SAM', 'open', 'project:shop'), rules, f)), 'slack:* open project:shop');
    assert.equal(byOf(allowed(asks('slack:U0SAM', 'write', `session:${OWEN_THREAD}`, { conversation: OWEN_THREAD }), rules, f)), 'slack:* write project:shop');
  });

  test('somebody\'s direct-message session: a derived write counts only in its own conversation; a written rule reaches it', () => {
    const rules = [derived('slack:* write project:shop', 'teamAccess: open')];
    const f = home();
    const sam = (conversation?: string): Ask => asks('slack:U0SAM', 'write', `session:${OWEN_DM}`, { conversation });
    assert.equal(allowed(sam(SAM_THREAD), rules, f).ok, false);
    assert.equal(allowed(sam(), rules, f).ok, false);
    assert.equal(byOf(allowed(asks('slack:U0OWEN', 'write', `session:${OWEN_DM}`, { conversation: SAM_THREAD }), rules, f)), 'owner');
    const share = written(`slack:U0SAM write session:${OWEN_DM}`, 'slack:U0OWEN');
    assert.equal(byOf(allowed(sam(SAM_THREAD), [...rules, share], f)), `slack:U0SAM write session:${OWEN_DM}`);
  });

  test('a node\'s operator and somebody\'s session: she writes the rule first, there and only there', () => {
    const f = home();
    let rules: Rule[] = [derived('slack:* open project:shop', 'teamAccess: open')]; // `slack:* write project:shop` revoked
    const reply = asks('slack:U0MIRA', 'write', `session:${SAM_THREAD}`, { conversation: SAM_THREAD });
    assert.equal(allowed(reply, rules, f).ok, false); // operatorNeedsTheRuleTest
    const allow: Ask = asks('slack:U0MIRA', 'change', `session:${SAM_THREAD}`, { edit: { allow: text(`slack:U0MIRA write session:${SAM_THREAD}`) } });
    assert.equal(byOf(allowed(allow, rules, f)), 'operator');
    assert.ok(fits(allow, rules, f));
    rules = [...rules, stamp(text(`slack:U0MIRA write session:${SAM_THREAD}`), allow, f)];
    assert.equal(rules[1].by, 'slack:U0MIRA');
    assert.equal(byOf(allowed(reply, rules, f)), `slack:U0MIRA write session:${SAM_THREAD}`); // operatorWritesTheRuleTest
    // the command line is one of the node's operators; Sam is not, and a node's operator is nobody special from afar
    assert.equal(byOf(allowed(asks('cli', 'change', `session:${SAM_THREAD}`), [], f)), 'operator');
    assert.equal(byOf(allowed(asks('cli', 'change', 'tool:sources'), [], f)), 'owner');
    assert.equal(allowed(asks('slack:U0SAM', 'change', `session:${OWEN_THREAD}`), [], f).ok, false);
    assert.equal(allowed(asks('slack:U0MIRA', 'change', `session:${SAM_THREAD}`, { from: 'laptop' }), [], f).ok, false);
  });

  test('nobody owns nothing, even where the operator list says yes to anybody', () => {
    // an installation that names no operator: `isOperatorNow` says yes to every person, '' included
    const f = home({ operator: () => true });
    const routine = (act: Ask['act'], on: string): Ask =>
      ({ id: 'r', from: 'server', session: { id: ROUTINE, project: 'shop' }, act, on: thing(on), speaker: '' });
    assert.equal(allowed(routine('call', 'tool:sources'), [], f).ok, false); // owns
    assert.equal(allowed(routine('change', 'project:shop'), [], f).ok, false); // the operator's change
    assert.equal(allowed(routine('see', 'node'), [], f).ok, false);
    assert.equal(byOf(allowed(asks('slack:U0SAM', 'change', 'project:shop'), [], f)), 'owner');
  });

  test('an ended rule does not count', () => {
    const r = written(`session:${SAM_THREAD} call tool:sources until 16:00`, 'slack:U0MIRA');
    const call16 = (now: number): boolean =>
      allowed({ ...asks('slack:U0SAM', 'call', 'tool:sources'), session: { id: SAM_THREAD, project: 'shop' } }, [r], home({ now })).ok;
    assert.ok(call16(T0 + 119 * MIN));
    assert.equal(call16(T0 + 120 * MIN), false);
    assert.equal(call16(T0 + 121 * MIN), false);
  });

  test('a rule not yet in force does not count', () => {
    const r = written(`session:${SAM_THREAD} call tool:sources`, 'slack:U0MIRA', T0 + MIN);
    const callAt = (now: number): boolean =>
      allowed({ ...asks('slack:U0SAM', 'call', 'tool:sources'), session: { id: SAM_THREAD, project: 'shop' } }, [r], home({ now })).ok;
    assert.equal(callAt(T0), false);
    assert.ok(callAt(T0 + MIN));
  });
});

// ── 1.3 what a change may ask for ────────────────────────────────────────────────────────────────

describe('writing a rule (task 1.3): the model\'s stories', () => {
  test('noSelfGrantTest', () => {
    assert.equal(askAs(init(), 'server', 'sam', '', 'Change', ATool('orders'), grantOrders), false);
  });
  test('ruleAboutAnotherThingTest', () => {
    assert.equal(askAs(init(), 'server', 'sam', '', 'Change', ASession('s2'), grantOrders), false);
  });
  test('ruleNeedsItsOrganisationTest', () => {
    assert.equal(askAs(init(), 'vm', 'owen', '', 'Change', AProject('clientsite'), Allow(rule(bluefinOps, 'Change', AProject('clientsite'), Forever))), false);
  });
  test('ruleOnAContextNeedsItTest', () => {
    assert.equal(askAs(init(), 'vm', 'owen', '', 'Change', AContext('vm', 'bluefin'), Allow(rule(Local('sam'), 'See', AContext('vm', 'bluefin'), Forever))), false);
  });
  test('ruleForAContextNeedsItTest', () => {
    assert.equal(askAs(init(), 'vm', 'owen', '', 'Change', AProject('clientsite'),
      Allow(rule(From(AContext('server', 'bluefin')), 'Open', AProject('clientsite'), Forever))), false);
  });
  test('grantTooLongTest', () => {
    assert.equal(askAs(init(), 'server', 'mira', '', 'Change', ATool('orders'), Allow(rule(From(ASession('s2')), 'Call', ATool('orders'), Forever))), false);
  });
  test('grantRevokedTest', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), grantOrders));
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), Revoke(rule(From(ASession('s2')), 'Call', ATool('orders'), 2))));
    assert.equal(call(w, 's2', 'orders', 'sam', 'sam'), false);
  });
  test('endlessRuleOnlyForOwnRoutineTest', () => {
    assert.equal(askAs(init(), 'laptop', 'owen', '', 'Change', ATool('notes'), Allow(rule(From(ASession('s7')), 'Call', ATool('notes'), Forever))), false);
  });
  test('a routine\'s rule without an end', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), Allow(rule(From(ASession('s7')), 'Call', ATool('orders'), Forever))));
    assert.equal(w.rules.at(-1)?.until, undefined);
    safe(w);
  });
  test('a revoke of no rule, or of a rule about another thing', () => {
    const w = init();
    assert.equal(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), Revoke(rule(From(ASession('s5')), 'Call', ATool('orders'), 2))), false);
    assert.equal(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), Revoke(shopMonitoring)), false);
    assert.deepEqual(w.done, []);
  });
  test('a rule that has ended already', () => {
    assert.equal(askAs(init(), 'server', 'mira', '', 'Change', ATool('orders'), Allow(rule(From(ASession('s2')), 'Call', ATool('orders'), 0))), false);
  });
  test('an edit rides only on a change, and a change carries one', () => {
    const f = factsOf(init(), 'laptop', { caldora: true });
    const edits: ModelEdit[] = [openNotes, Revoke(rule(InGroup('harbor', 'operators'), 'See', AContext('laptop', 'harbor'), Forever)),
      AddTool('orders'), RemoveTool('notes'), 'UndoLast'];
    for (const e of edits) {
      const on = typeof e !== 'string' && (e.tag === 'Allow' || e.tag === 'Revoke') ? e.value.on : AProject('caldora');
      const j = mkAsk(0, 'laptop', '', 'owen', '', 'See', on, e, 'owen', '');
      assert.equal(fits(askOf(j), init().rules, f), false, JSON.stringify(e));
    }
    assert.equal(fits(askOf(mkAsk(0, 'laptop', '', 'owen', '', 'Change', AProject('caldora'), 'NoEdit', 'owen', '')), [], f), false);
    assert.ok(fits(askOf(mkAsk(0, 'laptop', '', 'owen', '', 'See', AProject('caldora'), 'NoEdit', 'owen', '')), [], f));
  });
});

describe('writing a rule (task 1.3): tool edits, as the model\'s stories have them', () => {
  test('writeAndUndoTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ATool('notes'), openNotes));
    assert.ok(chat(w, 'server', 'sam', 'mira', AProject('shop'), AddTool('notes')));
    assert.ok(w.plugged.shop.includes('notes'));
    assert.ok(chat(w, 'server', 'sam', 'mira', AProject('shop'), 'UndoLast'));
    assert.deepEqual(w.plugged.shop, ['monitoring', 'orders']);
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', AProject('caldora'), RemoveTool('notes')));
    assert.deepEqual(w.plugged.caldora, ['monitoring']);
    safe(w);
  });
  test('addNeedsAnOpenToolTest', () => {
    assert.equal(chat(init(), 'server', 'sam', 'mira', AProject('shop'), AddTool('notes')), false);
  });
  test('addNeedsARuleForItsNodeTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ATool('notes'), Allow(rule(From(AProject('caldora')), 'Call', ATool('notes'), Forever))));
    assert.equal(askAs(w, 'server', 'mira', '', 'Change', AProject('shop'), AddTool('notes')), false);
  });
  test('nodeWideRuleOpensItsToolsTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ANode('laptop'), Allow(rule(NodesOf('bluefin'), 'Call', ANode('laptop'), Forever))));
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', AProject('shop'), AddTool('notes')));
    assert.ok(w.plugged.shop.includes('notes'));
    safe(w);
  });
  test('addNeedsAnApplierTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ATool('notes'), openNotes));
    assert.equal(chat(w, 'server', 'sam', 'sam', AProject('shop'), AddTool('notes')), false);
  });
  test('newMachineTest', () => {
    const w = init();
    join(w, 'vm', 'owen', 'bluefin');
    assert.ok(accepts('server', 'bluefin', 'vm', factsIn(w, 'server')) && accepts('laptop', 'bluefin', 'vm', factsIn(w, 'laptop')));
    assert.ok(asksAgent(w, 's4', 'shop', 'owen'));
    assert.ok(w.done.some((d) => d.session === 's4' && d.act === 'Open' && d.from !== d.to));
    assert.ok(askAs(w, 'vm', 'owen', '', 'Change', AProject('clientsite'), AddTool('monitoring')));
    // the node is in; the tool is open to Bluefin's staff, so its person signs in too
    assert.equal(call(w, 's4', 'monitoring', 'owen', 'owen'), false);
    signIn(w, 'vm', 'owen', 'bluefin');
    assert.ok(call(w, 's4', 'monitoring', 'owen', 'owen'));
    assert.ok(w.done.some((d) => d.session === 's4' && d.on.tag === 'ATool' && d.on.value === 'monitoring' && d.person === 'owen' && d.from !== d.to));
    safe(w);
  });
  test('a tool of a node that does not accept the project\'s node', () => {
    assert.equal(askAs(init(), 'vm', 'owen', '', 'Change', AProject('clientsite'), AddTool('monitoring')), false);
  });
  test('a tool of the project\'s own node needs no rule', () => {
    assert.ok(askAs(init(), 'laptop', 'owen', '', 'Change', AProject('harborsite'), AddTool('notes')));
  });
  test('only a call rule in force opens a tool', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ATool('notes'), Allow(rule(bluefinAll, 'See', ATool('notes'), Forever))));
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ATool('notes'), Allow(rule(bluefinAll, 'Call', ATool('notes'), 1))));
    tick(w);
    assert.equal(askAs(w, 'server', 'mira', '', 'Change', AProject('shop'), AddTool('notes')), false);
  });
  test('a tool is plugged into a project only', () => {
    assert.equal(askAs(init(), 'laptop', 'owen', '', 'Change', ANode('laptop'), AddTool('notes')), false);
  });
  test('a tool plugged in is not added again; one not plugged in is not removed; nothing to undo', () => {
    const w = init();
    assert.equal(askAs(w, 'laptop', 'owen', '', 'Change', AProject('caldora'), AddTool('notes')), false);
    assert.equal(askAs(w, 'laptop', 'owen', '', 'Change', AProject('caldora'), RemoveTool('orders')), false);
    assert.equal(askAs(w, 'laptop', 'owen', '', 'Change', AProject('caldora'), 'UndoLast'), false);
  });
});

describe('writing a rule (task 1.3): what the spec adds', () => {
  const allowAsk = (r: RuleText, person = 'slack:U0MIRA'): Ask =>
    ({ id: 'a1', from: 'server', person, act: 'change', on: r.on, speaker: person, edit: { allow: r } });
  test('an end is a moment: a rule whose end is no finite number fits nowhere, whatever path the ask came by', () => {
    const f = home();
    const r = text('slack:U0MIRA watch project:shop for 2h');
    assert.ok(fits(allowAsk(r), [], f));
    for (const until of [Number.POSITIVE_INFINITY, Number.NaN]) assert.equal(fits(allowAsk({ ...r, until }), [], f), false, String(until));
    // the text form reads any count of digits: four hundred of them are no finite number of hours, and fit nowhere
    assert.equal(fits(allowAsk(text(`slack:U0MIRA watch project:shop for ${'9'.repeat(400)}h`)), [], f), false);
  });
  test('thirty minutes: a rule for one session without an end lasts 30 minutes, and only that session gets it', () => {
    const f = home();
    const r = withDefaultEnd(text(`session:${SAM_THREAD} call tool:sources`), f);
    assert.equal(r.until, T0 + 30 * MIN);
    assert.ok(allowed(allowAsk(r), [], f).ok && fits(allowAsk(r), [], f));
    const rules = [stamp(r, allowAsk(r), f)];
    const sessionCalls = (id: string, person: string, now: number): boolean =>
      allowed({ ...asks(person, 'call', 'tool:sources'), session: { id, project: 'shop' } }, rules, home({ now })).ok;
    assert.ok(sessionCalls(SAM_THREAD, 'slack:U0SAM', T0 + 29 * MIN));
    assert.equal(sessionCalls(OWEN_THREAD, 'slack:U0OWEN', T0 + 29 * MIN), false);
    assert.equal(sessionCalls(SAM_THREAD, 'slack:U0SAM', T0 + 30 * MIN), false);
  });
  test('too long: a rule for one session ends within four hours', () => {
    const f = home();
    assert.ok(fits(allowAsk(text(`session:${SAM_THREAD} call tool:sources for 4h`)), [], f));
    assert.equal(fits(allowAsk(text(`session:${SAM_THREAD} call tool:sources for 6h`)), [], f), false);
  });
  test('a routine\'s rule without an end, on its own node only', () => {
    const f = home();
    const own = withDefaultEnd(text(`session:${ROUTINE} call tool:sources`), f);
    assert.equal(own.until, undefined);
    assert.ok(fits(allowAsk(own), [], f));
    assert.ok(allowed({ id: 'r', from: 'server', session: { id: ROUTINE, project: 'shop' }, act: 'call', on: thing('tool:sources') },
      [stamp(own, allowAsk(own), f)], f).ok);
    // another node's routine (endlessRuleOnlyForOwnRoutineTest): it counts as owned, so no rule without
    // an end and none past four hours; written without an end it lasts 30 minutes, as the requirement says
    assert.equal(fits(allowAsk(text(`session:laptop/${ROUTINE} call tool:sources`)), [], f), false);
    assert.equal(fits(allowAsk(text(`session:laptop/${ROUTINE} call tool:sources for 6h`)), [], f), false);
    assert.ok(fits(allowAsk(text(`session:laptop/${ROUTINE} call tool:sources for 4h`)), [], f));
    assert.equal(withDefaultEnd(text(`session:laptop/${ROUTINE} call tool:sources`), f).until, T0 + 30 * MIN);
  });
  test('a rule for the sessions of a project, a context or a node needs no end', () => {
    const f = home({ holds: (o) => o === 'bluefin' });
    for (const s of ['project:shop call tool:sources', 'context:bluefin open project:shop', 'node:laptop call tool:sources']) {
      const r = text(s);
      assert.equal(withDefaultEnd(r, f).until, undefined, s);
      assert.ok(fits(allowAsk(r), [], f), s);
    }
  });
  test('an organisation the node does not hold', () => {
    const f = home({ holds: (o) => o === 'bluefin' });
    assert.equal(fits(allowAsk(text('kestrel:group:operators see project:shop')), [], f), false);
    assert.equal(fits(allowAsk(text('slack:U0SAM see context:kestrel')), [], f), false);
    assert.equal(fits(allowAsk(text('context:kestrel open project:shop')), [], f), false);
    assert.ok(fits(allowAsk(text('bluefin:group:operators see project:shop')), [], f));
  });
  test('the node stamps a rule; what the ask says of it does not count', () => {
    const f = home();
    const forged: Rule = { ...written('slack:U0SAM watch project:shop', 'slack:U0EVE', 0), source: 'forged' };
    const r = stamp(forged, asks('slack:U0MIRA', 'change', 'project:shop'), f);
    assert.deepEqual([r.by, r.since, r.source], ['slack:U0MIRA', T0, undefined]);
  });
});

// ── 1.4 before a session asks ────────────────────────────────────────────────────────────────────

describe("a project's memory stays in its organisation (shared-tools D19): what the spec adds", () => {
  // `laptop` holds Bluefin's `caldora`, Harbor's `harborsite` and `ops`, a project of no organisation; `server` is a
  // member node of Bluefin where Owen is signed in. The model has no thing a tool belongs to: these are the clauses
  // of `reaches` and `available` marked "not in the model".
  const ORG: Record<string, string> = { caldora: 'bluefin', harborsite: 'harbor' };
  const AT: Record<string, string> = { c1: 'caldora', o1: 'ops', x1: 'tools' };
  const f = home({
    node: 'laptop', nodes: ['laptop', 'server'],
    sessionProject: (s) => AT[s.name] ?? '',
    owner: () => 'slack:U0SAM',
    projectOrg: (p) => ORG[p.name] ?? '',
    holds: (o) => o === 'bluefin' || o === 'harbor',
    member: (b, o, n) => b === 'laptop' && o === 'bluefin' && n === 'server',
    validSignIns: (b, o, n) => (b === 'laptop' && o === 'bluefin' && n === 'server' ? [{ person: 'owen@bluefin.example', groups: ['staff'] }] : []),
    plugged: () => new Set(),
    peer: () => false,
  });
  const memory = (slug: string): Thing => ({ kind: 'tool', name: `memory-${slug}` });
  const owen = (on: Thing): Ask => ({ id: 'a1', from: 'server', org: 'bluefin', person: 'owen@bluefin.example', act: 'call', on });
  const session = (id: string, on: Thing, from = 'laptop'): Ask =>
    ({ id: 'a2', from, act: 'call', on, session: { id, project: AT[id] }, ...(from === 'laptop' ? {} : { org: '' }) });

  test("Scenario: Harbor's memory beside a Bluefin project (the check's part) — a call of `memory-harborsite` in Bluefin's name is refused, `memory-caldora`'s is not", () => {
    const rules = [written('bluefin:group:staff call node', 'cli')];
    assert.equal(allowed(owen(memory('harborsite')), rules, f).ok, false);
    assert.equal(allowed(owen(memory('caldora')), rules, f).ok, true);
    // a tool that is nobody's memory is the node's, as before
    assert.equal(allowed(owen({ kind: 'tool', name: 'notes' }), rules, f).ok, true);
  });
  test("a session of Bluefin's project is not let into Harbor's memory, whatever rule is written for it", () => {
    const rules = [written('project:caldora call tool:memory-harborsite', 'cli'), written('project:caldora call node', 'cli')];
    assert.equal(allowed(session('c1', memory('harborsite')), rules, f).ok, false);
    assert.equal(allowed(session('c1', memory('caldora')), rules, f).ok, true);
  });
  test("Scenario: The neighbour's memory (the check's part) — `ops`, a project of no organisation, reads caldora's memory once a rule says so", () => {
    assert.equal(allowed(session('o1', memory('caldora')), [], f).ok, false);
    assert.equal(allowed(session('o1', memory('caldora')), [written('project:ops call tool:memory-caldora', 'cli')], f).ok, true);
  });
  test('a session of another node that speaks in no organisation\'s name does not reach an organisation\'s memory', () => {
    // `server` as a paired installation of today: its asks are made in no organisation
    const paired = { ...f, peer: (n: string) => n === 'server' };
    const r: Rule = { who: { from: { kind: 'project', name: 'tools', node: 'server' } }, may: 'call', on: memory('caldora'), since: 0, by: 'cli' };
    assert.equal(allowed(session('x1', memory('caldora'), 'server'), [r], paired).ok, false);
    // the same rule on the memory of a project of no organisation is an ordinary rule on a tool
    assert.equal(allowed(session('x1', memory('ops'), 'server'), [{ ...r, on: memory('ops') }], paired).ok, true);
  });
  test('a rule on a context opens no memory: a memory is no part of its project\'s context', () => {
    assert.equal(allowed(owen(memory('caldora')), [written('bluefin:group:staff call context:bluefin', 'cli')], f).ok, false);
  });
  test('plugging: a memory fits a project of its own organisation or of none, never another organisation\'s', () => {
    const plug = (project: string, slug: string): Ask =>
      ({ id: 'a3', from: 'laptop', person: 'cli', act: 'change', on: { kind: 'project', name: project }, edit: { addTool: memory(slug) } });
    assert.equal(fits(plug('caldora', 'harborsite'), [], f), false);
    assert.equal(fits(plug('harborsite', 'caldora'), [], f), false);
    assert.equal(fits(plug('ops', 'caldora'), [], f), true);
    assert.equal(fits(plug('caldora', 'ops'), [], f), true);
    assert.equal(fits(plug('caldora', 'caldora'), [], f), true);
  });
});

describe("the node's own organisation (own-organisation): a pinned peer's ask reaches its things as things of none", () => {
  // `vm` switched over: its own organisation is `harbor`, so `notes`, which names none, is Harbor's at run time; `ops`
  // names Bluefin. `laptop` is pinned, in no organisation with vm; `server` is a member node of Bluefin.
  const ORG: Record<string, string> = { notes: 'harbor', ops: 'bluefin' };
  const f = home({
    node: 'vm', nodes: ['vm', 'laptop', 'server'], ownOrg: 'harbor',
    projectOrg: (p) => (p.node === undefined || p.node === 'vm' ? (ORG[p.name] ?? '') : ''),
    holds: (o) => o === 'bluefin' || o === 'harbor',
    member: (b, o, n) => b === 'vm' && o === 'bluefin' && n === 'server',
    peer: (n) => n === 'laptop',
  });
  const fromLaptop = derived('project:laptop/nora open project:notes', 'registry: messaging.accept of notes (laptop/nora)');
  const ask = (from: string, on: string, org?: string): Ask => ({ id: 'a', from, ...(org ? { org } : {}), session: { id: 'a2a:x', project: 'nora' }, act: 'open', on: thing(on) });

  test('Scenario: A pinned peer after a switch-over — the rule derived from notes\'s accept list still covers laptop\'s asks about notes', () => {
    assert.ok(allowed(ask('laptop', 'project:notes'), [fromLaptop], f).ok);
    // as before the switch, when notes was of none
    assert.ok(allowed(ask('laptop', 'project:notes'), [fromLaptop], { ...f, ownOrg: '', projectOrg: () => '' }).ok);
    // and its memory, plugged in for laptop's sessions, as a tool of none
    const memory = { who: { from: { kind: 'project', name: 'nora', node: 'laptop' } }, may: 'call', on: thing('tool:memory-notes'), since: 0, by: 'cli' } as Rule;
    assert.ok(allowed({ id: 'm', from: 'laptop', session: { id: 'a2a:x', project: 'nora' }, act: 'call', on: thing('tool:memory-notes') }, [memory], f).ok);
  });
  test("a pinned peer's ask reaches no other organisation's things for it: Bluefin's `ops` stays closed to it", () => {
    const r = derived('project:laptop/nora open project:ops', 'test');
    assert.equal(allowed(ask('laptop', 'project:ops'), [r], f).ok, false);
  });
  test("a member node's ask in Bluefin's name does not reach the own organisation's things: `nodes:bluefin open node` opens notes to nobody of Bluefin", () => {
    const r = written('nodes:bluefin open node', 'cli');
    assert.equal(allowed(ask('server', 'project:notes', 'bluefin'), [r], f).ok, false);
    assert.ok(allowed(ask('server', 'project:ops', 'bluefin'), [r], f).ok);
    // Harbor's word reaches notes once vm admits a node of Harbor: here `nodes:harbor`, from a member of Harbor
    const harbor = { ...f, member: (b: string, o: string, n: string) => b === 'vm' && o === 'harbor' && n === 'server' };
    assert.ok(allowed(ask('server', 'project:notes', 'harbor'), [written('nodes:harbor open context:harbor', 'cli')], harbor).ok);
  });
  test('a session of this node of a project without the field speaks in the own organisation: it reaches the own context, not a project of another', () => {
    const at = { ...f, sessionProject: (s: Thing) => (s.name === 'n1' ? 'notes' : s.name === 'o1' ? 'ops' : '') };
    const local = (id: string, on: string): Ask => ({ id: 'l', from: 'vm', session: { id, project: '' }, act: 'open', on: thing(on) });
    assert.ok(allowed(local('n1', 'project:notes'), [written('project:notes open context:harbor', 'cli')], at).ok);
    assert.equal(allowed(local('o1', 'project:notes'), [written('project:ops open project:notes', 'cli')], at).ok, false, 'a `from` rule between a project with the field and one without reaches no more');
  });
});

describe('before a session asks (task 1.4): the model\'s stories', () => {
  test('notPluggedInTest', () => {
    const w = init();
    assert.equal(call(w, 's1', 'orders', 'owen', 'owen'), false);
    // refused by the session's own node, without asking the tool's: there Owen owns s1 and may approve for it
    const before = (t: string): boolean =>
      beforeAsking(askOf(mkAsk(0, 'laptop', 'bluefin', 'owen', 's1', 'Call', ATool(t), 'NoEdit', 'owen', 'owen')), w.rules, factsIn(w, 'laptop'));
    assert.equal(before('orders'), false);
    assert.ok(before('monitoring'));
  });
  test('unshareTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ASession('s1'), shareS1('Write')));
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ASession('s1'), Revoke(rule(Member('bluefin', 'mira'), 'Write', ASession('s1'), Forever))));
    assert.equal(call(w, 's1', 'monitoring', 'mira', 'mira'), false);
  });
  test('watchIsNotWriteTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ASession('s1'), shareS1('Watch')));
    assert.equal(call(w, 's1', 'monitoring', 'mira', 'mira'), false);
  });
  // not one of task 1.4's stories: a colleague on another node, whom the owner lets write, makes the session ask
  test('sharedSessionTest', () => {
    const w = init();
    assert.ok(askAs(w, 'laptop', 'owen', '', 'Change', ASession('s1'), shareS1('Write')));
    assert.ok(askAs(w, 'server', 'mira', 'bluefin', 'Write', ASession('s1')));
    assert.ok(w.done.some((d) => d.from !== d.to && d.act === 'Write' && d.person === 'mira'));
    assert.ok(call(w, 's1', 'monitoring', 'mira', 'mira'));
    assert.ok(w.done.filter((d) => d.act === 'Call').every((d) => d.person === 'owen' && d.speaker === 'mira'));
    safe(w);
  });
  test('operatorJoinsTest', () => {
    const w = operatorJoined();
    assert.ok(call(w, 's2', 'monitoring', 'mira', 'mira'));
    assert.ok(w.done.filter((d) => d.act === 'Call').every((d) => d.person === 'sam' && d.speaker === 'mira'));
    safe(w);
  });
  test('operatorJoinsNoRightsTest', () => {
    assert.equal(call(operatorJoined(), 's2', 'orders', 'mira', 'mira'), false);
  });
  test('operatorNeedsTheRuleTest', () => {
    assert.equal(call(init(), 's2', 'monitoring', 'mira', 'mira'), false);
  });
  test('pluggedIsNotAllowedTest', () => {
    assert.equal(call(init(), 's6', 'notes', 'sam', 'sam'), false);
  });
  test('ownerRightsOnlyTest', () => {
    assert.equal(call(init(), 's2', 'orders', 'sam', 'sam'), false);
  });
  test('routineTest', () => {
    const w = init();
    assert.ok(call(w, 's7', 'monitoring', '', ''));
    assert.ok(w.done.some((d) => d.session === 's7' && d.person === '' && d.speaker === ''));
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), Allow(rule(From(ASession('s7')), 'Call', ATool('orders'), Forever))));
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ASession('s7'), Allow(rule(Local('mira'), 'Approve', ASession('s7'), Forever))));
    assert.ok(call(w, 's7', 'orders', '', 'mira'));
    assert.ok(w.done.some((d) => d.session === 's7' && d.on.tag === 'ATool' && d.on.value === 'orders' && d.approver === 'mira'));
    safe(w);
  });
  test('routineIsNobodyTest', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('monitoring'), Revoke(shopMonitoring)));
    assert.equal(call(w, 's7', 'monitoring', '', ''), false);
  });
  test('noSpeakerOnlyInARoutineTest', () => {
    assert.equal(call(init(), 's2', 'monitoring', '', ''), false);
  });
  test('approvalNeedsARightTest', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), grantOrders));
    assert.equal(call(w, 's2', 'orders', 'sam', 'owen'), false);
  });
  test('neighbourCannotApproveTest', () => {
    assert.equal(borrow(init(), 's2', 's5', 'orders', 'sam'), false);
  });
  test('sandboxNeighbourTest', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('monitoring'), Revoke(shopMonitoring)));
    // ACCEPTED RISK (R3): the borrowed call is not risky, so it passes with the other owner's rights
    assert.ok(borrow(w, 's2', 's5', 'monitoring', 'sam'));
    assert.ok(w.done.some((d) => d.session === 's5' && d.speaker === 'sam' && d.person === 'mira'));
    // not(onlySpeakersCause): the one who caused it may not write into that session
    assert.equal(maySessionIn(w, 's5', 'sam', 'write'), false);
  });
});

describe('before a session asks (task 1.4): what the spec adds', () => {
  test('a neighbour who may write into the session but not approve for it presses Approve', () => {
    const w = init();
    assert.ok(askAs(w, 'server', 'mira', '', 'Change', ATool('orders'), grantOrders));
    assert.ok(askAs(w, 'server', 'sam', '', 'Change', ASession('s2'), Allow(rule(Local('mira'), 'Write', ASession('s2'), Forever))));
    assert.ok(maySessionIn(w, 's2', 'mira', 'write'));
    assert.equal(call(w, 's2', 'orders', 'sam', 'mira'), false);
    assert.ok(call(w, 's2', 'orders', 'sam', 'sam'));
    safe(w);
  });
  test('a speaker who may reply in the thread may still make its session ask, as today', () => {
    const rules = [derived('slack:* write project:shop', 'teamAccess: open'), derived('project:shop call tool:sources', 'registry: sources')];
    const turn = (speaker: string, session = SAM_THREAD): Ask =>
      ({ id: 'c', from: 'server', person: SESSIONS[session].owner, session: { id: session, project: 'shop' }, act: 'call', on: thing('tool:sources'), speaker });
    assert.ok(beforeAsking(turn('slack:U0OWEN'), rules, home()));
    assert.equal(beforeAsking(turn('slack:U0OWEN'), rules.slice(1), home()), false);
    assert.equal(beforeAsking(turn(''), rules, home()), false);
    assert.ok(beforeAsking(turn('', ROUTINE), rules, home()));
    assert.equal(beforeAsking({ ...turn('slack:U0SAM'), on: thing('tool:monitoring') }, rules, home()), false);
  });
  test('a risky call waits for somebody who may approve for the session; a tool\'s own hint does not count', () => {
    const f = home({ risky: (t) => t.name === 'orders', plugged: () => new Set(['orders']) });
    const ask = (approver: string): Ask =>
      ({ id: 'c', from: 'server', session: { id: ROUTINE, project: 'shop' }, act: 'call', on: thing('tool:orders'), speaker: '', approver });
    const approve = written(`slack:U0MIRA approve session:${ROUTINE}`, 'slack:U0MIRA');
    assert.equal(beforeAsking(ask('slack:U0MIRA'), [], f), false);
    assert.ok(beforeAsking(ask('slack:U0MIRA'), [approve], f));
    assert.equal(beforeAsking(ask('slack:U0SAM'), [approve], f), false);
    assert.equal(beforeAsking(ask(''), [approve], f), false);
  });
});
