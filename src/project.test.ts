import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CC_TOKEN_ENV, ccCreditEnv, cloneRepo, composerAuthScript, repoName, repoSkillDirs, seedBitbucketAuth, seedClaudeAuth, seedComposerAuthFile, seedGatewayAuth, seedGitHubAuth, skillOrigins, GH_LOGOUT } from './project.js';
import type { Config } from './config.js';
import type { SandboxHandle } from './driver.js';
import { DEFAULT_GIT_IDENTITY } from './gitidentity.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('composerAuthScript — http-basic + x-access-token (the only form GitHub accepts for ghs_ tokens), token read from file, per-checkout guard', () => {
  const s = composerAuthScript(['/w/p/admin', '/w/p/frontend']);
  assert.ok(s.includes('"http-basic"'));
  assert.ok(s.includes('"username":"x-access-token"'));
  assert.ok(!s.includes('github-oauth'));
  assert.ok(s.includes('$(cat /root/.gh-token)')); // never inlined by the orchestrator
  assert.ok(s.includes('if [ -f /w/p/admin/composer.json ]'));
  assert.ok(s.includes('if [ -f /w/p/frontend/composer.json ]'));
  assert.ok(s.includes('else rm -f /w/p/frontend/auth.json')); // stale file from the PAT era goes away
  assert.ok(s.includes('/w/p/admin-wt/*/')); // existing worktree copies are refreshed
  assert.ok(s.includes('.git/info/exclude'));
  assert.ok(s.endsWith('; true'));
});

const AUTH0_OAUTH = { tokenUrl: 'https://tenant.example/oauth/token', audience: 'https://engine.example.com/gw/caldora/mcp' };

test('seedGatewayAuth: writes the helper + a 600 token file per gateway entry; skips others', async () => {
  const uploads: Record<string, string> = {};
  const execs: string[] = [];
  const sandbox = {
    uploadFile: async (b: Buffer, p: string) => void (uploads[p] = b.toString()),
    exec: async (c: string) => (execs.push(c), { exitCode: 0, result: '' }),
  } as unknown as SandboxHandle;
  const asked: unknown[] = [];
  await seedGatewayAuth(
    sandbox,
    'caldora',
    [
      { name: 'gw', url: 'https://engine.example.com/gw/caldora/mcp', auth: 'gateway-m2m', oauth: AUTH0_OAUTH },
      { name: 'grafana', url: 'https://observe.example.com/mcp' },
    ],
    { get: async (slug, target) => (asked.push([slug, target]), 'TOKEN') },
  );
  assert.deepEqual(asked, [['caldora', { url: 'https://engine.example.com/gw/caldora/mcp', oauth: AUTH0_OAUTH }]]);
  assert.equal(uploads['/root/.aven/gw-token-gw'], 'TOKEN');
  assert.ok(uploads['/root/.aven/gw-headers.sh'].startsWith('#!/bin/sh'));
  assert.ok(execs.some((c) => c === 'chmod 600 /root/.aven/gw-token-gw'));
  assert.ok(!Object.keys(uploads).some((p) => p.includes('grafana')));
});

test('seedGatewayAuth: an oauth entry hands its request to the registry; the token file is the same', async () => {
  const uploads: Record<string, string> = {};
  const sandbox = {
    uploadFile: async (b: Buffer, p: string) => void (uploads[p] = b.toString()),
    exec: async () => ({ exitCode: 0, result: '' }),
  } as unknown as SandboxHandle;
  const asked: unknown[] = [];
  const oauth = { tokenUrl: 'https://idp.example/oauth2/token', scope: 'gw-caldora/bot' };
  await seedGatewayAuth(
    sandbox,
    'caldora',
    [{ name: 'gw', url: 'http://gw.internal.example:4600/gw/caldora/mcp', auth: 'gateway-m2m', oauth }],
    { get: async (slug, target) => (asked.push([slug, target]), 'COGNITO-TOKEN') },
  );
  assert.deepEqual(asked, [['caldora', { url: 'http://gw.internal.example:4600/gw/caldora/mcp', oauth }]]);
  assert.equal(uploads['/root/.aven/gw-token-gw'], 'COGNITO-TOKEN');
});

test('seedGatewayAuth: a mint failure does not throw (the turn goes on without gateway tools)', async () => {
  const sandbox = {
    uploadFile: async () => {},
    exec: async () => ({ exitCode: 0, result: '' }),
  } as unknown as SandboxHandle;
  await seedGatewayAuth(sandbox, 'caldora', [{ name: 'gw', url: 'https://x', auth: 'gateway-m2m', oauth: AUTH0_OAUTH }], {
    get: async () => {
      throw new Error('idp down');
    },
  });
});

