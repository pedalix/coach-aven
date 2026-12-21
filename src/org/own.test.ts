// The node's own organisation (OpenSpec `own-organisation`, design D1, D2): the decision as design D1's table, the
// organisation of a project at run time, and the start applying the decision over real files (`settleOwn`, src/plane.ts)
// — the first start of `vm` creates `vm`, a second creates nothing; a held name is the own one; a name it does not hold
// stops the start; a node that cannot create, or that holds others with no DEFAULT_ORG, has none.
import { after, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { log } from '../log.js';
import { settleOwn } from '../plane.js';
import { newOrgKey, tokenOf, type NodeCode } from './admission.js';
import { testOrg } from '../fixtures/org/orgs.js';
import { create, join, leave, orgsPath, pinsIn, readContexts } from './orgs.js';
import { ownOf, ownOrganisation, projectOrganisation, type OwnFacts } from './own.js';

const scratch = mkdtempSync(pathJoin(tmpdir(), 'aven-own-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let serial = 0;
const T0 = Date.UTC(2026, 11, 21, 9, 0, 0);
const now = (): number => T0;

const facts = (over: Partial<OwnFacts> = {}): OwnFacts => ({ rules: true, node: 'vm', held: [], hasKey: true, ...over });

test('D1: a node that holds none and has no DEFAULT_ORG creates its own, named INSTALLATION_ID', () => {
  assert.deepEqual(ownOrganisation(facts()), { create: 'vm' });
});

test('D1: one marked own and no DEFAULT_ORG — that one, nothing to say', () => {
  assert.deepEqual(ownOrganisation(facts({ held: [{ name: 'harbor' }, { name: 'vm', own: true }] })), { own: 'vm' });
});

test('D1: some held, none marked, no DEFAULT_ORG — none, one line naming DEFAULT_ORG, and each held one to report as "would change"', () => {
  const d = ownOrganisation(facts({ held: [{ name: 'harbor' }] }));
  assert.ok('none' in d);
  assert.deepEqual(d.report, ['harbor']);
  assert.match(d.line!, /^own organisation: none\. This node holds `harbor` and none is marked its own, so its projects without "organisation" stay local; DEFAULT_ORG=/);
});

test('D1: DEFAULT_ORG names one held — that one, the mark moved from the one that had it, said once; already marked, nothing to move', () => {
  const d = ownOrganisation(facts({ defaultOrg: ' harbor ', held: [{ name: 'harbor' }, { name: 'vm', own: true }] }));
  assert.ok('own' in d);
  assert.deepEqual([d.own, d.mark], ['harbor', { from: 'vm' }]);
  assert.match(d.line!, /^own organisation: harbor, as DEFAULT_ORG names it \(it was vm\)/);
  assert.deepEqual(ownOrganisation(facts({ defaultOrg: 'harbor', held: [{ name: 'harbor', own: true }] })), { own: 'harbor' });
  assert.deepEqual(ownOrganisation(facts({ defaultOrg: 'harbor', held: [{ name: 'harbor' }] })), { own: 'harbor', mark: { from: '' }, line: 'own organisation: harbor, as DEFAULT_ORG names it: projects without "organisation" are in its context now.' });
});

test('D1: DEFAULT_ORG names one not held — the start stops, naming those held; on a node that holds none, never a lookalike made', () => {
  const d = ownOrganisation(facts({ defaultOrg: 'bluefin', held: [{ name: 'harbor' }, { name: 'vm', own: true }] }));
  assert.ok('stop' in d);
  assert.match(d.stop, /^DEFAULT_ORG=bluefin names an organisation this node does not hold, so it does not start\. It holds: `harbor`, `vm`\./);
  const empty = ownOrganisation(facts({ defaultOrg: 'bluefin' }));
  assert.ok('stop' in empty);
  assert.match(empty.stop, /It holds: none\./);
});

test('D1: a node that cannot create — named `local`, with a name no organisation takes, or without a key file — has none, with one line that says how to get one', () => {
  const cases: [Partial<OwnFacts>, RegExp][] = [
    [{ node: 'local' }, /INSTALLATION_ID is unset \(`local`\)/],
    [{ node: 'nodes' }, /INSTALLATION_ID=nodes cannot name an organisation/],
    [{ node: 'slack' }, /INSTALLATION_ID=slack cannot name an organisation/],
    [{ hasKey: false }, /the node has no key file \(`orch hub keygen` makes one\)/],
  ];
  for (const [over, re] of cases) {
    const d = ownOrganisation(facts(over));
    assert.ok('none' in d, JSON.stringify(over));
    assert.match(d.line!, re);
    assert.match(d.line!, /until then it runs as a node that holds none\.$/);
  }
});

test('D1: DEFAULT_ORG with RULES unset is ignored, with one line; without it nothing is said', () => {
  assert.deepEqual(ownOrganisation(facts({ rules: false, defaultOrg: 'harbor' })), { none: true, line: 'DEFAULT_ORG=harbor is ignored: an own organisation needs RULES=1.' });
  assert.deepEqual(ownOrganisation(facts({ rules: false })), { none: true });
});

test('D2: a project\'s organisation at run time — its field; none on the host driver; else the own organisation; else none', () => {
  assert.equal(projectOrganisation({ organisation: 'bluefin' }, 'vm'), 'bluefin');
  assert.equal(projectOrganisation({}, 'vm'), 'vm');
  assert.equal(projectOrganisation({}, undefined), '');
  assert.equal(projectOrganisation({ driver: 'host' }, 'vm'), '', 'a host project is in no organisation');
  assert.equal(projectOrganisation({ driver: 'ssh-docker' }, 'vm'), 'vm');
  assert.equal(ownOf([{ name: 'harbor' }, { name: 'vm', own: true }]), 'vm');
  assert.equal(ownOf([{ name: 'harbor' }]), undefined);
});

// ── the start, over real files ───────────────────────────────────────────────────────────────────────────

/** A machine's installation directory and its code; the log of what the start says. */
function machine(t: TestContext, name: string): { dir: string; me: NodeCode; lines: string[] } {
  const dir = pathJoin(scratch, `${name}-${++serial}`);
  mkdirSync(dir);
  const lines: string[] = [];
  t.mock.method(log, 'info', (m: string) => void lines.push(m));
  t.mock.method(log, 'warn', (m: string) => void lines.push(`WARN ${m}`));
  return { dir, me: { name, key: newOrgKey().public }, lines };
}
const start = (m: { dir: string; me: NodeCode | undefined }, node: string, defaultOrg?: string) =>
  settleOwn({ dir: m.dir, node, defaultOrg, contexts: readContexts({ dir: m.dir, rules: true }), me: m.me, clock: now });

test('Scenario: The first start — vm creates the organisation vm, keeps its key, marks it own and says so in one line; the next start creates nothing and keeps vm as its own', (t) => {
  const vm = machine(t, 'vm');
  const first = start(vm, 'vm');
  assert.deepEqual(first.contexts.map((c) => [c.name, c.own, c.keeps, c.alone]), [['vm', true, true, true]]);
  assert.deepEqual(first.changed, { from: '', to: 'vm' });
  assert.deepEqual(first.would, []);
  assert.equal(vm.lines.length, 1);
  assert.match(vm.lines[0]!, /^own organisation: vm, created at this start and named by INSTALLATION_ID\. This node keeps its key and is its only member/);
  assert.equal(JSON.parse(readFileSync(orgsPath(vm.dir), 'utf8')).vm.own, true, 'the mark is in orgs.json, the node\'s state');
  const id = first.contexts[0]!.id;
  vm.lines.length = 0;
  const second = start(vm, 'vm');
  assert.deepEqual(second.contexts.map((c) => [c.name, c.id, c.own]), [['vm', id, true]], 'the same organisation, not a lookalike');
  assert.equal(second.changed, undefined);
  assert.deepEqual(vm.lines, [], 'nothing to say');
});

test('Scenario: An installation that already holds one — vm holds harbor, which laptop made and admitted it into: no own organisation, nothing created, one line naming DEFAULT_ORG, and harbor reported as "would change"', (t) => {
  const vm = machine(t, 'vm');
  const harbor = testOrg('harbor');
  assert.ok(join(tokenOf(harbor.entry, harbor.admit(vm.me)), { dir: vm.dir, me: vm.me, rules: true, now }).ok);
  vm.lines.length = 0;
  const s = start(vm, 'vm');
  assert.deepEqual(s.contexts.map((c) => [c.name, c.own]), [['harbor', undefined]]);
  assert.equal(s.changed, undefined);
  assert.deepEqual(s.would, ['harbor']);
  assert.equal(vm.lines.length, 1);
  assert.match(vm.lines[0]!, /DEFAULT_ORG=<one of them> makes that one its own/);
});

test('Scenario: Switched over — with DEFAULT_ORG=harbor, harbor is vm\'s own: the mark set, reported as "changed" once; it moves from vm\'s first organisation, which can then be left', (t) => {
  const vm = machine(t, 'vm');
  start(vm, 'vm'); // vm made its own at its first start
  const harbor = testOrg('harbor');
  assert.ok(join(tokenOf(harbor.entry, harbor.admit(vm.me)), { dir: vm.dir, me: vm.me, rules: true, now }).ok);
  const refused = leave('vm', { dir: vm.dir, me: vm.me, ends: true });
  assert.equal(refused.ok, false, 'the own organisation is not left');
  const s = start(vm, 'vm', 'harbor');
  assert.deepEqual(s.changed, { from: 'vm', to: 'harbor' });
  assert.deepEqual([...pinsIn(vm.dir)].map(([n, p]) => [n, p.own]), [['vm', undefined], ['harbor', true]], 'one mark, moved');
  assert.equal(start(vm, 'vm', 'harbor').changed, undefined, 'the next start changes nothing');
  assert.equal(start(vm, 'vm').changed, undefined, 'and with DEFAULT_ORG unset again, the marked one stays');
  assert.deepEqual(leave('vm', { dir: vm.dir, me: vm.me, ends: true }), { ok: true, ended: true }, 'vm is no longer the own one, and goes');
});

test('Scenario: A name it does not hold — DEFAULT_ORG=bluefin stops the start, naming the organisations vm holds, and nothing is created', (t) => {
  const vm = machine(t, 'vm');
  assert.throws(() => start(vm, 'vm', 'bluefin'), /^Error: DEFAULT_ORG=bluefin names an organisation this node does not hold, so it does not start\. It holds: none\./);
  assert.deepEqual([...pinsIn(vm.dir).keys()], [], 'nothing created');
  start(vm, 'vm');
  assert.throws(() => start(vm, 'vm', 'bluefin'), /It holds: `vm`\./);
});

test('Scenario: A node that cannot create — INSTALLATION_ID unset (`local`), or no key file: no own organisation, one line', (t) => {
  const local = machine(t, 'local');
  const a = start({ dir: local.dir, me: undefined }, 'local');
  assert.deepEqual([a.contexts, a.changed], [[], undefined]);
  const keyless = machine(t, 'vm');
  const b = start({ dir: keyless.dir, me: undefined }, 'vm');
  assert.deepEqual([b.contexts, b.changed], [[], undefined]);
  assert.match(keyless.lines.at(-1)!, /the node has no key file/);
});

test('A create that cannot be made — a key file of that name without its pin — leaves the node with none, and says why', (t) => {
  const vm = machine(t, 'vm');
  assert.ok(create('vm', { dir: vm.dir, me: vm.me, rules: true, now }).ok);
  // The pin goes, the key stays behind (a backup put back by halves).
  rmSync(orgsPath(vm.dir));
  vm.lines.length = 0;
  const s = start(vm, 'vm');
  assert.deepEqual(s.contexts, []);
  assert.match(vm.lines.join('\n'), /^WARN own organisation: none, as vm could not be created: .*holds the key of an organisation vm/m);
});
