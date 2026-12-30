// The web server over HTTP (web-chat-driver 2.2 / 2.5): the session gate, the OIDC round trip against a
// fake issuer, the allow-list, CSRF, the security headers, posting into the core, and the live stream's
// per-viewer visibility and reconnect. The core is a recorder here; turn.record.test.ts drives the real one.

import { test, before, after } from 'node:test';
import type { NodePicture } from '../../picture.js';
import { createActivity } from '../../activity.js';
import { topologyMap } from '../../topologymap.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { WebConfig } from '../../config.js';
import { Store } from '../../state.js';
import type { RegistryRef } from '../../projects.js';
import type { Interactions } from '../core/interactions.js';
import { History } from './history.js';
import { allowLocalFiles } from '../../attachments.js';
import { webDriver } from './driver.js';
import type { AgentConsole } from './console.js';
import { log } from '../../log.js';
import { COMMAND_THREAD_NOTE, createWebServer, keyMatches, LOCAL_USER, type WebServer } from './server.js';
import { csrfToken, sealSession, SESSION_COOKIE, type Identity, type Oidc, type Session } from './auth.js';
import { buttonSig } from './buttons.js';
import { providerAt, testOrg } from '../../fixtures/org/orgs.js';
import { createOrgWeb, ONLY_OPERATORS, type OrgWeb } from '../../org/webjoin.js';

const SECRET = 'k'.repeat(32);
const reg: RegistryRef = { current: { projects: [{ slug: 'alpha', repos: ['Org/alpha'] }, { slug: 'hidden', repos: ['Org/h'], webRoom: false }] } } as unknown as RegistryRef;

function fakeOidc(): Oidc & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async authorizationUrl(p) {
      calls.push(['auth', p]);
      return new URL(`https://idp.example/authorize?state=${p.state}&code_challenge=${p.codeChallenge}&redirect_uri=${encodeURIComponent(p.redirectUri)}`);
    },
    async endSessionUrl({ postLogoutRedirectUri }) {
      calls.push(['endSession', postLogoutRedirectUri]);
      return new URL(`https://idp.example/logout?client_id=c1&post_logout_redirect_uri=${encodeURIComponent(postLogoutRedirectUri)}`);
    },
    async callback(url, checks) {
      calls.push(['callback', url.search, checks]);
      if (url.searchParams.get('state') !== checks.state) throw new Error('state mismatch');
      const code = url.searchParams.get('code');
      const people: Record<string, Identity> = {
        ann: { sub: 'sub-ann', name: 'Ann Lee', email: 'ann@corp.example', groups: ['staff'] },
        stranger: { sub: 'sub-x', name: 'X', email: 'x@elsewhere.example', groups: [] },
      };
      const id = people[code ?? ''];
      if (!id) throw new Error('bad code');
      return id;
    },
  };
}

function recorder() {
  const calls: { kind: string; args: unknown }[] = [];
  const core = {
    actions: { cancel_turn: async (a: unknown) => void calls.push({ kind: 'action:cancel_turn', args: a }) },
    submits: { feedback: async (s: unknown) => void calls.push({ kind: 'submit:feedback', args: s }) },
    home: async (who: unknown) => void calls.push({ kind: 'home', args: who }),
    // What the core decides a Home carries (interactions.ts homeView): here, an operator's section for `op` alone.
    homeView: (who: { user?: string }) => ({
      kind: 'home',
      projects: [],
      prefix: 'ignored-',
      operatorControls: true,
      ...(who.user === 'op' ? { operator: { operators: ['`op@corp.example` _(config)_'], everyone: false, projects: [{ slug: 'alpha', line: '*alpha* — model `opus`' }] } } : {}),
    }),
    parkDmPick: () => 'dp1',
  } as unknown as Interactions;
  type Msg = { conv: string; id: string; thread?: string; text: string; direct: boolean; hasFiles: boolean; files(): Promise<{ refs: { name: string; url: string; mime: string; auth?: string }[]; bearer: string } | undefined> };
  const messages = {
    onMention: async (m: Msg) => void calls.push({ kind: 'mention', args: { conv: m.conv, id: m.id, thread: m.thread, text: m.text, direct: m.direct, ...(m.hasFiles ? { files: (await m.files())?.refs.map((r) => ({ name: r.name, mime: r.mime, auth: r.auth, file: r.url.startsWith('file:///') })) } : {}) } }),
    onMessage: async (m: Msg) => void calls.push({ kind: 'message', args: { conv: m.conv, id: m.id, thread: m.thread, text: m.text, direct: m.direct } }),
  };
  const commands = { run: async (c: { text: string; conv: string; ctx: { thread?: string } }) => void calls.push({ kind: 'command', args: { text: c.text, conv: c.conv, thread: c.ctx.thread } }) };
  return { calls, core, messages: messages as never, commands: commands as never };
}

function harness(over: Partial<WebConfig> = {}, oidc: Oidc | undefined = fakeOidc(), more: { orgs?: OrgWeb; reg?: RegistryRef; node?: NonNullable<Parameters<typeof createWebServer>[0]['node']>; ensembles?: Parameters<typeof createWebServer>[0]['ensembles'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-web-srv-'));
  const store = new Store(join(dir, 'state.json'));
  const history = new History(join(dir, 'web'));
  let seq = 0;
  const driver = webDriver({ history, baseUrl: 'http://127.0.0.1:0', nameOf: (id) => store.getWebUser(id)?.name, ids: () => `m${++seq}` });
  const rec = recorder();
  const cfg: WebConfig = { port: 0, bind: '127.0.0.1', baseUrl: 'http://127.0.0.1:0', auth: oidc ? 'oidc' : 'none', org: 'corp.example', operators: [], allow: ['ann@corp.example', 'group:staff'], sessionSecret: SECRET, maxFileMb: 20, ...over };
  allowLocalFiles(join(dir, 'web'));
  const server = createWebServer({ cfg, store, ensembles:more.ensembles, reg: more.reg ?? reg, ...(more.orgs ? { orgs: more.orgs } : {}), ...(more.node ? { node: more.node } : {}), history, driver, core: rec.core, messages: rec.messages, commands: rec.commands, filesRoot: join(dir, 'web'), ...(oidc ? { oidc } : {}), ids: () => `p${++seq}` });
  return { server, store, history, driver, rec, cfg, oidc, dir };
}

// A signed-in person (on the allow-list through the `staff` group, as a login would have checked).
const sessionCookie = (user: string, name?: string, extra: Partial<Session> = { groups: ['staff'] }) => `${SESSION_COOKIE}=${sealSession(SECRET, { user, name, iat: Date.now(), ...extra })}`;
const csrf = (user: string, cookie: string) => csrfToken(SECRET, { user, iat: Number(JSON.parse(Buffer.from(cookie.split('=')[1].split('.')[0], 'base64url').toString()).iat) });
const cookies = (res: Response): string[] => res.headers.getSetCookie();

let s: WebServer;
let base: string;
let h: ReturnType<typeof harness>;
const cfgOf = () => h.cfg;
before(async () => {
  h = harness();
  s = h.server;
  const { port } = await s.listen();
  base = `http://127.0.0.1:${port}`;
});
after(() => s.close());

const get = (path: string, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { headers, redirect: 'manual' });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers }, redirect: 'manual' });

test('without a session: pages redirect to the login, endpoints answer 401, assets are served; every response carries the CSP', async () => {
  const home = await get('/');
  assert.equal(home.status, 303);
  assert.equal(home.headers.get('location'), '/login?next=%2F');
  assert.match(home.headers.get('content-security-policy') ?? '', /default-src 'none'; script-src 'self'/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await get('/stream?conv=room:alpha')).status, 401);
  assert.equal((await post('/post', { conv: 'room:alpha', text: 'hi' })).status, 401);
  assert.equal((await post('/action', { action: 'cancel_turn' })).status, 401);
  const css = await get('/assets/app.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') ?? '', /text\/css/);
  assert.equal((await get('/assets/nope.js')).status, 404);
});

function assetPath(name: string) {
  const hash = createHash('sha256').update(readFileSync(new URL(`./static/${name}`, import.meta.url))).digest('hex');
  const dot = name.lastIndexOf('.');
  return `/assets/${name.slice(0, dot)}.${hash}${name.slice(dot)}`;
}

async function pageHtml(page: Response, map = false) {
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'; style-src 'self';/);
  const html = await page.text();
  const paths = [...html.matchAll(/(?:src|href)="(\/assets\/[^"/]+)"/g)].map((match) => match[1]);
  assert.deepEqual(paths, ['app.css', 'head.js', ...(map ? ['map.js'] : []), 'app.js'].map(assetPath));
  assert.ok(html.includes(`<script src="${assetPath('head.js')}"></script>`), 'apply preferences before first paint');
  assert.ok(html.includes(`<script src="${assetPath('app.js')}" defer></script>`));
  return html;
}

test('public, error and signed-in pages always reference the current bytes; only exact versioned paths are cacheable', async () => {
  await pageHtml(await get('/signed-out'));
  await pageHtml(await get('/auth/callback'));
  await pageHtml(await get('/', { cookie: sessionCookie('owen') }));
  for (const name of readdirSync(new URL('./static/', import.meta.url)).filter((n) => /\.(css|js)$/.test(n))) {
    const path = assetPath(name);
    const asset = await get(path);
    const legacy = await get(`/assets/${name}`);
    assert.equal(asset.status, 200);
    assert.equal(legacy.status, 200);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(legacy.headers.get('cache-control'), 'no-store');
    assert.match(asset.headers.get('content-type')!, name.endsWith('.css') ? /text\/css/ : /text\/javascript/);
    const bytes = readFileSync(new URL(`./static/${name}`, import.meta.url));
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), bytes);
    assert.deepEqual(Buffer.from(await legacy.arrayBuffer()), bytes);
    const wrong = await get(path.replace(/[a-f0-9]{64}/, '0'.repeat(64)));
    assert.equal(wrong.status, 404);
    assert.equal(wrong.headers.get('cache-control'), 'no-store');
  }
});

