// People's sign-ins on a node: how it makes, keeps, renews and ends them (OpenSpec `organisation-membership`, design
// D2, D2a, D4, D5, D9, D10). A sign-in says who a person is; it makes no node a member node and keeps none one (the
// organisation's admission does: `orgs.ts`). It exists only where the organisation's entry names a provider. The pure
// half is beside it: the proof and its verification (`proof.ts`), the provider's keys (`keys.ts`); the one OIDC round
// trip is `src/oidc.ts`. This file is the sign-ins' files and the network: the `aven` command line and the bot call
// it, and hand it the installation directory, the node's signing key, `RULES`, and how the person is shown things.
//
// `signins/<org>/<digest>.json`, one file per sign-in (directory 0700, file 0600, a temporary file renamed into
// place): the proof (the first ID token and the newest), the refresh token, and the end. The digest is taken over
// where it was made and for whom: on this machine (its command line, and its own chat where that tells nobody apart:
// D13) and the proven e-mail, or a chat identity alone. So two people at one command line keep two files, a chat person
// keeps one whatever account they sign in as (D9), and the command line and the bot write the same file only for the
// machine's user. Log lines name the organisation, the person and a fingerprint of the first token, never a token, a
// code, a verifier or a refresh token.
//
// A sign-in (D1, D2a, D5): the authorization code with PKCE against the issuer the entry names and the organisation's public
// client, a `nonce` that commits to the organisation's id, the node's signing key and 32 fresh random bytes, and a
// fresh authentication (`prompt=login`, `max_age=0`); `offline_access` only where the discovery document lists it.
// The code comes back at the loopback listener (`loopback()`: the fixed port, listening only while one sign-in
// waits, ten minutes, one use) or through the hub's page (`hubPage()`: the hub client hands it the frame, and the
// sign-in that waits for that state takes it, once). The node keeps a sign-in only when the tokens verify as a
// proof OF THIS NODE (`verifyProof` with its own key), as every other node will verify them. It compares no
// addresses (D9): a sign-in is kept for whoever started it, under the account that completed it.
//
// Renewal (D2): at half the lifetime, for as long as the provider answers, keeping the first token and the newest;
// a renewed token counts only with the first's `auth_time` (the verifier says so), so a sign-in whose first token names
// none is never renewed, and the person reads that when they sign in; a refused refresh ends renewing
// and the sign-in lapses at its end; an unreachable provider is tried again with a growing delay. No clock of the
// node's own bounds it: the provider does (R2), and a disabled account's refresh is refused (R4). The operators are
// told, for a sign-in made at the command line, when an hour is left without a renewal and when it lapsed.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join as joinPath } from 'node:path';
import { log as defaultLog } from '../log.js';
import { pkce, publicClient, type PublicClient } from '../oidc.js';
import type { SignInAnswer } from '../messaging/protocol.js';
import { installDir } from '../paths.js';
import { hasProvider, orgNameError, type ProvidedEntry } from './entry.js';
import { keysOf } from './keys.js';
import { ownDir, pinsIn, signinsDir, writeAtomic, type Context } from './orgs.js';
import { keyIds, commitment, noProvider, verifyProof, type KeysOf, type Proof, type Verdict, type Verified } from './proof.js';

/**
 * The loopback listener's port: fixed, because providers such as Cognito match a callback address exactly (D5), so
 * every organisation registers it and it cannot move once it shipped. None of the repo's own tools uses it (the web
 * chat and `npm run preview` take 8787 to 8799, the sources daemon 3416).
 */
export const SIGNIN_PORT = 8735;
/** How long a sign-in's address works, and the loopback listener waits. */
export const SIGNIN_WAIT_MS = 10 * 60_000;
/** A command-line sign-in this close to its end without a renewal is told to the operators. */
export const NOTICE_BEFORE_MS = 60 * 60_000;
/** An unreachable provider is asked again after 1, 2, 4 … minutes, at most every 30. */
export const RETRY_FIRST_MS = 60_000;
export const RETRY_MAX_MS = 30 * 60_000;

const H = 60 * 60_000;

// ── the files ───────────────────────────────────────────────────────────────────────────────────

/** For whom a sign-in made on this machine is kept: at its command line, or in its own chat where that tells nobody apart (D13). */
export const MACHINE = 'cli';

