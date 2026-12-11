// One function for every way in (OpenSpec `chat-write-path`, tasks 3.2 and 3.3): `changeConfig` over the node's
// authority, its store and its files, on scratch installations shaped like the model's `server` (Mira its operator,
// Sam one of its people) and `vm` (Owen's). The model's stories of block 6 run here in their version on one node,
// with `server`'s own new tool `tracker` where the story plugs `laptop/notes` (correction W1): the versions with
// another node's tool are task 6.1's. Scenario names in quotes are `config-writes`' own.
//
// The model's people are chat people of the node (`slack:U0SAM` for sam); the model's `chat(b, asker, applier, …)`
// is the ask an Apply makes: the applier its person, the asker its speaker, by way of the chat.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createAuthority, type Authority } from './authority.js';
import { asksFor, createChange, createChangeConfig, reachedText, type ChangeConfig, type ChangeConfigDeps, type ConfigAsk, type FitsFacts, type Opens } from './changeconfig.js';
import type { ConfigEdit, ConfigJson, HistoryLine, ToolDefinition } from './changes.js';
import { configText, createConfigStore, readHistory, type ConfigStore } from './confighistory.js';
import { configFingerprint } from './inventory.js';
import { historyPath } from './paths.js';
import { loadProjects, type ProjectsRegistry } from './projects.js';
import type { RecordLine, Via } from './record.js';
import { CLI_PERSON, rulesAtBoot, type NodeSettings } from './ruletable.js';
import { parseRule, type Thing, type Verdict } from './rules.js';
import { runSecretSet } from './secretscli.js';
import { Store } from './state.js';

const T0 = Date.parse('2026-12-10T14:00:00Z');
const MIRA = 'slack:U0MIRA';
const SAM = 'slack:U0SAM';
const MARKER = 'MARKER-5c1e-a-secret-value-never-shown';

const TRACKER: ToolDefinition = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } };

/** `server`'s file: Bluefin's shop, a local ops, Harbor's harborsite; monitoring and orders its own tools. */
const SERVER: ConfigJson = {
  projects: [
    { slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], webRoom: true, tools: ['monitoring', 'orders'] },
    { slug: 'ops', repos: ['Bluefin/ops'], gitFlow: 'direct', tools: ['monitoring', 'orders'] },
    { slug: 'harborsite', organisation: 'harbor', repos: ['Harbor/site'] },
  ],
  tools: [
    { name: 'monitoring', url: 'https://grafana.example/mcp', headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' } },
    { name: 'orders', url: 'https://orders.example/mcp', risky: true },
  ],
};
/** `vm`'s file: one local project, and no tool of its own. */
const VM: ConfigJson = { projects: [{ slug: 'ops', repos: ['Owen-example/ops'] }] };

const settingsOf = (installation: string, operator: string): { settings: NodeSettings; operator: string } => ({
  settings: { installation, surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true },
  operator,
});

interface Node {
  dir: string;
  path: string;
  env: Record<string, string>;
  state: Store;
  reg: { current: ProjectsRegistry };
  authority: Authority;
  store: ConfigStore;
  changeConfig: ChangeConfig;
  /** The asks an Apply or a command makes of a typed change, as the node's chat and command line build them. */
  asks(edit: ConfigEdit, project: string, who: { person?: string; speaker?: string }): ConfigAsk[];
  records(): RecordLine[];
  history(): HistoryLine[];
  file(): ConfigJson;
}

