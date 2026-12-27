// The organisations a node holds, and the ones whose key it keeps (OpenSpec `organisation-membership`, design D4, D10,
// D15 to D17). Files and decisions, no network: whoever creates, admits or joins needs neither a hub nor a provider,
// nor a running bot. What is signed and how it is checked is `admission.ts`; people's sign-ins are `node.ts`.
//
// Two kinds of file in the installation directory, both the node's own state, in no overlay and no export: an
// admission holds for this node's key, which is true of no other box.
//
// - `orgs.json`: `{"<name>": {"key", "entry", "at", "admission", "own"?}}`, the organisations this node holds. `key` is
//   the pin: it never changes during a stay. `entry` is the newest the node holds, `at` when the stay began (a rule
//   about an organisation lasts one stay in it), `admission` the organisation's word for this node. Writing it is the
//   commit point of a create and of a join. `own: true` marks the node's own organisation (OpenSpec `own-organisation`
//   D1, `own.ts`), on one entry at most: kept here, in the node's state, and not in `.env`, which an export of the ops
//   repo overwrites, so that `leave` at the command line, with no bot running, knows which one it refuses.
// - `org-keys/<name>.json` (0600, its directory 0700), only on the node that created the organisation: the private
//   key, and every admission made with it. `admit` reads them to give an admission again, and to refuse a name
//   admitted with another key and a key admitted under another name; `remove` to find a node's key. Nothing copies,
//   sends or logs it: losing it freezes the organisation as it is, and backing it up, with `orgs.json`, is its
//   operator's matter.
//
// The command line and the bot both write `orgs.json` (the bot when the web chat joins, or when it takes a newer
// entry). Each write replaces the file whole, after reading it again just before, with nothing awaited in between.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { log as defaultLog } from '../log.js';
import { installDir } from '../paths.js';
import { admission, admissionHolds, entryHolds, newOrgKey, parseAdmission, parseCode, parseToken, signEntry, takes, tokenOf, type Admission, type NodeCode, type OrgKey } from './admission.js';
import { issueOwners, ownerName, ownerOf, readOwners, type Owner, type Owners } from './owner.js';
import { orgNameError, parseOrgEntry, providerOf, REMOVED_MAX, type OrgEntry, type OrgProvider } from './entry.js';

/** An organisation this node holds. */
export interface Pin {
  owners?: Owners;
  /** The organisation's key, pinned when this node created or joined it. */
  key: string;
  /** The newest entry this node holds. */
  entry: OrgEntry;
  /** When this node's stay began (ISO). */
  at: string;
  /** The organisation's admission of this node. */
  admission: Admission;
  /** The node's own organisation (`own.ts`): one pin at most. */
  own?: true;
}
/** A context: a pin, with the organisation's name here and its id, which is its key. */
export interface Context extends Pin {
  name: string;
  id: string;
  /** This node keeps the organisation's key. */
  keeps?: true;
  /**
   * This node keeps the key and has admitted no other node, or only removed ones: the organisation has no other
   * member. One that names no provider either is named nowhere in the chat (`namedInChat`, src/org/chat.ts).
   */
  alone?: true;
}
/** `org-keys/<name>.json`. */
interface KeyFile {
  v: 1;
  key: OrgKey;
  /** Every admission made, the removed ones too: which are removed is the entry's to say. */
  admitted: Admission[];
}

type Log = Pick<typeof defaultLog, 'info' | 'warn'>;
export interface OrgDeps {
  /** The installation directory; `AVEN_DIR`'s (src/paths.ts) by default. */
  dir?: string;
  now?: () => number;
  log?: Log;
}
/** What changes this node's organisations is given beside them: who this node is, and whether its rules are on. */
export interface NodeDeps extends OrgDeps {
  /** This node's name on its hub, and its signing key. */
  me: NodeCode;
  /** `RULES=1`. */
  rules: boolean;
}

export type Refused = { ok: false; why: string };
const refused = (why: string): Refused => ({ ok: false, why });
export const RULES_OFF = "An organisation needs the node's rules: set RULES=1 first. An organisation's nodes and people reach a node only through its rules.";

const resolved = (d: OrgDeps): Required<OrgDeps> => ({ dir: d.dir ?? installDir(), now: d.now ?? Date.now, log: d.log ?? defaultLog });

