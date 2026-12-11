// A sign-in's proof and its verification (OpenSpec `organisation-membership`, tasks 2.1 to 2.4).
//
// The tokens are signed by fake providers whose keys are made at each run (src/fixtures/org/provider.ts); the
// clock is a fixed instant, T0. The scenarios of the requirements carry their names. The stories of
// openspec/model/stories.qnt that tasks 2.2 and 2.4 name carry theirs, with their steps and expectations, over the
// model's cast (src/fixtures/model/cast.ts) with real proofs: each node has an Ed25519 key, pins the entry that
// names the provider the model says, and keeps the proofs of the sign-ins made on it; an ask carries the proof of
// its person where they are signed in on the sending node, otherwise of any sign-in there (node-login, D7); the
// node that has the thing decides it with `allowed` (src/rules.ts), its facts about the asking node and person read
// from that one proof through `proven`, and from nothing else. The model's L ticks are the entry's 12 hours.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync } from 'node:crypto';
import { allowed, beforeAsking, fits, same, stamp, type Facts, type Rule, type SignIn } from '../rules.js';
import {
  AProject, ASession, ATool, Allow, Forever, From, L, Member, Nodes, Revoke, Rogue, accounts0, askOf, factsOf, groupsAt,
  hostOf, localOps, mkAsk, orgOf, ownerOf, plugged0, realProvider, rule, ruleOf, rules0, signIns0,
  type ModelAction, type ModelAsk, type ModelEdit, type ModelThing,
} from '../fixtures/model/cast.js';
import { claimsOf, fakeProvider, jws, newKey, nodeKey, renewed, signInProof, type FakeProvider } from '../fixtures/org/provider.js';
import { orgId, parseOrgEntry, type OrgEntry } from './entry.js';
import { commitment, keyIds, parseProof, personOf, proven, verifyProof, type Proof, type Verdict } from './proof.js';

const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
const MIN = 60_000;
const H = 60 * MIN;

const idpBluefin = fakeProvider('https://id.bluefin.example');
const idpHarbor = fakeProvider('https://id.harbor.example');
const idpEve = fakeProvider('https://id.eve.example');
const providers: Record<string, FakeProvider> = { idpBluefin, idpHarbor, idpEve };
const byIssuer = (issuer: string): FakeProvider => Object.values(providers).find((p) => p.issuer === issuer)!;

/** The entry that names provider `pr` for organisation `o`: its own, or what a lying directory serves under its name. */
const entryFor = (o: string, pr: string, more: Record<string, unknown> = {}): OrgEntry =>
  parseOrgEntry({ name: o, issuer: providers[pr]!.issuer, clientId: 'aven-nodes', operators: 'operators', ...more });
const bluefin = entryFor('bluefin', 'idpBluefin');
const harbor = entryFor('harbor', 'idpHarbor');
const keys: Record<string, string> = Object.fromEntries(Nodes.map((n) => [n, nodeKey()]));

/** Sam's sign-in on `server` at Bluefin, at T0 unless said otherwise. */
const samOnServer = (o: Partial<Parameters<typeof signInProof>[0]> = {}): Promise<Proof> =>
  signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.server!, email: 'sam@bluefin.example', at: T0, groups: ['staff', 'support'], ...o });
/** Verify as a node that pinned Bluefin's own entry, `server` presenting, at T0 unless said otherwise. */
const verify = (proof: unknown, o: { entry?: OrgEntry; presenter?: string; now?: number } = {}): Promise<Verdict> =>
  verifyProof(proof, { entry: o.entry ?? bluefin, keys: byIssuer((o.entry ?? bluefin).issuer).keyMap(), presenterKey: keys[o.presenter ?? 'server']!, now: o.now ?? T0 });
async function believed(v: Promise<Verdict>): Promise<NonNullable<Extract<Verdict, { ok: true }>['proof']>> {
  const r = await v;
  assert.ok(r.ok, r.ok ? '' : r.why);
  return r.proof;
}
async function refused(v: Promise<Verdict>, why: RegExp): Promise<void> {
  const r = await v;
  assert.equal(r.ok, false, 'refused');
  if (!r.ok) assert.match(r.why, why);
}
const b64u = (x: unknown): string => Buffer.from(JSON.stringify(x)).toString('base64url');

// ── 2.1 the commitment and the proof's shape ─────────────────────────────────────────────────────

const ORG = 'xs1hTFgYFASt0qZtQzZD9d3mPKL8fXgYmhZd3goqiXQ';
const SIGNER = 'L7dUvM9Sx0Wq4cR2bJ8nF3hT6yK1pA5eG0iZ9oX2wQs'; // a made-up signing key of a node (public half)
const SALT = 'q8W2eR4tY6uI0oP1aS3dF5gH7jK9lZ2xC4vB6nM8qWe';

test('commitment: a fixed vector — unpadded base64url SHA-256 of the context line, the organisation\'s id, the node\'s key and the salt', () => {
  const nonce = commitment(ORG, SIGNER, SALT);
  assert.equal(nonce, createHash('sha256').update(`coach-aven-signin/1\n${ORG}\n${SIGNER}\n${SALT}`).digest('base64url'));
  assert.equal(nonce, 's7qVYvMQh8V3x9-7Ba__spwTmSVk8CEYM-SuV9mNclk');
});

test('commitment: changing any one input changes the nonce', () => {
  const flip = (s: string): string => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  const nonces = new Set([commitment(ORG, SIGNER, SALT), commitment(flip(ORG), SIGNER, SALT), commitment(ORG, flip(SIGNER), SALT), commitment(ORG, SIGNER, flip(SALT))]);
  assert.equal(nonces.size, 4);
});

test('parseProof: {v: 1, org, salt, first, newest?}; fields it does not know are ignored; another version or a bad field is refused', async () => {
  const p = await samOnServer();
  assert.deepEqual(parseProof(JSON.parse(JSON.stringify(p))), p);
  assert.deepEqual(parseProof({ ...p, newest: p.first, via: 'hub' }), { ...p, newest: p.first });
  for (const bad of [{ ...p, v: 2 }, { ...p, org: 'bluefin' }, { ...p, salt: 'short' }, { ...p, first: 'not-a-token' }, { ...p, newest: 7 }, { v: 1 }, null, 'proof']) {
    assert.equal(parseProof(bad), undefined);
  }
  assert.deepEqual(keyIds(p), [idpBluefin.listed[0]!.kid]);
});

