// An isolated node with real rules, state, registry and config history. Nothing
// starts an agent, connects to MCP or changes an installation outside this directory.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createAuthority } from '../../authority.js';
import { createChange } from '../../changeconfig.js';
import type { Config } from '../../config.js';
import { createConfigStore } from '../../confighistory.js';
import { configFingerprint, inventory } from '../../inventory.js';
import { createNodeToolTokens } from '../../nodetools.js';
import { executionPart, type NodePicture } from '../../picture.js';
import { loadProjects } from '../../projects.js';
import { personOf, rulesAtBoot, type NodeSettings } from '../../ruletable.js';
import { Store } from '../../state.js';
import { createToolServer } from '../../toolserve.js';
import { agentConsole } from './console.js';

function setup(t: TestContext, own = () => '') {
  const dir = mkdtempSync(join(tmpdir(), 'aven-console-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'projects.config.json'), markdown = join(dir, 'projects.d', 'shop.md');
  mkdirSync(join(dir, 'projects.d'));
  writeFileSync(markdown, 'Private project instructions');
  writeFileSync(path, JSON.stringify({
    projects: [{ slug: 'shop', repos: ['org/shop'], systemPrompt: 'Registry fallback', mcp: [{ name: 'direct', url: 'https://private.example/mcp' }] }],
    tools: [{ name: 'orders', url: 'https://orders.example/mcp' }, { name: 'direct', url: 'https://direct.example/mcp' }],
  }));
  const env = { AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1' };
  const store = new Store(join(dir, 'state.json'));
  store.setConfigLoaded({ fingerprint: configFingerprint(path), at: new Date().toISOString() });
  const reg = { current: loadProjects(path, env) };
  const settings: NodeSettings = { installation: 'laptop', surfaces: [{ name: 'web', home: 'local', operators: u => u === 'owen' }], operatorControls: true };
  const booted = rulesAtBoot(true, store, settings, env)!;
  const authority = createAuthority({ settings, registry: () => reg.current, state: store, journal: booted.journal, record: booted.record, clock: Date.now, tz: 'UTC',
    organisations: { holds: () => false, member: () => false, validSignIns: () => [], projectOrg: own } });
  const config = createConfigStore({ path, env, registry: reg, state: store });
  const change = createChange({ authority, store: config, env, facts: () => ({ node: 'laptop', held: [], sandboxes: [] }) });
  const denyFetch = async (): Promise<Response> => assert.fail('no MCP request during inspection');
  const tools = createToolServer({ registry: () => reg.current, credentials: { env: {}, tokens: createNodeToolTokens({}, denyFetch), fetchFn: denyFetch, secretValue: () => undefined } });
  const cfg = { configWrites: true, github: { kind: 'none' }, sandbox: { workDir: '/work' } } as Config;
  const api = agentConsole({
    cfg, reg, store, plane: { authority, tools }, person: user => personOf('web', 'local', user, 'local'),
    changes: { authority, node: 'laptop', surface: 'web', change, config, proposals: store, sandboxes: () => [], secretSet: () => false },
    facts: { dependsOnRepos: () => [] },
  });
  const picture = (): NodePicture => ({
    schema: 1, at: new Date().toISOString(), node: 'laptop', hub: { name: 'laptop' }, organisations: [], rules: [], revoked: [],
    doors: { surfaces: ['web'], projects: [{ slug: 'shop', web: true }] }, execution: executionPart(reg.current, {}),
    inventory: inventory(reg.current, store, () => false, {
      operatorControls: true, homeTenants: ['local'], configuredOperators: ['owen'], slack: false, endpoint: false, writes: true,
    }, new Date(), configFingerprint(path)),
  });
  return { api, cfg, picture, config, path, markdown, reg, store };
}

test('operator previews use loaded instructions, leave both files untouched, hide method feedback from a viewer', t => {
  const { api, picture, path, markdown, store } = setup(t);
  const pic = picture();
  const before = configFingerprint(path);
  store.addToolNeed('thread:1', { slug: 'shop', entry: 'direct', direct: true, method: 'by_status', goal: 'Group results' });
  const viewer = api.read(pic, 'sam', []);
  assert.equal(viewer, undefined, 'a node viewer gets no projection of the console');
  assert.equal(api.start(pic, 'sam', { slug: 'shop' }), undefined);
  const owner = api.read(pic, 'owen', []);
  assert.ok(owner);
  assert.equal(owner.needs[0].goal, 'Group results');
  assert.equal(owner.tools[owner.needs[0].row].kind, 'direct');
  assert.doesNotMatch(JSON.stringify([viewer, owner]), /Private project instructions|private.example|Registry fallback/);
  const view = api.start(pic, 'owen', { slug: 'shop', projectDraft: 'Only in this preview' })!;
  assert.match(view.system, /Only in this preview/);
  assert.equal(view.project.source, 'markdown');
  assert.equal(view.project.value, 'Private project instructions');
  assert.equal(configFingerprint(path), before);
  assert.equal(readFileSync(markdown, 'utf8'), view.project.value);
  const id = owner.needs[0].id;
  assert.equal(api.decideNeed('sam', id, false), false);
  assert.equal(api.decideNeed('owen', id, true), true);
  assert.equal(api.read(pic, 'owen', [])!.needs[0].planned, true);
  assert.equal(api.decideNeed('owen', id, false), true);
  assert.equal(api.read(pic, 'owen', [])!.needs.length, 0);
});

test('connect and disconnect share the real authorised writer. An old tab, a direct collision and a hand edit are refused', async t => {
  const { api, cfg, picture, path, config, reg, markdown } = setup(t);
  const pic = picture();
  const revision = api.read(pic, 'owen', [])!.revision;
  assert.ok(revision);
  const body = { slug: 'shop', action: 'plug', entry: 'orders', revision };
  assert.equal((await api.change(pic, 'sam', body, () => true)).ok, false);
  for (const bad of [{ entry: 'direct' }, { entry: 'peer/orders' }, { slug: 'missing' }, { action: 'define' }, { action: 'unplug' },
    { url: 'https://elsewhere.example' }, { revision: 'older' }]) assert.equal((await api.change(pic, 'owen', { ...body, ...bad }, () => true)).ok, false);
  assert.equal(configFingerprint(path), revision);
  const result = await api.change(pic, 'owen', body, () => true);
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(reg.current.projects[0].tools, ['orders']);
  assert.match(readFileSync(path, 'utf8'), /Registry fallback/);
  assert.doesNotMatch(readFileSync(path, 'utf8'), /Private project instructions/);
  assert.equal(api.start(picture(), 'owen', { slug: 'shop' })?.project.source, 'markdown');
  const history = config.read();
  assert.ok(history.ok);
  assert.equal(history.history.length, 1);
  assert.equal((await api.change(picture(), 'owen', { ...body, action: 'unplug' }, () => true)).ok, false);
  const fresh = { ...body, action: 'unplug', revision: api.read(picture(), 'owen', [])!.revision };
  assert.notEqual(fresh.revision, revision);
  const removed = await api.change(picture(), 'owen', fresh, () => true);
  assert.ok(removed.ok, JSON.stringify(removed));
  assert.deepEqual(reg.current.projects[0].tools ?? [], []);
  const after = api.read(picture(), 'owen', [])!.revision;
  cfg.configWrites = false;
  assert.equal((await api.change(picture(), 'owen', { ...body, revision: after }, () => true)).ok, false);
  cfg.configWrites = true;
  writeFileSync(markdown, 'Changed by hand.');
  assert.equal(api.read(picture(), 'owen', [])!.revision, undefined);
  assert.equal((await api.change(picture(), 'owen', { ...body, revision: after }, () => true)).ok, false);
  assert.equal(readFileSync(markdown, 'utf8'), 'Changed by hand.');
});

test('a session revoked while preparing a change cannot write the config', async t => {
  const { api, picture, path, config } = setup(t);
  const pic = picture();
  const revision = api.read(pic, 'owen', [])!.revision;
  const body = { slug: 'shop', action: 'plug', entry: 'orders', revision };
  let checked = false;
  const result = await api.change(pic, 'owen', body, () => { checked = true; return false; });
  assert.equal(checked, true);
  assert.equal(result.ok, false);
  assert.equal(configFingerprint(path), revision);
  const history = config.read();
  assert.ok(history.ok);
  assert.equal(history.history.length, 0);
});

test('duplicate slugs cannot select a different project for preview or editing', async t => {
  const { api, picture, reg, path } = setup(t);
  reg.current.projects.push({ ...reg.current.projects[0], repos: ['org/other'], tools: ['orders'] });
  const pic = picture();
  const data = api.read(pic, 'owen', [])!;
  assert.deepEqual(data.projects.map(p => p.ambiguous), [true, true]);
  assert.deepEqual(data.tools.find(t => t.name === 'orders')?.eligible, []);
  assert.equal(api.start(pic, 'owen', { slug: 'shop' }), undefined);
  const body = { slug: 'shop', action: 'plug', entry: 'orders', revision: data.revision };
  assert.equal((await api.change(pic, 'owen', body, () => true)).ok, false);
  assert.equal(configFingerprint(path), data.revision);
});

test('method requests follow the effective organisation, including a change of DEFAULT_ORG', t => {
  let org = 'north';
  const { api, picture, store } = setup(t, () => org);
  store.addToolNeed('thread:1', { slug: 'shop', org, entry: 'direct', direct: true, method: 'status' });
  const read = () => api.read(picture(), 'owen', [])!;
  assert.equal(read().projects[0].org, 'north');
  assert.ok(read().needs[0].row >= 0);
  org = 'south';
  assert.equal(read().projects[0].org, 'south');
  assert.equal(read().needs[0].row, -1);
});
