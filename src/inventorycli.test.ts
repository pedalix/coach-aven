// `orch inventory` against scratch installation directories (OpenSpec agent-inventory, tasks 2.1–2.3, 3.3): the command as
// the CLI registers it, in-process with its I/O captured, and through src/cli.ts in a child process as an operator
// runs it — the installation's .env loaded at import, the status the shell sees, every file write, connection and
// process start the child attempted (src/fixtures/inventory/trace-io.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Command } from 'commander';
import { configFingerprint } from './inventory.js';
import { inventorySettings, registerInventoryCommand, secretIsSet } from './inventorycli.js';
import { loadProjects } from './projects.js';
import { PACKAGE_ROOT } from './paths.js';

const NOW = new Date('2026-12-10T09:00:00Z');
const MARKER = 'ZZMARKERZZ';

/** A scratch installation directory holding exactly these files. */
function installation(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'inventory-install-'));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

/** Every file under `dir`, path → bytes. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files[relative(dir, p)] = readFileSync(p).toString('base64');
    }
  };
  walk(dir);
  return files;
}

const TRACE = pathToFileURL(join(PACKAGE_ROOT, 'src/fixtures/inventory/trace-io.mjs')).href;

/** `node <entry> <args>` as the image's entrypoint runs it — tsx, no NODE_TEST_CONTEXT, so config.ts loads `dir`'s
 *  .env at import — under the trace preload: the output, the exit status and what the child attempted. */
function traced(dir: string, entry: string, args: string[]): { stdout: string; stderr: string; status: number | null; attempts: string[] } {
  const r = spawnSync(process.execPath, ['--import', TRACE, '--import', 'tsx', entry, ...args], { cwd: PACKAGE_ROOT, env: { PATH: process.env.PATH, HOME: dir, AVEN_DIR: dir }, encoding: 'utf8', timeout: 60_000 });
  const at = r.stderr.lastIndexOf('\ntrace-io ');
  assert.ok(at >= 0, `no trace record on standard error: ${r.stderr}`);
  return { stdout: r.stdout, stderr: r.stderr.slice(0, at), status: r.status, attempts: JSON.parse(r.stderr.slice(at + '\ntrace-io '.length)) as string[] };
}

/** `orch <args>` in the installation directory `dir`, through src/cli.ts. */
const cli = (dir: string, ...args: string[]) => traced(dir, join(PACKAGE_ROOT, 'src/cli.ts'), args);

// The spec's two projects: shop with a gateway entry behind a header, booking with none.
const REGISTRY = JSON.stringify({
  projects: [
    { slug: 'shop', repos: ['Harbor/shop'], mcp: [{ name: 'gw', url: 'https://gateway.example/gw/shop/mcp', headers: { Authorization: 'Bearer ${GATEWAY_KEY_SHOP}' } }] },
    { slug: 'booking', repos: ['Harbor/booking'] },
  ],
});

/** `orch <argv>` through the command as registered, with its standard output, standard error and exit status. */
async function orch(argv: string[], env: Record<string, string | undefined>, now = NOW): Promise<{ stdout: string; stderr: string; status: number }> {
  const out: string[] = [];
  const err: string[] = [];
  let status = 0;
  const program = new Command().exitOverride();
  registerInventoryCommand(program, { env, out: (s) => out.push(s), err: (s) => err.push(s), exit: (s) => (status = s), now: () => now });
  await program.parseAsync(argv, { from: 'user' });
  return { stdout: out.join(''), stderr: err.join(''), status };
}

