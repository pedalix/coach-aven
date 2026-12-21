// The organisations in the node's own web chat (OpenSpec `organisation-membership`, D14; tasks 9.2, 10.9, 10.11): the
// steps behind "Add organisation", "Nodes" and "Sign in", over the real plane, real files and a fake provider. `server`
// has the web chat (Owen is an operator there, Sam is not), `laptop` keeps Bluefin's key. The scenarios carry the
// spec's names; what the pages look like and what HTTP answers is src/chat/web/server.test.ts'.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { startFakeProvider, type FakeIdp } from '../fixtures/org/fakeprovider.js';
import { testOrg } from '../fixtures/org/orgs.js';
import { atHubPage, planeWorld, type PlaneOptions, type PlaneWorld } from '../fixtures/org/planes.js';
import { nodeKey } from '../fixtures/org/provider.js';
import { codeOf, parseToken } from './admission.js';
import { signInsOf } from './node.js';
import { admit, create, orgStatus, pinsIn } from './orgs.js';
import { createOrgWeb, NO_CODE, ONLY_OPERATORS, ORG_STEPS, type OrgDialog, type OrgWeb, type OrgWebDeps } from './webjoin.js';

const T0 = Date.UTC(2026, 11, 12, 9, 0, 0);
const now = (): number => T0;
const scratch = mkdtempSync(pathJoin(tmpdir(), 'aven-org-web-'));
const worlds: PlaneWorld[] = [];
let idp: FakeIdp;
before(async () => {
  idp = await startFakeProvider({ name: 'bluefin', issuerPath: '/bluefin', now, people: [{ email: 'sam@bluefin.example', groups: ['staff'] }] });
});
after(async () => {
  for (const w of worlds) w.plane.stop();
  await idp.close();
  rmSync(scratch, { recursive: true, force: true });
});

interface Web extends PlaneWorld {
  web: OrgWeb;
  /** How often the bot was told to read the organisations again. */
  reads: number;
  /** Owen's step, which must not be refused. */
  step(step: string, values?: Record<string, unknown>, user?: string): Promise<OrgDialog>;
}
async function node(o: Partial<PlaneOptions> = {}, over: Partial<OrgWebDeps> = {}): Promise<Web> {
  const w = await planeWorld({ scratch, now, fetch: idp.fetch, ...o });
  worlds.push(w);
  const self = {
    ...w,
    reads: 0,
    web: createOrgWeb({
      chat: w.plane.people, dir: w.plane.dir, me: w.plane.me, isOperator: (u) => u === 'owen', person: (u) => `web:${u}`,
      changed: async () => {
        self.reads++;
        await w.plane.reload();
      },
      tz: 'UTC', cmd: '/aven', now, ...over,
    }),
    async step(step: string, values: Record<string, unknown> = {}, user = 'owen') {
      const r = await self.web.step(step, values, user);
      assert.ok('kind' in r, 'refused' in r ? r.refused : '');
      return r;
    },
  };
  return self;
}
const of = <K extends OrgDialog['kind']>(d: OrgDialog, kind: K): Extract<OrgDialog, { kind: K }> => {
  assert.equal(d.kind, kind, JSON.stringify(d));
  return d as Extract<OrgDialog, { kind: K }>;
};
const names = (w: Web): string[] => w.web.nav('owen').held.map((h) => h.name);

test('Scenario: A server without a browser — server shows its code, laptop admits it, the pasted admission shows the entry and the id, and only the confirmation pins; the navigation lists bluefin, and nobody is signed in', async () => {
  const laptop = await node({ name: 'laptop' });
  const server = await node();
  assert.ok(create('bluefin', { dir: laptop.dir, me: laptop.me, rules: true, now }).ok);
  const add = of(await server.step('add'), 'add');
  assert.equal(add.code, codeOf(server.me));
  const a = admit('bluefin', add.code, { dir: laptop.dir, now });
  assert.ok(a.ok);
  const id = orgStatus({ dir: laptop.dir }).find((o) => o.name === 'bluefin')!.id;

  const confirm = of(await server.step('join', { admission: `  ${a.token}\n` }), 'confirm');
  assert.deepEqual(confirm.rows, [['organisation', 'bluefin'], ['people', 'none: it names no identity provider, so its rules name its nodes'], ['id', id]]);
  // own-organisation: server holds the organisation it made at its first start, and nothing else
  assert.equal(pinsIn(server.dir).has('bluefin'), false, 'read, and nothing joined');
  assert.deepEqual([names(server), server.reads], [['server'], 0]);

  const done = of(await server.step('confirm', { admission: confirm.admission }), 'said');
  assert.equal(done.title, 'Joined bluefin');
  assert.equal(done.changed, true);
  assert.equal(pinsIn(server.dir).get('bluefin')!.key, id);
  assert.deepEqual([names(server), server.reads], [['bluefin', 'server'], 1], 'the bot read them again without a restart');
  assert.deepEqual(signInsOf('bluefin', { dir: server.dir, now }), []);
  assert.match(of(await server.step('join', { admission: a.token }), 'said').text, /already, with this admission and an entry as new as this one/);
});

