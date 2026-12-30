import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOOLS } from '../snapshot/plain/sources-mcp.mjs';
import type { ProposalCard } from './chat/views.js';
import type { Messaging } from './messaging/service.js';
import { messagingTools } from './messaging/tools.js';
import type { NodePicture } from './picture.js';
import type { ProjectConfig } from './projects.js';
import { canConnect, needRow, proposalRow, SEND_METHODS, SOURCE_METHODS, toolMatrix, type MatrixExtras } from './toolmatrix.js';

const at = '2030-01-01T10:00:00Z';
const projects: ProjectConfig[] = [
  { slug: 'shop', repos: [], organisation: 'north', tools: ['orders', 'peer/metrics', 'memory-ops'] },
  { slug: 'ops', repos: [], organisation: 'north', mcp: [{ name: 'orders', url: 'https://ops.example' }] },
  { slug: 'help', repos: [], organisation: 'south', tools: ['peer/metrics'] },
];
function snapshot(): NodePicture {
  return {
    schema: 1, node: 'here', at, hub: { name: 'here' }, rules: [], revoked: [],
    organisations: ['north', 'south'].map(id => ({
      name: id, id, key: 'here', admitted: at, entry: 1, signIns: [], met: ['peer'], nodes: [{ name: 'peer', key: 'x', at, removed: false }],
    })),
    inventory: {
      schema: 1, at, totals: { projects: 3, mcpEntries: 1, unsetReferences: 1, activeGrants: 0 },
      tools: [{ name: 'orders', kind: 'remote', risky: true, url: 'https://private-url.example' }],
      kept: ['north', 'south'].map(organisation => ({ holder: 'peer', organisation, at, tools: [{ name: 'metrics', risky: false }] })),
      projects: projects.map(p => ({
        slug: p.slug, organisation: p.organisation, gitFlow: 'pr', repos: [],
        sandbox: { privileged: false, dind: false, mounts: [] },
        settings: { model: { source: 'default' }, effort: { source: 'default' } }, grants: [], routines: [],
        reach: { workspaces: [], operators: { named: [], chat: [], everyone: false }, accept: { agents: [], people: [], groups: [] }, endpoint: false },
        tools: (p.tools ?? []).map(t => t.includes('/') ? { name: 'metrics', holder: 'peer', kept: { lists: true, at } } : { name: t }),
        mcp: (p.mcp ?? []).map(m => ({ name: m.name, kind: 'remote', url: m.url, headers: [{ key: 'Authorization', refs: [{ name: 'OPS_TOKEN', set: false }] }] })),
        served: p.slug === 'shop' ? [{ server: 'host', messaging: 'send', proposes: true, brain: true }, { server: 'sources', kinds: ['asana'] }] :
          [{ server: 'host', declared: true }],
      })),
    },
  };
}

const extra: MatrixExtras = {
  projects, cached: () => ({ at, functions: [{ name: 'lookup', description: 'private-description', inputSchema: { key: 'private-schema' } }, { name: 'lookup' },
    { name: 'ghp_' + 'X'.repeat(36) }, { name: 'read\u202eetirw' }, { name: 'two\nlines' }, { name: ' ' }] }),
  projectCalls: (_slug, name) => name !== 'orders',
  kept: (holder, org) => ({ at, tools: [{ name: 'metrics', risky: false, functions: [{ name: holder + '_' + org }] }] }),
};

test('method names, transport and call checks describe the exact connection without schemas or credentials', () => {
  const pic = snapshot(), rows = toolMatrix(pic, extra);
  const local = rows.find(t => t.kind === 'shared')!, direct = rows.find(t => t.kind === 'direct')!;
  assert.deepEqual(local.methods, ['lookup']);
  assert.deepEqual(local.links, [{ project: 'shop', calls: 'restricted' }]);
  assert.deepEqual(local.eligible, ['help'], 'ops has a direct MCP of the same name');
  assert.equal(local.risky, true);
  assert.equal(direct.methods, undefined);
  assert.equal(direct.mapId, 'project:ops/mcp:orders');
  assert.equal(local.mapId, 'tool:orders');
  assert.equal(direct.problem, 'Missing OPS_TOKEN');
  assert.deepEqual(direct.links, [{ project: 'ops', calls: 'direct' }]);
  assert.doesNotMatch(JSON.stringify(rows), /private-|https:|Authorization/);
  const memory = rows.find(t => t.entry === 'memory-ops')!;
  assert.equal(memory.links[0].calls, 'project');
  assert.ok(memory.methods!.length > 0);
  assert.deepEqual(memory.eligible, ['ops']);
  assert.deepEqual(rows.find(t => t.entry === 'memory-shop')!.eligible, ['shop', 'ops']);
  assert.equal(toolMatrix(pic).find(t => t.kind === 'shared')?.methods, undefined, 'the read-only picture has no cached functions');
  const failed = toolMatrix(pic, { cached: () => ({ at, functions: [], failed: true }) })[0];
  assert.match(failed.problem!, /failed/);
  assert.equal(failed.methods, undefined);
  const empty = toolMatrix(pic, { cached: () => ({ at, functions: [] }) })[0];
  assert.match(empty.problem!, /no functions/);
  assert.deepEqual(empty.methods, []);
});

