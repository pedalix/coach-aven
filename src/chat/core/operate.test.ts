// The operator's controls without any chat platform (OpenSpec operator-controls): what the Home and the Session
// card carry for whom, and that a press does what the command does — after checking the operator rule again. At the
// end: the config a start and a reload record (OpenSpec agent-inventory).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../state.js';
import type { Config } from '../../config.js';
import type { TurnEngine } from '../../turn.js';
import { createChannels } from '../../channels.js';
import type { ChatAction, ChatDriver } from '../driver.js';
import type { HomeView, PrivateView } from '../views.js';
import { createCommands } from './commands.js';
import { createActorGate } from './gates.js';
import { createInteractions } from './interactions.js';
import { createOperate } from './operate.js';
import { runChat, type SurfacePlugin } from '../root.js';
import { configFingerprint } from '../../inventory.js';
import { loadProjects } from '../../projects.js';

function setup(o: { flag?: boolean; projectConv?: boolean } = {}) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'aven-operate-')), 'state.json'));
  const calls: { op: string; args: unknown[] }[] = [];
  const d = new Proxy({}, { get: (_t, op: string) => async (...args: unknown[]) => (calls.push({ op, args }), undefined) }) as unknown as ChatDriver;
  const cfg = { operatorControls: o.flag !== false, projectsConfigPath: '/nonexistent/projects.config.json' } as unknown as Config;
  const reg = { current: { projects: [{ slug: 'atlas', repos: ['Org/atlas'] }, { slug: 'borealis', repos: ['Org/borealis'] }], workspaces: { H: ['atlas', 'borealis'], C: ['borealis'] } } };
  const engine = { slugForKey: () => 'atlas', hasKey: () => false } as unknown as TurnEngine;
  const ended: string[] = [];
  const pollers = { endGrant: async (g: { slug: string; capability: string }) => (ended.push(`${g.slug}:${g.capability}`), store.deleteGrant(g.slug, g.capability)) };
  const operate = createOperate({ cfg, store, reg: reg as never, pollers: pollers as never, homeTeamId: 'H' });
  const core = createInteractions({
    cfg,
    store,
    reg: reg as never,
    engine,
    homeTeamId: 'H',
    servedTenant: (t) => t === 'H' || t === 'C',
    actor: createActorGate(store, 'H'),
    prefixFor: () => 'aven-',
    operate,
    ...(o.projectConv === false ? {} : { projectConv: async (_d: ChatDriver, p: { slug: string }) => `C_${p.slug}` }),
  });
  const homes = () => calls.filter((c) => c.op === 'publishHome').map((c) => c.args[1] as Extract<HomeView, { kind: 'home' }>);
  const replies = () => calls.filter((c) => c.op === 'reply').map((c) => { const v = c.args[1] as { text?: string; info?: { note?: string } }; return v.text ?? v.info?.note ?? ''; });
  const cards = () => calls.filter((c) => c.op === 'reply').map((c) => ({ view: c.args[1] as Extract<PrivateView, { kind: 'sessionPanel' }>, opts: c.args[2] as { replace?: boolean } }));
  return { store, core, d, calls, homes, replies, cards, ended };
}

const DANA = { user: 'UDANA', by: 'UDANA', at: '2026-03-02T10:00:00.000Z' };
const press = (id: string, value: string, o: { user?: string; tenant?: string; home?: boolean } = {}): ChatAction => ({
  id,
  value,
  actor: { tenant: o.tenant ?? 'H', user: o.user ?? 'UDANA' },
  ...(o.home ? {} : { where: { conv: 'C_THREAD', thread: '1.0' } }),
  canDialog: true,
  ctx: undefined,
});
const choice = (w: string, v: string, home = false, s = 'atlas') => JSON.stringify({ s, w, v, ...(home ? { h: 1 } : {}) });

test('flag off: the Home and the card carry no operator part, and a control does nothing', async () => {
  const t = setup({ flag: false });
  await t.core.home({ tenant: 'H', user: 'UDANA' }, t.d);
  assert.equal(t.homes()[0].operator, undefined);
  await t.core.actions.op_set(press('op_set', choice('model', 'opus')), t.d);
  await t.core.actions.session_panel(press('session_panel', JSON.stringify({ key: 'thread:1.0', channel: 'C_THREAD', threadTs: '1.0' })), t.d);
  assert.deepEqual(t.store.getProjectSettings('atlas'), {});
  const card = t.calls.find((c) => c.op === 'postPrivate')?.args[2] as Extract<PrivateView, { kind: 'sessionPanel' }>;
  assert.equal(card.info.operator, undefined);
  assert.deepEqual(t.replies(), []);
});

