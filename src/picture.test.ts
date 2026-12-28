// The picture's doors (OpenSpec topology-map, node delta): the surfaces run and what binds each project to each —
// a WhatsApp chat counted, never named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doorsPart, executionPart } from './picture.js';
import type { ProjectsRegistry } from './projects.js';

const reg: ProjectsRegistry = {
  projects: [
    { slug: 'shop', repos: ['acme/shop'], whatsapp: ['15550000001', '15550000002'] },
    { slug: 'ops', repos: ['acme/ops'], slackChannel: 'C0OPS', teamsChannel: '19:ops@thread.tacv2', webRoom: false },
  ],
};

test('three doors: a channel bound by name, a web room and a count of WhatsApp chats, no number', () => {
  const d = doorsPart(reg, ['slack', 'web', 'whatsapp'], { env: { SLACK_CHANNEL_PREFIX: 'aven-' } });
  assert.deepEqual(d.surfaces, ['slack', 'web', 'whatsapp']);
  assert.deepEqual(d.projects[0], { slug: 'shop', slack: { channel: 'aven-shop', byName: true }, web: true, whatsapp: 2 });
  assert.ok(!JSON.stringify(d).includes('1555'), 'no WhatsApp number in the picture');
});

test('an explicit channel wins; a project hidden from the web has no room; a surface not run binds nothing', () => {
  const d = doorsPart(reg, ['slack', 'web'], { env: {} });
  assert.deepEqual(d.projects[1], { slug: 'ops', slack: { channel: 'C0OPS' } });
  assert.equal(d.projects[0]!.whatsapp, undefined);
  assert.deepEqual(doorsPart(reg, ['teams'], {}).projects[1], { slug: 'ops', teams: '19:ops@thread.tacv2' });
});

test("a workspace's own prefix is the resolver's", () => {
  const withPrefix: ProjectsRegistry = { ...reg, workspaces: { T0HOME: { projects: ['shop', 'ops'], channelPrefix: 'bot-' } } };
  assert.deepEqual(doorsPart(withPrefix, ['slack'], { home: 'T0HOME', env: {} }).projects[0]!.slack, { channel: 'bot-shop', byName: true });
});

test('the picture carries the doors and the pinned peers where the composition gives them, and neither field where it does not', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { nodePicture } = await import('./picture.js');
  const listing = { on: { kind: 'node', name: '' }, reach: { on: [], holds: [], held: [], for: [] }, revoked: [] };
  const base = {
    node: 'server', env: { INSTALLATION_ID: 'server' }, dir: mkdtempSync(join(tmpdir(), 'aven-picture-')), nodes: () => ({}),
    authority: { rules: () => ({ ok: true, listing }) } as never,
    inventory: () => ({ schema: 1, at: '2026-12-21T09:00:00.000Z', totals: { projects: 0, mcpEntries: 0, unsetReferences: 0, activeGrants: 0 }, projects: [] }) as never,
  };
  const ask = { id: 'a1', from: 'server', person: 'web:owen' };
  const withBoth = nodePicture(ask as never, 'chat', { ...base, doors: () => doorsPart(reg, ['web']), pins: () => ['vm'] });
  assert.ok(withBoth.ok);
  assert.deepEqual(withBoth.picture.pins, ['vm']);
  assert.deepEqual(withBoth.picture.doors?.surfaces, ['web']);
  const without = nodePicture(ask as never, 'chat', base);
  assert.ok(without.ok);
  assert.ok(!('pins' in without.picture) && !('doors' in without.picture));
});

test('execution comes from the loaded registry and exposes only hook names and readiness', () => {
  const credential = 'secret-value-'.repeat(4);
  const registry: ProjectsRegistry = { projects: [
    { slug: 'shop', repos: ['acme/shop'], agent: 'codex', hooks: [
      { name: 'deploy', prompt: 'private instructions', channel: 'private-channel' },
      { name: 'alert', prompt: 'other instructions' },
    ] },
    { slug: 'desk', repos: [], driver: 'host' },
  ] };
  const result = executionPart(registry, { HOOK_SHOP_DEPLOY_SECRET: credential, HOOK_SHOP_ALERT_SECRET: 'short' }, 'bluefin');
  assert.deepEqual(result, [
    { slug: 'shop', agent: 'codex', driver: 'ssh-docker', organisation: 'bluefin', hooks: [
      { name: 'deploy', variable: 'HOOK_SHOP_DEPLOY_SECRET', ready: true },
      { name: 'alert', variable: 'HOOK_SHOP_ALERT_SECRET', ready: false },
    ] },
    { slug: 'desk', agent: 'claude', driver: 'host', organisation: '', hooks: [] },
  ]);
});
