import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensembleView } from './ensembleview.js';

test('the viewing node renders result fields, raw evidence, notes, questions and board Markdown without trusting holder markup', () => {
  const rich = '## Output\n\n- **bold**\n- _italic_\n\n| key | value |\n|---|---|\n| a | b |\n\n> quote\n\n```ts\nconst flag = true;\n```';
  const event = '<script>alert(1)</script> [bad](javascript:alert(2)) ![photo](https://site.example/)';
  const click = '[source](https://repo.example/work)';
  const r = {
    goal: '**Example**',
    checks: ['browser'],
    members: [{ task: 'plain text', result: { text: rich, evidence: click }, checkpoint: { text: '**progress**', evidence: '*support*' } }],
    tickets: [{ text: '**Why?**' }],
    report: 'What `worked`',
    proofs: [{ actor: 'system', kind: 'checked', text: 'browser · passed', n: 16 }],
    decision: { summary: '**Summary**', gaps: '- gap', dissent: '> Concern', next: '1. Recheck' },
    handover: { remaining: [{ task: '**test**' }] },
  };
  const page = {
    run: r,
    events: [
      { n: 2, kind: 'reply', actor: 'one', text: event },
      { actor: 'system', kind: 'usage', n: 3, text: '**machine**' },
    ],
    notes: [{ text: '*remember*' }],
    webMarkdown: [[rich, '<iframe>']],
    webReceipts: { 2: { passed: true } },
  };
  const before = JSON.stringify(page);
  const result = ensembleView(page) as { webMarkdown: [string, string][]; webReceipts: Record<number, unknown>; webTitle: string };
  const fragments = new Map(result.webMarkdown);
  assert.equal(JSON.stringify(page), before);
  assert.equal(result.webTitle, 'Example');
  assert.deepEqual(result.webReceipts, { 16: { name: 'browser', passed: true, exit: 0 } });
  for (const text of [
    r.report,
    r.goal,
    ...Object.values(r.decision),
    click,
    '*support*',
    '**progress**',
    '**Why?**',
    '*remember*',
    '**test**',
  ])
    assert.ok(fragments.has(text), text);
  for (const tag of ['h2', 'ul', 'strong', 'em', 'table', 'blockquote', 'code', 'pre'])
    assert.ok(fragments.get(rich)?.includes('<' + tag), tag);
  assert.doesNotMatch(fragments.get(rich)!, /iframe/);
  assert.match(fragments.get(event)!, /&lt;script&gt;/);
  assert.doesNotMatch(fragments.get(event)!, /<script|<img|href="javascript/);
  assert.match(fragments.get(click)!, /rel="noopener noreferrer"/);
  assert.equal(fragments.has('plain text'), false);
  assert.equal(fragments.has('**machine**'), false);
});
