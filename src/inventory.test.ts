// The inventory document and its table (OpenSpec agent-inventory, tasks 1.1–1.7, 3.1, 3.3; shared-tools 5.1 and
// chat-write-path 5.4, the tool part, at the end). Pure: a registry built here, the state as state.json holds it (a
// real Store over a temporary file), the environment as names that are set, a tool's secrets as names it holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { bareUrl, configFingerprint, configPart, inventory, inventoryText, NOT_COVERED, onlyProject, type InventoryDocument, type InventorySettings, type KeptAnswer } from './inventory.js';
import { loadProjects, type ProjectConfig, type ProjectsRegistry } from './projects.js';
import { Store } from './state.js';
import { DEFAULT_GRANT_MS, type GrantRecord } from './grants.js';
import type { OperatorEntry } from './operators.js';

const NOW = new Date('2026-03-02T14:10:00Z');
// The shapes of src/grants.test.ts (`grant`) and src/operators.test.ts (`entry`), as state.json keeps them.
const T0 = Date.parse('2026-03-02T14:00:00Z');
const grant = (o: Partial<GrantRecord> = {}): GrantRecord => ({
  slug: 'shop',
  capability: 'workflows',
  at: new Date(T0).toISOString(),
  until: new Date(T0 + DEFAULT_GRANT_MS).toISOString(),
  by: 'U_DANA',
  channel: 'C_SHOP',
  ...o,
});
const entry = (user: string, by = 'UDANA'): OperatorEntry => ({ user, by, at: '2026-03-02T10:00:00.000Z' });

/** A Store over a state.json with exactly these records. */
function stateWith(data: Record<string, unknown> = {}): Store {
  const path = join(mkdtempSync(join(tmpdir(), 'inventory-')), 'state.json');
  writeFileSync(path, JSON.stringify({ projects: {}, ...data }));
  return new Store(path);
}
const settings = (o: Partial<InventorySettings> = {}): InventorySettings => ({ operatorControls: false, homeTenants: [], configuredOperators: [], slack: true, endpoint: false, ...o });
const hasOf = (env: Record<string, string>) => (name: string) => (env[name] ?? '') !== '';
const project = (slug: string, o: Partial<ProjectConfig> = {}): ProjectConfig => ({ slug, repos: [`Harbor/${slug}`], ...o });

const shop = project('shop', {
  repos: ['Harbor/shop', 'Harbor/shop-theme'],
  cliVersion: '2.1.314',
  sandbox: { dind: true, mounts: ['/srv/harbor/assets:/assets'], image: 'ghcr.example/harbor/laravel:1' },
  mcp: [{ name: 'gw', url: 'https://gateway.example/gw/shop/mcp', headers: { Authorization: 'Bearer ${GATEWAY_KEY_SHOP}' } }],
});
const booking = project('booking', { gitFlow: 'direct' });
const twoProjects: ProjectsRegistry = { projects: [shop, booking] };

test('Scenario: Two projects — shop, then booking, each with its repositories, MCP entries, git flow, sandbox options and CLI pin', () => {
  const doc = inventory(twoProjects, stateWith(), hasOf({}), settings({ cliVersion: '2.1.300' }), NOW);
  assert.deepEqual(doc.projects.map((p) => p.slug), ['shop', 'booking'], "the registry's order");
  const [s, b] = doc.projects;
  assert.deepEqual(s!.repos, ['Harbor/shop', 'Harbor/shop-theme']);
  assert.equal(s!.gitFlow, 'pr', 'no gitFlow in the config: the PR flow');
  assert.equal(b!.gitFlow, 'direct');
  assert.deepEqual(s!.sandbox, { privileged: true, dind: true, mounts: [{ source: '/srv/harbor/assets', target: '/assets', mode: 'ro' }], image: 'ghcr.example/harbor/laravel:1' });
  assert.deepEqual(b!.sandbox, { privileged: false, dind: false, mounts: [] });
  assert.deepEqual(s!.cli, { version: '2.1.314', source: 'project' }, "the project's pin wins");
  assert.deepEqual(b!.cli, { version: '2.1.300', source: 'installation' });
  assert.equal(inventory(twoProjects, stateWith(), hasOf({}), settings(), NOW).projects[1]!.cli, undefined, 'no pin anywhere: none shown');
  assert.deepEqual(s!.mcp.map((e) => e.name), ['gw']);
  const text = inventoryText(doc);
  assert.ok(text.indexOf('\nshop\n') < text.indexOf('\nbooking\n'));
  assert.match(text, /repos {5}Harbor\/shop, Harbor\/shop-theme · git flow pr/);
  assert.match(text, /sandbox {3}docker-in-docker · image ghcr\.example\/harbor\/laravel:1\n {12}mount \/srv\/harbor\/assets → \/assets \(ro\)/);
});

test('Scenario: A project with no MCP entries — its entry says it has none, and the entry is still printed', () => {
  const doc = inventory(twoProjects, stateWith(), hasOf({}), settings(), NOW);
  assert.deepEqual(doc.projects[1]!.mcp, []);
  const block = inventoryText(doc).split('\nbooking\n')[1]!;
  assert.match(block, /^ {2}mcp {7}none$/m);
});

test('Scenario: A remote entry with an authorization header — gw, kind remote, the URL, the header name and the reference; neither the word after Bearer nor the value', () => {
  const env = { GATEWAY_KEY_SHOP: 'the-gateway-key-value' };
  const doc = inventory(twoProjects, stateWith(), hasOf(env), settings(), NOW);
  assert.deepEqual(doc.projects[0]!.mcp[0], { name: 'gw', kind: 'remote', url: 'https://gateway.example/gw/shop/mcp', headers: [{ key: 'Authorization', refs: [{ name: 'GATEWAY_KEY_SHOP', set: true }] }] });
  const text = inventoryText(doc);
  assert.match(text, /gw — remote https:\/\/gateway\.example\/gw\/shop\/mcp\n {14}header Authorization: GATEWAY_KEY_SHOP \(set\)/);
  for (const out of [text, JSON.stringify(doc)]) {
    assert.ok(!out.includes('the-gateway-key-value'), "the variable's value");
    assert.ok(!out.includes('Bearer'), 'the header value as written');
  }
});

test('Scenario: A value written into the config — the header is marked literal and not printed', () => {
  const reg: ProjectsRegistry = { projects: [project('shop', { mcp: [{ name: 'grafana', url: 'https://grafana.example/mcp', headers: { 'X-Grafana-Org': 'harbor-ops-42' } }] })] };
  const doc = inventory(reg, stateWith(), hasOf({}), settings(), NOW);
  assert.deepEqual(doc.projects[0]!.mcp[0]!.headers, [{ key: 'X-Grafana-Org', refs: [], literal: true }]);
  assert.equal(doc.totals.unsetReferences, 0, 'a literal is not a reference');
  const text = inventoryText(doc);
  assert.match(text, /header X-Grafana-Org: literal value \(not shown\)/);
  assert.ok(!text.includes('harbor-ops-42') && !JSON.stringify(doc).includes('harbor-ops-42'));
});

