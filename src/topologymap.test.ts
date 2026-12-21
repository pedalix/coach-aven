// The map of a node (OpenSpec topology-map), over a fictional node `server`: what it draws from the picture, that every
// kind is the model's, that no value of a credential reaches it, and what an event lights.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { InventoryDocument, ProjectInventory } from './inventory.js';
import type { NodePicture, RuleRow } from './picture.js';
import { activityMarks, doorOfWho, edgeId, foreignKinds, topologyMap, type FarProject } from './topologymap.js';

const project = (slug: string, extra: Partial<ProjectInventory> = {}): ProjectInventory =>
  ({
    slug, repos: [`acme/${slug}`], gitFlow: 'pr', sandbox: { privileged: false, dind: false, mounts: [] }, mcp: [], served: [{ server: 'host' }],
    reach: { workspaces: [], operators: { named: [], chat: [], everyone: false }, accept: { agents: [], people: [], groups: [] }, endpoint: false },
    settings: { model: { source: 'default' }, effort: { source: 'default' } }, grants: [], routines: [], tools: [], ...extra,
  }) as ProjectInventory;

const row = (who: string, may: RuleRow['may'], on: string, extra: Partial<RuleRow> = {}): RuleRow => ({ who, may, on, direct: false, source: 'registry: test', ...extra });

function picture(over: Partial<NodePicture> = {}): NodePicture {
  const inventory: InventoryDocument = {
    schema: 1, at: '2026-12-21T09:00:00.000Z', totals: { projects: 2, mcpEntries: 1, unsetReferences: 1, activeGrants: 0 },
    tools: [{ name: 'tracker', kind: 'remote', url: 'https://tracker.example/mcp', risky: false, headers: [{ key: 'Authorization', refs: [{ name: 'API_KEY', set: true, secret: true }, { name: 'TRACKER_TEAM', set: false }] }] }],
    kept: [{ holder: 'box', organisation: 'bluefin', at: '2026-12-20T08:00:00.000Z', tools: [{ name: 'monitoring', risky: false }] }],
    projects: [
      project('shop', { tools: [{ name: 'tracker' }], mcp: [{ name: 'github', kind: 'remote', url: 'https://github.example/mcp', headers: [{ key: 'Authorization', refs: [{ name: 'GH_TOKEN', set: true }] }] }] }),
      project('ops', { organisation: 'bluefin', tools: [{ name: 'monitoring', holder: 'box', kept: { at: '2026-12-20T08:00:00.000Z', lists: true } }], mcp: [{ name: 'github', kind: 'remote', url: 'https://other.example/mcp' }] }),
    ],
  };
  return {
    schema: 1, at: '2026-12-21T09:00:00.000Z', node: 'server', hub: { name: 'server', url: 'wss://hub.example' },
    organisations: [
      { name: 'bluefin', id: 'k1', key: 'here', admitted: '2026-12-01T00:00:00.000Z', entry: 3, signIns: [], nodes: [{ name: 'server', key: 'a', at: 'x', removed: false }, { name: 'box', key: 'b', at: 'x', removed: false }, { name: 'oldbox', key: 'c', at: 'x', removed: true }], met: ['box'] },
      { name: 'server', id: 'k2', key: 'here', own: true, admitted: '2026-12-21T00:00:00.000Z', entry: 1, signIns: [], nodes: [{ name: 'server', key: 'a', at: 'x', removed: false }], met: [] },
    ],
    inventory,
    rules: [
      row('web:*', 'write', 'project:shop'),
      row('slack:*', 'open', 'project:shop'),
      row('slack:*', 'write', 'project:shop'),
      row('nodes:bluefin', 'open', 'project:shop'),
      row('project:ops', 'open', 'project:shop'),
      row('web:sam', 'see', 'project:shop', { source: undefined, by: 'web:mira', since: '2026-12-19T10:00:00.000Z', until: '2026-12-21T10:00:00.000Z' }),
      row('project:vm/clientsite', 'call', 'tool:tracker', { source: undefined, by: 'web:mira', since: '2026-12-19T10:00:00.000Z' }),
      row('web:mira', 'see', 'node'),
    ],
    revoked: [],
    doors: { surfaces: ['slack', 'web'], projects: [{ slug: 'shop', slack: { channel: 'aven-shop', byName: true }, web: true }, { slug: 'ops', slack: { channel: 'aven-ops', byName: true } }] },
    pins: ['vm'],
    ...over,
  };
}
const far: FarProject[] = [{ org: 'bluefin', node: 'box', slug: 'clinic' }];
const ids = (m: ReturnType<typeof topologyMap>) => new Set(m.nodes.map((n) => n.id));

