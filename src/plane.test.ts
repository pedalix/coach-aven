// The control plane's composition (src/plane.ts): nothing without `RULES=1`; with it the boot stop, the node's
// authority over the registry in force, and the organisations the node holds as the authority reads them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from './control.js';
import { configFingerprint } from './inventory.js';
import { log } from './log.js';
import { historyPath } from './paths.js';
import { linkSealed } from './messaging/link.js';
import type { ProofOf } from './messaging/nodelink.js';
import { generateKeyFile, type KeyFile } from './messaging/seal.js';
import { codeOf, tokenOf } from './org/admission.js';
import { admit, create as createOrg, remove, type Context } from './org/orgs.js';
import { createOrgWeb } from './org/webjoin.js';
import { RENEW_EVERY_MS, UNKNOWN_REQUEST, asTheMachinesUser, createPlane, organisationsOf, type PlaneSurface } from './plane.js';
import { parseRegistry, type RegistryRef } from './projects.js';
import { formatRule, parseRule } from './rules.js';
import { Store } from './state.js';
import { listing, machine, sealAs, T0 } from './fixtures/messaging/nodes.js';
import { providerAt, testOrg, type TestOrg } from './fixtures/org/orgs.js';
const REGISTRY = {
  projects: [
    { slug: 'caldora', repos: ['bluefin/caldora'], organisation: 'bluefin' },
    { slug: 'harborsite', repos: ['harbor/site'], organisation: 'harbor' },
    { slug: 'ops', repos: ['owen/ops'] },
  ],
};

/** The node's `orgs.json` as `aven org join` leaves it: the organisation's entry, and its admission of this node. */
function hold(dir: string, org: TestOrg, keys: KeyFile, at = '2031-03-01T09:00:00.000Z'): void {
  const admission = org.admit({ name: 'server', key: keys.signing.public });
  writeFileSync(join(dir, 'orgs.json'), JSON.stringify({ [org.name]: { key: org.id, entry: org.entry, at, admission } }));
}