test('Scenario: A reference the environment does not set — shown unset, and the totals count one unset reference', () => {
  const doc = inventory(twoProjects, stateWith(), hasOf({ GATEWAY_KEY_SHOP: '' }), settings(), NOW);
  assert.deepEqual(doc.projects[0]!.mcp[0]!.headers, [{ key: 'Authorization', refs: [{ name: 'GATEWAY_KEY_SHOP', set: false }] }], 'an empty value is unset, as the bot would send an empty header');
  assert.equal(doc.totals.unsetReferences, 1);
  const text = inventoryText(doc);
  assert.match(text, /header Authorization: GATEWAY_KEY_SHOP \(UNSET\)/);
  assert.match(text, /^Inventory of this installation at 2026-03-02 14:10 UTC — 2 projects, 1 MCP entry, 1 unset reference, 0 active grants$/m);
  // One name twice in an entry is one unset credential; a second name is a second.
  const twice: ProjectsRegistry = { projects: [project('shop', { mcp: [{ name: 'gw', url: 'https://gateway.example/mcp', headers: { Authorization: 'Bearer ${K}', 'X-Key': '${K}:${L}' } }] })] };
  assert.equal(inventory(twice, stateWith(), hasOf({}), settings(), NOW).totals.unsetReferences, 2);
});

