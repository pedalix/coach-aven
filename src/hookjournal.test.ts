import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { COMPACT_EVERY, compactedText, foldHookJournal, HookJournal, hookLoad, recovery, type HookDelivery } from './hookjournal.js';
import { admit } from './hooks.js';

const T0 = Date.parse('2026-12-21T09:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ms: number): string => new Date(ms).toISOString();

const d = (delivery: string, over: Partial<HookDelivery> = {}): HookDelivery => ({
  slug: 'shop',
  hook: 'deploy-summary',
  delivery,
  at: T0,
  body: `{"run":"${delivery}"}`,
  ...over,
});
const ref = (delivery: string, hook = 'deploy-summary', slug = 'shop') => ({ slug, hook, delivery });
const line = (op: string, x: HookDelivery, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ op, slug: x.slug, hook: x.hook, delivery: x.delivery, at: iso(x.at), ...(op === 'accept' ? { body: x.body } : {}), ...extra });
const tmpPath = (): string => join(mkdtempSync(join(tmpdir(), 'aven-hooks-')), 'hooks.jsonl');

test('foldHookJournal — accept, start, done; the body is forgotten when a delivery ends', () => {
  const a = d('4711-1');
  const b = d('4711-2', { at: T0 + MIN });
  const state = foldHookJournal([line('accept', a), line('accept', b), line('start', a), line('done', a, { outcome: 'posted' }), line('start', b)].join('\n'));
  assert.deepEqual([...state.values()], [
    { slug: 'shop', hook: 'deploy-summary', delivery: '4711-1', at: T0, starts: 1, outcome: 'posted' },
    { slug: 'shop', hook: 'deploy-summary', delivery: '4711-2', at: T0 + MIN, body: '{"run":"4711-2"}', starts: 1 },
  ]);
});

test('foldHookJournal — tolerates a torn line, blanks, unknown ops, and lines about deliveries it never saw', () => {
  const a = d('4711-1');
  const text = [
    line('accept', a),
    '',
    '{"op":"accept","slug":"shop","hook":"deploy-summary","delivery":"4711-2","at":"2026-', // torn mid-append
    JSON.stringify({ op: 'retry', ...ref('4711-1'), at: iso(T0) }), // a future op
    line('start', d('gone')), // compacted away
    line('done', d('gone'), { outcome: 'posted' }),
    JSON.stringify({ op: 'accept', slug: 'shop', hook: 'deploy-summary', at: iso(T0), body: '' }), // no delivery
    line('accept', d('4711-1', { body: 'a second accept changes nothing' })),
  ].join('\n');
  const state = foldHookJournal(text);
  assert.deepEqual([...state.keys()], ['shop/deploy-summary/4711-1']);
  assert.equal(state.get('shop/deploy-summary/4711-1')!.body, '{"run":"4711-1"}');
});

test('hookLoad — an id is a duplicate for a day after its accept, and while it has not ended, per hook', () => {
  const ended = d('4711-1');
  const old = d('4711-0', { at: T0 - DAY - MIN });
  const stuck = d('4711-9', { at: T0 - 2 * DAY });
  const state = foldHookJournal([line('accept', old), line('done', old, { outcome: 'silent' }), line('accept', stuck), line('accept', ended), line('done', ended, { outcome: 'posted' })].join('\n'));
  assert.equal(hookLoad(state, ref('4711-1'), T0 + DAY - 1).duplicate, true, 'within the day');
  assert.equal(hookLoad(state, ref('4711-1'), T0 + DAY).duplicate, false, 'a day later');
  assert.equal(hookLoad(state, ref('4711-0'), T0).duplicate, false, 'ended more than a day ago');
  assert.equal(hookLoad(state, ref('4711-9'), T0).duplicate, true, 'never ended, however old');
  assert.equal(hookLoad(state, ref('4711-1', 'release-notes'), T0).duplicate, false, 'one id, another hook');
  assert.equal(hookLoad(state, ref('4711-1', 'deploy-summary', 'shop-eu'), T0).duplicate, false, 'one id, another project');
});

