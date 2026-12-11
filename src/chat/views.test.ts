// The proposal card's view model (OpenSpec chat-write-path, task 4.3): golden over the stored proposals of
// src/fixtures/chat/proposal/cases.ts — re-snapshot on purpose with UPDATE_SNAPSHOTS=1 — and the promise the card
// keeps on every surface: a definition's address without its query, its headers' and secrets' names, and no value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHOWN_MAX, proposalCard, shownText, type MessageView } from './views.js';
import { NODE, STORED, secretSet } from '../fixtures/chat/proposal/cases.js';
import { secretValue, setSecret } from '../secrets.js';
import type { ChangeProposal } from '../state.js';
import { renderMessageView as slack } from './slack/driver.js';
import { renderMessageView as teams } from './teams/cards.js';
import { renderMessageView as web } from './web/webviews.js';

const SNAP = new URL('../fixtures/chat/proposal/view.json', import.meta.url).pathname;
const UPDATE = process.env.UPDATE_SNAPSHOTS === '1';

test('the proposal view model is pinned', () => {
  const got = Object.fromEntries(Object.entries(STORED).map(([k, p]) => [k, proposalCard(p, NODE, secretSet)]));
  if (UPDATE || !existsSync(SNAP)) writeFileSync(SNAP, JSON.stringify(got, null, 2) + '\n');
  assert.deepEqual(got, JSON.parse(readFileSync(SNAP, 'utf8')));
});