test('Scenario: A gateway route without a client pair — the client pair is unset and counted; the project pair, the installation pair and a half pair', () => {
  const route = (slug: string): ProjectConfig =>
    project(slug, { mcp: [{ name: 'tracker', url: `https://gateway.example/gw/${slug}/mcp`, auth: 'gateway-m2m', oauth: { tokenUrl: 'https://login.harbor.example/oauth2/token?tenant=x', scope: `gateway/${slug}`, audience: `https://gateway.example/gw/${slug}/mcp` } }] });
  const reg: ProjectsRegistry = { projects: [route('booking')] };
  const none = inventory(reg, stateWith(), hasOf({}), settings(), NOW);
  assert.deepEqual(none.projects[0]!.mcp[0], {
    name: 'tracker',
    kind: 'gateway',
    url: 'https://gateway.example/gw/booking/mcp',
    token: { url: 'https://login.harbor.example/oauth2/token', scope: 'gateway/booking', audience: 'https://gateway.example/gw/booking/mcp', client: { set: false } },
  });
  assert.equal(none.totals.unsetReferences, 1);
  assert.match(inventoryText(none), /client pair UNSET — neither GATEWAY_OAUTH_BOOKING_ID \+ GATEWAY_OAUTH_BOOKING_SECRET nor GATEWAY_OAUTH_ID \+ GATEWAY_OAUTH_SECRET/);
  assert.match(inventoryText(none), /token from https:\/\/login\.harbor\.example\/oauth2\/token · scope gateway\/booking · audience https:\/\/gateway\.example\/gw\/booking\/mcp/);
  const client = (env: Record<string, string>) => inventory(reg, stateWith(), hasOf(env), settings(), NOW).projects[0]!.mcp[0]!.token!.client;
  assert.deepEqual(client({ GATEWAY_OAUTH_BOOKING_ID: 'a', GATEWAY_OAUTH_BOOKING_SECRET: 'b' }), { set: true, pair: 'project' });
  assert.deepEqual(client({ GATEWAY_OAUTH_ID: 'a', GATEWAY_OAUTH_SECRET: 'b' }), { set: true, pair: 'installation' });
  assert.deepEqual(client({ GATEWAY_OAUTH_BOOKING_ID: 'a', GATEWAY_OAUTH_ID: 'a', GATEWAY_OAUTH_SECRET: 'b' }), { set: false, half: true }, 'a half pair never falls back (gwtoken.ts)');
  assert.deepEqual(client({ GATEWAY_OAUTH_ID: 'a' }), { set: false });
  const half = inventory(reg, stateWith(), hasOf({ GATEWAY_OAUTH_BOOKING_SECRET: 'b' }), settings(), NOW);
  assert.match(inventoryText(half), /client pair UNSET — only one half of GATEWAY_OAUTH_BOOKING_ID \+ GATEWAY_OAUTH_BOOKING_SECRET is set/);
  assert.match(inventoryText(inventory(reg, stateWith(), hasOf({ GATEWAY_OAUTH_ID: 'a', GATEWAY_OAUTH_SECRET: 'b' }), settings(), NOW)), /client pair GATEWAY_OAUTH_ID \+ GATEWAY_OAUTH_SECRET \(set, the installation's\)/);
});

test('each kind: a local command shows its program and env keys, never its arguments; a URL loses user info, query and fragment', () => {
  const reg: ProjectsRegistry = {
    projects: [project('shop', { mcp: [{ name: 'grafana', command: 'npx', args: ['-y', 'mcp-grafana', '--org', 'harbor-ops'], env: { GRAFANA_TOKEN: '${GRAFANA_TOKEN}', GRAFANA_URL: 'https://grafana.harbor.example' } }] })],
  };
  const doc = inventory(reg, stateWith(), hasOf({ GRAFANA_TOKEN: 'x' }), settings(), NOW);
  assert.deepEqual(doc.projects[0]!.mcp[0], { name: 'grafana', kind: 'command', command: 'npx', env: [{ key: 'GRAFANA_TOKEN', refs: [{ name: 'GRAFANA_TOKEN', set: true }] }, { key: 'GRAFANA_URL', refs: [], literal: true }] });
  assert.ok(!JSON.stringify(doc).includes('mcp-grafana') && !inventoryText(doc).includes('harbor-ops'));
  assert.match(inventoryText(doc), /grafana — local command npx\n {14}env GRAFANA_TOKEN: GRAFANA_TOKEN \(set\)\n {14}env GRAFANA_URL: literal value \(not shown\)/);
  assert.equal(bareUrl('https://owen:pw@gateway.example:8443/gw/shop/mcp?key=abc#frag'), 'https://gateway.example:8443/gw/shop/mcp');
  assert.equal(bareUrl('not a url'), '(not a URL)');
  assert.equal(bareUrl('mailto:owen@harbor.example'), '(not an http URL)');
  assert.equal(inventory({ projects: [project('shop', { mcp: [{ name: 'x', command: 'run', url: 'http://127.0.0.1:3416/mcp' }] })] }, stateWith(), hasOf({}), settings(), NOW).projects[0]!.mcp[0]!.kind, 'remote', 'a url wins, as buildMcpServers reads it');
});

// Task 1.3: the one test that would catch a value reaching either form by any path.
test('no secret: a marker in every header, environment value, URL credential and argument is in neither the JSON nor the text form', () => {
  const M = 'ZZMARKERZZ';
  const reg: ProjectsRegistry = {
    projects: [
      project('shop', {
        mcp: [
          { name: 'gw', url: `https://owen:${M}@gateway.example/gw/shop/mcp?token=${M}#${M}`, headers: { Authorization: `Bearer ${M}`, 'X-Key': `\${GATEWAY_KEY_SHOP}-${M}`, 'X-Org': M } },
          { name: 'local', command: 'npx', args: ['--token', M], env: { TOKEN: M, MIXED: `${M}\${GRAFANA_TOKEN}` } },
          { name: 'tracker', url: `https://gateway.example/gw/shop/t?k=${M}`, auth: 'gateway-m2m', oauth: { tokenUrl: `https://u:${M}@login.harbor.example/token?x=${M}`, scope: 'gateway/shop' } },
        ],
      }),
    ],
  };
  const env = { GATEWAY_KEY_SHOP: M, GRAFANA_TOKEN: M, GATEWAY_OAUTH_SHOP_ID: M, GATEWAY_OAUTH_SHOP_SECRET: M };
  const doc = inventory(reg, stateWith(), hasOf(env), settings(), NOW);
  const json = JSON.stringify(doc, null, 2);
  const text = inventoryText(doc);
  assert.ok(!json.includes(M), json);
  assert.ok(!text.includes(M), text);
  assert.match(text, /GATEWAY_KEY_SHOP \(set\)/, 'the names are there, the values are not');
});

test('Scenario: A messaging project that may not send — host lists the messaging tools receive-only; sources gives its kinds and the daemon; a declared entry is shown instead', () => {
  const reg: ProjectsRegistry = {
    projects: [
      project('shop', { messaging: { send: true } }),
      project('booking', { messaging: { accept: ['shop'] }, sources: { youtrack: { url: 'https://yt.example', projects: ['BK'] }, jira: { site: 'harbor.atlassian.example' }, daemon: { url: 'http://127.0.0.1:3416', tokenEnv: 'SOURCES_DAEMON_TOKEN' } } }),
      project('caldora', { mcp: [{ name: 'host', command: 'own-host' }, { name: 'sources', url: 'https://daemon.example/mcp' }], sources: { youtrack: { url: 'https://yt.example', projects: ['CD'] } } }),
      project('clientsite'),
    ],
  };
  const doc = inventory(reg, stateWith(), hasOf({}), settings(), NOW);
  const served = Object.fromEntries(doc.projects.map((p) => [p.slug, p.served]));
  assert.deepEqual(served.shop, [{ server: 'host', brain: true, messaging: 'send' }]);
  assert.deepEqual(served.booking, [{ server: 'host', brain: true, messaging: 'receive-only' }, { server: 'sources', kinds: ['youtrack', 'jira'], daemon: true }], 'kinds in SOURCE_KINDS order');
  assert.deepEqual(served.caldora, [{ server: 'host', declared: true }, { server: 'sources', declared: true }], "a project's own entry of either name");
  assert.deepEqual(served.clientsite, [{ server: 'host', brain: true }], 'no messaging block: brain_history alone');
  // Where the bot may write its configuration, a session's `host` has `propose_change` too: the bot's own server only.
  const writing = inventory(reg, stateWith(), hasOf({}), settings({ writes: true }), NOW);
  const proposes = Object.fromEntries(writing.projects.map((p) => [p.slug, p.served[0]]));
  assert.deepEqual(proposes.clientsite, { server: 'host', brain: true, proposes: true });
  assert.deepEqual(proposes.shop, { server: 'host', brain: true, proposes: true, messaging: 'send' });
  assert.deepEqual(proposes.caldora, { server: 'host', declared: true }, "the project's own `host` entry serves, and the bot's tool is not there");
  assert.match(inventoryText(writing), /served {4}host — brain_history; propose_change; messaging, may send\n/);
  assert.match(inventoryText(writing), /served {4}host — brain_history; propose_change\n/);
  assert.doesNotMatch(inventoryText(doc), /propose_change/, 'and nowhere without it');
  const text = inventoryText(doc);
  assert.match(text, /served {4}host — brain_history; messaging, receive-only\n {12}sources — youtrack, jira; the data is with a daemon/);
  assert.match(text, /served {4}host — the project's own entry\n {12}sources — the project's own entry/);
});

test('Scenario: No workspaces block — every entry says the home workspace alone sees the project', () => {
  const doc = inventory(twoProjects, stateWith(), hasOf({}), settings({ homeTenants: ['T0HARBOR'] }), NOW);
  for (const p of doc.projects) assert.deepEqual(p.reach.workspaces, [{ tenant: 'T0HARBOR', home: true, drive: { mode: 'open', users: [], admins: [] } }]);
  // The settings name no home id (a static-token Slack installation): the home workspace, by that name.
  const unnamed = inventory(twoProjects, stateWith(), hasOf({}), settings(), NOW);
  for (const p of unnamed.projects) assert.deepEqual(p.reach.workspaces, [{ tenant: null, home: true, drive: { mode: 'open', users: [], admins: [] } }]);
  assert.match(inventoryText(unnamed), /reach {5}workspace home \(its id is not in the settings\) — open/);
  // Home's own allow-list is read from the state.
  const restricted = inventory(twoProjects, stateWith({ teamAccess: { T0HARBOR: { mode: 'allowlist', users: ['U0SAM'], admins: ['U0OWEN'] } } }), hasOf({}), settings({ homeTenants: ['T0HARBOR'] }), NOW);
  assert.deepEqual(restricted.projects[0]!.reach.workspaces[0]!.drive, { mode: 'allowlist', users: ['U0SAM'], admins: ['U0OWEN'] });
});

test('Scenario: A project two workspaces see — both tenants, and for the second the allow-list and its two people', () => {
  const reg: ProjectsRegistry = { projects: [project('monitoring'), project('shop')], workspaces: { T0HARBOR: ['monitoring', 'shop'], T0BLUEFIN: { projects: ['monitoring'], channelPrefix: '' } } };
  const state = stateWith({ teamAccess: { T0BLUEFIN: { mode: 'allowlist', users: ['U0MIRA', 'U0SAM'], admins: [] } }, installations: { T0BLUEFIN: { user: { id: 'U0NORA' } } } });
  const doc = inventory(reg, state, hasOf({}), settings({ homeTenants: ['T0HARBOR'] }), NOW);
  assert.deepEqual(doc.projects[0]!.reach.workspaces, [
    { tenant: 'T0HARBOR', home: true, drive: { mode: 'open', users: [], admins: [] } },
    { tenant: 'T0BLUEFIN', home: false, drive: { mode: 'allowlist', users: ['U0MIRA', 'U0SAM'], admins: [] } },
  ]);
  assert.deepEqual(doc.projects[1]!.reach.workspaces.map((w) => w.tenant), ['T0HARBOR'], 'shop: one tenant');
  assert.match(inventoryText(doc), /workspace T0HARBOR \(home\) — open\n {12}workspace T0BLUEFIN — allow-list: U0MIRA, U0SAM\n/);
  // A client workspace without a record: open, its installer seeded as admin (access.ts defaults).
  const seeded = inventory(reg, stateWith({ installations: { T0BLUEFIN: { user: { id: 'U0NORA' } } } }), hasOf({}), settings({ homeTenants: ['T0HARBOR'] }), NOW);
  assert.deepEqual(seeded.projects[0]!.reach.workspaces[1], { tenant: 'T0BLUEFIN', home: false, drive: { mode: 'open', users: ['U0NORA'], admins: ['U0NORA'] } });
  assert.match(inventoryText(seeded), /workspace T0BLUEFIN — open; admins: U0NORA/);
});

test('an allow-list workspace and OPERATOR_CONTROLS off and on: operators, the everyone rule, accept and the endpoint', () => {
  const reg: ProjectsRegistry = { projects: [project('shop', { messaging: { send: true, accept: ['*', 'bluefin/caldora', 'user:mira@harbor.example', 'group:support'] } })], workspaces: { T0HARBOR: ['shop'] } };
  const state = stateWith({ teamAccess: { T0HARBOR: { mode: 'allowlist', users: ['U0SAM'], admins: ['U0OWEN'] } }, operators: [entry('UOWEN')] });
  const reach = (s: Partial<InventorySettings>) => inventory(reg, state, hasOf({}), settings({ homeTenants: ['T0HARBOR'], ...s }), NOW).projects[0]!.reach;
  assert.deepEqual(reach({}).workspaces[0]!.drive, { mode: 'allowlist', users: ['U0SAM'], admins: ['U0OWEN'] });
  // Off: the chat list is not read; on Slack everyone at home is an operator, whatever the list says.
  assert.deepEqual(reach({}).operators, { named: [], chat: [], everyone: true });
  // Off on Teams or the web: the config's names are the operators, never everyone.
  assert.deepEqual(reach({ slack: false, configuredOperators: ['29:owen-aad'] }).operators, { named: ['29:owen-aad'], chat: [], everyone: false });
  // On: the chat list is in force and ends the everyone rule; an empty list keeps it on Slack.
  assert.deepEqual(reach({ operatorControls: true }).operators, { named: [], chat: [entry('UOWEN')], everyone: false });
  assert.deepEqual(inventory(reg, stateWith(), hasOf({}), settings({ operatorControls: true }), NOW).projects[0]!.reach.operators.everyone, true);
  assert.deepEqual(reach({}).accept, { agents: ['*', 'bluefin/caldora'], people: ['mira@harbor.example'], groups: ['support'] });
  assert.equal(reach({}).endpoint, false);
  assert.equal(reach({ endpoint: true }).endpoint, true);
  const text = inventoryText(inventory(reg, state, hasOf({}), settings({ homeTenants: ['T0HARBOR'], operatorControls: true, configuredOperators: ['owen@harbor.example'], endpoint: true }), NOW));
  assert.match(text, /workspace T0HARBOR \(home\) — allow-list: U0SAM; admins: U0OWEN/);
  assert.match(text, /operators — owen@harbor\.example \(config\), UOWEN \(added in chat by UDANA on 2026-03-02\)/);
  assert.match(text, /accepts — agents \*, bluefin\/caldora; people mira@harbor\.example; groups support/);
  assert.match(text, /people's MCP endpoint — on/);
  assert.match(inventoryText(inventory(reg, state, hasOf({}), settings(), NOW)), /operators — everyone in the home workspace \(nobody named\)/);
});

test('Scenario: A model set in chat — the chat-set model, marked set in chat with who and when; otherwise the installation\'s or the CLI\'s default', () => {
  const state = stateWith({ projectSettings: { shop: { model: { value: 'opus', by: 'U0OWEN', at: '2026-03-01T09:00:00.000Z' }, effort: { value: 'high', by: 'U0MIRA', at: '2026-03-01T10:00:00.000Z' } }, booking: { cliModel: 'claude-sonnet-5-5' } } });
  const on = inventory(twoProjects, state, hasOf({}), settings({ operatorControls: true, claudeModel: 'claude-sonnet-5-5' }), NOW);
  assert.deepEqual(on.projects[0]!.settings, { model: { value: 'opus', source: 'chat', by: 'U0OWEN', at: '2026-03-01T09:00:00.000Z' }, effort: { value: 'high', source: 'chat', by: 'U0MIRA', at: '2026-03-01T10:00:00.000Z' } });
  assert.deepEqual(on.projects[1]!.settings, { model: { value: 'claude-sonnet-5-5', source: 'installation' }, effort: { value: 'medium', source: 'default' } });
  assert.match(inventoryText(on), /model {5}opus, set in chat by U0OWEN on 2026-03-01\n {2}effort {4}high, set in chat by U0MIRA on 2026-03-01/);
  // Without OPERATOR_CONTROLS the chat-set values are not read (tasks.ts sessionModel): the installation's is in force.
  const off = inventory(twoProjects, state, hasOf({}), settings({ claudeModel: 'claude-sonnet-5-5' }), NOW);
  assert.deepEqual(off.projects[0]!.settings.model, { value: 'claude-sonnet-5-5', source: 'installation' });
  // Nothing named anywhere: the CLI's default, by the name a session reported when there is one.
  const bare = inventory(twoProjects, state, hasOf({}), settings(), NOW);
  assert.deepEqual(bare.projects[1]!.settings, { model: { value: 'claude-sonnet-5-5', source: 'default' }, effort: { value: 'medium', source: 'default' } });
  assert.deepEqual(inventory(twoProjects, stateWith(), hasOf({}), settings(), NOW).projects[0]!.settings, { model: { source: 'default' }, effort: { source: 'default' } });
});

test('Scenario: A grant whose time has passed — no active grant; an active one with its capability, end and who gave it; routines with on/off', () => {
  const expired = grant({ until: new Date(T0 - 1).toISOString() });
  const none = inventory(twoProjects, stateWith({ grants: { 'shop:workflows': expired } }), hasOf({}), settings(), NOW);
  assert.deepEqual(none.projects[0]!.grants, []);
  assert.equal(none.totals.activeGrants, 0);
  assert.match(inventoryText(none), /grants {4}none/);
  const live = inventory(twoProjects, stateWith({ grants: { 'shop:workflows': grant(), 'booking:actions': grant({ slug: 'booking', capability: 'actions', until: '2026-03-02T14:05:00.000Z' }) } }), hasOf({}), settings(), NOW);
  assert.deepEqual(live.projects[0]!.grants, [{ capability: 'workflows', at: '2026-03-02T14:00:00.000Z', until: '2026-03-02T14:30:00.000Z', by: 'U_DANA' }]);
  assert.deepEqual(live.projects[1]!.grants, [], 'ended at 14:05, the document is of 14:10');
  assert.equal(live.totals.activeGrants, 1);
  assert.match(inventoryText(live), /grants {4}workflows until 2026-03-02 14:30 UTC, granted by U_DANA/);
  const routine = (id: string, enabled: boolean, kind?: 'task') => ({ id, slug: 'shop', channel: 'C_SHOP', cron: '0 9 * * 1-5', tz: 'Europe/Zurich', spec: 'weekdays 9:00', prompt: 'what changed', enabled, createdBy: 'U0OWEN', createdAt: '2026-03-01T09:00:00.000Z', ...(kind ? { kind } : {}) });
  const withRoutines = inventory(twoProjects, stateWith({ routines: { r1: routine('r1', true), r2: routine('r2', false, 'task') } }), hasOf({}), settings(), NOW);
  assert.deepEqual(withRoutines.projects[0]!.routines, [
    { id: 'r1', kind: 'report', schedule: 'weekdays 9:00', tz: 'Europe/Zurich', on: true },
    { id: 'r2', kind: 'task', schedule: 'weekdays 9:00', tz: 'Europe/Zurich', on: false },
  ]);
  assert.deepEqual(withRoutines.projects[1]!.routines, []);
  assert.ok(!JSON.stringify(withRoutines).includes('what changed'), "a routine's prompt is not part of the inventory");
  assert.match(inventoryText(withRoutines), /routines {2}r1 report "weekdays 9:00" \(Europe\/Zurich\) — on\n {12}r2 task "weekdays 9:00" \(Europe\/Zurich\) — off/);
});

test('Scenario: A reader of the first version — schema 1 and every field the specification names', () => {
  const doc = inventory(twoProjects, stateWith(), hasOf({}), settings({ installation: 'harbor' }), NOW);
  const parsed = JSON.parse(JSON.stringify(doc)) as Record<string, unknown>;
  assert.equal(parsed.schema, 1);
  assert.equal(parsed.installation, 'harbor');
  assert.equal(parsed.at, '2026-03-02T14:10:00.000Z');
  assert.deepEqual(Object.keys(parsed.totals as object), ['projects', 'mcpEntries', 'unsetReferences', 'activeGrants']);
  const p = (parsed.projects as Record<string, unknown>[])[0]!;
  for (const k of ['slug', 'repos', 'gitFlow', 'sandbox', 'cli', 'mcp', 'served', 'reach', 'settings', 'grants', 'routines']) assert.ok(k in p, k);
  for (const k of ['workspaces', 'operators', 'accept', 'endpoint']) assert.ok(k in (p.reach as object), k);
  assert.equal(inventory(twoProjects, stateWith(), hasOf({}), settings(), NOW).installation, undefined, 'no INSTALLATION_ID: no name');
  // One project named: the same fields, the totals over it alone.
  const one = onlyProject(doc, 'booking')!;
  assert.deepEqual(one.projects.map((x) => x.slug), ['booking']);
  assert.deepEqual(one.totals, { projects: 1, mcpEntries: 0, unsetReferences: 0, activeGrants: 0 });
  assert.equal(onlyProject(doc, 'shpo'), undefined);
});

test('a project that reads a whole GitHub organisation says so, in the document and in the table', () => {
  const doc = inventory({ projects: [project('desk', { githubReadOrg: 'Harbor' }), project('shop')] }, stateWith({}), hasOf({}), settings(), NOW);
  assert.equal(doc.projects[0]!.githubReadOrg, 'Harbor');
  assert.equal('githubReadOrg' in doc.projects[1]!, false);
  assert.equal(inventoryText(doc).match(/reads every repository of Harbor on GitHub/g)?.length, 1);
});

test('a project that names its GitHub credential says which, in the document and in the table (project-github-auth)', () => {
  const doc = inventory({ projects: [project('desk', { githubAuth: 'app' }), project('shop')] }, stateWith({}), hasOf({}), settings(), NOW);
  assert.equal(doc.projects[0]!.githubAuth, 'app');
  assert.equal('githubAuth' in doc.projects[1]!, false);
  assert.equal(inventoryText(doc).match(/GitHub through the App/g)?.length, 1);
});

// Task 1.7: the table is pinned byte for byte; re-snapshot on purpose with UPDATE_SNAPSHOTS=1.
test('the text table — a golden text, ending with the line that says what the inventory does not cover', () => {
  const reg: ProjectsRegistry = {
    projects: [
      project('shop', {
        repos: ['Harbor/shop', 'Harbor/shop-theme'],
        cliVersion: '2.1.314',
        mcp: [
          { name: 'gw', url: 'https://gateway.example/gw/shop/mcp', headers: { Authorization: 'Bearer ${GATEWAY_KEY_SHOP}', 'X-Org': 'harbor' } },
          { name: 'grafana', command: 'npx', args: ['-y', 'mcp-grafana'], env: { GRAFANA_TOKEN: '${GRAFANA_TOKEN}' } },
        ],
        messaging: { send: true, accept: ['bluefin/caldora', 'user:mira@harbor.example'] },
        sources: { youtrack: { url: 'https://yt.example', projects: ['SH'] } },
      }),
      project('booking', {
        gitFlow: 'direct',
        sandbox: { dind: true },
        mcp: [{ name: 'tracker', url: 'https://gateway.example/gw/booking/mcp', auth: 'gateway-m2m', oauth: { tokenUrl: 'https://login.harbor.example/oauth2/token', scope: 'gateway/booking' } }],
      }),
    ],
    workspaces: { T0HARBOR: ['shop', 'booking'], T0BLUEFIN: ['booking'] }, // a shared project has no messaging (loadProjects drops it)
  };
  const state = stateWith({
    teamAccess: { T0BLUEFIN: { mode: 'allowlist', users: ['U0MIRA', 'U0SAM'], admins: ['U0NORA'] } },
    operators: [entry('UOWEN')],
    projectSettings: { shop: { model: { value: 'opus', by: 'UOWEN', at: '2026-03-01T09:00:00.000Z' } } },
    grants: { 'shop:workflows': grant() },
    routines: { r1: { id: 'r1', slug: 'booking', channel: 'C_BOOKING', cron: '0 9 * * 1-5', tz: 'Europe/Zurich', spec: 'weekdays 9:00', prompt: 'what changed', enabled: true, createdBy: 'UOWEN', createdAt: '2026-03-01T09:00:00.000Z' } },
  });
  const doc = inventory(reg, state, hasOf({ GATEWAY_KEY_SHOP: 'x', GATEWAY_OAUTH_ID: 'x', GATEWAY_OAUTH_SECRET: 'x' }), settings({ installation: 'harbor', homeTenants: ['T0HARBOR'], operatorControls: true, claudeModel: 'claude-sonnet-5-5', endpoint: true }), NOW);
  const text = inventoryText(doc);
  const golden = new URL('./fixtures/inventory/table.txt', import.meta.url);
  if (process.env.UPDATE_SNAPSHOTS === '1') writeFileSync(golden, `${text}\n`);
  assert.equal(`${text}\n`, readFileSync(golden, 'utf8'), 'the table changed — re-snapshot on purpose with UPDATE_SNAPSHOTS=1');
  assert.equal(text.split('\n').at(-1), NOT_COVERED);
});

// ── the loaded-config record (tasks 3.1, 3.3) ─────────────────────────────────────────────────────────────────
/** A directory holding exactly these files, and the registry's path in it. */
function configDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'inventory-config-'));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return join(dir, 'projects.config.json');
}
const REGISTRY = JSON.stringify(twoProjects);
const FILES = { 'projects.config.json': REGISTRY, 'projects.d/shop.md': 'You work on the Harbor shop.\n', 'projects.d/booking.md': 'You run bookings.\n' };

