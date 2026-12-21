// The organisations a node holds and the key it keeps (OpenSpec `organisation-membership`, design D4, D10, D12, D15 to
// D17, and `node-login` D3, D4, D15): `create`, `admit`, `join`, `remove`, `setProvider`, `leave`, `takeEntry`,
// `readContexts` and `orgStatus` over real files in temporary directories. A node is `{dir, me, rules}`; two or
// three of them (laptop keeps the key, vm and stray ask to be admitted) stand for two or three machines, and the
// token that travels between them is a string. No network, no mocks: every refusal is checked with the sentence it
// gives and with the files it left as they were.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { admission, admissionHolds, codeOf, entryHolds, isMember, newOrgKey, parseToken, signEntry, tokenOf, TOKEN_MAX, type NodeCode } from './admission.js';
import { providerAt } from '../fixtures/org/orgs.js';
import { REMOVED_MAX, type OrgEntry } from './entry.js';
import {
  admit, admittedAsAnother, create, entryRows, join, leave, markOwn, offered, orgKeyPath, orgStatus, orgsPath, pinsIn, readContexts, remove, RULES_OFF, setProvider, signinsDir, takeEntry, uncreatable,
  type Context, type Refused,
} from './orgs.js';

const scratch = mkdtempSync(pathJoin(tmpdir(), 'aven-orgs-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let serial = 0;

/** A node: its own installation directory and name, a signing key, the clock and the log it is given. */
interface Node {
  dir: string;
  me: NodeCode;
  rules: boolean;
  now: () => number;
  log: { info(m: string): void; warn(m: string): void };
  logs: string[];
}
/** Every call of every node reads the clock a minute later than the one before, so that no two things carry one time. */
let clock = Date.UTC(2026, 11, 1, 9, 0, 0);
const tick = (): number => (clock += 60_000);
function node(name: string, rules = true): Node {
  const dir = pathJoin(scratch, `${name}-${++serial}`);
  mkdirSync(dir);
  const logs: string[] = [];
  return { dir, me: { name, key: newOrgKey().public }, rules, now: tick, logs, log: { info: (m) => void logs.push(m), warn: (m) => void logs.push(`WARN ${m}`) } };
}

/** Every file under a directory, by path, with its bytes: what a refusal must leave as it was. */
function tree(dir: string): Record<string, string> {
  const all: Record<string, string> = {};
  const walk = (d: string, rel: string): void => {
    for (const n of readdirSync(d)) {
      const p = pathJoin(d, n);
      if (statSync(p).isDirectory()) walk(p, `${rel}${n}/`);
      else all[`${rel}${n}`] = readFileSync(p, 'utf8');
    }
  };
  walk(dir, '');
  return all;
}
const mode = (path: string): number => statSync(path).mode & 0o777;

function why(r: { ok: boolean }): string {
  assert.equal(r.ok, false, 'a refusal was expected');
  return (r as Refused).why;
}
function ok<T extends { ok: boolean }>(r: T | Refused): Extract<T, { ok: true }> {
  assert.ok(r.ok, r.ok ? '' : (r as Refused).why);
  return r as Extract<T, { ok: true }>;
}
/** `laptop`'s organisation, created: what a test starts from. */
const created = (n: Node, org = 'bluefin'): Context => ok(create(org, n)).context;
/** The admission `keeper` makes for `n`'s code, as the token an operator carries across. */
const tokenFor = (keeper: Node, n: Node, org = 'bluefin'): string => ok(admit(org, codeOf(n.me), keeper)).token;
/** `n` joins with `token`, the operator having confirmed. */
const joined = (n: Node, token: string): Context => ok(join(token, n)).context;
const decode = (token: string): Record<string, unknown> => JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as Record<string, unknown>;
const encode = (x: unknown): string => Buffer.from(JSON.stringify(x)).toString('base64url');
const held = (n: Node): string[] => readContexts(n).map((c) => c.name);

// ── create ──────────────────────────────────────────────────────────────────────────────────────

test('Scenario: Creating an organisation — the pin and the key file are written, the key file 0600 in a 0700 directory, and the node is its first member node', () => {
  const laptop = node('laptop');
  const c = created(laptop);
  assert.equal(c.id, c.entry.key, 'the id of an organisation is its key');
  assert.equal(c.key, c.id);
  assert.equal(c.keeps, true);
  assert.deepEqual([c.entry.number, c.entry.removed, c.entry.issuer], [1, [], undefined], 'the first entry names no provider');
  assert.ok(entryHolds(c.entry));
  assert.deepEqual([c.admission.name, c.admission.key], [laptop.me.name, laptop.me.key], 'admitted with its own key');
  assert.ok(admissionHolds(c.admission, c.id));

  assert.deepEqual(Object.keys(tree(laptop.dir)).sort(), ['org-keys/bluefin.json', 'orgs.json']);
  assert.equal(mode(orgKeyPath(laptop.dir, 'bluefin')), 0o600);
  assert.equal(mode(pathJoin(laptop.dir, 'org-keys')), 0o700);
  assert.equal(mode(orgsPath(laptop.dir)), 0o600);
  const file = JSON.parse(readFileSync(orgKeyPath(laptop.dir, 'bluefin'), 'utf8')) as { key: { public: string; private: string }; admitted: unknown[] };
  assert.equal(file.key.public, c.id);
  assert.deepEqual(file.admitted, [c.admission]);
  assert.deepEqual(readContexts(laptop), [c]);
  // the private half is in that one file, and in no log line
  assert.ok(!laptop.logs.join('\n').includes(file.key.private));
  assert.ok(!readFileSync(orgsPath(laptop.dir), 'utf8').includes(file.key.private));
});

test('a directory that existed with wider rights is made 0700 for the key file', () => {
  const laptop = node('laptop');
  mkdirSync(pathJoin(laptop.dir, 'org-keys'), { mode: 0o755 });
  created(laptop);
  assert.equal(mode(pathJoin(laptop.dir, 'org-keys')), 0o700);
});

test('Scenario: Creating a name the node holds — refused with the id it holds, and nothing is written', () => {
  const laptop = node('laptop');
  const c = created(laptop);
  const before = tree(laptop.dir);
  const no = why(create('bluefin', laptop));
  assert.ok(no.includes(c.id) && no.includes('holds an organisation bluefin already'), no);
  assert.match(no, /`aven org leave bluefin` first/);
  assert.deepEqual(tree(laptop.dir), before);
  assert.equal(why(uncreatable('bluefin', laptop)!), no);
  // a member node holds it too, and creates none of that name
  const vm = node('vm');
  joined(vm, tokenFor(laptop, vm));
  assert.match(why(create('bluefin', vm)), /holds an organisation bluefin already/);
});

test('Scenario: A name the rules already use — a reserved word, or a name that is none, is refused and nothing is written', () => {
  const laptop = node('laptop');
  assert.match(why(create('session', laptop)), /^Nothing created: the name `session` begins a rule's text form/);
  for (const bad of ['', '..', 'Blue Fin', 'a'.repeat(33), '../x']) assert.match(why(create(bad, laptop)), /^Nothing created: the name .* is not 1 to 32 of a-z, 0-9 and -/, bad);
  assert.deepEqual(readdirSync(laptop.dir), []);
  assert.throws(() => signinsDir(laptop.dir, '..'), /Nothing is kept under "\.\."/, 'no name reaches the installation directory');
  assert.throws(() => orgKeyPath(laptop.dir, ''), /Nothing is kept under ""/);
});

test('Scenario: Rules off — create, offered and join refuse naming RULES=1 and write nothing', () => {
  const vm = node('vm', false);
  assert.equal(why(create('bluefin', vm)), RULES_OFF);
  assert.match(RULES_OFF, /RULES=1/);
  const laptop = node('laptop');
  created(laptop);
  const token = tokenFor(laptop, vm);
  assert.equal(why(offered(token, vm)), RULES_OFF);
  assert.equal(why(join(token, vm)), RULES_OFF);
  assert.deepEqual(readdirSync(vm.dir), []);
});

test('Scenario: The key file is in the way — a key file without its pin is never overwritten, and create says to move it away', () => {
  const laptop = node('laptop');
  mkdirSync(pathJoin(laptop.dir, 'org-keys'));
  writeFileSync(orgKeyPath(laptop.dir, 'bluefin'), 'the only copy of a key');
  const no = why(create('bluefin', laptop));
  assert.match(no, /^Nothing created: \S+org-keys\/bluefin\.json holds the key of an organisation bluefin, and orgs\.json does not hold bluefin\. If the key came from a backup, put back the orgs\.json saved with it; otherwise move the key away first: it may be the only copy\.$/);
  assert.equal(readFileSync(orgKeyPath(laptop.dir, 'bluefin'), 'utf8'), 'the only copy of a key');
  assert.equal(existsSync(orgsPath(laptop.dir)), false);
});

test('Scenario: One name, two keys — Eve creates a bluefin of her own: another id, and a node that joins it meets none of the first one', () => {
  const laptop = node('laptop');
  const stray = node('stray');
  assert.notEqual(created(laptop).id, created(stray).id);
});

// ── admit and join ──────────────────────────────────────────────────────────────────────────────

test('Scenario: A new machine — vm\'s code is admitted on laptop, and vm joins with the token: it holds bluefin with its admission, writes no key file, and nobody is signed in', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const c = created(laptop);
  const a = ok(admit('bluefin', codeOf(vm.me), laptop));
  assert.deepEqual([a.node, a.again, a.changed], [vm.me, false, false]);
  const t = parseToken(a.token);
  assert.ok(!('why' in t));
  const { entry, admission: ad } = t as Exclude<typeof t, { why: string }>;
  assert.deepEqual(entry, c.entry, 'the organisation\'s newest entry travels with it');
  assert.deepEqual([ad.name, ad.key], [vm.me.name, vm.me.key]);
  assert.ok(!a.token.includes(readKey(laptop).private), 'the token carries no secret');

  const offer = ok(offered(a.token, vm));
  assert.deepEqual([offer.id, offer.does, offer.entry], [c.id, 'join', c.entry]);
  assert.deepEqual(held(vm), [], 'offered writes nothing');
  assert.deepEqual(readdirSync(vm.dir), []);

  const r = ok(join(a.token, vm));
  assert.equal(r.did, 'join');
  assert.deepEqual([r.context.id, r.context.name, r.context.keeps], [c.id, 'bluefin', undefined]);
  assert.deepEqual(readContexts(vm), [r.context]);
  assert.deepEqual(Object.keys(tree(vm.dir)), ['orgs.json'], 'no key file, no sign-in, no rule');
  assert.equal(mode(orgsPath(vm.dir)), 0o600);
  assert.deepEqual(orgStatus(vm)[0]!.nodes, undefined, 'a node that does not keep the key lists no nodes');
  // laptop lists both nodes admitted
  assert.deepEqual(orgStatus(laptop)[0]!.nodes!.map((n) => [n.name, n.removed]), [['laptop', false], ['vm', false]]);
});

test('Scenario: The same code again — the admission is given again, the entry is not written again, and the same token again joins nothing', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  const first = ok(admit('bluefin', codeOf(vm.me), laptop));
  const files = tree(laptop.dir);
  const again = ok(admit('bluefin', codeOf(vm.me), laptop));
  assert.deepEqual([again.again, again.changed, again.token], [true, false, first.token]);
  assert.deepEqual(tree(laptop.dir), files, 'nothing written');
  joined(vm, first.token);
  const mine = tree(vm.dir);
  assert.equal(ok(offered(first.token, vm)).does, 'nothing');
  const r = ok(join(first.token, vm));
  assert.equal(r.did, 'nothing');
  assert.deepEqual(tree(vm.dir), mine);
});

test('a token pasted with its line broken, as a mail does, is the same token', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  const t = tokenFor(laptop, vm);
  const broken = `${t.slice(0, 80)}\n  ${t.slice(80, 200)}\r\n${t.slice(200)}\n`;
  assert.equal(ok(join(broken, vm)).did, 'join');
});