const flushed = (): Promise<void> => new Promise((r) => setTimeout(r, 20));
/** `orgs`: the node holds Bluefin, whose entry names a provider, or (`'bare'`) names none. */
function node(o: { rules: boolean; orgs?: boolean | 'bare'; surfaces?: PlaneSurface[] }) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-plane-'));
  const keys = generateKeyFile();
  const org = testOrg('bluefin', o.orgs === 'bare' ? undefined : providerAt('https://id.bluefin.example'));
  if (o.orgs) hold(dir, org, keys);
  const reg: RegistryRef = { current: parseRegistry(JSON.stringify(REGISTRY), join(dir, 'registry.json'), {}) };
  const store = new Store(join(dir, 'state.json'));
  const web: PlaneSurface = { name: 'web', home: () => 'local', isOperator: (u) => u === 'mira' };
  const make = () =>
    createPlane({
      cfg: { rules: o.rules, operatorControls: false, messaging: { installation: 'server' } as never },
      store, reg, tz: 'UTC', env: { AVEN_DIR: dir }, clock: () => Date.parse('2031-03-02T10:00:00Z'),
      surfaces: o.surfaces ?? [web],
    });
  return { dir, reg, store, make, org, keys, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('without RULES there is no plane, and the installation directory gets no file of it', async () => {
  const n = node({ rules: false });
  try {
    assert.equal(await n.make(), undefined);
    assert.deepEqual(readdirSync(n.dir), []);
  } finally {
    n.done();
  }
});

test('without RULES a node that holds an organisation counts none of it and deletes nothing', async () => {
  const n = node({ rules: false, orgs: true });
  try {
    assert.equal(await n.make(), undefined);
    assert.deepEqual(readdirSync(n.dir), ['orgs.json']);
  } finally {
    n.done();
  }
});

test('RULES=1 does not start where everyone would be the node\'s operator: the error names what to set', async () => {
  const n = node({ rules: true, surfaces: [{ name: 'slack', home: () => 'T0HOME' }, { name: 'web', home: () => 'local', isOperator: () => false }] });
  try {
    await assert.rejects(n.make(), /^Error: RULES=1 needs named operators, and everyone in the home workspace of slack is one here: .*OPERATOR_CONTROLS=1/);
    assert.deepEqual(readdirSync(n.dir), []); // stopped before the journal or the record exists
  } finally {
    n.done();
  }
});

test('with RULES=1 the authority decides over the registry in force, and neither the journal nor the record exists before its first line', async () => {
  const n = node({ rules: true });
  try {
    const plane = (await n.make())!;
    assert.equal(plane.node, 'server');
    assert.deepEqual(plane.contexts(), []);
    assert.deepEqual(readdirSync(n.dir), []);
    // no `orgs.json` (organisation-membership 8.2): a reload holds no organisation either, and creates no file
    await plane.reload();
    assert.deepEqual(plane.contexts(), []);
    assert.deepEqual(readdirSync(n.dir), []);
    // Mira is the web's named operator: she writes a rule; Sam is nobody here
    const rule = parseRule('web:sam call tool:host', Date.parse('2031-03-02T10:00:00Z'), 'UTC');
    assert.ok(!('error' in rule));
    const sam = plane.authority.change({ id: 'a1', from: 'server', person: 'web:sam', speaker: 'web:sam', act: 'change', on: rule.on, edit: { allow: rule } }, 'chat');
    assert.equal(sam.ok, false);
    assert.ok(existsSync(join(n.dir, 'record')), 'a refused ask is recorded');
    assert.equal(existsSync(join(n.dir, 'rules.jsonl')), false, 'and writes no rule');
    const mira = plane.authority.change({ id: 'a2', from: 'server', person: 'web:mira', speaker: 'web:mira', act: 'change', on: rule.on, edit: { allow: rule } }, 'chat');
    assert.equal(mira.ok, true, mira.ok ? '' : mira.why);
    assert.equal(plane.journal.read().length, 1);
    // a reload swaps the registry: the next ask reads the new one
    n.reg.current = parseRegistry(JSON.stringify({ projects: [...REGISTRY.projects, { slug: 'shop', repos: ['bluefin/shop'] }] }), join(n.dir, 'registry.json'), {});
    assert.equal(plane.authority.facts(0).projectOrg({ kind: 'project', name: 'shop' }), '');
    assert.equal(plane.authority.facts(0).projectOrg({ kind: 'project', name: 'caldora' }), 'bluefin');
  } finally {
    n.done();
  }
});

test('the organisations the node holds: read at start, again at a reload, and named in the settings the rules derive from', async () => {
  const n = node({ rules: true, orgs: true });
  try {
    const plane = (await n.make())!;
    assert.deepEqual(plane.contexts().map((c) => c.name), ['bluefin']);
    const f = plane.authority.facts(0);
    assert.equal(f.holds('bluefin'), true);
    assert.equal(f.holds('harbor'), false);
    // a project of an organisation the node has not joined still belongs to it: closed to every organisation's word, never open to all
    assert.equal(f.projectOrg({ kind: 'project', name: 'harborsite' }), 'harbor');
    assert.equal(f.projectOrg({ kind: 'project', name: 'ops' }), '');
    // its operators group sees the context (the derived rule of an organisation the node holds)
    assert.ok(plane.authority.table(0).some((r) => 'group' in r.who && r.who.group[0] === 'bluefin' && r.who.group[1] === 'operators' && r.may === 'see' && r.on.kind === 'context'));
    // the command line leaves: orgs.json goes, and a reload counts it
    rmSync(join(n.dir, 'orgs.json'));
    await plane.reload();
    assert.deepEqual(plane.contexts(), []);
    assert.equal(plane.authority.facts(0).holds('bluefin'), false);
    assert.equal(plane.authority.table(0).some((r) => r.on.kind === 'context'), false);
  } finally {
    n.done();
  }
});

test('an organisation whose entry names no provider has no operators group: no rule is derived for it, and the node holds it all the same', async () => {
  const n = node({ rules: true, orgs: 'bare' });
  try {
    const plane = (await n.make())!;
    try {
      assert.deepEqual(plane.contexts().map((c) => c.name), ['bluefin']);
      assert.equal(plane.authority.facts(0).holds('bluefin'), true);
      assert.equal(plane.authority.table(0).some((r) => r.on.kind === 'context'), false, 'nobody is the operators of an organisation that names no provider');
    } finally {
      plane.stop();
    }
  } finally {
    n.done();
  }
});

test('an entry another node hands over is kept in `orgs.json` where it is newer, and the contexts and the rules answer it at once: the entry that names a provider brings its operators\' rule', async () => {
  const n = node({ rules: true, orgs: 'bare' });
  try {
    const plane = (await n.make())!;
    try {
      const laptop = machine('laptop');
      const peers = { server: n.keys, laptop: laptop.keys };
      plane.link.attach({ keys: n.keys, peers: () => ({}), transport: { sendWire: async () => ({ routed: true }) as never, presence: () => ({ online: [] }) } });
      plane.link.listed({ org: n.org.id, nodes: [listing(laptop, T0)] });
      const entry = n.org.provider(providerAt('https://id.bluefin.example'));
      const id = 'a1b2c3d4e5f60718293a4b5c';
      const payload = { domain: 'laptop', marks: {}, depth: 0, org: n.org.id, box: laptop.keys.encryption.public, admission: { ...n.org.admit({ name: 'laptop', key: laptop.keys.signing.public }) }, entry: { ...entry }, message: { deadline: Date.parse('2031-03-02T10:00:00Z') + 60_000 } };
      assert.equal(plane.contexts()[0]!.entry.number, 1);
      assert.equal(plane.authority.table(0).some((r) => r.on.kind === 'context'), false);
      await plane.link.inbound(sealAs({ id, from: 'laptop', to: 'server', box: peers.server.encryption.public, signing: peers.laptop.signing, sealed: linkSealed('do', id, payload as never) }));
      assert.equal(plane.contexts()[0]!.entry.number, 2, 'in force at once');
      assert.equal(JSON.parse(readFileSync(join(n.dir, 'orgs.json'), 'utf8')).bluefin.entry.number, 2, 'and kept');
      assert.ok(plane.authority.table(0).some((r) => 'group' in r.who && r.who.group[0] === 'bluefin' && r.who.group[1] === 'operators' && r.on.kind === 'context'));
    } finally {
      plane.stop();
    }
  } finally {
    n.done();
  }
});

// organisation-membership 10.11: what `orgsRead` of src/chat/root.ts does after a step of the web chat that changed them.
test('the listing follows a join from the chat, without a restart; a removal in the chat makes the node introduce itself with the new entry, to the node removed too', async () => {
  const n = node({ rules: true });
  try {
    const plane = (await n.make())!;
    try {
      let listed = 0;
      const sent: string[] = [];
      plane.link.attach({ keys: n.keys, peers: () => ({}), transport: { sendWire: async (w: { to: string }) => (sent.push(w.to), { routed: true }) as never, presence: () => ({ online: ['laptop', 'vm'] }) as never, refreshListing: () => void listed++ } });
      const web = createOrgWeb({
        chat: plane.people, dir: plane.dir, me: () => ({ name: 'server', key: n.keys.signing.public }), isOperator: (u) => u === 'mira', person: (u) => `web:${u}`,
        changed: async () => {
          await plane.reload();
          plane.link.orgsChanged();
        },
        tz: 'UTC', cmd: '/aven', now: () => Date.parse('2031-03-02T10:00:00Z'),
      });
      const step = async (s: string, v: Record<string, string>) => {
        const r = await web.step(s, v, 'mira');
        assert.ok('kind' in r && !('why' in r && s !== 'remove'), JSON.stringify(r));
        return r;
      };
      assert.deepEqual(plane.link.listing(), []);
      await step('confirm', { admission: tokenOf(n.org.entry, n.org.admit({ name: 'server', key: n.keys.signing.public })) });
      assert.deepEqual([plane.link.listing(), listed], [[n.org.id], 1]);

      await step('create', { org: 'harbor' });
      const harbor = plane.contexts().find((c) => c.name === 'harbor')!;
      assert.deepEqual([[...plane.link.listing()].sort(), listed], [[n.org.id, harbor.id].sort(), 2]);
      const [laptop, vm] = [machine('laptop'), machine('vm')];
      for (const m of [laptop, vm]) await step('admit', { org: 'harbor', code: codeOf({ name: m.name, key: m.keys.signing.public }) });
      plane.link.listed({ org: harbor.id, nodes: [listing({ ...laptop, name: 'server', keys: n.keys }, T0), listing(laptop, T0 + 1), listing(vm, T0 + 2)] });
      await flushed();
      assert.deepEqual(sent, [], 'listed first, it waits for the newcomers');
      await step('remove', { org: 'harbor', node: 'vm' });
      await flushed();
      assert.deepEqual(plane.contexts().find((c) => c.name === 'harbor')!.entry.removed, [vm.keys.signing.public], 'in force at once');
      assert.deepEqual(sent, ['laptop', 'vm']);
    } finally {
      plane.stop();
    }
  } finally {
    n.done();
  }
});

test('Scenario: A bot that missed the word — the command line changed orgs.json and nobody told the running bot: within a minute it holds what the file says and tells the hub; a file that does not read is said once and changes nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const n = node({ rules: true, orgs: true });
  try {
    const plane = (await n.make())!;
    try {
      let listed = 0;
      plane.link.attach({ keys: n.keys, peers: () => ({}), transport: { sendWire: async () => ({ routed: true }) as never, presence: () => ({ online: [] }) as never, refreshListing: () => void listed++ } });
      t.mock.timers.tick(RENEW_EVERY_MS);
      assert.deepEqual([plane.contexts().map((c) => c.name), listed], [['bluefin'], 0], 'nothing changed, nothing read into force');
      const me = { name: 'server', key: n.keys.signing.public };
      const there = { dir: n.dir, me, rules: true, log: { info: () => {}, warn: () => {} } };
      assert.ok(createOrg('harbor', there).ok);
      const vm = { name: 'vm', key: generateKeyFile().signing.public };
      assert.ok(admit('harbor', codeOf(vm), there).ok);
      assert.deepEqual(plane.contexts().map((c) => c.name), ['bluefin']);
      t.mock.timers.tick(RENEW_EVERY_MS);
      assert.deepEqual([plane.contexts().map((c) => c.name), listed], [['bluefin', 'harbor'], 1]);
      assert.ok(remove('harbor', 'vm', there).ok);
      t.mock.timers.tick(RENEW_EVERY_MS);
      assert.deepEqual(plane.contexts().find((c) => c.name === 'harbor')!.entry.removed, [vm.key]);

      writeFileSync(join(n.dir, 'orgs.json'), '{');
      const errors = t.mock.method(log, 'error', () => {});
      t.mock.timers.tick(RENEW_EVERY_MS);
      t.mock.timers.tick(RENEW_EVERY_MS);
      assert.deepEqual(errors.mock.calls.map((c) => /not a valid orgs\.json/.test(String(c.arguments[0]))), [true]);
      assert.deepEqual(plane.contexts().map((c) => c.name), ['bluefin', 'harbor']);
    } finally {
      plane.stop();
    }
  } finally {
    n.done();
  }
});