test('configFingerprint — an edited prompt file changes it, a prompt file for a slug the registry does not list changes it, the same bytes in another directory give the same value', () => {
  const base = configFingerprint(configDir(FILES));
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(configFingerprint(configDir(FILES)), base, 'the same files elsewhere (the ops checkout): the same value');
  assert.notEqual(configFingerprint(configDir({ ...FILES, 'projects.d/shop.md': 'You work on the Harbor shop. Be brief.\n' })), base, 'an edited prompt file');
  assert.notEqual(configFingerprint(configDir({ ...FILES, 'projects.d/caldora.md': 'Not a project here.\n' })), base, 'a prompt for an unknown slug');
  assert.notEqual(configFingerprint(configDir({ ...FILES, 'projects.config.json': JSON.stringify({ projects: [shop] }) })), base, 'the registry');
  // What the load does not read is not part of it: another file beside the prompts, the .env, a nested directory.
  assert.equal(configFingerprint(configDir({ ...FILES, 'projects.d/notes.txt': 'x', '.env': 'GATEWAY_KEY_SHOP=x\n', 'projects.d/old/shop.md': 'x' })), base);
  // A path and its bytes are one entry each: moving a byte from a name into a file is another fingerprint.
  assert.notEqual(configFingerprint(configDir({ 'projects.config.json': REGISTRY, 'projects.d/a.md': 'b' })), configFingerprint(configDir({ 'projects.config.json': REGISTRY, 'projects.d/ab.md': '' })));
  // No registry and no prompt directory: a value all the same — what is wrong with them is the load's to say.
  assert.match(configFingerprint(join(mkdtempSync(join(tmpdir(), 'inventory-config-')), 'projects.config.json')), /^[0-9a-f]{64}$/);
});