test('Scenario: Another node\'s admission — the token made for vm is refused on stray, and on a node of vm\'s name with another key; each names the node and key and writes nothing', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const stray = node('stray');
  created(laptop);
  const t = tokenFor(laptop, vm);
  const no = why(join(t, stray));
  assert.ok(no.startsWith(`This admission is for the node vm with the key ${vm.me.key}, and this is stray with the key ${stray.me.key}.`), no);
  assert.match(no, /admit the code this node shows now\.$/);
  assert.deepEqual(readdirSync(stray.dir), []);
  // a machine set up again under vm's name: same name, another key
  const vm2 = node('vm');
  assert.match(why(join(t, vm2)), /^This admission is for the node vm with the key /);
  assert.match(why(offered(t, vm2)), new RegExp(`with the key ${vm.me.key}, and this is vm with the key ${vm2.me.key}`));
  assert.deepEqual(readdirSync(vm2.dir), []);
});

test('Scenario: A signature made with another key — an admission whose entry is Bluefin\'s and whose own signature is Eve\'s is refused, and so is an entry she signed', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const c = created(laptop);
  const eve = newOrgKey();
  const forged = tokenOf(c.entry, admission(vm.me, new Date(tick()).toISOString(), eve));
  assert.match(why(join(forged, vm)), /^The admission is refused: it is not signed with the key of bluefin\.$/);
  const { sig: _, ...rest } = c.entry;
  const evesEntry = signEntry({ ...rest, key: eve.public }, eve);
  const mixed = tokenOf({ ...evesEntry, key: c.entry.key }, admission(vm.me, new Date(tick()).toISOString(), eve));
  assert.match(why(join(mixed, vm)), /^The admission is refused: the entry of bluefin in it is not signed with that organisation's key\.$/);
  assert.deepEqual(readdirSync(vm.dir), []);
});

