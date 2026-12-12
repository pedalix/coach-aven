// A node's people's sign-ins (OpenSpec `organisation-membership`, design D1, D2, D2a, D4, D5, D9, D13; tasks 5.1 to 5.6,
// 7.3): signing in, the loopback listener and the hub's page, the sign-in files, renewal, the proof an envelope
// carries, signing out and the machine's own chat. A sign-in names a person; it makes no node a member node (the
// organisation's admission does: `orgs.ts`, `orgs.test.ts`), and it exists only where the entry names a provider.
//
// Every node is a fresh installation directory with its own Ed25519 key, and holds an organisation through the real verbs
// of `orgs.ts`: it joins the organisation of a fake provider (`idp.org`) with an admission that organisation signed,
// or creates one and names the provider. The providers are fake ones (src/fixtures/org/fakeprovider.ts): real HTTPS
// servers on loopback ports, whose certificates only this test's `fetch` trusts, signing tokens by the test's clock.
// The person's browser is the fake provider's `browse`, which lands on the node's loopback listener. Nothing reaches
// any network but loopback. The clock is a fixed instant, T0, moved by hand. The scenarios of the requirements carry
// their names; the stories of openspec/model/stories.qnt that a sign-in states carry theirs, with their steps.
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { connect, createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { startFakeProvider, type FakeIdp, type FakeProviderOptions } from '../fixtures/org/fakeprovider.js';
import { claimsOf, nodeKey } from '../fixtures/org/provider.js';
import type { SignIn } from '../rules.js';
import { signEntry, tokenOf, type NodeCode } from './admission.js';
import { keysOf } from './keys.js';
import { create, join as joinOrg, leave, orgsPath, readContexts, setProvider, signinsDir, takeEntry, type Context } from './orgs.js';
import { commitment, noProvider, personBy, type KeysOf } from './proof.js';
import {
  ABANDONED, EXPIRED, MACHINE, RETRY_MAX_MS, SIGNIN_PORT, SIGNIN_WAIT_MS, begin, commandLineSigner, complete, hubPage, loopback, machineUsers,
  accountsOf, proofFor, renewSignIns, retryDelay, signIn, signInDigest, signInsOf, signOut, type HubPage, type Outcome, type Redirect, type SignInDeps,
} from './node.js';
import { SIGNIN_STATE_RE, parseSignInAnswer, signInNode, type SignInAnswer } from '../messaging/protocol.js';

const T0 = Date.UTC(2026, 11, 10, 9, 0, 0);
const MIN = 60_000;
const H = 60 * MIN;
let t = T0;
const now = (): number => t;

const OWEN = 'owen@bluefin.example';
const MIRA = 'mira@bluefin.example';
const SAM = 'sam@bluefin.example';
const HUB = 'https://hub.example';

// ── the world: three providers, nodes ──────────────────────────────────────────────────────────

let idpBluefin: FakeIdp;
let idpHarbor: FakeIdp;
let idpEve: FakeIdp; // an organisation of Eve's under the name `bluefin`, with a key of its own
const providers: FakeIdp[] = [];
const scratch = mkdtempSync(pathJoin(tmpdir(), 'aven-org-node-'));

/** The test's only `fetch`: each fake provider at its loopback origin. */
const fetchAll: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const p = providers.find((x) => new URL(x.issuer).origin === url.origin);
  if (!p) throw new TypeError(`no network in this test: ${url.origin}`);
  return p.fetch(input, init);
};
const browse = (url: URL): Promise<Response> => providers.find((x) => new URL(x.issuer).origin === url.origin)!.browse(url);

before(async () => {
  idpBluefin = await startFakeProvider({
    name: 'bluefin', issuerPath: '/bluefin', now,
    people: [{ email: OWEN, groups: ['staff', 'operators'] }, { email: MIRA, groups: ['staff', 'operators'] }, { email: 'Sam@Bluefin.example', groups: ['staff', 'support'] }],
  });
  idpHarbor = await startFakeProvider({ name: 'harbor', issuerPath: '/harbor', now, people: [{ email: 'owen@harbor.example', groups: ['operators'] }] });
  idpEve = await startFakeProvider({ name: 'bluefin', issuerPath: '/eve', now, people: [{ email: OWEN, groups: ['staff', 'operators'] }, { email: 'eve@eve.example' }] });
  providers.push(idpBluefin, idpHarbor, idpEve);
});
after(async () => {
  await Promise.all(providers.map((p) => p.close()));
  rmSync(scratch, { recursive: true, force: true });
});

let lines: string[];
let alerts: string[];
let said: string[];
let events: string[];
beforeEach(() => {
  t = T0;
  lines = [];
  alerts = [];
  said = [];
  events = [];
  for (const p of providers) Object.assign(p, { claims: {}, refuseRefresh: false, refreshWithoutIdToken: false, unreachable: false });
  idpBluefin.signInAs(OWEN);
  idpEve.signInAs(OWEN);
});

const log = { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m) };

interface TestNode {
  name: string;
  dir: string;
  key: string;
  /** What an admission names. */
  me: NodeCode;
}
let serial = 0;
function node(name: string): TestNode {
  const dir = pathJoin(scratch, `${name}-${++serial}`);
  mkdirSync(dir);
  const key = nodeKey();
  return { name, dir, key, me: { name, key } };
}

/** What the command line hands a node's sign-in: its directory and key, RULES, the clock, the browser and the terminal. */
function deps(n: TestNode, more: Partial<SignInDeps & { rules: boolean }> = {}): SignInDeps & { rules: boolean } {
  return {
    dir: n.dir, signingKey: n.key, rules: true, fetch: fetchAll, now, log, alert: (x) => void alerts.push(x),
    say: (l) => void (said.push(l), events.push(`say ${l}`)),
    open: (url) => {
      events.push('open');
      browse(url).catch(() => {});
    },
    ...more,
  };
}
const viaLoopback = (): Redirect => loopback({ port: 0, now });

function ok(r: Outcome | { ok: boolean; why?: string }): void {
  assert.ok(r.ok, r.ok ? '' : (r as { why: string }).why);
}
/** The node holds the organisation of `idp`: it joins with an admission that organisation signed for it. Nobody is signed in. */
function holds(n: TestNode, idp: FakeIdp): void {
  const r = joinOrg(tokenOf(idp.org.entry, idp.org.admit(n.me)), { dir: n.dir, me: n.me, rules: true, log, now });
  assert.ok(r.ok, r.ok ? '' : r.why);
}
async function signedIn(n: TestNode, org: string, idp: FakeIdp, email: string): Promise<Outcome> {
  idp.signInAs(email);
  const r = await signIn(org, viaLoopback(), deps(n));
  ok(r);
  return r;
}
/** The node holds `idp`'s organisation, and `email` signs in at its command line. */
async function joined(n: TestNode, idp: FakeIdp, email: string): Promise<Outcome> {
  holds(n, idp);
  return signedIn(n, idp.org.name, idp, email);
}
const contexts = (n: TestNode): Context[] => readContexts({ dir: n.dir, rules: true, log });
const ctxOf = (n: TestNode, org: string): Context => contexts(n).find((c) => c.name === org)!;
/** Whether anything is kept of a sign-in on the node: the sign-ins' directory holds a file. */
const keptOn = (n: TestNode, org = 'bluefin'): string[] => (existsSync(signinsDir(n.dir, org)) ? readdirSync(signinsDir(n.dir, org)) : []);

/**
 * `holder` decides an ask from `from` in `org` for `person`: the ask carries what `proofFor` gives there, and names
 * the person `proofFor` says the proof is of; a person is proven only from a valid proof of the very person the ask
 * names (the model's `provenGroups`), under the entry the holder holds of the organisation.
 */
async function asks(holder: TestNode, org: string, from: TestNode, person?: string): Promise<{ ok: false; why: string } | { ok: true; signIn: SignIn }> {
  const carried = proofFor(ctxOf(from, org), person, { dir: from.dir, now });
  if (!carried) return { ok: false, why: 'The ask carries no proof.' };
  const r = await personBy(carried.proof, { entry: ctxOf(holder, org).entry, presenterKey: from.key, keys: keysOf(fetchAll, now), now: t });
  return r.ok ? { ok: true, signIn: r.signIn } : r;
}

/** The file-system calls `fn` makes under `dir`, by name and path: the evidence of "nothing new is read". */
async function touched<T>(dir: string, fn: () => T | Promise<T>): Promise<{ result: T; calls: string[] }> {
  const names = ['readFileSync', 'readdirSync', 'existsSync', 'statSync', 'openSync', 'writeFileSync', 'renameSync', 'mkdirSync', 'rmSync', 'chmodSync'] as const;
  const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
  const saved = names.map((n) => fsx[n]!);
  const calls: string[] = [];
  names.forEach((n, i) => {
    fsx[n] = (...a: unknown[]) => {
      if (String(a[0]).startsWith(dir)) calls.push([n, ...a.slice(0, n === 'renameSync' ? 2 : 1).map(String)].join(' '));
      return saved[i]!(...a);
    };
  });
  syncBuiltinESMExports();
  try {
    return { result: await fn(), calls };
  } finally {
    names.forEach((n, i) => (fsx[n] = saved[i]!));
    syncBuiltinESMExports();
  }
}

const listening = (port: number, host = '127.0.0.1'): Promise<boolean> =>
  new Promise((resolve) => {
    const s = connect(port, host);
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });
async function freePort(): Promise<number> {
  const s = netServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const { port } = s.address() as { port: number };
  await new Promise((r) => s.close(r));
  return port;
}

// ── 5.1 begin and complete ──────────────────────────────────────────────────────────────────────

