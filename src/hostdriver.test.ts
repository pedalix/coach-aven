import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Config } from './config.js';
import { createDriver } from './driver.js';
import { cliVersionOf, HostDriver, hostExecScript, hostProbeScript, inLoginShell, parseHostProbe } from './hostdriver.js';
import { log } from './log.js';
import type { SshResult, SshRun } from './sshdocker.js';

const cfg = (hostSsh?: string): Config => ({ ...(hostSsh ? { hostSsh } : {}), sandbox: { namePrefix: 'proj-' } }) as unknown as Config;

test('createDriver — "host" is the host driver, and without HOST_SSH it fails at first use naming the setting', () => {
  assert.ok(createDriver(cfg('local'), 'host') instanceof HostDriver);
  assert.throws(() => createDriver(cfg(), 'host'), /HOST_SSH is not set/);
});

test('scripts — the probe names the project directory quoted; a login shell runs the CLI; exec copes without `timeout`', () => {
  assert.match(hostProbeScript('proj-desk', true), /r="\$h\/\.coach-aven\/"'proj-desk'\nmkdir -p "\$r\/sess" "\$r\/inbox" "\$r\/outbox" && chmod 700/);
  assert.match(hostProbeScript('proj-desk', false), /\[ -d "\$r" \] \|\| \{ echo missing; exit 0; \}/);
  assert.throws(() => hostProbeScript("proj-x'; rm -rf ~", true), /unsafe token/);
  assert.equal(inLoginShell('claude --version'), `"\${SHELL:-/bin/sh}" -lc 'export PATH="$PATH:$HOME/.local/bin:$HOME/.claude/local:/opt/homebrew/bin:/usr/local/bin"; claude --version'`);
  assert.equal(hostExecScript('ls', { timeout: 5 }), `exec 2>&1\nif command -v timeout >/dev/null 2>&1; then timeout 5 sh -c 'ls'; else sh -c 'ls'; fi`);
  assert.deepEqual(parseHostProbe('home=/Users/mira\nclaude=2.1.332 (Claude Code)\nready\n'), { home: '/Users/mira', claude: '2.1.332 (Claude Code)' });
  assert.deepEqual(parseHostProbe('home=/home/mira\nclaude=\nready'), { home: '/home/mira', claude: '' });
  assert.equal(parseHostProbe('missing\n'), undefined);
  assert.equal(cliVersionOf('2.1.332 (Claude Code)'), '2.1.332');
});

// The machine, for real: this process's own `sh` with HOME and SHELL pointed at a scratch directory, a fake `claude`
// in ~/.local/bin (only the login shell's PATH finds it), and `cat` as the session's command.
function machine(): { run: SshRun; home: string; real: string; cleanup: () => void } {
  // HOME through a symlink, as /home → /var/home on some distributions: the bot must work with the resolved path.
  const real = mkdtempSync(join(tmpdir(), 'aven-host-'));
  const home = `${real}-link`;
  symlinkSync(real, home);
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'claude'), '#!/bin/sh\necho "2.1.332 (Claude Code)"\n');
  chmodSync(join(home, '.local', 'bin', 'claude'), 0o755);
  // SHELL: a stand-in that runs the command without the machine's /etc/profile (which may reset PATH and find the
  // real CLI first): the login shell's own reading of profiles is the machine's business, not this test's.
  // bash, which does not exec a command list's last command by itself: the launch's own `exec` must.
  writeFileSync(join(home, 'shell'), '#!/bin/sh\nshift\nexec /bin/bash -c "$1"\n');
  chmodSync(join(home, 'shell'), 0o755);
  const env = { ...process.env, HOME: home, SHELL: join(home, 'shell'), PATH: '/usr/bin:/bin' };
  const run: SshRun = (_host, cmd, opts = {}) =>
    new Promise<SshResult>((resolve, reject) => {
      const child = spawn('sh', ['-c', cmd], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer) => (opts.onStdout ? opts.onStdout(c.toString()) : (stdout += c.toString())));
      child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
      child.stdin.end(opts.stdin ?? '');
    });
  return { run, home, real: realpathSync(real), cleanup: () => (rmSync(home, { force: true }), rmSync(real, { recursive: true, force: true })) };
}