// ── the files ───────────────────────────────────────────────────────────────────────────────────

/** `orgs.json` in the installation directory. */
export const orgsPath = (dir: string): string => joinPath(dir, 'orgs.json');
/**
 * `<kind>/<org>` in the installation directory. Only an organisation's name makes it: the name comes from the command
 * line or a chat, and `..` or an empty one would name the installation directory, which a `leave` deletes from.
 */
function under(dir: string, kind: string, org: string): string {
  const bad = orgNameError(org);
  if (bad) throw new Error(`Nothing is kept under ${JSON.stringify(org)}: ${bad}.`);
  return joinPath(dir, kind, org);
}
/** `signins/`, or `signins/<org>/`: the sign-ins made on this node (`node.ts`). */
export const signinsDir = (dir: string, org?: string): string => (org === undefined ? joinPath(dir, 'signins') : under(dir, 'signins', org));
/** `org-keys/<org>.json`. */
export const orgKeyPath = (dir: string, org: string): string => `${under(dir, 'org-keys', org)}.json`;

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const enoent = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT';

/** Written to a temporary file and renamed into place, owner-only: a stop mid-write leaves the old file whole. */
export function writeAtomic(path: string, data: unknown): void {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}
/** A directory only its owner reads: mkdir's mode passes the umask, and one that exists keeps its own. */
export function ownDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

/** A file's JSON; undefined without the file. One that does not parse throws a sentence that names it. */
function readJson(path: string, what: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    if (enoent(e)) return undefined;
    throw e;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path} is not a valid ${what}: it is not JSON.`);
  }
}

/** The pins of `orgs.json`, by name; none without the file. What does not read as one throws a sentence that names it. */
export function pinsIn(dir: string): Map<string, Pin> {
  const path = orgsPath(dir);
  const raw = readJson(path, 'orgs.json');
  const bad = (why: string): never => {
    throw new Error(`${path} is not a valid orgs.json: ${why}`);
  };
  const pins = new Map<string, Pin>();
  if (raw === undefined) return pins;
  if (!isObject(raw)) return bad('it is not an object of organisations by name.');
  for (const [name, v] of Object.entries(raw)) {
    if (!isObject(v)) return bad(`\`${name}\` is not {"key", "entry", "at", "admission"}.`);
    let entry: OrgEntry;
    try {
      entry = parseOrgEntry(v.entry);
    } catch (e) {
      return bad(`\`${name}\`: ${(e as Error).message}`);
    }
    if (entry.name !== name) return bad(`\`${name}\` holds the entry of \`${entry.name}\`.`);
    if (entry.key !== v.key || !entryHolds(entry)) return bad(`the entry of \`${name}\` is not signed with the key it is pinned to.`);
    const a = parseAdmission(v.admission);
    if (typeof v.at !== 'string' || Number.isNaN(Date.parse(v.at)) || !a || !admissionHolds(a, entry.key)) return bad(`\`${name}\` lacks its "at" or its "admission".`);
    if (v.own !== undefined && v.own !== true) return bad(`\`${name}\`: "own" is \`true\` or absent.`);
    const owners = readOwners(entry, v.owners);
    if (v.owners !== undefined && !owners) return bad(`Invalid owner signature or assignment in ${name}.`);
    pins.set(name, { ...(owners && { owners }), key: entry.key, entry, at: v.at, admission: a, ...(v.own === true ? { own: true as const } : {}) });
  }
  const marked = [...pins].filter(([, p]) => p.own).map(([n]) => n);
  if (marked.length > 1) return bad(`${marked.join(' and ')} are both marked "own": a node has one own organisation.`);
  return pins;
}

/** The last organisation left takes the file with it: the node is as if it never joined one. */
function writePins(dir: string, pins: ReadonlyMap<string, Pin>): void {
  if (pins.size) writeAtomic(orgsPath(dir), Object.fromEntries(pins));
  else rmSync(orgsPath(dir), { force: true });
}