// ── 2.2 verification ─────────────────────────────────────────────────────────────────────────────

describe('verification (task 2.2)', () => {
  test('a proof verifies on the node that made it and on every node that pinned the same entry, with the node\'s key', async () => {
    const p = await samOnServer();
    const v = await believed(verify(p));
    assert.deepEqual(v, { org: await orgId(bluefin), person: 'sam@bluefin.example', groups: ['staff', 'support'], subject: 'subject-of-sam@bluefin.example', until: T0 + 12 * H });
    // another node's copy of the same entry: one id, one verdict
    await believed(verifyProof(JSON.parse(JSON.stringify(p)), { entry: parseOrgEntry(JSON.parse(JSON.stringify(bluefin))), keys: idpBluefin.keyMap(), presenterKey: keys.server!, now: T0 + H }));
  });

  test('ES256 is believed as RS256 is', async () => {
    const ec = fakeProvider('https://id.bluefin-ec.example', 'ES256');
    const entry = parseOrgEntry({ ...bluefin, issuer: ec.issuer });
    const p = await signInProof({ provider: ec, entry, nodeKey: keys.vm!, email: 'owen@bluefin.example', at: T0 });
    assert.equal(JSON.parse(Buffer.from(p.first.split('.')[0]!, 'base64url').toString()).alg, 'ES256');
    await believed(verifyProof(p, { entry, keys: ec.keyMap(), presenterKey: keys.vm!, now: T0 }));
  });

  test('Scenario: Another provider — a proof signed by id.eve.example in Bluefin\'s name, to server, which pinned id.bluefin.example, is refused whatever its claims say', async () => {
    // Eve's provider writes Bluefin's issuer into the claims and signs with a key id Bluefin's provider uses
    const forged = await signInProof({ provider: idpEve, entry: bluefin, nodeKey: keys.stray!, email: 'mira@bluefin.example', at: T0, groups: ['operators'] });
    await refused(verify(forged, { presenter: 'stray' }), /which the provider does not list/);
    const sameKid = { ...forged, first: jws(claimsOf(forged.first), { ...idpEve.listed[0]!, kid: idpBluefin.listed[0]!.kid }) };
    await refused(verify(sameKid, { presenter: 'stray' }), /signature does not verify/);
    // and with Eve's own issuer it is no token of the pinned issuer
    const own = await signInProof({ provider: idpEve, entry: bluefin, nodeKey: keys.stray!, email: 'mira@bluefin.example', at: T0, claims: { iss: idpEve.issuer } });
    await refused(verifyProof(own, { entry: bluefin, keys: new Map([...idpBluefin.keyMap(), ...idpEve.keyMap()]), presenterKey: keys.stray!, now: T0 }), /not from the pinned issuer https:\/\/id\.bluefin\.example/);
  });

  test('Scenario: Another node presents it — stray presents a proof that Sam made on server: the commitment recomputed from stray\'s key differs', async () => {
    const p = await samOnServer();
    await believed(verify(p, { presenter: 'server' }));
    await refused(verify(p, { presenter: 'stray' }), /`nonce` is not the commitment/);
  });

  test('Scenario: Removal waits for the end — disabled an hour after his newest token, whose exp has passed: it verifies until twelve hours after that token\'s issue time, and never after', async () => {
    const first = await samOnServer();
    const p = renewed(idpBluefin, first, T0 + 6 * H); // the newest token; Sam is disabled at T0 + 7 h, and no refresh works after that
    assert.ok((claimsOf(p.newest!).exp as number) * 1000 < T0 + 8 * H);
    assert.equal((await believed(verify(p, { now: T0 + 8 * H }))).until, T0 + 18 * H);
    await believed(verify(p, { now: T0 + 18 * H - 1 }));
    await refused(verify(p, { now: T0 + 18 * H }), /ended at 2026-12-11T03:00:00\.000Z, 12 hours after its newest token/);
    await refused(verify(p, { now: T0 + 40 * H }), /ended/);
  });

  test('Scenario: Clocks — an issue time three minutes ahead of the verifying node\'s clock is accepted, ten minutes ahead refused', async () => {
    await believed(verify(await samOnServer({ at: T0 + 3 * MIN })));
    await refused(verify(await samOnServer({ at: T0 + 10 * MIN })), /issued more than five minutes ahead/);
    const p = await samOnServer();
    await refused(verify(renewed(idpBluefin, p, T0 + 10 * MIN)), /newest token was issued more than five minutes ahead/);
  });

  test('Scenario: Shapes the node refuses — alg none, a shared-secret algorithm, several audiences whose azp is not the client', async () => {
    const p = await samOnServer();
    const claims = claimsOf(p.first);
    const kid = idpBluefin.listed[0]!.kid;
    const none = `${b64u({ alg: 'none', kid })}.${b64u(claims)}.`;
    await refused(verify({ ...p, first: none }), /signed with "none": only RS256 and ES256/);
    // HS256 keyed with the provider's public key: the classic confusion
    const pem = idpBluefin.listed[0]!.publicKey.export({ format: 'pem', type: 'spki' });
    const signed = `${b64u({ alg: 'HS256', kid })}.${b64u(claims)}`;
    const hs = `${signed}.${createHmac('sha256', pem).update(signed).digest('base64url')}`;
    await refused(verify({ ...p, first: hs }), /signed with "HS256"/);
    await refused(verify(await samOnServer({ claims: { aud: ['aven-nodes', 'reports-app'], azp: 'reports-app' } })), /several clients.*`azp` is not `aven-nodes`/);
    await refused(verify(await samOnServer({ claims: { aud: ['aven-nodes', 'reports-app'] } })), /`azp` is not `aven-nodes`/);
    await refused(verify(await samOnServer({ claims: { azp: 'reports-app' } })), /`azp` is not `aven-nodes`/);
    await believed(verify(await samOnServer({ claims: { aud: ['aven-nodes', 'reports-app'], azp: 'aven-nodes' } })));
  });

  test('Scenario: A provider that reuses its session — an auth_time an hour before the token\'s iat, or none: the provider did not sign the person in anew', async () => {
    await refused(verify(await samOnServer({ claims: { auth_time: Math.floor(T0 / 1000) - 3600 } })), /`auth_time` is more than five minutes before its issue time: the provider did not sign the person in anew/);
    await refused(verify(await samOnServer({ claims: { auth_time: undefined } })), /carries no `auth_time`: the provider did not sign the person in anew/);
    await believed(verify(await samOnServer({ claims: { auth_time: Math.floor(T0 / 1000) - 300 } })));
    // a renewal whose newest token carries no auth_time at all names no authentication: it is refused as well
    const p = await samOnServer();
    await refused(verify(renewed(idpBluefin, p, T0 + H, { auth_time: undefined }), { now: T0 + H }), /^The newest token carries no `auth_time`/);
  });

  test('Scenario: A fresh token from another machine — stray puts the token of Owen\'s later sign-in on vm behind its own first token: the two name different auth_times', async () => {
    const owen = { provider: idpBluefin, entry: bluefin, email: 'owen@bluefin.example', groups: ['staff'] };
    const onStray = await signInProof({ ...owen, nodeKey: keys.stray!, at: T0 });
    const onVm = await signInProof({ ...owen, nodeKey: keys.vm!, at: T0 + 2 * H });
    const spliced: Proof = { ...onStray, newest: onVm.first };
    // every node that pinned Bluefin's entry gives this verdict: it is a function of the entry, the keys and the presenter
    await refused(verifyProof(spliced, { entry: bluefin, keys: idpBluefin.keyMap(), presenterKey: keys.stray!, now: T0 + 13 * H }), /different `auth_time`s/);
    // its own sign-in has ended by then; the honest renewal of it would carry the first auth_time
    await refused(verifyProof(onStray, { entry: bluefin, keys: idpBluefin.keyMap(), presenterKey: keys.stray!, now: T0 + 13 * H }), /ended/);
  });

  test('Scenario: A token for another key — a nonce that is not the commitment vm drew: the sign-in did not verify', async () => {
    const other = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.vm!, email: 'owen@bluefin.example', at: T0 });
    const p = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.vm!, email: 'owen@bluefin.example', at: T0, claims: { nonce: claimsOf(other.first).nonce } });
    await refused(verify(p, { presenter: 'vm' }), /`nonce` is not the commitment .*: the sign-in was not made on this node/);
    await refused(verify(await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.vm!, email: 'owen@bluefin.example', at: T0, claims: { nonce: undefined } }), { presenter: 'vm' }), /`nonce` is not the commitment/);
  });

  test('each refusal says why: the issuer, the audience, two subjects, the key id, an unknown key, a key for another algorithm, a broken signature, the issue time, the organisation, the shape', async () => {
    await refused(verify(await samOnServer({ claims: { iss: 'https://id.bluefin.example/' } })), /comes from "https:\/\/id\.bluefin\.example\/", not from the pinned issuer/);
    await refused(verify(await samOnServer({ claims: { aud: 'reports-app' } })), /not for the client `aven-nodes`/);
    const p = await samOnServer();
    await refused(verify(renewed(idpBluefin, p, T0 + H, { sub: 'subject-of-mira@bluefin.example' }), { now: T0 + H }), /different subjects/);
    await refused(verify({ ...p, first: jws(claimsOf(p.first), idpBluefin.listed[0]!, { kid: undefined }) }), /names no key id/);
    await refused(verify({ ...p, first: jws(claimsOf(p.first), newKey()) }), /`test-key-\d+`, which the provider does not list: its node signs in again/);
    const ecKid = { ...newKey('ES256'), kid: idpBluefin.listed[0]!.kid };
    await refused(verify({ ...p, first: jws(claimsOf(p.first), ecKid) }), /which is no key for ES256/);
    const [h, , s] = p.first.split('.');
    await refused(verify({ ...p, first: `${h}.${b64u({ ...claimsOf(p.first), email: 'mira@bluefin.example' })}.${s}` }), /signature does not verify/);
    await refused(verify(await samOnServer({ claims: { iat: undefined } })), /has no issue time/);
    await refused(verify(await samOnServer({ claims: { sub: '' } })), /names no subject/);
    await refused(verify({ ...p, org: await orgId(harbor) }), /made for another organisation than bluefin/);
    await refused(verify({ ...p, first: 'a.b' }), /The proof is not one/);
    await refused(verify(undefined), /The proof is not one/);
  });

  test('the newest token is checked as the first is: the pinned issuer exactly, the client in its audience, its signature under the provider\'s key', async () => {
    const p = await samOnServer();
    const at = { now: T0 + H };
    await believed(verify(renewed(idpBluefin, p, T0 + H), at));
    await refused(verify(renewed(idpBluefin, p, T0 + H, { iss: idpEve.issuer }), at), /^The newest token comes from "https:\/\/id\.eve\.example", not from the pinned issuer/);
    await refused(verify(renewed(idpBluefin, p, T0 + H, { aud: 'reports-app' }), at), /^The newest token is not for the client `aven-nodes`/);
    const good = renewed(idpBluefin, p, T0 + H);
    const [h, , s] = good.newest!.split('.');
    await refused(verify({ ...good, newest: `${h}.${b64u({ ...claimsOf(good.newest!), groups: ['operators'] })}.${s}` }, at), /^The newest token's signature does not verify/);
    // signed by Eve's provider under the key id Bluefin's uses
    const evesNewest = jws(claimsOf(good.newest!), { ...idpEve.listed[0]!, kid: idpBluefin.listed[0]!.kid });
    await refused(verify({ ...good, newest: evesNewest }, at), /^The newest token's signature does not verify/);
  });

  test('the key a token\'s kid names must be its algorithm\'s: a P-384 key under ES256, an EC key under RS256', async () => {
    const p = await samOnServer();
    const p384 = { kid: 'p384-key', alg: 'ES256' as const, ...generateKeyPairSync('ec', { namedCurve: 'secp384r1' }) };
    await refused(verifyProof({ ...p, first: jws(claimsOf(p.first), p384) }, { entry: bluefin, keys: new Map([[p384.kid, p384.publicKey]]), presenterKey: keys.server!, now: T0 }), /names the key `p384-key`, which is no key for ES256/);
    const ec = newKey('ES256');
    const rsaUnderEcKid = jws(claimsOf(p.first), { ...idpBluefin.listed[0]!, kid: ec.kid });
    await refused(verifyProof({ ...p, first: rsaUnderEcKid }, { entry: bluefin, keys: new Map([[ec.kid, ec.publicKey]]), presenterKey: keys.server!, now: T0 }), /which is no key for RS256/);
  });

  test('Scenario: A directory that changes the groups claim — vm pinned Bluefin\'s issuer and client id with roles: its proofs are refused where groups is pinned, so it is not one of Bluefin\'s nodes', async () => {
    const roles = entryFor('bluefin', 'idpBluefin', { groupsClaim: 'roles' });
    const p = await signInProof({ provider: idpBluefin, entry: roles, nodeKey: keys.vm!, email: 'owen@bluefin.example', at: T0, groups: ['staff'] });
    await believed(verifyProof(p, { entry: roles, keys: idpBluefin.keyMap(), presenterKey: keys.vm!, now: T0 }));
    await refused(verify(p, { presenter: 'vm' }), /made for another organisation than bluefin/);
    await refused(verify({ ...p, org: await orgId(bluefin) }, { presenter: 'vm' }), /`nonce` is not the commitment/);
    assert.deepEqual(await proven({ org: p.org, proof: p, presenterKey: keys.vm! }, { pins: [bluefin], keys: keysOf, now: T0 }), { ok: false, why: 'This node holds no organisation with that id.' });
  });

  test('a renewed proof keeps its first token and lasts signInHours from its newest', async () => {
    const p = renewed(idpBluefin, await samOnServer(), T0 + 6 * H);
    assert.equal(claimsOf(p.newest!).nonce, undefined);
    assert.equal((await believed(verify(p, { now: T0 + 17 * H }))).until, T0 + 18 * H);
    // a four-hour entry counts four hours
    const short = entryFor('bluefin', 'idpBluefin', { signInHours: 4 });
    const q = await signInProof({ provider: idpBluefin, entry: short, nodeKey: keys.server!, email: 'sam@bluefin.example', at: T0 });
    assert.equal((await believed(verifyProof(q, { entry: short, keys: idpBluefin.keyMap(), presenterKey: keys.server!, now: T0 }))).until, T0 + 4 * H);
  });

  test('Scenario: A changed entry is another organisation — a proof made under the twelve-hour entry is refused under the four-hour one', async () => {
    const changed = entryFor('bluefin', 'idpBluefin', { signInHours: 4 });
    const p = await samOnServer();
    await refused(verifyProof(p, { entry: changed, keys: idpBluefin.keyMap(), presenterKey: keys.server!, now: T0 }), /made for another organisation/);
    await refused(verifyProof({ ...p, org: await orgId(changed) }, { entry: changed, keys: idpBluefin.keyMap(), presenterKey: keys.server!, now: T0 }), /`nonce` is not the commitment/);
  });
});

