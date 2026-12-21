// The switch-over report (OpenSpec `own-organisation`, design D1a): `vm` holds Bluefin and Harbor, `notes` names no
// organisation, `ops` is Bluefin's, `desk` runs on the host driver. What naming Harbor its own would change: the rules
// that stop reaching `notes`, those of Harbor's context that now reach it, a memory that now crosses organisations, and
// the conversations other nodes keep with it. Pure: facts and rules in, the report and its lines out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LONGEST_GRANT_MS, parseRule, type Facts, type Rule } from './rules.js';
import { switchLines, switchReport, type SwitchInput } from './switchover.js';

const T0 = Date.UTC(2026, 11, 21, 9, 0, 0);
const rule = (text: string, source?: string): Rule => {
  const r = parseRule(text, T0, 'UTC');
  assert.ok(!('error' in r), text);
  return { ...r, since: 0, by: source ? '' : 'cli', ...(source ? { source } : {}) };
};
const SESSIONS: Record<string, string> = { 'web:thread:1': 'notes' };
const facts: Facts = {
  node: 'vm', nodes: ['vm', 'server', 'laptop'], now: T0, maxGrant: LONGEST_GRANT_MS,
  operator: (p) => p === 'cli', sessionProject: (s) => SESSIONS[s.name] ?? '', owner: () => 'web:owen',
  projectOrg: () => '', holds: (o) => o === 'bluefin' || o === 'harbor', member: () => false, validSignIns: () => [],
  plugged: () => new Set(), risky: () => false, lastToolEdit: () => false, peer: (n) => n === 'laptop', localGroups: () => new Set(),
};
const PROJECTS: SwitchInput['projects'] = [
  { slug: 'notes', tools: ['memory-ops'] },
  { slug: 'ops', organisation: 'bluefin', tools: ['memory-notes'] },
  { slug: 'desk', driver: 'host' },
];
const RULES = [
  rule('nodes:bluefin open node'), // in another organisation's name: notes is Harbor's, so no more
  rule('project:ops open project:notes'), // a `from` rule from a project with the field to one without
  rule('project:notes call tool:memory-ops'), // the other way, onto Bluefin's memory
  rule('nodes:harbor open context:harbor'), // Harbor's context: notes is in it now
  rule('web:* write project:notes', 'access default'), // a local rule: decided on vm, by no organisation
  rule('project:laptop/nora open project:notes', 'registry: messaging.accept of notes (laptop/nora)'), // a pinned peer: as before
  rule('nodes:bluefin open project:ops'), // Bluefin's own project: unchanged
];
const input = (over: Partial<SwitchInput> = {}): SwitchInput => ({
  facts, rules: RULES, projects: PROJECTS, from: '', to: 'harbor', held: ['bluefin', 'harbor'], member: () => false,
  conversations: [{ key: 'node-chat:thread:7', slug: 'notes' }, { key: 'node-chat:thread:8', slug: 'ops' }], ...over,
});
const texts = (rs: readonly Rule[]): string[] => rs.map((r) => `${'nodes' in r.who ? `nodes:${r.who.nodes}` : 'from' in r.who ? `${r.who.from.kind}:${r.who.from.node ? `${r.who.from.node}/` : ''}${r.who.from.name}` : JSON.stringify(r.who)} ${r.may} ${r.on.kind}:${r.on.name}`);

test('Scenario: Before switching over — what DEFAULT_ORG=harbor would change for notes: the rules it ends and widens, the plug that would cross, the conversation; never a host project, a local rule or a pinned peer\'s', () => {
  const r = switchReport(input());
  assert.deepEqual(r.moved, ['notes'], 'desk runs on the host driver and stays in no organisation');
  assert.deepEqual(texts(r.ends), ['nodes:bluefin open node:', 'project:ops open project:notes', 'project:notes call tool:memory-ops']);
  assert.deepEqual(texts(r.reaches), ['nodes:harbor open context:harbor']);
  assert.deepEqual(r.memories, [{ project: 'notes', memory: 'memory-ops' }, { project: 'ops', memory: 'memory-notes' }]);
  assert.deepEqual(r.conversations, [{ key: 'node-chat:thread:7', slug: 'notes' }]);
  // Were laptop also a member node of Bluefin, its sessions' asks in Bluefin's name would no longer reach notes.
  const member = switchReport(input({ member: (org, node) => org === 'bluefin' && node === 'laptop' }));
  assert.ok(texts(member.ends).includes('project:laptop/nora open project:notes'));
});

test('Switched over to Bluefin instead: the rules in Bluefin\'s name keep notes, Harbor\'s context does not get it, and the memories stay in one organisation', () => {
  const r = switchReport(input({ to: 'bluefin' }));
  assert.deepEqual(texts(r.ends), []);
  assert.deepEqual(texts(r.reaches), []);
  assert.deepEqual(r.memories, []);
});

test('The mark moved from Harbor to Bluefin: what Harbor\'s context reached ends, the rules in Bluefin\'s name reach again', () => {
  const r = switchReport(input({ from: 'harbor', to: 'bluefin' }));
  assert.deepEqual(texts(r.ends), ['nodes:harbor open context:harbor']);
  assert.deepEqual(texts(r.reaches), ['nodes:bluefin open node:', 'project:ops open project:notes', 'project:notes call tool:memory-ops']);
});

test('Nothing moves: the same own organisation, or every project naming its own or on the host driver', () => {
  assert.deepEqual(switchReport(input({ from: 'harbor', to: 'harbor' })).ends, []);
  const none = switchReport(input({ projects: PROJECTS.filter((p) => p.slug !== 'notes') }));
  assert.deepEqual([none.moved, none.ends, none.reaches], [[], [], []]);
  assert.deepEqual(switchLines(none, { from: '', to: 'harbor', mode: 'would', now: T0, tz: 'UTC' }), ['own organisation: DEFAULT_ORG=harbor would move no project: every project here names its organisation, or runs on the host driver.']);
});

test('The lines: a head that says what moves where, then one line each, "would" while DEFAULT_ORG is unset and "changed" after', () => {
  const r = switchReport(input());
  const would = switchLines(r, { from: '', to: 'harbor', mode: 'would', now: T0, tz: 'UTC' });
  assert.equal(would[0], 'own organisation: DEFAULT_ORG=harbor would move the projects without "organisation" (`notes`) from local into harbor\'s context.');
  assert.ok(would.includes('  - a rule that would no longer reach what it reached: `nodes:bluefin open node`'));
  assert.ok(would.includes('  - a rule that would reach what it did not: `nodes:harbor open context:harbor`'));
  assert.ok(would.includes('  - the memory `memory-notes` plugged into `ops` would cross organisations, and its calls be refused'));
  assert.ok(would.includes('  - a conversation another node keeps with `notes` (node-chat:thread:7) would be decided with it in harbor\'s context'));
  assert.equal(would.length, 1 + 3 + 1 + 2 + 1);
  const changed = switchLines(r, { from: '', to: 'harbor', mode: 'changed', now: T0, tz: 'UTC' });
  assert.equal(changed[0], 'own organisation: harbor moved the projects without "organisation" (`notes`) from local into harbor\'s context.');
  assert.ok(changed.includes('  - a rule that no longer reaches what it reached: `project:ops open project:notes`'));
  const quiet = switchLines(switchReport(input({ rules: [], conversations: [], projects: [{ slug: 'notes' }] })), { from: '', to: 'harbor', mode: 'changed', now: T0, tz: 'UTC' });
  assert.deepEqual(quiet.slice(1), ['  nothing else changed: no rule, plugged memory or conversation of another node reaches them differently.']);
});
