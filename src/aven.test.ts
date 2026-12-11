// `aven` (OpenSpec `node-login`, tasks 1.1 to 1.5 and 6.4): the second name of the command line, `aven start`, the
// requests a command leaves for the running bot, and `aven login`, `logout` and `status` over block 2 (src/org/node.ts).
//
// Every machine is a fresh installation directory. The providers are fake ones (src/fixtures/org/fakeprovider.ts):
// real HTTPS servers on loopback ports, which only this test's `fetch` trusts; the person's browser is the provider's
// `browse`, which lands on the node's loopback listener (a free port here, the fixed one in production). The hub's
// directory is a function in this file, and so is the hub a fresh machine claims its name at: nothing reaches any
// network but loopback, no browser opens, and every listener closes.
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Command } from 'commander';
import { parse } from 'dotenv';
import { CONTEXTS_OP, handleContextsRequest, programName, registerAvenCommands, type AvenDeps } from './avencli.js';
import { registerChangeCommands } from './changescli.js';
import { NOT_RUNNING, request, serve, serveAsks, type Answered } from './control.js';
import { startFakeProvider, type FakeIdp } from './fixtures/org/fakeprovider.js';
import type { HubSocket } from './messaging/hubclient.js';
import { KEY_FILE } from './messaging/join.js';
import { verifyChallenge, type KeyFile } from './messaging/seal.js';
import { orgId, type OrgEntry } from './org/entry.js';
import { loopback, NOTICE_BEFORE_MS, orgsPath, readContexts, SIGNIN_WAIT_MS, signInsOf, signinsDir, type Context } from './org/node.js';
import { commitment } from './org/proof.js';
import { registerRulesCommands } from './rulescli.js';

const OWEN = 'owen@bluefin.example';
const MIRA = 'mira@bluefin.example';
const HUB = 'wss://hub.example';
const SRC = new URL('.', import.meta.url).pathname;

const scratch = mkdtempSync(pathJoin(tmpdir(), 'aven-cli-'));
let serial = 0;
const fresh = (name: string): string => {
  const dir = pathJoin(scratch, `${name}-${++serial}`);
  mkdirSync(dir);
  return dir;
};

// ── the world: two providers, a directory, a hub ────────────────────────────────────────────────

let bluefin: FakeIdp;
let harbor: FakeIdp;
const directory = { entries: new Map<string, OrgEntry>(), asked: [] as string[] };