test('Scenario: The bot is stopped — `orch inventory` and `orch inventory shop --json` in an installation directory, through src/cli.ts, print the inventory and exit 0', () => {
  const dir = installation({ 'projects.config.json': REGISTRY, '.env': `GATEWAY_KEY_SHOP=${MARKER}\nINSTALLATION_ID=harbor\n` });
  // No NODE_TEST_CONTEXT: the CLI loads the installation's .env as it does for an operator.
  const table = cli(dir, 'inventory');
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /^Inventory of harbor at .* — 2 projects, 1 MCP entry, 0 unset references, 0 active grants\n\nshop\n/);
  assert.match(table.stdout, /header Authorization: GATEWAY_KEY_SHOP \(set\)/, "the reference is checked against the installation's .env");
  const json = cli(dir, 'inventory', 'shop', '--json');
  assert.equal(json.status, 0, json.stderr);
  const doc = JSON.parse(json.stdout) as { schema: number; installation: string; projects: { slug: string }[] };
  assert.equal(doc.schema, 1);
  assert.equal(doc.installation, 'harbor');
  assert.deepEqual(doc.projects.map((p) => p.slug), ['shop']);
  for (const r of [table, json]) {
    assert.ok(!r.stdout.includes(MARKER) && !r.stderr.includes(MARKER), 'no value of the environment');
    assert.deepEqual(r.attempts, [], 'no file written, no connection, no process started');
  }
});

test('Scenario: An unknown slug — standard output is empty, standard error names shop and booking, the status is 2', async () => {
  const dir = installation({ 'projects.config.json': REGISTRY });
  const r = await orch(['inventory', 'shpo'], { AVEN_DIR: dir });
  assert.equal(r.stdout, '');
  assert.equal(r.status, 2);
  assert.equal(r.stderr, `no project "shpo" in ${join(dir, 'projects.config.json')} — its projects: shop, booking\n`);
  assert.equal((await orch(['inventory', 'booking'], { AVEN_DIR: dir })).status, 0);
  // The status the operator's shell sees: through src/cli.ts, where the action sets process.exitCode under commander.
  const real = cli(dir, 'inventory', 'shpo');
  assert.deepEqual({ stdout: real.stdout, stderr: real.stderr, status: real.status }, { stdout: '', stderr: r.stderr, status: 2 });
});

test('Scenario: A malformed registry — the registry\'s own message on standard error, standard output empty, a status that is not 0', async () => {
  const dir = installation({ 'projects.config.json': JSON.stringify({ projects: [{ slug: 'shop', repos: [] }] }) });
  const path = join(dir, 'projects.config.json');
  const want = (() => {
    try {
      loadProjects(path, {});
      return '';
    } catch (e) {
      return (e as Error).message; // what the bot's start stops with
    }
  })();
  assert.match(want, /each project needs a "slug" and at least one repo/);
  const r = await orch(['inventory', '--json'], { AVEN_DIR: dir });
  assert.deepEqual(r, { stdout: '', stderr: `${want}\n`, status: 1 });
  const real = cli(dir, 'inventory', '--json'); // as the operator's shell sees it
  assert.deepEqual({ stdout: real.stdout, stderr: real.stderr, status: real.status }, { stdout: '', stderr: `${want}\n`, status: 1 });
  // No registry at all: the same path, the same words as the bot.
  const none = await orch(['inventory'], { AVEN_DIR: installation({}) });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /^Project registry not found at /);
});

// Task 2.2: the command reads and prints, nothing else — every file stays as it was, and no connection is opened.
// A gateway route (a token could be minted), a retired `dispatch` block and legacy dispatch records: the loaders log
// about both (on standard output, as the bot does), and the state's clean-up happens in memory only — never a save
// from a read-only command.
const WATCHED = {
  'projects.config.json': JSON.stringify({ projects: [{ slug: 'shop', repos: ['Harbor/shop'], dispatch: { enabled: true }, mcp: [{ name: 'tracker', url: 'https://gateway.example/gw/shop/mcp', auth: 'gateway-m2m', oauth: { tokenUrl: 'https://login.harbor.example/oauth2/token', scope: 'gateway/shop' } }] }] }),
  'projects.d/shop.md': 'You work on the Harbor shop.\n',
  'state.json': JSON.stringify({ projects: {}, proposals: { p1: {} }, grants: { 'shop:workflows': { slug: 'shop', capability: 'workflows', at: '2026-12-10T08:50:00.000Z', until: '2026-12-10T09:20:00.000Z', by: 'U0OWEN', channel: 'C1' } } }),
};

