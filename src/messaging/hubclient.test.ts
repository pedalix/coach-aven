// The hub client against a fake hub that speaks the real frames (protocol.ts) and checks the real
// challenge signature (seal.ts) — the Worker itself is tested in workerd (hub/test/).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../state.js';
import { applyHubReports, connectUrl, HubClient, type HubSocket } from './hubclient.js';
import { generateKeyFile, open, seal, verifyChallenge, type KeyFile } from './seal.js';
import { memoryStore, type Delivery } from './transport.js';
import type { EventSink } from './events.js';
import type { Envelope, Payload, Sealed, WireEnvelope } from './protocol.js';
import type { OutTask } from './records.js';
import { TASK_EXPIRY_MS } from './expiry.js';
import type { Authority } from '../authority.js';
import type { KeysOf } from '../org/proof.js';
import { DO_MS, linkSealed } from './link.js';
import { createNodeLink, type NodeLink } from './nodelink.js';
import { isMember } from './nodes.js';
import { ALLOW_EVERY_MS, type Peers } from './peers.js';
import { parseSealed, type ListedNode } from './protocol.js';
import { MIN, T0, entryFor, join as joinOrg, leave as leaveOrg, listing, machine, renew, sealAs, signIn, type Machine } from '../fixtures/messaging/nodes.js';
import { allowingAuthority, contextsOf, machineKeys, proofOfMachine } from '../fixtures/messaging/nodelinks.js';

const HOME = generateKeyFile();
const BLUEFIN = generateKeyFile();
const NORTHWIND = generateKeyFile();
const pin = (k: KeyFile) => [{ sign: k.signing.public, box: k.encryption.public }];
const PEERS = { bluefin: pin(BLUEFIN), northwind: pin(NORTHWIND) };
const flush = () => new Promise((r) => setImmediate(r));
let n = 0;
const id = () => (++n).toString(16).padStart(24, '0');
const TASK = 'a'.repeat(24);
const payload = (over: Partial<Payload> = {}): Payload => ({ message: { role: 'user', parts: [{ kind: 'text', text: 'why?' }], messageId: TASK }, domain: 'home', marks: {}, depth: 0, ...over });

function events(): EventSink & { lines: string[] } {
  const lines: string[] = [];
  return { lines, log: (_l, line) => lines.push(line), capture: () => undefined, now: () => Date.now() };
}

/** One fake hub connection: the client's socket, driven from the test. */
class FakeConn implements HubSocket {
  sent: Record<string, unknown>[] = [];
  raw: string[] = [];
  closed?: { code?: number; reason?: string };
  private l: Record<string, ((ev: { data?: unknown; code?: number; reason?: string }) => void)[]> = {};
  addEventListener(type: string, fn: (ev: { data?: unknown; code?: number; reason?: string }) => void): void {
    (this.l[type] ??= []).push(fn);
  }
  send(data: string): void {
    this.raw.push(data);
    if (data !== 'ping') this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
  }
  push(frame: unknown): void {
    for (const fn of this.l.message ?? []) fn({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) });
  }
  drop(code: number, reason = ''): void {
    for (const fn of this.l.close ?? []) fn({ code, reason });
  }
  frames(t: string): Record<string, unknown>[] {
    return this.sent.filter((f) => f.t === t);
  }
}

interface FakeHub {
  conns: FakeConn[];
  readonly last: FakeConn;
  socket: (url: string) => HubSocket;
  admit: (c?: FakeConn) => Promise<void>;
}

/** A fake hub: hands out connections, sends the challenge, checks the signature, says hello. */
function fakeHub(o: { now?: () => string; removed?: { installation: string; at: string }[] } = {}): FakeHub {
  const conns: FakeConn[] = [];
  const hub: FakeHub = {
    conns,
    get last(): FakeConn {
      return conns[conns.length - 1]!;
    },
    socket: (url: string): HubSocket => {
      assert.equal(url, 'wss://hub.example/connect?as=home', 'the name it claims, as the hint');
      const c = new FakeConn();
      conns.push(c);
      setImmediate(() => c.push({ t: 'challenge', nonce: `nonce-${conns.length}`, now: o.now?.() ?? new Date().toISOString() }));
      return c;
    },
    /** Answer the auth the client sent on `c` like the hub would. */
    async admit(c = hub.last): Promise<void> {
      await flush();
      const auth = c.frames('auth')[0];
      assert.ok(auth, 'the client answered the challenge');
      assert.deepEqual({ v: auth.v, name: auth.name, key: auth.key }, { v: 2, name: 'home', key: HOME.signing.public }, 'version 2: the name and the key that claims it');
      assert.ok(verifyChallenge('hub.example', 'home', `nonce-${conns.indexOf(c) + 1}`, String(auth.sig), HOME.signing.public), 'signed with the installation key');
      c.push({ t: 'hello', now: new Date().toISOString(), online: ['bluefin'], removed: o.removed ?? [] });
      await flush();
    },
  };
  return hub;
}

function client(hub: FakeHub, over: Partial<ConstructorParameters<typeof HubClient>[0]> = {}) {
  const store = memoryStore();
  const sink = events();
  const c = new HubClient({ url: 'wss://hub.example', installation: 'home', keys: HOME, peers: () => PEERS, store, socket: hub.socket, sink, random: () => 0.5, ...over });
  return { c, store: (over.store as typeof store | undefined) ?? store, sink };
}

/** An envelope from bluefin to home, sealed as bluefin's bot would seal it. */
function fromBluefin(over: Partial<Sealed> = {}, p: Payload = payload({ domain: 'bluefin' }), signer = BLUEFIN): WireEnvelope {
  const content: Sealed = { from: 'caldora', to: 'owen-ops', method: 'answer', task: TASK, payload: p, ...over };
  return seal({ v: 2, id: id(), from: 'bluefin', to: 'home' }, content, { signing: signer.signing, recipientBox: HOME.encryption.public });
}
/** A message of home's, sealed for bluefin as the client seals it. */
function toBluefin(env: Envelope): WireEnvelope {
  return seal({ v: env.v, id: env.id, from: 'home', to: 'bluefin' }, { from: 'owen-ops', to: 'caldora', method: env.method, task: env.task, payload: payload() }, { signing: HOME.signing, recipientBox: BLUEFIN.encryption.public });
}
const unrouted = (store: { load(): { routedAt?: string }[] }) => store.load().filter((r) => !r.routedAt);

test('connectUrl — the base URL gets /connect and the claimed name as `as`; an explicit path stays', () => {
  assert.equal(connectUrl('wss://hub.example', 'home'), 'wss://hub.example/connect?as=home');
  assert.equal(connectUrl('wss://hub.example/', 'home'), 'wss://hub.example/connect?as=home');
  assert.equal(connectUrl('wss://hub.example/aven/connect', 'bluefin'), 'wss://hub.example/aven/connect?as=bluefin');
});