test('the Home shows an operator the section: operators, and each project of the home workspace', async () => {
  const t = setup();
  t.store.setOperators([DANA]);
  t.store.patchProjectSettings('atlas', { model: { value: 'opus', by: 'UDANA', at: DANA.at } });
  t.store.setGrant({ slug: 'atlas', capability: 'workflows', at: new Date().toISOString(), until: new Date(Date.now() + 60_000).toISOString(), by: 'UDANA', channel: 'C_atlas' });
  await t.core.home({ tenant: 'H', user: 'UDANA' }, t.d);
  const op = t.homes()[0].operator;
  assert.ok(op);
  assert.deepEqual(op.operators, ['<@UDANA>']);
  assert.equal(op.everyone, false);
  assert.deepEqual(op.projects.map((p) => p.slug), ['atlas', 'borealis']);
  assert.deepEqual(op.projects[0].model, { value: 'opus', set: true });
  assert.deepEqual(op.projects[0].grants.map((g) => g.capability), ['workflows']);
  assert.match(op.projects[0].line, /\*atlas\* — model `opus` · effort `medium` _\(default\)_ · grants: `workflows` until \d\d:\d\d/);
  assert.match(op.projects[1].line, /\*borealis\* — model _default_ · effort _default_/);
});

test('someone who is not an operator gets the Home and the card as they were', async () => {
  const t = setup();
  t.store.setOperators([DANA]);
  await t.core.home({ tenant: 'H', user: 'UMILO' }, t.d);
  assert.equal(t.homes()[0].operator, undefined);
  assert.equal(t.homes()[0].notice, undefined);
  await t.core.actions.session_panel(press('session_panel', JSON.stringify({ key: 'thread:1.0', channel: 'C_THREAD', threadTs: '1.0' }), { user: 'UMILO' }), t.d);
  await t.core.actions.session_panel(press('session_panel', JSON.stringify({ key: 'thread:1.0', channel: 'C_THREAD', threadTs: '1.0' })), t.d);
  const cards = t.calls.filter((c) => c.op === 'postPrivate').map((c) => (c.args[2] as Extract<PrivateView, { kind: 'sessionPanel' }>).info.operator);
  assert.equal(cards[0], undefined);
  assert.equal(cards[1]?.slug, 'atlas');
});

test('a client workspace never gets the section', async () => {
  const t = setup();
  await t.core.home({ tenant: 'C', user: 'UCLIENT' }, t.d);
  assert.equal(t.homes()[0].operator, undefined);
});

test('a control pressed by someone who is no longer an operator changes nothing and says so', async () => {
  const t = setup();
  t.store.setOperators([DANA]);
  await t.core.actions.op_set(press('op_set', choice('model', 'opus'), { user: 'UMILO' }), t.d);
  await t.core.actions.op_set(press('op_set', choice('grant', 'workflows', true), { user: 'UMILO', home: true }), t.d);
  await t.core.actions.op_reload(press('op_reload', 'home', { user: 'UMILO', home: true }), t.d);
  assert.deepEqual(t.store.getProjectSettings('atlas'), {});
  assert.deepEqual(t.store.listGrants(), []);
  assert.deepEqual(t.replies(), [':lock: This control is operator-only.']);
  assert.deepEqual(t.homes().map((h) => [h.operator, h.notice]), [[undefined, ':lock: This control is operator-only.'], [undefined, ':lock: This control is operator-only.']]);
});

