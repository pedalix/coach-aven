// The messaging wire format (OpenSpec `agent-messaging`, design D2, D4, D5, D14; `hub-open-network`,
// design N2, N3, N5; `node-login`, design D5, D9): frames between a bot and the hub, the message a bot
// works with, the envelope on the wire and what it seals, addresses, domains, the accept-pattern matcher,
// and an ask between nodes of an organisation. Pure, and it imports nothing from `node:` (imports.test.ts):
// the hub (a Worker) shares it.
//
// Two shapes of one message:
// - inside an installation, an `Envelope`: `<installation>/<agent>` addresses, method and task in clear.
//   The local transport carries it as it is; it never leaves the bot process.
// - between installations, a `WireEnvelope`: only the version, the id and the two installations in clear;
//   the agents, the method, the task and the payload travel sealed (`Sealed`, seal.ts). The hub routes
//   installations and learns nothing about agents (N5).
//
// Versions (D5, N8): within one version every change to frames and payload is additive — parsers copy
// the fields they know and ignore the rest — and an envelope or `auth` of another version is refused
// (`unsupported version`, both versions named), never guessed at. Version 2 replaced version 1 without
// a compatibility layer: only the operator's canary installations ever spoke version 1.
import { isId } from './a2a.js';

export const PROTOCOL_VERSION = 2;
/** The context string of every signature and key derivation. */
export const SIG_CONTEXT = 'coach-aven-hub/2';
/**
 * An installation name: unique on its hub, first come first served (N1); also a path and key segment
 * once validated (design D10). `@` and `.` stay out of it: `<name>@<host>` is kept for addresses on
 * other hubs (federation, not built).
 */
export const INSTALLATION_RE = /^[a-z0-9-]{1,32}$/;
/**
 * A public key as `orch hub keygen` prints it: 32 raw bytes, base64url without padding, in its one
 * canonical spelling — the 43rd character carries 4 bits and 2 zero bits, so only 16 letters may end it.
 * A lenient decoder reads the other 48 endings as the same bytes: compared as strings, one key would then
 * pass as several (and hold several names on a hub).
 */
export const KEY_RE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
/** An agent name: a project slug. */
export const AGENT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** A tenant's domain tag: the first 8 hex of the SHA-256 of its tenant id (design D14). */
const DOMAIN_RE = /^([a-z0-9-]{1,32})(?:~([0-9a-f]{8}))?$/;

/**
 * `do` and `done` (OpenSpec `node-login`, design D9) carry an ask between nodes of an organisation that is
 * no agent message, and its answer. Added within version 2: an earlier release drops them as any method it
 * does not know, and is never sent them, since only a release that lists itself can be a member node.
 */
export const METHODS = ['ask', 'answer', 'cancel', 'agents', 'cards', 'do', 'done'] as const;
export type Method = (typeof METHODS)[number];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === 'string';
const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every(str);
const nat = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;

// ── addresses ────────────────────────────────────────────────────────────────────────────────────
export interface Address {
  installation: string;
  agent: string;
}
export const formatAddress = (a: Address): string => `${a.installation}/${a.agent}`;

/** Strict `<installation>/<agent>`. */
export function parseAddress(s: unknown): Address | undefined {
  if (!str(s)) return undefined;
  const i = s.indexOf('/');
  if (i < 0) return undefined;
  const installation = s.slice(0, i);
  const agent = s.slice(i + 1);
  return INSTALLATION_RE.test(installation) && AGENT_RE.test(agent) ? { installation, agent } : undefined;
}

/** A target as an agent writes it: `<installation>/<agent>`, or a bare `<agent>` of the own installation. */
export function parseTarget(s: unknown, ownInstallation: string): Address | undefined {
  if (!str(s)) return undefined;
  const t = s.trim();
  return t.includes('/') ? parseAddress(t) : AGENT_RE.test(t) ? { installation: ownInstallation, agent: t } : undefined;
}

/**
 * Whether a target or an installation names another hub: `<name>@<host>` before the first `/`. Kept for
 * federation and refused for now, with its own reason rather than "not a target" (`hub-open-network`).
 */