test('Scenario: An admission changed on its way — a changed entry, garbage, a token that is too long or empty, and a name that is no node: each refused with its sentence, nothing written', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  const t = tokenFor(laptop, vm);
  const body = decode(t);
  const refusals: [string, string, RegExp][] = [
    ['a field of the entry changed', encode({ ...body, entry: { ...(body.entry as object), number: 7 } }), /not signed with that organisation's key/],
    ['the entry replaced by another name', encode({ ...body, entry: { ...(body.entry as object), name: 'harbor' } }), /not signed with that organisation's key/],
    ['the node\'s name changed', encode({ ...body, name: 'stray' }), /not signed with the key of bluefin/],
    ['no entry in it', encode({ name: body.name, key: body.key, at: body.at, sig: body.sig }), /^The admission is refused\. The organisation's entry is refused: it is not an object/],
    ['no node in it', encode({ entry: body.entry }), /^That is not an admission: it names no node\.$/],
    ['not JSON', Buffer.from('this is not json').toString('base64url'), /^That is not a whole admission: it does not read as one\. Copy the line again, from its first character to its last\.$/],
    ['letters it never holds', 'not a token!', /^That is not an admission: `aven org admit` prints one line of letters, digits, `-` and `_`\.$/],
    ['empty', '  \n', /^That is not an admission: `aven org admit` prints one line/],
    ['too long', 'A'.repeat(TOKEN_MAX + 1), /^That is not an admission: `aven org admit` prints one line/],
  ];
  for (const [what, token, sentence] of refusals) {
    assert.match(why(offered(token, vm)), sentence, what);
    assert.match(why(join(token, vm)), sentence, what);
  }
  assert.deepEqual(readdirSync(vm.dir), []);
  const files = tree(laptop.dir);
  // and what this node was given as a code is read as one
  assert.match(why(admit('bluefin', 'vm', laptop)), /^That is not a node's code, which reads `<node name>\.<key>`: `aven org join` without an admission prints it on the node that wants in\.$/);
  assert.match(why(admit('bluefin', `VM.${vm.me.key}`, laptop)), /not a node's code/);
  assert.match(why(admit('bluefin', `vm.${vm.me.key.slice(1)}`, laptop)), /not a node's code/);
  assert.deepEqual(tree(laptop.dir), files, 'nothing admitted');
});

test('Scenario: A code changed on its way — Eve\'s key admitted as vm: the real vm refuses that admission, which shows the swap', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  const eves = newOrgKey().public;
  const swapped = tokenFor(laptop, { ...vm, me: { name: 'vm', key: eves } });
  assert.match(why(join(swapped, vm)), new RegExp(`This admission is for the node vm with the key ${eves}, and this is vm with the key ${vm.me.key}`));
  assert.deepEqual(readdirSync(vm.dir), []);
});

test('Scenario: A second token of the same organisation — the entry is updated and the pin keeps its `at`, its admission and its place; an older one changes nothing', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  const first = tokenFor(laptop, vm);
  const c1 = joined(vm, first);
  ok(setProvider('bluefin', providerAt('https://id.bluefin.example'), laptop));
  const second = tokenFor(laptop, vm); // the same admission, with entry number 2
  assert.equal(ok(offered(second, vm)).does, 'update');
  const r = ok(join(second, vm));
  assert.equal(r.did, 'update');
  assert.equal(r.context.entry.number, 2);
  assert.deepEqual([r.context.at, r.context.admission], [c1.at, c1.admission], 'the stay began at the first join');
  const [c2] = readContexts(vm);
  assert.deepEqual([c2!.entry.number, c2!.at, c2!.admission, c2!.entry.issuer], [2, c1.at, c1.admission, 'https://id.bluefin.example']);
  assert.ok(vm.logs.some((l) => l.includes('and entry 2 held, from a token')));
  // the first token again: it names an entry this node has passed
  assert.equal(ok(offered(first, vm)).does, 'nothing');
  assert.equal(ok(join(first, vm)).did, 'nothing');
  assert.equal(readContexts(vm)[0]!.entry.number, 2);
});

test('Scenario: Another key under a held name — a token of Eve\'s bluefin on a node that holds the first one is refused, names both ids, and nothing changes', () => {
  const laptop = node('laptop');
  const stray = node('stray');
  const vm = node('vm');
  const mine = created(laptop);
  const eves = created(stray);
  joined(vm, tokenFor(laptop, vm));
  const before = tree(vm.dir);
  const evil = tokenFor(stray, vm);
  const no = why(join(evil, vm));
  assert.ok(no.includes(`with the id ${mine.id}`) && no.includes(`to another organisation of that name, with the id ${eves.id}`), no);
  assert.match(no, /`aven org leave bluefin` first, if you mean another\./);
  assert.equal(why(offered(evil, vm)), no);
  assert.deepEqual(tree(vm.dir), before);
  assert.deepEqual(readContexts(vm).map((c) => c.id), [mine.id]);
});

test('two organisations on one node stay apart: bluefin and harbor each have their pin, their key file and their entry', () => {
  const laptop = node('laptop');
  const server = node('server');
  const b = created(laptop, 'bluefin');
  const h = created(server, 'harbor');
  joined(laptop, tokenFor(server, laptop, 'harbor'));
  assert.deepEqual(readContexts(laptop).map((c) => [c.name, c.id, c.keeps]), [['bluefin', b.id, true], ['harbor', h.id, undefined]]);
  assert.deepEqual(readdirSync(pathJoin(laptop.dir, 'org-keys')), ['bluefin.json'], 'only the key it created');
});

test('Scenario: Only the node that keeps the key admits — vm, a member node, and a node that holds nothing, are refused with a sentence each', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const stray = node('stray');
  created(laptop);
  joined(vm, tokenFor(laptop, vm));
  const before = tree(vm.dir);
  assert.equal(why(admit('bluefin', codeOf(stray.me), vm)), 'Only the node that keeps the key of bluefin admits a node, and this one does not: run it on the node where bluefin was created.');
  assert.equal(why(admit('bluefin', codeOf(stray.me), stray)), 'This node holds no organisation bluefin: `aven org join` says how it joins one.');
  assert.deepEqual(tree(vm.dir), before);
  assert.deepEqual(readdirSync(stray.dir), []);
});

test('Scenario: A name already admitted with another key — vm\'s name with a second key is refused until the first key is removed, and then admitted', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const c = created(laptop);
  ok(admit('bluefin', codeOf(vm.me), laptop));
  const again = { name: 'vm', key: newOrgKey().public };
  const before = tree(laptop.dir);
  const no = why(admit('bluefin', codeOf(again), laptop));
  assert.ok(no.startsWith(`bluefin admitted vm with another key (${vm.me.key}, on `), no);
  assert.match(no, /If that machine was set up again, `aven org remove bluefin vm` first, then admit this code\.$/);
  assert.deepEqual(tree(laptop.dir), before);

  const r = ok(remove('bluefin', 'vm', laptop));
  assert.deepEqual(r.entry.removed, [vm.me.key]);
  const a = ok(admit('bluefin', codeOf(again), laptop));
  assert.deepEqual([a.again, a.changed], [false, false], 'its key was never removed: no new entry');
  assert.equal(parseTokenEntry(a.token).number, 2);
  // two admissions of the name `vm` now exist, the first one removed; remove names the one in force
  assert.deepEqual(orgStatus(laptop)[0]!.nodes!.map((n) => [n.name, n.key, n.removed]), [['laptop', laptop.me.key, false], ['vm', vm.me.key, true], ['vm', again.key, false]]);
  // the old key's own code, admitted again while the new one is in force, is the other key under that name
  assert.match(why(admit('bluefin', codeOf(vm.me), laptop)), new RegExp(`bluefin admitted vm with another key \\(${again.key}`));
  assert.equal(c.id, readContexts(laptop)[0]!.id);
});

/** The same machine after `orch hub keygen --rotate`, or set up again: its directory and its name, another key. */
const rekeyed = (n: Node): Node => ({ ...n, me: { name: n.me.name, key: newOrgKey().public } });
/** Whether another node counts `n` by what it shows in an introduction: the admission it holds, under the newest entry. */
const counted = (n: Node, entry: OrgEntry): boolean => isMember(readContexts(n)[0]!.admission, n.me, entry);

test('Scenario: A node whose key changed comes back — removed and admitted by its new code, vm joins with that admission: it holds the new one, its time and its place, and no sign-in made with the old key', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  ok(setProvider('bluefin', providerAt('https://id.bluefin.example'), laptop));
  const c1 = joined(vm, tokenFor(laptop, vm));
  mkdirSync(signinsDir(vm.dir, 'bluefin'), { recursive: true });
  const now = rekeyed(vm);
  assert.equal(counted(now, readContexts(laptop)[0]!.entry), false, 'its admission names the old key');
  assert.match(admittedAsAnother(readContexts(now)[0]!, now.me)!, new RegExp(`^bluefin admitted this node as vm with the key ${vm.me.key}, and it is vm with the key ${now.me.key} now: no other node of bluefin counts it\\. On the node that keeps the key of bluefin, \`aven org remove bluefin vm\` and \`aven org admit bluefin <code>\``));

  ok(remove('bluefin', 'vm', laptop));
  const token = tokenFor(laptop, now);
  // the entry reached it first, by an introduction: the admission is news all the same
  assert.ok(takeEntry(readContexts(laptop)[0]!.entry, now));
  assert.equal(ok(offered(token, now)).does, 'update');
  const r = ok(join(token, now));
  assert.equal(r.did, 'update');
  assert.deepEqual([r.context.admission.key, r.context.at, r.context.id], [now.me.key, c1.at, c1.id]);
  assert.ok(counted(now, readContexts(laptop)[0]!.entry));
  assert.equal(admittedAsAnother(readContexts(now)[0]!, now.me), undefined);
  assert.equal(orgStatus(now)[0]!.removed, false);
  assert.equal(existsSync(signinsDir(vm.dir, 'bluefin')), false, 'a sign-in commits to the key it was made with');
  assert.equal(ok(offered(token, now)).does, 'nothing');
});