test('Scenario: A node that does not know yet — its key changed since it was admitted: the log says at start that no other node counts it, and the way back', async (t) => {
  const n = node({ rules: true, orgs: true });
  try {
    writeFileSync(join(n.dir, 'hub-key.json'), JSON.stringify(generateKeyFile()), { mode: 0o600 });
    const warnings = t.mock.method(log, 'warn', () => {});
    (await n.make())!.stop();
    assert.match(warnings.mock.calls.map((c) => c.arguments[0]).join('\n'), /bluefin admitted this node as server with the key \S+, and it is server with the key \S+ now: no other node of bluefin counts it\. On the node that keeps the key of bluefin, `aven org remove bluefin server`/);
  } finally {
    n.done();
  }
});

test('a rule about an organisation lasts one stay in it: a leave read at reload takes its rules back with a line each, and a later stay starts with the one rule of holding it', async () => {
  const n = node({ rules: true, orgs: true });
  try {
    const plane = (await n.make())!;
    try {
      const now = Date.parse('2031-03-02T10:00:00Z');
      const write = (text: string, id: string) => {
        const rule = parseRule(text, now, 'UTC');
        assert.ok(!('error' in rule));
        return plane.authority.change({ id, from: 'server', person: 'web:mira', speaker: 'web:mira', act: 'change', on: rule.on, edit: { allow: rule } }, 'chat');
      };
      const texts = (): string[] => plane.authority.table(now).map((r) => formatRule(r, now, 'UTC'));
      assert.deepEqual(write('bluefin:group:staff see project:caldora', 'a1').ok, true);
      assert.deepEqual(write('web:sam see project:ops', 'a2').ok, true);
      assert.ok(texts().includes('bluefin:group:staff see project:caldora'));
      assert.ok(texts().includes('bluefin:group:operators see context:bluefin'), 'holding it lets its operators see its context');
      assert.equal(plane.journal.read().filter((l) => l.op === 'revoke').length, 0, 'nothing falls while the node holds it');

      rmSync(join(n.dir, 'orgs.json')); // `aven logout bluefin`, and the command tells the bot
      await plane.reload();
      assert.deepEqual(texts().filter((r) => /bluefin/.test(r)), []);
      assert.ok(texts().includes('web:sam see project:ops'), 'a rule that names no organisation stays');
      assert.deepEqual(plane.journal.read().flatMap((l) => (l.op === 'revoke' ? [[formatRule(l.rule, now, 'UTC'), l.by]] : [])), [['bluefin:group:staff see project:caldora', 'leave']]);

      // joined again an hour later: what was written in the first stay does not come back
      hold(n.dir, n.org, n.keys, '2031-03-02T11:00:00.000Z');
      await plane.reload();
      assert.deepEqual(texts().filter((r) => /bluefin/.test(r)), ['bluefin:group:operators see context:bluefin']);
      assert.equal(plane.journal.read().filter((l) => l.op === 'revoke').length, 1, 'taken back once');
    } finally {
      plane.stop();
    }
  } finally {
    n.done();
  }
});