test('configFingerprint reads what the loader reads — a symlinked prompt with its target\'s bytes, nothing from a dangling link or from a projects.d that is a file', () => {
  // The loader follows the link (projects.ts: existsSync, readFileSync): an edit to the target is a pending reload.
  const elsewhere = join(mkdtempSync(join(tmpdir(), 'inventory-target-')), 'shop.md');
  writeFileSync(elsewhere, FILES['projects.d/shop.md']);
  const { 'projects.d/shop.md': _, ...rest } = FILES;
  const linked = configDir(rest);
  symlinkSync(elsewhere, join(dirname(linked), 'projects.d', 'shop.md'));
  assert.equal(loadProjects(linked).projects.find((p) => p.slug === 'shop')?.systemPrompt, 'You work on the Harbor shop.');
  const base = configFingerprint(linked);
  assert.equal(base, configFingerprint(configDir(FILES)), 'the same bytes as a plain file');
  writeFileSync(elsewhere, 'You work on the Harbor shop. Be brief.\n');
  assert.equal(loadProjects(linked).projects.find((p) => p.slug === 'shop')?.systemPrompt, 'You work on the Harbor shop. Be brief.');
  assert.notEqual(configFingerprint(linked), base, 'the edited target');
  // A link to nowhere: the loader reads nothing there, and neither does the fingerprint.
  symlinkSync(join(dirname(elsewhere), 'gone.md'), join(dirname(linked), 'projects.d', 'caldora.md'));
  assert.equal(configFingerprint(linked), configFingerprint(configDir({ ...FILES, 'projects.d/shop.md': 'You work on the Harbor shop. Be brief.\n' })));
  // A `projects.d` that is a file: the registry loads (no prompts), and the fingerprint is the registry's alone.
  const flat = configDir({ 'projects.config.json': REGISTRY, 'projects.d': 'not a directory\n' });
  assert.equal(loadProjects(flat).projects.length, 2);
  assert.equal(configFingerprint(flat), configFingerprint(configDir({ 'projects.config.json': REGISTRY })));
});

