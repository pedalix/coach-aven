// The composition roots' half (runtime.ts) as far as the hub needs it: `/aven reload` re-reads
// hub.peers.json, and the hub client sends the new pins as its allow list (OpenSpec `hub-open-network`,
// "Pinned peers are the installation's allow list at the hub").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../state.js';
import type { Config } from '../config.js';
import type { RegistryRef } from '../projects.js';
import type { TurnEngine } from '../turn.js';
import type { HubSocket } from './hubclient.js';
import { messagingRuntime } from './runtime.js';
import { generateKeyFile, type KeyFile } from './seal.js';
import type { Authority } from '../authority.js';
import { LocalTransport, type LocalNodes } from './local.js';
import { DO_MS, linkSealed } from './link.js';
import { createNodeLink, type NodeLink } from './nodelink.js';
import { isMember } from './nodes.js';
import type { ListedNode, Payload, WireEnvelope } from './protocol.js';
import { memoryStore } from './transport.js';
import { MIN, T0, orgFor, join as joinOrg, machine, sealAs, signIn, type Machine } from '../fixtures/messaging/nodes.js';
import { allowingAuthority, contextsOf, machineKeys, proofOfMachine, takeEntryOf } from '../fixtures/messaging/nodelinks.js';
import type { TestOrg } from '../fixtures/org/orgs.js';

const flush = () => new Promise((r) => setImmediate(r));

class FakeConn implements HubSocket {
  sent: Record<string, unknown>[] = [];
  private l: Record<string, ((ev: { data?: unknown; code?: number; reason?: string }) => void)[]> = {};
  addEventListener(type: string, fn: (ev: { data?: unknown; code?: number; reason?: string }) => void): void {
    (this.l[type] ??= []).push(fn);
  }
  send(data: string): void {
    if (data !== 'ping') this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {}
  push(frame: unknown): void {
    for (const fn of this.l.message ?? []) fn({ data: JSON.stringify(frame) });
  }
}

const peerEntry = (k: KeyFile) => ({ keys: [{ sign: k.signing.public, box: k.encryption.public }] });

test('Peer pinned on reload: `/aven reload` re-reads hub.peers.json and the hub client sends the new allow list', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aven-runtime-'));
  const keyPath = join(dir, 'hub-key.json');
  writeFileSync(keyPath, JSON.stringify(generateKeyFile()));
  const projectsConfigPath = join(dir, 'projects.config.json');
  writeFileSync(join(dir, 'hub.peers.json'), JSON.stringify({ northwind: peerEntry(generateKeyFile()) }));
  const conns: FakeConn[] = [];
  const cfg = { projectsConfigPath, messaging: { installation: 'bluefin', hub: { url: 'wss://hub.example', keyPath } } } as unknown as Config;
  const rt = messagingRuntime({
    cfg,
    store: new Store(join(dir, 'state.json')),
    reg: { current: { projects: [] } } as unknown as RegistryRef,
    home: () => undefined,
    platform: 'slack',
    shadowDir: join(dir, 'shadow'),
    socket: (url) => {
      assert.equal(url, 'wss://hub.example/connect?as=bluefin');
      const c = new FakeConn();
      conns.push(c);
      setImmediate(() => c.push({ t: 'challenge', nonce: 'n', now: new Date().toISOString() }));
      return c;
    },
  });
  try {
    rt.start({ engine: {} as unknown as TurnEngine, driverFor: () => undefined as never });
    await flush();
    const c = conns[0]!;
    assert.equal(c.sent[0]?.t, 'auth');
    c.push({ t: 'hello', now: new Date().toISOString(), online: [], removed: [] });
    await flush();
    assert.deepEqual(c.sent.filter((f) => f.t === 'allow'), [{ t: 'allow', installations: ['northwind'] }]);
    writeFileSync(join(dir, 'hub.peers.json'), JSON.stringify({ northwind: peerEntry(generateKeyFile()), home: peerEntry(generateKeyFile()) }));
    rt.reload();
    assert.deepEqual(c.sent.filter((f) => f.t === 'allow').at(-1), { t: 'allow', installations: ['home', 'northwind'] });
    rt.reload(); // nothing changed: nothing sent
    assert.equal(c.sent.filter((f) => f.t === 'allow').length, 2);
  } finally {
    rt.stop();
  }
});

// ── the agents' MCP endpoint for people (OpenSpec `agent-mcp-endpoint`): off unless configured ────────
function runtimeWith(messaging: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-runtime-'));
  const rt = messagingRuntime({
    cfg: { projectsConfigPath: join(dir, 'projects.config.json'), messaging: { installation: 'bluefin', ...messaging } } as unknown as Config,
    store: new Store(join(dir, 'state.json')),
    reg: { current: { projects: [] } } as unknown as RegistryRef,
    home: () => undefined,
    platform: 'slack',
    shadowDir: join(dir, 'shadow'),
  });
  rt.start({ engine: {} as unknown as TurnEngine, driverFor: () => undefined as never });
  return rt;
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
};

