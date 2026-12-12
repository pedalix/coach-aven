// The provider's keys, read under the pinned issuer (OpenSpec `organisation-membership`, task 2.5): the scenarios of
// "The provider's keys come from the pinned issuer", over a fake provider's `fetch` and a clock the test moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeProvider, jws, newKey, nodeKey, signInProof, claimsOf, type FakeProvider } from '../fixtures/org/provider.js';
import { providerAt, testOrg } from '../fixtures/org/orgs.js';
import { hasProvider, type ProvidedEntry } from './entry.js';
import { keyIds, personBy, verifyProof, type Proof } from './proof.js';
import { MIN_READ_GAP_MS, REFRESH_MS, STALE_LIMIT_MS, keysOf, providerKeys } from './keys.js';

const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
const MIN = 60_000;
const server = nodeKey();

/** An organisation's newest entry, naming the provider at `issuer`. */
function entryAt(name: string, issuer: string): ProvidedEntry {
  const { entry } = testOrg(name, providerAt(issuer, { operators: 'aven-operators' }));
  if (!hasProvider(entry)) throw new Error('the test entry names a provider');
  return entry;
}

function setup(issuer = 'https://id.bluefin.example'): { p: FakeProvider; entry: ProvidedEntry; clock: { t: number }; pk: ReturnType<typeof providerKeys> } {
  const p = fakeProvider(issuer);
  const entry = entryAt('bluefin', issuer);
  const clock = { t: T0 };
  return { p, entry, clock, pk: providerKeys(entry, p.fetch, () => clock.t) };
}
const proofOf = (p: FakeProvider, entry: ProvidedEntry, at: number): Promise<Proof> =>
  signInProof({ provider: p, entry, nodeKey: server, email: 'mira@bluefin.example', at, groups: ['staff'] });
/** Verify as `personBy` does: the keys the proof names, then the pure verifier. */
async function check(s: ReturnType<typeof setup>, proof: Proof): Promise<{ ok: boolean; why?: string }> {
  const keys = await s.pk.keys(keyIds(proof));
  return verifyProof(proof, { entry: s.entry, keys, presenterKey: server, now: s.clock.t });
}

test('the discovery document under the issuer, then the keys it names, by id', async () => {
  const s = setup();
  const keys = await s.pk.keys();
  assert.deepEqual([...keys.keys()], [s.p.listed[0]!.kid]);
  assert.deepEqual(s.p.reads, { discovery: 1, keys: 1 });
  assert.ok((await check(s, await proofOf(s.p, s.entry, T0))).ok);
  assert.deepEqual(s.p.reads, { discovery: 1, keys: 1 }, 'a known key id reads nothing');
});

test('an issuer with a trailing slash is asked at one slash, and its discovery document must say it with the slash', async () => {
  const s = setup('https://bluefin.auth.example/');
  assert.equal((await s.pk.keys()).size, 1);
});

test('Scenario: The provider rotates its keys — read again once, the new tokens verify; a proof whose first token the old key signed fails, and its node signs in again', async () => {
  const s = setup();
  const old = await proofOf(s.p, s.entry, T0);
  assert.ok((await check(s, old)).ok);
  s.p.rotate();
  s.clock.t = T0 + 10 * MIN;
  const fresh = await proofOf(s.p, s.entry, s.clock.t);
  assert.ok((await check(s, fresh)).ok);
  assert.equal(s.p.reads.keys, 2);
  const r = await check(s, old);
  assert.equal(r.ok, false);
  assert.match(r.why ?? '', /which the provider does not list: its node signs in again/);
  assert.equal(s.p.reads.keys, 2, 'the old key was dropped by the read that found the new one; nothing more is read');
  // a renewal of the old sign-in keeps its first token, so it fails too
  const renewedOld: Proof = { ...old, newest: s.p.token({ ...claimsOf(old.first), nonce: undefined, iat: Math.floor(s.clock.t / 1000) }) };
  assert.equal((await check(s, renewedOld)).ok, false);
});

test('Scenario: Made-up key ids — twenty proofs with key ids the provider never had, within a minute: the keys are read once, and all twenty refused', async () => {
  const s = setup();
  await s.pk.keys();
  const real = await proofOf(s.p, s.entry, T0);
  const bogus = (i: number): Proof => ({ ...real, first: jws(claimsOf(real.first), { ...s.p.listed[0]!, kid: `made-up-${i}` }) });
  const before = s.p.reads.keys;
  for (let i = 0; i < 20; i++) {
    s.clock.t = T0 + 10 * MIN + i * 3_000;
    const r = await check(s, bogus(i));
    assert.equal(r.ok, false);
    assert.match(r.why ?? '', /`made-up-\d+`, which the provider does not list/);
  }
  assert.equal(s.p.reads.keys - before, 1);
  // at one instant, too: one read, which every caller waits for
  const t = setup();
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => check(t, bogus(i))));
  assert.ok(all.every((r) => !r.ok));
  assert.deepEqual(t.p.reads, { discovery: 1, keys: 1 });
});