test('connect: version-2 `auth` signed with the installation key; after hello the allow list, then the outbox again; `routed` keeps only the clear message', async () => {
  const hub = fakeHub();
  const store = memoryStore();
  const env: Envelope = { v: 2, id: id(), from: 'home/owen-ops', to: 'bluefin/caldora', method: 'ask', task: TASK };
  store.save([{ seq: 7, env, wire: toBluefin(env), at: '2026-10-17T08:00:00.000Z' }]); // written before a restart, never routed
  const { c } = client(hub, { store });
  const outcomes: string[] = [];
  c.onOutcome((e, o) => outcomes.push(`${e.id}:${'routed' in o ? 'routed' : o.rejected}`));
  c.start();
  await hub.admit();
  assert.equal(c.connected, true);
  assert.deepEqual(hub.last.sent.map((f) => f.t), ['auth', 'allow', 'send']);
  assert.deepEqual(hub.last.frames('allow'), [{ t: 'allow', installations: ['bluefin', 'northwind'] }], 'the pinned peers');
  assert.deepEqual(hub.last.frames('send').map((f) => (f.env as WireEnvelope).id), [env.id]);
  hub.last.push({ t: 'routed', id: env.id });
  assert.deepEqual(unrouted(store), []);
  const [kept] = store.load();
  assert.deepEqual({ ...kept, routedAt: undefined }, { seq: 7, env, at: '2026-10-17T08:00:00.000Z', routedAt: undefined }, 'no ciphertext kept');
  assert.deepEqual(outcomes, [`${env.id}:routed`]);
  assert.deepEqual(c.presence(), { online: ['bluefin'], removed: [] });
  c.stop();
});

test('allow list: sent again only when a reload changes the pinned peers; not before hello', async () => {
  const hub = fakeHub();
  let peers: Record<string, ReturnType<typeof pin>> = { ...PEERS };
  const { c } = client(hub, { peers: () => peers });
  c.refreshAllow();
  c.start();
  await flush();
  assert.deepEqual(hub.last.frames('allow'), [], 'not before the hub said hello');
  await hub.admit();
  c.refreshAllow(); // a reload that changed nothing
  peers = { bluefin: pin(BLUEFIN) };
  c.refreshAllow();
  assert.deepEqual(hub.last.frames('allow'), [
    { t: 'allow', installations: ['bluefin', 'northwind'] },
    { t: 'allow', installations: ['bluefin'] },
  ]);
  c.stop();
});

test('clocks do not matter: a hub ten minutes ahead still connects; the skew is a warning once per connection, never corrected', async () => {
  const hub = fakeHub({ now: () => new Date(Date.now() + 10 * 60_000).toISOString() });
  const { c, sink } = client(hub);
  c.start();
  await hub.admit();
  assert.equal(c.connected, true);
  assert.equal(sink.lines.filter((l) => l.startsWith('messaging hub.clock.skew')).length, 1);
  const skew = Number(/skew_ms=(-?\d+)/.exec(sink.lines.find((l) => l.includes('hub.clock.skew'))!)![1]);
  assert.ok(Math.abs(skew - 600_000) < 5_000, `about ten minutes (${skew} ms)`);
  hub.last.push({ t: 'challenge', nonce: 'again', now: new Date(Date.now() + 10 * 60_000).toISOString() });
  await flush();
  assert.equal(sink.lines.filter((l) => l.includes('hub.clock.skew')).length, 1, 'once per connection');
  c.stop();
});

test('send: sealed to the peer’s pinned key and recorded before it leaves; only the peer can open it', async () => {
  const hub = fakeHub();
  const { c, store } = client(hub);
  c.start();
  await hub.admit();
  const env: Envelope = { v: 2, id: id(), from: 'home/owen-ops', to: 'bluefin/caldora', method: 'ask', task: TASK };
  const outcome = c.send(env, payload());
  assert.equal(store.load().length, 1, 'recorded first');
  const sent = hub.last.frames('send')[0]!.env as WireEnvelope;
  assert.ok(sent.ct && sent.sig && sent.eph);
  assert.deepEqual([sent.from, sent.to], ['home', 'bluefin'], 'installations in clear');
  for (const hidden of ['why?', 'owen-ops', 'caldora', TASK]) assert.equal(JSON.stringify(sent).includes(hidden), false, `${hidden} is sealed`);
  const opened = open(sent, { senderKeys: pin(HOME), own: BLUEFIN });
  assert.ok(opened.ok);
  assert.deepEqual(opened.ok && opened.content, { from: 'owen-ops', to: 'caldora', method: 'ask', task: TASK, payload: payload() });
  assert.equal(open(sent, { senderKeys: pin(HOME), own: NORTHWIND }).ok, false, 'another peer cannot');
  hub.last.push({ t: 'routed', id: env.id });
  assert.deepEqual(await outcome, { routed: true });
  assert.deepEqual(unrouted(store), []);
  const before = store.load().length;
  assert.deepEqual(await c.send({ ...env, id: id(), to: 'mallory/x' }, payload()), { rejected: 'unknown installation' });
  assert.equal(store.load().length, before, 'an unpinned installation records nothing');
  c.stop();
});

test('deliver: opened and handed over; acked only after the handler resolved; a failed handler leaves it for the next connection', async () => {
  const hub = fakeHub();
  const { c } = client(hub);
  let release!: () => void;
  const got: Delivery[] = [];
  let fail = true;
  c.onDeliver(async (d) => {
    got.push(d);
    if (fail) throw new Error('state.json is read-only');
    await new Promise<void>((r) => (release = r));
  });
  c.start();
  await hub.admit();
  const e1 = fromBluefin();
  hub.last.push({ t: 'deliver', seq: 1, env: e1 });
  await flush();
  assert.equal(got.length, 1);
  assert.deepEqual(hub.last.frames('ack'), [], 'not acked after a failure');
  fail = false;
  hub.last.push({ t: 'deliver', seq: 1, env: e1 }); // the hub delivers it again
  await flush();
  assert.equal(got.length, 2);
  assert.deepEqual(got[1]!.payload?.domain, 'bluefin');
  assert.deepEqual(got[1]!.env, { v: 2, id: e1.id, from: 'bluefin/caldora', to: 'home/owen-ops', method: 'answer', task: TASK }, 'joined back into the message the bot handles');
  assert.deepEqual(hub.last.frames('ack'), [], 'not before the handler resolved');
  release();
  await flush();
  assert.deepEqual(hub.last.frames('ack'), [{ t: 'ack', seq: 1 }]);
  c.stop();
});

test('deliver: a handler that finishes after a reconnect does not ack on the new connection before its hello (the hub would refuse it)', async () => {
  const hub = fakeHub();
  const { c } = client(hub);
  let release!: () => void;
  c.onDeliver(() => new Promise<void>((r) => (release = r)));
  c.start();
  await hub.admit();
  hub.last.push({ t: 'deliver', seq: 3, env: fromBluefin() });
  await flush();
  const first = hub.last;
  first.drop(1006);
  (c as unknown as { dial(): void }).dial(); // the redial, before its hello
  release();
  await flush();
  assert.deepEqual(hub.last.frames('ack'), [], 'nothing but auth before hello');
  assert.deepEqual(first.frames('ack'), []);
  c.stop();
});

test('deliver: an envelope this process handled already is acked and ignored', async () => {
  const hub = fakeHub();
  const { c, sink } = client(hub);
  let calls = 0;
  c.onDeliver(async () => void calls++);
  c.start();
  await hub.admit();
  const e = fromBluefin();
  hub.last.push({ t: 'deliver', seq: 4, env: e });
  await flush();
  hub.last.push({ t: 'deliver', seq: 4, env: e }); // the ack was lost on the way
  await flush();
  assert.equal(calls, 1);
  assert.deepEqual(hub.last.frames('ack'), [{ t: 'ack', seq: 4 }, { t: 'ack', seq: 4 }]);
  assert.ok(sink.lines.some((l) => l.startsWith('messaging hub.envelope.duplicate')));
  c.stop();
});