test('the installation, its doors, projects, tools and rule sets, and a member node joined by its organisation\'s link', () => {
  const m = topologyMap(picture(), far);
  const has = ids(m);
  for (const id of ['node:server', 'door:web', 'door:slack', 'project:shop', 'project:ops', 'tool:tracker', 'rules:shop', 'node:box', 'node:box/tool:monitoring', 'node:box/project:clinic', 'link:bluefin/box', 'org:bluefin'])
    assert.ok(has.has(id), id);
  assert.ok(!has.has('node:oldbox'), 'a removed node is no link');
  for (const [s, t] of [['tool:tracker', 'project:shop'], ['rules:shop', 'project:shop'], ['door:web', 'project:shop'], ['link:bluefin/box', 'node:server'], ['link:bluefin/box', 'node:box'], ['org:bluefin', 'link:bluefin/box'], ['door:web', 'node:box/project:clinic']])
    assert.ok(m.edges.some((e) => e.id === edgeId(s!, t!)), `${s} → ${t}`);
  assert.equal(m.nodes.find((n) => n.id === 'project:shop')!.parent, 'node:server');
  assert.equal(m.nodes.find((n) => n.id === 'node:box/tool:monitoring')!.parent, 'node:box');
});

test('two projects with an entry of one name are two elements', () => {
  const has = ids(topologyMap(picture()));
  assert.ok(has.has('project:shop/mcp:github') && has.has('project:ops/mcp:github'));
});

test("another node's plugged tool is the dashed edge of the model; one no longer opened is warned", () => {
  const m = topologyMap(picture());
  const e = m.edges.find((x) => x.id === edgeId('project:ops', 'node:box/tool:monitoring'))!;
  assert.equal(e.label, "calls another installation's, over a link");
  assert.equal(e.optional, true);
  const p = picture();
  p.inventory.projects[1]!.tools = [{ name: 'monitoring', holder: 'box', kept: { at: '2026-12-20T08:00:00.000Z', lists: false } }];
  assert.equal(topologyMap(p).nodes.find((n) => n.id === 'node:box/tool:monitoring')!.warn, true);
});

test('an own organisation nobody joined has no link; a pinned peer is an installation with no link', () => {
  const m = topologyMap(picture());
  assert.ok(ids(m).has('org:server'));
  assert.ok(!m.edges.some((e) => e.source === 'org:server'));
  assert.ok(ids(m).has('node:vm'));
  assert.ok(!m.edges.some((e) => e.source.endsWith('/vm') || e.target === 'node:vm'));
  assert.ok(m.details['node:vm']!.sections.some((s) => s.lines.includes('agent tasks only, decided by the accept list')));
  assert.match(m.details['org:server']!.title, /own/);
});

test('agents: a local rule is the same-installation edge, another node\'s project the over-a-link one', () => {
  const p = picture();
  p.rules.push(row('project:vm/clientsite', 'open', 'project:ops'));
  const m = topologyMap(p);
  assert.equal(m.edges.find((e) => e.id === edgeId('project:ops', 'project:shop'))!.label, 'asks an agent of, on the same installation');
  assert.equal(m.edges.find((e) => e.id === edgeId('node:vm/project:clientsite', 'project:ops'))!.label, 'asks an agent of, over a link');
});

test('every element and edge is of a kind the model has; a foreign kind is named', () => {
  const p = picture();
  p.rules.push(row('project:vm/clientsite', 'open', 'project:ops'));
  const m = topologyMap(p, far);
  assert.deepEqual(foreignKinds(m), []);
  assert.deepEqual(foreignKinds({ nodes: [...m.nodes, { id: 'gateway:x', kind: 'gateway', label: 'x' }], edges: m.edges }), ['gateway']);
});

test("a project's details: who may open and write it, by door, open and write apart", () => {
  const d = topologyMap(picture()).details['project:shop']!;
  const lines = (h: string) => d.sections.find((s) => s.heading === h)?.lines ?? [];
  assert.equal(lines('May write — the web door').length, 1);
  assert.match(lines('May write — the web door')[0]!, /^web:\* write project:shop/);
  assert.equal(lines('May open — Slack door').length, 1);
  assert.equal(lines('May write — Slack door').length, 1);
  assert.match(lines('May open — over a link')[0]!, /^nodes:bluefin/);
  assert.match(lines('May open — agents')[0]!, /^project:ops/);
});

test("a rule's details say where it comes from; a tool's list the rows on it", () => {
  const m = topologyMap(picture());
  const rules = m.details['rules:shop']!.sections[0]!.lines.join('\n');
  assert.match(rules, /web:\* write project:shop — from the configuration/);
  assert.match(rules, /web:sam see project:shop — allowed by web:mira, 2026-12-19 10:00 UTC, until 2026-12-21 10:00 UTC/);
  const tool = m.details['tool:tracker']!.sections.find((s) => s.heading === 'Rules on it')!.lines;
  assert.match(tool[0]!, /^project:vm\/clientsite call tool:tracker — allowed by web:mira/);
});