test('Scenario: Nothing is written — every file of the installation directory is byte-identical, and no network connection is opened', async (t) => {
  const dir = installation({ ...WATCHED, '.env': 'GATEWAY_OAUTH_ID=x\nGATEWAY_OAUTH_SECRET=y\n' });
  const before = snapshot(dir);
  const attempts: string[] = [];
  t.mock.method(globalThis, 'fetch', (input: unknown) => {
    attempts.push(`fetch ${String(input)}`);
    throw new Error('no network in this test');
  });
  t.mock.method(net.Socket.prototype, 'connect', function (this: net.Socket) {
    attempts.push('socket');
    throw new Error('no network in this test');
  });
  const env = { AVEN_DIR: dir, GATEWAY_OAUTH_ID: 'x', GATEWAY_OAUTH_SECRET: 'y' };
  const table = await orch(['inventory'], env);
  const json = await orch(['inventory', 'shop', '--json'], env);
  assert.equal(table.status, 0, table.stderr);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(attempts, [], 'no fetch, no socket: no token minted, no server asked');
  // The control: the stubs are live, so a connection would have been seen.
  assert.throws(() => void fetch('https://login.harbor.example/oauth2/token'));
  assert.throws(() => net.connect(443, '127.0.0.1'));
  assert.deepEqual(attempts, ['fetch https://login.harbor.example/oauth2/token', 'socket']);
  assert.deepEqual(snapshot(dir), before, 'no file changed, none added');
  // The loaders' log lines went to standard error: standard output is the one document.
  assert.equal((JSON.parse(json.stdout) as { totals: { activeGrants: number } }).totals.activeGrants, 1);
  assert.match(json.stderr, /dispatch is retired/);
  assert.match(json.stderr, /dropping the retired dispatch records/);
  assert.match(table.stdout, /client pair GATEWAY_OAUTH_ID \+ GATEWAY_OAUTH_SECRET \(set, the installation's\)/);
});

// The same, as an operator runs it: everything src/cli.ts imports runs its top level, and the .env carries every
// setting whose code elsewhere writes or connects — Sentry, the link-mode web chat (loadConfig keeps its session secret
// in web-session.secret in this directory), the people's endpoint, a gateway client pair, operator controls.
test('Scenario: Nothing is written — through src/cli.ts with the .env loaded at import: no file write, connection or process start, the directory byte-identical', () => {
  const dir = installation({
    ...WATCHED,
    '.env': 'INSTALLATION_ID=harbor\nSENTRY_DSN=https://key@sentry.example/1\nWEB_AUTH=link\nAGENT_MCP_LISTEN=3417\nAGENT_MCP_TOKEN=t\nGATEWAY_OAUTH_ID=x\nGATEWAY_OAUTH_SECRET=y\nOPERATOR_CONTROLS=1\n',
  });
  const before = snapshot(dir);
  const table = cli(dir, 'inventory');
  const json = cli(dir, 'inventory', 'shop', '--json');
  for (const r of [table, json]) {
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.attempts, [], 'no file written, no connection, no process started');
  }
  assert.deepEqual(snapshot(dir), before, 'no file changed, none added — no web-session.secret');
  // The .env was in effect: the pair and the endpoint come from it alone.
  assert.match(table.stdout, /^Inventory of harbor at /);
  assert.match(table.stdout, /client pair GATEWAY_OAUTH_ID \+ GATEWAY_OAUTH_SECRET \(set, the installation's\)/);
  assert.equal((JSON.parse(json.stdout) as { installation: string }).installation, 'harbor');
  // The control: under the same preload and loader, a module's write, connection, process start and fetch are seen.
  const scratch = mkdtempSync(join(tmpdir(), 'inventory-trace-'));
  const written = join(scratch, 'written');
  writeFileSync(
    join(scratch, 'control.mts'),
    [
      "import { writeFileSync } from 'node:fs';",
      "import { connect } from 'node:net';",
      "import { execFileSync } from 'node:child_process';",
      `writeFileSync(${JSON.stringify(written)}, 'x');`,
      "try { connect(443, 'gateway.example'); } catch {}",
      "try { execFileSync('ssh', ['vm']); } catch {}",
      "await fetch('https://login.harbor.example/oauth2/token').catch(() => {});",
    ].join('\n'),
  );
  assert.deepEqual(traced(scratch, join(scratch, 'control.mts'), []).attempts, [
    `write writeFileSync ${written}`,
    'connect gateway.example:443',
    'execFileSync ssh',
    'fetch https://login.harbor.example/oauth2/token',
  ]);
});

// Task 3.3 through the command: the files of the installation directory against the load the bot recorded in its
// state.json — in force, then pending once a prompt file is edited; a prompt file that cannot be read fails the run.
test('the config part through the command: in force against the recorded load, pending after a prompt edit, status 1 for a prompt file it cannot read', async () => {
  const dir = installation({ 'projects.config.json': REGISTRY, 'projects.d/shop.md': 'You work on the Harbor shop.\n' });
  const fingerprint = configFingerprint(join(dir, 'projects.config.json'));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, configLoaded: { fingerprint, at: '2026-12-10T08:00:00.000Z', by: 'U0OWEN' } }));
  const doc = async () => {
    const r = await orch(['inventory', '--json'], { AVEN_DIR: dir });
    assert.equal(r.status, 0, r.stderr);
    return (JSON.parse(r.stdout) as { config: { status: string; diskFingerprint: string; loaded: unknown } }).config;
  };
  assert.deepEqual(await doc(), { status: 'in-force', diskFingerprint: fingerprint, loaded: { fingerprint, at: '2026-12-10T08:00:00.000Z', by: 'U0OWEN' } });
  const table = await orch(['inventory'], { AVEN_DIR: dir });
  assert.match(table.stdout, /\nConfig: in force — the files on disk are those the bot loaded at a reload by U0OWEN, 2026-12-10 08:00 UTC\nNot covered:/);
  writeFileSync(join(dir, 'projects.d/shop.md'), 'You work on the Harbor shop. Be brief.\n');
  assert.equal((await doc()).status, 'pending');
  if (process.getuid?.() === 0) return; // root reads a file whatever its mode
  const locked = join(dir, 'projects.d/caldora.md'); // a slug the registry does not list: the load never reads it
  writeFileSync(locked, 'Not a project here.\n');
  chmodSync(locked, 0o000);
  const r = await orch(['inventory'], { AVEN_DIR: dir });
  assert.deepEqual({ stdout: r.stdout, status: r.status }, { stdout: '', status: 1 });
  assert.match(r.stderr, /^EACCES: permission denied, open '.*caldora\.md'\n$/);
});

