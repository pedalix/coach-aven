// The Teams Home card's own cheat-sheet (teamshome.ts) against the Slack App Home's (homeBullets): Teams offers every
// verb Slack teaches (the parity matrix in docs/teams.md), so each one is on the Teams list as `/<verb>` — a verb added
// to Slack and forgotten here fails — and none of Slack's own words (DMs, Slack Connect, workspaces, `/aven`) leak in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CMD, homeBullets } from '../slack/blocks.js';
import { teamsHomeBullets } from './teamshome.js';

const verbsIn = (text: string, prefix: string): Set<string> => {
  const re = new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}([a-z]+)\\b`, 'g');
  return new Set([...text.matchAll(re)].map((m) => m[1]));
};

// Every line on: the rules' and the changes' verbs (RULES=1, CONFIG_WRITES) are compared too.
const ALL = { messaging: true, operatorControls: true, rules: true, writes: true, organisations: ['bluefin'] } as const;

test('every Slack Home verb is on the Teams Home', () => {
  const slack = verbsIn(homeBullets(ALL).join('\n'), `${CMD} `);
  const teams = verbsIn(teamsHomeBullets(ALL).join('\n'), '`/');
  const missing = [...slack].filter((v) => !teams.has(v));
  assert.deepEqual(missing, [], `Slack Home verbs missing from teamshome.ts: ${missing.join(', ')}`);
});

test('no Slack words on the Teams Home: DMs, Slack Connect, workspaces, the Slack command', () => {
  const text = teamsHomeBullets(ALL).join('\n');
  for (const word of [/\bDMs?\b/, /Slack/i, /workspace/i, new RegExp(CMD.replace('/', '\\/') + '\\b')]) assert.doesNotMatch(text, word);
});

test('the messaging bullets only with messaging', () => {
  assert.ok(teamsHomeBullets({ messaging: true, operatorControls: true }).length > teamsHomeBullets().length);
  assert.doesNotMatch(teamsHomeBullets().join('\n'), /\/asks/);
});

test('the operator-controls bullets only with the flag', () => {
  assert.ok(teamsHomeBullets({ operatorControls: true }).length > teamsHomeBullets().length);
  assert.doesNotMatch(teamsHomeBullets().join('\n'), /\/model|\/effort|\/operators/);
});

test('the rules line only with the rules, the changes line only with writes; off, the list is what it was', () => {
  const added = (o: { rules?: boolean; writes?: boolean }) => teamsHomeBullets(o).filter((b) => !teamsHomeBullets().includes(b));
  assert.deepEqual(teamsHomeBullets({ rules: false, writes: false }), teamsHomeBullets());
  assert.equal(added({ rules: true }).length, 1);
  assert.equal(added({ writes: true }).length, 1);
  assert.deepEqual(verbsIn(added({ rules: true }).join('\n'), '`/'), new Set(['rules', 'allow', 'revoke']));
  assert.deepEqual(verbsIn(added({ writes: true }).join('\n'), '`/'), new Set(['plug', 'unplug', 'undo', 'add']));
  assert.match(added({ rules: true })[0], /`<kind>:<node>\/<name>`/, 'another node\'s thing, as the rules write it');
  assert.match(added({ rules: true })[0], /⚙️ Session\* card/, 'where a session\'s id and owner are');
  assert.doesNotMatch(teamsHomeBullets({ messaging: true, operatorControls: true }).join('\n'), /`\/(allow|revoke|rules|plug|unplug|undo|add)\b/);
  // The new lines come with the rest unchanged, whatever else is on.
  const on = teamsHomeBullets(ALL);
  const both = [...added({ rules: true }), ...added({ writes: true }), ...teamsHomeBullets({ organisations: ALL.organisations }).filter((b) => !teamsHomeBullets().includes(b))];
  assert.deepEqual(on.filter((b) => !both.includes(b)), teamsHomeBullets({ messaging: true, operatorControls: true }));
});

test('the organisations line only on a node that holds one: its names, the two verbs, and where an operator joins', () => {
  assert.deepEqual(teamsHomeBullets({ organisations: [] }), teamsHomeBullets());
  const line = teamsHomeBullets({ organisations: ['bluefin', 'harbor'] }).filter((b) => !teamsHomeBullets().includes(b));
  assert.equal(line.length, 1);
  assert.match(line[0]!, /this node is in `bluefin`, `harbor`/);
  assert.deepEqual(verbsIn(line[0]!, '`/'), new Set(['login', 'logout']));
  assert.match(line[0]!, /`aven org join`.*“Add organisation”/);
});
