import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { formatThing, KINDS, parseRule, VERBS } from '../rules.js';
import { generateKeyFile, open, seal } from './seal.js';
import {
  ACTS,
  formatNodeThing,
  isOrgId,
  METHODS,
  parseNodeThing,
  THING_KINDS,
  accepts,
  acceptsPerson,
  parsePersonPattern,
  personSender,
  senderPerson,
  challengeText,
  domainClaimOk,
  headerAad,
  isOtherHub,
  joinEnvelope,
  kdfInfo,
  parseAddress,
  parseClientFrame,
  parseHubFrame,
  parseSignInAnswer,
  SIGNIN_CODE_MAX,
  SIGNIN_STATE_RE,
  signInNode,
  parsePayload,
  parseSealed,
  parseTarget,
  parseWireEnvelope,
  KEY_RE,
  sealedOf,
  signingText,
  wireHeaderOf,
  type Envelope,
} from './protocol.js';

const FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/messaging/envelope.v2.json', import.meta.url), 'utf8')) as {
  envelope: Record<string, unknown>;
  sealed: Record<string, unknown> & { payload: Record<string, unknown> };
};
/** A public key's shape (43 base64url characters, canonical); the value is made up. */
const KEY = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopA';

test('targets — <installation>/<agent>, or a bare agent of the own installation; ids validated', () => {
  assert.deepEqual(parseTarget('bluefin/caldora', 'home'), { installation: 'bluefin', agent: 'caldora' });
  assert.deepEqual(parseTarget(' nora ', 'home'), { installation: 'home', agent: 'nora' });
  for (const bad of ['', 'Bluefin/caldora', 'bluefin/', '/caldora', 'blue fin/x', 'a/b/c', 'x'.repeat(33) + '/a', '../etc/passwd', 'bluefin@hub.example.org/caldora']) assert.equal(parseTarget(bad, 'home'), undefined, bad);
  assert.equal(parseAddress('caldora'), undefined, 'an address always names its installation');
});

test('addresses on other hubs — `<name>@<host>` before the first `/` is recognised, to be refused with its own reason', () => {
  assert.equal(isOtherHub('bluefin@hub.example.org/caldora'), true);
  assert.equal(isOtherHub(' bluefin@hub.example.org '), true, 'an installation argument too');
  assert.equal(isOtherHub('bluefin/caldora'), false);
  assert.equal(isOtherHub('caldora'), false);
  assert.equal(isOtherHub('bluefin/caldora@x'), false, 'only the installation part counts');
  assert.equal(isOtherHub(undefined), false);
});

test('accepts — a named agent, a bare own agent, `*` for the own domain only; absent or empty: nobody', () => {
  const own = { ownInstallation: 'bluefin', ownDomain: 'bluefin' };
  const homeOps = { installation: 'home', agent: 'owen-ops' };
  assert.equal(accepts(undefined, homeOps, { ...own, senderDomain: 'home' }), false);
  assert.equal(accepts([], homeOps, { ...own, senderDomain: 'home' }), false);
  assert.equal(accepts(['home/owen-ops'], homeOps, { ...own, senderDomain: 'home' }), true);
  assert.equal(accepts(['owen-ops'], homeOps, { ...own, senderDomain: 'home' }), false, 'a bare name is an agent of the own installation');
  assert.equal(accepts(['nora'], { installation: 'bluefin', agent: 'nora' }, { ...own, senderDomain: 'bluefin' }), true);
  assert.equal(accepts(['*'], homeOps, { ...own, senderDomain: 'home' }), false, '`*` never crosses a domain');
  assert.equal(accepts(['*'], { installation: 'bluefin', agent: 'nora' }, { ...own, senderDomain: 'bluefin~1a2b3c4d' }), false, 'nor a tenant boundary');
  assert.equal(accepts(['*'], { installation: 'bluefin', agent: 'nora' }, { ...own, senderDomain: 'bluefin' }), true);
});

