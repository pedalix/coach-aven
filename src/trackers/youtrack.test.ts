import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pickInternalGroup,
  commentUrl,
  matchesPrefix,
  attachmentUrl,
  fieldValueText,
  linkTypeLabel,
  mapIssue,
  pickTagApplier,
  taggerMatches,
  applierName,
  youtrackTracker,
} from './youtrack.js';
import type { Config } from '../config.js';
import type { ProjectConfig } from '../projects.js';
import { ticketOf } from './fixtures.js';

test('matchesPrefix: exact prefix and id-with-number, case-insensitive', () => {
  assert.equal(matchesPrefix('GLACIER-42', ['GLACIER']), true);
  assert.equal(matchesPrefix('glacier-42', ['GLACIER']), true); // case-insensitive
  assert.equal(matchesPrefix('GLACIER-42', ['glacier']), true);
  assert.equal(matchesPrefix('VALLORA-1', ['VALLORA', 'BRS', 'LAKORA']), true);
});

test('matchesPrefix: rejects non-matching and prefix-collisions', () => {
  assert.equal(matchesPrefix('ALIGRO-7', ['GLACIER']), false);
  // "ENG" must NOT match "GLACIER-1" — we require a full segment, not a substring.
  assert.equal(matchesPrefix('GLACIER-1', ['ENG']), false);
  assert.equal(matchesPrefix('', ['GLACIER']), false);
});

test('fieldValueText: flattens every custom-field value shape', () => {
  assert.equal(fieldValueText(null), '');
  assert.equal(fieldValueText(undefined), '');
  assert.equal(fieldValueText('Critical'), 'Critical'); // plain string
  assert.equal(fieldValueText(3), '3'); // plain number (e.g. votes)
  assert.equal(fieldValueText({ name: 'Open' }), 'Open'); // enum/state/version
  assert.equal(fieldValueText({ login: 'jdoe', fullName: 'Jane Doe' }), 'Jane Doe'); // user
  assert.equal(fieldValueText({ presentation: '1w 2d' }), '1w 2d'); // period
  assert.equal(fieldValueText({ text: 'free text' }), 'free text'); // text field
  assert.equal(fieldValueText([{ name: 'web' }, { name: 'api' }]), 'web, api'); // multi-value
  assert.equal(fieldValueText({}), ''); // unset object value
});

test('linkTypeLabel: direction-aware, falls back to name then a generic label', () => {
  const lt = { name: 'Duplicate', sourceToTarget: 'duplicates', targetToSource: 'is duplicated by' };
  assert.equal(linkTypeLabel('OUTWARD', lt), 'duplicates');
  assert.equal(linkTypeLabel('BOTH', lt), 'duplicates');
  assert.equal(linkTypeLabel('INWARD', lt), 'is duplicated by');
  assert.equal(linkTypeLabel('OUTWARD', { name: 'Relates' }), 'Relates');
  assert.equal(linkTypeLabel(undefined, undefined), 'relates to');
});

test('mapIssue: maps fields (dropping unset), date custom fields, and flattens links', () => {
  const mapped = mapIssue({
    idReadable: 'GLACIER-42',
    summary: 'Voucher fails',
    created: Date.UTC(2026, 6, 1),
    reporter: { login: 'support' },
    customFields: [
      { name: 'Priority', value: { name: 'Critical' } },
      { name: 'Assignee', value: null }, // unset → dropped
      { $type: 'DateIssueCustomField', name: 'Due Date', value: Date.UTC(2026, 6, 15) },
    ],
    links: [
      {
        direction: 'OUTWARD',
        linkType: { name: 'Duplicate', sourceToTarget: 'duplicates', targetToSource: 'is duplicated by' },
        issues: [{ idReadable: 'GLACIER-30', summary: 'Old voucher bug', resolved: 1750000000000 }],
      },
      { direction: 'INWARD', linkType: { name: 'Relates' }, issues: [] }, // empty link group → nothing
    ],
  }, 'https://yt.example.com/');
  assert.equal(mapped.url, 'https://yt.example.com/issue/GLACIER-42');
  assert.deepEqual(mapped.fields, [
    { name: 'Priority', value: 'Critical' },
    { name: 'Due Date', value: '2026-07-15' },
  ]);
  assert.deepEqual(mapped.links, [
    { type: 'duplicates', id: 'GLACIER-30', summary: 'Old voucher bug', resolved: true },
  ]);
  assert.equal(mapped.reporter, 'support');
  assert.equal(mapped.createdAt, '2026-07-01T00:00:00.000Z');
});

test('attachmentUrl: prefixes root-relative urls, passes absolute through', () => {
  assert.equal(
    attachmentUrl('https://yt.example.com/', '/api/files/abc?sign=xyz'),
    'https://yt.example.com/api/files/abc?sign=xyz',
  );
  // trailing slash on base + no leading slash on url still joins cleanly
  assert.equal(attachmentUrl('https://yt.example.com', 'api/files/abc'), 'https://yt.example.com/api/files/abc');
  assert.equal(
    attachmentUrl('https://yt.example.com', 'https://cdn.other/x.png'),
    'https://cdn.other/x.png',
  );
});

