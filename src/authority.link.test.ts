// What the link between nodes and a session's call of another node's tool need of the node's authority
// (src/authority.ts): the check without its record line, the record line by itself, the authority as ONE ask from
// another node sees it (`proving`), and what the session's node checks before a session asks another node
// (`sessionAsk`). Over scratch installations shaped like the model's `server` (it holds the tool) and `laptop` (it
// runs the session).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority, type Authority, type AuthorityDeps, type Organisations } from './authority.js';
import type { Proven } from './org/proof.js';
import { parseRegistry } from './projects.js';
import type { RecordLine } from './record.js';
import { rulesAtBoot, type NodeSettings } from './ruletable.js';
import { parseRule, type Ask, type RuleText } from './rules.js';
import { Store } from './state.js';

const T0 = Date.parse('2031-03-02T10:00:00Z');
const OWEN = 'owen@bluefin.example';
const MIRA = 'mira@bluefin.example';

type Providers = Pick<AuthorityDeps, 'organisations' | 'link' | 'remote'>;

/** A node with RULES=1: its registry, its state.json, and the organisations it holds (no member node and no sign-in of another node known). */
function nodeOf(name: string, registry: unknown, state: Record<string, unknown> = {}, providers: Providers = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-authority-link-'));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, ...state }));
  const reg = parseRegistry(JSON.stringify(registry), join(dir, 'registry.json'), { RULES: '1' });
  const settings: NodeSettings = { installation: name, surfaces: [{ name: 'web', home: 'local', operators: (u) => u === 'mira' }], operatorControls: false, contexts: [{ org: 'bluefin', operators: 'operators' }] };
  const store = new Store(join(dir, 'state.json'));
  const rules = rulesAtBoot(true, store, settings, { AVEN_DIR: dir })!;
  const organisations: Organisations = {
    holds: (o) => o === 'bluefin',
    member: () => false,
    validSignIns: () => [],
    projectOrg: (p) => (p.node === undefined || p.node === name ? (reg.projects.find((x) => x.slug === p.name)?.organisation ?? '') : ''),
  };
  const authority = createAuthority({ settings, registry: () => reg, state: store, journal: rules.journal, record: rules.record, clock: () => T0, tz: 'UTC', organisations, ...providers });
  const lines = (): RecordLine[] => {
    const d = join(dir, 'record');
    return existsSync(d) ? readdirSync(d).sort().flatMap((f) => readFileSync(join(d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecordLine)) : [];
  };
  /** The node's operator writes a rule in its own chat. */
  const allow = (text: string): void => {
    const r = parseRule(text, T0, 'UTC') as RuleText;
    assert.ok(!('error' in r), text);
    const done = authority.change({ id: `w-${text}`, from: name, person: 'web:mira', speaker: 'web:mira', act: 'change', on: r.on, edit: { allow: r } }, 'chat');
    assert.equal(done.ok, true, done.ok ? '' : done.why);
  };
  return { authority, lines, allow };
}

const SERVER = {
  tools: [{ name: 'monitoring', url: 'https://monitoring.bluefin.example/mcp' }, { name: 'orders', url: 'https://orders.bluefin.example/mcp', risky: true }],
  projects: [{ slug: 'shop', repos: ['bluefin/shop'], organisation: 'bluefin', tools: ['monitoring'] }],
};
/** What a proof from `laptop` proved to `server`: Owen, in the operators' group, in Bluefin. */
const proven = (person = OWEN, groups: string[] = ['staff']): Proven => ({ org: 'bluefin', signIn: { person, groups } });
/** Owen's session on `laptop` asks `server` to call a tool. */
const call = (tool: string, over: Partial<Ask> = {}): Ask => ({
  id: `a-${tool}`, from: 'laptop', org: 'bluefin', person: OWEN, session: { id: 'web:thread:1', project: 'caldora' }, act: 'call', on: { kind: 'tool', name: tool }, speaker: OWEN, ...over,
});

describe('the check and the record, apart (the link acts between them)', () => {
  test('check decides as decide does and writes no line; record writes the ask\'s one line', () => {
    const server = nodeOf('server', SERVER);
    server.allow(`bluefin:${OWEN} call tool:monitoring`);
    const before = server.lines().length;
    const view = server.authority.proving(proven(), 'laptop');
    const v = view.check(call('monitoring'), 'link');
    assert.equal(v.ok, true);
    assert.equal(server.lines().length, before, 'the check writes nothing');
    view.record(call('monitoring'), v, 'link');
    const [line] = server.lines().slice(before);
    assert.equal(server.lines().length, before + 1);
    assert.deepEqual([line!.via, line!.answer, line!.from, line!.org, line!.person, line!.act, line!.on, line!.by], ['link', 'done', 'laptop', 'bluefin', OWEN, 'call', 'tool:monitoring', `bluefin:${OWEN} call tool:monitoring`]);
    // a refusal's line says why, when the caller knows
    const no = view.check(call('orders'), 'link');
    assert.equal(no.ok, false);
    view.record(call('orders'), no, 'link', 'no answer');
    assert.deepEqual([server.lines().at(-1)!.answer, server.lines().at(-1)!.why], ['refused', 'no answer']);
  });

  test('an edit belongs to a change, and a rule\'s edit fits; what a call or a change of the configuration needs more is the act\'s to refuse', () => {
    const server = nodeOf('server', SERVER);
    server.allow(`bluefin:${OWEN} call tool:orders`);
    server.allow('bluefin:group:operators change project:shop');
    const view = server.authority.proving(proven(OWEN, ['operators']), 'laptop');
    const change = (edit: Ask['edit'], on: Ask['on'] = { kind: 'project', name: 'shop' }): Ask => ({ id: 'c1', from: 'laptop', org: 'bluefin', person: OWEN, act: 'change', on, speaker: OWEN, ...(edit ? { edit } : {}) });
    const rule = (text: string): RuleText => parseRule(text, T0, 'UTC') as RuleText;
    // a rule's edit: about the thing asked, and in the table when it is revoked
    assert.equal(view.check(change({ allow: rule('project:shop call tool:monitoring') }), 'link').ok, false, 'a rule about another thing than the one changed');
    assert.equal(view.check(change({ allow: rule(`bluefin:${MIRA} see project:shop`) }), 'link').ok, true);
    assert.equal(view.check(change({ revoke: rule(`bluefin:${MIRA} see project:shop`) }), 'link').ok, false, 'no such rule to revoke');
    assert.equal(view.check(change({ allow: rule(`harbor:group:staff see project:shop`) }), 'link').ok, false, 'an organisation the node does not hold');
    // an edit on anything but a change
    assert.equal(view.check(call('orders', { approver: OWEN, edit: { undoLast: true } }), 'link').ok, false);
    // a change of the configuration is fitted where it is made (changeConfig), not here: plugged already or not, the check only says who may
    assert.equal(view.check(change({ addTool: { kind: 'tool', name: 'monitoring' } }), 'link').ok, true);
    assert.equal(view.check(change(undefined), 'link').ok, true, 'a project to add travels beside the ask: the act reads it, or refuses');
    assert.equal(view.check(change({ addTool: { kind: 'tool', name: 'orders' } }, { kind: 'project', name: 'ops' }), 'link').ok, false, 'no rule lets Owen change another project');
    // a risky call that names nobody is let through to the call, which answers `not approved`
    assert.equal(view.check(call('orders'), 'link').ok, true);
    assert.equal(server.lines().filter((l) => l.via === 'link').length, 0, 'the check wrote no line');
  });
});

describe('proving: the authority as one ask from another node sees it', () => {
  test('what the ask\'s proof proved is the only word about the asking node\'s sign-ins', () => {
    const server = nodeOf('server', SERVER);
    server.allow(`bluefin:${OWEN} call tool:monitoring`);
    server.allow('bluefin:group:operators call tool:orders');
    // without a proof the node knows no member node and no sign-in of laptop's, whatever the ask says
    assert.equal(server.authority.check(call('monitoring'), 'link').ok, false);
    const view = server.authority.proving(proven(OWEN, ['staff']), 'laptop');
    assert.equal(view.check(call('monitoring'), 'link').ok, true);
    // the groups are the proof's: Owen is not in `operators` by this proof
    assert.equal(view.check(call('orders', { approver: OWEN }), 'link').ok, false);
    assert.equal(server.authority.proving(proven(OWEN, ['operators']), 'laptop').check(call('orders', { approver: OWEN }), 'link').ok, true);
    // the person is the proof's: the ask naming Mira is not covered by Owen's proof
    assert.equal(view.check(call('monitoring', { person: MIRA }), 'link').ok, false);
    // the proof counts for the node that presented it, in the organisation it was made in, and for that view alone
    assert.equal(view.check(call('monitoring', { from: 'vm' }), 'link').ok, false, 'another node');
    assert.equal(view.check(call('monitoring', { org: 'harbor' }), 'link').ok, false, 'another organisation');
    assert.equal(server.authority.check(call('monitoring'), 'link').ok, false, 'the node\'s own authority learnt nothing');
  });

  test('a project of the asking node is of the organisation the ask is made in: a rule for its sessions covers them', () => {
    // laptop proved itself on server: a rule there may name its projects (node-login, *A name nobody proved*).
    const server = nodeOf('server', SERVER, {}, { link: { nodes: () => ['laptop'], peer: () => false } });
    server.allow('project:laptop/caldora call tool:monitoring');
    assert.equal(server.authority.check(call('monitoring'), 'link').ok, false);
    const view = server.authority.proving(proven(), 'laptop');
    assert.equal(view.check(call('monitoring'), 'link').ok, true);
    assert.equal(view.check(call('monitoring', { session: { id: 'web:thread:2', project: 'ops' } }), 'link').ok, false, 'another project\'s session');
    // nobody's session of that project (a routine): no person, and the node's sign-in still makes laptop a member node
    const { person: _, ...routine } = call('monitoring');
    assert.equal(view.check(routine, 'link').ok, true);
  });

  test('a rule for the organisation\'s nodes covers a member node, and this node\'s own things only', () => {
    const server = nodeOf('server', SERVER);
    server.allow('nodes:bluefin call tool:monitoring');
    const view = server.authority.proving(proven(), 'laptop');
    assert.equal(view.check(call('monitoring'), 'link').ok, true);
    assert.equal(view.check(call('monitoring', { on: { kind: 'tool', name: 'monitoring', node: 'vm' } }), 'link').ok, false, 'a thing of another node');
  });
});

describe('a member node that names nobody', () => {
  const unnamed = (): Proven => ({ org: 'bluefin' });
  const { person: _, ...routine } = call('monitoring');

  test('an ask with no proof of a person passes a rule for the organisation\'s nodes, and no rule for a person or a group', () => {
    const server = nodeOf('server', SERVER);
    server.allow('nodes:bluefin call tool:monitoring');
    server.allow(`bluefin:${OWEN} call tool:orders`);
    server.allow('bluefin:group:staff call tool:orders');
    const view = server.authority.proving(unnamed(), 'laptop');
    assert.equal(view.check(routine, 'link').ok, true, 'the node is a member node');
    assert.equal(view.check(call('orders', { approver: OWEN }), 'link').ok, false, 'a rule for Owen or for a group needs that person\'s proof');
  });

  test('the authority between asks opens nothing to another node', () => {
    const server = nodeOf('server', SERVER);
    server.allow('nodes:bluefin call tool:monitoring');
    assert.equal(server.authority.check(routine, 'link').ok, false);
    server.authority.proving(unnamed(), 'laptop');
    assert.equal(server.authority.check(routine, 'link').ok, false, 'a view of one ask changed nothing for the next');
  });
});

describe('sessionAsk: what the session\'s node checks before a session asks another node', () => {
  const LAPTOP = { projects: [{ slug: 'caldora', repos: ['bluefin/caldora'], organisation: 'bluefin', tools: ['server/monitoring', 'server/orders'] }, { slug: 'ops', repos: ['owen/ops'] }] };
  const chat = (key: string, slug: string, owner: string) => ({ threadTs: key, slug, owner, updatedAt: '2031-03-02T09:00:00.000Z' });
  const state = { chats: { 'web:thread:1': chat('web:thread:1', 'caldora', 'web:owen'), 'web:thread:9': chat('web:thread:9', 'ops', 'web:owen') } };
  const remote = { risky: (t: { name: string; node?: string }) => t.node === 'server' && t.name === 'orders' };
  const monitoring = { kind: 'tool' as const, name: 'monitoring', node: 'server' };
  const orders = { kind: 'tool' as const, name: 'orders', node: 'server' };

  test('the ask to send: in the session owner\'s name, in its project\'s organisation, and no line written', () => {
    const laptop = nodeOf('laptop', LAPTOP, state, { remote });
    const asked = laptop.authority.sessionAsk({ id: 'c1', session: 'web:thread:1', tool: monitoring, speaker: 'web:owen' });
    assert.ok(asked.ok, asked.ok ? '' : asked.why);
    assert.deepEqual(asked.ask, { id: 'c1', from: 'laptop', person: 'web:owen', session: { id: 'web:thread:1', project: 'caldora' }, act: 'call', on: monitoring, speaker: 'web:owen' });
    assert.equal(asked.org, 'bluefin');
    assert.deepEqual(laptop.lines(), [], 'the holder decides: nothing is recorded until its answer is in');
    // its caller writes the calling node's one line, with the answer
    laptop.authority.record(asked.ask, { ok: false }, 'session', 'no answer');
    assert.deepEqual(laptop.lines().map((l) => [l.via, l.answer, l.why, l.on, l.session, l.person]), [['session', 'refused', 'no answer', 'tool:server/monitoring', 'web:thread:1', 'web:owen']]);
  });

  test('refused on the session\'s node, with one line: a speaker who may not write, a tool not plugged, a risky call nobody approved', () => {
    const laptop = nodeOf('laptop', LAPTOP, state, { remote });
    // Eve speaks from a surface this node does not run: nobody the derived rules let write
    const eve = laptop.authority.sessionAsk({ id: 'c2', session: 'web:thread:1', tool: monitoring, speaker: 'slack:U0EVE' });
    assert.deepEqual(eve, { ok: false, why: 'slack:U0EVE may not write into this session' });
    const notPlugged = laptop.authority.sessionAsk({ id: 'c3', session: 'web:thread:9', tool: monitoring, speaker: 'web:owen' });
    assert.equal(notPlugged.ok, false);
    assert.match(notPlugged.ok ? '' : notPlugged.why, /`tool:server\/monitoring` is not plugged into `project:ops`/);
    const risky = laptop.authority.sessionAsk({ id: 'c4', session: 'web:thread:1', tool: orders, speaker: 'web:owen' });
    assert.equal(risky.ok, false);
    assert.match(risky.ok ? '' : risky.why, /is risky, and nobody approved the call/);
    assert.deepEqual(laptop.lines().map((l) => [l.via, l.answer]), [['session', 'refused'], ['session', 'refused'], ['session', 'refused']]);
    // approved by the session's owner: the ask names the approver
    const approved = laptop.authority.sessionAsk({ id: 'c5', session: 'web:thread:1', tool: orders, speaker: 'web:owen', approver: 'web:owen' });
    assert.ok(approved.ok);
    assert.equal(approved.ask.approver, 'web:owen');
    assert.equal(laptop.lines().length, 3);
  });

  test('a tool the holder does not call risky carries no approver, whoever is named', () => {
    const laptop = nodeOf('laptop', LAPTOP, state, { remote });
    const asked = laptop.authority.sessionAsk({ id: 'c6', session: 'web:thread:1', tool: monitoring, speaker: 'web:owen', approver: 'web:owen' });
    assert.ok(asked.ok);
    assert.equal('approver' in asked.ask, false);
  });
});

test('a verified personal device matches only a named project rule for a web conversation',()=>{
  const server=nodeOf('server',SERVER);
  server.allow('nodes:bluefin open project:shop');
  const ask:Ask={id:'web',act:'open',from:'laptop',person:OWEN,org:'bluefin',on:{kind:'project',name:'shop',node:'server'}};
  const guard=server.authority.proving({org:'bluefin',webOwner:{person:OWEN,key:'key',name:'laptop',generation:2}},'laptop');
  assert.equal(guard.check(ask,'link').ok,false);
  server.allow('bluefin:'+OWEN+' open project:shop');
  assert.equal(guard.check(ask,'link').ok,true);
  assert.equal(guard.check({...ask,person:MIRA},'link').ok,false);
  assert.equal(guard.check({...ask,session:{id:'s',project:'shop'}},'link').ok,false);
  assert.equal(guard.check({...ask,act:'change'},'link').ok,false);
  assert.equal(guard.check({...ask,act:'call',on:{kind:'tool',name:'monitoring'}},'link').ok,false);
});
