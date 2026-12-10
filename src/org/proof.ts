// A sign-in's proof and its verification (OpenSpec `organisation-membership`, design D1, D2, D2a, D6, D7). Pure:
// no file, no network, no clock of its own; the provider's keys and the time are given (`keys.ts` reads the keys).
//
// A proof is the provider's own ID tokens, bound to the key of the node that made the sign-in by their `nonce`:
// the node draws 32 random bytes, `salt`, and asks the provider to sign `commitment(orgId, signingKey, salt)`.
// `orgId` is the organisation's id (`entry.ts`), so a proof made under one entry is worthless under another, even
// one with the same issuer and client id; `signingKey` is the node's Ed25519 public half as `orch hub keygen`
// writes it, so a proof is worth nothing in another node's hands. The proof carries no signature of its own: it
// always travels inside an envelope that the presenting node signed with that very key, and whoever verifies it
// is handed that key (`presenterKey`).
//
// A refreshed ID token normally has no nonce, so a renewed proof keeps the FIRST token, for the binding, and the
// NEWEST, which shows that the account was enabled when it was issued (D2). The proof lasts `signInHours` from
// the newest token's `iat`; the tokens' own `exp`, often an hour, is the provider's view of an app session and
// is not read. Issuer, subject and audience are the same for every sign-in of one person, so they alone would
// let a node put the token of the person's later sign-in elsewhere behind its own first token: every sign-in is
// its own authentication (`prompt=login`, `max_age=0`), the first token's `auth_time` must be at most five
// minutes before its `iat`, and the newest must name the same `auth_time` (D2a; OpenID Connect Core 12.2: a
// refreshed token's `auth_time` is the original authentication's).
//
// What a verified proof says (D7): that its node is a member node of the organisation until the proof ends, and
// who its person is, in which groups, for the ask that carried it. Nothing here keeps either: block 4 keeps the
// first, per node, and nobody keeps the second, so a person who signed out, or whose node stopped sending their
// proof, is nobody at once.
import { createHash, verify, type KeyObject } from 'node:crypto';
import type { SignIn } from '../rules.js';
import { orgId, type OrgEntry } from './entry.js';

/** A proof on the wire: the organisation's id, the salt of the commitment, the first ID token and the newest, in compact form. */
export interface Proof {
  v: 1;
  org: string;
  salt: string;
  first: string;
  newest?: string;
}

/** What a verified proof says. */
export interface Verified {
  /** The organisation's id. */
  org: string;
  /** The person: the newest token's e-mail, lower-cased (D6), the name `<org>:<e-mail>` gives in a rule. */
  person: string;
  /** The values of the entry's groups claim in the newest token; none when it has no such claim. */
  groups: string[];
  /** The provider's subject, the same in both tokens. */
  subject: string;
  /** When the proof ends (ms): the newest token's issue time plus the entry's `signInHours`. */
  until: number;
  /** For the person who signed in: a sentence when the token carries no groups claim. */
  note?: string;
}

export type Verdict = { ok: true; proof: Verified } | { ok: false; why: string };

/** The provider's keys by key id, as `keys.ts` reads them under the pinned issuer. */
export type ProviderKeyMap = ReadonlyMap<string, KeyObject>;

/** An `iat` this far ahead of the verifying node's clock still counts (D7); so far before it may a first sign-in's `auth_time` be (D2a). */
const SKEW_S = 5 * 60;
const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const JWS_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

/** The `nonce` a sign-in sends: unpadded base64url SHA-256 of the context line, the organisation's id, the node's signing key and the salt, one per line (D1). */
export const commitment = (org: string, signingKey: string, salt: string): string =>
  createHash('sha256').update(`coach-aven-signin/1\n${org}\n${signingKey}\n${salt}`).digest('base64url');

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/** A claim, read only if the token has it itself: a claim named `constructor` is not Object's. */
const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

/** The proof's shape, or undefined. Fields it does not know are ignored, as in every frame between nodes; another version is not guessed at. */
export function parseProof(raw: unknown): Proof | undefined {
  if (!isObject(raw) || raw.v !== 1) return undefined;
  const { org, salt, first, newest } = raw;
  if (typeof org !== 'string' || !ID_RE.test(org) || typeof salt !== 'string' || !ID_RE.test(salt)) return undefined;
  if (typeof first !== 'string' || !JWS_RE.test(first)) return undefined;
  if (newest !== undefined && (typeof newest !== 'string' || !JWS_RE.test(newest))) return undefined;
  return newest === undefined ? { v: 1, org, salt, first } : { v: 1, org, salt, first, newest };
}