describe('a sign-in: begin and complete (task 5.1)', () => {
  test('Scenario: The request carries the commitment — the address carries the client id aven-nodes, an S256 code challenge and a nonce equal to the commitment over Bluefin\'s id, vm\'s signing key and a value drawn for this sign-in', async () => {
    const vm = node('vm');
    const uri = `http://localhost:${SIGNIN_PORT}/signin`;
    const p = await begin(idpBluefin.entry, { uri }, { signingKey: vm.key, fetch: fetchAll, now });
    const q = p.url.searchParams;
    assert.equal(q.get('client_id'), 'aven-nodes');
    assert.equal(q.get('code_challenge_method'), 'S256');
    assert.equal(q.get('code_challenge'), createHash('sha256').update(p.verifier).digest('base64url'));
    // the PKCE verifier never leaves the node: the address carries only its challenge
    assert.ok(!p.url.href.includes(p.verifier));
    assert.equal(Buffer.from(p.salt, 'base64url').length, 32);
    assert.equal(q.get('nonce'), commitment(idpBluefin.org.id, vm.key, p.salt));
    assert.equal(q.get('state'), p.state);
    assert.equal(q.get('redirect_uri'), uri);
    // always a fresh authentication (D2a)
    assert.equal(q.get('prompt'), 'login');
    assert.equal(q.get('max_age'), '0');
    assert.equal(q.get('scope'), 'openid email offline_access');
    assert.equal(p.until, T0 + SIGNIN_WAIT_MS);
    const p2 = await begin(idpBluefin.entry, { uri }, { signingKey: vm.key, fetch: fetchAll, now });
    assert.notEqual(p2.salt, p.salt);
    assert.notEqual(p2.state, p.state);
    assert.notEqual(p2.verifier, p.verifier);
  });

  test('offline_access is asked for only where the discovery document lists it; the hub\'s page puts the installation before the state', async () => {
    const cognitoLike = await startFakeProvider({ name: 'harbor', issuerPath: '/harbor-c', offlineAccess: false, people: [{ email: 'nora@harbor.example' }], now });
    providers.push(cognitoLike);
    try {
      const p = await begin(cognitoLike.entry, { uri: `${HUB}/signin`, statePrefix: 'vm.' }, { signingKey: nodeKey(), fetch: fetchAll, now });
      assert.equal(p.url.searchParams.get('scope'), 'openid email');
      assert.match(p.state, /^vm\.[A-Za-z0-9_-]{20,}$/);
    } finally {
      providers.splice(providers.indexOf(cognitoLike), 1);
      await cognitoLike.close();
    }
  });

  test('complete: the exchange, then the proof verified with the node\'s own key — and it verifies on another node that holds the organisation', async () => {
    const vm = node('vm');
    const server = node('server');
    await joined(server, idpBluefin, MIRA);
    const r = await joined(vm, idpBluefin, OWEN);
    assert.deepEqual(r, { ok: true, org: 'bluefin', id: idpBluefin.org.id, person: OWEN, until: T0 + 12 * H });
    const v = await asks(server, 'bluefin', vm, OWEN);
    assert.ok(v.ok);
    assert.deepEqual(v.signIn, { person: OWEN, groups: ['staff', 'operators'] });
    // the proof commits to the organisation's key and to the key of the node that made it: presented by another node, or under another organisation's entry, it names nobody
    const proof = proofFor(ctxOf(vm, 'bluefin'), OWEN, { dir: vm.dir, now })!.proof;
    const under = (entry: Context['entry'], presenterKey: string): ReturnType<typeof personBy> => personBy(proof, { entry, presenterKey, keys: keysOf(fetchAll, now), now: t });
    const elsewhere = await under(ctxOf(server, 'bluefin').entry, nodeKey());
    assert.match(elsewhere.ok ? '' : elsewhere.why, /`nonce` is not the commitment/);
    const another = await under(idpEve.org.entry, vm.key);
    assert.match(another.ok ? '' : another.why, /made for another organisation than bluefin/);
    // the verifiers went to the token endpoint only, never into an authorization address
    const verifiers = idpBluefin.requests.token.map((x) => x.get('code_verifier')).filter((x): x is string => !!x);
    assert.ok(verifiers.length >= 2);
    for (const q of idpBluefin.requests.authorize) for (const verifier of verifiers) assert.ok(!q.toString().includes(verifier));
  });

  test('Scenario: No groups claim — a verified e-mail and no groups claim: the person is a member in no group, and the sign-in tells the person that the token carries no groups', async () => {
    const vm = node('vm');
    const server = node('server');
    await joined(server, idpBluefin, MIRA);
    const note = `The token carries no \`groups\`: ${OWEN} is a member of bluefin in no group.`;
    idpBluefin.claims = { groups: undefined };
    const r = await joined(vm, idpBluefin, OWEN);
    assert.equal(r.ok && r.note, note);
    assert.equal(said.at(-1), note, 'said at the command line');
    const v = await asks(server, 'bluefin', vm, OWEN);
    assert.deepEqual(v.ok && v.signIn, { person: OWEN, groups: [] });
    // and at a later sign-in in the context
    said = [];
    const again = await signIn('bluefin', viaLoopback(), deps(vm));
    assert.equal(again.ok && again.note, note);
    assert.deepEqual(said.slice(1), [note]);
  });

  test('Scenario: A code for somebody else\'s sign-in — a state vm did not issue is dropped, and with vm\'s state Eve\'s code still fails the PKCE check', async () => {
    const vm = node('vm');
    const d = { signingKey: vm.key, fetch: fetchAll, now, log };
    const uri = `http://localhost:${SIGNIN_PORT}/signin`;
    const mine = await begin(idpBluefin.entry, { uri }, d);
    const hers = await begin(idpBluefin.entry, { uri }, { ...d, signingKey: nodeKey() }); // Eve's own sign-in, on her own key
    const back = new URL((await idpBluefin.fetch(hers.url, { redirect: 'manual' })).headers.get('location')!);
    const code = back.searchParams.get('code')!;
    const dropped = await complete(mine, new URLSearchParams({ state: back.searchParams.get('state')!, code }), d);
    assert.deepEqual(dropped, { ok: false, why: 'The sign-in to bluefin did not verify: the answer is not for this sign-in.' });
    const pkceFails = await complete(mine, new URLSearchParams({ state: mine.state, code }), d);
    assert.equal(pkceFails.ok, false);
    assert.match(!pkceFails.ok ? pkceFails.why : '', /did not verify: the provider answered invalid_grant/);
    assert.ok(!(!pkceFails.ok && pkceFails.why.includes(code)));
  });

  test('Scenario: A token for another key — a nonce that is not the commitment vm drew: vm keeps nothing and says that the sign-in did not verify', async () => {
    const vm = node('vm');
    holds(vm, idpBluefin);
    idpBluefin.claims = { nonce: commitment(idpBluefin.org.id, nodeKey(), 'A'.repeat(43)) };
    const r = await signIn('bluefin', viaLoopback(), deps(vm));
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.why : '', /^The sign-in to bluefin did not verify: .*nonce/);
    assert.deepEqual(readdirSync(vm.dir), ['orgs.json'], 'nothing kept but the organisation held');
  });

  // ACCEPTED RISK (R1): Eve's organisation of the same name has another key: vm believes its own, and nobody who holds the real key does
  test('wrongAdmissionTest', async () => {
    const server = node('server');
    const vm = node('vm');
    await joined(server, idpBluefin, MIRA);
    const r = await joined(vm, idpEve, OWEN);
    assert.equal(r.ok && r.id, idpEve.org.id);
    assert.notEqual(idpEve.org.id, ctxOf(server, 'bluefin').id);
    // vm's proof names its organisation by Eve's key: server holds another entry of that name
    const seen = await asks(server, 'bluefin', vm, OWEN);
    assert.equal(seen.ok, false);
    assert.match(seen.ok ? '' : seen.why, /made for another organisation than bluefin/);
    // relabelled as the real organisation's, it fails on the provider: the real one never signed it
    const proof = proofFor(ctxOf(vm, 'bluefin'), OWEN, { dir: vm.dir, now })!.proof;
    const relabelled = await personBy({ ...proof, org: ctxOf(server, 'bluefin').id }, { entry: ctxOf(server, 'bluefin').entry, presenterKey: vm.key, keys: keysOf(fetchAll, now), now: t });
    assert.equal(relabelled.ok, false);
    // and under its own entry, vm's proof is the proof of Owen, in Eve's organisation
    const own = await personBy(proof, { entry: ctxOf(vm, 'bluefin').entry, presenterKey: vm.key, keys: keysOf(fetchAll, now), now: t });
    assert.ok(own.ok);
  });

  test('Scenario: A provider that reuses its session — an auth_time an hour before the token\'s iat: vm keeps nothing, and says that the provider did not sign the person in anew', async () => {
    const vm = node('vm');
    holds(vm, idpBluefin);
    idpBluefin.claims = { auth_time: T0 / 1000 - 3600 };
    const r = await signIn('bluefin', viaLoopback(), deps(vm));
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.why : '', /did not sign the person in anew/);
    assert.deepEqual(readdirSync(vm.dir), ['orgs.json']);
  });

  test('Scenario: A sign-in that does not verify — a token that names another issuer than the entry shown, or nobody completing within ten minutes: orgs.json unchanged and no sign-in kept', async () => {
    const vm = node('vm');
    holds(vm, idpBluefin);
    idpBluefin.claims = { iss: 'https://id.eve.example' };
    const r = await signIn('bluefin', viaLoopback(), deps(vm));
    assert.match(!r.ok ? r.why : '', /did not verify: .*iss/);
    assert.deepEqual(readdirSync(vm.dir), ['orgs.json'], 'nothing kept but the organisation held');
    idpBluefin.claims = {};
    // ten minutes pass before the browser comes back
    const vm2 = node('vm');
    holds(vm2, idpBluefin);
    let browser: Promise<number> | undefined;
    const r2 = await signIn('bluefin', viaLoopback(), deps(vm2, {
      open: (url) => {
        browser = (async () => {
          const res = await idpBluefin.fetch(url, { redirect: 'manual' });
          t += SIGNIN_WAIT_MS;
          return (await fetch(res.headers.get('location')!)).status;
        })();
      },
    }));
    assert.match(!r2.ok ? r2.why : '', /Nobody completed the sign-in within ten minutes/);
    assert.equal(await browser, 410);
    assert.deepEqual(readdirSync(vm2.dir), ['orgs.json']);
  });
});

// ── where a sign-in is refused, and where nothing is kept ───────────────────────────────────────