/** A started node with RULES=1 and CONFIG_WRITES in force: its load recorded, its authority, its store and its one function. `onRecord` sees each record line as it is written. */
function node(config: ConfigJson, shape = settingsOf('server', 'U0MIRA'), facts: Partial<FitsFacts> = {}, onRecord?: (l: RecordLine) => void): Node {
  const dir = mkdtempSync(join(tmpdir(), 'aven-changeconfig-'));
  const path = join(dir, 'projects.config.json');
  writeFileSync(path, configText(config));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, operators: [{ user: shape.operator, by: shape.operator, at: '2026-12-01T10:00:00.000Z' }] }));
  const env = { AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1' };
  const state = new Store(join(dir, 'state.json'));
  const fingerprint = configFingerprint(path);
  const reg = { current: loadProjects(path, env) };
  state.setConfigLoaded({ fingerprint, at: '2026-12-10T08:00:00.000Z' });
  const rules = rulesAtBoot(true, state, shape.settings, env);
  assert.ok(rules);
  const record = { write: (l: RecordLine) => (onRecord?.(l), rules.record.write(l)) };
  const authority = createAuthority({ settings: shape.settings, registry: () => reg.current, state, journal: rules.journal, record, clock: () => T0, tz: 'UTC' });
  const store = createConfigStore({ path, env, registry: reg, state });
  const at = { node: shape.settings.installation, held: [], sandboxes: [], ...facts };
  const changeConfig = createChangeConfig({ authority, store, facts: () => at, env, clock: () => T0 });
  let n = 0;
  const read = (p: string): string[] => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []);
  return {
    dir, path, env, state, reg, authority, store, changeConfig,
    asks: (edit, project, who) => asksFor({ edit, project: { kind: 'project', name: project } }, { from: shape.settings.installation, ...who }, store.history(), () => `a-${++n}`),
    records: () => {
      const d = join(dir, 'record');
      return existsSync(d) ? readdirSync(d).sort().flatMap((f) => read(join(d, f)).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
    history: () => readHistory(historyPath(path)),
    file: () => JSON.parse(readFileSync(path, 'utf8')) as ConfigJson,
  };
}

/** The model's `chat(b, asker, applier, project, edit)`: the applier's ask, the asker as its speaker, by way of the chat. */
const chat = (n: Node, asker: string, applier: string, project: string, edit: ConfigEdit) => n.changeConfig(n.asks(edit, project, { person: applier, speaker: asker }), 'chat');
/** The model's `askAs(b, p, "", Change, project, edit)` on the node's own command line. */
const cli = (n: Node, project: string, edit: ConfigEdit, via: Via = 'cli') => n.changeConfig(n.asks(edit, project, { person: CLI_PERSON }), via);

const toolsOf = (n: Node, slug: string): string[] | undefined => n.reg.current.projects.find((p) => p.slug === slug)?.tools;
/** Mira, the operator, writes a rule on `server` (session-authority's `allow`). */
function allow(n: Node, rule: string): void {
  const r = parseRule(rule, T0, 'UTC');
  assert.ok(!('error' in r), rule);
  const done = n.authority.change({ id: `rule-${rule}`, from: 'server', person: MIRA, speaker: MIRA, act: 'change', on: r.on, edit: { allow: r } }, 'chat');
  assert.ok(done.ok, done.ok ? '' : done.why);
}

/** Counts the writes of the configuration (a rename over it each) while `f` runs. */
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

// ── 3.3 the stories, on one node ─────────────────────────────────────────────────────────────────

test('writeAndUndoTest', () => {
  // Asked in the chat by anybody, applied by somebody who could make the change: the bot defines and plugs the tool
  // in. The change is on record and can be undone; the node's command line keeps working. (The story's first step,
  // Owen opening laptop's notes to Bluefin, has no counterpart: server's own tool needs no opening.)
  const n = node(SERVER);
  const step1 = countWrites(n.path, () => chat(n, SAM, MIRA, 'shop', { define: TRACKER }));
  assert.ok(step1.result.ok, step1.result.ok ? '' : step1.result.why);
  assert.ok(toolsOf(n, 'shop')?.includes('tracker'));
  assert.equal(step1.writes, 1, 'version 1: one change of server');
  assert.equal(new Set(n.history().map((l) => l.at)).size, 1);
  const step2 = countWrites(n.path, () => chat(n, SAM, MIRA, 'shop', { undo: true }));
  assert.ok(step2.result.ok, step2.result.ok ? '' : step2.result.why);
  assert.deepEqual(toolsOf(n, 'shop'), ['monitoring', 'orders']);
  assert.equal(step2.writes, 1, 'version 2');
  // The command line keeps working: the node's operator takes a tool out of another project.
  assert.ok(cli(n, 'ops', { unplug: 'orders' }).ok);
  assert.deepEqual(toolsOf(n, 'ops'), ['monitoring']);
  // safe: every change on the record, under the ask id of its history line, Mira the person and Sam the speaker of the two in the chat.
  assert.deepEqual(n.history().map((l) => l.ask), n.records().map((r) => r.ask));
  assert.deepEqual(n.records().map((r) => [r.via, r.person, r.speaker ?? null, r.answer]), [
    ['chat', MIRA, SAM, 'done'], ['chat', MIRA, SAM, 'done'], ['chat', MIRA, SAM, 'done'], ['cli', CLI_PERSON, null, 'done'],
  ]);
});

test('addNeedsAnOpenToolTest', () => {
  // A tool not opened to the project's organisation cannot be plugged in, whoever applies. On one node: Harbor's
  // memory, which belongs to Harbor's harborsite, into Bluefin's shop, applied by server's operator.
  const n = node(SERVER);
  const before = readFileSync(n.path);
  const r = chat(n, SAM, MIRA, 'shop', { plug: 'memory-harborsite' });
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.why, /^`memory-harborsite` is not one of `server`'s tools/);
  assert.deepEqual(readFileSync(n.path), before);
  assert.deepEqual(n.history(), []);
  assert.deepEqual(toolsOf(n, 'shop'), ['monitoring', 'orders']);
  // The rules let Mira ask; the change did not fit: the record keeps the refusal, with the sentence.
  assert.deepEqual(n.records().map((l) => [l.on, l.person, l.speaker, l.answer, l.why]), [['project:shop', MIRA, SAM, 'refused', r.ok ? '' : r.why]]);
});

test('addNeedsAnApplierTest', () => {
  // Somebody who could not make the change cannot apply it: Sam presses Apply on his own proposal of the new tool.
  const n = node(SERVER);
  const before = readFileSync(n.path);
  const r = chat(n, SAM, SAM, 'shop', { define: TRACKER });
  assert.deepEqual(r, { ok: false, why: "not allowed: you are not one of this node's operators, and no rule lets you change `node`, so nothing of this change was made" });
  assert.deepEqual(readFileSync(n.path), before);
  assert.deepEqual(n.history(), []);
  // Both asks refused by the rules, each recorded as the check left it.
  assert.deepEqual(n.records().map((l) => [l.person, l.speaker, l.on, l.answer, l.why]), [[SAM, SAM, 'node', 'refused', undefined], [SAM, SAM, 'project:shop', 'refused', undefined]]);
});

// ── 3.2 the one function ─────────────────────────────────────────────────────────────────────────

test('a refusal writes nothing and is recorded: Sam, whom no rule lets change shop, plugs a tool in himself', () => {
  const n = node(SERVER);
  const before = readFileSync(n.path);
  const r = chat(n, SAM, SAM, 'shop', { plug: 'monitoring' });
  assert.deepEqual(r, { ok: false, why: "not allowed: you are not one of this node's operators, and no rule lets you change `project:shop`" });
  assert.deepEqual(readFileSync(n.path), before);
  assert.equal(existsSync(historyPath(n.path)), false, 'no history file');
  const [line, ...more] = n.records();
  assert.deepEqual(more, []);
  assert.deepEqual([line!.via, line!.person, line!.act, line!.on, line!.answer], ['chat', SAM, 'change', 'project:shop', 'refused']);
});

test('Scenario: A new tool — Mira applies Sam\'s tracker for shop: one write, server defines it, shop names it, two history lines and two record lines, one per ask', () => {
  const n = node(SERVER);
  const { result: r, writes } = countWrites(n.path, () => chat(n, SAM, MIRA, 'shop', { define: TRACKER }));
  assert.ok(r.ok);
  assert.equal(writes, 1);
  assert.deepEqual(n.file().tools?.at(-1), TRACKER);
  assert.deepEqual(n.file().projects[0]!.tools, ['monitoring', 'orders', 'tracker']);
  const history = n.history();
  assert.deepEqual(history.map((l) => [l.on, l.edit]), [['node', { define: TRACKER }], ['project:shop', { plug: 'tracker' }]]);
  assert.deepEqual(n.records().map((l) => [l.ask, l.on, l.person, l.speaker, l.answer, l.by]), [
    [history[0]!.ask, 'node', MIRA, SAM, 'done', 'owner'], // the node's operators own every thing on it but a session
    [history[1]!.ask, 'project:shop', MIRA, SAM, 'done', 'owner'],
  ]);
  // Scenario: Not set yet — the answer says calls of tracker fail until its secret is set on server.
  assert.match(r.ok ? r.text : '', /Calls of `tracker` will fail until somebody runs `aven secret set tracker TOKEN` on `server`\./);
});

test('Scenario: May change the project, not the node — a person whom a rule lets change shop, and nothing more, applies the same proposal: both asks refused, neither the node\'s tools nor shop\'s written', () => {
  const n = node(SERVER);
  allow(n, `${SAM} change project:shop`);
  const before = readFileSync(n.path);
  const r = chat(n, SAM, SAM, 'shop', { define: TRACKER });
  assert.deepEqual(r, { ok: false, why: "not allowed: you are not one of this node's operators, and no rule lets you change `node`, so nothing of this change was made" });
  assert.deepEqual(readFileSync(n.path), before);
  assert.deepEqual(n.history(), []);
  // Both asks refused: the definition by the rules, the plug they let through because its partner was not allowed.
  assert.deepEqual(n.records().filter((l) => l.via === 'chat' && l.person === SAM).map((l) => [l.on, l.answer, l.why]), [
    ['node', 'refused', undefined],
    ['project:shop', 'refused', "not allowed: you are not one of this node's operators, and no rule lets you change `node`, so nothing of this change was made"],
  ]);
  // What the rule does let him: a change of shop's tools.
  assert.ok(chat(n, SAM, SAM, 'shop', { unplug: 'orders' }).ok);
  assert.deepEqual(toolsOf(n, 'shop'), ['monitoring']);
});

test('Scenario: Somebody who may not — the answer is `not allowed`, nothing is written, and the record keeps the refusal (one node: Sam asks to plug into Harbor\'s harborsite)', () => {
  const n = node(SERVER);
  allow(n, `${SAM} change project:shop`);
  const r = chat(n, SAM, SAM, 'harborsite', { plug: 'monitoring' });
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.why, /^not allowed/);
  assert.deepEqual(n.history(), []);
  assert.equal(n.records().at(-1)?.answer, 'refused');
});