interface Token {
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
  signed: string;
  signature: Buffer;
}
function decode(jws: string): Token | undefined {
  const [h, p, s] = jws.split('.') as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as unknown;
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as unknown;
    return isObject(header) && isObject(claims) ? { header, claims, signed: `${h}.${p}`, signature: Buffer.from(s, 'base64url') } : undefined;
  } catch {
    return undefined;
  }
}

/** The key ids a proof's tokens name: what to ask `keys.ts` for before verifying it. */
export function keyIds(proof: Proof): string[] {
  const kids = [proof.first, proof.newest ?? proof.first].map((t) => decode(t)?.header.kid);
  return [...new Set(kids.filter((k): k is string => typeof k === 'string'))];
}

const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * One token: signed with RS256 or ES256 under the provider's key named by its `kid` (the key's type must be the
 * algorithm's; `none` and the shared-secret algorithms are refused), issued by the pinned issuer exactly, for the
 * entry's client, with a subject, an `auth_time` and an `iat` no more than five minutes ahead. A sentence on refusal.
 */
function check(which: 'first' | 'newest', jws: string, entry: OrgEntry, keys: ProviderKeyMap, now: number): Token | string {
  const the = `The ${which} token`;
  const t = decode(jws);
  if (!t) return `${the} is not a signed token in compact form.`;
  const { alg, kid } = t.header;
  if (alg !== 'RS256' && alg !== 'ES256') return `${the} is signed with ${JSON.stringify(alg ?? 'no algorithm')}: only RS256 and ES256 are believed.`;
  if (typeof kid !== 'string' || kid === '') return `${the} names no key id.`;
  const key = keys.get(kid);
  if (!key) return `${the} is signed with the key \`${kid}\`, which the provider does not list: its node signs in again.`;
  const fits = alg === 'RS256' ? key.asymmetricKeyType === 'rsa' : key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
  if (!fits) return `${the} names the key \`${kid}\`, which is no key for ${alg}.`;
  const ok = verify('sha256', Buffer.from(t.signed), alg === 'RS256' ? key : { key, dsaEncoding: 'ieee-p1363' }, t.signature);
  if (!ok) return `${the}'s signature does not verify under the provider's key \`${kid}\`.`;
  const c = t.claims;
  if (own(c, 'iss') !== entry.issuer) return `${the} comes from ${JSON.stringify(own(c, 'iss'))}, not from the pinned issuer ${entry.issuer}.`;
  const aud = own(c, 'aud');
  const auds = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : [];
  if (!auds.includes(entry.clientId)) return `${the} is not for the client \`${entry.clientId}\`.`;
  const azp = own(c, 'azp');
  if ((auds.length > 1 || azp !== undefined) && azp !== entry.clientId) return `${the} names several clients, or another authorized party, and its \`azp\` is not \`${entry.clientId}\`.`;
  if (typeof own(c, 'sub') !== 'string' || own(c, 'sub') === '') return `${the} names no subject.`;
  if (!num(own(c, 'iat'))) return `${the} has no issue time.`;
  if ((own(c, 'iat') as number) > now / 1000 + SKEW_S) return `${the} was issued more than five minutes ahead of this node's clock.`;
  if (!num(own(c, 'auth_time'))) return `${the} carries no \`auth_time\`: the provider did not sign the person in anew.`;
  return t;
}

/**
 * The person and their groups, from the newest token (D6): the e-mail lower-cased, refused when absent or marked
 * unverified (an absent `email_verified` counts, as in the web chat: Entra sends none); the entry's groups claim
 * as a list of strings, none when absent; a token that says the groups are elsewhere (a groups overage) refused.
 */
export function personOf(claims: Record<string, unknown>, entry: OrgEntry): Pick<Verified, 'person' | 'groups' | 'note'> | { why: string } {
  const email = own(claims, 'email');
  if (typeof email !== 'string' || email === '') return { why: 'The newest token carries no e-mail, which names the person.' };
  const verified = own(claims, 'email_verified');
  if (verified === false || verified === 'false') return { why: 'The newest token marks its e-mail unverified.' };
  const elsewhere = own(claims, '_claim_names');
  if ((isObject(elsewhere) && Object.hasOwn(elsewhere, entry.groupsClaim)) || own(claims, 'hasgroups') === true) {
    return { why: `The token says the person's groups are elsewhere (a groups overage): give the client \`${entry.clientId}\` only the groups assigned to it.` };
  }
  const person = email.toLowerCase();
  const groups = own(claims, entry.groupsClaim);
  if (groups === undefined) return { person, groups: [], note: `The token carries no \`${entry.groupsClaim}\`: ${person} is a member of ${entry.name} in no group.` };
  if (!Array.isArray(groups) || !groups.every((g) => typeof g === 'string')) return { why: `The token's \`${entry.groupsClaim}\` is not a list of groups.` };
  return { person, groups: [...groups] };
}

