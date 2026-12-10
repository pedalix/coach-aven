// The fake provider is a test fixture (OpenSpec `organisation-membership`, tasks 3.2 and 5): it refuses to listen on
// anything but a loopback address, and run by hand it prints the organisation's entry, the six fields of
// src/org/entry.ts, as one JSON line on start. Its round trips are tested where they are used: src/oidc.test.ts
// and src/org/node.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseOrgEntry } from '../../org/entry.js';
import { startFakeProvider } from './fakeprovider.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const SCRIPT = new URL('./fakeprovider.ts', import.meta.url).pathname;

test('it refuses to listen on anything but a loopback address', async () => {
  for (const host of ['0.0.0.0', '::', '192.0.2.1', 'id.bluefin.example']) {
    await assert.rejects(startFakeProvider({ host, people: [{ email: 'owen@bluefin.example' }] }), /listens on a loopback address only/, host);
  }
});

test('by hand: it prints the entry, the six fields, as one JSON line on start, writes its certificate, and stops on SIGTERM', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aven-fakeprovider-'));
  const ca = join(dir, 'ca.pem');
  const child = spawn(process.execPath, ['--import', 'tsx', SCRIPT, '--port', '0', '--issuer-path', '/bluefin', '--person', 'owen@bluefin.example:staff,operators', '--ca-file', ca], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const first = await new Promise<string>((resolve, reject) => {
      createInterface({ input: child.stdout }).once('line', resolve);
      child.once('exit', (code) => reject(new Error(`the fake provider exited (${code}) before it printed its entry`)));
    });
    const entry = JSON.parse(first) as Record<string, unknown>;
    assert.deepEqual(Object.keys(entry), ['name', 'issuer', 'clientId', 'operators', 'groupsClaim', 'signInHours']);
    assert.deepEqual(parseOrgEntry(entry), entry);
    assert.equal(entry.name, 'bluefin');
    assert.match(String(entry.issuer), /^https:\/\/127\.0\.0\.1:\d+\/bluefin$/);
    assert.match(readFileSync(ca, 'utf8'), /^-----BEGIN CERTIFICATE-----/);
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    assert.equal(await exited, 0);
  } finally {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('by hand: a host that is not loopback is refused, with exit 1', async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', SCRIPT, '--host', '0.0.0.0', '--person', 'owen@bluefin.example'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (c: Buffer) => (err += c.toString()));
  const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));
  assert.equal(code, 1);
  assert.match(err, /listens on a loopback address only, not 0\.0\.0\.0/);
});