test('the OIDC round trip: login redirects to the issuer with PKCE and state; the callback sets the session; a stale or forged state fails; a stranger is denied', async () => {
  const login = await get('/login?next=/r/alpha');
  assert.equal(login.status, 303);
  const to = new URL(login.headers.get('location')!);
  assert.equal(to.origin, 'https://idp.example');
  assert.ok(to.searchParams.get('code_challenge'));
  const state = to.searchParams.get('state')!;
  const loginCookie = cookies(login).find((c) => c.startsWith('aven_login='))!;
  assert.match(loginCookie, /HttpOnly; SameSite=Lax; Max-Age=600/);
  assert.ok(!/Secure/.test(loginCookie), 'no Secure flag on an http base URL');

  const cb = await get(`/auth/callback?code=ann&state=${state}`, { cookie: loginCookie.split(';')[0] });
  assert.equal(cb.status, 303);
  assert.equal(cb.headers.get('location'), '/r/alpha');
  const session = cookies(cb).find((c) => c.startsWith(`${SESSION_COOKIE}=`))!;
  assert.match(session, /HttpOnly; SameSite=Lax; Max-Age=43200/);
  assert.deepEqual(h.store.getWebUser('sub-ann')?.email, 'ann@corp.example');
  const home = await get('/', { cookie: session.split(';')[0] });
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /<meta name="csrf" content="[A-Za-z0-9_-]+">/);
  assert.match(html, /Ann Lee/);
  assert.match(html, /href="\/r\/alpha"/);
  assert.ok(!html.includes('/r/hidden'), 'a project with webRoom:false has no room');

  assert.equal((await get(`/auth/callback?code=ann&state=forged`, { cookie: loginCookie.split(';')[0] })).status, 400);
  assert.equal((await get(`/auth/callback?code=ann&state=${state}`)).status, 400); // no login cookie
  const login2 = await get('/login');
  const state2 = new URL(login2.headers.get('location')!).searchParams.get('state')!;
  const denied = await get(`/auth/callback?code=stranger&state=${state2}`, { cookie: cookies(login2).find((c) => c.startsWith('aven_login='))!.split(';')[0] });
  assert.equal(denied.status, 403);
  const deniedHtml = await denied.text();
  assert.match(deniedHtml, /x@elsewhere\.example.*not on this installation/);
  assert.match(deniedHtml, /href="\/signing-out"/, 'the denied page offers the provider\'s sign-out (no session of ours to post a logout with)');
  assert.ok(!cookies(denied).some((c) => c.startsWith(`${SESSION_COOKIE}=`) && !c.includes('Max-Age=0')), 'no session for a denied person');
});

test('with a session: a forged POST is rejected and stores nothing; a proper post reaches the core and the history; commands are private', async () => {
  const cookie = sessionCookie('u1', 'Ann');
  const token = csrf('u1', cookie);
  const forged = await post('/post', { conv: 'room:alpha', text: 'hi' }, { cookie });
  assert.equal(forged.status, 403);
  assert.equal(h.history.conversation('room:alpha').all().length, 0);
  const crossSite = await post('/post', { conv: 'room:alpha', text: 'hi' }, { cookie, 'x-csrf': token, 'sec-fetch-site': 'cross-site' });
  assert.equal(crossSite.status, 403);

  const ok = await post('/post', { conv: 'room:alpha', text: 'fix the bug' }, { cookie, 'x-csrf': token });
  assert.equal(ok.status, 200);
  const { id, thread } = (await ok.json()) as { id: string; thread: string };
  assert.equal(thread, id);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.rec.calls.at(-1), { kind: 'mention', args: { conv: 'room:alpha', id, thread: undefined, text: 'fix the bug', direct: false } });
  const stored = h.history.conversation('room:alpha').message(id)!;
  assert.deepEqual([stored.by, stored.text], [{ id: 'u1', name: 'Ann' }, 'fix the bug']);

  const reply = await post('/post', { conv: 'room:alpha', thread: id, text: 'and the tests' }, { cookie, 'x-csrf': token });
  assert.equal(reply.status, 200);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.rec.calls.at(-1)?.kind, 'message');
  assert.equal((h.rec.calls.at(-1)?.args as { thread: string }).thread, id);
  assert.equal((await post('/post', { conv: 'room:alpha', thread: 'nope', text: 'x' }, { cookie, 'x-csrf': token })).status, 404);

  const cmd = await post('/post', { conv: 'room:alpha', thread: id, text: '/aven status' }, { cookie, 'x-csrf': token });
  assert.equal(cmd.status, 200);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.rec.calls.at(-1), { kind: 'command', args: { text: 'status', conv: 'room:alpha', thread: id } });
  const typed = h.history.conversation('room:alpha').message(((await cmd.json()) as { id: string }).id)!;
  assert.deepEqual([typed.cmd, typed.visibleTo], [true, 'u1']);
  // At a room's top level the typed command is its own thread: the replies go into it, and the client opens it.
  const top = await post('/post', { conv: 'room:alpha', text: '/status' }, { cookie, 'x-csrf': token });
  const topId = ((await top.json()) as { id: string; thread: string });
  assert.equal(topId.thread, topId.id);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.rec.calls.at(-1), { kind: 'command', args: { text: 'status', conv: 'room:alpha', thread: topId.id } });
  // A plain line typed into that thread is not dropped without a word (no conversation is bound to it, so the core
  // would): its typist alone reads where the agent listens, and the core is not asked.
  const before = h.rec.calls.length;
  const lost = await post('/post', { conv: 'room:alpha', thread: topId.id, text: 'and what does that mean?' }, { cookie, 'x-csrf': token });
  assert.equal(lost.status, 200);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.rec.calls.length, before, 'the core hears nothing of it');
  const note = h.history.conversation('room:alpha').all().at(-1)!;
  assert.deepEqual([note.thread, note.visibleTo, note.priv], [topId.id, 'u1', { kind: 'text', text: COMMAND_THREAD_NOTE }]);
  // In a private conversation there are no threads: the replies stay in the conversation.
  const pc = await post('/post', { conv: 'pc:u1:alpha', text: '/status' }, { cookie, 'x-csrf': token });
  assert.equal(pc.status, 200);
  await new Promise((r) => setImmediate(r));
  assert.equal((h.rec.calls.at(-1)!.args as { thread?: string }).thread, undefined);

  const priv = await post('/post', { conv: 'pc:u1:alpha', text: 'psst' }, { cookie, 'x-csrf': token });
  assert.equal(priv.status, 200);
  await new Promise((r) => setImmediate(r));
  assert.equal((h.rec.calls.at(-1)?.args as { direct: boolean }).direct, true);
  assert.equal((await post('/post', { conv: 'pc:u2:alpha', text: 'peek' }, { cookie, 'x-csrf': token })).status, 403);
  assert.equal((await post('/post', { conv: 'room:hidden', text: 'x' }, { cookie, 'x-csrf': token })).status, 404);
  assert.equal((await post('/post', { conv: 'room:alpha', text: '   ' }, { cookie, 'x-csrf': token })).status, 400);

  // A click is taken only for a button this server rendered (its signature), whatever value the browser sends.
  const click = { action: 'cancel_turn', value: 't1', conv: 'room:alpha', thread: id, msg: 'm9' };
  assert.equal((await post('/action', click, { cookie, 'x-csrf': token })).status, 403, 'unsigned');
  assert.equal((await post('/action', { ...click, value: 't2', sig: buttonSig(SECRET, 'cancel_turn', 't1') }, { cookie, 'x-csrf': token })).status, 403, 'another turn id under t1’s signature');
  const act = await post('/action', { ...click, sig: buttonSig(SECRET, 'cancel_turn', 't1') }, { cookie, 'x-csrf': token });
  assert.equal(act.status, 202);
  await new Promise((r) => setImmediate(r));
  const a = h.rec.calls.at(-1)!;
  assert.equal(a.kind, 'action:cancel_turn');
  assert.deepEqual((a.args as { where: unknown; msg: unknown; canDialog: boolean; actor: unknown }).where, { conv: 'room:alpha', thread: id });
  assert.deepEqual((a.args as { actor: unknown }).actor, { tenant: 'corp.example', user: 'u1' });
  assert.equal((await post('/action', { action: 'rm_rf', conv: 'room:alpha' }, { cookie, 'x-csrf': token })).status, 400);

  // A dialog is submitted by its id, by its person, once; its handler and metadata are the server's, not the browser's.
  // (Its person is one who opens no page in this file: an undelivered dialog waits for that person's next page.)
  const c5 = sessionCookie('u5', 'Cy');
  const t5 = csrf('u5', c5);
  const dlg = await h.driver.openDialog(
    { id: 'fb_bad', value: '', actor: { user: 'u5' }, canDialog: true, ctx: { conv: 'room:alpha', thread: id, user: 'u5' } },
    { kind: 'feedback', meta: { turnId: 't1', slug: 'alpha', key: 'web:room:alpha', channel: 'room:alpha' } },
  );
  const values = { reason: 'wrong', note: 'x', now: ['now'] };
  const c2 = sessionCookie('u2', 'Bo');
  assert.equal((await post('/dialog', { dialog: dlg!.id, values, conv: 'room:alpha' }, { cookie: c2, 'x-csrf': csrf('u2', c2) })).status, 404, 'someone else’s dialog');
  assert.equal((await post('/dialog', { id: 'feedback', meta: '{"t":"forged"}', values, conv: 'room:alpha' }, { cookie: c5, 'x-csrf': t5 })).status, 404, 'the old shape: family + meta from the browser');
  const sub = await post('/dialog', { dialog: dlg!.id, meta: '{"t":"forged"}', values, conv: 'room:alpha' }, { cookie: c5, 'x-csrf': t5 });
  assert.equal(sub.status, 202);
  await new Promise((r) => setImmediate(r));
  const got = h.rec.calls.at(-1)!.args as { id: string; meta: string; values: unknown };
  assert.equal(got.id, 'feedback');
  assert.deepEqual(JSON.parse(got.meta), { t: 't1', s: 'alpha', k: 'web:room:alpha', c: 'room:alpha' }, 'the meta the server kept, not the forged one');
  assert.deepEqual(got.values, values);
  assert.equal((await post('/dialog', { dialog: dlg!.id, values, conv: 'room:alpha' }, { cookie: c5, 'x-csrf': t5 })).status, 404, 'submitted once');
});

// Read SSE frames from a response until `n` named events arrived (or the time is up).
async function frames(res: Response, n: number, ms = 3000): Promise<{ event: string; id?: string; data: unknown }[]> {
  const out: { event: string; id?: string; data: unknown }[] = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const deadline = Date.now() + ms;
  while (out.length < n && Date.now() < deadline) {
    const chunk = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((r) => setTimeout(() => r({ done: true, value: undefined }), deadline - Date.now()))]);
    if (chunk.done) break;
    buf += dec.decode(chunk.value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (block.startsWith(':')) continue;
      const f: { event: string; id?: string; data: unknown } = { event: '', data: undefined };
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) f.event = line.slice(7);
        else if (line.startsWith('id: ')) f.id = line.slice(4);
        else if (line.startsWith('data: ')) f.data = JSON.parse(line.slice(6));
      }
      out.push(f);
    }
  }
  void reader.cancel().catch(() => {});
  return out;
}

