import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { testOrg } from '../../fixtures/org/orgs.js';
import { newOrgKey } from '../../org/admission.js';
import { issueOwners } from '../../org/owner.js';
import { localOwner, blockOwner } from '../../org/ownerlogin.js';
import { sample } from '../../ensemble/fixture.js';
import type { Grant, PersonalRequest } from '../node/personal.js';
import { workspaces } from './ensemble.js';

test('workspace requires the named operator on this device and a confirmed, separately authorised owner on a link', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ensemble-owner-'));
  const before = process.env.AVEN_DIR;
  process.env.AVEN_DIR = dir;
  t.after(() => {
    if (before === undefined) delete process.env.AVEN_DIR;
    else process.env.AVEN_DIR = before;
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const org = testOrg('bluefin'),
    person = 'owen@bluefin.example';
  const holder = { name: 'desk', key: newOrgKey().public, person, generation: 1 };
  const remote = { name: 'viewer', key: newOrgKey().public, person, generation: 1 };
  const c = {
    name: 'bluefin',
    own: true as const,
    key: org.id,
    id: org.id,
    entry: org.entry,
    at: org.entry.at,
    admission: org.admit(holder),
    owners: issueOwners(org.entry, [holder, remote], org.key),
  };
  const cfg = { auth: 'none' as const, org: 'local', bind: '127.0.0.1', baseUrl: 'http://127.0.0.1', operators: ['local'], maxFileMb: 1 };
  const g: Grant = {
    role: 'holder',
    peer: 'viewer',
    key: remote.key,
    org: 'bluefin',
    driver: 'sandbox',
    via: 'field',
    project: 'field',
    owner: { person, viewer: 1, holder: 1, user: 'local', orgKey: org.id },
    until: Date.now() + 60000,
  };
  const p = { ...sample(), organisation: 'bluefin' };
  const plane = { dir, me: () => holder, contexts: () => [c], link: { known: () => ({ nodes: {} }) } };
  const op = (u: string) => ['local', 'another-operator'].includes(u);
  const a = workspaces(cfg as never, { current: { projects: [p] } } as never, op, plane as never, {} as never, ':memory:');
  t.after(a.stop);
  const req: PersonalRequest = { project: 'field', op: 'ensemble', payload: { op: 'read' } };
  const call = (valid = true, diff: Partial<Grant> = {}) => a.serve({ ...g, ...diff }, req, () => valid, remote);
  assert.throws(() => call());
  localOwner(dir, c, cfg, 'local', op)!.save(true);
  assert.throws(() => call(false));
  assert.throws(() => call(true, { driver: 'host' }));
  assert.throws(() => call(true, { owner: { ...g.owner!, holder: 2 } }));
  assert.throws(() => call(true, { project: 'another' }));
  assert.throws(() => a.serve(g, { ...req, op: 'press' }, () => true, remote));
  assert.throws(() => a.serve(g, req, () => true, { ...remote, generation: 2 }));
  assert.throws(() => a.serve(g, req, () => true));
  assert.equal(a.list({ user: 'another-operator', iat: 1 }).length, 0);
  assert.equal(a.list({ user: 'ordinary', iat: 1 }).length, 0);
  const [local] = a.list({ user: 'local', iat: 1 });
  assert.equal(local.path, '/ensemble/field');
  assert.equal((call() as { run: null }).run, null);
  assert.equal(((await local.call({ op: 'read' })) as { run: null }).run, null);
  const brain = { ...req, payload: { op: 'brain', topic: 'list' } };
  assert.deepEqual(await a.serve(g, brain, () => true, remote), { topics: [] });
  let valid = true;
  const pending = a.serve(g, brain, () => valid, remote) as Promise<unknown>;
  valid = false;
  await assert.rejects(pending);
  blockOwner(dir, c, remote.key, true);
  assert.throws(() => call());
  assert.throws(() => a.serve(g, brain, () => true, remote));
});