test('Scenario: Undone, Undo an undo and A tool defined with its plug — undo restores shop\'s tools, a second undo redoes, and tracker stays defined, plugged in nowhere', () => {
  const n = node(SERVER);
  assert.ok(chat(n, SAM, MIRA, 'shop', { define: TRACKER }).ok);
  assert.ok(chat(n, SAM, MIRA, 'shop', { undo: true }).ok);
  assert.deepEqual(toolsOf(n, 'shop'), ['monitoring', 'orders']);
  assert.deepEqual(n.history().filter((l) => l.on === 'project:shop').length, 2, 'the history has two lines for shop');
  assert.deepEqual(n.reg.current.tools?.map((t) => t.name), ['monitoring', 'orders', 'tracker'], 'still defined on server');
  assert.ok(!n.reg.current.projects.some((p) => p.tools?.includes('tracker')), 'plugged in nowhere');
  assert.ok(chat(n, MIRA, MIRA, 'shop', { undo: true }).ok);
  assert.deepEqual(toolsOf(n, 'shop'), ['monitoring', 'orders', 'tracker'], 'what the undone change had made them');
});

test('Scenario: A hand edit not yet reloaded — Mira\'s change is refused with the reload sentence before anything is decided, and neither file is written', () => {
  const n = node(SERVER);
  const edited = configText({ ...SERVER, projects: SERVER.projects.map((p) => (p.slug === 'shop' ? { ...p, tools: ['monitoring'] } : p)) });
  writeFileSync(n.path, edited);
  const r = chat(n, SAM, MIRA, 'shop', { plug: 'orders' });
  assert.deepEqual(r, { ok: false, why: 'the configuration on disk is not the one in force: run /aven reload first' });
  assert.equal(readFileSync(n.path, 'utf8'), edited);
  assert.equal(existsSync(historyPath(n.path)), false);
  assert.deepEqual(n.records(), [], 'a refusal about the files, not about anybody\'s ask');
});

test('Scenario: A running conversation — taking a tool out says running conversations keep theirs until they restart; the registry new sessions read has it out', () => {
  const n = node(SERVER);
  const r = cli(n, 'shop', { unplug: 'orders' });
  assert.ok(r.ok);
  assert.equal(r.ok ? r.text : '', [
    'Done: took `orders` out of `shop` (its tools: `monitoring`).',
    'Conversations started from now on have it; a conversation already running keeps the tools it started with until it restarts (Restart session).',
  ].join('\n'));
  assert.deepEqual(toolsOf(n, 'shop'), ['monitoring']);
});

// ── what a plug's answer says of who may call the tool (docs/rules.md: plugging a tool in lets nobody call it) ──────
/** The node's one function as the composition root builds it (plane.ts): with the authority's word on who may call a plugged tool. */
const answering = (n: Node, projectCalls: ChangeConfigDeps['projectCalls'] = (p, t) => n.authority.projectCalls(p, t), authority: ChangeConfigDeps['authority'] = n.authority): ChangeConfig =>
  createChangeConfig({ authority, store: n.store, facts: () => ({ node: 'server', held: [], sandboxes: [] }), env: n.env, clock: () => T0, projectCalls });
