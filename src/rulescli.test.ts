// `aven allow|revoke|rules` (OpenSpec `session-authority`, task 4.6): the command leaves a request in `control/` of the
// installation directory, the running bot answers it with the node's authority as the command line's own ask
// (`via: cli`, the person `cli`), and the command prints the answer — the chat's, word for word. With the bot stopped
// the command exits 2 after five seconds and nothing is written then or later; without RULES=1 there is no command.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority } from './authority.js';
import { chatRules } from './chat/core/rulescommands.js';
import { askDir, serve, serveAsks } from './control.js';
import type { ProjectsRegistry } from './projects.js';
import type { RecordLine } from './record.js';
import { handleRulesRequest, registerRulesCommands, RULES_OP, runRules, type RulesIo } from './rulescli.js';
import { rulesAtBoot, type NodeSettings } from './ruletable.js';
import { Store } from './state.js';

const T0 = Date.parse('2026-12-10T14:00:00Z');
const SETTINGS: NodeSettings = { installation: 'laptop', surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }], operatorControls: true };
const REGISTRY: ProjectsRegistry = {
  projects: [{ slug: 'shop', repos: ['Bluefin/shop'], sources: { mail: {} } as never, mcp: [{ name: 'monitoring', url: 'https://observe.example/mcp' }] }],
};
const SAM_THREAD = 'thread:1733832000.1234';

