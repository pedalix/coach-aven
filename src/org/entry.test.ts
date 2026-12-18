// An organisation's entry (OpenSpec `organisation-membership`, task 10.2): the fields, the provider's all or none, and
// one sentence for every bad one. Who signed it is admission.test.ts's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KINDS, parseRule } from '../rules.js';
import { hasProvider, orgNameError, parseOrgEntry, providerFields, providerOf, providerProblems, RULE_WORDS } from './entry.js';

const KEY = `${'q1r8'.repeat(10)}abc`; // of a key's shape, and plainly made up
const STRAY = 'PUAXw-hDiVqStwqnTRt-vJyYLM8uxJaMwM1V8Sr0Zgw';
const bare = { name: 'bluefin', key: KEY, number: 1, at: '2026-12-12T09:00:00.000Z', removed: [], sig: 'A'.repeat(86) };
const provider = { issuer: 'https://id.bluefin.example', clientId: 'aven-nodes', operators: 'aven-operators' };
const why = (raw: unknown): string => {
  try {
    parseOrgEntry(raw);
    return 'accepted';
  } catch (e) {
    return (e as Error).message;
  }
};
const without = (o: Record<string, unknown>, ...ks: string[]): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k]) => !ks.includes(k)));

test('Scenario: A complete entry — the defaults of its provider are filled in', () => {
  const e = parseOrgEntry({ ...bare, number: 2, ...provider });
  assert.deepEqual(e, { ...bare, number: 2, ...provider, groupsClaim: 'groups', signInHours: 12 });
  assert.ok(hasProvider(e));
  assert.deepEqual(providerOf(e), { ...provider, groupsClaim: 'groups', signInHours: 12 });
});

test('Scenario: An entry without a provider', () => {
  const e = parseOrgEntry({ ...bare, name: 'harbor' });
  assert.deepEqual(e, { ...bare, name: 'harbor' });
  assert.equal(hasProvider(e), false);
  assert.equal(providerOf(e), undefined);
});

test('Scenario: Half a provider — the sentence names what is missing', () => {
  assert.match(why({ ...bare, issuer: provider.issuer, operators: 'aven-operators' }), /missing field `clientId`/);
  assert.match(why({ ...bare, groupsClaim: 'groups' }), /missing field `issuer`/);
  assert.match(why({ ...bare, signInHours: 12 }), /missing field `issuer`/);
});

test('Scenario: A misspelt field — named as unknown, and the one it stands for as missing', () => {
  const w = why({ ...bare, issuer: provider.issuer, clientId: 'aven-nodes', operator: 'aven-operators' });
  assert.match(w, /unknown field `operator`/);
  assert.match(w, /missing field `operators`/);
});

test('Scenario: An issuer without TLS, and every other issuer that is not what it reads as', () => {
  for (const issuer of ['http://id.bluefin.example', 'https:id.bluefin.example', 'https://id.bluefin.example@id.eve.example', 'https://id.bluefin.example?x=1', 'https://id.bluefin.example#x', 'id.bluefin.example', '', 7]) {
    assert.match(why({ ...bare, ...provider, issuer }), /`issuer` must be an https address/, String(issuer));
  }
});

test('every field of the organisation itself is needed, and each bad one is named', () => {
  for (const k of ['name', 'key', 'number', 'at', 'removed', 'sig']) assert.match(why(without(bare, k)), new RegExp(`missing field \`${k}\``));
  const bad: [string, unknown, RegExp][] = [
    ['name', 'Blue Fin', /the name `Blue Fin`/], ['key', 'x', /`key` must be a public key/], ['key', `${KEY.slice(0, 42)}p`, /`key` must be a public key/],
    ['number', 0, /`number` must be a whole number from 1, not `0`/], ['number', 1.5, /`number`/], ['number', '2', /`number`/], ['number', 2 ** 60, /`number`/],
    ['at', 'soon', /`at` must be a time/], ['at', '2026-12-12\n', /`at` must be a time/], ['removed', 'x', /`removed` must be a list/],
    ['removed', ['x'], /`removed` must be a list/], ['removed', [STRAY, STRAY], /each once/], ['sig', 'x', /`sig` must be a signature/],
  ];
  for (const [k, v, re] of bad) assert.match(why({ ...bare, [k]: v }), re, `${k}: ${String(v)}`);
  assert.equal(why({ ...bare, removed: [STRAY] }), 'accepted');
  for (const raw of [undefined, null, 'x', []]) assert.match(why(raw), /is not an object/);
});

