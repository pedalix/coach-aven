// An organisation's key, its entry and its admissions (OpenSpec `organisation-membership`, task 10.3). Keys are made
// in the test, but for the fixed vectors, which hold what is signed to its bytes: a release that signed another text
// would make every admission out there worthless.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  admission, admissionHolds, codeOf, entryFrom, entryHolds, isMember, newOrgKey, parseAdmission, parseCode, parseToken, signEntry, takes, tokenOf,
  TOKEN_MAX, type OrgKey, type Unsigned,
} from './admission.js';
import { REMOVED_MAX, type OrgEntry } from './entry.js';

/** The fixed vectors' signatures, made once with the example key of RFC 8037 (appendix A). */
const VECTORS = [
  'Ae4rZD6-l69ivIU8itfvsQc6-WZLdQBI7_qvcQ_HoTCv4mm7lrDQzECjOl1YXJzSW2I7u5KOYSaWK7PhENrfDw',
  'ZaxwfBf3fiQWTcAKsvROcEAHQ6-ZmxXdyzzc4z2lre68-UuWOfu_6cQ2X5Asx9jXfOjh_Wakhnlguyl20QpHBg',
  'bWk9JRTddJsC1-hUOwc9x8wMIWTv6Fbma5Ca5T5SNDdizx3msq9QGZeK53Sb-mtF3cXUUBkIX5uhhBto9r5CDQ',
];
const AT = '2026-12-12T09:00:00.000Z';
const LATER = '2026-12-12T10:00:00.000Z';
const bluefin = newOrgKey();
const eves = newOrgKey();
const vm = { name: 'vm', key: newOrgKey().public };
const stray = { name: 'stray', key: newOrgKey().public };
const provider = { issuer: 'https://id.bluefin.example', clientId: 'aven-nodes', operators: 'aven-operators', groupsClaim: 'groups', signInHours: 12 };
const first = (k: OrgKey = bluefin, more: Partial<Unsigned> = {}): OrgEntry => signEntry({ name: 'bluefin', key: k.public, number: 1, at: AT, removed: [], ...more }, k);
const after = (e: OrgEntry, more: Partial<Unsigned>, k: OrgKey = bluefin): OrgEntry => {
  const { sig: _, ...rest } = e;
  return signEntry({ ...rest, number: e.number + 1, at: LATER, ...more }, k);
};