/** The key file of `org`; undefined where this node keeps none. */
function readKey(dir: string, org: string): KeyFile | undefined {
  const path = orgKeyPath(dir, org);
  const raw = readJson(path, "organisation's key file");
  if (raw === undefined) return undefined;
  const k = isObject(raw) && isObject(raw.key) ? raw.key : undefined;
  const admitted = isObject(raw) && Array.isArray(raw.admitted) ? raw.admitted.map(parseAdmission) : undefined;
  if (typeof k?.public !== 'string' || typeof k.private !== 'string' || !admitted || admitted.some((a) => a === undefined)) throw new Error(`${path} is not a valid organisation's key file.`);
  return { v: 1, key: { public: k.public, private: k.private }, admitted: admitted as Admission[] };
}
function writeKey(dir: string, org: string, f: KeyFile): void {
  ownDir(joinPath(dir, 'org-keys'));
  writeAtomic(orgKeyPath(dir, org), f);
}

/** A pin whose organisation's key this node keeps. A key file of another organisation of that name is not this pin's. */
function kept(dir: string, pin: Pin): KeyFile | undefined {
  const f = readKey(dir, pin.entry.name);
  return f?.key.public === pin.key ? f : undefined;
}

/** A pin as a context: where this node keeps the key, whether any other node is admitted in force (`alone`). */
function contextOf(dir: string, name: string, pin: Pin): Context {
  const file = kept(dir, pin);
  const alone = file !== undefined && inForce(file, pin.entry).every((a) => a.key === pin.admission.key);
  return { ...pin, name, id: pin.key, ...(file ? { keeps: true as const } : {}), ...(alone ? { alone: true as const } : {}) };
}

/** What an entry says, for whoever is to confirm it: label and value, the id last, which they compare with what the admitting node shows. */
export function entryRows(entry: OrgEntry): [label: string, value: string][] {
  const p = providerOf(entry);
  return [
    ['organisation', entry.name],
    ...(p
      ? ([['people sign in at', p.issuer], ['client', p.clientId], ['operators', `the group ${p.operators} (claim \`${p.groupsClaim}\`)`], ['a sign-in lasts', `${p.signInHours} hours from its last token`]] as [string, string][])
      : ([['people', 'none: it names no identity provider, so its rules name its nodes']] as [string, string][])),
    ...(entry.removed.length ? ([['removed', `${entry.removed.length} node key(s)`]] as [string, string][]) : []),
    ['id', entry.key],
  ];
}

// ── create, admit, join ─────────────────────────────────────────────────────────────────────────

const heldAlready = (pin: Pin): string =>
  `This node holds an organisation ${pin.entry.name} already, with the id ${pin.key}, since ${pin.at}. A name stands for one organisation on a node: \`aven org leave ${pin.entry.name}\` first, if you mean another.`;
/** A key file without its pin: a backup put back by halves, or what a stay that ended halfway left. */
const keyAlone = (dir: string, org: string): string =>
  `${orgKeyPath(dir, org)} holds the key of an organisation ${org}, and orgs.json does not hold ${org}. If the key came from a backup, put back the orgs.json saved with it; otherwise move the key away first: it may be the only copy.`;
const notHeld = (org: string): string => `This node holds no organisation ${org}: \`aven org join\` says how it joins one.`;
/** Why only one node admits, removes and names the provider. */
const notKept = (org: string, what: string): string => `Only the node that keeps the key of ${org} ${what}, and this one does not: run it on the node where ${org} was created.`;

/** The pin of `org` and its key file, for what only the node that keeps the key does; a sentence otherwise. */
function keeping(dir: string, org: string, what: string): { pins: Map<string, Pin>; pin: Pin; file: KeyFile } | Refused {
  const bad = orgNameError(org);
  if (bad) return refused(`Nothing done: ${bad}.`);
  const pins = pinsIn(dir);
  const pin = pins.get(org);
  if (!pin) return refused(existsSync(orgKeyPath(dir, org)) ? keyAlone(dir, org) : notHeld(org));
  const file = kept(dir, pin);
  return file ? { pins, pin, file } : refused(notKept(org, what));
}

/** Why this node cannot create `org`; undefined where it can. Asked on its own before a fresh machine claims its name at a hub. */
export function uncreatable(org: string, deps: OrgDeps & Pick<NodeDeps, 'rules'>): Refused | undefined {
  const c = resolved(deps);
  if (!deps.rules) return refused(RULES_OFF);
  const bad = orgNameError(org);
  if (bad) return refused(`Nothing created: ${bad}.`);
  const held = pinsIn(c.dir).get(org);
  if (held) return refused(heldAlready(held));
  if (existsSync(orgKeyPath(c.dir, org))) return refused(`Nothing created: ${keyAlone(c.dir, org)}`);
  return undefined;
}

