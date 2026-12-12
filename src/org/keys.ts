// The provider's signing keys, read under the entry's issuer only (OpenSpec `organisation-membership`, design D7).
// `fetch` and the clock are given, so the tests run on neither the network nor the wall clock.
//
// The discovery document is read at `<issuer>/.well-known/openid-configuration`, and its `issuer` must be exactly
// the entry's (OIDC Discovery 4.3): a document that names another issuer refuses the entry. Its `jwks_uri` must
// be on the issuer's own origin: the five providers the docs name (Cognito, Entra, Okta, Keycloak, Auth0) all keep
// their keys there, and Entra keeps them outside the issuer's path, so the origin is as narrow as "under the
// issuer" can be read.
//
// Keys are kept by id and read again when they are an hour old, or when a proof names an id they lack; but at
// most once per five minutes, whatever asks, so that twenty proofs with made-up key ids cost the provider one
// read, and a provider that is down is not asked on every proof. While it cannot be reached the last keys serve
// for up to a day from their read; after that every proof of the organisation fails until it answers again. A
// provider that answers with a discovery document the entry refuses is no outage: its last keys end at once. A
// rotation drops the old key with the read that finds the new one: a proof whose first token the old key signed
// fails from then on, and its node signs in again (design, Risks).
import { createPublicKey, type JsonWebKey, type KeyObject } from 'node:crypto';
import type { ProvidedEntry } from './entry.js';
import type { KeysOf } from './proof.js';

export const REFRESH_MS = 60 * 60_000;
export const MIN_READ_GAP_MS = 5 * 60_000;
export const STALE_LIMIT_MS = 24 * 60 * 60_000;

export interface ProviderKeys {
  /** The provider's keys by id: read again first when they are an hour old or lack one of `wanted`, unless the last read was under five minutes ago. Throws when there are no keys younger than a day. */
  keys(wanted?: readonly string[]): Promise<ReadonlyMap<string, KeyObject>>;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/** The provider answered, and refuses the entry: unlike an outage, this ends the last keys at once. */
class Refused extends Error {}

// No redirect is followed: `readKeys` checks the addresses it asks, and a 3xx would read the discovery document or
// the keys from wherever it points. It fails as an outage does.
async function getJson(fetchFn: typeof fetch, url: string): Promise<unknown> {
  const res = await fetchFn(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${url} answered HTTP ${res.status}.`);
  return res.json();
}

/** One read: the discovery document under the issuer, then the key set it names; signing keys only, by id. */
async function readKeys(entry: ProvidedEntry, fetchFn: typeof fetch): Promise<Map<string, KeyObject>> {
  const where = `${entry.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
  const doc = await getJson(fetchFn, where);
  if (!isObject(doc) || doc.issuer !== entry.issuer) {
    throw new Refused(`The discovery document of ${entry.name} names the issuer ${JSON.stringify(isObject(doc) ? doc.issuer : undefined)}, not the entry's ${entry.issuer}: the entry is refused.`);
  }
  const uri = doc.jwks_uri;
  if (typeof uri !== 'string' || !URL.canParse(uri) || new URL(uri).origin !== new URL(entry.issuer).origin) {
    throw new Refused(`The discovery document of ${entry.name} names its keys at ${JSON.stringify(uri)}, which is not on the issuer's origin ${new URL(entry.issuer).origin}.`);
  }
  const set = await getJson(fetchFn, uri);
  if (!isObject(set) || !Array.isArray(set.keys)) throw new Error(`${uri} holds no key set.`);
  const keys = new Map<string, KeyObject>();
  for (const k of set.keys as unknown[]) {
    if (!isObject(k) || typeof k.kid !== 'string' || (k.use !== undefined && k.use !== 'sig')) continue;
    try {
      keys.set(k.kid, createPublicKey({ key: k as JsonWebKey, format: 'jwk' }));
    } catch {
      // a key this node cannot read verifies nothing; the others still serve
    }
  }
  return keys;
}

/** The keys of the provider an entry names. */
export function providerKeys(entry: ProvidedEntry, fetchFn: typeof fetch = fetch, now: () => number = Date.now): ProviderKeys {
  let keys: Map<string, KeyObject> | undefined;
  let readAt = -Infinity;
  let triedAt = -Infinity;
  let failure: Error | undefined;
  let reading: Promise<void> | undefined;

  const read = async (): Promise<void> => {
    triedAt = now();
    try {
      keys = await readKeys(entry, fetchFn);
      readAt = triedAt;
      failure = undefined;
    } catch (e) {
      failure = e as Error;
      if (e instanceof Refused) keys = undefined;
    }
  };

  return {
    async keys(wanted = []) {
      const t = now();
      const due = !keys || t - readAt >= REFRESH_MS || wanted.some((k) => !keys!.has(k));
      if (!reading && due && t - triedAt >= MIN_READ_GAP_MS) reading = read().finally(() => (reading = undefined));
      if (reading) await reading;
      if (keys && now() - readAt < STALE_LIMIT_MS) return keys;
      throw new Error(failure ? `The keys of ${entry.name}'s provider cannot be read: ${failure.message}` : `The keys of ${entry.name}'s provider cannot be read.`);
    },
  };
}

/**
 * The node's `KeysOf`: one `providerKeys` per organisation, held across asks, and begun afresh when its entry comes to
 * name another issuer. The limits above count per `providerKeys`, so one made for each ask would read the provider on
 * every made-up key id.
 */
export function keysOf(fetchFn: typeof fetch = fetch, now: () => number = Date.now): KeysOf {
  const held = new Map<string, { issuer: string; pk: ProviderKeys }>();
  return async (entry, kids) => {
    let h = held.get(entry.key);
    if (h?.issuer !== entry.issuer) held.set(entry.key, (h = { issuer: entry.issuer, pk: providerKeys(entry, fetchFn, now) }));
    return h.pk.keys(kids);
  };
}
