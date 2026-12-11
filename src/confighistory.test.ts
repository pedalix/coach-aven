// The store of the node's configuration (OpenSpec `chat-write-path`, tasks 2.2–2.5): the refusal over files not
// in force, the write (the history lines, the file, the swap, the loaded-config record), and the start's completion
// of a change the bot stopped in the middle of. On one node, `server`, over its own tool `tracker`, which the
// fixture defines; and on `vm` for a project added and taken out again. Scenario names in quotes are
// `config-writes`' own. What decides an ask and its record line is changeconfig.test.ts'.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, fits, type ConfigEdit, type ConfigJson, type FitsContext, type HistoryLine, type ToolDefinition } from './changes.js';
import { configWritesEnv } from './config.js';
import { completeHistory, configText, createConfigStore, NOT_IN_FORCE, NOT_LET, readHistory, type ConfigStore } from './confighistory.js';
import { configFingerprint } from './inventory.js';
import { historyPath } from './paths.js';
import { loadProjects, parseRegistry, type ProjectsRegistry } from './projects.js';
import type { Thing } from './rules.js';
import { Store } from './state.js';

// ── fixtures ─────────────────────────────────────────────────────────────────────────────────────

const TRACKER: ToolDefinition = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } };

/** `server`'s file: every kind of field a project and the registry carry, so a write can be seen to keep them as written. */
const SERVER: ConfigJson = {
  projects: [
    {
      slug: 'shop',
      organisation: 'bluefin',
      repos: ['Bluefin/shop', 'Bluefin/shop-theme'],
      gitFlow: 'pr',
      deliverTo: ['slack', 'web'],
      webRoom: true,
      cliVersion: '2.1.300',
      sandbox: { dind: true },
      env: { APP_ENV: 'local' },
      composerAuth: { 'repo.registry.example': { username: 'token', password: '${REGISTRY_TOKEN}' } },
      mcp: [{ name: 'grafana', url: 'https://observe.example/mcp', headers: { Authorization: 'Bearer ${GRAFANA_TOKEN}' } }],
      sources: { slack: { workspaces: ['T0BLUEFIN'], channels: ['#shop'], since: '2026-09-01' } },
      messaging: { send: true, accept: ['ops'] },
      systemPrompt: 'Shop: the storefront and its booking API.',
      tools: ['monitoring', 'orders'],
    },
    { slug: 'ops', repos: ['Bluefin/ops'], gitFlow: 'direct', tools: ['monitoring', 'orders'] },
  ],
  workspaces: { T0BLUEFIN: { projects: ['shop', 'ops'], channelPrefix: '' } },
  tools: [
    { name: 'monitoring', url: 'https://grafana.example/mcp', headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' } },
    { name: 'orders', url: 'https://orders.example/mcp', risky: true },
    TRACKER,
  ],
};
/** `vm`'s file: one local project, and no tool of its own. */
const VM: ConfigJson = { projects: [{ slug: 'ops', repos: ['Owen-example/ops'] }] };

const T = '2026-12-10T09:00:00.000Z';
/** The first start's load, before every change of a test; and a later start's or reload's. */
const LOADED = '2026-12-10T08:00:00.000Z';
const LATER = '2026-12-10T20:00:00.000Z';
const ROOT = process.getuid?.() === 0 ? 'root writes a read-only file or directory' : false;
const project = (slug: string): Thing => ({ kind: 'project', name: slug });
const NODE: Thing = { kind: 'node', name: '' };

interface Scratch {
  dir: string;
  path: string;
  env: Record<string, string>;
  state: Store;
  reg: { current: ProjectsRegistry };
  /** How many times the registry in force was swapped. */
  swaps: () => number;
  store: ConfigStore;
  history: () => HistoryLine[];
  /** The bot's start over the same files: the start's completion, then the load and its record at `at`, as chat/root.ts does them. */
  restart: (at?: string) => string | undefined;
  /** `/aven reload` at `at`: the files on disk loaded and their load recorded. */
  reload: (at: string) => void;
}

/** A scratch installation as a started bot has it: the file loaded and its load recorded. */
function scratch(config: ConfigJson, o: { mode?: number; prompts?: Record<string, string>; env?: Record<string, string>; dir?: string; path?: string } = {}): Scratch {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'aven-confighistory-'));
  const path = o.path ?? join(dir, 'projects.config.json');
  writeFileSync(path, configText(config));
  chmodSync(path, o.mode ?? 0o640);
  if (o.prompts) {
    mkdirSync(join(dir, 'projects.d'));
    for (const [slug, body] of Object.entries(o.prompts)) writeFileSync(join(dir, 'projects.d', `${slug}.md`), body);
  }
  const env = o.env ?? { AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1', REGISTRY_TOKEN: 'reg-token' };
  const state = new Store(join(dir, 'state.json'));
  let current: ProjectsRegistry;
  let swaps = 0;
  const reg = {
    get current() {
      return current;
    },
    set current(r: ProjectsRegistry) {
      swaps++;
      current = r;
    },
  };
  const load = (at: string, by?: string): void => {
    const fingerprint = configFingerprint(path);
    current = loadProjects(path, env, { mayBeEmpty: configWritesEnv(env, path).on }); // as chat/root.ts loads it
    state.setConfigLoaded({ fingerprint, at, ...(by ? { by } : {}) });
  };
  const start = (at: string): string | undefined => {
    const done = completeHistory(path, env, state);
    load(at);
    return done;
  };
  start(LOADED);
  return {
    dir, path, env, state, reg, store: createConfigStore({ path, env, registry: reg, state }),
    swaps: () => swaps,
    history: () => readHistory(historyPath(path)),
    restart: (at = LATER) => start(at),
    reload: (at) => load(at, 'slack:U0OWEN'),
  };
}