test("a tool's details say whether each secret is set, never a value; unset is warned", () => {
  const p = picture();
  const m = topologyMap(p);
  const refs = m.details['tool:tracker']!.sections.find((s) => s.heading === 'Secrets and settings it names')!.lines;
  assert.deepEqual(refs, ['Authorization: secret API_KEY set', 'Authorization: TRACKER_TEAM not set']);
  assert.equal(m.nodes.find((n) => n.id === 'tool:tracker')!.warn, true);
  // The picture holds names only; the map adds nothing that could be a value.
  const json = JSON.stringify(m);
  for (const v of ['s3cr3t', 'Bearer']) assert.ok(!json.includes(v), v);
});

test('doors: who comes in through each', () => {
  assert.equal(doorOfWho('web:sam', ['bluefin']), 'the web door');
  assert.equal(doorOfWho('slack:T1/U2', []), 'Slack door');
  assert.equal(doorOfWho('mcp:ana@acme.example', []), "the people's MCP endpoint");
  assert.equal(doorOfWho('bluefin:owen@bluefin.example', ['bluefin']), 'over a link');
  assert.equal(doorOfWho('nodes:bluefin', []), 'over a link');
  assert.equal(doorOfWho('session:abc', []), 'agents');
  assert.equal(doorOfWho('who-knows', []), 'other');
  const d = topologyMap(picture()).details['door:web']!;
  assert.deepEqual(d.sections[0]!.lines, ['shop: a room']);
});

test('a registry reloaded: the next map has the new project', () => {
  const p = picture();
  p.inventory.projects.push(project('booking'));
  assert.ok(ids(topologyMap(p)).has('project:booking'));
});

test('activity: a turn, a tool call, a refused call, an ask over a link, a task, a held message', () => {
  const p = picture();
  p.rules.push(row('project:vm/clientsite', 'open', 'project:ops'));
  const m = topologyMap(p, far);
  assert.deepEqual(activityMarks({ kind: 'turn', project: 'shop', state: 'started' }, m), [{ id: 'project:shop', mark: 'working' }]);
  assert.deepEqual(activityMarks({ kind: 'turn', project: 'shop', state: 'ended', failed: true }, m), [{ id: 'project:shop', mark: 'idle' }, { id: 'project:shop', mark: 'error' }]);
  assert.deepEqual(activityMarks({ kind: 'tool', project: 'shop', server: 'github' }, m), [{ id: edgeId('project:shop/mcp:github', 'project:shop'), mark: 'pulse' }]);
  assert.deepEqual(activityMarks({ kind: 'tool', project: 'shop', server: 'scratch' }, m), [{ id: 'project:shop', mark: 'pulse' }]);
  assert.deepEqual(activityMarks({ kind: 'ask', via: 'session', from: 'server', project: 'shop', may: 'call', on: 'tool:tracker', answer: 'done' }, m), [{ id: edgeId('tool:tracker', 'project:shop'), mark: 'pulse' }]);
  assert.deepEqual(activityMarks({ kind: 'ask', via: 'session', from: 'server', project: 'ops', may: 'call', on: 'tool:tracker', answer: 'refused' }, m), [{ id: 'project:ops', mark: 'error' }]);
  assert.deepEqual(activityMarks({ kind: 'ask', via: 'link', from: 'box', may: 'open', on: 'project:shop', answer: 'done' }, m), [{ id: 'link:bluefin/box', mark: 'pulse' }, { id: 'project:shop', mark: 'pulse' }]);
  assert.deepEqual(activityMarks({ kind: 'ask', via: 'chat', from: 'server', may: 'see', on: 'node', answer: 'done' }, m), []);
  assert.deepEqual(activityMarks({ kind: 'task', from: 'ops', to: 'shop', state: 'submitted' }, m), [{ id: edgeId('project:ops', 'project:shop'), mark: 'pulse' }]);
  assert.deepEqual(activityMarks({ kind: 'task', from: 'ops', to: 'vm/elsewhere', state: 'submitted' }, m), [{ id: 'project:ops', mark: 'pulse' }, { id: 'node:vm', mark: 'pulse' }]);
  assert.deepEqual(activityMarks({ kind: 'task', from: 'ops', to: 'shop', state: 'failed' }, m), [{ id: 'project:ops', mark: 'error' }]);
  assert.deepEqual(activityMarks({ kind: 'held', project: 'shop' }, m), [{ id: 'project:shop', mark: 'held' }]);
  assert.deepEqual(activityMarks({ kind: 'held', project: 'shop', released: true }, m), [{ id: 'project:shop', mark: 'released' }]);
});

test('activity: a session key never leaves; an unknown project lights nothing', () => {
  const m = topologyMap(picture());
  const out = activityMarks({ kind: 'ask', via: 'session', from: 'server', project: 'shop', may: 'write', on: 'session:slack:C0123/1700000000.000100', answer: 'done' }, m);
  assert.deepEqual(out, [{ id: 'project:shop', mark: 'pulse' }]);
  assert.ok(!JSON.stringify(out).includes('C0123'));
  assert.deepEqual(activityMarks({ kind: 'turn', project: 'nowhere', state: 'started' }, m), []);
});
