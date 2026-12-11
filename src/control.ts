// Local control channel: the CLI asks the running bot to do something it can only do from
// inside the bot process (fire a routine needs the live Slack client and the turn engine).
//
// Why files and not a socket/HTTP port: the bot and the operator's CLI share a disk and
// nothing else needs to be listening; a request file survives a bot restart (it is consumed on
// the next boot) and needs no auth beyond filesystem permissions — the same trust as state.json.
//
// Contract: the CLI writes `<dir>/run-<routineId>.json` atomically (tmp + rename); the bot
// consumes each request at most once (rename to `.taken` before acting, then delete), so a
// watcher event and the poll fallback racing on the same file cannot fire a routine twice.

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { log } from './log.js';
import { dataRootDefault, installPath } from './paths.js';
import { dataRoot } from './sources/paths.js';

export interface RunRequest {
  id: string;
  requestedAt: string;
  by: string;
}

const NAME = /^run-([A-Za-z0-9_-]{1,64})\.json$/;

export function controlDir(): string {
  return join(dataRoot(), 'control');
}

/** `run-r3.json` → `r3`; anything else (tmp files, `.taken`, junk) → undefined. */
export function parseRequestName(name: string): string | undefined {
  return NAME.exec(name)?.[1];
}

export function requestPath(dir: string, id: string): string {
  if (!NAME.test(`run-${id}.json`)) throw new Error(`invalid routine id ${JSON.stringify(id)}`);
  return join(dir, `run-${id}.json`);
}

/** CLI side: write the request atomically and return its path. */
export function writeRunRequest(dir: string, id: string, by = 'cli', now = new Date()): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = requestPath(dir, id);
  const tmp = `${target}.tmp`;
  const body: RunRequest = { id, requestedAt: now.toISOString(), by };
  writeFileSync(tmp, JSON.stringify(body) + '\n', { mode: 0o600 });
  renameSync(tmp, target);
  return target;
}

/**
 * Bot side: take every pending request and hand its routine id to `handle`. Claiming is a
 * rename, so two concurrent consumers never both get the same request. Returns the ids taken.
 */
export function consumeRunRequests(dir: string, handle: (id: string) => void): string[] {
  if (!existsSync(dir)) return [];
  const taken: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const id = parseRequestName(name);
    if (!id) continue;
    const src = join(dir, name);
    const claimed = `${src}.taken`;
    try {
      renameSync(src, claimed);
    } catch {
      continue; // another consumer won the race
    }
    try {
      handle(id);
      taken.push(id);
    } finally {
      rmSync(claimed, { force: true });
    }
  }
  return taken;
}

/** CLI side: wait until the bot has consumed the request (file gone) or the timeout passes. */
export async function waitConsumed(path: string, timeoutMs = 10_000, pollMs = 200): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!existsSync(path)) return true;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return !existsSync(path);
}

// ── Requests with an answer (OpenSpec session-authority D4, task 4.6) ───────────────────────────────────────────
// What the command line asks the running bot and waits for — `aven allow|revoke|rules` today, and every later command
// that asks the bot. The bot alone writes the journal of written rules, and the table is the bot's, so the command
// does not act itself: it leaves `ask-<id>.json` and prints the bot's `ask-<id>.answer.json`.
//
// In `control/` of the INSTALLATION directory, mode 0700 — not the data root's, where the run requests above live:
// the sources daemon writes the data root too, and a request here acts with the authority of the node's operators
// (the command line is one of them), so only a process that may write the installation's own files may leave one.
// Where AVEN_DATA_DIR puts the data root around `control/` (`.`) or inside it, both sides refuse to work at all. The
// bot also serves only a `control/` that is its own and 0700, acts only on a regular file of its own (never through a
// link), and writes its answer through a file it creates afresh.
//
// A request carries its deadline (two minutes unless the command says otherwise, never more than ten) and the moment
// it must be taken by (five seconds after it is left). The bot takes it by renaming it (`.taken`), so it is acted on
// at most once, and acts on nothing it took late — after either moment, or claiming one further away than any command
// writes: it removes the request, and one taken past its five seconds gets an answer saying so, for a command still
// waiting in that moment. So a request left behind — its command stopped or killed — never acts at some later start of
// the bot. The command withdraws its request when the bot has not taken it within five seconds (a rename too, so
// exactly one of the two wins) and says the bot is not running: nothing waits for the bot to start, and nothing is
// written then or later. Both renames are atomic on one filesystem, which a directory is.