/** A sign-in kept on the node (D4). */
export interface SignInFile {
  v: 1;
  /** For whom it is kept: `cli` for the machine's user (`MACHINE`), else the chat identity that started it (`slack:U123`). */
  for: string;
  /** The person it proves: its e-mail, lower-cased. */
  person: string;
  proof: Proof;
  refreshToken?: string;
  /** When the proof ends (ms): its newest token's issue time and the entry's `signInHours`, which `hours` was then. */
  until: number;
  hours: number;
  /** Its first token names no `auth_time`, so nothing ties a renewed one to it: it lasts until `until`, and the person read so at the sign-in. */
  once?: true;
  /** Why renewing ended (the provider refused, or its renewed token was not this sign-in's): it lapses at `until`. */
  ended?: string;
  /** The provider could not be reached: the tries so far, and not before when the next (ms). */
  tries?: number;
  retryAt?: number;
  /** The notices given, each once: an hour left, the lapse. */
  told?: ('hour' | 'lapse')[];
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const enoent = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT';

/**
 * The file of a sign-in: the digest of whom it is kept for (D4). The machine's user is told apart by the proven
 * e-mail, as two people share one command line; a chat identity is one file whatever account it proves (D9), so its
 * next sign-in takes the place of the earlier one.
 */
export const signInDigest = (forWho: string, person: string): string =>
  createHash('sha256').update(forWho === MACHINE ? `cli\n${person.toLowerCase()}` : `chat\n${forWho}`).digest('base64url');

/** What a log line may name of a sign-in: a fingerprint of its first token, never the token. */
export const fingerprintOf = (proof: Proof): string => createHash('sha256').update(proof.first).digest('hex').slice(0, 8);

/**
 * The sign-ins kept for `org`. With `hours`, the `signInHours` of the entry in force, each one's end is what every
 * other node counts by that entry, also where the hours changed since the file was written: no file is rewritten for it.
 */
function readSignIns(dir: string, org: string, hours?: number): { file: string; s: SignInFile }[] {
  const d = signinsDir(dir, org);
  let names: string[];
  try {
    names = readdirSync(d);
  } catch (e) {
    if (enoent(e)) return [];
    throw e;
  }
  return names.filter((n) => n.endsWith('.json')).flatMap((n) => {
    const file = joinPath(d, n);
    try {
      const s = JSON.parse(readFileSync(file, 'utf8')) as SignInFile;
      if (s.v !== 1 || typeof s.person !== 'string' || typeof s.until !== 'number' || !isObject(s.proof)) return [];
      const was = typeof s.hours === 'number' ? s.hours : hours;
      return [{ file, s: hours === undefined || was === undefined || was === hours ? s : { ...s, until: s.until + (hours - was) * H, hours } }];
    } catch {
      return []; // a file that does not parse proves nothing; the next sign-in of its person replaces it
    }
  });
}

function writeSignIn(dir: string, org: string, s: SignInFile): void {
  ownDir(signinsDir(dir));
  ownDir(signinsDir(dir, org));
  writeAtomic(joinPath(signinsDir(dir, org), `${signInDigest(s.for, s.person)}.json`), s);
}

// ── what every call is given ────────────────────────────────────────────────────────────────────

type Log = Pick<typeof defaultLog, 'info' | 'warn'>;
export interface Deps {
  /** The installation directory; `AVEN_DIR`'s (src/paths.ts) by default. */
  dir?: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: Log;
  /** A notice to the node's operators: the bot's `alertOps`; without it, a log line (a node with no alert channel). */
  alert?: (text: string) => void;
  /** The provider's keys: the bot hands in the `keysOf` its verifier holds; by default one kept here (`sharedKeys`). */
  keys?: KeysOf;
}
export interface SignInDeps extends Deps {
  /** The node's signing key: the Ed25519 public half of its key file, as `orch hub keygen` writes it. */
  signingKey: string;
  /** Hand the sign-in's address to the person: open the browser, print it for another device, or answer it in their chat. */
  open: (url: URL) => void;
  /** A line for the person at the command line: the entry before the browser opens, a note after. */
  say?: (line: string) => void;
  /**
   * For whom the sign-in is kept: the machine's user (`MACHINE`, the default: the command line, and the machine's
   * own chat) or the chat identity that started it (`slack:U123`). The account that completes it is what the
   * provider proves; it is compared with nothing the chat knows of that person (D9).
   */
  for?: string;
}

// One cache of the provider's keys for every call given none, while the `fetch` and the clock stay the same: the
// limits of keys.ts (hourly, and at most once per five minutes on an unknown id) count per cache, so one made per
// verification would read the provider's keys for every sign-in a renewal pass renews.
let shared: { fetch: typeof fetch; now: () => number; keys: KeysOf } | undefined;
function sharedKeys(fetchFn: typeof fetch, now: () => number): KeysOf {
  if (shared?.fetch !== fetchFn || shared.now !== now) shared = { fetch: fetchFn, now, keys: keysOf(fetchFn, now) };
  return shared.keys;
}

function resolved(d: Deps): Required<Deps> {
  const log = d.log ?? defaultLog;
  const fetchFn = d.fetch ?? fetch;
  const now = d.now ?? Date.now;
  return { dir: d.dir ?? installDir(), fetch: fetchFn, now, log, alert: d.alert ?? ((t) => log.warn(t)), keys: d.keys ?? sharedKeys(fetchFn, now) };
}

export type Outcome = { ok: true; org: string; id: string; person: string; until: number; note?: string } | { ok: false; why: string };
const refused = (why: string): { ok: false; why: string } => ({ ok: false, why });
const RULES_OFF = "A sign-in needs the node's rules: set RULES=1 first. An organisation's people reach a node only through its rules.";

// ── the code's way back (D5) ────────────────────────────────────────────────────────────────────

/** Where one sign-in's code comes back, ready: the address for the provider, and the wait. */
export interface Callback {
  /** The redirect address the provider sends the browser to. */
  uri: string;
  /** What the state begins with: `<installation>.` on the hub's page (D5); nothing at the loopback. */
  statePrefix?: string;
  /** The authorization response (its query) that carries `state`; rejects when `until` (ms) has passed. */
  receive(state: string, until: number): Promise<URLSearchParams>;
  /** No longer wait: the listener closes. */
  close(): void;
}
/** How a sign-in's code comes back, made ready only once the sign-in starts: `loopback()`, or the hub's page (block 4). */
export type Redirect = () => Promise<Callback>;

/** Why a sign-in ended without an answer: said to whoever waits for it, at the command line and in a chat. */
export const EXPIRED = 'Nobody completed the sign-in within ten minutes.';
export const ABANDONED = 'The sign-in was abandoned.';

/**
 * The loopback listener (D5): `http://localhost:<port>/signin`, on 127.0.0.1 and ::1 only, listening from the moment
 * a sign-in starts until its answer came (one use) or its ten minutes passed (`now` is the clock of that deadline).
 * A request with another state is refused and the sign-in keeps waiting; a late one is refused and ends it; after
 * the answer, nothing listens. Both loopback addresses, because a browser may try ::1 first for `localhost`: another
 * local process holding [::1]:<port> would get the code and the state, and show a page of its choosing right after a
 * real sign-in. A machine without IPv6 has no ::1 to hold; one whose ::1 port is taken refuses as for 127.0.0.1.
 */
export function loopback(o: { port?: number; now?: () => number } = {}): Redirect {
  const now = o.now ?? Date.now;
  return async () => {
    let waiting: { state: string; until: number; resolve: (q: URLSearchParams) => void; reject: (e: Error) => void } | undefined;
    let timer: NodeJS.Timeout | undefined;
    const servers: Server[] = [];
    const handler = (req: IncomingMessage, res: ServerResponse): void => {
      const page = (status: number, text: string): void =>
        void res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close' }).end(`${text}\n`);
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (url.pathname !== '/signin' || !waiting) return page(404, 'No sign-in waits here.');
      if (now() >= waiting.until) {
        page(410, 'This sign-in address has expired: start the sign-in again.');
        return stop(new Error(EXPIRED));
      }
      if (url.searchParams.get('state') !== waiting.state) return page(400, 'This answer is not for the sign-in that waits here.');
      page(200, 'The sign-in came back to the node: its command line says the rest. You can close this page.');
      const w = waiting;
      stop();
      w.resolve(url.searchParams);
    };
    const stop = (e?: Error): void => {
      clearTimeout(timer);
      const w = waiting;
      waiting = undefined;
      for (const s of servers) {
        s.close();
        s.closeIdleConnections();
      }
      if (w && e) w.reject(e);
    };
    /** Listen on `host`; false where the machine has no such address (no IPv6), a sentence when the port is taken. */
    const listen = (port: number, host: string): Promise<boolean> =>
      new Promise((resolve, reject) => {
        const s = createServer(handler);
        s.once('error', (e: NodeJS.ErrnoException) => {
          if (host === '::1' && (e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT')) return resolve(false);
          reject(new Error(`The sign-in's loopback port ${port} cannot be opened (${e.code ?? e.message}).`));
        });
        s.listen(port, host, () => (servers.push(s), resolve(true)));
      });
    await listen(o.port ?? SIGNIN_PORT, '127.0.0.1');
    const port = (servers[0]!.address() as { port: number }).port;
    try {
      await listen(port, '::1');
    } catch (e) {
      stop();
      throw e;
    }
    return {
      uri: `http://localhost:${port}/signin`,
      receive: (state, until) =>
        new Promise<URLSearchParams>((resolve, reject) => {
          waiting = { state, until, resolve, reject };
          timer = setTimeout(() => stop(new Error(EXPIRED)), Math.max(0, until - now()));
          timer.unref();
        }),
      close: () => stop(new Error(ABANDONED)),
    };
  };
}

/** A node's way back through its hub's sign-in page (D5). */
export interface HubPage {
  /** The page's address: what an organisation registered with its provider once, beside the loopback's. */
  uri: string;
  /** How a sign-in's code comes back there: every sign-in begun with it waits for its own state. */
  redirect: Redirect;
  /**
   * An answer the hub handed over (a `signin` frame: hubclient.ts): to the sign-in that waits for its state, once.
   * False when none does, and then nothing follows: a state this node did not issue, one answered already, one
   * whose ten minutes passed, one from before a restart.
   */
  deliver(answer: SignInAnswer): boolean;
}

/**
 * The hub's page as a way back (D5): `https://<hub>/signin`, with a state that begins with this installation's name,
 * so the page knows whose connection to hand the answer to. Nothing listens here: the bot's own connection to the
 * hub brings the answer, and it reaches a sign-in only by the state that sign-in drew, within its ten minutes, once.
 * Whoever sends another state (somebody else's code, a guess) reaches nothing, and a matching state would still fail
 * the exchange without the verifier, which never leaves `begin`'s result. Over TLS only: the page carries the code.
 */
export function hubPage(hub: string, installation: string, o: { now?: () => number } = {}): HubPage {
  const now = o.now ?? Date.now;
  const at = new URL(hub);
  if (at.protocol !== 'wss:' && at.protocol !== 'https:') throw new Error(`The hub ${at.host} is not reached over TLS: a sign-in comes back through a hub's page over https only.`);
  const uri = `https://${at.host}/signin`;
  const waiting = new Map<string, { resolve: (q: URLSearchParams) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  /** The sign-in that waits for `state`, no longer waiting. */
  const take = (state: string | undefined): { resolve: (q: URLSearchParams) => void; reject: (e: Error) => void } | undefined => {
    const w = state === undefined ? undefined : waiting.get(state);
    if (!w) return undefined;
    waiting.delete(state!);
    clearTimeout(w.timer);
    return w;
  };
  return {
    uri,
    redirect: async () => {
      let mine: string | undefined;
      return {
        uri,
        statePrefix: `${installation}.`,
        receive: (state, until) =>
          new Promise<URLSearchParams>((resolve, reject) => {
            mine = state;
            const timer = setTimeout(() => take(state)?.reject(new Error(EXPIRED)), Math.max(0, until - now()));
            timer.unref();
            waiting.set(state, { resolve, reject, timer });
          }),
        close: () => take(mine)?.reject(new Error(ABANDONED)),
      };
    },
    deliver: (answer) => {
      const w = take(answer.state);
      if (!w) return false;
      const q = new URLSearchParams({ state: answer.state });
      for (const k of ['code', 'error', 'iss'] as const) if (answer[k] !== undefined) q.set(k, answer[k]);
      w.resolve(q);
      return true;
    },
  };
}

// ── a sign-in: begin, complete, keep ────────────────────────────────────────────────────────────

/** A sign-in that waits for its code. The verifier, the salt and the nonce stay in it: never logged, never sent but to the provider. */
export interface Pending {
  entry: ProvidedEntry;
  /** The authorization address: what the person's browser opens. */
  url: URL;
  state: string;
  redirectUri: string;
  /** Until when the address works (ms). */
  until: number;
  readonly verifier: string;
  readonly salt: string;
  readonly nonce: string;
  client: PublicClient;
}

/**
 * Begin a sign-in (D1, D2a): a PKCE verifier, a state, 32 random bytes of salt, the nonce as the commitment to the
 * organisation's id, the node's signing key and the salt; the address asks for `openid email` (and `offline_access`
 * where the discovery document lists it), `prompt=login` and `max_age=0`. Throws when discovery fails.
 */
export async function begin(entry: ProvidedEntry, callback: Pick<Callback, 'uri' | 'statePrefix'>, deps: Deps & { signingKey: string }): Promise<Pending> {
  const c = resolved(deps);
  const salt = randomBytes(32).toString('base64url');
  const nonce = commitment(entry.key, deps.signingKey, salt);
  const verifier = pkce.verifier();
  const state = `${callback.statePrefix ?? ''}${pkce.state()}`;
  const client = publicClient({ issuer: entry.issuer, clientId: entry.clientId, fetch: c.fetch, now: c.now });
  const scope = (await client.scopesSupported()).includes('offline_access') ? 'openid email offline_access' : 'openid email';
  const url = await client.authorizationUrl({
    redirectUri: callback.uri, scope, state, nonce, codeChallenge: await pkce.challenge(verifier), params: { prompt: 'login', max_age: '0' },
  });
  return { entry, url, state, redirectUri: callback.uri, until: c.now() + SIGNIN_WAIT_MS, verifier, salt, nonce, client };
}

/** A sign-in completed: the proof that verified as this node's, what it says, the `signInHours` its end was counted with, and the refresh token where the provider gave one. */
export type Completed = { ok: true; proof: Proof; verified: Verified; hours: number; refreshToken?: string } | { ok: false; why: string };

/** The proof verified under the entry and the node's own key, as any other node verifies it; `unreachable` when the provider's keys could not be read. */
async function verifyOwn(proof: Proof, entry: ProvidedEntry, signingKey: string, c: Required<Deps>): Promise<Verdict & { unreachable?: true }> {
  let keys;
  try {
    keys = await c.keys(entry, keyIds(proof));
  } catch (e) {
    return { ok: false, why: (e as Error).message, unreachable: true };
  }
  return verifyProof(proof, { entry, keys, presenterKey: signingKey, now: c.now() });
}

/**
 * Complete a sign-in with the authorization response: within its ten minutes, for its state, the code exchanged
 * with its verifier (openid-client checks the nonce), then `verifyProof` with the node's own key. Nothing is kept
 * here; a refusal is one sentence that carries no code and no token.
 */
export async function complete(p: Pending, response: URLSearchParams, deps: Deps & { signingKey: string }): Promise<Completed> {
  const c = resolved(deps);
  const no = (why: string): Completed => refused(`The sign-in to ${p.entry.name} did not verify: ${why}`);
  if (c.now() >= p.until) return refused(EXPIRED);
  if (response.get('state') !== p.state) return no('the answer is not for this sign-in.');
  const error = response.get('error');
  if (error) return refused(`The provider of ${p.entry.name} refused the sign-in (${error}).`);
  let tokens;
  try {
    tokens = await p.client.exchange(new URL(`${p.redirectUri}?${response.toString()}`), { state: p.state, nonce: p.nonce, codeVerifier: p.verifier });
  } catch (e) {
    return no(`${(e as Error).message}.`);
  }
  const proof: Proof = { v: 1, org: p.entry.key, salt: p.salt, first: tokens.idToken };
  const v = await verifyOwn(proof, p.entry, deps.signingKey, c);
  if (!v.ok) return no(v.why);
  return { ok: true, proof, verified: v.proof, hours: p.entry.signInHours, ...(tokens.refreshToken && v.proof.renewable ? { refreshToken: tokens.refreshToken } : {}) };
}

/** Whom a sign-in is kept for, in words: the machine's user's is made at its command line or in its own chat (D13). */
const where = (forWho: string): string => (forWho === MACHINE ? 'on this machine' : `for ${forWho}`);

/**
 * Keep a completed sign-in in its file, for the machine's user (`MACHINE`) or the chat identity that started it, and
 * log it without a token. The line names both: whoever completes an address somebody else started is the account
 * that person now holds here (D9), and the log is where the node's operator sees it.
 */
export function keep(org: string, forWho: string, done: Extract<Completed, { ok: true }>, deps: Deps = {}): SignInFile {
  const c = resolved(deps);
  const s: SignInFile = {
    v: 1, for: forWho, person: done.verified.person, proof: done.proof, until: done.verified.until, hours: done.hours,
    ...(done.refreshToken ? { refreshToken: done.refreshToken } : {}),
    ...(done.verified.renewable ? {} : { once: true }),
  };
  writeSignIn(c.dir, org, s);
  c.log.info(`organisation ${org}: ${s.person} signed in ${where(forWho)}, sign-in ${fingerprintOf(s.proof)}, until ${new Date(s.until).toISOString()}${!done.verified.renewable ? ', not to be renewed' : done.refreshToken ? '' : ', without a refresh token'}`);
  return s;
}

/** One sign-in, from the callback's start to its close: the address handed to the person, the answer awaited and completed. */
async function signInWith(entry: ProvidedEntry, redirect: Redirect, deps: SignInDeps): Promise<Completed> {
  let cb: Callback;
  try {
    cb = await redirect();
  } catch (e) {
    return refused((e as Error).message);
  }
  try {
    const p = await begin(entry, cb, deps);
    const answer = cb.receive(p.state, p.until);
    // Where `open` throws, nothing awaits the answer, and the close below rejects it: handled here, or the process
    // that asked (the command line, the bot) would die of an unhandled rejection after its refusal.
    answer.catch(() => {});
    deps.open(p.url);
    return await complete(p, await answer, deps);
  } catch (e) {
    return refused(`The sign-in to ${entry.name} did not complete: ${(e as Error).message}`);
  } finally {
    cb.close();
  }
}

function failed(c: Required<Deps>, org: string, forWho: string, why: string): Outcome {
  c.log.warn(`organisation ${org}: a sign-in ${where(forWho)} failed: ${why}`);
  return refused(why);
}

// ── sign in and out (D9, D10) ───────────────────────────────────────────────────────────────────

/**
 * Sign in on an organisation the node holds, at the command line or from a chat (`deps.for`), where its entry names a
 * provider. On this machine another person keeps another file and the same person replaces their own; a chat identity
 * keeps one, whatever account completes it, and its next sign-in takes that one's place (D9). It reads `orgs.json`
 * again once the sign-in came back: ten minutes may have passed, and a node that left the organisation meanwhile, or
 * took an entry that names another provider, keeps nothing of a sign-in at the old one.
 */
export async function signIn(org: string, redirect: Redirect, deps: SignInDeps & { rules: boolean }): Promise<Outcome> {
  const c = resolved(deps);
  const forWho = deps.for ?? MACHINE;
  if (!deps.rules) return refused(RULES_OFF);
  const bad = orgNameError(org);
  if (bad) return refused(`Nobody signed in: ${bad}.`);
  const entry = pinsIn(c.dir).get(org)?.entry;
  if (!entry) return refused(`This node does not hold ${org}: its operator joins it first, with \`aven org join\`.`);
  if (!hasProvider(entry)) return refused(`${noProvider(org)} \`aven org provider ${org}\` names one, on the node that keeps the key of ${org}.`);
  deps.say?.(`Signing in to ${org} at ${new URL(entry.issuer).host}: the browser opens there.`);
  const done = await signInWith(entry, redirect, deps);
  if (!done.ok) return failed(c, org, forWho, done.why);
  const now = pinsIn(c.dir).get(org)?.entry;
  if (now?.key !== entry.key) return failed(c, org, forWho, `This node left ${org} while the sign-in waited: nothing is kept.`);
  if (now.issuer !== entry.issuer || now.clientId !== entry.clientId) return failed(c, org, forWho, `The provider of ${org} changed while the sign-in waited: nothing is kept. Sign in again.`);
  const s = keep(org, forWho, done, deps);
  const notes = [
    ...(done.verified.note ? [done.verified.note] : []),
    ...(done.verified.renewable ? [] : [`The provider of ${org} does not say when somebody signed in (\`auth_time\`), so this sign-in is not renewed: it ends at ${new Date(s.until).toISOString()}.`]),
  ];
  for (const n of notes) deps.say?.(n);
  return { ok: true, org, id: entry.key, person: s.person, until: s.until, ...(notes.length ? { note: notes.join(' ') } : {}) };
}

/**
 * Sign out of an organisation (D9): the sign-ins kept for `forWho`, each with its refresh token, and nobody else's.
 * A chat identity has one. The machine's user (`MACHINE`: its command line and its own chat, which tells nobody
 * apart, D13) has one per account signed in there, and all of them go: that chat cannot say which is whose. The
 * node stays in the organisation: only `leave` ends that. Answers the accounts signed out, none when there were
 * none.
 */
export function signOut(org: string, forWho: string, deps: Deps = {}): { ok: true; people: string[] } | { ok: false; why: string } {
  const c = resolved(deps);
  const bad = orgNameError(org);
  if (bad) return refused(`Nothing signed out: ${bad}.`);
  const own = readSignIns(c.dir, org).filter(({ s }) => s.for === forWho);
  for (const { file, s } of own) {
    rmSync(file, { force: true });
    c.log.info(`organisation ${org}: ${s.person} signed out ${where(forWho)}, sign-in ${fingerprintOf(s.proof)} deleted`);
  }
  return { ok: true, people: own.map(({ s }) => s.person) };
}

// ── the bot's side ──────────────────────────────────────────────────────────────────────────────

/** What an envelope carries for somebody signed in here: the proof, and the e-mail it proves. */
export interface Carried {
  proof: Proof;
  person: string;
}

/**
 * The proof an envelope for `person` carries in a context (D10): of their own sign-in on this node, while it is in
 * force (a chat identity's, or the machine's of that e-mail); none for anybody else, and none for nobody. A proof names
 * one person, so an envelope for Sam never carries Mira's.
 */
export function proofFor(ctx: Context, person: string | undefined, deps: Deps = {}): Carried | undefined {
  if (person === undefined) return undefined;
  const c = resolved(deps);
  const s = readSignIns(c.dir, ctx.name, ctx.entry.signInHours).map((x) => x.s)
    .find((x) => x.until > c.now() && x.proof.org === ctx.id && (x.for === person || (x.for === MACHINE && x.person === person.toLowerCase())));
  return s && { proof: s.proof, person: s.person };
}

/**
 * The machine's own chat (D13): the person who signed the node in at its command line in `ctx`, when exactly one
 * did and that sign-in is in force. The chat of a machine with one local person tells nobody apart, so toward other
 * nodes that person counts as this one: the same answer the command line gives without `--as`. With nobody or
 * several signed in there, undefined: the chat's asks then carry no proof.
 */
export function commandLineSigner(ctx: Context, deps: Deps = {}): string | undefined {
  const people = machineUsers(ctx, deps);
  return people.length === 1 ? people[0] : undefined;
}

/** The accounts signed in under `forWho` in `ctx` with a sign-in in force, by name: one at most for a chat identity. */
export function accountsOf(ctx: Context, forWho: string, deps: Deps = {}): { person: string; until: number }[] {
  const c = resolved(deps);
  const now = c.now();
  return readSignIns(c.dir, ctx.name, ctx.entry.signInHours)
    .map((x) => x.s)
    .filter((s) => s.for === forWho && s.until > now && s.proof.org === ctx.id)
    .map((s) => ({ person: s.person, until: s.until }))
    .sort((a, b) => a.person.localeCompare(b.person));
}

/** The accounts signed in on this machine in `ctx`: its command line's and its own chat's (D13). */
export const machineUsers = (ctx: Context, deps: Deps = {}): string[] => accountsOf(ctx, MACHINE, deps).map((a) => a.person);

/** A sign-in as `aven status` shows it: whom it proves, where it was made, when it ends, and whether it renews. */
export interface SignInStatus {
  for: string;
  person: string;
  until: number;
  renewing: boolean;
  /** Never renewed, as the person read when they signed in: its provider's tokens name no `auth_time`. */
  once?: true;
  ended?: string;
  fingerprint: string;
}

/** Every sign-in kept for `org` on this node, the soonest end first; none for a name that is no organisation's. */
export function signInsOf(org: string, deps: Deps = {}): SignInStatus[] {
  const c = resolved(deps);
  if (orgNameError(org)) return [];
  return readSignIns(c.dir, org, pinsIn(c.dir).get(org)?.entry.signInHours)
    .map(({ s }) => ({ for: s.for, person: s.person, until: s.until, renewing: !s.ended && !!s.refreshToken, ...(s.once ? { once: true as const } : {}), ...(s.ended ? { ended: s.ended } : {}), fingerprint: fingerprintOf(s.proof) }))
    .sort((a, b) => a.until - b.until);
}

/** The delay before the `tries`-th try again: 1, 2, 4 … minutes, at most 30. */
export const retryDelay = (tries: number): number => Math.min(RETRY_FIRST_MS * 2 ** (tries - 1), RETRY_MAX_MS);

/**
 * One pass of renewal over the contexts the node counts: the bot runs it on its minute sweep. A sign-in past half
 * its lifetime is renewed with its refresh token (when renewing has not ended and no retry waits); the renewed
 * proof keeps the first token, gains the newest, and must verify as this node's (the first's `auth_time` included).
 * For a sign-in made at the command line, the operators are told once when an hour is left, and once at the lapse;
 * never for one the person was told will not be renewed (`once`).
 *
 * Only a sign-in made in the context's own organisation: a bot that still holds the context it read before a leave
 * and a join of another organisation of that name would otherwise send the new stay's refresh token to the old issuer. One sign-in that fails (a leave that deleted its directory meanwhile, a disk error) is one log
 * line, and the pass goes on to the others.
 */
export async function renewSignIns(contexts: readonly Context[], deps: Deps & { signingKey: string }): Promise<void> {
  const c = resolved(deps);
  for (const ctx of contexts) {
    if (!hasProvider(ctx.entry)) continue;
    for (const { file, s } of readSignIns(c.dir, ctx.name, ctx.entry.signInHours)) {
      if (s.proof.org !== ctx.id) continue;
      try {
        await renewOne(ctx.entry, file, s, deps.signingKey, c);
      } catch (e) {
        c.log.warn(`organisation ${ctx.name}: renewing sign-in ${fingerprintOf(s.proof)} failed: ${(e as Error).message}`);
      }
    }
  }
}

/** The sign-in a file holds now; undefined when it is gone or does not parse. */
function signInAt(file: string): SignInFile | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as SignInFile;
  } catch {
    return undefined;
  }
}

async function renewOne(entry: ProvidedEntry, file: string, s: SignInFile, signingKey: string, c: Required<Deps>): Promise<void> {
  const now = c.now();
  const who = `organisation ${entry.name}: ${s.person}'s sign-in ${fingerprintOf(s.proof)} (${where(s.for)})`;
  let next = s;
  const halfway = s.until - (entry.signInHours * H) / 2;
  if (!s.ended && s.refreshToken && now >= halfway && now >= (s.retryAt ?? 0)) {
    const r = await publicClient({ issuer: entry.issuer, clientId: entry.clientId, fetch: c.fetch, now: c.now }).refresh(s.refreshToken);
    let unreachable: string | undefined;
    if (r.ok) {
      const proof: Proof = { ...s.proof, newest: r.tokens.idToken };
      const v = await verifyOwn(proof, entry, signingKey, c);
      if (v.ok && v.proof.person === s.person) {
        const { tries: _t, retryAt: _r, told: _told, ...rest } = s;
        next = { ...rest, proof, until: v.proof.until, hours: entry.signInHours, ...(r.tokens.refreshToken ? { refreshToken: r.tokens.refreshToken } : {}) };
        c.log.info(`${who} renewed, until ${new Date(next.until).toISOString()}`);
      } else if (!v.ok && v.unreachable) unreachable = v.why;
      else {
        const why = v.ok ? `the renewed token names ${v.proof.person}` : v.why;
        next = { ...s, ended: why };
        c.log.warn(`${who}: renewing ended, it lapses at ${new Date(s.until).toISOString()}: ${why}`);
      }
    } else if (r.refused) {
      next = { ...s, ended: `the provider refused to renew it: ${r.why}` };
      c.log.warn(`${who}: the provider refused to renew it (${r.why}); it lapses at ${new Date(s.until).toISOString()}`);
    } else unreachable = r.why;
    if (unreachable !== undefined) {
      const tries = (s.tries ?? 0) + 1;
      // A refresh the provider answered before its keys could not be read may have rotated the refresh token: the
      // old one is spent, and presenting it again would be refused (or, at a provider that detects reuse, revoke
      // the whole family) though the provider never refused this sign-in.
      next = { ...s, tries, retryAt: now + retryDelay(tries), ...(r.ok && r.tokens.refreshToken ? { refreshToken: r.tokens.refreshToken } : {}) };
      c.log.warn(`${who}: the provider cannot be reached (${unreachable}); trying again in ${retryDelay(tries) / 60_000} min`);
    }
  }
  if (next.for === MACHINE && !next.once) {
    const told = next.told ?? [];
    // "Without a renewal": none is coming (renewing ended, or there is no refresh token) or the last one failed. A
    // sign-in of one hour that renews at its half always has under an hour left, and is no news.
    const noRenewal = !!next.ended || !next.refreshToken || (next.tries ?? 0) > 0;
    if (now >= next.until && !told.includes('lapse')) {
      next = { ...next, told: [...told, 'lapse'] };
      c.alert(`${who} lapsed at ${new Date(next.until).toISOString()}${next.ended ? ` (${next.ended})` : ''}: this node proves nobody of ${entry.name} with it until somebody signs in again.`);
    } else if (now < next.until && next.until - now <= NOTICE_BEFORE_MS && noRenewal && !told.includes('hour')) {
      next = { ...next, told: [...told, 'hour'] };
      c.alert(`${who} ends at ${new Date(next.until).toISOString()}, in under an hour, without a renewal${next.ended ? ` (${next.ended})` : ''}.`);
    }
  }
  if (next === s) return;
  // The refresh may have waited on the provider: a leave (and perhaps a join) meanwhile deleted this sign-in or put
  // another in its place. Its renewal belongs to nobody now, and is dropped.
  if (signInAt(file)?.proof?.first !== s.proof.first) {
    c.log.warn(`${who}: the sign-in was deleted or replaced while it renewed; the renewal is dropped`);
    return;
  }
  writeAtomic(file, next);
}