test('Scenario: The key of the node that keeps the organisation changes — it removes its old key, admits its new one and joins, like any other node; its present key is still never removed', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  joined(vm, tokenFor(laptop, vm));
  const now = rekeyed(laptop);
  assert.match(why(admit('bluefin', codeOf(now.me), now)), /`aven org remove bluefin laptop` first, then admit this code\.$/);
  ok(remove('bluefin', 'laptop', now));
  const token = ok(admit('bluefin', codeOf(now.me), now)).token;
  assert.equal(ok(join(token, now)).did, 'update');
  const { entry } = readContexts(now)[0]!;
  assert.ok(counted(now, entry) && counted(vm, entry));
  assert.equal(why(remove('bluefin', 'laptop', now)), 'laptop is this node, which keeps the key of bluefin: it leaves with `aven org leave bluefin`, last.');
  assert.match(why(leave('bluefin', now)), /Still admitted: vm\. /);
  ok(remove('bluefin', 'vm', now));
  assert.deepEqual(leave('bluefin', { ...now, ends: true }), { ok: true, ended: true });
});

test('Scenario: Restoring the key — orgs.json and org-keys/ put back on a new machine: it admits, removes and, admitted by its new code, is a member node; the key file alone does nothing, and each verb says what is missing', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  joined(vm, tokenFor(laptop, vm));
  const files = tree(laptop.dir);
  const anew = node('laptop');
  mkdirSync(pathJoin(anew.dir, 'org-keys'));
  writeFileSync(orgKeyPath(anew.dir, 'bluefin'), files['org-keys/bluefin.json']!);
  for (const r of [admit('bluefin', codeOf(anew.me), anew), remove('bluefin', 'vm', anew), setProvider('bluefin', providerAt('https://id.bluefin.example'), anew), create('bluefin', anew)]) {
    assert.match(why(r), /org-keys\/bluefin\.json holds the key of an organisation bluefin, and orgs\.json does not hold bluefin\. If the key came from a backup, put back the orgs\.json saved with it;/);
  }
  writeFileSync(orgsPath(anew.dir), files['orgs.json']!);
  ok(remove('bluefin', 'laptop', anew));
  ok(join(ok(admit('bluefin', codeOf(anew.me), anew)).token, anew));
  const { entry } = readContexts(anew)[0]!;
  assert.ok(counted(anew, entry) && counted(vm, entry));
  assert.ok(takeEntry(entry, vm), 'vm takes what the new machine signs');
});

test('Scenario: Restored without its own orgs.json — that of a member node serves: the entry is the organisation\'s, and the admission becomes the new machine\'s', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  joined(vm, tokenFor(laptop, vm));
  const anew = node('laptop');
  mkdirSync(pathJoin(anew.dir, 'org-keys'));
  writeFileSync(orgKeyPath(anew.dir, 'bluefin'), readFileSync(orgKeyPath(laptop.dir, 'bluefin')));
  writeFileSync(orgsPath(anew.dir), readFileSync(orgsPath(vm.dir)));
  ok(remove('bluefin', 'laptop', anew));
  ok(join(ok(admit('bluefin', codeOf(anew.me), anew)).token, anew));
  assert.ok(counted(anew, readContexts(anew)[0]!.entry));
});

test('Scenario: A key keeps its name — server\'s key is refused as `attic`, in force or removed, so one name never stands for two machines; with a new key the machine takes the new name', () => {
  const laptop = node('laptop');
  const server = node('server');
  created(laptop);
  ok(admit('bluefin', codeOf(server.me), laptop));
  const attic = { name: 'attic', key: server.me.key };
  const refused = new RegExp(`^bluefin admitted this key as server, on \\S+, and a key keeps the name it was admitted under\\. A machine that takes another name takes a new key with it: \`orch hub keygen --rotate\` there, then admit the code it shows\\.$`);
  assert.match(why(admit('bluefin', codeOf(attic), laptop)), refused);
  ok(remove('bluefin', 'server', laptop));
  const second = { name: 'server', key: newOrgKey().public };
  ok(admit('bluefin', codeOf(second), laptop));
  const before = tree(laptop.dir);
  assert.match(why(admit('bluefin', codeOf(attic), laptop)), refused);
  assert.deepEqual(tree(laptop.dir), before);
  ok(admit('bluefin', codeOf({ name: 'attic', key: newOrgKey().public }), laptop));
  const inForce = orgStatus(laptop)[0]!.nodes!.filter((n) => !n.removed).map((n) => n.name);
  assert.deepEqual(inForce, ['laptop', 'server', 'attic']);
  assert.equal(ok(remove('bluefin', 'server', laptop)).key, second.key);
  // a node that took another name and kept its key is told both ways back
  assert.match(admittedAsAnother(readContexts(laptop)[0]!, { name: 'desk', key: laptop.me.key })!, /Give it its name back, or a new key \(`orch hub keygen --rotate`\), and then: on the node/);
});
function parseTokenEntry(token: string): OrgEntry {
  const t = parseToken(token);
  assert.ok(!('why' in t), 'why' in t ? t.why : '');
  return (t as Exclude<typeof t, { why: string }>).entry;
}
/** The private key of the organisation `n` keeps: what no token and no log may carry. */
function readKey(n: Node, org = 'bluefin'): { public: string; private: string } {
  return (JSON.parse(readFileSync(orgKeyPath(n.dir, org), 'utf8')) as { key: { public: string; private: string } }).key;
}

// ── remove ──────────────────────────────────────────────────────────────────────────────────────

test('Scenario: Removing a node — the next entry names its key as removed; the removed node is told by an entry it takes, and counts itself removed', () => {
  const laptop = node('laptop');
  const stray = node('stray');
  const vm = node('vm');
  const c = created(laptop);
  joined(stray, tokenFor(laptop, stray));
  joined(vm, tokenFor(laptop, vm));
  const r = ok(remove('bluefin', 'stray', laptop));
  assert.equal(r.key, stray.me.key);
  assert.deepEqual([r.entry.number, r.entry.removed, r.entry.key], [2, [stray.me.key], c.id]);
  assert.ok(entryHolds(r.entry));
  const [now] = readContexts(laptop);
  assert.deepEqual(now!.entry, r.entry, 'the pin holds the next entry');
  assert.deepEqual([now!.at, now!.admission, now!.id], [c.at, c.admission, c.id], 'nothing else of the pin moves');
  assert.deepEqual(orgStatus(laptop)[0]!.nodes!.map((n) => [n.name, n.removed]), [['laptop', false], ['stray', true], ['vm', false]], 'its admission is kept, marked removed');
  // vm and stray take the entry when it reaches them
  assert.equal(orgStatus(stray)[0]!.removed, false);
  assert.equal(takeEntry(r.entry, stray)!.entry.number, 2);
  assert.equal(orgStatus(stray)[0]!.removed, true, 'it knows it was removed, and keeps its context');
  assert.deepEqual(held(stray), ['bluefin']);
  assert.equal(takeEntry(r.entry, vm)!.entry.removed.length, 1);
  assert.equal(orgStatus(vm)[0]!.removed, false);
});