/** How long the command waits for the bot to take its request before withdrawing it. */
export const ASK_TAKE_MS = 5_000;
export const ASK_DEADLINE_MS = 2 * 60_000;
export const ASK_DEADLINE_MAX_MS = 10 * 60_000;
/** What the command says when its request was not taken; it exits 2. */
export const NOT_RUNNING = 'the bot is not running';
/** How often the bot looks for requests, and the command for the bot's moves. */
const BOT_EVERY_MS = 1_000;
const COMMAND_EVERY_MS = 100;

const ASK = /^ask-([A-Za-z0-9_-]{1,64})\.json$/;
const ANSWER = /^ask-([A-Za-z0-9_-]{1,64})\.answer\.json$/;

type Env = Record<string, string | undefined>;

/** `control/` in the installation directory: where requests with an answer are left. */
export const askDir = (env: Env = process.env): string => installPath('control', env);

/** Why `control/` cannot take requests: it lies within the data root or holds it, so the sources daemon could leave one. */
export function sharedWithDataRoot(env: Env = process.env): string | undefined {
  const dir = askDir(env);
  const data = resolve(dataRootDefault(env));
  const within = (x: string, root: string): boolean => {
    const r = relative(root, x);
    return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
  };
  if (!within(dir, data) && !within(data, dir)) return undefined;
  return `requests to the bot are not served: AVEN_DATA_DIR puts the data root (${data}), which the sources daemon writes, around or inside ${dir}`;
}

/** What the bot does with a request's body; its result (JSON) is the answer, a throw an answer that says it failed. */
export type AskHandler = (body: unknown) => unknown;
/** The command's outcome: the bot's answer, or why there is none. */
export type Answered = { ok: true; answer: unknown } | { ok: false; why: string };

interface AskFile {
  id: string;
  /** Taken after this, it is acted on not at all. */
  takeBy: number;
  deadline: number;
  body: unknown;
}
type AnswerFile = { id: string; deadline: number } & ({ ok: true; answer: unknown } | { ok: false; error: string });

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Write `path` whole or not at all: a tmp file created afresh (never through what is there: a link is not followed), owner-only, renamed over it. */
function writeAtomic(path: string, data: unknown): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(data) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(tmp, path);
}

/** The bot's own user: a file or directory another user owns is not the installation's. */
const ownUid = (): number | undefined => process.getuid?.();
const mine = (st: { uid: number }): boolean => ownUid() === undefined || st.uid === ownUid();

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * The command's side: leave a request for the running bot and wait for its answer. Not taken within five seconds →
 * withdrawn, `{ ok: false, why: NOT_RUNNING }`; taken but unanswered at its deadline → `{ ok: false }` saying so.
 * `control/` shared with the data root → `{ ok: false }` saying so, and nothing is written.
 */
export async function request(body: unknown, o: { env?: Env; deadlineMs?: number } = {}): Promise<Answered> {
  const shared = sharedWithDataRoot(o.env);
  if (shared) return { ok: false, why: shared };
  const dir = askDir(o.env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700); // also when it existed with a wider mode
  const id = randomBytes(8).toString('hex');
  const left = Date.now();
  const takeBy = left + ASK_TAKE_MS;
  const deadline = left + Math.min(o.deadlineMs ?? ASK_DEADLINE_MS, ASK_DEADLINE_MAX_MS);
  const path = join(dir, `ask-${id}.json`);
  const answer = join(dir, `ask-${id}.answer.json`);
  writeAtomic(path, { id, takeBy, deadline, body } satisfies AskFile);

  while (existsSync(path)) {
    if (Date.now() >= takeBy) {
      try {
        renameSync(path, `${path}.withdrawn`);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        break; // the bot took it in the same moment: its answer is coming
      }
      rmSync(`${path}.withdrawn`, { force: true });
      return { ok: false, why: NOT_RUNNING };
    }
    await sleep(COMMAND_EVERY_MS);
  }
  while (Date.now() < deadline) {
    if (existsSync(answer)) {
      const a = readJson(answer) as AnswerFile | undefined;
      rmSync(answer, { force: true });
      if (!a || a.id !== id) return { ok: false, why: 'the bot\'s answer could not be read' };
      return a.ok ? { ok: true, answer: a.answer } : { ok: false, why: a.error };
    }
    await sleep(COMMAND_EVERY_MS);
  }
  return { ok: false, why: 'the bot took the request and gave no answer before its deadline' };
}