test('Scenario: Creating an organisation in the chat — server makes Harbor\'s key and holds harbor with its own admission; the answer says which file to back up', async () => {
  const server = await node();
  const done = of(await server.step('create', { org: 'harbor' }), 'said');
  const keyFile = pathJoin(server.dir, 'org-keys', 'harbor.json');
  assert.ok(done.text.includes(`\`${keyFile}\``) && done.text.includes(`back that file up, with \`${pathJoin(server.dir, 'orgs.json')}\``));
  assert.ok(existsSync(keyFile));
  const s = orgStatus({ dir: server.dir }).find((o) => o.name === 'harbor')!;
  assert.deepEqual([s.name, s.admission.name, s.nodes?.map((n) => n.name)], ['harbor', 'server', ['server']]);
  // beside the own organisation server made at its first start (own-organisation)
  assert.deepEqual(server.web.nav('owen'), { node: 'server', held: [{ name: 'harbor', signIn: false, nodes: true }, { name: 'server', signIn: false, nodes: true, own: true }], add: true });
  for (const [org, why] of [['harbor', /holds an organisation harbor already/], ['Not A Name', /^Nothing created/], ['node', /^Nothing created/]] as const) {
    assert.match(of(await server.step('create', { org }), 'add').why!, why);
  }
});

test('Scenario: Admitting and removing in the chat — vm\'s code in, its admission out; stray\'s removal signs the next entry, which names its key', async () => {
  const laptop = await node({ name: 'laptop' });
  await laptop.step('create', { org: 'bluefin' });
  const vm = { name: 'vm', key: nodeKey() };
  const stray = { name: 'stray', key: nodeKey() };
  const given = of(await laptop.step('admit', { org: 'bluefin', code: codeOf(vm) }), 'admitted');
  assert.deepEqual([given.node, given.again], [vm, false]);
  const t = parseToken(given.token);
  assert.ok(!('why' in t));
  assert.deepEqual([t.admission.name, t.admission.key, t.entry.key], [vm.name, vm.key, given.id]);
  assert.equal(of(await laptop.step('admit', { org: 'bluefin', code: codeOf(vm) }), 'admitted').again, true);
  await laptop.step('admit', { org: 'bluefin', code: codeOf(stray) });
  assert.match(of(await laptop.step('admit', { org: 'bluefin', code: 'vm' }), 'nodes').why!, /code/);

  const left = of(await laptop.step('remove', { org: 'bluefin', node: 'stray' }), 'nodes');
  assert.deepEqual(left.nodes.map((n) => [n.name, n.own]), [['laptop', true], ['vm', false]]);
  assert.match(left.why!, /^stray is removed/);
  const entry = pinsIn(laptop.dir).get('bluefin')!.entry;
  assert.deepEqual([entry.number, entry.removed], [2, [stray.key]]);
  assert.deepEqual(laptop.plane.contexts().find((c) => c.name === 'bluefin')!.entry, entry, 'in force at once: the node introduces itself with it');
  assert.match(of(await laptop.step('remove', { org: 'bluefin', node: 'laptop' }), 'nodes').why!, /is this node, which keeps the key/);
});

test('a node that does not keep the key neither admits nor removes, and offers no "Nodes"', async () => {
  const server = await node({ holds: [testOrg('bluefin')] });
  assert.deepEqual(server.web.nav('owen').held, [{ name: 'bluefin', signIn: false, nodes: false }]);
  for (const [step, v] of [['nodes', {}], ['admit', { code: codeOf({ name: 'vm', key: nodeKey() }) }], ['remove', { node: 'vm' }]] as const) {
    assert.match(of(await server.step(step, { org: 'bluefin', ...v }), 'said').text, /does not keep the key of `bluefin`/);
  }
});

test('Scenario: Nobody but an operator — Sam is offered no "Add organisation", and every step he sends by hand is refused in one sentence that says who can', async () => {
  const server = await node({ holds: [testOrg('bluefin')] });
  assert.deepEqual(server.web.nav('sam'), { node: 'server', held: [{ name: 'bluefin', signIn: false, nodes: false }], add: false });
  const before = readFileSync(pathJoin(server.dir, 'orgs.json'), 'utf8');
  for (const step of ORG_STEPS.filter((s) => s !== 'signin' && s !== 'signedin')) assert.deepEqual(await server.web.step(step, { org: 'harbor', admission: 'x', code: 'x', node: 'x' }, 'sam'), { refused: ONLY_OPERATORS }, step);
  assert.equal(readFileSync(pathJoin(server.dir, 'orgs.json'), 'utf8'), before);
  assert.equal(server.reads, 0);
  assert.deepEqual(await server.web.step('leave', { org: 'bluefin' }, 'owen'), { refused: 'This page is older than the chat: reload it.' }, 'leaving is the command line\'s');
});