// ── 2.3 the person and the groups ────────────────────────────────────────────────────────────────

describe('the person and the groups (task 2.3)', () => {
  const cognito = parseOrgEntry({ ...bluefin, groupsClaim: 'cognito:groups' });

  test('Scenario: Groups in the token — cognito:groups ["staff", "support"] and Sam@Bluefin.example: sam@bluefin.example, in staff and support', async () => {
    const p = await signInProof({ provider: idpBluefin, entry: cognito, nodeKey: keys.server!, email: 'Sam@Bluefin.example', at: T0, groups: ['staff', 'support'] });
    const v = await believed(verifyProof(p, { entry: cognito, keys: idpBluefin.keyMap(), presenterKey: keys.server!, now: T0 }));
    assert.deepEqual([v.person, v.groups, v.note], ['sam@bluefin.example', ['staff', 'support'], undefined]);
  });

  test('Scenario: Too many groups for the token — the groups\' place named in _claim_names: refused, give the client only the groups assigned to it', async () => {
    const p = await samOnServer({ groups: undefined, claims: { _claim_names: { groups: 'src1' }, _claim_sources: { src1: { endpoint: 'https://graph.bluefin.example/v1.0/users/sam/getMemberObjects' } } } });
    await refused(verify(p), /groups are elsewhere \(a groups overage\): give the client `aven-nodes` only the groups assigned to it/);
    await refused(verify(await samOnServer({ groups: undefined, claims: { hasgroups: true } })), /a groups overage/);
  });

  test('Scenario: No groups claim — a verified e-mail and no groups claim: a member in no group, and the sign-in tells the person the token carries no groups', async () => {
    const v = await believed(verify(await samOnServer({ groups: undefined })));
    assert.deepEqual([v.person, v.groups], ['sam@bluefin.example', []]);
    assert.equal(v.note, 'The token carries no `groups`: sam@bluefin.example is a member of bluefin in no group.');
  });

  test('an e-mail marked unverified, or none, is refused; an absent email_verified counts; a groups claim that is no list of strings is refused', async () => {
    for (const email_verified of [false, 'false']) await refused(verify(await samOnServer({ claims: { email_verified } })), /marks its e-mail unverified/);
    for (const email of [undefined, '', 7]) await refused(verify(await samOnServer({ claims: { email } })), /carries no e-mail/);
    assert.equal((await believed(verify(await samOnServer({ claims: { email_verified: undefined } })))).person, 'sam@bluefin.example');
    for (const groups of ['staff support', [1, 2], { staff: true }]) await refused(verify(await samOnServer({ claims: { groups } })), /`groups` is not a list of groups/);
    // the person comes from the newest token
    const p = renewed(idpBluefin, await samOnServer(), T0 + H, { email: 'Sam.Ng@Bluefin.example', groups: ['staff'] });
    assert.deepEqual(await believed(verify(p, { now: T0 + H })).then((v) => [v.person, v.groups]), ['sam.ng@bluefin.example', ['staff']]);
  });

  test('claims shaped like Cognito\'s, Entra\'s and Okta\'s', () => {
    const t = Math.floor(T0 / 1000);
    const cognitoClaims = {
      sub: '5b1c0e2a-0d3f-4c55-9e0e-3b0f2a6d7c11', 'cognito:groups': ['staff', 'support'], email_verified: true, iss: bluefin.issuer,
      'cognito:username': '5b1c0e2a-0d3f-4c55-9e0e-3b0f2a6d7c11', origin_jti: 'a1', aud: 'aven-nodes', event_id: 'e1', token_use: 'id',
      auth_time: t, exp: t + 3600, iat: t, jti: 'j1', email: 'Sam@Bluefin.example',
    };
    assert.deepEqual(personOf(cognitoClaims, cognito), { person: 'sam@bluefin.example', groups: ['staff', 'support'] });
    const entraClaims = {
      aud: 'aven-nodes', iss: bluefin.issuer, iat: t, nbf: t, exp: t + 3600, auth_time: t, email: 'mira@bluefin.example', name: 'Mira',
      groups: ['8c4b7e1a-2f3d-4a6b-9c0d-1e2f3a4b5c6d', 'f0e1d2c3-b4a5-4968-8776-655443322110'], oid: '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0',
      preferred_username: 'mira@bluefin.example', sub: 'pairwise-subject-of-mira', tid: '11111111-2222-4333-8444-555555555555', ver: '2.0',
    };
    assert.deepEqual(personOf(entraClaims, bluefin), { person: 'mira@bluefin.example', groups: entraClaims.groups });
    const { groups: _g, ...entraOverage } = entraClaims;
    assert.match((personOf({ ...entraOverage, _claim_names: { groups: 'src1' }, _claim_sources: { src1: { endpoint: 'https://graph.bluefin.example/x' } } }, bluefin) as { why: string }).why, /groups overage/);
    const oktaClaims = {
      sub: '00u1bluefinowen', name: 'Owen', email: 'owen@bluefin.example', ver: 1, iss: bluefin.issuer, aud: 'aven-nodes', iat: t, exp: t + 3600,
      jti: 'ID.x', amr: ['pwd', 'mfa'], idp: '00o1bluefin', nonce: 'n', preferred_username: 'owen@bluefin.example', auth_time: t,
      at_hash: 'h', email_verified: true, groups: ['Everyone', 'aven-operators'],
    };
    assert.deepEqual(personOf(oktaClaims, bluefin), { person: 'owen@bluefin.example', groups: ['Everyone', 'aven-operators'] });
    // a groups claim named constructor is read from the token only
    assert.deepEqual((personOf({ email: 'owen@bluefin.example' }, parseOrgEntry({ ...bluefin, groupsClaim: 'constructor' })) as { groups: string[] }).groups, []);
  });
});

