// `orch plug|unplug|undo` (OpenSpec `chat-write-path`, task 3.4): the command leaves a request in `control/`, the
// running bot makes the change through `changeConfig` with `via: cli`, and the answer comes back; with the bot
// stopped the command exits 2 and nothing changes; without CONFIG_WRITES in force there is no command.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority } from './authority.js';
import { createChangeConfig } from './changeconfig.js';
import type { ConfigJson } from './changes.js';
import { CHANGE_OP, handleChangeRequest, registerChangeCommands, runChange, type ChangeIo } from './changescli.js';
import { configText, createConfigStore } from './confighistory.js';
import { serve } from './control.js';
import { configFingerprint } from './inventory.js';
import { loadProjects } from './projects.js';
import type { RecordLine } from './record.js';
import { rulesAtBoot, type NodeSettings } from './ruletable.js';
import { Store } from './state.js';

const SERVER: ConfigJson = {
  projects: [
    { slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], tools: ['monitoring', 'orders'] },
    { slug: 'ops', repos: ['Bluefin/ops'], tools: ['monitoring', 'orders'] },
  ],
  tools: [
    { name: 'monitoring', url: 'https://grafana.example/mcp', headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' } },
    { name: 'orders', url: 'https://orders.example/mcp', risky: true },
  ],
};
const SETTINGS: NodeSettings = { installation: 'server', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true };
const ON = { CONFIG_WRITES: '1', RULES: '1' };

/** `server` with CONFIG_WRITES in force: its files, the bot's side of the request (unstarted), and the command's io. */
function installation() {
  const dir = mkdtempSync(join(tmpdir(), 'aven-changescli-'));
  const path = join(dir, 'projects.config.json');
  writeFileSync(path, configText(SERVER));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: 'U0MIRA', by: 'U0MIRA', at: '2026-12-01T10:00:00.000Z' }] }));
  const env = { AVEN_DIR: dir, ...ON };
  const state = new Store(join(dir, 'state.json'));
  const fingerprint = configFingerprint(path);
  const reg = { current: loadProjects(path, env) };
  state.setConfigLoaded({ fingerprint, at: '2026-12-10T08:00:00.000Z' });
  const rules = rulesAtBoot(true, state, SETTINGS, env)!;
  const authority = createAuthority({ settings: SETTINGS, registry: () => reg.current, state, journal: rules.journal, record: rules.record, clock: Date.now, tz: 'UTC' });
  const store = createConfigStore({ path, env, registry: reg, state });
  const changeConfig = createChangeConfig({ authority, store, facts: () => ({ node: 'server', held: [], sandboxes: [] }), env });
  const deps = { changeConfig, history: store.history, node: 'server' };
  let out = '';
  let err = '';
  let status: number | undefined;
  const io: ChangeIo = { env, out: (s) => void (out += s), err: (s) => void (err += s), exit: (s) => void (status = s) };
  const records = (): RecordLine[] => {
    const d = join(dir, 'record');
    return existsSync(d) ? readdirSync(d).flatMap((f) => readFileSync(join(d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecordLine)) : [];
  };
  return { dir, path, env, reg, deps, io, out: () => out, err: () => err, status: () => status, records };
}

test('Scenario: From the command line — `unplug tool:orders from project:ops`: the answer comes back, ops no longer names orders, and the record has one line with the command line as the person and the way', async () => {
  const i = installation();
  const bot = serve((body) => handleChangeRequest(body, i.deps), i.env);
  try {
    assert.equal(await runChange('unplug tool:orders from project:ops', i.io), 0);
  } finally {
    bot.stop();
  }
  assert.match(i.out(), /^Done: took `orders` out of `ops` \(its tools: `monitoring`\)\.\n.*Restart session/s);
  assert.deepEqual(i.reg.current.projects.find((p) => p.slug === 'ops')?.tools, ['monitoring']);
  assert.deepEqual(i.records().map((l) => [l.via, l.person, l.act, l.on, l.answer]), [['cli', 'cli', 'change', 'project:ops', 'done']]);
});

