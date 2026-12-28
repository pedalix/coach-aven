import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webAssets } from './assets.js';

test('one file changes between boots: only its URL changes, and its old hash cannot serve the new file', () => {
  const boot = (css: string) => webAssets((name) => Buffer.from(name === 'app.css' ? css : name));
  const before = boot('body {}');
  const after = boot('body {}\n');
  assert.notEqual(after.urls.css, before.urls.css);
  assert.deepEqual(after.urls, { ...before.urls, css: after.urls.css });
  assert.equal(after.files.has(before.urls.css.slice('/assets/'.length)), false);
  assert.equal(after.files.get('app.css')?.body.toString(), 'body {}\n');
});