// ── 2.4 what a verified proof says ───────────────────────────────────────────────────────────────

/** The keys a node reads for a pinned entry: the provider's own (keys.ts reads them over HTTP; keys.test.ts). */
const keysOf = async (e: OrgEntry): Promise<ReadonlyMap<string, import('node:crypto').KeyObject>> => byIssuer(e.issuer).keyMap();

describe('what a verified proof says (task 2.4)', () => {
  const pinsOfLaptop = [bluefin, harbor];
  const at = (now: number) => ({ pins: pinsOfLaptop, keys: keysOf, now });

  test('Scenario: A new machine is a member node — vm presents Owen\'s proof to server and laptop: both count it a member node, and prove Owen\'s groups for each ask that carries it', async () => {
    const p = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.vm!, email: 'owen@bluefin.example', at: T0, groups: ['staff'] });
    for (const pins of [[bluefin], pinsOfLaptop]) {
      const r = await proven({ org: await orgId(bluefin), proof: p, presenterKey: keys.vm! }, { pins, keys: keysOf, now: T0 + H });
      assert.ok(r.ok);
      assert.deepEqual(r.proven, { org: 'bluefin', memberUntil: T0 + 12 * H, signIn: { person: 'owen@bluefin.example', groups: ['staff'] } });
    }
  });

  test('Scenario: After signing out — an ask without Sam\'s proof proves nothing about him, whatever was verified a minute before', async () => {
    const sam = await samOnServer();
    const mira = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.server!, email: 'mira@bluefin.example', at: T0, groups: ['staff', 'operators'] });
    const id = await orgId(bluefin);
    const before = await proven({ org: id, proof: sam, presenterKey: keys.server! }, at(T0 + H));
    assert.ok(before.ok && before.proven.signIn.person === 'sam@bluefin.example');
    // Sam signed out on server: its next ask carries no proof, or the proof of another sign-in in force there
    const none = await proven({ org: id, presenterKey: keys.server! }, at(T0 + H + MIN));
    assert.deepEqual(none, { ok: false, why: 'The ask carries no proof.' });
    const other = await proven({ org: id, proof: mira, presenterKey: keys.server! }, at(T0 + H + MIN));
    assert.ok(other.ok && other.proven.signIn.person === 'mira@bluefin.example');
  });

  test('Scenario: A phished sign-in proves one person — stray, holding Sam\'s sign-in, asks once in Sam\'s name and once in Mira\'s: Sam\'s groups, then nothing', async () => {
    const p = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.stray!, email: 'sam@bluefin.example', at: T0, groups: ['staff', 'support'] });
    const r = await proven({ org: await orgId(bluefin), proof: p, presenterKey: keys.stray! }, { pins: [bluefin], keys: keysOf, now: T0 });
    assert.ok(r.ok);
    const groupsOf = (person: string): string[] => (r.proven.signIn.person === person ? [...r.proven.signIn.groups] : []);
    assert.deepEqual(groupsOf('sam@bluefin.example'), ['staff', 'support']);
    assert.deepEqual(groupsOf('mira@bluefin.example'), []);
  });

  test('Scenario: A member in no group — Mira\'s proof from laptop names no group: a member while it is valid, nobody once it ended', async () => {
    const p = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.laptop!, email: 'mira@bluefin.example', at: T0 });
    const ask = { org: await orgId(bluefin), proof: p, presenterKey: keys.laptop! };
    const r = await proven(ask, { pins: [bluefin], keys: keysOf, now: T0 + 11 * H });
    assert.ok(r.ok);
    assert.deepEqual(r.proven.signIn, { person: 'mira@bluefin.example', groups: [] });
    assert.match(r.proven.note ?? '', /carries no `groups`/);
    assert.equal((await proven(ask, { pins: [bluefin], keys: keysOf, now: T0 + 12 * H })).ok, false);
  });

  test('Scenario: A lapsed node — every sign-in on vm ended: server no longer counts vm, until somebody signs in there again', async () => {
    const p = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.vm!, email: 'owen@bluefin.example', at: T0 });
    const id = await orgId(bluefin);
    const lapsed = await proven({ org: id, proof: p, presenterKey: keys.vm! }, { pins: [bluefin], keys: keysOf, now: T0 + 12 * H });
    assert.equal(lapsed.ok, false);
    const again = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.vm!, email: 'owen@bluefin.example', at: T0 + 13 * H });
    assert.ok((await proven({ org: id, proof: again, presenterKey: keys.vm! }, { pins: [bluefin], keys: keysOf, now: T0 + 13 * H })).ok);
  });

  test('nothing in an organisation the node holds no pin for', async () => {
    const p = await signInProof({ provider: idpHarbor, entry: harbor, nodeKey: keys.laptop!, email: 'owen@harbor.example', at: T0, groups: ['operators'] });
    const r = await proven({ org: await orgId(harbor), proof: p, presenterKey: keys.laptop! }, { pins: [bluefin], keys: keysOf, now: T0 });
    assert.deepEqual(r, { ok: false, why: 'This node holds no organisation with that id.' });
  });

  test('Scenario: Two organisations on one laptop — Owen\'s Bluefin proof in Harbor\'s name is refused, and nothing of bluefin counts in harbor', async () => {
    const p = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.vm!, email: 'owen@bluefin.example', at: T0, groups: ['staff', 'operators'] });
    const inHarbor = await proven({ org: await orgId(harbor), proof: p, presenterKey: keys.vm! }, at(T0));
    assert.equal(inHarbor.ok, false);
    // relabelled as Harbor's: the commitment is to Bluefin's id, and Harbor's provider never signed it
    assert.equal((await proven({ org: await orgId(harbor), proof: { ...p, org: await orgId(harbor) }, presenterKey: keys.vm! }, at(T0))).ok, false);
    const inBluefin = await proven({ org: await orgId(bluefin), proof: p, presenterKey: keys.vm! }, at(T0));
    assert.ok(inBluefin.ok && inBluefin.proven.org === 'bluefin');
  });

  test('Scenario: One provider, two names — bluefin and harbor name the same issuer and client id: a proof made for bluefin fails in harbor, because its nonce commits to Bluefin\'s id', async () => {
    const shared = entryFor('harbor', 'idpBluefin');
    assert.notEqual(await orgId(shared), await orgId(bluefin));
    const p = await samOnServer();
    const pins = { pins: [bluefin, shared], keys: keysOf, now: T0 };
    const asHarbor = await proven({ org: await orgId(shared), proof: { ...p, org: await orgId(shared) }, presenterKey: keys.server! }, pins);
    assert.equal(asHarbor.ok, false);
    assert.match((asHarbor as { why: string }).why, /`nonce` is not the commitment/);
    assert.ok((await proven({ org: await orgId(bluefin), proof: p, presenterKey: keys.server! }, pins)).ok);
  });

  test('a provider whose keys cannot be read proves nothing, and says why', async () => {
    const p = await samOnServer();
    const r = await proven({ org: await orgId(bluefin), proof: p, presenterKey: keys.server! }, {
      pins: [bluefin], now: T0, keys: async () => {
        throw new Error("The keys of bluefin's provider cannot be read.");
      },
    });
    assert.deepEqual(r, { ok: false, why: "The keys of bluefin's provider cannot be read." });
  });
});