test('Scenario: A node never admitted, Scenario: The node that keeps the key itself, and a node removed already — nothing is written, each with its sentence', () => {
  const laptop = node('laptop');
  const stray = node('stray');
  const vm = node('vm');
  created(laptop);
  ok(admit('bluefin', codeOf(stray.me), laptop));
  ok(remove('bluefin', 'stray', laptop));
  const before = tree(laptop.dir);
  assert.equal(why(remove('bluefin', 'buildbox', laptop)), 'buildbox was never admitted to bluefin.');
  assert.equal(why(remove('bluefin', 'laptop', laptop)), 'laptop is this node, which keeps the key of bluefin: it leaves with `aven org leave bluefin`, last.');
  assert.equal(why(remove('bluefin', 'stray', laptop)), 'stray was removed from bluefin already.');
  assert.match(why(remove('harbor', 'stray', laptop)), /^This node holds no organisation harbor:/);
  assert.match(why(remove('..', 'stray', laptop)), /^Nothing done: the name `\.\.` is not 1 to 32/);
  assert.deepEqual(tree(laptop.dir), before);
  // Scenario: Removing on another node
  joined(vm, tokenFor(laptop, vm));
  assert.equal(why(remove('bluefin', 'laptop', vm)), 'Only the node that keeps the key of bluefin removes a node, and this one does not: run it on the node where bluefin was created.');
});

test('Scenario: One removal too many — 256 removed keys are named, the 257th is refused with one sentence, and the entry stays as it is', () => {
  const laptop = node('laptop');
  const c = created(laptop);
  const names = Array.from({ length: REMOVED_MAX + 1 }, (_, i) => `n${i}`);
  for (const n of names) ok(admit('bluefin', `${n}.${newOrgKey().public}`, laptop));
  for (const n of names.slice(0, REMOVED_MAX)) ok(remove('bluefin', n, laptop));
  const full = readContexts(laptop)[0]!.entry;
  assert.deepEqual([full.removed.length, full.number], [REMOVED_MAX, REMOVED_MAX + 1]);
  const before = tree(laptop.dir);
  assert.equal(why(remove('bluefin', `n${REMOVED_MAX}`, laptop)), `Nothing removed: an entry names at most ${REMOVED_MAX} removed keys, and that of bluefin names ${REMOVED_MAX}.`);
  assert.deepEqual(tree(laptop.dir), before);
  assert.equal(readContexts(laptop)[0]!.id, c.id);
});

test('Scenario: Re-admitting a removed node, then Scenario: Joining again after a removal — the next entry no longer names it, and the node takes that entry and keeps its pin, its time and its sign-ins', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  const c1 = joined(vm, tokenFor(laptop, vm));
  const kept = pathJoin(signinsDir(vm.dir, 'bluefin'), 'owen.json');
  mkdirSync(signinsDir(vm.dir, 'bluefin'), { recursive: true });
  writeFileSync(kept, '{"owen": "signed in"}');
  const removal = ok(remove('bluefin', 'vm', laptop));
  assert.ok(takeEntry(removal.entry, vm));
  assert.equal(orgStatus(vm)[0]!.removed, true);

  const a = ok(admit('bluefin', codeOf(vm.me), laptop));
  assert.deepEqual([a.changed, a.again], [true, false], 'the entry changed, and the admission was made before');
  const entry = parseTokenEntry(a.token);
  assert.deepEqual([entry.number, entry.removed], [3, []]);
  assert.ok(entryHolds(entry));
  assert.equal(readContexts(laptop)[0]!.entry.number, 3);
  assert.deepEqual(orgStatus(laptop)[0]!.nodes!.find((n) => n.name === 'vm')!.removed, false);
  // the same code once more: the admission again, no third entry
  assert.deepEqual([ok(admit('bluefin', codeOf(vm.me), laptop)).again, readContexts(laptop)[0]!.entry.number], [true, 3]);

  const r = ok(join(a.token, vm));
  assert.equal(r.did, 'update');
  assert.equal(r.context.entry.number, 3);
  assert.deepEqual([r.context.at, r.context.admission], [c1.at, c1.admission]);
  assert.equal(orgStatus(vm)[0]!.removed, false);
  assert.equal(readFileSync(kept, 'utf8'), '{"owen": "signed in"}', 'its sign-ins stay: only the provider\'s change takes them');
});

test('a node that was removed and has not been told still holds an entry that does not name it, and an older entry never un-removes it', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  joined(vm, tokenFor(laptop, vm));
  const removal = ok(remove('bluefin', 'vm', laptop)).entry;
  const older = readContexts(vm)[0]!.entry;
  assert.ok(takeEntry(removal, vm));
  assert.equal(takeEntry(older, vm), undefined);
  assert.equal(orgStatus(vm)[0]!.removed, true);
});

// ── setProvider ─────────────────────────────────────────────────────────────────────────────────

test('Scenario: A provider named later — the next entry names it, the id, the admissions and the removed keys stay; the same again changes nothing; none takes it away', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const c = created(laptop);
  ok(admit('bluefin', codeOf(vm.me), laptop));
  ok(remove('bluefin', 'vm', laptop));
  const p = providerAt('https://id.bluefin.example', { operators: 'aven-operators' });
  const r = ok(setProvider('bluefin', p, laptop));
  assert.equal(r.changed, true);
  assert.deepEqual([r.entry.number, r.entry.issuer, r.entry.clientId, r.entry.operators, r.entry.groupsClaim, r.entry.signInHours], [3, 'https://id.bluefin.example', 'aven-nodes', 'aven-operators', 'groups', 12]);
  assert.deepEqual([r.entry.key, r.entry.removed], [c.id, [vm.me.key]], 'its id and its removed keys');
  assert.ok(entryHolds(r.entry));
  const [now] = readContexts(laptop);
  assert.deepEqual([now!.id, now!.admission, now!.at], [c.id, c.admission, c.at]);
  assert.equal(orgStatus(laptop)[0]!.nodes!.length, 2, 'its nodes\' admissions stay');

  const files = tree(laptop.dir);
  const same = ok(setProvider('bluefin', p, laptop));
  assert.deepEqual([same.changed, same.entry], [false, r.entry]);
  assert.deepEqual(tree(laptop.dir), files, 'no entry written');

  const none = ok(setProvider('bluefin', undefined, laptop));
  assert.deepEqual([none.changed, none.entry.number, none.entry.issuer, none.entry.removed], [true, 4, undefined, [vm.me.key]]);
  assert.equal(ok(setProvider('bluefin', undefined, laptop)).changed, false);
  assert.equal(readContexts(laptop)[0]!.entry.number, 4);
});

test('a provider that is no provider, on a node that does not keep the key or does not hold the organisation: refused with a sentence and nothing is written', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  joined(vm, tokenFor(laptop, vm));
  const before = tree(laptop.dir);
  assert.match(why(setProvider('bluefin', { ...providerAt('https://id.bluefin.example'), issuer: 'http://id.bluefin.example' }, laptop)), /issuer/);
  assert.deepEqual(tree(laptop.dir), before);
  const mine = tree(vm.dir);
  assert.equal(why(setProvider('bluefin', providerAt('https://id.bluefin.example'), vm)), 'Only the node that keeps the key of bluefin names its provider, and this one does not: run it on the node where bluefin was created.');
  assert.match(why(setProvider('harbor', undefined, vm)), /^This node holds no organisation harbor:/);
  assert.deepEqual(tree(vm.dir), mine);
});

