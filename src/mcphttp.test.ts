// The shared HTTP shell's body caps (src/mcphttp.ts): the default counts characters after decoding, a listener's own
// `maxBodyBytes` counts the bytes received (OpenSpec hooks, task 2.1). Over a real loopback socket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo, Server } from 'node:net';
import { listenHttp, MAX_BODY, type ListenOptions } from './mcphttp.js';

async function withListener(opts: ListenOptions, run: (url: string, seen: string[]) => Promise<void>): Promise<void> {
  const seen: string[] = [];
  const server: Server = await listenHttp('127.0.0.1:0', (_m, _u, _h, body) => {
    seen.push(body);
    return { status: 200, body: String(body.length), headers: {} };
  }, (e) => assert.fail(String(e)), opts);
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, seen);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

const post = (url: string, body: Buffer): Promise<Response> => fetch(url, { method: 'POST', body });

test('listenHttp — maxBodyBytes counts bytes: three-byte letters under the character count are still refused', async () => {
  await withListener({ maxBodyBytes: 64 * 1024 }, async (url, seen) => {
    assert.equal((await post(url, Buffer.alloc(64 * 1024, 0x61))).status, 200, 'exactly the cap');
    const wide = Buffer.from('€'.repeat(30_000), 'utf8'); // 30,000 characters, 90,000 bytes
    assert.equal((await post(url, wide)).status, 413);
    assert.equal((await post(url, Buffer.alloc(64 * 1024 + 1, 0x61))).status, 413, 'one byte over');
    assert.equal(seen.length, 1, 'the handler never saw a body over the cap');
  });
});

test('listenHttp — without maxBodyBytes the cap stays MAX_BODY characters after decoding', async () => {
  await withListener({}, async (url) => {
    const wide = Buffer.from('€'.repeat(30_000), 'utf8');
    const r = await post(url, wide);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), '30000', 'decoded whole: multi-byte letters split across chunks survive');
    assert.equal((await post(url, Buffer.alloc(MAX_BODY + 1, 0x61))).status, 413);
  });
});
