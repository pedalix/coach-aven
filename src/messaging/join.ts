// The fresh-machine step of `aven org create` and `aven org join` (OpenSpec `node-login`, tasks 1.4 and 10.1; design
// D4): a machine that holds no hub name, given `--hub`, claims its name there before anything else is written. The
// order is the point:
//
//   a key made in memory (keygen.ts) → ONE connection that claims the name (`--name`, the host name by default) →
//   only then the key file (0600) and `INSTALLATION_ID`, `HUB_URL`, `HUB_KEY_PATH` in the installation's `.env`
//
// so that a taken name leaves no key file and no setting behind, and a machine never names in its `.env` a hub name
// it does not hold. A name the hub reserves for other keys is taken as much as a claimed one: nothing is written. A
// hub with closed registration claims nothing: its `reserved` entry is printed, as `orch hub keygen` prints it, and
// the key file is kept (with `HUB_KEY_PATH`, never `HUB_URL`) so that the printed entry names a key that still exists
// when its operator has reserved the name and the command runs again.
//
// A claim never renames an installation: an explicit `INSTALLATION_ID` (not the placeholder `local`) is the node's
// name in every address and in its rules, so a claim of any other name, given or the host name, is refused. Run
// again after its claim (an entry not confirmed, say), the same command claims nothing and passes: its `--name` is the
// node's name on that hub now.
//
// Only where no bot holds the node's connection: the step runs only while `HUB_URL` is unset, and the bot opens no hub
// connection without it (messaging/config.ts), so the claim never replaces a running bot's connection. A machine with
// hub settings takes its key from them and claims nothing; one without hub settings and without `--hub` is listed on
// no hub, yet needs a key and a name all the same, since an admission names both: the key file is written for it, with
// `HUB_KEY_PATH`, and the host name as `INSTALLATION_ID` where the installation had no name of its own; a later `--hub`
// claims that name with that same key.
//
// The caller (src/avencli.ts) makes sure that the verb would not be refused, and only then calls `put()`: nothing here
// is claimed or written before that.
import { chmodSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { hostname as osHostname } from 'node:os';
import { dotenvPath, settingPath } from '../paths.js';
import { connectUrl, type HubSocket, type SocketFactory } from './hubclient.js';
import { nextKeyFile, publicHalves } from './keygen.js';
import { INSTALLATION_RE, KEY_RE, parseHubFrame, PROTOCOL_VERSION } from './protocol.js';
import { signChallenge, type KeyFile } from './seal.js';

type Env = Record<string, string | undefined>;

/** The key file a machine without `HUB_KEY_PATH` gets, in its installation directory (relative in `.env`, as settingPath reads it). */
export const KEY_FILE = 'hub-key.json';
/** How long the claim waits for the hub's `hello` or its refusal. */
export const CLAIM_TIMEOUT_MS = 15_000;

/** The claim's outcome: the name is this key's at the hub, or the hub's refusal (its close reason: `name taken`, `closed`, `reserved` …). */
export type Claim = { ok: true } | { ok: false; refusal: string };

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * One connection that claims `name` at `hub` for `keys`, as the bot's client authenticates (hubclient.ts): the
 * challenge answered with the signing key; a `hello` means the hub holds the name for this key now, a close 4003 is
 * its refusal. The connection is closed as soon as either came, and nothing else is sent: no allow list, no listing.
 */
export function claimName(o: { hub: string; name: string; keys: KeyFile; socket?: SocketFactory; timeoutMs?: number }): Promise<Claim> {
  const url = connectUrl(o.hub, o.name);
  const host = new URL(url).host;
  return new Promise((resolve) => {
    let ws: HubSocket | undefined;
    let done = false;
    const finish = (c: Claim): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        ws?.close(1000, c.ok ? 'claimed' : 'refused');
      } catch {
        /* closed already */
      }
      resolve(c);
    };
    const timer = setTimeout(() => finish({ ok: false, refusal: 'the hub did not answer' }), o.timeoutMs ?? CLAIM_TIMEOUT_MS);
    try {
      ws = (o.socket ?? ((u) => new WebSocket(u) as unknown as HubSocket))(url);
    } catch (e) {
      return finish({ ok: false, refusal: `the hub cannot be reached (${errorText(e)})` });
    }
    const socket = ws;
    socket.addEventListener('message', (ev) => {
      let raw: unknown;
      try {
        raw = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      const f = parseHubFrame(raw);
      if (f?.t === 'challenge') {
        const sig = signChallenge(host, o.name, f.nonce, o.keys.signing);
        socket.send(JSON.stringify({ t: 'auth', v: PROTOCOL_VERSION, name: o.name, key: o.keys.signing.public, sig }));
      } else if (f?.t === 'hello') finish({ ok: true });
    });
    socket.addEventListener('close', (ev) => finish({ ok: false, refusal: ev.code === 4003 ? ev.reason || 'refused' : 'the hub cannot be reached' }));
    socket.addEventListener('error', () => {
      /* a close follows */
    });
  });
}