export const isOtherHub = (s: unknown): boolean => str(s) && s.trim().split('/')[0]!.includes('@');

// ── domains (D14) ────────────────────────────────────────────────────────────────────────────────
export const isDomain = (s: unknown): s is string => str(s) && DOMAIN_RE.test(s);
/** The installation a domain belongs to: `bluefin` and `bluefin~1a2b3c4d` both belong to `bluefin`. */
export const domainInstallation = (d: string): string | undefined => DOMAIN_RE.exec(d)?.[1];
/** A remote sender's domain must name its authenticated installation (D14, "Domain claims"). */
export const domainClaimOk = (domain: string, installation: string): boolean => domainInstallation(domain) === installation;

// ── who may ask (D2) ─────────────────────────────────────────────────────────────────────────────
/**
 * Whether an agent's accept list admits a sender. Absent or empty: nobody. A pattern is
 * `<installation>/<agent>`, a bare `<agent>` of the own installation, or `*` — every agent of the
 * accepting agent's OWN domain. No pattern covers a whole other domain.
 */
export function accepts(
  patterns: readonly string[] | undefined,
  sender: Address,
  o: { ownInstallation: string; ownDomain: string; senderDomain: string },
): boolean {
  for (const p of patterns ?? []) {
    if (p === '*') {
      if (o.senderDomain === o.ownDomain) return true;
      continue;
    }
    const a = parseTarget(p, o.ownInstallation);
    if (a && a.installation === sender.installation && a.agent === sender.agent) return true;
  }
  return false;
}

// ── people who may ask (OpenSpec `agent-mcp-endpoint`, design D2, D3) ────────────────────────────
// A person reaches an agent through the installation's MCP endpoint, named by its gateway: an e-mail
// address and the groups the identity provider put them in. An accept list admits a person only by
// `user:<e-mail>` or `group:<name>` — never by `*` or an agent entry, so a project that accepts "every
// agent of my domain" is not opened to people by an upgrade. Compared case-insensitively.
export interface Person {
  email: string;
  groups: readonly string[];
}
export const USER_PREFIX = 'user:';
export const GROUP_PREFIX = 'group:';
const EMAIL_RE = /^[^\s@,:/]{1,64}@[^\s@,:/]{1,255}$/;
const GROUP_RE = /^[^\s,/:][^,/:]{0,126}$/;
/** An e-mail address as the gateway sends it, lower-cased; undefined when it is not one. */
export function parseEmail(s: unknown): string | undefined {
  if (!str(s)) return undefined;
  const e = s.trim().toLowerCase();
  return EMAIL_RE.test(e) ? e : undefined;
}
/** A group name as written in a header or an entry, lower-cased; undefined when it is empty or carries a separator. */
export function parseGroup(s: unknown): string | undefined {
  if (!str(s)) return undefined;
  const g = s.trim();
  return GROUP_RE.test(g) ? g.toLowerCase() : undefined;
}
/** `user:<e-mail>` / `group:<name>` as an accept entry; undefined for every other entry (agents, `*`, malformed). */
export function parsePersonPattern(p: unknown): { user: string } | { group: string } | undefined {
  if (!str(p)) return undefined;
  if (p.startsWith(USER_PREFIX)) {
    const user = parseEmail(p.slice(USER_PREFIX.length));
    return user ? { user } : undefined;
  }
  if (p.startsWith(GROUP_PREFIX)) {
    const group = parseGroup(p.slice(GROUP_PREFIX.length));
    return group ? { group } : undefined;
  }
  return undefined;
}
/** A person as a task's sender: `user:<e-mail>`. It never parses as an address, so nothing can post to it. */
export const personSender = (email: string): string => `${USER_PREFIX}${email}`;
/** The e-mail of a sender that is a person; undefined for an agent's address. */
export const senderPerson = (from: string): string | undefined => (from.startsWith(USER_PREFIX) ? parseEmail(from.slice(USER_PREFIX.length)) : undefined);
/** Whether an agent's accept list admits a person: by their address or by one of their groups. */
export function acceptsPerson(patterns: readonly string[] | undefined, person: Person): boolean {
  const email = parseEmail(person.email);
  if (!email) return false;
  const groups = new Set(person.groups.map((g) => parseGroup(g)).filter((g): g is string => !!g));
  for (const p of patterns ?? []) {
    const e = parsePersonPattern(p);
    if (!e) continue;
    if ('user' in e ? e.user === email : groups.has(e.group)) return true;
  }
  return false;
}

