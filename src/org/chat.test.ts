// Signing in to an organisation from a chat (OpenSpec `organisation-membership`, D9, D13; tasks 7.2, 9.1, 9.3): the verbs
// as they are typed, answered by the node's own plane (src/plane.ts) over real files, real admissions and a fake provider
// on a loopback port. The hub's page is played here: what the provider sends the browser to is handed to the node as the
// hub hands it (a `signin` frame's answer). The scenarios carry the spec's names.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { startFakeProvider, type FakeIdp } from '../fixtures/org/fakeprovider.js';
import { testOrg } from '../fixtures/org/orgs.js';
import { parseSignInAnswer, signInNode, type SignInAnswer } from '../messaging/protocol.js';
import { generateKeyFile } from '../messaging/seal.js';
import { createPlane, type Plane } from '../plane.js';
import { loadProjects } from '../projects.js';
import { Store } from '../state.js';
import { tokenOf } from './admission.js';
import { addressText, orgCommand, orgVerb } from './chat.js';
import { loopback, MACHINE, signIn, signInsOf, SIGNIN_WAIT_MS } from './node.js';
import { join as joinOrg } from './orgs.js';

const T0 = Date.UTC(2026, 11, 12, 9, 0, 0);
let t = T0;
const now = (): number => t;
const O = { tz: 'UTC', cmd: '/aven' };
const SAM = 'slack:U0SAM';
const OWEN = 'slack:U0OWEN';

let idp: FakeIdp;
const scratch = mkdtempSync(pathJoin(tmpdir(), 'aven-org-chat-'));
const planes: Plane[] = [];
before(async () => {
  idp = await startFakeProvider({ name: 'bluefin', issuerPath: '/bluefin', now, people: [{ email: 'sam@bluefin.example', groups: ['staff'] }, { email: 'sam.admin@bluefin.example', groups: ['operators'] }, { email: 'mira@bluefin.example', groups: ['staff', 'operators'] }, { email: 'owen@bluefin.example', groups: ['staff'] }] });
});
beforeEach(() => {
  t = T0;
  idp.signInAs('sam@bluefin.example');
});
after(async () => {
  for (const p of planes) p.stop();
  await idp.close();
  rmSync(scratch, { recursive: true, force: true });
});

let serial = 0;
interface World {
  plane: Plane;
  dir: string;
  key: string;
  /** Somebody types it; the answers so far are theirs alone. */
  type(person: string, text: string): Promise<{ taken: boolean; said: string[] }>;
  /** `login <org>`: the address they read, and the answers once the sign-in ended. */
  login(person: string, org?: string): Promise<{ url: URL; first: string; done: Promise<string[]> }>;
}
/** `server`, which holds Bluefin (and Harbor, which names no provider), with Slack and, where said, its own local web chat. */
async function server(o: { hub?: string | undefined; holds?: boolean; own?: boolean } = {}): Promise<World> {
  const dir = pathJoin(scratch, `server-${++serial}`);
  mkdirSync(dir);
  const keys = generateKeyFile();
  writeFileSync(pathJoin(dir, 'hub-key.json'), JSON.stringify(keys), { mode: 0o600 });
  const path = pathJoin(dir, 'projects.config.json');
  writeFileSync(path, JSON.stringify({ projects: [{ slug: 'shop', repos: ['Bluefin/shop'] }] }));
  writeFileSync(pathJoin(dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: 'U0OWEN', by: 'U0OWEN', at: '2026-12-01T10:00:00.000Z' }] }));
  const me = { name: 'server', key: keys.signing.public };
  if (o.holds !== false) {
    const harbor = testOrg('harbor');
    for (const org of [idp.org, harbor]) {
      const r = joinOrg(tokenOf(org.entry, org.admit(me)), { dir, me, rules: true, now });
      assert.ok(r.ok, r.ok ? '' : r.why);
    }
  }
  const hub = 'hub' in o ? o.hub : 'wss://hub.example';
  const plane = (await createPlane({
    cfg: { rules: true, operatorControls: true, messaging: { installation: 'server', ...(hub ? { hub: { url: hub, keyPath: pathJoin(dir, 'hub-key.json') } } : {}) } as never },
    store: new Store(pathJoin(dir, 'state.json')), reg: { current: loadProjects(path, {}) }, tz: 'UTC', env: { AVEN_DIR: dir }, clock: now, fetch: idp.fetch,
    surfaces: [{ name: 'slack', home: () => 'T0BLUEFIN' }, ...(o.own ? [{ name: 'web' as const, home: () => 'local', isOperator: () => true, onePerson: 'local' }] : [])],
  }))!;
  planes.push(plane);
  const type: World['type'] = async (person, text) => {
    const said: string[] = [];
    const taken = await orgCommand(text, person, plane.people, async (s) => void said.push(s), O);
    return { taken, said };
  };
  return {
    plane, dir, key: keys.signing.public, type,
    login: (person, org = 'bluefin') =>
      new Promise((resolve, reject) => {
        const said: string[] = [];
        const done = orgCommand(`login ${org}`, person, plane.people, async (s, replace) => {
          said.push(`${replace ? '[replaces] ' : ''}${s}`);
          const url = /^<([^|>]+)\|/.exec(s)?.[1];
          if (url) resolve({ url: new URL(url), first: s, done: done.then(() => said.slice(1)) });
        }, O);
        done.then(() => reject(new Error(`no address came: ${said.join(' / ')}`)), reject);
      }),
  };
}