test('the stream: two viewers see the public message, only one the private reply; a reconnect replays what was missed; a dialog reaches its person', async () => {
  const c1 = sessionCookie('u1', 'Ann');
  const c2 = sessionCookie('u2', 'Bo');
  const conv = h.history.conversation('room:alpha');
  conv.append({ t: 'post', id: 'root1', by: { id: 'u1', name: 'Ann' }, text: 'start' });
  const start = conv.seq;
  const s1 = await get(`/stream?conv=room:alpha&thread=root1`, { cookie: c1.split(';')[0] });
  const s2 = await get(`/stream?conv=room:alpha&thread=root1`, { cookie: c2.split(';')[0] });
  assert.equal(s1.status, 200);
  assert.match(s1.headers.get('content-type') ?? '', /text\/event-stream/);
  const f1 = frames(s1, 4);
  const f2 = frames(s2, 4);
  await new Promise((r) => setTimeout(r, 50));
  await h.driver.post({ conv: 'room:alpha', thread: 'root1' }, { kind: 'status', line: 'Working…', turnId: 't1', notify: 'Working…' });
  await h.driver.postPrivate({ conv: 'room:alpha', thread: 'root1' }, 'u1', { kind: 'text', text: 'only for Ann' });
  await h.driver.openDialog({ id: 'show_trail', value: 't1', actor: { user: 'u1' }, canDialog: true, ctx: { conv: 'room:alpha', thread: 'root1', user: 'u1' } }, { kind: 'trail', trail: { steps: ['📖 Read'], elapsedMs: 1000, done: true } });
  const [got1, got2] = await Promise.all([f1, f2]);
  assert.deepEqual(got1.map((f) => f.event), ['ready', 'msg', 'msg', 'dialog']);
  assert.match((got1[2].data as { html: string }).html, /only for Ann/);
  assert.match((got1[3].data as { html: string }).html, /📖 Read/);
  assert.deepEqual(got2.map((f) => f.event).slice(0, 3), ['ready', 'msg', 'noop']);
  assert.equal(got2.length, 3, 'Bo gets no dialog and no private reply');
  assert.ok(!JSON.stringify(got2).includes('only for Ann'));

  // A reconnect from the sequence number after the root replays exactly the two events after it, re-rendered for the viewer.
  const again = await get(`/stream?conv=room:alpha&thread=root1`, { cookie: c2.split(';')[0], 'last-event-id': String(start) });
  const replay = await frames(again, 2, 1500);
  assert.deepEqual(replay.map((f) => [f.event, f.id]), [['msg', String(start + 1)], ['noop', String(start + 2)]]);
  assert.match((replay[0].data as { at?: string }).at ?? '', /^20\d\d-/, 'a message carries its server time: what the client records as seen');

  // The room page's stream carries thread cards, re-rendered on activity in the thread.
  const room = await get(`/stream?conv=room:alpha`, { cookie: c2.split(';')[0], 'last-event-id': String(start) });
  const cards = await frames(room, 2, 1500);
  assert.deepEqual(cards.map((f) => f.event), ['thread', 'thread']);
  assert.match((cards[0].data as { html: string }).html, /id="thread-root1"/);

  // A room page with the thread in its panel: the feed's items and the panel thread's messages, on one stream.
  const both = await get(`/stream?conv=room:alpha&panel=root1`, { cookie: c2.split(';')[0], 'last-event-id': String(start) });
  const mixed = await frames(both, 4, 1500);
  assert.deepEqual(mixed.map((f) => f.event), ['thread', 'msg', 'thread', 'noop'], 'the status: its feed item and its message; Ann\'s private reply: the feed item, nothing of it for Bo');
  assert.match((mixed[0].data as { html: string }).html, /class="msg feed-item person open"/, 'the open thread marked in the feed');

  assert.equal((await get(`/stream?conv=pc:u1:alpha`, { cookie: c2.split(';')[0] })).status, 404, 'another person\'s private conversation is not streamed');
});

test('every page\'s stream carries the sidebar\'s news as it lands: a room\'s thread, the person\'s private conversation; never a tick or their own post', async () => {
  const cookie = sessionCookie('u2', 'Bo').split(';')[0];
  const room = h.history.conversation('room:alpha');
  const page = await get('/stream?conv=pc:u2:alpha', { cookie });
  const got = frames(page, 5, 1500);
  await new Promise((r) => setTimeout(r, 50));
  const ann = room.append({ t: 'post', id: 'side1', by: { id: 'u1', name: 'Ann' }, text: 'look at this' });
  await h.driver.post({ conv: 'room:alpha', thread: 'side1' }, { kind: 'status', line: 'Working…', turnId: 't9', notify: 'Working…' });
  await h.driver.post({ conv: 'pc:u2:alpha' }, { kind: 'text', text: 'for Bo' });
  room.append({ t: 'post', id: 'side2', by: { id: 'u2', name: 'Bo' }, text: 'my own' });
  const f = await got;
  assert.deepEqual(f.map((x) => x.event), ['ready', 'side', 'msg', 'side'], 'the room\'s news, the page\'s own message, the private news — no fifth');
  assert.deepEqual(f[1].data, { conv: 'room:alpha', root: 'side1', at: ann.at });
  assert.equal(f[1].id, undefined, 'no event id: a reconnect replays only the page\'s own conversation');
  assert.equal((f[3].data as { conv: string; root?: string }).conv, 'pc:u2:alpha');
  assert.equal((f[3].data as { root?: string }).root, undefined);
});

test('pages: a room lists its threads newest first with the latest line; a thread shows its messages; a missing room is a 404 page', async () => {
  const cookie = sessionCookie('u2', 'Bo').split(';')[0];
  const room = await get('/r/alpha', { cookie });
  assert.equal(room.status, 200);
  const html = await room.text();
  assert.match(html, /id="thread-root1"/);
  // Unread counts: Ann's root is news for Bo (her status line is not); the sidebar lists the thread for him to count.
  assert.match(html, /id="thread-root1" data-seen-key="room:alpha#root1" data-news="20[^" ]+"/);
  assert.match(html, /data-conv="room:alpha" data-threads="[^"]*\broot1@20/);
  assert.match(html, /<meta name="stream" content="\/stream\?conv=room%3Aalpha">/);
  const thread = await get('/r/alpha/t/root1', { cookie });
  assert.equal(thread.status, 200);
  const t = await thread.text();
  assert.match(t, /id="msg-root1"/);
  assert.ok(!t.includes('only for Ann'), 'Bo does not see Ann\'s private reply on the page either');
  assert.equal((await get('/r/alpha/t/nope', { cookie })).status, 404);
  assert.equal((await get('/r/hidden', { cookie })).status, 404);
  assert.equal((await get('/p/alpha', { cookie })).status, 200);
});

test('Scenarios: Two threads, A reply in an older thread, A bookmark of a thread — the feed in the order the roots were posted, a reply changes its line and not its place; a thread\'s address opens the room with the panel', async () => {
  const cookie = sessionCookie('u2', 'Bo').split(';')[0];
  const conv = h.history.conversation('room:alpha');
  conv.append({ t: 'post', id: 'feedOld', by: { id: 'u1', name: 'Ann' }, text: 'the older task' });
  for (const id of ['r1', 'r2', 'r3']) conv.append({ t: 'post', id: `feedOld-${id}`, thread: 'feedOld', by: { id: 'u1', name: 'Ann' }, text: `reply ${id}` });
  conv.append({ t: 'post', id: 'feedNew', by: { id: 'u2', name: 'Bo' }, text: 'the newer task' });
  const order = (html: string) => [...html.matchAll(/id="thread-(feed[A-Za-z]+)"/g)].map((m) => m[1]);
  let html = await (await get('/r/alpha', { cookie })).text();
  assert.deepEqual(order(html), ['feedOld', 'feedNew']);
  assert.match(html, /id="thread-feedOld".*?<span class="count">3 replies<\/span> <span class="meta">last <time/s);
  assert.ok(html.indexOf('id="thread-feedNew"') < html.indexOf('<form class="composer"'), 'the composer under the newest');
  await h.driver.post({ conv: 'room:alpha', thread: 'feedOld' }, { kind: 'answer', markdown: 'Done.\n\n| a | b |\n|---|---|\n| 1 | 2 |' });
  html = await (await get('/r/alpha', { cookie })).text();
  assert.deepEqual(order(html), ['feedOld', 'feedNew'], 'the answer did not move its thread');
  assert.match(html, /id="thread-feedOld".*?<span class="count">4 replies<\/span>.*?<span class="latest">Done\. a b 1 2<\/span>/s, 'its line, with a plain preview');
  const panel = await (await get('/r/alpha/t/feedOld', { cookie })).text();
  assert.match(panel, /<body class="in has-panel">/);
  assert.match(panel, /<meta name="stream" content="\/stream\?conv=room%3Aalpha&amp;panel=feedOld">/);
  assert.match(panel, /<section class="room" data-conv="room:alpha">.*id="thread-feedNew".*<section class="thread" data-conv="room:alpha" data-thread="feedOld">.*id="msg-feedOld-r3"/s, 'the feed, then the thread beside it');
  assert.match(panel, /<form class="composer" autocomplete="off" data-thread="feedOld">/, 'the panel\'s composer replies in the thread');
  assert.match(panel, /id="msg-feedOld-r2" data-id="feedOld-r2" data-thread="feedOld" data-author="u1" data-at="[^"]+">/);
  assert.match(panel, /class="msg person cont u1" id="msg-feedOld-r1"/, 'Ann\'s replies within five minutes of her post under one header');
});

test('WEB_AUTH=none: the login sets the fixed local user; a logout clears the session', async () => {
  const local = harness({ auth: 'none' }, undefined);
  const { port } = await local.server.listen();
  try {
    const login = await fetch(`http://127.0.0.1:${port}/login`, { redirect: 'manual' });
    assert.equal(login.status, 303);
    const cookie = cookies(login).find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(';')[0];
    const home = await fetch(`http://127.0.0.1:${port}/`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(home.status, 200);
    assert.match(await home.text(), new RegExp(LOCAL_USER.name!));
    const token = csrf('local', cookie);
    const out = await fetch(`http://127.0.0.1:${port}/logout`, { method: 'POST', headers: { cookie, 'x-csrf': token }, redirect: 'manual' });
    assert.equal(out.status, 303);
    assert.equal(out.headers.get('location'), '/signed-out', 'no identity provider: signed out locally, onto the signed-out page');
    assert.ok(cookies(out).some((c) => c.startsWith(`${SESSION_COOKIE}=;`) && c.includes('Max-Age=0')));
    // Signing in again after the sign-out works (only the sessions issued before it are dead).
    const again = await fetch(`http://127.0.0.1:${port}/login`, { redirect: 'manual' });
    const fresh = cookies(again).find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(';')[0];
    assert.equal((await fetch(`http://127.0.0.1:${port}/`, { headers: { cookie: fresh }, redirect: 'manual' })).status, 200);
  } finally {
    await local.server.close();
  }
});

test('files: a too-large upload is refused naming the file, an unsupported type too; an upload rides a post as a file: reference; downloads are attachments the viewer may see', async () => {
  const cookie = sessionCookie('u1', 'Ann');
  const token = csrf('u1', cookie);
  const put = (name: string, body: Buffer | string, conv = 'room:alpha', headers: Record<string, string> = {}) =>
    fetch(`${base}/upload?conv=${encodeURIComponent(conv)}&name=${encodeURIComponent(name)}`, { method: 'PUT', body, headers: { cookie, 'x-csrf': token, 'content-type': 'application/octet-stream', ...headers } });
  const big = await put('huge.pdf', Buffer.alloc(cfgOf().maxFileMb * 1024 * 1024 + 1));
  assert.equal(big.status, 413);
  assert.deepEqual(await big.json(), { error: `huge.pdf is too large (limit ${cfgOf().maxFileMb} MB)` });
  const exe = await put('tool.exe', 'MZ');
  assert.equal(exe.status, 415);
  assert.match(((await exe.json()) as { error: string }).error, /^tool\.exe: not a file type/);
  assert.equal((await put('x.md', 'hi', 'pc:u2:alpha')).status, 404);
  assert.equal((await fetch(`${base}/upload?conv=room:alpha&name=x.md`, { method: 'PUT', body: 'hi', headers: { cookie, 'content-type': 'text/plain' } })).status, 403, 'no CSRF token');

  const ok = await put('../notes v1.md', '# notes');
  assert.equal(ok.status, 200);
  const up = (await ok.json()) as { id: string; name: string; size: number };
  assert.deepEqual([up.name, up.size], ['notes_v1.md', 7]);
  const posted = await post('/post', { conv: 'room:alpha', text: '', files: [up.id] }, { cookie, 'x-csrf': token });
  assert.equal(posted.status, 200);
  await new Promise((r) => setTimeout(r, 20));
  const m = h.rec.calls.at(-1)!;
  assert.equal(m.kind, 'mention');
  assert.deepEqual((m.args as { files: unknown }).files, [{ name: 'notes_v1.md', mime: 'text/markdown', auth: 'none', file: true }]);
  const { id } = (await posted.json()) as { id: string };
  assert.deepEqual(h.history.conversation('room:alpha').message(id)!.files, [{ id: up.id, name: 'notes_v1.md', size: 7 }]);
  assert.equal((await post('/post', { conv: 'room:alpha', text: 'x', files: ['fnope'] }, { cookie, 'x-csrf': token })).status, 400);

  const dl = await get(`/files/alpha/${up.id}`, { cookie });
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-disposition'), `attachment; filename="notes_v1.md"; filename*=UTF-8''notes_v1.md`);
  assert.match(dl.headers.get('content-type') ?? '', /^text\/markdown/);
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await dl.text(), '# notes');
  // A private upload: its owner downloads it, another person gets nothing.
  const priv = await put('secret.txt', 'psst', 'pc:u1:alpha');
  const pid = ((await priv.json()) as { id: string }).id;
  assert.equal((await get(`/files/alpha/${pid}`, { cookie })).status, 200);
  assert.equal((await get(`/files/alpha/${pid}`, { cookie: sessionCookie('u2', 'Bo').split(';')[0] })).status, 404);
  assert.equal((await get(`/files/alpha/../../etc`, { cookie })).status, 404);
  const page = await get('/r/alpha/t/' + id, { cookie });
  assert.match(await page.text(), new RegExp(`href="/files/alpha/${up.id}">📎 notes_v1.md</a>`));
});

