// `orch plug|unplug|undo|add` (OpenSpec `chat-write-path`, tasks 3.4 and 3.6): the command leaves a request in
// `control/`, the running bot makes the change through `change` with `via: cli`, and the answer comes back; with the
// bot stopped the command exits 2 and nothing changes; without CONFIG_WRITES in force there is no command. An add is
// one ask on `node`, one write, one history line and one record line whatever it plugs, builds nothing, and its
// answer says where the project is reached (design D16). Another node's project is asked there (task 6.3).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import fs, { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority } from './authority.js';
import { createChange, reachedText, type ConfigAsk, type Opens, type Reach, type RemoteChanges } from './changeconfig.js';
import type { ConfigJson } from './changes.js';
import { CHANGE_OP, handleChangeRequest, registerChangeCommands, runChange, type ChangeIo, type ChangeRequestDeps } from './changescli.js';
import type { ChatDriverName } from './chat/drivers.js';
import { configText, createConfigStore, readHistory } from './confighistory.js';
import { serve } from './control.js';
import { configFingerprint } from './inventory.js';
import { historyPath } from './paths.js';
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
/** `vm`'s file: Owen's local `ops`, and no tool of its own. */
const VM: ConfigJson = { projects: [{ slug: 'ops', repos: ['Owen-example/ops'] }] };
const ON = { CONFIG_WRITES: '1', RULES: '1' };

interface Shape {
  node: string;
  config: ConfigJson;
  /** The chat surfaces the node runs: where an added project is reached. */
  surfaces: ChatDriverName[];
  held: string[];
  workspaces?: boolean;
  opens?: Opens;
  remote?: RemoteChanges;
}
const SERVER_SHAPE: Shape = { node: 'server', config: SERVER, surfaces: ['slack'], held: [] };
/** `vm`, Owen's new machine: the web chat its one surface, Bluefin's context held, `server` opening `monitoring` to Bluefin. */
const VM_SHAPE: Shape = { node: 'vm', config: VM, surfaces: ['web'], held: ['bluefin'], opens: async (holder, org) => (holder === 'server' && org === 'bluefin' ? [{ name: 'monitoring' }] : undefined) };

/** A node with CONFIG_WRITES in force: its files, the bot's side of the request (unstarted), and the command's io. */
function installation(shape: Shape = SERVER_SHAPE) {
  const dir = mkdtempSync(join(tmpdir(), 'aven-changescli-'));
  const path = join(dir, 'projects.config.json');
  writeFileSync(path, configText(shape.config));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: 'U0MIRA', by: 'U0MIRA', at: '2026-12-01T10:00:00.000Z' }] }));
  const env = { AVEN_DIR: dir, ...ON };
  const settings: NodeSettings = { installation: shape.node, surfaces: shape.surfaces.map((name) => ({ name, home: 'T0BLUEFIN' })), operatorControls: true };
  const state = new Store(join(dir, 'state.json'));
  const fingerprint = configFingerprint(path);
  const reg = { current: loadProjects(path, env) };
  state.setConfigLoaded({ fingerprint, at: '2026-12-10T08:00:00.000Z' });
  const rules = rulesAtBoot(true, state, settings, env)!;
  const authority = createAuthority({ settings, registry: () => reg.current, state, journal: rules.journal, record: rules.record, clock: Date.now, tz: 'UTC' });
  const store = createConfigStore({ path, env, registry: reg, state });
  const reach: Reach = { surfaces: shape.surfaces, slackPrefix: 'aven-', workspaces: shape.workspaces === true };
  const change = createChange({
    authority, store, env,
    facts: () => ({ node: shape.node, held: shape.held, sandboxes: state.projectSlugs() }),
    reached: (slug) => reachedText(slug, shape.node, reach),
    ...(shape.opens ? { opens: shape.opens } : {}),
  });
  const deps: ChangeRequestDeps = { change, history: store.history, node: shape.node, ...(shape.remote ? { remote: shape.remote } : {}) };
  let out = '';
  let err = '';
  let status: number | undefined;
  const io: ChangeIo = { env, out: (s) => void (out += s), err: (s) => void (err += s), exit: (s) => void (status = s) };
  const records = (): RecordLine[] => {
    const d = join(dir, 'record');
    return existsSync(d) ? readdirSync(d).flatMap((f) => readFileSync(join(d, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RecordLine)) : [];
  };
  const file = (): ConfigJson => JSON.parse(readFileSync(path, 'utf8')) as ConfigJson;
  return { dir, path, env, reg, state, deps, io, out: () => out, err: () => err, status: () => status, records, file, history: () => readHistory(historyPath(path)) };
}

/** One `orch <words>` against a running bot of `i`: the exit status. */
async function orch(i: ReturnType<typeof installation>, text: string): Promise<number> {
  const bot = serve((body) => handleChangeRequest(body, i.deps), i.env);
  try {
    return await runChange(text, i.io);
  } finally {
    bot.stop();
  }
}