test('the command names `propose_change` on `host` exactly where the bot may write its configuration: CONFIG_WRITES=1 with RULES=1, the registry inside the installation directory', async () => {
  const dir = installation({ 'projects.config.json': REGISTRY });
  const served = async (env: Record<string, string>) => {
    const r = await orch(['inventory', '--json'], { AVEN_DIR: dir, ...env });
    assert.equal(r.status, 0, r.stderr);
    return (JSON.parse(r.stdout) as { projects: { served: { server: string; proposes?: true }[] }[] }).projects.map((p) => p.served[0]!.proposes === true);
  };
  assert.ok((await served({ CONFIG_WRITES: '1', RULES: '1' })).every(Boolean));
  for (const off of [{}, { CONFIG_WRITES: '1' }, { RULES: '1' }] as Record<string, string>[]) assert.ok((await served(off)).every((x) => !x), JSON.stringify(off));
  assert.match((await orch(['inventory'], { AVEN_DIR: dir, CONFIG_WRITES: '1', RULES: '1' })).stdout, /host — brain_history; propose_change/);
  assert.doesNotMatch((await orch(['inventory'], { AVEN_DIR: dir })).stdout, /propose_change/);
});

test('inventorySettings — names and switches from the environment, never a credential', () => {
  assert.deepEqual(inventorySettings({}), { operatorControls: false, homeTenants: [], configuredOperators: [], slack: false, endpoint: false });
  const s = inventorySettings({
    INSTALLATION_ID: ' harbor ',
    OPERATOR_CONTROLS: '1',
    CLAUDE_MODEL: 'claude-opus-5-5',
    CLAUDE_CLI_VERSION: '2.1.314',
    SLACK_APP_TOKEN: 'xapp-1',
    SLACK_HOME_TEAM_ID: 'T0HARBOR',
    TEAMS_TENANT_ID: 'tenant-harbor',
    TEAMS_OPERATORS: '29:owen, 29:mira',
    WEB_AUTH: 'link',
    WEB_OPERATORS: 'owen@harbor.example',
    AGENT_MCP_LISTEN: '3417',
    AGENT_MCP_TOKEN: MARKER,
  });
  assert.deepEqual(s, {
    installation: 'harbor',
    operatorControls: true,
    claudeModel: 'claude-opus-5-5',
    cliVersion: '2.1.314',
    homeTenants: ['T0HARBOR', 'tenant-harbor', 'local'],
    configuredOperators: ['29:owen', '29:mira', 'owen@harbor.example', 'local'],
    slack: true,
    endpoint: true,
  });
  assert.ok(!JSON.stringify(s).includes(MARKER));
  assert.equal(inventorySettings({ AGENT_MCP_LISTEN: '3417' }).endpoint, false, 'one of the two settings opens nothing');
  // A web configuration the bot would refuse names nothing here, and stops nothing.
  assert.deepEqual(inventorySettings({ WEB_AUTH: 'oidc', WEB_OPERATORS: 'owen@harbor.example' }).configuredOperators, []);
  assert.deepEqual(inventorySettings({ WEB_AUTH: 'oidc', WEB_OIDC_ISSUER: 'https://login.harbor.example', WEB_OIDC_CLIENT_ID: 'c', WEB_OIDC_CLIENT_SECRET: 's', WEB_BASE_URL: 'https://chat.harbor.example', WEB_SESSION_SECRET: 'x'.repeat(32) }).homeTenants, ['login.harbor.example']);
});