test('tampered envelope: dropped with `bad signature`, acked, no handler; so are an unpinned sender, a foreign domain claim, another version and one for another installation', async () => {
  const hub = fakeHub();
  const { c, sink } = client(hub);
  let calls = 0;
  c.onDeliver(async () => void calls++);
  c.start();
  await hub.admit();
  const tampered = { ...fromBluefin(), from: 'northwind' }; // sender altered in transit
  const forged = fromBluefin({}, payload({ domain: 'bluefin' }), NORTHWIND); // signed with another key
  const unpinned = { ...fromBluefin(), from: 'mallory' };
  const claim = fromBluefin({}, payload({ domain: 'northwind' }));
  const future = { ...fromBluefin(), v: 3 };
  const elsewhere = { ...fromBluefin(), to: 'northwind' };
  [tampered, forged, unpinned, claim, future, elsewhere].forEach((env, i) => hub.last.push({ t: 'deliver', seq: 10 + i, env }));
  await flush();
  assert.equal(calls, 0);
  assert.deepEqual(hub.last.frames('ack').map((f) => f.seq), [10, 11, 12, 13, 14, 15]);
  const names = sink.lines.map((l) => l.split(' ')[1]);
  assert.deepEqual(names, ['hub.envelope.bad_signature', 'hub.envelope.bad_signature', 'hub.envelope.bad_signature', 'ask.unexpected', 'ask.rejected', 'ask.unexpected']);
  assert.match(sink.lines[2]!, /key=unpinned/);
  assert.match(sink.lines[3]!, /a domain of bluefin, not northwind/);
  assert.match(sink.lines[4]!, /reason="unsupported version" versions="theirs 3, ours 2"/);
  assert.match(sink.lines[5]!, /an envelope for home, not for northwind/);
  assert.ok(!sink.lines.join('\n').includes(BLUEFIN.signing.public), 'fingerprints only, never a key');
  c.stop();
});

test('a version-1 record left in the outbox at the upgrade: nothing to send, its task ends `rejected: unsupported version`', async () => {
  const hub = fakeHub();
  const store = memoryStore();
  const old: Envelope = { v: 1, id: id(), from: 'home/owen-ops', to: 'bluefin/caldora', method: 'ask', task: TASK };
  store.save([{ seq: 3, env: old, at: '2026-10-17T08:00:00.000Z' }]);
  const { c } = client(hub, { store });
  const outcomes: string[] = [];
  c.onOutcome((e, o) => outcomes.push(`${e.id}:${'routed' in o ? 'routed' : o.rejected}`));
  c.start();
  await hub.admit();
  assert.deepEqual(hub.last.frames('send'), []);
  assert.deepEqual(outcomes, [`${old.id}:unsupported version`]);
  assert.deepEqual(store.load(), []);
  c.stop();
});

test('replaced: logged as a warning, and the client backs off instead of fighting the other bot', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const hub = fakeHub();
  const { c, sink } = client(hub);
  c.start();
  await hub.admit();
  hub.last.drop(4000, 'replaced');
  assert.ok(sink.lines.some((l) => l === 'messaging hub.replaced installation=home'));
  t.mock.timers.tick(29_000);
  assert.equal(hub.conns.length, 1, 'no redial within half a minute');
  t.mock.timers.tick(31_000);
  assert.equal(hub.conns.length, 2);
  c.stop();
});

test('refused at auth: `hub.connect.failed` with the reason, once per hour while it keeps retrying', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const hub = fakeHub();
  const { c, sink } = client(hub);
  c.start();
  for (let i = 0; i < 3; i++) {
    await flush();
    hub.last.drop(4003, 'name taken');
    t.mock.timers.tick(60_000);
  }
  assert.ok(hub.conns.length >= 3);
  assert.deepEqual(sink.lines.filter((l) => l.includes('hub.connect.failed')), ['messaging hub.connect.failed installation=home reason="name taken"']);
  c.stop();
});

test('allow throttled: the hub closes the connection; the client logs it, redials only after its backoff, and sends its list once — no loop', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const hub = fakeHub();
  const { c, sink } = client(hub);
  c.start();
  await hub.admit();
  hub.last.drop(4003, 'allow throttled');
  assert.ok(sink.lines.includes('messaging hub.connect.failed installation=home reason="allow throttled"'));
  t.mock.timers.tick(400);
  assert.equal(hub.conns.length, 1, 'not at once: the backoff (0.5–1 s, doubling while it fails)');
  t.mock.timers.tick(1_000);
  assert.equal(hub.conns.length, 2);
  await hub.admit(hub.last);
  assert.deepEqual(hub.last.frames('allow'), [{ t: 'allow', installations: ['bluefin', 'northwind'] }], 'one list on the new connection: under any budget');
  c.stop();
});

test('silent for 90 s: dropped and redialled; offline for 10 minutes: reported once with the outbox size', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-10-17T08:00:00.000Z') });
  const hub = fakeHub();
  const { c, sink, store } = client(hub);
  const queued: Envelope = { v: 2, id: id(), from: 'home/owen-ops', to: 'bluefin/caldora', method: 'ask', task: TASK };
  store.save([{ seq: 1, env: queued, wire: toBluefin(queued), at: '2026-10-17T08:00:00.000Z' }]);
  c.start();
  await hub.admit();
  t.mock.timers.tick(30_000);
  assert.ok(hub.last.raw.includes('ping'), 'keep-alive');
  t.mock.timers.tick(90_000); // nothing heard since
  assert.equal(c.connected, false);
  t.mock.timers.tick(5_000);
  assert.equal(hub.conns.length, 2, 'redialled');
  for (let i = 0; i < 25; i++) t.mock.timers.tick(30_000); // the new connection never says hello
  assert.deepEqual(sink.lines.filter((l) => l.includes('hub.disconnected.long')).length, 1);
  assert.match(sink.lines.find((l) => l.includes('hub.disconnected.long'))!, /outbox=1/);
  c.stop();
});

// ── the reports applied to the task records ──────────────────────────────────────────────────────
function storeWithTasks(): Store {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'aven-hubclient-')), 'state.json'));
  const base: OutTask = { id: TASK, slug: 'owen-ops', key: 'thread:1.2', reply: { key: 'thread:1.2', driver: 'slack' }, target: 'northwind/ledger', question: 'q', state: 'submitted', depth: 0, rounds: 0, replies: [], seen: [], createdAt: '2026-10-17T08:00:00.000Z', updatedAt: '2026-10-17T08:00:00.000Z' };
  store.putOutTask(base);
  store.putOutTask({ ...base, id: 'b'.repeat(24), target: 'bluefin/caldora', state: 'input-required', replies: ['c'.repeat(24)] });
  store.putInTask({ id: 'd'.repeat(24), origin: 'northwind', from: 'northwind/ledger', fromDomain: 'northwind', slug: 'caldora', key: `a2a:northwind:${'d'.repeat(24)}:caldora`, question: 'q', state: 'working', depth: 0, rounds: 0, seen: [], createdAt: base.createdAt, updatedAt: base.updatedAt });
  return store;
}