// ── the message, the wire envelope and what it seals (D5, N5) ────────────────────────────────────
export interface EnvelopeHeader {
  v: number;
  id: string;
  /** `<installation>/<agent>`; between installations, the installation is the one the hub authenticated. */
  from: string;
  to: string;
  method: Method;
  task: string;
}
/** A message as the bot handles it: in clear, inside one installation only (see the top of this file). */
export type Envelope = EnvelopeHeader;

/**
 * An envelope between installations (N5): installation names in clear, everything else in `ct`.
 * `eph` (X25519, b64url), `ct` (iv | ciphertext | tag, b64url), `sig` (Ed25519, b64url).
 */
export interface WireEnvelope {
  v: number;
  id: string;
  /** The sending installation; the hub overwrites it with the authenticated one. */
  from: string;
  to: string;
  eph: string;
  ct: string;
  sig: string;
}
export type WireHeader = Pick<WireEnvelope, 'v' | 'id' | 'from' | 'to'>;
/** A conversation's marks: each other domain whose data reached it → the domains that already have that data (D14). */
export type Marks = Record<string, string[]>;
export interface Payload {
  /** The A2A message (ask) or status (answer); parsed by the method's handler. */
  message?: unknown;
  domain: string;
  toDomain?: string;
  marks: Marks;
  depth: number;
  /** On a terminal status: what the answering turns cost. */
  cost?: number;
  /**
   * On a task's first message only: the skill it asks for (agent-skills), one of the ids the target's card
   * offers. Additive within version 2: an older release ignores it and runs a general request. Parsed as
   * any string (capped): the receiver validates it, and answers a bad one `rejected: unknown skill`.
   */
  skill?: string;
  // Between nodes of an organisation (OpenSpec `node-login`, design D7, D9), on every envelope there, agent
  // messages included; never on one between installations paired outside an organisation, which therefore
  // seals byte for byte as before. Each is checked for its shape only: whether the sender is a member node
  // and the ask is allowed is the receiver's order (`link.ts`), not the wire's.
  /** The organisation's id (OpenSpec `organisation`), in place of its name. */
  org?: string;
  /** The sending node's X25519 public key: a member node's changes only in an envelope signed with the key it showed first. */
  box?: string;
  /** The proof that the ask's person signed in on the sending node, where they did; opaque here, verified by the receiver under the organisation's entry. */
  proof?: Record<string, unknown>;
  /** On an introduction and its answer: the sending node's admission (`src/org/admission.ts`); opaque here. */
  admission?: Record<string, unknown>;
  /** On an introduction, its answer, and a refusal `not a member`: the organisation's newest entry the sender holds; opaque here. */
  entry?: Record<string, unknown>;
  owners?: unknown;
  /** The kernel's ask (`src/rules.ts` `Ask`); its id is the envelope's, which the signature covers. */
  ask?: WireAsk;
}

// ── an ask between nodes (OpenSpec `node-login`, design D9, D12) ────────────────────────────────
/**
 * An organisation's id: its public key (OpenSpec `organisation`), in the canonical spelling `KEY_RE` holds
 * keys to. One id, one spelling: the hub files listings under it as a string.
 */