test('Scenario: Sign-ins under the old provider — a new issuer or client deletes the sign-ins made under the old one and keeps the rules, the other organisation\'s sign-ins and the admissions; a new `operators` or `signInHours` alone deletes none', () => {
  const laptop = node('laptop');
  created(laptop);
  created(laptop, 'harbor');
  const rules = pathJoin(laptop.dir, 'rules.json');
  writeFileSync(rules, '{"rules": ["bluefin"]}');
  const signIn = (org: string): string => {
    const dir = signinsDir(laptop.dir, org);
    mkdirSync(dir, { recursive: true });
    const file = pathJoin(dir, 'owen.json');
    writeFileSync(file, '{}');
    return file;
  };
  const harbor = signIn('harbor');
  ok(setProvider('bluefin', providerAt('https://id.bluefin.example'), laptop));
  const bluefin = signIn('bluefin');
  ok(setProvider('bluefin', providerAt('https://id.bluefin.example', { operators: 'ops', signInHours: 6 }), laptop));
  assert.equal(existsSync(bluefin), true, 'operators and signInHours are no reason to sign in again');
  ok(setProvider('bluefin', providerAt('https://id.bluefin.example', { clientId: 'other-client' }), laptop));
  assert.equal(existsSync(bluefin), false, 'another client');
  assert.equal(existsSync(signinsDir(laptop.dir, 'bluefin')), false);
  const again = signIn('bluefin');
  ok(setProvider('bluefin', providerAt('https://id.harbor.example', { clientId: 'other-client' }), laptop));
  assert.equal(existsSync(again), false, 'another issuer');
  assert.ok(laptop.logs.some((l) => l.includes('organisation bluefin: its provider changed')));
  const third = signIn('bluefin');
  ok(setProvider('bluefin', undefined, laptop));
  assert.equal(existsSync(third), false, 'none');
  assert.equal(existsSync(harbor), true, 'another organisation\'s sign-ins');
  assert.equal(readFileSync(rules, 'utf8'), '{"rules": ["bluefin"]}');
  assert.equal(orgStatus(laptop).find((c) => c.name === 'bluefin')!.nodes!.length, 1);
});

// ── leave ───────────────────────────────────────────────────────────────────────────────────────

test('Scenario: Leaving — a member node deletes its sign-ins there and its pin, the last pin takes orgs.json with it, and the keeper still counts it until it is removed', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  const token = tokenFor(laptop, vm);
  joined(vm, token);
  mkdirSync(signinsDir(vm.dir, 'bluefin'), { recursive: true });
  writeFileSync(pathJoin(signinsDir(vm.dir, 'bluefin'), 'owen.json'), '{}');
  assert.deepEqual(ok(leave('bluefin', vm)), { ok: true, ended: false });
  assert.deepEqual(held(vm), []);
  assert.equal(existsSync(signinsDir(vm.dir, 'bluefin')), false);
  assert.equal(existsSync(orgsPath(vm.dir)), false, 'as if it never joined one');
  assert.deepEqual(orgStatus(laptop)[0]!.nodes!.map((n) => [n.name, n.removed]), [['laptop', false], ['vm', false]]);
  assert.match(why(leave('bluefin', vm)), /^This node holds no organisation bluefin\.$/);
  assert.match(why(leave('..', vm)), /^Nothing left: the name `\.\.` is not 1 to 32/);
  // Scenario: Leaving and joining again — the entry is shown afresh and the pin has a new time
  const first = readContexts(laptop)[0]!.at;
  assert.equal(ok(offered(token, vm)).does, 'join');
  const again = joined(vm, token);
  assert.ok(Date.parse(again.at) > Date.parse(first));
});

test('Scenario: Leaving and joining again — sign-ins left by a stay that ended halfway count for nothing in the next one', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  const token = tokenFor(laptop, vm);
  const leftover = pathJoin(signinsDir(vm.dir, 'bluefin'), 'owen.json');
  mkdirSync(signinsDir(vm.dir, 'bluefin'), { recursive: true });
  writeFileSync(leftover, '{}');
  joined(vm, token);
  assert.equal(existsSync(leftover), false);
});

test('Scenario: The node that keeps the key, while others are admitted — leaving is refused, names them, and nothing changes; a node already removed is not named', () => {
  const laptop = node('laptop');
  const server = node('server');
  const vm = node('vm');
  created(laptop);
  ok(admit('bluefin', codeOf(server.me), laptop));
  ok(admit('bluefin', codeOf(vm.me), laptop));
  const before = tree(laptop.dir);
  const no = why(leave('bluefin', laptop));
  assert.equal(no, 'This node keeps the key of bluefin: if it left, nobody could admit or remove a node of bluefin any more. Still admitted: server, vm. Remove them first (`aven org remove bluefin <node>`), then leave.');
  assert.equal((leave('bluefin', laptop) as { asks?: string }).asks, undefined);
  assert.equal(why(leave('bluefin', { ...laptop, ends: true })), no, 'confirming changes nothing here');
  assert.deepEqual(tree(laptop.dir), before);
  ok(remove('bluefin', 'server', laptop));
  assert.match(why(leave('bluefin', laptop)), /Still admitted: vm\./);
});

test('Scenario: The last node leaves — the keeper alone asks once more (`asks: \'ends\'`), changes nothing without it, and with it deletes the key file, the pin and the sign-ins', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  ok(admit('bluefin', codeOf(vm.me), laptop));
  ok(remove('bluefin', 'vm', laptop));
  mkdirSync(signinsDir(laptop.dir, 'bluefin'), { recursive: true });
  writeFileSync(pathJoin(signinsDir(laptop.dir, 'bluefin'), 'mira.json'), '{}');
  const before = tree(laptop.dir);
  const asked = leave('bluefin', laptop) as Refused & { asks?: string };
  assert.equal(asked.ok, false);
  assert.equal(asked.asks, 'ends');
  assert.equal(asked.why, 'This node keeps the key of bluefin and is its last node: leaving ends the organisation, and its key is deleted for good.');
  assert.deepEqual(tree(laptop.dir), before, 'had she answered no, nothing would have changed');
  assert.deepEqual(ok(leave('bluefin', { ...laptop, ends: true })), { ok: true, ended: true });
  assert.deepEqual(held(laptop), []);
  assert.equal(existsSync(orgKeyPath(laptop.dir, 'bluefin')), false);
  assert.equal(existsSync(signinsDir(laptop.dir, 'bluefin')), false);
  assert.ok(laptop.logs.some((l) => l.includes('organisation bluefin left: it ends, and its key is deleted')));
  // the name is free again, and the new organisation has another key
  assert.ok(created(laptop).id, 'the name is free again');
});

test('Scenario: The key file is lost — the node goes on as a member node, and nobody can admit, remove or name a provider; it leaves without asking', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const c = created(laptop);
  joined(vm, tokenFor(laptop, vm));
  rmSync(orgKeyPath(laptop.dir, 'bluefin'));
  assert.deepEqual(readContexts(laptop).map((x) => [x.id, x.keeps]), [[c.id, undefined]]);
  assert.equal(orgStatus(laptop)[0]!.nodes, undefined);
  for (const r of [admit('bluefin', codeOf(vm.me), laptop), remove('bluefin', 'vm', laptop), setProvider('bluefin', undefined, laptop)]) assert.match(why(r), /^Only the node that keeps the key of bluefin /);
  assert.deepEqual(ok(leave('bluefin', laptop)), { ok: true, ended: false });
});

test('a key file of another organisation under the same name is not this pin\'s: the node does not keep the key of the organisation it holds', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const stray = node('stray');
  created(laptop);
  created(stray);
  joined(vm, tokenFor(laptop, vm));
  mkdirSync(pathJoin(vm.dir, 'org-keys'));
  writeFileSync(orgKeyPath(vm.dir, 'bluefin'), readFileSync(orgKeyPath(stray.dir, 'bluefin')));
  assert.equal(readContexts(vm)[0]!.keeps, undefined);
  assert.match(why(remove('bluefin', 'stray', vm)), /^Only the node that keeps the key/);
  assert.deepEqual(ok(leave('bluefin', vm)), { ok: true, ended: false });
  assert.equal(existsSync(orgKeyPath(vm.dir, 'bluefin')), true, 'a key it does not hold for this organisation is not deleted with it');
});