test('peer removed: the hub reports northwind removed — every open task with it ends `failed: peer removed`, once', async () => {
  const hub = fakeHub({ removed: [{ installation: 'northwind', at: '2026-10-17T09:00:00.000Z' }] });
  const { c, sink } = client(hub);
  const store = storeWithTasks();
  const ended: string[] = [];
  applyHubReports(c, store, { installation: 'home', onEnded: (t) => ended.push(`${t.id.slice(0, 1)}:${t.state}:${t.reason}`), sink });
  c.start();
  await hub.admit();
  assert.deepEqual(ended.sort(), ['a:failed:peer removed', 'd:failed:peer removed']);
  assert.equal(store.getOutTask('b'.repeat(24))?.state, 'input-required', 'bluefin’s task is untouched');
  hub.last.push({ t: 'presence', online: ['home'], removed: [{ installation: 'northwind', at: '2026-10-17T09:00:00.000Z' }] });
  assert.equal(ended.length, 2, 'reported again, applied once');
  assert.ok(sink.lines.includes('messaging hub.peer.removed peer=northwind ended=2'));
  c.stop();
});

test('expired and rejected: the first message rejected ends the task `rejected`; a later one ends it `failed`; an expiry `failed: expired`', async () => {
  const hub = fakeHub();
  const { c, store: outbox } = client(hub);
  const store = storeWithTasks();
  const ended: string[] = [];
  applyHubReports(c, store, { installation: 'home', onEnded: (t) => ended.push(`${t.id.slice(0, 1)}:${t.state}:${t.reason}`) });
  c.start();
  await hub.admit();
  const first = { v: 2, id: id(), from: 'home/owen-ops', to: 'northwind/ledger', method: 'ask' as const, task: TASK };
  const reply = { v: 2, id: id(), from: 'home/owen-ops', to: 'bluefin/caldora', method: 'ask' as const, task: 'b'.repeat(24) };
  void c.send(first, payload());
  void c.send(reply, payload());
  hub.last.push({ t: 'rejected', id: first.id, reason: 'backlog' });
  hub.last.push({ t: 'rejected', id: reply.id, reason: 'backlog' });
  assert.deepEqual(ended, ['a:rejected:backlog', 'b:failed:backlog']);
  assert.deepEqual(outbox.load(), []);
  // Our answer that never reached its asker: the hub reports the envelope id only; the routed record names the task.
  const answer = { v: 2, id: id(), from: 'home/caldora', to: 'northwind/ledger', method: 'answer' as const, task: 'd'.repeat(24) };
  void c.send(answer, payload());
  hub.last.push({ t: 'routed', id: answer.id });
  hub.last.push({ t: 'expired', id: id() }); // an id this client never sent: nothing to end
  hub.last.push({ t: 'expired', id: answer.id });
  assert.deepEqual(ended.slice(2), ['d:failed:expired']);
  assert.deepEqual(outbox.load(), [], 'the report used the record up');
  c.stop();
});

test('rejected `unknown installation`: the reason names the likelier cause, a missing pin on the other side', async () => {
  const hub = fakeHub();
  const { c } = client(hub);
  const store = storeWithTasks();
  const ended: string[] = [];
  applyHubReports(c, store, { installation: 'home', onEnded: (t) => ended.push(`${t.id.slice(0, 1)}:${t.state}:${t.reason}`) });
  c.start();
  await hub.admit();
  const first = { v: 2, id: id(), from: 'home/owen-ops', to: 'northwind/ledger', method: 'ask' as const, task: TASK };
  void c.send(first, payload());
  hub.last.push({ t: 'rejected', id: first.id, reason: 'unknown installation' });
  assert.deepEqual(ended, ['a:rejected:unknown installation, or it has not pinned home']);
  c.stop();
});

test('routed records are kept for an expiry report only until the bot’s own task expiry', async () => {
  const hub = fakeHub();
  const store = memoryStore();
  const stale: Envelope = { v: 2, id: id(), from: 'home/owen-ops', to: 'bluefin/caldora', method: 'ask', task: TASK };
  store.save([{ seq: 1, env: stale, at: '2026-01-01T00:00:00.000Z', routedAt: new Date(Date.now() - TASK_EXPIRY_MS - 60_000).toISOString() }]);
  const { c } = client(hub, { store });
  c.start();
  await hub.admit();
  assert.deepEqual(hub.last.frames('send'), [], 'a routed record is never sent again');
  const env: Envelope = { ...stale, id: id() };
  void c.send(env, payload());
  hub.last.push({ t: 'routed', id: env.id });
  assert.deepEqual(store.load().map((r) => r.env.id), [env.id], 'the stale one pruned on the next settle');
  c.stop();
});

test('a peer named like an Object.prototype member: `constructor` unpinned is unknown on send, and unpinned on delivery — never a crash', async () => {
  const hub = fakeHub();
  const { c, sink } = client(hub);
  c.onDeliver(async () => assert.fail('no handler for an unpinned sender'));
  c.start();
  await hub.admit();
  const env: Envelope = { v: 2, id: id(), from: 'home/owen-ops', to: 'constructor/x', method: 'ask', task: TASK };
  assert.deepEqual(await c.send(env, payload()), { rejected: 'unknown installation' });
  hub.last.push({ t: 'deliver', seq: 30, env: { ...fromBluefin(), from: 'constructor' } });
  await flush();
  assert.deepEqual(hub.last.frames('ack'), [{ t: 'ack', seq: 30 }]);
  assert.match(sink.lines.find((l) => l.includes('hub.envelope.bad_signature'))!, /from=constructor .*key=unpinned/);
  c.stop();
});

// ── an installation in no organisation: today's frames, byte for byte (OpenSpec `node-login`, task 4.3) ──────────
// The session below runs on fixed inputs (src/fixtures/messaging/hub-frames.noorg.json), so every frame the client
// sends is the same at each run: the challenge's signature is Ed25519's (deterministic), the outbox's envelope was
// sealed once. Its frames were recorded with the client as it was before the link existed; `UPDATE_SNAPSHOTS=1`
// records them again, on purpose only.
const NOORG = new URL('../fixtures/messaging/hub-frames.noorg.json', import.meta.url);
interface NoOrgFixture {
  _comment: string;
  home: KeyFile;
  pins: Record<'bluefin' | 'northwind', { sign: string; box: string }>;
  outbox: WireEnvelope;
  inbound: WireEnvelope;
  frames: string[];
}
const noOrg = (): NoOrgFixture => JSON.parse(readFileSync(NOORG, 'utf8')) as NoOrgFixture;

