// An organisation's entry and its id (OpenSpec `organisation-membership`, design D3, D12): the six values that
// name an organisation's identity provider, whether a hub's directory serves them or the organisation's own file
// gives them, and the one validation both go through. Pure, and it imports nothing at all, `node:` least of all:
// the hub (a Cloudflare Worker) parses the entries of its `HUB_CONFIG` with this file, as it shares
// `src/messaging/protocol.ts`. The id is hashed through the global `crypto.subtle`, which Node and the Worker
// both have.
//
// The id is the organisation (D12). Nodes name an organisation by it between them, and every sign-in's `nonce`
// commits to it (`proof.ts`), so two nodes are in one organisation exactly when they pinned the same six values:
// a directory that changes any one of them, the operators group or the groups claim included, makes a node that
// meets nobody rather than one that reads another claim for Bluefin's people. That is also why a value may hold
// no control character: the id hashes the values one per line, and a line break inside one would let two
// different entries hash the same text.

/** An organisation's entry: its name, its provider's issuer and client id, its operators group, the claim that carries a person's groups, and how long a sign-in counts. */
export interface OrgEntry {
  /** `[a-z0-9-]{1,32}`, and none of the first words of a rule's text form (`RULE_WORDS`). */
  name: string;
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

/** The fields an entry may have, in the order the id hashes them. */
const FIELDS = ['name', 'issuer', 'clientId', 'operators', 'groupsClaim', 'signInHours'] as const;
const REQUIRED: readonly string[] = ['name', 'issuer', 'clientId', 'operators'];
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
  mcp: "`mcp:<id>` names a person of the node's people's endpoint",
  nodes: "`nodes:<org>` names an organisation's nodes",
  tool: '`tool:<name>` names a tool',
  session: '`session:<id>` names a session',
  project: '`project:<slug>` names a project',
  context: "`context:<org>` names an organisation's context",
  node: '`node:<name>` names a node',
};

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
// eslint-disable-next-line no-control-regex
const plain = (x: unknown): x is string => typeof x === 'string' && x !== '' && !/[\u0000-\u001f\u007f]/.test(x);
const quoted = (x: unknown): string => '`' + (typeof x === 'string' ? x : JSON.stringify(x)) + '`';

/** What is wrong with `name` as an organisation's name, as a clause that names it; none when it is one. */
export function orgNameError(name: unknown): string | undefined {
  if (typeof name !== 'string' || !ORG_NAME_RE.test(name)) return `the name ${quoted(name)} is not 1 to 32 of a-z, 0-9 and -`;
  if (Object.hasOwn(RULE_WORDS, name)) return `the name \`${name}\` begins a rule's text form, where ${RULE_WORDS[name]}`;
  return undefined;
}

// An issuer that names a user (`https://id.bluefin.example@id.eve.example`) reads as Bluefin's host and is Eve's:
// the very lie that showing the entry at join time is to expose (R1), and one no fetch would even send. One without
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
 * Validate an entry, from a hub's directory, a hub's configuration or a file: exactly the six fields, the two
 * defaults filled in. Throws one sentence that names every missing, unknown or bad field.
 */
export function parseOrgEntry(raw: unknown): OrgEntry {
  if (!isObject(raw)) throw new Error("The organisation's entry is refused: it is not an object with the fields `name`, `issuer`, `clientId` and `operators`.");
  const problems: string[] = [];
  for (const k of Object.keys(raw)) if (!(FIELDS as readonly string[]).includes(k)) problems.push(`unknown field ${quoted(k)}`);
  for (const k of REQUIRED) if (!Object.hasOwn(raw, k)) problems.push(`missing field \`${k}\``);
  const has = (k: string): boolean => Object.hasOwn(raw, k);
  if (has('name')) {
    const e = orgNameError(raw.name);
    if (e) problems.push(e);
  }
  if (has('issuer')) {
    const e = issuerError(raw.issuer);
    if (e) problems.push(e);
  }
  if (has('clientId') && !plain(raw.clientId)) problems.push('`clientId` must be a non-empty string without control characters');
  if (has('operators') && !plain(raw.operators)) problems.push('`operators` must be one group, a non-empty string without control characters');
  if (has('groupsClaim') && !plain(raw.groupsClaim)) problems.push('`groupsClaim` must be the name of a claim, a non-empty string without control characters');
  const hours = has('signInHours') ? raw.signInHours : DEFAULT_SIGN_IN_HOURS;
  if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 24) problems.push(`\`signInHours\` must be a whole number from 1 to 24, not ${quoted(hours)}`);
  if (problems.length) throw new Error(`The organisation's entry is refused: ${problems.join('; ')}.`);
  return {
    name: raw.name as string,
    issuer: raw.issuer as string,
    clientId: raw.clientId as string,
    operators: raw.operators as string,
    groupsClaim: (raw.groupsClaim as string | undefined) ?? DEFAULT_GROUPS_CLAIM,
    signInHours: hours as number,
  };
}

/** The text the id hashes: the line `coach-aven-org/1`, then the six values in `FIELDS` order, one per line. */
const orgIdText = (e: OrgEntry): string => ['coach-aven-org/1', ...FIELDS.map((k) => String(e[k]))].join('\n');

/** The organisation's id: the unpadded base64url SHA-256 of its whole entry, defaults filled in (D12). */
export async function orgId(e: OrgEntry): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(orgIdText(e))));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
