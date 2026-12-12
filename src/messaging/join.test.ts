// The fresh-machine step of `aven org create` and `aven org join` (OpenSpec `node-login`, tasks 1.4 and 10.1; design D4) over a fake hub that admits as the hub does
// (hub/src/hub.ts `admit`: a reserved name for its keys, a name bound to its key, `key holds a name`, `closed`, `name
// taken`, else claimed) and checks the real challenge signature (seal.ts). Every machine is a fresh installation
// directory; no test opens a network connection.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'dotenv';
import type { HubSocket } from './hubclient.js';
import { CLAIM_TIMEOUT_MS, KEY_FILE, claimName, prepareNode, setEnvLines, type JoinOptions } from './join.js';
import { generateKeyFile, verifyChallenge, type KeyFile } from './seal.js';

type Listener = (ev: { data?: unknown; code?: number; reason?: string }) => void;

/** A fake hub: one table of names, the registration policy and reservations; every connection it was dialled for. */
function fakeHub(o: { closed?: boolean; names?: Record<string, string>; reserved?: Record<string, string[]>; silent?: boolean } = {}) {
  const names = new Map(Object.entries(o.names ?? {}));
  const dialled: string[] = [];
  const closedByClient: (number | undefined)[] = [];
  const socket = (url: string): HubSocket => {
    dialled.push(url);
    const u = new URL(url);
    const hint = u.searchParams.get('as');
    const nonce = `nonce-${dialled.length}`;
    const l: Record<string, Listener[]> = {};
    const fire = (type: string, ev: Parameters<Listener>[0]): void => l[type]?.forEach((fn) => fn(ev));
    const refuse = (reason: string): void => void setImmediate(() => fire('close', { code: 4003, reason }));
    const conn: HubSocket = {
      addEventListener: (type, fn) => void (l[type] ??= []).push(fn),
      close: (code) => void closedByClient.push(code),
      send: (data) => {
        const f = JSON.parse(data) as { t: string; v: number; name: string; key: string; sig: string };
        if (f.t !== 'auth') return refuse('not authenticated');
        if (f.v !== 2 || f.name !== hint) return refuse('hint mismatch');
        if (!verifyChallenge(u.host, f.name, nonce, f.sig, f.key)) return refuse('bad signature');
        const reserved = o.reserved?.[f.name];
        const held = [...names].find(([, k]) => k === f.key)?.[0];
        let refusal: string | undefined;
        if (reserved) refusal = reserved.includes(f.key) ? undefined : 'reserved';
        else if (names.get(f.name) === f.key) refusal = undefined;
        else if (held !== undefined) refusal = 'key holds a name';
        else if (o.closed) refusal = 'closed';
        else if (names.has(f.name)) refusal = 'name taken';
        if (refusal) return refuse(refusal);
        names.set(f.name, f.key);
        setImmediate(() => fire('message', { data: JSON.stringify({ t: 'hello', now: new Date().toISOString(), online: [], removed: [] }) }));
      },
    };
    if (!o.silent) setImmediate(() => fire('message', { data: JSON.stringify({ t: 'challenge', nonce, now: new Date().toISOString() }) }));
    return conn;
  };
  return { names, dialled, closedByClient, socket };
}