/**
 * Set `KEY=value` lines in a `.env`: every line that sets a key is replaced (dotenv takes the last of several), the
 * others stay as they are and where they are, a key it lacks is appended. Written to a temporary file and renamed
 * into place with the file's own mode, 0600 for a new one: a `.env` holds the installation's secrets.
 */
export function setEnvLines(path: string, values: Readonly<Record<string, string>>): void {
  let text = '';
  let mode = 0o600;
  try {
    text = readFileSync(path, 'utf8');
    mode = statSync(path).mode & 0o777;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
  for (const [k, v] of Object.entries(values)) {
    const sets = new RegExp(`^\\s*(?:export\\s+)?${k}\\s*=`);
    let found = false;
    for (let i = 0; i < lines.length; i++) {
      if (!sets.test(lines[i]!)) continue;
      lines[i] = `${k}=${v}`;
      found = true;
    }
    if (!found) lines.push(`${k}=${v}`);
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${lines.join('\n')}\n`, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

/** The key file at `path`: none when there is no file, a sentence when it is not one of `orch hub keygen`'s. */
function readKeys(path: string): { keys?: KeyFile } | { why: string } {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    return { why: `The key file ${path} cannot be read: ${errorText(e)}` };
  }
  try {
    const k = JSON.parse(text) as KeyFile;
    const half = (h: unknown): boolean => typeof (h as KeyFile['signing'])?.public === 'string' && KEY_RE.test((h as KeyFile['signing']).public) && typeof (h as KeyFile['signing']).private === 'string';
    if (half(k?.signing) && half(k?.encryption)) return { keys: k };
  } catch {
    /* below */
  }
  return { why: `${path} is not a key file of \`orch hub keygen\`: nothing was claimed or written.` };
}

/** What is wrong with `name` as a hub name: the installation's name in every address, which every hub refuses as `local` or `hub`. */
const nameError = (name: string): string | undefined =>
  INSTALLATION_RE.test(name) && name !== 'local' && name !== 'hub' ? undefined : `${JSON.stringify(name)} is no hub name ([a-z0-9-]{1,32}, not "local" or "hub")`;

export interface JoinOptions {
  /** The environment as config.ts loaded it from the installation's `.env`: AVEN_DIR, HUB_URL, HUB_KEY_PATH, INSTALLATION_ID. */
  env: Env;
  /** `--hub`: the hub to put the machine on. */
  hub?: string;
  /** `--name`: the name to claim there. */
  name?: string;
  hostname?: () => string;
  socket?: SocketFactory;
  /** A line for the person at the command line: the `reserved` entry of a closed hub, the name claimed. */
  say?: (text: string) => void;
  timeoutMs?: number;
}

/** A machine made ready to be a node: its name and keys now, and the step that claims and writes, for once the verb is known to go through. */
export interface Prepared {
  /** The node's keys: its key file's, or new ones held in memory until `put()` writes them. */
  keys: KeyFile;
  /** The node's name: what an admission names beside its signing key. */
  name: string;
  /** The keys were made by this run and are written nowhere yet. */
  fresh: boolean;
  /** The name this run claims, and where: only with `--hub` on a machine without hub settings. */
  claim?: { hub: string; name: string };
  /** Claim the name (when `claim` is set), then write what the machine lacks: its key file, its settings. Nothing written on a refusal but a closed hub's key. */
  put(): Promise<{ ok: true } | { ok: false; why: string }>;
}

/**
 * Before anything is shown, claimed or written: the node's key and whether this run claims a name. Refused, with one
 * sentence, where the step could not run as asked: a key file that is not one, `HUB_URL` without its key file, a
 * `--hub` other than the hub the node is on, `--name` with no claim to name (but the node's own name on its hub), a
 * claim that would rename the installation, a name no hub takes.
 */
export function prepareNode(o: JoinOptions): { ok: true; node: Prepared } | { ok: false; why: string } {
  const no = (why: string): { ok: false; why: string } => ({ ok: false, why });
  const env = o.env;
  const raw = env.HUB_KEY_PATH?.trim() || KEY_FILE;
  const keyPath = settingPath(raw, env)!;
  const read = readKeys(keyPath);
  if ('why' in read) return no(read.why);
  const onHub = env.HUB_URL?.trim() || undefined;
  if (onHub && o.hub !== undefined && o.hub !== onHub) return no(`This node is on ${onHub} already, and --hub names ${o.hub}: nothing was claimed or written.`);
  if (onHub && !read.keys) return no(`HUB_URL is set, but there is no key file at ${keyPath}: \`orch hub keygen\` makes one.`);
  const claims = o.hub !== undefined && !onHub;
  const explicit = env.INSTALLATION_ID?.trim();
  /** The installation's own name: its INSTALLATION_ID, unless that is the placeholder every installation starts with. */
  const named = explicit && explicit !== 'local' ? explicit : undefined;
  // `--name` is the node's own name on its hub (`--hub` other than that hub was refused above) when the same command
  // runs again after its claim: nothing to claim, and nothing to refuse.
  if (o.name !== undefined && !claims && !(onHub && o.name === named)) {
    return no(`--name is the name this node claims at the hub --hub names, and ${onHub ? `this node is on ${onHub} already` : 'no --hub is given'}: nothing was claimed or written.`);
  }
  // The name: `--name`, else the installation's own (a claim never renames an installation), else the host's.
  const name = o.name ?? named ?? (o.hostname ?? osHostname)().toLowerCase().split('.')[0]!;
  if (onHub && !named) return no('HUB_URL is set, but INSTALLATION_ID does not say which name this node has there: nothing was claimed or written.');
  let claim: Prepared['claim'];
  if (claims) {
    const hub = o.hub!;
    let proto = '';
    try {
      proto = new URL(hub).protocol;
    } catch {
      /* below */
    }
    if (proto !== 'wss:' && proto !== 'ws:') return no(`--hub must be the hub's wss:// address, not ${JSON.stringify(hub)}.`);
    if (named && name !== named) return no(`This node is named ${named} (INSTALLATION_ID), not ${name}: claim that name with --name ${named}, or change INSTALLATION_ID first. Nothing was claimed or written.`);
    claim = { hub, name };
  }
  const bad = nameError(name);
  if (bad) return no(`${bad}: give this node's name with ${claims ? '--name' : 'INSTALLATION_ID'}. Nothing was claimed or written.`);
  const fresh = !read.keys;
  const keys = read.keys ?? nextKeyFile(undefined, { rotate: false, now: new Date() });
  const say = o.say ?? (() => {});
  const dotenv = dotenvPath(env);
  /** The key file, written only when this run made the key; `wx`: a file that appeared meanwhile is never replaced. */
  const writeKey = (): void => {
    if (!fresh) return;
    writeFileSync(keyPath, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(keyPath, 0o600);
  };
  /** The key file and `HUB_KEY_PATH`: what a node needs to be admitted, on a hub or not. */
  const keepKey = (more: Record<string, string> = {}): void => {
    writeKey();
    const lines = { ...more, ...(env.HUB_KEY_PATH?.trim() ? {} : { HUB_KEY_PATH: raw }) };
    if (Object.keys(lines).length) setEnvLines(dotenv, lines);
  };
  return {
    ok: true,
    node: {
      keys,
      name,
      fresh,
      ...(claim ? { claim } : {}),
      async put() {
        if (!claim) {
          keepKey(named ? {} : { INSTALLATION_ID: name });
          return { ok: true };
        }
        const { hub } = claim;
        const host = new URL(hub).host;
        const c = await claimName({ hub, name, keys, ...(o.socket ? { socket: o.socket } : {}), ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) });
        if (c.ok) {
          writeKey();
          setEnvLines(dotenv, { INSTALLATION_ID: name, HUB_URL: hub, HUB_KEY_PATH: raw });
          say(`${name} is this node's name at ${host} now: its key is in ${keyPath}, and .env names the hub, the name and the key file. The bot connects to the hub when it starts.`);
          return { ok: true };
        }
        if (c.refusal === 'closed') {
          keepKey();
          say(publicHalves(name, keys));
          return no(`${host} claims no new names: its operator reserves ${name} with the entry above, then run this command again. The key is kept in ${keyPath}.`);
        }
        if (c.refusal === 'name taken') return no(`The name ${name} is taken at ${host}: choose another with --name. Nothing was written.`);
        if (c.refusal === 'reserved') return no(`The name ${name} is reserved at ${host} for other keys: choose another with --name. Nothing was written.`);
        if (c.refusal === 'key holds a name') return no(`This node's key holds another name at ${host}: give that name with --name. Nothing was written.`);
        return no(`${name} could not be claimed at ${host}: ${c.refusal}. Nothing was written.`);
      },
    },
  };
}