test('one holder in two organisations, stale answers, revocation and no answer', () => {
  const pic = snapshot();
  const remote = () => toolMatrix(pic, extra).filter(t => t.kind === 'remote');
  const [north, south] = remote();
  assert.deepEqual(north.methods, ['peer_north']);
  assert.equal(north.mapId, 'node:peer/tool:metrics');
  assert.deepEqual(north.links, [{ project: 'shop', calls: 'holder' }]);
  assert.deepEqual(north.eligible, ['ops']);
  assert.deepEqual(south.methods, ['peer_south']);
  assert.deepEqual(south.links, [{ project: 'help', calls: 'holder' }]);
  pic.organisations[0].nodes![0].removed = true;
  assert.equal(remote()[0].methods, undefined);
  assert.match(remote()[0].problem!, /No current membership/);
  pic.inventory.kept![1].at = 'other-version';
  assert.equal(remote()[1].methods, undefined);
  pic.inventory.kept = [];
  delete pic.inventory.projects[2].tools![0].kept;
  assert.match(remote()[1].problem!, /No answer/);
  pic.inventory.projects[2].tools![0].kept = { at, lists: false };
  assert.match(remote()[1].problem!, /no longer lists/);
  assert.equal(remote()[1].methods, undefined);
});

test('an inbox item marks only a single unambiguous local cell', () => {
  const pic = snapshot(), rows = toolMatrix(pic, extra);
  const proposal: ProposalCard = { id: 'p', project: 'help', node: 'here', edits: [{ unplug: 'peer/metrics' }] };
  assert.equal(rows[proposalRow(pic, rows, proposal)].org, 'south');
  assert.equal(proposalRow(pic, rows, { ...proposal, far: true }), -1);
  assert.equal(proposalRow(pic, rows, { ...proposal, node: 'other' }), -1);
  assert.equal(proposalRow(pic, rows, { ...proposal, edits: [...proposal.edits, { plug: 'notes' }] }), -1);
  const need = { id: 'n', slug: 'ops', org: 'north', entry: 'orders', direct: true, method: 'lookup', count: 1, last: at };
  assert.equal(rows[needRow(rows, need)].kind, 'direct');
  assert.equal(needRow(rows, { ...need, direct: false }), -1);
  assert.equal(rows[needRow(rows, { ...need, slug: 'shop', entry: 'host', direct: false })].kind, 'builtin');
});

test('the names of the served functions match the executable messaging and replica tools', () => {
  const caller = { slug: 'shop', conversationKey: 'thread:1' };
  const names = messagingTools(caller, {} as Messaging, { send: true, shadow: false }).map(t => t.name);
  assert.deepEqual(SEND_METHODS, names);
  assert.deepEqual([...SOURCE_METHODS].sort(), TOOLS.map((t: { name: string }) => t.name).sort());
  const rows = toolMatrix(snapshot(), extra);
  const host = rows.find(t => t.name === 'host')!;
  assert.equal(host.links.length, 1, 'declared overrides stay out of the built-in row');
  assert.deepEqual(host.links[0].methods, ['brain_history', 'propose_change', ...names]);
  assert.deepEqual(rows.find(t => t.name === 'sources')?.links[0].sources, ['asana']);
});

test('a bot-owned server name can never be plugged in, including from another node', () => {
  for (const kind of ['shared', 'remote'] as const) {
    for (const name of ['sources', 'host']) assert.equal(canConnect({ name, kind, org: 'north' }, projects[1]), false);
    assert.equal(canConnect({ name: 'tracker', kind, org: 'north' }, projects[1]), true);
  }
});
