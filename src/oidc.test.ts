// The public client of `src/oidc.ts` (OpenSpec `organisation-membership`, task 3.2) against the fake provider of
// `src/fixtures/org/fakeprovider.ts`: a real HTTPS server on a loopback port, whose clock is the test's. The clock is
// years away from the machine's, so a token that verifies here verifies by the given clock and no other. The web
// chat's client (`createOidc`) is unchanged and tested by the web chat's own tests (src/chat/web/).
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { startFakeProvider, type FakeIdp } from './fixtures/org/fakeprovider.js';
import { claimsOf } from './fixtures/org/provider.js';
import { pkce, publicClient, type PublicClient } from './oidc.js';

const T0 = Date.UTC(2031, 2, 3, 9, 0, 0);
const H = 3_600_000;
let t = T0;
const now = (): number => t;

let idp: FakeIdp;
let cognitoLike: FakeIdp;
let listener: Server;
let redirectUri: string;
let answers: URL[] = [];

before(async () => {
  idp = await startFakeProvider({ people: [{ email: 'Owen@Bluefin.example', groups: ['staff', 'operators'] }], issuerPath: '/bluefin', now });
  cognitoLike = await startFakeProvider({ people: [{ email: 'nora@harbor.example' }], issuerPath: '/harbor', offlineAccess: false, now });
  // The caller's redirect address: where the "browser" lands with the code.
  listener = createServer((req, res) => {
    answers.push(new URL(req.url ?? '/', redirectUri));
    res.end('ok');
  });
  await new Promise<void>((r) => listener.listen(0, '127.0.0.1', () => r()));
  redirectUri = `http://localhost:${(listener.address() as { port: number }).port}/signin`;
});
after(async () => {
  await Promise.all([idp.close(), cognitoLike.close(), new Promise((r) => listener.close(r))]);
});
beforeEach(() => {
  t = T0;
  answers = [];
  idp.claims = {};
  idp.refuseRefresh = false;
  idp.refreshWithoutIdToken = false;
  idp.unreachable = false;
});

const clientOf = (p: FakeIdp): PublicClient => publicClient({ issuer: p.issuer, clientId: p.entry.clientId, fetch: p.fetch, now });

/** A sign-in as the node makes one: the address, the browser at the provider, the answer at the redirect address, the exchange. */
async function signIn(p: FakeIdp, o: { nonce?: string; scope?: string } = {}) {
  const c = clientOf(p);
  const verifier = pkce.verifier();
  const state = pkce.state();
  const nonce = o.nonce ?? pkce.nonce();
  const url = await c.authorizationUrl({ redirectUri, scope: o.scope ?? 'openid email offline_access', state, nonce, codeChallenge: await pkce.challenge(verifier), params: { prompt: 'login', max_age: '0' } });
  await p.browse(url);
  const answer = answers.at(-1)!;
  return { c, url, verifier, state, nonce, answer, exchange: () => c.exchange(answer, { state, nonce, codeVerifier: verifier }) };
}

test('the address: the caller\'s redirect, scopes, state, nonce, an S256 challenge and the extra parameters, for the public client', async () => {
  const c = clientOf(idp);
  const verifier = pkce.verifier();
  const url = await c.authorizationUrl({ redirectUri, scope: 'openid email offline_access', state: 'st-1', nonce: 'n-1', codeChallenge: await pkce.challenge(verifier), params: { prompt: 'login', max_age: '0' } });
  assert.equal(url.origin + url.pathname, `${idp.issuer}/authorize`);
  const q = url.searchParams;
  assert.equal(q.get('client_id'), 'aven-nodes');
  assert.equal(q.get('redirect_uri'), redirectUri);
  assert.equal(q.get('scope'), 'openid email offline_access');
  assert.equal(q.get('state'), 'st-1');
  assert.equal(q.get('nonce'), 'n-1');
  assert.equal(q.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('prompt'), 'login');
  assert.equal(q.get('max_age'), '0');
  assert.equal(q.has('client_secret'), false);
});

test('the scopes the discovery document lists: offline_access where it is listed, not where it is not', async () => {
  assert.deepEqual([...(await clientOf(idp).scopesSupported())].sort(), ['email', 'offline_access', 'openid']);
  assert.deepEqual([...(await clientOf(cognitoLike).scopesSupported())].sort(), ['email', 'openid']);
});

test('the exchange: the ID token and the refresh token returned; the token request carries the client id and the verifier, and no secret', async () => {
  const s = await signIn(idp);
  const tokens = await s.exchange();
  const claims = claimsOf(tokens.idToken);
  assert.equal(claims.iss, idp.issuer);
  assert.equal(claims.aud, 'aven-nodes');
  assert.equal(claims.nonce, s.nonce);
  assert.equal(claims.email, 'Owen@Bluefin.example');
  assert.deepEqual(claims.groups, ['staff', 'operators']);
  assert.equal(claims.iat, T0 / 1000, 'issued by the given clock');
  assert.ok(tokens.refreshToken && idp.issued.includes(tokens.refreshToken));
  const req = idp.requests.token.at(-1)!;
  assert.equal(req.get('grant_type'), 'authorization_code');
  assert.equal(req.get('client_id'), 'aven-nodes');
  assert.equal(req.get('code_verifier'), s.verifier);
  assert.equal(req.get('redirect_uri'), redirectUri);
  assert.equal(req.has('client_secret'), false);
});