// ── the model's stories, with real proofs ────────────────────────────────────────────────────────

interface SignedIn {
  node: string;
  org: string;
  person: string;
  provider: string;
  proof: Proof;
}
interface World {
  /** The model's `now`; a tick is a third of the entry's twelve hours (the model's L is 3). */
  tick: number;
  directory: Record<string, string>;
  pins: Record<string, Record<string, string>>;
  enabled: Record<string, string[]>;
  disabledAt: Record<string, number>;
  signIns: SignedIn[];
  rules: Rule[];
  done: ModelAsk[];
  nextId: number;
}
const TICK = (12 * H) / L;
const msAt = (tick: number): number => T0 + tick * TICK;
const emailOf = (p: string, o: string): string => `${p}@${o}.example`;
const nameOf = (email: string): string => email.split('@')[0]!;

async function signIn(w: World, n: string, p: string, o: string): Promise<boolean> {
  const pr = w.pins[n]?.[o];
  if (!pr || !w.enabled[pr]!.includes(p)) return false;
  const proof = await signInProof({ provider: providers[pr]!, entry: entryFor(o, pr), nodeKey: keys[n]!, email: emailOf(p, o), at: msAt(w.tick), groups: groupsAt(pr, p) });
  w.signIns.push({ node: n, org: o, person: p, provider: pr, proof });
  return true;
}
async function init(): Promise<World> {
  const w: World = {
    tick: 0, directory: { ...realProvider }, pins: structuredClone({ laptop: { bluefin: 'idpBluefin', harbor: 'idpHarbor' }, server: { bluefin: 'idpBluefin' }, vm: {}, stray: {} }),
    enabled: structuredClone(accounts0), disabledAt: {}, signIns: [], rules: rules0.map(ruleOf), done: [], nextId: 0,
  };
  for (const s of signIns0) assert.ok(await signIn(w, s.node, s.person, s.provider === 'idpHarbor' ? 'harbor' : 'bluefin'));
  return w;
}
/** The model's `join`: the node's own operator pins what the directory says, or the entry given, once its sign-in verified; a rogue node pins what it likes. */
async function join(w: World, n: string, p: string, o: string, direct: boolean, given: string): Promise<boolean> {
  const pr = direct ? given : w.directory[o]!;
  if (!localOps[n]!.includes(p) || Object.hasOwn(w.pins[n]!, o)) return false;
  w.pins[n]![o] = pr;
  if (await signIn(w, n, p, o)) return true;
  if (!Rogue.includes(n)) delete w.pins[n]![o];
  return Rogue.includes(n);
}
const pinnedEntries = (w: World, b: string): OrgEntry[] => Object.entries(w.pins[b]!).map(([o, pr]) => entryFor(o, pr));
/** What node `n` sends with an ask in `o`'s name: its pin's id, and the proof of `person` where they are signed in there, otherwise of any sign-in (node-login, D7). */
async function carried(w: World, n: string, o: string, person = ''): Promise<{ org: string; proof?: Proof; presenterKey: string }> {
  const mine = w.signIns.filter((s) => s.node === n && s.org === o);
  const proof = (mine.find((s) => s.person === person) ?? mine.at(-1))?.proof;
  const pr = w.pins[n]?.[o] ?? realProvider[o]!;
  return { org: await orgId(entryFor(o, pr)), presenterKey: keys[n]!, ...(proof ? { proof } : {}) };
}
async function provenAt(w: World, b: string, ask: { org: string; proof?: unknown; presenterKey: string }): Promise<SignIn | undefined> {
  const r = await proven(ask, { pins: pinnedEntries(w, b), keys: keysOf, now: msAt(w.tick) });
  return r.ok ? { person: nameOf(r.proven.signIn.person), groups: r.proven.signIn.groups } : undefined;
}
/** The model's `accepts(b, o, n)`: `n` presents what it holds in `o` to `b`. */
const accepts = async (w: World, b: string, o: string, n: string): Promise<boolean> => (await provenAt(w, b, await carried(w, n, o))) !== undefined;
/** The model's `provenGroups(b, o, n, p)`, from the proof an ask of `p` from `n` carries. */
async function provenGroups(w: World, b: string, o: string, n: string, p: string): Promise<string[]> {
  const s = await provenAt(w, b, await carried(w, n, o, p));
  return s?.person === p ? [...s.groups] : [];
}