test('pickInternalGroup: prefers recommended Team, falls back to a single option, refuses ambiguity', () => {
  const team = { id: 'g1', name: 'caldora - Hillrail [24.335] Team' };
  const other = { id: 'g2', name: 'All Users' };
  // recommended team wins
  assert.deepEqual(pickInternalGroup([team], [other]), team);
  // no recommendation but exactly one candidate → take it (the common helpdesk shape)
  assert.deepEqual(pickInternalGroup([], [team]), team);
  // several candidates, exactly one "... Team" → take the team
  assert.deepEqual(pickInternalGroup([], [other, team]), team);
  // ambiguous (two teams / no team among several) → undefined: caller must FAIL, not post publicly
  assert.equal(pickInternalGroup([], [team, { id: 'g3', name: 'Another Team' }]), undefined);
  assert.equal(pickInternalGroup([], [other, { id: 'g4', name: 'Registered Users' }]), undefined);
  assert.equal(pickInternalGroup([], []), undefined);
});

test('commentUrl: deep-links the comment on the issue', () => {
  assert.equal(
    commentUrl('https://acmeyt.youtrack.cloud/', 'CG-50', '4-321'),
    'https://acmeyt.youtrack.cloud/issue/CG-50#focus=Comments-4-321.0-0',
  );
});

// Shape mirrors a real TagsCategory activity stream (verified against acmeyt.youtrack.cloud).
const tagAct = (login: string, added: string[], timestamp: number, removed: string[] = []) => ({
  timestamp,
  author: { login, fullName: login === 'Owen' ? 'Owen' : 'Carla Bowman', email: `${login.toLowerCase()}@example.ch` },
  added: added.map((name) => ({ name })),
  removed: removed.map((name) => ({ name })),
});

test('pickTagApplier: finds who added the trigger tag, ignoring other tags and removals', () => {
  const stream = [
    tagAct('Carla', ['Critical'], 1_000),
    tagAct('Owen', ['ai-auto-review'], 2_000),
    tagAct('Carla', [], 3_000, ['Critical']),
  ];
  assert.equal(pickTagApplier(stream, 'ai-auto-review')?.login, 'Owen');
  // case/whitespace-insensitive on the label, so YOUTRACK_LABEL casing can't break it
  assert.equal(pickTagApplier(stream, ' AI-Auto-Review ')?.login, 'Owen');
  // a tag nobody added, and an empty stream → undefined (caller falls back to the default path)
  assert.equal(pickTagApplier(stream, 'nope'), undefined);
  assert.equal(pickTagApplier([], 'ai-auto-review'), undefined);
});

test('pickTagApplier: re-added tag resolves to the LATEST adder, whatever the stream order', () => {
  const stream = [
    tagAct('Owen', ['ai-auto-review'], 5_000), // out of order on purpose — we sort by timestamp
    tagAct('Carla', ['ai-auto-review'], 1_000),
    tagAct('Carla', [], 2_000, ['ai-auto-review']),
  ];
  assert.equal(pickTagApplier(stream, 'ai-auto-review')?.login, 'Owen');
});

test('pickTagApplier: an authorless entry yields undefined, missing name fields blank out', () => {
  assert.equal(pickTagApplier([{ timestamp: 1, added: [{ name: 'ai-auto-review' }] }], 'ai-auto-review'), undefined);
  assert.deepEqual(
    pickTagApplier([{ timestamp: 1, author: { login: 'Owen' }, added: [{ name: 'ai-auto-review' }] }], 'ai-auto-review'),
    { login: 'Owen', fullName: '', email: '' },
  );
});

test('taggerMatches: matches login OR email, case-insensitively; empty list = feature off', () => {
  const owen = { login: 'Owen', fullName: 'Owen', email: 'owen@home.example' };
  assert.equal(taggerMatches(owen, ['owen']), true); // login, lowercased
  assert.equal(taggerMatches(owen, [' OWEN@HOME.EXAMPLE ']), true); // email, padded + uppercased
  assert.equal(taggerMatches(owen, ['carla@client.example', 'Owen']), true);
  assert.equal(taggerMatches(owen, ['carla@client.example']), false);
  assert.equal(taggerMatches(owen, []), false);
  assert.equal(taggerMatches(owen, ['']), false); // a stray comma in the env var must not match all
  assert.equal(taggerMatches(undefined, ['owen']), false); // unknown tagger → default path
});

test('applierName: prefers the full name, falls back to login then email', () => {
  assert.equal(applierName({ login: 'Owen', fullName: 'Owen Hale', email: 'i@x.ch' }), 'Owen Hale');
  assert.equal(applierName({ login: 'Owen', fullName: '', email: 'i@x.ch' }), 'Owen');
  assert.equal(applierName({ login: '', fullName: '', email: 'i@x.ch' }), 'i@x.ch');
});

test('youtrackTracker: a project owns the tickets of its prefixes, and only those', () => {
  const yt = { baseUrl: 'https://yt.example.com/', token: 't', label: 'AI auto review', ping: [], englishTaggers: [] };
  const tracker = youtrackTracker({ youtrack: yt } as unknown as Config, yt);
  const desk = { slug: 'caldora', youtrackProjects: ['VALLORA', 'BRS'] } as ProjectConfig;
  assert.equal(tracker.serves(desk), true);
  assert.equal(tracker.owns(desk, ticketOf('BRS-2')), true);
  assert.equal(tracker.owns(desk, ticketOf('GLACIER-4')), false);
  const none = { slug: 'plain' } as ProjectConfig;
  assert.equal(tracker.serves(none), false);
  assert.equal(tracker.owns(none, ticketOf('BRS-2')), false);
  assert.equal(tracker.url('BRS-2'), 'https://yt.example.com/issue/BRS-2');
  assert.equal(tracker.audience, 'support');
});