/**
 * Create an organisation on this node: its key, its first entry, which names no provider, and this node's own
 * admission. The key file first, then the pin, which commits it. A key file that lies there without a pin is left
 * alone: it may be the only copy of an organisation's key.
 */
// `own`: the start's create of the node's own organisation (own-organisation D1) writes the mark with the pin, in one
// write of `orgs.json`, so a stop between the two cannot leave a lone organisation unmarked.
export function create(org: string, deps: NodeDeps & { own?: true }): { ok: true; context: Context } | Refused {
  const c = resolved(deps);
  const no = uncreatable(org, deps);
  if (no) return no;
  const pins = pinsIn(c.dir);
  const key = newOrgKey();
  const at = new Date(c.now()).toISOString();
  const entry = signEntry({ name: org, key: key.public, number: 1, at, removed: [] }, key);
  const own = admission(deps.me, at, key);
  rmSync(signinsDir(c.dir, org), { recursive: true, force: true });
  writeKey(c.dir, org, { v: 1, key, admitted: [own] });
  const pin: Pin = { key: key.public, entry, at, admission: own, ...(deps.own ? { own: true as const } : {}) };
  const others = deps.own ? [...pins].map(([name, p]) => { const { own: _, ...rest } = p; return [name, rest] as [string, Pin]; }) : [...pins];
  writePins(c.dir, new Map([...others, [org, pin]]));
  c.log.info(`organisation ${org} (${key.public}) created: this node keeps its key and is its first member node`);
  return { ok: true, context: { ...pin, name: org, id: key.public, keeps: true, alone: true } };
}

/** The admissions in force: one per name, those whose key the entry does not name as removed. */
const inForce = (f: KeyFile, entry: OrgEntry): Admission[] => f.admitted.filter((a) => !entry.removed.includes(a.key));

/** The next entry: what changes, one number up, signed. The sign-ins made under another provider go with it. */
function next(c: Required<OrgDeps>, k: { pins: Map<string, Pin>; pin: Pin; file: KeyFile }, change: { removed?: string[]; provider?: OrgProvider | null; owners?: Owner[]; admit?: Admission }): OrgEntry {
  const e = k.pin.entry;
  const provider = change.provider === undefined ? providerOf(e) : (change.provider ?? undefined);
  const entry = signEntry({ name: e.name, key: e.key, number: e.number + 1, at: new Date(c.now()).toISOString(), ...provider, removed: change.removed ?? e.removed }, k.file.key);
  const rows = (change.owners ?? k.pin.owners?.rows ?? []).filter(r => !entry.removed.includes(r.key));
  const owners = issueOwners(entry, rows, k.file.key);
  // Finish all validation before touching either file. No admission token is issued until both writes succeed.
  if (change.admit) writeKey(c.dir, e.name, { ...k.file, admitted: [...k.file.admitted, change.admit] });
  try {
    hold(c, k.pins, { ...k.pin, entry, owners });
  } catch (error) {
    if (change.admit) writeKey(c.dir, e.name, k.file);
    throw error;
  }
  return entry;
}

/**
 * Hold a pin whose entry or admission is another now. The sign-ins first, where they count for nothing under it: those
 * made under another issuer or client, and those made with another key of this node, which they commit to.
 */
function hold(c: Required<OrgDeps>, pins: Map<string, Pin>, pin: Pin): void {
  const { name } = pin.entry;
  const was = pins.get(name)!;
  const provider = pin.entry.issuer !== was.entry.issuer || pin.entry.clientId !== was.entry.clientId;
  if (provider || pin.admission.key !== was.admission.key) {
    rmSync(signinsDir(c.dir, name), { recursive: true, force: true });
    if (was.entry.issuer !== undefined) c.log.info(`organisation ${name}: ${provider ? 'its provider changed' : 'this node has another key'}, so the sign-ins made on this node under the old one are deleted`);
  }
  writePins(c.dir, new Map([...pins, [name, pin]]));
}