test('Scenario: Made-up key ids, through the verifier as a node composes it — keysOf holds one providerKeys per organisation across asks: twenty asks to personBy, one read', async () => {
  const s = setup();
  const keys = keysOf(s.p.fetch, () => s.clock.t);
  const ask = (proof: unknown): ReturnType<typeof personBy> => personBy(proof, { entry: s.entry, presenterKey: server, keys, now: s.clock.t });
  const real = await proofOf(s.p, s.entry, T0);
  assert.ok((await ask(real)).ok);
  const before = s.p.reads.keys;
  for (let i = 0; i < 20; i++) {
    s.clock.t = T0 + 10 * MIN + i * 3_000;
    const r = await ask({ ...real, first: jws(claimsOf(real.first), { ...s.p.listed[0]!, kid: `made-up-${i}` }) });
    assert.equal(r.ok, false);
    assert.match((r as { why: string }).why, /`made-up-\d+`, which the provider does not list/);
  }
  assert.equal(s.p.reads.keys - before, 1);
  assert.ok((await ask(real)).ok, 'the real proof still verifies, from the keys held');
  assert.equal(s.p.reads.keys - before, 1);
});

test('keysOf keeps a provider\'s keys per organisation: two organisations at one issuer read it twice, and one asked again reads nothing', async () => {
  const p = fakeProvider('https://id.shared.example');
  const clock = { t: T0 };
  const keys = keysOf(p.fetch, () => clock.t);
  const [bluefin, harbor] = [entryAt('bluefin', p.issuer), entryAt('harbor', p.issuer)];
  await keys(bluefin, []);
  await keys(bluefin, []);
  assert.deepEqual(p.reads, { discovery: 1, keys: 1 });
  await keys(harbor, []);
  assert.deepEqual(p.reads, { discovery: 2, keys: 2 });
});

test('keysOf starts afresh when the organisation\'s entry comes to name another issuer: the old provider\'s keys serve nobody', async () => {
  const old = fakeProvider('https://id.old.example');
  const fresh = fakeProvider('https://id.new.example');
  const clock = { t: T0 };
  const keys = keysOf((input, init) => (String(input).startsWith(fresh.issuer) || String(input).includes(encodeURIComponent(fresh.issuer)) ? fresh.fetch(input, init) : old.fetch(input, init)), () => clock.t);
  const org = testOrg('bluefin', providerAt(old.issuer));
  const first = org.entry as ProvidedEntry;
  assert.deepEqual([...(await keys(first, [])).keys()], [old.listed[0]!.kid]);
  const moved = org.provider(providerAt(fresh.issuer)) as ProvidedEntry;
  assert.deepEqual([...(await keys(moved, [])).keys()], [fresh.listed[0]!.kid]);
  assert.equal(fresh.reads.keys, 1);
  assert.equal(old.reads.keys, 1, 'the old provider is not asked again');
});

