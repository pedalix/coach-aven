import test from 'node:test';
import assert from 'node:assert/strict';
import { dynamicToolSpecs } from '../codex.js';
import { sample } from './fixture.js';
import { newMember } from './model.js';
import { Ledger } from './store.js';
import { route } from './tools.js';

test('Codex can start both an ordinary member and an independent reader with one shared instruction', async (t) => {
  const db = new Ledger(':memory:');
  t.after(() => db.close());
  const p = sample();
  const seat = p.ensemble!.members[1];
  for (const independentOf of [undefined, 'one']) {
    const member = newMember({ ...seat, independentOf });
    const server = route(db, p.slug, 'run', member, () => undefined);
    const { specs, failed } = await dynamicToolSpecs([server]);
    assert.deepEqual(failed, []);
    assert.equal(specs.length, 1);
    const { name, description, tools } = specs[0];
    assert.equal(name, 'ensemble');
    assert.ok(typeof description === 'string' && description.length <= 1024, 'Codex rejects longer namespace descriptions at thread/start');
    assert.equal(description.split('Use these tools').length, 2);
    assert.ok(Array.isArray(tools));
    assert.ok(tools.some((tool) => tool.name === 'submit'));
    assert.ok(tools.some((tool) => tool.name === 'more'));
    assert.ok(!tools.some((tool) => tool.name === 'report' || tool.name === 'extend' || tool.name === 'remember'));
    assert.equal(
      tools.some((tool) => tool.name === 'invite'),
      !independentOf,
    );
  }
});
