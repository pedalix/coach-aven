// `aven` (OpenSpec `node-login`, tasks 1.1 to 1.5 and 10.1 to 10.6; design D1 to D4, D15): the second name of the command
// line, `aven start`, the requests a command leaves for the running bot, and the verbs of a node — `org create|join|
// admit|remove|provider|leave`, `login`, `logout`, `status` — through a commander program over temporary directories.
//
// A machine is a fresh installation directory with a host name, and a second machine is a second directory; the
// organisation's key stays on the one machine that created it, and what travels between two machines is the string a
// command printed, as an operator would carry it. The provider is a fake one (src/fixtures/org/fakeprovider.ts): a real
// HTTPS server on a loopback port, which only this test's `fetch` trusts; the person's browser is its `browse`, which
// lands on the node's loopback listener (a free port here, the fixed one in production). The hub a fresh machine claims
// its name at is a function in this file: nothing reaches any network but loopback, no browser opens, and every
// listener closes.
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
import { generateKeyFile, verifyChallenge, type KeyFile } from './messaging/seal.js';
import { loopback, NOTICE_BEFORE_MS, signInDigest, SIGNIN_WAIT_MS, signInsOf } from './org/node.js';
import { orgKeyPath, orgsPath, readContexts, signinsDir, takeEntry, type Context } from './org/orgs.js';
import { registerRulesCommands } from './rulescli.js';

const OWEN = 'owen@bluefin.example';
const MIRA = 'mira@bluefin.example';
const SAM = 'sam@bluefin.example';
const HUB = 'wss://hub.example';
const ISSUER_FLAGS = (idp: FakeIdp): string[] => ['--issuer', idp.issuer, '--client', 'aven-nodes', '--operators', 'operators'];
const SRC = new URL('.', import.meta.url).pathname;

const scratch = mkdtempSync(pathJoin(tmpdir(), 'aven-cli-'));
let serial = 0;
const fresh = (name: string): string => {
  const dir = pathJoin(scratch, `${name}-${++serial}`);
  mkdirSync(dir);
  return dir;
};

// ── the world: a provider and a hub ─────────────────────────────────────────────────────────────

let bluefin: FakeIdp;

const fetchAll: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (new URL(bluefin.issuer).origin !== url.origin) throw new TypeError(`no network in this test: ${url.origin}`);
  return bluefin.fetch(input, init);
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
  bluefin = await startFakeProvider({ name: 'bluefin', issuerPath: '/bluefin', people: [{ email: OWEN, groups: ['staff', 'operators'] }, { email: MIRA, groups: ['staff'] }, { email: SAM, groups: ['staff'] }] });
});
after(async () => {
  await bluefin.close();
  rmSync(scratch, { recursive: true, force: true });
});
beforeEach(() => {
  bluefin.signInAs(OWEN);
  bluefin.claims = {};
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
  /** What was asked of the running bot, in order. */
  asked: unknown[];
  /** What the operator was asked to confirm, and what the standard output said by then. */
  confirms: { question: string; out: string; files: string[] }[];
}

/** One `aven …` on the machine at `dir`, as one process is: a fresh program each time. */
async function aven(dir: string, args: string[], o: Partial<AvenDeps> & { base?: Record<string, string>; answer?: boolean; onOpen?: () => void } = {}): Promise<Run> {
  const run: Run = { status: 0, out: '', err: '', started: [], opened: [], logs: [], asked: [], confirms: [] };
  const program = new Command();
  program.name('aven').exitOverride().configureOutput({ writeOut: (s) => void (run.out += s), writeErr: (s) => void (run.err += s) });
  const { base, answer, onOpen, ...over } = o;
  registerAvenCommands(program, {
    env: envOf(dir, base),
    out: (s) => void (run.out += s),
    err: (s) => void (run.err += s),
    exit: (s) => void (run.status = s),
    start: async (driver) => void run.started.push(driver),
    confirm: async (question) => (run.confirms.push({ question, out: run.out, files: files(dir) }), answer ?? true),
    open: (url) => {
      run.opened.push(url);
      onOpen?.();
      void bluefin.browse(url).catch(() => {});
    },
    redirect: loopback({ port: 0 }),
    fetch: fetchAll,
    socket: hubSocket,
    request: async (body) => (run.asked.push(body), noBot()),
    hostname: () => 'vm',
    log: { info: (m) => void run.logs.push(m), warn: (m) => void run.logs.push(m) },
    ...over,
  });
  await program.parseAsync(['node', 'aven', ...args]);
  return run;
}

/** A machine: its directory and its host name; a second machine is a second directory. */
interface Machine {
  name: string;
  dir: string;
  aven(args: string[], o?: Parameters<typeof aven>[2]): Promise<Run>;
}
function machine(name: string): Machine {
  const dir = fresh(name);
  return { name, dir, aven: (args, o = {}) => aven(dir, args, { hostname: () => name, ...o }) };
}

const mode = (path: string): number => statSync(path).mode & 0o777;
const held = (dir: string): string[] => readContexts({ dir, rules: true, log: { info() {}, warn() {} } }).map((c) => c.name);
const contextOf = (dir: string, org = 'bluefin'): Context => readContexts({ dir, rules: true, log: { info() {}, warn() {} } }).find((c) => c.name === org)!;
/** What the node's files are, by path under its directory. */
const files = (dir: string): string[] => Object.keys(contents(dir)).sort();
/** What the node's files hold, by path under its directory. */
function contents(dir: string): Record<string, string> {
  const all: Record<string, string> = {};
  const walk = (d: string, rel: string): void => {
    for (const n of readdirSync(d)) {
      const p = pathJoin(d, n);
      if (statSync(p).isDirectory()) walk(p, `${rel}${n}/`);
      else all[`${rel}${n}`] = readFileSync(p, 'utf8');
    }
  };
  walk(dir, '');
  return all;
}
const dotenv = (dir: string): Record<string, string> => parse(readFileSync(pathJoin(dir, '.env'), 'utf8'));
const keyFileOf = (m: Machine): KeyFile => JSON.parse(readFileSync(pathJoin(m.dir, KEY_FILE), 'utf8')) as KeyFile;
/** The last line printed: a code is the last thing `join` prints, whatever came before it. */
const lastLine = (s: string): string => s.trim().split('\n').pop()!;
const ok = (r: Run, what = ''): Run => (assert.equal(r.status, 0, `${what}\n${r.err}`), r);

/** `keeper` creates `bluefin` on the hub. */
async function created(name = 'laptop', org = 'bluefin'): Promise<Machine> {
  const m = machine(name);
  ok(await m.aven(['org', 'create', org, '--hub', HUB]), 'create');
  return m;
}
/** A new machine `name`, admitted by `keeper` and joined: what a node's operators do in three steps. */
async function enrolled(keeper: Machine, name: string, org = 'bluefin'): Promise<{ m: Machine; code: string; token: string }> {
  const m = machine(name);
  const code = lastLine(ok(await m.aven(['org', 'join', '--hub', HUB]), 'code').out);
  const token = ok(await keeper.aven(['org', 'admit', org, code]), 'admit').out.trim();
  ok(await m.aven(['org', 'join', token]), 'join');
  return { m, code, token };
}
/** The token `keeper` makes for the code of `m`, again. */
const tokenFor = async (keeper: Machine, m: Machine, org = 'bluefin'): Promise<string> => {
  const code = `${m.name}.${keyFileOf(m).signing.public}`;
  return ok(await keeper.aven(['org', 'admit', org, code]), 'admit').out.trim();
};

// ── 1.1 to 1.3 the name, start, the running bot ─────────────────────────────────────────────────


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
    assert.deepEqual(program.commands.map((c) => c.name()), ['start', 'org', 'login', 'logout', 'status']);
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
    assert.equal(r.err, 'No chat driver "discord": this build has slack, teams, web, whatsapp.\n');
  });
});

// ── 1.3 the running bot ─────────────────────────────────────────────────────────────────────────

