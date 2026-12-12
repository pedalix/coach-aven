// A fake identity provider for the tests of `src/org/` (OpenSpec `organisation-membership`): its keys are made
// here, at each run, and nothing it signs is a real token. It signs ID tokens as a provider would after the
// sign-in of design D1 and D2a (the `nonce` a node sent, `auth_time` the moment of the authentication), renews
// them as a refresh would (a new `iat`, the same `auth_time`, no `nonce`), and serves its discovery document and
// key set through a `fetch` that counts what it was asked and can be taken down.
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { generateKeyFile } from '../../messaging/seal.js';
import { hasProvider, type OrgEntry } from '../../org/entry.js';
import { commitment, type Proof } from '../../org/proof.js';

export type Alg = 'RS256' | 'ES256';
export interface SigningKey {
  kid: string;
  alg: Alg;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

export interface FakeProvider {
  issuer: string;
  /** The keys its key set lists; it signs with the last. */
  listed: SigningKey[];
  /** The listed keys by id: what `verifyProof` takes. */
  keyMap(): Map<string, KeyObject>;
  /** A compact JWS over `claims`, signed with the current key (or `key`); `header` adds to or replaces the protected header. */
  token(claims: Record<string, unknown>, o?: { key?: SigningKey; header?: Record<string, unknown> }): string;
  /** A new key with a new id, listed alone from now on. */
  rotate(): SigningKey;
  /** Serves `<issuer>/.well-known/openid-configuration` and the key set; anything else is a 404. */
  fetch: typeof fetch;
  /** What `fetch` was asked, by kind. */
  reads: { discovery: number; keys: number };
  /** Down: `fetch` fails as an unreachable host does. */
  down: boolean;
  /** Fields that replace those of its discovery document (another `issuer`, another `jwks_uri`). */
  discovery: Record<string, unknown>;
}

let serial = 0;
export function newKey(alg: Alg = 'RS256'): SigningKey {
  const pair = alg === 'RS256' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { kid: `test-key-${++serial}`, alg, ...pair };
}

const b64u = (x: unknown): string => Buffer.from(JSON.stringify(x)).toString('base64url');

/** A compact JWS signed with `key`, as a provider signs an ID token. */
export function jws(claims: Record<string, unknown>, key: SigningKey, header: Record<string, unknown> = {}): string {
  const signed = `${b64u({ alg: key.alg, kid: key.kid, typ: 'JWT', ...header })}.${b64u(claims)}`;
  const sig = sign('sha256', Buffer.from(signed), key.alg === 'RS256' ? key.privateKey : { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${signed}.${sig.toString('base64url')}`;
}

export function fakeProvider(issuer: string, alg: Alg = 'RS256'): FakeProvider {
  const origin = new URL(issuer).origin;
  const keysUrl = `${origin}/test-keys/${encodeURIComponent(issuer)}`;
  const p: FakeProvider = {
    issuer,
    listed: [newKey(alg)],
    keyMap: () => new Map(p.listed.map((k) => [k.kid, k.publicKey])),
    token: (claims, o = {}) => jws(claims, o.key ?? p.listed.at(-1)!, o.header),
    rotate: () => {
      const k = newKey(alg);
      p.listed = [k];
      return k;
    },
    reads: { discovery: 0, keys: 0 },
    down: false,
    discovery: {},
    fetch: async (input) => {
      if (p.down) throw new TypeError('fetch failed');
      const url = String(input);
      const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url === `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`) {
        p.reads.discovery++;
        return json({ issuer, jwks_uri: keysUrl, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, ...p.discovery });
      }
      if (url === keysUrl) {
        p.reads.keys++;
        return json({ keys: p.listed.map((k) => ({ ...k.publicKey.export({ format: 'jwk' }), kid: k.kid, alg: k.alg, use: 'sig' })) });
      }
      return new Response('not found', { status: 404 });
    },
  };
  return p;
}

/** A node's signing key, the Ed25519 public half as `orch hub keygen` writes it. */
export const nodeKey = (): string => generateKeyFile().signing.public;

/** The claims a provider puts in a first ID token for a person who just signed in at `at` (ms), for an entry's client. */
function idClaims(o: { provider: FakeProvider; entry: OrgEntry; email: string; at: number; nonce: string; groups?: string[] }): Record<string, unknown> {
  if (!hasProvider(o.entry)) throw new Error(`${o.entry.name} names no provider: nobody signs in there.`);
  const t = Math.floor(o.at / 1000);
  return {
    iss: o.provider.issuer, aud: o.entry.clientId, sub: `subject-of-${o.email.toLowerCase()}`, email: o.email, email_verified: true,
    iat: t, exp: t + 3600, auth_time: t, nonce: o.nonce, ...(o.groups ? { [o.entry.groupsClaim]: o.groups } : {}),
  };
}

/**
 * A person signs in on the node whose key is `nodeKey`, under `entry`, at `provider`, at `at` (ms): the proof that
 * the node keeps, its first token bound to the node's key by the nonce. `claims` replaces or removes (undefined)
 * claims of the token; `salt` is drawn unless given.
 */
export async function signInProof(o: {
  provider: FakeProvider; entry: OrgEntry; nodeKey: string; email: string; at: number; groups?: string[];
  claims?: Record<string, unknown>; salt?: string;
}): Promise<Proof> {
  const org = o.entry.key;
  const salt = o.salt ?? randomBytes(32).toString('base64url');
  const claims = { ...idClaims({ ...o, nonce: commitment(org, o.nodeKey, salt) }), ...o.claims };
  return { v: 1, org, salt, first: o.provider.token(JSON.parse(JSON.stringify(claims)) as Record<string, unknown>) };
}

/** The claims of a compact token (unverified: for building the next one). */
export const claimsOf = (token: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;

/** A refresh at `at` (ms): the provider's newest token for the same sign-in (same issuer, subject, audience and `auth_time`, no nonce), kept beside the first. */
export function renewed(provider: FakeProvider, proof: Proof, at: number, claims: Record<string, unknown> = {}): Proof {
  const { nonce: _nonce, ...first } = claimsOf(proof.first);
  const t = Math.floor(at / 1000);
  const next = JSON.parse(JSON.stringify({ ...first, iat: t, exp: t + 3600, ...claims })) as Record<string, unknown>;
  return { ...proof, newest: provider.token(next) };
}