/** `server` with `orders` still to plug into shop. */
const ORDERS_OUT: ConfigJson = { ...SERVER, projects: SERVER.projects.map((p) => (p.slug === 'shop' ? { ...p, tools: ['monitoring'] } : p)) };
const WHO_MAY = /Who may call/;

test('a plug\'s answer says who may call the tool while no rule opens it to the project\'s sessions, with the rule that would; once one does, it says no more', () => {
  const n = node(ORDERS_OUT);
  const change = answering(n);
  const plug = () => change(n.asks({ plug: 'orders' }, 'shop', { person: CLI_PERSON }), 'cli');
  const r = plug();
  assert.ok(r.ok, r.ok ? '' : r.why);
  assert.equal(r.ok ? r.text : '', [
    'Done: plugged `orders` into `shop` (its tools: `monitoring`, `orders`).',
    'Conversations started from now on have it; a conversation already running keeps the tools it started with until it restarts (Restart session).',
    "Who may call `orders`: a session that one of this node's operators opened. Anybody else's session, and a routine's, needs a rule: `allow project:shop call tool:orders` lets every session of `shop` call it.",
  ].join('\n'));
  allow(n, 'project:shop call tool:orders');
  assert.ok(change(n.asks({ unplug: 'orders' }, 'shop', { person: CLI_PERSON }), 'cli').ok);
  const again = plug();
  assert.ok(again.ok);
  assert.doesNotMatch(again.ok ? again.text : '', WHO_MAY, 'a rule lets every session of shop call it');
  assert.equal(n.records().filter((l) => l.act === 'call').length, 0, 'the question is nobody\'s ask: no record line');
});