test('the command line\'s requests: the part that owns an `op` answers it, an unknown one is said so, and nothing is created before a command leaves a request', async () => {
  const n = node({ rules: true });
  try {
    const plane = (await n.make())!;
    try {
      plane.onRequest('echo', (body) => ({ ok: true, text: `heard ${(body as { text: string }).text}` }));
      assert.throws(() => plane.onRequest('echo', () => undefined), /two parts answer the request `echo`/);
      assert.deepEqual(readdirSync(n.dir), []);
      const env = { AVEN_DIR: n.dir };
      assert.deepEqual(await request({ op: 'echo', text: 'this' }, { env }), { ok: true, answer: { ok: true, text: 'heard this' } });
      assert.deepEqual(await request({ op: 'nothing-here' }, { env }), { ok: true, answer: { ok: false, text: UNKNOWN_REQUEST } });
      assert.deepEqual(await request('not even an object', { env }), { ok: true, answer: { ok: false, text: UNKNOWN_REQUEST } });
    } finally {
      plane.stop();
    }
    // stopped: a request is withdrawn after its five seconds, as with no bot at all (not waited for here)
  } finally {
    n.done();
  }
});

test('own-organisation: the first start of a node with a key file and no organisation makes `server` its own, and a project without the field is in its context; a host project in none; a second start makes nothing', async (t) => {
  const n = node({ rules: true });
  const lines: string[] = [];
  t.mock.method(log, 'info', (m: string) => void lines.push(m));
  try {
    writeFileSync(join(n.dir, 'hub-key.json'), JSON.stringify(n.keys), { mode: 0o600 });
    n.reg.current = parseRegistry(JSON.stringify({ projects: [...REGISTRY.projects, { slug: 'desk', driver: 'host' }] }), join(n.dir, 'registry.json'), {});
    const plane = (await n.make())!;
    assert.deepEqual(plane.contexts().map((c) => [c.name, c.own]), [['server', true]]);
    const f = plane.authority.facts(0);
    assert.equal(f.ownOrg, 'server');
    assert.equal(f.projectOrg({ kind: 'project', name: 'ops' }), 'server', 'no field: the own organisation\'s');
    assert.equal(f.projectOrg({ kind: 'project', name: 'caldora' }), 'bluefin', 'its field, whatever the own one is');
    assert.equal(f.projectOrg({ kind: 'project', name: 'desk' }), '', 'a host project is in no organisation');
    assert.ok(lines.some((l) => /^own organisation: server, created at this start/.test(l)));
    assert.ok(lines.some((l) => /^own organisation: server moved the projects without "organisation" \(`ops`\) from local into server's context\.$/.test(l)), lines.join('\n'));
    plane.stop();
    lines.length = 0;
    const again = (await n.make())!;
    assert.deepEqual(again.contexts().map((c) => [c.name, c.id]), plane.contexts().map((c) => [c.name, c.id]));
    assert.equal(lines.some((l) => l.startsWith('own organisation')), false, 'nothing to say the second time');
    again.stop();
  } finally {
    n.done();
  }
});

test('own-organisation: a node holding an organisation without DEFAULT_ORG is unchanged — its project without the field stays local, and the start says what DEFAULT_ORG=bluefin would change; DEFAULT_ORG naming one it does not hold stops the start', async (t) => {
  const n = node({ rules: true, orgs: true });
  const lines: string[] = [];
  t.mock.method(log, 'info', (m: string) => void lines.push(m));
  try {
    writeFileSync(join(n.dir, 'hub-key.json'), JSON.stringify(n.keys), { mode: 0o600 });
    const plane = (await n.make())!;
    assert.deepEqual(plane.contexts().map((c) => [c.name, c.own]), [['bluefin', undefined]]);
    assert.equal(plane.authority.facts(0).projectOrg({ kind: 'project', name: 'ops' }), '');
    assert.ok(lines.some((l) => /^own organisation: DEFAULT_ORG=bluefin would move the projects without "organisation" \(`ops`\)/.test(l)), lines.join('\n'));
    plane.stop();
    const stopped = createPlane({
      cfg: { rules: true, operatorControls: false, messaging: { installation: 'server' } as never },
      store: n.store, reg: n.reg, tz: 'UTC', env: { AVEN_DIR: n.dir, DEFAULT_ORG: 'harbor' }, surfaces: [{ name: 'web', home: () => 'local', isOperator: (u) => u === 'mira' }],
    });
    await assert.rejects(stopped, /^Error: DEFAULT_ORG=harbor names an organisation this node does not hold, so it does not start\. It holds: `bluefin`\./);
    // Switched over: DEFAULT_ORG=bluefin makes it the own one, ops in its context
    const switched = (await createPlane({
      cfg: { rules: true, operatorControls: false, messaging: { installation: 'server' } as never },
      store: n.store, reg: n.reg, tz: 'UTC', env: { AVEN_DIR: n.dir, DEFAULT_ORG: 'bluefin' }, surfaces: [{ name: 'web', home: () => 'local', isOperator: (u) => u === 'mira' }],
    }))!;
    assert.equal(switched.authority.facts(0).projectOrg({ kind: 'project', name: 'ops' }), 'bluefin');
    assert.ok(lines.some((l) => /^own organisation: bluefin moved the projects without "organisation"/.test(l)));
    switched.stop();
  } finally {
    n.done();
  }
});

test('own-organisation: DEFAULT_ORG with RULES unset is ignored, with one line', async (t) => {
  const n = node({ rules: false });
  const lines: string[] = [];
  t.mock.method(log, 'info', (m: string) => void lines.push(m));
  try {
    const plane = await createPlane({ cfg: { rules: false, operatorControls: false, messaging: { installation: 'server' } as never }, store: n.store, reg: n.reg, tz: 'UTC', env: { AVEN_DIR: n.dir, DEFAULT_ORG: 'bluefin' }, surfaces: [] });
    assert.equal(plane, undefined);
    assert.deepEqual(lines, ['DEFAULT_ORG=bluefin is ignored: an own organisation needs RULES=1.']);
  } finally {
    n.done();
  }
});

test('organisationsOf: another node\'s project is not this node\'s to place, and between asks no other node is a member node or signed in anywhere', () => {
  const reg: RegistryRef = { current: parseRegistry(JSON.stringify(REGISTRY), 'registry.json', {}) };
  const orgs = organisationsOf(reg, 'server', () => [{ name: 'bluefin' }] as never);
  assert.equal(orgs.projectOrg({ kind: 'project', name: 'caldora', node: 'laptop' }), '');
  assert.equal(orgs.projectOrg({ kind: 'project', name: 'caldora', node: 'server' }), 'bluefin');
  assert.equal(orgs.holds('bluefin'), true);
  assert.equal(orgs.holds('harbor'), false);
  // what makes laptop a member node, and who is signed in there, is what one ask shows (`Authority.proving`)
  assert.equal(orgs.member('server', 'bluefin', 'laptop'), false);
  assert.deepEqual(orgs.validSignIns('server', 'bluefin', 'laptop'), []);
});

test('the machine\'s own chat is the machine\'s user (organisation-membership D13): its one local person is proved as the one command-line signer, and as nobody when there is none or several', () => {
  const asked: (string | undefined)[] = [];
  const onFiles: ProofOf = (_ctx, who) => (asked.push(who), undefined);
  const ctx = { name: 'bluefin' } as Context;
  let signer: string | undefined = 'owen@bluefin.example';
  const proofOf = asTheMachinesUser(onFiles, (who) => who === 'web:local', () => signer);
  proofOf(ctx, 'web:local', 0); // the local chat's person: looked up as the person who signed the node in
  proofOf(ctx, 'slack:U0SAM', 0); // a chat that knows who is who: as named
  proofOf(ctx, 'mira@bluefin.example', 0); // the command line's own asker: as named
  proofOf(ctx, undefined, 0); // a routine: nobody
  signer = undefined; // nobody, or several, signed in at the command line
  proofOf(ctx, 'web:local', 0);
  assert.deepEqual(asked, ['owen@bluefin.example', 'slack:U0SAM', 'mira@bluefin.example', undefined, 'web:local']);
});

// chat-write-path 5.3, the plane's `byAsk`: whose definition it is, is read from the file and its history at each call.
test('a tool an ask defined is called only outside the node\'s own network, nothing sent; edited by hand and reloaded it is the operators\', and called', async () => {
  const methods: (string | undefined)[] = [];
  const srv = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c));
    req.on('end', () => {
      const m = JSON.parse(raw) as { id?: number; method?: string };
      methods.push(m.method);
      if (m.method === 'notifications/initialized') return void res.writeHead(202).end();
      const result = m.method === 'initialize' ? {} : m.method === 'tools/list' ? { tools: [{ name: 'search' }] } : { content: [{ type: 'text', text: 'found' }] };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const dir = mkdtempSync(join(tmpdir(), 'aven-plane-'));
  try {
    const path = join(dir, 'projects.config.json');
    const tracker = { name: 'tracker', url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp` };
    const write = (tools: object[]): void => writeFileSync(path, `${JSON.stringify({ tools, projects: [{ slug: 'shop', repos: ['bluefin/shop'], tools: ['tracker'] }] }, null, 2)}\n`);
    write([tracker]);
    const reg: RegistryRef = { current: parseRegistry(readFileSync(path, 'utf8'), path, { RULES: '1' }) };
    const store = new Store(join(dir, 'state.json'));
    const loaded = (): void => store.setConfigLoaded({ fingerprint: configFingerprint(path), at: '2031-03-02T10:00:00.000Z' });
    loaded();
    const plane = (await createPlane({
      cfg: { rules: true, operatorControls: false, projectsConfigPath: path, messaging: { installation: 'server' } as never },
      store, reg, tz: 'UTC', env: { AVEN_DIR: dir, RULES: '1' }, clock: () => Date.parse('2031-03-02T10:00:00Z'),
      surfaces: [{ name: 'web', home: () => 'local', isOperator: (u) => u === 'mira' }],
    }))!;
    const shop = reg.current.projects[0]!;
    const call = () => plane.tools.call(shop, 'tracker', 'search', {}, 5000);
    // written by hand (no history): the operators', wherever it points
    assert.equal((await call()).isError ?? false, false);
    assert.ok(methods.includes('tools/call'));
    // the same definition as an ask's `after`: refused before anything is sent
    methods.length = 0;
    appendFileSync(historyPath(path), `${JSON.stringify({ at: '2031-03-02T09:00:00.000Z', ask: 'a1', on: 'node', edit: { define: tracker }, before: null, after: tracker })}\n`);
    const refused = await call();
    assert.equal(refused.isError, true);
    assert.match(JSON.stringify(refused), /127\.0\.0\.1/);
    assert.equal(methods.length, 0, 'nothing reached the server');
    // edited by hand, not reloaded yet: still the ask's, as far as the bot can tell
    write([{ ...tracker, headers: { 'x-team': 'ops' } }]);
    assert.equal((await call()).isError, true);
    assert.equal(methods.length, 0);
    // reloaded: the definition in force is the operators' own
    reg.current = parseRegistry(readFileSync(path, 'utf8'), path, { RULES: '1' });
    loaded();
    assert.equal((await call()).isError ?? false, false);
    assert.ok(methods.includes('tools/call'));
  } finally {
    await new Promise<void>((ok) => srv.close(() => ok()));
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── the node's picture (OpenSpec node-page) ──

test("Scenarios: An operator reads the picture; Somebody else is refused; A rule lets somebody see the node — one check, one record line each", async () => {
  const n = node({ rules: true, orgs: true });
  try {
    const plane = (await n.make())!;
    const lines = (): { person?: string; act: string; on: string; answer: string; by?: string }[] =>
      readdirSync(join(n.dir, 'record')).flatMap((f) => readFileSync(join(n.dir, 'record', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
    const before = existsSync(join(n.dir, 'record')) ? lines().length : 0;

    const mira = plane.picture('web:mira', 'chat');
    assert.ok(mira.ok);
    const pic = mira.picture;
    assert.equal(pic.node, 'server');
    assert.deepEqual(pic.organisations.map((o) => [o.name, o.key, o.provider]), [['bluefin', 'elsewhere', 'https://id.bluefin.example']]);
    assert.deepEqual(pic.inventory.projects.map((p) => p.slug), ['caldora', 'harborsite', 'ops'], 'the registry the bot runs on');
    assert.equal(pic.inventory.config?.status, 'unknown', 'the bot recorded no load here: never good news, and the picture still comes');
    assert.ok(pic.rules.some((r) => r.who === 'web:*' && r.may === 'see' && r.on === 'project:caldora' && r.source !== undefined), 'a derived rule, with what it is derived from');
    assert.equal(lines().length, before + 1, 'one reading, one line');
    assert.deepEqual(lines().slice(before, before + 1).map((l) => [l.person, l.act, l.on, l.answer, l.by]), [['web:mira', 'see', 'node', 'done', 'owner']]);

    // Scenario: The same rows in the chat and in the picture
    const typed = plane.authority.rulesText({ kind: 'node', name: '' }, { id: 'r1', from: 'server', person: 'web:mira', speaker: 'web:mira' }, 'chat');
    assert.ok(typed.ok);
    assert.ok(pic.rules.length > 0);
    for (const r of pic.rules) assert.ok(typed.text.includes(`${r.who} ${r.may} ${r.on}`) && (r.source === undefined || typed.text.includes(r.source)), `rules node lists ${r.who} ${r.may} ${r.on}`);
    assert.equal(typed.text.split('\n').filter((l) => l.startsWith('• ')).length, pic.rules.length + pic.revoked.length, 'and nothing more');
    // Scenario: A registry reloaded
    n.reg.current = parseRegistry(JSON.stringify({ projects: [...REGISTRY.projects, { slug: 'booking', repos: ['bluefin/booking'] }] }), join(n.dir, 'registry.json'), {});
    const reloaded = plane.picture('web:mira', 'chat');
    assert.ok(reloaded.ok && reloaded.picture.inventory.projects.some((p) => p.slug === 'booking'), 'no restart');

    const count = lines().length;
    const sam = plane.picture('web:sam', 'chat');
    assert.ok(!sam.ok);
    assert.match(sam.why, /you may not see `node`.*operators see it.*`allow <who> see node`/);
    assert.deepEqual(lines().slice(count).map((l) => [l.person, l.act, l.on, l.answer]), [['web:sam', 'see', 'node', 'refused']], 'one line for the refusal too');

    const rule = parseRule('web:sam see node', Date.parse('2031-03-02T10:00:00Z'), 'UTC');
    assert.ok(!('error' in rule));
    assert.ok(plane.authority.change({ id: 'p1', from: 'server', person: 'web:mira', speaker: 'web:mira', act: 'change', on: rule.on, edit: { allow: rule } }, 'chat').ok);
    const allowed = plane.picture('web:sam', 'chat');
    assert.ok(allowed.ok, 'the written rule is the whole of his right');
    const written = allowed.picture.rules.find((r) => r.who === 'web:sam' && r.on === 'node');
    assert.deepEqual([written?.may, written?.by, written?.source], ['see', 'web:mira', undefined]);
    plane.stop();
  } finally {
    n.done();
  }
});