// OpenSpec config-writes, *A token in the chat*, on the web: the typed line is this surface's own history record.
test('a tool\'s definition typed as a command is not kept: the router reads it as typed, and no file under the data directory holds its JSON', async () => {
  const cookie = sessionCookie('u1', 'Ann');
  const token = csrf('u1', cookie);
  const MARK = 'not-a-real-token-marker';
  const typed = `/aven plug {"name":"tracker2","url":"https://tracker.example/mcp","headers":{"Authorization":"Bearer ${MARK}"}} into project:alpha`;
  const r = await post('/post', { conv: 'room:alpha', text: typed }, { cookie, 'x-csrf': token });
  assert.equal(r.status, 200);
  await new Promise((rs) => setImmediate(rs));
  const { id } = (await r.json()) as { id: string };
  // The router decides the line as it was typed (it refuses a literal credential itself, with its own sentence).
  assert.deepEqual(h.rec.calls.at(-1), { kind: 'command', args: { text: typed.slice('/aven '.length), conv: 'room:alpha', thread: id } });
  const line = h.history.conversation('room:alpha').message(id)!;
  assert.deepEqual([line.text, line.cmd, line.visibleTo], ['/aven plug {definition not kept}', true, 'u1']);
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  const files = walk(h.dir);
  assert.ok(files.length > 0);
  for (const f of files) assert.equal(readFileSync(f, 'utf8').includes(MARK), false, `${f} holds the typed credential`);
  // The page the typist sees shows the line without it too.
  assert.equal((await (await get(`/r/alpha/t/${id}`, { cookie })).text()).includes(MARK), false);
  // An add that carries a definition is refused by the router the same way, and kept the same way.
  const add = await post('/post', { conv: 'room:alpha', text: `/add project:beta repo:corp/beta plug {"name":"x","headers":{"A":"Bearer ${MARK}"}}` }, { cookie, 'x-csrf': token });
  const addId = ((await add.json()) as { id: string }).id;
  assert.equal(h.history.conversation('room:alpha').message(addId)!.text, '/add project:beta repo:corp/beta plug {definition not kept}');
  // The verb is read as the router reads it: a space after the slash, or capitals, change nothing.
  for (const spaced of [`/ plug {"name":"y","headers":{"A":"Bearer ${MARK}"}}`, `/  PLUG {"name":"y","headers":{"A":"Bearer ${MARK}"}}`, `/aven   add project:beta repo:corp/beta plug {"name":"y","headers":{"A":"Bearer ${MARK}"}}`]) {
    const r2 = await post('/post', { conv: 'room:alpha', text: spaced }, { cookie, 'x-csrf': token });
    const kept = h.history.conversation('room:alpha').message(((await r2.json()) as { id: string }).id)!.text;
    assert.equal(kept, `${spaced.slice(0, spaced.indexOf('{'))}{definition not kept}`);
  }
  // Any other command, and a plug of a named tool, are kept as typed.
  const plain = await post('/post', { conv: 'room:alpha', text: '/aven plug tool:tracker into project:alpha' }, { cookie, 'x-csrf': token });
  assert.equal(h.history.conversation('room:alpha').message(((await plain.json()) as { id: string }).id)!.text, '/aven plug tool:tracker into project:alpha');
  for (const f of walk(h.dir)) assert.equal(readFileSync(f, 'utf8').includes(MARK), false, `${f} holds the typed credential`);
});

test('/help shows the Home cheat-sheet to the caller; the composer gets the verbs and the file limit', async () => {
  const cookie = sessionCookie('u1', 'Ann');
  const token = csrf('u1', cookie);
  const r = await post('/post', { conv: 'room:alpha', text: '/help' }, { cookie, 'x-csrf': token });
  assert.equal(r.status, 200);
  await new Promise((rs) => setTimeout(rs, 20));
  assert.deepEqual(h.rec.calls.at(-1), { kind: 'home', args: { tenant: 'corp.example', user: 'u1' } });
  const html = await (await get('/r/alpha', { cookie })).text();
  assert.match(html, /<meta name="verbs" content="help home status [a-z ]+">/);
  assert.match(html, /<meta name="max-file-mb" content="20">/);
  assert.match(html, /data-conv="room:alpha" data-threads="/);
  assert.match(html, /<meta name="now" content="20\d\d-\d\d-\d\dT[^"]+Z">/);
  assert.match(html, /class="file-input" multiple/);
});

test('sign out ends the identity provider\'s session too: the cookie is cleared, the browser lands on our hand-off page, which refreshes to the end-session URL (never a redirect from the form\'s POST: Chrome holds those to form-action \'self\'), and the provider returns to /signed-out (no session needed)', async () => {
  const cookie = sessionCookie('u1', 'Ann');
  const token = csrf('u1', cookie);
  const out = await post('/logout', {}, { cookie, 'x-csrf': token });
  assert.equal(out.status, 303);
  assert.equal(out.headers.get('location'), '/signing-out', 'same-origin: allowed by form-action self');
  assert.ok(cookies(out).some((c) => c.startsWith(`${SESSION_COOKIE}=;`) && c.includes('Max-Age=0')));
  const handoff = await get('/signing-out'); // no cookie: the session is already gone
  assert.equal(handoff.status, 200);
  const end = `https://idp.example/logout?client_id=c1&amp;post_logout_redirect_uri=${encodeURIComponent('http://127.0.0.1:0/signed-out')}`;
  const html = await handoff.text();
  assert.ok(html.includes(`<meta http-equiv="refresh" content="0;url=${end}">`), 'the page refreshes to the end-session URL');
  assert.ok(html.includes(`<a class="btn primary" href="${end}">Continue</a>`), 'and links it for a browser that waits');
  assert.match(html, /<body class="out">/, 'no sidebar, no header: a page of nobody\'s');
  const page = await get('/signed-out');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /You are signed out.*href="\/login"/s);
});

test('names come from the login records, live: a record whose name is just the id shows its e-mail, and a post stored with that name follows', async () => {
  const at = new Date().toISOString();
  h.store.putWebUser({ id: 'u9', name: 'u9', email: 'nine@corp.example', seenAt: at });
  const cookie = sessionCookie('u9', 'u9'); // a session from that early login: the subject as the name
  const token = csrf('u9', cookie);
  assert.match(await (await get('/', { cookie })).text(), /<span class="viewer">nine@corp.example<\/span>/, 'the header');
  await post('/post', { conv: 'room:alpha', text: 'from nine' }, { cookie, 'x-csrf': token });
  const stored = h.history.conversation('room:alpha').all().find((m) => m.text === 'from nine')!;
  assert.deepEqual(stored.by, { id: 'u9', name: 'u9' }, 'the post keeps the name it was made with');
  assert.match(await (await get('/r/alpha', { cookie })).text(), /<span class="who">nine@corp.example<\/span>/, 'the thread card');
  h.store.putWebUser({ id: 'u9', name: 'Nine Lee', email: 'nine@corp.example', seenAt: at }); // a later login with a name
  const page = await (await get(`/r/alpha/t/${stored.id}`, { cookie })).text();
  assert.match(page, /<span class="who">Nine Lee<\/span>/, 'the message');
  assert.match(page, /<span class="viewer">Nine Lee<\/span>/);
});

test('WEB_AUTH=link: only the key signs in — no key, a wrong key or a stale one is a 401 that stores nobody', async () => {
  const link = harness({ auth: 'link', bind: '0.0.0.0', baseUrl: 'http://localhost:0' }, undefined);
  const key = 'k'.repeat(43);
  const linked = createWebServer({ cfg: link.cfg, store: link.store, reg, history: link.history, driver: link.driver, core: link.rec.core, messages: link.rec.messages, commands: link.rec.commands, filesRoot: join(tmpdir(), 'aven-web-link'), loginKey: key });
  const { port } = await linked.listen();
  const at = (path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers, redirect: 'manual' });
  const saved = { info: log.info, warn: log.warn, error: log.error };
  const logged: string[] = [];
  for (const k of ['info', 'warn', 'error'] as const) log[k] = (m: string) => void logged.push(m);
  try {
    for (const path of ['/login', '/login?key=', `/login?key=${'x'.repeat(43)}`, `/login?key=${key}x`]) {
      const r = await at(path);
      assert.equal(r.status, 401, path);
      assert.equal(cookies(r).filter((c) => c.startsWith(`${SESSION_COOKIE}=`)).length, 0, `${path}: no session cookie`);
      assert.match(await r.text(), /\.\/coach-aven link/);
    }
    assert.equal(link.store.getWebUser('local'), undefined, 'a refused login stores nobody');
    const home = await at('/');
    assert.equal(home.status, 303, 'no session: to the login, which answers 401');
    assert.match(home.headers.get('location')!, /^\/login/);
    assert.equal((await at('/stream')).status, 401);
    assert.equal((await at('/r/alpha')).status, 303, 'a room without a session: to the login');
    assert.equal((await fetch(`http://127.0.0.1:${port}/upload?conv=room:alpha&name=a.txt`, { method: 'PUT', body: 'x' })).status, 401, 'an upload without a session is refused');

    const ok = await at(`/login?key=${key}&next=%2Fr%2Falpha`);
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.get('location'), '/r/alpha');
    const cookie = cookies(ok).find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(';')[0];
    assert.equal((await at('/', { cookie })).status, 200);
    assert.equal(link.store.getWebUser('local')?.name, LOCAL_USER.name);
    assert.equal((await at('/auth/callback?code=x&state=y')).status, 303, 'no OIDC round trip under link');
    // Signed in, the local user's commands reach the router (isWebOperator in app.test.ts makes them operator verbs).
    const usage = await fetch(`http://127.0.0.1:${port}/post`, { method: 'POST', body: JSON.stringify({ conv: 'room:alpha', text: '/usage' }), headers: { 'content-type': 'application/json', cookie, 'x-csrf': csrf('local', cookie) } });
    assert.equal(usage.status, 200);
    const last = link.rec.calls.at(-1) as { kind: string; args: { text: string; conv: string } };
    assert.deepEqual([last.kind, last.args.text, last.args.conv], ['command', 'usage', 'room:alpha']);
    // A restart draws a new key: the old link is dead, the session (same secret) lives on.
    const next = createWebServer({ cfg: link.cfg, store: link.store, reg, history: link.history, driver: link.driver, core: link.rec.core, messages: link.rec.messages, commands: link.rec.commands, filesRoot: join(tmpdir(), 'aven-web-link'), loginKey: 'n'.repeat(43) });
    const p2 = (await next.listen()).port;
    try {
      assert.equal((await fetch(`http://127.0.0.1:${p2}/login?key=${key}`, { redirect: 'manual' })).status, 401, 'the previous boot\'s key');
      assert.equal((await fetch(`http://127.0.0.1:${p2}/`, { headers: { cookie }, redirect: 'manual' })).status, 200, 'a session from before the restart');
    } finally {
      await next.close();
    }
  } finally {
    await linked.close();
    Object.assign(log, saved);
  }
  assert.deepEqual(logged.filter((l) => l.includes(key)), [], 'the key never goes through the logger');
});

