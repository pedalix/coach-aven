// A project's memory as a tool of its node (OpenSpec shared-tools 7.2): `records` and `record` over the host's copy —
// the mirror and the index the company brain derives — in a temporary installation directory, fed through the real
// end of a turn (`brainAfterTurn`) from a fake sandbox, and never the logged answers or the use log.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryRepoDir, mirrorMemory, type MirrorExec } from '../memjournal.js';
import { MAX_CONTENT } from '../messaging/link.js';
import type { ToolResult } from '../mcpprobe.js';
import { brainAfterTurn, brainProjectDir, readAnswers, readIndex, readUses, type BrainTurn } from './store.js';
import { callMemory, MEMORY_FUNCTIONS } from './memorytool.js';

const DIR = mkdtempSync(join(tmpdir(), 'aven-memtool-'));
const prev = process.env.AVEN_DIR;
after(() => {
  if (prev === undefined) delete process.env.AVEN_DIR;
  else process.env.AVEN_DIR = prev;
  rmSync(DIR, { recursive: true, force: true });
});

const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

/** A project's sandbox as the mirror reads it when a turn ends; `execs` counts every command that reached it. */
function sandbox(slug: string, files: Record<string, string>) {
  let execs = 0;
  const exec: MirrorExec = async (command) => {
    execs++;
    if (command.includes('base64 -w0')) {
      const names = [.../'([^']+)'/g[Symbol.matchAll](/for f in (.*?); do/.exec(command)![1])].map((m) => m[1]);
      return { exitCode: 0, result: names.filter((n) => n in files).map((n) => `${n} ${Buffer.from(files[n]).toString('base64')}\n`).join('') };
    }
    return { exitCode: 0, result: Object.entries(files).map(([n, c]) => `${sha(c)}  ${n}`).join('\n') };
  };
  return {
    files,
    execs: () => execs,
    /** The turn ends: the host mirrors the sandbox, logs the use and the answer, rebuilds the index. */
    endTurn: (turn: BrainTurn) => brainAfterTurn({ mirrorMemory: (m) => mirrorMemory(exec, memoryRepoDir(slug), '/mem', m), memoryReads: () => Object.keys(files) }, slug, turn),
  };
}

// Everything the two logs hold that a result must never carry is marked.
const MARK = 'MARK-7f3e';
const turnOf = (n: number): BrainTurn => ({
  turnId: `${MARK}-turn-${n}`,
  key: `thread:${MARK}-key-${n}`,
  by: 'person',
  asker: `${MARK}-asker-${n}`,
  question: `${MARK}-question-${n}: may Mira refund order 4411 after 25 days?`,
  answer: `${MARK}-answer-${n}: no, refunds end after 21 days.`,
  link: `https://chat.example/${MARK}-link-${n}`,
  logAnswer: true,
});

const REFUNDS = '---\nname: Refunds\nkind: investigation\nstatus: answered\nticket: CAL-7\n---\nRefunds within 21 days of the order, per the shop terms.\n';
const LIFTS = '---\nname: Lift passes\nkind: domain\n---\nPriced per day.\n';
const CALDORA = { 'MEMORY.md': '- [Refunds](refunds.md)\n- [Lift passes](lifts.md)\n', 'refunds.md': REFUNDS, 'lifts.md': LIFTS };

before(async () => {
  process.env.AVEN_DIR = DIR;
  // caldora: two turns started by a person read `refunds.md`, the record of ticket CAL-7, and each logged its answer.
  const box = sandbox('caldora', { ...CALDORA });
  await box.endTurn(turnOf(1));
  await box.endTurn(turnOf(2));
});

const textOf = (r: ToolResult): string => (r.content as { type: string; text: string }[]).map((c) => c.text).join('\n');
const valueOf = (r: ToolResult): unknown => {
  assert.notEqual(r.isError, true, textOf(r));
  assert.equal(r.content.length, 1);
  return JSON.parse(textOf(r));
};
const refusal = (r: ToolResult): string => {
  assert.equal(r.isError, true);
  return textOf(r);
};

// ── The functions a route lists ──────────────────────────────────────────────────────────────────

test('MEMORY_FUNCTIONS: `records` and `record`, each with a description and an input schema, `record` taking a record\'s file name', () => {
  assert.deepEqual(MEMORY_FUNCTIONS.map((f) => f.name), ['records', 'record']);
  for (const f of MEMORY_FUNCTIONS) {
    assert.ok(f.description && f.description.length > 40, f.name);
    assert.equal((f.inputSchema as { type: string }).type, 'object');
  }
  assert.deepEqual((MEMORY_FUNCTIONS[1]!.inputSchema as { required: string[] }).required, ['name']);
});

