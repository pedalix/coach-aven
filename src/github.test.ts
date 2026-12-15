import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { apiHeaders, ensureGitIdentity, EXCLUDED_PERMISSIONS, getGitHubToken, getOrgReadToken, gitIdentityOf, isAuthFailure, intersectPermissions, lookupGitIdentity, readOnlyPermissions, requestedPermissions } from './github.js';
import { DEFAULT_GIT_IDENTITY } from './gitidentity.js';
import type { Config } from './config.js';

// Minimal stand-in for the bits of a fetch Response that isAuthFailure reads.
const res = (status: number, rateRemaining?: string) => ({
  status,
  headers: { get: (n: string) => (n === 'x-ratelimit-remaining' ? rateRemaining ?? null : null) },
});

test('401 is a credential failure', () => {
  assert.equal(isAuthFailure(res(401)), true);
});

test('403 without an exhausted rate-limit is a credential failure (scope / not-installed)', () => {
  assert.equal(isAuthFailure(res(403)), true);
  assert.equal(isAuthFailure(res(403, '57')), true);
});

test('403 with rate-limit exhausted is NOT reported (self-heals)', () => {
  assert.equal(isAuthFailure(res(403, '0')), false);
});

test('transient / not-found statuses are NOT credential failures', () => {
  for (const s of [404, 422, 500, 502, 503]) assert.equal(isAuthFailure(res(s)), false);
});

const DESIRED = { contents: 'write', pull_requests: 'write', checks: 'read', metadata: 'read' };

test('intersect: install granting everything (at >= desired) yields the desired least-privilege set', () => {
  const granted = { contents: 'write', pull_requests: 'write', checks: 'write', issues: 'write', metadata: 'read' };
  const { permissions, missing } = intersectPermissions(DESIRED, granted);
  // checks downscoped to read (we only want read) even though write is granted; issues not requested.
  assert.deepEqual(permissions, { contents: 'write', pull_requests: 'write', checks: 'read', metadata: 'read' });
  assert.deepEqual(missing, []);
});

test('intersect: a permission granted BELOW desired is capped at the granted level', () => {
  const granted = { contents: 'read', pull_requests: 'write', checks: 'read', metadata: 'read' };
  const { permissions, missing } = intersectPermissions(DESIRED, granted);
  assert.equal(permissions.contents, 'read'); // desired write, but only read granted → read
  assert.deepEqual(missing, []);
});

test('intersect: an un-granted permission is dropped (never requested) and reported missing', () => {
  const granted = { contents: 'write', pull_requests: 'write', metadata: 'read' }; // no checks
  const { permissions, missing } = intersectPermissions(DESIRED, granted);
  assert.equal('checks' in permissions, false);
  assert.deepEqual(missing, ['checks']);
});

test('intersect: no granted permissions → everything missing, nothing requested', () => {
  const { permissions, missing } = intersectPermissions(DESIRED, undefined);
  assert.deepEqual(permissions, {});
  assert.deepEqual(missing.sort(), ['checks', 'contents', 'metadata', 'pull_requests']);
});

test('GITHUB_AUTH=none: no token to mint, and the API is asked without an Authorization header', async () => {
  assert.equal(await getGitHubToken({ github: { kind: 'none' } } as Config, ['acme/shop']), '');
  assert.deepEqual(apiHeaders(''), { Accept: 'application/vnd.github+json' });
  assert.deepEqual(apiHeaders('ghs_x'), { Authorization: 'Bearer ghs_x', Accept: 'application/vnd.github+json' });
});

// OpenSpec project-grants: the sandbox mint's request, with and without a grant's extras.
// An installation as they stood before agent-github-read-superset was approved…
const INSTALL_BEFORE = { contents: 'write', pull_requests: 'write', checks: 'write', actions: 'read', metadata: 'read', workflows: 'write', issues: 'write', deployments: 'read' };
// …and after: the reads, Actions write for the grant, and the two reads the token must never take even though
// an App may hold them.
const INSTALL = {
  ...INSTALL_BEFORE,
  actions: 'write',
  environments: 'read',
  administration: 'read',
  vulnerability_alerts: 'read',
  security_events: 'read',
  packages: 'read',
  actions_variables: 'read',
  secret_scanning_alerts: 'read',
  repository_hooks: 'read',
};
const STANDING = {
  contents: 'write',
  pull_requests: 'write',
  checks: 'read',
  actions: 'read',
  metadata: 'read',
  deployments: 'read',
  environments: 'read',
  administration: 'read',
  vulnerability_alerts: 'read',
  security_events: 'read',
  packages: 'read',
  actions_variables: 'read',
};

