// One project's night (OpenSpec company-brain, design D9): what starts a tidy, what it leaves behind, and when it
// stops — over the real mirror, index and lint in a temp installation directory, with a fake sandbox and engine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryRepoDir, mirrorMemory, type MirrorExec } from '../memjournal.js';
import { brainAfterTurn, brainProjectDir, readIndex, readLint, readTickets, readTidy, readUses, updateTidy } from './store.js';
import { nightlyTidy, type NightDeps } from './night.js';

const DIR = mkdtempSync(join(tmpdir(), 'aven-night-'));
const prev = process.env.AVEN_DIR;
before(() => void (process.env.AVEN_DIR = DIR));
after(() => {
  if (prev === undefined) delete process.env.AVEN_DIR;
  else process.env.AVEN_DIR = prev;
  rmSync(DIR, { recursive: true, force: true });
});

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
// A sandbox as the mirror sees it: memory files, and one repository's CLAUDE.md.
function sandbox(slug: string, files: Record<string, string>, box: { claudeMd?: string } = {}) {
  const exec: MirrorExec = async (command) => {
    if (command.includes('base64 <')) {
      const names = [.../'([^']+)'/g[Symbol.matchAll](/for f in (.*?); do/.exec(command)![1])].map((m) => m[1]);
      return { exitCode: 0, result: names.filter((n) => n in files).map((n) => `${n} ${Buffer.from(files[n]).toString('base64')}\n`).join('') };
    }
    const listing = Object.entries(files).map(([n, c]) => `${sha(c)}  ${n}`);
    if (box.claudeMd !== undefined) listing.push(`instructions ${sha(box.claudeMd)}  /work/shop/CLAUDE.md`);
    return { exitCode: 0, result: listing.join('\n') };
  };
  return {
    mirrorMemory: (message: string) => mirrorMemory(exec, memoryRepoDir(slug), '/mem', message, { 'shop/CLAUDE.md': '/work/shop/CLAUDE.md' }),
    memoryReads: () => Object.keys(files),
  };
}
const turn = { turnId: 't1', key: 'thread:1', by: 'person' as const, question: 'q', answer: 'a', logAnswer: true };

// The engine: `model` is what the tidy turn does to the files.
function deps(slug: string, files: Record<string, string>, box: { claudeMd?: string }, model: (prompt: string) => void, busy = false) {
  const prompts: string[] = [];
  const order: string[] = [];
  const d: NightDeps = {
    projectBusy: () => busy,
    fresh: async () => void order.push('fresh'),
    runAsk: async (_key, prompt, afterAsk) => {
      order.push('ask');
      prompts.push(prompt);
      model(prompt);
      await afterAsk(sandbox(slug, files, box));
      return 'Typed one record.';
    },
    key: `cron:tidy:${slug}`,
    memoryDir: '/mem',
    tidying: new Set(),
  };
  return { d, prompts, order };
}

test('a project that never wrote a record: nothing starts and no brain directory appears', async () => {
  const { d, prompts } = deps('empty', {}, {}, () => {});
  assert.equal(await nightlyTidy(d, 'empty', '05-10'), 'no-brain');
  assert.equal(existsSync(brainProjectDir('empty')), false);
  assert.deepEqual(prompts, []);
});

test('an empty lint starts no turn; findings start one, once a night, and the resolved finding is gone', async () => {
  const typed = '---\nname: Lift passes\nkind: domain\n---\nPriced per day.\n';
  const files: Record<string, string> = { 'MEMORY.md': '- [Lifts](lifts.md)\n', 'lifts.md': typed };
  await brainAfterTurn(sandbox('shop', files), 'shop', turn);
  const quiet = deps('shop', files, {}, () => {});
  assert.equal(await nightlyTidy(quiet.d, 'shop', '05-10'), 'nothing-due');
  assert.deepEqual(quiet.prompts, [], 'no turn, so a stopped sandbox stays stopped');
  assert.equal(await nightlyTidy(quiet.d, 'shop', '05-10'), 'done-today');

  files['refunds.md'] = '---\nname: Refunds\n---\nWithin 21 days.\n'; // a later turn writes an untyped, unlinked record
  await brainAfterTurn(sandbox('shop', files), 'shop', { ...turn, turnId: 't2' });
  const night = deps('shop', files, {}, () => {
    files['refunds.md'] = '---\nname: Refunds\nkind: domain\n---\nWithin 21 days.\n';
    files['MEMORY.md'] = '- [Lifts](lifts.md)\n- [Refunds](refunds.md)\n';
  });
  assert.equal(await nightlyTidy(night.d, 'shop', '05-11'), 'tidied');
  assert.equal(night.prompts.length, 1);
  assert.deepEqual(night.order, ['fresh', 'ask'], 'each night starts a fresh session, never resumes last night\'s');
  assert.match(night.prompts[0], /\[no-kind\] refunds\.md/);
  assert.match(night.prompts[0], /\[not-linked\] refunds\.md/);
  assert.deepEqual(await readLint('shop'), [], 'the mirror ran after the tidy');
  assert.deepEqual((await readTidy('shop')).given, {});
  assert.equal((await readUses('shop')).at(-1)?.by, 'routine', 'the tidy is a routine\'s turn in the use log');
  assert.equal(await nightlyTidy(night.d, 'shop', '05-11'), 'done-today');
});