test('model and effort from the card: stored as the command stores them, answered by the card redrawn in place', async () => {
  const t = setup();
  await t.core.actions.op_set(press('op_set', choice('model', 'opus')), t.d);
  await t.core.actions.op_set(press('op_set', choice('effort', 'high')), t.d);
  const s = t.store.getProjectSettings('atlas');
  assert.equal(s.model?.value, 'opus');
  assert.equal(s.model?.by, 'UDANA');
  assert.equal(s.effort?.value, 'high');
  assert.match(t.replies()[0], /\*atlas\* — model: `opus`\. Conversations that start from now on/);
  const second = t.cards()[1];
  // The WHOLE card, in its own place: the session's lines as they were, the controls from the new state.
  assert.equal(second.view.kind, 'sessionPanel');
  assert.deepEqual(second.opts, { replace: true });
  assert.deepEqual(second.view.info.repos, ['Org/atlas']);
  assert.deepEqual([second.view.info.operator?.model, second.view.info.operator?.effort], [{ value: 'opus', set: true }, { value: 'high', set: true }]);
  // …and it stays the card of this thread: its Restart still names the thread's session.
  assert.deepEqual(JSON.parse(second.view.value), { key: 'thread:1.0', channel: 'C_THREAD', threadTs: '1.0' });
  await t.core.actions.op_set(press('op_set', choice('model', 'default')), t.d);
  assert.equal(t.store.getProjectSettings('atlas').model, undefined);
  assert.deepEqual(t.homes(), []);
});

test('a grant from the Home is announced in the project\'s own conversation, and the Home shows the outcome', async () => {
  const t = setup();
  await t.core.actions.op_set(press('op_set', choice('grant', 'workflows', true), { home: true }), t.d);
  const g = t.store.getGrant('atlas', 'workflows');
  assert.equal(g?.channel, 'C_atlas');
  assert.equal(g?.by, 'UDANA');
  assert.equal(Date.parse(g!.until) - Date.parse(g!.at), 30 * 60_000);
  const post = t.calls.find((c) => c.op === 'post');
  assert.deepEqual(post?.args[0], { conv: 'C_atlas' });
  const home = t.homes()[0];
  assert.match(home.operator?.note ?? '', /Granted/);
  assert.deepEqual(home.operator?.projects[0].grants.map((x) => x.capability), ['workflows']);
  // Ending it goes through the pollers' end path, as `/aven grant workflows off` does.
  await t.core.actions.op_set(press('op_set', choice('ungrant', 'workflows', true), { home: true }), t.d);
  assert.deepEqual(t.ended, ['atlas:workflows']);
  assert.match(t.homes()[1].operator?.note ?? '', /Ended \*atlas\*'s `workflows` grant/);
});

test('a grant from the card is announced in the card\'s conversation, and the redrawn card holds it', async () => {
  const t = setup();
  await t.core.actions.op_set(press('op_set', choice('grant', 'actions')), t.d);
  assert.equal(t.store.getGrant('atlas', 'actions')?.channel, 'C_THREAD');
  assert.deepEqual(t.cards()[0].view.info.operator?.grants.map((g) => g.capability), ['actions']);
  assert.match(t.cards()[0].view.info.note ?? '', /Granted/);
});

test('a grant from the Home is refused where the project has no conversation to announce it in', async () => {
  const t = setup({ projectConv: false });
  await t.core.actions.op_set(press('op_set', choice('grant', 'workflows', true), { home: true }), t.d);
  assert.deepEqual(t.store.listGrants(), []);
  assert.match(t.homes()[0].operator?.note ?? '', /no conversation/);
});

test('reload from the Home runs the command\'s reload and shows its outcome', async () => {
  const t = setup();
  await t.core.actions.op_reload(press('op_reload', 'home', { home: true }), t.d);
  assert.match(t.homes()[0].operator?.note ?? '', /The previous config stays active/);
});

test('a control naming a project outside the presser\'s workspace, or a value the commands refuse, does nothing', async () => {
  const t = setup();
  await t.core.actions.op_set(press('op_set', choice('model', 'opus', false, 'elsewhere')), t.d);
  await t.core.actions.op_set(press('op_set', choice('model', 'fastest')), t.d);
  await t.core.actions.op_set(press('op_set', choice('grant', 'deploy')), t.d);
  assert.deepEqual(t.store.getProjectSettings('atlas'), {});
  assert.deepEqual(t.store.listGrants(), []);
  assert.match(t.replies()[0], /No project `elsewhere` here/);
  assert.equal(t.replies().length, 1);
});

// ── the loaded-config record (OpenSpec agent-inventory D5, tasks 3.2, 3.4) ──────────────────────────────────────
// Over a real registry on disk: what a start (the composition root) and a reload record, and that they write nothing
// else to the state — the reply, the registry swap and every other record as they were.

const SHOP = { slug: 'shop', repos: ['Harbor/shop'], slackChannel: 'C0SHOP' };
const BOOKING = { slug: 'booking', repos: ['Harbor/booking'] };

function installation() {
  const dir = mkdtempSync(join(tmpdir(), 'aven-loaded-'));
  const path = join(dir, 'projects.config.json');
  writeFileSync(path, JSON.stringify({ projects: [SHOP] }));
  mkdirSync(join(dir, 'projects.d'));
  writeFileSync(join(dir, 'projects.d', 'shop.md'), 'You work on the Harbor shop.\n');
  const statePath = join(dir, 'state.json');
  // Every kind of record a running installation holds (none that retention or a load would drop): a start and a reload
  // must leave each byte of them as it is.
  const now = new Date().toISOString();
  const seed = {
    projects: { shop: { slug: 'shop', repo: 'Harbor/shop', sandboxName: 'proj-shop' } },
    chats: { 'thread:1733832000.0001': { threadTs: 'thread:1733832000.0001', slug: 'shop', owner: 'slack:U0OWEN', sessionId: 's', updatedAt: now } },
    teamAccess: { T0BLUEFIN: { mode: 'allowlist', users: ['U0MIRA'], admins: [] } },
    routines: { r1: { id: 'r1', slug: 'shop', channel: 'C0SHOP', cron: '0 9 * * 1-5', tz: 'Europe/Zurich', spec: 'weekdays 9:00', prompt: 'what changed', enabled: true, createdBy: 'U0OWEN', createdAt: now } },
    grants: { 'shop:workflows': { slug: 'shop', capability: 'workflows', at: now, until: now, by: 'U0OWEN', channel: 'C0SHOP' } },
    operators: [{ user: 'U0OWEN', by: 'U0OWEN', at: now }],
    projectSettings: { shop: { model: { value: 'opus', by: 'U0OWEN', at: now } } },
    reviewedPrs: { 'Harbor/shop#7': now },
  };
  writeFileSync(statePath, JSON.stringify(seed));
  const cfg = { projectsConfigPath: path, operatorControls: true, chatSurfaces: [], sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 1 }, sandboxDriver: 'ssh-docker', messaging: { installation: 'local' } } as unknown as Config;
  /** state.json as it is on disk, without the loaded-config record. */
  const rest = () => {
    const { configLoaded: _, ...others } = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, unknown>;
    return others;
  };
  return { dir, path, statePath, seed, cfg, rest };
}