const until = async (cond: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('a session on the machine — warm-up, start, input, the stream, the running probe, a reattach snapshot, the idle stop', { timeout: 30_000 }, async () => {
  const m = machine();
  try {
    const d = new HostDriver(cfg('local'), m.run);
    assert.equal(await d.getSandbox('proj-desk'), undefined, 'a peek makes nothing');
    const h = await d.ensureSandbox('proj-desk', 'desk');
    assert.equal(h.home, m.real, 'the resolved home');
    assert.equal(h.filesRoot, `${m.real}/.coach-aven/proj-desk`);
    assert.equal(statSync(h.filesRoot!).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(h.filesRoot!).sort(), ['inbox', 'outbox', 'sess']);

    await h.createSession('thread-1');
    // As claudeLaunch's host command does: cd, then exec the program, so the recorded pid is the program.
    const { cmdId } = await h.startSessionCommand('thread-1', `cd '${m.home}' && exec env AVEN_SESSION=x cat`);
    assert.match(cmdId, /^\d+$/);
    let seen = '';
    const streamed = h.streamSessionCommandLogs('thread-1', cmdId, (c) => (seen += c));
    await h.sendSessionInput('thread-1', cmdId, 'one\n');
    await h.sendSessionInput('thread-1', cmdId, 'two\n'); // the holder keeps the FIFO open between writers
    await until(() => seen.includes('one\ntwo\n'));
    assert.equal(await h.sessionCommandRunning('thread-1', cmdId), true);
    assert.equal(await h.sessionCommandRunning('thread-1', '1'), false, 'a pid that is not this session\'s');
    assert.equal(await h.sessionCommandLogs('thread-1', cmdId), 'one\ntwo\n');

    // The bot's exec and upload, in the machine's own shell.
    await h.uploadFile(Buffer.from('hi'), `${h.filesRoot}/inbox/t1/1-a.txt`);
    assert.equal((await h.exec(`cat '${h.filesRoot}/inbox/t1/1-a.txt'`, { timeout: 5 })).result, 'hi');
    assert.deepEqual([...(await d.listStates())], [['proj-desk', 'started']]);

    // The idle stop ends the project's sessions — every process of them — and leaves the machine (and its files) alone.
    const holder = readFileSync(join(h.filesRoot!, 'sess', 'thread-1', 'holder'), 'utf8').trim();
    const alive = (pid: string): boolean => {
      try {
        process.kill(Number(pid), 0);
        return true;
      } catch {
        return false;
      }
    };
    assert.ok(alive(cmdId) && alive(holder));
    let ended = 0;
    const out = await d.stopSandbox({ name: 'proj-desk', slug: 'desk', dind: false, recheck: () => true, onStopped: () => ended++ });
    assert.equal(out.kind, 'stopped');
    assert.equal(ended, 1);
    await streamed; // the stream ends with the process
    assert.equal(await h.sessionCommandRunning('thread-1', cmdId), false);
    await until(() => !alive(cmdId) && !alive(holder));
    assert.equal(existsSync(join(h.filesRoot!, 'sess', 'thread-1')), false);
    assert.equal(existsSync(join(h.filesRoot!, 'inbox', 't1', '1-a.txt')), true);
    assert.equal((await d.stopSandbox({ name: 'proj-gone', slug: 'gone', dind: false, recheck: () => true, onStopped: () => ended++ })).kind, 'missing');
    assert.equal((await d.stopSandbox({ name: 'proj-desk', slug: 'desk', dind: false, recheck: () => false, onStopped: () => ended++ })).kind, 'skipped');
    assert.equal(ended, 1);
  } finally {
    m.cleanup();
  }
});

test('warm-up — a machine without claude on the login PATH fails naming it; an unmeasured CLI version warns once', async (t) => {
  const m = machine();
  try {
    const warn = t.mock.method(log, 'warn', () => {});
    writeFileSync(join(m.home, '.local', 'bin', 'claude'), '#!/bin/sh\necho "9.9.9 (Claude Code)"\n');
    const d = new HostDriver(cfg('local'), m.run);
    await d.ensureSandbox('proj-desk', 'desk');
    await d.ensureSandbox('proj-desk', 'desk');
    assert.equal(warn.mock.calls.filter((c) => String(c.arguments[0]).includes('9.9.9')).length, 1);
    // No CLI at all: the probe's line is empty (a machine's /usr/local/bin may hold one, so the answer is scripted).
    const none: SshRun = async () => ({ code: 0, stdout: `home=${m.home}\nclaude=\nready\n`, stderr: '' });
    await assert.rejects(new HostDriver(cfg('local'), none).ensureSandbox('proj-desk', 'desk'), /no `claude` on its user's login-shell PATH/);
  } finally {
    m.cleanup();
  }
});