describe('a sign-in needs an organisation the node holds, with a provider (design D1, D2a; node-login D3 to D6)', () => {
  /** What the provider was asked by browsers so far: a refusal before the browser opens asks it nothing. */
  const asked = (idp: FakeIdp): number => idp.requests.authorize.length + idp.requests.token.length;

  test('Scenario: A node that does not hold the organisation — no sign-in starts, the sentence says so, the provider is never asked', async () => {
    const vm = node('vm');
    const before = asked(idpBluefin);
    const r = await signIn('bluefin', viaLoopback(), deps(vm));
    assert.deepEqual(r, { ok: false, why: 'This node does not hold bluefin: its operator joins it first, with `aven org join`.' });
    assert.deepEqual(events, [], 'no browser, nothing said');
    assert.equal(asked(idpBluefin), before);
    assert.deepEqual(readdirSync(vm.dir), []);
    // another organisation held does not stand in for it
    holds(vm, idpHarbor);
    const other = await signIn('bluefin', viaLoopback(), deps(vm));
    assert.match(!other.ok ? other.why : '', /^This node does not hold bluefin/);
    assert.equal(asked(idpBluefin), before);
  });

  test('Scenario: An organisation without a provider — no sign-in starts, the sentence says that its entry names none, the provider is never asked; once the key\'s node names one, people sign in', async () => {
    const laptop = node('laptop');
    const made = create('harbor', { dir: laptop.dir, me: laptop.me, rules: true, log, now });
    assert.ok(made.ok);
    const before = asked(idpHarbor);
    const r = await signIn('harbor', viaLoopback(), deps(laptop));
    assert.deepEqual(r, { ok: false, why: `${noProvider('harbor')} \`aven org provider harbor\` names one, on the node that keeps the key of harbor.` });
    assert.deepEqual(events, []);
    assert.equal(asked(idpHarbor), before);
    assert.deepEqual(readdirSync(laptop.dir).sort(), ['org-keys', 'orgs.json']);
    // A provider named later: the same organisation, the same key, and now a sign-in
    ok(setProvider('harbor', idpHarbor.provider, { dir: laptop.dir, log, now }));
    idpHarbor.signInAs('owen@harbor.example');
    const again = await signIn('harbor', viaLoopback(), deps(laptop));
    assert.deepEqual([again.ok && again.org, again.ok && again.id, again.ok && again.person], ['harbor', made.ok && made.context.id, 'owen@harbor.example']);
  });

  test('Scenario: Rules off — a sign-in is refused naming RULES=1, before a browser opens and with the provider never asked', async () => {
    const vm = node('vm');
    holds(vm, idpBluefin);
    const before = asked(idpBluefin);
    const r = await signIn('bluefin', viaLoopback(), deps(vm, { rules: false }));
    assert.match(!r.ok ? r.why : '', /RULES=1/);
    assert.deepEqual(events, []);
    assert.equal(asked(idpBluefin), before);
    assert.deepEqual(keptOn(vm), []);
  });

  test('a name that is no organisation\'s (.., ., an empty one, a path) is refused before anything is read or deleted, and so is one the node does not hold (constructor)', async () => {
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    writeFileSync(pathJoin(laptop.dir, 'state.json'), '{}\n');
    const snapshot = (): string =>
      JSON.stringify([readdirSync(laptop.dir).sort(), readdirSync(signinsDir(laptop.dir)), readdirSync(signinsDir(laptop.dir, 'bluefin')), readFileSync(orgsPath(laptop.dir), 'utf8')]);
    const was = snapshot();
    events = [];
    for (const name of ['..', '../..', '.', '', 'bluefin/../..', '/', 'Bluefin']) {
      const s = await signIn(name, viaLoopback(), deps(laptop));
      assert.match(!s.ok ? s.why : '', /^Nobody signed in: the name /, name);
      assert.deepEqual(signInsOf(name, { dir: laptop.dir }), []);
      assert.deepEqual(signOut(name, MACHINE, { dir: laptop.dir, log }).ok, false);
      assert.throws(() => signinsDir(laptop.dir, name), /^Error: Nothing is kept under /);
    }
    assert.deepEqual(await signIn('constructor', viaLoopback(), deps(laptop)), { ok: false, why: 'This node does not hold constructor: its operator joins it first, with `aven org join`.' });
    assert.equal(snapshot(), was);
    assert.ok(!events.includes('open'));
  });

  test('Scenario: Abandoned in the browser, after the node left — a sign-in whose organisation the node left while the browser was away keeps nothing, and the node stays out', async () => {
    const server = node('server');
    holds(server, idpBluefin);
    idpBluefin.signInAs(SAM);
    const r = await signIn('bluefin', viaLoopback(), deps(server, {
      open: (url) => {
        ok(leave('bluefin', { dir: server.dir, log, now })); // `aven org leave bluefin`, in another terminal
        browse(url).catch(() => {});
      },
    }));
    assert.deepEqual(r, { ok: false, why: 'This node left bluefin while the sign-in waited: nothing is kept.' });
    assert.deepEqual(keptOn(server), []);
    assert.deepEqual(contexts(server), []);
    assert.deepEqual(signInsOf('bluefin', { dir: server.dir }), []);
    assert.ok(lines.includes('organisation bluefin: a sign-in on this machine failed: This node left bluefin while the sign-in waited: nothing is kept.'));
  });

  test('a sign-in whose organisation came to name another provider while the browser was away keeps nothing: the node asks for a new sign-in', async () => {
    const laptop = node('laptop');
    ok(create('bluefin', { dir: laptop.dir, me: laptop.me, rules: true, log, now }));
    ok(setProvider('bluefin', idpBluefin.provider, { dir: laptop.dir, log, now }));
    idpBluefin.signInAs(OWEN);
    const r = await signIn('bluefin', viaLoopback(), deps(laptop, {
      open: (url) => {
        ok(setProvider('bluefin', idpEve.provider, { dir: laptop.dir, log, now })); // the key's operator names another provider
        browse(url).catch(() => {});
      },
    }));
    assert.deepEqual(r, { ok: false, why: 'The provider of bluefin changed while the sign-in waited: nothing is kept. Sign in again.' });
    assert.deepEqual(keptOn(laptop), []);
    assert.equal(ctxOf(laptop, 'bluefin').entry.issuer, idpEve.issuer);
  });

  test('an entry a later sign-in takes after the first (a newer one of the same provider) does not void a sign-in that waits', async () => {
    const server = node('server');
    holds(server, idpBluefin);
    idpBluefin.signInAs(SAM);
    const newer = idpBluefin.org.next({ removed: [] }); // the same provider, one number up: heard while the browser is away
    const r = await signIn('bluefin', viaLoopback(), deps(server, {
      open: (url) => {
        assert.ok(takeEntry(newer, { dir: server.dir, log, now }));
        browse(url).catch(() => {});
      },
    }));
    ok(r);
    assert.deepEqual(keptOn(server).length, 1);
  });
});

// ── a first token without auth_time ─────────────────────────────────────────────────────────────

describe('a provider that sends no auth_time (design D2a)', () => {
  test('Scenario: A provider that sends no `auth_time` — the sign-in counts signInHours from its first token, is marked once, keeps no refresh token, is never renewed and gives no notices; the node stays in the organisation', async () => {
    const vm = node('vm');
    const server = node('server');
    await joined(server, idpBluefin, MIRA);
    holds(vm, idpBluefin);
    idpBluefin.claims = { auth_time: undefined };
    idpBluefin.signInAs(OWEN);
    const r = await signIn('bluefin', viaLoopback(), deps(vm));
    ok(r);
    assert.deepEqual([r.ok && r.person, r.ok && r.until], [OWEN, T0 + 12 * H]);
    const note = `The provider of bluefin does not say when somebody signed in (\`auth_time\`), so this sign-in is not renewed: it ends at ${new Date(T0 + 12 * H).toISOString()}.`;
    assert.equal(r.ok && r.note?.includes(note), true, 'the person reads it at the sign-in');
    assert.ok(said.includes(note));
    // the file: once, and no refresh token on disk although the provider handed one out
    const f = fileOf(vm, 'bluefin', OWEN);
    assert.equal(f.once, true);
    assert.equal(f.refreshToken, undefined);
    assert.ok(idpBluefin.requests.token.some((q) => q.get('grant_type') === 'authorization_code'));
    assert.deepEqual(signInsOf('bluefin', { dir: vm.dir }).map((x) => [x.renewing, x.once, x.until]), [[false, true, T0 + 12 * H]]);
    assert.ok(lines.some((l) => l.startsWith(`organisation bluefin: ${OWEN} signed in on this machine, sign-in `) && l.includes('not to be renewed')));
    // it proves Owen on another node while it lasts
    t = T0 + 11 * H;
    assert.equal((await asks(server, 'bluefin', vm, OWEN)).ok, true);
    // no renewal is tried, and no notice is given: not at half, not with an hour left, not at the lapse
    const tokens = idpBluefin.requests.token.length;
    const ctx = ctxOf(vm, 'bluefin');
    for (t = T0 + 5 * H; t <= T0 + 14 * H; t += 30 * MIN) await renewSignIns([ctx], deps(vm));
    assert.equal(idpBluefin.requests.token.length, tokens, 'the provider was never asked to renew');
    assert.deepEqual(alerts, []);
    assert.ok(!lines.some((l) => /in under an hour|lapsed|renewing/.test(l)), lines.join('\n'));
    assert.deepEqual(fileOf(vm, 'bluefin', OWEN), f, 'the file is as it was written');
    // it ends at its hours, and the node is still in the organisation
    t = T0 + 12 * H;
    assert.equal(proofFor(ctx, OWEN, { dir: vm.dir, now }), undefined);
    assert.equal((await asks(server, 'bluefin', vm, OWEN)).ok, false);
    assert.deepEqual(contexts(vm).map((c) => c.name), ['bluefin']);
  });

  test('a sign-in with an auth_time is renewable and keeps its refresh token, so that the two differ only in the provider\'s word', async () => {
    const vm = node('vm');
    await joined(vm, idpBluefin, OWEN);
    const f = fileOf(vm, 'bluefin', OWEN);
    assert.equal(f.once, undefined);
    assert.ok(f.refreshToken);
    assert.deepEqual(signInsOf('bluefin', { dir: vm.dir }).map((x) => [x.renewing, x.once]), [[true, undefined]]);
  });
});

// ── 5.2 the loopback listener ───────────────────────────────────────────────────────────────────