test('fixed vectors: what an entry and an admission sign is these bytes, for good', () => {
  const key: OrgKey = { public: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo', private: 'nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A' };
  const node = { name: 'vm', key: 'PUAXw-hDiVqStwqnTRt-vJyYLM8uxJaMwM1V8Sr0Zgw' };
  const plain = signEntry({ name: 'bluefin', key: key.public, number: 1, at: AT, removed: [] }, key);
  const full = signEntry({ name: 'bluefin', key: key.public, number: 2, at: LATER, ...provider, removed: [node.key] }, key);
  assert.deepEqual([plain.sig, full.sig, admission(node, AT, key).sig], VECTORS);
});

test('Scenario: A field changed after the signing — no field of an entry can change without breaking its signature', () => {
  const e = signEntry({ name: 'bluefin', key: bluefin.public, number: 2, at: AT, ...provider, removed: [stray.key] }, bluefin);
  assert.ok(entryHolds(e));
  const changed: Partial<OrgEntry>[] = [
    { name: 'harbor' }, { key: eves.public }, { number: 3 }, { at: LATER }, { issuer: 'https://id.eve.example' }, { clientId: 'other' },
    { operators: 'staff' }, { groupsClaim: 'roles' }, { signInHours: 24 }, { removed: [] }, { removed: [stray.key, vm.key] }, { removed: [vm.key] },
    { issuer: undefined, clientId: undefined, operators: undefined, groupsClaim: undefined, signInHours: undefined },
  ];
  for (const c of changed) {
    assert.equal(entryHolds({ ...e, ...c }), false, JSON.stringify(c));
    assert.equal(takes(first(), { ...e, ...c }), false, JSON.stringify(c));
  }
  assert.deepEqual(Object.keys(e).sort(), [...new Set(changed.flatMap((c) => Object.keys(c))), 'sig'].sort(), 'a field of the entry that this test does not change');
});

test('an entry is signed only with its own key, and only when every node would read it', () => {
  assert.throws(() => signEntry({ name: 'bluefin', key: bluefin.public, number: 1, at: AT, removed: [] }, eves), /another key/);
  assert.throws(() => signEntry({ name: 'session', key: bluefin.public, number: 1, at: AT, removed: [] }, bluefin), /text form/);
  const many = Array.from({ length: REMOVED_MAX + 1 }, () => newOrgKey().public);
  assert.throws(() => signEntry({ name: 'bluefin', key: bluefin.public, number: 1, at: AT, removed: many }, bluefin), /at most 256/);
});

test('Scenario: An older entry after a newer one — the higher number counts, whichever comes first', () => {
  const one = first();
  const two = after(one, { removed: [stray.key] });
  const three = after(two, { removed: [] });
  assert.ok(takes(one, two) && takes(one, three) && takes(two, three));
  assert.ok(!takes(two, one) && !takes(three, two) && !takes(two, two));
  assert.ok(!takes(two, after(one, { removed: [] })), 'another entry of the same number');
});

test("Scenario: An entry the organisation did not sign — signed with Eve's key, or under another name", () => {
  const held = first();
  assert.equal(takes(held, first(eves, { number: 9 })), false);
  assert.equal(takes(held, { ...first(eves, { number: 9 }), key: bluefin.public }), false);
  assert.equal(takes(held, first(bluefin, { number: 9, name: 'harbor' })), false);
});

test("a member node: the admission names the sender's name and key, the pinned key signed it, and the entry does not name it as removed", () => {
  const entry = first();
  const a = admission(vm, AT, bluefin);
  assert.ok(isMember(a, vm, entry));
  // Scenario: No end — nothing about time is asked.
  assert.ok(isMember(admission(vm, '2001-01-01T00:00:00.000Z', bluefin), vm, entry));
  // Scenario: Another node's admission.
  assert.ok(!isMember(a, stray, entry));
  // Scenario: Another node's name: the key alone is not enough, or the hub would name the node.
  assert.ok(!isMember(a, { name: 'server', key: vm.key }, entry));
  assert.ok(!isMember(a, { name: 'vm', key: stray.key }, entry));
  // Scenario: A signature made with another key.
  assert.ok(!isMember(admission(vm, AT, eves), vm, entry));
  // Scenario: An admission of another organisation of the same name.
  assert.ok(!isMember(a, vm, first(eves)));
  // Removed, and admitted again.
  const removed = after(entry, { removed: [vm.key] });
  assert.ok(!isMember(a, vm, removed));
  assert.ok(isMember(a, vm, after(removed, { removed: [] })));
  assert.ok(isMember(a, vm, after(entry, { removed: [stray.key] })));
});

test('no field of an admission can change without breaking its signature', () => {
  const a = admission(vm, AT, bluefin);
  assert.ok(admissionHolds(a, bluefin.public));
  for (const c of [{ name: 'server' }, { key: stray.key }, { at: LATER }]) assert.equal(admissionHolds({ ...a, ...c }, bluefin.public), false, JSON.stringify(c));
  assert.equal(admissionHolds(a, eves.public), false);
  assert.equal(admissionHolds(a, 'no key'), false);
});

test("an entry's signature is no admission, and an admission's no entry", () => {
  const e = first();
  const a = admission(vm, AT, bluefin);
  assert.equal(admissionHolds({ ...a, sig: e.sig }, bluefin.public), false);
  assert.equal(entryHolds({ ...e, sig: a.sig }), false);
});

test("a node's code: printed, pasted and read again", () => {
  assert.equal(codeOf(vm), `vm.${vm.key}`);
  assert.deepEqual(parseCode(`  ${codeOf(vm)}\n`), vm);
  for (const bad of ['', 'vm', `vm.${vm.key.slice(1)}`, `.${vm.key}`, `VM.${vm.key}`, `a.b.${vm.key}`, vm.key, `vm.${vm.key}=`]) {
    const r = parseCode(bad);
    assert.ok('why' in r && /code/.test(r.why), JSON.stringify(bad));
  }
});

test('an admission as it travels: one line, with the entry, whole again after a mail broke it', () => {
  const entry = first(bluefin, provider);
  const a = admission(vm, AT, bluefin);
  const token = tokenOf(entry, a);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(parseToken(token), { entry, admission: a });
  assert.deepEqual(parseToken(`\n ${token.slice(0, 60)}\r\n  ${token.slice(60)} \n`), { entry, admission: a });
  const full = after(entry, { removed: Array.from({ length: REMOVED_MAX }, () => newOrgKey().public) });
  const longest = tokenOf(full, a);
  assert.ok(longest.length < TOKEN_MAX, `${longest.length}`);
  assert.ok(!('why' in parseToken(longest)));
});

test('what is not a whole, signed admission is refused with a sentence', () => {
  const entry = first();
  const a = admission(vm, AT, bluefin);
  const why = (t: string): string => {
    const r = parseToken(t);
    return 'why' in r ? r.why : 'accepted';
  };
  const raw = (x: unknown): string => Buffer.from(JSON.stringify(x)).toString('base64url');
  assert.match(why(''), /not an admission/);
  assert.match(why('hello, world'), /not an admission/);
  assert.match(why('A'.repeat(TOKEN_MAX + 1)), /not an admission/);
  assert.match(why(codeOf(vm)), /not an admission/); // the code, pasted back
  assert.match(why(tokenOf(entry, a).slice(0, -20)), /not a whole admission/);
  assert.match(why(raw({ entry })), /names no node/);
  assert.match(why(raw({ ...a })), /refused/);
  assert.match(why(raw({ entry: { ...entry, extra: 1 }, ...a })), /unknown field `extra`/);
  // Scenario: A signature made with another key: Bluefin's entry, and an admission Eve signed.
  assert.match(why(tokenOf(entry, admission(vm, AT, eves))), /not signed with the key of bluefin/);
  // The entry changed on the way.
  assert.match(why(tokenOf({ ...entry, ...provider }, a)), /entry of bluefin in it is not signed/);
  assert.match(why(tokenOf(entry, { ...a, key: stray.key })), /not signed with the key of bluefin/);
});

test('from another node: a shape that is not one is nothing, a field it does not know is ignored in an admission and refused in an entry', () => {
  const a = admission(vm, AT, bluefin);
  assert.deepEqual(parseAdmission({ ...a, later: true }), a);
  for (const bad of [undefined, null, 'x', [], {}, { ...a, name: 'VM' }, { ...a, key: 'x' }, { ...a, at: 'soon' }, { ...a, sig: 'x' }]) assert.equal(parseAdmission(bad), undefined);
  assert.deepEqual(entryFrom(JSON.parse(JSON.stringify(first()))), first());
  assert.equal(entryFrom({ ...first(), extra: 1 }), undefined);
  assert.equal(entryFrom(null), undefined);
});