/** `aven org admit`'s answer: the admission's token, the node it admits, whether it had been admitted before, and whether the organisation's entry changed. */
export interface Admitted {
  ok: true;
  token: string;
  node: NodeCode;
  again: boolean;
  changed: boolean;
}
/**
 * Admit a node by its code. A node admitted already gets its admission again; a name admitted with another key is
 * refused until that key is removed; a removed key is admitted again by the next entry, which no longer names it. A key
 * keeps the name it was first admitted under, removed or not: an admission does not end, so a key admitted under a
 * second name would stand under both, and lifting its removal would bring the first name back beside whichever machine
 * has that name now. The admission is written before the entry: a stop between the two leaves a node admitted and still
 * removed, and admitting it again completes.
 */
export function admit(org: string, code: string, deps: OrgDeps = {}, owner?: string): Admitted | Refused {
  const c = resolved(deps);
  const k = keeping(c.dir, org, 'admits a node');
  if ('why' in k) return k;
  const node = parseCode(code);
  if ('why' in node) return refused(node.why);
  const other = inForce(k.file, k.pin.entry).find((a) => a.name === node.name && a.key !== node.key);
  if (other) {
    return refused(`${org} admitted ${node.name} with another key (${other.key}, on ${other.at}). If that machine was set up again, \`aven org remove ${org} ${node.name}\` first, then admit this code.`);
  }
  const before = k.file.admitted.find((a) => a.key === node.key);
  if (before && before.name !== node.name) {
    return refused(`${org} admitted this key as ${before.name}, on ${before.at}, and a key keeps the name it was admitted under. A machine that takes another name takes a new key with it: \`orch hub keygen --rotate\` there, then admit the code it shows.`);
  }
  const a = before ?? admission(node, new Date(c.now()).toISOString(), k.file.key);
  const wasRemoved = k.pin.entry.removed.includes(node.key);
  const person = ownerName(owner);
  if (owner !== undefined && (!person || k.pin.entry.issuer)) return refused('An owner needs a valid address and an organisation without a provider.');
  const assign = person && person !== ownerOf(k.pin, node)?.person;
  let entry = k.pin.entry;
  if (wasRemoved || assign) {
    try {
      entry = next(c,k,{ removed: entry.removed.filter(x => x !== node.key), admit: before ? undefined : a,
        owners: assign ? changedRows(k.pin, node, person) : undefined });
    } catch (error) { return refused((error as Error).message); }
  } else if (!before) writeKey(c.dir, org, { ...k.file, admitted: [...k.file.admitted, a] });
  c.log.info(`organisation ${org}: ${node.name} (${node.key}) admitted${wasRemoved ? `, after its removal: entry ${entry.number}` : before ? ' already: its admission is given again' : ''}`);
  return { ok: true, token: tokenOf(entry, a), node, again: !!before && !wasRemoved, changed: entry !== k.pin.entry };
}

function changedRows(pin: Pin, node: NodeCode, person?: string): Owner[] {
  const rows = (pin.owners?.rows ?? []).filter(r => r.key !== node.key);
  if (person) rows.push({ name: node.name, key: node.key, person, generation: pin.entry.number + 1 });
  return rows;
}

/** A confirmation is for one specific node and entry, even if a key was rotated while the prompt was open. */
export function setOwner(org: string, node: NodeCode, value: string | null, expected: string, deps: OrgDeps = {}):
  { ok: true; entry: OrgEntry; changed: boolean } | Refused {
  const c = resolved(deps), k = keeping(c.dir, org, 'assigns an owner');
  if ('why' in k) return k;
  if (k.pin.entry.issuer) return refused('This organisation already names a provider.');
  if (k.pin.entry.sig !== expected || !inForce(k.file, k.pin.entry).some(a => same(a,node)))
    return refused('The entry or admission changed. Inspect it again before assigning an owner.');
  const person = ownerName(value);
  if (value !== null && !person) return refused('Give the owner’s email address.');
  const old = ownerOf(k.pin,node)?.person;
  if (person === old) return { ok:true, entry:k.pin.entry, changed:false };
  const entry = next(c,k,{owners:changedRows(k.pin,node,person)});
  c.log.info(`organisation ${org} entry ${entry.number} owner ${node.name} (${node.key}): ${old ?? 'shared'} -> ${person ?? 'shared'}`);
  return {ok:true, entry, changed:true};
}

