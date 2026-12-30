import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from './state.js';
import { goalText, mergeNeed, requestedMethod, type ToolNeed } from './toolneeds.js';

const shop = { slug: 'shop', repos: [], organisation: 'acme', mcp: [{ name: 'direct', url: 'https://test.example' }], tools: ['peer/orders'] };
const need = { tool: 'peer/orders', method: 'status' };
const request = requestedMethod(shop, { need, goal: 'Find the order status.' }, shop.organisation)!;

test('a method suggestion is limited to a connected tool of its originating project, without a change', () => {
  assert.deepEqual(request, { slug: 'shop', org: 'acme', entry: 'peer/orders', direct: false, method: 'status', goal: 'Find the order status.' });
  assert.equal(requestedMethod(shop, { need: { ...need, tool: 'direct' } }, shop.organisation)?.direct, true);
  for (const bad of [null, [], {}, { ...need, method: '../run' }, { ...need, tool: 'orders' }, { ...need, method: 'two lines\n' }, { ...need, extra: true }])
    assert.equal(requestedMethod(shop, { need: bad }, shop.organisation), undefined);
  for (const args of [{ need, goal: 5 }, { need, undo: true }, { need, plug: 'notes' }, { need, project: 'another' }])
    assert.equal(requestedMethod(shop, args, shop.organisation), undefined);
  for (const goal of ['  ', 'a'.repeat(241), 'a\nb', 'a\u202eb', null]) assert.equal(goalText(goal), undefined);
  assert.match(goalText('Read with ghp_' + 'X'.repeat(36))!, /REDACTED/);
});

test('one project cannot fill another’s queue. Repeated requests keep the plan, bounded by retention', () => {
  let records: ToolNeed[] = [];
  const now = Date.now();
  for (let i = 0; i < 50; i++) records = mergeNeed(records, { ...request, method: 'f' + i }, 'T1', now, String(i))!;
  assert.equal(mergeNeed(records, request, 'T1', now, 'z'), undefined);
  assert.equal(mergeNeed(records, request, 'T2', now, 'z')!.length, 51);
  assert.equal(mergeNeed(records, { ...request, slug: 'other' }, 'T1', now, 'z')!.length, 51);
  assert.equal(mergeNeed(records, { ...request, org: 'other' }, 'T1', now, 'z')!.length, 51);
  assert.equal(mergeNeed(records, request, 'T1', now + 90 * 86_400_000, 'z')!.length, 1);
});

test('method feedback survives a restart and follows workspace export and deletion, without retaining a chat key', t => {
  const dir = mkdtempSync(join(tmpdir(), 'aven-needs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  const first = new Store(file);
  first.addToolNeed('T11111:thread:never-store-me', request);
  first.addToolNeed('T22222:thread:never-store-me', request);
  const second = new Store(file);
  const [a, b] = second.listToolNeeds();
  assert.ok(a && b && a.id !== b.id);
  assert.equal(second.decideToolNeed(a.id, true), true);
  second.addToolNeed('T11111:thread:another', request);
  const exported = second.exportTenant('T11111').toolNeeds!;
  assert.equal(exported.length, 1);
  assert.equal(exported[0].count, 2);
  assert.equal(exported[0].planned, true);
  assert.doesNotMatch(JSON.stringify(exported), /never-store-me|thread:another/);
  assert.equal(second.purgeTenant('T22222').toolNeeds, 1);
  assert.equal(second.decideToolNeed(b.id, false), false);
  assert.equal(second.decideToolNeed(a.id, false), true);
  assert.deepEqual(new Store(file).listToolNeeds(), []);
});
