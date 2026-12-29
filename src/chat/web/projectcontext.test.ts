import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brainAfterTurn } from '../../brain/store.js';
import { sample } from '../../ensemble/fixture.js';
import { journalKey } from '../../ensemble/journal.js';
import { operatorKey } from '../../ensemble/model.js';
import { memoryRepoDir } from '../../memjournal.js';
import { ensembleView } from './ensembleview.js';
import { briefReader, inspectBrain, preparedBrief } from './projectcontext.js';

test('a prepared assignment is an editable default for one operator and revision, never an action', (t) => {
  const p = sample();
  const x = p.ensemble!;
  const fields = { title: 'Field survey', goal: 'Find the gaps.\nExplain the evidence.', starters: ['one'] };
  const doc = { ...fields, owner: operatorKey(p), project: p.slug, revision: x.revision, permits: ['browser'], budgetUsd: 55, op: 'start' };
  const dir = mkdtempSync(join(tmpdir(), 'prepared-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = briefReader(join(dir, 'board.sqlite'));
  const path = join(dir, 'field.brief.json');
  assert.equal(read(p), undefined);
  writeFileSync(path, '{');
  assert.equal(read({ ...p }), undefined);
  writeFileSync(path, JSON.stringify(doc));
  assert.deepEqual(read({ ...p }), fields);
  assert.equal(read({ ...p, ensemble: { ...x, operator: 'other' } }), undefined);
  assert.equal(read({ ...p, organisation: 'else' }), undefined);
  assert.equal(briefReader(':memory:')(p), undefined);
  x.members[1].independentOf = 'one';
  for (const bad of [
    { goal: '' },
    { title: 4 },
    { goal: 'a'.repeat(6001) },
    { starters: ['no'] },
    { starters: ['one', 'one'] },
    { starters: ['two'] },
    { starters: [] },
    { starters: 'one' },
    { revision: 'b'.repeat(40) },
    { project: 'other' },
    { owner: 'other' },
    { goal: 'postgresql://test:password@example.test/db' },
  ]) {
    assert.equal(preparedBrief(p, JSON.stringify({ ...doc, ...bad })), undefined);
  }
  assert.deepEqual(preparedBrief(p, JSON.stringify({ ...doc, starters: ['one', 'two'] }))?.starters, ['one', 'two']);
});

test('the operator reads only current, scoped topics, never transcripts, private metadata or rejected notes', async (t) => {
  const before = process.env.AVEN_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'inspect-'));
  process.env.AVEN_DIR = dir;
  t.after(() => {
    if (before === undefined) delete process.env.AVEN_DIR;
    else process.env.AVEN_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  });
  const p = sample();
  const key = journalKey({ slug: p.slug, owner: operatorKey(p) });
  const repo = memoryRepoDir(key);
  mkdirSync(repo, { recursive: true });
  const files = {
    'use.md': '---\ntitle: Test cuts\n---\n**Shared** <script>alert("read")</script>',
    'MEMORY.md': '- [Test](use.md)',
    'password.md': 'postgresql://test:password@example.test/db',
    'large.md': 'a'.repeat(33000),
    'session.jsonl': 'private history',
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  symlinkSync(join(repo, 'session.jsonl'), join(repo, 'link.md'));
  await brainAfterTurn({ mirrorMemory: async () => ({ files, changed: ['use.md'], removed: [] }), memoryReads: () => ['use.md'] }, key, {
    key: 'ensemble:private:one',
    turnId: 'not-shared',
    by: 'agent',
    question: '',
    answer: '',
    logAnswer: false,
  });
  const list = await inspectBrain(p, 'list');
  assert.deepEqual(list.topics!.map((n) => n.name).sort(), ['MEMORY.md', 'use.md']);
  const id = list.topics!.find((n) => n.name === 'use.md')!.id;
  const detail = await inspectBrain(p, id);
  assert.equal(detail.topic?.member, 'one');
  assert.ok(detail.topic?.text.startsWith('**Shared**'));
  assert.doesNotMatch(JSON.stringify({ list, detail }), /private|not-shared|password|alert.*history/);
  const view = ensembleView({ ...detail, webMarkdown: [['raw', '<script>']] }) as { webMarkdown: [string, string][] };
  assert.match(view.webMarkdown[0][1], /<strong>Shared<\/strong>/);
  assert.doesNotMatch(view.webMarkdown[0][1], /<script>/);
  for (const bad of ['use.md', '../session.jsonl', '', undefined, [], 'a'.repeat(64)]) assert.ok((await inspectBrain(p, bad)).error);
  const other = { ...p, ensemble: { ...p.ensemble!, operator: 'other' } };
  assert.deepEqual(await inspectBrain(other, 'list'), { topics: [] });
  assert.ok((await inspectBrain(other, id)).error);
  writeFileSync(join(repo, 'use.md'), 'Later text');
  assert.ok((await inspectBrain(p, id)).error);
  const updated = (await inspectBrain(p, 'list')).topics!.find((n) => n.name === 'use.md')!;
  assert.equal(updated.changed, undefined);
  assert.equal((await inspectBrain(p, updated.id)).topic?.member, undefined);
});
