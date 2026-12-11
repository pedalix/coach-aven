// The local transport's wires between nodes of one process (OpenSpec `node-login`, task 5.3): what lets two nodes
// exchange the link's sealed envelopes in a test without a hub. Without a shared `LocalNodes` nothing of it exists:
// presence names the installation alone, as before, and a wire goes nowhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalTransport, type LocalNodes } from './local.js';
import type { WireEnvelope } from './protocol.js';
import { memoryStore } from './transport.js';

const wire = (from: string, to: string): WireEnvelope => ({ v: 2, id: '0a1b2c3d4e5f60718293a4b5', from, to, eph: 'e', ct: 'c', sig: 's' });
const flush = () => new Promise((r) => setImmediate(r));

test('alone: presence is the installation itself, and a wire to another node is rejected', async () => {
  const t = new LocalTransport(memoryStore(), { installation: 'server' });
  assert.deepEqual(t.presence(), { online: ['server'], removed: [] });
  assert.deepEqual(await t.sendWire(wire('server', 'laptop')), { rejected: 'unknown installation' });
});

test('nodes of one process: each is online to the others; a wire reaches the other node once, as a copy, never the sender itself', async () => {
  const nodes: LocalNodes = new Map();
  const server = new LocalTransport(memoryStore(), { installation: 'server', nodes });
  const laptop = new LocalTransport(memoryStore(), { installation: 'laptop', nodes });
  assert.deepEqual(server.presence().online, ['server', 'laptop']);
  const got: WireEnvelope[] = [];
  laptop.onWire(async (w) => void got.push(w));
  const w = wire('server', 'laptop');
  assert.deepEqual(await server.sendWire(w), { routed: true });
  assert.deepEqual(got, [], 'handed over after the sender returned, as from a socket');
  await flush();
  assert.deepEqual(got, [w]);
  assert.notEqual(got[0], w, 'a copy, not the sender\'s object');
  assert.deepEqual(await server.sendWire(wire('server', 'server')), { rejected: 'unknown installation' });
  assert.deepEqual(await server.sendWire(wire('server', 'stray')), { rejected: 'unknown installation' });
  await flush();
  assert.equal(got.length, 1);
});
