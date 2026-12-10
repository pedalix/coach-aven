// A tool's secrets on the machine (chat-write-path 5.1): `secrets/<tool>/<NAME>` under the installation
// directory, 0700 directories and 0600 files, names `[A-Z0-9_]+`, a value per tool, read at each call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { secretValue, setSecret, unsetSecret } from './secrets.js';
import { secretsDir } from './paths.js';

function scratch(): { dir: string; env: { AVEN_DIR: string }; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'secrets-'));
  return { dir, env: { AVEN_DIR: dir }, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const mode = (p: string): number => statSync(p).mode & 0o777;

test('secretsDir: `secrets/` in the installation directory', () => {
  assert.equal(secretsDir({ AVEN_DIR: '/srv/bluefin' }), '/srv/bluefin/secrets');
});

test('modes: the directories 0700 and the file 0600, whatever the umask and whatever the directories were before', () => {
  const s = scratch();
  const umask = process.umask(0o000);
  try {
    setSecret('tracker', 'TOKEN', 'v1', s.env);
    assert.equal(mode(join(s.dir, 'secrets')), 0o700);
    assert.equal(mode(join(s.dir, 'secrets', 'tracker')), 0o700);
    assert.equal(mode(join(s.dir, 'secrets', 'tracker', 'TOKEN')), 0o600);
    chmodSync(join(s.dir, 'secrets'), 0o755);
    chmodSync(join(s.dir, 'secrets', 'tracker'), 0o755);
    writeFileSync(join(s.dir, 'secrets', 'tracker', `.TOKEN.${process.pid}.tmp`), 'left over', { mode: 0o644 });
    setSecret('tracker', 'TOKEN', 'v2', s.env);
    assert.equal(mode(join(s.dir, 'secrets')), 0o700);
    assert.equal(mode(join(s.dir, 'secrets', 'tracker')), 0o700);
    assert.equal(mode(join(s.dir, 'secrets', 'tracker', 'TOKEN')), 0o600);
    assert.deepEqual(readdirSync(join(s.dir, 'secrets', 'tracker')), ['TOKEN'], 'written beside and renamed: no temp file stays');
    assert.equal(secretValue('tracker', 'TOKEN', s.env), 'v2');
  } finally {
    process.umask(umask);
    s.done();
  }
});

test('a rejected name: a secret\'s name is capital letters, digits and _, a tool\'s a name the registry accepts — nothing is written, nothing outside is read', () => {
  const s = scratch();
  try {
    for (const name of ['token', 'MY-TOKEN', '', '../TOKEN', 'A B']) {
      assert.throws(() => setSecret('tracker', name, 'v', s.env), /is not a secret's name/, name);
      assert.throws(() => secretValue('tracker', name, s.env), /is not a secret's name/, name);
      assert.throws(() => unsetSecret('tracker', name, s.env), /is not a secret's name/, name);
    }
    for (const tool of ['..', '../etc', 'a/b', '', '.hidden']) {
      assert.throws(() => setSecret(tool, 'TOKEN', 'v', s.env), /is not a tool's name/, tool);
      assert.throws(() => secretValue(tool, 'TOKEN', s.env), /is not a tool's name/, tool);
    }
    assert.deepEqual(readdirSync(s.dir), []);
  } finally {
    s.done();
  }
});

test('a value is one non-empty line, and an error never shows it', () => {
  const s = scratch();
  try {
    assert.throws(() => setSecret('tracker', 'TOKEN', '', s.env), /the value of tracker's TOKEN is empty/);
    assert.throws(
      () => setSecret('tracker', 'TOKEN', 'MARKER-91\nsecond', s.env),
      (e: Error) => /more than one line/.test(e.message) && !e.message.includes('MARKER-91'),
    );
    assert.equal(secretValue('tracker', 'TOKEN', s.env), undefined);
  } finally {
    s.done();
  }
});

test('a value with white space at its ends, or of white space alone, is refused: fetch would send it trimmed, and the value sent would not be the value redacted', () => {
  const s = scratch();
  try {
    for (const v of ['MARKER-92 ', ' MARKER-92', 'MARKER-92\t', ' ', '\t']) {
      assert.throws(() => setSecret('tracker', 'TOKEN', v, s.env), (e: Error) => /begins or ends with white space/.test(e.message) && !e.message.includes('MARKER-92'), JSON.stringify(v));
    }
    setSecret('tracker', 'TOKEN', 'two words', s.env); // white space inside is the value's own
    assert.equal(secretValue('tracker', 'TOKEN', s.env), 'two words');
  } finally {
    s.done();
  }
});

test('a link planted at the name the value is first written to: the value never goes through it, and the secret is a file of its own', () => {
  const s = scratch();
  try {
    const dir = join(s.dir, 'secrets', 'tracker');
    mkdirSync(dir, { recursive: true, mode: 0o777 }); // made by hand before setSecret made it 0700
    const elsewhere = join(s.dir, 'elsewhere.txt');
    writeFileSync(elsewhere, '', { mode: 0o644 });
    symlinkSync(elsewhere, join(dir, `.TOKEN.${process.pid}.tmp`));
    setSecret('tracker', 'TOKEN', 'Planted-Value-1', s.env);
    assert.equal(readFileSync(elsewhere, 'utf8'), '', 'nothing written through the link');
    assert.equal(lstatSync(join(dir, 'TOKEN')).isSymbolicLink(), false);
    assert.equal(mode(join(dir, 'TOKEN')), 0o600);
    assert.equal(secretValue('tracker', 'TOKEN', s.env), 'Planted-Value-1');
    assert.deepEqual(readdirSync(dir), ['TOKEN']);
  } finally {
    s.done();
  }
});

test('two tools with one name keep two values', () => {
  const s = scratch();
  try {
    setSecret('tracker', 'TOKEN', 'tracker-value', s.env);
    setSecret('wiki', 'TOKEN', 'wiki-value', s.env);
    assert.equal(secretValue('tracker', 'TOKEN', s.env), 'tracker-value');
    assert.equal(secretValue('wiki', 'TOKEN', s.env), 'wiki-value');
    assert.equal(secretValue('crm', 'TOKEN', s.env), undefined, 'a third tool has none');
  } finally {
    s.done();
  }
});

test('an unset takes effect at once: the next read finds nothing; unsetting what is not there says so', () => {
  const s = scratch();
  try {
    setSecret('tracker', 'TOKEN', 'v', s.env);
    assert.equal(secretValue('tracker', 'TOKEN', s.env), 'v');
    assert.equal(unsetSecret('tracker', 'TOKEN', s.env), true);
    assert.equal(secretValue('tracker', 'TOKEN', s.env), undefined);
    assert.equal(unsetSecret('tracker', 'TOKEN', s.env), false);
  } finally {
    s.done();
  }
});

test('Scenario: Set once, used at the next call (the file\'s part) — read at each call with no cache: a value set or replaced is what the next read returns', () => {
  const s = scratch();
  try {
    assert.equal(secretValue('tracker', 'TOKEN', s.env), undefined);
    setSecret('tracker', 'TOKEN', 'first', s.env);
    assert.equal(secretValue('tracker', 'TOKEN', s.env), 'first');
    setSecret('tracker', 'TOKEN', 'second', s.env);
    assert.equal(secretValue('tracker', 'TOKEN', s.env), 'second');
  } finally {
    s.done();
  }
});

test('Scenario: The bot is stopped (the file\'s part) — a value set with no bot running is kept on disk for the first call after a start; a hand-written file\'s white space at its ends is not part of it', () => {
  const s = scratch();
  try {
    setSecret('tracker', 'TOKEN', 'kept', s.env); // no bot: the store is files and nothing else
    assert.equal(secretValue('tracker', 'TOKEN', { AVEN_DIR: s.dir }), 'kept');
    mkdirSync(join(s.dir, 'secrets', 'wiki'), { recursive: true });
    for (const typed of ['typed\n', 'typed\n\n', 'typed\r\n', ' typed \n']) {
      writeFileSync(join(s.dir, 'secrets', 'wiki', 'TOKEN'), typed);
      assert.equal(secretValue('wiki', 'TOKEN', s.env), 'typed', JSON.stringify(typed));
    }
    for (const blank of ['\n', ' \t\n\n']) {
      writeFileSync(join(s.dir, 'secrets', 'wiki', 'EMPTY'), blank);
      assert.equal(secretValue('wiki', 'EMPTY', s.env), undefined, 'a file of white space is no value');
    }
  } finally {
    s.done();
  }
});