/** The browser follows the address and goes on at the hub's page: what the hub hands the node its state names. */
async function atHubPage(url: URL): Promise<SignInAnswer> {
  const res = await idp.fetch(url, { redirect: 'manual' });
  const back = new URL(res.headers.get('location')!);
  assert.equal(`${back.origin}${back.pathname}`, 'https://hub.example/signin');
  const answer = parseSignInAnswer(Object.fromEntries(back.searchParams));
  assert.ok(answer, 'an answer the page hands on');
  assert.equal(signInNode(answer.state), 'server');
  return answer;
}
const signedIn = (w: World, forWho: string, org = 'bluefin') => signInsOf(org, { dir: w.dir, now }).filter((s) => s.for === forWho).map((s) => s.person);

test('the grammar: two verbs with one organisation, and the node\'s own acts; a longer text is a question', () => {
  assert.deepEqual(orgVerb('login bluefin', true), { verb: 'login', org: 'bluefin' });
  assert.deepEqual(orgVerb('  Login  Bluefin ', true), { verb: 'login', org: 'bluefin' });
  assert.deepEqual(orgVerb('logout bluefin', true), { verb: 'logout', org: 'bluefin' });
  assert.deepEqual(orgVerb('login', true), { verb: 'login' });
  for (const question of ['login page is broken', 'logout button does nothing', 'why', '', 'org chart of the sales team', 'organise the docs']) assert.equal(orgVerb(question, true), undefined, question);
  for (const off of ['login bluefin', 'logout bluefin', 'login']) assert.equal(orgVerb(off, false), undefined, off);
  assert.deepEqual(orgVerb('org join eyJ', false), { verb: 'org', act: 'join' });
  assert.deepEqual(orgVerb('org', true), { verb: 'org' });
});