describe('a command that needs the running bot (task 1.3)', () => {
  // Every such command of the program, registered as src/cli.ts registers them, with what switches them on: the
  // rules' (rulescli.ts) and the changes' (changescli.ts). `org`, `login`, `logout` and `status` need no bot (D4).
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

// ── 10.1, 10.2 create and join ──────────────────────────────────────────────────────────────────

describe('`aven org create` makes an organisation (tasks 10.1, 10.2)', () => {
  test('Scenario: An organisation of nodes — on a fresh machine with --hub the name is claimed first, then the key, the entry and the pin are written; the output names the key file to back up', async () => {
    const laptop = machine('laptop');
    const r = await laptop.aven(['org', 'create', 'bluefin', '--hub', HUB]);
    assert.equal(r.status, 0, r.err);
    assert.match(r.err, /^laptop is this node's name at hub\.example now: [^\n]+\n$/, 'what was claimed, and nothing else');
    const keys = keyFileOf(laptop);
    assert.equal(hub.names.get('laptop'), keys.signing.public, 'the hub holds the name for the node\'s key');
    assert.equal(hub.dialled.length, 1);
    assert.deepEqual(dotenv(laptop.dir), { INSTALLATION_ID: 'laptop', HUB_URL: HUB, HUB_KEY_PATH: KEY_FILE });
    const c = contextOf(laptop.dir);
    assert.deepEqual([c.keeps, c.entry.number, c.entry.issuer, c.admission.name, c.admission.key], [true, 1, undefined, 'laptop', keys.signing.public]);
    assert.equal(c.id, c.entry.key);
    assert.ok(r.out.includes(`The organisation bluefin exists. This node, laptop, is its first node and keeps its key.\n`), r.out);
    for (const line of ['  organisation       bluefin', '  people             none: it names no identity provider, so its rules name its nodes', `  id                 ${c.id}`]) assert.ok(r.out.includes(`${line}\n`), line);
    assert.ok(r.out.includes(`Its key is in ${pathJoin(laptop.dir, 'org-keys', 'bluefin.json')}, and nowhere else: back that file up, with ${pathJoin(laptop.dir, 'orgs.json')}. Without it nobody can admit or remove a node of bluefin.\n`), r.out);
    assert.ok(r.out.includes('To add a node: `aven org join` there prints its code, and `aven org admit bluefin <code>` here its admission.\n'), r.out);
    assert.ok(!r.out.includes('listed on no hub') && !r.out.includes('on no hub'), 'it is on a hub');
    assert.equal(mode(orgKeyPath(laptop.dir, 'bluefin')), 0o600);
    assert.equal(mode(pathJoin(laptop.dir, 'org-keys')), 0o700);
    assert.equal(mode(orgsPath(laptop.dir)), 0o600);
    assert.deepEqual(files(laptop.dir), ['.env', KEY_FILE, 'org-keys/bluefin.json', 'orgs.json']);
    assert.deepEqual(r.asked, [{ op: CONTEXTS_OP }], 'a running bot is told');
    assert.ok(r.out.endsWith('No running bot answered: one that runs reads the organisations within a minute, one that does not when it starts.\n'));
  });

  test('Scenario: No hub at all — without --hub and without hub settings the node keeps its key and its name, and says that no other node finds it', async () => {
    const laptop = machine('laptop');
    const r = await laptop.aven(['org', 'create', 'bluefin']);
    assert.equal(r.status, 0, r.err);
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(dotenv(laptop.dir), { HUB_KEY_PATH: KEY_FILE, INSTALLATION_ID: 'laptop' }, 'a node needs a key and a name for an admission, hub or not');
    assert.ok(r.out.includes('This node is on no hub, so the other nodes do not find it: `aven org join --hub <url>` puts it on one.\n'), r.out);
    assert.deepEqual(held(laptop.dir), ['bluefin']);
    assert.equal(mode(pathJoin(laptop.dir, KEY_FILE)), 0o600);
  });

  test('Scenario: A name the node holds — refused with a sentence, and nothing is claimed, written or told, with --hub too', async () => {
    const laptop = await created();
    const before = contents(laptop.dir);
    hub.dialled = [];
    const r = await laptop.aven(['org', 'create', 'bluefin']);
    assert.equal(r.status, 1);
    assert.equal(r.out, '');
    assert.match(r.err, /^This node holds an organisation bluefin already, with the id \S+, since \S+\. A name stands for one organisation on a node: `aven org leave bluefin` first, if you mean another\.\n$/);
    assert.deepEqual(contents(laptop.dir), before);
    assert.deepEqual(r.asked, []);
    // a machine that holds it without hub settings and is given --hub: the claim waits for a create that goes through
    const lone = machine('server');
    assert.equal((await lone.aven(['org', 'create', 'bluefin'])).status, 0);
    const kept = contents(lone.dir);
    const again = await lone.aven(['org', 'create', 'bluefin', '--hub', HUB]);
    assert.equal(again.status, 1);
    assert.deepEqual(hub.dialled, [], 'nothing claimed for a create that would be refused');
    assert.deepEqual(contents(lone.dir), kept);
    assert.deepEqual(again.asked, []);
  });

  test('Scenario: A name the rules already use, and a name that is none — refused before any name is claimed, and nothing is written', async () => {
    const fresh1 = machine('laptop');
    const r = await fresh1.aven(['org', 'create', 'session', '--hub', HUB]);
    assert.equal(r.status, 1);
    assert.match(r.err, /^Nothing created: the name `session` begins a rule's text form, where /);
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(files(fresh1.dir), []);
    const bad = await fresh1.aven(['org', 'create', 'Blue Fin', '--hub', HUB]);
    assert.match(bad.err, /^Nothing created: the name `Blue Fin` is not 1 to 32 of a-z, 0-9 and -\.\n$/);
    assert.deepEqual(files(fresh1.dir), []);
  });

  test('Scenario: Rules off — the command refuses naming RULES=1 before any name is claimed, and writes nothing', async () => {
    const laptop = machine('laptop');
    const r = await laptop.aven(['org', 'create', 'bluefin', '--hub', HUB], { base: {} });
    assert.equal(r.status, 1);
    assert.match(r.err, /^An organisation needs the node's rules: set RULES=1 first\./);
    assert.match(r.err, /Nothing was claimed or written\.\n$/);
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(files(laptop.dir), []);
    assert.deepEqual(r.asked, []);
  });

  test('Scenario: A name already taken — nothing is written and no organisation exists; with another --name it is made', async () => {
    const laptop = machine('laptop');
    hub.names.set('laptop', 'A'.repeat(43));
    const r = await laptop.aven(['org', 'create', 'bluefin', '--hub', HUB]);
    assert.equal(r.status, 1);
    assert.equal(r.err, 'The name laptop is taken at hub.example: choose another with --name. Nothing was written.\n');
    assert.deepEqual(files(laptop.dir), []);
    const named = await laptop.aven(['org', 'create', 'bluefin', '--hub', HUB, '--name', 'laptop-2']);
    assert.equal(named.status, 0, named.err);
    assert.equal(dotenv(laptop.dir).INSTALLATION_ID, 'laptop-2');
  });

  test('a closed hub, or a name it reserves for other keys — exit 1 and no organisation; the closed hub\'s `reserved` entry is printed and the key it names kept, the reserved name writes nothing', async () => {
    const laptop = machine('laptop');
    hub.refusing = 'closed';
    const closed = await laptop.aven(['org', 'create', 'bluefin', '--hub', HUB]);
    assert.equal(closed.status, 1);
    assert.match(closed.err, /hub\.example claims no new names: its operator reserves laptop with the entry above, then run this command again\./);
    assert.ok(closed.err.includes(JSON.stringify({ laptop: { sign: [{ key: keyFileOf(laptop).signing.public }] } }, null, 2)), closed.err);
    assert.deepEqual(files(laptop.dir), ['.env', KEY_FILE]);
    assert.deepEqual(dotenv(laptop.dir), { HUB_KEY_PATH: KEY_FILE }, 'no hub name');
    assert.deepEqual(held(laptop.dir), []);

    const other = machine('server');
    hub.refusing = 'reserved';
    const reserved = await other.aven(['org', 'create', 'bluefin', '--hub', HUB]);
    assert.equal(reserved.status, 1);
    assert.equal(reserved.err, 'The name server is reserved at hub.example for other keys: choose another with --name. Nothing was written.\n');
    assert.deepEqual(files(other.dir), []);
  });

  test('Scenario: A bot already running on the hub — a node with hub settings claims nothing and connects to nothing', async () => {
    const laptop = await created();
    hub.dialled = [];
    const again = await laptop.aven(['org', 'create', 'harbor', '--hub', HUB]);
    assert.equal(again.status, 0, again.err);
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(held(laptop.dir), ['bluefin', 'harbor']);
    // another hub than the one the node is on
    const other = await laptop.aven(['org', 'create', 'cove', '--hub', 'wss://other.example']);
    assert.equal(other.status, 1);
    assert.match(other.err, /^This node is on wss:\/\/hub\.example already, and --hub names wss:\/\/other\.example: nothing was claimed or written\.\n$/);
    assert.deepEqual(held(laptop.dir), ['bluefin', 'harbor']);
  });

  test('Scenario: The key file is in the way — a key file without its pin is not overwritten, and the sentence says to move it away', async () => {
    const laptop = machine('laptop');
    mkdirSync(pathJoin(laptop.dir, 'org-keys'));
    writeFileSync(orgKeyPath(laptop.dir, 'bluefin'), 'the only copy');
    const r = await laptop.aven(['org', 'create', 'bluefin', '--hub', HUB]);
    assert.equal(r.status, 1);
    assert.match(r.err, /holds the key of an organisation bluefin, and orgs\.json does not hold bluefin\. If the key came from a backup, put back the orgs\.json saved with it; otherwise move the key away first: it may be the only copy\.\n$/);
    assert.deepEqual(hub.dialled, []);
    assert.equal(readFileSync(orgKeyPath(laptop.dir, 'bluefin'), 'utf8'), 'the only copy');
    assert.deepEqual(files(laptop.dir), ['org-keys/bluefin.json']);
  });
});

describe('`aven org join` without an admission prints the node\'s code (tasks 10.1, 10.2)', () => {
  test('Scenario: The node\'s code — standard output holds the code and nothing else; the explanation is on standard error; nothing is joined', async () => {
    const vm = machine('vm');
    const r = await vm.aven(['org', 'join']);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.out, `vm.${keyFileOf(vm).signing.public}\n`);
    assert.match(r.err, /^This node's code\. Give it to the operator of the node that keeps the organisation's key: `aven org admit <organisation> <code>` there answers with this node's admission, and `aven org join <admission>` here joins\.\n$/);
    assert.deepEqual(held(vm.dir), []);
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(r.asked, [], 'nothing changed that a bot reads');
    // the key is written before the code is printed, and the same code comes again
    assert.deepEqual(dotenv(vm.dir), { HUB_KEY_PATH: KEY_FILE, INSTALLATION_ID: 'vm' });
    assert.equal((await vm.aven(['org', 'join'])).out, r.out);
    assert.equal((await vm.aven(['status'])).out.split('\n').find((l) => l.startsWith('code: ')), `code: ${r.out.trim()}`);
  });

  test('Scenario: A fresh machine — with --hub the hub holds the name for the new key, and the settings are written, before the code is printed', async () => {
    const vm = machine('vm');
    let atOpen: Record<string, string> | undefined;
    const r = await vm.aven(['org', 'join', '--hub', HUB], { out: (s) => { atOpen ??= dotenv(vm.dir); } });
    assert.equal(r.status, 0, r.err);
    const key = keyFileOf(vm).signing.public;
    assert.equal(hub.names.get('vm'), key);
    assert.deepEqual(atOpen, { INSTALLATION_ID: 'vm', HUB_URL: HUB, HUB_KEY_PATH: KEY_FILE }, 'in the settings by the first thing printed');
    assert.equal(mode(pathJoin(vm.dir, KEY_FILE)), 0o600);
    assert.equal(mode(pathJoin(vm.dir, '.env')), 0o600);
    assert.deepEqual(files(vm.dir), ['.env', KEY_FILE]);
  });

  // So that `code=$(aven org join --hub …)` takes the code alone.
  test('with --hub the code is still alone on standard output: the claim is said on standard error', async () => {
    const vm = machine('vm');
    const r = await vm.aven(['org', 'join', '--hub', HUB]);
    assert.equal(r.out, `vm.${keyFileOf(vm).signing.public}\n`);
    assert.match(r.err, /^vm is this node's name at /);
  });

  test('Scenario: Rules off — the command refuses naming RULES=1 before any name is claimed, and writes nothing', async () => {
    const vm = machine('vm');
    const r = await vm.aven(['org', 'join', '--hub', HUB], { base: {} });
    assert.equal(r.status, 1);
    assert.match(r.err, /RULES=1/);
    assert.equal(r.out, '');
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(files(vm.dir), []);
  });

  test('Scenario: A name already taken — nothing is written, no code is printed, and the sentence asks for another name with --name', async () => {
    const vm = machine('vm');
    hub.names.set('vm', 'A'.repeat(43));
    const r = await vm.aven(['org', 'join', '--hub', HUB]);
    assert.equal(r.status, 1);
    assert.equal(r.out, '');
    assert.match(r.err, /^The name vm is taken at hub\.example: choose another with --name\. Nothing was written\.\n$/);
    assert.deepEqual(files(vm.dir), []);
    const named = await vm.aven(['org', 'join', '--hub', HUB, '--name', 'vm-2']);
    assert.equal(named.status, 0, named.err);
    assert.equal(lastLine(named.out), `vm-2.${keyFileOf(vm).signing.public}`);
  });

  test('Scenario: An installation with its own name — the name claimed is `laptop`, and with --name vm nothing is claimed or written and the sentence says that the node is named laptop', async () => {
    const dir = fresh('laptop');
    writeFileSync(pathJoin(dir, '.env'), 'INSTALLATION_ID=laptop\nRULES=1\n');
    const refused = await aven(dir, ['org', 'join', '--hub', HUB, '--name', 'vm'], { hostname: () => 'host-9' });
    assert.equal(refused.status, 1);
    assert.equal(refused.err, 'This node is named laptop (INSTALLATION_ID), not vm: claim that name with --name laptop, or change INSTALLATION_ID first. Nothing was claimed or written.\n');
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(files(dir), ['.env']);
    const r = await aven(dir, ['org', 'join', '--hub', HUB], { hostname: () => 'host-9' });
    assert.equal(r.status, 0, r.err);
    assert.ok(hub.names.has('laptop'));
  });

  test('Scenario: Before the first start — a machine joined before its bot ever ran holds the organisation and says so to `aven status`', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    assert.deepEqual(held(vm.dir), ['bluefin']);
    assert.equal(hub.names.get('vm'), keyFileOf(vm).signing.public);
    assert.equal(hub.dialled.length, 2, 'one claim for each machine, and none for the join');
  });
});

describe('`aven org join <admission>` joins with an admission (tasks 10.1, 10.2)', () => {
  test('Scenario: Joining — the entry and the organisation\'s id are shown before the question and before anything is written; once confirmed the node holds the organisation, with no sign-in and no rule', async () => {
    const laptop = await created();
    const vm = machine('vm');
    const code = lastLine((await vm.aven(['org', 'join', '--hub', HUB])).out);
    const admitted = await laptop.aven(['org', 'admit', 'bluefin', code]);
    const token = admitted.out.trim();
    const id = contextOf(laptop.dir).id;
    const before = files(vm.dir);
    const r = await vm.aven(['org', 'join', token]);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.confirms.length, 1);
    assert.equal(r.confirms[0]!.question, 'Is that the id the other node shows for bluefin, and shall this node join?');
    assert.ok(r.confirms[0]!.out.startsWith('The admission of vm to an organisation:\n'), r.confirms[0]!.out);
    for (const line of ['  organisation       bluefin', `  id                 ${id}`]) assert.ok(r.confirms[0]!.out.includes(`${line}\n`), line);
    assert.deepEqual(r.confirms[0]!.files, before, 'nothing written before it was confirmed');
    assert.ok(admitted.err.includes(`The id of bluefin, to compare on that node: ${id}\n`), admitted.err);
    assert.ok(r.out.includes('This node is in bluefin now.\n'), r.out);
    const c = contextOf(vm.dir);
    assert.deepEqual([c.id, c.keeps, c.admission.name, c.admission.key], [id, undefined, 'vm', keyFileOf(vm).signing.public]);
    assert.deepEqual(files(vm.dir), ['.env', KEY_FILE, 'orgs.json'], 'no key file of the organisation, no sign-in');
    assert.deepEqual(r.asked, [{ op: CONTEXTS_OP }]);
  });

  test('Scenario: The entry is not confirmed — the node does not hold the organisation, nothing is claimed or written, and the command exits non-zero', async () => {
    const laptop = await created();
    const vm = machine('vm');
    const code = lastLine((await vm.aven(['org', 'join'])).out); // no hub yet
    const token = (await laptop.aven(['org', 'admit', 'bluefin', code])).out.trim();
    const before = contents(vm.dir);
    hub.dialled = [];
    const no = await vm.aven(['org', 'join', token, '--hub', HUB], { answer: false });
    assert.equal(no.status, 1);
    assert.equal(no.err, 'Not confirmed: this node did not join bluefin.\n');
    assert.deepEqual(held(vm.dir), []);
    assert.deepEqual(hub.dialled, [], 'no name claimed for a join that did not happen');
    assert.deepEqual(contents(vm.dir), before);
    assert.deepEqual(no.asked, []);
    // confirmed, the name is claimed first and then the organisation joined
    const yes = await vm.aven(['org', 'join', token, '--hub', HUB]);
    assert.equal(yes.status, 0, yes.err);
    assert.equal(hub.names.get('vm'), keyFileOf(vm).signing.public);
    assert.deepEqual(dotenv(vm.dir), { HUB_KEY_PATH: KEY_FILE, INSTALLATION_ID: 'vm', HUB_URL: HUB });
    assert.deepEqual(held(vm.dir), ['bluefin']);
    assert.ok(!yes.out.includes('on no hub'), 'it is on a hub now');
  });

  test('Scenario: Without a network — the join needs none: no hub is dialled and the provider is not asked', async () => {
    const laptop = await created();
    const vm = machine('vm');
    const code = lastLine((await vm.aven(['org', 'join'])).out);
    const token = (await laptop.aven(['org', 'admit', 'bluefin', code])).out.trim();
    hub.dialled = [];
    const r = await vm.aven(['org', 'join', token], { fetch: async () => { throw new TypeError('no network'); }, socket: () => { throw new Error('no network'); } });
    assert.equal(r.status, 0, r.err);
    assert.ok(r.out.includes('This node is in bluefin now.\nThis node is on no hub, so the other nodes do not find it: `aven org join --hub <url>` puts it on one.\n'), r.out);
    assert.deepEqual(held(vm.dir), ['bluefin']);
  });

  test('the same token again does nothing: no question, no bot asked, files as they were', async () => {
    const laptop = await created();
    const { m: vm, token } = await enrolled(laptop, 'vm');
    const before = contents(vm.dir);
    const r = await vm.aven(['org', 'join', token]);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.out, 'This node holds bluefin already, with this admission and an entry as new as this one: nothing to do.\n');
    assert.deepEqual([r.confirms, r.asked], [[], []]);
    assert.deepEqual(contents(vm.dir), before);
  });

  test('Scenario: An admission for another node — nothing is pinned, no question is asked, and the sentence says which node and key the admission names', async () => {
    const laptop = await created();
    const vm = machine('vm');
    const code = lastLine((await vm.aven(['org', 'join', '--hub', HUB])).out);
    const token = (await laptop.aven(['org', 'admit', 'bluefin', code])).out.trim();
    const stray = machine('stray');
    await stray.aven(['org', 'join']);
    const before = contents(stray.dir);
    const r = await stray.aven(['org', 'join', token]);
    assert.equal(r.status, 1);
    assert.equal(r.err, `This admission is for the node vm with the key ${keyFileOf(vm).signing.public}, and this is stray with the key ${keyFileOf(stray).signing.public}. If it was made for this node, its code was changed on the way, or its name or key changed since: admit the code this node shows now.\n`);
    assert.deepEqual(r.confirms, []);
    assert.deepEqual(contents(stray.dir), before);
    assert.deepEqual(r.asked, []);
  });

  test('Scenario: A name held under another key — vm holds Bluefin; an admission to another organisation of that name is refused with the id vm holds, and nothing changes', async () => {
    const laptop = await created('laptop');
    const { m: vm } = await enrolled(laptop, 'vm');
    const eve = machine('eve-box');
    await eve.aven(['org', 'create', 'bluefin']);
    const evil = (await eve.aven(['org', 'admit', 'bluefin', `vm.${keyFileOf(vm).signing.public}`])).out.trim();
    const before = contents(vm.dir);
    const r = await vm.aven(['org', 'join', evil]);
    assert.equal(r.status, 1);
    assert.ok(r.err.includes(`holds an organisation bluefin already, with the id ${contextOf(vm.dir).id}`), r.err);
    assert.ok(r.err.includes(`This admission is to another organisation of that name, with the id ${contextOf(eve.dir).id}.`), r.err);
    assert.deepEqual(r.confirms, []);
    assert.deepEqual(contents(vm.dir), before);
  });

  test('a token that is garbage, changed on its way, too long or empty is refused with its sentence, and nothing is asked, claimed or written', async () => {
    const laptop = await created();
    const vm = machine('vm');
    const code = lastLine((await vm.aven(['org', 'join'])).out);
    const token = (await laptop.aven(['org', 'admit', 'bluefin', code])).out.trim();
    const body = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as { entry: { number: number } };
    const changed = Buffer.from(JSON.stringify({ ...body, entry: { ...body.entry, number: 9 } })).toString('base64url');
    const before = contents(vm.dir);
    hub.dialled = [];
    for (const [bad, sentence] of [
      ['not a token!', /^That is not an admission: `aven org admit` prints one line of letters, digits, `-` and `_`\.\n$/],
      [changed, /^The admission is refused: the entry of bluefin in it is not signed with that organisation's key\.\n$/],
      ['A'.repeat(40_000), /^That is not an admission: /],
    ] as const) {
      const r = await vm.aven(['org', 'join', bad, '--hub', HUB]);
      assert.equal(r.status, 1);
      assert.match(r.err, sentence);
      assert.deepEqual([r.confirms, r.asked, r.out], [[], [], '']);
    }
    assert.deepEqual(hub.dialled, []);
    assert.deepEqual(contents(vm.dir), before);
  });

  test('Scenario: Rules off at the join — the command refuses naming RULES=1 and writes nothing', async () => {
    const laptop = await created();
    const vm = machine('vm');
    const code = lastLine((await vm.aven(['org', 'join'])).out);
    const token = (await laptop.aven(['org', 'admit', 'bluefin', code])).out.trim();
    const before = contents(vm.dir);
    const r = await vm.aven(['org', 'join', token], { base: {} });
    assert.equal(r.status, 1);
    assert.match(r.err, /RULES=1/);
    assert.deepEqual(contents(vm.dir), before);
    assert.deepEqual(r.confirms, []);
  });

  test('Scenario: Back after a removal — the admission made again carries a newer entry: the node says it took it and kept its rules, asks nothing, and tells the bot', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    const at = contextOf(vm.dir).at;
    ok(await laptop.aven(['org', 'remove', 'bluefin', 'vm']));
    ok(await laptop.aven(['org', 'provider', 'bluefin', ...ISSUER_FLAGS(bluefin)]));
    const token = await tokenFor(laptop, vm); // vm's key is among the removed: the next entry lifts it
    const r = await vm.aven(['org', 'join', token]);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.out, 'This node holds bluefin already: it took this admission (entry 4) and kept its rules there.\nNo running bot answered: one that runs reads the organisations within a minute, one that does not when it starts.\n');
    assert.deepEqual(r.confirms, [], 'it is the organisation it holds: nothing to confirm');
    assert.deepEqual(r.asked, [{ op: CONTEXTS_OP }]);
    assert.equal(contextOf(vm.dir).at, at);
    assert.equal(contextOf(vm.dir).entry.removed.length, 0);
  });
});

// ── 10.3 admit, remove, provider ────────────────────────────────────────────────────────────────

describe('`aven org admit` admits a node by its code (task 10.3)', () => {
  test('Scenario: Admitting a new node — the token is alone on standard output; the name, the key and the id to compare are on standard error', async () => {
    const laptop = await created();
    const vm = machine('vm');
    const code = lastLine((await vm.aven(['org', 'join', '--hub', HUB])).out);
    const r = await laptop.aven(['org', 'admit', 'bluefin', code]);
    assert.equal(r.status, 0, r.err);
    assert.match(r.out, /^[A-Za-z0-9_-]+\n$/, 'one line: the token');
    const key = keyFileOf(vm).signing.public;
    assert.equal(r.err, `Admitted: the node vm with the key ${key}. Compare that key with the code the node itself prints (\`aven org join\` there).\nThe id of bluefin, to compare on that node: ${contextOf(laptop.dir).id}\nIts admission, for \`aven org join <admission>\` there. It is good for that node alone:\n`);
    assert.deepEqual(r.asked, [], 'the entry did not change: nothing for the bot to read');
  });

  test('Scenario: The same code again — the admission is printed again, said to be given before, and no entry is written', async () => {
    const laptop = await created();
    const { code, token } = await enrolled(laptop, 'vm');
    const before = contents(laptop.dir);
    const r = await laptop.aven(['org', 'admit', 'bluefin', code]);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.out, `${token}\n`);
    assert.match(r.err, /^Admitted before: the node vm with the key /);
    assert.deepEqual(contents(laptop.dir), before);
    assert.deepEqual(r.asked, []);
  });

  test('Scenario: Not the node that keeps the key — nothing is admitted, nothing on standard output, and the sentence says that only the node that keeps the key admits', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    const stray = machine('stray');
    const code = lastLine((await stray.aven(['org', 'join'])).out);
    const before = contents(vm.dir);
    const r = await vm.aven(['org', 'admit', 'bluefin', code]);
    assert.equal(r.status, 1);
    assert.equal(r.out, '');
    assert.equal(r.err, 'Only the node that keeps the key of bluefin admits a node, and this one does not: run it on the node where bluefin was created.\n');
    assert.deepEqual(contents(vm.dir), before);
    const none = await stray.aven(['org', 'admit', 'bluefin', code]);
    assert.equal(none.err, 'This node holds no organisation bluefin: `aven org join` says how it joins one.\n');
  });

  test('Scenario: A name admitted with another key — nothing is admitted, and the sentence says to remove vm first; after the removal it is admitted', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    const second = machine('vm'); // the machine set up again: the name `vm`, another key
    const code = lastLine((await second.aven(['org', 'join'])).out);
    const r = await laptop.aven(['org', 'admit', 'bluefin', code]);
    assert.equal(r.status, 1);
    assert.equal(r.out, '');
    assert.ok(r.err.startsWith(`bluefin admitted vm with another key (${keyFileOf(vm).signing.public}, on `), r.err);
    assert.ok(r.err.endsWith('If that machine was set up again, `aven org remove bluefin vm` first, then admit this code.\n'), r.err);
    ok(await laptop.aven(['org', 'remove', 'bluefin', 'vm']));
    const after = await laptop.aven(['org', 'admit', 'bluefin', code]);
    assert.equal(after.status, 0, after.err);
    assert.match(after.out, /^[A-Za-z0-9_-]+\n$/);
    assert.equal((await second.aven(['org', 'join', after.out.trim()])).status, 0);
    assert.deepEqual(held(second.dir), ['bluefin']);
  });

  test('Scenario: A removed node admitted again — the entry is written without its key and the running bot is told, on standard error; standard output is still the token alone', async () => {
    const laptop = await created();
    const { code } = await enrolled(laptop, 'vm');
    ok(await laptop.aven(['org', 'remove', 'bluefin', 'vm']));
    const r = await laptop.aven(['org', 'admit', 'bluefin', code]);
    assert.equal(r.status, 0, r.err);
    assert.match(r.out, /^[A-Za-z0-9_-]+\n$/);
    assert.ok(r.err.endsWith('No running bot answered: one that runs reads the organisations within a minute, one that does not when it starts.\n'), r.err);
    assert.deepEqual(r.asked, [{ op: CONTEXTS_OP }]);
    assert.deepEqual(contextOf(laptop.dir).entry.removed, []);
    assert.equal(contextOf(laptop.dir).entry.number, 3);
  });

  test('a code that is no code, a name that is no organisation: refused with a sentence, nothing on standard output', async () => {
    const laptop = await created();
    const r = await laptop.aven(['org', 'admit', 'bluefin', 'vm']);
    assert.equal(r.status, 1);
    assert.equal(r.out, '');
    assert.equal(r.err, 'That is not a node\'s code, which reads `<node name>.<key>`: `aven org join` without an admission prints it on the node that wants in.\n');
    assert.match((await laptop.aven(['org', 'admit', '..', 'vm.x'])).err, /^Nothing done: the name `\.\.` is not 1 to 32/);
  });
});

