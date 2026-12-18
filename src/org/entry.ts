// An organisation's entry (OpenSpec `organisation-membership`, design D12, D15, D17): the one document that says what
// an organisation is now, and the one validation every entry goes through, whoever handed it over. Pure. Who signed
// it is `admission.ts`'s to check: `parseOrgEntry` reads the fields and the shape of the signature, never whether it
// holds.
//
// An organisation is a key, and its id is that key (D12). The entry says the rest, and each change is the next
// number: its name, the provider its people sign in at, if it has one, and the keys of the nodes it removed. The
// provider's fields come all or none: an organisation without a provider has nodes and no people.
//
// No value may hold a control character: the signature is over the values one per line, and a line break inside one
// would let two different entries read as the same text.
import { KEY_RE } from '../messaging/protocol.js';

/** An organisation's provider, as its entry names it: where people sign in, and how their groups are read. */
export interface OrgProvider {
  /** The provider's issuer, an `https://` address without user, query or fragment, compared as written with every token's `iss`. */
  issuer: string;
  /** The organisation's public client for its nodes, at that provider. */
  clientId: string;
  /** The group of the organisation's operators: one value of the groups claim. */
  operators: string;
  /** The claim of the ID token that lists a person's groups. Default `groups`. */
  groupsClaim: string;
  /** How long a sign-in counts from its newest token's issue time: a whole number of hours, 1 to 24. Default 12. */
  signInHours: number;
}

/** What an organisation's key signs: its name and key, the number of this entry, when it was made, the keys it removed, and its provider's fields, all or none. */
export interface OrgEntry extends Partial<OrgProvider> {
  /** `[a-z0-9-]{1,32}`, and none of the first words of a rule's text form (`RULE_WORDS`). */
  name: string;
  /** The organisation's Ed25519 public key, unpadded base64url: its id. */
  key: string;
  /** 1 for the first entry, one more for each after it: of two valid ones, the higher counts. */
  number: number;
  /** When it was signed (ISO). */
  at: string;
  /** The signing keys of the nodes that were removed. */
  removed: string[];
  /** The signature with `key` over all of the above (`admission.ts`). */
  sig: string;
}
/** An entry that names a provider. */
export type ProvidedEntry = OrgEntry & OrgProvider;

const PROVIDER_REQUIRED = ['issuer', 'clientId', 'operators'] as const;
/** The provider's fields, in the order they are signed and shown. */
export const PROVIDER_FIELDS = [...PROVIDER_REQUIRED, 'groupsClaim', 'signInHours'] as const;
const REQUIRED = ['name', 'key', 'number', 'at', 'removed', 'sig'] as const;
/** The most removed keys one entry names. */
export const REMOVED_MAX = 256;
export const DEFAULT_GROUPS_CLAIM = 'groups';
export const DEFAULT_SIGN_IN_HOURS = 12;
export const ORG_NAME_RE = /^[a-z0-9-]{1,32}$/;

/**
 * The first words of a rule's text form (`session-authority`, `src/rules.ts`), each with what it begins there. An
 * organisation is named `<org>:<e-mail>` and `<org>:group:<name>` in a rule, so a name among these would read
 * as something else.
 */
export const RULE_WORDS: Readonly<Record<string, string>> = {
  slack: '`slack:<id>` names a person of the Slack chat',
  teams: '`teams:<id>` names a person of the Teams chat',
  web: '`web:<id>` names a person of the web chat',
  whatsapp: '`whatsapp:<number>` names a person of the WhatsApp chat',
  'node-chat': '`node-chat:<id>` names a person who writes from another node',
  mcp: "`mcp:<id>` names a person of the node's people's endpoint",
  nodes: "`nodes:<org>` names an organisation's nodes",
  tool: '`tool:<name>` names a tool',
  session: '`session:<id>` names a session',
  project: '`project:<slug>` names a project',
  context: "`context:<org>` names an organisation's context",
  node: '`node:<name>` names a node',
};

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
// What an operator reads before they compare the id: no character that ends a line, moves the cursor or turns the
// direction of the text around it.
const plain = (x: unknown): x is string => typeof x === 'string' && x !== '' && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(x);
const quoted = (x: unknown): string => '`' + (typeof x === 'string' ? x : JSON.stringify(x)) + '`';

const SIG_RE = /^[A-Za-z0-9_-]{86}$/;

/** Whether the entry names a provider: people sign in only then. */
export const hasProvider = (e: OrgEntry): e is ProvidedEntry => e.issuer !== undefined;
/** The provider an entry names, its five fields; none when it names none. */
export const providerOf = (e: OrgEntry): OrgProvider | undefined =>
  hasProvider(e) ? { issuer: e.issuer, clientId: e.clientId, operators: e.operators, groupsClaim: e.groupsClaim, signInHours: e.signInHours } : undefined;

/** What is wrong with `name` as an organisation's name, as a clause that names it; none when it is one. */
export function orgNameError(name: unknown): string | undefined {
  if (typeof name !== 'string' || !ORG_NAME_RE.test(name)) return `the name ${quoted(name)} is not 1 to 32 of a-z, 0-9 and -`;
  if (Object.hasOwn(RULE_WORDS, name)) return `the name \`${name}\` begins a rule's text form, where ${RULE_WORDS[name]}`;
  return undefined;
}