test('no value holds a control character: a line break would let two entries sign the same text', () => {
  for (const k of ['clientId', 'operators', 'groupsClaim']) assert.match(why({ ...bare, ...provider, [k]: 'a\nb' }), new RegExp(`\`${k}\``));
  // nor one that turns the text around it, or moves the cursor, where the operator reads it above the id
  for (const c of ['\u202e', '\u2066', '\u009b', '\u200b', '\u2028']) assert.match(why({ ...bare, ...provider, operators: `staff${c}x` }), /`operators`/);
  for (const h of [0, 25, 1.5, '12']) assert.match(why({ ...bare, ...provider, signInHours: h }), /`signInHours` must be a whole number from 1 to 24/);
});

test("a provider's fields on their own, as `aven org provider` reads its flags", () => {
  assert.deepEqual(providerProblems({}), []);
  assert.deepEqual(providerProblems(provider), []);
  assert.deepEqual(providerFields(provider), { ...provider, groupsClaim: 'groups', signInHours: 12 });
  assert.equal(providerFields({}), undefined);
  assert.equal(providerProblems({ issuer: provider.issuer }).length, 2);
});

test("Scenario: A name the rules already use — no organisation has the first word of a rule's text form", () => {
  for (const w of Object.keys(RULE_WORDS)) assert.match(why({ ...bare, name: w }), new RegExp(`the name \`${w}\` begins a rule's text form`));
  // The words are the rules' own: a kind or a who the text form gains would read as an organisation's name.
  const rules = readFileSync(new URL('../rules.ts', import.meta.url), 'utf8');
  for (const w of ['nodes', 'tool', 'session', 'project', 'context', 'node']) assert.ok(rules.includes(`'${w}'`), w);
  for (const n of ['bluefin', 'a', '0', 'a-b', 'x'.repeat(32), 'constructor']) assert.equal(orgNameError(n), undefined);
  for (const n of ['', 'x'.repeat(33), 'Bluefin', 'blue.fin', '..', 7, undefined]) assert.match(orgNameError(n) ?? '', /is not 1 to 32/);
});

test('the refused words are exactly the first words that a rule reads as no organisation (src/rules.ts)', () => {
  assert.deepEqual(new Set(Object.keys(RULE_WORDS)), new Set(['slack', 'teams', 'web', 'whatsapp', 'node-chat', 'mcp', 'nodes', ...KINDS]));
  for (const w of Object.keys(RULE_WORDS)) {
    const r = parseRule(`${w}:group:staff see node`, 0, 'UTC');
    assert.ok('error' in r || !('group' in r.who), `${w}:group:staff is no group of an organisation`);
  }
  const r = parseRule('bluefin:group:staff see node', 0, 'UTC');
  assert.ok(!('error' in r) && 'group' in r.who && r.who.group[0] === 'bluefin');
});

test('every refusal is one sentence, however much is wrong', () => {
  for (const raw of [{}, { ...bare, name: 'node', number: 0, colour: 'blue' }, { ...bare, issuer: 'http://x' }, 7]) {
    const t = why(raw);
    assert.equal(t.split(/\.(\s|$)/).filter((x) => x.trim()).length, 1, t);
  }
});

test('docs: the entry runtime-config.md documents under *Organisations* parses, its table names every field, and the words it says no name may be are RULE_WORDS', () => {
  const md = readFileSync(new URL('../../docs/runtime-config.md', import.meta.url), 'utf8');
  const section = md.slice(md.indexOf('\n## Organisations ('), md.indexOf('\n## Changes from the chat'));
  const block = /```json\n([\s\S]*?)```/.exec(section.slice(section.indexOf('**The entry**')));
  assert.ok(block, 'a json block after **The entry**');
  const e = parseOrgEntry(JSON.parse(block[1]!));
  assert.deepEqual(providerOf(e), { ...provider, groupsClaim: 'groups', signInHours: 12 });
  const rows = [...section.matchAll(/^\| ((?:`\w+`(?:, )?)+) \|/gm)].flatMap((m) => [...m[1]!.matchAll(/`(\w+)`/g)].map((x) => x[1]!));
  assert.deepEqual(rows.sort(), Object.keys(e).sort());
  const row = /^\| `name` \|(.*)$/m.exec(section)!;
  assert.deepEqual([...row[1]!.matchAll(/`([a-z]{2,}(?:-[a-z]+)*)`/g)].map((m) => m[1]).sort(), Object.keys(RULE_WORDS).sort());
});