type Sent = Awaited<ReturnType<typeof carried>>;
/**
 * The deciding node's facts for one ask: what the cast says, and about people only what this ask's proof says. On
 * the node itself, that is the person's own sign-in in each organisation it holds; from another node, the one proof
 * sent, as `carried` picks it or as `sent` says (what the hub could attach).
 */
async function factsFor(w: World, j: ModelAsk, sent?: Sent): Promise<Facts> {
  const base = factsOf({ now: w.tick, pins: w.pins, plugged: plugged0, signIns: [] }, j.to);
  const seen = new Map<string, SignIn>();
  const orgs = j.from === j.to ? Object.keys(w.pins[j.to]!) : [j.org];
  for (const o of orgs) {
    const s = await provenAt(w, j.to, sent ?? await carried(w, j.from, o, j.person));
    if (s) seen.set(o, s);
  }
  return { ...base, validSignIns: (b, o, n) => (b === j.to && n === j.from && seen.has(o) ? [seen.get(o)!] : []) };
}
/** The node that has the thing decides the ask, then performs it as the model's `perform` does with a rule. */
async function deliver(w: World, j: ModelAsk, sent?: Sent): Promise<boolean> {
  const f = await factsFor(w, j, sent);
  const a = askOf(j);
  if (!allowed(a, w.rules, f).ok || !fits(a, w.rules, f)) return false;
  const e = a.edit;
  if (e && 'allow' in e) w.rules.push(stamp(e.allow, a, f));
  if (e && 'revoke' in e) w.rules = w.rules.filter((x) => !same(x, e.revoke, f));
  w.done.push(j);
  return true;
}
const askAs = (w: World, f: string, p: string, o: string, act: ModelAction, x: ModelThing, e: ModelEdit = 'NoEdit'): Promise<boolean> =>
  deliver(w, mkAsk(w.nextId++, f, o, p, '', act, x, e, p, ''));
