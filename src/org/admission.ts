// An organisation's key and what it signs (OpenSpec `organisation-membership`, design D15 to D17). Pure: no file, no
// network, no clock of its own; `node:crypto` only, as the envelopes' seal (`src/messaging/seal.ts`).
//
// An organisation is one Ed25519 key pair, kept on the node that made it (`node.ts`). It signs two things, and
// nothing else decides who is in:
// - an ENTRY says what the organisation is now (`entry.ts`). Every change is the next number, and of two valid ones
//   the higher counts (`takes`), whoever handed it over: a hub, a stranger and a removed node may all carry one;
// - an ADMISSION says that one node is in: the node's name and its signing key. It has no end and no renewal, and is
//   no secret: it names one key, so it is worth nothing to any other node.
// A node is a member node to another when it presented an admission that names both the name its envelope came from
// and the key that signed it, made with the key the other pinned, and the newest entry the other holds does not name
// that key as removed (`isMember`; the model's `accepts`). Comparing the name too means that the organisation, not
// the hub, says which key a node's name has in it. No provider, no hub and no clock take part.
//
// What travels between two operators is text a person can paste: a node's CODE, `<name>.<signing key>`, and the
// TOKEN made from it, which carries the admission with the organisation's entry. Neither is secret, and neither says
// by itself that it was not swapped on its way: the operators compare the key shown at `admit` and the id shown at
// `join` (R1).
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { INSTALLATION_RE, KEY_RE } from '../messaging/protocol.js';
import { parseOrgEntry, PROVIDER_FIELDS, type OrgEntry } from './entry.js';

/** An organisation's key pair: the halves as unpadded base64url, the public one being the organisation's id. */
export interface OrgKey {
  public: string;
  private: string;
}
/** The organisation's word that one node is in. It travels beside the entry of the same key. */
export interface Admission {
  /** The node's name. */
  name: string;
  /** The node's Ed25519 public key. */
  key: string;
  /** When it was signed (ISO). */
  at: string;
  sig: string;
}
/** A node as its code names it. */
export interface NodeCode {
  name: string;
  key: string;
}
/** An entry before it is signed: what the next one says. */
export type Unsigned = Omit<OrgEntry, 'sig'>;

const pub = (x: string): KeyObject => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
const signed = (text: string, k: OrgKey): string =>
  sign(null, Buffer.from(text), createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.public, d: k.private }, format: 'jwk' })).toString('base64url');
const holds = (text: string, sig: string, key: string): boolean => {
  try {
    return verify(null, Buffer.from(text), pub(key), Buffer.from(sig, 'base64url'));
  } catch {
    return false;
  }
};

/** A new organisation's key. */
export function newOrgKey(): OrgKey {
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }) as { x: string; d: string };
  return { public: jwk.x, private: jwk.d };
}

/** What an entry's signature is over: one value per line, the provider's five empty where it names none, then the removed keys. */
const entryText = (e: Unsigned): string =>
  ['coach-aven-org/1', e.key, e.name, e.number, e.at, ...PROVIDER_FIELDS.map((k) => e[k] ?? ''), ...e.removed].join('\n');
/** What an admission's signature is over. */
const admissionText = (org: string, a: Omit<Admission, 'sig'>): string => ['coach-aven-admission/1', org, a.name, a.key, a.at].join('\n');

/** The entry signed with its organisation's key. It goes through `parseOrgEntry`, so that nothing is signed that no node would read. */
export function signEntry(e: Unsigned, k: OrgKey): OrgEntry {
  if (e.key !== k.public) throw new Error(`The entry of ${e.name} names another key than the one that would sign it.`);
  return parseOrgEntry({ ...e, sig: signed(entryText(e), k) });
}
/** Whether the key an entry names signed it. */
export const entryHolds = (e: OrgEntry): boolean => holds(entryText(e), e.sig, e.key);

/** Whether a node that holds `held` takes `offered`: the same organisation's, signed with its key, and newer. */
export const takes = (held: OrgEntry, offered: OrgEntry): boolean =>
  offered.name === held.name && offered.key === held.key && offered.number > held.number && entryHolds(offered);