describe('`aven org remove` removes a node (task 10.3)', () => {
  test('Scenario: Removing a node — the next entry names its key as removed, the sentence says who refuses it and when, and the running bot is told', async () => {
    const laptop = await created();
    const { m: stray } = await enrolled(laptop, 'stray');
    await enrolled(laptop, 'vm');
    const r = await laptop.aven(['org', 'remove', 'bluefin', 'stray']);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.out, `stray is removed from bluefin (its key ${keyFileOf(stray).signing.public}): the nodes of bluefin that are online refuse it from now on, the others from when they next meet this node.\nNo running bot answered: one that runs reads the organisations within a minute, one that does not when it starts.\n`);
    assert.deepEqual(contextOf(laptop.dir).entry.removed, [keyFileOf(stray).signing.public]);
    assert.equal(contextOf(laptop.dir).entry.number, 2);
    assert.deepEqual(r.asked, [{ op: CONTEXTS_OP }]);
  });

  test('Scenario: A node never admitted, Scenario: The node that keeps the key itself, a node removed already, and Scenario: Removing on another node — each writes nothing and says why', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    ok(await laptop.aven(['org', 'remove', 'bluefin', 'vm']));
    const before = contents(laptop.dir);
    const say = async (m: Machine, node: string): Promise<Run> => {
      const r = await m.aven(['org', 'remove', 'bluefin', node]);
      assert.equal(r.status, 1, node);
      assert.equal(r.out, '');
      assert.deepEqual(r.asked, []);
      return r;
    };
    assert.equal((await say(laptop, 'buildbox')).err, 'buildbox was never admitted to bluefin.\n');
    assert.equal((await say(laptop, 'laptop')).err, 'laptop is this node, which keeps the key of bluefin: it leaves with `aven org leave bluefin`, last.\n');
    assert.equal((await say(laptop, 'vm')).err, 'vm was removed from bluefin already.\n');
    assert.deepEqual(contents(laptop.dir), before);
    assert.equal((await say(vm, 'laptop')).err, 'Only the node that keeps the key of bluefin removes a node, and this one does not: run it on the node where bluefin was created.\n');
  });

  test('Scenario: An entry that is full — the 257th removal is refused with one sentence and the entry stays as it is', async () => {
    const laptop = await created();
    // 257 nodes admitted by code (their keys are made here: nothing but the codes is needed), 256 removed by the verb
    const names = Array.from({ length: 257 }, (_, i) => `n${i}`);
    for (const n of names) {
      const key = Buffer.from(`${n}`.padEnd(32, 'k')).toString('base64url').padEnd(43, 'A').slice(0, 42) + 'A';
      assert.equal((await laptop.aven(['org', 'admit', 'bluefin', `${n}.${key}`])).status, 0, n);
    }
    for (const n of names.slice(0, 256)) assert.equal((await laptop.aven(['org', 'remove', 'bluefin', n])).status, 0, n);
    const before = contents(laptop.dir);
    const r = await laptop.aven(['org', 'remove', 'bluefin', 'n256']);
    assert.equal(r.status, 1);
    assert.equal(r.err, 'Nothing removed: an entry names at most 256 removed keys, and that of bluefin names 256.\n');
    assert.deepEqual(contents(laptop.dir), before);
  });
});