test('seedGatewayAuth: no gateway entry → touches nothing', async () => {
  let touched = false;
  const sandbox = {
    uploadFile: async () => void (touched = true),
    exec: async () => ((touched = true), { exitCode: 0, result: '' }),
  } as unknown as SandboxHandle;
  await seedGatewayAuth(sandbox, 'lumora', [{ name: 'grafana', url: 'https://observe.example.com/mcp' }]);
  assert.equal(touched, false);
});

// A sandbox whose `gh auth login` answers per call (exit codes in order; the last repeats);
// every other exec succeeds. `check: true` throws like the real drivers do.
function ghSandbox(codes: number[], output = 'error validating token: Get "https://api.github.com/": EOF') {
  const execs: { cmd: string; check?: boolean }[] = [];
  let n = 0;
  const sandbox = {
    uploadFile: async () => {},
    exec: async (cmd: string, opts: { check?: boolean } = {}) => {
      execs.push({ cmd, check: opts.check });
      if (!cmd.startsWith('gh auth login')) return { exitCode: 0, result: '' };
      const code = codes[Math.min(n++, codes.length - 1)]!;
      if (code !== 0 && opts.check) throw new Error(`command failed (exit ${code}): ${cmd}\n--- output ---\n${output}`);
      return { exitCode: code, result: code === 0 ? '' : output };
    },
  } as unknown as SandboxHandle;
  return { sandbox, execs, ghCalls: () => execs.filter((e) => e.cmd.startsWith('gh auth login')) };
}

test('seedGitHubAuth strict (prod default): the gh login runs once with check:true and a failure is fatal, as before', async () => {
  const good = ghSandbox([0]);
  await seedGitHubAuth(good.sandbox, 'ghs_x', DEFAULT_GIT_IDENTITY, 'strict');
  assert.deepEqual(good.ghCalls(), [{ cmd: 'gh auth login --with-token < /root/.gh-token', check: true }]);
  const bad = ghSandbox([1]);
  await assert.rejects(seedGitHubAuth(bad.sandbox, 'ghs_x', DEFAULT_GIT_IDENTITY, 'strict'), /error validating token/);
  assert.equal(bad.ghCalls().length, 1);
});

test('seedGitHubAuth tolerant (ROUTINE_GUARD): a transient gh failure is retried, a persistent one is a warning, the git side is seeded either way', async () => {
  const quiet = { sleep: async () => {} };
  const flaky = ghSandbox([1, 1, 0]);
  await seedGitHubAuth(flaky.sandbox, 'ghs_x', DEFAULT_GIT_IDENTITY, 'tolerant', quiet);
  assert.equal(flaky.ghCalls().length, 3);
  assert.ok(flaky.ghCalls().every((c) => c.check === false)); // never fatal by itself
  const dead = ghSandbox([1]);
  await seedGitHubAuth(dead.sandbox, 'ghs_x', DEFAULT_GIT_IDENTITY, 'tolerant', quiet); // resolves: warn + continue
  assert.equal(dead.ghCalls().length, 3); // two retries, then gave up
  assert.ok(dead.execs.some((e) => e.cmd.includes('credential.helper'))); // git auth untouched by the gh outcome
  const timeout = ghSandbox([124], '');
  await seedGitHubAuth(timeout.sandbox, 'ghs_x', DEFAULT_GIT_IDENTITY, 'tolerant', quiet);
  assert.equal(timeout.ghCalls().length, 1); // not transient → no retry, still not fatal
});

test('seedGitHubAuth — gh forgets every account before the login, strict or tolerant, and whether or not the login works (project-github-auth D6)', async () => {
  const quiet = { sleep: async () => {} };
  for (const [mode, codes] of [['strict', [0]], ['tolerant', [0]], ['tolerant', [1]]] as const) {
    const s = ghSandbox([...codes]);
    await seedGitHubAuth(s.sandbox, 'ghs_x', DEFAULT_GIT_IDENTITY, mode, quiet);
    const cmds = s.execs.map((e) => e.cmd);
    assert.equal(cmds[0], GH_LOGOUT, `${mode} ${codes}: the logout comes first`);
    assert.equal(s.execs[0]!.check, true);
    assert.ok(cmds.indexOf(GH_LOGOUT) < cmds.findIndex((c) => c.startsWith('gh auth login')), `${mode} ${codes}`);
  }
});

