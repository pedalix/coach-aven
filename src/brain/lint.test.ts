import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex } from './index.js';
import { TIDY_FINDINGS, tidyShare, lint, type Finding } from './lint.js';

const SEEN = new Date('2026-05-01T08:00:00.000Z');
const NOW = new Date('2026-06-15T08:00:00.000Z'); // 45 days later
const rec = (front: string, body = 'Body.\n'): string => `---\n${front}\n---\n${body}`;

const FILES: Record<string, string> = {
  'MEMORY.md': '- [a](glacier-12.md)\n- [b](glacier-12-followup.md)\n- [c](pricing.md)\n- [d](untyped.md)\n- [e](no-status.md)\n- [f](contact.md)\n- [g](gone.md)\n',
  'glacier-12.md': rec('kind: investigation\nstatus: open\nticket: GLACIER-12'),
  'glacier-12-followup.md': rec('kind: investigation\nstatus: fixed\nticket: glacier-12'),
  'pricing.md': rec('kind: domain'),
  'untyped.md': rec('name: an older note'),
  'no-status.md': rec('kind: investigation\nticket: GLACIER-20'),
  'contact.md': rec('kind: domain', 'Write to desk@skipass.example.\n'),
  'unlinked.md': rec('kind: method'),
};

const codes = (fs: Finding[], name: string): string[] => fs.filter((f) => f.records.includes(name)).map((f) => f.code).sort();

test('lint — the findings of design D6, each on the record that has it', () => {
  const fs = lint(buildIndex(FILES, SEEN), { now: NOW });
  assert.deepEqual(codes(fs, 'glacier-12.md'), ['open-stale', 'same-ticket']);
  assert.deepEqual(codes(fs, 'glacier-12-followup.md'), ['same-ticket']);
  assert.deepEqual(codes(fs, 'pricing.md'), []);
  assert.deepEqual(codes(fs, 'untyped.md'), ['no-kind']);
  assert.deepEqual(codes(fs, 'no-status.md'), ['no-status']);
  assert.deepEqual(codes(fs, 'contact.md'), ['personal-data']);
  assert.deepEqual(codes(fs, 'unlinked.md'), ['not-linked']);
  assert.deepEqual(codes(fs, 'gone.md'), ['no-file']);
  assert.match(fs.find((f) => f.code === 'open-stale')!.text, /`open` for 45 days/);
  // The finding names the pattern and the count, never the address.
  assert.ok(!JSON.stringify(fs).includes('desk@'));
});

test('lint — an open record whose ticket the tracker resolved is listed as that, once, with the date — not also as stale', () => {
  const resolved = new Map([['GLACIER-12', '2026-06-02T10:00:00.000Z']]);
  const fs = lint(buildIndex(FILES, SEEN, undefined, undefined, resolved), { now: NOW });
  assert.deepEqual(codes(fs, 'glacier-12.md'), ['same-ticket', 'ticket-resolved']);
  assert.match(fs.find((f) => f.code === 'ticket-resolved')!.text, /the tracker resolved GLACIER-12 on 2026-06-02/);
  // The follow-up record is `fixed`: its ticket's outcome is in the index, and nothing is wrong with it.
  assert.deepEqual(codes(fs, 'glacier-12-followup.md'), ['same-ticket']);
});

test('lint — an index longer than a session loads is a finding on the index itself', () => {
  const line = (i: number): string => `- [Record ${i}](r${i}.md) — ${'a hook that says far too much about the record. '.repeat(3)}\n`;
  const files: Record<string, string> = { 'MEMORY.md': Array.from({ length: 190 }, (_, i) => line(i)).join('') };
  for (let i = 0; i < 190; i++) files[`r${i}.md`] = rec('kind: domain');
  const fs = lint(buildIndex(files, SEEN), { now: NOW });
  assert.deepEqual(fs.map((f) => f.code), ['index-over-limit']);
  assert.deepEqual(fs[0].records, ['MEMORY.md']);
  assert.match(fs[0].text, /^MEMORY\.md: \d+\.\d KB in 190 lines — a session loads only the first 25\.0 KB or 200 lines/);
  // 201 short lines are over the limit too; 200 are not.
  const short = (n: number): Record<string, string> => ({ 'MEMORY.md': Array.from({ length: n }, (_, i) => `- [r](r${i}.md)\n`).join(''), ...Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}.md`, rec('kind: domain')])) });
  assert.deepEqual(lint(buildIndex(short(201), SEEN), { now: NOW }).map((f) => f.code), ['index-over-limit']);
  assert.deepEqual(lint(buildIndex(short(200), SEEN), { now: NOW }), []);
});

test('lint — 30 days open is not stale yet; without a tracker\'s answer nothing is reported resolved', () => {
  const fs = lint(buildIndex(FILES, SEEN), { now: new Date('2026-05-31T08:00:00.000Z') });
  assert.deepEqual(codes(fs, 'glacier-12.md'), ['same-ticket']);
});

test('lint — a clean set has no findings', () => {
  const clean = { 'MEMORY.md': '[p](pricing.md)', 'pricing.md': rec('kind: domain') };
  assert.deepEqual(lint(buildIndex(clean, SEEN), { now: NOW }), []);
});

test('tidyShare — at most 15 findings, oldest first, stable', () => {
  const f = (i: number, since: string): Finding => ({ code: 'no-kind', records: [`r${i}.md`], text: `r${String(i).padStart(2, '0')}.md: no kind`, since });
  const many = Array.from({ length: 20 }, (_, i) => f(i, i < 10 ? '2026-03-01T00:00:00.000Z' : '2026-01-01T00:00:00.000Z'));
  const share = tidyShare(many);
  assert.equal(share.length, TIDY_FINDINGS);
  assert.deepEqual(share.slice(0, 10).map((x) => x.records[0]), Array.from({ length: 10 }, (_, i) => `r${i + 10}.md`));
  assert.deepEqual(share.slice(10).map((x) => x.records[0]), ['r0.md', 'r1.md', 'r2.md', 'r3.md', 'r4.md']);
  assert.deepEqual(tidyShare([...many].reverse()), share);
});