export const isOrgId = (s: unknown): s is string => str(s) && KEY_RE.test(s);
/** The kernel's verbs (`src/rules.ts` `VERBS`, which imports nothing a sibling may): protocol.test.ts holds the two lists equal. */
export const ACTS = ['call', 'see', 'change', 'open', 'watch', 'write', 'approve'] as const;
export type Act = (typeof ACTS)[number];
/** The kinds of thing (`src/rules.ts` `KINDS`): protocol.test.ts holds the two lists equal. */
export const THING_KINDS = ['tool', 'session', 'project', 'context', 'node'] as const;
export type ThingKind = (typeof THING_KINDS)[number];
/** A thing of another node: `src/rules.ts`'s `Thing` with its node named, `name` empty for the whole node. */
export interface NodeThing {
  kind: ThingKind;
  name: string;
  node: string;
}
const THING_MAX = 512;
/**
 * A thing of another node in block 3's text form (`src/rules.ts`): `<kind>:<node>/<name>`, or `node:<node>`
 * for the whole node. The node is an installation name, so `<name>@<host>` (another hub) stays refused, as
 * in a target; a thing without a node is no thing of another node.
 */
export function parseNodeThing(s: unknown): NodeThing | undefined {
  if (!str(s) || s.length > THING_MAX || /\s/.test(s)) return undefined;
  const colon = s.indexOf(':');
  const kind = THING_KINDS.find((k) => k === s.slice(0, colon));
  if (colon < 0 || kind === undefined) return undefined;
  const rest = s.slice(colon + 1);
  if (kind === 'node') return INSTALLATION_RE.test(rest) ? { kind, name: '', node: rest } : undefined;
  const slash = rest.indexOf('/');
  const node = rest.slice(0, slash);
  const name = rest.slice(slash + 1);
  return slash > 0 && INSTALLATION_RE.test(node) && name !== '' ? { kind, name, node } : undefined;
}
export const formatNodeThing = (t: NodeThing): string => (t.kind === 'node' ? `node:${t.node}` : `${t.kind}:${t.node}/${t.name}`);

/**
 * What a change asks for (`src/rules.ts` `Edit`), in the text the receiver's rules read: a rule as
 * `<who> <verb> <what>` with its end in milliseconds (exact, where the text form's `until` is a wall-clock
 * minute in a zone), a tool as `tool:[<node>/]<name>`.
 */
export type WireEdit =
  | { allow: { rule: string; until?: number } }
  | { revoke: { rule: string; until?: number } }
  | { addTool: string }
  | { removeTool: string }
  | { undoLast: true };
/** The kernel's ask on the wire (D9): the model's `Ask`, field for field, its id, sender and organisation in the envelope. */
export interface WireAsk {
  /** Milliseconds since the epoch; the receiver's clock alone judges it. */
  deadline: number;
  /** For whom: a session's owner, or the person asking; none for nobody (a routine's session). */
  person?: string;
  /** The session that asks: its conversation key and project as its node says, and that node when it is not the sender. */
  session?: { id: string; project: string; node?: string };
  act: Act;
  /** The thing, on the receiving node: `<kind>:<node>/<name>` (`parseNodeThing`). */
  on: string;
  edit?: WireEdit;
  /** What the verb needs beyond its thing: a call's function and arguments, a write's text, a watch's position. */
  input?: unknown;
  /** For the record: who spoke in the session, and who approved a risky call. */
  speaker?: string;
  approver?: string;
}
/** A person as a node names them (an e-mail, a chat identity): one word, capped. */
const PERSON_RE = /^\S{1,320}$/;
const SESSION_ID_RE = /^\S{1,256}$/;
const RULE_RE = /^\S+ \S+ \S+$/;
const TOOL_RE = /^tool:\S+$/;
const end = (x: unknown): x is number | undefined => x === undefined || nat(x);

/** Exactly one of the five edits; anything else refused. */
function parseEdit(x: unknown): WireEdit | undefined {
  if (!obj(x) || Object.keys(x).length !== 1) return undefined;
  const a = x as Any;
  if (a.undoLast !== undefined) return a.undoLast === true ? { undoLast: true } : undefined;
  if (a.addTool !== undefined || a.removeTool !== undefined) {
    const tool: unknown = a.addTool ?? a.removeTool;
    if (!str(tool) || tool.length > THING_MAX || !TOOL_RE.test(tool)) return undefined;
    return a.addTool !== undefined ? { addTool: tool } : { removeTool: tool };
  }
  const r: unknown = a.allow ?? a.revoke;
  if (!obj(r)) return undefined;
  const { rule, until } = r as Any;
  if (!str(rule) || rule.length > 1024 || !RULE_RE.test(rule) || !end(until)) return undefined;
  const parsed = { rule, ...(until !== undefined ? { until: until as number } : {}) };
  return a.allow !== undefined ? { allow: parsed } : { revoke: parsed };
}