// ── The memory tool reads the host's copy and nothing else ───────────────────────────────────────

test('Scenario: No logged answers — caldora\'s record of a ticket with two logged answers comes with its index line and provenance, and none of the questions and answers', async () => {
  const answers = await readAnswers('caldora');
  assert.equal(answers.length, 2, 'the ticket has two logged answers');
  const line = (await readIndex('caldora'))!.records.find((r) => r.name === 'refunds.md')!;
  assert.equal(line.provenance?.uses, 2, 'the index carries the provenance the use log gave it');

  const r = await callMemory('caldora', 'record', { name: 'refunds.md' });
  assert.deepEqual(valueOf(r), { index: line, text: REFUNDS }, 'the index line as index.json holds it, provenance included, and the text');
  for (const a of answers) for (const logged of [a.question, a.answer, a.key, a.turnId, a.asker!, a.link!]) assert.ok(!textOf(r).includes(logged), logged);
});

test('`records`: each record\'s name, kind, status, ticket, provenance and last change, from the index', async () => {
  const index = (await readIndex('caldora'))!;
  const listed = valueOf(await callMemory('caldora', 'records', {}));
  assert.deepEqual(
    listed,
    index.records.map((r) => JSON.parse(JSON.stringify({ name: r.name, kind: r.kind, status: r.status, ticket: r.ticket, provenance: r.provenance, lastChange: r.lastChange }))),
  );
  assert.deepEqual((listed as { name: string }[]).map((r) => r.name), ['lifts.md', 'refunds.md'], 'the records, not MEMORY.md');
  assert.deepEqual(valueOf(await callMemory('caldora', 'records', undefined)), listed, 'no arguments at all reads the same');
});

test('no line of `answers.jsonl` or `uses.jsonl` is ever in a result, whatever is asked', async () => {
  const lines = ['answers.jsonl', 'uses.jsonl'].flatMap((f) => readFileSync(join(brainProjectDir('caldora'), f), 'utf8').split('\n').filter(Boolean));
  assert.equal(lines.length, 4, 'two answers and two uses are logged');
  assert.equal((await readUses('caldora')).length, 2);
  const asks: [string, unknown][] = [
    ['records', {}],
    ['record', { name: 'refunds.md' }],
    ['record', { name: 'lifts.md' }],
    ['record', { name: 'MEMORY.md' }],
    ['record', { name: 'answers.jsonl' }],
    ['record', { name: 'uses.jsonl' }],
    ['record', { name: `../../brain/caldora/answers.jsonl` }],
    ['record', { name: 'CAL-7' }],
    ['history', { query: 'CAL-7' }],
  ];
  for (const [fn, args] of asks) {
    const text = textOf(await callMemory('caldora', fn, args));
    assert.ok(!text.includes(MARK), `${fn} ${JSON.stringify(args)}: ${text.slice(0, 200)}`);
    for (const l of lines) assert.ok(!text.includes(l));
  }
});

test('Scenario: A project that wrote nothing — `clientsite` lists no record, and the read leaves no directory behind', async () => {
  const box = sandbox('clientsite', {});
  await box.endTurn({ ...turnOf(9), key: 'thread:clientsite' });
  const r = await callMemory('clientsite', 'records', {});
  assert.deepEqual(valueOf(r), [], 'the list is empty, not an error');
  assert.match(refusal(await callMemory('clientsite', 'record', { name: 'refunds.md' })), /no record "refunds\.md" in the memory of clientsite/);
  assert.equal(existsSync(brainProjectDir('clientsite')), false);
  assert.equal(existsSync(memoryRepoDir('clientsite')), false);
});

test('Scenario: A turn that has not ended — the tool returns the copy the host took after the last turn that ended, and asks the sandbox nothing', async () => {
  const box = sandbox('shop', { 'refunds.md': REFUNDS });
  await box.endTurn({ ...turnOf(3), key: 'thread:shop' });
  const before = valueOf(await callMemory('shop', 'record', { name: 'refunds.md' })) as { index: { lastChange: string; hash: string } };

  // A turn of shop changes the record in its sandbox and is still running.
  box.files['refunds.md'] = REFUNDS.replace('21 days', '30 days');
  const execs = box.execs();
  const during = valueOf(await callMemory('shop', 'record', { name: 'refunds.md' })) as { index: { hash: string }; text: string };
  assert.equal(during.text, REFUNDS);
  assert.deepEqual(during, before);
  assert.deepEqual(valueOf(await callMemory('shop', 'records', {})), [{ name: 'refunds.md', kind: 'investigation', status: 'answered', ticket: 'CAL-7', provenance: (before.index as { provenance?: unknown }).provenance, lastChange: before.index.lastChange }]);
  assert.equal(box.execs(), execs, 'no read reached the sandbox');

  // The turn ends: the next read has its change.
  await box.endTurn({ ...turnOf(4), key: 'thread:shop' });
  const later = valueOf(await callMemory('shop', 'record', { name: 'refunds.md' })) as { index: { hash: string }; text: string };
  assert.equal(later.text, box.files['refunds.md']);
  assert.equal(later.index.hash, sha(box.files['refunds.md']!));
});