test('a provider that does not list offline_access is not asked for it, and may still give a refresh token', async () => {
  const s = await signIn(cognitoLike, { scope: 'openid email' });
  const tokens = await s.exchange();
  assert.equal(claimsOf(tokens.idToken).email, 'nora@harbor.example');
  assert.ok(tokens.refreshToken);
});

test('the exchange refuses an ID token whose nonce is not the one sent, an issuer that is not the provider\'s, a state that is not the sign-in\'s — in sentences that carry no code and no token', async () => {
  const errors: string[] = [];
  const failing = async (setup: () => void, s?: Awaited<ReturnType<typeof signIn>>): Promise<void> => {
    setup();
    const x = s ?? (await signIn(idp));
    await assert.rejects(x.exchange(), (e: Error) => (errors.push(e.message), true));
    idp.claims = {};
  };
  await failing(() => (idp.claims = { nonce: 'another-nonce' }));
  await failing(() => (idp.claims = { iss: 'https://id.eve.example' }));
  const s = await signIn(idp);
  await assert.rejects(s.c.exchange(s.answer, { state: 'another-state', nonce: s.nonce, codeVerifier: s.verifier }), (e: Error) => (errors.push(e.message), true));
  assert.match(errors[0]!, /nonce/);
  assert.match(errors[1]!, /iss/);
  assert.match(errors[2]!, /state/);
  for (const e of errors) for (const secret of [...idp.issued, ...idp.requests.token.map((r) => r.get('code_verifier')!)]) assert.ok(!e.includes(secret), e);
});

test('the exchange of a code twice, or with another verifier, is refused by the provider', async () => {
  const s = await signIn(idp);
  await assert.rejects(s.c.exchange(s.answer, { state: s.state, nonce: s.nonce, codeVerifier: pkce.verifier() }), /invalid_grant/);
  const s2 = await signIn(idp);
  await s2.exchange();
  await assert.rejects(s2.exchange(), /invalid_grant/);
});

test('a refresh: a new ID token (same subject and auth_time, no nonce, a later iat) and the rotated refresh token', async () => {
  const s = await signIn(idp);
  const first = await s.exchange();
  t = T0 + 6 * H;
  const r = await clientOf(idp).refresh(first.refreshToken!);
  assert.ok(r.ok);
  const [a, b] = [claimsOf(first.idToken), claimsOf(r.tokens.idToken)];
  assert.equal(b.sub, a.sub);
  assert.equal(b.auth_time, a.auth_time);
  assert.equal(b.nonce, undefined);
  assert.equal(b.iat, (T0 + 6 * H) / 1000);
  assert.notEqual(r.tokens.refreshToken, first.refreshToken);
  const req = idp.requests.token.at(-1)!;
  assert.equal(req.get('grant_type'), 'refresh_token');
  assert.equal(req.get('client_id'), 'aven-nodes');
  assert.equal(req.has('client_secret'), false);
});

test('a refresh the provider refuses says refused; an unreachable provider does not; neither throws, and neither names the token', async () => {
  const s = await signIn(idp);
  const { refreshToken } = await s.exchange();
  idp.unreachable = true;
  const down = await clientOf(idp).refresh(refreshToken!);
  assert.deepEqual([down.ok, !down.ok && down.refused], [false, false]);
  idp.unreachable = false;
  idp.refuseRefresh = true;
  const no = await clientOf(idp).refresh(refreshToken!);
  assert.deepEqual([no.ok, !no.ok && no.refused], [false, true]);
  assert.match(!no.ok ? no.why : '', /invalid_grant/);
  for (const r of [down, no]) assert.ok(!(!r.ok && r.why.includes(refreshToken!)));
});

test('a refresh answered without an ID token says refused: there is nothing to renew the proof with', async () => {
  const s = await signIn(idp);
  const { refreshToken } = await s.exchange();
  idp.refreshWithoutIdToken = true;
  const r = await clientOf(idp).refresh(refreshToken!);
  assert.deepEqual(r, { ok: false, refused: true, why: 'the provider renewed without an ID token' });
});

test('discovery under another issuer fails in one sentence that names the issuer, and is tried again on the next call', async () => {
  const c = publicClient({ issuer: `${idp.issuer}-not`, clientId: 'aven-nodes', fetch: idp.fetch, now });
  await assert.rejects(c.scopesSupported(), new RegExp(`OIDC discovery at ${idp.issuer}-not failed`));
  await assert.rejects(c.scopesSupported(), /OIDC discovery/);
});