/** One scripted session of `home`, which holds no organisation: what its client sends, as the raw text of each frame. */
async function noOrgSession(fx: NoOrgFixture, over: Partial<ConstructorParameters<typeof HubClient>[0]> = {}): Promise<string[]> {
  const conns: FakeConn[] = [];
  const socket = (): HubSocket => {
    const c = new FakeConn();
    conns.push(c);
    setImmediate(() => c.push({ t: 'challenge', nonce: 'nonce-1', now: new Date().toISOString() }));
    return c;
  };
  let peers: Record<string, { sign: string; box: string }[]> = { bluefin: [fx.pins.bluefin], northwind: [fx.pins.northwind] };
  const TASK_ID = '0f1e2d3c4b5a69788796a5b4';
  const store = memoryStore([{ seq: 7, env: { v: 2, id: fx.outbox.id, from: 'home/owen-ops', to: 'bluefin/caldora', method: 'ask', task: TASK_ID }, wire: fx.outbox, at: '2026-12-10T09:00:00.000Z' }]);
  const c = new HubClient({ url: 'wss://hub.example', installation: 'home', keys: fx.home, peers: () => peers, store, socket, sink: events(), random: () => 0.5, ...over });
  const delivered: string[] = [];
  c.onDeliver(async (d) => void delivered.push(`${d.env.from} ${d.env.method}`));
  c.start();
  await flush();
  const conn = conns[0]!;
  conn.push({ t: 'hello', now: new Date().toISOString(), online: ['bluefin'], removed: [] });
  await flush();
  conn.push({ t: 'routed', id: fx.outbox.id });
  conn.push({ t: 'deliver', seq: 1, env: fx.inbound });
  await flush();
  conn.push({ t: 'deliver', seq: 1, env: fx.inbound }); // the ack was lost: acked again, handled once
  await flush();
  conn.push({ t: 'presence', online: ['bluefin', 'northwind'] });
  // A list the hub sends no installation in no organisation: nothing follows from it.
  conn.push({ t: 'listed', org: 'A'.repeat(43), nodes: [{ name: 'bluefin', sign: fx.pins.bluefin.sign, box: fx.pins.bluefin.box, since: '2026-12-10T09:00:00.000Z' }] });
  // A sign-in's answer from the hub's page, on a bot where no sign-in can wait: ignored, nothing sent back.
  conn.push({ t: 'signin', state: `home.${'r'.repeat(43)}`, code: 'c0de' });
  await flush();
  c.refreshAllow(); // a reload that changed nothing
  peers = { bluefin: [fx.pins.bluefin] };
  c.refreshAllow(); // a reload that dropped northwind: at once, as today
  await flush();
  c.stop();
  assert.deepEqual(delivered, ['bluefin/caldora answer'], 'the delivered answer reached the handler once');
  return conn.raw;
}

test("An installation in no organisation sends today's frames, byte for byte, and a reload's allow list at once", async () => {
  const fx = noOrg();
  const frames = await noOrgSession(fx);
  if (process.env.UPDATE_SNAPSHOTS === '1') writeFileSync(NOORG, `${JSON.stringify({ ...fx, frames }, null, 2)}\n`);
  assert.deepEqual(frames, noOrg().frames);
  assert.deepEqual(frames.map((f) => (JSON.parse(f) as { t: string }).t), ['auth', 'allow', 'send', 'ack', 'ack', 'allow'], 'no listing; the reload\'s list right after it');
});

test("An installation with the link but in no organisation sends today's frames, byte for byte", async () => {
  const fx = noOrg();
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'aven-hubclient-')), 'state.json'));
  const link = createNodeLink({ node: 'home', state: store, contexts: () => [], authority: () => undefined, keysOf: machineKeys, alert: () => assert.fail('nothing to tell') });
  link.attach({ keys: fx.home, peers: () => ({ bluefin: [fx.pins.bluefin] }), transport: { sendWire: async () => ({ rejected: 'unused' }), presence: () => ({ online: [] }) } });
  assert.deepEqual(await noOrgSession(fx, { link }), fx.frames);
  assert.deepEqual(store.linkListed(), [], 'nothing listed, nothing written');
});

test('A sign-in that came back through the hub\'s page: the frame is handed on as the answer it carries, once per frame, and nothing is sent back; a frame that is none is dropped', async () => {
  const hub = fakeHub();
  const got: unknown[] = [];
  const { c, sink } = client(hub, { signin: (a) => void got.push(a) });
  c.start();
  await flush();
  await hub.admit();
  const sent = hub.last.raw.length;
  const state = `home.${'r'.repeat(43)}`;
  hub.last.push({ t: 'signin', state, code: 'c0de', iss: 'https://id.bluefin.example', extra: 'not carried' });
  hub.last.push({ t: 'signin', state, error: 'access_denied' });
  // Not for a node to judge: a state it never issued is the waiting sign-ins' to drop (src/org/node.ts `hubPage`).
  hub.last.push({ t: 'signin', state: `bluefin.${'r'.repeat(43)}`, code: 'c0de' });
  for (const none of [{ t: 'signin', state }, { t: 'signin', state: 'no-dot', code: 'c0de' }, { t: 'signin', code: 'c0de' }]) hub.last.push(none);
  await flush();
  assert.deepEqual(got, [
    { state, code: 'c0de', iss: 'https://id.bluefin.example' },
    { state, error: 'access_denied' },
    { state: `bluefin.${'r'.repeat(43)}`, code: 'c0de' },
  ]);
  assert.equal(hub.last.raw.length, sent, 'no frame answers one');
  assert.ok(!sink.lines.some((l) => l.includes('c0de')), 'no line carries the code');
  c.stop();
});

// ── nodes of an organisation at one hub (OpenSpec `node-login`, tasks 4.3, 4.4, 6.1) ─────────────────────────────
// A fake hub that routes between several clients as the Worker does: an envelope reaches a node whose allow list
// names its sender, presence is told along allow lists that name each other, and a node's `listing` files it under
// each organisation id, the list of an id going to every node listed there on each change. The nodes are the link's
// test machines (src/fixtures/messaging/nodes.ts): real key files, real proofs from in-memory providers, verified by
// `proven`. The clock is mocked from 09:05 on the day of the sign-ins; a changed allow list waits its minute.
class MeshHub {
  readonly conns = new Map<string, FakeConn>();
  readonly allows = new Map<string, string[]>();
  readonly lists = new Map<string, Map<string, ListedNode>>();
  readonly online = new Map<string, string>();
  private seq = 0;
  readonly socket = (url: string): HubSocket => {
    const name = new URL(url).searchParams.get('as')!;
    const c = new FakeConn();
    const send = c.send.bind(c);
    c.send = (data: string) => {
      send(data);
      if (data !== 'ping') setImmediate(() => this.handle(name, c, JSON.parse(data) as Record<string, unknown>));
    };
    setImmediate(() => c.push({ t: 'challenge', nonce: 'n', now: new Date().toISOString() }));
    return c;
  };
  private keyOf = new Map<string, string>();
  private handle(name: string, c: FakeConn, f: Record<string, unknown>): void {
    if (f.t === 'auth') {
      this.conns.set(name, c);
      this.keyOf.set(name, String(f.key));
      c.push({ t: 'hello', now: new Date().toISOString(), online: this.onlineFor(name), removed: [] });
      return this.tell();
    }
    if (this.conns.get(name) !== c) return;
    if (f.t === 'allow') {
      this.allows.set(name, f.installations as string[]);
      return this.tell();
    }
    if (f.t === 'listing') {
      const orgs = f.orgs as string[];
      const touched = new Set<string>(orgs);
      for (const [org, nodes] of this.lists) if (nodes.has(name) && !orgs.includes(org)) (nodes.delete(name), touched.add(org));
      for (const org of orgs) {
        const nodes = this.lists.get(org) ?? new Map<string, ListedNode>();
        this.lists.set(org, nodes);
        nodes.set(name, { name, sign: this.keyOf.get(name)!, box: String(f.box), since: nodes.get(name)?.since ?? new Date().toISOString() });
      }
      for (const org of touched) {
        const nodes = [...(this.lists.get(org)?.values() ?? [])].sort((a, b) => a.since.localeCompare(b.since) || a.name.localeCompare(b.name));
        for (const n of nodes) this.conns.get(n.name)?.push({ t: 'listed', org, nodes });
      }
      return;
    }
    if (f.t === 'send') {
      const env = f.env as WireEnvelope;
      const to = this.conns.get(env.to);
      if (!to || !(this.allows.get(env.to) ?? []).includes(name)) return c.push({ t: 'rejected', id: env.id, reason: 'unknown installation' });
      c.push({ t: 'routed', id: env.id });
      to.push({ t: 'deliver', seq: ++this.seq, env: { ...env, from: name } });
    }
  }
  private onlineFor(name: string): string[] {
    const mine = this.allows.get(name) ?? [];
    return [...this.conns.keys()].filter((o) => o !== name && mine.includes(o) && (this.allows.get(o) ?? []).includes(name));
  }
  /** Presence along allow lists that name each other, to each node whose view changed. */
  private tell(): void {
    for (const [name, c] of this.conns) {
      const now = JSON.stringify(this.onlineFor(name));
      if (this.online.get(name) === now) continue;
      this.online.set(name, now);
      c.push({ t: 'presence', online: JSON.parse(now) as string[] });
    }
  }
  drop(name: string): void {
    this.conns.delete(name);
    this.online.delete(name);
    this.tell();
  }
}