test('requested permissions without a grant are exactly the standing set', () => {
  assert.deepEqual(requestedPermissions(INSTALL), { permissions: STANDING, missing: [] });
  assert.deepEqual(requestedPermissions(INSTALL, {}), requestedPermissions(INSTALL));
});

test('requested permissions with a workflows grant add workflows write and nothing else', () => {
  assert.deepEqual(requestedPermissions(INSTALL, { workflows: 'write' }).permissions, { ...STANDING, workflows: 'write' });
});

// OpenSpec agent-github-read-superset: the reads light up per installation as its owner approves them.
test('an installation that has not approved the newer reads mints exactly what it approved', () => {
  const r = requestedPermissions(INSTALL_BEFORE);
  assert.deepEqual(r.permissions, { contents: 'write', pull_requests: 'write', checks: 'read', actions: 'read', metadata: 'read', deployments: 'read' });
  assert.deepEqual(r.missing.sort(), ['actions_variables', 'administration', 'environments', 'packages', 'security_events', 'vulnerability_alerts']);
});

test('secret scanning alerts and webhooks are never requested, not even through a grant', () => {
  const r = requestedPermissions(INSTALL, { workflows: 'write', actions: 'write', secret_scanning_alerts: 'read', repository_hooks: 'read' });
  for (const p of EXCLUDED_PERMISSIONS) assert.equal(r.permissions[p], undefined, p);
});

// OpenSpec github-read-org: one token over a whole organisation must not be able to change anything in it.
test('the organisation-wide token asks for the standing set, every level read, whatever the installation grants', () => {
  const p = readOnlyPermissions(INSTALL);
  assert.deepEqual(Object.keys(p).sort(), Object.keys(STANDING).sort());
  assert.deepEqual([...new Set(Object.values(p))], ['read']);
  for (const x of [...EXCLUDED_PERMISSIONS, 'workflows', 'issues']) assert.equal(p[x], undefined, x);
  assert.deepEqual(readOnlyPermissions(undefined), {});
});