const quietSurface: SurfacePlugin = {
  name: 'slack',
  async prepare() {
    return {
      name: 'slack',
      homeTenantId: () => 'T0HARBOR',
      driverFor: () => ({}) as never,
      hasHome: false, // no recovery, no pollers: what the start itself writes
      async wire() {
        return { start: async () => {}, stop: async () => {}, closing: 'the test transport' };
      },
    };
  },
};

test('Scenario: A start — the record carries the registry\'s fingerprint and the start\'s time, and no person; nothing else in the state changes', async () => {
  const t = installation();
  const store = new Store(t.statePath);
  const before = Date.now();
  await runChat(t.cfg, 'slack', { store, plugins: { slack: quietSurface } });
  const rec = new Store(t.statePath).getConfigLoaded();
  assert.deepEqual(Object.keys(rec ?? {}), ['fingerprint', 'at'], 'no person');
  assert.equal(rec?.fingerprint, configFingerprint(t.path));
  assert.ok(Date.parse(rec!.at) >= before && Date.parse(rec!.at) <= Date.now());
  assert.deepEqual(t.rest(), t.seed, 'every other record as it was');
});

test('a reload records the config it loaded and who asked; the reply text and the registry swap are what they were, and nothing else in the state changes', () => {
  const t = installation();
  const store = new Store(t.statePath);
  const reg = { current: loadProjects(t.path) };
  const operate = createOperate({ cfg: t.cfg, store, reg, pollers: { endGrant: async () => {} } as never, homeTeamId: 'T0HARBOR' });
  writeFileSync(t.path, JSON.stringify({ projects: [SHOP, BOOKING] }));
  const before = Date.now();
  const reply = operate.reload('T0HARBOR', 'U0OWEN');
  assert.equal(reply, ':arrows_counterclockwise: Config reloaded — 2 project(s) (added: booking). New prompts/MCP apply to new sessions; running conversations keep their current setup.');
  assert.deepEqual(reg.current, loadProjects(t.path), 'the registry in force is the new one');
  const rec = new Store(t.statePath).getConfigLoaded();
  assert.deepEqual({ ...rec, at: undefined }, { fingerprint: configFingerprint(t.path), at: undefined, by: 'U0OWEN' });
  assert.ok(Date.parse(rec!.at) >= before && Date.parse(rec!.at) <= Date.now());
  assert.deepEqual(t.rest(), t.seed, 'every other record as it was');
});