test('keyMatches: exact keys only, whatever the type or length', () => {
  assert.equal(keyMatches('abc', 'abc'), true);
  assert.equal(keyMatches('abc', 'abd'), false);
  assert.equal(keyMatches('abc', 'abcd'), false);
  assert.equal(keyMatches('abc', ''), false);
  assert.equal(keyMatches('abc', ['abc']), false);
  assert.equal(keyMatches('abc', undefined), false);
});

// ── the security review of 2026-10-30 ──────────────────────────────────────────────────────────────

test('sign-out ends every copy of the session; the allow-list holds on every request, not only at login', async () => {
  const cookie = sessionCookie('u6', 'Di');
  assert.equal((await get('/', { cookie })).status, 200);
  const stale = sessionCookie('u6', 'Di', { groups: ['staff'] }); // another browser's copy, issued before the sign-out
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await post('/logout', {}, { cookie, 'x-csrf': csrf('u6', cookie) })).status, 303);
  assert.ok(h.store.getWebUser('u6')?.loggedOutAt);
  assert.equal((await get('/', { cookie: stale })).status, 303, 'a copy issued before the sign-out is dead');
  assert.equal((await post('/action', { action: 'cancel_turn' }, { cookie: stale, 'x-csrf': csrf('u6', stale) })).status, 401);
  // Off the allow-list (no listed e-mail, no listed group): no page and no endpoint, whatever the cookie says.
  const outsider = sessionCookie('u7', 'Ed', { email: 'ed@else.example', groups: ['guests'] });
  assert.equal((await get('/', { cookie: outsider })).status, 403);
  assert.equal((await post('/post', { conv: 'room:alpha', text: 'hi' }, { cookie: outsider, 'x-csrf': csrf('u7', outsider) })).status, 403);
  assert.equal((await get('/', { cookie: sessionCookie('u8', 'Fay', { email: 'ann@corp.example' }) })).status, 200, 'a listed e-mail');
});

test('the live stream: at most ten open pages per person', async () => {
  const cookie = sessionCookie('u9', 'Gus');
  const ctrl = new AbortController();
  const open = await Promise.all(Array.from({ length: 10 }, () => fetch(`${base}/stream?conv=room:alpha`, { headers: { cookie }, signal: ctrl.signal })));
  assert.ok(open.every((r) => r.status === 200));
  assert.equal((await fetch(`${base}/stream?conv=room:alpha`, { headers: { cookie }, signal: ctrl.signal })).status, 429);
  ctrl.abort();
  await new Promise((r) => setTimeout(r, 50));
  const again = new AbortController();
  assert.equal((await fetch(`${base}/stream?conv=room:alpha`, { headers: { cookie }, signal: again.signal })).status, 200, 'closed pages free their slots');
  again.abort();
});

