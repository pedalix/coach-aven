import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOGIN_FRESH_MS, renewCodexLogin, type RenewDeps } from './codexlogin.js';

const NOW = Date.parse('2026-03-02T10:00:00.000Z');
const jwt = (payload: unknown): string => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
const loginFile = (o: { access?: string; refresh?: string; renewed?: string } = {}): string =>
  JSON.stringify({
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: { id_token: 'id-1', access_token: o.access ?? 'acc-1', refresh_token: o.refresh ?? 'ref-1', account_id: 'acct-1' },
    last_refresh: o.renewed ?? '2026-03-01T00:00:00.000Z',
  });

// A login file in memory and a scripted token endpoint: `posts` are the request bodies, `writes` every file replacement.
function fake(file: string, answer: (body: Record<string, string>) => { status: number; body: unknown } | Error | Promise<{ status: number; body: unknown }>, o: { failWrite?: number } = {}) {
  const state = { file, writes: [] as string[], posts: [] as { url: string; body: Record<string, string> }[] };
  const deps: RenewDeps = {
    read: () => state.file,
    write: (_p, text) => {
      if (o.failWrite !== undefined && state.writes.length >= o.failWrite) throw Object.assign(new Error('read-only'), { code: 'EROFS' });
      state.writes.push(text);
      state.file = text;
    },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body) as Record<string, string>;
      state.posts.push({ url, body });
      const r = await answer(body);
      if (r instanceof Error) throw r;
      return { status: r.status, ok: r.status >= 200 && r.status < 300, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
    },
    now: () => NOW,
  };
  return { state, deps };
}

test('renew — one request with the refresh token; the file gets the new tokens; the credit is the new access token', async () => {
  const { state, deps } = fake(loginFile(), () => ({ status: 200, body: { access_token: 'acc-2', refresh_token: 'ref-2', id_token: 'id-2' } }));
  const credit = await renewCodexLogin('/srv/aven/codex/auth.json', deps);
  assert.deepEqual(credit, { kind: 'subscription', accessToken: 'acc-2', accountId: 'acct-1', source: '/srv/aven/codex/auth.json' });
  assert.equal(state.posts.length, 1);
  assert.equal(state.posts[0]!.url, 'https://auth.openai.com/oauth/token');
  assert.deepEqual(Object.keys(state.posts[0]!.body).sort(), ['client_id', 'grant_type', 'refresh_token']);
  assert.equal(state.posts[0]!.body.refresh_token, 'ref-1');
  const written = JSON.parse(state.file);
  assert.deepEqual(written.tokens, { id_token: 'id-2', access_token: 'acc-2', refresh_token: 'ref-2', account_id: 'acct-1' });
  assert.equal(written.last_refresh, '2026-03-02T10:00:00.000Z');
  assert.equal(written.auth_mode, 'chatgpt');
  assert.doesNotMatch(JSON.stringify(credit), /ref-/); // the refresh token stays in the file
});

test('renew — the file is proved writable before the refresh token is spent', async () => {
  const { state, deps } = fake(loginFile(), () => ({ status: 200, body: { access_token: 'acc-2' } }), { failWrite: 0 });
  await assert.rejects(renewCodexLogin('/srv/aven/codex/auth.json', deps), /cannot be written \(EROFS\) — the bot must be able to replace that file/);
  assert.equal(state.posts.length, 0);
});

test('renew — two sessions ask at once: one request, the same credit', async () => {
  let release: (() => void) | undefined;
  const { state, deps } = fake(loginFile(), () => new Promise((resolve) => (release = () => resolve({ status: 200, body: { access_token: 'acc-2', refresh_token: 'ref-2' } }))));
  const a = renewCodexLogin('/srv/aven/codex/auth.json', deps);
  const b = renewCodexLogin('/srv/aven/codex/auth.json', deps);
  await new Promise((r) => setImmediate(r));
  release!();
  assert.deepEqual(await a, await b);
  assert.equal(state.posts.length, 1);
  // The flight is over: the next request renews again (its file is a day old in this clock).
  state.file = loginFile({ access: 'acc-2', refresh: 'ref-2' });
  const next = renewCodexLogin('/srv/aven/codex/auth.json', { ...deps, fetch: async (url, init) => deps.fetch(url, init) });
  await new Promise((r) => setImmediate(r));
  release!();
  await next;
  assert.equal(state.posts.length, 2);
  assert.equal(state.posts[1]!.body.refresh_token, 'ref-2');
});