test('docs/commands.md teaches both verbs as they parse', () => {
  const doc = readFileSync(new URL('../../docs/commands.md', import.meta.url), 'utf8');
  const typed = [...doc.matchAll(/`\/aven ((?:login|logout) [^`]+)`/g)].map((m) => m[1]!);
  assert.deepEqual([...new Set(typed.map((x) => x.split(' ')[0]))].sort(), ['login', 'logout']);
  for (const x of typed) assert.ok(orgVerb(x, true), x);
});

test('Scenario: Another address in the organisation — Sam signs in from Slack: the address is his alone, the code comes back through the hub, and the chat says who he is and until when', async () => {
  const w = await server();
  const s = await w.login(SAM);
  assert.equal(s.url.origin, new URL(idp.issuer).origin);
  assert.equal(s.url.searchParams.get('redirect_uri'), 'https://hub.example/signin');
  assert.equal(s.first, addressText('bluefin', s.url, { node: 'server', hub: 'hub.example' }));
  assert.match(s.first, /works once, for ten minutes\. It is yours alone/);
  w.plane.signInAnswer(await atHubPage(s.url));
  assert.deepEqual(await s.done, ['[replaces] :white_check_mark: You are `sam@bluefin.example` in `bluefin` on this node, until 12 Dec, 21:00; the node renews it while your account is in order. `/aven logout bluefin` ends it.']);
  assert.deepEqual(signedIn(w, SAM), ['sam@bluefin.example']);
  assert.deepEqual((await w.type(SAM, 'login')).said, ['`server` holds:\n• `bluefin`: You are `sam@bluefin.example` in `bluefin` on this node, until 12 Dec, 21:00.\n• `harbor`: it names no identity provider, so nobody signs in there.\n`/aven login <organisation>` signs you in, `/aven logout <organisation>` out.']);
});

test('Scenario: Somebody else follows the address — Mira completes the sign-in Sam started: it is kept for Sam, whose chat names her account (the accepted risk R2)', async () => {
  const w = await server();
  const s = await w.login(SAM);
  idp.signInAs('mira@bluefin.example');
  w.plane.signInAnswer(await atHubPage(s.url));
  assert.match((await s.done)[0]!, /You are `mira@bluefin\.example` in `bluefin`/);
  assert.deepEqual(signedIn(w, SAM), ['mira@bluefin.example']);
});

test('Scenario: Signing in as another account — the new sign-in takes the earlier one\'s place; Owen\'s stays Owen\'s', async () => {
  const w = await server();
  for (const [who, email] of [[OWEN, 'owen@bluefin.example'], [SAM, 'sam@bluefin.example'], [SAM, 'sam.admin@bluefin.example']] as const) {
    const s = await w.login(who);
    idp.signInAs(email);
    w.plane.signInAnswer(await atHubPage(s.url));
    await s.done;
  }
  assert.deepEqual([signedIn(w, SAM), signedIn(w, OWEN)], [['sam.admin@bluefin.example'], ['owen@bluefin.example']]);
});

test('Scenario: The same answer twice — the second one finds no sign-in and changes nothing', async () => {
  const w = await server();
  const s = await w.login(SAM);
  const answer = await atHubPage(s.url);
  w.plane.signInAnswer(answer);
  await s.done;
  const file = JSON.stringify(signInsOf('bluefin', { dir: w.dir, now }));
  w.plane.signInAnswer(answer);
  w.plane.signInAnswer({ ...answer, state: 'server.somebody-elses-state-0123456789' });
  assert.equal(JSON.stringify(signInsOf('bluefin', { dir: w.dir, now })), file);
});

test('Scenario: Too late — the code comes after ten minutes: nothing is kept, and the chat says how to start again', async () => {
  const w = await server();
  const s = await w.login(SAM);
  const answer = await atHubPage(s.url);
  t += SIGNIN_WAIT_MS + 1;
  w.plane.signInAnswer(answer);
  assert.match((await s.done)[0]!, /^\[replaces\] :x: .* `\/aven login bluefin` starts a new one\.$/);
  assert.deepEqual(signedIn(w, SAM), []);
});

test('the provider refused: the chat says so, and nothing is kept', async () => {
  const w = await server();
  const s = await w.login(SAM);
  const { state } = await atHubPage(s.url);
  w.plane.signInAnswer({ state, error: 'access_denied' } as SignInAnswer);
  assert.match((await s.done)[0]!, /^\[replaces\] :x: .*access_denied.* `\/aven login bluefin` starts a new one\.$/);
  assert.deepEqual(signedIn(w, SAM), []);
});

test('Scenario: Signing out — Sam\'s own sign-in goes, with its refresh token; Owen\'s and the machine\'s stay, and the node stays in the organisation', async () => {
  const w = await server();
  for (const [who, email] of [[OWEN, 'owen@bluefin.example'], [SAM, 'sam@bluefin.example']] as const) {
    const s = await w.login(who);
    idp.signInAs(email);
    w.plane.signInAnswer(await atHubPage(s.url));
    await s.done;
  }
  assert.deepEqual((await w.type(SAM, 'logout bluefin')).said, ['Signed out of `bluefin`: `sam@bluefin.example`. The node stays in it.']);
  assert.deepEqual([signedIn(w, SAM), signedIn(w, OWEN)], [[], ['owen@bluefin.example']]);
  assert.deepEqual((await w.type(SAM, 'logout bluefin')).said, ['You were not signed in to `bluefin`.']);
  assert.deepEqual(w.plane.contexts().map((c) => c.name), ['bluefin', 'harbor']);
});

test('Scenarios: Not by anybody else, Not from Slack or Teams (joinNeedsTheOperatorTest, leaveNeedsTheOperatorTest) — a chat joins and leaves nothing, and names the places where an operator does', async () => {
  const w = await server();
  const before = readFileSync(pathJoin(w.dir, 'orgs.json'), 'utf8');
  const both = 'One of the operators of `server` does that, at its command line (`aven org join`) or in its web chat (“Add organisation” in the navigation).';
  for (const who of [SAM, OWEN]) {
    assert.deepEqual((await w.type(who, 'org join eyJlbnRyeSI6e319')).said, [both]);
    assert.deepEqual((await w.type(who, 'org leave bluefin')).said, ['One of the operators of `server` does that, at its command line (`aven org leave`).']);
    assert.deepEqual((await w.type(who, 'login caldora')).said, [`\`server\` does not hold an organisation \`caldora\`, so nobody signs in there. ${both}`]);
  }
  assert.equal(readFileSync(pathJoin(w.dir, 'orgs.json'), 'utf8'), before);
});

