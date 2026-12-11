// The hub against OpenSpec `messaging-hub` (as `hub-open-network` changes it): one test per scenario, in
// workerd with the real Durable Object, its SQLite and WebSocket Hibernation (evictDurableObject tears
// the instance down for real). The object's storage lives across the tests of this file, so every test
// sets the allow lists it relies on.
import { env, exports } from 'cloudflare:workers';
import { createExecutionContext, evictDurableObject, runDurableObjectAlarm, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { allow, connect, envelope, freshKey, keyOf, login, pair, sign, storedAllow, waitClosed, type Client, type TestKey } from './client.js';
import { challengeText } from '../../src/messaging/protocol.js';
import { parseHubConfig } from '../src/config.js';
import { bytesToB64u } from '../src/crypto.js';
import { CONFIRM_FIELD, CONFIRM_VALUE, SIGNIN_BODY_MAX } from '../src/signin.js';
import { HubStore, LISTINGS_PER_NAME } from '../src/store.js';
import { sentryRequests } from './setup.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const stub = (): Any => (env as Any).HUB.get((env as Any).HUB.idFromName('hub'));
// runInDurableObject's overloads instantiate too deep on an untyped stub: one typed entry point.
const inHub = (fn: (instance: Any, state: DurableObjectState) => unknown): Promise<Any> => (runInDurableObject as Any)(stub(), fn);
const sql = async (query: string, ...args: unknown[]): Promise<Any[]> => (await inHub((_i, state) => state.storage.sql.exec(query, ...args).toArray())) as Any[];
const config = (): Any => parseHubConfig((env as Any).HUB_CONFIG);
const hello = (f: Any): boolean => f.t === 'hello';
/** Run `fn` with the hub's configuration replaced by `raw` (what a deploy would do), then put it back. */
async function withConfig(raw: Any, fn: () => Promise<void>): Promise<void> {
  const saved = await inHub((instance) => instance.env.HUB_CONFIG);
  await inHub((instance) => void (instance.env.HUB_CONFIG = JSON.stringify(raw)));
  try {
    await fn();
  } finally {
    await inHub((instance) => void (instance.env.HUB_CONFIG = saved));
  }
}

describe('Installations connect outbound and prove their key', () => {
  it('Admitted installation: accepted, and its envelopes carry its own installation as sender', async () => {
    const home = await login('home');
    expect(home.frames.find((f) => f.t === 'hello')).toBeDefined();
    const bluefin = await login('bluefin');
    await pair(home, bluefin);
    // home names bluefin as the sender: the hub writes the authenticated installation.
    home.send({ t: 'send', env: envelope('bluefin', 'bluefin') });
    const d = await bluefin.next((f) => f.t === 'deliver');
    expect(d.env.from).toBe('home');
    bluefin.send({ t: 'ack', seq: d.seq });
  });

  it('Unknown or wrong key: closed before any envelope is accepted, logged without key material', async () => {
    const wrong = await login('home', 'wrong');
    expect(await waitClosed(wrong)).toEqual({ code: 4003, reason: 'reserved' });
    expect(wrong.frames.some((f) => f.t === 'hello')).toBe(false);
    // A signature that does not verify with the key the client presents.
    const forger = await connect({ as: 'home' });
    const ch = await forger.next((f) => f.t === 'challenge');
    forger.send({ t: 'auth', v: 2, name: 'home', key: keyOf('home').x, sig: await sign('wrong', challengeText('hub.example', 'home', keyOf('home').x, ch.nonce)) });
    expect(await waitClosed(forger)).toEqual({ code: 4003, reason: 'bad signature' });
    const eager = await connect({ as: 'home' });
    eager.send({ t: 'send', env: envelope('home', 'bluefin') });
    expect(await waitClosed(eager)).toEqual({ code: 4003, reason: 'not authenticated' });
    // A key past its notAfter no longer authenticates (rotation).
    const rotated = await login('bluefin', 'rotated');
    expect(await waitClosed(rotated)).toEqual({ code: 4003, reason: 'reserved' });
  });

  it('Hint and claim differ: closed before any envelope is accepted — and a version-2 `auth` without a hint is no exception', async () => {
    const c = await login('northwind', 'northwind', { hint: 'bluefin' });
    expect(await waitClosed(c)).toEqual({ code: 4003, reason: 'hint mismatch' });
    const bare = await connect(); // no `?as=`: forwarded, so that a version-1 bot meets `unsupported version` instead
    const ch = await bare.next((f) => f.t === 'challenge');
    bare.send({ t: 'auth', v: 2, name: 'home', key: keyOf('home').x, sig: await sign('home', challengeText('hub.example', 'home', keyOf('home').x, ch.nonce)) });
    expect(await waitClosed(bare)).toEqual({ code: 4003, reason: 'hint mismatch' });
  });

  it('Version 1 client: its `auth` is refused `unsupported version`', async () => {
    const old = await connect(); // version 1 had no `?as=`
    const ch = await old.next((f) => f.t === 'challenge');
    old.send({ t: 'auth', installation: 'home', sig: await sign('home', `coach-aven-hub/1|hub.example|home|${ch.nonce}`) });
    expect(await waitClosed(old)).toEqual({ code: 4003, reason: 'unsupported version' });
  });

  it('Clocks do not matter: the challenge carries the hub’s time and a nonce, nothing to check', async () => {
    const c = await connect({ as: 'home' });
    const ch = await c.next((f) => f.t === 'challenge');
    expect(Object.keys(ch).sort()).toEqual(['nonce', 'now', 't']);
    expect(Number.isNaN(Date.parse(ch.now))).toBe(false);
    c.ws.close();
  });

  it('Second connection: the older one is closed `replaced`, delivery continues on the new one', async () => {
    const first = await login('home');
    const second = await login('home');
    expect(await waitClosed(first)).toEqual({ code: 4000, reason: 'replaced' });
    const bluefin = await login('bluefin');
    await pair(second, bluefin);
    bluefin.send({ t: 'send', env: envelope('bluefin', 'home') });
    const d = await second.next((f) => f.t === 'deliver');
    second.send({ t: 'ack', seq: d.seq });
  });

  it('the alarm closes sockets that never authenticate', async () => {
    const silent = await connect({ as: 'home' });
    await silent.next((f) => f.t === 'challenge');
    await inHub((_i, state) => {
      for (const ws of state.getWebSockets()) {
        const a = ws.deserializeAttachment() as Any;
        if (!a.installation) ws.serializeAttachment({ ...a, acceptedAt: Date.now() - 11_000 });
      }
    });
    await runDurableObjectAlarm(stub());
    expect(await waitClosed(silent)).toEqual({ code: 4003, reason: 'not authenticated' });
  });
});

describe('Names are claimed first come, first served', () => {
  const quillon = freshKey();

  it('First claim: a free name is bound to the first key that claims it', async () => {
    const k = await quillon;
    const c = await login('quillon', k, { ip: '198.51.100.1' });
    expect(c.frames.find((f) => f.t === 'hello')).toBeDefined();
    expect(await sql(`SELECT name, key FROM names WHERE name = 'quillon'`)).toEqual([{ name: 'quillon', key: k.x }]);
    c.ws.close();
  });

  it('Name taken: a second key is refused, and the name stays bound to the first', async () => {
    const other = await login('quillon', await freshKey(), { ip: '198.51.100.1' });
    expect(await waitClosed(other)).toEqual({ code: 4003, reason: 'name taken' });
    expect(await sql(`SELECT key FROM names WHERE name = 'quillon'`)).toEqual([{ key: (await quillon).x }]);
    const again = await login('quillon', await quillon, { ip: '198.51.100.1' });
    expect(again.frames.find((f) => f.t === 'hello')).toBeDefined();
    again.ws.close();
  });

  it('One name per key: a key that holds a name — claimed or reserved — claims no other', async () => {
    const c = await login('quillon-2', await quillon, { ip: '198.51.100.1' });
    expect(await waitClosed(c)).toEqual({ code: 4003, reason: 'key holds a name' });
    const r = await login('home-2', 'home', { ip: '198.51.100.1' });
    expect(await waitClosed(r)).toEqual({ code: 4003, reason: 'key holds a name' });
  });

  it('Reserved name: another key cannot claim it, open registration or not, and `local`/`hub` are nobody’s', async () => {
    for (const name of ['bluefin', 'mallory', 'local', 'hub']) {
      const c = await login(name, await freshKey(), { ip: '198.51.100.2' });
      expect(await waitClosed(c), name).toEqual({ code: 4003, reason: 'reserved' });
    }
  });

  it('Closed registration: no new claims — reserved names and names already bound keep working', async () => {
    const closed = { ...config(), registration: 'closed' };
    const key = (await freshKey()).x;
    expect(await inHub((instance) => instance.admit(closed, 'kestrel', key, '198.51.100.3', Date.now()))).toBe('closed');
    expect(await inHub((instance) => instance.admit(closed, 'home', keyOf('home').x, '198.51.100.3', Date.now()))).toBeUndefined();
  });

  it('Closed registration says nothing about names: a fresh key gets `closed` for a bound name and a free one, in either order', async () => {
    const owner = await freshKey();
    const first = await login('closed-bound', owner, { ip: '192.0.2.120' }); // claimed while open
    expect(first.frames.find(hello)).toBeDefined();
    first.ws.close();
    await withConfig({ ...JSON.parse((env as Any).HUB_CONFIG), registration: 'closed' }, async () => {
      for (const order of [['closed-bound', 'closed-free'], ['closed-free', 'closed-bound']]) {
        const probe = await freshKey();
        for (const name of order) {
          const c = await login(name, probe, { ip: '192.0.2.121' });
          expect(await waitClosed(c), `${order.join(' then ')}: ${name}`).toEqual({ code: 4003, reason: 'closed' });
        }
      }
      const back = await login('closed-bound', owner, { ip: '192.0.2.120' });
      expect(back.frames.find(hello), 'its own key still connects').toBeDefined();
      back.ws.close();
    });
    // Open again: telling a taken name from a free one costs a claim.
    const taken = await login('closed-bound', await freshKey(), { ip: '192.0.2.122' });
    expect(await waitClosed(taken)).toEqual({ code: 4003, reason: 'name taken' });
  });

  it('Silent name: released after the idle days, reported to those who allow it, then free to claim again', async () => {
    const k = await freshKey();
    const silent = await login('quillon-s', k, { ip: '198.51.100.4' });
    silent.ws.close();
    const bluefin = await login('bluefin');
    await allow(bluefin, ['quillon-s']);
    await sql(`UPDATE names SET last_seen = ? WHERE name = 'quillon-s'`, Date.now() - 181 * 86_400_000);
    const from = bluefin.frames.length;
    await runDurableObjectAlarm(stub());
    expect(await sql(`SELECT * FROM names WHERE name = 'quillon-s'`)).toEqual([]);
    expect(await sql(`SELECT name, reason FROM removed WHERE name = 'quillon-s'`)).toEqual([{ name: 'quillon-s', reason: 'released' }]);
    const p = await bluefin.next((f) => f.t === 'presence' && f.removed?.some((r: Any) => r.installation === 'quillon-s'), 2000, from);
    expect(p.online).not.toContain('quillon-s');
    const anew = await login('quillon-s', await freshKey(), { ip: '198.51.100.4' });
    expect(anew.frames.find((f) => f.t === 'hello')).toBeDefined();
    expect(await sql(`SELECT * FROM removed WHERE name = 'quillon-s'`)).toEqual([]);
    anew.ws.close();
    await allow(bluefin, []);
  });

  it('Claim flood: one address’s sixth new name in a day is refused; the names already bound keep working', async () => {
    const keys = await Promise.all([1, 2, 3, 4, 5, 6].map(() => freshKey()));
    for (let i = 0; i < 5; i++) {
      const c = await login(`flood-${i}`, keys[i]!, { ip: '203.0.113.9' });
      expect(c.frames.find((f) => f.t === 'hello'), `claim ${i}`).toBeDefined();
      c.ws.close();
    }
    const sixth = await login('flood-5', keys[5]!, { ip: '203.0.113.9' });
    expect(await waitClosed(sixth)).toEqual({ code: 4003, reason: 'claim limit' });
    const back = await login('flood-0', keys[0]!, { ip: '203.0.113.9' });
    expect(back.frames.find((f) => f.t === 'hello')).toBeDefined();
    back.ws.close();
  });

  it('`constructor` is a name like any other: claimed, never Object.prototype’s', async () => {
    const c = await login('constructor', await freshKey(), { ip: '192.0.2.88' });
    expect(c.frames.find(hello)).toBeDefined();
    expect(await sql(`SELECT name FROM names WHERE name = 'constructor'`)).toEqual([{ name: 'constructor' }]);
    c.ws.close();
  });

  it('A key in another spelling: refused before admission, so one key cannot hold two names', async () => {
    const k = await freshKey();
    const first = await login('nc-one', k, { ip: '192.0.2.99' });
    expect(first.frames.find(hello)).toBeDefined();
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const variant = k.x.slice(0, 42) + alphabet[alphabet.indexOf(k.x[42]!) ^ 1]; // the same 32 bytes to a lenient decoder
    const c = await connect({ as: 'nc-two', ip: '192.0.2.99' });
    const ch = await c.next((f) => f.t === 'challenge');
    c.send({ t: 'auth', v: 2, name: 'nc-two', key: variant, sig: await sign(k, challengeText('hub.example', 'nc-two', variant, ch.nonce)) });
    expect(await waitClosed(c)).toEqual({ code: 4003, reason: 'not authenticated' });
    expect(await sql(`SELECT name FROM names WHERE name = 'nc-two'`)).toEqual([]);
    first.ws.close();
  });

  it('The key before the name: a key that holds a name learns nothing about another — the same answer for a name taken and a free one', async () => {
    const ka = await freshKey();
    const a = await login('oracle-a', ka, { ip: '192.0.2.90' });
    const b = await login('oracle-b', await freshKey(), { ip: '192.0.2.90' });
    a.ws.close();
    b.ws.close();
    for (const name of ['oracle-b', 'oracle-z']) {
      const probe = await login(name, ka, { ip: '192.0.2.90' });
      expect(await waitClosed(probe), name).toEqual({ code: 4003, reason: 'key holds a name' });
    }
  });

  it('Claim flood over IPv6: addresses of one /64 count as one', async () => {
    const keys = await Promise.all([1, 2, 3, 4, 5, 6].map(() => freshKey()));
    for (let i = 0; i < 5; i++) {
      const c = await login(`v6-${i}`, keys[i]!, { ip: `2001:db8:aa:bb::${i + 1}` });
      expect(c.frames.find(hello), `claim ${i}`).toBeDefined();
      c.ws.close();
    }
    const sixth = await login('v6-5', keys[5]!, { ip: '2001:db8:aa:bb:ffff:ffff:ffff:9' });
    expect(await waitClosed(sixth)).toEqual({ code: 4003, reason: 'claim limit' });
    const elsewhere = await login('v6-5', keys[5]!, { ip: '2001:db8:aa:bc::1' });
    expect(elsewhere.frames.find(hello)).toBeDefined();
    elsewhere.ws.close();
  });

  it('Old configuration: the version-1 shape admits nobody, and the error names the expected shape', async () => {
    const v1 = JSON.stringify({ installations: { home: { sign: [{ key: keyOf('home').x }] } } });
    expect(() => parseHubConfig(v1)).toThrow(/version-1 shape .*"registration": "open"\|"closed"/);
    const saved = await inHub((instance) => instance.env.HUB_CONFIG);
    await inHub((instance) => void (instance.env.HUB_CONFIG = v1));
    try {
      const c = await login('home');
      expect(await waitClosed(c)).toEqual({ code: 4003, reason: 'bad config' });
    } finally {
      await inHub((instance) => void (instance.env.HUB_CONFIG = saved));
    }
  });
});

describe('Each installation tells the hub whom it hears from', () => {
  it('Peer added: from then on the peer’s envelopes are routed', async () => {
    const bluefin = await login('bluefin');
    const northwind = await login('northwind');
    await allow(bluefin, []);
    await allow(northwind, ['bluefin']);
    const before = envelope('northwind', 'bluefin');
    northwind.send({ t: 'send', env: before });
    expect(await northwind.next((f) => f.t === 'rejected' && f.id === before.id)).toEqual({ t: 'rejected', id: before.id, reason: 'unknown installation' });
    await allow(bluefin, ['northwind']);
    const after = envelope('northwind', 'bluefin');
    northwind.send({ t: 'send', env: after });
    expect(await northwind.next((f) => f.t === 'routed' && f.id === after.id)).toEqual({ t: 'routed', id: after.id });
    const d = await bluefin.next((f) => f.t === 'deliver' && f.env.id === after.id);
    bluefin.send({ t: 'ack', seq: d.seq });
  });

  it('Peer dropped: its envelopes are refused, and it stops seeing the installation online', async () => {
    const bluefin = await login('bluefin');
    const northwind = await login('northwind');
    await allow(bluefin, []); // from no edge, so that pairing makes one
    await allow(northwind, []);
    await pair(bluefin, northwind);
    await northwind.next((f) => f.t === 'presence' && f.online.includes('bluefin'));
    const from = northwind.frames.length;
    await allow(bluefin, []);
    await northwind.next((f) => f.t === 'presence' && !f.online.includes('bluefin'), 2000, from);
    const e = envelope('northwind', 'bluefin');
    northwind.send({ t: 'send', env: e });
    expect(await northwind.next((f) => f.t === 'rejected' && f.id === e.id)).toEqual({ t: 'rejected', id: e.id, reason: 'unknown installation' });
  });

  it('Before any list: a newly named installation hears from nobody', async () => {
    const fresh = await login('quillon-b', await freshKey(), { ip: '198.51.100.5' });
    const home = await login('home');
    await allow(home, ['quillon-b']);
    const e = envelope('home', 'quillon-b');
    home.send({ t: 'send', env: e });
    expect(await home.next((f) => f.t === 'rejected' && f.id === e.id)).toEqual({ t: 'rejected', id: e.id, reason: 'unknown installation' });
    fresh.ws.close();
    await allow(home, []);
  });
});

describe('The hub routes only to installations that accept the sender', () => {
  it('Routed: stored, delivered to a connected recipient, the sender told `routed`', async () => {
    const home = await login('home');
    const bluefin = await login('bluefin');
    await pair(home, bluefin);
    const e = envelope('home', 'bluefin');
    home.send({ t: 'send', env: e });
    expect(await home.next((f) => f.t === 'routed' && f.id === e.id)).toEqual({ t: 'routed', id: e.id });
    const d = await bluefin.next((f) => f.t === 'deliver' && f.env.id === e.id);
    expect(typeof d.seq).toBe('number');
    bluefin.send({ t: 'ack', seq: d.seq });
  });

  it('Recipient does not allow the sender: nothing stored, the same answer as for a name nobody holds', async () => {
    const home = await login('home');
    const northwind = await login('northwind');
    await allow(northwind, []);
    const e = envelope('home', 'northwind');
    home.send({ t: 'send', env: e });
    expect(await home.next((f) => f.t === 'rejected' && f.id === e.id)).toEqual({ t: 'rejected', id: e.id, reason: 'unknown installation' });
    const nobody = envelope('home', 'kestrel');
    home.send({ t: 'send', env: nobody });
    expect(await home.next((f) => f.t === 'rejected' && f.id === nobody.id)).toEqual({ t: 'rejected', id: nobody.id, reason: 'unknown installation' });
    expect(await sql(`SELECT * FROM outbox WHERE env_id IN (?, ?)`, e.id, nobody.id)).toEqual([]);
  });

  it('an envelope of another version is refused, never guessed at', async () => {
    const home = await login('home');
    for (const v of [1, 3]) {
      const e = envelope('home', 'bluefin', { v });
      home.send({ t: 'send', env: e });
      expect(await home.next((f) => f.t === 'rejected' && f.id === e.id)).toEqual({ t: 'rejected', id: e.id, reason: 'unsupported version' });
    }
  });

  it('Installation removed: the name revoked — refused, its outbox dropped, envelopes for it refused, reported to those who allow it', async () => {
    const home = await login('home');
    const northwind = await login('northwind');
    await pair(home, northwind);
    const e = envelope('home', 'northwind');
    home.send({ t: 'send', env: e });
    await home.next((f) => f.t === 'routed' && f.id === e.id);
    await northwind.next((f) => f.t === 'deliver' && f.env.id === e.id); // not acked: it stays in the outbox
    const from = home.frames.length;
    // A deploy that reserves northwind for nobody: what the constructor runs on the first request after it.
    const revoked = { ...config(), reserved: { ...config().reserved, northwind: null } };
    await inHub((instance) => instance.alignWithConfig(revoked));
    expect(await waitClosed(northwind)).toEqual({ code: 4003, reason: 'removed' });
    const p = await home.next((f) => f.t === 'presence' && f.removed?.some((r: Any) => r.installation === 'northwind'), 2000, from);
    expect(p.online).not.toContain('northwind');
    expect(await sql(`SELECT * FROM outbox WHERE installation = 'northwind'`)).toEqual([]);
    const e2 = envelope('home', 'northwind');
    home.send({ t: 'send', env: e2 });
    expect(await home.next((f) => f.t === 'rejected' && f.id === e2.id)).toEqual({ t: 'rejected', id: e2.id, reason: 'unknown installation' });
    const later = await login('home');
    expect(later.frames.find((f) => f.t === 'hello')?.removed).toMatchObject([{ installation: 'northwind' }]);
    // Reserved for its key again (the test configuration): admitted, and the tombstone goes.
    const back = await login('northwind');
    expect(back.frames.find((f) => f.t === 'hello')).toBeDefined();
    expect(await sql(`SELECT * FROM removed WHERE name = 'northwind'`)).toEqual([]);
  });
});

describe('Delivery survives disconnects', () => {
  it('Recipient offline: kept, delivered once with its seq on the next connection, deleted on ack', async () => {
    const home = await login('home');
    const northwind = await login('northwind');
    await pair(home, northwind);
    northwind.ws.close();
    await waitClosed(northwind).catch(() => undefined);
    const e = envelope('home', 'northwind');
    home.send({ t: 'send', env: e });
    await home.next((f) => f.t === 'routed' && f.id === e.id);
    const back = await login('northwind');
    const d = await back.next((f) => f.t === 'deliver' && f.env.id === e.id);
    back.send({ t: 'ack', seq: d.seq });
    await new Promise((r) => setTimeout(r, 50));
    expect(await sql(`SELECT * FROM outbox WHERE env_id = ?`, e.id)).toEqual([]);
  });

  it('Duplicate after reconnect: re-sent with the same seq; a re-sent envelope id is stored once', async () => {
    const home = await login('home');
    const northwind = await login('northwind');
    await pair(home, northwind);
    northwind.ws.close();
    await waitClosed(northwind).catch(() => undefined);
    const e = envelope('home', 'northwind');
    home.send({ t: 'send', env: e });
    await home.next((f) => f.t === 'routed' && f.id === e.id);
    home.send({ t: 'send', env: e }); // the sender re-sends after its own restart
    await home.next((f) => f.t === 'routed' && f.id === e.id && home.frames.filter((x) => x.t === 'routed' && x.id === e.id).length === 2);
    expect((await sql(`SELECT seq FROM outbox WHERE env_id = ?`, e.id)).length).toBe(1);
    const first = await login('northwind');
    const d1 = await first.next((f) => f.t === 'deliver' && f.env.id === e.id);
    first.ws.close(); // no ack
    await waitClosed(first).catch(() => undefined);
    const again = await login('northwind');
    const d2 = await again.next((f) => f.t === 'deliver' && f.env.id === e.id);
    expect(d2.seq).toBe(d1.seq);
    again.send({ t: 'ack', seq: d2.seq });
  });

  it('Expired undelivered: dropped, and the sender told the envelope id on its next connection', async () => {
    const home = await login('home');
    const northwind = await login('northwind');
    await pair(home, northwind);
    northwind.ws.close();
    await waitClosed(northwind).catch(() => undefined);
    const e = envelope('home', 'northwind');
    home.send({ t: 'send', env: e });
    await home.next((f) => f.t === 'routed' && f.id === e.id);
    home.ws.close();
    await waitClosed(home).catch(() => undefined);
    await sql(`UPDATE outbox SET expires_at = 0 WHERE env_id = ?`, e.id);
    await runDurableObjectAlarm(stub());
    expect(await sql(`SELECT * FROM outbox WHERE env_id = ?`, e.id)).toEqual([]);
    const back = await login('home');
    expect(await back.next((f) => f.t === 'expired')).toEqual({ t: 'expired', id: e.id });
  });

  it('Backlog cap: at 1000 undelivered envelopes, further ones are `rejected: backlog`', async () => {
    await inHub((_i, state) => {
      for (let i = 0; i < 1000; i++) {
        state.storage.sql.exec(
          `INSERT INTO outbox (installation, seq, env_id, sender, size, routed_at, expires_at, env) VALUES ('northwind', ?, ?, ?, 10, 0, ?, '{}')`,
          100_000 + i, `f${String(i).padStart(23, '0')}`, `sender-${i % 10}`, Date.now() + 86_400_000,
        );
      }
    });
    const home = await login('home');
    const northwind = await login('northwind');
    await pair(home, northwind);
    const e = envelope('home', 'northwind');
    home.send({ t: 'send', env: e });
    expect(await home.next((f) => f.t === 'rejected' && f.id === e.id)).toEqual({ t: 'rejected', id: e.id, reason: 'backlog' });
    await sql(`DELETE FROM outbox WHERE installation = 'northwind'`);
  });

  it('Backlog per sender: 200 from one sender fill its share; another sender is still routed', async () => {
    await inHub((_i, state) => {
      for (let i = 0; i < 210; i++) {
        state.storage.sql.exec(
          `INSERT INTO outbox (installation, seq, env_id, sender, size, routed_at, expires_at, env) VALUES ('bluefin', ?, ?, ?, 10, 0, ?, '{}')`,
          200_000 + i, `e${String(i).padStart(23, '0')}`, i < 200 ? 'northwind' : 'kestrel', Date.now() + 86_400_000,
        );
      }
    });
    const home = await login('home');
    const bluefin = await login('bluefin');
    const northwind = await login('northwind');
    await allow(bluefin, ['home', 'northwind']);
    await allow(northwind, ['bluefin']);
    await allow(home, ['bluefin']);
    const full = envelope('northwind', 'bluefin');
    northwind.send({ t: 'send', env: full });
    expect(await northwind.next((f) => f.t === 'rejected' && f.id === full.id)).toEqual({ t: 'rejected', id: full.id, reason: 'backlog' });
    const other = envelope('home', 'bluefin');
    home.send({ t: 'send', env: other });
    expect(await home.next((f) => f.t === 'routed' && f.id === other.id)).toEqual({ t: 'routed', id: other.id });
    await sql(`DELETE FROM outbox WHERE installation = 'bluefin'`);
  });
});

describe('The hub sees routing metadata only', () => {
  it('Stored envelope: ciphertext, the two installations, id, size and times; a field the hub does not know is not stored or forwarded', async () => {
    const home = await login('home');
    const northwind = await login('northwind');
    await pair(home, northwind);
    northwind.ws.close();
    await waitClosed(northwind).catch(() => undefined);
    const e = envelope('home', 'northwind', { note: 'Which orders of caldora failed today?', method: 'ask', task: 'a'.repeat(24) });
    home.send({ t: 'send', env: e });
    await home.next((f) => f.t === 'routed' && f.id === e.id);
    const [row] = await sql(`SELECT * FROM outbox WHERE env_id = ?`, e.id);
    expect(Object.keys(row).sort()).toEqual(['env', 'env_id', 'expires_at', 'installation', 'routed_at', 'sender', 'seq', 'size']);
    const stored = { v: 2, id: e.id, from: 'home', to: 'northwind', eph: e.eph, ct: e.ct, sig: e.sig };
    expect(JSON.parse(row.env)).toEqual(stored);
    expect(row).toMatchObject({ installation: 'northwind', env_id: e.id, sender: 'home', size: JSON.stringify(stored).length });
    expect(row.expires_at - row.routed_at).toBe(7 * 86_400_000);
    for (const hidden of ['Which orders', 'ask', 'a'.repeat(24)]) expect(row.env).not.toContain(hidden);
    await sql(`DELETE FROM outbox WHERE env_id = ?`, e.id);
  });

  it('Hub logs: routed, rejected and expired lines name installations, the envelope id and the size, never an agent, method or task', async () => {
    const lines: Any[] = [];
    const keep = (...a: unknown[]): void => void lines.push(JSON.parse(String(a[0])));
    const spies = [vi.spyOn(console, 'log').mockImplementation(keep), vi.spyOn(console, 'warn').mockImplementation(keep)];
    try {
      const home = await login('home');
      const e = envelope('home', 'kestrel', { method: 'ask', task: 'a'.repeat(24) });
      home.send({ t: 'send', env: e });
      await home.next((f) => f.t === 'rejected' && f.id === e.id);
      // Malformed: a raw agent address in `to`. Nothing of it is logged but the sender and the size.
      home.send({ t: 'send', env: { v: 2, id: 'x', from: 'home', to: 'bluefin/caldora', task: 'secret-task' } });
      await home.next((f) => f.t === 'rejected' && f.id === 'x');
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const rejected = lines.filter((l) => l.event === 'hub.rejected');
    expect(rejected[0]).toMatchObject({ event: 'hub.rejected', from: 'home', to: 'kestrel', reason: 'unknown installation', size: expect.any(Number) });
    expect(rejected[1]).toEqual({ event: 'hub.rejected', from: 'home', size: expect.any(Number), reason: 'malformed' });
    for (const l of lines) for (const k of ['method', 'task', 'agent']) expect(l, JSON.stringify(l)).not.toHaveProperty(k);
    expect(JSON.stringify(lines)).not.toMatch(/caldora|secret-task/);
  });
});

describe('What a warning names', () => {
  it('The operator’s reserved names as the `installation` tag, anyone else’s as `claimed`, a plain field', async () => {
    const lines: Any[] = [];
    const spy = vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void lines.push(JSON.parse(String(a[0]))));
    try {
      const k = await freshKey();
      await login('repl-x', k, { ip: '192.0.2.130' });
      const second = await login('repl-x', k, { ip: '192.0.2.130' });
      await login('home');
      await login('home');
      second.ws.close();
    } finally {
      spy.mockRestore();
    }
    const replaced = lines.filter((l) => l.event === 'hub.replaced');
    expect(replaced).toContainEqual({ event: 'hub.replaced', claimed: 'repl-x' });
    expect(replaced).toContainEqual({ event: 'hub.replaced', installation: 'home' });
    expect(replaced.filter((l) => l.installation === 'repl-x')).toEqual([]);
  });
});

describe('Idle connections cost nothing', () => {
  it('Wake on message: after an eviction, an envelope is routed over the existing connections', async () => {
    const home = await login('home');
    const bluefin = await login('bluefin');
    await pair(home, bluefin);
    home.ws.send('ping'); // answered by the runtime, the object stays asleep
    await home.next((f) => f.raw === 'pong');
    await evictDurableObject(stub(), { webSockets: 'hibernate' });
    home.send({ t: 'send', env: envelope('home', 'bluefin') });
    const d = await bluefin.next((f) => f.t === 'deliver');
    expect(home.closed).toBeUndefined();
    expect(bluefin.closed).toBeUndefined();
    bluefin.send({ t: 'ack', seq: d.seq });
  });
});

describe('Presence', () => {
  it('Peer goes away: those it has a relationship with get a presence event without it', async () => {
    const home = await login('home');
    const northwind = await login('northwind');
    await allow(home, []); // from no edge, so that pairing makes one
    await allow(northwind, []);
    await pair(home, northwind);
    await home.next((f) => f.t === 'presence' && f.online.includes('northwind'));
    const from = home.frames.length;
    northwind.ws.close();
    const p = await home.next((f) => f.t === 'presence' && !f.online.includes('northwind'), 2000, from);
    expect(p.online).not.toContain('home');
  });

  it('One-sided allow list: home allows northwind, northwind does not allow home — home gets no presence frame because of northwind', async () => {
    const northwind = await login('northwind');
    await allow(northwind, []); // first: an earlier test left it allowing home
    const home = await login('home');
    const from = home.frames.length;
    await allow(home, ['northwind']);
    northwind.ws.close();
    await waitClosed(northwind).catch(() => undefined);
    const again = await login('northwind');
    await allow(again, []);
    again.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(home.frames.slice(from).filter((f) => f.t === 'presence')).toEqual([]);
    await allow(home, []);
  });

  it('No side channel: an installation that allows nobody hears nothing, however often another lists it and reconnects', async () => {
    const p = await login('probe-p', await freshKey(), { ip: '192.0.2.101' });
    await allow(p, []);
    const from = p.frames.length;
    const kx = await freshKey();
    const x = await login('probe-x', kx, { ip: '192.0.2.102' });
    await allow(x, ['probe-p']);
    x.ws.close();
    await waitClosed(x).catch(() => undefined);
    const x2 = await login('probe-x', kx, { ip: '192.0.2.102' });
    await allow(x2, []);
    await allow(x2, ['probe-p']);
    await new Promise((r) => setTimeout(r, 50));
    expect(p.frames.slice(from)).toEqual([]);
    p.ws.close();
    x2.ws.close();
  });

  it('Nothing about strangers: a newly named installation’s hello names no other installation', async () => {
    const c = await login('quillon-n', await freshKey(), { ip: '198.51.100.6' });
    const hello = c.frames.find((f) => f.t === 'hello')!;
    expect(hello).toMatchObject({ online: [], removed: [] });
    expect(hello).not.toHaveProperty('enrolled');
    c.ws.close();
  });
});

describe('Alignment with the configuration', () => {
  it('Reservation dropped: the name stays bound to the key that last used it — a stranger gets `name taken`, closed registration keeps it working', async () => {
    const home = await login('home');
    expect(await sql(`SELECT key FROM names WHERE name = 'home'`)).toEqual([{ key: keyOf('home').x }]);
    const raw = JSON.parse((env as Any).HUB_CONFIG);
    delete raw.reserved.home;
    await withConfig(raw, async () => {
      await inHub((instance) => instance.alignWithConfig(parseHubConfig(JSON.stringify(raw))));
      expect(await sql(`SELECT key FROM names WHERE name = 'home'`)).toEqual([{ key: keyOf('home').x }]);
      const thief = await login('home', await freshKey(), { ip: '192.0.2.77' });
      expect(await waitClosed(thief)).toEqual({ code: 4003, reason: 'name taken' });
      expect(home.closed, 'the holder is not replaced').toBeUndefined();
      const again = await login('home');
      expect(again.frames.find(hello)).toBeDefined();
    });
    await withConfig({ ...raw, registration: 'closed' }, async () => {
      const own = await login('home');
      expect(own.frames.find(hello), 'closed claims nothing new; a bound name keeps working').toBeDefined();
      const newcomer = await login('kestrel-c', await freshKey(), { ip: '192.0.2.78' });
      expect(await waitClosed(newcomer)).toEqual({ code: 4003, reason: 'closed' });
    });
  });

  it('Revoked while offline: tombstoned, its outbox and allow list dropped, reported to those who allow it — now and when they next connect', async () => {
    const home = await login('home');
    const northwind = await login('northwind');
    await pair(home, northwind);
    northwind.ws.close();
    await waitClosed(northwind).catch(() => undefined);
    const e = envelope('home', 'northwind');
    home.send({ t: 'send', env: e });
    await home.next((f) => f.t === 'routed' && f.id === e.id);
    const from = home.frames.length;
    await inHub((instance) => instance.alignWithConfig({ ...config(), reserved: { ...config().reserved, northwind: null } }));
    expect(await sql(`SELECT name, reason FROM removed WHERE name = 'northwind'`)).toEqual([{ name: 'northwind', reason: 'revoked' }]);
    expect(await sql(`SELECT * FROM outbox WHERE installation = 'northwind'`)).toEqual([]);
    expect(await sql(`SELECT * FROM names WHERE name = 'northwind'`)).toEqual([]);
    expect(await storedAllow('northwind')).toEqual([]);
    await home.next((f) => f.t === 'presence' && f.removed?.some((r: Any) => r.installation === 'northwind'), 2000, from);
    const later = await login('home');
    expect(later.frames.find(hello)?.removed).toMatchObject([{ installation: 'northwind' }]);
    // The test configuration reserves it for its key again: admitted, the tombstone lifted.
    const back = await login('northwind');
    expect(back.frames.find(hello)).toBeDefined();
    expect(await sql(`SELECT * FROM removed WHERE name = 'northwind'`)).toEqual([]);
  });

  it('Revoked with an empty outbox: a claimed name reserved for nobody is still tombstoned and reported', async () => {
    const q = await login('quillon-r', await freshKey(), { ip: '192.0.2.80' });
    const bluefin = await login('bluefin');
    await allow(bluefin, ['quillon-r']);
    q.ws.close();
    await waitClosed(q).catch(() => undefined);
    const from = bluefin.frames.length;
    await inHub((instance) => instance.alignWithConfig({ ...config(), reserved: { ...config().reserved, 'quillon-r': null } }));
    expect(await sql(`SELECT reason FROM removed WHERE name = 'quillon-r'`)).toEqual([{ reason: 'revoked' }]);
    await bluefin.next((f) => f.t === 'presence' && f.removed?.some((r: Any) => r.installation === 'quillon-r'), 2000, from);
    await allow(bluefin, []);
  });

  it('Reserved for other keys: a claimed name the operator reserves for another key is revoked, and that key takes it', async () => {
    const k1 = await freshKey();
    const k2 = await freshKey();
    const c = await login('kestrel-k', k1, { ip: '192.0.2.81' });
    expect(c.frames.find(hello)).toBeDefined();
    const raw = JSON.parse((env as Any).HUB_CONFIG);
    raw.reserved['kestrel-k'] = { sign: [{ key: k2.x }] };
    await withConfig(raw, async () => {
      await inHub((instance) => instance.alignWithConfig(parseHubConfig(JSON.stringify(raw))));
      expect(await waitClosed(c)).toEqual({ code: 4003, reason: 'removed' });
      expect(await sql(`SELECT reason FROM removed WHERE name = 'kestrel-k'`)).toEqual([{ reason: 'revoked' }]);
      const owner = await login('kestrel-k', k2);
      expect(owner.frames.find(hello)).toBeDefined();
      expect(await sql(`SELECT key FROM names WHERE name = 'kestrel-k'`)).toEqual([{ key: k2.x }]);
      expect(await sql(`SELECT * FROM removed WHERE name = 'kestrel-k'`)).toEqual([]);
      owner.ws.close();
    });
  });

  it('A rotation past its notAfter: a live connection with the expired key is disconnected `reserved`; the name and its binding stay', async () => {
    const b = await login('bluefin');
    const rotated = { ...config(), reserved: { ...config().reserved, bluefin: [{ key: keyOf('bluefin').x, notAfter: '2020-01-01T00:00:00Z' }, { key: keyOf('rotated').x }] } };
    await inHub((instance) => instance.alignWithConfig(rotated));
    expect(await waitClosed(b)).toEqual({ code: 4003, reason: 'reserved' });
    expect(await sql(`SELECT * FROM removed WHERE name = 'bluefin'`)).toEqual([]);
    expect(await sql(`SELECT key FROM names WHERE name = 'bluefin'`)).toEqual([{ key: keyOf('bluefin').x }]);
  });
});

describe('Allow lists are cheap to send', () => {
  it('Throttled: the 11th list in 10 minutes closes the connection (`allow throttled`), never dropped silently; the next connection has a fresh budget', async () => {
    const k = await freshKey();
    const c = await login('allow-t', k, { ip: '192.0.2.110' });
    for (let i = 0; i < 10; i++) await allow(c, i % 2 ? ['home'] : []);
    c.send({ t: 'allow', installations: ['bluefin'] });
    expect(await waitClosed(c)).toEqual({ code: 4003, reason: 'allow throttled' });
    expect(await storedAllow('allow-t')).toEqual(['home']);
    const again = await login('allow-t', k, { ip: '192.0.2.110' });
    await allow(again, ['bluefin']); // what the bot does after reconnecting: its list, once
    expect(await storedAllow('allow-t')).toEqual(['bluefin']);
    again.ws.close();
  });

  it('Capped at allowMax: the capped list is stored, and nobody beyond the cap is told anything', async () => {
    const raw = { ...JSON.parse((env as Any).HUB_CONFIG), limits: { allowMax: 2 } };
    await withConfig(raw, async () => {
      const x = await login('cap-x', await freshKey(), { ip: '192.0.2.111' });
      const y = await login('cap-y', await freshKey(), { ip: '192.0.2.112' });
      await allow(y, ['cap-x']);
      const from = y.frames.length;
      x.send({ t: 'allow', installations: ['cap-a', 'cap-b', 'cap-y'] });
      const t0 = Date.now();
      while (JSON.stringify(await storedAllow('cap-x')) !== JSON.stringify(['cap-a', 'cap-b'])) {
        if (Date.now() - t0 > 2000) throw new Error('not stored');
        await new Promise((r) => setTimeout(r, 5));
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(y.frames.slice(from).filter((f) => f.t === 'presence')).toEqual([]);
      x.ws.close();
      y.ws.close();
    });
  });
});

describe('Health', () => {
  it('/health is ok with a configuration that admits, and fails (503) with one that admits nobody', async () => {
    const worker = (await import('../src/index.js')).default as Any;
    const ctx = createExecutionContext();
    const status = async (cfg?: string): Promise<number> =>
      (await worker.fetch(new Request('https://hub.example/health'), cfg === undefined ? env : { ...(env as Any), HUB_CONFIG: cfg }, ctx)).status;
    expect(await status()).toBe(200);
    expect(await status(JSON.stringify({ installations: { home: { sign: [{ key: keyOf('home').x }] } } }))).toBe(503);
    expect(await status(JSON.stringify({ registraton: 'closed' }))).toBe(503);
    await waitOnExecutionContext(ctx);
  });

  it('Unknown keys are refused at every level, and registration stays open by default', () => {
    expect(() => parseHubConfig(JSON.stringify({ registraton: 'closed' }))).toThrow(/unknown key "registraton" in the configuration/);
    expect(() => parseHubConfig(JSON.stringify({ reserved: { home: { sign: [{ key: keyOf('home').x }], note: 1 } } }))).toThrow(/unknown key "note" in reserved\.home/);
    expect(() => parseHubConfig(JSON.stringify({ reserved: { home: { sign: [{ key: keyOf('home').x, until: 'x' }] } } }))).toThrow(/unknown key "until" in reserved\.home\.sign/);
    expect(() => parseHubConfig(JSON.stringify({ limits: { idledays: 3 } }))).toThrow(/unknown key "idledays" in limits/);
    expect(() => parseHubConfig(JSON.stringify({ reserved: { home: { sign: [{ key: keyOf('home').x.slice(0, 42) + 'B' }] } } }))).toThrow(/bad key entry/);
    expect(parseHubConfig(JSON.stringify({})).registration).toBe('open');
  });
});

describe('Storage', () => {
  it('the schema is versioned; a version-1 store migrates through version 2, its rows dropped', async () => {
    await login('home');
    expect(await sql(`SELECT v FROM meta WHERE k = 'schema_version'`)).toEqual([{ v: '3' }]);
    const migrated = await inHub((instance, state) => {
      const q = state.storage.sql;
      q.exec(`UPDATE meta SET v = '1' WHERE k = 'schema_version'`);
      q.exec(`DROP TABLE outbox`);
      q.exec(`CREATE TABLE outbox (installation TEXT NOT NULL, seq INTEGER NOT NULL, env_id TEXT NOT NULL, sender TEXT NOT NULL,
        to_addr TEXT NOT NULL, method TEXT NOT NULL, task TEXT NOT NULL, size INTEGER NOT NULL, routed_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL, env TEXT NOT NULL, PRIMARY KEY (installation, seq))`);
      q.exec(`INSERT INTO outbox VALUES ('bluefin', 1, 'x', 'home', 'bluefin/caldora', 'ask', 't', 1, 0, 0, '{}')`);
      q.exec(`CREATE TABLE enrolled (installation TEXT PRIMARY KEY)`);
      return instance.store.migrate();
    });
    expect(migrated).toEqual({ from: 1, to: 3 });
    expect(await sql(`SELECT * FROM outbox`)).toEqual([]);
    expect((await sql(`PRAGMA table_info(outbox)`)).map((c: Any) => c.name)).not.toContain('method');
    expect(await sql(`SELECT name FROM sqlite_master WHERE name = 'enrolled'`)).toEqual([]);
  });
});

// ── OpenSpec `node-login`: listings (tasks 2.1, 2.2) ──────────────────────────────────────────────
// The nodes keep their names and keys across these tests (the storage does), and each test sets the listings
// it relies on. An organisation id is block 2's shape, an unpadded base64url SHA-256; the text hashed is made up.
const orgIdOf = async (text: string): Promise<string> => bytesToB64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
const BLUEFIN = orgIdOf('coach-aven-org/1\nbluefin\nhttps://id.bluefin.example\naven-nodes');
const HARBOR = orgIdOf('coach-aven-org/1\nharbor\nhttps://id.bluefin.example\naven-nodes'); // the same provider and client
const LIED = orgIdOf('coach-aven-org/1\nbluefin\nhttps://id.eve.example\naven-nodes'); // what a lying directory gave
const boxKey = (): string => bytesToB64u(crypto.getRandomValues(new Uint8Array(32)));
const NODES = ['server', 'vm', 'laptop', 'stray'] as const;
type NodeName = (typeof NODES)[number];
const nodeKeys: Record<NodeName, Promise<TestKey>> = { server: freshKey(), vm: freshKey(), laptop: freshKey(), stray: freshKey() };
const boxes: Record<NodeName, string> = { server: boxKey(), vm: boxKey(), laptop: boxKey(), stray: boxKey() };
/** One of the four nodes, connected under its own key (each claimed from its own address). */
const node = async (name: NodeName): Promise<Client> => login(name, await nodeKeys[name], { ip: `192.0.2.${200 + NODES.indexOf(name)}` });
const storedListings = async (name: string): Promise<string[]> => (await sql(`SELECT org FROM listings WHERE name = ? ORDER BY org`, name)).map((r: Any) => r.org);
/** Send a node's listing and wait until the hub stored it (`stored`: what it keeps, when a limit refuses some). */
async function list(c: Client, orgs: string[], stored: string[] = orgs): Promise<void> {
  c.send({ t: 'listing', orgs, box: boxes[c.name as NodeName] ?? boxKey() });
  const want = JSON.stringify([...new Set(stored)].sort());
  const t0 = Date.now();
  while (JSON.stringify(await storedListings(c.name!)) !== want) {
    if (Date.now() - t0 > 2000) throw new Error(`listings of ${c.name} not stored as ${want}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
/** The four nodes listed nowhere, and those named connected afresh, to start a test from. */
async function unlisted(...names: NodeName[]): Promise<Client[]> {
  await sql(`DELETE FROM listings WHERE name IN (${NODES.map(() => '?').join(', ')})`, ...NODES);
  const cs: Client[] = [];
  for (const name of names) cs.push(await node(name));
  return cs;
}
const listedFrames = (c: Client, from = 0): Any[] => c.frames.slice(from).filter((f) => f.t === 'listed');
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

describe('A node lists itself for each organisation it holds', () => {
  it('A second node: `server` is listed and `vm` lists itself there — each receives a list naming both, with its keys and its time', async () => {
    const [server, vm] = await unlisted('server', 'vm');
    const bluefin = await BLUEFIN;
    let fromServer = server.frames.length;
    await list(server, [bluefin]);
    expect((await server.next((f) => f.t === 'listed', 2000, fromServer)).nodes.map((n: Any) => n.name), 'at once, to itself').toEqual(['server']);
    fromServer = server.frames.length;
    const fromVm = vm.frames.length;
    await list(vm, [bluefin]);
    const toVm = await vm.next((f) => f.t === 'listed', 2000, fromVm);
    const toServer = await server.next((f) => f.t === 'listed', 2000, fromServer);
    expect(toServer).toEqual(toVm);
    expect(toVm).toEqual({
      t: 'listed',
      org: bluefin,
      nodes: [
        { name: 'server', sign: (await nodeKeys.server).x, box: boxes.server, since: expect.any(String) },
        { name: 'vm', sign: (await nodeKeys.vm).x, box: boxes.vm, since: expect.any(String) },
      ],
    });
    expect(Date.parse(toVm.nodes[0].since)).toBeLessThanOrEqual(Date.parse(toVm.nodes[1].since));
    // Connecting again and listing the same set: the node gets its list again — its listing with the time it was
    // first made, not remade — and nobody else hears anything.
    const back = await node('vm');
    const fromAgain = server.frames.length;
    await list(back, [bluefin]);
    const again = await back.next((f) => f.t === 'listed');
    expect(again.nodes).toEqual(toVm.nodes);
    expect(again.nodes[1].since).toBe(toVm.nodes[1].since);
    await settle();
    expect(listedFrames(server, fromAgain)).toEqual([]);
  });

  it('A listing outlives its node’s connection: `vm` goes offline, `laptop` lists itself, and the list still names `vm` with the time it was first listed', async () => {
    const [server, vm, laptop] = await unlisted('server', 'vm', 'laptop');
    const bluefin = await BLUEFIN;
    await list(server, [bluefin]);
    const fromVm = vm.frames.length;
    await list(vm, [bluefin]);
    const first = (await vm.next((f) => f.t === 'listed', 2000, fromVm)).nodes.find((n: Any) => n.name === 'vm');
    vm.ws.close();
    await waitClosed(vm).catch(() => undefined);
    const fromLaptop = laptop.frames.length;
    await list(laptop, [bluefin]);
    const toLaptop = await laptop.next((f) => f.t === 'listed', 2000, fromLaptop);
    expect(toLaptop.nodes.map((n: Any) => n.name)).toEqual(['server', 'vm', 'laptop']);
    expect(toLaptop.nodes[1]).toEqual(first);
    expect(await storedListings('vm')).toEqual([bluefin]);
  });

  it('On every change, a key included: a reserved name back with another key of its reservation — the nodes listed beside it get the list with its new `sign`, and it keeps its listings', async () => {
    const [k1, k2] = [await freshKey(), await freshKey()];
    const raw = JSON.parse((env as Any).HUB_CONFIG);
    raw.reserved['rotor'] = { sign: [{ key: k1.x }, { key: k2.x }] };
    await withConfig(raw, async () => {
      const [server] = await unlisted('server');
      const bluefin = await BLUEFIN;
      const before = await login('rotor', k1);
      await list(server, [bluefin]);
      await list(before, [bluefin]);
      const [{ since }] = await sql(`SELECT since FROM listings WHERE org = ? AND name = 'rotor'`, bluefin);
      const fromServer = server.frames.length;
      const after = await login('rotor', k2); // the operator's rotation: the binding moves to the second key
      const f = await server.next((x) => x.t === 'listed', 2000, fromServer);
      expect(f.nodes.find((n: Any) => n.name === 'rotor')).toEqual({ name: 'rotor', sign: k2.x, box: expect.any(String), since: new Date(since).toISOString() });
      expect((await after.next((x) => x.t === 'listed')).nodes.find((n: Any) => n.name === 'rotor').sign, 'and to itself, after its hello').toBe(k2.x);
      expect(after.frames.findIndex(hello)).toBeLessThan(after.frames.findIndex((x) => x.t === 'listed'));
      expect(await storedListings('rotor')).toEqual([bluefin]);
      // The same key again changes no list: nobody hears anything.
      const fromAgain = server.frames.length;
      await login('rotor', k2);
      await settle();
      expect(listedFrames(server, fromAgain)).toEqual([]);
      await sql(`DELETE FROM listings WHERE name = 'rotor'`);
    });
  });

  it('A stranger: an installation that is not listed under the id receives no list that names `server` or `vm`', async () => {
    const [server, vm, stray] = await unlisted('server', 'vm', 'stray');
    const from = stray.frames.length;
    await list(server, [await BLUEFIN]);
    await list(vm, [await BLUEFIN]);
    await list(server, [await BLUEFIN, await HARBOR]);
    await settle();
    expect(listedFrames(stray, from)).toEqual([]);
    expect(JSON.stringify(stray.frames)).not.toMatch(/"(server|vm)"/);
  });

  it('Two organisations at one provider: `server` under Bluefin’s id and `stray` under Harbor’s are not listed to each other', async () => {
    const [server, stray] = await unlisted('server', 'stray');
    const [bluefin, harbor] = [await BLUEFIN, await HARBOR];
    expect(bluefin).not.toBe(harbor);
    const [fromServer, fromStray] = [server.frames.length, stray.frames.length];
    await list(server, [bluefin]);
    await list(stray, [harbor]);
    await settle();
    expect(listedFrames(server, fromServer).map((f) => [f.org, f.nodes.map((n: Any) => n.name)])).toEqual([[bluefin, ['server']]]);
    expect(listedFrames(stray, fromStray).map((f) => [f.org, f.nodes.map((n: Any) => n.name)])).toEqual([[harbor, ['stray']]]);
  });

  it('A newcomer a lying directory misled: `vm` is listed under its entry’s id, and neither `server` nor `laptop` is listed to it, nor it to them', async () => {
    const [server, laptop, vm] = await unlisted('server', 'laptop', 'vm');
    const [bluefin, lied] = [await BLUEFIN, await LIED];
    await list(server, [bluefin]);
    await list(laptop, [bluefin]);
    const [fromServer, fromLaptop, fromVm] = [server.frames.length, laptop.frames.length, vm.frames.length];
    await list(vm, [lied]);
    await settle();
    expect(listedFrames(vm, fromVm)).toEqual([{ t: 'listed', org: lied, nodes: [expect.objectContaining({ name: 'vm' })] }]);
    expect(listedFrames(server, fromServer)).toEqual([]);
    expect(listedFrames(laptop, fromLaptop)).toEqual([]);
  });

  it('What the hub keeps: names, organisation ids, public keys and times — no proof, person, group or ask', async () => {
    const [server, vm] = await unlisted('server', 'vm');
    const bluefin = await BLUEFIN;
    await list(server, [bluefin]);
    await list(vm, [bluefin]);
    expect((await sql(`PRAGMA table_info(listings)`)).map((c: Any) => c.name)).toEqual(['org', 'name', 'box', 'since']);
    const rows = await sql(`SELECT * FROM listings WHERE org = ? ORDER BY name`, bluefin);
    expect(rows).toEqual([
      { org: bluefin, name: 'server', box: boxes.server, since: expect.any(Number) },
      { org: bluefin, name: 'vm', box: boxes.vm, since: expect.any(Number) },
    ]);
    // The signing key is the name's own, kept once, in `names`.
    expect(await sql(`SELECT name, key FROM names WHERE name IN ('server', 'vm') ORDER BY name`)).toEqual([
      { name: 'server', key: (await nodeKeys.server).x },
      { name: 'vm', key: (await nodeKeys.vm).x },
    ]);
  });

  it('A withdrawal: an empty set withdraws every listing, and the nodes listed beside it get their list without it', async () => {
    const [server, vm] = await unlisted('server', 'vm');
    const bluefin = await BLUEFIN;
    await list(server, [bluefin]);
    await list(vm, [bluefin]);
    const [fromServer, fromVm] = [server.frames.length, vm.frames.length];
    await list(vm, []);
    expect((await server.next((f) => f.t === 'listed', 2000, fromServer)).nodes.map((n: Any) => n.name)).toEqual(['server']);
    await settle();
    expect(listedFrames(vm, fromVm), 'a node listed nowhere hears nothing').toEqual([]);
    expect(await storedListings('vm')).toEqual([]);
  });

  it('A new box key: the listing keeps its time, and the nodes listed there get the new key', async () => {
    const [server, vm] = await unlisted('server', 'vm');
    const bluefin = await BLUEFIN;
    await list(server, [bluefin]);
    await list(vm, [bluefin]);
    const [before] = await sql(`SELECT since FROM listings WHERE org = ? AND name = 'vm'`, bluefin);
    const fromServer = server.frames.length;
    const rotated = boxKey();
    vm.send({ t: 'listing', orgs: [bluefin], box: rotated });
    const f = await server.next((x) => x.t === 'listed', 2000, fromServer);
    expect(f.nodes.find((n: Any) => n.name === 'vm').box).toBe(rotated);
    expect(await sql(`SELECT since FROM listings WHERE org = ? AND name = 'vm'`, bluefin)).toEqual([before]);
    await list(vm, [bluefin]); // back to its key for the other tests
  });

  it('A node in no organisation, an old client among them: it never lists itself, so its frames are unchanged — no `listed`, whatever the others list', async () => {
    const home = await login('home');
    const hello = home.frames.find((f) => f.t === 'hello')!;
    expect(Object.keys(hello).sort()).toEqual(['now', 'online', 'removed', 't']);
    const from = home.frames.length;
    const [server, vm] = await unlisted('server', 'vm');
    await list(server, [await BLUEFIN]);
    await list(vm, [await BLUEFIN, await HARBOR]);
    await list(vm, []);
    await settle();
    expect(home.frames.slice(from)).toEqual([]);
  });

  it('Limits: at most 16 listings per name, the oldest kept — a newer listing is refused, never an older one dropped', async () => {
    const [laptop] = await unlisted('laptop');
    const ids = (await Promise.all(Array.from({ length: 20 }, (_, i) => orgIdOf(`limit ${i}`)))).sort();
    await list(laptop, ids, ids.slice(0, 16));
    await list(laptop, ids, ids.slice(0, 16)); // the 16 it holds stay; the four new ones are refused again
    // One withdrawn, two new: the first new one (in the set's order) takes the free place, the second is refused.
    const next = [...ids.slice(1, 16), ids[17]!, ids[18]!];
    await list(laptop, next, [...ids.slice(1, 16), ids[17]!]);
    await list(laptop, []);
  });

  it('Limits: at most 1000 names per organisation id, the oldest kept — a newcomer beyond them is not listed and hears nothing', async () => {
    const full = await orgIdOf('a full organisation');
    await inHub((_i, state) => {
      for (let i = 0; i < 1000; i++) state.storage.sql.exec(`INSERT INTO listings (org, name, box, since) VALUES (?, ?, ?, ?)`, full, `filler-${i}`, boxes.stray, i);
    });
    const [laptop] = await unlisted('laptop');
    const from = laptop.frames.length;
    await list(laptop, [full, await BLUEFIN], [await BLUEFIN]);
    await settle();
    expect(listedFrames(laptop, from).map((f) => f.org)).toEqual([await BLUEFIN]);
    expect((await sql(`SELECT COUNT(*) AS c FROM listings WHERE org = ?`, full))[0].c).toBe(1000);
    await sql(`DELETE FROM listings WHERE org = ?`, full);
    await list(laptop, []);
  });

  it('Removal: a removed name’s listings go with it, and the nodes listed beside it get their list without it', async () => {
    const [server] = await unlisted('server');
    const bluefin = await BLUEFIN;
    await list(server, [bluefin]);
    const gone = await login('vm-gone', await freshKey(), { ip: '192.0.2.210' });
    await list(gone, [bluefin, await HARBOR]);
    const fromServer = server.frames.length;
    await inHub((instance) => instance.alignWithConfig({ ...config(), reserved: { ...config().reserved, 'vm-gone': null } }));
    expect(await waitClosed(gone)).toEqual({ code: 4003, reason: 'removed' });
    expect((await server.next((f) => f.t === 'listed', 2000, fromServer)).nodes.map((n: Any) => n.name)).toEqual(['server']);
    expect(await storedListings('vm-gone')).toEqual([]);
  });

  it('Removal by release: a name silent for the idle days, and a name whose key moved to a reserved name — their listings go, and the nodes listed beside them get their list without them', async () => {
    const [server] = await unlisted('server');
    const bluefin = await BLUEFIN;
    await list(server, [bluefin]);
    // Idle: released by the alarm.
    const idle = await login('vm-idle', await freshKey(), { ip: '192.0.2.213' });
    await list(idle, [bluefin]);
    idle.ws.close();
    await waitClosed(idle).catch(() => undefined);
    await sql(`UPDATE names SET last_seen = ? WHERE name = 'vm-idle'`, Date.now() - 181 * 86_400_000);
    let fromServer = server.frames.length;
    await runDurableObjectAlarm(stub());
    expect(await sql(`SELECT reason FROM removed WHERE name = 'vm-idle'`)).toEqual([{ reason: 'released' }]);
    expect((await server.next((f) => f.t === 'listed', 2000, fromServer)).nodes.map((n: Any) => n.name)).toEqual(['server']);
    expect(await storedListings('vm-idle')).toEqual([]);
    // Moved: the key that held `vm-moved` authenticates for a name the operator reserved for it.
    const k = await freshKey();
    const moved = await login('vm-moved', k, { ip: '192.0.2.214' });
    await list(moved, [bluefin]);
    const raw = JSON.parse((env as Any).HUB_CONFIG);
    raw.reserved['vm-reserved'] = { sign: [{ key: k.x }] };
    await withConfig(raw, async () => {
      fromServer = server.frames.length;
      await login('vm-reserved', k);
      expect(await waitClosed(moved)).toEqual({ code: 4003, reason: 'removed' });
      expect((await server.next((f) => f.t === 'listed', 2000, fromServer)).nodes.map((n: Any) => n.name)).toEqual(['server']);
      expect(await storedListings('vm-moved')).toEqual([]);
      expect(await storedListings('vm-reserved'), 'the reserved name starts listed nowhere').toEqual([]);
    });
  });

  it('A name bound afresh starts with no listings: rows an earlier hub release left under a name it removed are not the next holder’s', async () => {
    const [server] = await unlisted('server');
    const bluefin = await BLUEFIN;
    await list(server, [bluefin]);
    // What a rolled-back release leaves: listing rows under names that no longer exist.
    for (const name of ['reborn', 'reborn-r']) await sql(`INSERT INTO listings (org, name, box, since) VALUES (?, ?, ?, 1)`, bluefin, name, boxes.stray);
    const claimed = await login('reborn', await freshKey(), { ip: '192.0.2.215' });
    expect(claimed.frames.find(hello)).toBeDefined();
    expect(await storedListings('reborn')).toEqual([]);
    const k = await freshKey();
    const raw = JSON.parse((env as Any).HUB_CONFIG);
    raw.reserved['reborn-r'] = { sign: [{ key: k.x }] };
    await withConfig(raw, async () => {
      const bound = await login('reborn-r', k);
      expect(bound.frames.find(hello)).toBeDefined();
      expect(await storedListings('reborn-r')).toEqual([]);
    });
    const fromServer = server.frames.length;
    await list(server, []);
    await list(server, [bluefin]);
    expect((await server.next((f) => f.t === 'listed', 2000, fromServer)).nodes.map((n: Any) => n.name)).toEqual(['server']);
  });

  it('A `listing` before authentication closes the socket (`not authenticated`); a malformed one on an authenticated socket is ignored, as any frame the hub does not know', async () => {
    const [vm] = await unlisted('vm');
    const bluefin = await BLUEFIN;
    const eager = await connect({ as: 'vm', ip: '192.0.2.201' });
    await eager.next((f) => f.t === 'challenge');
    eager.send({ t: 'listing', orgs: [bluefin], box: boxes.vm });
    expect(await waitClosed(eager)).toEqual({ code: 4003, reason: 'not authenticated' });
    expect(await storedListings('vm')).toEqual([]);
    const from = vm.frames.length;
    for (const bad of [{ orgs: ['bluefin'], box: boxes.vm }, { orgs: [bluefin] }, { orgs: bluefin, box: boxes.vm }, { orgs: [bluefin], box: 'short' }]) vm.send({ t: 'listing', ...bad });
    await settle();
    expect(vm.closed).toBeUndefined();
    expect(vm.frames.slice(from)).toEqual([]);
    expect(await storedListings('vm')).toEqual([]);
    await list(vm, [bluefin]); // the connection is still the node's
    await list(vm, []);
  });

  it('A frame naming thousands of ids costs no query past the name’s 16: the per-name limit is checked first', async () => {
    const box = boxes.stray;
    const r = await inHub((_i, state) => {
      let statements = 0;
      const counting = { exec: (q: string, ...a: unknown[]) => (statements++, state.storage.sql.exec(q, ...a)) };
      const store = new HubStore(counting as Any);
      const ids = Array.from({ length: 2000 }, (_, i) => `flood-id-${i}`);
      const { changed, refused } = store.setListings('flood-l', ids, box, 1);
      state.storage.sql.exec(`DELETE FROM listings WHERE name = 'flood-l'`);
      return { statements, changed: changed.length, refused: refused.length };
    });
    expect(r).toMatchObject({ changed: LISTINGS_PER_NAME, refused: 2000 - LISTINGS_PER_NAME });
    // One read of the name's listings, then a count and an insert for each of the 16 it takes.
    expect(r.statements).toBe(1 + 2 * LISTINGS_PER_NAME);
  });

  it('Under the `allow` throttle, with a budget of its own: ten allow lists and a listing leave the connection open; the eleventh listing in 10 minutes closes it', async () => {
    const c = await login('laptop-t', await freshKey(), { ip: '192.0.2.211' });
    const bluefin = await BLUEFIN;
    for (let i = 0; i < 10; i++) await allow(c, i % 2 ? [] : ['home']);
    await list(c, [bluefin]); // the eleventh list of the window, the first listing
    await settle();
    expect(c.closed, 'a member re-sending its allow list as nodes come and go is not closed for its listing').toBeUndefined();
    for (let i = 1; i < 10; i++) await list(c, i % 2 ? [] : [bluefin]);
    expect(c.closed).toBeUndefined();
    c.send({ t: 'listing', orgs: [await HARBOR], box: boxKey() });
    expect(await waitClosed(c)).toEqual({ code: 4003, reason: 'allow throttled' });
    expect(await storedListings('laptop-t')).toEqual([]);
  });
});

describe('Presence, with listings', () => {
  it('Listed under one organisation id: `vm` learns the name `server` from the hub’s list, and an installation not listed there learns neither name', async () => {
    const [server, vm, stray] = await unlisted('server', 'vm', 'stray');
    const fromStray = stray.frames.length;
    await list(server, [await BLUEFIN]);
    const fromVm = vm.frames.length;
    await list(vm, [await BLUEFIN]);
    expect((await vm.next((f) => f.t === 'listed', 2000, fromVm)).nodes.map((n: Any) => n.name)).toContain('server');
    await settle();
    expect(JSON.stringify(stray.frames.slice(fromStray))).not.toMatch(/server|"vm"/);
    // Being listed routes nothing: the hub's routing and presence stay with the allow lists.
    await allow(vm, []);
    const e = envelope('server', 'vm');
    server.send({ t: 'send', env: e });
    expect(await server.next((f) => f.t === 'rejected' && f.id === e.id)).toEqual({ t: 'rejected', id: e.id, reason: 'unknown installation' });
    for (const c of [server, vm]) await list(c, []);
  });
});

describe('Storage, with listings', () => {
  it('a store at version 2 migrates to version 3: it gains the listings table and keeps its names, outboxes and allow lists', async () => {
    await login('home');
    // A version-2 store's other rows, under a name no other test uses.
    await sql(`INSERT INTO outbox (installation, seq, env_id, sender, size, routed_at, expires_at, env) VALUES ('kestrel-m', 1, 'e-m', 'home', 2, 0, ?, '{}')`, Date.now() + 86_400_000);
    await sql(`INSERT INTO allow (installation, peer) VALUES ('kestrel-m', 'home')`);
    const kept = async (): Promise<Any[]> => [await sql(`SELECT name, key FROM names ORDER BY name`), await sql(`SELECT * FROM outbox WHERE installation = 'kestrel-m'`), await sql(`SELECT * FROM allow WHERE installation = 'kestrel-m'`)];
    const before = await kept();
    expect(before[1]).toHaveLength(1);
    const migrated = await inHub((instance, state) => {
      state.storage.sql.exec(`UPDATE meta SET v = '2' WHERE k = 'schema_version'`);
      state.storage.sql.exec(`DROP TABLE listings`);
      return instance.store.migrate();
    });
    expect(migrated).toEqual({ from: 2, to: 3 });
    expect(await sql(`SELECT v FROM meta WHERE k = 'schema_version'`)).toEqual([{ v: '3' }]);
    expect((await sql(`PRAGMA table_info(listings)`)).map((c: Any) => c.name)).toEqual(['org', 'name', 'box', 'since']);
    expect(await kept()).toEqual(before);
    expect(await inHub((instance) => instance.store.migrate()), 'nothing to run at the current version').toBeUndefined();
    await sql(`DELETE FROM outbox WHERE installation = 'kestrel-m'`);
    await sql(`DELETE FROM allow WHERE installation = 'kestrel-m'`);
  });
});

// ── OpenSpec `organisation-membership`: the hub's directory (tasks 4.1, 4.2) ───────────────────────
const ENTRY = { name: 'bluefin', issuer: 'https://id.bluefin.example', clientId: 'aven-nodes', operators: 'aven-operators' };
const withOrgs = (orgs: Any): string => JSON.stringify({ ...JSON.parse((env as Any).HUB_CONFIG), orgs });
/** A request to the Worker itself, with the configuration `cfg` (default: the test one) and no object unless `object`. */
async function worker(path: string, o: { cfg?: string; method?: string; object?: boolean } = {}): Promise<Response> {
  const w = (await import('../src/index.js')).default as Any;
  const ctx = createExecutionContext();
  // Without the object's binding: a request that woke the object would throw instead of answering.
  const e = { ...(env as Any), ...(o.cfg !== undefined ? { HUB_CONFIG: o.cfg } : {}), ...(o.object ? {} : { HUB: undefined }) };
  const res = await w.fetch(new Request(`https://hub.example${path}`, { method: o.method ?? 'GET' }), e, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe('The hub’s directory serves the entries its operator wrote', () => {
  it('Every existing configuration parses as before: no `orgs` key, nothing new in what it parses to', () => {
    const base = JSON.parse((env as Any).HUB_CONFIG);
    for (const raw of [base, { ...base, registration: 'closed' }, { ...base, limits: { allowMax: 2 } }, { ...base, reserved: { ...base.reserved, northwind: null } }, {}]) {
      expect(Object.keys(parseHubConfig(JSON.stringify(raw))).sort(), JSON.stringify(raw)).toEqual(['limits', 'registration', 'reserved']);
    }
    // The same five shapes with made-up keys, against what the parser before `orgs` made of them (recorded by
    // running it): the same values, the same text.
    const K1 = 'A'.repeat(43);
    const K2 = 'w'.repeat(43);
    const shape = { registration: 'open', reserved: { home: { sign: [{ key: K1 }] }, bluefin: { sign: [{ key: K2, notAfter: '2020-01-01T00:00:00Z' }, { key: K1.slice(0, 42) + 'E' }] }, mallory: null } };
    const reserved = `"home":[{"key":"${K1}"}],"bluefin":[{"key":"${K2}","notAfter":"2020-01-01T00:00:00Z"},{"key":"${K1.slice(0, 42)}E"}],"mallory":null`;
    const limits = (allowMax: number): string => `{"claimsPerIpPerDay":5,"idleDays":180,"pairEnvelopes":200,"pairBytes":10485760,"backlogEnvelopes":1000,"backlogBytes":52428800,"allowMax":${allowMax}}`;
    const before: [unknown, string][] = [
      [shape, `{"registration":"open","reserved":{${reserved},"local":null,"hub":null},"limits":${limits(1000)}}`],
      [{ ...shape, registration: 'closed' }, `{"registration":"closed","reserved":{${reserved},"local":null,"hub":null},"limits":${limits(1000)}}`],
      [{ ...shape, limits: { allowMax: 2 } }, `{"registration":"open","reserved":{${reserved},"local":null,"hub":null},"limits":${limits(2)}}`],
      [{ ...shape, reserved: { ...shape.reserved, northwind: null } }, `{"registration":"open","reserved":{${reserved},"northwind":null,"local":null,"hub":null},"limits":${limits(1000)}}`],
      [{}, `{"registration":"open","reserved":{"local":null,"hub":null},"limits":${limits(1000)}}`],
    ];
    for (const [raw, parsed] of before) expect(JSON.stringify(parseHubConfig(JSON.stringify(raw))), JSON.stringify(raw)).toBe(parsed);
  });

  it('A known organisation: `GET /orgs/bluefin` answers that entry as JSON, its defaults filled in, without waking the object', async () => {
    const res = await worker('/orgs/bluefin', { cfg: withOrgs({ bluefin: ENTRY }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.json()).toEqual({ ...ENTRY, groupsClaim: 'groups', signInHours: 12 });
    expect(parseHubConfig(withOrgs({ bluefin: { ...ENTRY, groupsClaim: 'roles', signInHours: 4 } })).orgs?.bluefin).toMatchObject({ groupsClaim: 'roles', signInHours: 4 });
  });

  it('Nothing to list: `GET /orgs/harbor`, which the configuration does not hold, and `GET /orgs/` answer 404 with the same body', async () => {
    const cfg = withOrgs({ bluefin: ENTRY });
    const answers = [];
    for (const path of ['/orgs/harbor', '/orgs/', '/orgs', '/orgs/constructor', '/orgs/bluefin/', '/orgs/BLUEFIN', '/nowhere']) {
      const res = await worker(path, { cfg });
      answers.push([path, res.status, await res.text()]);
    }
    // No request adds or changes an entry: every method but GET is an unknown path.
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
      const res = await worker('/orgs/bluefin', { cfg, method });
      answers.push([`${method} /orgs/bluefin`, res.status, await res.text()]);
    }
    for (const a of answers) expect(a.slice(1), String(a[0])).toEqual([404, 'not found']);
    expect(parseHubConfig(cfg).orgs, 'and the configuration is as it was').toEqual({ bluefin: { ...ENTRY, groupsClaim: 'groups', signInHours: 12 } });
  });

  it('Dot segments resolve before the directory is asked: they reach the entries it serves and nothing else', async () => {
    const cfg = withOrgs({ bluefin: ENTRY });
    const entry = await worker('/orgs/../orgs/bluefin', { cfg });
    expect([entry.status, await entry.json()]).toEqual([200, { ...ENTRY, groupsClaim: 'groups', signInHours: 12 }]);
    for (const path of ['/orgs/%2e%2e/orgs/harbor', '/orgs/..%2Fhealth', '/orgs/bluefin%2F..', '/orgs/%2e%2e', '/orgs/.']) {
      const res = await worker(path, { cfg });
      expect([res.status, await res.text()], path).toEqual([404, 'not found']);
    }
  });

  it('Organisations are not installations: an installation holds the hub name `bluefin`, the configuration no organisation — 404, and it keeps connecting', async () => {
    const first = await login('bluefin');
    expect(first.frames.find(hello)).toBeDefined();
    const res = await worker('/orgs/bluefin');
    expect([res.status, await res.text()]).toEqual([404, 'not found']);
    const again = await login('bluefin');
    expect(again.frames.find(hello)).toBeDefined();
    // The same with a directory that holds other organisations, not `bluefin`.
    const HARBOR_ENTRY = { name: 'harbor', issuer: 'https://id.harbor.example', clientId: 'aven-nodes', operators: 'aven-operators' };
    const cfg = withOrgs({ harbor: HARBOR_ENTRY });
    expect((await worker('/orgs/harbor', { cfg })).status).toBe(200);
    const other = await worker('/orgs/bluefin', { cfg });
    expect([other.status, await other.text()]).toEqual([404, 'not found']);
    await withConfig(JSON.parse(cfg), async () => {
      const under = await login('bluefin');
      expect(under.frames.find(hello)).toBeDefined();
    });
  });

  it('A bad entry: `orgs.bluefin` with an `http` issuer — no connection admitted, an error naming the entry logged, the health check failing', async () => {
    const bad = { ...JSON.parse((env as Any).HUB_CONFIG), orgs: { bluefin: { ...ENTRY, issuer: 'http://id.bluefin.example' } } };
    expect(() => parseHubConfig(JSON.stringify(bad))).toThrow(/orgs\.bluefin: .*`issuer`/);
    const lines: Any[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(JSON.parse(String(a[0]))));
    try {
      expect((await worker('/health', { cfg: JSON.stringify(bad) })).status).toBe(503);
      expect((await worker('/orgs/bluefin', { cfg: JSON.stringify(bad) })).status, 'a directory that does not parse serves nothing').toBe(503);
    } finally {
      spy.mockRestore();
    }
    expect(lines[0]).toMatchObject({ event: 'hub.config.invalid', error: expect.stringMatching(/orgs\.bluefin/) });
    await withConfig(bad, async () => {
      const c = await login('home');
      expect(await waitClosed(c)).toEqual({ code: 4003, reason: 'bad config' });
    });
  });

  it('An entry is validated as a node validates one: a misspelt field, a word of the rules, an entry filed under another name', () => {
    const { operators, ...rest } = ENTRY;
    expect(() => parseHubConfig(withOrgs({ bluefin: { ...rest, operator: operators } }))).toThrow(/orgs\.bluefin: .*`operator`.*`operators`/);
    expect(() => parseHubConfig(withOrgs({ session: { ...ENTRY, name: 'session' } }))).toThrow(/orgs\.session: .*begins a rule's text form/);
    expect(() => parseHubConfig(withOrgs({ harbor: ENTRY }))).toThrow(/orgs\.harbor holds the entry of "bluefin"/);
    expect(() => parseHubConfig(withOrgs([ENTRY]))).toThrow(/orgs must be an object/);
    expect(parseHubConfig(withOrgs({})).orgs).toEqual({});
  });
});

// ── OpenSpec `organisation-membership`: the sign-in page (task 4.3; design D5) ─────────────────────
// The provider sends the person's browser to `/signin` with a code and a state `<installation>.<random>`. The Worker
// answers the question alone; only the question's own form reaches the object, which hands the answer to that
// installation's live connection and keeps nothing.
const CODE = `c0de-${'k'.repeat(40)}`;
const RANDOM = 'r'.repeat(43);
const stateOf = (node: string, random = RANDOM): string => `${node}.${random}`;
const FORM = 'application/x-www-form-urlencoded';
/** A fake object binding that counts what touches it: a request that woke the object shows here. */
const countingHub = (): { touched: number; HUB: Any } => {
  const o = { touched: 0, HUB: undefined as Any };
  o.HUB = { idFromName: () => (o.touched++, 'id'), get: () => (o.touched++, { fetch: async () => (o.touched++, new Response(null, { status: 204 })) }) };
  return o;
};
/** A request to `/signin`: through the real Worker and its object, or — with `hub` — the Worker alone over that binding. */
async function signin(o: { query?: Record<string, string>; form?: Record<string, string>; body?: string; type?: string; hub?: Any } = {}): Promise<Response> {
  const q = o.query ? `?${new URLSearchParams(o.query)}` : '';
  const posted = o.form !== undefined || o.body !== undefined;
  const req = new Request(`https://hub.example/signin${q}`, posted ? { method: 'POST', headers: { 'content-type': o.type ?? FORM }, body: o.body ?? new URLSearchParams(o.form).toString() } : {});
  if (o.hub === undefined) return (exports as unknown as { default: { fetch(r: Request): Promise<Response> } }).default.fetch(req);
  const w = (await import('../src/index.js')).default as Any;
  const ctx = createExecutionContext();
  const res = await w.fetch(req, { ...(env as Any), HUB: o.hub }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
const confirm = (fields: Record<string, string>): Record<string, string> => ({ ...fields, [CONFIRM_FIELD]: CONFIRM_VALUE });
/** Everything the Worker and the object write while `fn` runs, as text. */
async function written(fn: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' '))));
  try {
    await fn();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return lines.join('\n');
}
/** Frames of kind `signin` that reached a client, after the hub had time to send one. */
const signins = async (c: Client, ms = 60): Promise<Any[]> => {
  await new Promise((r) => setTimeout(r, ms));
  return c.frames.filter((f) => f.t === 'signin');
};

describe('The authorization code comes back to the node', () => {
  it('A machine without a browser: the page names the node and asks; when the person goes on, the hub hands the code to that node’s connection and to no other', async () => {
    const home = await login('home');
    const bluefin = await login('bluefin');
    const state = stateOf('home');
    const asked = await signin({ query: { code: CODE, state } });
    const html = await asked.text();
    expect(asked.status).toBe(200);
    expect(html).toContain('Finish signing in on <strong>home</strong>?');
    expect(html).toContain('Go on only if you started it yourself');
    // The form carries the answer back in its body, with the page's own field.
    expect(html).toContain('<form method="post" action="/signin">');
    for (const [name, value] of [['state', state], ['code', CODE], [CONFIRM_FIELD, CONFIRM_VALUE]]) expect(html).toContain(`<input type="hidden" name="${name}" value="${value}">`);
    expect(await signins(home), 'asking hands nothing over').toEqual([]);

    const done = await signin({ form: confirm({ code: CODE, state }) });
    expect(done.status).toBe(200);
    expect(await done.text()).toContain('<h1>Passed on</h1>');
    expect(await home.next((f) => f.t === 'signin')).toEqual({ t: 'signin', state, code: CODE });
    expect(await signins(bluefin), 'another node’s connection').toEqual([]);

    // A provider that names itself (RFC 9207) and one that answers an error: both travel as they came.
    await signin({ form: confirm({ code: CODE, state, iss: 'https://id.bluefin.example' }) });
    await signin({ form: confirm({ error: 'access_denied', state, error_description: 'She said no' }) });
    expect((await signins(home)).slice(1)).toEqual([
      { t: 'signin', state, code: CODE, iss: 'https://id.bluefin.example' },
      { t: 'signin', state, error: 'access_denied' },
    ]);
    // The newest connection of a name gets it (a bot that redialled), as with every frame.
    const again = await login('home');
    await signin({ form: confirm({ code: CODE, state }) });
    expect(await again.next((f) => f.t === 'signin')).toEqual({ t: 'signin', state, code: CODE });
  });

  it('Somebody who did not start it: a provider’s answer, redirected or posted, gets the question from the Worker alone — when she leaves, no code reaches the node and no object woke', async () => {
    const home = await login('home');
    const state = stateOf('home');
    const before = home.frames.length;
    const hub = countingHub();
    const asks: [string, Response][] = [
      ['redirected', await signin({ query: { code: CODE, state }, hub: hub.HUB })],
      ['posted (response_mode=form_post)', await signin({ form: { code: CODE, state }, hub: hub.HUB })],
      ['posted with the field in the address, where a provider could be made to put it', await signin({ query: { [CONFIRM_FIELD]: CONFIRM_VALUE }, form: { code: CODE, state }, hub: hub.HUB })],
      ['redirected with the field in the address', await signin({ query: { code: CODE, state, [CONFIRM_FIELD]: CONFIRM_VALUE }, hub: hub.HUB })],
      ['posted with another value in the field', await signin({ form: { code: CODE, state, [CONFIRM_FIELD]: 'yes' }, hub: hub.HUB })],
      ['an error instead of a code', await signin({ query: { error: 'access_denied', state }, hub: hub.HUB })],
    ];
    for (const [what, res] of asks) {
      const html = await res.text();
      expect([what, res.status]).toEqual([what, 200]);
      expect(html, what).toContain('Finish signing in on <strong>home</strong>?');
      expect(html, what).toContain('If somebody sent you the address, close this page: nothing is passed on.');
    }
    expect(hub.touched, 'the question wakes no object').toBe(0);
    expect((await signins(home)).length + home.frames.length - before, 'nothing reached the node').toBe(0);
  });

  it('The page tells nobody who is connected: a confirmed request gets the same page whether the node took the code, is not connected, or the state names none', async () => {
    const home = await login('home');
    const taken = await signin({ form: confirm({ code: CODE, state: stateOf('home') }) });
    await home.next((f) => f.t === 'signin');
    const answers: [string, Response][] = [
      ['a node that is not connected', await signin({ form: confirm({ code: CODE, state: stateOf('nobody-here') }) })],
      ['a reserved name that never connects', await signin({ form: confirm({ code: CODE, state: stateOf('mallory') }) })],
      ['a state that names no node', await signin({ form: confirm({ code: CODE, state: 'no-dot-in-this-state' }) })],
      ['a name no installation can have', await signin({ form: confirm({ code: CODE, state: stateOf('Not_A_Name') }) })],
      ['no state at all', await signin({ form: confirm({ code: CODE }) })],
      ['neither a code nor an error', await signin({ form: confirm({ state: stateOf('home') }) })],
      ['a code longer than any provider’s', await signin({ form: confirm({ code: 'x'.repeat(5000), state: stateOf('home') }) })],
    ];
    const page = await taken.text();
    const headers = (r: Response): string => JSON.stringify([...r.headers].sort());
    for (const [what, res] of answers) {
      expect([what, res.status, await res.text()]).toEqual([what, taken.status, page]);
      expect(headers(res), what).toBe(headers(taken));
    }
    expect(await signins(home), 'only the one that named it, well-formed').toHaveLength(1);
    // And the object is not asked about a state that names nobody.
    const hub = countingHub();
    await signin({ form: confirm({ code: CODE, state: 'no-dot-in-this-state' }), hub: hub.HUB });
    expect(hub.touched).toBe(0);
  });

  it('It stores and logs no code: the one line names the installation, nothing reaches Sentry, the storage holds nothing new, and a failing object says no more', async () => {
    const home = await login('home');
    const state = stateOf('home', 's'.repeat(43));
    const tables = async (): Promise<string> => JSON.stringify(await Promise.all(['outbox', 'allow', 'listings', 'meta'].map((t) => sql(`SELECT * FROM ${t}`))));
    const before = await tables();
    const sent = sentryRequests().length;
    const text = await written(async () => {
      await signin({ query: { code: CODE, state } });
      await signin({ form: { code: CODE, state } });
      await signin({ form: confirm({ code: CODE, state, iss: 'https://id.bluefin.example' }) });
      await home.next((f) => f.t === 'signin');
      await signin({ form: confirm({ code: CODE, state: stateOf('nobody-here') }) });
      await signin({ form: confirm({ error: 'access_denied', state }) });
      // An object that fails: the page is the same, and the line carries the error's kind alone.
      const failing = { idFromName: () => 'id', get: () => ({ fetch: async () => Promise.reject(new TypeError(`cannot send ${CODE} for ${state}`)) }) };
      const res = await signin({ form: confirm({ code: CODE, state }), hub: failing });
      expect([res.status, await res.text()]).toEqual([200, expect.stringContaining('<h1>Passed on</h1>')]);
    });
    expect(text).toContain('{"event":"hub.signin.handed","installation":"home"}');
    expect(text).toContain('{"event":"hub.signin.failed","error":"TypeError"}');
    for (const secret of [CODE, state, 's'.repeat(43), 'access_denied', 'id.bluefin.example']) expect(text, secret).not.toContain(secret);
    // The warning did reach Sentry, from inside the request that carried the form: the event has neither the form
    // nor a word of it (the SDK would attach a request's body; report.ts leaves that integration out).
    const events = JSON.stringify(sentryRequests().slice(sent));
    expect(events).toContain('hub.signin.failed error=TypeError');
    for (const secret of [CODE, state, 's'.repeat(43), CONFIRM_FIELD + '=' + CONFIRM_VALUE]) expect(events, secret).not.toContain(secret);
    expect(await tables(), 'nothing kept').toBe(before);
  });

  it('The page is one self-contained answer: no script, nothing loaded from elsewhere, nothing cached or framed, no address sent on — and every word that came with the request is escaped', async () => {
    const hostile = { code: `"><script>alert(1)</script>'&`, state: stateOf('home'), iss: `https://id.example/?a="><img src=x>` };
    const pages: Response[] = [await signin({ query: hostile }), await signin({ form: confirm(hostile) }), await signin(), await signin({ query: { error: '<b>denied</b>', state: stateOf('home') } })];
    for (const res of pages) {
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
      const html = await res.text();
      // Outside the hidden fields' values, which are the request's own words, escaped: no tag that loads or runs
      // anything, no attribute that names an address, no address at all.
      expect(html.replace(/ value="[^"]*"/g, '')).not.toMatch(/<script|<img|<link|<iframe|<object|<embed|\bsrc=|\bhref=|\bon[a-z]+=|https?:/i);
      expect(html.match(/<form/g)?.length ?? 0).toBeLessThanOrEqual(1);
    }
    const asked = await (await signin({ query: hostile })).text();
    expect(asked).toContain('value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&#39;&amp;"');
    expect(asked).toContain('value="https://id.example/?a=&quot;&gt;&lt;img src=x&gt;"');
    expect(await (await signin({ query: { error: '<b>denied</b>', state: stateOf('home') } })).text()).toContain('<code>&lt;b&gt;denied&lt;/b&gt;</code>');
  });

  it('A request that names no sign-in gets the page that says so, from the Worker alone: an address opened by hand, a state no node issued, another kind of body, a body past the bound', async () => {
    const hub = countingHub();
    const big = new URLSearchParams(confirm({ code: 'x'.repeat(SIGNIN_BODY_MAX), state: stateOf('home') })).toString();
    const none: [string, Response][] = [
      ['opened by hand', await signin({ hub: hub.HUB })],
      ['a state that names no node', await signin({ query: { code: CODE, state: 'plain' }, hub: hub.HUB })],
      ['a state whose random half is too short to be one', await signin({ query: { code: CODE, state: 'home.short' }, hub: hub.HUB })],
      ['a state without a code', await signin({ query: { state: stateOf('home') }, hub: hub.HUB })],
      ['an empty code', await signin({ query: { code: '', state: stateOf('home') }, hub: hub.HUB })],
      ['posted as JSON', await signin({ body: JSON.stringify(confirm({ code: CODE, state: stateOf('home') })), type: 'application/json', hub: hub.HUB })],
      ['posted as a multipart form', await signin({ body: `--b\r\ncontent-disposition: form-data; name="${CONFIRM_FIELD}"\r\n\r\n${CONFIRM_VALUE}\r\n--b--`, type: 'multipart/form-data; boundary=b', hub: hub.HUB })],
      ['a body past the bound, whatever it says', await signin({ body: big, hub: hub.HUB })],
      ['an unconfirmed form with nothing in it', await signin({ form: {}, hub: hub.HUB })],
    ];
    for (const [what, res] of none) {
      expect([what, res.status]).toEqual([what, 400]);
      expect(await res.text(), what).toContain('<h1>Nothing to finish here</h1>');
    }
    expect(hub.touched).toBe(0);
    // Every other method is not served, like every other path.
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      const res = await worker('/signin', { method });
      expect([method, res.status, await res.text()]).toEqual([method, 404, 'not found']);
    }
  });

  it('The object hands on nothing the Worker did not ask it to: a request for `/signin` that is no confirmed answer changes nothing, and every other request is refused as before', async () => {
    const home = await login('home');
    const ask = (init: RequestInit, path = '/signin'): Promise<Response> => stub().fetch(new Request(`https://hub.invalid${path}`, init));
    const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    for (const body of ['not json', '[]', { state: 'plain', code: CODE }, { state: stateOf('home') }, { state: stateOf('nobody-here'), code: CODE }, { state: stateOf('home'), code: 7 }]) {
      expect([(await ask(json(body))).status, JSON.stringify(body)]).toEqual([204, JSON.stringify(body)]);
    }
    expect(await signins(home)).toEqual([]);
    expect((await ask({ method: 'GET' })).status, 'a GET is no hand-over').toBe(426);
    expect((await ask(json({ state: stateOf('home'), code: CODE }), '/elsewhere')).status).toBe(426);
    expect(await signins(home)).toEqual([]);
    // Unknown fields do not travel: the frame is exactly what the protocol names.
    expect((await ask(json({ state: stateOf('home'), code: CODE, to: 'bluefin', t: 'deliver', extra: 1 }))).status).toBe(204);
    expect(await signins(home)).toEqual([{ t: 'signin', state: stateOf('home'), code: CODE }]);
  });
});

// ── docs/hub.md: the `HUB_CONFIG` the page documents (OpenSpec `organisation-membership` 4.5) ──────────────────────
// The page's example with a directory is what an operator pastes into the secret: it must be a configuration this hub
// runs, whose directory serves the entry it names and no other. Read as text through Vite's `?raw` (workerd has no
// file system); the `as string` keeps TypeScript from resolving a Markdown module, and is gone before Vite sees it.
describe('The configuration docs/hub.md documents', () => {
  it('Its directory example parses, passes the health check, and `GET /orgs/bluefin` serves the entry it names with its defaults', async () => {
    const page = ((await import('../../docs/hub.md?raw' as string)) as { default: string }).default;
    const examples = [...page.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!).filter((j) => j.includes('"orgs"'));
    expect(examples, 'one documented HUB_CONFIG with a directory').toHaveLength(1);
    const cfg = examples[0]!;
    const entry = parseHubConfig(cfg).orgs?.bluefin;
    expect(entry).toMatchObject({ name: 'bluefin', groupsClaim: 'groups', signInHours: 12 });
    expect((await worker('/health', { cfg })).status).toBe(200);
    const res = await worker('/orgs/bluefin', { cfg });
    expect([res.status, await res.json()]).toEqual([200, entry]);
    const other = await worker('/orgs/harbor', { cfg });
    expect([other.status, await other.text()]).toEqual([404, 'not found']);
  });
});