/** What an admission would do on this node, before anything is written: shown to the operator, who confirms. */
export interface Offer {
  ok: true;
  entry: OrgEntry;
  /** The organisation's id: what the operator compares with what the admitting node shows. */
  id: string;
  /** `join`: this node does not hold it yet. `update`: it does, and takes the newer entry, or the admission of the name and key it has now. `nothing`: it holds both already. */
  does: 'join' | 'update' | 'nothing';
}
/** Read an admission for this node: whole, signed, for this very node, and not another organisation under a name it holds. */
const same = (a: NodeCode, b: NodeCode): boolean => a.name === b.name && a.key === b.key;
export function offered(token: string, deps: NodeDeps): (Offer & { admission: Admission }) | Refused {
  const c = resolved(deps);
  if (!deps.rules) return refused(RULES_OFF);
  const t = parseToken(token);
  if ('why' in t) return refused(t.why);
  const { entry, admission: a } = t;
  if (!same(a, deps.me)) {
    return refused(`This admission is for the node ${a.name} with the key ${a.key}, and this is ${deps.me.name} with the key ${deps.me.key}. If it was made for this node, its code was changed on the way, or its name or key changed since: admit the code this node shows now.`);
  }
  const held = pinsIn(c.dir).get(entry.name);
  if (held && held.key !== entry.key) return refused(`${heldAlready(held)} This admission is to another organisation of that name, with the id ${entry.key}.`);
  return { ok: true, entry, admission: a, id: entry.key, does: !held ? 'join' : takes(held.entry, entry) || !same(held.admission, a) ? 'update' : 'nothing' };
}

/**
 * Join an organisation with the admission another operator gave for this node, once this node's operator confirmed
 * what `offered` showed. It reads everything again: between the two the node may have joined, left or been given a
 * newer entry. No rule is written, and nobody is signed in. Under the key the node holds already it takes what is new,
 * the entry or the admission of the name and key this node has now, and keeps everything else: that is how a node that
 * was removed and admitted again comes back, and one whose own key changed.
 */
export function join(token: string, deps: NodeDeps): { ok: true; context: Context; did: Offer['does'] } | Refused {
  const c = resolved(deps);
  const o = offered(token, deps);
  if (!o.ok) return o;
  const pins = pinsIn(c.dir);
  const { name } = o.entry;
  const held = pins.get(name);
  if (held) {
    const pin: Pin = o.does === 'nothing' ? held : { ...held, entry: takes(held.entry, o.entry) ? o.entry : held.entry, admission: same(held.admission, o.admission) ? held.admission : o.admission };
    if (o.does === 'update') {
      if (pin.entry.sig !== held.entry.sig) delete pin.owners;
      hold(c, pins, pin);
      c.log.info(`organisation ${name} (${o.id}): this node's admission of ${pin.admission.at} and entry ${pin.entry.number} held, from a token`);
    }
    return { ok: true, context: { ...pin, name, id: o.id }, did: o.does };
  }
  // Sign-ins left by a stay that ended halfway count for nothing: this one starts without them.
  rmSync(signinsDir(c.dir, name), { recursive: true, force: true });
  const pin: Pin = { key: o.entry.key, entry: o.entry, at: new Date(c.now()).toISOString(), admission: o.admission };
  writePins(c.dir, new Map([...pins, [name, pin]]));
  c.log.info(`organisation ${name} (${o.id}) joined, by its admission of ${o.admission.at}`);
  return { ok: true, context: { ...pin, name, id: o.id }, did: 'join' };
}

// ── remove, name a provider, leave ──────────────────────────────────────────────────────────────

/**
 * Remove a node: the next entry names its key. This node itself, which keeps the organisation's key, is never removed:
 * it leaves, last. A key it had before is another matter: that one is removed, and its present one admitted.
 */