// An issuer that names a user (`https://id.bluefin.example@id.eve.example`) reads as Bluefin's host and is Eve's:
// the very lie that showing the entry at join time is to expose, and one no fetch would even send. One without
// `//` (`https:id.bluefin.example`) is no provider's `iss`. Both are refused here, with the entry's own sentence.
function issuerError(x: unknown): string | undefined {
  const bad = `\`issuer\` must be an https address without user, query or fragment, not ${quoted(x)}`;
  if (!plain(x) || /[?#\s]/.test(x) || !x.startsWith('https://')) return bad;
  try {
    const u = new URL(x);
    return u.protocol === 'https:' && u.username === '' && u.password === '' ? undefined : bad;
  } catch {
    return bad;
  }
}

/**
 * What is wrong with a provider's fields in `raw`, one clause each; none when there are none of them, or all that are
 * needed and good. `aven org provider` reads its flags through this, before anything is signed.
 */
export function providerProblems(raw: Readonly<Record<string, unknown>>): string[] {
  const has = (k: string): boolean => Object.hasOwn(raw, k) && raw[k] !== undefined;
  const problems: string[] = [];
  if (!PROVIDER_FIELDS.some(has)) return problems;
  for (const k of PROVIDER_REQUIRED) if (!has(k)) problems.push(`missing field \`${k}\`: a provider is named with \`issuer\`, \`clientId\` and \`operators\`, or not at all`);
  if (has('issuer')) {
    const e = issuerError(raw.issuer);
    if (e) problems.push(e);
  }
  if (has('clientId') && !plain(raw.clientId)) problems.push('`clientId` must be a non-empty string without control characters');
  if (has('operators') && !plain(raw.operators)) problems.push('`operators` must be one group, a non-empty string without control characters');
  if (has('groupsClaim') && !plain(raw.groupsClaim)) problems.push('`groupsClaim` must be the name of a claim, a non-empty string without control characters');
  const hours = has('signInHours') ? raw.signInHours : DEFAULT_SIGN_IN_HOURS;
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 24) problems.push(`\`signInHours\` must be a whole number from 1 to 24, not ${quoted(hours)}`);
  return problems;
}

/** A provider's fields with the two defaults filled in, from fields `providerProblems` found nothing wrong with; none when `raw` has none. */
export const providerFields = (raw: Readonly<Record<string, unknown>>): OrgProvider | undefined =>
  raw.issuer === undefined ? undefined : {
    issuer: raw.issuer as string,
    clientId: raw.clientId as string,
    operators: raw.operators as string,
    groupsClaim: (raw.groupsClaim as string | undefined) ?? DEFAULT_GROUPS_CLAIM,
    signInHours: (raw.signInHours as number | undefined) ?? DEFAULT_SIGN_IN_HOURS,
  };

/**
 * Validate an entry, whoever handed it over: exactly the fields above, the provider's all or none, its two defaults
 * filled in. Throws one sentence that names every missing, unknown or bad field. The signature is not checked here.
 */
export function parseOrgEntry(raw: unknown): OrgEntry {
  if (!isObject(raw)) throw new Error("The organisation's entry is refused: it is not an object with the fields `name`, `key`, `number`, `at`, `removed` and `sig`.");
  const problems: string[] = [];
  const has = (k: string): boolean => Object.hasOwn(raw, k);
  for (const k of Object.keys(raw)) if (!(REQUIRED as readonly string[]).includes(k) && !(PROVIDER_FIELDS as readonly string[]).includes(k)) problems.push(`unknown field ${quoted(k)}`);
  for (const k of REQUIRED) if (!has(k)) problems.push(`missing field \`${k}\``);
  if (has('name')) {
    const e = orgNameError(raw.name);
    if (e) problems.push(e);
  }
  if (has('key') && !(typeof raw.key === 'string' && KEY_RE.test(raw.key))) problems.push('`key` must be a public key, 43 characters of unpadded base64url');
  if (has('number') && !(Number.isSafeInteger(raw.number) && (raw.number as number) >= 1)) problems.push(`\`number\` must be a whole number from 1, not ${quoted(raw.number)}`);
  if (has('at') && !(plain(raw.at) && !Number.isNaN(Date.parse(raw.at)))) problems.push(`\`at\` must be a time, not ${quoted(raw.at)}`);
  if (has('removed')) {
    const r = raw.removed;
    if (!Array.isArray(r) || !r.every((k) => typeof k === 'string' && KEY_RE.test(k)) || new Set(r).size !== r.length) problems.push('`removed` must be a list of public keys, each once');
    else if (r.length > REMOVED_MAX) problems.push(`\`removed\` names ${r.length} keys, and an entry names at most ${REMOVED_MAX}`);
  }
  if (has('sig') && !(typeof raw.sig === 'string' && SIG_RE.test(raw.sig))) problems.push('`sig` must be a signature, 86 characters of unpadded base64url');
  problems.push(...providerProblems(raw));
  if (problems.length) throw new Error(`The organisation's entry is refused: ${problems.join('; ')}.`);
  return {
    name: raw.name as string,
    key: raw.key as string,
    number: raw.number as number,
    at: raw.at as string,
    ...providerFields(raw),
    removed: [...(raw.removed as string[])],
    sig: raw.sig as string,
  };
}
