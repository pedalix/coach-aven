import assert from 'node:assert/strict';
import { test } from 'node:test';
import { machine, join, orgFor, T0 } from './fixtures/messaging/nodes.js';
import { contextsOf } from './fixtures/messaging/nodelinks.js';
import { testOrg } from './fixtures/org/orgs.js';
import { createInstallations } from './installationlink.js';
import type { Sent, AskOut } from './messaging/nodelink.js';
import type { RecordLine } from './record.js';
import {
  canApply, directory, installationInput, installationRequest, installationView, isInstallation,
  type DirectoryFacts, type Scope,
} from './installations.js';
import type { OrgPart } from './picture.js';
import type { ProjectConfig } from './projects.js';

function setup() {
  const local = machine('desk');
  join(local, orgFor('bluefin', 'idpBluefin'));
  join(local, orgFor('harbor', 'idpHarbor'));
  join(local, testOrg('quay'));
  const contexts = contextsOf(local).map(c => ({ ...c, keeps: true as const }));
  const organisations = contexts.map((ctx): OrgPart => ({
    name: ctx.name, id: ctx.id, admitted: ctx.at, entry: ctx.entry.number, key: 'here',
    met: ['server', 'old'], signIns: [],
    nodes: [
      { name: 'desk', at: ctx.at, key: 'here', removed: false },
      { name: 'server', at: ctx.at, key: 'peer', removed: false },
      { name: 'new', at: ctx.at, key: 'new', removed: false },
      { name: 'old', at: ctx.at, key: 'old', removed: true },
    ],
  }));
  const pic = { node: 'desk', organisations };
  const facts: DirectoryFacts = {
    contexts, signedAs: () => 'owen@bluefin.example', online: ['server', 'new', 'old'],
    known: { server: { sign: 'peer', box: 'only-here', since: T0, orgs: contexts.map(c => c.id) } },
    nav: { node: 'desk', add: true, held: contexts.map(c => ({ name: c.name, nodes: true, signIn: true })) },
  };
  return { facts, pic };
}

test('membership, verified introductions, presence, sign-in and management are distinct', () => {
  const { facts, pic } = setup();
  const groups = directory(pic, facts);
  const [bluefin, harbor, quay] = groups;
  assert.deepEqual(bluefin?.members.map(m => m.node), ['new', 'server']);
  assert.deepEqual(bluefin?.members[0], { node: 'new', online: true, introduced: false });
  assert.ok(bluefin?.members[1]?.binding && harbor?.members[1]?.binding);
  assert.notEqual(bluefin.members[1].binding, harbor.members[1].binding);
  assert.equal(bluefin.access, 'verify');
  assert.equal(quay?.access, 'membership');
  assert.ok(quay?.manage);
  assert.equal(quay.signIn, false);
  assert.ok(quay.members.every(m => !m.binding));
  assert.doesNotMatch(JSON.stringify(groups), /only-here|owen|peer|issuer|admission/);
  const signedOut = directory(pic, { ...facts, signedAs: () => undefined });
  assert.ok(signedOut[0]?.signIn);
  assert.equal(signedOut[0].access, 'sign-in');
  assert.ok(signedOut.every(g => g.members.every(m => !m.binding)));
  assert.ok(directory(pic, { ...facts, nav: undefined }).every(g => !g.manage));
  pic.organisations[1]!.key = 'removed';
  assert.deepEqual(directory(pic, facts).map(g => g.org), ['bluefin', 'quay']);
});

test('a stale choice cannot address a new account, admission, signing key or disconnected member', () => {
  const { facts, pic } = setup();
  const pick = (d: Partial<DirectoryFacts> = {}) => directory(pic, { ...facts, ...d })[0]?.members[1]?.binding;
  const before = pick();
  assert.ok(before);
  assert.notEqual(before, pick({ signedAs: () => 'mira@bluefin.example' }));
  assert.notEqual(before, pick({ contexts: facts.contexts.map(c => ({ ...c, at: 'later' })) }));
  assert.equal(pick({ online: [] }), undefined);
  const old = facts.known.server!;
  assert.equal(pick({ known: { server: { ...old, sign: 'other' } } }), undefined);
  assert.equal(pick({ known: { server: { ...old, orgs: [] } } }), undefined);
  assert.equal(pick({ known: {} }), undefined);
  assert.notEqual(pick({ known: { server: { ...old, since: T0 + 1 } } }), before);
});