test('acceptsPerson — by `user:` or `group:`, case-insensitive; `*` and agent entries never admit a person', () => {
  const nora = { email: 'Nora@Bluefin.example', groups: ['Support', 'finance'] };
  assert.equal(acceptsPerson(undefined, nora), false);
  assert.equal(acceptsPerson([], nora), false);
  assert.equal(acceptsPerson(['user:nora@bluefin.example'], nora), true);
  assert.equal(acceptsPerson(['user:NORA@bluefin.example'], nora), true, 'the entry is compared case-insensitively too');
  assert.equal(acceptsPerson(['group:support'], nora), true);
  assert.equal(acceptsPerson(['group:Finance'], nora), true);
  assert.equal(acceptsPerson(['group:ops', 'user:owen@bluefin.example'], nora), false);
  assert.equal(acceptsPerson(['*'], nora), false, 'a star is every AGENT of the own domain');
  assert.equal(acceptsPerson(['nora', 'bluefin/nora', 'home/owen-ops'], nora), false, 'an agent entry is not a person');
  assert.equal(acceptsPerson(['group:support'], { email: 'not an address', groups: ['support'] }), false, 'no usable e-mail: nobody');
  assert.equal(acceptsPerson(['group:support'], { email: 'owen@bluefin.example', groups: [] }), false);
});

test('a person entry never admits an agent, and a person sender is not an address', () => {
  const own = { ownInstallation: 'bluefin', ownDomain: 'bluefin', senderDomain: 'bluefin' };
  assert.equal(accepts(['user:nora@bluefin.example', 'group:support'], { installation: 'bluefin', agent: 'nora' }, own), false);
  assert.deepEqual(parsePersonPattern('user:Nora@Bluefin.example'), { user: 'nora@bluefin.example' });
  assert.deepEqual(parsePersonPattern('group:Support Team'), { group: 'support team' });
  for (const bad of ['user:', 'group:', 'user:nora', 'user:a@b@c', 'group:a,b', 'group:a/b', 'nora', '*', 'USER:nora@bluefin.example']) assert.equal(parsePersonPattern(bad), undefined, bad);
  const from = personSender('nora@bluefin.example');
  assert.equal(from, 'user:nora@bluefin.example');
  assert.equal(parseAddress(from), undefined);
  assert.equal(senderPerson(from), 'nora@bluefin.example');
  assert.equal(senderPerson('bluefin/nora'), undefined);
});

test('domain claims — a sender’s domain must name its authenticated installation', () => {
  assert.equal(domainClaimOk('home', 'home'), true);
  assert.equal(domainClaimOk('home~0a1b2c3d', 'home'), true);
  assert.equal(domainClaimOk('bluefin', 'home'), false);
  assert.equal(domainClaimOk('home~xyz', 'home'), false);
});