test('who may call is said of this node\'s own tools to an asker on this node: an added project\'s plugs like a plug, never another node\'s tool, never over the link', () => {
  // A project added with one of the node's tools: the same sentence, for the new project.
  const n = node(SERVER);
  const added = answering(n)(asksFor({ edit: { add: { slug: 'clientsite', repos: ['Bluefin/clientsite'], plug: ['monitoring'] } }, project: { kind: 'project', name: 'clientsite' } }, { from: 'server', person: CLI_PERSON }, [], () => 'a-add'), 'cli');
  assert.ok(added.ok, added.ok ? '' : added.why);
  assert.match(added.ok ? added.text : '', /Who may call `monitoring`: .*`allow project:clientsite call tool:monitoring` lets every session of `clientsite` call it\.$/);

  // Another node's tool: whether a session may call it is its holder's to say.
  const vm = node(VM, settingsOf('vm', 'U0OWEN'), { held: ['bluefin'], catalogues: { server: [{ name: 'monitoring' }] } });
  const far = createChangeConfig({ authority: vm.authority, store: vm.store, facts: () => ({ node: 'vm', held: ['bluefin'], sandboxes: [], catalogues: { server: [{ name: 'monitoring' }] } }), env: vm.env, clock: () => T0, projectCalls: () => false })(
    asksFor({ edit: { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'], plug: ['server/monitoring'] } }, project: { kind: 'project', name: 'clientsite' } }, { from: 'vm', person: CLI_PERSON }, [], () => 'a-far'), 'cli');
  assert.ok(far.ok, far.ok ? '' : far.why);
  assert.doesNotMatch(far.ok ? far.text : '', WHO_MAY);

  // Over the link the asker reads what changed, and nothing of this node's rules (the check is let through here: the link's own tests decide it).
  const link = node(ORDERS_OUT);
  const let_: ChangeConfigDeps['authority'] = { check: (): Verdict => ({ ok: true, by: 'operator' }), record: () => undefined };
  const asks = link.asks({ plug: 'orders' }, 'shop', { person: 'bluefin:owen@bluefin.example' });
  const heard = answering(link, () => false, let_)(asks, 'link');
  assert.ok(heard.ok, heard.ok ? '' : heard.why);
  assert.doesNotMatch(heard.ok ? heard.text : '', WHO_MAY);
  assert.match(heard.ok ? heard.text : '', /^Done: plugged `orders` into `shop`/);
});

test('fits runs on the state the asks before it leave: a definition whose name the loader refuses is refused by the loader\'s check, with its message, and nothing is written', () => {
  const n = node(SERVER);
  const before = readFileSync(n.path);
  const r = chat(n, MIRA, MIRA, 'shop', { define: { ...TRACKER, name: 'tracker/v2' } });
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.why, /projects\.config\.json: tools\[2\]: "name" must be letters, digits, - and _/);
  assert.deepEqual(readFileSync(n.path), before);
  assert.deepEqual(n.history(), []);
  assert.deepEqual(n.records().map((l) => [l.on, l.answer, l.why]), [['node', 'refused', r.ok ? '' : r.why], ['project:shop', 'refused', r.ok ? '' : r.why]], 'two refused lines, each with the loader\'s message');
});

test('a definition of a name whose secrets this machine still keeps is refused: a new tool never inherits an earlier tool\'s value', () => {
  const n = node(SERVER);
  fs.mkdirSync(join(n.dir, 'secrets', 'tracker'), { recursive: true });
  writeFileSync(join(n.dir, 'secrets', 'tracker', 'TOKEN'), 'left-by-an-earlier-tracker');
  const r = chat(n, MIRA, MIRA, 'shop', { define: TRACKER });
  assert.equal(r.ok, false);
  assert.match(r.ok ? '' : r.why, /still keeps secrets of an earlier tool named `tracker`/);
  assert.ok(!(r.ok ? '' : r.why).includes('left-by-an-earlier-tracker'));
  assert.deepEqual(n.history(), []);
});

test('a change the rules let through and that does not fit is refused whole and recorded: an http definition gives two refused lines with the misfit\'s sentence', () => {
  const n = node(SERVER);
  const before = readFileSync(n.path);
  const r = chat(n, SAM, MIRA, 'shop', { define: { ...TRACKER, url: 'http://tracker.example/mcp' } });
  assert.equal(r.ok, false);
  const why = r.ok ? '' : r.why;
  assert.match(why, /its address is not https/);
  assert.deepEqual(readFileSync(n.path), before);
  assert.equal(existsSync(historyPath(n.path)), false);
  assert.deepEqual(n.records().map((l) => [l.ask, l.on, l.person, l.answer, l.why]), [['a-1', 'node', MIRA, 'refused', why], ['a-2', 'project:shop', MIRA, 'refused', why]]);
});

test('a store that cannot write is recorded as the refusal it is: the history read-only, the ask refused with the store\'s sentence', { skip: process.getuid?.() === 0 ? 'root writes a read-only file' : false }, () => {
  const n = node(SERVER);
  assert.ok(cli(n, 'ops', { unplug: 'orders' }).ok);
  const file = readFileSync(n.path);
  chmodSync(historyPath(n.path), 0o444);
  const r = cli(n, 'shop', { unplug: 'orders' });
  chmodSync(historyPath(n.path), 0o644);
  assert.deepEqual(r, { ok: false, why: 'the history could not be written (EACCES): nothing was changed' });
  assert.deepEqual(readFileSync(n.path), file);
  assert.deepEqual(n.records().map((l) => [l.on, l.answer, l.why]), [['project:ops', 'done', undefined], ['project:shop', 'refused', r.ok ? '' : r.why]]);
});

test('safe, over a run with refusals of every kind: the `done` record lines are exactly the history\'s lines, under the same ask ids, and every ask has one line', () => {
  const n = node(SERVER);
  const outcomes = [
    chat(n, SAM, MIRA, 'shop', { define: TRACKER }), // made: two asks
    chat(n, SAM, MIRA, 'shop', { plug: 'memory-harborsite' }), // does not fit
    chat(n, SAM, SAM, 'ops', { plug: 'tracker' }), // not allowed
    chat(n, MIRA, MIRA, 'ops', { define: { ...TRACKER, name: 'tracker/v2' } }), // the loader's check: two asks
    chat(n, SAM, MIRA, 'shop', { undo: true }), // made
    cli(n, 'ops', { unplug: 'orders' }), // made
  ].map((r) => r.ok);
  assert.deepEqual(outcomes, [true, false, false, false, true, true]);
  const records = n.records();
  assert.deepEqual(records.filter((l) => l.answer === 'done').map((l) => l.ask), n.history().map((l) => l.ask));
  assert.deepEqual(records.map((l) => l.ask), ['a-1', 'a-2', 'a-3', 'a-4', 'a-5', 'a-6', 'a-7', 'a-8'], 'one line per ask, in order');
});

test('Scenario: Changed by hand since — shop\'s tools edited by hand and reloaded after its last change: undo is refused, saying shop was changed outside the bot, recorded, and nothing is written', () => {
  const n = node(SERVER);
  assert.ok(chat(n, SAM, MIRA, 'shop', { define: TRACKER }).ok);
  const now = n.file();
  writeFileSync(n.path, configText({ ...now, projects: now.projects.map((p) => (p.slug === 'shop' ? { ...p, tools: ['monitoring'] } : p)) }));
  // Owen's `/aven reload`: the files on disk are the ones in force again.
  const fingerprint = configFingerprint(n.path);
  n.reg.current = loadProjects(n.path, n.env);
  n.state.setConfigLoaded({ fingerprint, at: '2026-12-10T15:00:00.000Z', by: 'slack:U0OWEN' });
  const before = readFileSync(n.path);
  const history = n.history();
  const r = chat(n, SAM, MIRA, 'shop', { undo: true });
  assert.equal(r.ok, false);
  const why = r.ok ? '' : r.why;
  assert.match(why, /^`shop` was changed outside the bot since its last change/);
  assert.deepEqual(readFileSync(n.path), before);
  assert.deepEqual(n.history(), history);
  assert.deepEqual(toolsOf(n, 'shop'), ['monitoring']);
  assert.deepEqual([n.records().at(-1)!.on, n.records().at(-1)!.answer, n.records().at(-1)!.why], ['project:shop', 'refused', why]);
});

test('D3\'s shape, whoever calls: a definition no later ask of the change plugs in, or asks of two people, is refused before anything — nothing decided, recorded or written', () => {
  const n = node(SERVER);
  const before = readFileSync(n.path);
  const shop: Thing = { kind: 'project', name: 'shop' };
  const define: ConfigAsk = { id: 'x-1', from: 'server', person: MIRA, on: { kind: 'node', name: '' }, edit: { define: TRACKER } };
  const plug: ConfigAsk = { id: 'x-2', from: 'server', person: MIRA, on: shop, edit: { plug: 'tracker' } };
  const lone = 'a new tool is defined only together with its plug into a project, and nothing in this change plugs `tracker` in: nothing was changed';
  assert.deepEqual(n.changeConfig([define], 'chat'), { ok: false, why: lone });
  assert.deepEqual(n.changeConfig([plug, define], 'chat'), { ok: false, why: lone }, 'the plug after the definition');
  assert.deepEqual(n.changeConfig([define, { ...plug, person: SAM }], 'chat'), {
    ok: false, why: 'the asks of one change are made by one person, from one node and in one organisation: nothing was changed',
  });
  assert.deepEqual(readFileSync(n.path), before);
  assert.equal(existsSync(historyPath(n.path)), false);
  assert.deepEqual(n.records(), []);
});

test('by way of the link the ask\'s one record line is the link\'s (D11): changeConfig writes none, made or refused', () => {
  const n = node(SERVER);
  assert.ok(cli(n, 'ops', { unplug: 'orders' }, 'link').ok);
  assert.equal(cli(n, 'ops', { unplug: 'orders' }, 'link').ok, false, 'no longer plugged in: a misfit');
  assert.equal(n.history().length, 1);
  assert.deepEqual(n.records(), []);
});

test('D6\'s order: the record lines come last — when each is written, the history has the change\'s lines, the file and the registry have it, and the load in force names its person', () => {
  const seen: unknown[] = [];
  const n: Node = node(SERVER, undefined, {}, (l) => {
    if (l.via === 'chat') seen.push([l.ask, n.history().map((h) => h.ask), n.file().projects[0]!.tools, toolsOf(n, 'shop'), n.state.getConfigLoaded()?.by]);
  });
  assert.ok(chat(n, SAM, MIRA, 'shop', { define: TRACKER }).ok);
  const tools = ['monitoring', 'orders', 'tracker'];
  assert.deepEqual(seen, [['a-1', ['a-1', 'a-2'], tools, tools, MIRA], ['a-2', ['a-1', 'a-2'], tools, tools, MIRA]]);
});

test('Scenario: An added project — Owen adds clientsite to Bluefin\'s context on vm with server/monitoring: one history line on node naming it, and one record line for the same ask', () => {
  const n = node(VM, settingsOf('vm', 'U0OWEN'), { held: ['bluefin'], catalogues: { server: [{ name: 'monitoring' }] } });
  const add: ConfigEdit = { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'], plug: ['server/monitoring'] } };
  const asks = asksFor({ edit: add, project: { kind: 'project', name: 'clientsite' } }, { from: 'vm', person: CLI_PERSON }, [], () => 'a-23');
  assert.deepEqual(asks.map((a) => a.on), [{ kind: 'node', name: '' }], 'one ask, on the node: the plug is part of the add');
  const r = n.changeConfig(asks, 'cli');
  assert.ok(r.ok, r.ok ? '' : r.why);
  assert.deepEqual(n.history(), [{
    at: new Date(T0).toISOString(), ask: 'a-23', on: 'node', project: 'clientsite', edit: add, before: null,
    after: { slug: 'clientsite', repos: ['Bluefin/clientsite'], organisation: 'bluefin', tools: ['server/monitoring'] },
  }]);
  assert.deepEqual(n.records().map((l) => [l.ask, l.on, l.person, l.answer]), [['a-23', 'node', CLI_PERSON, 'done']]);
  assert.deepEqual(toolsOf(n, 'clientsite'), ['server/monitoring']);
});

test('an undo asked as a change of the project is routed by the deciding node\'s own history: while the project\'s last line is its add, it is the undo of that add, on the node', () => {
  const n = node(VM, settingsOf('vm', 'U0OWEN'), { held: ['bluefin'] });
  const add: ConfigEdit = { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] } };
  assert.ok(n.changeConfig(asksFor({ edit: add, project: { kind: 'project', name: 'clientsite' } }, { from: 'vm', person: CLI_PERSON }, [], () => 'a-1'), 'cli').ok);
  assert.ok(n.reg.current.projects.some((p) => p.slug === 'clientsite'));
  // as another node, or a proposal made before the add, asks it: an undo on the project, which knows no history
  for (const on of [{ kind: 'project', name: 'clientsite', node: 'vm' }, { kind: 'project', name: 'clientsite' }] as Thing[]) {
    const m = node(VM, settingsOf('vm', 'U0OWEN'), { held: ['bluefin'] });
    assert.ok(m.changeConfig(asksFor({ edit: add, project: { kind: 'project', name: 'clientsite' } }, { from: 'vm', person: CLI_PERSON }, [], () => 'a-1'), 'cli').ok);
    const r = m.changeConfig([{ id: 'a-2', from: 'vm', person: CLI_PERSON, on, edit: { undo: true } }], 'cli');
    assert.ok(r.ok, r.ok ? '' : r.why);
    assert.ok(!m.reg.current.projects.some((p) => p.slug === 'clientsite'), 'the project is gone');
    assert.deepEqual(m.history().map((l) => [l.ask, l.on, l.project]), [['a-1', 'node', 'clientsite'], ['a-2', 'node', 'clientsite']]);
    assert.deepEqual(m.records().map((l) => [l.ask, l.on, l.answer]), [['a-1', 'node', 'done'], ['a-2', 'node', 'done']], 'recorded as the change of the node it is');
  }
  // once the project's tools were changed, the same ask is the undo of that change, on the project
  const o = node(VM, settingsOf('vm', 'U0OWEN'), { held: ['bluefin'], catalogue: [{ name: 'monitoring' }] });
  assert.ok(o.changeConfig(asksFor({ edit: add, project: { kind: 'project', name: 'clientsite' } }, { from: 'vm', person: CLI_PERSON }, [], () => 'a-1'), 'cli').ok);
  assert.ok(o.changeConfig([{ id: 'a-2', from: 'vm', person: CLI_PERSON, on: { kind: 'project', name: 'clientsite' }, edit: { plug: 'server/monitoring' } }], 'cli').ok);
  const undone = o.changeConfig([{ id: 'a-3', from: 'vm', person: CLI_PERSON, on: { kind: 'project', name: 'clientsite', node: 'vm' }, edit: { undo: true } }], 'cli');
  assert.ok(undone.ok, undone.ok ? '' : undone.why);
  assert.deepEqual(toolsOf(o, 'clientsite') ?? [], [], 'the plug is undone, the project stays');
});

// ── the way in with the holders' answers (`createChange`) ─────────────────────────────────────

/** `vm` with Bluefin's clientsite, and the way in over what `opens` answers; `asked` keeps each question. */
function asking(opens: Opens | undefined, asked: string[] = []) {
  const config: ConfigJson = { projects: [{ slug: 'ops', repos: ['Owen-example/ops'] }, { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] }] };
  const n = node(config, settingsOf('vm', 'U0OWEN'), { held: ['bluefin'] });
  const change = createChange({
    authority: n.authority, store: n.store, env: n.env, clock: () => T0,
    facts: () => ({ node: 'vm', held: ['bluefin'], sandboxes: [] }),
    ...(opens ? { opens: (holder, org) => (asked.push(`${holder} ${org}`), opens(holder, org)) } : {}),
  });
  let i = 0;
  const plug = (slug: string, entry: string) => change([{ id: `c-${++i}`, from: 'vm', person: CLI_PERSON, on: { kind: 'project', name: slug }, edit: { plug: entry } }], 'cli');
  return { n, change, plug, asked };
}

test('a plug of another node\'s tool asks its holder afresh, for the project\'s organisation: a tool it opens is plugged in, one it does not is refused, and no answer plugs nothing', async () => {
  const opened = asking(async () => [{ name: 'monitoring' }]);
  const r = await opened.plug('clientsite', 'server/monitoring');
  assert.ok(r.ok, r.ok ? '' : r.why);
  assert.deepEqual(opened.asked, ['server bluefin']);
  assert.deepEqual(toolsOf(opened.n, 'clientsite'), ['server/monitoring']);
  const closed = await opened.plug('clientsite', 'server/orders');
  assert.deepEqual([closed.ok, !closed.ok && closed.why], [false, '`clientsite` cannot have `server/orders`: `server` does not open `orders` to bluefin']);
  assert.deepEqual(opened.asked, ['server bluefin', 'server bluefin'], 'asked again for the second change: never from an earlier answer');

  const silent = asking(async () => undefined);
  const none = await silent.plug('clientsite', 'server/monitoring');
  assert.deepEqual([none.ok, !none.ok && none.why], [false, '`server` did not answer whether it opens `monitoring` to bluefin, so nothing was plugged in']);
  assert.deepEqual(toolsOf(silent.n, 'clientsite') ?? [], []);
  assert.deepEqual(silent.n.records().map((l) => [l.answer, l.why]), [['refused', '`server` did not answer whether it opens `monitoring` to bluefin, so nothing was plugged in']]);

  // a node that asks no other node reads every such plug as not answered
  const alone = asking(undefined);
  assert.equal((await alone.plug('clientsite', 'server/monitoring')).ok, false);
});

test('nobody is asked for a change that names no other node\'s tool, nor for a project of no organisation; an add asks each holder its plugs name, once, for the add\'s organisation', async () => {
  const a = asking(async (holder) => (holder === 'server' ? [{ name: 'monitoring' }] : [{ name: 'notes' }]));
  const local = await a.plug('ops', 'server/monitoring');
  assert.deepEqual([local.ok, !local.ok && local.why], [false, '`ops` belongs to no organisation, and only a project of an organisation plugs in another node\'s tool']);
  assert.deepEqual(a.asked, [], 'a local project: no question leaves the node');
  const add: ConfigEdit = { add: { slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], plug: ['server/monitoring', 'laptop/notes', 'server/monitoring'.replace('monitoring', 'orders')] } };
  const refused = await a.change(asksFor({ edit: add, project: { kind: 'project', name: 'shop' } }, { from: 'vm', person: CLI_PERSON }, [], () => 'a-1'), 'cli');
  assert.deepEqual([refused.ok, !refused.ok && refused.why], [false, '`shop` cannot have `server/orders`: `server` does not open `orders` to bluefin']);
  assert.deepEqual(a.asked, ['server bluefin', 'laptop bluefin'], 'each holder once');
  const ok: ConfigEdit = { add: { slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], plug: ['server/monitoring', 'laptop/notes'] } };
  const made = await a.change(asksFor({ edit: ok, project: { kind: 'project', name: 'shop' } }, { from: 'vm', person: CLI_PERSON }, [], () => 'a-2'), 'cli');
  assert.ok(made.ok, made.ok ? '' : made.why);
  assert.deepEqual(toolsOf(a.n, 'shop'), ['server/monitoring', 'laptop/notes']);
});

