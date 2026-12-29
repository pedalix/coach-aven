import test from 'node:test';
import assert from 'node:assert/strict';
import { account } from './workspace.js';
import { sample } from './fixture.js';
import { begin, operatorKey } from './model.js';
import { journalKey, openJournal } from './journal.js';
import type { SandboxHandle } from '../driver.js';
import type { AgentSession } from '../agent.js';

test('access follows the owner and project, including after reassignment of the same slug', () => {
  const p = sample();
  const { run } = begin(p, 'id', 'Goal', 0);
  assert.equal(journalKey(run), journalKey(begin(p, 'next', 'Later', 1).run));
  assert.notEqual(journalKey(run), journalKey({ ...run, slug: 'other' }));
  p.ensemble!.operator = 'other';
  assert.notEqual(journalKey(run), journalKey({ ...run, owner: operatorKey(p) }));
});

test('no Brain seed or write for an independent reader or evidence review, including adoption', async () => {
  const { run } = begin(sample(), 'id', 'Goal', 0);
  const user = account('id', 1, 'two');
  for (const variation of [{ independentOf: 'one' }, { flight: { review: 'basis', id: 'x', since: 0, delivered: [], steps: 0 } }]) {
    for (const adopt of [false, true]) {
      const { learns, journal } = await openJournal({} as SandboxHandle, user, run, { ...run.members[1], ...variation }, adopt);
      assert.equal(learns, false);
      assert.deepEqual(await journal.prepare(), {});
      const s = { sessionId: () => undefined } as unknown as AgentSession;
      assert.deepEqual(await journal.finish(s, 'turn', true, { 'secret.md': 'stale' }), []);
    }
  }
});