/** The organisation's admission of one node, made at `at` (ISO). */
export function admission(node: NodeCode, at: string, k: OrgKey): Admission {
  const a = { name: node.name, key: node.key, at };
  return { ...a, sig: signed(admissionText(k.public, a), k) };
}
/** Whether the organisation with the key `org` signed the admission. */
export const admissionHolds = (a: Admission, org: string): boolean => holds(admissionText(org, a), a.sig, org);

/**
 * Whether the sender of an envelope is a member node of the organisation whose entry this node holds: `a` is the
 * admission it presented, `sender` the name the envelope came from and the key that signed it. The model's `accepts`.
 */
export const isMember = (a: Admission, sender: NodeCode, entry: OrgEntry): boolean =>
  a.name === sender.name && a.key === sender.key && !entry.removed.includes(sender.key) && admissionHolds(a, entry.key);

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** An admission from outside, or undefined: its shape only, fields it does not know ignored as in every frame between nodes. */
export function parseAdmission(raw: unknown): Admission | undefined {
  if (!isObject(raw)) return undefined;
  const { name, key, at, sig } = raw;
  return typeof name === 'string' && INSTALLATION_RE.test(name) && typeof key === 'string' && KEY_RE.test(key) &&
    typeof at === 'string' && !Number.isNaN(Date.parse(at)) && typeof sig === 'string' && /^[A-Za-z0-9_-]{86}$/.test(sig)
    ? { name, key, at, sig } : undefined;
}
/** An entry from another node, or undefined where `parseOrgEntry` refuses it. */
export function entryFrom(raw: unknown): OrgEntry | undefined {
  try {
    return parseOrgEntry(raw);
  } catch {
    return undefined;
  }
}

/** A node's code: its name and its signing key. Not a secret. */
export const codeOf = (node: NodeCode): string => `${node.name}.${node.key}`;
/** A code as it was pasted; a sentence when it is none. */
export function parseCode(text: string): NodeCode | { why: string } {
  const t = text.trim();
  const dot = t.lastIndexOf('.');
  const name = t.slice(0, Math.max(dot, 0));
  const key = t.slice(dot + 1);
  return INSTALLATION_RE.test(name) && KEY_RE.test(key) ? { name, key } : { why: "That is not a node's code, which reads `<node name>.<key>`: `aven org join` without an admission prints it on the node that wants in." };
}

/** The most an admission's token may be, pasted: an entry with every removed key it may name is some 12 KiB, a third more in base64url. */
export const TOKEN_MAX = 32 * 1024;
/** The one line an operator carries to the new node: the admission, with the organisation's entry. */
export const tokenOf = (entry: OrgEntry, a: Admission): string => Buffer.from(JSON.stringify({ entry, ...a })).toString('base64url');
/**
 * An admission's token as it was pasted, its white space taken out (a mail breaks a long line): the entry and the
 * admission in it, once both signatures hold under the entry's key. A sentence when it is none. It does not say whose
 * node it is for: `node.ts` compares that.
 */
export function parseToken(text: string): { entry: OrgEntry; admission: Admission } | { why: string } {
  const t = text.replace(/\s+/g, '');
  const no = (why: string): { why: string } => ({ why });
  if (t === '' || t.length > TOKEN_MAX || !/^[A-Za-z0-9_-]+=*$/.test(t)) return no('That is not an admission: `aven org admit` prints one line of letters, digits, `-` and `_`.');
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(t, 'base64url').toString('utf8'));
  } catch {
    return no('That is not a whole admission: it does not read as one. Copy the line again, from its first character to its last.');
  }
  const a = parseAdmission(raw);
  if (!a || !isObject(raw)) return no('That is not an admission: it names no node.');
  let entry: OrgEntry;
  try {
    entry = parseOrgEntry(raw.entry);
  } catch (e) {
    return no(`The admission is refused. ${(e as Error).message}`);
  }
  if (!entryHolds(entry)) return no(`The admission is refused: the entry of ${entry.name} in it is not signed with that organisation's key.`);
  if (!admissionHolds(a, entry.key)) return no(`The admission is refused: it is not signed with the key of ${entry.name}.`);
  return { entry, admission: a };
}

// A separate signature domain keeps the original entry and admission readable by older members.
export const signOwners = (body: string, key: OrgKey): string => signed('coach-aven-owners/1\n' + body, key);
export const verifyOwners = (body: string, sig: string, key: string): boolean => holds('coach-aven-owners/1\n' + body, sig, key);