interface MeshNode {
  m: Machine;
  path: string;
  store: Store;
  link: NodeLink;
  c: HubClient;
  conn(hub: MeshHub): FakeConn;
}
interface BotOptions {
  /** Its authority (none: an accepted ask is `refused: not allowed`), and the asks of `call tool` it acted on. */
  authority?: Authority;
  acted?: string[];
  keysOf?: KeysOf;
  peers?: () => Peers;
  onDeliver?: (d: Delivery) => Promise<void>;
  socket?: (url: string) => HubSocket;
}
/** A node's bot: its state.json at `path`, its link and its hub client, started. */
function bot(hub: MeshHub, m: Machine, path: string, o: BotOptions = {}): MeshNode {
  const store = new Store(path);
  const peers = o.peers ?? (() => ({}));
  const link = createNodeLink({ node: m.name, state: store, contexts: () => contextsOf(m), authority: () => o.authority, keysOf: o.keysOf ?? machineKeys, proofOf: proofOfMachine(m), alert: () => {} });
  if (o.acted) link.onAsk('call tool', (a) => (o.acted!.push(a.id), `called ${a.on.name} for ${a.person}`));
  const c = new HubClient({ url: 'wss://hub.example', installation: m.name, keys: m.keys, peers, store: store.messagingRecords('hub'), socket: o.socket ?? hub.socket, sink: events(), random: () => 0.5, link });
  link.attach({ keys: m.keys, peers, transport: c });
  c.onDeliver(o.onDeliver ?? (async () => {}));
  c.start();
  return { m, path, store, link, c, conn: (h) => h.conns.get(m.name)! };
}
/** Real time for the crypto (a proof's verification digests its entry), the mocked clock standing still. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r));
};
/** Real turns until `cond` holds (a proof's verification runs on the threadpool, slower under load), then `what` is asserted. */
const settleUntil = async (cond: () => boolean, what: string): Promise<void> => {
  for (let i = 0; i < 10_000 && !cond(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(cond(), what);
};
const scratchState = (name: string): string => join(mkdtempSync(join(tmpdir(), `aven-mesh-${name}-`)), 'state.json');

test('A node is listed once per organisation it holds: one listing with each id, again when they change, withdrawn when none is left — after a restart too', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 + 5 * MIN });
  const laptop = machine('laptop');
  const bluefin = await joinOrg(laptop, entryFor('bluefin', 'idpBluefin'));
  const harbor = await joinOrg(laptop, entryFor('harbor', 'idpHarbor'));
  await signIn(laptop, 'bluefin', 'owen', T0);
  const hub = new MeshHub();
  const path = scratchState('laptop');
  const n = bot(hub, laptop, path);
  await settle();
  const listings = () => n.conn(hub).frames('listing');
  assert.deepEqual(listings(), [{ t: 'listing', orgs: [bluefin, harbor].sort(), box: laptop.keys.encryption.public }], 'after authentication: each id once, with the box key');
  assert.deepEqual([...hub.lists.keys()].sort(), [bluefin, harbor].sort());
  assert.deepEqual(n.store.linkListed(), [bluefin, harbor].sort());
  n.c.refreshListing(); // told, with nothing changed
  assert.equal(listings().length, 1, 'the same set is not sent again');
  leaveOrg(laptop, 'harbor');
  n.c.refreshListing();
  assert.deepEqual(listings().at(-1), { t: 'listing', orgs: [bluefin], box: laptop.keys.encryption.public });
  // It leaves Bluefin while the bot is down: the next connection withdraws the listing it kept.
  n.c.stop();
  hub.drop('laptop');
  leaveOrg(laptop, 'bluefin');
  const again = bot(hub, laptop, path);
  await settle();
  assert.deepEqual(again.conn(hub).frames('listing'), [{ t: 'listing', orgs: [], box: laptop.keys.encryption.public }]);
  assert.deepEqual(new Store(path).linkListed(), [], 'withdrawn: a later start in no organisation sends today\'s frames');
  assert.deepEqual(hub.lists.get(bluefin)?.size ?? 0, 0);
  again.c.stop();
});

test('Two nodes become member nodes to each other: listed, allowed within the minute, introduced on presence; a restart keeps the table; a renewed sign-in sends nothing', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 + 5 * MIN });
  const server = machine('server');
  const laptop = machine('laptop');
  const bluefin = await joinOrg(server, entryFor('bluefin', 'idpBluefin'));
  await joinOrg(laptop, entryFor('bluefin', 'idpBluefin'));
  await signIn(server, 'bluefin', 'mira', T0);
  const owens = await signIn(laptop, 'bluefin', 'owen', T0);
  const hub = new MeshHub();
  const s = bot(hub, server, scratchState('server'));
  await settle();
  t.mock.timers.tick(MIN); // laptop lists itself a minute after server
  const lpath = scratchState('laptop');
  let l = bot(hub, laptop, lpath);
  await settle();
  assert.deepEqual(hub.lists.get(bluefin) && [...hub.lists.get(bluefin)!.keys()], ['server', 'laptop']);
  // Each heard the list naming the other; a changed allow list waits its minute after the hello's.
  assert.deepEqual(l.conn(hub).frames('allow'), [{ t: 'allow', installations: [] }]);
  t.mock.timers.tick(66_000);
  await settle();
  assert.deepEqual(l.conn(hub).frames('allow').at(-1), { t: 'allow', installations: ['server'] });
  assert.deepEqual(s.conn(hub).frames('allow').at(-1), { t: 'allow', installations: ['laptop'] });
  // Each sees the other online; laptop, listed later, introduces itself; server answers with its proof.
  await settleUntil(() => isMember(l.store.linkNodes(), 'server', bluefin, Date.now()) && isMember(s.store.linkNodes(), 'laptop', bluefin, Date.now()), 'each counts the other');
  await settle();
  assert.equal(l.conn(hub).frames('send').length, 1, 'one introduction from laptop');
  assert.equal(s.conn(hub).frames('send').length, 1, "server's answer, and no introduction of its own");
  const at = Date.now();
  assert.ok(isMember(l.store.linkNodes(), 'server', bluefin, at), 'laptop counts server');
  assert.ok(isMember(s.store.linkNodes(), 'laptop', bluefin, at), 'server counts laptop');
  assert.equal(l.store.linkNodes().server!.sign, server.keys.signing.public);
  assert.equal(s.store.linkNodes().laptop!.box, laptop.keys.encryption.public);

  // A restart: the table is laptop's state.json, and it introduces itself to nobody it counts.
  l.c.stop();
  hub.drop('laptop');
  assert.ok(isMember(new Store(lpath).linkNodes(), 'server', bluefin, at), 'kept across the restart');
  l = bot(hub, laptop, lpath);
  await settle();
  assert.deepEqual(l.conn(hub).frames('allow'), [{ t: 'allow', installations: ['server'] }], 'its member node on the hello\'s list at once');
  assert.deepEqual(l.conn(hub).frames('send'), [], 'no introduction after a restart');
  assert.ok(isMember(l.store.linkNodes(), 'server', bluefin, at));

  // A renewed sign-in: nothing is sent for it, whatever happens next on the connection.
  const before = l.conn(hub).sent.length;
  renew(laptop, owens, Date.now());
  l.c.refreshListing();
  l.conn(hub).push({ t: 'presence', online: ['server'] });
  await settle();
  assert.deepEqual(l.conn(hub).sent.slice(before), [], 'no frame for a renewal');
  l.c.stop();
  s.c.stop();
});