const OTHER = generateKeyFile();
const scratch = mkdtempSync(join(tmpdir(), 'aven-join-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
let serial = 0;
const freshDir = (): string => {
  const dir = join(scratch, `m${++serial}`);
  mkdirSync(dir);
  return dir;
};

/** A fresh machine: its installation directory, nothing in it. */
function machine(env: Record<string, string> = {}) {
  const dir = freshDir();
  const said: string[] = [];
  const opts = (more: Partial<JoinOptions> = {}): JoinOptions => ({ env: { AVEN_DIR: dir, ...env }, hostname: () => 'vm', say: (t) => void said.push(t), ...more });
  const dotenv = (): Record<string, string> => (existsSync(join(dir, '.env')) ? parse(readFileSync(join(dir, '.env'), 'utf8')) : {});
  const keyFile = (): KeyFile | undefined => (existsSync(join(dir, KEY_FILE)) ? (JSON.parse(readFileSync(join(dir, KEY_FILE), 'utf8')) as KeyFile) : undefined);
  return { dir, said, opts, dotenv, keyFile };
}

function prepared(o: JoinOptions) {
  const p = prepareNode(o);
  assert.ok(p.ok, p.ok ? '' : p.why);
  return p.node;
}

test('Scenario: A fresh machine — the hub holds `vm` for the new key, then the key file (0600) and INSTALLATION_ID, HUB_URL, HUB_KEY_PATH are written', async () => {
  const hub = fakeHub();
  const vm = machine();
  const node = prepared(vm.opts({ hub: 'wss://hub.example', socket: hub.socket }));
  assert.deepEqual(node.claim, { hub: 'wss://hub.example', name: 'vm' }, 'the host name by default');
  // made in memory: nothing is written and nothing dialled before put()
  assert.equal(vm.keyFile(), undefined);
  assert.deepEqual(hub.dialled, []);
  assert.deepEqual(await node.put(), { ok: true });
  assert.deepEqual(hub.dialled, ['wss://hub.example/connect?as=vm'], 'one connection, claiming the name');
  assert.equal(hub.names.get('vm'), node.keys.signing.public, 'the hub holds vm for the new key');
  assert.deepEqual(hub.closedByClient, [1000], 'closed once claimed');
  assert.deepEqual(vm.keyFile(), node.keys);
  assert.equal(statSync(join(vm.dir, KEY_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(vm.dotenv(), { INSTALLATION_ID: 'vm', HUB_URL: 'wss://hub.example', HUB_KEY_PATH: KEY_FILE });
  assert.equal(statSync(join(vm.dir, '.env')).mode & 0o777, 0o600);
  assert.match(vm.said.join('\n'), /vm is this node's name at hub\.example now/);
});

test('`--name` names the claim; an existing .env keeps its other lines and its mode, and a setting it had is replaced', async () => {
  const hub = fakeHub();
  const vm = machine();
  writeFileSync(join(vm.dir, '.env'), '# the web chat\nWEB_PORT=8787\nINSTALLATION_ID=local\nRULES=1\n', { mode: 0o640 });
  const node = prepared(vm.opts({ hub: 'wss://hub.example', name: 'buildbox', socket: hub.socket }));
  assert.deepEqual(await node.put(), { ok: true });
  assert.equal(hub.names.get('buildbox'), node.keys.signing.public);
  assert.equal(readFileSync(join(vm.dir, '.env'), 'utf8'), `# the web chat\nWEB_PORT=8787\nINSTALLATION_ID=buildbox\nRULES=1\nHUB_URL=wss://hub.example\nHUB_KEY_PATH=${KEY_FILE}\n`);
  assert.equal(statSync(join(vm.dir, '.env')).mode & 0o777, 0o640);
});

test('Scenario: A name already taken — the command writes nothing and asks for another name with --name', async () => {
  const hub = fakeHub({ names: { vm: OTHER.signing.public } });
  const vm = machine();
  const node = prepared(vm.opts({ hub: 'wss://hub.example', socket: hub.socket }));
  const r = await node.put();
  assert.equal(r.ok, false);
  assert.match((r as { why: string }).why, /The name vm is taken at hub\.example: choose another with --name\. Nothing was written\./);
  assert.equal(hub.names.get('vm'), OTHER.signing.public, 'still the other installation\'s');
  assert.equal(vm.keyFile(), undefined);
  assert.equal(existsSync(join(vm.dir, '.env')), false);
});

test('a closed hub prints the `reserved` entry, as `orch hub keygen` does, and claims nothing: the key it names is kept, no hub setting is written, and the run after the reservation claims with that key', async () => {
  const hub = fakeHub({ closed: true });
  const vm = machine();
  const node = prepared(vm.opts({ hub: 'wss://hub.example', socket: hub.socket }));
  const r = await node.put();
  assert.equal(r.ok, false);
  assert.match((r as { why: string }).why, /hub\.example claims no new names: its operator reserves vm with the entry above/);
  assert.equal(hub.names.has('vm'), false);
  const printed = vm.said.join('\n');
  assert.ok(printed.includes(JSON.stringify({ vm: { sign: [{ key: node.keys.signing.public }] } }, null, 2)), 'the reserved entry for HUB_CONFIG');
  assert.deepEqual(vm.keyFile(), node.keys, 'the printed key exists');
  assert.deepEqual(vm.dotenv(), { HUB_KEY_PATH: KEY_FILE }, 'no HUB_URL, no INSTALLATION_ID: the node holds no name');

  // its operator reserves vm for that key; the same command again
  const reserved = fakeHub({ closed: true, reserved: { vm: [node.keys.signing.public] } });
  const again = prepared(vm.opts({ env: { AVEN_DIR: vm.dir, ...vm.dotenv() }, hub: 'wss://hub.example', socket: reserved.socket }));
  assert.deepEqual(again.keys, node.keys, 'the kept key, not a new one');
  assert.deepEqual(await again.put(), { ok: true });
  assert.deepEqual(vm.dotenv(), { HUB_KEY_PATH: KEY_FILE, INSTALLATION_ID: 'vm', HUB_URL: 'wss://hub.example' });
});

test('a name the hub reserves for other keys is taken: nothing is claimed, written or printed, and another name is asked for', async () => {
  const hub = fakeHub({ reserved: { vm: [OTHER.signing.public] } });
  const vm = machine();
  const r = await prepared(vm.opts({ hub: 'wss://hub.example', socket: hub.socket })).put();
  assert.deepEqual(r, { ok: false, why: 'The name vm is reserved at hub.example for other keys: choose another with --name. Nothing was written.' });
  assert.equal(hub.names.has('vm'), false);
  assert.deepEqual(vm.said, [], 'no entry printed: it would name a key nobody keeps');
  assert.equal(vm.keyFile(), undefined);
  assert.equal(existsSync(join(vm.dir, '.env')), false);
});

test('a claim never renames an installation: an explicit INSTALLATION_ID is the name claimed, and another name given is refused before anything is dialled or written', async () => {
  const hub = fakeHub();
  const laptop = machine({ INSTALLATION_ID: 'laptop' });
  const why = (o: JoinOptions): string => {
    const p = prepareNode(o);
    assert.equal(p.ok, false);
    return (p as { why: string }).why;
  };
  assert.equal(
    why(laptop.opts({ hub: 'wss://hub.example', name: 'vm', socket: hub.socket })),
    'This node is named laptop (INSTALLATION_ID), not vm: claim that name with --name laptop, or change INSTALLATION_ID first. Nothing was claimed or written.',
  );
  assert.deepEqual(hub.dialled, []);
  assert.deepEqual(readdirSync(laptop.dir), []);
  // its own name by default, whatever the host is called; given, the same
  assert.equal(prepared(laptop.opts({ hub: 'wss://hub.example', socket: hub.socket })).claim?.name, 'laptop', 'not the host name `vm`');
  assert.equal(prepared(laptop.opts({ hub: 'wss://hub.example', hostname: () => 'laptop' })).claim?.name, 'laptop');
  const node = prepared(laptop.opts({ hub: 'wss://hub.example', name: 'laptop', socket: hub.socket }));
  assert.deepEqual(await node.put(), { ok: true });
  assert.equal(hub.names.get('laptop'), node.keys.signing.public);
  assert.deepEqual(laptop.dotenv(), { INSTALLATION_ID: 'laptop', HUB_URL: 'wss://hub.example', HUB_KEY_PATH: KEY_FILE });
  // the placeholder `local` is no name of the installation's: replaced, as in the test of `--name` above
  assert.equal(prepared(machine({ INSTALLATION_ID: 'local' }).opts({ hub: 'wss://hub.example' })).claim?.name, 'vm');
});

test('the same command again after its claim (its sign-in abandoned): `--name` is the node\'s own name on its hub now, so nothing is claimed and nothing refused; another name still is', async () => {
  const hub = fakeHub();
  const vm = machine();
  const first = prepared(vm.opts({ hub: 'wss://hub.example', name: 'vm-2', socket: hub.socket }));
  assert.deepEqual(await first.put(), { ok: true });
  const env = { AVEN_DIR: vm.dir, ...vm.dotenv() };
  const again = prepared(vm.opts({ env, hub: 'wss://hub.example', name: 'vm-2', socket: hub.socket }));
  assert.equal(again.claim, undefined);
  assert.deepEqual(again.keys, first.keys);
  assert.deepEqual(await again.put(), { ok: true });
  assert.equal(hub.dialled.length, 1, 'claimed once');
  const p = prepareNode(vm.opts({ env, hub: 'wss://hub.example', name: 'vm-3', socket: hub.socket }));
  assert.equal(p.ok, false);
  assert.match((p as { why: string }).why, /--name is the name this node claims at the hub --hub names, and this node is on wss:\/\/hub\.example already/);
});

test('Scenario: No hub at all — no connection and no hub setting; the node gets its key file, HUB_KEY_PATH and, having no name of its own, the host name as INSTALLATION_ID, so that an admission can name it', async () => {
  const hub = fakeHub();
  const vm = machine();
  const node = prepared(vm.opts({ socket: hub.socket }));
  assert.equal(node.claim, undefined);
  assert.equal(node.name, 'vm', 'the host name, where the installation has no name of its own');
  assert.equal(node.fresh, true, 'a key made by this run, written nowhere yet');
  assert.equal(vm.keyFile(), undefined, 'nothing is written before put()');
  assert.equal(existsSync(join(vm.dir, '.env')), false);
  assert.deepEqual(await node.put(), { ok: true });
  assert.deepEqual(hub.dialled, []);
  assert.deepEqual(vm.keyFile(), node.keys);
  assert.equal(statSync(join(vm.dir, KEY_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(vm.dotenv(), { HUB_KEY_PATH: KEY_FILE, INSTALLATION_ID: 'vm' }, 'no HUB_URL: it is listed on no hub');
  assert.equal(statSync(join(vm.dir, '.env')).mode & 0o777, 0o600);
  // a second run reads that key and that name, and writes nothing more
  const again = prepared(vm.opts({ env: { AVEN_DIR: vm.dir, ...vm.dotenv() }, hostname: () => 'another-host', socket: hub.socket }));
  assert.deepEqual(again.keys, node.keys);
  assert.deepEqual([again.name, again.fresh], ['vm', false], 'its name is the one it wrote down, whatever the host is called now');
  const dotenv = readFileSync(join(vm.dir, '.env'), 'utf8');
  assert.deepEqual(await again.put(), { ok: true });
  assert.equal(readFileSync(join(vm.dir, '.env'), 'utf8'), dotenv);
  assert.deepEqual(hub.dialled, []);
});

test('a node with its own name keeps it with no hub: INSTALLATION_ID stays, and a later `--hub` claims that name with that same key', async () => {
  const hub = fakeHub();
  const laptop = machine({ INSTALLATION_ID: 'laptop' });
  const node = prepared(laptop.opts({ socket: hub.socket }));
  assert.deepEqual([node.name, node.fresh], ['laptop', true], 'not the host name `vm`');
  assert.deepEqual(await node.put(), { ok: true });
  assert.deepEqual(laptop.dotenv(), { HUB_KEY_PATH: KEY_FILE }, 'its name is in the environment already');
  // later, on a hub: the key it has
  const later = prepared(laptop.opts({ env: { AVEN_DIR: laptop.dir, INSTALLATION_ID: 'laptop', ...laptop.dotenv() }, hub: 'wss://hub.example', socket: hub.socket }));
  assert.deepEqual([later.name, later.fresh, later.keys], ['laptop', false, node.keys]);
  assert.deepEqual(later.claim, { hub: 'wss://hub.example', name: 'laptop' });
  assert.deepEqual(await later.put(), { ok: true });
  assert.equal(hub.names.get('laptop'), node.keys.signing.public);
  assert.deepEqual(laptop.dotenv(), { HUB_KEY_PATH: KEY_FILE, INSTALLATION_ID: 'laptop', HUB_URL: 'wss://hub.example' });
});

test('a host name that is no hub name is refused with a sentence that says where to name the node, before anything is written', () => {
  const why = (o: JoinOptions): string => {
    const p = prepareNode(o);
    assert.equal(p.ok, false);
    return (p as { why: string }).why;
  };
  for (const host of ['local', 'hub', 'My_Laptop', '']) {
    const vm = machine();
    assert.equal(why(vm.opts({ hostname: () => host })), `${JSON.stringify(host.toLowerCase())} is no hub name ([a-z0-9-]{1,32}, not "local" or "hub"): give this node's name with INSTALLATION_ID. Nothing was claimed or written.`, host);
    assert.deepEqual(readdirSync(vm.dir), []);
  }
  // the host name's first label is what counts, and with a hub the sentence names the flag instead
  assert.equal(prepared(machine().opts({ hostname: () => 'Build-Box.lan.example' })).name, 'build-box');
  assert.match(why(machine().opts({ hub: 'wss://hub.example', hostname: () => 'local' })), /give this node's name with --name\./);
  // an INSTALLATION_ID that is no hub name is refused the same way
  assert.match(why(machine({ INSTALLATION_ID: 'Laptop 2' }).opts({})), /"Laptop 2" is no hub name .*give this node's name with INSTALLATION_ID\./);
});

test('Scenario: A bot already running on the hub — a node with hub settings claims nothing and connects to nothing: the bot keeps its connection', async () => {
  const hub = fakeHub();
  const server = machine();
  const keys = generateKeyFile();
  writeFileSync(join(server.dir, 'server.key'), JSON.stringify(keys), { mode: 0o600 });
  const env = { INSTALLATION_ID: 'server', HUB_URL: 'wss://hub.example', HUB_KEY_PATH: 'server.key' };
  const node = prepared(server.opts({ env: { AVEN_DIR: server.dir, ...env }, socket: hub.socket }));
  assert.deepEqual(node.keys, keys);
  assert.equal(node.claim, undefined);
  assert.deepEqual(await node.put(), { ok: true });
  assert.deepEqual(hub.dialled, []);
  assert.equal(existsSync(join(server.dir, '.env')), false, 'its settings are there already: nothing to write');
  // the same hub named again is no new hub
  assert.equal(prepared(server.opts({ env: { AVEN_DIR: server.dir, ...env }, hub: 'wss://hub.example', socket: hub.socket })).claim, undefined);
});

test('refused before anything: another hub than the node is on, HUB_URL without its key file, --name with no claim, a name no hub takes, a key file that is not one', () => {
  const vm = machine();
  const why = (o: JoinOptions): string => {
    const p = prepareNode(o);
    assert.equal(p.ok, false);
    return (p as { why: string }).why;
  };
  assert.match(why(vm.opts({ env: { AVEN_DIR: vm.dir, HUB_URL: 'wss://hub.example' }, hub: 'wss://other.example' })), /on wss:\/\/hub\.example already, and --hub names wss:\/\/other\.example/);
  assert.match(why(vm.opts({ env: { AVEN_DIR: vm.dir, HUB_URL: 'wss://hub.example' } })), /HUB_URL is set, but there is no key file/);
  assert.match(why(vm.opts({ name: 'vm' })), /--name is the name this node claims at the hub --hub names, and no --hub is given/);
  assert.match(why(vm.opts({ hub: 'https://hub.example' })), /--hub must be the hub's wss:\/\/ address/);
  assert.match(why(vm.opts({ hub: 'wss://hub.example', hostname: () => 'local' })), /"local" is no hub name.*give this node's name with --name/);
  assert.match(why(vm.opts({ hub: 'wss://hub.example', name: 'Vm_1' })), /"Vm_1" is no hub name/);
  // the host name's first label, lower-cased
  assert.equal(prepared(vm.opts({ hub: 'wss://hub.example', hostname: () => 'Build-Box.lan.example' })).claim?.name, 'build-box');
  writeFileSync(join(vm.dir, KEY_FILE), '{"v": 1}');
  assert.match(why(vm.opts({ hub: 'wss://hub.example' })), /is not a key file of `orch hub keygen`/);
});

test('claimName: the hub\'s refusals by their close reason; a hub that never answers is given up after the timeout', async () => {
  const keys = generateKeyFile();
  const held = fakeHub({ names: { laptop: keys.signing.public } });
  assert.deepEqual(await claimName({ hub: 'wss://hub.example', name: 'vm', keys, socket: held.socket }), { ok: false, refusal: 'key holds a name' });
  assert.deepEqual(await claimName({ hub: 'wss://hub.example', name: 'laptop', keys, socket: held.socket }), { ok: true }, 'its own name again');
  assert.deepEqual(await claimName({ hub: 'wss://hub.example', name: 'vm', keys, socket: fakeHub({ reserved: { vm: [OTHER.signing.public] } }).socket }), { ok: false, refusal: 'reserved' });
  assert.deepEqual(await claimName({ hub: 'wss://hub.example', name: 'vm', keys, socket: () => { throw new Error('ECONNREFUSED'); } }), { ok: false, refusal: 'the hub cannot be reached (ECONNREFUSED)' });
  const silent = fakeHub({ silent: true });
  assert.deepEqual(await claimName({ hub: 'wss://hub.example', name: 'vm', keys, socket: silent.socket, timeoutMs: 20 }), { ok: false, refusal: 'the hub did not answer' });
  assert.deepEqual(silent.closedByClient, [1000]);
  assert.ok(CLAIM_TIMEOUT_MS >= 10_000);
});

test('setEnvLines: every line that sets a key is replaced, `export` forms included; a new file is 0600', () => {
  const dir = freshDir();
  const path = join(dir, '.env');
  setEnvLines(path, { HUB_KEY_PATH: KEY_FILE });
  assert.equal(readFileSync(path, 'utf8'), `HUB_KEY_PATH=${KEY_FILE}\n`);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  writeFileSync(path, 'export HUB_URL=wss://old.example\nHUB_URL=wss://older.example\n#HUB_URL=wss://commented.example\n');
  setEnvLines(path, { HUB_URL: 'wss://hub.example' });
  assert.equal(readFileSync(path, 'utf8'), 'HUB_URL=wss://hub.example\nHUB_URL=wss://hub.example\n#HUB_URL=wss://commented.example\n');
});
