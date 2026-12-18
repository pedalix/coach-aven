// The WhatsApp Home's cheat-sheet (whatsapphome.ts) against the Slack App Home's (homeBullets): every verb the Slack
// list teaches is on the WhatsApp list as `/<verb>`, or named in WHATSAPP_LACKS with the reason — a verb added to Slack
// and forgotten here fails. And none of Slack's channel words leak into a 1:1 chat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CMD, homeBullets } from '../slack/blocks.js';
import { WHATSAPP_LACKS, whatsappHomeBullets } from './whatsapphome.js';

const verbsIn = (text: string, prefix: string): Set<string> => {
  const re = new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}([a-z]+)\\b`, 'g');
  return new Set([...text.matchAll(re)].map((m) => m[1]));
};
const ALL = { messaging: true, operatorControls: true, rules: true, writes: true, organisations: ['bluefin'] } as const;

test('every Slack Home verb is on the WhatsApp Home, or listed as one it lacks', () => {
  const slack = verbsIn(homeBullets(ALL).join('\n'), `${CMD} `);
  const wa = verbsIn(whatsappHomeBullets(ALL).join('\n'), '`/');
  const missing = [...slack].filter((v) => !wa.has(v) && !(v in WHATSAPP_LACKS));
  assert.deepEqual(missing, [], `Slack Home verbs missing from whatsapphome.ts (add them, or to WHATSAPP_LACKS with the reason): ${missing.join(', ')}`);
  for (const v of Object.keys(WHATSAPP_LACKS)) {
    assert.ok(slack.has(v), `WHATSAPP_LACKS names ${v}, which the Slack Home no longer teaches`);
    assert.ok(!wa.has(v), `WHATSAPP_LACKS names ${v}, which the WhatsApp Home teaches`);
  }
});

test('no Slack words on the WhatsApp Home: mentions, channels, threads, workspaces, the Slack command', () => {
  const text = whatsappHomeBullets(ALL).join('\n');
  for (const word of [/@-?mention/i, /\bchannel/i, /\bthread/i, /Slack/i, /workspace/i, new RegExp(CMD.replace('/', '\\/') + '\\b')]) assert.doesNotMatch(text, word);
});

test('the optional lines only with their flags', () => {
  const base = whatsappHomeBullets();
  assert.doesNotMatch(base.join('\n'), /\/asks|\/model|\/rules|\/plug|\/login/);
  for (const o of [{ messaging: true }, { operatorControls: true }, { rules: true }, { writes: true }, { organisations: ['bluefin'] }]) assert.ok(whatsappHomeBullets(o).length > base.length);
});