test('Scenario: Another node\'s admission — vm\'s, pasted on stray: the paste dialog says whose it is, and nothing is pinned', async () => {
  const laptop = await node({ name: 'laptop' });
  await laptop.step('create', { org: 'bluefin' });
  const given = of(await laptop.step('admit', { org: 'bluefin', code: codeOf({ name: 'vm', key: nodeKey() }) }), 'admitted');
  const stray = await node({ name: 'stray' });
  for (const step of ['join', 'confirm']) assert.match(of(await stray.step(step, { admission: given.token }), 'add').why!, /^This admission is for the node vm with the key .* and this is stray/);
  assert.match(of(await stray.step('join', { admission: 'not an admission' }), 'add').why!, /admission/);
  assert.deepEqual([...pinsIn(stray.dir).keys()], ['stray'], 'only its own organisation, made at its first start');
});

test('Scenario: A node on no hub — it joins from the chat, and the answer says when it meets the others', async () => {
  const org = testOrg('bluefin');
  const vm = await node({ name: 'vm', hub: undefined });
  const { tokenOf } = await import('./admission.js');
  const done = of(await vm.step('confirm', { admission: tokenOf(org.entry, org.admit(vm.me)) }), 'said');
  assert.match(done.text, /It is on no hub, so it meets the other nodes once it is on one/);
  assert.deepEqual(names(vm), ['bluefin', 'vm']);
});

test('a node without a name and key of its own: the dialog says which command makes them', async () => {
  const w = await node({}, { me: () => undefined });
  assert.equal(of(await w.step('add'), 'said').text, NO_CODE);
});

test('"Sign in" for the viewer, who need not be an operator: the address, not yet, then who they are; the offer goes with it, and Owen\'s stays', async () => {
  const server = await node({ holds: [idp.org] });
  const offer = (u: string) => server.web.nav(u).held[0]!.signIn;
  assert.deepEqual([offer('sam'), offer('owen')], [true, true]);
  const shown = of(await server.step('signin', { org: 'bluefin' }, 'sam'), 'signIn');
  assert.deepEqual([shown.hub, shown.why], ['hub.example', undefined]);
  const notYet = of(await server.step('signedin', { org: 'bluefin' }, 'sam'), 'signIn');
  assert.equal(notYet.url, shown.url, 'the same address again');
  assert.match(notYet.why!, /^Not signed in yet/);
  server.plane.signInAnswer(await atHubPage(idp, new URL(shown.url)));
  let end = await server.step('signedin', { org: 'bluefin' }, 'sam');
  for (let i = 0; end.kind === 'signIn' && i < 100; i++) {
    await new Promise((r) => setTimeout(r, 20)); // the exchange with the provider is on its way
    end = await server.step('signedin', { org: 'bluefin' }, 'sam');
  }
  assert.match(of(end, 'said').text, /You are `sam@bluefin\.example` in `bluefin` on this node, until 12 Dec, 21:00/);
  assert.deepEqual([offer('sam'), offer('owen')], [false, true]);
  assert.deepEqual(signInsOf('bluefin', { dir: server.dir, now }).map((s) => [s.for, s.person]), [['web:sam', 'sam@bluefin.example']]);
  assert.match(of(await server.step('signedin', { org: 'bluefin' }, 'sam'), 'said').text, /^You are `sam@bluefin\.example`/, 'read again on another page');
});

test('"Sign in" pressed twice: while the second starts the first address stands, and whichever address is completed, "I have signed in" says so', async () => {
  let held: Promise<void> | undefined;
  const server = await node({ holds: [idp.org], fetch: async (u, i) => (await held, idp.fetch(u as string, i)) });
  const first = of(await server.step('signin', { org: 'bluefin' }, 'sam'), 'signIn');
  let go!: () => void;
  held = new Promise((r) => (go = r));
  const pressed = server.step('signin', { org: 'bluefin' }, 'sam');
  const between = of(await server.step('signedin', { org: 'bluefin' }, 'sam'), 'signIn');
  assert.equal(between.url, first.url);
  go();
  held = undefined;
  const second = of(await pressed, 'signIn');
  assert.notEqual(second.url, first.url);
  server.plane.signInAnswer(await atHubPage(idp, new URL(first.url)));
  for (let i = 0; server.web.nav('sam').held[0]!.signIn && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 20));
  assert.match(of(await server.step('signedin', { org: 'bluefin' }, 'sam'), 'said').text, /You are `sam@bluefin\.example` in `bluefin`/);
});

test('a sign-in the bot no longer waits for, and one that cannot start: a sentence each', async () => {
  const server = await node({ holds: [idp.org, testOrg('harbor')] });
  assert.match(of(await server.step('signedin', { org: 'bluefin' }, 'sam'), 'said').text, /^No sign-in waits any more/);
  assert.match(of(await server.step('signin', { org: 'harbor' }, 'sam'), 'said').text, /^harbor names no identity provider/);
  assert.match(of(await server.step('signin', { org: 'caldora' }, 'sam'), 'said').text, /^`server` does not hold an organisation `caldora`/);
  idp.unreachable = true;
  try {
    const no = of(await server.step('signin', { org: 'bluefin' }, 'sam'), 'said');
    assert.equal(no.title, 'Not signed in');
    assert.equal(no.changed, undefined);
  } finally {
    idp.unreachable = false;
  }
});