test('an organisation that names no provider, and a node on no hub: one sentence each, and the provider is never asked', async () => {
  const asked = idp.requests.authorize.length;
  const w = await server();
  assert.match((await w.type(SAM, 'login harbor')).said[0]!, /^harbor names no identity provider, so nobody signs in there: its rules name its nodes/);
  const alone = await server({ hub: undefined });
  assert.deepEqual((await alone.type(SAM, 'login bluefin')).said, ["A sign-in from a chat comes back through a hub's page, and `server` is on no hub. One of its operators puts it on one first."]);
  const clear = await server({ hub: 'ws://127.0.0.1:9', own: true }); // a hub not reached over TLS is no way back
  assert.deepEqual((await clear.type('web:local', 'login bluefin')).said, ["A sign-in from a chat comes back through a hub's page, and `server` is on no hub. `aven login bluefin` at its command line works without one, and counts in this chat too."]);
  assert.equal(idp.requests.authorize.length, asked);
});

test('somebody of a client workspace signs in by the name they know, and is not told what else the node holds', async () => {
  const w = await server();
  assert.deepEqual((await w.type('slack:T0HARB/U0EVE', 'login')).said, ['Name the organisation: `/aven login <organisation>` signs you in, `/aven logout <organisation>` out.']);
  const s = await w.login('slack:T0HARB/U0EVE');
  w.plane.signInAnswer(await atHubPage(s.url));
  assert.match((await s.done)[0]!, /You are `sam@bluefin\.example` in `bluefin`/);
});

test('Scenario: No organisation — a node that holds none takes no verb: the text is a question to the agent', async () => {
  const w = await server({ holds: false });
  for (const text of ['login bluefin', 'logout bluefin', 'login']) assert.deepEqual(await w.type(SAM, text), { taken: false, said: [] });
  assert.equal(existsSync(pathJoin(w.dir, 'signins')), false);
});

test('Scenario: Signing in from the local chat — the one local person\'s sign-in is the machine\'s, as if made at its command line', async () => {
  const w = await server({ own: true });
  const s = await w.login('web:local');
  idp.signInAs('owen@bluefin.example');
  w.plane.signInAnswer(await atHubPage(s.url));
  assert.match((await s.done)[0]!, /You are `owen@bluefin\.example` in `bluefin`/);
  assert.deepEqual(signedIn(w, MACHINE), ['owen@bluefin.example']);
});

test('several accounts signed in on the machine: its own chat acts for none of them, and says why; signing out takes them all', async () => {
  const w = await server({ own: true });
  for (const email of ['mira@bluefin.example', 'owen@bluefin.example']) {
    idp.signInAs(email);
    const r = await signIn('bluefin', loopback({ port: 0, now }), { dir: w.dir, signingKey: w.key, rules: true, fetch: idp.fetch, now, open: (url) => void idp.browse(url).catch(() => {}) });
    assert.ok(r.ok, r.ok ? '' : r.why);
  }
  const why = '2 accounts are signed in to `bluefin` on this machine (`mira@bluefin.example`, `owen@bluefin.example`), and this chat cannot tell which of them you are: it acts for none of them. `/aven logout bluefin` signs them all out; then sign in once.';
  assert.ok((await w.type('web:local', 'login')).said[0]!.includes(why));
  assert.deepEqual((await w.type('web:local', 'logout bluefin')).said, ['Signed out of `bluefin`: `mira@bluefin.example`, `owen@bluefin.example`. The node stays in it.']);
  assert.deepEqual(signedIn(w, MACHINE), []);
});
