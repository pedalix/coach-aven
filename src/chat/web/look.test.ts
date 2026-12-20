import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TONES, avatar, continues } from './look.js';

test('avatar — two initials from a name, one from an address, a stable tone per id', () => {
  assert.equal(avatar('Ann Lee', 'u1').initials, 'AL');
  assert.equal(avatar('Mira van der Berg', 'u2').initials, 'MB');
  assert.equal(avatar('nine@corp.example', 'u3').initials, 'N');
  assert.equal(avatar('owen.stone@corp.example', 'u3').initials, 'OS');
  assert.equal(avatar('  ', 'u4').initials, '?');
  assert.equal(avatar('élodie', 'u5').initials, 'É');
  assert.equal(avatar('Ann Lee', 'u1').tone, avatar('Someone Else', 'u1').tone, 'the tone follows the id, not the name');
  for (const id of ['a', 'b', 'web:owen', 'x'.repeat(500)]) assert.ok(avatar('A', id).tone >= 0 && avatar('A', id).tone < TONES);
});

test('continues — the same author under five minutes; the bot is one author; a private reply is its own run', () => {
  const ann = { id: 'u1', name: 'Ann' };
  const at = (min: number) => new Date(Date.UTC(2026, 11, 19, 10, min)).toISOString();
  assert.equal(continues(undefined, { by: ann, at: at(0) }), false);
  assert.equal(continues({ by: ann, at: at(0) }, { by: ann, at: at(4) }), true);
  assert.equal(continues({ by: ann, at: at(0) }, { by: ann, at: at(5) }), false, 'five minutes apart starts a new header');
  assert.equal(continues({ by: ann, at: at(0) }, { by: { id: 'u2', name: 'Bob' }, at: at(1) }), false);
  assert.equal(continues({ at: at(0) }, { at: at(1) }), true, 'two bot messages');
  assert.equal(continues({ at: at(0) }, { at: at(1), visibleTo: 'u1' }), false, 'a reply only Ann sees is not the room\'s run');
  assert.equal(continues({ by: ann, at: at(3) }, { by: ann, at: at(1) }), false, 'out of order: its own header');
});