/**
 * A change the bot stopped in the middle of: its lines appended and flushed, and then neither the file written nor
 * its load recorded, as a kill right after the append leaves them.
 */
function stopped(s: Scratch, f: () => { ok: boolean }): void {
  const file = readFileSync(s.path);
  const loaded = s.state.getConfigLoaded();
  assert.ok(f().ok);
  writeFileSync(s.path, file);
  s.state.setConfigLoaded(loaded);
}

/** What the log got while `f` ran. */
function logged<T>(f: () => T): { result: T; lines: string[] } {
  const lines: string[] = [];
  const keep = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
  mock.method(console, 'log', keep);
  mock.method(console, 'error', keep);
  try {
    return { result: f(), lines };
  } finally {
    mock.restoreAll();
  }
}

const ADD: ConfigEdit = { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'], plug: ['server/monitoring'] } };
const CLIENTSITE = { slug: 'clientsite', repos: ['Bluefin/clientsite'], organisation: 'bluefin', tools: ['server/monitoring'] };

const SERVER_AT: FitsContext = { node: 'server', from: 'server' };
const VM_AT: FitsContext = { node: 'vm', from: 'vm', held: ['bluefin'], sandboxes: [], catalogues: { server: [{ name: 'monitoring' }] } };

/** One change as changeconfig.ts makes it, without the asking: the store's read, fits and apply per ask, the store's write. */
function change(s: Scratch, asks: [ConfigEdit, Thing][], ctx: FitsContext = SERVER_AT, by = 'slack:U0MIRA', at = T): ReturnType<ConfigStore['write']> & { lines: HistoryLine[] } {
  const now = s.store.read();
  assert.ok(now.ok, now.ok ? '' : now.why);
  let { config, history } = now;
  const lines: HistoryLine[] = [];
  for (const [edit, on] of asks) {
    const f = fits(edit, on, config, history, ctx);
    assert.ok(f.ok, f.ok ? '' : f.why);
    const done = apply(edit, on, config, history);
    const line: HistoryLine = { at, ask: `a-${history.length + 1}`, ...done.line };
    config = done.config;
    history = [...history, line];
    lines.push(line);
  }
  return { ...s.store.write(config, lines, by), lines };
}

const shopTools = (s: Scratch): string[] | undefined => s.reg.current.projects.find((p) => p.slug === 'shop')?.tools;
const fileOf = (s: Scratch): ConfigJson => JSON.parse(readFileSync(s.path, 'utf8')) as ConfigJson;
const withShop = (c: ConfigJson, tools: string[]): ConfigJson => ({ ...c, projects: c.projects.map((p) => (p.slug === 'shop' ? { ...p, tools } : p)) });

/** Counts the renames over the configuration: one per write of the file. */
function countWrites<T>(path: string, f: () => T): { result: T; writes: number } {
  const renames = mock.method(fs, 'renameSync');
  syncBuiltinESMExports();
  try {
    const result = f();
    return { result, writes: renames.mock.calls.filter((c) => c.arguments[1] === path).length };
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
}

// ── 2.2 the files in force ───────────────────────────────────────────────────────────────────────

test('Scenario: A hand edit not yet reloaded — the next change is refused with "the configuration on disk is not the one in force: run /aven reload first", and neither file is written', () => {
  const s = scratch(SERVER, { prompts: { shop: 'Shop, from its prompt file.' } });
  assert.ok(s.store.read().ok, 'as loaded: in force');
  const edited = withShop(SERVER, ['monitoring']);
  writeFileSync(s.path, configText(edited));
  const before = readFileSync(s.path);
  assert.deepEqual(s.store.read(), { ok: false, why: NOT_IN_FORCE });
  assert.deepEqual(readFileSync(s.path), before, 'projects.config.json as the operator left it');
  assert.equal(existsSync(historyPath(s.path)), false, 'no history either');
  // A prompt beside it counts as much: it is part of what a reload loads.
  writeFileSync(s.path, configText(SERVER));
  assert.ok(s.store.read().ok, 'the file as loaded again');
  writeFileSync(join(s.dir, 'projects.d', 'shop.md'), 'Shop, edited by hand.');
  assert.deepEqual(s.store.read(), { ok: false, why: NOT_IN_FORCE });
  // A reload makes the files on disk the ones in force: the next change may go on.
  s.state.setConfigLoaded({ fingerprint: configFingerprint(s.path), at: T, by: 'slack:U0OWEN' });
  assert.ok(s.store.read().ok);
});

test('no loaded-configuration record is no configuration known to be in force: refused the same way', () => {
  const s = scratch(SERVER);
  s.state.setConfigLoaded(undefined);
  assert.deepEqual(s.store.read(), { ok: false, why: NOT_IN_FORCE });
});

test('a hand edit that lands between the read and the write is not overwritten: refused with the reload sentence, the history as it was', () => {
  const s = scratch(SERVER);
  const now = s.store.read();
  assert.ok(now.ok);
  const done = apply({ plug: 'tracker' }, project('shop'), now.config, now.history);
  writeFileSync(s.path, configText(withShop(SERVER, ['monitoring']))); // Owen's edit, after the change was decided
  const edited = readFileSync(s.path);
  const { result, writes } = countWrites(s.path, () => s.store.write(done.config, [{ at: T, ask: 'a-1', ...done.line }], 'slack:U0MIRA'));
  assert.deepEqual(result, { ok: false, why: NOT_IN_FORCE });
  assert.equal(writes, 0, 'nothing renamed over it');
  assert.deepEqual(readFileSync(s.path), edited, 'the hand edit kept');
  assert.equal(existsSync(historyPath(s.path)), false, 'the line taken back: no history was there, none is');
  assert.deepEqual(readdirSync(s.dir).filter((n) => n.includes('.tmp')), [], 'no temporary file left');
  assert.equal(s.swaps(), 0);
});

// ── 2.3 the write ────────────────────────────────────────────────────────────────────────────────

test('plugging server\'s own tracker into shop gives one history line, one file write and one registry swap, and the load names the person', () => {
  const s = scratch(SERVER);
  const { result, writes } = countWrites(s.path, () => change(s, [[{ plug: 'tracker' }, project('shop')]]));
  assert.equal(result.ok, true);
  assert.equal(writes, 1, 'one write of the file');
  assert.equal(s.swaps(), 1, 'one swap of the registry');
  assert.deepEqual(s.history(), [{ at: T, ask: 'a-1', on: 'project:shop', edit: { plug: 'tracker' }, before: ['monitoring', 'orders'], after: ['monitoring', 'orders', 'tracker'] }]);
  assert.equal(readFileSync(historyPath(s.path), 'utf8').split('\n').length, 2, 'one line and its newline');
  assert.deepEqual(shopTools(s), ['monitoring', 'orders', 'tracker'], 'the registry in force has it');
  assert.deepEqual(s.state.getConfigLoaded(), { fingerprint: configFingerprint(s.path), at: T, by: 'slack:U0MIRA' });
  assert.ok(s.store.read().ok, 'what the bot wrote is in force: the next change may go on');
  assert.equal(historyPath(s.path), join(s.dir, 'projects.history.jsonl'), 'beside the configuration');
});

test('the file the bot writes: two-space JSON with a final newline, its mode kept, every field it did not change as written, and it loads to the registry in force', () => {
  const s = scratch(SERVER, { mode: 0o640, prompts: { shop: 'Shop, from its prompt file.' } });
  assert.ok(change(s, [[{ plug: 'tracker' }, project('ops')]]).ok);
  const expected = { ...SERVER, projects: SERVER.projects.map((p) => (p.slug === 'ops' ? { ...p, tools: ['monitoring', 'orders', 'tracker'] } : p)) };
  assert.equal(readFileSync(s.path, 'utf8'), configText(expected), 'only ops\' tools changed: no prompt folded in, no default written, no field normalised');
  assert.equal(statSync(s.path).mode & 0o777, 0o640);
  assert.deepEqual(readdirSync(s.dir).filter((n) => n.includes('.tmp')), [], 'no temporary file left');
  // The round trip: the text loads to the registry the bot swapped in (the prompt beside it folded in by the load).
  assert.deepEqual(loadProjects(s.path, s.env), s.reg.current);
  assert.equal(s.reg.current.projects.find((p) => p.slug === 'shop')?.systemPrompt, 'Shop, from its prompt file.');
  assert.deepEqual(parseRegistry(readFileSync(s.path, 'utf8'), s.path, s.env).projects.map((p) => p.tools), [['monitoring', 'orders'], ['monitoring', 'orders', 'tracker']]);
});

test('Scenario: A name the loader refuses — a new tool named with `/` is refused with the loader\'s message, and projects.config.json is byte for byte what it was', () => {
  const s = scratch(SERVER);
  const before = readFileSync(s.path);
  const odd: ToolDefinition = { ...TRACKER, name: 'tracker/v2' };
  const now = s.store.read();
  assert.ok(now.ok);
  const a = apply({ define: odd }, NODE, now.config, now.history);
  const b = apply({ plug: 'tracker/v2' }, project('shop'), a.config, now.history);
  let loader = '';
  try {
    parseRegistry(configText(b.config), s.path, s.env);
  } catch (e) {
    loader = (e as Error).message;
  }
  assert.match(loader, /"name" must be letters, digits, - and _/);
  const r = s.store.write(b.config, [{ at: T, ask: 'a-1', ...a.line }, { at: T, ask: 'a-2', ...b.line }], 'slack:U0MIRA');
  assert.deepEqual(r, { ok: false, why: loader });
  assert.deepEqual(readFileSync(s.path), before);
  assert.equal(existsSync(historyPath(s.path)), false, 'no history line');
  assert.equal(s.swaps(), 0);
});

test('a torn last line of the history is dropped when read, and the next line starts on a line of its own', () => {
  const s = scratch(SERVER);
  const first: HistoryLine = { at: '2026-12-09T09:00:00.000Z', ask: 'a-0', on: 'project:ops', edit: { unplug: 'tracker' }, before: ['monitoring', 'orders', 'tracker'], after: ['monitoring', 'orders'] };
  writeFileSync(historyPath(s.path), `${JSON.stringify(first)}\n{"at":"2026-12-09T10:00:00.000Z","ask":"a-`);
  assert.deepEqual(s.history(), [first]);
  assert.ok(change(s, [[{ plug: 'tracker' }, project('shop')]]).ok);
  const text = readFileSync(historyPath(s.path), 'utf8');
  assert.ok(text.endsWith('\n'));
  assert.deepEqual(text.split('\n').slice(0, -1).map((l) => (JSON.parse(l) as HistoryLine).ask), ['a-0', 'a-2'], 'the torn line cut off, every line whole');
});

test('a file that cannot be written takes the change\'s history lines back out: nothing was changed', { skip: process.getuid?.() === 0 ? 'root writes a read-only directory' : false }, () => {
  const s = scratch(SERVER);
  const first: HistoryLine = { at: '2026-12-09T09:00:00.000Z', ask: 'a-0', on: 'project:ops', edit: { unplug: 'tracker' }, before: ['monitoring', 'orders', 'tracker'], after: ['monitoring', 'orders'] };
  writeFileSync(historyPath(s.path), `${JSON.stringify(first)}\n`);
  const before = readFileSync(s.path);
  chmodSync(s.dir, 0o500); // the history can still be appended to; no temporary file can be made beside the config
  try {
    const r = change(s, [[{ plug: 'tracker' }, project('shop')]]);
    assert.equal(r.ok, false);
    assert.match(r.ok ? '' : r.why, /^the configuration could not be written \(EACCES\): nothing was changed$/);
  } finally {
    chmodSync(s.dir, 0o700);
  }
  assert.deepEqual(readFileSync(s.path), before);
  assert.deepEqual(s.history(), [first], 'the line taken back');
  assert.equal(s.swaps(), 0);
  // No history yet, and none can be made: refused before the file is touched.
  const t = scratch(SERVER);
  const was = readFileSync(t.path);
  chmodSync(t.dir, 0o500);
  try {
    const r = change(t, [[{ plug: 'tracker' }, project('shop')]]);
    assert.deepEqual([r.ok, r.ok ? '' : r.why], [false, 'the history could not be written (EACCES): nothing was changed']);
  } finally {
    chmodSync(t.dir, 0o700);
  }
  assert.deepEqual(readFileSync(t.path), was);
  assert.equal(existsSync(historyPath(t.path)), false);
  // A history that was there, empty, stays there, empty: a take-back cuts back to the length it had.
  const u = scratch(SERVER);
  writeFileSync(historyPath(u.path), '');
  chmodSync(u.dir, 0o500);
  try {
    assert.equal(change(u, [[{ plug: 'tracker' }, project('shop')]]).ok, false);
  } finally {
    chmodSync(u.dir, 0o700);
  }
  assert.equal(readFileSync(historyPath(u.path), 'utf8'), '');
});

test('a history the bot cannot cut its torn tail off, or cannot read, refuses the change and stays byte for byte: no earlier line is lost', { skip: ROOT }, () => {
  const first: HistoryLine = { at: '2026-12-09T09:00:00.000Z', ask: 'a-0', on: 'project:ops', edit: { unplug: 'tracker' }, before: ['monitoring', 'orders', 'tracker'], after: ['monitoring', 'orders'] };
  const s = scratch(SERVER);
  const hp = historyPath(s.path);
  writeFileSync(hp, `${JSON.stringify(first)}\n{"at":"2026-12-09T10:00:00.000Z","ask":"a-`);
  const now = s.store.read();
  assert.ok(now.ok);
  const done = apply({ plug: 'tracker' }, project('shop'), now.config, now.history);
  const lines = [{ at: T, ask: 'a-1', ...done.line }];
  const history = readFileSync(hp);
  const file = readFileSync(s.path);
  for (const mode of [0o444, 0o000]) {
    chmodSync(hp, mode);
    const r = s.store.write(done.config, lines, 'slack:U0MIRA');
    // The read refuses a history it cannot read, before anything is decided on it.
    const read = s.store.read();
    chmodSync(hp, 0o644);
    assert.deepEqual(r, { ok: false, why: 'the history could not be written (EACCES): nothing was changed' }, mode.toString(8));
    assert.deepEqual(readFileSync(hp), history, `${mode.toString(8)}: the history byte for byte, a-0 kept`);
    assert.deepEqual(readFileSync(s.path), file);
    assert.equal(s.swaps(), 0);
    if (mode === 0o000) assert.deepEqual(read, { ok: false, why: 'the configuration on disk or its history cannot be read: EACCES' });
  }
});

test('a candidate whose load fails beside the file (a prompt of projects.d/ that cannot be read) is refused, the file put back as it was, and the next boot loads', () => {
  const s = scratch(VM);
  mkdirSync(join(s.dir, 'projects.d', 'clientsite.md'), { recursive: true }); // a directory where its prompt would be
  const before = readFileSync(s.path);
  const loaded = s.state.getConfigLoaded();
  const r = change(s, [[ADD, NODE]], VM_AT, 'cli');
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.why, /^the configuration it would make could not be loaded \(EISDIR.*\): nothing was changed$/);
  assert.deepEqual(readFileSync(s.path), before, 'byte for byte');
  assert.equal(statSync(s.path).mode & 0o777, 0o640, 'its mode kept through both renames');
  assert.equal(existsSync(historyPath(s.path)), false, 'the line taken back: no history was there, none is');
  assert.equal(s.swaps(), 0);
  assert.deepEqual(s.state.getConfigLoaded(), loaded, 'the load in force is the one before');
  assert.ok(s.store.read().ok, 'and the files on disk are still the ones in force');
  assert.deepEqual(loadProjects(s.path, s.env).projects.map((p) => p.slug), ['ops'], 'the next boot loads');
});

test('with CONFIG_WRITES not in force the store writes nothing, whatever calls it: no history created, the file as it was', () => {
  const envs: Record<string, string>[] = [{ RULES: '1' }, { CONFIG_WRITES: '1' }, { CONFIG_WRITES: '0', RULES: '1' }];
  for (const env of envs) {
    const dir = mkdtempSync(join(tmpdir(), 'aven-confighistory-'));
    const s = scratch(VM, { dir, env: { AVEN_DIR: dir, ...env } }); // no `tools`: VM loads without RULES too
    const before = readFileSync(s.path);
    const r = change(s, [[ADD, NODE]], VM_AT, 'cli');
    assert.deepEqual([r.ok, r.ok ? '' : r.why], [false, NOT_LET], JSON.stringify(env));
    assert.deepEqual(readFileSync(s.path), before);
    assert.deepEqual(readdirSync(s.dir).sort(), ['projects.config.json', 'state.json'], 'no history, no temporary file');
  }
});

test('a configuration that is a link, or lies through a link outside the installation directory, is never written: the link stays a link and nothing is written outside', () => {
  // projects.config.json in the installation directory, a link to the ops checkout's file.
  const ops = mkdtempSync(join(tmpdir(), 'aven-ops-'));
  writeFileSync(join(ops, 'projects.config.json'), configText(SERVER));
  const dir = mkdtempSync(join(tmpdir(), 'aven-confighistory-'));
  const link = join(dir, 'projects.config.json');
  symlinkSync(join(ops, 'projects.config.json'), link);
  const s = scratch(SERVER, { dir, path: link });
  const r = change(s, [[{ plug: 'tracker' }, project('shop')]]);
  assert.deepEqual([r.ok, r.ok ? '' : r.why], [false, NOT_LET]);
  assert.ok(lstatSync(link).isSymbolicLink(), 'still a link');
  assert.equal(readFileSync(join(ops, 'projects.config.json'), 'utf8'), configText(SERVER));
  assert.deepEqual(readdirSync(ops), ['projects.config.json']);
  assert.equal(existsSync(historyPath(link)), false);
  // A directory inside that is a link to one outside: the config and its history would land outside.
  const etc = mkdtempSync(join(tmpdir(), 'aven-etc-'));
  writeFileSync(join(etc, 'projects.config.json'), configText(SERVER));
  const inst = mkdtempSync(join(tmpdir(), 'aven-confighistory-'));
  symlinkSync(etc, join(inst, 'conf'));
  const t = scratch(SERVER, { dir: inst, path: join(inst, 'conf', 'projects.config.json') });
  assert.deepEqual(change(t, [[{ plug: 'tracker' }, project('shop')]]).ok, false);
  assert.equal(readFileSync(join(etc, 'projects.config.json'), 'utf8'), configText(SERVER));
  assert.deepEqual(readdirSync(etc), ['projects.config.json'], 'no history written outside');
});

// ── 2.4 at start ─────────────────────────────────────────────────────────────────────────────────

test('Scenario: Stopped between the line and the file — at the next start the file is completed from that line, and the change is in force before the first turn', () => {
  const s = scratch(SERVER);
  stopped(s, () => change(s, [[{ plug: 'tracker' }, project('shop')]]));
  assert.deepEqual(fileOf(s).projects[0]!.tools, ['monitoring', 'orders'], 'the stop: not in the file');
  const done = s.restart();
  assert.match(done ?? '', /completed .*projects\.config\.json with the history's last change \(ask a-1\)/);
  assert.equal(readFileSync(s.path, 'utf8'), configText(withShop(SERVER, ['monitoring', 'orders', 'tracker'])));
  assert.deepEqual(shopTools(s), ['monitoring', 'orders', 'tracker'], 'the load at start has it');
  assert.ok(s.store.read().ok, 'and it is the configuration in force');
  assert.equal(s.restart(), undefined, 'a second start finds the change in force and does nothing');
});

test('a new tool and its plug, stopped before the file: both lines are completed, the definition before the plug, and the file loads', () => {
  const s = scratch({ ...SERVER, tools: SERVER.tools!.filter((t) => t.name !== 'tracker') });
  stopped(s, () => change(s, [[{ define: TRACKER }, NODE], [{ plug: 'tracker' }, project('shop')]]));
  assert.equal(s.history().length, 2);
  assert.match(s.restart() ?? '', /\(ask a-1, a-2\)/);
  assert.deepEqual(fileOf(s), withShop(SERVER, ['monitoring', 'orders', 'tracker']));
  assert.deepEqual(s.reg.current.tools?.map((t) => t.name), ['monitoring', 'orders', 'tracker']);
});

test('two changes in one millisecond, the second stopped before the file: the first stays as it is, the second is completed', () => {
  const s = scratch(SERVER);
  assert.ok(change(s, [[{ unplug: 'orders' }, project('ops')]]).ok);
  stopped(s, () => change(s, [[{ unplug: 'orders' }, project('shop')]]));
  assert.deepEqual(new Set(s.history().map((l) => l.at)), new Set([T]), 'one time for both');
  assert.match(s.restart() ?? '', /completed .*\(ask a-1, a-2\)/);
  assert.deepEqual(fileOf(s).projects.map((p) => p.tools), [['monitoring'], ['monitoring']]);
});

test('a new tool whose append was cut short — its plug\'s line torn or lost — is not made at start: the file as it was, and neither line in the history', () => {
  const without = { ...SERVER, tools: SERVER.tools!.filter((t) => t.name !== 'tracker') };
  for (const cut of [20, 0]) {
    const s = scratch(without);
    const was = readFileSync(s.path);
    stopped(s, () => change(s, [[{ define: TRACKER }, NODE], [{ plug: 'tracker' }, project('shop')]]));
    const hp = historyPath(s.path);
    truncateSync(hp, readFileSync(hp).indexOf(0x0a) + 1 + cut); // the definition's line whole, the plug's cut `cut` bytes in
    assert.match(s.restart() ?? '', /stopped while writing the history of ask a-1, a new tool and its plug: that change was not made/);
    assert.deepEqual(readFileSync(s.path), was, `cut ${cut}: the file byte for byte`);
    assert.equal(readFileSync(hp, 'utf8'), '', 'neither line');
    assert.deepEqual(s.reg.current.tools?.map((t) => t.name), ['monitoring', 'orders'], 'no third state: tracker neither defined nor plugged');
  }
});

test('at start, a hand edit since the last change is left alone, and a history in force changes nothing', () => {
  const s = scratch(SERVER);
  assert.ok(change(s, [[{ plug: 'tracker' }, project('shop')]]).ok);
  const written = readFileSync(s.path);
  assert.equal(s.restart(), undefined, 'in force: nothing to do');
  assert.deepEqual(readFileSync(s.path), written, 'byte for byte');
  // An operator takes orders out of shop by hand: the file has neither the line's before nor its after.
  writeFileSync(s.path, configText(withShop(SERVER, ['monitoring', 'tracker'])));
  const edited = readFileSync(s.path);
  assert.match(s.restart() ?? '', /a hand edit since: the file is left as it is/);
  assert.deepEqual(readFileSync(s.path), edited);
  assert.deepEqual(shopTools(s), ['monitoring', 'tracker']);
});

test('at start, a change an operator took back by hand is left alone, though the file has exactly its `before`: reloaded since, or not', () => {
  // Owen takes tracker out of shop by hand and reloads; the next restart does not plug it back in.
  const s = scratch(SERVER);
  assert.ok(change(s, [[{ plug: 'tracker' }, project('shop')]]).ok);
  writeFileSync(s.path, configText(SERVER));
  s.reload('2026-12-10T10:00:00.000Z');
  const reverted = readFileSync(s.path);
  assert.match(s.restart() ?? '', /loaded since that change was made: a hand edit since: the file is left as it is/);
  assert.deepEqual(readFileSync(s.path), reverted, 'byte for byte the operator\'s');
  assert.deepEqual(shopTools(s), ['monitoring', 'orders']);
  assert.match(s.restart() ?? '', /a hand edit since: the file is left as it is/, 'and at every start after');
  assert.deepEqual(readFileSync(s.path), reverted);
  // The same edit without a reload (or `deploy.sh export` of the overlay's older file), then a restart.
  const t = scratch(SERVER);
  assert.ok(change(t, [[{ plug: 'tracker' }, project('shop')]]).ok);
  writeFileSync(t.path, configText(SERVER));
  const exported = readFileSync(t.path);
  assert.match(t.restart() ?? '', /the files were edited since they were last loaded: a hand edit since: the file is left as it is/);
  assert.deepEqual(readFileSync(t.path), exported);
  assert.deepEqual(shopTools(t), ['monitoring', 'orders']);
});

test('at start, a project the bot added and the operators then removed in the files stays removed', () => {
  const s = scratch(VM);
  assert.ok(change(s, [[ADD, NODE]], VM_AT, 'cli').ok);
  writeFileSync(s.path, configText(VM));
  s.reload('2026-12-10T10:00:00.000Z');
  const removed = readFileSync(s.path);
  assert.match(s.restart() ?? '', /a hand edit since: the file is left as it is/);
  assert.deepEqual(readFileSync(s.path), removed);
  assert.deepEqual(s.reg.current.projects.map((p) => p.slug), ['ops']);
});

test('at start, a last line whose `before` the file does not have either is left alone, even with no load since', () => {
  const s = scratch(SERVER);
  const line: HistoryLine = { at: T, ask: 'a-9', on: 'project:shop', edit: { plug: 'tracker' }, before: ['monitoring'], after: ['monitoring', 'tracker'] };
  writeFileSync(historyPath(s.path), `${JSON.stringify(line)}\n`);
  const before = readFileSync(s.path);
  assert.match(s.restart() ?? '', /the file has neither what it changed nor what it made of `project:shop`, a hand edit since: the file is left as it is/);
  assert.deepEqual(readFileSync(s.path), before);
});

test('at start, a history the bot cannot read or cut is logged and the boot goes on: neither file touched', { skip: ROOT }, () => {
  const s = scratch(SERVER);
  stopped(s, () => change(s, [[{ plug: 'tracker' }, project('shop')]]));
  const hp = historyPath(s.path);
  writeFileSync(hp, `${readFileSync(hp, 'utf8')}{"at":"2026-12-10T10:00:00.000Z","ask":"a-`); // and a torn tail
  chmodSync(hp, 0o444);
  const history = readFileSync(hp);
  const file = readFileSync(s.path);
  let said: string | undefined;
  try {
    said = s.restart();
  } finally {
    chmodSync(hp, 0o644);
  }
  assert.match(said ?? '', /projects\.history\.jsonl could not be read \(EACCES\): its last change is not looked at/);
  assert.deepEqual(readFileSync(hp), history);
  assert.deepEqual(readFileSync(s.path), file);
  assert.deepEqual(shopTools(s), ['monitoring', 'orders'], 'the boot loaded the file as it is');
});

test('at start, a stop whose completion cannot be written is logged, the boot goes on, and that change is not made: its line goes', { skip: ROOT }, () => {
  const s = scratch(SERVER);
  const earlier: HistoryLine = { at: '2026-12-09T09:00:00.000Z', ask: 'a-0', on: 'project:ops', edit: { unplug: 'tracker' }, before: ['monitoring', 'orders', 'tracker'], after: ['monitoring', 'orders'] };
  writeFileSync(historyPath(s.path), `${JSON.stringify(earlier)}\n`);
  stopped(s, () => change(s, [[{ plug: 'tracker' }, project('shop')]]));
  const file = readFileSync(s.path);
  chmodSync(s.dir, 0o500); // no temporary file can be made beside the config
  let said: string | undefined;
  try {
    said = completeHistory(s.path, s.env, s.state); // the start's first step; it does not throw
  } finally {
    chmodSync(s.dir, 0o700);
  }
  assert.match(said ?? '', /could not be completed in .*\(it could not be written: EACCES.*\): that change was not made, and its lines are taken out/);
  assert.deepEqual(readFileSync(s.path), file);
  assert.deepEqual(s.history(), [earlier], 'the earlier line kept, the stopped one gone');
  assert.equal(s.restart(), undefined, 'the boot goes on, and a later start has nothing to do');
  assert.deepEqual(shopTools(s), ['monitoring', 'orders']);
});

test('with CONFIG_WRITES not in force the start reads and writes nothing: a stopped change stays as it is on disk, and nothing is logged', () => {
  const s = scratch(SERVER);
  stopped(s, () => change(s, [[{ plug: 'tracker' }, project('shop')]]));
  const hp = historyPath(s.path);
  writeFileSync(hp, `${readFileSync(hp, 'utf8')}{"at":"2026-12-10T10:00:00.000Z","ask":"a-`);
  const history = readFileSync(hp);
  const file = readFileSync(s.path);
  for (const env of [{ ...s.env, CONFIG_WRITES: '' }, { ...s.env, RULES: '0' }]) {
    const { result, lines } = logged(() => completeHistory(s.path, env, s.state));
    assert.equal(result, undefined);
    assert.deepEqual(lines, []);
    assert.deepEqual(readFileSync(hp), history, 'the torn tail too');
    assert.deepEqual(readFileSync(s.path), file);
  }
});

test('with no history at start nothing is read or written, and no file is created', () => {
  const s = scratch(SERVER);
  const before = readdirSync(s.dir).sort();
  assert.equal(completeHistory(s.path, s.env, s.state), undefined);
  assert.deepEqual(readdirSync(s.dir).sort(), before);
});

// ── 2.5 an add and its undo ──────────────────────────────────────────────────────────────────────

test('the history of an add: one line on node that names the project, nothing before and the project as the file has it after', () => {
  const s = scratch(VM);
  assert.ok(change(s, [[ADD, NODE]], VM_AT, 'cli').ok);
  assert.deepEqual(s.history(), [{ at: T, ask: 'a-1', on: 'node', project: 'clientsite', edit: ADD, before: null, after: CLIENTSITE }]);
  assert.deepEqual(fileOf(s).projects.at(-1), CLIENTSITE);
  assert.deepEqual(s.reg.current.projects.map((p) => p.slug), ['ops', 'clientsite']);
});

test('an add stopped before the file write is in force after a restart', () => {
  const s = scratch(VM);
  stopped(s, () => change(s, [[ADD, NODE]], VM_AT, 'cli'));
  assert.match(s.restart() ?? '', /completed/);
  assert.deepEqual(fileOf(s), { projects: [...VM.projects, CLIENTSITE] });
  assert.deepEqual(s.reg.current.projects.map((p) => p.slug), ['ops', 'clientsite']);
});

test('an undone add leaves no project: the file is again what it was, and a stop before that write is completed too', () => {
  const s = scratch(VM);
  const original = readFileSync(s.path, 'utf8');
  assert.ok(change(s, [[ADD, NODE]], VM_AT, 'cli').ok);
  const added = readFileSync(s.path, 'utf8');
  assert.ok(change(s, [[{ undo: true, project: 'clientsite' }, NODE]], VM_AT, 'cli', '2026-12-10T10:00:00.000Z').ok);
  assert.equal(readFileSync(s.path, 'utf8'), original, 'the project gone, every other byte as it was');
  assert.deepEqual(s.history().map((l) => [l.on, l.project, l.before === null, l.after === null]), [['node', 'clientsite', true, false], ['node', 'clientsite', false, true]]);
  assert.deepEqual(s.reg.current.projects.map((p) => p.slug), ['ops']);
  // Stopped between the undo's line and the file: the start takes the project out.
  const t = scratch(VM);
  assert.ok(change(t, [[ADD, NODE]], VM_AT, 'cli').ok);
  stopped(t, () => change(t, [[{ undo: true, project: 'clientsite' }, NODE]], VM_AT, 'cli', '2026-12-10T10:00:00.000Z'));
  assert.equal(readFileSync(t.path, 'utf8'), added, 'the stop: the project still in the file');
  assert.match(t.restart() ?? '', /completed/);
  assert.equal(readFileSync(t.path, 'utf8'), original);
  assert.deepEqual(t.reg.current.projects.map((p) => p.slug), ['ops']);
});

// ── a node that holds no project (design D20) ────────────────────────────────────────────────────────────

/** A new node's file: no project yet. */
const NONE: ConfigJson = { projects: [] };
const FIRST: ConfigEdit = { add: { slug: 'shop', repos: ['Owen-example/shop'] } };
const AT_VM: FitsContext = { node: 'vm', from: 'vm', sandboxes: [] };

test('Scenario: A node started with no project — the empty file loads where the bot writes it, and the first project comes from an add', () => {
  const s = scratch(NONE);
  assert.deepEqual(s.reg.current.projects.map((p) => p.slug), []);
  assert.ok(change(s, [[FIRST, NODE]], AT_VM, 'cli').ok);
  assert.deepEqual(fileOf(s), { projects: [{ slug: 'shop', repos: ['Owen-example/shop'] }] });
  assert.deepEqual(s.reg.current.projects.map((p) => p.slug), ['shop']);
  assert.deepEqual(s.history().map((l) => [l.on, l.project, l.before]), [['node', 'shop', null]]);
});

test('Scenario: The only project taken out — the undo of its add leaves a node with no project, which the next start loads', () => {
  const s = scratch(NONE);
  const none = readFileSync(s.path, 'utf8');
  assert.ok(change(s, [[FIRST, NODE]], AT_VM, 'cli').ok);
  const undone = change(s, [[{ undo: true, project: 'shop' }, NODE]], AT_VM, 'cli', '2026-12-10T10:00:00.000Z');
  assert.ok(undone.ok, undone.ok ? '' : undone.why);
  assert.equal(readFileSync(s.path, 'utf8'), none, 'the file is again the empty node');
  assert.deepEqual(s.reg.current.projects.map((p) => p.slug), []);
  assert.equal(s.restart(), undefined, 'nothing to complete');
  assert.deepEqual(s.reg.current.projects.map((p) => p.slug), []);
  // Stopped between the undo's line and the file: the start takes the project out, and the empty file passes its checks.
  const t = scratch(NONE);
  assert.ok(change(t, [[FIRST, NODE]], AT_VM, 'cli').ok);
  stopped(t, () => change(t, [[{ undo: true, project: 'shop' }, NODE]], AT_VM, 'cli', '2026-12-10T10:00:00.000Z'));
  assert.match(t.restart() ?? '', /completed/);
  assert.equal(readFileSync(t.path, 'utf8'), none);
  assert.deepEqual(t.reg.current.projects.map((p) => p.slug), []);
});

test('a node with projects keeps one: taking the last of them out by hand is still a file the checks refuse where the bot does not write', () => {
  // The same text, judged as an installation without CONFIG_WRITES judges it at a start and a reload.
  assert.throws(() => parseRegistry(configText(NONE), 'projects.config.json', { RULES: '1' }), /at least one project — an empty list loads only where the bot writes this file/);
  assert.deepEqual(parseRegistry(configText(NONE), 'projects.config.json', { RULES: '1' }, { mayBeEmpty: true }).projects, []);
});
