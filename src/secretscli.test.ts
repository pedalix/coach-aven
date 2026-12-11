// `orch secret set|unset` (OpenSpec `chat-write-path`, task 5.2): a value piped in or typed without echo lands in
// `secrets/<tool>/<NAME>` and is printed nowhere; a tool the configuration does not define is refused; no running bot
// is needed; without RULES=1 the commands do not exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { readHidden, registerSecretCommands, runSecretSet, runSecretUnset, type SecretInput, type SecretIo } from './secretscli.js';
import { secretValue } from './secrets.js';

const VALUE = 'MARKER-0b9d-tracker-token';

/** An installation whose configuration defines `tracker`, and a terminal-less standard input carrying `input`. */
function installation(input?: string): { dir: string; io: SecretIo; said: () => string; status: () => number | undefined } {
  const dir = mkdtempSync(join(tmpdir(), 'aven-secretscli-'));
  writeFileSync(join(dir, 'projects.config.json'), JSON.stringify({
    projects: [{ slug: 'shop', repos: ['Bluefin/shop'], tools: ['tracker'] }],
    tools: [{ name: 'tracker', url: 'https://tracker.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } }],
  }));
  const stdin = new PassThrough();
  if (input !== undefined) stdin.end(input);
  let text = '';
  let status: number | undefined;
  const io: SecretIo = {
    env: { AVEN_DIR: dir, RULES: '1' },
    stdin,
    out: (s) => void (text += s),
    err: (s) => void (text += s),
    exit: (s) => void (status = s),
  };
  return { dir, io, said: () => text, status: () => status };
}

test('a piped value lands in the file, its final line break stripped, and is printed nowhere; no bot runs', async () => {
  const i = installation(`${VALUE}\n`);
  assert.equal(await runSecretSet('tracker', 'TOKEN', i.io), 0);
  const file = join(i.dir, 'secrets', 'tracker', 'TOKEN');
  assert.equal(readFileSync(file, 'utf8'), VALUE);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(secretValue('tracker', 'TOKEN', i.io.env), VALUE, 'what the bot\'s next call reads');
  assert.ok(!i.said().includes(VALUE), i.said());
  assert.match(i.said(), /^tracker's TOKEN is set on this machine \(.*secrets\/tracker\/TOKEN\): the bot's next call of tracker carries it\n$/);
  // A here-string's \r\n too; only the final line break goes.
  const j = installation(`${VALUE}\r\n`);
  assert.equal(await runSecretSet('tracker', 'TOKEN', j.io), 0);
  assert.equal(readFileSync(join(j.dir, 'secrets', 'tracker', 'TOKEN'), 'utf8'), VALUE);
});

test('at a terminal the value is read in raw mode with no echo: the prompt and a line break are all that is written', async () => {
  const i = installation();
  const raw: boolean[] = [];
  const tty = Object.assign(i.io.stdin, { isTTY: true, setRawMode: (on: boolean) => raw.push(on) }) as SecretInput;
  const done = runSecretSet('tracker', 'TOKEN', { ...i.io, stdin: tty });
  setImmediate(() => {
    (tty as PassThrough).write('MARKER-0b9d-trackerX');
    (tty as PassThrough).write('\u007f-token\r');
  });
  assert.equal(await done, 0);
  assert.equal(readFileSync(join(i.dir, 'secrets', 'tracker', 'TOKEN'), 'utf8'), VALUE, 'backspace took the X back');
  assert.deepEqual(raw, [true, false]);
  assert.ok(!i.said().includes('MARKER'), i.said());
  assert.match(i.said(), /^tracker's TOKEN \(not shown\): \ntracker's TOKEN is set/);
});

test('Ctrl-C at the prompt sets nothing', async () => {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => undefined });
  let shown = '';
  const p = readHidden(stdin, (s) => void (shown += s), 'TOKEN: ');
  stdin.write('half\u0003');
  await assert.rejects(p, /cancelled: nothing was set/);
  assert.equal(shown, 'TOKEN: \n');
});

test('a tool the configuration does not define is refused, nothing is read or written; a name of the wrong form too', async () => {
  const i = installation(`${VALUE}\n`);
  assert.equal(await runSecretSet('notes', 'TOKEN', i.io), 2);
  assert.match(i.said(), /defines no tool "notes": a secret is set for one of the tools its "tools" list defines \(tracker\)/);
  assert.equal(existsSync(join(i.dir, 'secrets')), false);
  const j = installation(`${VALUE}\n`);
  assert.equal(await runSecretSet('tracker', 'token', j.io), 2);
  assert.match(j.said(), /"token" is not a secret's name/);
  assert.equal(existsSync(join(j.dir, 'secrets')), false);
  assert.ok(!i.said().includes(VALUE) && !j.said().includes(VALUE));
});

test('an empty value, or one of two lines, is refused naming the tool and the name only', async () => {
  for (const input of ['\n', `${VALUE}\nsecond line\n`]) {
    const i = installation(input);
    assert.equal(await runSecretSet('tracker', 'TOKEN', i.io), 1);
    assert.match(i.said(), /^the value of tracker's TOKEN (is empty|is more than one line)/);
    assert.ok(!i.said().includes(VALUE));
    assert.equal(existsSync(join(i.dir, 'secrets', 'tracker', 'TOKEN')), false);
  }
});

test('unset removes the value, says so when there was none, and takes a name the configuration no longer defines (an earlier tool\'s leftover)', async () => {
  const i = installation(`${VALUE}\n`);
  await runSecretSet('tracker', 'TOKEN', i.io);
  assert.equal(runSecretUnset('tracker', 'TOKEN', i.io), 0);
  assert.equal(secretValue('tracker', 'TOKEN', i.io.env), undefined);
  assert.equal(runSecretUnset('tracker', 'TOKEN', i.io), 0);
  assert.match(i.said(), /tracker has no TOKEN on this machine: nothing to remove\n$/);
  assert.equal(runSecretUnset('oldtool', 'TOKEN', i.io), 0, 'not defined: still unset');
});

test('the commands: registered with RULES=1 and driven through the program; absent without it', async () => {
  const i = installation(`${VALUE}\n`);
  const program = new Command().exitOverride();
  registerSecretCommands(program, i.io);
  await program.parseAsync(['secret', 'set', 'tracker', 'TOKEN'], { from: 'user' });
  assert.equal(i.status(), undefined, 'exit 0');
  assert.equal(secretValue('tracker', 'TOKEN', i.io.env), VALUE);
  await program.parseAsync(['secret', 'set', 'notes', 'TOKEN'], { from: 'user' });
  assert.equal(i.status(), 2);
  for (const rules of [undefined, '0']) {
    const off = new Command();
    registerSecretCommands(off, { ...i.io, env: { ...i.io.env, RULES: rules } });
    assert.deepEqual(off.commands.map((c) => c.name()), [], `RULES=${String(rules)}`);
  }
});