/** `laptop` with RULES=1: its files, its authority (on the clock of 14:00), the bot's side of a request (unstarted) and the command's io. */
function installation() {
  const dir = mkdtempSync(join(tmpdir(), 'aven-rulescli-'));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({
    projects: {},
    operators: [{ user: 'U0OWEN', by: 'U0OWEN', at: '2026-12-01T10:00:00.000Z' }],
    chats: { [SAM_THREAD]: { threadTs: SAM_THREAD, slug: 'shop', owner: 'slack:U0SAM', updatedAt: '2026-12-10T13:00:00.000Z' } },
  }));
  const env = { AVEN_DIR: dir, RULES: '1' };
  const store = new Store(join(dir, 'state.json'));
  const rules = rulesAtBoot(true, store, SETTINGS, env)!;
  const clock = () => T0;
  const authority = createAuthority({ settings: SETTINGS, registry: () => REGISTRY, state: store, journal: rules.journal, record: rules.record, clock, tz: 'UTC' });
  const handler = (body: unknown) => handleRulesRequest(body, authority, { tz: 'UTC', clock });
  let out = '';
  let err = '';
  let status: number | undefined;
  const io: RulesIo = { env, out: (s) => void (out += s), err: (s) => void (err += s), exit: (s) => void (status = s) };
  const read = (path: string): string[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []);
  return {
    dir, env, authority, handler, io, clock,
    out: () => out,
    err: () => err,
    status: () => status,
    reset: () => void ((out = ''), (err = ''), (status = undefined)),
    journal: () => read(join(dir, 'rules.jsonl')).map((l) => JSON.parse(l) as { op: string; rule: Record<string, unknown> }),
    records: (): RecordLine[] => {
      const d = join(dir, 'record');
      return existsSync(d) ? readdirSync(d).flatMap((f) => read(join(d, f)).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
  };
}

/** One run of the program, as one `aven …` is. */
function aven(io: RulesIo, ...args: string[]): Promise<unknown> {
  const program = new Command().exitOverride();
  registerRulesCommands(program, io);
  assert.deepEqual(program.commands.map((c) => c.name()), ['allow', 'revoke', 'rules']);
  return program.parseAsync(args, { from: 'user' });
}

test('answered: `aven allow` leaves a request, the bot keeps the rule as the command line\'s, and the command prints the answer and exits 0', async () => {
  const i = installation();
  const bot = serve(i.handler, i.env);
  try {
    await aven(i.io, 'allow', 'slack:U0MIRA', 'watch', `session:${SAM_THREAD}`, 'for', '2h');
  } finally {
    bot.stop();
  }
  assert.equal(i.status(), undefined, i.err());
  assert.equal(i.out(), 'Kept: `slack:U0MIRA watch session:thread:1733832000.1234 until 16:00`, allowed by cli.\nA chat person is covered on this node only, never by an ask from another node that names them.\n');
  assert.deepEqual(i.journal().map((l) => [l.op, l.rule.by, l.rule.until]), [['allow', 'cli', T0 + 2 * 3_600_000]]);
  assert.deepEqual(i.records().map((l) => [l.via, l.person, l.act, l.on, l.answer]), [['cli', 'cli', 'change', `session:${SAM_THREAD}`, 'done']]);
  assert.deepEqual(readdirSync(join(i.dir, 'control')), [], 'nothing left behind');
});

test('a refusal is printed on standard error with its reason, and the command exits 1; `rules` prints the bot\'s table', async () => {
  const i = installation();
  const bot = serve(i.handler, i.env);
  try {
    await aven(i.io, 'revoke', 'project:shop', 'call', 'tool:monitoring');
    assert.equal(i.status(), 1);
    assert.equal(i.err(), 'Refused: `tool:monitoring` is an MCP entry the sandbox calls directly, past the bot: only taking the entry out of the project narrows it.\n');
    assert.equal(i.out(), '');
    i.reset();
    // Scenario: A name nobody proved — laptop never counted a `buildbox` (no link: only laptop itself is proved)
    await aven(i.io, 'allow', 'session:buildbox/routine:r1', 'call', 'tool:notes');
    assert.equal(i.status(), 1);
    assert.equal(i.err(), 'Refused: `buildbox` has not proved itself here: a rule names another node only once that node has.\n');
    i.reset();
    await aven(i.io, 'allow', 'slack:U0MIRA', 'use', 'tool:sources');
    assert.equal(i.status(), 1);
    assert.equal(i.err(), '`use` is no verb: call, see, change, open, watch, write or approve. Usage: `aven allow <who> <verb> <what> [for <n>m|<n>h | until <time>]`\n');
    i.reset();
    await aven(i.io, 'rules');
    assert.equal(i.status(), undefined, i.err());
    assert.match(i.out(), /^Rules that reach node\nOwners: the node's operators\n/);
    i.reset();
    await aven(i.io, 'rules', 'project:shop');
    assert.match(i.out(), /^Rules that reach project:shop\n[\s\S]*• project:shop call tool:sources — registry: sources block of shop\n/);
  } finally {
    bot.stop();
  }
  assert.deepEqual(i.journal(), []);
});

test('Scenario: Chat and command line agree — Owen\'s `/aven allow @Mira watch …` and the machine\'s `aven allow slack:U0MIRA watch …` are one rule, each journal line naming its asker, and a refusal reads the same', async () => {
  const i = installation();
  const chat = (text: string) => chatRules('allow', text, { user: 'U0OWEN', tenant: 'T0BLUEFIN', home: 'T0BLUEFIN' }, { authority: i.authority, surface: 'slack', clock: i.clock }, { tz: 'UTC', cmd: '/aven' });
  assert.ok(chat(`<@U0MIRA> watch session:${SAM_THREAD}`).ok);
  const bot = serve(i.handler, i.env);
  try {
    assert.equal(await runRules('allow', `slack:U0MIRA watch session:${SAM_THREAD}`, i.io), 0);
    assert.equal(await runRules('allow', `session:${SAM_THREAD} call tool:sources for 6h`, i.io), 1);
  } finally {
    bot.stop();
  }
  const [a, b] = i.journal().map((l) => l.rule);
  assert.deepEqual({ ...a, by: '' }, { ...b, by: '' }, 'the same rule');
  assert.deepEqual([a!.by, b!.by], ['slack:U0OWEN', 'cli']);
  assert.equal(i.err(), `${chat(`session:${SAM_THREAD} call tool:sources for 6h`).text}\n`);
  assert.equal(i.err(), 'Refused: a rule for one session ends within 4 hours.\n');
});

test(`Scenario: The bot is down — after five seconds the command withdraws its request, says the bot is not running, exits 2, and nothing is written then or later`, async () => {
  const i = installation();
  const started = Date.now();
  assert.equal(await runRules('allow', `slack:U0MIRA watch session:${SAM_THREAD}`, i.io), 2);
  assert.ok(Date.now() - started >= 5_000, 'it waited the five seconds');
  assert.equal(i.err(), 'the bot is not running: nothing was written\n');
  assert.deepEqual(readdirSync(askDir(i.env)), [], 'the request withdrawn');
  // A bot that starts afterwards finds nothing to act on.
  assert.deepEqual(await serveAsks(askDir(i.env), i.handler), []);
  assert.equal(existsSync(join(i.dir, 'rules.jsonl')), false);
  assert.equal(existsSync(join(i.dir, 'record')), false);
});

test('the bot\'s side: anything not a rules request is answered so and asks nothing; `rules` without a thing is the node\'s, asked as the command line', () => {
  const i = installation();
  for (const body of [null, {}, { op: 'change', verb: 'allow', text: 'x' }, { op: RULES_OP, verb: 'grant', text: '' }, { op: RULES_OP, verb: 'allow' }]) {
    const a = handleRulesRequest(body, i.authority);
    assert.equal(a.ok, false, JSON.stringify(body));
    assert.match(a.text, /^not a rules request/);
  }
  assert.deepEqual(i.records(), []);
  assert.match(handleRulesRequest({ op: RULES_OP, verb: 'rules', text: '' }, i.authority).text, /^Rules that reach node\n/);
  assert.deepEqual(i.records().map((l) => [l.via, l.person, l.act, l.on, l.answer]), [['cli', 'cli', 'see', 'node', 'done']]);
});

test('the bot\'s side asks as the command line whatever the request says of its asker: a body naming Sam, his speaker and another node keeps the rule as `cli`\'s, from this node', () => {
  const i = installation();
  const body = { op: RULES_OP, verb: 'allow', text: `slack:U0MIRA watch session:${SAM_THREAD}`, person: 'slack:U0SAM', speaker: 'slack:U0SAM', from: 'server', via: 'chat' };
  assert.equal(handleRulesRequest(body, i.authority, { tz: 'UTC', clock: i.clock }).ok, true);
  assert.deepEqual(i.journal().map((l) => [l.op, l.rule.by]), [['allow', 'cli']]);
  assert.deepEqual(i.records().map((l) => [l.via, l.from, l.person, l.speaker, l.answer]), [['cli', 'laptop', 'cli', 'cli', 'done']]);
});

test('Scenario: Flag off — without RULES=1 there is no `allow`, `revoke` or `rules` command, and nothing is created in the installation directory', () => {
  const i = installation();
  const before = readdirSync(i.dir).sort();
  for (const env of [{ AVEN_DIR: i.dir }, { AVEN_DIR: i.dir, RULES: '0' }, { AVEN_DIR: i.dir, RULES: 'true' }]) {
    const program = new Command();
    registerRulesCommands(program, { ...i.io, env });
    assert.deepEqual(program.commands.map((c) => c.name()), [], JSON.stringify(env));
  }
  assert.deepEqual(readdirSync(i.dir).sort(), before);
});
