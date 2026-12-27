// A sign-in's proof and its verification (OpenSpec `organisation-membership`, design D1, D2, D2a, D6, D7). Pure:
// no file, no network, no clock of its own; the provider's keys and the time are given (`keys.ts` reads the keys).
//
// A proof is the provider's own ID tokens, bound to the key of the node that made the sign-in by their `nonce`:
// the node draws 32 random bytes, `salt`, and asks the provider to sign `commitment(org, signingKey, salt)`. `org`
// is the organisation's id, its key (`entry.ts`), so a proof made for one organisation is worthless in another, even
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
// refreshed token's `auth_time` is the original authentication's). A provider that sends no `auth_time` gives a
// sign-in all the same, and one that is not renewed: nothing would tie a second token to the first.
//
// What a verified proof says: who its person is, in which groups, for the ask that carried it. It never says that
// the node is a member node: the organisation's admission does (`admission.ts`). Nobody keeps what it says, so a
// person who signed out, or whose node stopped sending their proof, is nobody at once.
import { createHash, verify, type KeyObject } from 'node:crypto';
import type { SignIn } from '../rules.js';
export type { SignIn };
import { hasProvider, type OrgEntry, type ProvidedEntry } from './entry.js';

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
  /** Whether a renewed token could be tied to this sign-in: its first token names its `auth_time`. */
  renewable: boolean;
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

/** Why nobody is signed in where an entry names no provider. */
export const noProvider = (org: string): string => `${org} names no identity provider, so nobody signs in there: its rules name its nodes (\`nodes:${org}\`).`;

const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * One token: signed with RS256 or ES256 under the provider's key named by its `kid` (the key's type must be the
 * algorithm's; `none` and the shared-secret algorithms are refused), issued by the pinned issuer exactly, for the
 * entry's client, with a subject, an `iat` no more than five minutes ahead, and an `auth_time` that is a time where
 * there is one. A sentence on refusal.
 */
function check(which: 'first' | 'newest', jws: string, entry: ProvidedEntry, keys: ProviderKeyMap, now: number): Token | string {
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
  if (own(c, 'auth_time') !== undefined && !num(own(c, 'auth_time'))) return `${the} carries an \`auth_time\` that is no time.`;
  return t;
}

/**
 * The person and their groups, from the newest token (D6): the e-mail lower-cased, refused when absent or marked
 * unverified (an absent `email_verified` counts, as in the web chat: Entra sends none); the entry's groups claim
 * as a list of strings, none when absent; a token that says the groups are elsewhere (a groups overage) refused.
 */
export function personOf(claims: Record<string, unknown>, entry: ProvidedEntry): Pick<Verified, 'person' | 'groups' | 'note'> | { why: string } {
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
 * Verify a proof that the node whose signing key is `presenterKey` presents, under the entry this node holds: both
 * tokens pass `check` and name one subject; the first token's `auth_time`, where it names one, is at most five minutes
 * before its `iat`, and a renewed token counts only where both name the same one; the first's `nonce` is the
 * commitment recomputed from the organisation's id, `presenterKey` and the proof's salt; the newest token was issued
 * less than `signInHours` before `now` (ms). One sentence on refusal.
 */
export function verifyProof(raw: unknown, o: { entry: OrgEntry; keys: ProviderKeyMap; presenterKey: string; now: number }): Verdict {
  const no = (why: string): Verdict => ({ ok: false, why });
  const proof = parseProof(raw);
  if (!proof) return no('The proof is not one: it is `{"v": 1, "org", "salt", "first", "newest"?}`, the tokens in compact form.');
  const { entry } = o;
  const id = entry.key;
  if (proof.org !== id) return no(`The proof was made for another organisation than ${entry.name}.`);
  if (!hasProvider(entry)) return no(noProvider(entry.name));
  const first = check('first', proof.first, entry, o.keys, o.now);
  if (typeof first === 'string') return no(first);
  const newest = proof.newest === undefined ? first : check('newest', proof.newest, entry, o.keys, o.now);
  if (typeof newest === 'string') return no(newest);
  const [f, n] = [first.claims, newest.claims];
  const at = own(f, 'auth_time') as number | undefined;
  if (f.sub !== n.sub) return no('The two tokens name different subjects.');
  if (proof.newest !== undefined && at === undefined) return no('The first token carries no `auth_time`, so nothing ties the newest to it: such a sign-in is not renewed.');
  if (at !== own(n, 'auth_time')) return no('The two tokens name different `auth_time`s: the newest is not a renewal of this sign-in.');
  if (at !== undefined && (f.iat as number) - at > SKEW_S) return no('The first token\'s `auth_time` is more than five minutes before its issue time: the provider did not sign the person in anew.');
  if (own(f, 'nonce') !== commitment(id, o.presenterKey, proof.salt)) {
    return no("The first token's `nonce` is not the commitment to this organisation, the presenting node's key and the proof's salt: the sign-in was not made on this node.");
  }
  const until = (n.iat as number) * 1000 + entry.signInHours * 3_600_000;
  if (o.now >= until) return no(`The proof ended at ${new Date(until).toISOString()}, ${entry.signInHours} hours after its newest token.`);
  const who = personOf(n, entry);
  if ('why' in who) return no(who.why);
  return { ok: true, proof: { org: id, ...who, subject: n.sub as string, until, renewable: at !== undefined } };
}
/** What one ask proves to the node that decides it: the organisation it is made in, and its person, where it carries a proof that verifies (the model's `validSignIns` as one ask shows it). */
export interface Proven {
  /** Distinct from a provider proof. Only a personal web operation may use this evidence. */
  webOwner?: import('./owner.js').Owner;
  /** The organisation's name on this node: what its rules call it. */
  org: string;
  /** The ask's person and their groups: for the ask that carried the proof, and no longer. Absent: the ask proves nobody. */
  signIn?: SignIn;
  note?: string;
}

/** The keys of a provider that a proof's tokens name: `keysOf(fetch, now)` of `keys.ts`, made once per node and held across asks. */
export type KeysOf = (entry: ProvidedEntry, kids: readonly string[]) => Promise<ProviderKeyMap>;

/**
 * Whom the proof an ask carries names, under the entry this node holds of the ask's organisation, with the key of
 * the node that presented it. A sentence why it names nobody: the entry names no provider, or the proof does not
 * verify. Whether that node is a member node is not asked here.
 */
export async function personBy(
  proof: unknown,
  node: { entry: OrgEntry; presenterKey: string; keys: KeysOf; now: number },
): Promise<{ ok: true; signIn: SignIn; note?: string } | { ok: false; why: string }> {
  const { entry } = node;
  if (!hasProvider(entry)) return { ok: false, why: noProvider(entry.name) };
  const p = parseProof(proof);
  let keys: ProviderKeyMap;
  try {
    keys = p ? await node.keys(entry, keyIds(p)) : new Map();
  } catch (e) {
    return { ok: false, why: (e as Error).message };
  }
  const v = verifyProof(proof, { entry, keys, presenterKey: node.presenterKey, now: node.now });
  if (!v.ok) return v;
  const { person, groups, note } = v.proof;
  return { ok: true, signIn: { person, groups }, ...(note ? { note } : {}) };
}