test('hookLoad — the hour of accepts and the queue are counted per hook', () => {
  const lines: string[] = [];
  for (let i = 0; i < 5; i++) lines.push(line('accept', d(`h-${i}`, { at: T0 - i * 20 * MIN }))); // 0, 20, 40, 60, 80 minutes ago
  lines.push(line('done', d('h-0'), { outcome: 'posted' }));
  lines.push(line('accept', d('other', { hook: 'release-notes' })));
  const load = hookLoad(foldHookJournal(lines.join('\n')), ref('new'), T0);
  assert.deepEqual(load, { duplicate: false, acceptedAt: [T0, T0 - 20 * MIN, T0 - 40 * MIN], waiting: 4 });
});

test('recovery — never started or started once runs again; started twice is dropped; ended is neither', () => {
  const [a, b, c, e] = [d('a'), d('b', { at: T0 + 1 }), d('c', { at: T0 + 2 }), d('e', { at: T0 + 3 })];
  const text = [
    line('accept', a),
    line('accept', b),
    line('start', b),
    line('accept', c),
    line('start', c),
    line('start', c),
    line('accept', e),
    line('start', e),
    line('done', e, { outcome: 'failed' }),
  ].join('\n');
  const { rerun, drop } = recovery(foldHookJournal(text));
  assert.deepEqual(rerun, [a, b]);
  assert.deepEqual(drop.map((x) => [x.delivery, x.starts]), [['c', 2]]);
});

test('compactedText — unfinished keeps its lines, ended within the day becomes seen, older ended goes', () => {
  const run = d('run');
  const recent = d('recent', { at: T0 - HOUR });
  const old = d('old', { at: T0 - DAY - 1 });
  const ancient = d('ancient', { at: T0 - 3 * DAY }); // never ended: kept whatever its age
  const state = foldHookJournal(
    [line('accept', ancient), line('accept', old), line('done', old, { outcome: 'posted' }), line('accept', recent), line('done', recent, { outcome: 'silent' }), line('accept', run), line('start', run)].join('\n'),
  );
  const text = compactedText(state, T0);
  assert.deepEqual(
    text.trimEnd().split('\n').map((l) => JSON.parse(l)),
    [
      { op: 'accept', slug: 'shop', hook: 'deploy-summary', delivery: 'ancient', at: iso(ancient.at), body: ancient.body },
      { op: 'seen', slug: 'shop', hook: 'deploy-summary', delivery: 'recent', at: iso(recent.at) },
      { op: 'accept', slug: 'shop', hook: 'deploy-summary', delivery: 'run', at: iso(T0), body: run.body },
      { op: 'start', slug: 'shop', hook: 'deploy-summary', delivery: 'run', at: iso(T0) },
    ],
  );
  // What the admission and the boot read is the same before and after.
  const again = foldHookJournal(text);
  for (const id of ['run', 'recent', 'old', 'ancient', 'new']) assert.deepEqual(hookLoad(again, ref(id), T0), hookLoad(state, ref(id), T0), id);
  assert.deepEqual(recovery(again), recovery(state));
});

test('HookJournal — an accept is on disk when it returns, in a file only the bot user reads', () => {
  const path = tmpPath();
  const j = new HookJournal(path);
  j.accept(d('4711-1'));
  assert.equal(readFileSync(path, 'utf8'), line('accept', d('4711-1')) + '\n');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(j.load('shop', 'deploy-summary', '4711-1', T0).duplicate, true);
  j.accept(d('4711-1', { body: 'again' })); // a known delivery writes nothing
  assert.equal(readFileSync(path, 'utf8').split('\n').length, 2);
});

