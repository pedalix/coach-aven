import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sample } from '../../ensemble/fixture.js';
import { fingerprint } from '../../ensemble/profile.js';
import { checkLabels, labelReader, receipt } from './checklabels.js';

const label = {
  title: 'Preview',
  action: 'Start the sample and request a page.',
  success: 'The page responded.',
  scope: 'This says nothing about saving an edit.',
};

test('a label can describe only an existing script at its prepared revision', (t) => {
  const p = sample();
  const before = fingerprint(p);
  const dir = mkdtempSync(join(tmpdir(), 'label-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = labelReader(join(dir, 'board.sqlite'));
  const path = join(dir, 'field.checks.json');
  assert.deepEqual(read(p), {});
  writeFileSync(path, '{');
  assert.deepEqual(read({ ...p }), {});
  const raw = JSON.stringify({
    revision: p.ensemble!.revision,
    checks: { browser: { ...label, command: 'ignored' }, remote: label },
  });
  writeFileSync(path, raw);
  assert.deepEqual(read({ ...p }), { browser: label });
  const retired = { ...p, ensemble: { ...p.ensemble!, checks: [] } };
  assert.deepEqual(read(retired), {});
  assert.deepEqual(read(retired, { checks: ['browser'], revision: p.ensemble!.revision }), { browser: label });
  assert.deepEqual(read(retired, { checks: ['browser'], revision: 'b'.repeat(40) }), {});
  assert.deepEqual(read(retired), {});
  assert.deepEqual(retired.ensemble.checks, []);
  assert.deepEqual(read({ ...p, slug: 'else' }), {});
  assert.deepEqual(checkLabels(p, raw.replace('a'.repeat(40), 'b'.repeat(40))), {});
  assert.deepEqual(checkLabels(p, raw.replace('Preview', 'x'.repeat(101))), {});
  assert.equal(fingerprint(p), before);
  assert.deepEqual(p.ensemble!.checks, ['browser']);
});

test('only an exact holder receipt can claim success, even when the input mentions a passing script', () => {
  const verify = (text: string, actor = 'system', kind = 'checked') => receipt({ actor, kind, text }, ['browser']);
  const ok = 'browser · passed';
  assert.deepEqual(verify(ok), { name: 'browser', passed: true, exit: 0 });
  assert.deepEqual(verify('browser · failed, exit 75'), { name: 'browser', passed: false, exit: 75 });
  for (const other of [
    verify(ok, 'one'),
    verify(ok, 'human'),
    verify(ok, 'system', 'uncertain'),
    verify(ok + ' earlier'),
    verify('unknown · passed'),
  ])
    assert.equal(other, undefined);
});