test('through the program: `plug --define <file.json> into project:shop` defines the tool with its plug; a refusal exits 1 with the bot\'s reason', async () => {
  const i = installation();
  const file = join(i.dir, 'tracker.json');
  writeFileSync(file, JSON.stringify({ name: 'tracker', url: 'https://tracker.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } }, null, 2));
  /** One run of the program, as one `orch …` is: commander keeps an option's value from one parse to the next. */
  const orch = (...args: string[]): Promise<unknown> => {
    const program = new Command().exitOverride();
    registerChangeCommands(program, i.io);
    assert.deepEqual(program.commands.map((c) => c.name()), ['plug', 'unplug', 'undo']);
    return program.parseAsync(args, { from: 'user' });
  };
  const bot = serve((body) => handleChangeRequest(body, i.deps), i.env);
  try {
    await orch('plug', '--define', file, 'into', 'project:shop');
    assert.equal(i.status(), undefined, i.err());
    assert.match(i.out(), /^Done: defined `tracker` on `server`; plugged `tracker` into `shop`/);
    assert.match(i.out(), /Calls of `tracker` will fail until somebody runs `aven secret set tracker TOKEN` on `server`\./);
    assert.deepEqual(i.reg.current.projects.find((p) => p.slug === 'shop')?.tools, ['monitoring', 'orders', 'tracker']);
    await orch('plug', 'tool:tracker', 'into', 'project:shop');
    assert.equal(i.status(), 1);
    assert.match(i.err(), /`tracker` is already plugged into `shop`/);
    await orch('undo', 'project:shop');
    assert.deepEqual(i.reg.current.projects.find((p) => p.slug === 'shop')?.tools, ['monitoring', 'orders']);
  } finally {
    bot.stop();
  }
});

test('a change the text does not say exits 2 at once, bot or no bot, and leaves no request', async () => {
  const i = installation();
  assert.equal(await runChange('plug notes into project:shop', i.io), 2);
  assert.match(i.err(), /`notes` is not a tool/);
  assert.equal(existsSync(join(i.dir, 'control')), false);
});

test('with the bot stopped the command exits 2, says so, and nothing is changed then or later', async () => {
  const i = installation();
  const before = readFileSync(i.path);
  assert.equal(await runChange('unplug tool:orders from project:ops', i.io), 2);
  assert.equal(i.err(), 'the bot is not running: nothing was changed\n');
  assert.deepEqual(readFileSync(i.path), before);
  assert.deepEqual(readdirSync(join(i.dir, 'control')), [], 'the request withdrawn');
});

test('the bot\'s side: a change names its project on the command line; anything not a change request is answered so, and nothing is asked', () => {
  const i = installation();
  assert.deepEqual(handleChangeRequest({ op: CHANGE_OP, text: 'unplug tool:orders' }, i.deps), {
    ok: false, text: 'on the command line a change names its project: `plug tool:<name> into project:<slug>`, `unplug tool:<name> from project:<slug>`, `undo project:<slug>`',
  });
  assert.equal(handleChangeRequest({ op: 'allow', text: 'unplug tool:orders from project:ops' }, i.deps).ok, false);
  assert.equal(handleChangeRequest(null, i.deps).ok, false);
  assert.match(handleChangeRequest({ op: CHANGE_OP, text: 'unplug tool:' }, i.deps).text, /not a thing/);
  assert.deepEqual(i.records(), []);
});

test('Scenario: Not let — without CONFIG_WRITES in force there is no command, and nothing is created in the installation directory', () => {
  const i = installation();
  const before = readdirSync(i.dir).sort();
  const outside = mkdtempSync(join(tmpdir(), 'aven-elsewhere-'));
  for (const env of [
    { AVEN_DIR: i.dir, RULES: '1' },
    { AVEN_DIR: i.dir, CONFIG_WRITES: '1' },
    { AVEN_DIR: i.dir, ...ON, PROJECTS_CONFIG_PATH: join(outside, 'projects.config.json') },
  ]) {
    const program = new Command();
    registerChangeCommands(program, { ...i.io, env });
    assert.deepEqual(program.commands, [], JSON.stringify(env));
  }
  assert.deepEqual(readdirSync(i.dir).sort(), before);
});
