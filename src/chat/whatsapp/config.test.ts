// The `whatsapp` config block: absent, partial (refused), full — and an operator who is not allowed is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whatsappConfigFrom } from '../../config.js';

const FULL = { WHATSAPP_TOKEN: 'tok', WHATSAPP_PHONE_ID: '200000000000002', WHATSAPP_APP_SECRET: 'sec', WHATSAPP_VERIFY_TOKEN: 'ver', WHATSAPP_ALLOWED: '+1 555 000 1111, 15550002222' };

test('no WHATSAPP_* → no block', () => {
  assert.equal(whatsappConfigFrom({}), undefined);
});

test('a partial set refuses to load, naming what is missing — WHATSAPP_ALLOWED included', () => {
  assert.throws(() => whatsappConfigFrom({ WHATSAPP_TOKEN: 'tok' }), /missing WHATSAPP_PHONE_ID, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN, WHATSAPP_ALLOWED/);
  assert.throws(() => whatsappConfigFrom({ ...FULL, WHATSAPP_ALLOWED: ' , ' }), /missing WHATSAPP_ALLOWED/);
});

test('the full block: numbers as digits, defaults, and operators within the allowed', () => {
  assert.deepEqual(whatsappConfigFrom(FULL), {
    token: 'tok', phoneId: '200000000000002', appSecret: 'sec', verifyToken: 'ver', allowed: ['15550001111', '15550002222'], operators: [], port: 3979, graphVersion: 'v26.0', statusDelayMs: 20_000,
  });
  const o = whatsappConfigFrom({ ...FULL, WHATSAPP_OPERATORS: '+15550001111', WHATSAPP_PORT: '4001', WHATSAPP_GRAPH_VERSION: 'v27.0', WHATSAPP_STATUS_DELAY_MS: '5000' });
  assert.deepEqual([o?.operators, o?.port, o?.graphVersion, o?.statusDelayMs], [['15550001111'], 4001, 'v27.0', 5000]);
  assert.throws(() => whatsappConfigFrom({ ...FULL, WHATSAPP_OPERATORS: '15550009999' }), /WHATSAPP_OPERATORS names numbers WHATSAPP_ALLOWED does not: 15550009999/);
});