function parseWireAsk(x: unknown): WireAsk | undefined {
  if (!obj(x)) return undefined;
  const a = x as Any;
  if (!nat(a.deadline) || !(ACTS as readonly string[]).includes(a.act) || !parseNodeThing(a.on)) return undefined;
  for (const k of ['person', 'speaker', 'approver'] as const) if (a[k] !== undefined && !(str(a[k]) && PERSON_RE.test(a[k]))) return undefined;
  const s: Any = a.session;
  const session = s === undefined || (obj(s) && str(s.id) && SESSION_ID_RE.test(s.id) && str(s.project) && AGENT_RE.test(s.project));
  if (!session || (s?.node !== undefined && !(str(s.node) && INSTALLATION_RE.test(s.node)))) return undefined;
  const edit = a.edit === undefined ? undefined : parseEdit(a.edit);
  if (a.edit !== undefined && !edit) return undefined;
  return {
    deadline: a.deadline,
    ...(a.person !== undefined ? { person: a.person } : {}),
    ...(s !== undefined ? { session: { id: s.id, project: s.project, ...(s.node !== undefined ? { node: s.node } : {}) } } : {}),
    act: a.act,
    on: a.on,
    ...(edit ? { edit } : {}),
    ...(a.input !== undefined ? { input: a.input } : {}),
    ...(a.speaker !== undefined ? { speaker: a.speaker } : {}),
    ...(a.approver !== undefined ? { approver: a.approver } : {}),
  };
}

export type ParsedWire =
  | { ok: true; env: WireEnvelope }
  | { ok: false; reason: 'malformed' }
  | { ok: false; reason: 'unsupported version'; theirs: unknown; ours: number };

/** An envelope from the wire: the hub routes on it, the receiver opens it. Only the known fields are kept. */
export function parseWireEnvelope(x: unknown): ParsedWire {
  if (!obj(x)) return { ok: false, reason: 'malformed' };
  const a = x as Any;
  if (a.v !== PROTOCOL_VERSION) return typeof a.v === 'number' ? { ok: false, reason: 'unsupported version', theirs: a.v, ours: PROTOCOL_VERSION } : { ok: false, reason: 'malformed' };
  if (!isId(a.id) || !str(a.from) || !INSTALLATION_RE.test(a.from) || !str(a.to) || !INSTALLATION_RE.test(a.to)) return { ok: false, reason: 'malformed' };
  if (!str(a.eph) || !str(a.ct) || !str(a.sig)) return { ok: false, reason: 'malformed' };
  return { ok: true, env: { v: a.v, id: a.id, from: a.from, to: a.to, eph: a.eph, ct: a.ct, sig: a.sig } };
}

/** What a wire envelope seals besides the payload (N5): the agents, the method and the task. */
export interface Sealed {
  /** The sending agent: an agent of the envelope's `from` installation. */
  from: string;
  to: string;
  method: Method;
  task: string;
  payload: Payload;
}

/** The sealed half of a message, ready for seal.ts. */
export const sealedOf = (env: Envelope, payload: Payload): Sealed => ({
  from: parseAddress(env.from)!.agent,
  to: parseAddress(env.to)!.agent,
  method: env.method,
  task: env.task,
  payload,
});
/** The clear half of a message: the installations only. */
export const wireHeaderOf = (env: Envelope): WireHeader => ({ v: env.v, id: env.id, from: parseAddress(env.from)!.installation, to: parseAddress(env.to)!.installation });
/** A delivered envelope and its opened content, joined back into the message the bot handles. */
export const joinEnvelope = (w: WireHeader, s: Sealed): Envelope => ({ v: w.v, id: w.id, from: `${w.from}/${s.from}`, to: `${w.to}/${s.to}`, method: s.method, task: s.task });