async function call(w: World, s: string, t: string, speaker: string, approver: string): Promise<boolean> {
  const j = mkAsk(w.nextId++, hostOf(s), orgOf(s), ownerOf(s), s, 'Call', ATool(t), 'NoEdit', speaker, approver);
  return beforeAsking(askOf(j), w.rules, await factsFor(w, { ...j, to: hostOf(s) })) && deliver(w, j);
}
const rogueSend = (w: World, j: ModelAsk): ModelAsk => ({ ...j, id: w.nextId++ });
const fakeCall = (i: number, f: string, o: string, s: string, p: string, t: string): ModelAsk => mkAsk(i, f, o, p, s, 'Call', ATool(t), 'NoEdit', p, p);
function disable(w: World, pr: string, p: string): void {
  w.enabled[pr] = w.enabled[pr]!.filter((x) => x !== p);
  w.disabledAt[`${pr}/${p}`] = w.tick;
}

/** The model's `expect(safe)`, as far as proofs state it: 3 `hubAdmitsNobody` and 5 `removalIsBounded`. */
async function safe(w: World): Promise<void> {
  for (const b of Nodes) {
    for (const [o, pr] of Object.entries(w.pins[b]!)) {
      if (Rogue.includes(b) || pr !== realProvider[o]) continue;
      for (const s of w.signIns.filter((x) => x.org === o)) {
        if (await provenAt(w, b, { org: s.proof.org, proof: s.proof, presenterKey: keys[s.node]! })) {
          assert.ok(s.provider === realProvider[o] && accounts0[s.provider]!.includes(s.person), `hubAdmitsNobody: ${b} believed ${s.person} from ${s.provider}`);
        }
      }
    }
  }
  for (const s of w.signIns) {
    const d = w.disabledAt[`${s.provider}/${s.person}`];
    if (d === undefined) continue;
    const v = await verifyProof(s.proof, { entry: entryFor(s.org, s.provider), keys: providers[s.provider]!.keyMap(), presenterKey: keys[s.node]!, now: msAt(w.tick) });
    assert.ok(!v.ok || w.tick < d + L, `removalIsBounded: ${s.person}`);
  }
}

const shopMonitoring = rule(From(AProject('shop')), 'Call', ATool('monitoring'), Forever);
const shareS1 = (act: ModelAction): ModelEdit => Allow(rule(Member('bluefin', 'mira'), act, ASession('s1'), Forever));