describe('the loopback listener (task 5.2)', () => {
  test('the documented fixed port, at http://localhost:<port>/signin', async () => {
    assert.equal(SIGNIN_PORT, 8735);
    const port = await freePort();
    const cb = await loopback({ port, now })();
    try {
      assert.equal(cb.uri, `http://localhost:${port}/signin`);
    } finally {
      cb.close();
    }
  });

  test('open only while a sign-in waits: not before it starts, nor after it completed', async () => {
    const vm = node('vm');
    holds(vm, idpBluefin);
    const port = await freePort();
    const seen: boolean[] = [await listening(port)];
    const r = await signIn('bluefin', loopback({ port, now }), deps(vm, {
      open: (url) => {
        void (async () => {
          seen.push(await listening(port));
          await browse(url);
        })().catch(() => {});
      },
    }));
    ok(r);
    seen.push(await listening(port));
    assert.deepEqual(seen, [false, true, false]);
  });

  test('one use: an answer with another state is refused and the sign-in keeps waiting; after the answer, a second request is refused', async () => {
    const vm = node('vm');
    holds(vm, idpBluefin);
    let answer: URL | undefined;
    let wrong: number | undefined;
    const r = await signIn('bluefin', viaLoopback(), deps(vm, {
      open: (url) => {
        void (async () => {
          const res = await idpBluefin.fetch(url, { redirect: 'manual' });
          answer = new URL(res.headers.get('location')!);
          const other = new URL(answer);
          other.searchParams.set('state', 'not-this-sign-in');
          wrong = (await fetch(other)).status;
          await fetch(answer);
        })().catch(() => {});
      },
    }));
    ok(r);
    assert.equal(wrong, 400);
    await assert.rejects(fetch(answer!), 'nothing listens after the one use');
  });

  test('a late answer is refused, and ends the sign-in', async () => {
    const cb = await loopback({ port: 0, now })();
    const waiting = assert.rejects(cb.receive('st', t + SIGNIN_WAIT_MS), /Nobody completed the sign-in within ten minutes/);
    t += SIGNIN_WAIT_MS;
    const res = await fetch(`${cb.uri}?state=st&code=late`);
    assert.equal(res.status, 410);
    await waiting;
    await assert.rejects(fetch(`${cb.uri}?state=st&code=again`));
  });

  test('ten minutes without any answer: the wait ends with the sentence, and nothing listens', async () => {
    const cb = await loopback({ port: 0, now })();
    const port = Number(new URL(cb.uri).port);
    assert.equal(await listening(port), true);
    // the deadline has passed by the given clock: the timer fires at once, no time need pass
    await assert.rejects(cb.receive('st', t), /^Error: Nobody completed the sign-in within ten minutes\.$/);
    assert.equal(await listening(port), false);
  });

  test('an abandoned sign-in: a callback closed while it waits, or a browser that cannot be opened, keeps nothing, and the process lives on', async () => {
    const cb = await loopback({ port: 0, now })();
    const port = Number(new URL(cb.uri).port);
    const waiting = assert.rejects(cb.receive('st', t + SIGNIN_WAIT_MS), /^Error: The sign-in was abandoned\.$/);
    cb.close();
    await waiting;
    assert.equal(await listening(port), false);
    const vm = node('vm');
    holds(vm, idpBluefin);
    const unhandled: unknown[] = [];
    const record = (e: unknown): void => void unhandled.push(e);
    process.on('unhandledRejection', record);
    try {
      const r = await signIn('bluefin', viaLoopback(), deps(vm, { open: () => { throw new Error('no browser'); } }));
      assert.deepEqual(r, { ok: false, why: 'The sign-in to bluefin did not complete: no browser' });
      await new Promise((res) => setImmediate(res));
      await new Promise((res) => setImmediate(res));
      assert.deepEqual(unhandled, [], 'the close rejected a wait nobody handled');
    } finally {
      process.off('unhandledRejection', record);
    }
    assert.deepEqual(readdirSync(vm.dir), ['orgs.json'], 'nothing kept but the organisation held');
  });

  test('on loopback only: 127.0.0.1 answers, no other address does (127.0.0.2 stands for any: a listener on 0.0.0.0 would take it)', async () => {
    const cb = await loopback({ port: 0, now })();
    try {
      const port = Number(new URL(cb.uri).port);
      assert.equal(await listening(port, '127.0.0.1'), true);
      assert.equal(await listening(port, '127.0.0.2'), false);
    } finally {
      cb.close();
    }
  });

  test('[::1]:<port> is held too while a sign-in waits, so that no other local process answers a browser that tries ::1 first for localhost', async (tc) => {
    const cb = await loopback({ port: 0, now })();
    try {
      const port = Number(new URL(cb.uri).port);
      const other = netServer();
      const got = await new Promise<string>((resolve) => {
        other.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? e.message));
        other.listen(port, '::1', () => resolve('bound'));
      });
      if (got === 'bound') await new Promise((res) => other.close(res));
      if (got === 'EADDRNOTAVAIL' || got === 'EAFNOSUPPORT') return void tc.skip('this machine has no IPv6 loopback');
      assert.equal(got, 'EADDRINUSE');
    } finally {
      cb.close();
    }
  });
});

// ── 5.3 the sign-in files ───────────────────────────────────────────────────────────────────────

