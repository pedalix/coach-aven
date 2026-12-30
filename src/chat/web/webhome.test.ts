// The web Home's own cheat-sheet (webhome.ts) against the Slack App Home's (homeBullets): every command the Slack
// list teaches is on the web list as `/<verb>`, or named in WEB_LACKS with the reason — a verb added to Slack and
// forgotten here fails. And none of Slack's workspace words leak into a dedicated application.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CMD, homeBullets } from '../slack/blocks.js';
import { WEB_LACKS, webHomeBullets } from './webhome.js';

const verbsIn = (text: string, prefix: string): Set<string> => {
  const re = new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}([a-z]+)\\b`, 'g');
  return new Set([...text.matchAll(re)].map((m) => m[1]));
};

// Every line on: the rules' and the changes' verbs (RULES=1, CONFIG_WRITES) are compared too.
const ALL = { messaging: true, operatorControls: true, rules: true, writes: true, organisations: ['bluefin'] } as const;

test('every Slack Home verb is on the web Home, or listed as one the web lacks', () => {
  const slack = verbsIn(homeBullets(ALL).join('\n'), `${CMD} `);
  const web = verbsIn(webHomeBullets(ALL).join('\n'), '`/');
  const missing = [...slack].filter((v) => !web.has(v) && !(v in WEB_LACKS));
  assert.deepEqual(missing, [], `Slack Home verbs missing from webhome.ts (add them, or to WEB_LACKS with the reason): ${missing.join(', ')}`);
  for (const v of Object.keys(WEB_LACKS)) assert.ok(slack.has(v), `WEB_LACKS names ${v}, which the Slack Home no longer teaches`);
});

test('no Slack workspace words on the web Home: mentions, DMs, pickers, Slack Connect, workspaces', () => {
  const text = webHomeBullets(ALL).join('\n');
  for (const word of [/@-?mention/i, /\bDM\b/, /picker/i, /Slack/i, /workspace/i, new RegExp(CMD.replace('/', '\\/') + '\\b')]) {
    assert.doesNotMatch(text, word);
  }
});

test('the messaging bullets only with messaging', () => {
  assert.ok(webHomeBullets({ messaging: true, operatorControls: true }).length > webHomeBullets().length);
  assert.doesNotMatch(webHomeBullets().join('\n'), /\/asks/);
});

test('the operator-controls bullets only with the flag', () => {
  assert.ok(webHomeBullets({ operatorControls: true }).length > webHomeBullets().length);
  assert.doesNotMatch(webHomeBullets().join('\n'), /\/model|\/effort|\/operators/);
});

test('the rules and console lines only with the rules, the changes line only with writes; off, the list is what it was', () => {
  const added = (o: { rules?: boolean; writes?: boolean }) => webHomeBullets(o).filter((b) => !webHomeBullets().includes(b));
  assert.deepEqual(webHomeBullets({ rules: false, writes: false }), webHomeBullets());
  assert.equal(added({ rules: true }).length, 1);
  assert.doesNotMatch(webHomeBullets(ALL).join('\n'), /Agent console/);
  assert.doesNotMatch(webHomeBullets({ console: true }).join('\n'), /Agent console/);
  assert.match(webHomeBullets({ rules: true, console: true }).join('\n'), /Agent console.*Node or Map/);
  assert.equal(added({ writes: true }).length, 1);
  assert.deepEqual(verbsIn(added({ rules: true }).join('\n'), '`/'), new Set(['rules', 'allow', 'revoke']));
  assert.deepEqual(verbsIn(added({ writes: true }).join('\n'), '`/'), new Set(['plug', 'unplug', 'undo', 'add']));
  assert.match(added({ rules: true })[0], /`<kind>:<node>\/<name>`/, 'another node\'s thing, as the rules write it');
  assert.match(added({ rules: true })[0], /⚙️ Session\* card/, 'where a session\'s id and owner are');
  // A typed change's card is posted to the room the command came from, top level (commands.ts posts it with
  // `{ conv }` only; ChatCommand carries no thread) — the router's own answer says "in this conversation".
  assert.match(added({ writes: true })[0], /🛠 Proposed change\* card waits in the room, and on the page Node for the node's operators, until/);
  assert.doesNotMatch(added({ writes: true })[0], /card in the thread/);
  assert.doesNotMatch(webHomeBullets({ messaging: true, operatorControls: true, outboundFiles: true }).join('\n'), /`\/(allow|revoke|rules|plug|unplug|undo|add)\b/);
  // The new lines come with the rest unchanged, whatever else is on.
  const on = webHomeBullets(ALL);
  const both = [...added({ rules: true }), ...added({ writes: true }), ...webHomeBullets({ organisations: ALL.organisations }).filter((b) => !webHomeBullets().includes(b))];
  assert.deepEqual(on.filter((b) => !both.includes(b)), webHomeBullets({ messaging: true, operatorControls: true }));
});

test('the organisations line only on a node that holds one: its names, the two verbs, and where an operator joins', () => {
  assert.deepEqual(webHomeBullets({ organisations: [] }), webHomeBullets());
  const line = webHomeBullets({ organisations: ['bluefin', 'harbor'] }).filter((b) => !webHomeBullets().includes(b));
  assert.equal(line.length, 1);
  assert.match(line[0]!, /this node is in `bluefin`, `harbor`/);
  assert.deepEqual(verbsIn(line[0]!, '`/'), new Set(['login', 'logout']));
  assert.match(line[0]!, /\*Add organisation\* in the menu/);
  assert.match(line[0]!, /the projects its other nodes open to this one/);
});