describe('`aven org provider` names the organisation\'s provider (task 10.3)', () => {
  test('Scenario: A provider named later — the next entry names it with the defaults, the nodes and the id stay, and the sentence says how a person signs in', async () => {
    const laptop = await created();
    await enrolled(laptop, 'vm');
    const id = contextOf(laptop.dir).id;
    const r = await laptop.aven(['org', 'provider', 'bluefin', ...ISSUER_FLAGS(bluefin)]);
    assert.equal(r.status, 0, r.err);
    assert.ok(r.out.startsWith('bluefin says now (entry 2):\n'), r.out);
    for (const line of ['  organisation       bluefin', `  people sign in at  ${bluefin.issuer}`, '  client             aven-nodes', '  operators          the group operators (claim `groups`)', '  a sign-in lasts    12 hours from its last token', `  id                 ${id}`]) {
      assert.ok(r.out.includes(`${line}\n`), line);
    }
    assert.ok(r.out.includes('A person signs in with `aven login bluefin`, on each node once it holds this entry: the running bot hands it to the nodes that are online, and to the others when they are. Nodes, admissions and rules stay as they are.\n'), r.out);
    assert.deepEqual(r.asked, [{ op: CONTEXTS_OP }]);
    assert.equal(contextOf(laptop.dir).id, id);
    assert.equal(contextOf(laptop.dir).entry.issuer, bluefin.issuer);
  });

  test('--groups-claim and --sign-in-hours are taken; the same provider again changes nothing and tells no bot', async () => {
    const laptop = await created();
    const flags = [...ISSUER_FLAGS(bluefin), '--groups-claim', 'cognito:groups', '--sign-in-hours', '6'];
    const first = await laptop.aven(['org', 'provider', 'bluefin', ...flags]);
    assert.equal(first.status, 0, first.err);
    assert.ok(first.out.includes('  operators          the group operators (claim `cognito:groups`)\n') && first.out.includes('  a sign-in lasts    6 hours from its last token\n'), first.out);
    const before = contents(laptop.dir);
    const again = await laptop.aven(['org', 'provider', 'bluefin', ...flags]);
    assert.equal(again.status, 0, again.err);
    assert.equal(again.out, 'bluefin names that already: nothing to do.\n');
    assert.deepEqual([again.asked, contents(laptop.dir)], [[], before]);
  });

  test('Scenario: A provider given in part — nothing is written, and the sentence names `operators` as missing', async () => {
    const laptop = await created();
    const before = contents(laptop.dir);
    const r = await laptop.aven(['org', 'provider', 'bluefin', '--issuer', bluefin.issuer, '--client', 'aven-nodes']);
    assert.equal(r.status, 1);
    assert.equal(r.err, 'Nothing written: missing field `operators`: a provider is named with `issuer`, `clientId` and `operators`, or not at all.\n');
    assert.deepEqual([contents(laptop.dir), r.asked], [before, []]);
    // each field alone, and fields that do not fit
    for (const only of [['--client', 'aven-nodes'], ['--operators', 'operators'], ['--groups-claim', 'groups']]) {
      const one = await laptop.aven(['org', 'provider', 'bluefin', ...only]);
      assert.equal(one.status, 1);
      assert.match(one.err, /^Nothing written: missing field `issuer`/);
    }
    const http = await laptop.aven(['org', 'provider', 'bluefin', '--issuer', 'http://id.bluefin.example', '--client', 'c', '--operators', 'o']);
    assert.match(http.err, /^Nothing written: `issuer` must be an https address without user, query or fragment, not `http:\/\/id\.bluefin\.example`\.\n$/);
    for (const hours of ['0', '25', 'six', '1.5', '-2']) {
      const h = await laptop.aven(['org', 'provider', 'bluefin', ...ISSUER_FLAGS(bluefin), '--sign-in-hours', hours]);
      assert.equal(h.status, 1, hours);
      assert.match(h.err, /^Nothing written: `signInHours` must be a whole number from 1 to 24, not /, hours);
    }
    assert.deepEqual(contents(laptop.dir), before);
  });

  test('no flag at all, and --none beside another flag, are refused with one sentence', async () => {
    const laptop = await created();
    const before = contents(laptop.dir);
    assert.equal((await laptop.aven(['org', 'provider', 'bluefin'])).err, 'Nothing written: name the provider with --issuer, --client and --operators, or take it away with --none.\n');
    assert.equal((await laptop.aven(['org', 'provider', 'bluefin', '--none', '--client', 'aven-nodes'])).err, 'Nothing written: `--none` takes the provider away, so it goes with no other flag.\n');
    assert.deepEqual(contents(laptop.dir), before);
  });

  test('Scenario: No provider any more — `--none` writes the next entry without one, says that nobody signs in any more and tells the bot; `--none` again changes nothing', async () => {
    const laptop = await created();
    ok(await laptop.aven(['org', 'provider', 'bluefin', ...ISSUER_FLAGS(bluefin)]));
    const r = await laptop.aven(['org', 'provider', 'bluefin', '--none']);
    assert.equal(r.status, 0, r.err);
    assert.ok(r.out.startsWith('bluefin says now (entry 3):\n'), r.out);
    assert.ok(r.out.includes('  people             none: it names no identity provider, so its rules name its nodes\n'), r.out);
    assert.ok(r.out.includes('Nobody signs in to bluefin any more: each node that takes this entry deletes its sign-ins there. Nodes, admissions and rules stay as they are.\n'), r.out);
    assert.deepEqual(r.asked, [{ op: CONTEXTS_OP }]);
    const again = await laptop.aven(['org', 'provider', 'bluefin', '--none']);
    assert.equal(again.out, 'bluefin names that already: nothing to do.\n');
    assert.deepEqual(again.asked, []);
    assert.equal(contextOf(laptop.dir).entry.number, 3);
  });

  test('Scenario: Naming a provider on another node — nothing is written, and the sentence says that only the node that keeps the key names its provider', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    const before = contents(vm.dir);
    const r = await vm.aven(['org', 'provider', 'bluefin', '--none']);
    assert.equal(r.status, 1);
    assert.equal(r.err, 'Only the node that keeps the key of bluefin names its provider, and this one does not: run it on the node where bluefin was created.\n');
    assert.deepEqual([contents(vm.dir), r.asked], [before, []]);
  });
});

