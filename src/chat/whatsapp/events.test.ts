// The webhook's half that decides what reaches the core: the signature, the handshake, and each message's shape
// (src/fixtures/chat/whatsapp/*.json, the Cloud API's documented payloads with invented numbers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseWebhook, verifyChallenge, verifySignature, mediaName, type WebhookBody } from './events.js';

const PHONE = '200000000000002';
const fixture = (name: string): WebhookBody => JSON.parse(readFileSync(new URL(`../../fixtures/chat/whatsapp/${name}.json`, import.meta.url), 'utf8')) as WebhookBody;

test('a body signed with the app secret passes; a changed byte, another secret or no header does not', () => {
  const raw = Buffer.from('{"object":"whatsapp_business_account"}');
  const sig = `sha256=${createHmac('sha256', 'app-secret').update(raw).digest('hex')}`;
  assert.equal(verifySignature(raw, sig, 'app-secret'), true);
  assert.equal(verifySignature(Buffer.from('{"object":"whatsapp_business_account" }'), sig, 'app-secret'), false);
  assert.equal(verifySignature(raw, sig, 'other'), false);
  assert.equal(verifySignature(raw, undefined, 'app-secret'), false);
  assert.equal(verifySignature(raw, 'sha256=zz', 'app-secret'), false);
});

test('the handshake echoes the challenge for our verify token only', () => {
  const q = (token: string, mode = 'subscribe') => new URLSearchParams({ 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': '1158201444' });
  assert.equal(verifyChallenge(q('verify-me'), 'verify-me'), '1158201444');
  assert.equal(verifyChallenge(q('wrong'), 'verify-me'), undefined);
  assert.equal(verifyChallenge(q('verify-me', 'unsubscribe'), 'verify-me'), undefined);
});

test('a text is a direct message from the number, a /command is a command with the Slack spelling taken off', async () => {
  const { inbound } = parseWebhook(fixture('text'), { phoneId: PHONE });
  assert.equal(inbound.length, 2);
  const [m, c] = inbound;
  assert.equal(m?.kind, 'message');
  if (m?.kind !== 'message') return;
  assert.equal(m.name, 'Mira Example');
  assert.deepEqual({ conv: m.msg.conv, id: m.msg.id, text: m.msg.text, direct: m.msg.direct, actor: m.msg.actor, hasFiles: m.msg.hasFiles }, {
    conv: '15550001111', id: 'wamid.TEXT1', text: 'shop why is the login slow?', direct: true, actor: { tenant: PHONE, user: '15550001111' }, hasFiles: false,
  });
  assert.equal(await m.msg.files(), undefined);
  assert.equal(c?.kind, 'command');
  if (c?.kind !== 'command') return;
  assert.equal(c.cmd.text, 'status');
  assert.equal(c.msgId, 'wamid.CMD1');
});

test('a button or a list tap is the control family and value it was sent with, on the message it was on', () => {
  const { inbound } = parseWebhook(fixture('interactive'), { phoneId: PHONE });
  const actions = inbound.flatMap((n) => (n.kind === 'action' ? [n.action] : []));
  assert.deepEqual(actions.map((a) => [a.id, a.value, a.msg?.id, a.where?.conv, a.canDialog]), [
    ['cancel_turn', 't-42', 'wamid.CARD1', '15550001111', true],
    ['dm_pick_project', 'p1:shop', 'wamid.LIST1', '15550001111', true],
  ]);
  assert.deepEqual(actions[0]?.ctx, { conv: '15550001111', user: '15550001111', msgId: 'wamid.TAP1' });
});

test('a photo and a document are files with the caption as the text; a voice note is named; a location is ignored', async () => {
  const seen: string[] = [];
  const { inbound } = parseWebhook(fixture('media'), {
    phoneId: PHONE,
    bearer: 'tok',
    media: (m) => {
      seen.push(m.id);
      return { name: mediaName(m), url: `https://graph.example/${m.id}`, mime: m.mime_type ?? '', size: 0 };
    },
  });
  assert.deepEqual(inbound.map((n) => n.kind), ['message', 'message', 'message', 'ignore']);
  const [img, doc, voice] = inbound.flatMap((n) => (n.kind === 'message' ? [n.msg] : []));
  assert.equal(img?.text, 'this error');
  assert.equal(img?.hasFiles, true);
  assert.deepEqual(await img?.files(), { refs: [{ name: 'photo.jpg', url: 'https://graph.example/300000000000003', mime: 'image/jpeg', size: 0 }], bearer: 'tok' });
  assert.equal((await doc?.files())?.refs[0]?.name, 'spec.pdf');
  assert.equal(voice?.hasFiles, false);
  assert.match(voice?.text ?? '', /voice note came along/);
  assert.deepEqual(seen, ['300000000000003', '300000000000004']);
});

test('a failed delivery is reported with its reason; a delivered one is not', () => {
  const { inbound, failures } = parseWebhook(fixture('statuses'), { phoneId: PHONE });
  assert.deepEqual(inbound, []);
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.id, 'wamid.OUT2');
  assert.match(failures[0]?.reason ?? '', /^131047 Re-engagement message — Message failed to send because more than 24 hours/);
});

test('a batch for another number, or not WhatsApp at all, reaches nobody', () => {
  assert.deepEqual(parseWebhook(fixture('text'), { phoneId: 'another' }).inbound.map((n) => n.kind), ['ignore']);
  assert.deepEqual(parseWebhook({ object: 'page' }, { phoneId: PHONE }).inbound.map((n) => n.kind), ['ignore']);
});

test('each message claims under its own id', () => {
  const claimed: string[] = [];
  const { inbound } = parseWebhook(fixture('text'), { phoneId: PHONE, claim: (k) => (claimed.push(k), true) });
  if (inbound[0]?.kind === 'message') inbound[0].msg.claim('mention');
  assert.deepEqual(claimed, ['mention:wamid.TEXT1']);
});