const projects: ProjectConfig[] = [
  { slug: 'shop', agent: 'codex', repos: ['Private/repo'], systemPrompt: 'SECRET', tools: ['orders', 'remote/wiki'],
    mcp: [{ name: 'local', url: 'https://private.example/mcp' }] },
  { slug: 'host', driver: 'host', repos: [], tools: ['private'] },
  { slug: 'other', repos: [], tools: ['private'] },
];
const reg = { projects, tools: ['orders', 'docs', 'wiki', 'local', 'broken', 'private'].map(name =>
  ({ name, url: 'https://private.example/mcp', headers: { Token: 'SECRET' }, risky: name === 'orders' })) };
const scope: Scope = {
  node: 'server', org: 'bluefin', from: 'desk', at: T0, person: 'operator@bluefin.example', stay: 'first',
  version: 'loaded', projectOrg: slug => slug === 'other' ? 'harbor' : 'bluefin', writable: () => true,
  opened: name => ['docs', 'wiki', 'local', 'broken'].includes(name), ready: t => t.name !== 'broken',
};

test('a context view exposes only the intended connections. Changes require the reviewed scope and grant', () => {
  const v = installationView(reg, scope);
  assert.ok(isInstallation(v, 'server', 'bluefin'));
  assert.doesNotMatch(JSON.stringify(v), /secret|private|other|host|harbor|headers|https:|systemPrompt|person|operator|desk|loaded/i);
  assert.deepEqual(v.tools.map(t => t.name), ['orders', 'docs', 'wiki', 'local', 'broken']);
  assert.equal(v.tools[0]?.risky, true);
  assert.equal(v.projects[0]?.direct, 1);
  assert.deepEqual(v.projects[0]?.edit?.connect, ['docs']);
  const edit = { slug: 'shop', revision: v.projects[0]!.edit!.revision, entry: 'docs', action: 'plug' as const };
  assert.ok(canApply(v, edit));
  for (const entry of ['local', 'private', 'wiki', 'broken', 'orders', 'remote/wiki']) assert.ok(!canApply(v, { ...edit, entry }));
  assert.ok(canApply(v, { ...edit, entry: 'orders', action: 'unplug' }));
  for (const changed of [{ version: undefined }, { writable: () => false }, { from: 'vm' }, { stay: 'new' },
    { version: 'later' }, { ready: () => false }, { person: 'sam@bluefin.example' }, { org: 'harbor' }])
    assert.ok(!canApply(installationView(reg, { ...scope, ...changed }), edit));
});

test('strict request and response shapes, including stale organisation entries and unknown fields', () => {
  const binding = 'a'.repeat(64);
  const edit = { revision: binding, action: 'plug', entry: 'docs', slug: 'shop' };
  const input = { installation: 1, entry: 7 };
  assert.deepEqual(installationRequest({ binding }), { binding });
  assert.deepEqual(installationRequest({ binding, edit }), { binding, edit });
  assert.deepEqual(installationInput(input, 7), {});
  assert.deepEqual(installationInput({ ...input, edit }, 7, 'shop'), { edit });
  assert.equal(installationInput(input, 8), undefined);
  assert.equal(installationInput({ ...input, edit }, 7), undefined);
  assert.equal(installationInput({ ...input, edit }, 7, 'other'), undefined);
  for (const bad of [null, [], {}, { binding, org: 'bluefin' }, { binding, to: 'vm' }, { binding, edit, person: 'other' },
    { binding, edit: { ...edit, action: 'define' } }, { binding, edit: { ...edit, entry: 'other/notes' } }])
    assert.equal(installationRequest(bad), undefined);
  const view = installationView(reg, scope);
  const p = view.projects[0]!;
  for (const bad of [undefined, [], { ...view, node: 'other' }, { ...view, org: 'harbor' }, { ...view, installation: 2 },
    { ...view, secret: 'private' }, { ...view, projects: [p, p] }, { ...view, tools: [{ ...view.tools[0], url: 'private' }] },
    ...[{ slug: '<script>' }, { prompt: 'private' }, { tools: [1] }, { edit: { revision: binding, connect: ['broken'] } },
      { edit: { revision: binding, connect: ['wiki'] } }].map(patch => ({ ...view, projects: [{ ...p, ...patch }] }))])
    assert.ok(!isInstallation(bad, scope.node, scope.org));
});

