// The deploy tooling has one runtime (OpenSpec container-deploy; the systemd path retired with
// retire-systemd-deploy): deploy.env's CHAT_DRIVER is the bot container's command, a leftover RUNTIME=compose is
// accepted, RUNTIME=systemd refused, and the compose file renders from the overlay and what the box says.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = new URL('../../../', import.meta.url).pathname;
const SLUG = `zz-deploy-test-${process.pid}`;
const OVERLAY = `${ROOT}infra/${SLUG}`;
const BASE = 'DEPLOY_HOST=h\nDEPLOY_USER=deployer\nROOT_USER=root\nREMOTE_DIR=/var/www/coach-aven\nSERVICE_NAME=coach-aven\n';

before(() => mkdirSync(OVERLAY, { recursive: true }));
after(() => rmSync(OVERLAY, { recursive: true, force: true }));

test('export and import carry hub.peers.json beside the projects config when present — never the private hub key', () => {
  writeFileSync(`${OVERLAY}/deploy.env`, BASE);
  const out = execFileSync('bash', [`${ROOT}infra/deploy/deploy.sh`, SLUG, 'runtime-files'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(out, 'required .env github-app-private-key.pem projects.config.json\noptional mirrors.json hub.peers.json\ndirs projects.d\npulled projects.history.jsonl\n');
});


test('the overlay’s layout is the installation directory’s: what `runtime-files` carries is what the bot reads (installation-directory)', async () => {
  const { dotenvPath, historyPath, mirrorsCacheDir, projectsConfigDefault } = await import('../../paths.js');
  const { mirrorsPath } = await import('../../mirrors.js');
  const { peersPath } = await import('../../messaging/peers.js');
  const { basename, dirname, relative } = await import('node:path');
  writeFileSync(`${OVERLAY}/deploy.env`, BASE);
  const out = execFileSync('bash', [`${ROOT}infra/deploy/deploy.sh`, SLUG, 'runtime-files'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const carried = Object.fromEntries(out.trim().split('\n').map((l) => { const [k, ...v] = l.split(' '); return [k, v]; })) as Record<'required' | 'optional' | 'dirs' | 'pulled', string[]>;
  // What the bot reads from the installation directory, by name: .env, the projects config with the prompts
  // directory and the peers file beside it, the mirror list, and the App key under the template's name.
  const dir = '/srv/acme';
  const env = { AVEN_DIR: dir };
  const config = projectsConfigDefault(env);
  const keyLine = readFileSync(`${ROOT}infra/deploy/ops.example/.env.example`, 'utf8').match(/^GITHUB_APP_PRIVATE_KEY_PATH=(.+)$/m);
  assert.ok(keyLine, 'the template names the key file');
  const read = {
    required: [relative(dir, dotenvPath(env)), basename(keyLine[1]), relative(dir, config)],
    optional: [relative(dir, mirrorsPath({}, dir)), relative(dir, peersPath(config))],
    dirs: [relative(dir, `${dirname(config)}/projects.d`)],
    // What the bot alone writes beside its configuration (chat-write-path D13): pulled, never uploaded.
    pulled: [relative(dir, historyPath(config))],
  };
  assert.deepEqual(carried, read);
  // The prompts directory the loader reads beside the config (projects.ts) and the mirror cache stay inside the directory too.
  assert.match(readFileSync(`${ROOT}src/projects.ts`, 'utf8'), /join\(dirname\(path\), 'projects\.d'\)/);
  assert.equal(relative(dir, mirrorsCacheDir(env)), 'mirrors');
});

// ── the compose runtime (OpenSpec container-deploy): RUNTIME, the rendered compose file ────────────────

function renderCompose(deployEnv: string, args: string[]): { out: string; status: number } {
  writeFileSync(`${OVERLAY}/deploy.env`, deployEnv);
  try {
    return { out: execFileSync('bash', [`${ROOT}infra/deploy/deploy.sh`, SLUG, 'render-compose', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), status: 0 };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return { out: `${err.stdout ?? ''}${err.stderr ?? ''}`, status: err.status ?? 1 };
  }
}
const COMPOSE = `${BASE}RUNTIME=compose\n`;
// The rendered file without its comment header, for what must NOT be in it.
const body = (yaml: string): string => yaml.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
const BOX = ['1001', '1001', '/home/deployer'];
const hasDocker = (() => { try { execFileSync('docker', ['compose', 'version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
// `docker compose config` accepts the rendered file (with a pin beside it, as on the box).
function composeConfigAccepts(yaml: string): void {
  if (!hasDocker) return;
  const dir = `${OVERLAY}/compose-check`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/compose.yaml`, yaml);
  writeFileSync(`${dir}/.env`, 'AVEN_VERSION=v1.4.0\nAVEN_RELEASE=v1.4.0\n');
  execFileSync('docker', ['compose', '-f', `${dir}/compose.yaml`, 'config', '--quiet'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
}

test('one runtime: no RUNTIME renders the compose file, a leftover RUNTIME=compose the same bytes; systemd is refused naming v0.44.0 and the checklist, docker naming compose (retire-systemd-deploy)', () => {
  const plain = renderCompose(BASE, [...BOX, 'local', '999']);
  assert.equal(plain.status, 0, plain.out);
  assert.match(plain.out, /^  image: ghcr\.io\/pedalix\/coach-aven:\$\{AVEN_VERSION\}$/m);
  assert.equal(renderCompose(COMPOSE, [...BOX, 'local', '999']).out, plain.out);
  const systemd = renderCompose(`${BASE}RUNTIME=systemd\n`, [...BOX, 'local', '999']);
  assert.notEqual(systemd.status, 0);
  assert.match(systemd.out, /RUNTIME=systemd .*retired after v0\.44\.0 .*infra\/deploy\/README\.md/);
  const docker = renderCompose(`${BASE}RUNTIME=docker\n`, [...BOX, 'local', '999']);
  assert.notEqual(docker.status, 0);
  assert.match(docker.out, /RUNTIME must be compose or absent \(got 'docker'/);
});

test('CHAT_DRIVER is the bot container’s command: absent = slack, web runs orch web; an unknown driver is refused with the list', () => {
  assert.match(renderCompose(BASE, [...BOX, 'local', '999']).out, /^    command: \["slack"\]$/m);
  assert.match(renderCompose(`${BASE}CHAT_DRIVER=web\n`, [...BOX, 'local', '999']).out, /^    command: \["web"\]$/m);
  const { out, status } = renderCompose(`${BASE}CHAT_DRIVER=irc\n`, [...BOX, 'local', '999']);
  assert.notEqual(status, 0);
  assert.match(out, /CHAT_DRIVER must be one of: slack, teams, web/);
});

test('compose, Slack by default with the sandboxes on the box’s own Docker: the deployer’s user and home, the directory as AVEN_DIR and working directory, host network, the socket and its group, no ssh keys, no daemon', () => {
  const { out, status } = renderCompose(COMPOSE, [...BOX, 'local', '999']);
  assert.equal(status, 0, out);
  assert.match(out, /^name: coach-aven$/m);
  assert.match(out, /^  image: ghcr\.io\/pedalix\/coach-aven:\$\{AVEN_VERSION\}$/m);
  assert.match(out, /^  user: "1001:1001"$/m);
  assert.match(out, /^  working_dir: \/var\/www\/coach-aven$/m);
  assert.match(out, /^    AVEN_DIR: \/var\/www\/coach-aven$/m);
  assert.match(out, /^    HOME: \/home\/deployer$/m);
  assert.match(out, /^    SENTRY_RELEASE: \$\{AVEN_RELEASE\}$/m);
  assert.match(out, /^  network_mode: host$/m);
  assert.match(out, /^  init: true$/m);
  assert.match(out, /^  stop_grace_period: 90s$/m);
  assert.match(out, /^  restart: unless-stopped$/m);
  assert.match(out, /^    - \/var\/www\/coach-aven:\/var\/www\/coach-aven$/m);
  assert.match(out, /^    - \/home\/deployer\/\.config\/coach-aven:\/home\/deployer\/\.config\/coach-aven$/m);
  assert.match(out, /^    - \/etc\/passwd:\/etc\/passwd:ro$/m);
  assert.match(out, /^    - \/var\/run\/docker\.sock:\/var\/run\/docker\.sock$/m);
  assert.match(out, /^  group_add:\n    - "999"$/m);
  assert.match(out, /^    command: \["slack"\]$/m);
  assert.match(out, /^      driver: journald$/m);
  assert.doesNotMatch(body(out), /\.ssh/);
  assert.doesNotMatch(body(out), /sources-daemon/);
  assert.doesNotMatch(body(out), /\.netrc|\.credentials\.json/);
  assert.doesNotMatch(body(out), /# @/, 'no render tag survives');
  composeConfigAccepts(out);
});

test('compose, Teams with the sandboxes on another host: orch teams, the deployer’s .ssh read-only, no Docker socket', () => {
  const { out, status } = renderCompose(`${COMPOSE}CHAT_DRIVER=teams\n`, [...BOX, 'aven@sandboxes.example.com', '999']);
  assert.equal(status, 0, out);
  assert.match(out, /^    command: \["teams"\]$/m);
  assert.match(out, /^    - \/home\/deployer\/\.ssh:\/home\/deployer\/\.ssh:ro$/m);
  assert.doesNotMatch(body(out), /docker\.sock|group_add/);
  composeConfigAccepts(out);
});

test('compose with a daemon: a second container runs sources daemon on the listen address, from the same image', () => {
  const { out, status } = renderCompose(`${COMPOSE}DAEMON_LISTEN=127.0.0.1:3416\n`, [...BOX, 'local', '999']);
  assert.equal(status, 0, out);
  assert.match(out, /^  sources-daemon:\n    <<: \*aven\n    command: \["sources", "daemon", "--listen", "127\.0\.0\.1:3416"\]$/m);
  assert.match(out, /^        tag: coach-aven-sources-daemon$/m);
  composeConfigAccepts(out);
});

test('compose: ~/.netrc is mounted read-only only when it exists on the box; the Claude credential never is (it comes from .env)', () => {
  const both = renderCompose(COMPOSE, [...BOX, 'local', '999', 'netrc,claude']);
  assert.equal(both.status, 0, both.out);
  assert.match(both.out, /^    - \/home\/deployer\/\.netrc:\/home\/deployer\/\.netrc:ro$/m);
  assert.doesNotMatch(body(both.out), /\.credentials\.json/, 'a single-file mount of a credential Claude Code rewrites breaks the container on its next start');
  const none = renderCompose(COMPOSE, [...BOX, 'local', '999']);
  assert.doesNotMatch(body(none.out), /\.netrc|\.credentials\.json/);
  composeConfigAccepts(both.out);
});

test('compose: IMAGE and SERVICE_NAME from the overlay name the image and the project', () => {
  const { out, status } = renderCompose(`${COMPOSE.replace('SERVICE_NAME=coach-aven', 'SERVICE_NAME=acme-bot')}IMAGE=ghcr.io/acme/coach-aven\n`, [...BOX, 'local', '999']);
  assert.equal(status, 0, out);
  assert.match(out, /^name: acme-bot$/m);
  assert.match(out, /^  image: ghcr\.io\/acme\/coach-aven:\$\{AVEN_VERSION\}$/m);
  assert.match(out, /^        tag: acme-bot$/m);
});

test('logs: the last 100 lines as before; --since and --tail narrow it, and nothing else reaches the box (fleet-tools)', () => {
  writeFileSync(`${OVERLAY}/deploy.env`, BASE);
  const logs = (...args: string[]) => spawnSync('bash', [`${ROOT}infra/deploy/deploy.sh`, SLUG, 'logs-command', ...args], { encoding: 'utf8' });
  const said = (...args: string[]) => logs(...args).stdout.trim();
  const base = 'cd /var/www/coach-aven/compose && docker compose logs --no-log-prefix';
  // Without an option the command is the one `logs` always ran.
  assert.equal(said(), `${base} --tail=100 bot`);
  assert.equal(said('-f'), `${base} --tail=100 -f bot`);
  // A time alone means every line of that time; --tail says how many of them.
  assert.equal(said('--since', '30m'), `${base} --tail=all --since=30m bot`);
  assert.equal(said('--tail', '500'), `${base} --tail=500 bot`);
  assert.equal(said('--since', '2h', '--tail', '50', '-f'), `${base} --tail=50 --since=2h -f bot`);
  // The options end up in a remote shell's command line: anything that is not a duration or a number is refused here.
  for (const bad of [['--since', '1 day'], ['--since', '5m; id'], ['--tail', '5; id'], ['--tail', 'all'], ['--since'], ['$(id)'], ['bot; id']]) {
    const r = logs(...bad);
    assert.equal(r.status, 1, bad.join(' '));
    assert.equal(r.stdout.trim(), '', bad.join(' '));
    assert.match(r.stderr, /logs (--since takes a duration|--tail takes a number|takes -f, --since <duration> and --tail <lines>)/);
  }
});

test('the sandbox host deploy.sh reads is the bot\'s: the last non-empty SANDBOX_HOST; the retired name is not read', () => {
  writeFileSync(`${OVERLAY}/deploy.env`, BASE);
  const host = (env: string) => execFileSync('bash', [`${ROOT}infra/deploy/deploy.sh`, SLUG, 'sandbox-host'], { encoding: 'utf8', input: env }).trim();
  assert.equal(host('SANDBOX_HOST=local\n'), 'local');
  assert.equal(host('SANDBOX_HOST=a@one.example\nSANDBOX_HOST=a@two.example\nSANDBOX_HOST=\n'), 'a@two.example', 'the last non-empty one, as dotenv');
  assert.equal(host('SSHDOCKER_HOST=aven@old.example\n'), '');
});

// ── ship-dispatcher: a local installation deploys without ssh, a box exactly as before, and `pinned` ──────────
// Fake docker/systemctl/ssh on PATH: the deploy runs end to end with no Docker and no network. The fake ssh logs
// its argv (one line per call) and, for `bash -s`, keeps the script it was fed.
const SHA = 'a'.repeat(40);
function fakeBox(): { bin: string; dir: string; sshLog: string; sshStdin: string; env: NodeJS.ProcessEnv } {
  const base = `${tmpdir()}/zz-ship-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const bin = `${base}/bin`, dir = `${base}/box`;
  mkdirSync(bin, { recursive: true });
  mkdirSync(`${dir}/compose`, { recursive: true });
  writeFileSync(`${dir}/.env`, '');
  writeFileSync(`${dir}/compose/compose.yaml`, 'services: {}\n');
  const sshLog = `${base}/ssh.log`, sshStdin = `${base}/ssh.stdin`;
  const exe = (name: string, body: string) => writeFileSync(`${bin}/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  exe('docker', 'case "$1 $2" in "compose logs") echo "Slack bot running";; esac; exit 0');
  exe('systemctl', 'exit 3');
  exe('ssh', `echo "$*" >> ${sshLog}
for last; do :; done
case "$last" in -s) cat > ${sshStdin}; exit 0;; esac
case "$*" in *AVEN_VERSION*) echo v9.9.9;; *"echo ok"*) echo ok;; esac
exit 0`);
  return { bin, dir, sshLog, sshStdin, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } };
}
const overlay = (slug: string, env: string) => { mkdirSync(`${ROOT}infra/${slug}`, { recursive: true }); writeFileSync(`${ROOT}infra/${slug}/deploy.env`, env); };
const dropOverlay = (slug: string) => rmSync(`${ROOT}infra/${slug}`, { recursive: true, force: true });
const deploySh = (slug: string, args: string[], env: NodeJS.ProcessEnv) =>
  spawnSync('bash', [`${ROOT}infra/deploy/deploy.sh`, slug, ...args], { encoding: 'utf8', env });

test('DEPLOY_HOST=localhost: deploy pulls, pins and starts on this machine with no ssh (ship-dispatcher)', () => {
  const box = fakeBox(), slug = `zz-local-${process.pid}`;
  overlay(slug, `DEPLOY_HOST=localhost\nDEPLOY_USER=me\nROOT_USER=root\nREMOTE_DIR=${box.dir}\nSERVICE_NAME=svc-test\nCANARY=1\n`);
  try {
    const r = deploySh(slug, ['deploy', `sha-${SHA}`], box.env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(`${box.dir}/compose/.env`, 'utf8'), `AVEN_VERSION=sha-${SHA}\nAVEN_RELEASE=main@aaaaaaa\n`);
    assert.match(readFileSync(`${box.dir}/deploys.log`, 'utf8'), new RegExp(`^\\S+Z sha-${SHA} ok$`, 'm'));
    assert.equal(existsSync(box.sshLog), false, 'no ssh connection for a local installation');
  } finally { dropOverlay(slug); }
});

test('a box that answers before its script was written out whole is still a deploy that went through', () => {
  // The script is written by several `cat`s. A slow one here stands for a loaded machine: the box's shell reaches
  // `exit 0` while the last lines are still to come. Piped straight in, the writer then died of SIGPIPE and the
  // deploy read as failed (141) though the box had started the version and written its `ok` line.
  const box = fakeBox(), slug = `zz-slow-${process.pid}`;
  const cat = execFileSync('sh', ['-c', 'command -v cat'], { encoding: 'utf8' }).trim();
  writeFileSync(`${box.bin}/cat`, `#!/bin/sh\nsleep 0.2\nexec ${cat} "$@"\n`, { mode: 0o755 });
  overlay(slug, `DEPLOY_HOST=localhost\nDEPLOY_USER=me\nROOT_USER=root\nREMOTE_DIR=${box.dir}\nSERVICE_NAME=svc-test\nCANARY=1\n`);
  try {
    for (const args of [['deploy', `sha-${SHA}`], ['restart'], ['start']]) {
      const r = deploySh(slug, args, box.env);
      assert.equal(r.status, 0, `${args[0]}: ${r.stderr}`);
      assert.match(r.stdout, /is live \(slack\)/, args[0]);
    }
    assert.match(readFileSync(`${box.dir}/deploys.log`, 'utf8'), new RegExp(`^\\S+Z sha-${SHA} ok$`, 'm'));
  } finally { dropOverlay(slug); }
});

test('a remote host still deploys over ssh with the same argv and script (ship-dispatcher, default-preserving)', () => {
  const box = fakeBox(), slug = `zz-remote-${process.pid}`;
  overlay(slug, `DEPLOY_HOST=h\nDEPLOY_USER=deployer\nROOT_USER=root\nREMOTE_DIR=${box.dir}\nSERVICE_NAME=svc-test\n`);
  try {
    const r = deploySh(slug, ['deploy', 'v1.2.3'], box.env);
    assert.equal(r.status, 0, r.stderr);
    const calls = readFileSync(box.sshLog, 'utf8').trim().split('\n');
    const opts = '-o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 -o ServerAliveInterval=30 -o ServerAliveCountMax=10 deployer@h';
    assert.equal(calls.at(-1), `${opts} bash -s`);
    assert.ok(calls.every((c) => c.startsWith(opts)), calls.join('\n'));
    const script = readFileSync(box.sshStdin, 'utf8');
    assert.match(script, /docker pull --quiet "ghcr\.io\/pedalix\/coach-aven:v1\.2\.3"/);
    assert.match(script, /AVEN_VERSION=%s\\nAVEN_RELEASE=%s\\n' "v1\.2\.3" "v1\.2\.3"/);
  } finally { dropOverlay(slug); }
});

test('pinned prints the pinned version, locally or over ssh; nothing pinned exits 1 (ship-dispatcher D4)', () => {
  const box = fakeBox(), local = `zz-pin-l-${process.pid}`, remote = `zz-pin-r-${process.pid}`;
  overlay(local, `DEPLOY_HOST=localhost\nDEPLOY_USER=me\nROOT_USER=root\nREMOTE_DIR=${box.dir}\nSERVICE_NAME=svc-test\n`);
  overlay(remote, `DEPLOY_HOST=h\nDEPLOY_USER=deployer\nROOT_USER=root\nREMOTE_DIR=${box.dir}\nSERVICE_NAME=svc-test\n`);
  try {
    const none = deploySh(local, ['pinned'], box.env);
    assert.equal(none.status, 1);
    writeFileSync(`${box.dir}/compose/.env`, 'AVEN_VERSION=v1.2.3\nAVEN_RELEASE=v1.2.3\n');
    assert.equal(deploySh(local, ['pinned'], box.env).stdout, 'v1.2.3\n');
    assert.equal(existsSync(box.sshLog), false);
    assert.equal(deploySh(remote, ['pinned'], box.env).stdout, 'v9.9.9\n', 'read on the box over ssh');
  } finally { dropOverlay(local); dropOverlay(remote); }
});

// ── chat-write-path D13: the bot's history comes back with import, and export refuses over newer changes ─────────
// A box that does what it is told: the fake ssh runs its last argument in a shell here (REMOTE_DIR is a directory
// of this machine) and the fake scp copies with the `user@host:` prefix taken off. The overlay is a git checkout
// with an upstream, as export wants it.
function runningBox(slug: string): { dir: string; overlay: string; env: NodeJS.ProcessEnv; commit(message: string): void } {
  const base = `${tmpdir()}/zz-history-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const bin = `${base}/bin`, dir = `${base}/box`, origin = `${base}/origin.git`, ov = `${ROOT}infra/${slug}`;
  for (const d of [bin, dir, ov]) mkdirSync(d, { recursive: true });
  const exe = (name: string, body: string) => writeFileSync(`${bin}/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  exe('ssh', 'for last; do :; done\nexec sh -c "$last"');
  exe('scp', 'src=""; dst=""\nfor a; do src="$dst"; dst="$a"; done\nexec cp "${src#*@*:}" "${dst#*@*:}"');
  writeFileSync(`${ov}/deploy.env`, `DEPLOY_HOST=h\nDEPLOY_USER=deployer\nROOT_USER=root\nREMOTE_DIR=${dir}\nSERVICE_NAME=svc-test\n`);
  writeFileSync(`${ov}/.env`, 'A=1\n');
  writeFileSync(`${ov}/github-app-private-key.pem`, 'not a key\n');
  writeFileSync(`${ov}/projects.config.json`, '{"projects":["from the overlay"]}\n');
  const git = (...a: string[]) => execFileSync('git', ['-C', ov, '-c', 'user.name=Deploy Test', '-c', 'user.email=deploy-test@example.com', ...a], { stdio: 'pipe' });
  execFileSync('git', ['init', '-q', '--bare', origin], { stdio: 'pipe' });
  execFileSync('git', ['init', '-q', ov], { stdio: 'pipe' });
  const commit = (message: string) => { git('add', '-A'); git('commit', '-q', '-m', message); };
  commit('the overlay');
  git('remote', 'add', 'origin', origin);
  git('push', '-q', '-u', 'origin', 'HEAD');
  return { dir, overlay: ov, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, commit };
}
const HISTORY = 'projects.history.jsonl';
const lines = (n: number) => Array.from({ length: n }, (_, i) => `{"ask":"a${i + 1}"}\n`).join('');

test('export where the bot never wrote goes as it always did: the three files uploaded, no history on the box (chat-write-path D13)', () => {
  const slug = `zz-history-none-${process.pid}`, box = runningBox(slug);
  try {
    const r = deploySh(slug, ['export'], box.env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(`${box.dir}/projects.config.json`, 'utf8'), '{"projects":["from the overlay"]}\n');
    assert.equal(readFileSync(`${box.dir}/.env`, 'utf8'), 'A=1\n');
    assert.equal(existsSync(`${box.dir}/github-app-private-key.pem`), true);
    assert.equal(existsSync(`${box.dir}/${HISTORY}`), false);
  } finally { dropOverlay(slug); }
});

test('export refuses while the box has changes the overlay lacks, and uploads nothing; import brings them, and then it goes (chat-write-path D13)', () => {
  const slug = `zz-history-newer-${process.pid}`, box = runningBox(slug);
  try {
    // The bot changed the configuration twice on the box; the overlay knows of neither change.
    writeFileSync(`${box.dir}/projects.config.json`, '{"projects":["as the bot left it"]}\n');
    writeFileSync(`${box.dir}/.env`, 'A=box\n');
    writeFileSync(`${box.dir}/github-app-private-key.pem`, 'not a key\n');
    writeFileSync(`${box.dir}/${HISTORY}`, lines(2));
    const refused = deploySh(slug, ['export'], box.env);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /the bot made 2 change\(s\) to the configuration on the box since the last import: \S+projects\.history\.jsonl has 2 line\(s\), the overlay's copy has 0/);
    assert.match(refused.stderr, /nothing was uploaded\. Run: import, review and commit what it shows, then export/);
    assert.equal(readFileSync(`${box.dir}/projects.config.json`, 'utf8'), '{"projects":["as the bot left it"]}\n', 'the box keeps the bot\'s file');
    assert.equal(readFileSync(`${box.dir}/.env`, 'utf8'), 'A=box\n', 'nothing at all was uploaded');

    // One line behind is behind too.
    writeFileSync(`${box.overlay}/${HISTORY}`, lines(1));
    box.commit('one line of the history');
    assert.match(deploySh(slug, ['export'], box.env).stderr, /the bot made 1 change\(s\) .* has 2 line\(s\), the overlay's copy has 1/);

    // import pulls the configuration and the history; the drift is shown for a commit.
    const pulled = deploySh(slug, ['import'], box.env);
    assert.equal(pulled.status, 0, pulled.stderr);
    assert.equal(readFileSync(`${box.overlay}/${HISTORY}`, 'utf8'), lines(2));
    assert.equal(readFileSync(`${box.overlay}/projects.config.json`, 'utf8'), '{"projects":["as the bot left it"]}\n');
    assert.match(pulled.stderr, /projects\.history\.jsonl/, 'the pulled history shows in the drift');
    assert.doesNotMatch(pulled.stderr, /add projects\.history\.jsonl/, 'git tracks it here already: `commit -a` takes it');
    box.commit('import from the box');
    const went = deploySh(slug, ['export'], box.env);
    assert.equal(went.status, 0, went.stderr);
    assert.equal(readFileSync(`${box.dir}/${HISTORY}`, 'utf8'), lines(2));
  } finally { dropOverlay(slug); }
});

test('the first import of a history says to add it: `commit -a` takes no file git does not track yet (chat-write-path D13)', () => {
  const slug = `zz-history-first-${process.pid}`, box = runningBox(slug);
  try {
    writeFileSync(`${box.dir}/projects.config.json`, '{"projects":["as the bot left it"]}\n');
    writeFileSync(`${box.dir}/.env`, 'A=box\n');
    writeFileSync(`${box.dir}/github-app-private-key.pem`, 'not a key\n');
    writeFileSync(`${box.dir}/${HISTORY}`, lines(1));
    const pulled = deploySh(slug, ['import'], box.env);
    assert.equal(pulled.status, 0, pulled.stderr);
    assert.match(pulled.stderr, /review, then: git -C \S+ add projects\.history\.jsonl && git -C \S+ commit -am 'import from box' && git -C \S+ push/);
  } finally { dropOverlay(slug); }
});

test('export never uploads the history: the box\'s copy stays the bot\'s, whatever the overlay holds (chat-write-path D13)', () => {
  const slug = `zz-history-ours-${process.pid}`, box = runningBox(slug);
  try {
    writeFileSync(`${box.dir}/${HISTORY}`, lines(1));
    writeFileSync(`${box.overlay}/${HISTORY}`, lines(3));
    box.commit('a longer copy in the overlay');
    const r = deploySh(slug, ['export'], box.env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(`${box.dir}/${HISTORY}`, 'utf8'), lines(1));
    assert.equal(readFileSync(`${box.dir}/projects.config.json`, 'utf8'), '{"projects":["from the overlay"]}\n');
  } finally { dropOverlay(slug); }
});
