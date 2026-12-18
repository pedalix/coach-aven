// The listener's doors: what a request without the signature gets, what the handshake answers, and that a stranger's
// message never reaches the core while an allowed number's does, once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dispatch, webhookHandler, WEBHOOK_PATH, type Handlers } from './app.js';
import { whatsappDriver } from './driver.js';
import type { WebhookBody, Inbound } from './events.js';
import type { ChatMessage } from '../driver.js';
import { RecentSet } from '../../recent.js';

const WA = { appSecret: 'app-secret', verifyToken: 'verify-me' };

async function serve(onBatch: (b: WebhookBody) => void) {
  const server = createServer((req, res) => void webhookHandler(WA, onBatch)(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test('POST: signed → 200 and the batch; unsigned or wrong → 401 and nothing; another path → 404', async () => {
  const batches: WebhookBody[] = [];
  const s = await serve((b) => batches.push(b));
  try {
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    const sig = `sha256=${createHmac('sha256', WA.appSecret).update(body).digest('hex')}`;
    const ok = await fetch(`${s.base}${WEBHOOK_PATH}`, { method: 'POST', body, headers: { 'X-Hub-Signature-256': sig } });
    assert.equal(ok.status, 200);
    assert.equal((await fetch(`${s.base}${WEBHOOK_PATH}`, { method: 'POST', body })).status, 401);
    assert.equal((await fetch(`${s.base}${WEBHOOK_PATH}`, { method: 'POST', body: `${body} `, headers: { 'X-Hub-Signature-256': sig } })).status, 401);
    assert.equal((await fetch(`${s.base}/elsewhere`, { method: 'POST', body })).status, 404);
    assert.equal(batches.length, 1);
  } finally {
    await s.close();
  }
});

test('GET: the handshake echoes the challenge for the verify token, 403 otherwise', async () => {
  const s = await serve(() => {});
  try {
    const ok = await fetch(`${s.base}${WEBHOOK_PATH}?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=42`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), '42');
    assert.equal((await fetch(`${s.base}${WEBHOOK_PATH}?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42`)).status, 403);
  } finally {
    await s.close();
  }
});

test('a stranger reaches nothing; an allowed number reaches the core once, however often Meta delivers it', async () => {
  const reached: string[] = [];
  const strangers: string[] = [];
  const handlers = { messages: { onMessage: async (m: ChatMessage) => void reached.push(m.id), onMention: async () => {} }, commands: { run: async () => {} }, core: { actions: {} } } as unknown as Handlers;
  const driver = whatsappDriver({ send: async () => ({ id: 'x' }), media: async () => undefined }, { statusDelayMs: 0, allowed: () => true });
  const seen = new RecentSet(60_000);
  const msg = (user: string, id: string): Inbound => ({ kind: 'message', msg: { conv: user, id, text: 'hi', actor: { tenant: 'p', user }, direct: true, hasFiles: false, files: async () => undefined, claim: () => true } });
  const deps = { driver, handlers, allowed: (u: string) => u === '15550001111', stranger: (u: string) => void strangers.push(u), claim: (k: string) => seen.claim(k) };
  await dispatch(msg('15550009999', 'wamid.S'), deps);
  await dispatch(msg('15550001111', 'wamid.A'), deps);
  await dispatch(msg('15550001111', 'wamid.A'), deps);
  assert.deepEqual(reached, ['wamid.A']);
  assert.deepEqual(strangers, ['15550009999']);
});