test('a finding the tidy cannot resolve buys three turns, not one every night', async () => {
  const files: Record<string, string> = { 'MEMORY.md': '- [Desk](desk.md)\n', 'desk.md': '---\nname: Desk\nkind: domain\n---\nWrite to desk@skishop.example.\n' };
  await brainAfterTurn(sandbox('desk', files), 'desk', turn);
  const { d, prompts } = deps('desk', files, {}, () => {}); // the model leaves the address in
  for (const day of ['05-10', '05-11', '05-12']) assert.equal(await nightlyTidy(d, 'desk', day), 'tidied');
  assert.equal(await nightlyTidy(d, 'desk', '05-13'), 'nothing-due');
  assert.equal(prompts.length, 3);
  assert.equal((await readLint('desk'))?.[0]?.code, 'personal-data', 'still listed for people');
});

test('a project with a live turn is left for the next tick; a failed tidy is not retried that night', async () => {
  const files: Record<string, string> = { 'MEMORY.md': '- [A](a.md)\n', 'a.md': 'No frontmatter.\n' };
  await brainAfterTurn(sandbox('busy', files), 'busy', turn);
  const busy = deps('busy', files, {}, () => {}, true);
  assert.equal(await nightlyTidy(busy.d, 'busy', '05-10'), 'busy');
  assert.equal((await readTidy('busy')).lastDay, undefined);
  const failing = deps('busy', files, {}, () => {
    throw new Error('rate limited');
  });
  assert.equal(await nightlyTidy(failing.d, 'busy', '05-10'), 'failed');
  assert.equal(await nightlyTidy(failing.d, 'busy', '05-10'), 'done-today');
  assert.deepEqual((await readTidy('busy')).given, {}, 'a failure does not count towards the three runs');
});

test('a changed CLAUDE.md alone starts a tidy, which clears the finding; the first digest starts nothing', async () => {
  const files: Record<string, string> = { 'MEMORY.md': '- [Lifts](lifts.md)\n', 'lifts.md': '---\nname: Lift passes\nkind: domain\n---\nPriced per day.\n' };
  const box = { claudeMd: 'Deploy with make ship.\n' };
  await brainAfterTurn(sandbox('rules', files, box), 'rules', turn);
  const { d, prompts } = deps('rules', files, box, () => {});
  assert.equal(await nightlyTidy(d, 'rules', '05-10'), 'nothing-due', 'the first digest is the baseline');

  box.claudeMd = 'Deploy with npm run ship.\n';
  await brainAfterTurn(sandbox('rules', files, box), 'rules', { ...turn, turnId: 't2' });
  assert.equal((await readLint('rules'))?.[0]?.code, 'instructions-changed');
  assert.equal(await nightlyTidy(d, 'rules', '05-11'), 'tidied');
  assert.match(prompts[0], /\[instructions-changed\] shop\/CLAUDE\.md: changed since the last tidy/);
  assert.deepEqual(await readLint('rules'), []);
  assert.equal(await nightlyTidy(d, 'rules', '05-12'), 'nothing-due');
});

test('a project whose mirror fails is not tidied for a changed CLAUDE.md every night', async () => {
  const files: Record<string, string> = { 'MEMORY.md': '- [Lifts](lifts.md)\n', 'lifts.md': '---\nname: Lift passes\nkind: domain\n---\nPriced per day.\n' };
  const box = { claudeMd: 'Deploy with make ship.\n' };
  await brainAfterTurn(sandbox('broken', files, box), 'broken', turn);
  box.claudeMd = 'Deploy with npm run ship.\n';
  await brainAfterTurn(sandbox('broken', files, box), 'broken', { ...turn, turnId: 't2' });
  // From now on the listing fails: lint.json keeps the finding it had.
  const prompts: string[] = [];
  const d: NightDeps = {
    projectBusy: () => false,
    fresh: async () => {},
    runAsk: async (_key, prompt, afterAsk) => {
      prompts.push(prompt);
      await afterAsk({ mirrorMemory: async () => Promise.reject(new Error('memory listing failed (exit 1)')), memoryReads: () => [] });
      return 'Checked.';
    },
    key: 'cron:tidy:broken',
    memoryDir: '/mem',
    tidying: new Set(),
  };
  assert.equal(await nightlyTidy(d, 'broken', '05-10'), 'tidied');
  assert.equal((await readLint('broken'))?.[0]?.code, 'instructions-changed', 'the lint is stale');
  assert.equal(await nightlyTidy(d, 'broken', '05-11'), 'nothing-due');
  assert.equal(prompts.length, 1);
});