// ── the link's own envelopes through the hub client (OpenSpec `node-login`, tasks 4.1, 5.3; design D9, D10) ─────
/** Bluefin's two nodes, each signed in: Mira on `server`, Owen on `laptop`; and `stray`, whose entry a lying directory gave it, at another provider. */
async function bluefinNodes(): Promise<{ server: Machine; laptop: Machine; stray: Machine; org: string }> {
  const [server, laptop, stray] = [machine('server'), machine('laptop'), machine('stray')];
  const org = await joinOrg(server, entryFor('bluefin', 'idpBluefin'));
  await joinOrg(laptop, entryFor('bluefin', 'idpBluefin'));
  await joinOrg(stray, entryFor('bluefin', 'idpEve'));
  await signIn(server, 'bluefin', 'mira', T0);
  await signIn(laptop, 'bluefin', 'owen', T0);
  await signIn(stray, 'bluefin', 'eve', T0);
  return { server, laptop, stray, org };
}
/** An agent message (`ask`) from `from` to server's `notes`, sealed by hand; in Bluefin's name with `from`'s proof when `org` is given. */
function messageTo(to: Machine, from: string, signing: KeyFile, envId: string, org?: { id: string; proof: unknown; box: string }): WireEnvelope {
  const p: Payload = { ...payload({ domain: from }), ...(org ? { org: org.id, box: org.box, proof: org.proof as Record<string, unknown> } : {}) };
  return sealAs({ from, to: to.name, box: to.keys.encryption.public, signing: signing.signing, id: envId, sealed: { from: 'caldora', to: 'notes', method: 'ask', task: TASK, payload: p } });
}
/** One node's client alone at a hub the test plays by hand: its connections in order; `hello` answers the last one's auth. */
function aloneAtHub(m: Machine, path: string): MeshNode & { conns: FakeConn[]; hello(online: string[]): Promise<FakeConn> } {
  const conns: FakeConn[] = [];
  const socket = (): HubSocket => {
    const c = new FakeConn();
    conns.push(c);
    setImmediate(() => c.push({ t: 'challenge', nonce: 'n', now: new Date().toISOString() }));
    return c;
  };
  const n = bot(new MeshHub(), m, path, { socket });
  return {
    ...n,
    conns,
    async hello(online) {
      await settleUntil(() => conns.at(-1)?.frames('auth').length === 1, 'the client answered the challenge');
      const c = conns.at(-1)!;
      c.push({ t: 'hello', now: new Date().toISOString(), online, removed: [] });
      await flush();
      return c;
    },
  };
}

test("Outside the organisation's asks, through the hub client: a listed node's message made in no organisation, and one made in Bluefin's name by a node that is no member node, are dropped and acked; a pinned peer's reaches the handler as today; a reload's allow list waits its minute", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 + 5 * MIN });
  const { server, stray, org } = await bluefinNodes();
  let peers: Peers = { northwind: pin(NORTHWIND) };
  const delivered: string[] = [];
  const hub = new MeshHub();
  const s = bot(hub, server, scratchState('server'), { peers: () => peers, onDeliver: async (d) => void delivered.push(`${d.env.from} ${d.env.method}`) });
  await settleUntil(() => hub.lists.get(org)?.has('server') === true, 'listed'); // the hub's own list went out: ours is the last
  const conn = s.conn(hub);
  conn.push({ t: 'listed', org, nodes: [listing(server, T0), listing(stray, T0 + MIN)] });
  conn.push({ t: 'deliver', seq: 1, env: messageTo(server, 'stray', stray.keys, '1'.repeat(24)) });
  conn.push({ t: 'deliver', seq: 2, env: messageTo(server, 'stray', stray.keys, '2'.repeat(24), { id: org, proof: stray.signIns[0]!.proof, box: stray.keys.encryption.public }) });
  conn.push({ t: 'deliver', seq: 3, env: messageTo(server, 'northwind', NORTHWIND, '3'.repeat(24)) });
  await settleUntil(() => conn.frames('ack').length === 3, 'each acked');
  assert.deepEqual(conn.frames('ack').map((f) => f.seq).sort(), [1, 2, 3]);
  assert.deepEqual(delivered, ['northwind/caldora ask'], 'only the pinned peer\'s message started anything');
  // D6: in an organisation a reload's allow list is paced like any change (its last one went with the `hello`).
  const allows = () => conn.frames('allow').map((f) => f.installations);
  const sent = allows().length;
  peers = { northwind: pin(NORTHWIND), bluefin: pin(BLUEFIN) };
  s.c.refreshAllow();
  assert.equal(allows().length, sent, 'not at once');
  t.mock.timers.tick(ALLOW_EVERY_MS);
  assert.deepEqual(allows().slice(sent), [['bluefin', 'northwind', 'stray']], 'one list, its minute after the last');
  s.c.stop();
});

test('A `do` delivered twice around a restart, through the hub client: acted on once, answered once, acked on both connections; an agent message that cannot be verified now is not acked, and is taken when delivered again', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 + 5 * MIN });
  const { server, laptop, org } = await bluefinNodes();
  const { authority, recorded } = allowingAuthority();
  const acted: string[] = [];
  const delivered: string[] = [];
  let keysDown = false;
  let unread = 0;
  const keysOf: KeysOf = (entry, kids) => (keysDown ? (unread++, Promise.reject(new Error('The keys of bluefin\'s provider cannot be read.'))) : machineKeys(entry, kids));
  const o: BotOptions = { authority, acted, keysOf, onDeliver: async (d) => void delivered.push(`${d.env.from} ${d.env.method}`) };
  const hub = new MeshHub();
  const path = scratchState('server');
  const list = { t: 'listed', org, nodes: [listing(server, T0), listing(laptop, T0 + MIN)] };
  const ID = 'a1b2c3d4e5f60718293a4b5c';
  const ask = sealAs({
    from: 'laptop', to: 'server', box: server.keys.encryption.public, signing: laptop.keys.signing, id: ID,
    sealed: linkSealed('do', ID, { domain: 'laptop', marks: {}, depth: 0, org, box: laptop.keys.encryption.public, proof: laptop.signIns[0]!.proof, ask: { deadline: Date.now() + DO_MS, person: laptop.signIns[0]!.person, act: 'call', on: 'tool:server/notes' } }),
  });
  const message = messageTo(server, 'laptop', laptop.keys, 'b'.repeat(24), { id: org, proof: laptop.signIns[0]!.proof, box: laptop.keys.encryption.public });

  let s = bot(hub, server, path, o);
  await settleUntil(() => hub.lists.get(org)?.has('server') === true, 'listed');
  const first = s.conn(hub);
  first.push(list);
  first.push({ t: 'deliver', seq: 1, env: ask });
  await settleUntil(() => first.frames('ack').length === 1, 'acked');
  assert.deepEqual([acted, first.frames('send').length], [[ID], 1], 'acted on, and answered');
  keysDown = true;
  first.push({ t: 'deliver', seq: 2, env: message });
  await settleUntil(() => unread === 1, 'its proof met the provider down');
  await settle();
  assert.deepEqual([first.frames('ack').map((f) => f.seq), delivered], [[1], []], 'not acked, nothing delivered');

  // The bot restarts; the hub hands both over again on the new connection.
  s.c.stop();
  hub.drop('server');
  keysDown = false;
  s = bot(hub, server, path, o);
  await settleUntil(() => hub.conns.get('server') !== undefined && hub.conns.get('server') !== first && hub.conns.get('server')!.frames('listing').length === 1, 'listed again');
  await settle(); // the hub's own list went out: ours is the last
  const second = s.conn(hub);
  second.push(list);
  second.push({ t: 'deliver', seq: 1, env: ask });
  second.push({ t: 'deliver', seq: 2, env: message });
  await settleUntil(() => second.frames('ack').length === 2, 'both acked');
  assert.deepEqual(acted, [ID], 'acted on once');
  assert.deepEqual(second.frames('send'), [], 'and answered once');
  assert.deepEqual(delivered, ['laptop/caldora ask'], 'the message taken now');
  assert.deepEqual(recorded.map((r) => [r.ask, r.via]), [[ID, 'link']]);
  s.c.stop();
});

