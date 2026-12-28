// Other nodes' projects in the web chat (OpenSpec node-chat, specs/web-chat-driver), over HTTP: the navigation, a
// room and its threads, the live stream, posting and the two buttons. `laptop` runs the chat; `server`, scripted here
// as serve.ts answers, holds Bluefin's `shop`.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WebConfig } from '../../config.js';
import type { Sent } from '../../messaging/nodelink.js';
import type { NodeAnswer } from '../../messaging/service.js';
import type { OrgNav } from '../../org/webjoin.js';
import type { RegistryRef } from '../../projects.js';
import { Store } from '../../state.js';
import { Journals } from '../journal.js';
import { farRooms } from '../node/far.js';
import { farUser } from '../node/keys.js';
import { linesAfter, type NodeChatInput } from '../node/serve.js';
import { SESSION_COOKIE, csrfToken, sealSession } from './auth.js';
import { buttonSig } from './buttons.js';
import { webDriver } from './driver.js';
import { History } from './history.js';
import { createWebServer } from './server.js';

const SECRET = 'a-session-secret-of-the-tests-only';
async function laptop(t: TestContext, personal?: Parameters<typeof createWebServer>[0]['personal']) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-web-far-'));
  const store = new Store(join(dir, 'state.json'));
  const history = new History(join(dir, 'web'));
  const journal = new Journals('node-chat', join(dir, 'server'), () => ['shop.jsonl']).conversation('shop');
  const asked: { person?: string; input: NodeChatInput }[] = [];
  const core: string[] = [];
  const w = {
    orgs: [{ name: 'bluefin', id: 'id-b', nodes: ['server'] }, { name: 'harbor', id: 'id-h', nodes: [] as string[] }],
    online: ['server'],
    cards: [{ name: 'server/shop', description: 'The web shop', domain: 'server' }] as unknown as NodeAnswer['cards'],
    fails: undefined as Sent | undefined,
    now: Date.now(),
  };
  let ids = 0;
  const send = async (_to: string, a: { input?: unknown }, s?: { person?: string }): Promise<Sent> => {
    const input = a.input as NodeChatInput;
    asked.push({ ...(s?.person ? { person: s.person } : {}), input });
    if (w.fails) return w.fails;
    if ('say' in input) {
      const id = `m${++ids}`;
      journal.append({ t: 'post', id, ...(input.say.thread ? { thread: input.say.thread } : {}), by: { id: farUser(input.say.as, 'laptop'), ...(input.say.name ? { name: input.say.name } : {}) }, text: input.say.text });
      return { ok: true, result: { id, thread: input.say.thread ?? id } };
    }
    if ('file' in input) return { ok:true,result:undefined };
    if ('press' in input) return { ok: true, result: undefined };
    return { ok: true, result: { lines: await linesAfter(journal, input.read.after, Date.now() + 200, Date.now) } };
  };
  const far = farRooms({ node: 'laptop', dir: join(dir, 'copies'), send: send as never, keyOf: (n) => (n === 'server' ? 'key' : undefined), orgs: () => w.orgs, online: () => w.online, question: async () => ({ cards: w.cards, tools: [] }), now: () => w.now, retryMs: 20, tailMs: 200 });
  const reg = { current: { projects: [{ slug: 'shop', repos: ['Own/shop'] }, { slug: 'caldora', repos: ['Bluefin/caldora'], organisation: 'bluefin' }] } } as unknown as RegistryRef;
  const cfg = { port: 0, bind: '127.0.0.1', baseUrl: 'http://127.0.0.1:0', auth: 'none', org: 'local', operators: [], allow: [], sessionSecret: SECRET, maxFileMb: 1 } as unknown as WebConfig;
  const driver = webDriver({ history, baseUrl: cfg.baseUrl, nameOf: () => undefined });
  const spy = (name: string) => async () => void core.push(name);
  const orgs = { nav: (): OrgNav => ({ node: 'laptop', held: w.orgs.map((o) => ({ name: o.name, signIn: false, nodes: o.name === 'harbor' })), add: false }), step: async () => ({ refused: 'no' }) };
  const server = createWebServer({
    cfg, store, reg, history, driver, personal, filesRoot: join(dir, 'web'), orgs, far: { ...far, person: (u) => `web:${u}` },
    core: { actions: { cancel_turn: spy('cancel'), answer_q: spy('answer'), proposal_apply: spy('apply') }, submits: {}, home: spy('home'), homeView: () => ({ kind: 'home', projects: [], prefix: '' }) } as never,
    messages: { onMention: spy('mention'), onMessage: spy('message') } as never, commands: { run: spy('command') } as never,
  });
  const at = `http://127.0.0.1:${(await server.listen()).port}`;
  const ends: AbortController[] = [];
  t.after(async () => {
    for (const e of ends) e.abort();
    far.copies.stop();
    await server.close();
  });
  const as = (user: string, name = user) => {
    const session = { user, name, iat: Date.now() };
    const headers = { cookie: `${SESSION_COOKIE}=${sealSession(SECRET, session)}`, 'x-csrf': csrfToken(SECRET, session), 'content-type': 'application/json' };
    const post = async (path: string, body: unknown): Promise<{ status: number; body: Record<string, string> }> => {
      const r = await fetch(`${at}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as Record<string, string> };
    };
    return {
      put: (path: string, data: Buffer) => fetch(at + path, { method: 'PUT', headers: { ...headers, 'content-type':'application/octet-stream' }, body: new Uint8Array(data) }),
      page: async (path: string) => {
        const r = await fetch(`${at}${path}`, { headers });
        return { status: r.status, html: await r.text() };
      },
      post,
      /** The page's stream: every event so far, as `[event, data]`. */
      stream: async (query: string): Promise<[string, Record<string, unknown>][]> => {
        const end = new AbortController();
        ends.push(end);
        const got: [string, Record<string, unknown>][] = [];
        const r = await fetch(`${at}/stream?${query}`, { headers, signal: end.signal });
        assert.equal(r.status, 200);
        void (async () => {
          let text = '';
          for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
            text += Buffer.from(chunk).toString();
            for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) {
              const m = /^event: (\S+)\n(?:id: \S+\n)?data: (.*)$/.exec(text.slice(0, i));
              if (m) got.push([m[1]!, JSON.parse(m[2]!) as Record<string, unknown>]);
            }
          }
        })().catch(() => {});
        return got;
      },
    };
  };
  return { w, journal, asked, core, far, as, store };
}
async function until<T>(f: () => T | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const x = f();
    if (x) return x;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`never: ${what}`);
}
const ROOM = '/n/bluefin/server/shop';
const nav = (html: string): string => /<nav class="side">.*?<\/nav>/s.exec(html)![0];
const convOf = (html: string): string => /<section class="(?:room|thread)" data-conv="([^"]+)"/.exec(html)![1]!;

test('Two nodes of one organisation — Bluefin lists the node\'s own project, then `shop` with `server` beside it, and it opens its room', async (t) => {
  const l = await laptop(t);
  const home = nav((await l.as('owen').page('/')).html);
  const bluefin = /data-group="org:bluefin".*?<\/section>/s.exec(home)![0];
  assert.deepEqual([...bluefin.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ['/r/caldora', ROOM, '/p/caldora'], 'the rooms, this node\'s then other nodes\', then the private conversations');
  assert.match(bluefin, /#shop <span class="far">server<\/span>/);
  const room = await l.as('owen').page(ROOM);
  assert.equal(room.status, 200);
  assert.match(room.html, /On <code>server<\/code>, in bluefin\..* The web shop/);
  assert.doesNotMatch(room.html, /file-input|<meta name="verbs"/, 'no file button, no suggested commands');
  assert.match(nav(room.html), new RegExp(`href="${ROOM}"[^>]*class="active"`));
  const own = (await l.as('owen').page('/r/shop')).html;
  assert.match(own, /Own\/shop/, "the node's own `shop` is another room");
  assert.deepEqual([...nav(own).matchAll(/href="([^"]+)"[^>]*class="active"/g)].map((m) => m[1]), ['/r/shop']);
  for (const p of ['/n/bluefin/server/clientsite', '/n/harbor/server/shop', '/n/bluefin/vm/shop', `${ROOM}/t/nothing`]) assert.equal((await l.as('owen').page(p)).status, 404, p);
});

test('An organisation with nothing to show — a node alone, offline, or opening nothing with the rule to write there', async (t) => {
  const l = await laptop(t);
  const group = async (org: string): Promise<string> => new RegExp(`data-group="org:${org}".*?</section>`, 's').exec((await l.as('owen').page('/')).html)![0];
  assert.match(await group('harbor'), /No other node yet; one that has just joined shows within a minute\. Admit one under <strong>Nodes<\/strong>/);
  l.w.orgs = [{ name: 'harbor', id: 'id-h', nodes: ['server'] }];
  l.w.cards = [];
  assert.match(await group('harbor'), /<code>server<\/code> opens no project to this node\..*<code>aven allow nodes:harbor open context:harbor<\/code>/);
  l.w.online = [];
  assert.match(await group('harbor'), /<code>server<\/code> is offline\./);
});

test('A thread — the message opens it, its status changes as the agent works, and the answer lands in it; another tab counts it unread', async (t) => {
  const l = await laptop(t);
  const owen = l.as('owen', 'Owen');
  const conv = convOf((await owen.page(ROOM)).html);
  const said = await owen.post('/post', { conv, text: 'look at the failing import' });
  assert.deepEqual([said.status, said.body], [200, { id: 'm1', thread: 'm1' }]);
  assert.deepEqual(l.core, [], "nothing of it reached this node's own agent");
  assert.deepEqual(l.asked.find((a) => 'say' in a.input), { person: 'web:owen', input: { say: { as: 'web:owen', name: 'Owen', text: 'look at the failing import' } } });
  const thread = await owen.page(`${ROOM}/t/m1`);
  assert.match(thread.html, /<span class="who">Owen<\/span>.*look at the failing import/s);
  const live = await owen.stream(`conv=${encodeURIComponent(conv)}&thread=m1`);
  const elsewhere = await l.as('sam').stream('conv=room:caldora');
  l.journal.append({ t: 'post', id: 's1', thread: 'm1', view: { kind: 'status', line: 'Reading the log', turnId: 't1', notify: '' } });
  const status = await until(() => live.find(([e, d]) => e === 'msg' && d.id === 's1'), 'the status');
  assert.match(String(status[1].html), /Reading the log/);
  assert.match(String(status[1].html), /data-action="cancel_turn" data-value="t1" data-sig="/);
  assert.doesNotMatch(String(status[1].html), /show_trail/, 'the steps are not shown across nodes');
  l.journal.append({ t: 'update', id: 's1', view: { kind: 'answer', markdown: 'Line 12 is empty.', rate: { turnId: 't1', slug: 'shop', key: 'k' } } as never });
  await until(() => live.some(([e, d]) => e === 'msg' && /Line 12 is empty/.test(String(d.html)) && !/fb_good/.test(String(d.html))), 'the answer, with no rating');
  assert.ok(live.filter(([e]) => e === 'msg').every(([, d]) => d.own === false));
  await until(() => elsewhere.some(([e, d]) => e === 'side' && d.conv === conv && d.root === 'm1'), "Sam's sidebar");
  assert.match(nav((await l.as('sam').page('/')).html), /data-threads="m1@/);
  const own = await owen.post('/post', { conv, thread: 'm1', text: 'now fix it' });
  assert.equal(own.body.thread, 'm1');
  assert.equal((await until(() => live.find(([e, d]) => e === 'msg' && d.id === 'm2'), 'his reply'))[1].own, true);
});

test('A message that was not taken — offline, refused, a command, a file: the reason comes back, and nothing is sent where nothing should be', async (t) => {
  const l = await laptop(t);
  const owen = l.as('owen');
  const conv = convOf((await owen.page(ROOM)).html);
  const say = async (body: object) => (await owen.post('/post', { conv, ...body })).body.error;
  assert.equal(await say({ text: '/status' }), 'Commands for shop are typed on server, in a chat of its own. Nothing was sent.');
  assert.match((await say({ text: 'x', files: ['f1'] }))!, /Files cannot be sent/);
  assert.equal(await say({ text: 'x', thread: 'nothing' }), 'no such thread');
  assert.deepEqual([l.asked.filter((a) => !('read' in a.input) && !('file' in a.input)), l.core], [[], []]);
  l.w.fails = { unsent: 'no answer', why: '`server` is offline' };
  assert.equal(await say({ text: 'hello' }), 'server is offline. Nothing was sent.');
  l.w.fails = { ended: 'refused: not allowed' } as Sent;
  assert.equal(await say({ text: 'hello' }), 'server does not open shop to this node. Nothing was sent.');
});

test('`server` goes offline while a page is open — the page says so and says no more once it is back; its threads can be read meanwhile', async (t) => {
  const l = await laptop(t);
  const owen = l.as('owen');
  const conv = convOf((await owen.page(ROOM)).html);
  await owen.post('/post', { conv, text: 'hello' });
  const live = await owen.stream(`conv=${encodeURIComponent(conv)}`);
  const states = (): unknown[] => live.filter(([e]) => e === 'state').map(([, d]) => d.text);
  await until(() => states().length, 'the first state');
  l.w.online = [];
  l.w.fails = { unsent: 'no answer', why: '`server` is offline' };
  await until(() => states().at(-1) === 'server is offline.', 'offline');
  const page = (await owen.page(`${ROOM}/t/m1`)).html;
  assert.match(page, /<p class="notice" id="far-state">server is offline\.<\/p>/);
  assert.match(page, /hello/);
  assert.match(nav(page), /server · offline/);
  l.w.online = ['server'];
  l.w.fails = undefined;
  await until(() => states().at(-1) === '', 'back');
});

test('Only the buttons that act there — Stop and a proposed change\'s Apply go to `server`; another button, signed or not, reaches neither node', async (t) => {
  const l = await laptop(t);
  const owen = l.as('owen', 'Owen');
  const conv = convOf((await owen.page(ROOM)).html);
  const click = (action: string, value: string, sig = buttonSig(SECRET, action, value, conv)) => owen.post('/action', { action, value, sig, conv, msg: 's1' });
  assert.equal((await click('cancel_turn', 't1')).status, 202);
  assert.deepEqual(l.asked.filter((a) => 'press' in a.input).map((a) => a.input), [{ press: { as: 'web:owen', name: 'Owen', msg: 's1', action: 'cancel_turn', value: 't1' } }]);
  assert.equal((await click('cancel_turn', 't1', 'forged')).status, 403);
  // What `server` writes on its button is signed for its own conversation: it is no button of this node's rooms, nor the other way round.
  l.journal.append({ t: 'post', id: 'r9', by: { id: 'web.owen@laptop' }, text: 'x' });
  l.journal.append({ t: 'post', id: 's9', thread: 'r9', view: { kind: 'status', line: 'Working', turnId: 'a-turn-of-laptop', notify: '' } });
  const frames = await owen.stream(`conv=${encodeURIComponent(conv)}&thread=r9`);
  await until(() => l.far.copies.conversation(conv).message('s9'), 'the copy');
  for (const html of [(await owen.page(`${ROOM}/t/r9`)).html, String(frames.find(([e, d]) => e === 'msg' && d.id === 's9')?.[1].html ?? '')]) {
    const sig = /data-value="a-turn-of-laptop" data-sig="([^"]+)"/.exec(html)?.[1];
    assert.equal(sig, buttonSig(SECRET, 'cancel_turn', 'a-turn-of-laptop', conv));
    assert.equal((await owen.post('/action', { action: 'cancel_turn', value: 'a-turn-of-laptop', sig, conv: 'room:shop' })).status, 403);
  }
  assert.equal((await click('cancel_turn', 't1', buttonSig(SECRET, 'cancel_turn', 't1'))).status, 403);
  assert.equal((await click('held_apply', 'h1')).status, 400);
  // A proposed change's Apply acts there (node-word-changes): `server` decides it, as this node's word or the person's.
  assert.equal((await click('proposal_apply', 'p1')).status, 202);
  assert.deepEqual(l.asked.filter((a) => 'press' in a.input).at(-1)!.input, { press: { as: 'web:owen', name: 'Owen', msg: 's1', action: 'proposal_apply', value: 'p1' } });
  l.w.fails = { ended: 'refused: not allowed', why: 'that button is not there any more' } as Sent;
  assert.deepEqual(await click('cancel_turn', 't1'), { status: 409, body: { error: 'server refused: that button is not there any more.' } });
  assert.deepEqual([l.core, l.asked.filter((a) => 'press' in a.input).length], [[], 3]);
});

test('A conversation too long to draw — the page shows its newest messages and says so', async (t) => {
  const l = await laptop(t);
  const owen = l.as('owen');
  const conv = convOf((await owen.page(ROOM)).html);
  l.journal.append({ t: 'post', id: 'r1', by: { id: 'web.owen@laptop', name: 'Owen' }, text: 'hello' });
  for (let i = 1; i <= 5; i++) l.journal.append({ t: 'post', id: `a${i}`, thread: 'r1', view: { kind: 'answer', markdown: 'word '.repeat(100_000) } });
  await owen.stream(`conv=${encodeURIComponent(conv)}`);
  await until(() => l.far.copies.conversation(conv).message('a5'), 'the copy');
  const { html } = await owen.page(`${ROOM}/t/r1`);
  assert.deepEqual([...html.matchAll(/id="msg-(\w+)"/g)].map((m) => m[1]), ['a3', 'a4', 'a5']);
  assert.match(html, /Only the newest are shown/);
  assert.doesNotMatch((await owen.page(ROOM)).html, /Only the newest are shown/);
});

test('A message kind this release does not know — its text, or a line that says why, and the rest of the thread is drawn', async (t) => {
  const l = await laptop(t);
  const owen = l.as('owen');
  const conv = convOf((await owen.page(ROOM)).html);
  l.journal.append({ t: 'post', id: 'r1', by: { id: 'web.owen@laptop', name: 'Owen' }, text: 'hello', files: [{ id: 'f1', name: 'x.txt', size: 1 }] });
  for (const [id, view] of Object.entries({ a: { kind: 'hologram', text: 'A *new* kind' }, b: { kind: 'hologram' }, c: { kind: 'question', qid: 'q' }, d: { kind: 'answer', markdown: '<img src=x onerror=alert(1)> plain' } })) l.journal.append({ t: 'post', id, thread: 'r1', view } as never);
  const live = await owen.stream(`conv=${encodeURIComponent(conv)}`);
  await until(() => live.some(([e]) => e === 'thread') && l.far.copies.conversation(conv).message('d'), 'the copy');
  const { status, html } = await owen.page(`${ROOM}/t/r1`);
  assert.equal(status, 200);
  const body = (id: string): string => new RegExp(`id="msg-${id}".*?</article>`, 's').exec(html)![0];
  assert.match(body('a'), /A .*new.* kind/);
  assert.match(body('b'), /A message this release cannot show: <code>server<\/code> runs another one\./);
  assert.match(body('c'), /cannot show/);
  assert.match(body('d'), /&lt;img src=x/);
  assert.doesNotMatch(body('r1'), /\/files\//, 'no link to a file of this node');
});

test('A message for one person there is shown to nobody else here', async (t) => {
  const l = await laptop(t);
  const conv = convOf((await l.as('owen').page(ROOM)).html);
  l.journal.append({ t: 'post', id: 'r1', by: { id: 'web.owen@laptop', name: 'Owen' }, text: 'hello' });
  l.journal.append({ t: 'post', id: 'p1', thread: 'r1', priv: { kind: 'text', text: 'only for Owen' }, visibleTo: 'web.owen@laptop' } as never);
  await l.as('owen').stream(`conv=${encodeURIComponent(conv)}`);
  await until(() => l.far.copies.conversation(conv).message('p1'), 'the copy');
  assert.match((await l.as('owen').page(`${ROOM}/t/r1`)).html, /only for Owen/);
  assert.doesNotMatch((await l.as('sam').page(`${ROOM}/t/r1`)).html, /only for Owen/);
});


test('a shared host is listed once under Private in its organisation with a stable link for its owner only', async t => {
  const conv = 'personal:server:desk';
  const at = '2026-12-27T18:00:00.000Z';
  const l = await laptop(t, s => s.user === 'owen' ? {
    conv, room:false, g: { role: 'viewer', peer: 'server', key: 'key', project: 'desk', org: 'bluefin', via: 'shop', driver: 'host', issuer: 'issuer', subject: s.user, until: Date.now() + 60000 },
    call: async r => r.op === 'activity' ? { at } : undefined,
  } : undefined);
  const own = l.as('owen');
  const path = '/p/server/desk';
  for (const url of [path, '/personal']) {
    const page = await own.page(url);
    assert.equal(page.status, 200);
    const sidebar = nav(page.html);
    const group = /data-group="org:bluefin">.*?<\/section>/s.exec(sidebar)![0]!;
    const [rooms, privateList] = group.split('<h2>Private</h2>');
    assert.doesNotMatch(rooms!, /desk/);
    assert.match(privateList!, /href="\/p\/server\/desk" data-personal data-conv="personal:server:desk" data-last="" class="active"/);
    assert.match(privateList!, /class="far">server<\/span>/);
    assert.equal(sidebar.split('data-personal').length, 2);
    assert.match(page.html, /<section class="private" data-conv="personal:server:desk"/);
  }
  assert.equal((await own.page('/p/other/desk')).status, 404);
  assert.equal((await own.page('/p/server/other')).status, 404);
  const activity = '/api/personal/activity?conv=' + encodeURIComponent(conv);
  assert.deepEqual(JSON.parse((await own.page(activity)).html), { at });
  const guest = l.as('sam');
  assert.doesNotMatch(nav((await guest.page('/')).html), /data-personal|\/p\/server\/desk/);
  assert.equal((await guest.page(path)).status, 404);
  assert.equal((await guest.page(activity)).status, 404);
});

test('sign-out during a file transfer discards the in-flight chunk and prevents the next ask', async t => {
  const { CHUNK } = await import('../node/files.js');
  const conv = 'personal:server:desk';
  const offsets: number[] = [];
  const l = await laptop(t, s => ({
    conv, room:false, g: { role:'viewer', peer:'server', key:'key', project:'desk', org:'bluefin', via:'shop', driver:'host', until:Date.now()+60000 },
    call: async r => {
      const f = r.file;
      if (!f || f.op === 'info') return;
      offsets.push(f.offset);
      if (f.offset === -1) return { name:'report.txt', size:CHUNK+1 };
      l.store.putWebUser({ id:s.user, seenAt:new Date(s.iat).toISOString(), loggedOutAt:new Date(s.iat+1).toISOString() });
      return f.op === 'put' ? f.id : Buffer.alloc(CHUNK, 120).toString('base64');
    },
  }));
  const reply = await l.as('owen').page('/node-files/' + conv + '/m1/f1');
  assert.equal(reply.status,404);
  assert.deepEqual(offsets,[-1,0]);
  offsets.length=0;
  const upload = await l.as('sam').put('/upload?conv=' + conv + '&name=report.txt', Buffer.alloc(CHUNK+1, 120));
  assert.equal(upload.status,409);
  assert.deepEqual(offsets,[0]);
});

test('a confirmed device lists both holder views and sends room replies to their thread only',async t=>{
  const posted:unknown[]=[];
  const l=await laptop(t,(s,room=false)=>s.user!=='owen'?undefined:{
    conv:'personal:server:desk'+(room?':room':''),room,
    g:{role:'viewer',peer:'server',key:'key',project:'desk',org:'bluefin',via:'desk',driver:'host',until:Date.now()+60000,
      owner:{orgKey:'id-b',person:'owen@bluefin.example',user:s.user,holder:1,viewer:2}},
    call:async r=>{
      if(r.op==='info') return 'personal-v1';
      if(r.op==='post'){posted.push([room,r.thread]);return {id:'m2'};}
    }
  });
  const own=l.as('owen');
  const page=await own.page('/r/server/desk/t/m1');
  assert.equal(page.status,200);
  assert.match(nav(page.html),/href="\/r\/server\/desk".*<h2>Private<\/h2>.*href="\/p\/server\/desk"/s);
  assert.match(page.html,/data-thread="m1"/);
  assert.equal((await l.as('sam').page('/r/server/desk')).status,404);
  assert.equal((await own.post('/post',{conv:'personal:server:desk:room',text:'reply',thread:'m1'})).status,200);
  assert.deepEqual(posted,[[true,'m1']]);
});