// The person a reload records is the one who typed `/aven reload` or pressed the Home's reload button: the two callers
// of Operate.reload (commands.ts, interactions.ts) hand it on.
test('a reload a person asks for — `/aven reload` typed, the Home\'s reload pressed — records that person', async () => {
  const t = installation();
  const store = new Store(t.statePath);
  store.setOperators([{ user: 'U0OWEN', by: 'U0OWEN', at: new Date().toISOString() }, { user: 'U0MIRA', by: 'U0OWEN', at: new Date().toISOString() }]);
  const reg = { current: loadProjects(t.path) };
  const operate = createOperate({ cfg: t.cfg, store, reg, pollers: { endGrant: async () => {} } as never, homeTeamId: 'T0HARBOR' });
  const said: string[] = [];
  const d = new Proxy({}, { get: (_t, op: string) => async (...args: unknown[]) => void (op === 'reply' && said.push((args[1] as { text: string }).text)) }) as unknown as ChatDriver;
  const commands = createCommands({ cfg: t.cfg, store, reg, engine: {} as TurnEngine, channels: createChannels(reg, () => 'T0HARBOR'), pollers: {} as never, homeTeamId: 'T0HARBOR', operate });
  await commands.run({ text: 'reload', conv: 'C0SHOP', actor: { tenant: 'T0HARBOR', user: 'U0OWEN' }, ctx: undefined }, d);
  assert.match(said[0] ?? '', /^:arrows_counterclockwise: Config reloaded — 1 project\(s\)\./, 'the command reloaded');
  assert.equal(store.getConfigLoaded()?.by, 'U0OWEN', '/aven reload');
  const core = createInteractions({ cfg: t.cfg, store, reg, engine: {} as TurnEngine, homeTeamId: 'T0HARBOR', servedTenant: (x) => x === 'T0HARBOR', actor: createActorGate(store, 'T0HARBOR'), prefixFor: () => 'aven-', operate });
  await core.actions.op_reload(press('op_reload', 'home', { tenant: 'T0HARBOR', user: 'U0MIRA', home: true }), d);
  assert.equal(store.getConfigLoaded()?.by, 'U0MIRA', "the Home's reload button");
});

// The record is best-effort (operate.ts recordLoad): the load alone decides whether a start or a reload works, as it
// did before the record.
test('a reload whose record cannot be written answers, swaps and re-evaluates as before; so does a start', async () => {
  const t = installation();
  const store = new Store(t.statePath);
  store.setConfigLoaded = () => {
    throw new Error('EROFS: read-only file system');
  };
  const reg = { current: loadProjects(t.path) };
  let reevaluated = 0;
  const operate = createOperate({ cfg: t.cfg, store, reg, pollers: { endGrant: async () => {} } as never, homeTeamId: 'T0HARBOR', onReload: () => (reevaluated++, ['1 open task re-checked']) });
  writeFileSync(t.path, JSON.stringify({ projects: [SHOP, BOOKING] }));
  assert.equal(
    operate.reload('T0HARBOR', 'U0OWEN'),
    ':arrows_counterclockwise: Config reloaded — 2 project(s) (added: booking). New prompts/MCP apply to new sessions; running conversations keep their current setup.\nAgent messaging: 1 open task re-checked.',
  );
  assert.deepEqual(reg.current, loadProjects(t.path));
  assert.equal(reevaluated, 1, "the reload's re-evaluation ran");
  await runChat(t.cfg, 'slack', { store, plugins: { slack: quietSurface } }); // resolves: the start went on
  assert.deepEqual(JSON.parse(readFileSync(t.statePath, 'utf8')), t.seed, 'nothing written');
});