test('`expect` is judged on the file in force at the write, after the holder answered: a change made meanwhile refuses the change with its sentence, nothing written and no record line; met, the change is made', async () => {
  let release!: () => void;
  const answered = new Promise<void>((r) => (release = r));
  const a = asking(async () => (await answered, [{ name: 'monitoring' }]));
  const empty = (c: ConfigJson) => ((c.projects.find((p) => p.slug === 'clientsite')?.tools ?? []).length ? 'clientsite changed since' : undefined);
  const pending = a.change([{ id: 'e-1', from: 'vm', person: CLI_PERSON, on: { kind: 'project', name: 'clientsite' }, edit: { plug: 'server/monitoring' } }], 'cli', undefined, empty);
  // While `server` answers, the command line plugs vm's memory of ops into clientsite.
  assert.ok(a.n.changeConfig([{ id: 'e-2', from: 'vm', person: CLI_PERSON, on: { kind: 'project', name: 'clientsite' }, edit: { plug: 'memory-ops' } }], 'cli').ok);
  release();
  assert.deepEqual(await pending, { ok: false, why: 'clientsite changed since' });
  assert.deepEqual(toolsOf(a.n, 'clientsite'), ['memory-ops']);
  assert.deepEqual(a.n.history().map((l) => l.ask), ['e-2']);
  assert.deepEqual(a.n.records().map((l) => [l.ask, l.answer]), [['e-2', 'done']]);
  const met = await a.change([{ id: 'e-3', from: 'vm', person: CLI_PERSON, on: { kind: 'project', name: 'clientsite' }, edit: { plug: 'server/monitoring' } }], 'cli', undefined, () => undefined);
  assert.ok(met.ok, met.ok ? '' : met.why);
  assert.deepEqual(toolsOf(a.n, 'clientsite'), ['memory-ops', 'server/monitoring']);
});