/** What the bot answers a request it took after its five seconds, for a command still waiting in that moment. */
export const TAKEN_LATE = 'the bot took the request after five seconds and acted on nothing: run the command again';

/** Why the bot acts on nothing of a request it took at `now`; undefined: it acts. */
function notActedOn(req: AskFile | undefined, id: string, now: number): 'not a request' | 'past its deadline' | 'a moment too far' | 'taken late' | undefined {
  if (!req || typeof req !== 'object' || req.id !== id || typeof req.deadline !== 'number' || typeof req.takeBy !== 'number') return 'not a request';
  if (req.deadline <= now) return 'past its deadline';
  if (req.deadline - now > ASK_DEADLINE_MAX_MS || req.takeBy - now > ASK_TAKE_MS) return 'a moment too far';
  return req.takeBy <= now ? 'taken late' : undefined;
}

/**
 * The bot's side, one pass over `dir`, which must be the bot's own and 0700 (else nothing in it is served): take each
 * request (a rename), act on it unless it is no regular file of the bot's own, was taken after its five seconds or its
 * deadline, or claims a moment further away than a command writes; write its answer, remove it. Each request is
 * judged at the moment it is taken (`clock`), not at the start of the pass. An answer nobody read — its command gave up
 * or was stopped — is removed once its deadline has passed. Returns the ids answered.
 */
export async function serveAsks(dir: string, handler: AskHandler, clock: () => number = Date.now): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const own = lstatSync(dir);
  if (!own.isDirectory() || !mine(own) || (own.mode & 0o077) !== 0) {
    log.warn(`control: ${dir} is not a directory of the bot's own with mode 0700: nothing in it is served`);
    return [];
  }
  const answered: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const stale = ANSWER.exec(name);
    if (stale) {
      const a = readJson(join(dir, name)) as AnswerFile | undefined;
      if (!a || !(a.deadline > clock())) rmSync(join(dir, name), { force: true });
      continue;
    }
    const id = ASK.exec(name)?.[1];
    if (!id) continue;
    const src = join(dir, name);
    const taken = `${src}.taken`;
    try {
      renameSync(src, taken);
    } catch {
      continue; // withdrawn, or another pass took it
    }
    try {
      const now = clock();
      const st = lstatSync(taken);
      const req = st.isFile() && mine(st) ? (readJson(taken) as AskFile | undefined) : undefined; // never through a link
      const why = notActedOn(req, id, now);
      if (why) {
        log.warn(`control: request ${id} removed unanswered: ${why}`);
        if (why === 'taken late') writeAtomic(join(dir, `ask-${id}.answer.json`), { id, deadline: req!.deadline, ok: false, error: TAKEN_LATE } satisfies AnswerFile);
        continue;
      }
      const deadline = req!.deadline;
      let out: AnswerFile;
      try {
        out = { id, deadline, ok: true, answer: await handler(req!.body) };
      } catch (e) {
        out = { id, deadline, ok: false, error: `the bot could not answer: ${e instanceof Error ? e.message : String(e)}` };
      }
      writeAtomic(join(dir, `ask-${id}.answer.json`), out);
      answered.push(id);
    } finally {
      rmSync(taken, { force: true });
    }
  }
  return answered;
}

/** The bot's side, running: a pass now and then every second, one at a time; `stop()` ends it. Nothing is served where `control/` and the data root overlap. */
export function serve(handler: AskHandler, env: Env = process.env): { stop(): void } {
  const shared = sharedWithDataRoot(env);
  if (shared) {
    log.error(`control: ${shared}`);
    return { stop: () => undefined };
  }
  const dir = askDir(env);
  let busy = false;
  const pass = (): void => {
    if (busy) return;
    busy = true;
    serveAsks(dir, handler)
      .catch((e) => log.error(`control: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        busy = false;
      });
  };
  pass();
  const timer = setInterval(pass, BOT_EVERY_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