export function remove(org: string, node: string, deps: OrgDeps & Pick<NodeDeps, 'me'>): { ok: true; key: string; entry: OrgEntry } | Refused {
  const c = resolved(deps);
  const k = keeping(c.dir, org, 'removes a node');
  if ('why' in k) return k;
  const a = inForce(k.file, k.pin.entry).find((x) => x.name === node);
  if (!a) return refused(k.file.admitted.some((x) => x.name === node) ? `${node} was removed from ${org} already.` : `${node} was never admitted to ${org}.`);
  if (a.key === deps.me.key) return refused(`${node} is this node, which keeps the key of ${org}: it leaves with \`aven org leave ${org}\`, last.`);
  if (k.pin.entry.removed.length >= REMOVED_MAX) return refused(`Nothing removed: an entry names at most ${REMOVED_MAX} removed keys, and that of ${org} names ${k.pin.entry.removed.length}.`);
  const entry = next(c, k, { removed: [...k.pin.entry.removed, a.key] });
  c.log.info(`organisation ${org}: ${node} (${a.key}) removed, entry ${entry.number}`);
  return { ok: true, key: a.key, entry };
}

/** Name the organisation's provider, or with none given take it away: the next entry. The nodes, their admissions and every rule stay. */
export function setProvider(org: string, provider: OrgProvider | undefined, deps: OrgDeps = {}): { ok: true; entry: OrgEntry; changed: boolean } | Refused {
  const c = resolved(deps);
  const k = keeping(c.dir, org, 'names its provider');
  if ('why' in k) return k;
  if (provider && k.pin.owners) return refused('Clear personal node assignments and review person rules before enabling a provider.');
  if (JSON.stringify(providerOf(k.pin.entry)) === JSON.stringify(provider && providerOf({ ...k.pin.entry, ...provider }))) return { ok: true, entry: k.pin.entry, changed: false };
  let entry: OrgEntry;
  try {
    entry = next(c, k, { provider: provider ?? null });
  } catch (e) {
    return refused((e as Error).message);
  }
  c.log.info(`organisation ${org}: ${provider ? `its provider is ${provider.issuer}` : 'it names no provider'}, entry ${entry.number}`);
  return { ok: true, entry, changed: true };
}

/**
 * Leave an organisation: the node's own operator's act, as no chat verb and no ask from another node calls it. The
 * sign-ins first, then the key file where this node keeps it, then the pin: a stop in between leaves a context that
 * leaving again ends. The node that keeps the key does not leave the others without anybody who can admit or remove;
 * alone, it ends the organisation, which `ends` confirms (`asks` in the refusal says that this is what is missing).
 * No rule is written or deleted here: the rules take back what named the organisation when they next read the contexts.
 */
export function leave(org: string, deps: OrgDeps & Partial<Pick<NodeDeps, 'me'>> & { ends?: boolean } = {}): { ok: true; ended: boolean } | (Refused & { asks?: 'ends' }) {
  const c = resolved(deps);
  const bad = orgNameError(org);
  if (bad) return refused(`Nothing left: ${bad}.`);
  const pins = pinsIn(c.dir);
  const pin = pins.get(org);
  if (!pin) return refused(`This node holds no organisation ${org}.`);
  if (pin.own) return refused(ownNotLeft(org));
  const file = kept(c.dir, pin);
  if (file) {
    const others = inForce(file, pin.entry).filter((a) => a.key !== pin.admission.key && a.key !== deps.me?.key).map((a) => a.name);
    if (others.length) {
      return refused(`This node keeps the key of ${org}: if it left, nobody could admit or remove a node of ${org} any more. Still admitted: ${others.join(', ')}. Remove them first (\`aven org remove ${org} <node>\`), then leave.`);
    }
    if (!deps.ends) return { ...refused(`This node keeps the key of ${org} and is its last node: leaving ends the organisation, and its key is deleted for good.`), asks: 'ends' };
  }
  rmSync(signinsDir(c.dir, org), { recursive: true, force: true });
  if (file) rmSync(orgKeyPath(c.dir, org), { force: true });
  pins.delete(org);
  writePins(c.dir, pins);
  c.log.info(`organisation ${org} left${file ? ': it ends, and its key is deleted' : ''}`);
  return { ok: true, ended: !!file };
}

/** Why the node's own organisation is not left (`own-organisation`): which one is its own is `DEFAULT_ORG`'s to change. */
export const ownNotLeft = (org: string): string =>
  `${org} is this node's own organisation, and the own one is not left: set DEFAULT_ORG to another organisation this node holds and restart it, which makes that one its own; then ${org} can be left.`;

/**
 * Mark `org` as the node's own (`own.ts`, D1): the mark is taken off any other, in the one write. Nothing else in the
 * file changes. The context as it is now, or a sentence where the node does not hold `org`.
 */