test('the way in for an ask from another node: checked with the authority given (that ask\'s view), and no record line written here', async () => {
  const a = asking(undefined);
  const seen: string[] = [];
  const view = { check: (ask: Parameters<Authority['check']>[0]) => (seen.push(`${ask.from} ${ask.person}`), { ok: false as const }), record: () => assert.fail('the link writes the line') };
  const r = await a.change([{ id: 'x-1', from: 'laptop', org: 'bluefin', person: 'owen@bluefin.example', on: { kind: 'project', name: 'clientsite' }, edit: { unplug: 'monitoring' } }], 'link', view);
  assert.deepEqual([r.ok, seen], [false, ['laptop owen@bluefin.example']]);
  assert.deepEqual(a.n.records(), []);
});

test('the marker: no secret\'s value is in the history, a record line, an answer, the file or a log line', async () => {
  const n = node(SERVER);
  const logs: string[] = [];
  const keep = (...a: unknown[]) => void logs.push(a.map(String).join(' '));
  mock.method(console, 'log', keep);
  mock.method(console, 'error', keep);
  const answers: string[] = [];
  const say = (r: ReturnType<ChangeConfig>) => answers.push(r.ok ? r.text : r.why);
  try {
    say(chat(n, SAM, MIRA, 'shop', { define: TRACKER }));
    // The value goes onto the machine by the command line alone, piped.
    const stdin = new PassThrough();
    stdin.end(`${MARKER}\n`);
    const io = { env: n.env, stdin, out: (s: string) => void answers.push(s), err: (s: string) => void answers.push(s), exit: () => undefined };
    assert.equal(await runSecretSet('tracker', 'TOKEN', io), 0);
    say(chat(n, SAM, MIRA, 'ops', { plug: 'tracker' }));
    say(cli(n, 'ops', { undo: true }));
    // A definition that carries a value itself is refused, and the value is not repeated.
    const pasted = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    say(chat(n, SAM, MIRA, 'shop', { define: { name: 'pasted', url: 'https://pasted.example/mcp', headers: { Authorization: `Bearer ${pasted}` } } }));
    assert.match(answers.at(-1)!, /treat it as exposed/);
    const everywhere = [
      readFileSync(historyPath(n.path), 'utf8'), JSON.stringify(n.records()), answers.join('\n'), readFileSync(n.path, 'utf8'), logs.join('\n'),
    ].join('\n');
    assert.equal(readFileSync(join(n.dir, 'secrets', 'tracker', 'TOKEN'), 'utf8'), MARKER, 'the value is on the machine');
    assert.ok(!everywhere.includes(MARKER), 'the value set by aven secret set');
    assert.ok(!everywhere.includes(pasted), 'the value pasted into a definition');
  } finally {
    mock.restoreAll();
  }
});

