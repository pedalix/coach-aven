import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whatsappConfigFrom } from '../../config.js';

test('no WHATSAPP_* → no block', () => {
  assert.equal(whatsappConfigFrom({}), undefined);
});

test('another WHATSAPP_* without the bot\'s number refuses to load', () => {
  assert.throws(() => whatsappConfigFrom({ WHATSAPP_OPERATORS: '15550001111' }), /WHATSAPP_OPERATORS set without WHATSAPP_NUMBER/);
});

test('the block: numbers as digits, the edit window\'s default', () => {
  assert.deepEqual(whatsappConfigFrom({ WHATSAPP_NUMBER: '+1 555 010 0100' }), { number: '15550100100', operators: [], statusMinMs: 3000 });
  assert.deepEqual(whatsappConfigFrom({ WHATSAPP_NUMBER: '15550100100', WHATSAPP_OPERATORS: '+15550001111, 15550002222', WHATSAPP_STATUS_MIN_MS: '5000' }), { number: '15550100100', operators: ['15550001111', '15550002222'], statusMinMs: 5000 });
  assert.throws(() => whatsappConfigFrom({ WHATSAPP_NUMBER: '1', WHATSAPP_STATUS_MIN_MS: '-1' }), /non-negative/);
});