test('GH_LOGOUT — removes gh\'s file of accounts even when it holds two, where `gh auth logout --hostname` refuses, and the organisation read token', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-'));
  try {
    const hosts = join(dir, 'hosts.yml');
    writeFileSync(hosts, 'github.com:\n    users:\n        robin-example:\n            oauth_token: ghp_old\n        example-helper[bot]:\n            oauth_token: ghs_new\n    user: example-helper[bot]\n    oauth_token: ghs_new\n');
    const readToken = join(dir, '.gh-read-token');
    writeFileSync(readToken, 'ghs_read');
    const logout = GH_LOGOUT.replace('/root/', `${dir}/`); // never the real /root of the machine running the tests
    execFileSync('bash', ['-c', logout], { env: { ...process.env, GH_CONFIG_DIR: dir } });
    assert.equal(existsSync(hosts), false);
    assert.equal(existsSync(readToken), false);
    execFileSync('bash', ['-c', logout], { env: { ...process.env, GH_CONFIG_DIR: dir } }); // nothing there: still exit 0
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── repo skills (OpenSpec agent-skills) ────────────────────────────────────────────────────────────
const skillCfg = (repoSkills: boolean) => ({ sandbox: { workDir: '/root/work' }, repoSkills }) as unknown as Config;

test('repoSkillDirs — with REPO_SKILLS=1 a multi-repo project loads every checkout with --add-dir; off (the default), none; a single-repo project never needs any (its cwd is the repo)', () => {
  assert.deepEqual(repoSkillDirs(skillCfg(true), 'acme-suite', ['AcmeOrg/acme-admin', 'AcmeOrg/acme-shop']), ['/root/work/acme-suite/acme-admin', '/root/work/acme-suite/acme-shop']);
  assert.deepEqual(repoSkillDirs(skillCfg(true), 'caldora', ['Org/caldora']), []);
  assert.deepEqual(repoSkillDirs(skillCfg(false), 'acme-suite', ['AcmeOrg/acme-admin', 'AcmeOrg/acme-shop']), []);
});

test('skillOrigins — the scanner looks exactly where the session loads skills: the cwd, then the --add-dir checkouts', () => {
  assert.deepEqual(skillOrigins(skillCfg(true), 'caldora', ['Org/caldora']), [{ origin: 'caldora', dir: '/root/work/caldora/caldora' }]);
  assert.deepEqual(skillOrigins(skillCfg(true), 'acme-suite', ['AcmeOrg/acme-admin', 'AcmeOrg/acme-shop']), [
    { origin: 'project', dir: '/root/work/acme-suite' },
    { origin: 'acme-admin', dir: '/root/work/acme-suite/acme-admin' },
    { origin: 'acme-shop', dir: '/root/work/acme-suite/acme-shop' },
  ]);
  assert.deepEqual(skillOrigins(skillCfg(false), 'acme-suite', ['AcmeOrg/acme-admin', 'AcmeOrg/acme-shop']), [{ origin: 'project', dir: '/root/work/acme-suite' }]);
});

// ── the model credit in the sandbox (OpenSpec api-key-credit D2) ──────────────────────────────────────

test('ccCreditEnv — a subscription is today\'s prefix byte for byte; a key reads the same file into ANTHROPIC_API_KEY only', () => {
  assert.equal(CC_TOKEN_ENV, 'CLAUDE_CODE_OAUTH_TOKEN=$(cat /root/.cc-token)');
  assert.equal(ccCreditEnv('subscription'), CC_TOKEN_ENV);
  assert.equal(ccCreditEnv('api-key'), 'ANTHROPIC_API_KEY=$(cat /root/.cc-token)');
  assert.ok(!ccCreditEnv('api-key').includes('CLAUDE_CODE_OAUTH_TOKEN'));
});

test('seedClaudeAuth — the credit goes into the one credit file through the file API, chmod 600; no command carries it', async () => {
  for (const value of ['sk-ant-api03-test', 'sk-ant-oat01-test']) {
    const uploads: Record<string, string> = {};
    const execs: string[] = [];
    const sandbox = {
      uploadFile: async (b: Buffer, p: string) => void (uploads[p] = b.toString()),
      exec: async (c: string) => (execs.push(c), { exitCode: 0, result: '' }),
    } as unknown as SandboxHandle;
    await seedClaudeAuth(sandbox, { value });
    assert.deepEqual(uploads, { '/root/.cc-token': value });
    assert.deepEqual(execs, ['chmod 600 /root/.cc-token']);
  }
});

test('seedGitHubAuth without a token (GITHUB_AUTH=none): nothing uploaded, an earlier token taken out, no gh login — only the identity', async () => {
  const s = ghSandbox([0]);
  let uploads = 0;
  (s.sandbox as unknown as { uploadFile: () => Promise<void> }).uploadFile = async () => void uploads++;
  await seedGitHubAuth(s.sandbox, '', DEFAULT_GIT_IDENTITY, 'strict');
  assert.equal(uploads, 0);
  assert.deepEqual(s.execs.map((e) => e.cmd.split(' ').slice(0, 4).join(' ')), ['rm -f /root/.gh-token; git', 'git config --global user.name', 'git config --global user.email']);
  assert.ok(s.execs[0]!.cmd.endsWith(`--unset-all credential.helper; ${GH_LOGOUT}`), s.execs[0]!.cmd);
  assert.equal(s.execs[0]!.check, false, 'a fresh sandbox has nothing to take out');
});

// --- bitbucket-repos ---------------------------------------------------------------------------------------------
test('bitbucket-repos: repoName is the last segment — today\'s name for owner/name', () => {
  assert.equal(repoName('Org/caldora'), 'caldora');
  assert.equal(repoName('bitbucket.org/northwind/booking-api'), 'booking-api');
});

const recSandbox = (present: boolean) => {
  const execs: string[] = [];
  const uploads: Record<string, string> = {};
  const sandbox = {
    uploadFile: async (b: Buffer, p: string) => void (uploads[p] = b.toString()),
    exec: async (c: string) => (execs.push(c), { exitCode: 0, result: c.startsWith('test -d') ? (present ? 'yes' : 'no') : '' }),
  } as unknown as SandboxHandle;
  return { sandbox, execs, uploads };
};
const workCfg = { sandbox: { workDir: '/root/work' } } as unknown as Config;

test('bitbucket-repos: cloneRepo — a GitHub repo clones and heals with exactly today\'s URL', async () => {
  const fresh = recSandbox(false);
  await cloneRepo(fresh.sandbox, workCfg, 'atlas', 'northwind/web');
  assert.ok(fresh.execs.includes('git clone https://github.com/northwind/web.git /root/work/atlas/web'));
  const warm = recSandbox(true);
  await cloneRepo(warm.sandbox, workCfg, 'atlas', 'northwind/web');
  assert.ok(warm.execs.includes('git -C /root/work/atlas/web remote set-url origin https://github.com/northwind/web.git'));
});

test('bitbucket-repos: cloneRepo — a Bitbucket repo clones and heals with its tokenless bitbucket.org URL', async () => {
  const fresh = recSandbox(false);
  await cloneRepo(fresh.sandbox, workCfg, 'atlas', 'bitbucket.org/northwind/booking-api');
  assert.ok(fresh.execs.includes('git clone https://bitbucket.org/northwind/booking-api.git /root/work/atlas/booking-api'));
  const warm = recSandbox(true);
  await cloneRepo(warm.sandbox, workCfg, 'atlas', 'bitbucket.org/northwind/booking-api');
  assert.ok(warm.execs.includes('git -C /root/work/atlas/booking-api remote set-url origin https://bitbucket.org/northwind/booking-api.git'));
});

test('bitbucket-repos: seedBitbucketAuth — the token as a 600 file, a helper scoped to bitbucket.org behind an empty reset', async () => {
  const r = recSandbox(false);
  await seedBitbucketAuth(r.sandbox, 'BB-TOKEN');
  assert.equal(r.uploads['/root/.bb-token'], 'BB-TOKEN');
  assert.deepEqual(r.execs, [
    'chmod 600 /root/.bb-token',
    `git config --global --replace-all credential.https://bitbucket.org.helper ''`,
    `git config --global --add credential.https://bitbucket.org.helper '!f() { echo username=x-token-auth; echo "password=$(cat /root/.bb-token)"; }; f'`,
  ]);
  assert.ok(!r.execs.some((c) => c.includes('BB-TOKEN')), 'the token never passes a command line');
});

test('bitbucket-repos: seedComposerAuthFile — uploads the file once, then copies it into the checkouts', async () => {
  const r = recSandbox(false);
  await seedComposerAuthFile(r.sandbox, '{"http-basic":{}}\n', ['/root/work/atlas/booking-api']);
  assert.equal(r.uploads['/root/.composer-auth.json'], '{"http-basic":{}}\n');
  assert.equal(r.execs[0], 'chmod 600 /root/.composer-auth.json');
  assert.ok(r.execs[1]!.startsWith('if [ -f /root/work/atlas/booking-api/composer.json ]; then cp /root/.composer-auth.json'));
});