test('a projects.d that is a file: the start and the reload work as today and record the registry\'s fingerprint', async () => {
  const t = installation();
  rmSync(join(t.dir, 'projects.d'), { recursive: true });
  writeFileSync(join(t.dir, 'projects.d'), 'not a directory\n');
  const store = new Store(t.statePath);
  await runChat(t.cfg, 'slack', { store, plugins: { slack: quietSurface } });
  assert.equal(store.getConfigLoaded()?.fingerprint, configFingerprint(t.path));
  const operate = createOperate({ cfg: t.cfg, store, reg: { current: loadProjects(t.path) }, pollers: { endGrant: async () => {} } as never, homeTeamId: 'T0HARBOR' });
  assert.match(operate.reload('T0HARBOR', 'U0OWEN'), /^:arrows_counterclockwise: Config reloaded — 1 project\(s\)\./);
  assert.deepEqual({ ...store.getConfigLoaded(), at: undefined }, { fingerprint: configFingerprint(t.path), at: undefined, by: 'U0OWEN' });
});

// A prompt file of a slug the registry does not list is never read by the load, but is part of the fingerprint: one
// that cannot be read stops neither, and the record goes — unknown, not the earlier load's value read as this one's.
test(
  'a prompt file the fingerprint cannot read: the start and the reload work as today, and the record is removed until a load can be fingerprinted again',
  { skip: process.getuid?.() === 0 && 'root reads a file whatever its mode' },
  async () => {
    const t = installation();
    const locked = join(t.dir, 'projects.d', 'caldora.md');
    writeFileSync(locked, 'Not a project here.\n');
    chmodSync(locked, 0o000);
    assert.throws(() => configFingerprint(t.path), /EACCES/);
    const store = new Store(t.statePath);
    store.setConfigLoaded({ fingerprint: 'a'.repeat(64), at: '2026-12-09T09:00:00.000Z' }); // an earlier start's
    await runChat(t.cfg, 'slack', { store, plugins: { slack: quietSurface } });
    assert.equal(new Store(t.statePath).getConfigLoaded(), undefined, 'the start: no record');
    const reg = { current: loadProjects(t.path) };
    const operate = createOperate({ cfg: t.cfg, store, reg, pollers: { endGrant: async () => {} } as never, homeTeamId: 'T0HARBOR' });
    writeFileSync(t.path, JSON.stringify({ projects: [SHOP, BOOKING] }));
    assert.match(operate.reload('T0HARBOR', 'U0OWEN'), /^:arrows_counterclockwise: Config reloaded — 2 project\(s\) \(added: booking\)\./);
    assert.deepEqual(reg.current.projects.map((p) => p.slug), ['shop', 'booking']);
    assert.equal(new Store(t.statePath).getConfigLoaded(), undefined, 'the reload: no record');
    chmodSync(locked, 0o644);
    operate.reload('T0HARBOR', 'U0OWEN');
    assert.equal(new Store(t.statePath).getConfigLoaded()?.fingerprint, configFingerprint(t.path));
    assert.deepEqual(t.rest(), t.seed, 'nothing else written');
  },
);

test('Scenario: A reload that fails — the record still carries the fingerprint and time of the last successful load, and the previous registry stays', () => {
  const t = installation();
  const store = new Store(t.statePath);
  const reg = { current: loadProjects(t.path) };
  const operate = createOperate({ cfg: t.cfg, store, reg, pollers: { endGrant: async () => {} } as never, homeTeamId: 'T0HARBOR' });
  operate.reload('T0HARBOR', 'U0OWEN');
  const good = store.getConfigLoaded();
  const current = reg.current;
  writeFileSync(t.path, JSON.stringify({ projects: [{ slug: 'shop', repos: [] }] }));
  const reply = operate.reload('T0HARBOR', 'U0MIRA');
  assert.match(reply, /each project needs a "slug" and at least one repo[\s\S]*_The previous config stays active\._$/);
  assert.equal(reg.current, current);
  assert.deepEqual(new Store(t.statePath).getConfigLoaded(), good);
  assert.deepEqual(t.rest(), t.seed);
});