test('Scenario: A prompt file edited after the last reload — the inventory reports a pending reload, and the text says when the recorded load happened', () => {
  const path = configDir(FILES);
  const loaded = { fingerprint: configFingerprint(path), at: '2026-03-02T09:00:00.000Z', by: 'U0OWEN' };
  const state = stateWith({ configLoaded: loaded });
  const inForce = inventory(twoProjects, state, hasOf({}), settings(), NOW, configFingerprint(path));
  assert.deepEqual(inForce.config, { status: 'in-force', diskFingerprint: loaded.fingerprint, loaded });
  assert.equal(inventoryText(inForce).split('\n').at(-2), 'Config: in force — the files on disk are those the bot loaded at a reload by U0OWEN, 2026-03-02 09:00 UTC');
  writeFileSync(join(dirname(path), 'projects.d/shop.md'), 'You work on the Harbor shop. Be brief.\n');
  const pending = inventory(twoProjects, state, hasOf({}), settings(), NOW, configFingerprint(path));
  assert.equal(pending.config?.status, 'pending');
  assert.notEqual(pending.config?.diskFingerprint, loaded.fingerprint);
  assert.deepEqual(pending.config?.loaded, loaded, 'the recorded load, as recorded');
  assert.equal(
    inventoryText(pending).split('\n').at(-2),
    'Config: RELOAD PENDING — the registry or a prompt file changed after the bot loaded it at a reload by U0OWEN, 2026-03-02 09:00 UTC; /aven reload applies it to new conversations',
  );
  // A start's record names no person.
  const started = inventory(twoProjects, stateWith({ configLoaded: { fingerprint: loaded.fingerprint, at: '2026-03-02T08:00:00.000Z' } }), hasOf({}), settings(), NOW, loaded.fingerprint);
  assert.match(inventoryText(started), /\nConfig: in force — the files on disk are those the bot loaded at its start, 2026-03-02 08:00 UTC\nNot covered:/);
  assert.equal(inventoryText(started).split('\n').at(-1), NOT_COVERED, 'still the last line');
});

test('Scenario: An installation that never recorded a load — unknown, not in force; one project named keeps the installation\'s config part', () => {
  const doc = inventory(twoProjects, stateWith(), hasOf({}), settings(), NOW, 'c'.repeat(64));
  assert.deepEqual(doc.config, { status: 'unknown', diskFingerprint: 'c'.repeat(64) });
  assert.match(inventoryText(doc), /\nConfig: unknown — state\.json holds no recorded load/);
  assert.deepEqual(onlyProject(doc, 'booking')!.config, doc.config);
  assert.deepEqual(configPart('c'.repeat(64), undefined), doc.config);
  // A document built from a registry that is not on disk has no config part, and its table no config line.
  assert.equal('config' in inventory(twoProjects, stateWith(), hasOf({}), settings(), NOW), false);
  assert.ok(!inventoryText(inventory(twoProjects, stateWith(), hasOf({}), settings(), NOW)).includes('Config:'));
});

// ── the tool part (shared-tools 5.1, chat-write-path 5.4) ───────────────────────────────────────────────────
// `vm`'s registry: two tools of its own, `clientsite` (Bluefin) plugging one of them and three of other nodes',
// `ops` plugging a project's memory, `harborsite` plugging nothing. `server` answered in Bluefin; `laptop` only in Harbor.
const vmRegistry = (): ProjectsRegistry => ({
  tools: [
    { name: 'tracker', url: 'https://tracker.example/mcp?team=bluefin', headers: { Authorization: 'Bearer ${secret:TOKEN}', 'X-Team': '${TRACKER_TEAM}' }, risky: false },
    { name: 'deploys', url: 'https://gateway.example/gw/deploys/mcp', oauth: { tokenUrl: 'https://login.bluefin.example/oauth2/token', scope: 'gateway/deploys' }, risky: true },
  ],
  projects: [
    project('clientsite', { repos: ['Bluefin/clientsite'], organisation: 'bluefin', tools: ['tracker', 'server/monitoring', 'server/notes', 'laptop/search'] }),
    project('ops', { repos: ['Bluefin/ops'], tools: ['memory-clientsite'] }),
    project('harborsite', { repos: ['Harbor/harborsite'], organisation: 'harbor' }),
  ],
});
const KEPT: KeptAnswer[] = [
  { holder: 'server', organisation: 'bluefin', at: '2026-03-02T08:00:00.000Z', tools: [{ name: 'notes' }, { name: 'orders', risky: true }] },
  { holder: 'laptop', organisation: 'harbor', at: '2026-03-01T18:30:00.000Z', tools: [{ name: 'search' }] },
];
/** A tool's secrets as `secrets/<tool>/<NAME>` files would be there: `tool/NAME` entries. */
const secretsOf = (...held: string[]) => (tool: string, name: string) => held.includes(`${tool}/${name}`);
/** The same registry with no `tools` list and no `tools` field: today's registry. */
const withoutTools = (reg: ProjectsRegistry): ProjectsRegistry => {
  const { tools: _, ...rest } = reg;
  return { ...rest, projects: reg.projects.map(({ tools: __, ...p }) => p) };
};