// ── 10.4 leave ──────────────────────────────────────────────────────────────────────────────────

describe('`aven org leave` takes the node out of an organisation (task 10.4)', () => {
  test('Scenario: Leaving — a member node deletes its sign-ins and its pin without a question, says what that means, and tells the bot; the keeper still counts it', async () => {
    const laptop = await created();
    const { m: vm, token } = await enrolled(laptop, 'vm');
    mkdirSync(signinsDir(vm.dir, 'bluefin'), { recursive: true });
    writeFileSync(pathJoin(signinsDir(vm.dir, 'bluefin'), 'owen.json'), '{}');
    const r = await vm.aven(['org', 'leave', 'bluefin']);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.out, 'This node left bluefin: its sign-ins there are deleted, and its rules that name bluefin count no more. The other nodes still count it until it is removed there.\nNo running bot answered: one that runs reads the organisations within a minute, one that does not when it starts.\n');
    assert.deepEqual([r.confirms, r.asked], [[], [{ op: CONTEXTS_OP }]]);
    assert.deepEqual(held(vm.dir), []);
    assert.deepEqual(files(vm.dir), ['.env', KEY_FILE], 'no pin, no sign-in; the node\'s own key and name stay');
    assert.equal((await vm.aven(['org', 'leave', 'bluefin'])).err, 'This node holds no organisation bluefin.\n');
    // Scenario: Joining again — the entry is shown afresh, as at the first join
    const again = await vm.aven(['org', 'join', token]);
    assert.equal(again.status, 0, again.err);
    assert.equal(again.confirms.length, 1);
    assert.ok(again.out.startsWith('The admission of vm to an organisation:\n'));
  });

  test('Scenario: The node that keeps the key — refused while other nodes are admitted, with their names and the way out; nothing changes and no bot is told', async () => {
    const laptop = await created();
    await enrolled(laptop, 'vm');
    await enrolled(laptop, 'server');
    const before = contents(laptop.dir);
    const r = await laptop.aven(['org', 'leave', 'bluefin']);
    assert.equal(r.status, 1);
    assert.equal(r.err, 'This node keeps the key of bluefin: if it left, nobody could admit or remove a node of bluefin any more. Still admitted: vm, server. Remove them first (`aven org remove bluefin <node>`), then leave.\n');
    assert.deepEqual([r.confirms, r.asked, contents(laptop.dir)], [[], [], before]);
  });

  test('Scenario: The last node — the keeper says that the organisation ends and asks once more; no leaves everything as it was, yes deletes the key file with the pin', async () => {
    const laptop = await created();
    await enrolled(laptop, 'vm');
    ok(await laptop.aven(['org', 'remove', 'bluefin', 'vm']));
    const before = contents(laptop.dir);
    const no = await laptop.aven(['org', 'leave', 'bluefin'], { answer: false });
    assert.equal(no.status, 1);
    assert.equal(no.confirms[0]!.question, 'End the organisation bluefin for good?');
    assert.ok(no.out.includes('This node keeps the key of bluefin and is its last node: leaving ends the organisation, and its key is deleted for good.\n'), no.out);
    assert.equal(no.err, 'Not confirmed: nothing changed.\n');
    assert.deepEqual([contents(laptop.dir), no.asked], [before, []]);
    const yes = await laptop.aven(['org', 'leave', 'bluefin']);
    assert.equal(yes.status, 0, yes.err);
    assert.equal(yes.confirms.length, 1);
    assert.ok(yes.out.includes('bluefin ended: this node left it, and its key is deleted.\n'), yes.out);
    assert.deepEqual(yes.asked, [{ op: CONTEXTS_OP }]);
    assert.deepEqual(held(laptop.dir), []);
    assert.equal(existsSync(orgKeyPath(laptop.dir, 'bluefin')), false);
  });

  test('a name that is no organisation: refused with a sentence', async () => {
    const vm = machine('vm');
    assert.equal((await vm.aven(['org', 'leave', 'bluefin'])).err, 'This node holds no organisation bluefin.\n');
    assert.match((await vm.aven(['org', 'leave', '..'])).err, /^Nothing left: the name `\.\.` is not 1 to 32/);
    assert.deepEqual(files(vm.dir), []);
  });
});

