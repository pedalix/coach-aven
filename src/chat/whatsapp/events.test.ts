// What a WhatsApp message is to the surface (src/fixtures/chat/whatsapp/*.json, Baileys' message shapes with invented
// numbers), where it goes, and the words that stand for buttons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { localCommand, mediaName, readMessage, route, type Me, type RawMessage } from './events.js';

const fixture = (name: string): RawMessage => JSON.parse(readFileSync(new URL(`../../fixtures/chat/whatsapp/${name}.json`, import.meta.url), 'utf8')) as RawMessage;
const ME: Me = { pn: '15550100100:3@s.whatsapp.net', lid: '88000000000009:3@lid' };

test('a 1:1 message delivered under a hidden id is the person\'s chat in phone-number form', () => {
  const m = readMessage(fixture('direct-text'), ME)!;
  assert.deepEqual(m, { id: '3EB0A1', chat: '15550001111@s.whatsapp.net', group: false, sender: '15550001111', senderJid: '88000000000001@lid', name: 'Mira', text: 'why is the login slow?', mentionsMe: false, repliesToMe: false });
});

test('a group mention of the bot (by its hidden id) is a mention, the mention taken out of the text; the sender is the number beside the hidden id', () => {
  const m = readMessage(fixture('group-mention'), ME)!;
  assert.equal(m.chat, '120363000000000001@g.us');
  assert.equal(m.group, true);
  assert.equal(m.sender, '15550002222');
  assert.equal(m.senderJid, '88000000000002@lid');
  assert.equal(m.mentionsMe, true);
  assert.equal(m.text, "let's sketch the landing page");
});

test('a reply to the bot in a group is a reply, without a mention', () => {
  const m = readMessage(fixture('group-reply'), ME)!;
  assert.equal(m.repliesToMe, true);
  assert.equal(m.mentionsMe, false);
  assert.equal(m.text, 'make the header taller');
});

test('media: the caption is the text, a wrapped document is found, a voice note is named by kind', () => {
  assert.deepEqual(readMessage(fixture('direct-image'), ME)?.media, { kind: 'image', mime: 'image/jpeg' });
  assert.equal(readMessage(fixture('direct-image'), ME)?.text, 'is this right?');
  const doc = readMessage(fixture('direct-document-ephemeral'), ME)!;
  assert.deepEqual([doc.media, doc.text, mediaName(doc.media!)], [{ kind: 'document', mime: 'application/pdf', name: 'spec.pdf' }, 'page 2', 'spec.pdf']);
  assert.equal(mediaName(readMessage(fixture('direct-voice'), ME)!.media!), 'voice.ogg');
});

test('the bot\'s own messages, statuses and empty messages are never ours', () => {
  assert.equal(readMessage({ key: { remoteJid: '15550001111@s.whatsapp.net', fromMe: true, id: 'x' }, message: { conversation: 'hi' } }, ME), undefined);
  assert.equal(readMessage({ key: { remoteJid: 'status@broadcast', id: 'x' }, message: { conversation: 'hi' } }, ME), undefined);
  assert.equal(readMessage({ key: { remoteJid: '15550001111@s.whatsapp.net', id: 'x' } }, ME), undefined);
});

test('route: a bound 1:1 from its person; a known caller in an unbound chat gets the id; strangers and idle group talk are dropped', () => {
  const direct = readMessage(fixture('direct-text'), ME)!;
  const mention = readMessage(fixture('group-mention'), ME)!;
  const reply = readMessage(fixture('group-reply'), ME)!;
  const knowsAll = () => true;
  const bound = () => true;
  const unbound = () => false;
  assert.deepEqual(route(direct, bound, knowsAll), { kind: 'direct' });
  assert.deepEqual(route(direct, unbound, knowsAll), { kind: 'unbound', chat: '15550001111@s.whatsapp.net' });
  assert.deepEqual(route(direct, bound, () => false), { kind: 'drop', why: 'a stranger', stranger: '15550001111' });
  assert.deepEqual(route(mention, bound, knowsAll), { kind: 'mention' });
  assert.deepEqual(route(reply, bound, knowsAll), { kind: 'reply' });
  assert.deepEqual(route(mention, unbound, knowsAll), { kind: 'unbound', chat: '120363000000000001@g.us' });
  assert.equal(route(reply, unbound, knowsAll).kind, 'drop');
  assert.deepEqual(route(mention, bound, (n) => n !== '15550002222'), { kind: 'drop', why: 'a stranger in a group', stranger: '15550002222' });
  assert.equal(route({ ...mention, mentionsMe: false }, bound, knowsAll).kind, 'drop');
});

test('the words: /cancel, /stop, /steps, /new, /session, the Slack spelling too; numbers only while a question is open', () => {
  assert.deepEqual(localCommand('/cancel', undefined), { kind: 'cancel' });
  assert.deepEqual(localCommand('/STOP', undefined), { kind: 'cancel' });
  assert.deepEqual(localCommand('/aven steps', undefined), { kind: 'steps' });
  assert.deepEqual(localCommand(' /new ', undefined), { kind: 'new' });
  assert.deepEqual(localCommand('/session', undefined), { kind: 'session' });
  assert.equal(localCommand('/status', undefined), undefined, 'a router verb is not a local word');
  assert.equal(localCommand('2', undefined), undefined, 'no question open: a number is a message');
  assert.deepEqual(localCommand('2', { questions: 1 }), { kind: 'answer', picks: [[2]] });
  assert.deepEqual(localCommand('1, 3', { questions: 1 }), { kind: 'answer', picks: [[1, 3]] });
  assert.deepEqual(localCommand('2 1', { questions: 2 }), { kind: 'answer', picks: [[2], [1]] });
  assert.deepEqual(localCommand('1,3; 2', { questions: 2 }), { kind: 'answer', picks: [[1, 3], [2]] });
  assert.equal(localCommand('2 apples', { questions: 1 }), undefined);
});