test('the MCP endpoint: without its settings no listener opens; half-configured opens none either', async () => {
  for (const m of [{}, { endpointProblem: 'AGENT_MCP_LISTEN is set without AGENT_MCP_TOKEN' }]) {
    const rt = runtimeWith(m);
    await settle();
    assert.equal(rt.endpoint(), undefined);
    rt.stop();
  }
});

test('the MCP endpoint: with both settings it listens, refuses a call without the bearer, and stop() closes it', async () => {
  const rt = runtimeWith({ endpoint: { listen: '127.0.0.1:0', token: 'gateway-bearer' } });
  await settle();
  const server = rt.endpoint();
  assert.ok(server, 'the listener is up');
  const port = (server.address() as { port: number }).port;
  assert.equal((await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', body: '{}' })).status, 401);
  const listed = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { authorization: 'Bearer gateway-bearer' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(listed.status, 200);
  rt.stop();
  await settle();
  await assert.rejects(fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', body: '{}' }));
});

// ── `do` and `done` through the runtime (OpenSpec `node-login`, task 5.3) ─────────────────────────────────────
// Two nodes in one process, without a hub: each runtime's local transport is registered in a shared `LocalNodes`, and
// the link the plane would build (`createNodeLink`) is attached to it. The nodes are the link's test machines
// (src/fixtures/messaging/nodes.ts): real key files, real proofs from in-memory providers, verified by `proven`; the
// rules are not the subject here, so the asked node's authority allows every ask and keeps what it records.
const LINK_NOW = T0 + 5 * MIN;

interface LinkNodeRt {
  rt: ReturnType<typeof messagingRuntime>;
  link: NodeLink;
  store: Store;
  acted: string[];
}
/** A node's runtime over the installation directory `dir` (its state.json), with its link on the shared local transport. */
function linkRuntime(m: Machine, dir: string, nodes: LocalNodes, authority?: Authority): LinkNodeRt {
  writeFileSync(join(dir, 'hub.peers.json'), '{}');
  const store = new Store(join(dir, 'state.json'));
  const link = createNodeLink({ node: m.name, state: store, contexts: () => contextsOf(m), authority: () => authority, takeEntry: takeEntryOf(m), keysOf: machineKeys, proofOf: proofOfMachine(m), clock: () => LINK_NOW, alert: () => {} });
  const acted: string[] = [];
  link.onAsk('call tool', (ask) => (acted.push(ask.id), `called ${ask.on.name} for ${ask.person}`));
  const rt = messagingRuntime({
    cfg: { projectsConfigPath: join(dir, 'projects.config.json'), messaging: { installation: m.name } } as unknown as Config,
    store, reg: { current: { projects: [] } } as unknown as RegistryRef, home: () => undefined, platform: 'slack', shadowDir: join(dir, 'shadow'),
    link, localNodes: nodes, keys: m.keys,
  });
  rt.start({ engine: {} as unknown as TurnEngine, driverFor: () => undefined as never });
  return { rt, link, store, acted };
}
const listedAt = (m: Machine, since: number): ListedNode => ({ name: m.name, sign: m.keys.signing.public, box: m.keys.encryption.public, since: new Date(since).toISOString() });
async function bluefinPair(): Promise<{ server: Machine; laptop: Machine; org: TestOrg }> {
  const server = machine('server');
  const laptop = machine('laptop');
  const org = orgFor('bluefin', 'idpBluefin');
  joinOrg(server, org);
  joinOrg(laptop, org);
  await signIn(server, 'bluefin', 'mira', T0);
  await signIn(laptop, 'bluefin', 'owen', T0);
  return { server, laptop, org };
}

test('A `do` delivered twice around a restart is acted on once: the seen id is in state.json; a new ask after the restart is acted on', async () => {
  const { server, laptop, org } = await bluefinPair();
  const nodes: LocalNodes = new Map();
  const dir = mkdtempSync(join(tmpdir(), 'aven-runtime-link-'));
  const { authority, recorded } = allowingAuthority();
  let s = linkRuntime(server, dir, nodes, authority);
  // laptop's side is a bare local transport: what it sends is sealed here by hand, what it receives is kept.
  const got: WireEnvelope[] = [];
  const lt = new LocalTransport(memoryStore(), { installation: 'laptop', nodes });
  lt.onWire(async (w) => void got.push(w));
  const list = { org: org.id, nodes: [listedAt(server, T0), listedAt(laptop, T0 + MIN)] };
  s.link.listed(list);
  const payload = (): Payload => ({
    domain: 'laptop', marks: {}, depth: 0, org: org.id, box: laptop.keys.encryption.public, proof: laptop.signIns[0]!.proof, admission: { ...laptop.orgs.bluefin!.admission },
    ask: { deadline: LINK_NOW + DO_MS, person: laptop.signIns[0]!.person, act: 'call', on: 'tool:server/notes' },
  });
  const once = sealAs({ from: 'laptop', to: 'server', box: server.keys.encryption.public, signing: laptop.keys.signing, sealed: linkSealed('do', 'a1b2c3d4e5f60718293a4b5c', payload()), id: 'a1b2c3d4e5f60718293a4b5c' });
  await lt.sendWire(once);
  await waitFor(() => got.length === 1);
  assert.deepEqual(s.acted, ['a1b2c3d4e5f60718293a4b5c']);
  assert.ok(Object.hasOwn(new Store(join(dir, 'state.json')).linkSeen(), 'laptop/a1b2c3d4e5f60718293a4b5c'), 'its id is written, under its sender');

  // The bot restarts; the hub hands the same envelope over again.
  s.rt.stop();
  s = linkRuntime(server, dir, nodes, authority);
  s.link.listed(list);
  await lt.sendWire(once);
  await settle();
  assert.deepEqual(s.acted, [], 'not acted on again');
  assert.equal(got.length, 1, 'and not answered again');
  // A new ask from laptop is acted on: the replay was dropped as seen, not for anything lost in the restart.
  const next = sealAs({ from: 'laptop', to: 'server', box: server.keys.encryption.public, signing: laptop.keys.signing, sealed: linkSealed('do', 'b1b2c3d4e5f60718293a4b5c', payload()), id: 'b1b2c3d4e5f60718293a4b5c' });
  await lt.sendWire(next);
  await waitFor(() => got.length === 2);
  assert.deepEqual(s.acted, ['b1b2c3d4e5f60718293a4b5c']);
  assert.deepEqual(recorded.map((r) => [r.ask, r.ok, r.via]), [['a1b2c3d4e5f60718293a4b5c', true, 'link'], ['b1b2c3d4e5f60718293a4b5c', true, 'link']], 'one record line per ask acted on');
  s.rt.stop();
});

test('Two in-process nodes on the local transport: listed, introduced, then a `do` and its `done`', async () => {
  const { server, laptop, org } = await bluefinPair();
  const nodes: LocalNodes = new Map();
  const { authority } = allowingAuthority();
  const s = linkRuntime(server, mkdtempSync(join(tmpdir(), 'aven-runtime-link-')), nodes, authority);
  const l = linkRuntime(laptop, mkdtempSync(join(tmpdir(), 'aven-runtime-link-')), nodes);
  const list = { org: org.id, nodes: [listedAt(server, T0), listedAt(laptop, T0 + MIN)] };
  s.link.listed(list);
  l.link.listed(list); // laptop, listed after server, introduces itself
  await waitFor(() => isMember(l.store.linkNodes(), 'server', org));
  assert.ok(isMember(s.store.linkNodes(), 'laptop', org), 'each counts the other');
  const r = await l.link.send('server', { act: 'call', on: 'tool:server/notes' }, { person: laptop.signIns[0]!.person });
  assert.deepEqual(r, { ok: true, result: `called notes for ${laptop.signIns[0]!.person}` });
  assert.equal(s.acted.length, 1);
  s.rt.stop();
  l.rt.stop();
});

async function waitFor(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 2_000 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond());
}

test("The node's organisations changed (`orgsChanged`): it is listed at the hub at once, and its listing withdrawn when none is left", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aven-runtime-orgs-'));
  const laptop = machine('laptop');
  const org = joinOrg(laptop, orgFor('bluefin', 'idpBluefin'));
  const keyPath = join(dir, 'hub-key.json');
  writeFileSync(keyPath, JSON.stringify(laptop.keys));
  writeFileSync(join(dir, 'hub.peers.json'), '{}');
  const store = new Store(join(dir, 'state.json'));
  let held: ReturnType<typeof contextsOf> = []; // what the plane last read: none yet
  const link = createNodeLink({ node: 'laptop', state: store, contexts: () => held, authority: () => undefined, takeEntry: takeEntryOf(laptop), keysOf: machineKeys, proofOf: proofOfMachine(laptop), alert: () => {} });
  const conns: FakeConn[] = [];
  const rt = messagingRuntime({
    cfg: { projectsConfigPath: join(dir, 'projects.config.json'), messaging: { installation: 'laptop', hub: { url: 'wss://hub.example', keyPath } } } as unknown as Config,
    store, reg: { current: { projects: [] } } as unknown as RegistryRef, home: () => undefined, platform: 'slack', shadowDir: join(dir, 'shadow'), link,
    socket: () => {
      const c = new FakeConn();
      conns.push(c);
      setImmediate(() => c.push({ t: 'challenge', nonce: 'n', now: new Date().toISOString() }));
      return c;
    },
  });
  try {
    rt.start({ engine: {} as unknown as TurnEngine, driverFor: () => undefined as never });
    await flush();
    const c = conns[0]!;
    c.push({ t: 'hello', now: new Date().toISOString(), online: [], removed: [] });
    await flush();
    const listings = () => c.sent.filter((f) => f.t === 'listing');
    assert.deepEqual(listings(), [], 'in no organisation: no listing');
    held = contextsOf(laptop); // `aven login bluefin` told the bot
    rt.orgsChanged();
    assert.deepEqual(listings(), [{ t: 'listing', orgs: [org], box: laptop.keys.encryption.public }]);
    held = []; // `aven logout bluefin`
    rt.orgsChanged();
    assert.deepEqual(listings().at(-1), { t: 'listing', orgs: [], box: laptop.keys.encryption.public });
    assert.deepEqual(store.linkListed(), [], 'withdrawn');
  } finally {
    rt.stop();
  }
});