test('the local modes: no redirect off the site after sign-in, and only a loopback host name is answered', async () => {
  const local = harness({ auth: 'none' }, undefined);
  const { port } = await local.server.listen();
  try {
    for (const next of ['/%5Cevil.example', '//evil.example', '/ok%5C..', 'https://evil.example']) {
      const r = await fetch(`http://127.0.0.1:${port}/login?next=${next}`, { redirect: 'manual' });
      assert.equal(r.headers.get('location'), '/', next);
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/login?next=/r/alpha`, { redirect: 'manual' })).headers.get('location'), '/r/alpha');
    const { request } = await import('node:http');
    const status = (host: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: '/login', headers: { host } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end();
      });
    assert.equal(await status('rebind.evil.example'), 421, 'a page elsewhere that rebinds its name to 127.0.0.1');
    assert.equal(await status(`localhost:${port}`), 303);
    assert.equal(await status(`127.0.0.1:${port}`), 303);
  } finally {
    await local.server.close();
  }
});

test('a button as the page renders it is a click the server takes — the browser sends back what it was shown', async () => {
  const cookie = sessionCookie('u1', 'Ann');
  const conv = h.history.conversation('room:alpha');
  conv.append({ t: 'post', id: 'root9', by: { id: 'u1', name: 'Ann' }, text: 'go' });
  await h.driver.post({ conv: 'room:alpha', thread: 'root9' }, { kind: 'status', line: 'Working…', turnId: 't9-1', notify: 'Working…' });
  const page = await (await get('/r/alpha/t/root9', { cookie })).text();
  const m = /data-action="cancel_turn" data-value="([^"]*)" data-sig="([^"]*)"/.exec(page);
  assert.ok(m, 'the rendered button carries its signature');
  const attr = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const r = await post('/action', { action: 'cancel_turn', value: attr(m[1]), sig: m[2], conv: 'room:alpha', thread: 'root9' }, { cookie, 'x-csrf': csrf('u1', cookie) });
  assert.equal(r.status, 202);
});

// The Home page is the core's Home view (the flags, the operator's section), with the page's own rooms.
test('GET /: the page carries what the core puts on a Home — the operator section for an operator only', async () => {
  const ann = sessionCookie('ann');
  const plain = await (await get('/', { cookie: ann })).text();
  assert.match(plain, /\/operators/); // the flag's cheat-sheet lines
  assert.doesNotMatch(plain, /🛠 Operator/);
  assert.match(plain, /href="\/r\/alpha"/); // the rooms are the page's, not the view's project list
  const op = await (await get('/', { cookie: sessionCookie('op') })).text();
  assert.match(op, /<h3>🛠 Operator<\/h3>/);
  assert.match(op, /<strong>alpha<\/strong> — model <code>opus<\/code>/);
});

// ── the organisations in the navigation (web-chat-driver 8.1, 8.3; organisation-membership 9.2, 10.9) ──

/** `server`'s organisations as the chat reads them: Bluefin, whose key it keeps and whose entry names a provider, and Harbor, which names none. */
function orgsOf(o: { held?: boolean; signedIn?: string[] } = {}): OrgWeb {
  const held = o.held === false ? [] : [{ ...testOrg('harbor'), keeps: undefined }, { ...testOrg('bluefin', providerAt('https://id.bluefin.example')), keeps: true }];
  return createOrgWeb({
    chat: {
      node: 'server', hub: 'hub.example', contexts: () => held as never, keptFor: (p) => p,
      signIn: async () => assert.fail('nobody signs in here'), signOut: () => assert.fail('nor out'),
      signedIn: (ctx, who) => (ctx.name === 'bluefin' && o.signedIn?.includes(who) ? [{ person: 'owen@bluefin.example', until: Date.now() + 60_000 }] : []),
    },
    dir: mkdtempSync(join(tmpdir(), 'aven-web-orgs-')), me: () => ({ name: 'server', key: testOrg('x').id }), isOperator: (u) => u === 'owen', person: (u) => `web:${u}`,
    changed: async () => {}, tz: 'UTC', cmd: '/aven',
  });
}
const three: RegistryRef = { current: { projects: [{ slug: 'shop', repos: ['Bluefin/shop'], organisation: 'bluefin' }, { slug: 'clientsite', repos: ['Harbor/site'], organisation: 'harbor' }, { slug: 'ops', repos: ['Org/ops'] }] } } as unknown as RegistryRef;
async function opened(more: Parameters<typeof harness>[2], run: (o: { w: ReturnType<typeof harness>; page(user: string, path?: string): Promise<string>; get(user: string, path: string, kept?: string): Promise<Response>; step(user: string, body: unknown): Promise<Response> }) => Promise<void>): Promise<void> {
  const w = harness({}, fakeOidc(), more);
  const at = `http://127.0.0.1:${(await w.server.listen()).port}`;
  try {
    await run({
      w,
      page: async (user, path = '/') => (await fetch(`${at}${path}`, { headers: { cookie: sessionCookie(user) } })).text(),
      // `kept`: the organisation the browser last showed (its cookie).
      get: (user, path, kept) => fetch(`${at}${path}`, { headers: { cookie: `${sessionCookie(user).split(';')[0]}${kept ? `; aven_org=${kept}` : ''}` } }),
      step: (user, body) => {
        const cookie = sessionCookie(user);
        return fetch(`${at}/dialog`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', cookie, 'x-csrf': csrf(user, cookie) } });
      },
    });
  } finally {
    await w.server.close();
  }
}
const navOf = (html: string): string => /<nav class="side">.*?<\/nav>/s.exec(html)![0];
/** A page without what differs at every load: the CSRF token and the clock. */
const steady = (html: string): string => html.replace(/<meta name="(csrf|now)" content="[^"]*">|name="csrf" value="[^"]*"/g, '');

const railOf = (html: string): string[] => [...(/<aside class="rail"[^>]*>(.*?)<\/aside>/s.exec(html)?.[1] ?? '').matchAll(/data-org-id="([^"]+)" title="([^"]+)"/g)].map((m) => `${m[1]} ${m[2]}`);
/** The navigation's lists: which organisation, whether hidden, the links. */
const listsOf = (nav: string) => [...nav.matchAll(/<section class="org-lists" data-group="([^"]+)"( hidden)?>(.*?)<\/section>/gs)].map((m) => [m[1], !m[2], [...m[3]!.matchAll(/href="([^"]+)"/g)].map((x) => x[1])]);

test('Scenario: Two organisations and a project of the node\'s own — the switcher lists each, then the node; the navigation shows the chosen one\'s rooms and private conversations', async () => {
  await opened({ orgs: orgsOf(), reg: three }, async ({ page }) => {
    const html = await page('sam');
    assert.deepEqual(railOf(html), ['org:bluefin bluefin — not signed in', 'org:harbor harbor', 'node server'], 'bluefin marked: Sam may sign in there and has not');
    assert.deepEqual(listsOf(navOf(html)), [
      ['org:bluefin', true, ['/r/shop', '/p/shop']],
      ['org:harbor', false, ['/r/clientsite', '/p/clientsite']],
      ['node', false, ['/r/ops', '/p/ops']],
    ]);
    assert.match(navOf(html), /<summary><span class="name">bluefin<\/span>/, 'the menu is headed by the one chosen');
  });
});

test('Scenarios: The choice is kept, A link into another organisation — a room shows its own, the root page the browser\'s last, `?org=` switches', async () => {
  await opened({ orgs: orgsOf(), reg: three }, async (o) => {
    const get = (path: string, kept?: string) => o.get('sam', path, kept);
    const shown = async (r: Response) => listsOf(navOf(await r.text())).filter((l) => l[1]).map((l) => l[0]);
    const kept = (r: Response) => /aven_org=([^;]*)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
    const room = await get('/r/clientsite', 'org:bluefin');
    assert.equal(kept(room), 'org:harbor', 'a room of harbor chooses harbor, and the browser keeps it');
    assert.deepEqual(await shown(room), ['org:harbor']);
    const home = await get('/', 'org:harbor');
    assert.deepEqual(await shown(home), ['org:harbor'], 'the root page shows the last choice');
    assert.equal(kept(home), undefined, 'unchanged, so not written again');
    const switched = await get('/?org=node', 'org:harbor');
    assert.deepEqual(await shown(switched), ['node']);
    assert.equal(kept(switched), 'node');
    assert.deepEqual(await shown(await get('/', 'org:nowhere')), ['org:bluefin'], 'a choice among the viewer\'s own only');
  });
});

test('Scenarios: An operator, Somebody else, Not signed in there, An organisation without a provider — who is offered what', async () => {
  const offered = (nav: string): string[][] => [...nav.matchAll(/data-org="([a-z]+)"(?: data-name="([^"]+)")?/g)].map((m) => [m[1]!, ...(m[2] ? [m[2]] : [])]);
  await opened({ orgs: orgsOf({ signedIn: ['web:owen'] }), reg: three }, async ({ page }) => {
    assert.deepEqual(offered(navOf(await page('owen'))), [['nodes', 'bluefin'], ['add']], 'Owen is signed in, keeps the key, and may add');
    assert.match(navOf(await page('owen', '/r/shop')), /<details class="org-menu">.*Add organisation<\/button><form method="post" action="\/logout"/s, 'the menu ends with it, then Sign out, on every page');
    assert.match(navOf(await page('owen')), /<a class="btn small node-link" href="\/node">Node<\/a>/, 'and the page Node, for an operator');
    assert.doesNotMatch(navOf(await page('sam')), /node-link/);
    assert.deepEqual(offered(navOf(await page('sam'))), [['signin', 'bluefin']], 'nobody signs in to harbor, and Sam adds nothing');
  });
});

test('Scenarios: A node that holds no organisation, Rules are off, Rules on, no organisation yet — the pages are what they were, but for an operator\'s "Node" and "Add organisation"', async () => {
  const paths = ['/', '/r/shop', '/p/ops', '/r/none'];
  const before: string[] = [];
  await opened({ reg: three }, async ({ page, step }) => {
    for (const p of paths) before.push(steady(await page('owen', p)));
    assert.doesNotMatch(before.join(''), /data-org=|Add organisation/);
    const r = await step('owen', { org: 'add' });
    assert.deepEqual([r.status, await r.json()], [404, { error: 'this dialog has expired — open it again' }], 'with the rules off there is no such step');
  });
  await opened({ orgs: orgsOf({ held: false }), reg: three }, async ({ page }) => {
    const button = '<a class="btn small node-link" href="/node">Node</a><button type="button" class="btn small add-org" data-org="add">Add organisation</button>';
    for (const [i, p] of paths.entries()) {
      assert.equal(steady(await page('sam', p)).replaceAll('sam', 'owen'), before[i], `${p} for Sam`);
      assert.equal(steady(await page('owen', p)).replace(button, ''), before[i], `${p} for Owen`);
    }
    assert.ok((await page('owen')).includes(button));
  });
});

test('Scenario: Nobody but an operator — a step Sam sends by hand is refused with the sentence that says who can; Owen gets the dialog in the answer', async () => {
  await opened({ orgs: orgsOf(), reg: three }, async ({ step }) => {
    const no = await step('sam', { org: 'create', values: { org: 'caldora' } });
    assert.deepEqual([no.status, await no.json()], [403, { error: ONLY_OPERATORS }]);
    const yes = await step('owen', { org: 'add' });
    const { dialog } = (await yes.json()) as { dialog: { title: string; html: string } };
    assert.deepEqual([yes.status, dialog.title], [200, 'Add organisation']);
    assert.match(dialog.html, /data-org="join".*data-org="create"/s);
    assert.equal((await step('owen', { org: 'join', values: 'x' })).status, 200, 'values of the wrong shape read as none');
  });
});

// ── the page Node and its JSON (OpenSpec node-page) ──

/** A node's picture as the plane gives it: one organisation, one project with an unset reference, one written rule. */
const PICTURE: NodePicture = {
  schema: 1, at: '2031-03-02T10:00:00.000Z', node: 'server', hub: { name: 'server', url: 'wss://hub.example' },
  organisations: [{ name: 'bluefin', id: 'k1', key: 'here', admitted: '2031-03-01T09:00:00.000Z', entry: 2, provider: 'https://id.bluefin.example', signIns: [{ person: 'owen@bluefin.example', machine: true, for: 'cli', until: '2031-03-02T18:00:00.000Z', state: 'renewing' }], nodes: [{ name: 'server', key: 'k2', at: '2031-03-01T09:00:00.000Z', removed: false }, { name: 'old<box>', key: 'k3', at: '2031-03-01T09:00:00.000Z', removed: true }], met: [] }],
  inventory: {
    schema: 1, at: '2031-03-02T10:00:00.000Z', config: { status: 'pending', diskFingerprint: 'f1' }, totals: { projects: 1, mcpEntries: 1, unsetReferences: 1, activeGrants: 0 },
    tools: [{ name: 'notes', kind: 'remote', url: 'https://notes.example/mcp', risky: true }], kept: [],
    projects: [{
      slug: 'shop', repos: ['Bluefin/shop'], gitFlow: 'pr', organisation: 'bluefin', sandbox: { privileged: false, dind: false, mounts: [] },
      mcp: [{ name: 'tracker', kind: 'remote', url: 'https://tracker.example/mcp', headers: [{ key: 'Authorization', refs: [{ name: 'TRACKER_TOKEN', set: false }] }] }],
      tools: [{ name: 'notes' }], served: [{ server: 'host' }],
      reach: { workspaces: [], operators: { named: [], chat: [], everyone: false }, accept: { agents: [], people: [], groups: [] }, endpoint: false },
      settings: { model: { source: 'default' }, effort: { source: 'default' } }, grants: [], routines: [],
    }],
  },
  rules: [
    { who: 'web:*', may: 'see', on: 'project:shop', source: 'registry: no workspaces block (the home workspace sees every project)', direct: false },
    { who: 'web:sam', may: 'see', on: 'node', by: 'web:owen', since: '2031-03-02T09:00:00.000Z', direct: false },
    { who: 'project:shop', may: 'call', on: 'tool:tracker', source: 'registry: mcp entry of shop', direct: true },
  ],
  revoked: [],
};

test('Scenarios: The page and the JSON are one picture; Somebody the check refuses — the page says why, the JSON answers 403', async () => {
  const asked: string[] = [];
  const node = { picture: (user: string) => (asked.push(user), user === 'owen' ? { ok: true as const, picture: PICTURE } : { ok: false as const, why: 'you may not see `node`. The node\'s operators see it, and whoever a rule lets: `allow <who> see node`.' }) };
  const w = harness({}, fakeOidc(), { node });
  const at = `http://127.0.0.1:${(await w.server.listen()).port}`;
  const get = (user: string, path: string) => fetch(`${at}${path}`, { headers: { cookie: sessionCookie(user) } });
  try {
    const json = await get('owen', '/api/node');
    assert.equal(json.status, 200);
    assert.deepEqual(await json.json(), PICTURE, 'the operation\'s document, as it is');
    const html = await (await get('owen', '/node')).text();
    assert.match(html, /<h1>Node server<\/h1>/);
    assert.match(html, /<strong>bluefin<\/strong><\/td><td>kept on this node<\/td><td>server, <s>old&lt;box&gt;<\/s><\/td>/, 'a name is escaped, a removed node struck');
    assert.match(html, /<code>tracker<\/code>.*<span class="warn">not set: TRACKER_TOKEN<\/span>/s, 'a reference the environment does not set, by name');
    assert.match(html, /<code>notes<\/code> <span class="meta">remote · https:\/\/notes\.example\/mcp · risky/);
    assert.match(html, /The configuration on disk changed after the bot loaded it/);
    // Who reaches the project: the rules on it and on the node, not the one about what its sessions call.
    const card = /<details class="node-project">.*?<\/details>/s.exec(html)![0];
    assert.match(card, /<code>web:\*<\/code><\/td><td>see<\/td>/);
    assert.match(card, /<code>web:sam<\/code><\/td><td>see<\/td><td><code>node<\/code>.*allowed by web:owen, 2031-03-02 09:00 UTC/s);
    assert.doesNotMatch(card, /<td><code>tool:tracker<\/code>/);
    assert.match(html, /<code>tool:tracker<\/code>.*not checked per call/s, 'the whole table has it');

    const refusedJson = await get('sam', '/api/node');
    assert.equal(refusedJson.status, 403);
    assert.match(((await refusedJson.json()) as { error: string }).error, /you may not see `node`/);
    const refused = await get('sam', '/node');
    assert.equal(refused.status, 403);
    const text = await refused.text();
    assert.match(text, /you may not see <code>node<\/code>.*<code>allow &lt;who&gt; see node<\/code>/s, 'why, and the command that changes it');
    assert.doesNotMatch(/<main class="main" id="main">.*<\/main>/s.exec(text)![0], /bluefin|tracker|shop|web:sam/, 'nothing of the picture: the navigation is every page\'s');
    assert.deepEqual(asked, ['owen', 'owen', 'sam', 'sam'], 'asked at every reading');
    assert.equal((await fetch(`${at}/api/node`)).status, 401, 'not signed in: JSON, no redirect');
  } finally {
    await w.server.close();
  }
});

test('Scenarios: A proposal made in Slack, decided on the page; Nothing to decide (proposal-inbox) — the page lists what its viewer could decide, as cards with signed buttons, the JSON has it as `waiting`; a press decides it and tells the page to show itself again; a viewer with nothing to decide sees no section', async () => {
  const card = { kind: 'proposal' as const, proposal: { id: 'p1', node: 'server', project: 'shop', edits: [{ plug: 'tracker' }], asker: 'U0SAM' }, state: 'pending' as const };
  const pressed: [string, string, boolean][] = [];
  const node = {
    picture: () => ({ ok: true as const, picture: PICTURE }),
    waiting: (user: string) => (user === 'owen' ? [card] : []),
    decide: async (user: string, id: string, applied: boolean) => (pressed.push([user, id, applied]), applied ? {} : { reply: 'Only the asker, or somebody who could apply it, may dismiss this proposal: it is still waiting.' }),
  };
  const w = harness({}, fakeOidc(), { node });
  const at = `http://127.0.0.1:${(await w.server.listen()).port}`;
  const get = (user: string, path: string) => fetch(`${at}${path}`, { headers: { cookie: sessionCookie(user) } });
  try {
    const html = await (await get('owen', '/node')).text();
    assert.match(html, /<h2>Waiting for your decision<\/h2>.*Proposed change: <code>shop<\/code> on <code>server<\/code>.*plug <code>tracker<\/code>.*<h2>Organisations<\/h2>/s, 'above the picture');
    const sig = /data-action="proposal_apply" data-value="p1" data-sig="([^"]+)"/.exec(html)?.[1];
    assert.equal(sig, buttonSig(SECRET, 'proposal_apply', 'p1'), 'a button this server signed');
    assert.deepEqual(((await (await get('owen', '/api/node')).json()) as { waiting: unknown }).waiting, [card.proposal]);
    assert.doesNotMatch(await (await get('sam', '/node')).text(), /Waiting for your decision|proposal_apply/);
    assert.deepEqual(((await (await get('sam', '/api/node')).json()) as { waiting: unknown }).waiting, []);

    const cookie = sessionCookie('owen');
    const press = (body: unknown) => fetch(`${at}/action`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', cookie, 'x-csrf': csrf('owen', cookie) } });
    assert.equal((await press({ action: 'proposal_apply', value: 'p1' })).status, 403, 'unsigned');
    assert.equal((await press({ action: 'proposal_apply', value: 'p2', sig })).status, 403, 'another proposal under this one\'s signature');
    const applied = await press({ action: 'proposal_apply', value: 'p1', sig });
    assert.deepEqual([applied.status, await applied.json()], [200, { ok: true, reload: true }]);
    const dismissed = await press({ action: 'proposal_dismiss', value: 'p1', sig: buttonSig(SECRET, 'proposal_dismiss', 'p1') });
    assert.deepEqual(await dismissed.json(), { ok: true, reload: true, reply: 'Only the asker, or somebody who could apply it, may dismiss this proposal: it is still waiting.' });
    assert.deepEqual(pressed, [['owen', 'p1', true], ['owen', 'p1', false]]);
  } finally {
    await w.server.close();
  }
});

test('without the rules there is no page Node and no JSON of it', async () => {
  const w = harness();
  const at = `http://127.0.0.1:${(await w.server.listen()).port}`;
  try {
    assert.equal((await fetch(`${at}/node`, { headers: { cookie: sessionCookie('owen') } })).status, 404);
    assert.equal((await fetch(`${at}/api/node`, { headers: { cookie: sessionCookie('owen') } })).status, 404);
    assert.equal((await fetch(`${at}/console`, { headers: { cookie: sessionCookie('owen') } })).status, 404);
  } finally {
    await w.server.close();
  }
});

test('Home lists the organisation\'s projects: each with its room, private conversation, latest thread and where its threads stand; the cheat-sheet folded below; another organisation\'s projects not', async () => {
  await opened({ orgs: orgsOf(), reg: three }, async ({ w, get }) => {
    const shop = w.history.conversation('room:shop');
    shop.append({ t: 'post', id: 'old', by: { id: 'u1', name: 'Ann' }, text: 'tidy the cart' });
    shop.append({ t: 'post', id: 'new', by: { id: 'u2', name: 'Bob' }, text: 'Why is **checkout** slow?' });
    shop.append({ t: 'post', id: 'new-s', thread: 'new', view: { kind: 'status', line: 'Working', turnId: 't', notify: '' } });
    const html = await (await get('sam', '/', 'org:bluefin')).text();
    const home = /<section class="home">.*<\/section>/s.exec(html)![0];
    const rows = [...home.matchAll(/<div class="proj">.*?<\/div><(?:a class="proj-latest"|p class="meta proj-none").*?<\/(?:a|p)><\/div>/gs)].map((m) => m[0]);
    assert.equal(rows.length, 1, 'bluefin\'s one project; harbor\'s and the node\'s are not listed');
    assert.match(rows[0]!, /<a class="proj-name" href="\/r\/shop">#shop<\/a>/);
    assert.match(rows[0]!, /<span class="state working">.*1 working<\/span>/);
    assert.match(rows[0]!, /<a class="proj-private" href="\/p\/shop">/);
    assert.match(rows[0]!, /<a class="proj-latest" href="\/r\/shop\/t\/new">.*<span class="who">Bob<\/span> Why is checkout slow\?<\/span><span class="state working">/s, 'the latest thread, its words plain, where it stands');
    assert.match(home, /<details class="manual"><summary>How to use CoachAven<\/summary><h2>CoachAven — your coding agent<\/h2><h3>How to use me<\/h3>/, 'the cheat-sheet folded, without its own list of projects');
    const harbor = await (await get('sam', '/?org=org:harbor')).text();
    assert.match(harbor, /<a class="proj-name" href="\/r\/clientsite">#clientsite<\/a>.*No threads yet/s);
    assert.doesNotMatch(/<section class="home">.*<\/section>/s.exec(harbor)![0], /#shop/);
  });
});

// ── the page Map (OpenSpec topology-map) ──

/** The map's web part over the picture above: the check as the page Node's, a bus, what runs and waits now. */
function mapNode(o: { busy?: string[]; held?: string[]; streamMs?: number } = {}) {
  const asked: string[] = [];
  const bus = createActivity();
  const read = (user: string) => {
    asked.push(user);
    return user === 'owen' ? { ok: true as const, map: topologyMap({ ...PICTURE, doors: { surfaces: ['web'], projects: [{ slug: 'shop', web: true }] } }) } : { ok: false as const, why: 'you may not see `node`. The node\'s operators see it, and whoever a rule lets: `allow <who> see node`.' };
  };
  const node = { picture: () => ({ ok: true as const, picture: PICTURE }), map: { read, activity: bus, busy: () => o.busy ?? [], held: () => o.held ?? [], ...(o.streamMs ? { streamMs: o.streamMs } : {}) } };
  return { node, bus, asked };
}

test('Scenarios: An operator opens the map; Somebody the check refuses; The drawing library\'s stylesheet — the page carries the map as a data block, the library has its own versioned, cached path', async () => {
  const { node, asked } = mapNode();
  const w = harness({}, fakeOidc(), { node });
  const at = `http://127.0.0.1:${(await w.server.listen()).port}`;
  const get = (user: string, path: string) => fetch(`${at}${path}`, { headers: { cookie: sessionCookie(user) } });
  try {
    const page = await get('owen', '/map');
    assert.equal(page.status, 200);
    const html = await pageHtml(page, true);
    assert.ok(html.includes(`<link rel="stylesheet" href="${assetPath('app.css')}" id="__________cytoscape_stylesheet">`), 'the library finds its stylesheet and inserts no <style> the CSP would refuse');
    const lib = /<script src="(\/assets\/vendor\/cytoscape-[\d.]+\.min\.js)" defer><\/script><script src="\/assets\/map\.[a-f0-9]{64}\.js" defer><\/script>/.exec(html)?.[1];
    assert.equal(lib, '/assets/vendor/cytoscape-3.35.1.min.js');
    const data = JSON.parse(/<script type="application\/json" id="map-data">(.*?)<\/script>/s.exec(html)![1]!) as { nodes: { id: string }[] };
    assert.ok(data.nodes.some((n) => n.id === 'project:shop'));
    assert.ok(!/<script type="application\/json" id="map-data">(.*?)<\/script>/s.exec(html)![1]!.includes('<'), 'no `<` inside the data block');
    const libRes = await fetch(`${at}${lib}`);
    assert.equal(libRes.status, 200);
    assert.match(libRes.headers.get('cache-control')!, /immutable/);
    assert.match(libRes.headers.get('content-type')!, /javascript/);
    assert.equal((await libRes.arrayBuffer()).byteLength, readFileSync(new URL('../../../node_modules/cytoscape/dist/cytoscape.min.js', import.meta.url)).byteLength);
    assert.match(await (await get('owen', '/node')).text(), /<a href="\/map">Map<\/a>/, 'the page Node leads to it');

    const refused = await get('sam', '/map');
    assert.equal(refused.status, 403);
    assert.doesNotMatch(await pageHtml(refused), /map-data/);
    const stream = await get('sam', '/map/stream');
    assert.deepEqual([stream.status, ((await stream.json()) as { error: string }).error.includes('allow <who> see node')], [403, true]);
    assert.equal((await fetch(`${at}/map/stream`)).status, 401, 'not signed in: JSON, no redirect');
    assert.deepEqual(asked, ['owen', 'sam', 'sam']);
  } finally {
    await w.server.close();
  }
});

test('Scenarios: Opened in the middle of a turn; A held message in the snapshot; A tool call with secrets in its input — the stream sends marks only', async () => {
  const { node, bus } = mapNode({ busy: ['shop'], held: ['shop'] });
  const w = harness({}, fakeOidc(), { node });
  const at = `http://127.0.0.1:${(await w.server.listen()).port}`;
  try {
    const res = await fetch(`${at}/map/stream`, { headers: { cookie: sessionCookie('owen') } });
    assert.equal(res.status, 200);
    const got = frames(res, 3);
    await new Promise((r) => setTimeout(r, 100));
    bus.publish({ kind: 'tool', project: 'shop', server: 'tracker' });
    bus.publish({ kind: 'ask', via: 'session', from: 'server', project: 'shop', may: 'write', on: 'session:slack:C0SECRET/1700000000.000100', answer: 'done' });
    bus.publish({ kind: 'turn', project: 'nowhere', state: 'started' }); // nothing drawn: nothing sent
    const f = await got;
    assert.deepEqual(f.map((x) => x.event), ['snapshot', 'marks', 'marks']);
    assert.deepEqual(f[0]!.data, { marks: [{ id: 'project:shop', mark: 'working' }, { id: 'project:shop', mark: 'held' }] });
    assert.deepEqual(f[1]!.data, { marks: [{ id: 'project:shop/mcp:tracker->project:shop', mark: 'pulse' }] });
    assert.deepEqual(f[2]!.data, { marks: [{ id: 'project:shop', mark: 'pulse' }] });
    assert.ok(!JSON.stringify(f).includes('C0SECRET'), 'no conversation key');
  } finally {
    await w.server.close();
  }
});

test('Scenario: A rule revoked while the map is open — the stream ends itself, and its place is given back', async () => {
  const { node } = mapNode({ streamMs: 150 });
  const w = harness({}, fakeOidc(), { node });
  const at = `http://127.0.0.1:${(await w.server.listen()).port}`;
  try {
    const res = await fetch(`${at}/map/stream`, { headers: { cookie: sessionCookie('owen') } });
    const reader = res.body!.getReader();
    let done = false;
    const deadline = Date.now() + 3000;
    while (!done && Date.now() < deadline) done = (await reader.read()).done;
    assert.ok(done, 'ended by the server');
    // Every place is free again: the limit of open pages lets ten more in.
    const more = await Promise.all(Array.from({ length: 10 }, () => fetch(`${at}/map/stream`, { headers: { cookie: sessionCookie('owen') } })));
    assert.deepEqual(more.map((r) => r.status), Array(10).fill(200));
    const over = await fetch(`${at}/map/stream`, { headers: { cookie: sessionCookie('owen') } });
    assert.equal(over.status, 429);
    for (const r of more) void r.body?.cancel();
  } finally {
    await w.server.close();
  }
});

test('without the rules there is no page Map, no stream and no library', async () => {
  const w = harness();
  const at = `http://127.0.0.1:${(await w.server.listen()).port}`;
  try {
    for (const p of ['/map', '/map/stream']) assert.equal((await fetch(`${at}${p}`, { headers: { cookie: sessionCookie('owen') } })).status, 404, p);
    assert.notEqual((await fetch(`${at}/assets/vendor/cytoscape-3.35.1.min.js`, { redirect: 'manual' })).status, 200, 'no library is served');
  } finally {
    await w.server.close();
  }
});

test('map.js draws details as text: it never sets markup', () => {
  const js = readFileSync(new URL('./static/map.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(js, /textContent/);
});

test('the map keeps a project working while another of its turns runs, and held while another message waits (topology-map review)', async () => {
  const busy = ['shop'];
  const held = ['shop'];
  const { node, bus } = mapNode({ busy, held });
  const w = harness({}, fakeOidc(), { node });
  const at = `http://127.0.0.1:${(await w.server.listen()).port}`;
  try {
    const res = await fetch(`${at}/map/stream`, { headers: { cookie: sessionCookie('owen') } });
    const got = frames(res, 3);
    await new Promise((r) => setTimeout(r, 100));
    bus.publish({ kind: 'turn', project: 'shop', state: 'ended' }); // another turn of shop still runs: nothing to send
    bus.publish({ kind: 'held', project: 'shop', released: true }); // another message still waits: nothing to send
    busy.length = 0;
    bus.publish({ kind: 'turn', project: 'shop', state: 'ended', failed: true });
    held.length = 0;
    bus.publish({ kind: 'held', project: 'shop', released: true });
    const f = await got;
    assert.deepEqual(f.slice(1).map((x) => x.data), [{ marks: [{ id: 'project:shop', mark: 'idle' }, { id: 'project:shop', mark: 'error' }] }, { marks: [{ id: 'project:shop', mark: 'released' }] }]);
  } finally {
    await w.server.close();
  }
});

test('ensemble navigation and every read or command are gated at request time, including over a node route', async t => {
  const path = '/ensemble/desk/field';
  const calls: unknown[] = [];
  let allowed = true;
  const { server } = harness({},fakeOidc(),{ensembles:s => allowed && s.user === 'operator' ? [{
    path,peer:'desk',slug:'field',call:async a => { calls.push(a); return {
      run:null, events:[{actor:'one',text:'**field**'}], webMarkdown:[['**field**','<img src=x>']],
    }; },
  }] : []});
  const address = 'http://127.0.0.1:' + (await server.listen()).port;
  t.after(() => server.close());
  const cookie = sessionCookie('operator');
  const headers = {cookie};
  const page = await fetch(address+path,{headers});
  assert.match(await page.text(),/ensemble\.[a-f0-9]+\.js/);
  const api = address+'/api'+path;
  assert.equal((await fetch(api)).status,401);
  assert.equal((await fetch(api,{headers:{cookie:sessionCookie('else')}})).status,404);
  assert.equal((await fetch(api+'other',{headers})).status,404);
  const send = (token:string) => fetch(api,{method:'POST',headers:{cookie,'content-type':'application/json','x-csrf':token},
    body:JSON.stringify({op:'pause',id:'cmd'})});
  assert.equal((await send('invalid')).status,403);
  assert.equal(calls.length,0);
  const view = await fetch(api+'?after=4&op=approve',{headers});
  assert.equal(view.status,200);
  const body = await view.json() as { webMarkdown:string[][] };
  assert.deepEqual(body.webMarkdown,[['**field**','<p><strong>field</strong></p>\n']]);
  assert.equal((await send(csrf('operator',cookie))).status,200);
  allowed = false;
  assert.equal((await send(csrf('operator',cookie))).status,404);
  assert.deepEqual(calls,[{op:'read',after:4,offset:0,run:undefined},{op:'pause',id:'cmd'}]);
});

test('only node operators see the console, its links and API. Prompts stay out of HTML and proposal buttons are signed', async () => {
  let allowed = true, operator = true;
  let whileWaiting: (() => Promise<void>) | undefined;
  const calls: string[] = [];
  const card = { kind: 'proposal' as const, proposal: { id: 'p1', node: 'server', project: 'shop', edits: [{ plug: 'tracker' }] }, state: 'pending' as const };
  const attack = '</script><img src=x onerror=alert(1)>';
  const inspect: AgentConsole = {
    operator: user => operator && user === 'owen',
    read: (pic, user) => { assert.equal(user, 'owen'); return { node: pic.node, at: pic.at, pending: false, revision: undefined, installations: [], addOrganisation: false,
      tools: [{ kind: 'direct', holder: 'here', name: attack, entry: attack, links: [] }], projects: [], proposals: [], needs: [] }; },
    start: (_pic, _user, input) => {
      calls.push('start');
      if (input.slug !== 'shop') return;
      return {
        slug: 'shop', route: 'web', surface: 'web', files: false, routes: [], project: { value: 'secret project instructions', version: 'v1', source: 'json' },
        base: 'base', mcp: [], system: input.projectDraft ?? 'original', turn: 'sample', redacted: false,
        sessions: { matching: 0, previous: 0, unknown: 0, latest: [] },
      };
    },
    installation: async (_pic, _user, body) => {
      calls.push('installation');
      if ((body as { revoke?: boolean }).revoke) operator = false;
      await whileWaiting?.();
      return { ok: true, changed: true };
    },
    change: async (_pic, _user, _body, active) => {
      calls.push('change');
      assert.equal(active(), true);
      await whileWaiting?.();
      assert.equal(active(), !whileWaiting);
      return { ok: false, why: 'stale' };
    },
    decideNeed: (_user, id, plan) => { calls.push('need'); return id === 'n' && plan; },
  };
  const w = harness({}, fakeOidc(), { node: {
    map: { read: () => ({ ok: true, map: topologyMap(PICTURE, []) }), activity: createActivity(), busy: () => [], held: () => [] },
    console: inspect, picture: () => allowed ? { ok: true, picture: PICTURE } : { ok: false, why: 'no access' },
    waiting: user => user === 'owen' ? [card] : [],
  } });
  const base = `http://127.0.0.1:${(await w.server.listen()).port}`;
  const get = (user: string, path: string) => fetch(base + path, { headers: { cookie: sessionCookie(user) } });
  const post = (name: string, data: unknown, user = 'owen', extra: Record<string, string> = {}) => {
    const cookie = sessionCookie(user);
    return fetch(base + '/api/console/' + name, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf': csrf(user, cookie), ...extra },
      body: typeof data === 'string' ? data : JSON.stringify(data) });
  };
  try {
    assert.equal((await fetch(base + '/api/console/start', { method: 'POST' })).status, 401);
    const res = await get('owen', '/console');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-security-policy')!, /script-src 'self'/);
    const html = await res.text();
    assert.match(html, /\/assets\/console\.[a-f0-9]{64}\.js/);
    assert.match(html, /\/assets\/console\.[a-f0-9]{64}\.css/);
    assert.doesNotMatch(html, /<img src=x|secret project instructions/);
    const block = /id="ac-data">([^<]+)<\/script>/.exec(html)![1];
    assert.equal(JSON.parse(block).tools[0].name, attack);
    assert.equal(/data-action="proposal_apply" data-value="p1" data-sig="([^"]+)"/.exec(html)?.[1], buttonSig(SECRET, 'proposal_apply', 'p1'));
    for (const path of ['/console', '/console?view=tools', '/console?view=nodes']) {
      const refusal = await get('sam', path);
      assert.equal(refusal.status, 403);
      assert.doesNotMatch(await refusal.text(), /proposal_apply|ac-data|agent-console|\/assets\/console\.|href="\/console"/);
    }
    for (const path of ['/node', '/map']) {
      const viewer = await get('sam', path);
      assert.equal(viewer.status, 200);
      assert.doesNotMatch(await viewer.text(), /href="\/console"|id="map-console"/);
      assert.match(await (await get('owen', path)).text(), /href="\/console"/);
    }
    assert.doesNotMatch(await (await get('owen', '/api/node')).text(), /secret project instructions|ac-data/);
    const body = { slug: 'shop', projectDraft: 'Preview only' };
    assert.equal((await post('start', body, 'owen', { 'x-csrf': '' })).status, 403);
    assert.equal((await post('start', body, 'owen', { 'sec-fetch-site': 'cross-site' })).status, 403);
    for (const path of ['start', 'tools', 'need']) assert.equal((await post(path, body, 'sam')).status, 403);
    assert.deepEqual(calls, []);
    const start = await post('start', body);
    assert.equal(start.status, 200);
    assert.equal(start.headers.get('cache-control'), 'no-store');
    assert.equal((await start.json() as { system: string }).system, 'Preview only');
    assert.equal((await post('start', { ...body, config: {} })).status, 400);
    assert.equal((await post('start', { slug: 'missing' })).status, 404);
    const malformed = await post('start', '{"slug": "shop", "projectDraft":private-draft}');
    assert.equal(malformed.status, 400);
    assert.equal(malformed.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await malformed.text(), /private-draft/);
    const large = await post('start', { slug: 'shop', sample: 'ü'.repeat(40_000) });
    assert.equal(large.status, 413);
    assert.equal(large.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await large.text(), /üü/);
    assert.equal((await post('tools', {})).status, 409);
    assert.equal((await post('need', { id: 'n', action: 'plan' })).status, 200);
    assert.equal((await post('need', { id: 'n', action: 'apply' })).status, 400);
    assert.equal((await post('need', { id: 'n', action: 'plan', plug: 'orders' })).status, 400);
    assert.equal((await post('installation', {}, 'sam')).status, 403);
    assert.equal((await post('installation', {}, 'owen', { 'x-csrf': 'wrong' })).status, 403);
    const read = await post('installation', {});
    assert.equal(read.status, 200);
    assert.equal(read.headers.get('cache-control'), 'no-store');
    assert.equal((await post('installation', { revoke: true })).status, 403, 'role lost while the holder was answering');
    assert.equal((await get('owen', '/console')).status, 403);
    for (const path of ['start', 'tools', 'need', 'installation']) assert.equal((await post(path, body)).status, 403, 'the operator role changed with the tab open');
    operator = true;
    allowed = false;
    assert.equal((await get('owen', '/console')).status, 403);
    for (const path of ['start', 'tools', 'need', 'installation']) assert.equal((await post(path, body)).status, 403);
    assert.deepEqual(calls, ['start', 'start', 'change', 'need', 'installation', 'installation']);
    allowed = true;
    whileWaiting = async () => {
      const cookie = sessionCookie('owen');
      await new Promise(resolve => setTimeout(resolve, 5));
      const logout = await fetch(base + '/logout', { method: 'POST', redirect: 'manual', headers: { cookie, 'x-csrf': csrf('owen', cookie) } });
      assert.equal(logout.status, 303);
    };
    for (const op of ['installation', 'tools']) {
      const response = await post(op, {});
      assert.equal(response.status, 401, 'signed out in another tab during ' + op);
      assert.deepEqual(await response.json(), { error: 'not signed in' });
    }
  } finally {
    await w.server.close();
  }
});
