// The record (OpenSpec `session-authority`, task 6.1): the line builder over the kernel's ask and verdict, and the
// monthly appender. A line holds who asked what of which thing and the answer — never a message's text, a tool
// call's input or its result, whatever object the caller holds beside the ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordLine, RecordLog, type RecordLine } from './record.js';
import { LONGEST_GRANT_MS, allowed, parseRule, type Ask, type Facts, type Rule } from './rules.js';

const T0 = Date.parse('2026-12-10T14:00:00Z');
const SAM_THREAD = 'thread:1733832000.1234';
const MARKER = 'MARKER-7f3a-do-not-record';

/** `server`, whose operator is Mira; Sam owns his thread of `shop`. */
const facts: Facts = {
  node: 'server', nodes: ['server'], now: T0, maxGrant: LONGEST_GRANT_MS,
  operator: (p) => p === 'slack:U0MIRA' || p === 'cli',
  sessionProject: (s) => (s.name === SAM_THREAD ? 'shop' : ''),
  owner: (s) => (s.name === SAM_THREAD ? 'slack:U0SAM' : ''),
  projectOrg: () => '',
  holds: () => false,
  member: () => false,
  validSignIns: () => [],
  plugged: () => new Set(['sources']),
  risky: () => false,
  lastToolEdit: () => false,
  peer: () => false,
  localGroups: () => new Set(),
};
const derived = (text: string, source: string): Rule => {
  const r = parseRule(text, T0, 'UTC');
  assert.ok(!('error' in r));
  return { ...r, since: 0, by: '', source };
};
const dir = (): string => join(mkdtempSync(join(tmpdir(), 'aven-record-')), 'record');
const lines = (d: string, month: string): RecordLine[] =>
  readFileSync(join(d, `${month}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecordLine);

// Sam's session calls `sources`; Mira speaks in it.
const samsCall: Ask = {
  id: 'ask-1', from: 'server', person: 'slack:U0SAM', session: { id: SAM_THREAD, project: 'shop' },
  act: 'call', on: { kind: 'tool', name: 'sources' }, speaker: 'slack:U0MIRA',
};

test('Scenario: A refused call — the session, Sam as owner, the speaker, `call`, `tool:sources`, `refused`', () => {
  const d = dir();
  const v = allowed(samsCall, [], facts); // `project:shop call tool:sources` revoked: no rule
  assert.equal(v.ok, false);
  new RecordLog(d).write(recordLine(samsCall, v, { via: 'session', at: T0 }));
  assert.deepEqual(lines(d, '2026-12'), [{
    at: '2026-12-10T14:00:00.000Z', ask: 'ask-1', via: 'session', from: 'server', person: 'slack:U0SAM', session: SAM_THREAD,
    speaker: 'slack:U0MIRA', act: 'call', on: 'tool:sources', answer: 'refused',
  }]);
});

test('a done line names the rule that allowed it, as `<who> <verb> <what>`, and a refusal the caller\'s reason', () => {
  const rule = derived('project:shop call tool:sources', 'registry: sources block of shop');
  const v = allowed(samsCall, [rule], facts);
  assert.deepEqual(recordLine(samsCall, v, { via: 'session', at: T0 }).by, 'project:shop call tool:sources');
  const ends = { ...rule, until: T0 + 30 * 60_000 };
  assert.equal(recordLine(samsCall, allowed(samsCall, [ends], facts), { via: 'session', at: T0 }).by, 'project:shop call tool:sources', 'the rule without its end: the line does not depend on a time zone');
  const refused = recordLine(samsCall, { ok: false }, { via: 'session', at: T0, why: 'not plugged into shop' });
  assert.equal(refused.why, 'not plugged into shop');
  assert.equal('by' in refused, false);
  const routine: Ask = { id: 'ask-2', from: 'server', session: { id: 'cron:r1:shop', project: 'shop' }, act: 'call', on: { kind: 'tool', name: 'sources' }, approver: 'slack:U0MIRA' };
  const line = recordLine(routine, { ok: true, by: derived('session:cron:r1:shop call tool:sources', 'test') }, { via: 'session', at: T0 });
  assert.deepEqual([line.person, line.speaker, line.approver], [undefined, undefined, 'slack:U0MIRA'], 'a routine: no person, no speaker');
  // an ask another node decided and did: this node's line names that node, whose record names the rule
  const afar: Ask = { ...samsCall, on: { kind: 'tool', name: 'monitoring', node: 'server' } };
  const done = recordLine(afar, { ok: true, by: 'node:server' }, { via: 'session', at: T0 });
  assert.deepEqual([done.answer, done.by, done.on], ['done', 'node:server', 'tool:server/monitoring']);
});

test('Scenario: A message is an ask — Sam replies in his own thread: one line, `write`, the session, Sam, `done`, by the owner', () => {
  const d = dir();
  const reply: Ask = { id: 'ask-3', from: 'server', person: 'slack:U0SAM', act: 'write', on: { kind: 'session', name: SAM_THREAD }, conversation: SAM_THREAD, speaker: 'slack:U0SAM' };
  new RecordLog(d).write(recordLine(reply, allowed(reply, [], facts), { via: 'chat', at: T0 }));
  assert.deepEqual(lines(d, '2026-12'), [{
    at: '2026-12-10T14:00:00.000Z', ask: 'ask-3', via: 'chat', from: 'server', person: 'slack:U0SAM', speaker: 'slack:U0SAM',
    act: 'write', on: `session:${SAM_THREAD}`, answer: 'done', by: 'owner',
  }]);
});

test('Scenario: No text — a marker in the turn\'s message and in the tool\'s answer appears in no line of the record', () => {
  const d = dir();
  const log = new RecordLog(d);
  // What a caller holds when it records: the person's message, the call's arguments and the tool's answer beside the ask.
  const message = { ...samsCall, act: 'write' as const, on: { kind: 'session' as const, name: SAM_THREAD }, conversation: SAM_THREAD, text: `please look ${MARKER}` };
  const call = { ...samsCall, arguments: { query: MARKER }, result: { content: [{ type: 'text', text: `found ${MARKER}` }] } };
  log.write(recordLine(message as Ask, allowed(message, [], facts), { via: 'chat', at: T0 }));
  log.write(recordLine(call as Ask, allowed(call, [derived('project:shop call tool:sources', 'test')], facts), { via: 'session', at: T0 }));
  const text = readFileSync(join(d, '2026-12.jsonl'), 'utf8');
  assert.equal(text.split('\n').filter(Boolean).length, 2);
  assert.ok(!text.includes(MARKER), text);
});

test('one file per month by the line\'s time in UTC; appended, never rewritten; the directory comes with the first line', () => {
  const d = dir();
  const log = new RecordLog(d);
  assert.equal(existsSync(d), false);
  log.write(recordLine(samsCall, { ok: false }, { via: 'session', at: Date.parse('2026-11-30T23:59:59Z') }));
  log.write(recordLine(samsCall, { ok: false }, { via: 'session', at: Date.parse('2026-12-01T00:00:00Z') }));
  log.write(recordLine(samsCall, { ok: false }, { via: 'cli', at: Date.parse('2026-12-01T00:00:01Z') }));
  assert.deepEqual(readdirSync(d).sort(), ['2026-11.jsonl', '2026-12.jsonl']);
  assert.deepEqual(lines(d, '2026-12').map((l) => l.via), ['session', 'cli']);
});

test('best-effort: a record that cannot be written does not sink the ask', () => {
  const parent = mkdtempSync(join(tmpdir(), 'aven-record-'));
  writeFileSync(join(parent, 'record'), 'a file where the directory should be');
  assert.doesNotThrow(() => new RecordLog(join(parent, 'record')).write(recordLine(samsCall, { ok: false }, { via: 'session', at: T0 })));
});