// ── 10.6 login, logout, status ──────────────────────────────────────────────────────────────────

/** A keeper with `bluefin` naming the fake provider, and `vm` holding that entry. */
async function withPeople(): Promise<{ laptop: Machine; vm: Machine }> {
  const laptop = await created();
  const { m: vm } = await enrolled(laptop, 'vm');
  ok(await laptop.aven(['org', 'provider', 'bluefin', ...ISSUER_FLAGS(bluefin)]));
  ok(await vm.aven(['org', 'join', await tokenFor(laptop, vm)]));
  assert.equal(contextOf(vm.dir).entry.issuer, bluefin.issuer);
  return { laptop, vm };
}

describe('`aven login` adds a person\'s sign-in (task 10.6)', () => {
  test('Scenario: Signing in — on a node that holds the organisation, whose entry names a provider: the organisation, the person and the end are printed, and the bot is told', async () => {
    const { vm } = await withPeople();
    const r = await vm.aven(['login', 'bluefin']);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.confirms.length, 0, 'no entry is shown: the node holds it');
    const [s] = signInsOf('bluefin', { dir: vm.dir });
    assert.deepEqual([s!.for, s!.person], ['cli', OWEN]);
    assert.ok(r.out.includes(`Signing in to bluefin at 127.0.0.1:${new URL(bluefin.issuer).port}: the browser opens there.\n`), r.out);
    assert.ok(r.out.includes(`bluefin: ${OWEN} is signed in on this node until ${new Date(s!.until).toISOString()}.\n`), r.out);
    assert.deepEqual(r.asked, [{ op: CONTEXTS_OP }]);
    assert.equal(r.opened.length, 1);
    assert.equal(mode(signinsDir(vm.dir, 'bluefin')), 0o700);
    assert.equal(mode(pathJoin(signinsDir(vm.dir, 'bluefin'), readdirSync(signinsDir(vm.dir, 'bluefin'))[0]!)), 0o600);
  });

  test('Scenario: A node that already holds the organisation — Mira\'s sign-in is added beside Owen\'s', async () => {
    const { vm } = await withPeople();
    ok(await vm.aven(['login', 'bluefin']));
    bluefin.signInAs(MIRA);
    const r = await vm.aven(['login', 'bluefin']);
    assert.equal(r.status, 0, r.err);
    assert.deepEqual(signInsOf('bluefin', { dir: vm.dir }).map((s) => s.person).sort(), [MIRA, OWEN]);
  });

  test('Scenario: A node that does not hold the organisation — no sign-in starts, the sentence says that the node does not hold it, and the command exits non-zero', async () => {
    const vm = machine('vm');
    const r = await vm.aven(['login', 'bluefin']);
    assert.equal(r.status, 1);
    assert.equal(r.err, 'This node does not hold bluefin: its operator joins it first, with `aven org join`.\n');
    assert.deepEqual([r.opened, r.asked, r.out], [[], [], '']);
  });

  test('Scenario: An organisation without a provider — no sign-in starts, and the sentence says what the entry lacks and how to name one', async () => {
    const laptop = await created();
    const r = await laptop.aven(['login', 'bluefin']);
    assert.equal(r.status, 1);
    assert.deepEqual([r.opened, r.asked, r.out], [[], [], '']);
    assert.equal(r.err, 'bluefin names no identity provider, so nobody signs in there: its rules name its nodes (`nodes:bluefin`). `aven org provider bluefin` names one, on the node that keeps the key of bluefin.\n');
  });

  test('a node that holds the organisation but not yet the entry that names the provider is told the entry names none, and signs in once it holds it', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    ok(await laptop.aven(['org', 'provider', 'bluefin', ...ISSUER_FLAGS(bluefin)]));
    assert.match((await vm.aven(['login', 'bluefin'])).err, /^bluefin names no identity provider, so nobody signs in there/);
    ok(await vm.aven(['org', 'join', await tokenFor(laptop, vm)]));
    ok(await vm.aven(['login', 'bluefin']));
  });

  test('Scenario: Rules off — the command refuses naming RULES=1, and nothing starts', async () => {
    const { vm } = await withPeople();
    const r = await vm.aven(['login', 'bluefin'], { base: {} });
    assert.equal(r.status, 1);
    assert.match(r.err, /RULES=1/);
    assert.deepEqual([r.opened, signInsOf('bluefin', { dir: vm.dir })], [[], []]);
  });

  test('Scenario: Abandoned in the browser — nothing comes back within the sign-in\'s ten minutes: the command exits non-zero and the node keeps no sign-in', async () => {
    const { vm } = await withPeople();
    const handed: URL[] = [];
    const r = await vm.aven(['login', 'bluefin'], {
      open: (url) => void handed.push(url),
      redirect: loopback({ port: 0, now: () => Date.now() + SIGNIN_WAIT_MS }),
    });
    assert.equal(r.status, 1);
    assert.equal(handed.length, 1);
    assert.match(r.err, /^The sign-in to bluefin did not complete: Nobody completed the sign-in within ten minutes\.\n$/);
    assert.deepEqual(signInsOf('bluefin', { dir: vm.dir }), []);
    assert.deepEqual(held(vm.dir), ['bluefin'], 'the node stays in the organisation');
    assert.deepEqual(r.asked, []);
  });

  test('a sign-in the provider refuses keeps nothing and exits non-zero', async () => {
    const { vm } = await withPeople();
    bluefin.disable(SAM);
    bluefin.signInAs(SAM);
    const r = await vm.aven(['login', 'bluefin']);
    assert.equal(r.status, 1);
    assert.match(r.err, /refused the sign-in \(access_denied\)/);
    assert.deepEqual(signInsOf('bluefin', { dir: vm.dir }), []);
  });

  test('Scenario: A provider that sends no `auth_time` — the sign-in is made, the person reads that it is not renewed and when it ends, and `aven status` shows it as not renewed', async () => {
    const { vm } = await withPeople();
    bluefin.claims = { auth_time: undefined };
    const r = await vm.aven(['login', 'bluefin']);
    assert.equal(r.status, 0, r.err);
    const [s] = signInsOf('bluefin', { dir: vm.dir });
    assert.equal(s!.once, true);
    assert.ok(r.out.includes(`The provider of bluefin does not say when somebody signed in (\`auth_time\`), so this sign-in is not renewed: it ends at ${new Date(s!.until).toISOString()}.\n`), r.out);
    const status = await vm.aven(['status']);
    assert.ok(status.out.includes(`\n  ${OWEN}  on this machine  until ${new Date(s!.until).toISOString()}, not renewed\n`), status.out);
  });
});