/** What an opened envelope sealed, or undefined (malformed: dropped as unexpected). Unknown payload fields are ignored. */
export function parseSealed(x: unknown): Sealed | undefined {
  if (!obj(x)) return undefined;
  const a = x as Any;
  if (!str(a.from) || !AGENT_RE.test(a.from) || !str(a.to) || !AGENT_RE.test(a.to)) return undefined;
  if (!(METHODS as readonly string[]).includes(a.method) || !isId(a.task)) return undefined;
  const payload = parsePayload(a.payload);
  return payload ? { from: a.from, to: a.to, method: a.method, task: a.task, payload } : undefined;
}

export function parsePayload(x: unknown): Payload | undefined {
  if (!obj(x)) return undefined;
  const a = x as Any;
  if (!isDomain(a.domain) || !nat(a.depth) || !obj(a.marks)) return undefined;
  if (a.toDomain !== undefined && !isDomain(a.toDomain)) return undefined;
  if (a.cost !== undefined && (typeof a.cost !== 'number' || !(a.cost >= 0))) return undefined;
  const marks: Marks = {};
  for (const [d, holders] of Object.entries(a.marks)) {
    if (!isDomain(d) || !strings(holders) || !holders.every(isDomain)) return undefined;
    marks[d] = [...holders];
  }
  if (a.org !== undefined && !isOrgId(a.org)) return undefined;
  if (a.box !== undefined && !(str(a.box) && KEY_RE.test(a.box))) return undefined;
  if ([a.proof, a.admission, a.entry].some((x) => x !== undefined && !obj(x))) return undefined;
  const ask = a.ask === undefined ? undefined : parseWireAsk(a.ask);
  if (a.ask !== undefined && !ask) return undefined;
  return {
    ...(a.message !== undefined ? { message: a.message } : {}),
    domain: a.domain,
    ...(a.toDomain !== undefined ? { toDomain: a.toDomain } : {}),
    marks,
    depth: a.depth,
    ...(a.cost !== undefined ? { cost: a.cost } : {}),
    // Kept even when malformed (a non-string, a bad id): the receiver answers `rejected: unknown skill`
    // rather than dropping the whole message, so the asker is told at once.
    ...(a.skill !== undefined ? { skill: (typeof a.skill === 'string' ? a.skill : JSON.stringify(a.skill) ?? '').slice(0, SKILL_ID_KEEP) } : {}),
    // Only when present: an envelope in no organisation parses, and seals again, exactly as before.
    ...(a.org !== undefined ? { org: a.org } : {}),
    ...(a.box !== undefined ? { box: a.box } : {}),
    ...(a.proof !== undefined ? { proof: a.proof } : {}),
    ...(a.admission !== undefined ? { admission: a.admission } : {}),
    ...(a.entry !== undefined ? { entry: a.entry } : {}),
    ...(a.owners !== undefined ? { owners: a.owners } : {}),
    ...(ask ? { ask } : {}),
  };
}

/** How much of a received `skill` is kept, valid or not, to quote it back in a rejection. */
const SKILL_ID_KEEP = 100;

// The exact texts the crypto signs or binds (seal.ts; the hub verifies `challengeText`), N2 and N5:
// - the AAD binds the clear header, the envelope id with it (a ciphertext replayed under a new id fails);
// - the key derivation binds the ephemeral key and the RECEIVER's encryption key (as HPKE does), so a
//   name that changed hands cannot open an envelope sealed to its earlier key;
// - the signature covers the header, `eph` and `ct`, made with the sender's signing key;
// - the challenge answer binds the hub's host (no replay at another hub), the claimed name, the key that
//   claims it, and the nonce.
export const headerAad = (h: WireHeader): string => JSON.stringify([h.v, h.id, h.from, h.to]);
export const signingText = (e: Omit<WireEnvelope, 'sig'>): string => JSON.stringify([e.v, e.id, e.from, e.to, e.eph, e.ct]);
export const kdfInfo = (eph: string, recipientBox: string): string => `${SIG_CONTEXT}|${eph}|${recipientBox}`;
export const challengeText = (host: string, name: string, key: string, nonce: string): string => `${SIG_CONTEXT}|${host}|${name}|${key}|${nonce}`;