// Task 2.3: docs/runtime-config.md → Inventory is an example that runs — its registry and .env in a scratch installation
// directory, its two commands as written, their output as printed there.
test('docs: the documented commands run as written in a scratch installation directory and print what the page shows', async () => {
  const page = readFileSync(new URL('../docs/runtime-config.md', import.meta.url), 'utf8');
  const section = page.split('\n## Inventory (`orch inventory`)\n')[1]!.split('\n## ')[0]!;
  const blocks = [...section.matchAll(/```(\w+)\n([\s\S]*?)```/g)].map((m) => ({ lang: m[1]!, body: m[2]! }));
  assert.deepEqual(blocks.map((b) => b.lang), ['json', 'sh', 'sh', 'text', 'sh', 'json']);
  const [registry, dotenv, cmd1, out1, cmd2, out2] = blocks as [typeof blocks[0], typeof blocks[0], typeof blocks[0], typeof blocks[0], typeof blocks[0], typeof blocks[0]];
  const dir = installation({ 'projects.config.json': registry.body, '.env': dotenv.body });
  const env: Record<string, string> = { AVEN_DIR: dir };
  for (const line of dotenv.body.split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) env[m[1]!] = m[2]!;
  }
  const argv = (cmd: string) => cmd.trim().replace(/^orch /, '').split(/\s+/);
  const table = await orch(argv(cmd1.body), env);
  assert.equal(table.status, 0, table.stderr);
  assert.equal(table.stdout, out1.body, 'the table on the page is what the command prints');
  const json = await orch(argv(cmd2.body), env);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), JSON.parse(out2.body), 'the document on the page is what the command prints');
});