describe('`aven logout` signs out the machine\'s own accounts (task 10.6)', () => {
  test('Scenario: Signing out — Mira\'s and Owen\'s sign-ins at the command line are deleted and Sam\'s from the chat stays; the node still holds the organisation, and says so', async () => {
    const { vm } = await withPeople();
    ok(await vm.aven(['login', 'bluefin']));
    bluefin.signInAs(MIRA);
    ok(await vm.aven(['login', 'bluefin']));
    // Sam signed in from the chat: a sign-in kept for his chat identity
    const dir = signinsDir(vm.dir, 'bluefin');
    const sample = JSON.parse(readFileSync(pathJoin(dir, readdirSync(dir)[0]!), 'utf8')) as { for: string; person: string };
    writeFileSync(pathJoin(dir, `${signInDigest('slack:U0SAM', SAM)}.json`), JSON.stringify({ ...sample, for: 'slack:U0SAM', person: SAM }));
    assert.equal(signInsOf('bluefin', { dir: vm.dir }).length, 3);
    const at = contextOf(vm.dir).at;
    const r = await vm.aven(['logout', 'bluefin']);
    assert.equal(r.status, 0, r.err);
    assert.ok(r.out.startsWith(`bluefin: ${OWEN} and ${MIRA} signed out on this machine. The node stays in bluefin; \`aven org leave bluefin\` takes it out.\n`) || r.out.startsWith(`bluefin: ${MIRA} and ${OWEN} signed out on this machine. The node stays in bluefin; \`aven org leave bluefin\` takes it out.\n`), r.out);
    assert.deepEqual(signInsOf('bluefin', { dir: vm.dir }).map((s) => [s.for, s.person]), [['slack:U0SAM', SAM]]);
    assert.deepEqual(held(vm.dir), ['bluefin']);
    assert.equal(contextOf(vm.dir).at, at, 'its admission and its place there stay');
    assert.deepEqual(r.asked, [{ op: CONTEXTS_OP }]);
  });

  test('nobody signed in on this machine: the sentence says so, still says that the node stays, and exits 0', async () => {
    const { vm } = await withPeople();
    const r = await vm.aven(['logout', 'bluefin']);
    assert.equal(r.status, 0, r.err);
    assert.equal(r.out.split('\n')[0], 'bluefin: nobody was signed in on this machine. The node stays in bluefin; `aven org leave bluefin` takes it out.');
  });

  test('an organisation the node does not hold: refused with a sentence, and no bot is told', async () => {
    const vm = machine('vm');
    const r = await vm.aven(['logout', 'bluefin']);
    assert.equal(r.status, 1);
    assert.equal(r.err, 'This node holds no organisation bluefin.\n');
    assert.deepEqual(r.asked, []);
    assert.match((await vm.aven(['logout', '..'])).err, /^Nothing signed out: the name `\.\.` is not 1 to 32/);
  });
});

describe('`aven status` shows the node\'s organisations (tasks 1.5, 10.6)', () => {
  test('Scenario: No organisation — the node says so and exits with status 0, writing nothing; with the rules off too', async () => {
    const vm = machine('vm');
    const r = await vm.aven(['status']);
    assert.equal(r.status, 0);
    assert.equal(r.out, 'hub: none — this node is listed on no hub\nThis node holds no organisation.\n', 'no key yet, so no code');
    assert.deepEqual(files(vm.dir), []);
    assert.equal((await vm.aven(['status'], { base: {} })).status, 0);
    assert.deepEqual([r.asked, files(vm.dir)], [[], []]);
  });

  test('Scenario: The node that keeps the key — it says so, lists every node admitted and every key removed, and the members it has met', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    const { m: stray } = await enrolled(laptop, 'stray');
    ok(await laptop.aven(['org', 'remove', 'bluefin', 'stray']));
    const c = contextOf(laptop.dir);
    const keyOf = (m: Machine): string => keyFileOf(m).signing.public;
    const r = await laptop.aven(['status']);
    assert.equal(r.status, 0, r.err);
    const lines = r.out.split('\n');
    assert.equal(lines[0], `hub: laptop at ${HUB}`);
    assert.match(lines[1]!, /^code: laptop\.[A-Za-z0-9_-]{43}$/);
    assert.equal(lines[2], `bluefin  ${c.id}`);
    assert.equal(lines[3], `  this node keeps its key; admitted ${c.admission.at}; entry 2`);
    assert.equal(lines[4], '  names no identity provider: it has nodes and no people');
    const nodes = lines.slice(5, 8);
    assert.deepEqual(nodes.map((l) => l.replace(/\s+\S+Z$/, '')), [`  admitted  laptop  ${keyFileOf(laptop).signing.public}`, `  admitted  vm  ${keyOf(vm)}`, `  removed   stray  ${keyOf(stray)}`]);
    assert.equal(lines[8], '  member nodes met: none yet');
    assert.deepEqual([r.asked, r.err], [[], '']);
    // the table the bot keeps (state.json `link.nodes`): vm met as a member, stray's row names its removed key
    const row = (sign: string) => ({ sign, box: 'B'.repeat(43), since: 1_000, orgs: [c.id] });
    writeFileSync(pathJoin(laptop.dir, 'state.json'), JSON.stringify({ projects: {}, link: { nodes: { vm: row(keyOf(vm)), stray: row(keyOf(stray)), eve: row('E'.repeat(43)) } } }));
    const state = readFileSync(pathJoin(laptop.dir, 'state.json'), 'utf8');
    const met = await laptop.aven(['status']);
    assert.ok(met.out.endsWith('  member nodes met: vm, eve\n') || met.out.endsWith('  member nodes met: eve, vm\n'), met.out);
    assert.equal(readFileSync(pathJoin(laptop.dir, 'state.json'), 'utf8'), state, 'read, never rewritten');
  });

  test('Scenario: A member node\'s view — it says that another node keeps the key and shows no node list; the organisation with no provider has nodes and no people', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    const c = contextOf(vm.dir);
    const r = await vm.aven(['status']);
    assert.equal(r.status, 0);
    assert.deepEqual(r.out.split('\n').slice(2), [`bluefin  ${c.id}`, `  another node keeps its key; admitted ${c.admission.at}; entry 1`, '  names no identity provider: it has nodes and no people', '  member nodes met: none yet', '']);
  });

  test('a node that learned that it was removed says so, and keeps its context', async () => {
    const laptop = await created();
    const { m: vm } = await enrolled(laptop, 'vm');
    const removal = (await laptop.aven(['org', 'remove', 'bluefin', 'vm'])).status;
    assert.equal(removal, 0);
    assert.ok(takeEntry(contextOf(laptop.dir).entry, { dir: vm.dir, log: { info() {}, warn() {} } }), 'the bot takes the entry an introduction carried');
    const r = await vm.aven(['status']);
    assert.match(r.out, /\n {2}this node was removed; admitted \S+; entry 2\n/);
    assert.deepEqual(held(vm.dir), ['bluefin']);
  });

  test('Scenario: A node that does not know yet — vm\'s key rotated since bluefin admitted it: the status says that no other node counts it and which commands bring it back; they do, the node that keeps the key rotated too', async () => {
    const { laptop, vm } = await withPeople();
    for (const [m, name] of [[vm, 'vm'], [laptop, 'laptop']] as const) {
      const old = keyFileOf(m).signing.public;
      writeFileSync(pathJoin(m.dir, KEY_FILE), JSON.stringify(generateKeyFile()), { mode: 0o600 });
      const before = await m.aven(['status']);
      assert.ok(before.out.includes(`\n  bluefin admitted this node as ${name} with the key ${old}, and it is ${name} with the key ${keyFileOf(m).signing.public} now: no other node of bluefin counts it. On the node that keeps the key of bluefin, \`aven org remove bluefin ${name}\` and`), before.out);
      ok(await laptop.aven(['org', 'remove', 'bluefin', name]));
      const code = (await m.aven(['org', 'join'])).out.trim();
      const token = (await laptop.aven(['org', 'admit', 'bluefin', code])).out.trim();
      ok(await m.aven(['org', 'join', token]));
      assert.equal(contextOf(m.dir).admission.key, keyFileOf(m).signing.public);
      assert.doesNotMatch((await m.aven(['status'])).out, /admitted this node as/);
    }
  });

  test('a provider named: the people signed in, each with where and until when, and `nobody is signed in here` otherwise; an ending sign-in reads `ending`', async () => {
    const { vm } = await withPeople();
    const none = await vm.aven(['status']);
    assert.ok(none.out.includes(`\n  people sign in at ${bluefin.issuer}; nobody is signed in here\n`), none.out);
    ok(await vm.aven(['login', 'bluefin']));
    const [s] = signInsOf('bluefin', { dir: vm.dir });
    const on = await vm.aven(['status']);
    assert.ok(on.out.includes(`\n  people sign in at ${bluefin.issuer}\n  ${OWEN}  on this machine  until ${new Date(s!.until).toISOString()}, renewing\n`), on.out);
    // an hour left and no renewal since half its lifetime
    const dir = signinsDir(vm.dir, 'bluefin');
    const file = pathJoin(dir, readdirSync(dir)[0]!);
    const until = Date.now() + NOTICE_BEFORE_MS - 60_000;
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), until, tries: 3, retryAt: Date.now() + 4 * 60_000 }), { mode: 0o600 });
    assert.ok((await vm.aven(['status'])).out.includes(`\n  ${OWEN}  on this machine  until ${new Date(until).toISOString()}, ending\n`));
    // and one that ended
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), until: Date.now() - 1_000, ended: 'the provider refused it' }), { mode: 0o600 });
    assert.match((await vm.aven(['status'])).out, new RegExp(`\\n  ${OWEN}  on this machine  ended \\S+ \\(renewing ended: the provider refused it\\)\\n`));
  });

  test('Scenario: Rules turned off later — the organisations are listed all the same and the last line says that the node counts none until RULES=1', async () => {
    const laptop = await created();
    const r = await laptop.aven(['status'], { base: {} });
    assert.equal(r.status, 0);
    assert.ok(r.out.includes(`bluefin  ${contextOf(laptop.dir).id}\n`));
    assert.ok(r.out.endsWith('RULES is off: the node counts none of these organisations until RULES=1; nothing is deleted.\n'), r.out);
    assert.ok(!(await laptop.aven(['status'])).out.includes('RULES is off'));
  });

  test('a hub the node is on, and a hub setting that does not read, are both said in the first line', async () => {
    const laptop = await created();
    assert.equal((await laptop.aven(['status'])).out.split('\n')[0], `hub: laptop at ${HUB}`);
    const bad = await laptop.aven(['status'], { base: { RULES: '1', HUB_URL: 'https://not-a-hub.example' } });
    assert.equal(bad.status, 0);
    assert.match(bad.out.split('\n')[0]!, /^hub: none in use \(/);
  });
});