const fetchAll: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === 'https://hub.example') {
    directory.asked.push(url.pathname);
    const e = directory.entries.get(url.pathname.replace(/^\/orgs\//, ''));
    return e ? Response.json(e) : new Response('{"error": "no such organisation"}', { status: 404 });
  }
  const p = [bluefin, harbor].find((x) => new URL(x.issuer).origin === url.origin);
  if (!p) throw new TypeError(`no network in this test: ${url.origin}`);
  return p.fetch(input, init);
};

/**
 * The hub a fresh machine claims its name at: open registration, one key per name, the real challenge signature; or,
 * with `refusing` set, a hub that refuses every claim so (`closed`: closed registration; `reserved`: the name is
 * reserved there for other keys).
 */
const hub = { names: new Map<string, string>(), dialled: [] as string[], refusing: undefined as 'closed' | 'reserved' | undefined };
function hubSocket(url: string): HubSocket {
  hub.dialled.push(url);
  const u = new URL(url);
  const l: Record<string, ((ev: { data?: unknown; code?: number; reason?: string }) => void)[]> = {};
  const fire = (type: string, ev: { data?: unknown; code?: number; reason?: string }): void => void setImmediate(() => l[type]?.forEach((fn) => fn(ev)));
  fire('message', { data: JSON.stringify({ t: 'challenge', nonce: 'n', now: new Date().toISOString() }) });
  return {
    addEventListener: (type, fn) => void (l[type] ??= []).push(fn),
    close: () => {},
    send: (data) => {
      const f = JSON.parse(data) as { name: string; key: string; sig: string };
      assert.ok(verifyChallenge(u.host, f.name, 'n', f.sig, f.key));
      if (hub.refusing) return fire('close', { code: 4003, reason: hub.refusing });
      if (hub.names.has(f.name) && hub.names.get(f.name) !== f.key) return fire('close', { code: 4003, reason: 'name taken' });
      hub.names.set(f.name, f.key);
      fire('message', { data: JSON.stringify({ t: 'hello', now: new Date().toISOString(), online: [], removed: [] }) });
    },
  };
}

before(async () => {
  bluefin = await startFakeProvider({ name: 'bluefin', issuerPath: '/bluefin', people: [{ email: OWEN, groups: ['staff', 'operators'] }, { email: MIRA, groups: ['staff'] }] });
  harbor = await startFakeProvider({ name: 'harbor', issuerPath: '/harbor', people: [{ email: 'owen@harbor.example', groups: ['operators'] }] });
});
after(async () => {
  await Promise.all([bluefin.close(), harbor.close()]);
  rmSync(scratch, { recursive: true, force: true });
});
beforeEach(() => {
  bluefin.signInAs(OWEN);
  directory.entries = new Map([['bluefin', bluefin.entry], ['harbor', harbor.entry]]);
  directory.asked = [];
  hub.names = new Map();
  hub.dialled = [];
  hub.refusing = undefined;
});

// ── a machine and its command line ──────────────────────────────────────────────────────────────

/** The environment the command line has: the process's, with the installation's `.env` loaded, as config.ts does. */
function envOf(dir: string, base: Record<string, string> = { RULES: '1' }): Record<string, string> {
  const dotenv = existsSync(pathJoin(dir, '.env')) ? parse(readFileSync(pathJoin(dir, '.env'), 'utf8')) : {};
  return { ...dotenv, ...base, AVEN_DIR: dir };
}

const noBot = async (): Promise<Answered> => ({ ok: false, why: NOT_RUNNING });

interface Run {
  status: number;
  out: string;
  err: string;
  started: string[];
  opened: URL[];
  logs: string[];
}

/** One `aven …` on the machine at `dir`, as one process is: a fresh program each time. */
async function aven(dir: string, args: string[], o: Partial<AvenDeps> & { base?: Record<string, string>; answer?: boolean; onConfirm?: () => void; onOpen?: () => void } = {}): Promise<Run> {
  const run: Run = { status: 0, out: '', err: '', started: [], opened: [], logs: [] };
  const program = new Command();
  program.name('aven').exitOverride().configureOutput({ writeOut: (s) => void (run.out += s), writeErr: (s) => void (run.err += s) });
  const { base, answer, onConfirm, onOpen, ...over } = o;
  registerAvenCommands(program, {
    env: envOf(dir, base),
    out: (s) => void (run.out += s),
    err: (s) => void (run.err += s),
    exit: (s) => void (run.status = s),
    start: async (driver) => void run.started.push(driver),
    confirm: async () => (onConfirm?.(), answer ?? true),
    open: (url) => {
      run.opened.push(url);
      onOpen?.();
      void bluefin.browse(url).catch(() => {});
    },
    redirect: loopback({ port: 0 }),
    fetch: fetchAll,
    socket: hubSocket,
    request: noBot,
    hostname: () => 'vm',
    log: { info: (m) => void run.logs.push(m), warn: (m) => void run.logs.push(m) },
    ...over,
  });
  await program.parseAsync(['node', 'aven', ...args]);
  return run;
}

/** An entry in a file of its own, as an organisation hands it out. */
function entryFile(entry: OrgEntry): string {
  const file = pathJoin(scratch, `entry-${entry.name}-${++serial}.json`);
  writeFileSync(file, JSON.stringify(entry));
  return file;
}
const mode = (path: string): number => statSync(path).mode & 0o777;
const held = async (dir: string): Promise<string[]> => (await readContexts({ dir, rules: true, log: { info() {}, warn() {} } })).map((c) => c.name);
/** What the node's files are, by path under its directory. */
const files = (dir: string): string[] => {
  const all: string[] = [];
  const walk = (d: string, rel: string): void => {
    for (const n of readdirSync(d)) {
      const p = pathJoin(d, n);
      if (statSync(p).isDirectory()) walk(p, `${rel}${n}/`);
      else all.push(`${rel}${n}`);
    }
  };
  walk(dir, '');
  return all.sort();
};

// ── 1.1 the name ────────────────────────────────────────────────────────────────────────────────

describe('`aven` is the command line under a second name (task 1.1)', () => {
  test('Scenario: An existing command — `aven routines list` prints what `orch routines list` prints there', () => {
    const inst = fresh('inst');
    writeFileSync(
      pathJoin(inst, 'state.json'),
      JSON.stringify({
        projects: {},
        routines: {
          r1: { id: 'r1', slug: 'caldora', channel: 'C0CALDORA', cron: '0 9 * * 1-5', tz: 'Europe/Zurich', spec: 'weekdays 9:00', prompt: "Summarise yesterday's merged pull requests", enabled: true, createdBy: 'U0OWEN', createdAt: '2026-12-01T09:00:00.000Z' },
        },
      }),
    );
    // The real program, run by each `bin` name as npm links it: a link named after the command to src/cli.ts.
    const bin = fresh('bin');
    const run = (name: string): string => {
      symlinkSync(pathJoin(SRC, 'cli.ts'), pathJoin(bin, name));
      return execFileSync(process.execPath, ['--import', 'tsx', pathJoin(bin, name), 'routines', 'list'], { cwd: pathJoin(SRC, '..'), env: { ...process.env, AVEN_DIR: inst }, encoding: 'utf8', timeout: 60_000 });
    };
    const viaAven = run('aven');
    assert.match(viaAven, /^r1\tcaldora\treport\ton \tweekdays 9:00 \(Europe\/Zurich\)\tC0CALDORA\tSummarise yesterday's merged pull requests\n$/);
    assert.equal(viaAven, run('orch'));
  });

  test('both `bin` names are the one program, and the program is named after the name it was run by', () => {
    const pkg = JSON.parse(readFileSync(pathJoin(SRC, '..', 'package.json'), 'utf8')) as { bin: Record<string, string> };
    assert.deepEqual(pkg.bin, { orch: './src/cli.ts', aven: './src/cli.ts' });
    assert.match(readFileSync(pathJoin(SRC, '..', 'Dockerfile'), 'utf8'), /\/usr\/local\/bin\/aven/, 'aven on the image\'s PATH');
    assert.equal(programName(['node', '/usr/local/lib/coach-aven/aven', 'status']), 'aven');
    assert.equal(programName(['node', '/srv/aven/node_modules/.bin/aven']), 'aven');
    assert.equal(programName(['node', '/srv/aven/node_modules/.bin/orch']), 'orch');
    assert.equal(programName(['node', '/app/src/cli.ts', 'web']), 'orch', 'the image\'s entrypoint and `npm run orch`');
    assert.equal(programName(['node']), 'orch');
    const program = new Command().name(programName(['node', '/usr/local/bin/aven']));
    registerAvenCommands(program, { start: async () => {} });
    assert.match(program.helpInformation(), /^Usage: aven /);
    assert.deepEqual(program.commands.map((c) => c.name()), ['start', 'login', 'logout', 'status']);
  });
});

// ── 1.2 start ───────────────────────────────────────────────────────────────────────────────────

describe('`aven start` (task 1.2)', () => {
  test('Scenario: Starting without a driver — the bare form starts the web chat, as `orch web` would; a named driver is `orch <driver>`', async () => {
    const vm = fresh('vm');
    assert.deepEqual((await aven(vm, ['start'])).started, ['web']);
    for (const d of ['slack', 'teams', 'web']) assert.deepEqual((await aven(vm, ['start', d])).started, [d]);
  });

  test('a driver this build does not have starts nothing and exits 2', async () => {
    const r = await aven(fresh('vm'), ['start', 'discord']);
    assert.deepEqual(r.started, []);
    assert.equal(r.status, 2);
    assert.equal(r.err, 'No chat driver "discord": this build has slack, teams, web.\n');
  });
});

// ── 1.3 the running bot ─────────────────────────────────────────────────────────────────────────

describe('a command that needs the running bot (task 1.3)', () => {
  // Every such command of the program, registered as src/cli.ts registers them, with what switches them on: the
  // rules' (rulescli.ts) and the changes' (changescli.ts). `login`, `logout` and `status` need no bot (D4).
  const env = (dir: string) => ({ AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1' });
  const COMMANDS: { args: string[]; body: unknown; refused: string }[] = [
    { args: ['allow', 'mira@bluefin.example', 'use', 'tool:grafana'], body: { op: 'rules', verb: 'allow', text: 'mira@bluefin.example use tool:grafana' }, refused: 'nothing was written' },
    { args: ['revoke', 'mira@bluefin.example', 'use', 'tool:grafana'], body: { op: 'rules', verb: 'revoke', text: 'mira@bluefin.example use tool:grafana' }, refused: 'nothing was written' },
    { args: ['rules'], body: { op: 'rules', verb: 'rules', text: '' }, refused: 'nothing was written' },
    { args: ['plug', 'tool:grafana', 'into', 'project:caldora'], body: { op: 'change', text: 'plug tool:grafana into project:caldora' }, refused: 'nothing was changed' },
    { args: ['unplug', 'tool:grafana', 'from', 'project:caldora'], body: { op: 'change', text: 'unplug tool:grafana from project:caldora' }, refused: 'nothing was changed' },
    { args: ['undo', 'project:caldora'], body: { op: 'change', text: 'undo project:caldora' }, refused: 'nothing was changed' },
  ];
  /** One `aven …` of those, as one process is: a fresh program each time. */
  async function asking(dir: string, args: string[]): Promise<{ status: number; out: string; err: string }> {
    const r = { status: 0, out: '', err: '' };
    const io = { env: env(dir), out: (s: string) => void (r.out += s), err: (s: string) => void (r.err += s), exit: (s: number) => void (r.status = s) };
    const program = new Command().name('aven').exitOverride();
    registerAvenCommands(program, { start: async () => {} });
    registerRulesCommands(program, io);
    registerChangeCommands(program, io);
    await program.parseAsync(['node', 'aven', ...args]);
    return r;
  }

  test('answered: each command leaves its request in `control/`, the running bot takes it, and its answer is printed', async () => {
    const dir = fresh('server');
    const bot = serve((body) => ({ ok: true, text: JSON.stringify(body) }), env(dir));
    try {
      const runs = await Promise.all(COMMANDS.map((c) => asking(dir, c.args)));
      runs.forEach((r, i) => assert.deepEqual(r, { status: 0, out: `${JSON.stringify(COMMANDS[i]!.body)}\n`, err: '' }, COMMANDS[i]!.args[0]));
    } finally {
      bot.stop();
    }
  });

  test('not taken: after five seconds each request is withdrawn, and each command says `the bot is not running` and exits 2', async () => {
    const dir = fresh('server');
    const at = Date.now();
    const runs = await Promise.all(COMMANDS.map((c) => asking(dir, c.args)));
    assert.ok(Date.now() - at >= 5_000);
    runs.forEach((r, i) => assert.deepEqual(r, { status: 2, out: '', err: `${NOT_RUNNING}: ${COMMANDS[i]!.refused}\n` }, COMMANDS[i]!.args[0]));
    assert.deepEqual(readdirSync(pathJoin(dir, 'control')), [], 'withdrawn: nothing is left for a later start of the bot');
  });

  test('a request past its deadline is removed at the bot\'s start, unanswered and not acted on', async () => {
    const dir = fresh('server');
    const control = pathJoin(dir, 'control');
    mkdirSync(control, { mode: 0o700 });
    chmodSync(control, 0o700);
    const left = Date.now() - 3 * 60_000; // left by a command that was stopped three minutes ago
    writeFileSync(pathJoin(control, 'ask-0123456789abcdef.json'), JSON.stringify({ id: '0123456789abcdef', takeBy: left + 5_000, deadline: left + 2 * 60_000, body: { op: 'ping' } }), { mode: 0o600 });
    const acted: unknown[] = [];
    assert.deepEqual(await serveAsks(control, (b) => void acted.push(b)), []);
    assert.deepEqual(acted, []);
    assert.deepEqual(readdirSync(control), []);
  });
});

// ── status, login, logout (tasks 1.5, 6.4) ──────────────────────────────────────────────────────

describe('`aven status` (task 1.5)', () => {
  test('Scenario: No organisation — `aven status` says so and exits with status 0', async () => {
    const vm = fresh('vm');
    const r = await aven(vm, ['status']);
    assert.equal(r.status, 0);
    assert.equal(r.out, 'hub: none — this node is listed on no hub\nThis node holds no organisation.\n');
    assert.deepEqual(files(vm), [], 'it reads, and writes nothing');
    // with the rules off too: it reads the files, whatever the bot counts
    assert.equal((await aven(vm, ['status'], { base: {} })).status, 0);
  });
});

describe('`aven login` and `aven logout` (tasks 1.4, 1.5, 6.4)', () => {
  test('Scenario: Joining — on a fresh machine with --hub: the entry is shown before anything is written and confirmed, the name claimed, the settings written before the sign-in starts, then the sign-in and the pin; it prints bluefin, owen@bluefin.example and the end, and exits 0', async () => {
    const vm = fresh('vm');
    let atConfirm: { out: string; files: string[] } | undefined;
    let atOpen: Record<string, string> | undefined;
    let out = '';
    const r = await aven(vm, ['login', 'bluefin', '--hub', HUB], {
      out: (s) => void (out += s),
      onConfirm: () => void (atConfirm = { out, files: files(vm) }),
      onOpen: () => void (atOpen = parse(readFileSync(pathJoin(vm, '.env'), 'utf8'))),
    });
    assert.equal(r.err, '');
    assert.equal(r.status, 0);
    const id = await orgId(bluefin.entry);
    // the entry, its id and where it came from, before anything is written
    assert.ok(atConfirm, 'the operator was asked');
    assert.deepEqual(atConfirm.files, [], 'nothing written before the entry was confirmed');
    assert.deepEqual(hub.dialled.length, 1);
    for (const line of ['The organisation bluefin, from hub.example:', `  issuer       ${bluefin.issuer}`, '  clientId     aven-nodes', '  operators    operators', '  groupsClaim  groups', '  signInHours  12', `  id           ${id}`]) {
      assert.ok(atConfirm.out.includes(`${line}\n`), line);
    }
    assert.deepEqual(directory.asked, ['/orgs/bluefin']);
    // the name claimed, and the settings written before the browser opened
    const key = JSON.parse(readFileSync(pathJoin(vm, KEY_FILE), 'utf8')) as KeyFile;
    assert.equal(hub.names.get('vm'), key.signing.public);
    assert.deepEqual(atOpen, { INSTALLATION_ID: 'vm', HUB_URL: HUB, HUB_KEY_PATH: KEY_FILE });
    // the result line, and the bot not running is no error
    const s = signInsOf('bluefin', { dir: vm });
    assert.deepEqual(s.map((x) => [x.for, x.person]), [['cli', OWEN]]);
    assert.ok(out.endsWith(`bluefin: ${OWEN} is signed in on this node until ${new Date(s[0]!.until).toISOString()}.\nNo bot runs here: it reads the organisations when it starts.\n`), out);
    // block 2's files, owner-only
    assert.deepEqual(await held(vm), ['bluefin']);
    assert.equal(mode(orgsPath(vm)), 0o600);
    assert.equal(mode(signinsDir(vm)), 0o700);
    assert.equal(mode(signinsDir(vm, 'bluefin')), 0o700);
    const [signInFile] = readdirSync(signinsDir(vm, 'bluefin'));
    assert.equal(mode(pathJoin(signinsDir(vm, 'bluefin'), signInFile!)), 0o600);
    assert.equal(mode(pathJoin(vm, KEY_FILE)), 0o600);
    assert.equal(mode(pathJoin(vm, '.env')), 0o600);
    assert.deepEqual(files(vm), ['.env', KEY_FILE, 'orgs.json', `signins/bluefin/${signInFile}`]);
    // the sign-in is bound to the key the hub holds the name for
    const kept = JSON.parse(readFileSync(pathJoin(signinsDir(vm, 'bluefin'), signInFile!), 'utf8')) as { proof: { salt: string } };
    assert.equal(new URL(r.opened[0]!).searchParams.get('nonce'), commitment(id, key.signing.public, kept.proof.salt));
  });

  test('`aven status` after the join: the hub name, the organisation\'s id, Owen\'s sign-in and its end, read from the files', async () => {
    const vm = fresh('vm');
    assert.equal((await aven(vm, ['login', 'bluefin', '--hub', HUB])).status, 0);
    const r = await aven(vm, ['status']);
    assert.equal(r.status, 0);
    const [s] = signInsOf('bluefin', { dir: vm });
    const lines = r.out.split('\n');
    assert.equal(lines[0], `hub: vm at ${HUB}`);
    assert.equal(lines[1], `bluefin  ${await orgId(bluefin.entry)}`);
    assert.match(lines[2]!, new RegExp(`^  joined \\S+ by ${OWEN}, entry from https://hub.example, provider ${bluefin.issuer.replace(/[.[\]]/g, '\\$&')}$`));
    assert.equal(lines[3], `  ${OWEN}  at the command line  until ${new Date(s!.until).toISOString()}, renewing`);
  });

  test('Scenario: A node with no alert channel — a sign-in with an hour left and no renewal shows as ending in `aven status`', async () => {
    const vm = fresh('vm');
    assert.equal((await aven(vm, ['login', 'bluefin', '--entry', entryFile(bluefin.entry)])).status, 0);
    // The provider did not answer since half the sign-in's lifetime: still trying (it holds its refresh token), and
    // what is left of it is less than the hour at which the operators are told.
    const dir = signinsDir(vm, 'bluefin');
    const file = pathJoin(dir, readdirSync(dir)[0]!);
    const until = Date.now() + NOTICE_BEFORE_MS - 60_000;
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), until, tries: 3, retryAt: Date.now() + 4 * 60_000 }), { mode: 0o600 });
    assert.equal(signInsOf('bluefin', { dir: vm })[0]!.renewing, true);
    const r = await aven(vm, ['status']);
    assert.equal(r.status, 0);
    assert.ok(r.out.includes(`\n  ${OWEN}  at the command line  until ${new Date(until).toISOString()}, ending\n`), r.out);
  });

  test('Scenario: A member node whose proof ended — `aven status` on server lists laptop under bluefin as no member node since that time, and vm as a member node until its proof ends', async () => {
    const server = fresh('server');
    assert.equal((await aven(server, ['login', 'bluefin', '--entry', entryFile(bluefin.entry)])).status, 0);
    const id = await orgId(bluefin.entry);
    const ended = Date.now() - 60 * 60_000;
    const holds = Date.now() + 5 * 60 * 60_000;
    const row = (orgs: Record<string, number>) => ({ sign: 'S'.repeat(43), box: 'B'.repeat(43), since: ended - 60_000, orgs });
    // the table the bot keeps (state.json `link.nodes`): laptop's last proof ended an hour ago; stray is Harbor's only
    writeFileSync(pathJoin(server, 'state.json'), JSON.stringify({ projects: {}, link: { nodes: { vm: row({ [id]: holds }), laptop: row({ [id]: ended }), stray: row({ ['H'.repeat(43)]: holds }) } } }));
    const before = readFileSync(pathJoin(server, 'state.json'), 'utf8');
    const r = await aven(server, ['status']);
    assert.equal(r.status, 0);
    assert.ok(r.out.endsWith(`  node laptop: no member node since ${new Date(ended).toISOString()}\n  node vm: a member node until ${new Date(holds).toISOString()}\n`), r.out);
    assert.ok(!r.out.includes('stray'));
    assert.equal(readFileSync(pathJoin(server, 'state.json'), 'utf8'), before, 'read, never rewritten');
  });

  test('Scenario: The entry is not confirmed — no sign-in starts, no name is claimed, the node does not hold bluefin, and the command exits non-zero', async () => {
    const vm = fresh('vm');
    const r = await aven(vm, ['login', 'bluefin', '--hub', HUB], { answer: false });
    assert.equal(r.status, 1);
    assert.match(r.err, /The entry of bluefin was not confirmed: nothing joined\./);
    assert.deepEqual(r.opened, []);
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(files(vm), []);
  });

  test('at a terminal the entry is confirmed by an explicit yes only: input closed, an empty line, `n` or another answer is no', async () => {
    // The process's own `confirm` (avenDeps), in a process of its own with each answer on its standard input.
    const script = `const { avenDeps } = await import(${JSON.stringify(pathToFileURL(pathJoin(SRC, 'avencli.ts')).href)});
process.stdout.write(JSON.stringify(await avenDeps(async () => {}).confirm('Join bluefin with this entry?')));`;
    const answer = (input: string): Promise<{ yes: unknown; asked: string }> =>
      new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { cwd: pathJoin(SRC, '..'), env: { ...process.env, AVEN_DIR: fresh('vm') }, timeout: 60_000 });
        let out = '';
        let err = '';
        child.stdout.on('data', (c: Buffer) => void (out += c));
        child.stderr.on('data', (c: Buffer) => void (err += c));
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve({ yes: JSON.parse(out), asked: err }) : reject(new Error(`exit ${code}: ${err}`))));
        child.stdin.end(input);
      });
    const inputs = ['', '\n', 'n\n', 'yes please\n', 'y\n', 'YES\n'];
    const got = await Promise.all(inputs.map(answer));
    assert.deepEqual(Object.fromEntries(got.map((g, i) => [inputs[i], g.yes])), { '': false, '\n': false, 'n\n': false, 'yes please\n': false, 'y\n': true, 'YES\n': true });
    for (const g of got) assert.ok(g.asked.includes('Join bluefin with this entry? [y/N] '), g.asked);
  });

  test('Scenario: The entry in a file, and Scenario: No hub at all — the directory is not asked, the file\'s entry is shown, the node joins, and `aven status` says it is listed on no hub', async () => {
    const vm = fresh('vm');
    const file = entryFile(bluefin.entry);
    const r = await aven(vm, ['login', 'bluefin', '--entry', file]);
    assert.equal(r.status, 0, r.err);
    assert.ok(r.out.startsWith(`The organisation bluefin, from the file ${file}:\n`), r.out);
    assert.deepEqual(directory.asked, []);
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(await held(vm), ['bluefin']);
    assert.deepEqual(parse(readFileSync(pathJoin(vm, '.env'), 'utf8')), { HUB_KEY_PATH: KEY_FILE }, 'its key for its sign-ins; no hub');
    const status = await aven(vm, ['status']);
    assert.ok(status.out.startsWith('hub: none — this node is listed on no hub\nbluefin  '), status.out);
  });

  test('Scenario: A file for another organisation — the command refuses the file, joins nothing and exits non-zero', async () => {
    const vm = fresh('vm');
    const file = entryFile(harbor.entry);
    const r = await aven(vm, ['login', 'bluefin', '--entry', file]);
    assert.equal(r.status, 1);
    assert.equal(r.err, `${file} is the entry of harbor, not of bluefin: nothing joined.\n`);
    assert.equal(r.out, '', 'no entry shown');
    assert.deepEqual(directory.asked, []);
    assert.deepEqual(files(vm), []);
  });

  test('Scenario: A node that already holds the organisation — no entry is shown, and Mira\'s sign-in is added beside Owen\'s', async () => {
    const server = fresh('server');
    assert.equal((await aven(server, ['login', 'bluefin', '--entry', entryFile(bluefin.entry)])).status, 0);
    bluefin.signInAs(MIRA);
    let asked = false;
    const r = await aven(server, ['login', 'bluefin'], { onConfirm: () => void (asked = true) });
    assert.equal(r.status, 0, r.err);
    assert.equal(asked, false, 'nothing to confirm');
    assert.ok(!r.out.includes('The organisation bluefin'), r.out);
    assert.match(r.out, new RegExp(`^bluefin: ${MIRA} is signed in on this node until `, 'm'));
    assert.deepEqual(signInsOf('bluefin', { dir: server }).map((s) => s.person).sort(), [MIRA, OWEN]);
    assert.deepEqual(directory.asked, [], 'a pin is final: no directory is asked again');
  });

  test('Scenario: Joining again (A pin is final) — `aven login bluefin --entry` on a node that holds bluefin is refused with a sentence naming the pinned issuer, and nothing changes', async () => {
    const server = fresh('server');
    assert.equal((await aven(server, ['login', 'bluefin', '--entry', entryFile(bluefin.entry)])).status, 0);
    const before = files(server).map((f) => [f, readFileSync(pathJoin(server, f), 'utf8')]);
    let asked = false;
    const other = entryFile({ ...bluefin.entry, issuer: 'https://idp.harbor.example/bluefin' });
    const r = await aven(server, ['login', 'bluefin', '--entry', other], { onConfirm: () => void (asked = true) });
    assert.equal(r.status, 1);
    assert.ok(r.err.startsWith(`This node holds bluefin already, pinned to ${bluefin.issuer} on `), r.err);
    assert.match(r.err, /: a pin is final, and only leaving removes it\.\n$/);
    assert.equal(asked, false, 'nothing to confirm');
    assert.deepEqual(r.opened, []);
    assert.deepEqual(files(server).map((f) => [f, readFileSync(pathJoin(server, f), 'utf8')]), before);
  });

  test('Scenario: Leaving, then Scenario: Joining again — `aven logout` takes the node out; the next `aven login` shows the entry afresh and pins it with a new time', async () => {
    const vm = fresh('vm');
    assert.equal((await aven(vm, ['login', 'bluefin', '--hub', HUB])).status, 0);
    const first = (JSON.parse(readFileSync(orgsPath(vm), 'utf8')) as Record<string, { at: string }>).bluefin!.at;
    const out = await aven(vm, ['logout', 'bluefin']);
    assert.equal(out.status, 0);
    assert.equal(out.out, 'bluefin: this node left it; its sign-ins and its pin are deleted.\nNo bot runs here: it reads the organisations when it starts.\n');
    assert.deepEqual(await held(vm), []);
    assert.equal(existsSync(signinsDir(vm, 'bluefin')), false);
    await new Promise((r) => setTimeout(r, 5));
    let asked = false;
    const again = await aven(vm, ['login', 'bluefin'], { onConfirm: () => void (asked = true) });
    assert.equal(again.status, 0, again.err);
    assert.ok(asked, 'confirmed afresh');
    assert.ok(again.out.startsWith('The organisation bluefin, from hub.example:\n'), again.out);
    assert.deepEqual(directory.asked, ['/orgs/bluefin', '/orgs/bluefin']);
    assert.notEqual((JSON.parse(readFileSync(orgsPath(vm), 'utf8')) as Record<string, { at: string }>).bluefin!.at, first);
    assert.equal(hub.dialled.length, 1, 'the name was claimed once: the second login found the hub settings');
    // leaving what the node does not hold
    const none = await aven(vm, ['logout', 'harbor']);
    assert.equal(none.status, 1);
    assert.equal(none.err, 'This node holds no organisation harbor.\n');
  });

  test('Scenario: Rules off — the command refuses before any name is claimed, naming RULES=1, and writes nothing', async () => {
    const vm = fresh('vm');
    const r = await aven(vm, ['login', 'bluefin', '--hub', HUB], { base: {} });
    assert.equal(r.status, 1);
    assert.match(r.err, /RULES=1/);
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(directory.asked, []);
    assert.deepEqual(r.opened, []);
    assert.deepEqual(files(vm), []);
  });

  test('Scenario: A name already taken — nothing is written, no sign-in starts, and the command asks for another name with --name', async () => {
    const vm = fresh('vm');
    hub.names.set('vm', 'A'.repeat(43));
    const r = await aven(vm, ['login', 'bluefin', '--hub', HUB]);
    assert.equal(r.status, 1);
    assert.match(r.err, /The name vm is taken at hub\.example: choose another with --name\./);
    assert.deepEqual(r.opened, []);
    assert.deepEqual(files(vm), []);
    // the same with another name
    assert.equal((await aven(vm, ['login', 'bluefin', '--hub', HUB, '--name', 'vm-2'])).status, 0);
    assert.equal(parse(readFileSync(pathJoin(vm, '.env'), 'utf8')).INSTALLATION_ID, 'vm-2');
  });

  test('a closed hub, or a name it reserves for other keys — exit 1, no sign-in starts and nothing is pinned; the closed hub\'s `reserved` entry is printed and the key it names kept, the reserved name writes nothing', async () => {
    const vm = fresh('vm');
    hub.refusing = 'closed';
    const closed = await aven(vm, ['login', 'bluefin', '--hub', HUB]);
    assert.equal(closed.status, 1);
    assert.match(closed.err, /hub\.example claims no new names: its operator reserves vm with the entry above, then run this command again\./);
    const key = JSON.parse(readFileSync(pathJoin(vm, KEY_FILE), 'utf8')) as KeyFile;
    assert.ok(closed.out.includes(JSON.stringify({ vm: { sign: [{ key: key.signing.public }] } }, null, 2)), closed.out);
    assert.deepEqual(closed.opened, []);
    assert.deepEqual(files(vm), ['.env', KEY_FILE]);
    assert.deepEqual(parse(readFileSync(pathJoin(vm, '.env'), 'utf8')), { HUB_KEY_PATH: KEY_FILE }, 'no hub name');
    assert.deepEqual(await held(vm), []);

    const other = fresh('vm');
    hub.refusing = 'reserved';
    const reserved = await aven(other, ['login', 'bluefin', '--hub', HUB]);
    assert.equal(reserved.status, 1);
    assert.equal(reserved.err, 'The name vm is reserved at hub.example for other keys: choose another with --name. Nothing was written.\n');
    assert.deepEqual(reserved.opened, []);
    assert.deepEqual(files(other), []);
  });

  test('a sign-in the provider refuses joins nothing and exits non-zero', async () => {
    const vm = fresh('vm');
    const idp = await startFakeProvider({ name: 'bluefin', issuerPath: '/refusing', people: [{ email: OWEN }] });
    try {
      idp.disable(OWEN);
      const r = await aven(vm, ['login', 'bluefin', '--entry', entryFile(idp.entry)], {
        fetch: (input, init) => idp.fetch(input, init),
        open: (url) => void idp.browse(url).catch(() => {}),
      });
      assert.equal(r.status, 1);
      assert.match(r.err, /refused the sign-in \(access_denied\)/);
      assert.deepEqual(await held(vm), []);
    } finally {
      await idp.close();
    }
  });

  test('the same `aven login --hub --name` again after its sign-in failed: the name it claimed is the node\'s own now, nothing is claimed twice, and the join completes', async () => {
    const vm = fresh('vm');
    const idp = await startFakeProvider({ name: 'bluefin', issuerPath: '/twice', people: [{ email: OWEN }, { email: MIRA }] });
    try {
      idp.disable(OWEN);
      const argv = ['login', 'bluefin', '--entry', entryFile(idp.entry), '--hub', HUB, '--name', 'vm-2'];
      const o = { fetch: idp.fetch, open: (url: URL) => void idp.browse(url).catch(() => {}) };
      const first = await aven(vm, argv, o);
      assert.equal(first.status, 1);
      assert.match(first.err, /refused the sign-in \(access_denied\)/);
      assert.deepEqual(parse(readFileSync(pathJoin(vm, '.env'), 'utf8')), { INSTALLATION_ID: 'vm-2', HUB_URL: HUB, HUB_KEY_PATH: KEY_FILE }, 'claimed before the sign-in');
      idp.signInAs(MIRA);
      const again = await aven(vm, argv, o);
      assert.equal(again.status, 0, again.err);
      assert.equal(hub.dialled.length, 1, 'claimed once');
      assert.deepEqual(await held(vm), ['bluefin']);
    } finally {
      await idp.close();
    }
  });

  test('Scenario: Abandoned in the browser — nothing comes back within the sign-in\'s ten minutes: the command exits non-zero, and the node does not hold bluefin', async () => {
    const vm = fresh('vm');
    const handed: URL[] = [];
    const r = await aven(vm, ['login', 'bluefin', '--entry', entryFile(bluefin.entry)], {
      open: (url) => void handed.push(url), // the browser is closed before the provider confirms the person
      redirect: loopback({ port: 0, now: () => Date.now() + SIGNIN_WAIT_MS }), // and its ten minutes pass at once
    });
    assert.equal(r.status, 1);
    assert.equal(handed.length, 1, 'the sign-in was handed to the person');
    assert.match(r.err, /^The sign-in to bluefin did not complete: Nobody completed the sign-in within ten minutes\.\n$/);
    assert.deepEqual(await held(vm), []);
    assert.equal(existsSync(signinsDir(vm, 'bluefin')), false);
  });

  test('a running bot is told through `control/` to read the organisations again, after a login and after a logout', async () => {
    const vm = fresh('vm');
    let contexts: readonly Context[] = [];
    let reloads = 0;
    const plane = {
      reload: async () => {
        reloads++;
        contexts = await readContexts({ dir: vm, rules: true, log: { info() {}, warn() {} } });
      },
      contexts: () => contexts,
    };
    const bot = serve((body) => handleContextsRequest(body, plane), { AVEN_DIR: vm });
    try {
      const joined = await aven(vm, ['login', 'bluefin', '--entry', entryFile(bluefin.entry)], { request });
      assert.equal(joined.status, 0, joined.err);
      assert.match(joined.out, /The running bot read the organisations again: it holds bluefin\.\n$/);
      assert.equal(reloads, 1);
      const left = await aven(vm, ['logout', 'bluefin'], { request });
      assert.equal(left.status, 0);
      assert.match(left.out, /The running bot read the organisations again: it holds no organisation\.\n$/);
      assert.equal(reloads, 2);
    } finally {
      bot.stop();
    }
  });

  test('handleContextsRequest: another request is refused; a bot with its rules off counts no organisation, which the login says and still exits 0', async () => {
    assert.deepEqual(await handleContextsRequest({ op: 'change' }, undefined), { ok: false, text: 'not a request to read the organisations: `{ "op": "contexts" }`' });
    assert.deepEqual(await handleContextsRequest({ op: CONTEXTS_OP }, undefined), { ok: false, text: 'its RULES are off, so it counts no organisation' });
    const vm = fresh('vm');
    const rulesOffBot = async (body: unknown): Promise<Answered> => ({ ok: true, answer: await handleContextsRequest(body, undefined) });
    const r = await aven(vm, ['login', 'bluefin', '--entry', entryFile(bluefin.entry)], { request: rulesOffBot });
    assert.equal(r.status, 0);
    assert.equal(r.err, 'The running bot did not read the organisations again: its RULES are off, so it counts no organisation.\n');
    assert.deepEqual(await held(vm), ['bluefin']);
  });
});

test('a one-hour sign-in (`signInHours: 1`) reads `ending` in `aven status` from the moment it is made, while it renews', async () => {
  const short = await startFakeProvider({ name: 'bluefin', issuerPath: '/short', signInHours: 1, people: [{ email: OWEN, groups: ['operators'] }] });
  try {
    const vm = fresh('vm');
    const joined = await aven(vm, ['login', 'bluefin', '--entry', entryFile(short.entry)], { fetch: (input, init) => short.fetch(input, init), open: (url) => void short.browse(url).catch(() => {}) });
    assert.equal(joined.status, 0, joined.err);
    const [s] = signInsOf('bluefin', { dir: vm });
    assert.equal(s!.renewing, true);
    const r = await aven(vm, ['status']);
    assert.ok(r.out.includes(`\n  ${OWEN}  at the command line  until ${new Date(s!.until).toISOString()}, ending\n`), r.out);
  } finally {
    await short.close();
  }
});