test('An ask whose connection dropped before the hub answered is not told `rejected`: its `done` on the next connection is its answer; without one, `no answer` at the deadline; the hub\'s rejection and `not connected` end it at once', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 + 5 * MIN });
  const { server, laptop, org } = await bluefinNodes();
  const lpath = scratchState('laptop');
  new Store(lpath).setLinkNodes({ server: { sign: server.keys.signing.public, box: server.keys.encryption.public, since: T0, orgs: { [org]: server.signIns[0]!.until } } });
  const l = aloneAtHub(laptop, lpath);
  // server, by hand: its link reads what reaches it, and keeps the `done`s it sends.
  const { authority } = allowingAuthority();
  const answers: WireEnvelope[] = [];
  const sl = createNodeLink({ node: 'server', state: new Store(scratchState('server')), contexts: () => contextsOf(server), authority: () => authority, keysOf: machineKeys, proofOf: proofOfMachine(server), alert: () => {} });
  sl.attach({ keys: server.keys, peers: () => ({}), transport: { sendWire: async (w) => (answers.push(w), { routed: true }), presence: () => ({ online: ['laptop'] }) } });
  sl.listed({ org, nodes: [listing(server, T0), listing(laptop, T0 + MIN)] });
  sl.onAsk('call tool', (a) => `called ${a.on.name}`);
  const owen = laptop.signIns[0]!.person;
  const callNotes = (deadline?: number) => l.link.send('server', { act: 'call', on: 'tool:server/notes', ...(deadline ? { deadline } : {}) }, { person: owen });

  // Lost after it left: the hub routed it, server acted and answered; the answer comes on the next connection.
  let conn = await l.hello(['server']);
  const asked = callNotes();
  const out = conn.frames('send').at(-1)!.env as WireEnvelope;
  conn.drop(1006);
  await sl.inbound(out);
  assert.equal(answers.length, 1, 'server acted on it');
  t.mock.timers.tick(1_000); // the client's backoff
  conn = await l.hello(['server']);
  conn.push({ t: 'deliver', seq: 1, env: answers[0] });
  assert.deepEqual(await asked, { ok: true, result: 'called notes' });

  // Lost, and nothing ever comes back: `no answer` at its deadline, never `rejected`.
  const silent = callNotes(Date.now() + 5_000);
  conn.drop(1006);
  t.mock.timers.tick(1_000);
  conn = await l.hello(['server']);
  t.mock.timers.tick(5_000);
  assert.deepEqual(await silent, { ended: 'no answer' });

  // The hub's rejection: at once.
  const refused = callNotes();
  conn.push({ t: 'rejected', id: (conn.frames('send').at(-1)!.env as WireEnvelope).id, reason: 'unknown installation' });
  assert.deepEqual(await refused, { rejected: 'unknown installation' });
  // Not connected: nothing sent, said at once.
  l.c.stop();
  assert.deepEqual(await callNotes(), { rejected: 'not connected' });
});

test('Agent messages to a node that is no pinned peer, through the hub client: to a member node with Bluefin\'s id, laptop\'s box and one proof (the question with its deadline); to a listed node that never proved itself, nothing; to one whose proof ended, an introduction and nothing else', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 + 5 * MIN });
  const { server, laptop, stray, org } = await bluefinNodes();
  const lpath = scratchState('laptop');
  const row = { sign: server.keys.signing.public, box: server.keys.encryption.public, since: T0, orgs: { [org]: server.signIns[0]!.until } };
  new Store(lpath).setLinkNodes({ server: row });
  const l = aloneAtHub(laptop, lpath);
  const conn = await l.hello(['server', 'stray']);
  conn.push({ t: 'listed', org, nodes: [listing(server, T0), listing(laptop, T0 + MIN), listing(stray, T0 + 2 * MIN)] });
  const env = (to: string, method: 'ask' | 'agents'): Envelope => ({ v: 2, id: id(), from: 'laptop/owen-ops', to: `${to}/${method === 'agents' ? 'agents' : 'notes'}`, method, task: TASK });
  const sends = () => conn.frames('send').map((f) => f.env as WireEnvelope);
  const openAt = (w: WireEnvelope, m: Machine) => {
    const o = open(w, { senderKeys: [{ sign: laptop.keys.signing.public, box: laptop.keys.encryption.public }], own: m.keys });
    assert.ok(o.ok);
    return parseSealed(o.content)!;
  };

  assert.deepEqual(await l.c.send(env('stray', 'ask'), payload({ domain: 'laptop' })), { rejected: 'stray is not a member node of bluefin' });
  assert.equal(sends().length, 0, 'nothing leaves laptop');

  void l.c.send(env('server', 'ask'), payload({ domain: 'laptop' }));
  void l.c.send(env('server', 'agents'), payload({ domain: 'laptop', message: {} }));
  const [ask, question] = sends().map((w) => openAt(w, server));
  assert.deepEqual([ask!.payload.org, ask!.payload.box, typeof ask!.payload.proof], [org, laptop.keys.encryption.public, 'object'], 'carried to a member node');
  assert.equal(JSON.stringify(ask!.payload.proof), JSON.stringify(laptop.signIns[0]!.proof), 'exactly one proof: Owen\'s sign-in');
  assert.equal(typeof (question!.payload.message as { deadline?: unknown }).deadline, 'number', 'the question carries its deadline');

  // A pair that fell silent: the message names no organisation, and the table keeps server where its proof ended.
  l.store.setLinkNodes({ server: { ...row, orgs: { [org]: Date.now() - MIN } } });
  assert.deepEqual(await l.c.send(env('server', 'ask'), payload({ domain: 'laptop' })), { rejected: "server is no member node of bluefin until it answers this node's introduction: ask again" });
  const intro = openAt(sends().at(-1)!, server);
  assert.deepEqual([sends().length, intro.method, intro.payload.ask, intro.payload.org], [3, 'do', undefined, org], 'an introduction, and nothing else');
  l.c.stop();
});