test('HookJournal — an accept that cannot be written throws and records nothing (the 503)', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'aven-hooks-')), 'missing-dir', 'hooks.jsonl');
  const j = new HookJournal(path);
  assert.throws(() => j.accept(d('4711-1')), /ENOENT/);
  assert.deepEqual(j.load('shop', 'deploy-summary', '4711-1', T0), { duplicate: false, acceptedAt: [], waiting: 0 });
  j.start(ref('4711-1')); // best-effort lines never throw
  j.done(ref('4711-1'), 'failed');
});

test('HookJournal — a restart re-runs an unfinished delivery once; a second crash drops it', () => {
  const path = tmpPath();
  const first = new HookJournal(path);
  first.accept(d('4711-1'));
  first.accept(d('4711-2', { at: T0 + 1 }));
  first.start(ref('4711-1'), T0);
  // crash: neither has ended
  const second = new HookJournal(path);
  assert.deepEqual(second.recover().rerun.map((x) => x.delivery), ['4711-1', '4711-2']);
  second.start(ref('4711-1'), T0 + MIN);
  second.start(ref('4711-2'), T0 + MIN);
  second.done(ref('4711-2'), 'silent', T0 + 2 * MIN);
  // crash again while 4711-1 runs its second time
  const third = new HookJournal(path);
  const { rerun, drop } = third.recover();
  assert.deepEqual(rerun, []);
  assert.deepEqual(drop.map((x) => x.delivery), ['4711-1']);
  third.done(ref('4711-1'), 'dropped', T0 + 3 * MIN);
  assert.deepEqual(new HookJournal(path).recover(), { rerun: [], drop: [] });
  assert.equal(new HookJournal(path).load('shop', 'deploy-summary', '4711-1', T0 + HOUR).duplicate, true, 'a dropped id still answers duplicate');
});

test('HookJournal — a torn last line is closed before the next append, so the next accept survives', () => {
  const path = tmpPath();
  writeFileSync(path, line('accept', d('4711-1')) + '\n' + '{"op":"accept","slug":"shop","hook":"deploy-su');
  const j = new HookJournal(path);
  j.accept(d('4711-2'));
  assert.deepEqual(new HookJournal(path).recover().rerun.map((x) => x.delivery), ['4711-1', '4711-2']);
});

test('HookJournal — compaction runs by itself after enough appends, and keeps the day of ids without the bodies', () => {
  const path = tmpPath();
  const j = new HookJournal(path);
  const n = Math.ceil(COMPACT_EVERY / 3); // accept + start + done per delivery: the last done compacts
  for (let i = 0; i < n; i++) {
    const x = d(`r-${i}`, { at: T0 + i * MIN, body: 'x'.repeat(1000) });
    j.accept(x);
    j.start(ref(x.delivery), x.at);
    j.done(ref(x.delivery), 'posted', x.at + 1);
  }
  const text = readFileSync(path, 'utf8');
  assert.ok(!text.includes('x'.repeat(1000)), 'no body of an ended delivery is kept');
  assert.ok(text.split('\n').filter(Boolean).every((l) => JSON.parse(l).op === 'seen'), text.slice(0, 200));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const after = new HookJournal(path);
  assert.equal(after.load('shop', 'deploy-summary', 'r-0', T0 + HOUR).duplicate, true);
  // The rate still counts them: the 30 newest are within the hour of the last.
  assert.equal(admit(after.load('shop', 'deploy-summary', 'next', T0 + (n - 1) * MIN), T0 + (n - 1) * MIN).kind, 'busy');
});

test('HookJournal — compaction at boot forgets what is older than a day', () => {
  const path = tmpPath();
  const old = d('old', { at: T0 - 2 * DAY });
  appendFileSync(path, [line('accept', old), line('done', old, { outcome: 'posted' }), line('accept', d('new'))].join('\n') + '\n');
  const j = new HookJournal(path);
  j.compact(T0);
  assert.deepEqual(readFileSync(path, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l).delivery), ['new']);
  assert.equal(j.load('shop', 'deploy-summary', 'old', T0).duplicate, false);
  assert.deepEqual(j.recover().rerun.map((x) => x.delivery), ['new']);
});