test('Scenario: A discovery document for another issuer — the entry is refused, and both values are named', async () => {
  const s = setup();
  s.p.discovery = { issuer: 'https://id.bluefin.example/tenant' };
  await assert.rejects(s.pk.keys(), /names the issuer "https:\/\/id\.bluefin\.example\/tenant", not the entry's https:\/\/id\.bluefin\.example: the entry is refused/);
  assert.equal(s.p.reads.keys, 0, 'no key is read from a document the entry refuses');
  // after keys were read, such an answer is no outage: the last keys end at once
  const t = setup();
  await t.pk.keys();
  t.p.discovery = { issuer: 'https://id.bluefin.example/tenant' };
  t.clock.t = T0 + REFRESH_MS;
  await assert.rejects(t.pk.keys(), /the entry is refused/);
});

test('keys named off the issuer\'s origin are refused', async () => {
  const s = setup();
  s.p.discovery = { jwks_uri: 'https://keys.eve.example/jwks' };
  await assert.rejects(s.pk.keys(), /names its keys at "https:\/\/keys\.eve\.example\/jwks", which is not on the issuer's origin https:\/\/id\.bluefin\.example/);
});

test('keys outside the issuer\'s path, on its origin, are read: Entra\'s issuer is /<tenant>/v2.0 and its keys are at /<tenant>/discovery/v2.0/keys', async () => {
  const tenant = '11111111-2222-4333-8444-555555555555';
  const s = setup(`https://login.bluefin.example/${tenant}/v2.0`);
  const jwks = `https://login.bluefin.example/${tenant}/discovery/v2.0/keys`;
  s.p.discovery = { jwks_uri: jwks };
  const asked: string[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    asked.push(String(input));
    if (String(input) !== jwks) return s.p.fetch(input, init);
    return new Response(JSON.stringify({ keys: s.p.listed.map((k) => ({ ...k.publicKey.export({ format: 'jwk' }), kid: k.kid })) }));
  };
  assert.deepEqual([...(await providerKeys(s.entry, fetchFn, () => s.clock.t).keys()).keys()], [s.p.listed[0]!.kid]);
  assert.deepEqual(asked, [`${s.entry.issuer}/.well-known/openid-configuration`, jwks]);
});

test('no redirect is followed: a 3xx at the issuer\'s origin fails as an outage, and nothing is read where it points', async () => {
  const s = setup();
  const eve = newKey();
  const inits: (RequestInit | undefined)[] = [];
  let readAtEve = 0;
  // the key set's address answers a 3xx to Eve's keys: fetch rejects it under `redirect: 'error'`, and under the
  // default, `follow`, would read them
  const fetchFn: typeof fetch = async (input, init) => {
    inits.push(init);
    if (String(input).endsWith('/.well-known/openid-configuration')) return s.p.fetch(input, init);
    if (init?.redirect === 'error') throw new TypeError('fetch failed');
    readAtEve++;
    return new Response(JSON.stringify({ keys: [{ ...eve.publicKey.export({ format: 'jwk' }), kid: eve.kid }] }));
  };
  await assert.rejects(providerKeys(s.entry, fetchFn, () => s.clock.t).keys(), /The keys of bluefin's provider cannot be read: fetch failed/);
  assert.equal(readAtEve, 0);
  assert.deepEqual(inits.map((i) => i?.redirect), ['error', 'error'], 'the discovery document and the key set alike');
});

test('read again when an hour old, and no more often than once per five minutes on unknown ids', async () => {
  const s = setup();
  await s.pk.keys();
  s.clock.t = T0 + REFRESH_MS - 1;
  await s.pk.keys();
  assert.equal(s.p.reads.keys, 1);
  s.clock.t = T0 + REFRESH_MS;
  await s.pk.keys();
  assert.equal(s.p.reads.keys, 2);
  s.clock.t += MIN_READ_GAP_MS - 1;
  await s.pk.keys(['unknown']);
  assert.equal(s.p.reads.keys, 2);
  s.clock.t += 1;
  await s.pk.keys(['unknown']);
  assert.equal(s.p.reads.keys, 3);
});

test('an outage — the last keys serve for up to a day from their read, the provider asked once per five minutes; then nothing verifies until it answers', async () => {
  const s = setup();
  let tries = 0;
  const pk = providerKeys(s.entry, (input, init) => (tries++, s.p.fetch(input, init)), () => s.clock.t);
  await pk.keys();
  s.p.down = true;
  tries = 0;
  s.clock.t = T0 + 2 * REFRESH_MS;
  assert.equal((await pk.keys()).size, 1, 'the last keys serve');
  s.clock.t += MIN;
  await pk.keys(['unknown']);
  assert.equal(tries, 1, 'not asked again within five minutes');
  s.clock.t = T0 + STALE_LIMIT_MS - 1;
  assert.equal((await pk.keys()).size, 1);
  assert.equal(tries, 2);
  s.clock.t = T0 + STALE_LIMIT_MS;
  await assert.rejects(pk.keys(), /The keys of bluefin's provider cannot be read: fetch failed/);
  s.p.down = false;
  s.clock.t += MIN_READ_GAP_MS;
  assert.equal((await pk.keys()).size, 1, 'back once it answers');
});

test('an answer that is not 200 is an outage; a key for encryption, without an id, or unreadable is not kept', async () => {
  const s = setup();
  const signing = { ...s.p.listed[0]!.publicKey.export({ format: 'jwk' }), kid: s.p.listed[0]!.kid };
  const others = [{ ...signing, kid: 'enc-1', use: 'enc' }, { ...signing, kid: undefined }, { kty: 'OKP', kid: 'broken', crv: 'Ed448' }];
  let status = 503;
  const fetchFn: typeof fetch = async (input) =>
    String(input).endsWith('/.well-known/openid-configuration')
      ? new Response(JSON.stringify({ issuer: s.entry.issuer, jwks_uri: 'https://id.bluefin.example/keys' }), { status })
      : new Response(JSON.stringify({ keys: [signing, ...others] }));
  const pk = providerKeys(s.entry, fetchFn, () => s.clock.t);
  await assert.rejects(pk.keys(), /openid-configuration answered HTTP 503/);
  status = 200;
  s.clock.t += MIN_READ_GAP_MS;
  assert.deepEqual([...(await pk.keys()).keys()], [s.p.listed[0]!.kid]);
});