// ── the bot's side ──────────────────────────────────────────────────────────────────────────────

test('takeEntry takes only a newer, rightly signed entry of the pinned key, whoever handed it over', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const stray = node('stray');
  const c = created(laptop);
  joined(vm, tokenFor(laptop, vm));
  const eve = newOrgKey();
  const eves = created(stray);
  const next = ok(remove('bluefin', 'vm', laptop)).entry; // number 2
  ok(admit('bluefin', codeOf(vm.me), laptop));
  const newest = readContexts(laptop)[0]!.entry; // number 3
  assert.equal(newest.number, 3);
  const before = tree(vm.dir);
  const { sig: _, ...rest } = next;

  // not of this node's organisations, not its key, not signed by it, not newer
  assert.equal(takeEntry({ ...next, name: 'harbor' }, vm), undefined, 'a name it does not hold');
  assert.equal(takeEntry(signEntry({ ...rest, key: eve.public, number: 9 }, eve), vm), undefined, 'Eve\'s entry of that name, numbered 9');
  assert.equal(takeEntry({ ...eves.entry, number: 9 }, vm), undefined, 'another organisation\'s, its number changed');
  assert.equal(takeEntry({ ...next, number: 9 }, vm), undefined, 'a number the key did not sign');
  assert.equal(takeEntry({ ...next, removed: [] }, vm), undefined, 'a removal taken out');
  assert.equal(takeEntry(c.entry, vm), undefined, 'the entry it holds');
  assert.deepEqual(tree(vm.dir), before, 'nothing written');

  // a newer one is taken, and the context says so; an older one after it is not
  const taken = takeEntry(newest, vm)!;
  assert.deepEqual([taken.entry.number, taken.id, taken.name, taken.keeps], [3, c.id, 'bluefin', undefined]);
  assert.deepEqual(readContexts(vm)[0], taken);
  assert.equal(takeEntry(next, vm), undefined, 'Scenario: An older entry after a newer one');
  assert.equal(readContexts(vm)[0]!.entry.number, 3);
  assert.equal(takeEntry(newest, vm), undefined, 'the same twice');
  // the node that keeps the key holds the newest already
  assert.equal(takeEntry(newest, laptop), undefined);
});

test('takeEntry on the node that keeps the key says so, and one that skips a number is taken all the same', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const c = created(laptop);
  joined(vm, tokenFor(laptop, vm));
  const key = readKey(laptop);
  const { sig: _, ...rest } = c.entry;
  const far = signEntry({ ...rest, number: 40, at: new Date(tick()).toISOString() }, key);
  const taken = takeEntry(far, laptop)!;
  assert.deepEqual([taken.entry.number, taken.keeps], [40, true]);
  assert.equal(takeEntry(far, vm)!.entry.number, 40);
});

test('Scenario: The provider changes — an entry that names another issuer deletes the sign-ins made under the old one; one that changes `operators` alone deletes none', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  ok(setProvider('bluefin', providerAt('https://id.bluefin.example'), laptop));
  joined(vm, tokenFor(laptop, vm));
  const owen = pathJoin(signinsDir(vm.dir, 'bluefin'), 'owen.json');
  mkdirSync(signinsDir(vm.dir, 'bluefin'), { recursive: true });
  writeFileSync(owen, '{}');
  const ops = ok(setProvider('bluefin', providerAt('https://id.bluefin.example', { operators: 'ops', signInHours: 4 }), laptop)).entry;
  assert.ok(takeEntry(ops, vm));
  assert.equal(existsSync(owen), true, 'a new operators group or sign-in time alone');
  const other = ok(setProvider('bluefin', providerAt('https://id.harbor.example'), laptop)).entry;
  assert.ok(takeEntry(other, vm));
  assert.equal(existsSync(owen), false, 'another issuer');
  assert.deepEqual(held(vm), ['bluefin'], 'vm stays a member node');
  assert.ok(vm.logs.some((l) => l.includes('its provider changed, so the sign-ins made on this node under the old one are deleted')));
});

test('a node that leaves and joins an organisation of that name again is not taken by an entry of the first one', () => {
  const laptop = node('laptop');
  const stray = node('stray');
  const vm = node('vm');
  created(laptop);
  const entry = ok(setProvider('bluefin', providerAt('https://id.bluefin.example'), laptop)).entry;
  joined(vm, tokenFor(laptop, vm));
  ok(leave('bluefin', vm));
  created(stray);
  joined(vm, tokenFor(stray, vm));
  assert.equal(takeEntry(entry, vm), undefined);
});

// ── what is read ────────────────────────────────────────────────────────────────────────────────

test('readContexts: none without orgs.json, and the log says nothing', () => {
  const vm = node('vm');
  assert.deepEqual(readContexts(vm), []);
  assert.deepEqual(readContexts({ ...vm, rules: false }), []);
  assert.deepEqual(vm.logs, []);
  assert.deepEqual(orgStatus(vm), []);
});

test('Scenario: Rules turned off later — readContexts is empty and says so once per read, deletes nothing, and with RULES=1 again every context is back', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const b = created(laptop);
  created(laptop, 'harbor');
  joined(vm, tokenFor(laptop, vm));
  const before = tree(laptop.dir);
  assert.deepEqual(readContexts({ ...laptop, rules: false }), []);
  assert.deepEqual(laptop.logs.filter((l) => l.startsWith('WARN')), ['WARN RULES is off: this node counts none of its organisations (bluefin, harbor) until RULES=1; nothing is deleted.']);
  readContexts({ ...laptop, rules: false });
  assert.equal(laptop.logs.filter((l) => l.startsWith('WARN')).length, 2, 'once per read');
  assert.deepEqual(tree(laptop.dir), before);
  const back = readContexts(laptop);
  assert.deepEqual(back.map((c) => [c.name, c.keeps]), [['bluefin', true], ['harbor', true]]);
  assert.equal(back[0]!.id, b.id);
  // what the status shows is what the files hold, whatever the rules
  assert.equal(orgStatus({ ...laptop, rules: false } as Node).length, 2);
});

test('Scenario: orgStatus — a keeper lists every node admitted and the removed marked; a member lists none and says whether it was removed', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const stray = node('stray');
  const c = created(laptop);
  const tv = tokenFor(laptop, vm);
  ok(admit('bluefin', codeOf(stray.me), laptop));
  ok(remove('bluefin', 'stray', laptop));
  const [s] = orgStatus(laptop);
  assert.deepEqual([s!.name, s!.id, s!.removed, s!.entry.number], ['bluefin', c.id, false, 2]);
  assert.deepEqual(s!.nodes!.map(({ name, key, removed }) => [name, key, removed]), [['laptop', laptop.me.key, false], ['vm', vm.me.key, false], ['stray', stray.me.key, true]]);
  assert.ok(s!.nodes!.every((n) => !Number.isNaN(Date.parse(n.at))));
  joined(vm, tv);
  const [m] = orgStatus(vm);
  assert.deepEqual([m!.removed, m!.nodes, m!.admission.name], [false, undefined, 'vm']);
});

test('entryRows says what an entry says, the id last, for whoever confirms it', () => {
  const laptop = node('laptop');
  const c = created(laptop);
  assert.deepEqual(entryRows(c.entry), [['organisation', 'bluefin'], ['people', 'none: it names no identity provider, so its rules name its nodes'], ['id', c.id]]);
  const vm = node('vm');
  ok(admit('bluefin', codeOf(vm.me), laptop));
  ok(remove('bluefin', 'vm', laptop));
  const e = ok(setProvider('bluefin', providerAt('https://id.bluefin.example', { operators: 'aven-operators' }), laptop)).entry;
  assert.deepEqual(entryRows(e), [
    ['organisation', 'bluefin'],
    ['people sign in at', 'https://id.bluefin.example'],
    ['client', 'aven-nodes'],
    ['operators', 'the group aven-operators (claim `groups`)'],
    ['a sign-in lasts', '12 hours from its last token'],
    ['removed', '1 node key(s)'],
    ['id', c.id],
  ]);
});