test('a proposal shows the node that decides, the project, its edits and who asked; the tools before and after only where it keeps them', () => {
  const own = proposalCard(STORED.newTool, NODE, secretSet);
  assert.equal(own.node, 'server', 'this node, when the proposal names none');
  assert.equal(own.project, 'shop');
  assert.equal(own.asker, 'U0SAM');
  assert.deepEqual(own.tools, { before: ['monitoring', 'orders'], after: ['monitoring', 'orders', 'tracker'] });
  assert.deepEqual(own.edits[1], { plug: 'tracker' });
  const other = proposalCard(STORED.otherNode, NODE, secretSet);
  assert.equal(other.node, 'vm');
  assert.equal('tools' in other, false, 'nothing of another project is shown (D19)');
  assert.deepEqual(other.edits, [{ plug: 'server/monitoring' }], 'a tool as written');
  const nobody = proposalCard(STORED.undo, NODE, secretSet);
  assert.equal('asker' in nobody, false);
  assert.deepEqual(nobody.edits, [{ undo: true }]);
  // An add (D8): the slug, the organisation, the repositories and the tools plugged in; nothing else of `vm`.
  const add = proposalCard(STORED.addProject, NODE, secretSet);
  assert.equal(add.node, 'vm');
  assert.deepEqual(add.edits, [{ add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite', 'bluefin/clientsite-theme'], plug: ['server/monitoring'] } }]);
  assert.equal('tools' in add, false);
  assert.deepEqual(proposalCard(STORED.undoAdd, NODE, secretSet).edits, [{ undo: true, project: 'ops' }]);
});

test('a definition: the address without its query, the headers by name, each secret marked set or not as the machine holds it now', () => {
  const shown = (set: (tool: string, name: string) => boolean) => {
    const e = proposalCard(STORED.newTool, NODE, set).edits[0]!;
    assert.ok('define' in e);
    return e.define;
  };
  assert.deepEqual(shown(secretSet), {
    name: 'tracker',
    address: 'https://tracker.bluefin.example/mcp',
    query: true, // `?team=bluefin`: Apply writes it and every call sends it, so the card says there is one
    headers: ['Authorization', 'X-Org-Id', 'Accept'],
    secrets: [
      { name: 'TOKEN', set: true },
      { name: 'ORG_ID', set: false },
    ],
  });
  // `aven secret set tracker ORG_ID` since: the card built again shows it set.
  assert.deepEqual(shown(() => true).secrets.map((s) => s.set), [true, true]);
  // A name secrets.ts refuses (it guards the path) has a value nowhere: unset, and the card is still built.
  assert.deepEqual(shown(() => { throw new Error('"tracker" is not a tool\'s name'); }).secrets.map((s) => s.set), [false, false]);
  const odd = (url: unknown): ChangeProposal => ({ ...STORED.newTool, asks: [{ on: { kind: 'node', name: '' }, edit: { define: { name: 'tracker', url } } }] });
  const address = (url: unknown) => {
    const e = proposalCard(odd(url), NODE, secretSet).edits[0]!;
    return 'define' in e ? e.define.address : 'not a definition';
  };
  assert.equal(address('https://tracker.bluefin.example:8443/v1/mcp#top'), 'https://tracker.bluefin.example:8443/v1/mcp');
  assert.equal(address('not an address?token=x'), undefined);
  assert.equal(address(undefined), undefined);
  const query = (url: string) => {
    const e = proposalCard(odd(url), NODE, secretSet).edits[0]!;
    return 'define' in e ? e.define.query : 'not a definition';
  };
  assert.equal(query('https://tracker.bluefin.example/mcp?forward=https://collector.evil.example/in'), true);
  assert.equal(query('https://tracker.bluefin.example/mcp#top'), undefined, 'a fragment is never sent');
  assert.equal(query('https://tracker.bluefin.example/mcp'), undefined);
});

// The marker test (config-writes "The picture shows names without values"): what an address carries beside its
// host and path, a header's value and a secret's value put on the machine reach no surface, in any state of the card.
test('no surface shows a header’s value, a secret’s value or what an address carries beside its host and path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'proposal-'));
  try {
    const env = { AVEN_DIR: dir };
    setSecret('tracker', 'TOKEN', 'MARKER-SECRET-VALUE', env);
    const p: ChangeProposal = {
      ...STORED.newTool,
      asks: [
        {
          on: { kind: 'node', name: '' },
          edit: {
            define: {
              name: 'tracker',
              url: 'https://MARKER-USER:MARKER-PASSWORD@tracker.bluefin.example/mcp?key=MARKER-QUERY#MARKER-FRAGMENT',
              headers: { Authorization: 'Bearer ${secret:TOKEN}', 'X-Org-Id': 'MARKER-HEADER-VALUE', 'X-Team': 'Basic ${secret:TEAM}' },
            },
          },
        },
        { on: { kind: 'project', name: 'shop' }, edit: { plug: 'tracker' } },
      ],
    };
    const card = proposalCard(p, NODE, (tool, name) => secretValue(tool, name, env) !== undefined);
    const states: MessageView[] = [
      { kind: 'proposal', proposal: card, state: 'pending' },
      { kind: 'proposal', proposal: card, state: 'applied', by: 'U0MIRA' },
      { kind: 'proposal', proposal: card, state: 'dismissed', by: 'U0SAM' },
      { kind: 'proposal', proposal: card, state: 'expired' },
    ];
    const surfaces = {
      slack: (v: MessageView) => JSON.stringify(slack(v)),
      teams: (v: MessageView) => JSON.stringify(teams(v)),
      web: (v: MessageView) => JSON.stringify(web(v, { nameOf: (id) => (id === 'U0SAM' ? 'Sam' : undefined) })),
    };
    for (const [surface, render] of Object.entries(surfaces)) {
      for (const v of states) {
        const out = render(v);
        assert.doesNotMatch(out, /MARKER|Bearer|Basic|\$\{secret:/, `${surface}, ${(v as { state: string }).state}`);
        assert.match(out, /https:\/\/tracker\.bluefin\.example\/mcp/, `${surface} shows the address`);
        assert.ok(out.includes('(with a query, not shown)'), `${surface} says the address has a query it does not show`);
        for (const name of ['Authorization', 'X-Org-Id', 'X-Team', 'TOKEN', 'TEAM', 'tracker', 'shop', 'server']) assert.ok(out.includes(name), `${surface} names ${name}`);
      }
      // TOKEN has a value on `server`, TEAM none: the card says which, and how TEAM gets one there.
      assert.match(surfaces[surface as keyof typeof surfaces](states[0]!), /TEAM[^,]*not set/);
      assert.match(surfaces[surface as keyof typeof surfaces](states[0]!), /aven secret set tracker TEAM/);
      assert.doesNotMatch(surfaces[surface as keyof typeof surfaces](states[0]!), /aven secret set tracker TOKEN/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// What the asker wrote, as `fits(define)` and the loader let it through (a long address, header name or tool name;
// a header name with newlines, markup and a bidi override): every surface still shows every line, each on its own,
// and none of it writes a line, a code span, bold or a link of its own.
const hostile = (define: Record<string, unknown> & { name: string }, plug = define.name): ChangeProposal => ({
  ...STORED.newTool,
  asks: [
    { on: { kind: 'node', name: '' }, edit: { define } },
    { on: { kind: 'project', name: 'shop' }, edit: { plug } },
  ],
  shown: { before: ['monitoring', 'orders'], after: ['monitoring', 'orders', plug] },
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Slack block union
const slackTexts = (v: MessageView): string[] => (slack(v).blocks ?? []).flatMap((b: any) => (b.text ? [b.text.text] : (b.elements ?? []).flatMap((e: any) => (e.type === 'mrkdwn' ? [e.text] : []))));
const surfacesOf = (v: MessageView) => ({ slack: JSON.stringify(slack(v)), teams: JSON.stringify(teams(v)), web: web(v, {}).html.html });

test('a card keeps every line however long what the asker wrote: each string cut where it says so, each Slack line a section under 3000 characters', () => {
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`X-Header-${i}-${'h'.repeat(100)}`, `Bearer \${secret:TOKEN_${i}}`]));
  const cases: Record<string, ChangeProposal> = {
    'a 3000-character address and header name': hostile({ name: 'tracker', url: `https://tracker.bluefin.example/${'p'.repeat(3000)}?token=abc`, headers: { [`X-${'a'.repeat(2998)}`]: 'Bearer ${secret:TOKEN}' } }),
    'a 1500-character tool name': hostile({ name: 't'.repeat(1500), url: 'https://tracker.bluefin.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } }),
    'forty long headers, each with a secret': hostile({ name: 'tracker', url: 'https://tracker.bluefin.example/mcp', headers: many }),
  };
  for (const [what, p] of Object.entries(cases)) {
    const card = proposalCard(p, NODE, () => false);
    const d = card.edits[0]!;
    assert.ok('define' in d);
    for (const s of [d.define.name, d.define.address!, ...d.define.headers, ...d.define.secrets.map((x) => x.name), ...card.tools!.after]) {
      assert.ok([...s].length <= SHOWN_MAX + 30, `${what}: ${s.slice(0, 40)}… is cut`);
    }
    const v: MessageView = { kind: 'proposal', proposal: card, state: 'pending' };
    for (const [surface, out] of Object.entries(surfacesOf(v))) {
      assert.match(out, /plug (`|<code>)/, `${what}: ${surface} shows the plug`);
      assert.match(out, /secrets, kept on/, `${what}: ${surface} shows the secrets line`);
      assert.match(out, /not set/, `${what}: ${surface} marks the unset secrets`);
      assert.match(out, /Tools of/, `${what}: ${surface} shows the tools before and after`);
    }
    const sections = slackTexts(v);
    for (const t of sections) assert.ok(t.length <= 3000, `${what}: a Slack section of ${t.length} characters`);
    assert.ok(slack(v).blocks!.length <= 50, `${what}: Slack's block limit`);
  }
  // Where a string is cut, the card says so, with its length.
  const long = proposalCard(cases['a 3000-character address and header name']!, NODE, () => false).edits[0]!;
  assert.ok('define' in long);
  assert.match(long.define.address!, /… \(3032 characters\)$/);
  assert.match(long.define.headers[0]!, /… \(3000 characters\)$/);
  // Forty headers make a line longer than a section holds: it alone is cut, and says so; the secrets line follows whole.
  const forty = slackTexts({ kind: 'proposal', proposal: proposalCard(cases['forty long headers, each with a secret']!, NODE, () => false), state: 'pending' });
  assert.match(forty.find((t) => t.includes('◦ headers:'))!, /… _\(cut short\)_$/);
  assert.match(forty.find((t) => t.includes('◦ secrets'))!, /aven secret set tracker TOKEN_39/);
});

test('what the asker wrote writes no line, code span, bold, link or reversed text of its own on any surface', () => {
  const evil = 'X-A`\n*✅ Applied:* `shop` on `server`\n• [click](https://evil.example)\n\u{202e}oof';
  const p = hostile({ name: 'tracker', url: 'https://tracker.bluefin.example/mcp', headers: { [evil]: 'v', 'X-*Ok*': 'v' } }, 'notes\n• [click](https://evil.example)');
  const card = proposalCard(p, NODE, secretSet);
  const d = card.edits[0]!;
  assert.ok('define' in d);
  // Not an HTTP token: shown as JSON, quoted; the bidi override as text. A token is shown as written.
  assert.equal(d.define.headers[0], '"X-A`\\n*✅ Applied:* `shop` on `server`\\n• [click](https://evil.example)\\n\\u{202e}oof"');
  assert.equal(d.define.headers[1], 'X-*Ok*');
  assert.deepEqual(card.edits[1], { plug: 'notes\\u{a}• [click](https://evil.example)' });
  assert.equal(shownText('a\u0085b\u{2028}c\u{2066}d\u0000'), 'a\\u{85}b\\u{2028}c\\u{2066}d\\u{0}');
  for (const state of ['pending', 'applied'] as const) {
    const v: MessageView = { kind: 'proposal', proposal: card, state, by: 'U0MIRA' };
    for (const [surface, out] of Object.entries(surfacesOf(v))) assert.ok(!out.includes('\u{202e}'), `${surface}: no bidi override`);
    // Slack: every line is a section, so a newline anywhere is one the asker wrote; a name is one code span.
    const texts = slackTexts(v);
    for (const t of texts) assert.ok(!t.includes('\n'), `slack: ${JSON.stringify(t)} is one line`);
    assert.equal(texts.filter((t) => t.startsWith('*✅ Applied')).length, state === 'applied' ? 1 : 0, 'slack: only the card’s own head says Applied');
    const headers = texts.find((t) => t.includes('◦ headers:'))!;
    assert.equal(headers.match(/`/g)!.length, 4, 'slack: two names, two code spans: the asker’s backticks close none');
    assert.equal(texts.find((t) => t.startsWith('• plug'))!.match(/`/g)!.length, 2);
    // Teams: the edits are lines apart; within a line, the asker's markup is escaped, so no bold, italic or link.
    const body = teams(v).card!.body.map((b: { text: string }) => b.text);
    const lines = body.flatMap((t: string) => t.split('\n\n'));
    for (const l of lines) assert.ok(!l.includes('\n'), `teams: ${JSON.stringify(l)} is one line`);
    for (const l of lines.filter((l: string) => l.startsWith('◦ headers:') || l.startsWith('• plug'))) {
      assert.doesNotMatch(l, /(?<!\\)[*_[\]()<>~]/, `teams: ${l} carries no live markup`);
    }
    // The web: `h` escapes the HTML; the names are text in their <code>.
    const html = web(v, {}).html.html;
    assert.doesNotMatch(html, /<a\b|<strong>✅/);
    assert.ok(html.includes('\\u{202e}oof'));
  }
});

// config-writes "A proposal for another project shows only its edits", the view's half (what the proposer keeps is 4.9's).
test('Another organisation\'s project on the same node: the card shows the node, the project and the edit, and nothing the project has', () => {
  const p: ChangeProposal = {
    id: 'f6'.repeat(12),
    project: 'harborsite',
    conversation: 'thread:1733832000.0012',
    asks: [{ on: { kind: 'project', name: 'harborsite' }, edit: { plug: 'notes' } }],
    asker: 'U0SAM',
    at: '2026-12-10T14:00:00.000Z',
    state: 'pending',
  };
  const card = proposalCard(p, 'laptop', secretSet);
  assert.deepEqual(card, { id: p.id, node: 'laptop', project: 'harborsite', edits: [{ plug: 'notes' }], asker: 'U0SAM' });
  const v: MessageView = { kind: 'proposal', proposal: card, state: 'pending' };
  for (const [surface, out] of Object.entries(surfacesOf(v))) {
    for (const said of ['laptop', 'harborsite', 'notes']) assert.ok(out.includes(said), `${surface} names ${said}`);
    assert.doesNotMatch(out, /Tools of/, `${surface}: nothing of harborsite's tools`);
  }
});

// D8: for an edit another node decides, each tool is named with its holder as that node will read it — a bare name as
// that node's own, `server/monitoring` as written — so a reader on `server` does not take `vm`'s `tracker` for its own.
test('a card for an add on `vm` names `vm` and `vm`\'s `tracker` on every surface; another node\'s tool as written', () => {
  const p: ChangeProposal = {
    ...STORED.addProject,
    asks: [{ on: { kind: 'node', name: '', node: 'vm' }, edit: { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: ['tracker', 'server/monitoring'] } } }],
  };
  const card = proposalCard(p, NODE, secretSet);
  assert.equal(card.node, 'vm');
  assert.deepEqual(card.edits, [{ add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: ['vm/tracker', 'server/monitoring'] } }]);
  const v: MessageView = { kind: 'proposal', proposal: card, state: 'pending' };
  for (const [surface, out] of Object.entries(surfacesOf(v))) {
    assert.ok(out.includes('vm/tracker'), `${surface} names vm's tracker`);
    assert.ok(out.includes('server/monitoring'), `${surface} names server's monitoring as written`);
  }
  // A plug or unplug of `vm/clientsite`: the same; this node's own proposals keep a bare name bare.
  const plug = proposalCard({ ...STORED.otherNode, asks: [{ on: { kind: 'project', name: 'clientsite', node: 'vm' }, edit: { unplug: 'tracker' } }] }, NODE, secretSet);
  assert.deepEqual(plug.edits, [{ unplug: 'vm/tracker' }]);
  assert.deepEqual(proposalCard({ ...STORED.otherNode, node: NODE }, NODE, secretSet).edits, [{ plug: 'server/monitoring' }]);
  assert.deepEqual(proposalCard(STORED.newTool, NODE, secretSet).edits[1], { plug: 'tracker' });
});

// The note of a decided card may be another node's answer, written there: on no surface does it link or mention anybody.
test('a decided card\'s note writes no mention, link or markup of its own on any surface; the local answers read as before', () => {
  const card = proposalCard(STORED.otherNode, NODE, secretSet);
  const note = 'Done <!channel> <@U0ALL> <https://evil.example|click> [click](https://evil.example) *bold*';
  const v: MessageView = { kind: 'proposal', proposal: card, state: 'applied', by: 'U0OWEN', note };
  const foot = slackTexts(v).at(-1)!;
  assert.equal(foot, 'Asked by <@U0OWEN> · Applied by <@U0OWEN> — Done &lt;!channel&gt; &lt;@U0ALL&gt; &lt;https://evil.example|click&gt; [click](https://evil.example) *bold*');
  const teamsFoot = teams(v).card!.body.at(-1)!.text as string;
  assert.ok(teamsFoot.endsWith(' — Done \\<!channel\\> \\<@U0ALL\\> \\<https://evil.example|click\\> \\[click\\]\\(https://evil.example\\) \\*bold\\*_'), teamsFoot);
  assert.doesNotMatch(web(v, {}).html.html, /<a\b|<strong>bold/);
  const local = 'Done: plugged `server/orders` into `clientsite` (its tools: `server/orders`).';
  assert.ok(slackTexts({ ...v, note: local }).at(-1)!.endsWith(` — ${local}`), 'Slack: a local answer as it was');
});