test('the organisation-wide mint names no repository and asks for read alone', async (t) => {
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const asked: { url: string; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init?: RequestInit) => {
    asked.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const body = String(url).endsWith('/access_tokens') ? { token: 'ghs_wide', expires_at: '2099-01-01T00:00:00Z', permissions: {}, repository_selection: 'all' } : { id: 7, permissions: INSTALL };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  // The installation id in .env is the project's; the organisation read is looked up by its own name.
  const cfg = { github: { kind: 'app', appId: '1', installationId: '5', privateKey } } as unknown as Config;
  assert.equal(await getOrgReadToken(cfg, 'harbor'), 'ghs_wide');
  assert.deepEqual(asked, [
    { url: 'https://api.github.com/orgs/harbor/installation', body: undefined },
    { url: 'https://api.github.com/app/installations/7/access_tokens', body: { permissions: readOnlyPermissions(INSTALL) } },
  ]);
});

test('without App auth there is no organisation-wide token, and GitHub is not asked', async () => {
  assert.equal(await getOrgReadToken({ github: { kind: 'token', token: 'ghp_static' } } as Config, 'harbor'), '');
  assert.equal(await getOrgReadToken({ github: { kind: 'none' } } as Config, 'harbor'), '');
});

test('an actions grant raises actions to write where the installation approved it, and only to read where not', () => {
  assert.equal(requestedPermissions(INSTALL, { actions: 'write' }).permissions.actions, 'write');
  assert.equal(requestedPermissions(INSTALL_BEFORE, { actions: 'write' }).permissions.actions, 'read');
});

// OpenSpec agent-actions-read: an installation granting Actions write still yields a read-only token, and one that
// has not approved Actions mints without it.
test('actions is requested read-only, even when the installation grants write', () => {
  assert.equal(requestedPermissions({ ...INSTALL, actions: 'write' }).permissions.actions, 'read');
});

test('an installation that has not approved actions drops it; the mint request still succeeds', () => {
  const { actions: _, ...without } = INSTALL;
  const r = requestedPermissions(without);
  assert.equal(r.permissions.actions, undefined);
  assert.deepEqual(r.missing, ['actions']);
  assert.equal(r.permissions.contents, 'write');
});

test('an extra never lowers an agent permission', () => {
  assert.equal(requestedPermissions(INSTALL, { contents: 'read' }).permissions.contents, 'write');
});

test('an installation that has not approved workflows drops it; the mint request still succeeds', () => {
  const { workflows: _, ...without } = INSTALL;
  const r = requestedPermissions(without, { workflows: 'write' });
  assert.equal(r.permissions.workflows, undefined);
  assert.deepEqual(r.missing, ['workflows']);
  assert.equal(r.permissions.contents, 'write');
});

// ── who the credential is (the commit identity) ─────────────────────────────────────────
const answers = (routes: Record<string, unknown>) => {
  const calls: Array<{ url: string; auth: string }> = [];
  const fetchImpl = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, auth: init?.headers?.Authorization ?? '' });
    const body = routes[url];
    return body === undefined ? new Response('nope', { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
};

test('lookupGitIdentity: a personal token commits as its owner', async () => {
  const { calls, fetchImpl } = answers({ 'https://api.github.com/user': { login: 'robin-example', id: 4242 } });
  const i = await lookupGitIdentity({ github: { kind: 'token', token: 'tok' } }, 'tok', fetchImpl);
  assert.deepEqual(i, { login: 'robin-example', email: '4242+robin-example@users.noreply.github.com' });
  assert.deepEqual(calls, [{ url: 'https://api.github.com/user', auth: 'Bearer tok' }]);
});

test('lookupGitIdentity: an App commits as its own bot user', async () => {
  const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const { calls, fetchImpl } = answers({
    'https://api.github.com/app': { slug: 'example-helper' },
    'https://api.github.com/users/example-helper%5Bbot%5D': { login: 'example-helper[bot]', id: 123456789 },
  });
  const i = await lookupGitIdentity({ github: { kind: 'app', appId: '1', installationId: undefined, privateKey } }, 'inst-token', fetchImpl);
  assert.deepEqual(i, { login: 'example-helper[bot]', email: '123456789+example-helper[bot]@users.noreply.github.com' });
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0]!.auth, 'Bearer inst-token'); // the App's JWT asks /app
  assert.equal(calls[1]!.auth, 'Bearer inst-token');
});

test('lookupGitIdentity: .env wins without a request; no GitHub access keeps the default', async () => {
  const { calls, fetchImpl } = answers({});
  const named = { login: 'example-helper[bot]', email: '1+example-helper[bot]@users.noreply.github.com' };
  assert.deepEqual(await lookupGitIdentity({ github: { kind: 'token', token: 'tok' }, gitIdentity: named }, 'tok', fetchImpl), named);
  assert.deepEqual(await lookupGitIdentity({ github: { kind: 'none' } }, '', fetchImpl), DEFAULT_GIT_IDENTITY);
  assert.equal(calls.length, 0);
});

test('lookupGitIdentity: GitHub does not answer → an error that names the two settings, not a guess', async () => {
  const { fetchImpl } = answers({});
  await assert.rejects(lookupGitIdentity({ github: { kind: 'token', token: 'tok' } }, 'tok', fetchImpl), /\/user: 404.*GITHUB_BOT_LOGIN and GITHUB_BOT_USER_ID/);
});

test('project-github-auth: identities are kept per credential — the token\'s account never becomes the App\'s', async () => {
  const robin = { login: 'robin-example', email: '4242+robin-example@users.noreply.github.com' };
  const tokenCfg = { github: { kind: 'token' as const, token: 'ghp_x' }, gitIdentity: robin };
  assert.deepEqual(await ensureGitIdentity(tokenCfg, 'ghp_x'), robin);
  assert.deepEqual(gitIdentityOf({ github: { kind: 'token', token: 'ghp_x' } }), robin); // looked up once, kept for the credential
  const app = { kind: 'app' as const, appId: '1', privateKey: 'k' };
  assert.deepEqual(gitIdentityOf({ github: app }), DEFAULT_GIT_IDENTITY); // not looked up yet: the default, not robin
  assert.deepEqual(gitIdentityOf({ github: { kind: 'none' } }), DEFAULT_GIT_IDENTITY);
});