export function markOwn(org: string, deps: OrgDeps = {}): { ok: true; context: Context } | Refused {
  const c = resolved(deps);
  const pins = pinsIn(c.dir);
  const pin = pins.get(org);
  if (!pin) return refused(notHeld(org));
  const marked = new Map([...pins].map(([name, p]) => {
    const { own: _, ...rest } = p;
    return [name, name === org ? { ...rest, own: true as const } : rest] as [string, Pin];
  }));
  writePins(c.dir, marked);
  return { ok: true, context: contextOf(c.dir, org, marked.get(org)!) };
}

// ── the bot's side ──────────────────────────────────────────────────────────────────────────────

/**
 * Take an entry another node handed over, if it is the organisation's own and newer than the one held: the context as
 * it is now, or undefined when nothing changed. Called for every entry that arrives, so a stranger's costs a read of
 * one small file and a signature check at most.
 */
export function takeEntry(entry: OrgEntry, deps: OrgDeps = {}, extension?: unknown): Context | undefined {
  const c = resolved(deps);
  const pins = pinsIn(c.dir);
  const pin = pins.get(entry.name);
  if (!pin) return;
  const owners = readOwners(entry, extension);
  // An old peer may have relayed this base first. A valid extension can only fill in its exact base.
  if (!takes(pin.entry, entry) && !(owners && !pin.owners && entry.sig === pin.entry.sig && entryHolds(entry))) return;
  const updated = { ...pin, entry, owners };
  if (!owners) delete updated.owners;
  hold(c, pins, updated);
  c.log.info(`organisation ${entry.name} (${pin.key}): entry ${entry.number} taken, after ${pin.entry.number}`);
  return contextOf(c.dir, entry.name, updated);
}

/**
 * The contexts the node holds, from `orgs.json`: none without the file, and then nothing else is read (D11). A file
 * that does not read throws a sentence that names it. With `RULES` off the node counts none, says so once per read,
 * and deletes nothing: with `RULES=1` again every context is back.
 */
export function readContexts(deps: OrgDeps & { rules: boolean }): Context[] {
  const c = resolved(deps);
  const pins = pinsIn(c.dir);
  if (!deps.rules) {
    if (pins.size) c.log.warn(`RULES is off: this node counts none of its organisations (${[...pins.keys()].join(', ')}) until RULES=1; nothing is deleted.`);
    return [];
  }
  return [...pins].map(([name, pin]) => contextOf(c.dir, name, pin));
}

/**
 * An organisation that admitted this node under a name or key it has no more, so that no other node counts it: the
 * sentence that says so, and how it comes back; undefined where the admission is this node's.
 */
export function admittedAsAnother(c: Pick<Context, 'name' | 'admission'>, me: NodeCode): string | undefined {
  const a = c.admission;
  if (same(a, me)) return undefined;
  const rotate = a.key === me.key ? 'Give it its name back, or a new key (`orch hub keygen --rotate`), and then: on' : 'On';
  return `${c.name} admitted this node as ${a.name} with the key ${a.key}, and it is ${me.name} with the key ${me.key} now: no other node of ${c.name} counts it. ${rotate} the node that keeps the key of ${c.name}, \`aven org remove ${c.name} ${a.name}\` and \`aven org admit ${c.name} <code>\` with the code \`aven org join\` prints here; then \`aven org join <admission>\` here.`;
}

/** An organisation this node holds, as `aven status` and the web chat show it. */
export interface OrgStatus extends Context {
  /** This node was removed, and knows it. */
  removed: boolean;
  /** Where this node keeps the key: every node admitted, those removed marked. */
  nodes?: { name: string; key: string; at: string; removed: boolean }[];
}
/** The organisations this node holds and what it knows of them from its own files. */
export function orgStatus(deps: OrgDeps = {}): OrgStatus[] {
  const c = resolved(deps);
  return [...pinsIn(c.dir)].map(([name, pin]) => {
    const file = kept(c.dir, pin);
    return {
      ...pin, name, id: pin.key, removed: pin.entry.removed.includes(pin.admission.key),
      ...(file ? { nodes: file.admitted.map(({ name: n, key, at }) => ({ name: n, key, at, removed: pin.entry.removed.includes(key) })) } : {}),
    };
  });
}