// chat-write-path 5.4 through the command: a node's tool's `${secret:NAME}` counts as set when `secrets/<tool>/<NAME>`
// has a value by the bot's own rule (`secretIsSet` over secrets.ts `secretValue`, what a call reads): an empty file,
// one of white space alone and one the process cannot read have none. Neither a file's value nor an environment value
// reaches either form, for the whole picture or one project's.
test('a tool\'s secret through the command — a name in secrets/<tool>/ with a value counts as set; no file, an empty, a blank or an unreadable one as not set; and no value appears', async () => {
  const dir = installation({
    'projects.config.json': JSON.stringify({
      tools: [
        {
          name: 'tracker',
          url: 'https://tracker.example/mcp',
          headers: { Authorization: 'Bearer ${secret:TOKEN}', 'X-Team': '${secret:TEAM}', 'X-Key': '${TRACKER_KEY}', 'X-Empty': '${secret:EMPTY}', 'X-Blank': '${secret:WS}', 'X-Locked': '${secret:LOCKED}' },
        },
      ],
      projects: [{ slug: 'shop', repos: ['Harbor/shop'], tools: ['tracker'] }],
    }),
    'secrets/tracker/TOKEN': `${MARKER}\n`,
    'secrets/tracker/EMPTY': '', // `aven secret set` refuses an empty value: a call reads none
    'secrets/tracker/WS': ' \n', // white space at its ends is not part of a value: none
    'secrets/tracker/LOCKED': `${MARKER}\n`,
    'secrets/notes/TEAM': `${MARKER}\n`, // another tool's secret of that name: not tracker's
  });
  chmodSync(join(dir, 'secrets/tracker/LOCKED'), 0o000); // a call fails on it ("its secrets could not be read")
  const locked = process.getuid?.() !== 0; // root reads a file whatever its mode — and so would the bot run as root
  mkdirSync(join(dir, 'secrets/tracker/OLD')); // a directory, not a value
  const env = { AVEN_DIR: dir, RULES: '1', TRACKER_KEY: MARKER };
  const table = await orch(['inventory'], env);
  const json = await orch(['inventory', '--json'], env);
  const one = await orch(['inventory', 'shop'], env);
  const oneJson = await orch(['inventory', 'shop', '--json'], env);
  for (const r of [table, json, one, oneJson]) {
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(MARKER) && !r.stderr.includes(MARKER), 'no value of a secret file or of the environment');
  }
  const doc = JSON.parse(json.stdout) as { tools: { headers: unknown }[] };
  assert.deepEqual(doc.tools[0]!.headers, [
    { key: 'Authorization', refs: [{ name: 'TOKEN', set: true, secret: true }] },
    { key: 'X-Team', refs: [{ name: 'TEAM', set: false, secret: true }] },
    { key: 'X-Key', refs: [{ name: 'TRACKER_KEY', set: true }] },
    { key: 'X-Empty', refs: [{ name: 'EMPTY', set: false, secret: true }] },
    { key: 'X-Blank', refs: [{ name: 'WS', set: false, secret: true }] },
    { key: 'X-Locked', refs: [{ name: 'LOCKED', set: !locked, secret: true }] },
  ]);
  assert.deepEqual((JSON.parse(oneJson.stdout) as typeof doc).tools, doc.tools, "one project's view shows the node's tools the same way");
  const unset = (name: string) => new RegExp(`: secret ${name} \\(UNSET — calls fail until aven secret set tracker ${name} is run on this machine\\)\\n`);
  for (const r of [table, one]) {
    assert.match(r.stdout, /header Authorization: secret TOKEN \(set\)\n/);
    for (const name of ['TEAM', 'EMPTY', 'WS', ...(locked ? ['LOCKED'] : [])]) assert.match(r.stdout, unset(name));
  }
  const isSet = secretIsSet({ AVEN_DIR: dir });
  assert.deepEqual(
    [isSet('tracker', 'TOKEN'), isSet('tracker', 'TEAM'), isSet('notes', 'TEAM'), isSet('tracker', 'OLD'), isSet('deploys', 'TOKEN'), isSet('tracker', 'EMPTY'), isSet('tracker', 'WS'), isSet('tracker', 'LOCKED')],
    [true, false, true, false, false, false, false, !locked],
  );
  assert.equal(secretIsSet({ AVEN_DIR: installation({}) })('tracker', 'TOKEN'), false, 'no secrets directory at all');
});
