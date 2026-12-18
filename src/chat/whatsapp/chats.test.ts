import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindingErrors, chatBindings, chatEntryError, isGroupJid, knownNumbers, numberOf } from './chats.js';

const P = [
  { slug: 'tutor-mira', whatsapp: ['15550001111'] },
  { slug: 'tutor-owen', whatsapp: ['15550002222'] },
  { slug: 'art', whatsapp: ['120363000000000001@g.us'] },
  { slug: 'shop' },
];

test('entries: a number or a group id, nothing else', () => {
  assert.equal(chatEntryError('15550001111'), undefined);
  assert.equal(chatEntryError('120363000000000001@g.us'), undefined);
  assert.equal(chatEntryError('15550001111-1600000000@g.us'), undefined);
  assert.match(chatEntryError('+1 555 000 1111') ?? '', /neither a number/);
  assert.match(chatEntryError(15550001111) ?? '', /not a string/);
});

test('bindings: a number is its person\'s chat, a group its id; one project per chat', () => {
  assert.deepEqual([...chatBindings(P)], [
    ['15550001111@s.whatsapp.net', 'tutor-mira'],
    ['15550002222@s.whatsapp.net', 'tutor-owen'],
    ['120363000000000001@g.us', 'art'],
  ]);
  assert.deepEqual(bindingErrors(P), []);
  assert.deepEqual(bindingErrors([...P, { slug: 'other', whatsapp: ['15550001111'] }]), ['WhatsApp chat 15550001111 is bound to both "tutor-mira" and "other"']);
});

test('the known people are the numbers the projects name, and the operators', () => {
  assert.deepEqual([...knownNumbers(P, ['15550009999'])].sort(), ['15550001111', '15550002222', '15550009999']);
});

test('jids', () => {
  assert.equal(numberOf('15550001111:12@s.whatsapp.net'), '15550001111');
  assert.equal(numberOf('88000000000001@lid'), undefined);
  assert.equal(isGroupJid('120363000000000001@g.us'), true);
  assert.equal(isGroupJid('15550001111@s.whatsapp.net'), false);
});