test('a write keeps the organisations of the file it did not touch: an entry taken for bluefin and a join of harbor both stay', () => {
  const laptop = node('laptop');
  const server = node('server');
  const b = created(laptop);
  const h = created(server, 'harbor');
  // the bot takes an entry for bluefin, the command line joins harbor: each write starts from the file as it is
  const entry = ok(setProvider('bluefin', providerAt('https://id.bluefin.example'), laptop)).entry;
  joined(laptop, tokenFor(server, laptop, 'harbor'));
  assert.deepEqual(readContexts(laptop).map((c) => [c.name, c.entry.number]), [['bluefin', entry.number], ['harbor', 1]]);
  assert.equal(b.id === h.id, false);
});

// ── a file that does not read ───────────────────────────────────────────────────────────────────

test('A broken orgs.json is a refusal that names the file, never an empty list: no verb overwrites it', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  const c = created(laptop);
  const good = readFileSync(orgsPath(laptop.dir), 'utf8');
  const pin = JSON.parse(good) as Record<string, { key: string; entry: OrgEntry; at: string; admission: unknown }>;
  const token = tokenFor(laptop, vm);
  const bad: [string, string, RegExp][] = [
    ['not JSON', '{"bluefin": ', /orgs\.json is not a valid orgs\.json: it is not JSON\.$/],
    ['an array', '[]', /is not a valid orgs\.json: it is not an object of organisations by name\.$/],
    ['an organisation that is no object', '{"bluefin": 3}', /`bluefin` is not \{"key", "entry", "at", "admission"\}\.$/],
    ['an entry that is none', JSON.stringify({ bluefin: { ...pin.bluefin, entry: {} } }), /`bluefin`: The organisation's entry is refused/],
    ['another name\'s entry', JSON.stringify({ harbor: pin.bluefin }), /`harbor` holds the entry of `bluefin`\.$/],
    ['an entry a field of which changed', JSON.stringify({ bluefin: { ...pin.bluefin, entry: { ...pin.bluefin!.entry, number: 5 } } }), /the entry of `bluefin` is not signed with the key it is pinned to\.$/],
    ['a pin to another key', JSON.stringify({ bluefin: { ...pin.bluefin, key: newOrgKey().public } }), /not signed with the key it is pinned to\.$/],
    ['no admission', JSON.stringify({ bluefin: { ...pin.bluefin, admission: undefined } }), /`bluefin` lacks its "at" or its "admission"\.$/],
    ['an admission of another key', JSON.stringify({ bluefin: { ...pin.bluefin, admission: admission(laptop.me, c.at, newOrgKey()) } }), /lacks its "at" or its "admission"\./],
    ['no time', JSON.stringify({ bluefin: { ...pin.bluefin, at: 'yesterday-ish' } }), /lacks its "at" or its "admission"\./],
  ];
  for (const [what, text, sentence] of bad) {
    writeFileSync(orgsPath(laptop.dir), text);
    for (const run of [
      () => readContexts(laptop), () => orgStatus(laptop), () => create('harbor', laptop), () => uncreatable('harbor', laptop), () => admit('bluefin', codeOf(vm.me), laptop),
      () => remove('bluefin', 'vm', laptop), () => setProvider('bluefin', undefined, laptop), () => leave('bluefin', laptop), () => join(token, { ...laptop, me: vm.me }),
      () => takeEntry(c.entry, laptop), () => readContexts({ ...laptop, rules: false }),
    ]) assert.throws(run, sentence, what);
    assert.equal(readFileSync(orgsPath(laptop.dir), 'utf8'), text, `${what}: left as it was`);
  }
  assert.deepEqual(readdirSync(laptop.dir).sort(), ['org-keys', 'orgs.json']);
});

test('A key file that does not read is a refusal that names it, and an admission is never made with a half-read key', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  created(laptop);
  const path = orgKeyPath(laptop.dir, 'bluefin');
  for (const text of ['not json', '{"v": 1}', JSON.stringify({ v: 1, key: { public: 'x' }, admitted: [] }), JSON.stringify({ v: 1, key: { public: 'x', private: 'y' }, admitted: [{}] })]) {
    writeFileSync(path, text);
    assert.throws(() => admit('bluefin', codeOf(vm.me), laptop), /(is not a valid organisation's key file\.|organisation's key file: it is not JSON\.)$/, text);
    assert.throws(() => readContexts(laptop), /key file/, text);
    assert.equal(readFileSync(path, 'utf8'), text);
  }
});

// ── the own organisation (own-organisation D1) ──────────────────────────────────────────────────────────────

test('Scenario: Leaving the own one — `aven org leave vm` on vm, whose own organisation it is, is refused naming DEFAULT_ORG, and vm still holds vm; the mark survives a join and a newer entry', () => {
  const vm = node('vm');
  ok(create('vm', vm));
  assert.equal(readContexts(vm)[0]!.own, undefined);
  ok(markOwn('vm', vm));
  const before = tree(vm.dir);
  assert.equal(why(leave('vm', { ...vm, ends: true })), "vm is this node's own organisation, and the own one is not left: set DEFAULT_ORG to another organisation this node holds and restart it, which makes that one its own; then vm can be left.");
  assert.deepEqual(tree(vm.dir), before, 'nothing written');
  // Another organisation joined and its newer entry taken: the mark stays where it was.
  const laptop = node('laptop');
  ok(create('bluefin', laptop));
  ok(join(tokenFor(laptop, vm), vm));
  ok(setProvider('bluefin', providerAt('https://id.bluefin.example'), laptop));
  takeEntry(pinsIn(laptop.dir).get('bluefin')!.entry, vm);
  assert.deepEqual(readContexts(vm).map((c) => [c.name, c.own]), [['vm', true], ['bluefin', undefined]]);
});

test('markOwn moves the one mark; an organisation not held is refused; two marks in orgs.json are a broken file', () => {
  const vm = node('vm');
  ok(create('vm', vm));
  ok(create('harbor', vm));
  ok(markOwn('vm', vm));
  ok(markOwn('harbor', vm));
  assert.deepEqual([...pinsIn(vm.dir)].map(([n, p]) => [n, p.own]), [['vm', undefined], ['harbor', true]]);
  assert.match(why(markOwn('bluefin', vm)), /^This node holds no organisation bluefin/);
  const raw = JSON.parse(readFileSync(orgsPath(vm.dir), 'utf8'));
  raw.vm.own = true;
  writeFileSync(orgsPath(vm.dir), JSON.stringify(raw));
  assert.throws(() => pinsIn(vm.dir), /vm and harbor are both marked "own": a node has one own organisation\./);
});

test('`alone`: the node that keeps the key and admitted nobody else, or only nodes it removed since; a member that joined is never alone', () => {
  const laptop = node('laptop');
  const vm = node('vm');
  ok(create('bluefin', laptop));
  assert.equal(readContexts(laptop)[0]!.alone, true);
  ok(join(tokenFor(laptop, vm), vm));
  assert.equal(readContexts(laptop)[0]!.alone, undefined, 'vm is admitted');
  assert.equal(readContexts(vm)[0]!.alone, undefined, 'vm keeps no key: laptop is another member');
  ok(remove('bluefin', 'vm', laptop));
  assert.equal(readContexts(laptop)[0]!.alone, true, 'vm removed');
});