test('tidy.json — a mirror noting digests and a tidy settling its night do not overwrite each other', async () => {
  const files: Record<string, string> = { 'MEMORY.md': '- [A](a.md)\n', 'a.md': '---\nname: A\nkind: domain\n---\nText.\n' };
  await brainAfterTurn(sandbox('both', files, { claudeMd: 'one\n' }), 'both', turn);
  await Promise.all([
    updateTidy('both', (s) => ({ ...s, lastDay: '05-10' })),
    updateTidy('both', (s) => ({ ...s, seen: { ...s.seen, 'api/CLAUDE.md': 'e1' } })),
    updateTidy('both', (s) => ({ ...s, given: { ...s.given, 'no-kind:x.md': { n: 1, hash: 'h' } } })),
  ]);
  const s = await readTidy('both');
  assert.equal(s.lastDay, '05-10');
  assert.equal(s.seen?.['api/CLAUDE.md'], 'e1');
  assert.equal(s.given['no-kind:x.md']?.n, 1);
});

test('the night asks the tracker first: a resolved ticket turns its open record into a finding the tidy is given', async () => {
  const open = '---\nname: Glacier 12\nkind: investigation\nstatus: open\nticket: GLACIER-12\n---\nRefund not booked. Cause unknown.\n';
  const files: Record<string, string> = { 'MEMORY.md': '- [Glacier 12](glacier-12.md)\n', 'glacier-12.md': open };
  await brainAfterTurn(sandbox('desk', files), 'desk', turn);
  const asked: string[] = [];
  const night = deps('desk', files, {}, () => {
    files['glacier-12.md'] = open.replace('status: open', 'status: closed') + 'Ticket resolved in the tracker on 2026-06-02; how it ended is not recorded here.\n';
  });
  night.d.ticketState = async (ticket) => (asked.push(ticket), { resolvedAt: '2026-06-02T10:00:00.000Z' });
  assert.equal(await nightlyTidy(night.d, 'desk', '06-03'), 'tidied');
  assert.deepEqual(asked, ['GLACIER-12']);
  assert.match(night.prompts[0], /- \[ticket-resolved\] glacier-12\.md: `open`, but the tracker resolved GLACIER-12 on 2026-06-02/);
  assert.deepEqual(await readLint('desk'), []);
  assert.equal((await readIndex('desk'))!.records[0].ticketResolved, '2026-06-02T10:00:00.000Z', 'the next mirror keeps the tracker\'s date');
  assert.equal((await readTickets('desk'))['GLACIER-12'].resolvedAt, '2026-06-02T10:00:00.000Z');
  // The next night a resolved ticket is not asked about again, and nothing is due.
  assert.equal(await nightlyTidy(night.d, 'desk', '06-04'), 'nothing-due');
  assert.deepEqual(asked, ['GLACIER-12']);
});

test('a ticket still open, or a tracker that fails, starts nothing; a busy project does not ask twice in one night', async () => {
  const open = '---\nname: Glacier 30\nkind: investigation\nstatus: open\nticket: GLACIER-30\n---\nLift pass not printed.\n';
  const files: Record<string, string> = { 'MEMORY.md': '- [Glacier 30](glacier-30.md)\n', 'glacier-30.md': open };
  await brainAfterTurn(sandbox('lift', files), 'lift', turn);
  let asked = 0;
  const failing = deps('lift', files, {}, () => {});
  failing.d.ticketState = async () => {
    asked += 1;
    throw new Error('tracker unreachable');
  };
  assert.equal(await nightlyTidy(failing.d, 'lift', '05-02'), 'nothing-due');
  assert.equal(asked, 1);
  assert.deepEqual(failing.prompts, []);
  assert.deepEqual(await readTickets('lift'), {}, 'nothing was learned, so it is asked again');
  const unresolved = deps('lift', files, {}, () => {});
  unresolved.d.ticketState = async () => ((asked += 1), {});
  assert.equal(await nightlyTidy(unresolved.d, 'lift', '05-03'), 'nothing-due');
  assert.equal(asked, 2);
  // The scheduler ticks every minute of the hour: within one night the tracker is asked once.
  await updateTidy('lift', (s) => ({ ...s, lastDay: undefined }));
  assert.equal(await nightlyTidy(unresolved.d, 'lift', '05-03'), 'nothing-due');
  assert.equal(asked, 2);
});