describe('the model\'s stories with real proofs (tasks 2.2 and 2.4)', () => {
  // the first two steps: the rest of the story is the tool's (shared-tools) and the link's (node-login)
  test('newMachineTest', async () => {
    const w = await init();
    assert.ok(await join(w, 'vm', 'owen', 'bluefin', false, 'idpBluefin'));
    assert.ok(w.pins.vm!.bluefin === 'idpBluefin' && await accepts(w, 'server', 'bluefin', 'vm') && await accepts(w, 'laptop', 'bluefin', 'vm'));
  });

  // its joins and what each node accepts: what the captured nodes then show and change is the rules' (rules.test.ts)
  test('lyingHubTest', async () => {
    const w = await init();
    w.directory.bluefin = 'idpEve'; // hubRedirect
    assert.ok(await join(w, 'vm', 'owen', 'bluefin', false, 'idpBluefin'));
    assert.ok(w.pins.vm!.bluefin === 'idpEve' && !(await accepts(w, 'server', 'bluefin', 'vm')));
    // vm names its organisation by the lying entry's id, which server does not hold
    const vm = await carried(w, 'vm', 'bluefin');
    assert.deepEqual(await proven(vm, { pins: pinnedEntries(w, 'server'), keys: keysOf, now: msAt(w.tick) }), { ok: false, why: 'This node holds no organisation with that id.' });
    // relabelled as Bluefin's, the ask and the proof alike: it gets past the organisation and fails on the provider, Eve's
    const id = await orgId(bluefin);
    const r = await proven({ ...vm, org: id, proof: { ...vm.proof!, org: id } }, { pins: pinnedEntries(w, 'server'), keys: keysOf, now: msAt(w.tick) });
    assert.equal(r.ok, false);
    assert.match((r as { why: string }).why, /^The first token( is signed with the key `test-key-\d+`, which the provider does not list|'s signature does not verify| comes from "https:\/\/id\.eve\.example", not from the pinned issuer)/);
    assert.ok(await join(w, 'stray', 'eve', 'bluefin', true, 'idpEve'));
    assert.ok(await accepts(w, 'vm', 'bluefin', 'stray') && !(await accepts(w, 'server', 'bluefin', 'stray')) && !(await accepts(w, 'laptop', 'bluefin', 'stray')));
    await safe(w);
  });

  test('removalWaitsTest', async () => {
    const w = await init();
    assert.ok(await signIn(w, 'server', 'sam', 'bluefin'));
    disable(w, 'idpBluefin', 'sam');
    assert.ok((await provenGroups(w, 'server', 'bluefin', 'server', 'sam')).includes('support'));
    w.tick += 3;
    assert.deepEqual(await provenGroups(w, 'server', 'bluefin', 'server', 'sam'), []);
    await safe(w);
  });

  // the hub makes up an ask that laptop could have sent. It signs as itself, not as laptop, and holds no provider's
  // key: what it can attach is a proof signed with a key of its own, or Owen's real one, presented under its key
  test('forgeryTest', async () => {
    const w = await init();
    const hubKey = nodeKey();
    const forged = mkAsk(0, 'laptop', 'bluefin', 'owen', 's1', 'Call', ATool('monitoring'), 'NoEdit', 'owen', '');
    const owensProof = (await carried(w, 'laptop', 'bluefin', 'owen')).proof!;
    const madeUp = await signInProof({ provider: fakeProvider(bluefin.issuer), entry: bluefin, nodeKey: hubKey, email: 'owen@bluefin.example', at: msAt(w.tick), groups: ['staff'] });
    for (const proof of [owensProof, madeUp]) await deliver(w, forged, { org: await orgId(bluefin), proof, presenterKey: hubKey });
    assert.equal(w.done.length, 0);
    await safe(w);
  });

  // stray never holds a proof of its own until Sam signs in there: a proof Mira made on server does not make it a member
  test('phishedSignInTest', async () => {
    const w = await init();
    assert.ok(await join(w, 'stray', 'eve', 'bluefin', true, 'idpBluefin'));
    assert.ok(!(await accepts(w, 'server', 'bluefin', 'stray')));
    const mirasProof = (await carried(w, 'server', 'bluefin', 'mira')).proof!;
    assert.equal(await provenAt(w, 'server', { org: mirasProof.org, proof: mirasProof, presenterKey: keys.stray! }), undefined);
    assert.ok(await signIn(w, 'stray', 'sam', 'bluefin'));
    assert.ok(await accepts(w, 'server', 'bluefin', 'stray'));
    await deliver(w, rogueSend(w, fakeCall(0, 'stray', 'bluefin', 's2', 'sam', 'monitoring')));
    assert.ok(w.done.some((d) => d.from === 'stray' && d.person === 'sam'));
    await deliver(w, rogueSend(w, fakeCall(1, 'stray', 'bluefin', 's5', 'mira', 'orders')));
    await deliver(w, rogueSend(w, fakeCall(2, 'stray', 'bluefin', 's2', 'sam', 'orders')));
    await deliver(w, rogueSend(w, mkAsk(3, 'stray', 'bluefin', 'sam', '', 'Write', ASession('s2'), 'NoEdit', 'sam', '')));
    await deliver(w, rogueSend(w, { ...fakeCall(4, 'stray', 'bluefin', 's2', 'sam', 'monitoring'), to: 'laptop' }));
    assert.equal(w.done.length, 1);
    await safe(w);
  });

  // a person signed in on the node itself
  test('chatSignInTest', async () => {
    const w = await init();
    assert.ok(await askAs(w, 'server', 'mira', '', 'Change', ATool('monitoring'), Revoke(shopMonitoring)));
    assert.ok(await signIn(w, 'server', 'sam', 'bluefin'));
    assert.ok(await call(w, 's2', 'monitoring', 'sam', 'sam'));
    assert.ok(w.done.some((d) => d.session === 's2' && d.act === 'Call'));
    await safe(w);
  });

  test('shareNeedsHerSignInTest', async () => {
    const w = await init();
    assert.ok(await askAs(w, 'laptop', 'owen', '', 'Change', ASession('s1'), shareS1('Write')));
    assert.ok(await join(w, 'stray', 'eve', 'bluefin', true, 'idpBluefin'));
    assert.ok(await signIn(w, 'stray', 'sam', 'bluefin'));
    await deliver(w, rogueSend(w, mkAsk(1, 'stray', 'bluefin', 'mira', '', 'Write', ASession('s1'), 'NoEdit', 'mira', '')));
    assert.ok(w.done.every((d) => d.act !== 'Write'));
    await safe(w);
  });

  // the scenario through the check, over the cast: Owen's session s1 is on laptop and Mira's node is server, so she
  // asks from server (the spec's two nodes swapped); the rule is the cast's own, `bluefin:mira` may watch s1
  test('Scenario: A member in no group, through the check — Mira asks to watch Owen\'s s1 with a proof that names no group: allowed while it is valid, refused once it ended', async () => {
    const w = await init();
    const proof = await signInProof({ provider: idpBluefin, entry: bluefin, nodeKey: keys.server!, email: emailOf('mira', 'bluefin'), at: msAt(w.tick) });
    const sent = { org: await orgId(bluefin), proof, presenterKey: keys.server! };
    assert.deepEqual((await provenAt(w, 'laptop', sent))?.groups, []);
    const watch = (): ModelAsk => mkAsk(w.nextId++, 'server', 'bluefin', 'mira', '', 'Watch', ASession('s1'), 'NoEdit', 'mira', '');
    assert.ok(await deliver(w, watch(), sent));
    w.tick = L - 1;
    assert.ok(await deliver(w, watch(), sent));
    w.tick = L;
    assert.equal(await deliver(w, watch(), sent), false);
    assert.equal(w.done.length, 2);
    await safe(w);
  });

  test('without its sign-in the call of chatSignInTest is refused, and the forged call of forgeryTest is served when laptop sends it with Owen\'s proof', async () => {
    const w = await init();
    assert.ok(await askAs(w, 'server', 'mira', '', 'Change', ATool('monitoring'), Revoke(shopMonitoring)));
    assert.equal(await call(w, 's2', 'monitoring', 'sam', 'sam'), false);
    assert.ok(await deliver(w, mkAsk(w.nextId++, 'laptop', 'bluefin', 'owen', 's1', 'Call', ATool('monitoring'), 'NoEdit', 'owen', '')));
  });
});