test('Scenario: From the command line — `unplug tool:orders from project:ops`: the answer comes back, ops no longer names orders, and the record has one line with the command line as the person and the way', async () => {
  const i = installation();
  assert.equal(await orch(i, 'unplug tool:orders from project:ops'), 0);
  assert.match(i.out(), /^Done: took `orders` out of `ops` \(its tools: `monitoring`\)\.\n.*Restart session/s);
  assert.deepEqual(i.reg.current.projects.find((p) => p.slug === 'ops')?.tools, ['monitoring']);
  assert.deepEqual(i.records().map((l) => [l.via, l.person, l.act, l.on, l.answer]), [['cli', 'cli', 'change', 'project:ops', 'done']]);
});

test('through the program: `plug --define <file.json> into project:shop` defines the tool with its plug; a refusal exits 1 with the bot\'s reason', async () => {
  const i = installation();
  const file = join(i.dir, 'tracker.json');
  writeFileSync(file, JSON.stringify({ name: 'tracker', url: 'https://tracker.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } }, null, 2));
  /** One run of the program, as one `orch …` is: commander keeps an option's value from one parse to the next. */
  const run = (...args: string[]): Promise<unknown> => {
    const program = new Command().exitOverride();
    registerChangeCommands(program, i.io);
    assert.deepEqual(program.commands.map((c) => c.name()), ['plug', 'unplug', 'undo', 'add']);
    return program.parseAsync(args, { from: 'user' });
  };
  const bot = serve((body) => handleChangeRequest(body, i.deps), i.env);
  try {
    await run('plug', '--define', file, 'into', 'project:shop');
    assert.equal(i.status(), undefined, i.err());
    assert.match(i.out(), /^Done: defined `tracker` on `server`; plugged `tracker` into `shop`/);
    assert.match(i.out(), /Calls of `tracker` will fail until somebody runs `aven secret set tracker TOKEN` on `server`\./);
    assert.deepEqual(i.reg.current.projects.find((p) => p.slug === 'shop')?.tools, ['monitoring', 'orders', 'tracker']);
    await run('plug', 'tool:tracker', 'into', 'project:shop');
    assert.equal(i.status(), 1);
    assert.match(i.err(), /`tracker` is already plugged into `shop`/);
    await run('undo', 'project:shop');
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

test('the bot\'s side: a change names its project on the command line; anything not a change request is answered so, and nothing is asked', async () => {
  const i = installation();
  assert.deepEqual(await handleChangeRequest({ op: CHANGE_OP, text: 'unplug tool:orders' }, i.deps), {
    ok: false, text: 'on the command line a change names its project: `plug tool:<name> into project:<slug>`, `unplug tool:<name> from project:<slug>`, `undo project:<slug>`',
  });
  assert.equal((await handleChangeRequest({ op: 'allow', text: 'unplug tool:orders from project:ops' }, i.deps)).ok, false);
  assert.equal((await handleChangeRequest(null, i.deps)).ok, false);
  assert.match((await handleChangeRequest({ op: CHANGE_OP, text: 'unplug tool:' }, i.deps)).text, /not a thing/);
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

// ── 3.6: `aven add` ─────────────────────────────────────────────────────────────────────────────────────────────

test('Scenario: On the new machine — Owen runs `aven add project:clientsite in context:bluefin repo:bluefin/clientsite plug tool:server/monitoring` on `vm`: clientsite with that repository, Bluefin\'s, `server/monitoring` plugged in and nothing else; the answer says it is reached in the web room `#clientsite`', async () => {
  const asked: string[] = [];
  const i = installation({ ...VM_SHAPE, opens: async (holder, org) => (asked.push(`${holder} ${org}`), VM_SHAPE.opens!(holder, org)) });
  assert.equal(await orch(i, 'add project:clientsite in context:bluefin repo:bluefin/clientsite plug tool:server/monitoring'), 0, i.err());
  assert.deepEqual(i.file().projects.find((p) => p.slug === 'clientsite'), { slug: 'clientsite', repos: ['bluefin/clientsite'], organisation: 'bluefin', tools: ['server/monitoring'] }, 'every other field at its default');
  assert.deepEqual(asked, ['server bluefin'], '`server` asked, for this change, whether it opens `monitoring` to Bluefin');
  assert.match(i.out(), /^Done: added `clientsite` to `vm`\./);
  assert.match(i.out(), /`clientsite` is reached on `vm` in the web room `#clientsite`\. Nothing was built for it: the first message in its conversation builds its sandbox and clones its repositories\.\n$/);
  assert.deepEqual(i.history().map((l) => [l.on, l.project, l.before]), [['node', 'clientsite', null]]);
  assert.deepEqual(i.records().map((l) => [l.via, l.person, l.act, l.on, l.answer]), [['cli', 'cli', 'change', 'node', 'done']]);
  assert.ok(i.reg.current.projects.some((p) => p.slug === 'clientsite'), 'in force at once, as after a reload');
});

test('an add is one ask on `node`, one write, one history line and one record line, whatever it plugs', async () => {
  const i = installation(VM_SHAPE);
  const renames = mock.method(fs, 'renameSync');
  syncBuiltinESMExports();
  let answer;
  try {
    answer = await handleChangeRequest({ op: CHANGE_OP, text: 'add project:clientsite in context:bluefin repo:bluefin/clientsite repo:bluefin/clientsite-theme plug tool:server/monitoring plug tool:memory-ops' }, i.deps);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.ok(answer.ok, answer.text);
  assert.equal(renames.mock.calls.filter((c) => c.arguments[1] === i.path).length, 1, 'one write of the configuration');
  assert.equal(i.history().length, 1);
  assert.deepEqual(i.records().map((l) => [l.on, l.answer]), [['node', 'done']]);
  assert.deepEqual(i.file().projects.find((p) => p.slug === 'clientsite')?.tools, ['server/monitoring', 'memory-ops']);
});

test('Scenario: An added project\'s repositories — two repositories that would share one checkout directory are refused with the loader\'s message, and nothing is written', async () => {
  const i = installation(VM_SHAPE);
  const before = readFileSync(i.path);
  assert.equal(await orch(i, 'add project:site in context:bluefin repo:bluefin/site repo:harbor-example/site'), 1);
  assert.match(i.err(), /repos "bluefin\/site" and "harbor-example\/site" would share the checkout "site"/);
  assert.deepEqual(readFileSync(i.path), before);
  assert.deepEqual(i.history(), []);
  assert.deepEqual(i.records().map((l) => [l.on, l.answer]), [['node', 'refused']]);
});

test('Scenario: Nothing reaches it yet — on a `vm` whose only surface is Teams, `clientsite` is added and the answer says no channel reaches it until `vm`\'s operators bind one in the files', async () => {
  const i = installation({ ...VM_SHAPE, surfaces: ['teams'] });
  assert.equal(await orch(i, 'add project:clientsite in context:bluefin repo:bluefin/clientsite'), 0, i.err());
  assert.ok(i.file().projects.some((p) => p.slug === 'clientsite'));
  assert.match(i.out(), /No channel reaches `clientsite` until `vm`'s operators bind one in the files\./);
  assert.doesNotMatch(i.out(), /web room|Slack channel/);
});

test('the add\'s answer on Slack: the channel `<prefix><slug>` once somebody creates it; under a `workspaces` block nothing reaches it until it is listed there', async () => {
  const slack = installation({ ...VM_SHAPE, surfaces: ['slack'] });
  assert.equal(await orch(slack, 'add project:clientsite in context:bluefin repo:bluefin/clientsite'), 0, slack.err());
  assert.match(slack.out(), /`clientsite` is reached on `vm` in the Slack channel `#aven-clientsite` once somebody creates it and invites the bot\./);
  const listed = installation({ ...VM_SHAPE, surfaces: ['slack'], workspaces: true });
  assert.equal(await orch(listed, 'add project:clientsite in context:bluefin repo:bluefin/clientsite'), 0, listed.err());
  assert.match(listed.out(), /No channel reaches `clientsite` until `vm`'s operators list it in the `workspaces` block of the files\./);
});

test('an add answered so only by the node that made it: an add refused says nothing of where it would be reached', async () => {
  const i = installation(VM_SHAPE);
  assert.equal(await orch(i, 'add project:ops repo:bluefin/ops'), 1);
  assert.equal(i.err(), '`vm` already has a project `ops`: choose another slug\n');
});

// ── 6.3: another node's project, from the command line ───────────────────────────────────────────────────────────

test('`project:<node>/<slug>` on the command line is asked of that node and its answer printed; with nothing to carry it, `not reachable yet` and nothing is asked or written', async () => {
  const sent: [string, ConfigAsk][] = [];
  const remote: RemoteChanges = { change: async (node, ask) => (sent.push([node, ask]), { ok: true, answer: 'Done: added `clientsite` to `vm`.' }) };
  const laptop = installation({ ...SERVER_SHAPE, node: 'laptop', remote });
  assert.equal(await orch(laptop, 'add project:vm/clientsite in context:bluefin repo:bluefin/clientsite plug tool:server/monitoring'), 0, laptop.err());
  assert.equal(laptop.out(), 'Done: added `clientsite` to `vm`.\n');
  assert.deepEqual(sent.map(([n, a]) => [n, a.from, a.person, a.on, a.edit]), [
    ['vm', 'laptop', 'cli', { kind: 'node', name: '' }, { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: ['server/monitoring'] } }],
  ], 'the ask as vm takes it: its own node, named by no name');
  assert.deepEqual(laptop.records(), [], 'the link writes the ask\'s line, not this node');
  const alone = installation({ ...SERVER_SHAPE, node: 'laptop' });
  const before = readFileSync(alone.path);
  assert.equal(await orch(alone, 'unplug tool:notes from project:vm/clientsite'), 1);
  assert.equal(alone.err(), 'not reachable yet: nothing was asked of `vm`\n');
  assert.deepEqual(readFileSync(alone.path), before);
  assert.deepEqual(alone.records(), []);
});