test('renew — a file renewed under a minute ago is used as it is: no request, no write', async () => {
  const fresh = loginFile({ access: 'acc-9', renewed: new Date(NOW - LOGIN_FRESH_MS + 1000).toISOString() });
  const { state, deps } = fake(fresh, () => new Error('must not be called'));
  const credit = await renewCodexLogin('/srv/aven/codex/auth.json', deps);
  assert.equal(credit.kind === 'subscription' && credit.accessToken, 'acc-9');
  assert.equal(state.posts.length + state.writes.length, 0);
  // A minute old, or dated in the future (a wrong clock): renewed.
  for (const renewed of [new Date(NOW - LOGIN_FRESH_MS).toISOString(), new Date(NOW + 5000).toISOString()]) {
    const again = fake(loginFile({ renewed }), () => ({ status: 200, body: { access_token: 'acc-2' } }));
    await renewCodexLogin('/srv/aven/codex/auth.json', again.deps);
    assert.equal(again.state.posts.length, 1, renewed);
  }
});

test('renew — a refusal is said in words and nothing of the answer is quoted; the file keeps its login', async () => {
  const cases: [number, unknown, RegExp][] = [
    [401, { error: { code: 'refresh_token_expired', message: 'secret-echo' } }, /^the login expired$/],
    [401, { error: { code: 'refresh_token_reused' } }, /renewed somewhere else/],
    [400, { error: 'invalid_grant' }, /no longer accepts the login/],
    [503, '<html>secret-echo</html>', /^OpenAI answered the renewal with HTTP 503$/],
  ];
  for (const [status, body, expect] of cases) {
    const { state, deps } = fake(loginFile(), () => ({ status, body }));
    await assert.rejects(renewCodexLogin('/srv/aven/codex/auth.json', deps), (e: Error) => expect.test(e.message) && !/secret-echo|ref-1/.test(e.message));
    assert.equal(JSON.parse(state.file).tokens.refresh_token, 'ref-1');
  }
});

test('renew — what cannot be renewed says why: no file, not JSON, no refresh token, no answer, an answer without a token', async () => {
  const p = '/srv/aven/codex/auth.json';
  await assert.rejects(renewCodexLogin(p, { ...fake('', () => new Error('x')).deps, read: () => { throw new Error('ENOENT'); } }), /cannot be read/);
  await assert.rejects(renewCodexLogin(p, fake('nope', () => new Error('x')).deps), /is not JSON/);
  await assert.rejects(renewCodexLogin(p, fake(JSON.stringify({ tokens: { access_token: 'a' } }), () => new Error('x')).deps), /no refresh token/);
  await assert.rejects(renewCodexLogin(p, fake(loginFile(), () => Object.assign(new Error('boom'), { name: 'TimeoutError' })).deps), /could not be reached \(TimeoutError\)/);
  await assert.rejects(renewCodexLogin(p, fake(loginFile(), () => ({ status: 200, body: { refresh_token: 'ref-2' } })).deps), /no access token/);
});

test('renew — a renewed login that cannot be written says so; a login whose account is only in the token still resolves', async () => {
  // The first replacement (the file with itself) passes, the second (the renewed login) fails.
  const lost = fake(loginFile(), () => ({ status: 200, body: { access_token: 'acc-2', refresh_token: 'ref-2' } }), { failWrite: 1 });
  await assert.rejects(renewCodexLogin('/srv/aven/codex/auth.json', lost.deps), /renewed login could not be written/);
  const token = jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'from-jwt' } });
  const noAccount = fake(JSON.stringify({ tokens: { access_token: 'old', refresh_token: 'ref-1' } }), () => ({ status: 200, body: { access_token: token } }));
  const credit = await renewCodexLogin('/srv/aven/codex/auth.json', noAccount.deps);
  assert.equal(credit.kind === 'subscription' && credit.accountId, 'from-jwt');
});

test('renew — a login made by hand while the request ran is not replaced by the renewal of the old one', async () => {
  const p = '/srv/aven/codex/auth.json';
  const byHand = loginFile({ access: 'acc-hand', refresh: 'ref-hand', renewed: '2026-03-02T09:59:59.000Z' });
  const f = fake(loginFile(), () => {
    f.state.file = byHand; // a `codex login` finished during the request
    return { status: 200, body: { access_token: 'acc-2', refresh_token: 'ref-2' } };
  });
  const credit = await renewCodexLogin(p, f.deps);
  assert.equal(credit.kind === 'subscription' && credit.accessToken, 'acc-hand');
  assert.equal(f.state.file, byHand);
  assert.equal(f.state.writes.length, 1); // the proof of writability only
});

test('renew — the file write itself: a replace that fails leaves no second copy of the login beside it', async () => {
  const { mkdtempSync, mkdirSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'aven-codex-login-'));
  // The login "file" is a directory here, so the rename over it fails — as it does over a file mounted on its own.
  mkdirSync(join(dir, 'auth.json'));
  const f = fake(loginFile(), () => ({ status: 200, body: { access_token: 'acc-2' } }));
  const { write: _fake, ...rest } = f.deps; // the real write
  await assert.rejects(renewCodexLogin(join(dir, 'auth.json'), rest), /cannot be written \(E[A-Z]+\)/);
  assert.deepEqual(readdirSync(dir), ['auth.json']);
  assert.equal(f.state.posts.length, 0);
});