/** Every file under the installation directory, by path, with its content's hash. */
function tree(dir: string, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) tree(p, out);
    else out[p] = sha(readFileSync(p));
  }
  return out;
}

test('a read changes no record: the installation directory is byte for byte what it was', async () => {
  const before = tree(DIR);
  for (const [fn, args] of [['records', {}], ['record', { name: 'refunds.md' }], ['record', { name: 'nosuch.md' }], ['nope', {}]] as const) await callMemory('caldora', fn, args);
  await callMemory('harborsite', 'records', {});
  assert.deepEqual(tree(DIR), before);
});

// ── What the agent reads when there is no record to give ─────────────────────────────────────────

test('a record that does not exist is a tool error naming it; so is a file the index does not list, and a name that is no file name', async () => {
  assert.match(refusal(await callMemory('caldora', 'record', { name: 'nosuch.md' })), /no record "nosuch\.md" in the memory of caldora/);
  assert.match(refusal(await callMemory('caldora', 'record', { name: 'MEMORY.md' })), /no record "MEMORY\.md"/);
  assert.match(refusal(await callMemory('caldora', 'record', { name: '../state.json' })), /no record "\.\.\/state\.json"/);
  // Indexed, and gone from the copy since: no record either.
  const shop = sandbox('gone', { 'refunds.md': REFUNDS });
  await shop.endTurn({ ...turnOf(5), key: 'thread:gone' });
  rmSync(join(memoryRepoDir('gone'), 'refunds.md'));
  assert.match(refusal(await callMemory('gone', 'record', { name: 'refunds.md' })), /no record "refunds\.md" in the memory of gone/);
});

test('a call the tool cannot answer is a tool error, never a throw: no `name`, another function, a slug that is no safe path', async () => {
  for (const args of [{}, undefined, { name: 7 }, { name: '' }, 'refunds.md']) assert.match(refusal(await callMemory('caldora', 'record', args)), /give a record's file name in `name`/, JSON.stringify(args));
  assert.match(refusal(await callMemory('caldora', 'history', {})), /no function "history": the memory of caldora has records and record/);
  assert.match(refusal(await callMemory('../caldora', 'records', {})), /the memory of \.\.\/caldora could not be read \(Error\)/);
});

test('a result over the link\'s limit is `too large`: a record of 300 KiB, and a list of records past 256 KiB', async () => {
  assert.equal(MAX_CONTENT, 256 * 1024);
  // Words, not one run of letters: the index's personal-data scan (index.ts) is slow over one long run.
  const big = `---\nname: Order export\nkind: domain\n---\n${'Priced per day. '.repeat(300 * 64)}\n`;
  const box = sandbox('bigshop', { 'export.md': big, 'small.md': LIFTS });
  await box.endTurn({ ...turnOf(6), key: 'thread:bigshop' });
  assert.match(refusal(await callMemory('bigshop', 'record', { name: 'export.md' })), /^too large: the record result is over the 256 KiB a result may carry$/);
  assert.equal((valueOf(await callMemory('bigshop', 'record', { name: 'small.md' })) as { text: string }).text, LIFTS, 'the project\'s other records still read');

  // An index of thousands of records, as store.ts writes one.
  const at = '2026-12-01T08:00:00.000Z';
  const records = Array.from({ length: 4000 }, (_, i) => ({ name: `ticket-${i}.md`, kind: 'investigation', status: 'open', ticket: `CAL-${i}`, hash: sha(String(i)), firstSeen: at, lastChange: at }));
  mkdirSync(brainProjectDir('many'), { recursive: true });
  writeFileSync(join(brainProjectDir('many'), 'index.json'), JSON.stringify({ builtAt: at, records, linked: [] }));
  assert.match(refusal(await callMemory('many', 'records', {})), /^too large: the records result is over the 256 KiB a result may carry$/);
});

test('the tool is handed no sandbox and imports no driver: its whole input is the host\'s copy', () => {
  const imports = [...readFileSync(new URL('./memorytool.ts', import.meta.url), 'utf8').matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['../messaging/link.js', '../memjournal.js', '../mcpprobe.js', './store.js']);
  assert.equal(callMemory.length, 3, 'callMemory(slug, function, arguments)');
});
