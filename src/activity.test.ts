import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActivity, type Activity } from './activity.js';

test('a published event reaches every subscriber until it unsubscribes; none: nothing happens', () => {
  const bus = createActivity();
  bus.publish({ kind: 'turn', project: 'shop', state: 'started' }); // nobody listens: no error, nothing kept
  const a: Activity[] = [];
  const b: Activity[] = [];
  const offA = bus.subscribe((x) => a.push(x));
  bus.subscribe((x) => b.push(x));
  bus.publish({ kind: 'tool', project: 'shop', server: 'tracker' });
  offA();
  bus.publish({ kind: 'held', project: 'shop' });
  assert.deepEqual(a, [{ kind: 'tool', project: 'shop', server: 'tracker' }]);
  assert.equal(b.length, 2);
});

test("a subscriber that throws does not fail the publisher or the others", () => {
  const bus = createActivity();
  const seen: string[] = [];
  bus.subscribe(() => {
    throw new Error('page gone');
  });
  bus.subscribe((x) => seen.push(x.kind));
  assert.doesNotThrow(() => bus.publish({ kind: 'turn', project: 'ops', state: 'ended' }));
  assert.deepEqual(seen, ['turn']);
});

test('two instances do not mix', () => {
  const one = createActivity();
  const two = createActivity();
  const got: Activity[] = [];
  two.subscribe((x) => got.push(x));
  one.publish({ kind: 'turn', project: 'shop', state: 'started' });
  assert.deepEqual(got, []);
});