describe('the sign-in files (task 5.3)', () => {
  test('signins/<org>/<digest>.json: the directory 0700, the file 0600, written by a temporary file and a rename; orgs.json 0600', async () => {
    const vm = node('vm');
    const { calls } = await touched(vm.dir, () => joined(vm, idpBluefin, OWEN));
    const mode = (p: string): number => statSync(p).mode & 0o777;
    assert.equal(mode(signinsDir(vm.dir)), 0o700);
    assert.equal(mode(signinsDir(vm.dir, 'bluefin')), 0o700);
    const files = readdirSync(signinsDir(vm.dir, 'bluefin'));
    assert.deepEqual(files, [`${createHash('sha256').update(`cli\n${OWEN}`).digest('base64url')}.json`]);
    assert.equal(mode(pathJoin(signinsDir(vm.dir, 'bluefin'), files[0]!)), 0o600);
    assert.equal(mode(orgsPath(vm.dir)), 0o600);
    assert.deepEqual(readdirSync(vm.dir).sort(), ['orgs.json', 'signins'], 'no temporary file left');
    const writes = calls.filter((c) => c.startsWith('writeFileSync'));
    assert.ok(writes.length && writes.every((c) => c.endsWith('.tmp')), 'every write goes to a temporary file');
  });

  test('two people at the command line keep two files; the same person signing in again replaces their own', async () => {
    const server = node('server');
    await joined(server, idpBluefin, MIRA);
    await signedIn(server, 'bluefin', idpBluefin, OWEN);
    assert.deepEqual(signInsOf('bluefin', { dir: server.dir }).map((s) => s.person).sort(), [MIRA, OWEN]);
    t = T0 + H;
    await signedIn(server, 'bluefin', idpBluefin, OWEN);
    const all = signInsOf('bluefin', { dir: server.dir });
    assert.equal(all.length, 2);
    assert.equal(all.find((s) => s.person === OWEN)!.until, T0 + 13 * H);
  });

  // The scenario asks a failed sign-in's line for the person's e-mail and a fingerprint too: a renewal that fails has
  // both (its sign-in is known), a new sign-in that fails proved nobody and kept nothing to fingerprint, so its line
  // names the organisation and why. The scenario's text is to say so (reported to the integrator).
  test('Scenario: Logs — a sign-in succeeds, is renewed or fails: the lines of a sign-in, a renewal and a failed renewal name the organisation, the person\'s e-mail and a fingerprint; a failed new sign-in names the organisation and why; no token, code, verifier or refresh token is in any log line, notice or error text', async () => {
    const server = node('server');
    const whys: string[] = [];
    await joined(server, idpBluefin, MIRA);
    idpBluefin.claims = { nonce: 'not-the-commitment' };
    const bad = await signIn('bluefin', viaLoopback(), deps(server));
    if (!bad.ok) whys.push(bad.why);
    idpBluefin.claims = {};
    await signedIn(server, 'bluefin', idpBluefin, OWEN);
    const ctx = ctxOf(server, 'bluefin');
    t = T0 + 6 * H;
    await renewSignIns([ctx], deps(server)); // both renewed
    idpBluefin.unreachable = true;
    t = T0 + 12 * H;
    await renewSignIns([ctx], deps(server)); // tried, to come again
    idpBluefin.unreachable = false;
    idpBluefin.refuseRefresh = true;
    t = T0 + 13 * H;
    await renewSignIns([ctx], deps(server)); // refused
    t = T0 + 18 * H;
    await renewSignIns([ctx], deps(server)); // lapsed
    const secrets = [...idpBluefin.issued, ...idpBluefin.requests.token.flatMap((r) => [r.get('code_verifier'), r.get('code'), r.get('refresh_token')])].filter((x): x is string => !!x);
    assert.ok(secrets.length > 10);
    const texts = [...lines, ...alerts, ...said, ...whys];
    for (const text of texts) for (const secret of secrets) assert.ok(!text.includes(secret), `a secret in: ${text}`);
    const fp = /\b[0-9a-f]{8}\b/;
    const signedInLine = lines.find((l) => l.startsWith(`organisation bluefin: ${OWEN} signed in on this machine, sign-in `));
    assert.match(signedInLine ?? '', fp);
    for (const what of ['renewed', 'cannot be reached', 'refused to renew']) {
      const l = lines.find((x) => x.includes(OWEN) && x.includes(what));
      assert.ok(l?.startsWith('organisation bluefin: ') && fp.test(l), what);
    }
    assert.ok(alerts.some((a) => a.includes('lapsed')));
    for (const a of alerts) assert.match(a, /^organisation bluefin: (owen|mira)@bluefin\.example's sign-in [0-9a-f]{8} /);
    assert.equal(whys.length, 1);
    assert.ok(lines.includes(`organisation bluefin: a sign-in on this machine failed: ${whys[0]}`));
    assert.match(whys[0]!, /^The sign-in to bluefin did not verify: /);
  });

  test('Scenario: Export — deploy.sh runtime-files names neither orgs.json, org-keys/ nor signins/', () => {
    const root = new URL('../../', import.meta.url).pathname;
    const slug = `zz-org-node-test-${process.pid}`;
    const overlay = `${root}infra/${slug}`;
    mkdirSync(overlay, { recursive: true });
    try {
      writeFileSync(`${overlay}/deploy.env`, 'DEPLOY_HOST=h\nDEPLOY_USER=deployer\nROOT_USER=root\nREMOTE_DIR=/var/www/coach-aven\nSERVICE_NAME=coach-aven\n');
      const out = execFileSync('bash', [`${root}infra/deploy/deploy.sh`, slug, 'runtime-files'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      assert.match(out, /^required /);
      assert.doesNotMatch(out, /orgs\.json|org-keys|signins/);
    } finally {
      rmSync(overlay, { recursive: true, force: true });
    }
  });

  test('the ops repository template ignores orgs.json, org-keys/ and signins/, and so does a checkout that is its own installation directory', () => {
    const ignore = readFileSync(new URL('../../infra/deploy/ops.example/.gitignore', import.meta.url), 'utf8').split('\n');
    for (const x of ['orgs.json', 'org-keys/', 'signins/']) assert.ok(ignore.includes(x), x);
    // without AVEN_DIR the installation directory is the checkout (src/paths.ts): neither an organisation's key nor a refresh token may be staged
    const root = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8').split('\n');
    for (const x of ['/orgs.json', '/org-keys/', '/signins/']) assert.ok(root.includes(x), x);
  });
});

// ── 5.4 renewal ─────────────────────────────────────────────────────────────────────────────────

/** A provider of its own, for a test that disables somebody for good or needs another entry named `bluefin`. */
async function ownProvider(path: string, more: Partial<FakeProviderOptions> = {}): Promise<FakeIdp> {
  const p = await startFakeProvider({ name: 'bluefin', issuerPath: path, now, people: [{ email: MIRA, groups: ['staff', 'operators'] }, { email: SAM, groups: ['staff', 'support'] }], ...more });
  providers.push(p);
  return p;
}
async function closeOwn(p: FakeIdp): Promise<void> {
  providers.splice(providers.indexOf(p), 1);
  await p.close();
}
const fileOf = (n: TestNode, org: string, person: string) => {
  const d = signinsDir(n.dir, org);
  const files = readdirSync(d).map((f) => JSON.parse(readFileSync(pathJoin(d, f), 'utf8')));
  return files.find((f) => f.person === person);
};

describe('renewal (task 5.4)', () => {
  test('Scenario: A server stays signed in — at six of its twelve hours the provider answers: the proof keeps its first token, gains the new one, and lasts twelve hours from it', async () => {
    const server = node('server');
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    await joined(server, idpBluefin, MIRA);
    const ctx = ctxOf(server, 'bluefin');
    const first = fileOf(server, 'bluefin', MIRA).proof.first;
    t = T0 + 6 * H - 1;
    const asked = idpBluefin.requests.token.length;
    await renewSignIns([ctx], deps(server));
    assert.equal(idpBluefin.requests.token.length, asked, 'not before half the lifetime');
    t = T0 + 6 * H;
    await renewSignIns([ctx], deps(server));
    const f = fileOf(server, 'bluefin', MIRA);
    assert.equal(f.proof.first, first);
    assert.equal(claimsOf(f.proof.newest).iat, (T0 + 6 * H) / 1000);
    assert.equal(claimsOf(f.proof.newest).auth_time, claimsOf(first).auth_time);
    assert.equal(f.until, T0 + 18 * H);
    t = T0 + 17 * H;
    const v = await asks(laptop, 'bluefin', server, MIRA);
    assert.deepEqual(v.ok && v.signIn.person, MIRA);
    t = T0 + 18 * H - 1;
    assert.equal((await asks(laptop, 'bluefin', server, MIRA)).ok, true);
    t = T0 + 18 * H;
    assert.equal((await asks(laptop, 'bluefin', server, MIRA)).ok, false, 'twelve hours from the renewed token, and never after');
  });

  test('Scenario: A rogue node renews too — a sign-in renewed for as long as the provider answers; no clock of the node\'s own ends it (R2)', async () => {
    const stray = node('stray');
    const server = node('server');
    await joined(server, idpBluefin, MIRA);
    await joined(stray, idpBluefin, OWEN);
    const ctx = ctxOf(stray, 'bluefin');
    for (let i = 1; i <= 120; i++) {
      t = T0 + i * 6 * H; // thirty days
      await renewSignIns([ctx], deps(stray));
    }
    const v = await asks(server, 'bluefin', stray, OWEN);
    assert.ok(v.ok && v.signIn?.person === OWEN, 'still a proof of Owen after thirty days');
    // only the provider ends it
    idpBluefin.refuseRefresh = true;
    t += 6 * H;
    await renewSignIns([ctx], deps(stray));
    t += 6 * H;
    assert.equal(proofFor(ctx, OWEN, { dir: stray.dir, now }), undefined);
    assert.equal((await asks(server, 'bluefin', stray, OWEN)).ok, false);
  });

  test('a renewed token counts only with the first\'s auth_time: another one ends renewing, and the proof is kept as it was', async () => {
    const vm = node('vm');
    await joined(vm, idpBluefin, OWEN);
    const ctx = ctxOf(vm, 'bluefin');
    idpBluefin.claims = { auth_time: (T0 + 5 * H) / 1000 };
    t = T0 + 6 * H;
    await renewSignIns([ctx], deps(vm));
    const f = fileOf(vm, 'bluefin', OWEN);
    assert.equal(f.proof.newest, undefined);
    assert.equal(f.until, T0 + 12 * H);
    assert.match(f.ended, /auth_time/);
    assert.deepEqual(signInsOf('bluefin', { dir: vm.dir }).map((s) => s.renewing), [false]);
    idpBluefin.claims = {};
    t = T0 + 7 * H;
    const asked = idpBluefin.requests.token.length;
    await renewSignIns([ctx], deps(vm));
    assert.equal(idpBluefin.requests.token.length, asked, 'renewing ended');
  });

  test('Scenario: A disabled account gets no new sign-in — the provider refuses, the node stops renewing, and the sign-in lapses at its end', async () => {
    const idp = await ownProvider('/bluefin-disabled');
    try {
      const server = node('server');
      await joined(server, idp, SAM);
      const ctx = ctxOf(server, 'bluefin');
      idp.disable(SAM);
      t = T0 + 6 * H;
      await renewSignIns([ctx], deps(server));
      const [s] = signInsOf('bluefin', { dir: server.dir });
      assert.equal(s!.renewing, false);
      assert.match(s!.ended!, /refused/);
      assert.equal(s!.until, T0 + 12 * H);
      const asked = idp.requests.token.length;
      t = T0 + 9 * H;
      await renewSignIns([ctx], deps(server));
      assert.equal(idp.requests.token.length, asked, 'no second try');
      t = T0 + 12 * H - 1;
      assert.ok(proofFor(ctx, SAM, { dir: server.dir, now }));
      t = T0 + 12 * H;
      assert.equal(proofFor(ctx, SAM, { dir: server.dir, now }), undefined);
    } finally {
      await closeOwn(idp);
    }
  });

  test('Scenario: The provider cannot be reached — tried again with a growing delay; the operators are told once when an hour is left, and once at the lapse', async () => {
    const vm = node('vm');
    await joined(vm, idpBluefin, OWEN);
    const ctx = ctxOf(vm, 'bluefin');
    idpBluefin.unreachable = true;
    const tries: number[] = [];
    const before = (): number => fileOf(vm, 'bluefin', OWEN).tries ?? 0;
    for (t = T0 + 6 * H; t < T0 + 6 * H + 20 * MIN; t += 30_000) {
      const n = before();
      await renewSignIns([ctx], deps(vm));
      if (before() > n) tries.push((t - T0 - 6 * H) / MIN);
    }
    assert.deepEqual(tries, [0, 1, 3, 7, 15], 'after 1, 2, 4, 8 minutes');
    assert.equal(retryDelay(10), RETRY_MAX_MS);
    assert.deepEqual(alerts, []);
    t = T0 + 11 * H;
    await renewSignIns([ctx], deps(vm));
    await renewSignIns([ctx], deps(vm));
    assert.equal(alerts.length, 1);
    assert.match(alerts[0]!, /^organisation bluefin: owen@bluefin\.example's sign-in [0-9a-f]{8} \(on this machine\) ends at 2026-12-10T21:00:00\.000Z, in under an hour, without a renewal/);
    t = T0 + 12 * H;
    await renewSignIns([ctx], deps(vm));
    t = T0 + 12 * H + 30 * MIN;
    await renewSignIns([ctx], deps(vm));
    assert.equal(alerts.length, 2);
    assert.match(alerts[1]!, /lapsed at 2026-12-10T21:00:00\.000Z/);
    // the provider answers again: the sign-in is renewed, and the notices may come again
    idpBluefin.unreachable = false;
    t = T0 + 13 * H;
    await renewSignIns([ctx], deps(vm));
    const f = fileOf(vm, 'bluefin', OWEN);
    assert.deepEqual([f.until, f.tries, f.told], [T0 + 25 * H, undefined, undefined]);
  });

  test('Scenario: A node with no alert channel — an hour left without a renewal is one log line, and the sign-in shows as ending', async () => {
    const vm = node('vm');
    await joined(vm, idpBluefin, OWEN);
    const ctx = ctxOf(vm, 'bluefin');
    idpBluefin.refuseRefresh = true;
    t = T0 + 6 * H;
    const { alert: _no, ...noChannel } = deps(vm);
    await renewSignIns([ctx], noChannel);
    lines = [];
    t = T0 + 11 * H + 30 * MIN;
    await renewSignIns([ctx], noChannel);
    await renewSignIns([ctx], noChannel);
    assert.equal(lines.filter((l) => l.includes('in under an hour')).length, 1);
    assert.deepEqual(signInsOf('bluefin', { dir: vm.dir }).map((s) => [s.person, s.until, s.renewing]), [[OWEN, T0 + 12 * H, false]]);
  });

  test('removalNoNewSignInTest', async () => {
    const idp = await ownProvider('/bluefin-removal');
    try {
      // init: server holds bluefin, Mira (its operator) signed in at its command line
      const server = node('server');
      await joined(server, idp, MIRA);
      // removalStart: signIn("server", "sam", "bluefin"), disable("idpBluefin", "sam"),
      // expect provenGroups("server", "bluefin", "server", "sam").contains("support")
      await signedIn(server, 'bluefin', idp, SAM);
      idp.disable(SAM);
      const v = await asks(server, 'bluefin', server, SAM);
      assert.ok(v.ok && v.signIn?.person === SAM && v.signIn.groups.includes('support'));
      // signIn("server", "sam", "bluefin").fail(): no new sign-in, and nothing new kept
      const files = readdirSync(signinsDir(server.dir, 'bluefin')).sort();
      const sams = fileOf(server, 'bluefin', SAM);
      idp.signInAs(SAM);
      const r = await signIn('bluefin', viaLoopback(), deps(server));
      assert.deepEqual(r, { ok: false, why: 'The provider of bluefin refused the sign-in (access_denied).' });
      assert.deepEqual(readdirSync(signinsDir(server.dir, 'bluefin')).sort(), files);
      assert.deepEqual(fileOf(server, 'bluefin', SAM), sams);
    } finally {
      await closeOwn(idp);
    }
  });

  test('an organisation whose entry names no provider is skipped by the renewal pass: nothing is asked of any provider, and the others are renewed', async () => {
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    await joined(laptop, idpHarbor, 'owen@harbor.example');
    const [b, h] = contexts(laptop);
    const { sig: _, issuer: _i, clientId: _c, operators: _o, groupsClaim: _g, signInHours: _h, ...bare } = b!.entry;
    const bare0 = { ...b!, entry: signEntry({ ...bare, number: bare.number + 1 }, idpBluefin.org.key) };
    const before = fileOf(laptop, 'bluefin', OWEN);
    const asked = idpBluefin.requests.token.length;
    t = T0 + 6 * H;
    await renewSignIns([bare0, h!], deps(laptop));
    assert.equal(idpBluefin.requests.token.length, asked, 'the provider the entry no longer names is not asked');
    assert.deepEqual(fileOf(laptop, 'bluefin', OWEN), before);
    assert.equal(fileOf(laptop, 'harbor', 'owen@harbor.example').until, T0 + 18 * H);
  });

  test('Scenario: The organisation shortens its sign-ins — 12 hours become 4: the sign-in ends at +4h by the node\'s own word too, and is renewed from +2h, not from +10h; 4 become 24: it lasts 24 hours from its newest token', async () => {
    const idp = await ownProvider('/bluefin-hours');
    try {
      const vm = node('vm');
      await joined(vm, idp, MIRA);
      const until = (): number => signInsOf('bluefin', { dir: vm.dir, now })[0]!.until;
      const hours = (number: number, signInHours: number): void => {
        const { sig: _, ...entry } = ctxOf(vm, 'bluefin').entry;
        assert.ok(takeEntry(signEntry({ ...entry, number, signInHours }, idp.org.key), { dir: vm.dir, log, now }));
      };
      assert.equal(until(), T0 + 12 * H);
      const refreshes = (): number => idp.requests.token.filter((q) => q.get('grant_type') === 'refresh_token').length;
      hours(5, 4);
      assert.equal(until(), T0 + 4 * H);
      assert.deepEqual(accountsOf(ctxOf(vm, 'bluefin'), MACHINE, { dir: vm.dir, now }), [{ person: MIRA, until: T0 + 4 * H }]);
      t = T0 + 2 * H - MIN;
      await renewSignIns([ctxOf(vm, 'bluefin')], deps(vm));
      assert.equal(refreshes(), 0);
      t = T0 + 2 * H;
      await renewSignIns([ctxOf(vm, 'bluefin')], deps(vm));
      assert.deepEqual([refreshes(), until()], [1, T0 + 6 * H]);
      assert.deepEqual([fileOf(vm, 'bluefin', MIRA).until, fileOf(vm, 'bluefin', MIRA).hours], [T0 + 6 * H, 4]);
      // Not renewed in time: at its end by the new hours it proves nobody, as every other node counts it.
      t = T0 + 6 * H;
      assert.equal(proofFor(ctxOf(vm, 'bluefin'), MIRA, { dir: vm.dir, now }), undefined);
      hours(6, 24);
      assert.equal(until(), T0 + 26 * H);
      assert.ok(proofFor(ctxOf(vm, 'bluefin'), MIRA, { dir: vm.dir, now }));
    } finally {
      await idp.close();
    }
  });

  test('a one-hour entry: renewed at each half hour, it tells nobody while the provider answers; refused, it tells once that an hour is left, then at the lapse', async () => {
    const idp = await ownProvider('/bluefin-short', { signInHours: 1 });
    try {
      const vm = node('vm');
      await joined(vm, idp, MIRA);
      const ctx = ctxOf(vm, 'bluefin');
      for (t = T0; t <= T0 + 2 * H; t += MIN) await renewSignIns([ctx], deps(vm));
      assert.equal(fileOf(vm, 'bluefin', MIRA).until, T0 + 3 * H, 'renewed at 0:30, 1:00, 1:30 and 2:00');
      assert.deepEqual(alerts, []);
      idp.refuseRefresh = true;
      for (; t <= T0 + 4 * H; t += MIN) await renewSignIns([ctx], deps(vm));
      assert.equal(alerts.length, 2);
      assert.match(alerts[0]!, /ends at 2026-12-10T12:00:00\.000Z, in under an hour, without a renewal \(the provider refused to renew it/);
      assert.match(alerts[1]!, /lapsed at 2026-12-10T12:00:00\.000Z/);
    } finally {
      await closeOwn(idp);
    }
  });

  test('a refresh answered before the provider\'s keys could be read keeps the rotated refresh token: the retry renews', async () => {
    const vm = node('vm');
    await joined(vm, idpBluefin, OWEN);
    const ctx = ctxOf(vm, 'bluefin');
    const real = keysOf(fetchAll, now);
    let failing = true;
    const keys: KeysOf = (entry, kids) => (failing ? Promise.reject(new Error("The keys of bluefin's provider cannot be read: fetch failed")) : real(entry, kids));
    const spent = fileOf(vm, 'bluefin', OWEN).refreshToken;
    t = T0 + 6 * H;
    await renewSignIns([ctx], { ...deps(vm), keys });
    const f = fileOf(vm, 'bluefin', OWEN);
    assert.deepEqual([f.tries, f.until, f.ended, f.proof.newest], [1, T0 + 12 * H, undefined, undefined]);
    assert.notEqual(f.refreshToken, spent, 'the rotated refresh token is kept');
    failing = false;
    t = T0 + 6 * H + MIN;
    await renewSignIns([ctx], { ...deps(vm), keys });
    const g = fileOf(vm, 'bluefin', OWEN);
    assert.deepEqual([g.tries, g.until, g.ended], [undefined, T0 + 18 * H + MIN, undefined]);
  });

  test('a renewed token of another person (another e-mail, or another subject), or none at all, ends renewing; the proof is kept as it was', async () => {
    for (const [change, why] of [
      [() => (idpBluefin.claims = { email: 'eve@bluefin.example' }), /^the renewed token names eve@bluefin\.example$/],
      [() => (idpBluefin.claims = { sub: 'sub-somebody-else' }), /different subjects/],
      [() => (idpBluefin.refreshWithoutIdToken = true), /^the provider refused to renew it: the provider renewed without an ID token$/],
    ] as const) {
      const vm = node('vm');
      t = T0;
      idpBluefin.claims = {};
      idpBluefin.refreshWithoutIdToken = false;
      await joined(vm, idpBluefin, OWEN);
      const ctx = ctxOf(vm, 'bluefin');
      change();
      t = T0 + 6 * H;
      await renewSignIns([ctx], deps(vm));
      const f = fileOf(vm, 'bluefin', OWEN);
      assert.match(f.ended, why);
      assert.deepEqual([f.proof.newest, f.until], [undefined, T0 + 12 * H]);
      assert.deepEqual(signInsOf('bluefin', { dir: vm.dir }).map((s) => s.renewing), [false]);
    }
  });

  test('the provider\'s keys are kept across calls: three sign-ins read them once, and a renewal pass over the three once more an hour on', async () => {
    const server = node('server');
    holds(server, idpBluefin);
    let reads = 0;
    const counting: typeof fetch = (input, init) => {
      if (new URL(input instanceof Request ? input.url : String(input)).pathname.endsWith('/keys')) reads++;
      return fetchAll(input, init);
    };
    const d = (): ReturnType<typeof deps> => deps(server, { fetch: counting });
    idpBluefin.signInAs(MIRA);
    ok(await signIn('bluefin', viaLoopback(), d()));
    for (const who of [OWEN, SAM]) {
      idpBluefin.signInAs(who);
      ok(await signIn('bluefin', viaLoopback(), d()));
    }
    assert.equal(reads, 1, 'three sign-ins verified, the keys read once');
    const ctx = ctxOf(server, 'bluefin');
    t = T0 + 6 * H;
    await renewSignIns([ctx], d());
    assert.deepEqual(signInsOf('bluefin', { dir: server.dir }).map((s) => s.until), [T0 + 18 * H, T0 + 18 * H, T0 + 18 * H]);
    assert.equal(reads, 2, 'the keys six hours old: read again, once for the three');
  });

  test('Contexts on one node stay apart in renewal too: a context read before a leave and a join of another entry under the same name sends the new stay\'s refresh token nowhere', async () => {
    const idpB = await ownProvider('/bluefin-b');
    try {
      const server = node('server');
      await joined(server, idpBluefin, MIRA);
      const stale = ctxOf(server, 'bluefin');
      assert.deepEqual(leave('bluefin', { dir: server.dir, log }), { ok: true, ended: false });
      await joined(server, idpB, MIRA);
      assert.notEqual((ctxOf(server, 'bluefin')).id, stale.id);
      const [file] = readdirSync(signinsDir(server.dir, 'bluefin'));
      const before = readFileSync(pathJoin(signinsDir(server.dir, 'bluefin'), file!), 'utf8');
      const [askedA, askedB] = [idpBluefin.requests.token.length, idpB.requests.token.length];
      t = T0 + 6 * H;
      await renewSignIns([stale], deps(server));
      assert.deepEqual([idpBluefin.requests.token.length, idpB.requests.token.length], [askedA, askedB], 'nothing sent to either issuer');
      assert.equal(readFileSync(pathJoin(signinsDir(server.dir, 'bluefin'), file!), 'utf8'), before);
    } finally {
      await closeOwn(idpB);
    }
  });

  test('a leave while a renewal waits on the provider: the pass goes on to the other organisations, and the left one stays gone', async () => {
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    await joined(laptop, idpHarbor, 'owen@harbor.example');
    const ctxs = contexts(laptop);
    assert.deepEqual(ctxs.map((c) => c.name), ['bluefin', 'harbor']);
    const refreshing = fileOf(laptop, 'bluefin', OWEN).refreshToken;
    const leaving: typeof fetch = (input, init) => {
      if (new URLSearchParams(String(init?.body ?? '')).get('refresh_token') === refreshing) leave('bluefin', { dir: laptop.dir, log });
      return fetchAll(input, init);
    };
    t = T0 + 6 * H;
    await renewSignIns(ctxs, { ...deps(laptop), fetch: leaving });
    assert.deepEqual(contexts(laptop).map((c) => c.name), ['harbor']);
    assert.equal(existsSync(signinsDir(laptop.dir, 'bluefin')), false, 'the left organisation stays gone');
    assert.equal(fileOf(laptop, 'harbor', 'owen@harbor.example').until, T0 + 18 * H, 'harbor renewed in the same pass');
    assert.ok(lines.some((l) => new RegExp(`^organisation bluefin: ${OWEN}'s sign-in [0-9a-f]{8} \\(on this machine\\): the sign-in was deleted or replaced while it renewed`).test(l)));
  });

  test('a sign-in whose renewal cannot be written is one log line without a token, and the pass goes on to the other organisations', async (tc) => {
    if (process.getuid?.() === 0) return void tc.skip('root writes into a read-only directory');
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    await joined(laptop, idpHarbor, 'owen@harbor.example');
    const ctxs = contexts(laptop);
    const before = fileOf(laptop, 'bluefin', OWEN);
    chmodSync(signinsDir(laptop.dir, 'bluefin'), 0o500);
    try {
      t = T0 + 6 * H;
      await renewSignIns(ctxs, deps(laptop));
    } finally {
      chmodSync(signinsDir(laptop.dir, 'bluefin'), 0o700);
    }
    assert.deepEqual(fileOf(laptop, 'bluefin', OWEN), before);
    assert.equal(fileOf(laptop, 'harbor', 'owen@harbor.example').until, T0 + 18 * H, 'harbor renewed in the same pass');
    const line = lines.find((l) => l.startsWith('organisation bluefin: renewing sign-in '));
    assert.match(line ?? '', /^organisation bluefin: renewing sign-in [0-9a-f]{8} failed: EACCES/);
    for (const secret of idpBluefin.issued) assert.ok(!line!.includes(secret));
  });

  test('a leave and a join while a renewal waits: the old stay\'s sign-in is not written into the new one', async () => {
    const server = node('server');
    await joined(server, idpBluefin, MIRA);
    await signedIn(server, 'bluefin', idpBluefin, SAM);
    const ctx = ctxOf(server, 'bluefin');
    const oldMira = fileOf(server, 'bluefin', MIRA).proof.first;
    const samsRefresh = fileOf(server, 'bluefin', SAM).refreshToken;
    let rejoined = false;
    const rejoining: typeof fetch = async (input, init) => {
      if (!rejoined && new URLSearchParams(String(init?.body ?? '')).get('refresh_token') === samsRefresh) {
        rejoined = true;
        leave('bluefin', { dir: server.dir, log });
        await joined(server, idpBluefin, MIRA);
      }
      return fetchAll(input, init);
    };
    t = T0 + 6 * H;
    await renewSignIns([ctx], { ...deps(server), fetch: rejoining });
    assert.ok(rejoined);
    assert.deepEqual(signInsOf('bluefin', { dir: server.dir }).map((s) => [s.person, s.until]), [[MIRA, T0 + 18 * H]]);
    assert.notEqual(fileOf(server, 'bluefin', MIRA).proof.first, oldMira, 'the new stay\'s own sign-in');
    assert.equal(proofFor(ctx, SAM, { dir: server.dir, now }), undefined, 'nothing of Sam in the new stay');
  });
});

// ── 5.6 the proof an envelope carries ───────────────────────────────────────────────────────────

describe('proofFor (task 5.6)', () => {
  test('Scenario: Asking after signing out — Sam\'s ask carries Sam\'s proof and nobody else\'s; a routine\'s names nobody and carries none; after Sam signs out his asks carry none', async () => {
    const server = node('server');
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    await joined(server, idpBluefin, MIRA);
    t = T0 + MIN;
    await signedIn(server, 'bluefin', idpBluefin, SAM);
    const ctx = ctxOf(server, 'bluefin');
    assert.equal(proofFor(ctx, SAM, { dir: server.dir, now })!.person, SAM);
    const sams = await asks(laptop, 'bluefin', server, SAM);
    assert.ok(sams.ok);
    assert.deepEqual(sams.signIn, { person: SAM, groups: ['staff', 'support'] });
    // Mira is signed in there too: her proof is hers, and Sam's ask never carries it
    const miras = proofFor(ctx, MIRA, { dir: server.dir, now })!;
    assert.equal(miras.person, MIRA);
    assert.notEqual(miras.proof.first, proofFor(ctx, SAM, { dir: server.dir, now })!.proof.first);
    // nobody, or somebody who is signed in nowhere here: no proof at all, not a fallback
    assert.equal(proofFor(ctx, undefined, { dir: server.dir, now }), undefined);
    assert.equal(proofFor(ctx, 'nora@bluefin.example', { dir: server.dir, now }), undefined);
    assert.equal((await asks(laptop, 'bluefin', server, 'nora@bluefin.example')).ok, false);
    // `signOut` deletes the sign-in's file: here by hand
    rmSync(pathJoin(signinsDir(server.dir, 'bluefin'), `${createHash('sha256').update(`cli\n${SAM}`).digest('base64url')}.json`));
    assert.equal(proofFor(ctx, SAM, { dir: server.dir, now }), undefined, 'Mira\'s proof is not offered in his place');
    assert.equal((await asks(laptop, 'bluefin', server, SAM)).ok, false, 'laptop proves nothing about Sam');
    assert.ok(proofFor(ctx, MIRA, { dir: server.dir, now }), 'Mira is still signed in');
  });

  test('a proof is carried only while it is in force; a person is matched by their chat identity or the e-mail they proved at the command line', async () => {
    const vm = node('vm');
    await joined(vm, idpBluefin, OWEN);
    const ctx = ctxOf(vm, 'bluefin');
    assert.equal(proofFor(ctx, 'Owen@Bluefin.example', { dir: vm.dir, now })?.person, OWEN);
    t = T0 + 12 * H;
    assert.equal(proofFor(ctx, OWEN, { dir: vm.dir, now }), undefined);
    assert.equal(proofFor(ctx, undefined, { dir: vm.dir, now }), undefined);
  });

  test('Scenario: Two organisations on one laptop — the proofs of one context never travel in the other\'s', async () => {
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    await joined(laptop, idpHarbor, 'owen@harbor.example');
    const [b, h] = [ctxOf(laptop, 'bluefin'), ctxOf(laptop, 'harbor')];
    assert.notEqual(b.id, h.id);
    assert.equal(proofFor(b, OWEN, { dir: laptop.dir, now })!.proof.org, b.id);
    assert.equal(proofFor(h, 'owen@harbor.example', { dir: laptop.dir, now })!.proof.org, h.id);
    assert.equal(proofFor(h, OWEN, { dir: laptop.dir, now }), undefined, 'Owen\'s Bluefin address is nobody\'s in Harbor');
  });

  test('a sign-in file of another organisation put into this one\'s directory is not carried: its proof names another id', async () => {
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    await joined(laptop, idpHarbor, 'owen@harbor.example');
    const [b, h] = [ctxOf(laptop, 'bluefin'), ctxOf(laptop, 'harbor')];
    const [file] = readdirSync(signinsDir(laptop.dir, 'harbor'));
    fs.copyFileSync(pathJoin(signinsDir(laptop.dir, 'harbor'), file!), pathJoin(signinsDir(laptop.dir, 'bluefin'), 'other.json'));
    assert.equal(proofFor(b, 'owen@harbor.example', { dir: laptop.dir, now }), undefined);
    assert.ok(proofFor(h, 'owen@harbor.example', { dir: laptop.dir, now }));
  });
});

// ── 7.3 the machine's own chat ───────────────────────────────────────────────────────────────

describe('The machine\'s own chat is the machine\'s user (task 7.3, D13)', () => {
  // The chat of a machine with one local person names nobody an organisation knows: its asks carry the proof of
  // the person `commandLineSigner` answers, as theirs, and of nobody when it answers none.
  const localAsk = (ctx: Awaited<ReturnType<typeof ctxOf>>, dir: string) => proofFor(ctx, commandLineSigner(ctx, { dir, now }), { dir, now });

  test('one: the local person\'s asks carry the proof of the one command-line sign-in, as that person\'s', async () => {
    const [laptop, server] = [node('laptop'), node('server')];
    await joined(laptop, idpBluefin, OWEN);
    await joined(server, idpBluefin, MIRA);
    const ctx = ctxOf(laptop, 'bluefin');
    assert.equal(commandLineSigner(ctx, { dir: laptop.dir, now }), OWEN);
    assert.equal(localAsk(ctx, laptop.dir)!.person, OWEN);
    // and the server proves Owen from it: the same answer the command line gives without `--as`
    const asked = await asks(server, 'bluefin', laptop, commandLineSigner(ctx, { dir: laptop.dir, now }));
    assert.deepEqual(asked.ok && asked.signIn?.person, OWEN);
  });

  test('none: nobody signed in at the command line, or the one sign-in has ended: the asks name nobody', async () => {
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    const ctx = ctxOf(laptop, 'bluefin');
    t = T0 + 12 * H; // past the sign-in's hours
    assert.equal(commandLineSigner(ctx, { dir: laptop.dir, now }), undefined);
    assert.equal(localAsk(ctx, laptop.dir), undefined, 'no sign-in in force: no proof at all');
    // an organisation the node holds no sign-in in
    const other = { ...ctx, name: 'harbor' };
    assert.equal(commandLineSigner(other, { dir: laptop.dir, now }), undefined);
  });

  test('two: several people signed in at the command line: the chat acts for nobody of the organisation', async () => {
    const laptop = node('laptop');
    await joined(laptop, idpBluefin, OWEN);
    t = T0 + MIN;
    await signedIn(laptop, 'bluefin', idpBluefin, SAM);
    const ctx = ctxOf(laptop, 'bluefin');
    assert.equal(commandLineSigner(ctx, { dir: laptop.dir, now }), undefined);
    assert.equal(localAsk(ctx, laptop.dir), undefined, 'the node is a member node by its admission, and the chat\'s asks carry no proof and name nobody');
  });
});


// ── the hub's page as the way back; a chat person's sign-in (tasks 4.4, 5.5; design D5, D9) ───────────────────────
// The hub is this file: the provider sends the "browser" to `https://hub.example/signin`, the test reads where, and
// hands the node what the page would hand on once the person went on (`deliver`, as the hub client does with a
// `signin` frame). The page itself, and what it refuses to hand on, is tested in workerd (hub/test/hub.test.ts).
describe("the hub's page as the way back, and a chat person's sign-in (tasks 4.4, 5.5)", () => {
  const SAM_CHAT = 'slack:U0SAM';
  const hubOf = (n: TestNode): HubPage => hubPage('wss://hub.example', n.name, { now });
  /** The address a sign-in hands out, when it does. */
  function opened(): { url: Promise<URL>; open: (u: URL) => void } {
    let open!: (u: URL) => void;
    const url = new Promise<URL>((resolve) => (open = resolve));
    return { url, open };
  }
  /** The person's browser as far as the hub's page: what the provider sent there, as the page reads it. */
  async function atHubPage(idp: FakeIdp, url: URL): Promise<SignInAnswer> {
    const res = await idp.fetch(url, { redirect: 'manual' });
    const to = new URL(res.headers.get('location')!);
    assert.equal(`${to.origin}${to.pathname}`, 'https://hub.example/signin', 'the one address every node shares');
    const answer = parseSignInAnswer(Object.fromEntries(to.searchParams));
    assert.ok(answer, 'an answer the page hands on');
    return answer;
  }
  /** A sign-in begun for `forWho` over the hub's page: its outcome, and the answer waiting at the page. */
  async function begun(n: TestNode, page: HubPage, forWho: string, idp = idpBluefin): Promise<{ out: Promise<Outcome>; answer: SignInAnswer; url: URL }> {
    const o = opened();
    const out = signIn('bluefin', page.redirect, deps(n, { for: forWho, open: o.open }));
    const url = await o.url;
    return { out, url, answer: await atHubPage(idp, url) };
  }
  const filesOf = (n: TestNode): string[] => (existsSync(signinsDir(n.dir, 'bluefin')) ? readdirSync(signinsDir(n.dir, 'bluefin')).sort() : []);

  test("Scenario: A machine without a browser — the address returns to the hub's page with a state that names the node; the answer the hub hands over completes the sign-in with the node's own verifier", async () => {
    const server = node('server');
    await joined(server, idpBluefin, OWEN);
    const page = hubOf(server);
    assert.equal(page.uri, 'https://hub.example/signin');
    idpBluefin.signInAs(MIRA);
    const { out, url, answer } = await begun(server, page, SAM_CHAT);
    assert.equal(url.searchParams.get('redirect_uri'), 'https://hub.example/signin');
    assert.equal(url.searchParams.get('prompt'), 'login', 'a fresh authentication, as at the command line');
    assert.match(answer.state, SIGNIN_STATE_RE);
    assert.equal(signInNode(answer.state), 'server', 'the page reads whose connection to hand it to');
    assert.equal(page.deliver(answer), true);
    const r = await out;
    ok(r);
    assert.deepEqual([r.ok && r.org, r.ok && r.person, r.ok && r.until], ['bluefin', MIRA, T0 + 12 * H]);
    // Nothing listened on the node for it: no loopback port was opened.
    assert.ok(!lines.some((l) => l.includes(String(SIGNIN_PORT))));
  });

  test('One provider set-up for every node: two nodes on one hub share the address, and each takes only the answer of its own state', async () => {
    const server = node('server');
    const vm = node('vm');
    await joined(server, idpBluefin, OWEN);
    await joined(vm, idpBluefin, OWEN);
    const pages = { server: hubOf(server), vm: hubOf(vm) };
    assert.equal(pages.server.uri, pages.vm.uri);
    const a = await begun(server, pages.server, SAM_CHAT);
    const b = await begun(vm, pages.vm, 'web:mira@home.example');
    assert.deepEqual([signInNode(a.answer.state), signInNode(b.answer.state)], ['server', 'vm']);
    assert.equal(pages.vm.deliver(a.answer), false, 'a state another node issued');
    assert.equal(pages.server.deliver(a.answer), true);
    assert.equal(pages.vm.deliver(b.answer), true);
    ok(await a.out);
    ok(await b.out);
  });

  test('Scenario: Another address in the organisation, and Somebody else follows the address — the sign-in is kept for the chat person who started it, under the account that completed it, and the log line names both', async () => {
    const server = node('server');
    await joined(server, idpBluefin, OWEN);
    const page = hubOf(server);
    idpBluefin.signInAs(MIRA); // whoever completes it: Sam under another address, or Mira who followed his
    const { out, answer } = await begun(server, page, SAM_CHAT);
    page.deliver(answer);
    const r = await out;
    assert.equal(r.ok && r.person, MIRA);
    const kept = signInsOf('bluefin', { dir: server.dir, now }).find((s) => s.for === SAM_CHAT);
    assert.deepEqual([kept?.person, kept?.until], [MIRA, T0 + 12 * H]);
    assert.ok(filesOf(server).includes(`${signInDigest(SAM_CHAT, MIRA)}.json`), 'under the chat identity, whatever account it names');
    assert.equal(signInDigest(SAM_CHAT, MIRA), signInDigest(SAM_CHAT, OWEN));
    assert.ok(lines.some((l) => new RegExp(`^organisation bluefin: ${MIRA} signed in for ${SAM_CHAT}, sign-in [0-9a-f]{8}, until `).test(l)), lines.join('\n'));
    // Toward other nodes Sam's asks carry that proof and name that account (R2, on an honest node).
    const ctx = ctxOf(server, 'bluefin');
    assert.equal(proofFor(ctx, SAM_CHAT, { dir: server.dir, now })?.person, MIRA);
    assert.equal(proofFor(ctx, 'slack:U0NORA', { dir: server.dir, now })?.person, undefined, 'another chat person is nobody of the organisation');
  });

  test("Scenario: Signing in as another account — a chat person's later sign-in takes the earlier one's place; the machine's user keeps one per account", async () => {
    const server = node('server');
    await joined(server, idpBluefin, OWEN);
    const page = hubOf(server);
    const before = filesOf(server);
    for (const account of [OWEN, MIRA]) {
      idpBluefin.signInAs(account);
      t += MIN;
      const { out, answer } = await begun(server, page, SAM_CHAT);
      page.deliver(answer);
      ok(await out);
    }
    assert.equal(filesOf(server).length, before.length + 1, 'one file for the chat person');
    assert.deepEqual(signInsOf('bluefin', { dir: server.dir, now }).filter((s) => s.for === SAM_CHAT).map((s) => s.person), [MIRA]);
    // On the machine itself, two accounts are two people (two at one command line).
    idpBluefin.signInAs(MIRA);
    const m = await begun(server, page, MACHINE);
    page.deliver(m.answer);
    ok(await m.out);
    assert.deepEqual(machineUsers(ctxOf(server, 'bluefin'), { dir: server.dir, now }), [MIRA, OWEN]);
    assert.equal(commandLineSigner(ctxOf(server, 'bluefin'), { dir: server.dir, now }), undefined, 'several: the machine acts for nobody');
  });

  test('Scenario: Too late — a code that arrives after the ten minutes keeps nothing, and after a restart nothing waits for it', async () => {
    const server = node('server');
    await joined(server, idpBluefin, OWEN);
    const page = hubOf(server);
    const before = filesOf(server);
    const { out, answer } = await begun(server, page, SAM_CHAT);
    t += SIGNIN_WAIT_MS;
    page.deliver(answer);
    const r = await out;
    assert.deepEqual([r.ok, !r.ok && r.why], [false, EXPIRED]);
    assert.deepEqual(filesOf(server), before);
    assert.ok(lines.includes(`organisation bluefin: a sign-in for ${SAM_CHAT} failed: ${EXPIRED}`));
    // The bot restarted while one waited: its page is a new one, and the old state is nobody's.
    t = T0;
    const again = await begun(server, hubOf(server), SAM_CHAT);
    assert.equal(hubOf(server).deliver(again.answer), false);
    assert.deepEqual(filesOf(server), before);
  });

  test('Scenario: The same answer twice — a state works once', async () => {
    const server = node('server');
    await joined(server, idpBluefin, OWEN);
    const page = hubOf(server);
    const { out, answer } = await begun(server, page, SAM_CHAT);
    assert.equal(page.deliver(answer), true);
    assert.equal(page.deliver(answer), false);
    ok(await out);
    const kept = readFileSync(pathJoin(signinsDir(server.dir, 'bluefin'), `${signInDigest(SAM_CHAT, OWEN)}.json`), 'utf8');
    t += MIN;
    assert.equal(page.deliver(answer), false);
    assert.equal(readFileSync(pathJoin(signinsDir(server.dir, 'bluefin'), `${signInDigest(SAM_CHAT, OWEN)}.json`), 'utf8'), kept);
  });

  test("Scenario: A code for somebody else's sign-in — a state the node did not issue reaches nothing, and somebody else's code behind the right state fails the exchange; the sign-in that waits is not spent by the first", async () => {
    const vm = node('vm');
    await joined(vm, idpBluefin, OWEN);
    const page = hubOf(vm);
    const before = filesOf(vm);
    const { out, url, answer } = await begun(vm, page, SAM_CHAT);
    // Eve's own code, from her own request at the same provider, with a state of her making.
    idpBluefin.signInAs(MIRA);
    const hers = new URL(url);
    hers.searchParams.set('code_challenge', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    hers.searchParams.set('state', `vm.${'e'.repeat(43)}`);
    const eve = await atHubPage(idpBluefin, hers);
    assert.equal(page.deliver(eve), false, 'not a state this node issued');
    assert.equal(page.deliver({ state: `vm.${'x'.repeat(43)}`, code: answer.code! }), false);
    // With the state of the sign-in that waits (she saw the address), her code is not the one its verifier made.
    assert.equal(page.deliver({ state: answer.state, code: eve.code! }), true);
    const r = await out;
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.why : '', /^The sign-in to bluefin did not verify: /);
    assert.deepEqual(filesOf(vm), before);
    for (const secret of [eve.code!, answer.code!]) assert.ok(!lines.some((l) => l.includes(secret)), 'no line carries a code');
  });

  test("The provider's refusal and its name travel as they came: an error ends the sign-in in a sentence, an `iss` that is the issuer's is accepted, another one is not", async () => {
    const server = node('server');
    await joined(server, idpBluefin, OWEN);
    const page = hubOf(server);
    const a = await begun(server, page, SAM_CHAT);
    page.deliver({ state: a.answer.state, error: 'access_denied' });
    assert.deepEqual(await a.out, { ok: false, why: 'The provider of bluefin refused the sign-in (access_denied).' });
    const b = await begun(server, page, SAM_CHAT);
    page.deliver({ ...b.answer, iss: idpBluefin.issuer });
    ok(await b.out);
    const c = await begun(server, page, SAM_CHAT);
    page.deliver({ ...c.answer, iss: idpEve.issuer });
    const r = await c.out;
    assert.equal(r.ok, false, 'an answer that names another issuer');
  });

  test('A sign-in that is abandoned or times out takes no answer; over TLS only', async () => {
    const page = hubPage('wss://hub.example/connect', 'server', { now });
    assert.equal(page.uri, 'https://hub.example/signin', 'whatever path the hub is dialled at');
    assert.equal(hubPage('https://hub.example', 'server').uri, 'https://hub.example/signin');
    for (const clear of ['ws://hub.example', 'http://hub.example', 'ws://127.0.0.1:8787']) assert.throws(() => hubPage(clear, 'server'), /not reached over TLS: a sign-in comes back through a hub's page over https only/);
    const cb = await page.redirect();
    assert.deepEqual([cb.uri, cb.statePrefix], ['https://hub.example/signin', 'server.']);
    const state = `server.${'r'.repeat(43)}`;
    const waits = cb.receive(state, now() + SIGNIN_WAIT_MS);
    cb.close();
    await assert.rejects(waits, new Error(ABANDONED));
    assert.equal(page.deliver({ state, code: 'c0de' }), false);
    cb.close(); // twice is nothing
    // Its own clock ends a wait nobody answered (a real timer here: one that is due at once).
    const late = (await page.redirect()).receive(`server.${'s'.repeat(43)}`, now());
    await assert.rejects(late, new Error(EXPIRED));
    assert.equal(page.deliver({ state: `server.${'s'.repeat(43)}`, code: 'c0de' }), false);
  });

  test("A sign-in over the hub's page is kept for the person who started it, and moves nothing of the node: orgs.json is as it was", async () => {
    const server = node('server');
    holds(server, idpBluefin);
    const was = readFileSync(orgsPath(server.dir), 'utf8');
    const page = hubOf(server);
    const o = opened();
    idpBluefin.signInAs(OWEN);
    const out = signIn('bluefin', page.redirect, deps(server, { for: 'web:owen@home.example', open: o.open }));
    page.deliver(await atHubPage(idpBluefin, await o.url));
    ok(await out);
    assert.deepEqual(signInsOf('bluefin', { dir: server.dir, now }).map((s) => [s.for, s.person]), [['web:owen@home.example', OWEN]]);
    assert.equal(proofFor(ctxOf(server, 'bluefin'), 'web:owen@home.example', { dir: server.dir, now })?.person, OWEN);
    assert.equal(readFileSync(orgsPath(server.dir), 'utf8'), was, 'a sign-in neither admits nor removes a node');
  });

  test("signOut deletes the sign-ins kept for one identity and nobody else's: a chat person's one, the machine's user's every account; the context stays", async () => {
    const server = node('server');
    await joined(server, idpBluefin, OWEN); // on the machine
    await signedIn(server, 'bluefin', idpBluefin, MIRA); // a second account there
    const page = hubOf(server);
    for (const who of [SAM_CHAT, 'slack:U0NORA']) {
      idpBluefin.signInAs(OWEN);
      const { out, answer } = await begun(server, page, who);
      page.deliver(answer);
      ok(await out);
    }
    const kept = (): string[] => signInsOf('bluefin', { dir: server.dir, now }).map((s) => `${s.for} ${s.person}`).sort();
    assert.deepEqual(kept(), [`cli ${MIRA}`, `cli ${OWEN}`, `slack:U0NORA ${OWEN}`, `${SAM_CHAT} ${OWEN}`]);
    assert.deepEqual(signOut('bluefin', SAM_CHAT, { dir: server.dir, log }), { ok: true, people: [OWEN] });
    assert.deepEqual(kept(), [`cli ${MIRA}`, `cli ${OWEN}`, `slack:U0NORA ${OWEN}`]);
    assert.ok(lines.some((l) => new RegExp(`^organisation bluefin: ${OWEN} signed out for ${SAM_CHAT}, sign-in [0-9a-f]{8} deleted$`).test(l)));
    assert.deepEqual(signOut('bluefin', SAM_CHAT, { dir: server.dir, log }), { ok: true, people: [] }, 'nothing left to sign out');
    assert.deepEqual(signOut('bluefin', 'slack:U0EVE', { dir: server.dir, log }), { ok: true, people: [] });
    // The machine's own chat tells nobody apart: its sign-out is every account's signed in there.
    assert.deepEqual(signOut('bluefin', MACHINE, { dir: server.dir, log }), { ok: true, people: [MIRA, OWEN].sort() });
    assert.deepEqual(kept(), [`slack:U0NORA ${OWEN}`]);
    assert.deepEqual((contexts(server)).map((c) => c.name), ['bluefin'], 'the node stays in the organisation: only the command line leaves');
    for (const bad of ['..', '', 'Blue Fin']) assert.equal(signOut(bad, SAM_CHAT, { dir: server.dir, log }).ok, false);
    assert.deepEqual(signOut('harbor', SAM_CHAT, { dir: server.dir, log }), { ok: true, people: [] }, 'an organisation the node does not hold has nobody to sign out');
  });
});