// ── 10.5 the running bot ────────────────────────────────────────────────────────────────────────

describe('a running bot is told through `control/` after a verb that changed something (task 10.5)', () => {
  test('after each verb that changed the organisations or the sign-ins one `contexts` request is made; after one that changed nothing, none', async () => {
    const laptop = machine('laptop');
    const vm = machine('vm');
    const told = async (m: Machine, args: string[], times: number, o: Parameters<typeof aven>[2] = {}): Promise<Run> => {
      const r = await m.aven(args, o);
      assert.deepEqual(r.asked, Array.from({ length: times }, () => ({ op: CONTEXTS_OP })), `aven ${args.join(' ')}\n${r.err}`);
      return r;
    };
    await told(laptop, ['org', 'create', 'bluefin', '--hub', HUB], 1);
    const code = lastLine((await told(vm, ['org', 'join', '--hub', HUB], 0)).out);
    const token = (await told(laptop, ['org', 'admit', 'bluefin', code], 0)).out.trim();
    await told(laptop, ['org', 'admit', 'bluefin', code], 0);
    await told(vm, ['org', 'join', token], 1);
    await told(vm, ['org', 'join', token], 0);
    await told(laptop, ['org', 'provider', 'bluefin', ...ISSUER_FLAGS(bluefin)], 1);
    await told(laptop, ['org', 'provider', 'bluefin', ...ISSUER_FLAGS(bluefin)], 0);
    await told(vm, ['org', 'join', await tokenFor(laptop, vm)], 1);
    await told(vm, ['login', 'bluefin'], 1);
    await told(vm, ['logout', 'bluefin'], 1);
    await told(vm, ['status'], 0);
    await told(laptop, ['org', 'remove', 'bluefin', 'vm'], 1);
    await told(laptop, ['org', 'remove', 'bluefin', 'vm'], 0); // refused: removed already
    await told(laptop, ['org', 'admit', 'bluefin', code], 1); // admitted again: the entry changed
    await told(vm, ['org', 'leave', 'bluefin'], 1);
    await told(vm, ['org', 'leave', 'bluefin'], 0); // refused: holds none
    await told(laptop, ['org', 'remove', 'bluefin', 'vm'], 1);
    await told(laptop, ['org', 'leave', 'bluefin'], 1, { answer: true });
  });

  test('the running bot answers: after the verb the sentence says what it holds, in the stream the verb prints that line to', async () => {
    const laptop = machine('laptop');
    const contexts: Context[] = [];
    const plane = {
      reload: async () => void contexts.splice(0, contexts.length, ...readContexts({ dir: laptop.dir, rules: true, log: { info() {}, warn() {} } })),
      contexts: () => contexts,
    };
    const bot = serve((body) => handleContextsRequest(body, plane), { AVEN_DIR: laptop.dir });
    try {
      const made = await laptop.aven(["org", "create", "bluefin"], { request });
      assert.equal(made.status, 0, made.err);
      assert.ok(made.out.endsWith('The running bot read the organisations again: it holds bluefin.\n'), made.out);
      const code = lastLine((await laptop.aven(['org', 'join'], { request })).out);
      // an admission printed for another node: the bot's line goes to standard error, the token stays alone on standard output
      const vm = machine('vm');
      const vmCode = lastLine((await vm.aven(['org', 'join'])).out);
      assert.ok(code.startsWith('laptop.'));
      ok(await laptop.aven(['org', 'admit', 'bluefin', vmCode], { request }));
      const removed = await laptop.aven(['org', 'remove', 'bluefin', 'vm'], { request });
      assert.ok(removed.out.endsWith('The running bot read the organisations again: it holds bluefin.\n'), removed.out);
      const again = await laptop.aven(['org', 'admit', 'bluefin', vmCode], { request });
      assert.match(again.out, /^[A-Za-z0-9_-]+\n$/);
      assert.ok(again.err.endsWith('The running bot read the organisations again: it holds bluefin.\n'), again.err);
    } finally {
      bot.stop();
    }
  });

  test('a bot whose RULES are off counts no organisation, which the verb says on standard error and still exits 0; a bot that cannot be reached is told apart from one that is not running', async () => {
    assert.deepEqual(await handleContextsRequest({ op: 'change' }, undefined), { ok: false, text: 'not a request to read the organisations: `{ "op": "contexts" }`' });
    assert.deepEqual(await handleContextsRequest({ op: CONTEXTS_OP }, undefined), { ok: false, text: 'its RULES are off, so it counts no organisation' });
    assert.deepEqual(await handleContextsRequest({ op: CONTEXTS_OP }, { reload: async () => {}, contexts: () => [] }), { ok: true, text: 'it holds no organisation' });
    const laptop = machine('laptop');
    const rulesOffBot = async (body: unknown): Promise<Answered> => ({ ok: true, answer: await handleContextsRequest(body, undefined) });
    const r = await laptop.aven(['org', 'create', 'bluefin'], { request: rulesOffBot });
    assert.equal(r.status, 0);
    assert.equal(r.err, 'The running bot did not read the organisations again: its RULES are off, so it counts no organisation.\n');
    assert.deepEqual(held(laptop.dir), ['bluefin']);
    const broken = await laptop.aven(['org', 'create', 'harbor'], { request: async () => ({ ok: false, why: 'the control directory is not writable' }) });
    assert.equal(broken.status, 0);
    assert.equal(broken.err, 'The running bot could not be told (the control directory is not writable): it reads the organisations at its next start or /aven reload.\n');
  });
});

// ── the terminal ────────────────────────────────────────────────────────────────────────────────

describe('at a terminal the operator confirms with an explicit yes only (task 10.2)', () => {
  test('input closed, an empty line, `n` or another answer is no', async () => {
    // The process's own `confirm` (avenDeps), in a process of its own with each answer on its standard input.
    const script = `const { avenDeps } = await import(${JSON.stringify(pathToFileURL(pathJoin(SRC, 'avencli.ts')).href)});
process.stdout.write(JSON.stringify(await avenDeps(async () => {}).confirm('Shall this node join bluefin?')));`;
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
    for (const g of got) assert.ok(g.asked.includes('Shall this node join bluefin? [y/N] '), g.asked);
  });
});
