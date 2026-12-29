import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRegistry, teamProjects, type ProjectConfig } from '../projects.js';
import { sample } from './fixture.js';

const load = (p: ProjectConfig) => parseRegistry(JSON.stringify({ projects: [p] }), 'demo.json', {});
test('dedicated profile is excluded from ordinary team projects', () => {
  const reg = load(sample());
  assert.equal(reg.projects.length, 1);
  assert.deepEqual(teamProjects(reg, undefined, undefined), []);
  for (const extra of [
    { webRoom: true },
    { mcp: [] },
    { githubReadOrg: 'Example' },
    { slackChannel: 'C01' },
    { sandbox: { mounts: ['/srv/input:/opt/aven/ensemble:rw'] } },
    { sandbox: {} },
  ])
    assert.throws(() => load({ ...sample(), ...extra }));
});
test('limits, roles, names, input and checks are validated before launch', () => {
  for (const change of [
    { revision: 'main' },
    { checks: ['foo;bad'] },
    { limits: { ...sample().ensemble!.limits, members: 11 } },
    { members: [] },
    { members: Array(2).fill(sample().ensemble!.members[0]) },
    { operator: '' },
  ])
    assert.throws(() => load({ ...sample(), ensemble: { ...sample().ensemble!, ...change } }));
});

test('a conventional project cannot borrow the ensemble slug in either order', () => {
  const ordinary = { slug: 'field', repos: ['Example/other'] };
  for (const projects of [
    [sample(), ordinary],
    [ordinary, sample()],
    [sample(), sample()],
  ])
    assert.throws(() => parseRegistry(JSON.stringify({ projects }), 'demo.json', {}), /unique slug/);
});