test('asksFor: a definition is two asks, on the node and the project; an undo whose last line is the project\'s add is on the node; each ask its own id', () => {
  let i = 0;
  const id = () => `x-${++i}`;
  const shop: Thing = { kind: 'project', name: 'shop' };
  assert.deepEqual(asksFor({ edit: { define: TRACKER }, project: shop }, { from: 'server', person: MIRA, speaker: SAM }, [], id), [
    { from: 'server', person: MIRA, speaker: SAM, id: 'x-1', on: { kind: 'node', name: '' }, edit: { define: TRACKER } },
    { from: 'server', person: MIRA, speaker: SAM, id: 'x-2', on: shop, edit: { plug: 'tracker' } },
  ]);
  assert.deepEqual(asksFor({ edit: { unplug: 'orders' }, project: shop }, { from: 'server', person: CLI_PERSON }, [], id), [{ from: 'server', person: CLI_PERSON, id: 'x-3', on: shop, edit: { unplug: 'orders' } }]);
  const added: HistoryLine = { at: '2026-12-10T10:00:00.000Z', ask: 'a-23', on: 'node', project: 'clientsite', edit: { add: { slug: 'clientsite', repos: ['Bluefin/clientsite'] } }, before: null, after: { slug: 'clientsite', repos: ['Bluefin/clientsite'] } };
  assert.deepEqual(asksFor({ edit: { undo: true }, project: { kind: 'project', name: 'clientsite' } }, { from: 'vm', person: CLI_PERSON }, [added], id), [
    { from: 'vm', person: CLI_PERSON, id: 'x-4', on: { kind: 'node', name: '' }, edit: { undo: true, project: 'clientsite' } },
  ]);
});

test('reachedText (D16): the Slack channel `<prefix><slug>`, the web room `#<slug>`, both; nothing on Teams alone or under a `workspaces` block; and that nothing was built', () => {
  const built = 'Nothing was built for it: the first message in its conversation builds its sandbox and clones its repositories.';
  assert.equal(reachedText('clientsite', 'vm', { surfaces: ['slack'], slackPrefix: 'aven-', workspaces: false }), `\`clientsite\` is reached on \`vm\` in the Slack channel \`#aven-clientsite\` once somebody creates it and invites the bot. ${built}`);
  assert.equal(reachedText('clientsite', 'vm', { surfaces: ['web'], slackPrefix: 'aven-', workspaces: false }), `\`clientsite\` is reached on \`vm\` in the web room \`#clientsite\`. ${built}`);
  assert.equal(
    reachedText('clientsite', 'vm', { surfaces: ['slack', 'web', 'teams'], slackPrefix: 'bf-', workspaces: false }),
    `\`clientsite\` is reached on \`vm\` in the Slack channel \`#bf-clientsite\` once somebody creates it and invites the bot and in the web room \`#clientsite\`; on Teams no channel reaches it until \`vm\`'s operators bind one in the files. ${built}`,
  );
  assert.equal(reachedText('clientsite', 'vm', { surfaces: ['teams'], slackPrefix: 'aven-', workspaces: false }), `No channel reaches \`clientsite\` until \`vm\`'s operators bind one in the files. ${built}`);
  assert.equal(reachedText('clientsite', 'vm', { surfaces: ['slack', 'web'], slackPrefix: 'aven-', workspaces: true }), `No channel reaches \`clientsite\` until \`vm\`'s operators list it in the \`workspaces\` block of the files. ${built}`);
});

test('without `reached` an add\'s answer is today\'s: what changed, and nothing about where it is reached', () => {
  const n = node(VM, settingsOf('vm', 'U0OWEN'), { held: ['bluefin'] });
  const r = n.changeConfig(asksFor({ edit: { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'] } }, project: { kind: 'project', name: 'clientsite' } }, { from: 'vm', person: CLI_PERSON }, []), 'cli');
  assert.ok(r.ok, r.ok ? '' : r.why);
  // An added project has no running conversation: the answer says nothing about one.
  assert.equal(r.text, 'Done: added `clientsite` to `vm`.');
});