test('implicit context memory and duplicate slugs cannot disclose another project or result in a partial edit', () => {
  const view = installationView({ ...reg, projects: [
    { ...projects[0]!, tools: ['orders', 'memory-shop', 'memory-other', 'memory-host', 'memory-mixed'] },
    ...projects.slice(1), { slug: 'mixed', repos: [], tools: ['private'] },
    { slug: 'mixed', repos: [], organisation: 'harbor' }, { slug: 'docs.v2', repos: [] },
  ] }, scope);
  assert.ok(isInstallation(view, scope.node, scope.org));
  assert.deepEqual(view.projects.map(p => p.slug), ['shop', 'docs.v2']);
  assert.deepEqual(view.projects[0]?.tools, ['orders', 'memory-shop']);
  assert.equal(view.projects[0]?.withheld, 3);
  assert.equal(view.projects[0]?.edit, undefined);
  assert.doesNotMatch(JSON.stringify(view), /private|other|host|mixed|harbor/);
});

test('untrusted peer results, a timeout and a lost sign-in never become a view or trigger another write', async () => {
  const { facts, pic } = setup();
  const records: RecordLine[] = [];
  const calls: AskOut[] = [];
  let signedIn = true;
  let answer: () => Sent = () => ({ ended: 'no answer' });
  const service = createInstallations({
    node: 'desk', contexts: () => facts.contexts, record: { write: l => { records.push(l); } }, clock: () => T0,
    registry: () => reg, version: () => undefined, ready: () => false,
    proofOf: () => signedIn ? { person: 'operator@bluefin.example', proof: {} as never } : undefined,
    link: {
      known: () => ({ nodes: facts.known, listings: {}, peers: {}, held: [] }), online: () => facts.online,
      send: async (to, ask, who) => {
        calls.push(ask);
        assert.equal(to, 'server');
        assert.deepEqual(who, { person: 'web:owner', org: 'bluefin' });
        return answer();
      },
    },
  });
  const binding = service.list(pic, 'web:owner')[0]!.members[1]!.binding!;
  const read = () => service.request(pic, 'web:owner', { binding });
  const edit = { slug: 'shop', action: 'plug', entry: 'docs', revision: 'd'.repeat(64) };
  assert.equal((await service.request(pic, 'web:owner', { binding, node: 'vm' })).ok, false);
  assert.equal(calls.length, 0);
  const unknown = await service.request(pic, 'web:owner', { binding, edit });
  assert.ok(!unknown.ok && unknown.why.includes('not confirmed'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.deadline, T0 + 15_000);
  assert.equal(calls[0]?.on, 'project:server/shop');
  assert.equal(calls[0]?.edit, undefined, 'no legacy edit');
  assert.equal(records[0]?.why, 'no answer');
  const view = installationView(reg, scope);
  for (const bad of [
    { ended: 'refused: not allowed', why: 'PRIVATE' }, { rejected: 'PRIVATE' },
    { ok: true, result: { ...view, private: 'PRIVATE' } }, { ok: true, result: { ...view, org: 'harbor' } },
    { ok: true, result: { ...view, node: 'vm' } }, { ok: true, result: { installation: 1, changed: true } },
  ] as const) {
    answer = () => bad;
    const r = await read();
    assert.equal(r.ok, false);
    assert.doesNotMatch(JSON.stringify(r), /PRIVATE|harbor|shop/);
  }
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE/);
  answer = () => { signedIn = false; return { ok: true, result: view }; };
  assert.equal((await read()).ok, false);
  const count = calls.length;
  assert.equal((await read()).ok, false);
  assert.equal(calls.length, count);
});