test('wire envelope — installations only in clear; fields a newer release adds are ignored, today’s envelope still parses', () => {
  const r = parseWireEnvelope({ ...FIXTURE.envelope, priority: 'high', trace: { a: 1 } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && r.env, FIXTURE.envelope);
  assert.deepEqual(Object.keys(FIXTURE.envelope).sort(), ['ct', 'eph', 'from', 'id', 'sig', 'to', 'v'], 'no agent, method or task in clear');
});

test('wire envelope — another version is refused with both versions, never guessed at; malformed ones dropped', () => {
  assert.deepEqual(parseWireEnvelope({ ...FIXTURE.envelope, v: 1 }), { ok: false, reason: 'unsupported version', theirs: 1, ours: 2 });
  assert.deepEqual(parseWireEnvelope({ ...FIXTURE.envelope, v: 3 }), { ok: false, reason: 'unsupported version', theirs: 3, ours: 2 });
  assert.deepEqual(parseWireEnvelope({ ...FIXTURE.envelope, v: '2' }), { ok: false, reason: 'malformed' });
  for (const bad of [{ id: 'x' }, { from: 'home/owen-ops' }, { to: 'Bluefin' }, { ct: 7 }, { sig: undefined }, { eph: undefined }]) {
    assert.deepEqual(parseWireEnvelope({ ...FIXTURE.envelope, ...bad }), { ok: false, reason: 'malformed' }, JSON.stringify(bad));
  }
});

test('sealed content — agents, method, task and payload; unknown payload fields ignored, anything else refused', () => {
  const s = parseSealed({ ...FIXTURE.sealed, extra: 1, payload: { ...FIXTURE.sealed.payload, attachments: [], hint: 'x' } });
  assert.deepEqual(s, FIXTURE.sealed, 'unknown fields dropped, known ones kept');
  for (const bad of [{ from: 'home/owen-ops' }, { to: '' }, { method: 'delete' }, { task: 'T'.repeat(24) }, { payload: { ...FIXTURE.sealed.payload, domain: 'Home' } }, { payload: undefined }]) {
    assert.equal(parseSealed({ ...FIXTURE.sealed, ...bad }), undefined, JSON.stringify(bad));
  }
});

test('split and join — a message becomes a clear header and a sealed half, and joins back unchanged', () => {
  const env: Envelope = { v: 2, id: '5f0c1d2e3a4b59687a6b5c4d', from: 'home/owen-ops', to: 'bluefin/caldora', method: 'ask', task: '0f1e2d3c4b5a69788796a5b4' };
  const payload = parsePayload(FIXTURE.sealed.payload)!;
  assert.deepEqual(wireHeaderOf(env), { v: 2, id: env.id, from: 'home', to: 'bluefin' });
  assert.deepEqual(sealedOf(env, payload), FIXTURE.sealed);
  assert.deepEqual(joinEnvelope(wireHeaderOf(env), sealedOf(env, payload)), env);
});

test('payload — domains, marks of domains, depth; anything else refused', () => {
  const base = FIXTURE.sealed.payload;
  for (const bad of [{ domain: 'Home' }, { depth: -1 }, { depth: 1.5 }, { marks: { northwind: 'home' } }, { marks: { 'x y': ['home'] } }, { toDomain: 'bluefin~zz' }, { cost: -1 }]) {
    assert.equal(parsePayload({ ...base, ...bad }), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(parsePayload({ ...base, cost: 0.42 })?.cost, 0.42);
});

test('crypto texts — fixed order; the AAD binds the envelope id, the derivation the keys, the signature eph and ct too', () => {
  const env = parseWireEnvelope(FIXTURE.envelope);
  assert.ok(env.ok);
  if (!env.ok) return;
  assert.equal(headerAad(env.env), JSON.stringify([2, env.env.id, 'home', 'bluefin']));
  assert.notEqual(headerAad(env.env), headerAad({ ...env.env, id: '000000000000000000000001' }));
  assert.notEqual(signingText(env.env), signingText({ ...env.env, ct: 'other' }));
  assert.equal(kdfInfo('ZXBo', 'Ym94'), 'coach-aven-hub/2|ZXBo|Ym94', 'the ephemeral key and the receiver’s encryption key, no names');
  assert.equal(challengeText('hub.example', 'home', KEY, 'n0nce'), `coach-aven-hub/2|hub.example|home|${KEY}|n0nce`);
});

test('keys — only the canonical base64url spelling of 32 bytes: one key cannot pass as several', () => {
  assert.equal(KEY_RE.test(KEY), true);
  const endings = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const accepted = [...endings].filter((c) => KEY_RE.test(KEY.slice(0, 42) + c));
  assert.deepEqual(accepted.join(''), 'AEIMQUYcgkosw048', 'the 43rd character carries 4 bits and 2 zero bits');
  assert.equal(KEY_RE.test(KEY.slice(0, 42) + 'B'), false, 'decodes to the same bytes as …A, so it is refused');
  assert.equal(KEY_RE.test(KEY + 'A'), false);
  assert.equal(parseClientFrame({ t: 'auth', v: 2, name: 'home', key: KEY.slice(0, 42) + 'B', sig: 's' }), undefined);
});

test('frames — `auth` version 2; the version-1 shape is `auth-unsupported`; malformed and unknown frames dropped', () => {
  assert.deepEqual(parseClientFrame({ t: 'auth', v: 2, name: 'home', key: KEY, sig: 's' }), { t: 'auth', v: 2, name: 'home', key: KEY, sig: 's' });
  assert.deepEqual(parseClientFrame({ t: 'auth', installation: 'home', sig: 's' }), { t: 'auth-unsupported', theirs: 1 }, 'version 1 had no `v`');
  assert.deepEqual(parseClientFrame({ t: 'auth', v: 3, name: 'home', key: KEY, sig: 's' }), { t: 'auth-unsupported', theirs: 3 });
  for (const bad of [{ name: 'HOME' }, { name: 'bluefin@hub.example.org' }, { key: 'short' }, { sig: 1 }]) {
    assert.equal(parseClientFrame({ t: 'auth', v: 2, name: 'home', key: KEY, sig: 's', ...bad }), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(parseClientFrame({ t: 'allow', installations: ['northwind', 'bluefin', 'bluefin'] }), { t: 'allow', installations: ['bluefin', 'northwind'] });
  assert.deepEqual(parseClientFrame({ t: 'allow', installations: [] }), { t: 'allow', installations: [] });
  assert.equal(parseClientFrame({ t: 'allow', installations: ['Bluefin'] }), undefined);
  assert.deepEqual(parseClientFrame({ t: 'ack', seq: 3 }), { t: 'ack', seq: 3 });
  assert.equal(parseClientFrame({ t: 'ack', seq: -1 }), undefined);
  assert.deepEqual(parseHubFrame({ t: 'hello', now: 'n', enrolled: ['home'], online: [], removed: [{ installation: 'old', at: 't' }], extra: 1 }), {
    t: 'hello',
    now: 'n',
    online: [],
    removed: [{ installation: 'old', at: 't' }],
  });
  assert.deepEqual(parseHubFrame({ t: 'expired', id: 'i', task: 'k', to: 'bluefin/caldora' }), { t: 'expired', id: 'i' }, 'by envelope id only');
  assert.deepEqual(parseHubFrame({ t: 'presence', online: ['home'] }), { t: 'presence', online: ['home'] });
  assert.equal(parseHubFrame({ t: 'gossip' }), undefined, 'a frame kind this side does not know is ignored');
  assert.equal(parseHubFrame({ t: 'deliver', seq: 1, env: 'x' }), undefined);
});

// ── OpenSpec `node-login`: the envelope's new fields, the listing frames, a thing of another node ────────
/** An organisation's id as block 2 makes it: an unpadded base64url SHA-256 (the value hashed is made up). */
const orgIdOf = (s: string): string => createHash('sha256').update(s).digest('base64url');
const BLUEFIN = orgIdOf('coach-aven-org/1\nbluefin');
const HARBOR = orgIdOf('coach-aven-org/1\nharbor');
/** A box key's shape (32 bytes, canonical); made up. */
const BOX = createHash('sha256').update('box of vm').digest('base64url');
/** Today's frames as an installation in no organisation sends and receives them, one of every kind. */
const TODAY_CLIENT_FRAMES = [
  { t: 'auth', v: 2, name: 'home', key: KEY, sig: 's' },
  { t: 'allow', installations: ['bluefin', 'northwind'] },
  { t: 'send', env: FIXTURE.envelope },
  { t: 'ack', seq: 3 },
];
const TODAY_HUB_FRAMES = [
  { t: 'challenge', nonce: 'n0nce', now: '2026-12-10T08:00:00.000Z' },
  { t: 'hello', now: '2026-12-10T08:00:00.000Z', online: ['bluefin'], removed: [{ installation: 'old', at: '2026-12-09T08:00:00.000Z' }] },
  { t: 'deliver', seq: 1, env: FIXTURE.envelope },
  { t: 'routed', id: '5f0c1d2e3a4b59687a6b5c4d' },
  { t: 'rejected', id: '5f0c1d2e3a4b59687a6b5c4d', reason: 'backlog' },
  { t: 'expired', id: '5f0c1d2e3a4b59687a6b5c4d' },
  { t: 'presence', online: ['bluefin'] },
  { t: 'presence', online: [], removed: [{ installation: 'old', at: '2026-12-09T08:00:00.000Z' }] },
];

test('A node in no organisation: today’s envelope, its sealed content and every frame parse and serialize byte for byte', () => {
  const env = parseWireEnvelope(FIXTURE.envelope);
  assert.ok(env.ok);
  assert.equal(JSON.stringify(env.ok && env.env), JSON.stringify(FIXTURE.envelope));
  const sealed = parseSealed(FIXTURE.sealed)!;
  assert.equal(JSON.stringify(sealed), JSON.stringify(FIXTURE.sealed), 'no new key, not even an undefined one');
  for (const k of ['org', 'box', 'proof', 'ask']) assert.equal(Object.hasOwn(sealed.payload, k), false, k);
  const message: Envelope = { v: 2, id: '5f0c1d2e3a4b59687a6b5c4d', from: 'home/owen-ops', to: 'bluefin/caldora', method: 'ask', task: '0f1e2d3c4b5a69788796a5b4' };
  assert.equal(JSON.stringify(sealedOf(message, parsePayload(FIXTURE.sealed.payload)!)), JSON.stringify(FIXTURE.sealed), 'what seal.ts encrypts is today’s text');
  for (const f of TODAY_CLIENT_FRAMES) assert.equal(JSON.stringify(parseClientFrame(f)), JSON.stringify(f), f.t);
  for (const f of TODAY_HUB_FRAMES) assert.equal(JSON.stringify(parseHubFrame(f)), JSON.stringify(f), f.t);
});

test('an envelope without `org` seals byte for byte as today; one between nodes carries `org`, `box`, `proof` and `ask` through the seal', () => {
  const home = generateKeyFile();
  const bluefin = generateKeyFile();
  const header = { v: 2, id: '5f0c1d2e3a4b59687a6b5c4d', from: 'home', to: 'bluefin' };
  const peer = [{ sign: home.signing.public, box: home.encryption.public }];
  const today = open(seal(header, parseSealed(FIXTURE.sealed), { signing: home.signing, recipientBox: bluefin.encryption.public }), { senderKeys: peer, own: bluefin });
  assert.ok(today.ok);
  assert.equal(JSON.stringify(today.ok && today.content), JSON.stringify(FIXTURE.sealed));
  const ask = { deadline: 1_765_353_720_000, person: 'owen@bluefin.example', act: 'call', on: 'tool:server/monitoring', input: { fn: 'status', args: {} } };
  const between = { ...FIXTURE.sealed, method: 'do', payload: { domain: 'home', marks: {}, depth: 0, org: BLUEFIN, box: BOX, proof: { v: 1, org: BLUEFIN, salt: 's', first: 'h.p.s' }, ask } };
  const opened = open(seal(header, parseSealed(between), { signing: home.signing, recipientBox: bluefin.encryption.public }), { senderKeys: peer, own: bluefin });
  assert.ok(opened.ok);
  assert.deepEqual(parseSealed(opened.ok && opened.content), between);
});

test('`do` and `done` are methods of version 2; today’s parser drops them, as it drops any method it does not know', () => {
  // Version 2's methods before `node-login`: what every release before it checks a sealed method against.
  const TODAY = ['ask', 'answer', 'cancel', 'agents', 'cards'];
  assert.deepEqual(METHODS.slice(0, TODAY.length), TODAY, 'additive: the earlier methods keep their place and meaning');
  const ask = { deadline: 1_765_353_720_000, act: 'see', on: 'context:laptop/bluefin' };
  for (const method of ['do', 'done'] as const) {
    const sealed = { ...FIXTURE.sealed, method, payload: { domain: 'home', marks: {}, depth: 0, org: BLUEFIN, ...(method === 'do' ? { ask } : { message: { ok: true } }) } };
    assert.equal(parseSealed(sealed)?.method, method, `this release reads \`${method}\``);
    assert.equal(TODAY.includes(method), false, `\`${method}\` is no method of today’s parser`);
    assert.equal(parseSealed({ ...sealed, method: 'delegate' }), undefined, 'a method the parser does not know drops the envelope: what today’s parser does with `do`');
  }
});

test('payload — `org` an organisation id, `box` a key, `proof` an object, `ask` the kernel’s; a bad one drops the envelope', () => {
  const base = { domain: 'home', marks: {}, depth: 0 };
  const ask = {
    deadline: 1_765_353_720_000,
    person: 'owen@bluefin.example',
    session: { id: 'thread:1733832000.1234', project: 'caldora' },
    act: 'call',
    on: 'tool:server/monitoring',
    input: ['status'],
    speaker: 'mira@bluefin.example',
    approver: 'owen@bluefin.example',
  };
  assert.deepEqual(parsePayload({ ...base, org: BLUEFIN, box: BOX, proof: { v: 1 }, ask: { ...ask, extra: 1 } }), { ...base, org: BLUEFIN, box: BOX, proof: { v: 1 }, ask });
  assert.equal(isOrgId(BLUEFIN), true);
  for (const bad of [
    { org: 'bluefin' },
    { org: BLUEFIN.slice(0, 42) + 'B' },
    { box: 'short' },
    { proof: 'h.p.s' },
    { proof: [] },
    { ask: { ...ask, act: 'delete' } },
    { ask: { ...ask, deadline: '2026-12-10T08:00:00Z' } },
    { ask: { ...ask, on: 'tool:monitoring' } },
    { ask: { ...ask, on: undefined } },
    { ask: { ...ask, person: 'Owen Example' } },
    { ask: { ...ask, session: { id: 'thread:1', project: 'Caldora' } } },
    { ask: { ...ask, session: { id: 'thread:1', project: 'caldora', node: 'server@hub.example' } } },
    { ask: { ...ask, edit: { undoLast: false } } },
  ]) assert.equal(parsePayload({ ...base, ...bad }), undefined, JSON.stringify(bad));
  assert.deepEqual(parsePayload({ ...base, ask: { ...ask, session: { id: 'thread:1733832000.1234', project: 'shop', node: 'server' } } })?.ask?.session, { id: 'thread:1733832000.1234', project: 'shop', node: 'server' }, 'the session’s node, when it is named');
});

test('payload — an edit: a rule as `<who> <verb> <what>` with its end in milliseconds, a tool, or the last step undone', () => {
  const base = { domain: 'home', marks: {}, depth: 0, org: BLUEFIN };
  const ask = { deadline: 1_765_353_720_000, act: 'change', on: 'project:laptop/caldora' };
  for (const edit of [
    { allow: { rule: 'bluefin:mira@bluefin.example change project:caldora', until: 1_765_360_000_000 } },
    { revoke: { rule: 'nodes:bluefin open project:caldora' } },
    { addTool: 'tool:server/monitoring' },
    { removeTool: 'tool:notes' },
    { undoLast: true },
  ]) assert.deepEqual(parsePayload({ ...base, ask: { ...ask, edit } })?.ask?.edit, edit, JSON.stringify(edit));
  for (const edit of [
    { allow: { rule: 'nodes:bluefin open project:caldora until 10:00' } },
    { allow: { rule: 'nodes:bluefin open project:caldora', until: -1 } },
    { revoke: 'nodes:bluefin open project:caldora' },
    { addTool: 'project:caldora' },
    { addTool: 'tool:notes', removeTool: 'tool:notes' },
    {},
  ]) assert.equal(parsePayload({ ...base, ask: { ...ask, edit } }), undefined, JSON.stringify(edit));
});

test('a thing of another node — block 3’s text form `<kind>:<node>/<name>`, read as block 3 reads it; `<name>@<host>` stays refused', () => {
  assert.deepEqual([...ACTS], [...VERBS], 'the verbs are the kernel’s');
  assert.deepEqual([...THING_KINDS], [...KINDS], 'the kinds are the kernel’s');
  for (const text of ['tool:server/monitoring', 'session:server/thread:1733832000.1234', 'project:laptop/caldora', 'context:laptop/bluefin', 'node:laptop']) {
    const thing = parseNodeThing(text);
    assert.ok(thing, text);
    const kernel = parseRule(`nodes:bluefin see ${text}`, 0, 'UTC');
    assert.ok(!('error' in kernel), text);
    assert.deepEqual(thing, !('error' in kernel) && kernel.on, `${text}: as the rules read it`);
    assert.equal(formatNodeThing(thing!), text);
    assert.equal(formatThing(thing!), text, 'and as the rules write it');
  }
  assert.deepEqual(parseNodeThing('session:server/thread:1733832000.1234'), { kind: 'session', name: 'thread:1733832000.1234', node: 'server' });
  assert.deepEqual(parseNodeThing('tool:server/a/b'), { kind: 'tool', name: 'a/b', node: 'server' }, 'the node ends at the first `/`');
  for (const otherHub of ['tool:server@hub.example/monitoring', 'project:laptop@hub.example/caldora', 'session:server@hub.example/thread:1', 'node:laptop@hub.example']) {
    assert.equal(parseNodeThing(otherHub), undefined, otherHub);
  }
  for (const bad of ['tool:monitoring', 'node', 'tool:/monitoring', 'tool:server/', 'session:thread:1/x', 'Tool:server/x', 'agent:server/x', 'tool:Server/x', 'tool:server/a b', `tool:server/${'x'.repeat(512)}`, 7, undefined]) {
    assert.equal(parseNodeThing(bad), undefined, String(bad));
  }
});

test('frames — `listing`: the whole set of organisation ids and the box key; `listed`: one id’s nodes with their keys and times', () => {
  assert.deepEqual(parseClientFrame({ t: 'listing', orgs: [HARBOR, BLUEFIN, HARBOR], box: BOX, extra: 1 }), { t: 'listing', orgs: [BLUEFIN, HARBOR].sort(), box: BOX });
  assert.deepEqual(parseClientFrame({ t: 'listing', orgs: [], box: BOX }), { t: 'listing', orgs: [], box: BOX }, 'empty withdraws every listing');
  for (const bad of [{ orgs: ['bluefin'] }, { orgs: BLUEFIN }, { box: undefined }, { box: 'short' }]) {
    assert.equal(parseClientFrame({ t: 'listing', orgs: [BLUEFIN], box: BOX, ...bad }), undefined, JSON.stringify(bad));
  }
  const node = { name: 'server', sign: KEY, box: BOX, since: '2026-12-10T08:00:00.000Z' };
  assert.deepEqual(parseHubFrame({ t: 'listed', org: BLUEFIN, nodes: [{ ...node, proof: 'x' }] }), { t: 'listed', org: BLUEFIN, nodes: [node] }, 'only the known fields');
  for (const bad of [{ org: 'bluefin' }, { nodes: [{ ...node, name: 'server@hub.example' }] }, { nodes: [{ ...node, sign: 'short' }] }, { nodes: [{ ...node, since: 1 }] }, { nodes: {} }]) {
    assert.equal(parseHubFrame({ t: 'listed', org: BLUEFIN, nodes: [node], ...bad }), undefined, JSON.stringify(bad));
  }
});

test('frames — `signin`: a state that names an installation with a code or an error, `iss` where the provider sent one; anything else is no frame', () => {
  const state = `server.${'r'.repeat(43)}`;
  assert.deepEqual(parseHubFrame({ t: 'signin', state, code: 'c0de' }), { t: 'signin', state, code: 'c0de' });
  assert.deepEqual(parseHubFrame({ t: 'signin', state, code: 'c0de', iss: 'https://id.bluefin.example', extra: 1 }), { t: 'signin', state, code: 'c0de', iss: 'https://id.bluefin.example' }, 'only the known fields');
  assert.deepEqual(parseHubFrame({ t: 'signin', state, error: 'access_denied' }), { t: 'signin', state, error: 'access_denied' });
  assert.deepEqual(parseHubFrame({ t: 'signin', state, error: 'access_denied', code: 'c0de' }), { t: 'signin', state, error: 'access_denied' }, 'a refusal carries no code on');
  for (const bad of [
    { t: 'signin', state },
    { t: 'signin', code: 'c0de' },
    { t: 'signin', state: 'no-dot', code: 'c0de' },
    { t: 'signin', state: `Server.${'r'.repeat(43)}`, code: 'c0de' },
    { t: 'signin', state: 'server.short', code: 'c0de' },
    { t: 'signin', state: `server.${'r'.repeat(43)}.more`, code: 'c0de' },
    { t: 'signin', state, code: '' },
    { t: 'signin', state, code: 7 },
    { t: 'signin', state, code: 'x'.repeat(SIGNIN_CODE_MAX + 1) },
    { t: 'signin', state: [state], code: 'c0de' },
  ]) assert.equal(parseHubFrame(bad), undefined, JSON.stringify(bad).slice(0, 80));
  assert.deepEqual(parseSignInAnswer({ state, code: 'x'.repeat(SIGNIN_CODE_MAX) })?.code?.length, SIGNIN_CODE_MAX, 'at the bound');
  assert.deepEqual(parseSignInAnswer({ state, code: 'c0de', iss: 'x'.repeat(513) }), { state, code: 'c0de' }, 'an issuer past the bound is left out, and the exchange decides');
  // The installation a state names: what the hub's page reads, and nothing else of the state.
  assert.equal(signInNode(state), 'server');
  assert.equal(signInNode(`vm-2.${'A'.repeat(16)}`), 'vm-2');
  for (const none of ['server', `.${'r'.repeat(43)}`, `ser ver.${'r'.repeat(43)}`, `${'a'.repeat(33)}.${'r'.repeat(43)}`, undefined, 7, null]) assert.equal(signInNode(none), undefined, String(none));
  assert.match(state, SIGNIN_STATE_RE);
});

test('What the hub sees: an ask between nodes shows it the two names, the envelope id and its size, as an agent message does', () => {
  const vm = generateKeyFile();
  const server = generateKeyFile();
  const ask = { deadline: 1_765_353_720_000, person: 'owen@bluefin.example', session: { id: 'thread:1733832000.1234', project: 'caldora' }, act: 'open', on: 'project:server/shop', input: 'Which orders failed today?' };
  const sealed = { from: 'link', to: 'link', method: 'do', task: '0f1e2d3c4b5a69788796a5b4', payload: { domain: 'vm', marks: {}, depth: 0, org: BLUEFIN, box: vm.encryption.public, proof: { v: 1, org: BLUEFIN }, ask } };
  const wire = seal({ v: 2, id: '5f0c1d2e3a4b59687a6b5c4d', from: 'vm', to: 'server' }, parseSealed(sealed), { signing: vm.signing, recipientBox: server.encryption.public });
  assert.deepEqual(Object.keys(wire).sort(), Object.keys(FIXTURE.envelope).sort());
  const parsed = parseWireEnvelope(wire);
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.ok && parsed.env, wire);
  for (const hidden of [BLUEFIN, 'owen@bluefin.example', 'shop', 'caldora', 'thread:', 'Which orders', '"do"']) assert.equal(JSON.stringify(wire).includes(hidden), false, hidden);
});