// ── frames (D4, D5, N2–N4) ───────────────────────────────────────────────────────────────────────
export interface Removed {
  installation: string;
  at: string;
}
/** A node listed under an organisation id (OpenSpec `node-login`, D5): its name, its public keys, and since when (ISO). */
export interface ListedNode {
  name: string;
  sign: string;
  box: string;
  since: string;
}
export type ClientFrame =
  /** The answer to the challenge (N2): the name claimed, the key that claims it, its signature. */
  | { t: 'auth'; v: number; name: string; key: string; sig: string }
  /** An `auth` of another version (the version-1 shape has no `v`): refused `unsupported version`. */
  | { t: 'auth-unsupported'; theirs: unknown }
  /** The installations this one hears from: its pinned peers (N3). */
  | { t: 'allow'; installations: string[] }
  /** `env` is routed on its clear header; the receiver opens it (and judges its version). */
  | { t: 'send'; env: Record<string, unknown> }
  | { t: 'ack'; seq: number }
  /**
   * The organisation ids this node is listed under, with its box key (OpenSpec `node-login`, D5): the whole
   * set, like `allow`; empty withdraws every listing. Sent only by a node that holds an organisation.
   */
  | { t: 'listing'; orgs: string[]; box: string };
export type HubFrame =
  | { t: 'challenge'; nonce: string; now: string }
  /** `online` and `removed` only along relationships (N4): never a list of who is on the hub. */
  | { t: 'hello'; now: string; online: string[]; removed: Removed[] }
  | { t: 'deliver'; seq: number; env: Record<string, unknown> }
  | { t: 'routed'; id: string }
  | { t: 'rejected'; id: string; reason: string }
  /** By envelope id only (N5): the sender knows which of its tasks it belonged to. */
  | { t: 'expired'; id: string }
  | { t: 'presence'; online: string[]; removed?: Removed[] }
  /** The nodes listed under one organisation id, in the order they were listed: only to the nodes listed there (D5). */
  | { t: 'listed'; org: string; nodes: ListedNode[] }
  /**
   * The answer of a sign-in that came back through the hub's page (OpenSpec `organisation-membership`, D5): the
   * state, which names this installation, and the provider's code or its error; `iss` where the provider sent one
   * (RFC 9207). Only on the connection of the installation the state names; the hub keeps and logs none of it.
   */
  | ({ t: 'signin' } & SignInAnswer);

/** What a provider's authorization response carries back to the node that began the sign-in. */
export interface SignInAnswer {
  state: string;
  code?: string;
  error?: string;
  iss?: string;
}
/**
 * The state of a sign-in that returns through a hub's page: `<installation>.<random>` (D5). The random half is what
 * the node drew for this sign-in (43 characters today); the page reads only the name before the first dot.
 */
export const SIGNIN_STATE_RE = /^([a-z0-9-]{1,32})\.([A-Za-z0-9_-]{16,128})$/;
/** The installation a sign-in's state names, or undefined for a state no hub's page hands on. */
export const signInNode = (state: unknown): string | undefined => (str(state) ? SIGNIN_STATE_RE.exec(state)?.[1] : undefined);
/** The most a code, an error word and an issuer may be: a provider's are far shorter, and a frame must stay small. */
export const SIGNIN_CODE_MAX = 4096;
export const SIGNIN_WORD_MAX = 512;
/**
 * An authorization response as a hub's page hands it on, or undefined: a state that names an installation, and a
 * code or an error (a response with neither says nothing). Used by the page (what it forwards) and by the node
 * (what it takes from a frame): the same bounds on both sides.
 */
export function parseSignInAnswer(x: unknown): SignInAnswer | undefined {
  if (!obj(x)) return undefined;
  const a = x as Any;
  if (signInNode(a.state) === undefined) return undefined;
  const short = (v: unknown, max: number): v is string => str(v) && v.length > 0 && v.length <= max;
  const code = short(a.code, SIGNIN_CODE_MAX) ? a.code : undefined;
  const error = short(a.error, SIGNIN_WORD_MAX) ? a.error : undefined;
  if (code === undefined && error === undefined) return undefined;
  return { state: a.state, ...(error !== undefined ? { error } : { code: code! }), ...(short(a.iss, SIGNIN_WORD_MAX) ? { iss: a.iss } : {}) };
}

