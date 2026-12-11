// An organisation's entry and its id (OpenSpec `organisation-membership`, tasks 1.1 and 1.2): the scenarios of the
// requirements "An organisation's entry names its provider", "An organisation's name is not a word of the rules"
// and "An organisation's id comes from its entry".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { KINDS, parseRule } from '../rules.js';
import { RULE_WORDS, orgId, orgNameError, parseOrgEntry, type OrgEntry } from './entry.js';

const bluefin = { name: 'bluefin', issuer: 'https://id.bluefin.example', clientId: 'aven-nodes', operators: 'aven-operators' };

/** Refused with one sentence (one full stop, at its end) that matches every pattern. */
function refused(raw: unknown, ...patterns: RegExp[]): void {
  assert.throws(() => parseOrgEntry(raw), (e: Error) => {
    assert.match(e.message, /^The organisation's entry is refused: [^\n]*\.$/);
    assert.equal(e.message.split(/\.(\s|$)/).filter((s) => s.trim()).length, 1, `one sentence: ${e.message}`);
    for (const p of patterns) assert.match(e.message, p);
    return true;
  });
}

// ── 1.1 the entry ────────────────────────────────────────────────────────────────────────────────

test('Scenario: A complete entry — accepted, with groupsClaim groups and signInHours 12', () => {
  assert.deepEqual(parseOrgEntry(JSON.parse(JSON.stringify(bluefin))), { ...bluefin, groupsClaim: 'groups', signInHours: 12 });
  assert.deepEqual(parseOrgEntry({ ...bluefin, groupsClaim: 'cognito:groups', signInHours: 4 }), { ...bluefin, groupsClaim: 'cognito:groups', signInHours: 4 });
});

test('Scenario: A misspelt field — refused, the sentence names operator as unknown and operators as missing', () => {
  const { operators, ...rest } = bluefin;
  refused({ ...rest, operator: operators }, /unknown field `operator`/, /missing field `operators`/);
});

test('Scenario: An issuer without TLS — refused, the sentence names issuer', () => {
  refused({ ...bluefin, issuer: 'http://id.bluefin.example' }, /`issuer`/);
});

test('every missing, unknown or bad field is refused with a sentence that names it', () => {
  refused({}, /missing field `name`; missing field `issuer`; missing field `clientId`; missing field `operators`/);
  refused({ ...bluefin, groups: 'groups', hub: 'https://hub.example' }, /unknown field `groups`; unknown field `hub`/);
  for (const name of ['Bluefin', 'blue fin', '', 'a'.repeat(33), 'blue_fin', 7]) refused({ ...bluefin, name }, /the name .* is not 1 to 32 of a-z, 0-9 and -/);
  assert.equal(parseOrgEntry({ ...bluefin, name: 'a'.repeat(32) }).name, 'a'.repeat(32));
  for (const issuer of ['https://id.bluefin.example?tenant=1', 'https://id.bluefin.example/#top', 'https://id.bluefin.example?', 'id.bluefin.example', 'https:// id.bluefin.example', '', 42]) {
    refused({ ...bluefin, issuer }, /`issuer` must be an https address without user, query or fragment/);
  }
  assert.equal(parseOrgEntry({ ...bluefin, issuer: 'https://id.bluefin.example/tenant/v2.0' }).issuer, 'https://id.bluefin.example/tenant/v2.0');
  assert.equal(parseOrgEntry({ ...bluefin, issuer: 'https://id.bluefin.example/' }).issuer, 'https://id.bluefin.example/');
  for (const clientId of ['', 'aven\nnodes', 3]) refused({ ...bluefin, clientId }, /`clientId`/);
  for (const operators of [['aven-operators'], '', 'aven\u0000operators']) refused({ ...bluefin, operators }, /`operators` must be one group/);
  for (const groupsClaim of ['', null, ['groups']]) refused({ ...bluefin, groupsClaim }, /`groupsClaim`/);
  for (const signInHours of [0, 25, 12.5, '12', null]) refused({ ...bluefin, signInHours }, /`signInHours` must be a whole number from 1 to 24/);
  for (const signInHours of [1, 24]) assert.equal(parseOrgEntry({ ...bluefin, signInHours }).signInHours, signInHours);
  for (const raw of [null, [], 'bluefin', 12]) refused(raw, /not an object/);
});

test('an issuer that names a user, which reads as one host and is another (R1), or that lacks the //, is refused with the entry\'s sentence', () => {
  for (const issuer of ['https://id.bluefin.example@id.eve.example', 'https://user:pw@id.bluefin.example', 'https://:pw@id.bluefin.example', 'https:id.bluefin.example', 'https:/id.bluefin.example', 'https:\\\\id.bluefin.example']) {
    refused({ ...bluefin, issuer }, /`issuer` must be an https address without user, query or fragment, not `https:/);
  }
});

test('Scenario: A name the rules already use — session is refused: it begins a rule\'s text form, where session:<id> names a session', () => {
  refused({ ...bluefin, name: 'session' }, /`session` begins a rule's text form, where `session:<id>` names a session/);
  for (const w of Object.keys(RULE_WORDS)) refused({ ...bluefin, name: w }, new RegExp(`the name \`${w}\` begins a rule's text form, where \`${w}:<`));
});

test('the ten refused words are the first words that a rule reads as no organisation (src/rules.ts)', () => {
  assert.deepEqual(new Set(Object.keys(RULE_WORDS)), new Set(['slack', 'teams', 'web', 'mcp', 'nodes', ...KINDS]));
  // a rule names an organisation's group `<org>:group:<name>`: with one of the words, that reads as something else
  for (const w of Object.keys(RULE_WORDS)) {
    const r = parseRule(`${w}:group:staff see node`, 0, 'UTC');
    assert.ok('error' in r || !('group' in r.who), `${w}:group:staff is no group of an organisation`);
    assert.ok(orgNameError(w));
  }
  const r = parseRule('bluefin:group:staff see node', 0, 'UTC');
  assert.ok(!('error' in r) && 'group' in r.who && r.who.group[0] === 'bluefin');
  assert.equal(orgNameError('bluefin'), undefined);
});

test('entry.ts imports nothing, from node: least of all, so that the hub can use it', () => {
  const text = readFileSync(new URL('./entry.ts', import.meta.url), 'utf8');
  const from = [...text.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)];
  assert.deepEqual(from.map((m) => m[1] ?? m[2]), []);
  assert.doesNotMatch(text, /\brequire\(|\bimport\(|['"]node:/);
});

// ── 1.2 the id ───────────────────────────────────────────────────────────────────────────────────

const full: OrgEntry = parseOrgEntry(bluefin);

test('orgId: a fixed vector — the hash of the line coach-aven-org/1 and the six values, unpadded base64url', async () => {
  const text = 'coach-aven-org/1\nbluefin\nhttps://id.bluefin.example\naven-nodes\naven-operators\ngroups\n12';
  const id = await orgId(full);
  assert.equal(id, createHash('sha256').update(text).digest('base64url'));
  assert.equal(id, 'xs1hTFgYFASt0qZtQzZD9d3mPKL8fXgYmhZd3goqiXQ');
  assert.match(id, /^[A-Za-z0-9_-]{43}$/);
});

test('orgId: changing any one of the six fields changes the id', async () => {
  const other: Record<keyof OrgEntry, unknown> = {
    name: 'harbor', issuer: 'https://id.bluefin.example/', clientId: 'aven-nodes-2', operators: 'operators', groupsClaim: 'roles', signInHours: 11,
  };
  const ids = new Set([await orgId(full)]);
  for (const [k, v] of Object.entries(other)) ids.add(await orgId(parseOrgEntry({ ...full, [k]: v })));
  assert.equal(ids.size, 7);
});

test('orgId: a default left out and the same default written give one id', async () => {
  assert.equal(await orgId(parseOrgEntry(bluefin)), await orgId(parseOrgEntry({ ...bluefin, groupsClaim: 'groups', signInHours: 12 })));
  assert.equal(await orgId(parseOrgEntry(bluefin)), await orgId(parseOrgEntry({ ...bluefin, signInHours: 12 })));
});

test('Scenario: The directory and the file agree — laptop pinned bluefin from hub.example, vm from Bluefin\'s own file: one id', async () => {
  // the directory answers what its operator wrote, defaults written and in its own order; the file leaves them out
  const fromHub = '{"signInHours":12,"operators":"aven-operators","groupsClaim":"groups","clientId":"aven-nodes","issuer":"https://id.bluefin.example","name":"bluefin"}';
  const fromFile = '{\n  "name": "bluefin",\n  "issuer": "https://id.bluefin.example",\n  "clientId": "aven-nodes",\n  "operators": "aven-operators"\n}\n';
  assert.equal(await orgId(parseOrgEntry(JSON.parse(fromHub))), await orgId(parseOrgEntry(JSON.parse(fromFile))));
});

test('Scenario: One name, two providers — bluefin at id.bluefin.example and at id.eve.example, one client id: two ids', async () => {
  const eve = parseOrgEntry({ ...bluefin, issuer: 'https://id.eve.example' });
  assert.notEqual(await orgId(full), await orgId(eve));
});

test('Scenario: A directory that changes the groups claim — roles where Bluefin says groups: vm computes another id', async () => {
  assert.notEqual(await orgId(parseOrgEntry({ ...bluefin, groupsClaim: 'roles' })), await orgId(full));
});

test('Scenario: A changed entry is another organisation — signInHours 12 to 4 gives another id (its proofs: proof.test.ts)', async () => {
  assert.notEqual(await orgId(parseOrgEntry({ ...bluefin, signInHours: 4 })), await orgId(full));
});

test('docs: the entry runtime-config.md documents under *Organisations* parses, and the words its table says no name may be are RULE_WORDS', () => {
  const md = readFileSync(new URL('../../docs/runtime-config.md', import.meta.url), 'utf8');
  const section = md.slice(md.indexOf('\n## Organisations ('));
  const block = /```json\n([\s\S]*?)```/.exec(section.slice(section.indexOf('**The entry**')));
  assert.ok(block, 'a json block after **The entry**');
  const e = parseOrgEntry(JSON.parse(block[1]!));
  assert.deepEqual(e, { name: 'bluefin', issuer: 'https://id.bluefin.example', clientId: 'aven-nodes', operators: 'aven-operators', groupsClaim: 'groups', signInHours: 12 });
  const row = /^\| `name` \|(.*)$/m.exec(section);
  assert.ok(row, 'the table row of `name`');
  assert.deepEqual([...row[1]!.matchAll(/`([a-z]+)`/g)].map((m) => m[1]).sort(), Object.keys(RULE_WORDS).sort());
});