/**
 * Verify a proof that the node whose signing key is `presenterKey` presents, under the entry this node pinned:
 * both tokens pass `check` and name one subject and one `auth_time`; the first token's `auth_time` is at most five
 * minutes before its `iat` and its `nonce` is the commitment recomputed from the entry's id, `presenterKey` and the
 * proof's salt; the newest token was issued less than `signInHours` before `now` (ms). One sentence on refusal.
 */
export async function verifyProof(raw: unknown, o: { entry: OrgEntry; keys: ProviderKeyMap; presenterKey: string; now: number }): Promise<Verdict> {
  const no = (why: string): Verdict => ({ ok: false, why });
  const proof = parseProof(raw);
  if (!proof) return no('The proof is not one: it is `{"v": 1, "org", "salt", "first", "newest"?}`, the tokens in compact form.');
  const id = await orgId(o.entry);
  if (proof.org !== id) return no(`The proof was made for another organisation than ${o.entry.name}.`);
  const first = check('first', proof.first, o.entry, o.keys, o.now);
  if (typeof first === 'string') return no(first);
  const newest = proof.newest === undefined ? first : check('newest', proof.newest, o.entry, o.keys, o.now);
  if (typeof newest === 'string') return no(newest);
  const [f, n] = [first.claims, newest.claims];
  if (f.sub !== n.sub) return no('The two tokens name different subjects.');
  if (f.auth_time !== n.auth_time) return no('The two tokens name different `auth_time`s: the newest is not a renewal of this sign-in.');
  if ((f.iat as number) - (f.auth_time as number) > SKEW_S) return no('The first token\'s `auth_time` is more than five minutes before its issue time: the provider did not sign the person in anew.');
  if (own(f, 'nonce') !== commitment(id, o.presenterKey, proof.salt)) {
    return no("The first token's `nonce` is not the commitment to this organisation, the presenting node's key and the proof's salt: the sign-in was not made on this node.");
  }
  const until = (n.iat as number) * 1000 + o.entry.signInHours * 3_600_000;
  if (o.now >= until) return no(`The proof ended at ${new Date(until).toISOString()}, ${o.entry.signInHours} hours after its newest token.`);
  const who = personOf(n, o.entry);
  if ('why' in who) return no(who.why);
  return { ok: true, proof: { org: id, ...who, subject: n.sub as string, until } };
}

/** What one ask proves to the node that decides it (D7; the model's `validSignIns` as one ask shows it). */
export interface Proven {
  /** The organisation's name on this node: what its rules call it. */
  org: string;
  /** The ask's node is a member node of the organisation until then (ms). Block 4 keeps that, per node. */
  memberUntil: number;
  /** The ask's person and their groups: for the ask that carried the proof, and no longer. */
  signIn: SignIn;
  note?: string;
}

/** The keys of a pinned provider that a proof's tokens name: `keysOf(fetch, now)` of `keys.ts`, made once per node and held across asks. */
export type KeysOf = (entry: OrgEntry, kids: readonly string[]) => Promise<ProviderKeyMap>;

/**
 * What an ask says about the node it comes from and its person, from the proof it carries and from nothing
 * else: the ask names its organisation by id (`org`), the node looks up the entry it pinned with that id, and
 * verifies the proof under it with the key of the node that presented it. An organisation it holds no pin for
 * proves nothing; neither does an ask without a proof, whatever an earlier one proved.
 */
export async function proven(
  ask: { org: string; proof?: unknown; presenterKey: string },
  node: { pins: readonly OrgEntry[]; keys: KeysOf; now: number },
): Promise<{ ok: true; proven: Proven } | { ok: false; why: string }> {
  const ids = await Promise.all(node.pins.map((e) => orgId(e)));
  const entry = node.pins[ids.indexOf(ask.org)];
  if (!entry) return { ok: false, why: 'This node holds no organisation with that id.' };
  if (ask.proof === undefined) return { ok: false, why: 'The ask carries no proof.' };
  const proof = parseProof(ask.proof);
  let keys: ProviderKeyMap;
  try {
    keys = proof ? await node.keys(entry, keyIds(proof)) : new Map();
  } catch (e) {
    return { ok: false, why: (e as Error).message };
  }
  const v = await verifyProof(ask.proof, { entry, keys, presenterKey: ask.presenterKey, now: node.now });
  if (!v.ok) return v;
  const { person, groups, until, note } = v.proof;
  return { ok: true, proven: { org: entry.name, memberUntil: until, signIn: { person, groups }, ...(note ? { note } : {}) } };
}