const listedNodes = (x: unknown): ListedNode[] | undefined =>
  Array.isArray(x) && x.every((n) => obj(n) && str((n as Any).name) && INSTALLATION_RE.test((n as Any).name) && str((n as Any).sign) && KEY_RE.test((n as Any).sign) && str((n as Any).box) && KEY_RE.test((n as Any).box) && str((n as Any).since))
    ? x.map((n) => ({ name: (n as Any).name, sign: (n as Any).sign, box: (n as Any).box, since: (n as Any).since }))
    : undefined;

const removedList = (x: unknown): Removed[] | undefined =>
  Array.isArray(x) && x.every((r) => obj(r) && str((r as Any).installation) && str((r as Any).at))
    ? x.map((r) => ({ installation: (r as Any).installation, at: (r as Any).at }))
    : undefined;

/** A frame from a bot, or undefined (malformed, or a kind this side does not know: ignored). */
export function parseClientFrame(x: unknown): ClientFrame | undefined {
  if (!obj(x)) return undefined;
  const a = x as Any;
  if (a.t === 'auth') {
    if (a.v !== PROTOCOL_VERSION) return { t: 'auth-unsupported', theirs: a.v ?? 1 };
    return str(a.name) && INSTALLATION_RE.test(a.name) && str(a.key) && KEY_RE.test(a.key) && str(a.sig) ? { t: 'auth', v: a.v, name: a.name, key: a.key, sig: a.sig } : undefined;
  }
  if (a.t === 'allow') {
    const list: unknown = a.installations;
    return strings(list) && list.every((i) => INSTALLATION_RE.test(i)) ? { t: 'allow', installations: [...new Set(list)].sort() } : undefined;
  }
  if (a.t === 'send') return obj(a.env) ? { t: 'send', env: a.env } : undefined;
  if (a.t === 'ack') return nat(a.seq) ? { t: 'ack', seq: a.seq } : undefined;
  if (a.t === 'listing') {
    const list: unknown = a.orgs;
    return strings(list) && list.every(isOrgId) && str(a.box) && KEY_RE.test(a.box) ? { t: 'listing', orgs: [...new Set(list)].sort(), box: a.box } : undefined;
  }
  return undefined;
}

/** A frame from the hub, or undefined (malformed, or a kind this side does not know: ignored). */
export function parseHubFrame(x: unknown): HubFrame | undefined {
  if (!obj(x)) return undefined;
  const a = x as Any;
  switch (a.t) {
    case 'challenge':
      return str(a.nonce) && str(a.now) ? { t: 'challenge', nonce: a.nonce, now: a.now } : undefined;
    case 'hello': {
      const removed = removedList(a.removed ?? []);
      return str(a.now) && strings(a.online) && removed ? { t: 'hello', now: a.now, online: a.online, removed } : undefined;
    }
    case 'deliver':
      return nat(a.seq) && obj(a.env) ? { t: 'deliver', seq: a.seq, env: a.env } : undefined;
    case 'routed':
      return str(a.id) ? { t: 'routed', id: a.id } : undefined;
    case 'rejected':
      return str(a.id) && str(a.reason) ? { t: 'rejected', id: a.id, reason: a.reason } : undefined;
    case 'expired':
      return str(a.id) ? { t: 'expired', id: a.id } : undefined;
    case 'presence': {
      if (!strings(a.online)) return undefined;
      if (a.removed === undefined) return { t: 'presence', online: a.online };
      const removed = removedList(a.removed);
      return removed ? { t: 'presence', online: a.online, removed } : undefined;
    }
    case 'listed': {
      const nodes = listedNodes(a.nodes);
      return isOrgId(a.org) && nodes ? { t: 'listed', org: a.org, nodes } : undefined;
    }
    case 'signin': {
      const answer = parseSignInAnswer(a);
      return answer ? { t: 'signin', ...answer } : undefined;
    }
    default:
      return undefined;
  }
}