test('Scenario: A plugged tool the holder no longer opens — monitoring under clientsite, held by server, not open to it, and the text says what to do', () => {
  const doc = inventory(vmRegistry(), stateWith(), hasOf({}), settings({ installation: 'vm' }), NOW, undefined, { kept: KEPT });
  const clientsite = doc.projects[0]!;
  assert.deepEqual(clientsite.tools, [
    { name: 'tracker' },
    { name: 'monitoring', holder: 'server', kept: { at: '2026-03-02T08:00:00.000Z', lists: false } },
    { name: 'notes', holder: 'server', kept: { at: '2026-03-02T08:00:00.000Z', lists: true } },
    { name: 'search', holder: 'laptop' }, // laptop answered in Harbor only: nothing kept for a Bluefin project
  ]);
  const block = inventoryText(doc).split('\nclientsite\n')[1]!.split('\n\n')[0]!;
  assert.match(
    block,
    /^ {12}monitoring — held by server, NOT OPEN to this node: server's answer of 2026-03-02 08:00 UTC does not list it, so server refuses its calls — ask server's owner to open it again, or take it out of the project's tools$/m,
  );
  assert.match(block, /^ {2}tools {5}tracker — this node's$/m);
  assert.match(block, /^ {12}notes — held by server, open to this node \(server's answer of 2026-03-02 08:00 UTC\)$/m);
  assert.match(block, /^ {12}search — held by laptop; no answer from laptop is kept: whether it opens the tool is unknown/m);
  // No answer kept at all: unknown, never open.
  const none = inventory(vmRegistry(), stateWith(), hasOf({}), settings(), NOW);
  assert.deepEqual(none.projects[0]!.tools![1], { name: 'monitoring', holder: 'server' });
  assert.deepEqual(none.kept, []);
  assert.match(inventoryText(none), /^ {2}kept {6}none — no other node's answer is kept for the projects shown$/m);
});

test('Scenario: A reader of version 1 — a document with tools keeps every field of version 1 with its value; on a registry without tools the new fields are absent', () => {
  const reg = vmRegistry();
  reg.projects[0]!.mcp = [
    { name: 'gw', url: 'https://gateway.example/gw/clientsite/mcp', headers: { Authorization: 'Bearer ${GATEWAY_KEY}', 'X-Org': 'bluefin' } },
    { name: 'orders', url: 'https://gateway.example/gw/orders/mcp', auth: 'gateway-m2m', oauth: { tokenUrl: 'https://login.bluefin.example/oauth2/token', scope: 'gateway/orders' } },
  ];
  const state = stateWith({ grants: { 'clientsite:workflows': grant({ slug: 'clientsite' }) } });
  const s = settings({ installation: 'vm', homeTenants: ['T0BLUEFIN'] });
  const withTools = inventory(reg, state, hasOf({ TRACKER_TEAM: 'x' }), s, NOW, 'c'.repeat(64), { hasSecret: secretsOf('tracker/TOKEN'), kept: KEPT });
  const today = inventory(withoutTools(reg), state, hasOf({ TRACKER_TEAM: 'x' }), s, NOW, 'c'.repeat(64));
  // A program written for version 1 reads the same document once it ignores what it does not know.
  const parsed = JSON.parse(JSON.stringify(withTools)) as InventoryDocument;
  assert.equal(parsed.schema, 1);
  const { tools, kept, ...known } = parsed;
  assert.ok(tools && kept, 'the new fields are there');
  assert.equal(parsed.projects[0]!.organisation, 'bluefin', "a project's organisation, with the tool part");
  assert.deepEqual({ ...known, projects: known.projects.map(({ tools: _, organisation: __, ...p }) => p) }, JSON.parse(JSON.stringify(today)), 'every field it knew, with its value');
  // Without tools: the new fields absent, not empty — and the secrets and kept answers handed in change nothing.
  const handedIn = inventory(withoutTools(reg), state, hasOf({ TRACKER_TEAM: 'x' }), s, NOW, 'c'.repeat(64), { hasSecret: () => true, kept: KEPT });
  for (const doc of [today, handedIn]) {
    assert.equal('tools' in doc, false);
    assert.equal('kept' in doc, false);
    assert.ok(doc.projects.every((p) => !('tools' in p) && !('organisation' in p)), "the registry's organisation is not shown without the tool part");
    assert.equal('kept' in onlyProject(doc, 'clientsite')!, false, 'nor added by naming one project');
  }
  assert.equal(JSON.stringify(handedIn, null, 2), JSON.stringify(today, null, 2), 'the JSON form, byte for byte');
  assert.equal(inventoryText(handedIn), inventoryText(today), 'the text form, byte for byte');
  assert.ok(!inventoryText(today).includes('this node'));
  // The totals keep their meaning: over the projects' MCP entries, not the node's tools.
  assert.deepEqual(withTools.totals, today.totals);
  // One project named, on a registry without tools: the same view as before the tool part.
  assert.equal(JSON.stringify(onlyProject(handedIn, 'clientsite')), JSON.stringify(onlyProject(today, 'clientsite')));
});

test("Scenario: One project can be named — with the tool part, its view keeps the node's own tools and only the kept answers its plugged tools read: none of another organisation", () => {
  const kept: KeptAnswer[] = [...KEPT, { holder: 'quay', organisation: 'harbor', at: '2026-03-02T08:00:00.000Z', tools: [{ name: 'tides' }] }];
  const doc = inventory(vmRegistry(), stateWith(), hasOf({}), settings({ installation: 'vm' }), NOW, undefined, { kept });
  const holders = (d: InventoryDocument) => d.kept!.map((k) => `${k.holder} in ${k.organisation}`);
  assert.deepEqual(holders(doc), ['server in bluefin', 'laptop in harbor', 'quay in harbor'], 'the whole picture: every kept answer');
  // harborsite (Harbor) plugs nothing: no kept answer is its, and its view names no other holder nor what it opens.
  const harbor = onlyProject(doc, 'harborsite')!;
  assert.deepEqual(harbor.kept, []);
  assert.deepEqual(harbor.tools, doc.tools, "the node's own tools are the node's (shared-tools D19): in every project's view");
  const text = inventoryText(harbor);
  assert.match(text, /^ {2}kept {6}none — no other node's answer is kept for the projects shown$/m);
  for (const other of ['server', 'laptop', 'quay', 'notes', 'orders', 'tides', ' in bluefin']) assert.ok(!text.includes(other), `${other} in: ${text}`);
  const json = JSON.stringify(harbor);
  for (const other of ['"holder"', ':"server"', 'laptop', 'quay', 'notes', 'orders', 'tides']) assert.ok(!json.includes(other), `${other} in: ${json}`);
  // clientsite (Bluefin) plugs server's and laptop's tools: server's Bluefin answer alone — laptop answered in Harbor only.
  assert.deepEqual(holders(onlyProject(doc, 'clientsite')!), ['server in bluefin']);
  assert.match(inventoryText(onlyProject(doc, 'clientsite')!), /^ {2}kept {6}server in bluefin, answer of 2026-03-02 08:00 UTC — opens notes, orders \(risky\)$/m);
  // A Harbor project plugging laptop's tool reads laptop's Harbor answer, not quay's: a holder it does not plug from.
  const reg = vmRegistry();
  reg.projects[2]!.tools = ['laptop/search'];
  assert.deepEqual(holders(onlyProject(inventory(reg, stateWith(), hasOf({}), settings(), NOW, undefined, { kept }), 'harborsite')!), ['laptop in harbor']);
  // ops names no organisation (it plugs a memory alone): another node's answer is never its.
  assert.deepEqual(onlyProject(doc, 'ops')!.kept, []);
  assert.equal('organisation' in onlyProject(doc, 'ops')!.projects[0]!, false);
  assert.equal(onlyProject(doc, 'stray'), undefined);
});

test("the node's tools — as an MCP entry is shown: name, bare address, risky, the names its credentials reference and whether each is set", () => {
  const doc = inventory(vmRegistry(), stateWith(), hasOf({ TRACKER_TEAM: 'x' }), settings(), NOW, undefined, { hasSecret: secretsOf('tracker/TOKEN'), kept: KEPT });
  assert.deepEqual(doc.tools, [
    {
      name: 'tracker',
      kind: 'remote',
      url: 'https://tracker.example/mcp',
      risky: false,
      headers: [
        { key: 'Authorization', refs: [{ name: 'TOKEN', set: true, secret: true }] },
        { key: 'X-Team', refs: [{ name: 'TRACKER_TEAM', set: true }] },
      ],
    },
    { name: 'deploys', kind: 'gateway', url: 'https://gateway.example/gw/deploys/mcp', risky: true, token: { url: 'https://login.bluefin.example/oauth2/token', scope: 'gateway/deploys', client: { set: false } } },
  ]);
  assert.deepEqual(doc.kept, [
    { holder: 'server', organisation: 'bluefin', at: '2026-03-02T08:00:00.000Z', tools: [{ name: 'notes', risky: false }, { name: 'orders', risky: true }] },
    { holder: 'laptop', organisation: 'harbor', at: '2026-03-01T18:30:00.000Z', tools: [{ name: 'search', risky: false }] },
  ]);
  // A gateway route of the node is minted with the installation's pair alone: a project's pair never counts.
  const pair = (env: Record<string, string>) => inventory(vmRegistry(), stateWith(), hasOf(env), settings(), NOW).tools![1]!.token!.client;
  assert.deepEqual(pair({ GATEWAY_OAUTH_ID: 'a', GATEWAY_OAUTH_SECRET: 'b' }), { set: true, pair: 'installation' });
  assert.deepEqual(pair({ GATEWAY_OAUTH_ID: 'a' }), { set: false });
  assert.deepEqual(pair({ GATEWAY_OAUTH_CLIENTSITE_ID: 'a', GATEWAY_OAUTH_CLIENTSITE_SECRET: 'b' }), { set: false });
  // A secret is the tool's own: another tool's file of that name sets nothing here.
  assert.equal(inventory(vmRegistry(), stateWith(), hasOf({}), settings(), NOW, undefined, { hasSecret: secretsOf('deploys/TOKEN') }).tools![0]!.headers![0]!.refs[0]!.set, false);
  // Without a predicate no secret reads set: never a value claimed that may not be there.
  assert.equal(inventory(vmRegistry(), stateWith(), hasOf({}), settings(), NOW).tools![0]!.headers![0]!.refs[0]!.set, false);
  // An MCP entry's `${secret:NAME}` is no reference: buildMcpServers sends it as written, so it stays a literal.
  const entry = inventory({ projects: [project('shop', { mcp: [{ name: 'gw', url: 'https://gateway.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } }] })] }, stateWith(), hasOf({}), settings(), NOW);
  assert.deepEqual(entry.projects[0]!.mcp[0]!.headers, [{ key: 'Authorization', refs: [], literal: true }]);
});

test('Scenario: Not set yet — the picture lists a secret with no value on this machine as unset, names the command that sets it, and counts a set one as set', () => {
  const unset = inventoryText(inventory(vmRegistry(), stateWith(), hasOf({}), settings(), NOW, undefined, { hasSecret: secretsOf() }));
  assert.match(unset, /^ {14}header Authorization: secret TOKEN \(UNSET — calls fail until aven secret set tracker TOKEN is run on this machine\)$/m);
  assert.match(unset, /^ {14}header X-Team: TRACKER_TEAM \(UNSET\)$/m);
  assert.match(unset, /^ {14}client pair UNSET — GATEWAY_OAUTH_ID \+ GATEWAY_OAUTH_SECRET, the installation's, which a node's tool is minted with$/m);
  const set = inventoryText(inventory(vmRegistry(), stateWith(), hasOf({ GATEWAY_OAUTH_ID: 'a', GATEWAY_OAUTH_SECRET: 'b' }), settings(), NOW, undefined, { hasSecret: secretsOf('tracker/TOKEN') }));
  assert.match(set, /^ {14}header Authorization: secret TOKEN \(set\)$/m);
  assert.match(set, /^ {14}client pair GATEWAY_OAUTH_ID \+ GATEWAY_OAUTH_SECRET \(set, the installation's\)$/m);
});

test("no secret in the tool part: a marker in every header, environment value, address and the kept answers' neighbours is in neither form", () => {
  const M = 'ZZMARKERZZ';
  const reg: ProjectsRegistry = {
    tools: [
      { name: 'tracker', url: `https://tracker.example/mcp?key=${M}#${M}`, headers: { Authorization: `Bearer \${secret:TOKEN}-${M}`, 'X-Key': `\${TRACKER_KEY}${M}`, 'X-Org': M }, risky: false },
      { name: 'deploys', url: `https://gateway.example/gw/deploys/mcp?k=${M}`, oauth: { tokenUrl: `https://login.bluefin.example/token?x=${M}`, scope: 'gateway/deploys' }, risky: true },
    ],
    projects: [project('clientsite', { organisation: 'bluefin', tools: ['tracker', 'server/monitoring'] })],
  };
  const doc = inventory(reg, stateWith(), hasOf({ TRACKER_KEY: M, GATEWAY_OAUTH_ID: M, GATEWAY_OAUTH_SECRET: M }), settings(), NOW, undefined, { hasSecret: () => true, kept: KEPT });
  const json = JSON.stringify(doc, null, 2);
  const text = inventoryText(doc);
  assert.ok(!json.includes(M), json);
  assert.ok(!text.includes(M), text);
  assert.match(text, /header Authorization: secret TOKEN \(set\)/, 'the names are there, the values are not');
  assert.match(text, /header X-Org: literal value \(not shown\)/);
});

test('the text table with tools — a golden text: this node\'s tools and kept answers, then each project\'s plugged tools', () => {
  const doc = inventory(vmRegistry(), stateWith(), hasOf({ TRACKER_TEAM: 'x' }), settings({ installation: 'vm', homeTenants: ['T0BLUEFIN'] }), NOW, undefined, { hasSecret: secretsOf(), kept: KEPT });
  const text = inventoryText(doc);
  const golden = new URL('./fixtures/inventory/tools.txt', import.meta.url);
  if (process.env.UPDATE_SNAPSHOTS === '1') writeFileSync(golden, `${text}\n`);
  assert.equal(`${text}\n`, readFileSync(golden, 'utf8'), 'the table changed — re-snapshot on purpose with UPDATE_SNAPSHOTS=1');
  assert.equal(text.split('\n').at(-1), NOT_COVERED);
});

// codex-agent-hardening D7: a Codex project's model and effort in force — Codex's, always by name.
test('settings — a Codex project: the chat-set Codex value, else CODEX_MODEL / CODEX_EFFORT, else the built-in defaults', () => {
  const orchard = project('orchard', { agent: 'codex' });
  const reg: ProjectsRegistry = { projects: [orchard] };
  const at = { by: 'U0OWEN', at: '2026-03-01T09:00:00.000Z' };
  const none = inventory(reg, stateWith(), hasOf({}), settings({ operatorControls: true, claudeModel: 'claude-sonnet-5-5' }), NOW);
  assert.deepEqual(none.projects[0]!.settings, { model: { value: 'gpt-6.3-astra', source: 'default' }, effort: { value: 'medium', source: 'default' } });
  const env = inventory(reg, stateWith(), hasOf({}), settings({ operatorControls: true, codexModel: 'gpt-6-luna', codexEffort: 'low' }), NOW);
  assert.deepEqual(env.projects[0]!.settings, { model: { value: 'gpt-6-luna', source: 'installation' }, effort: { value: 'low', source: 'installation' } });
  // A Claude name left from before the project changed agents is not in force; a Codex one is.
  const claudeName = inventory(reg, stateWith({ projectSettings: { orchard: { model: { value: 'opus', ...at } } } }), hasOf({}), settings({ operatorControls: true }), NOW);
  assert.deepEqual(claudeName.projects[0]!.settings.model, { value: 'gpt-6.3-astra', source: 'default' });
  const chat = inventory(reg, stateWith({ projectSettings: { orchard: { model: { value: 'gpt-6.2-sol', ...at } } } }), hasOf({}), settings({ operatorControls: true }), NOW);
  assert.deepEqual(chat.projects[0]!.settings.model, { value: 'gpt-6.2-sol', source: 'chat', ...at });
});
