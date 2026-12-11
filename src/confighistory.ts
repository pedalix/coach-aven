// The store of the node's configuration (OpenSpec `chat-write-path`, tasks 2.2–2.5; design D5, D6, D7): the one
// place the bot writes `projects.config.json`, and `projects.history.jsonl` beside it. Only with CONFIG_WRITES in
// force (config.ts configWritesEnv): without it the composition root constructs no store and does not call
// `completeHistory`, and both look at the switch themselves as well — the store's `write` refuses and
// `completeHistory` returns at once — so with the switch off no file here is written, whatever calls them.
//
// ONE CHANGE, IN THIS ORDER (D5, D6). `read` first: the files on disk must be the ones in force — their fingerprint
// (inventory.ts configFingerprint) the one the loaded-config record holds — or the edit is refused before anything
// is decided on them, since the edits read the file's value and a hand edit not yet reloaded is not what runs. Then
// `write`, with the file's value as `apply` left it and the change's history lines:
//   1. the candidate's TEXT — two-space JSON, a final newline — passes `parseRegistry`, the boot's and the reload's
//      checks, or the change is refused with the loader's own message and nothing is written. The text, never a
//      loaded registry: the registry is normalised (prompts folded in, defaults written), the file is not;
//   2. the lines are appended and flushed (fsync): from here a stop is completed at the next start;
//   3. the file is written whole or not at all — a temporary name in its directory, flushed, renamed over it — and
//      keeps its mode. Right before the rename the files on disk are compared with the configuration in force once
//      more, so a hand edit that landed since `read` is never overwritten. A failure here takes the lines back out,
//      so a change that was not written has no line;
//   4. the registry in force becomes what `loadProjects` reads from the file, exactly as `/aven reload` gets it (new
//      sessions have the change; a running one keeps the tools it registered at its start, D7), and the
//      loaded-config record names that load's fingerprint, taken before it as at a start, the change's time and the
//      person (`by`). The text passed the loader's checks at step 1, so only a file beside it (a prompt of
//      `projects.d/`) can fail that load: the file is then put back as it was and the lines taken out, and the
//      change is refused, so the next boot loads what this one did.
// The record lines are the authority's, one per ask, written after all this (changeconfig.ts).
//
// THE HISTORY (D6). One line per ask, oldest first; the lines of one change share their `at`, the change's time. A
// line's `before` and `after` are what the file has of the thing it changed: a project's `tools`, a definition,
// or for an add and its undo the project. A torn last line — a write cut short, so no final newline — is dropped
// when read and cut off before the next append, as `queue.jsonl` and `rules.jsonl` do.
//
// A STOP BETWEEN THE LINES AND THE FILE (D6, task 2.4). At start, before the registry is loaded and so before any
// turn or poller, `completeHistory` looks at the history's last change. Its lines in force: nothing to do. A
// definition as the last line: the append was cut short before its plug's line (a new tool is always written with
// its plug, D3), so the file was never written and that line goes. Otherwise the change is completed only when the
// bot stopped in the middle of it, which the loaded-config record tells: a write records its own load at the
// change's time, so a stop leaves the record of the load before the change — earlier than the change, and the
// fingerprint of the files still on disk. A reload since records a later time, a hand edit without one changes the
// fingerprint: either is the operators', even one that put back exactly what the change replaced, and the file is
// left alone. A stop's lines are applied to the file (`apply`, as at the change) and written, after the same check;
// when that cannot be done the change is not made and its lines go, since the start that goes on records its own
// load and no later start could tell them from a change taken back by hand.
import { closeSync, existsSync, fchmodSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { apply, sameTools, type ConfigJson, type HistoryLine } from './changes.js';
import { configWritesEnv } from './config.js';
import { configFingerprint } from './inventory.js';
import { log } from './log.js';
import { historyPath } from './paths.js';
import { loadProjects, parseRegistry, type ProjectsRegistry, type RegistryRef } from './projects.js';
import type { Thing } from './rules.js';
import type { Store } from './state.js';

type Env = Record<string, string | undefined>;

/** The refusal while the files on disk are not the configuration in force (D5). */
export const NOT_IN_FORCE = 'the configuration on disk is not the one in force: run /aven reload first';
/** The store's refusal where CONFIG_WRITES is not in force: the root builds no store then, so only a wrong caller sees it. */
export const NOT_LET = 'the bot does not write its configuration on this installation (CONFIG_WRITES is not in force): nothing was changed';

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const code = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? message(e);

/** The file's text as the bot writes it: two-space JSON with a final newline, the overlays' own form. */
export const configText = (config: ConfigJson): string => `${JSON.stringify(config, null, 2)}\n`;

/** The history's lines, oldest first; none when there is no history. A torn last line, and any line that is not JSON, is dropped. */
export function readHistory(path: string): HistoryLine[] {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, 'utf8').split('\n');
  raw.pop(); // '' after the final newline, or a torn line
  const lines: HistoryLine[] = [];
  for (const l of raw) {
    try {
      lines.push(JSON.parse(l) as HistoryLine);
    } catch {
      // a line the bot did not write whole
    }
  }
  return lines;
}

/** Cuts a torn last line off the history, so the next line starts on a line of its own; the length it leaves. */
function dropTornTail(path: string): number {
  if (!existsSync(path)) return 0;
  const bytes = readFileSync(path);
  if (bytes.length === 0 || bytes[bytes.length - 1] === 0x0a) return bytes.length;
  const keep = bytes.lastIndexOf(0x0a) + 1;
  truncateSync(path, keep);
  return keep;
}

/** Cuts the last `k` whole lines off the history (it ends with a newline: `dropTornTail` came first). */
function cutLastLines(path: string, k: number): void {
  const bytes = readFileSync(path);
  let end = bytes.length - 1; // the newline that ends the line before the ones kept so far
  for (let i = 0; i < k; i++) end = end <= 0 ? -1 : bytes.lastIndexOf(0x0a, end - 1);
  truncateSync(path, end + 1);
}

/** Appends the lines and flushes them. */
function appendLines(path: string, lines: readonly HistoryLine[]): void {
  const fd = openSync(path, 'a');
  try {
    writeSync(fd, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * The history as it was before a change that did not get written: cut back to the length it had (`kept`), or gone
 * when there was none. Only ever with the length the append started from, so no earlier line is lost.
 */
function takeBack(path: string, kept: number, existed: boolean): void {
  try {
    if (existed) truncateSync(path, kept);
    else rmSync(path, { force: true });
  } catch (e) {
    log.error(`config: ${path} keeps the lines of a change that was not written: ${message(e)}`);
  }
}

/**
 * The file whole or not at all: written beside it under a temporary name, flushed and renamed over it, with the
 * file's mode. `unchanged` is asked right before the rename — the files on disk still the ones the change was
 * decided on — and when it says no nothing is renamed and the answer is false: a hand edit that landed in between
 * is never overwritten (what is left is the moment between that look and the rename).
 */
function writeKeepingMode(path: string, text: Buffer, unchanged: () => boolean = () => true): boolean {
  const mode = statSync(path).mode & 0o7777;
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  rmSync(tmp, { force: true }); // a killed run's leftover: the exclusive create below refuses any
  const fd = openSync(tmp, 'wx', mode);
  try {
    fchmodSync(fd, mode); // the umask may have taken bits off at the create
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (!unchanged()) {
    rmSync(tmp, { force: true });
    return false;
  }
  renameSync(tmp, path);
  return true;
}

// ── the store ────────────────────────────────────────────────────────────────────────────────────

export interface ConfigStoreDeps {
  /** `projects.config.json`: the file in force, and the one the bot writes. The history lies beside it. */
  path: string;
  /** What the loader's checks read (process.env in the bot: RULES, the gateway client, BITBUCKET_TOKEN, composer refs), and CONFIG_WRITES. */
  env: Env;
  /** The registry in force, swapped after a write as `/aven reload` swaps it. */
  registry: RegistryRef;
  /** The loaded-configuration record (agent-inventory D5). */
  state: Pick<Store, 'getConfigLoaded' | 'setConfigLoaded'>;
}

export type Stored = { ok: true } | { ok: false; why: string };

export interface ConfigStore {
  /** The file's value and the history, read now; or why no edit may be made: the files on disk are not the ones in force. */
  read(): { ok: true; config: ConfigJson; history: HistoryLine[] } | { ok: false; why: string };
  /** The history, read now. */
  history(): HistoryLine[];
  /** Writes one change: the candidate checked, its lines appended, the file written, the registry swapped, the load recorded with `by`. */
  write(config: ConfigJson, lines: readonly HistoryLine[], by?: string): Stored;
}

export function createConfigStore(deps: ConfigStoreDeps): ConfigStore {
  const { path, env, registry, state } = deps;
  const hp = historyPath(path);
  /** The files on disk are the configuration in force. No record is no load the bot knows of: never in force (inventory.ts configPart). */
  const inForce = (): boolean => state.getConfigLoaded()?.fingerprint === configFingerprint(path);
  return {
    history: () => readHistory(hp),

    read() {
      let text: string;
      let history: HistoryLine[];
      try {
        // The text first, then the look at the files: what is parsed is no older than what was compared.
        text = readFileSync(path, 'utf8');
        if (!inForce()) return { ok: false, why: NOT_IN_FORCE };
        history = readHistory(hp);
      } catch (e) {
        return { ok: false, why: `the configuration on disk or its history cannot be read: ${code(e)}` };
      }
      return { ok: true, config: JSON.parse(text) as ConfigJson, history };
    },

    write(config, lines, by) {
      if (!configWritesEnv(env, path).on) return { ok: false, why: NOT_LET };
      const text = configText(config);
      try {
        parseRegistry(text, path, env, { mayBeEmpty: true }); // in force here: the undo of a node's only project leaves none
      } catch (e) {
        return { ok: false, why: message(e) };
      }
      const existed = existsSync(hp);
      // The history's length before the append, once known (-1: not yet, nothing to take back): what a take-back returns to.
      let kept = -1;
      try {
        kept = dropTornTail(hp);
        appendLines(hp, lines);
      } catch (e) {
        if (kept >= 0) takeBack(hp, kept, existed);
        log.error(`config: ${hp} could not be written: ${message(e)}`);
        return { ok: false, why: `the history could not be written (${code(e)}): nothing was changed` };
      }
      const back = (): void => takeBack(hp, kept, existed);
      let previous: Buffer;
      try {
        previous = readFileSync(path);
        if (!writeKeepingMode(path, Buffer.from(text), inForce)) {
          back();
          return { ok: false, why: NOT_IN_FORCE };
        }
      } catch (e) {
        back();
        log.error(`config: ${path} could not be written, the change's history lines are taken back: ${message(e)}`);
        return { ok: false, why: `the configuration could not be written (${code(e)}): nothing was changed` };
      }
      let fingerprint: string;
      let next: ProjectsRegistry;
      try {
        fingerprint = configFingerprint(path); // before the load, as at a start and a reload
        next = loadProjects(path, env, { mayBeEmpty: true });
      } catch (e) {
        // The text passed the checks a moment ago, so only a file beside it (a prompt) failed: the file goes back to
        // what it was, so the next boot loads what this one did, and the lines out.
        try {
          writeKeepingMode(path, previous);
        } catch (r) {
          // The file keeps the change, and so does the history; the record still names the earlier load, so the
          // next change is refused until a reload says what is in force.
          log.error(`config: ${path} was written and could not be loaded (${message(e)}), nor put back: ${message(r)}`);
          return { ok: false, why: `the configuration was written and could not be loaded (${message(e)}): run /aven reload` };
        }
        back();
        log.error(`config: ${path} could not be loaded after the change, and was put back as it was: ${message(e)}`);
        return { ok: false, why: `the configuration it would make could not be loaded (${message(e)}): nothing was changed` };
      }
      registry.current = next;
      try {
        state.setConfigLoaded({ fingerprint, at: lines[0]?.at ?? new Date().toISOString(), ...(by ? { by } : {}) });
      } catch (e) {
        // As a reload's record (operate.ts recordLoad): the change is in force; the next one is refused until a reload records a load.
        log.warn(`config: the loaded config is not recorded: ${message(e)}`);
      }
      return { ok: true };
    },
  };
}

// ── at start ─────────────────────────────────────────────────────────────────────────────────────

/** What the file has of the thing a line changed, in the line's terms; undefined where the line's thing cannot be (its project gone). */
function subject(line: HistoryLine, config: ConfigJson): unknown {
  if (line.on.startsWith('project:')) {
    const p = config.projects.find((x) => x.slug === line.on.slice('project:'.length));
    return p ? (p.tools ?? []) : undefined;
  }
  if (line.project !== undefined) return config.projects.find((x) => x.slug === line.project) ?? null;
  if ('define' in line.edit) {
    const name = line.edit.define.name;
    return (config.tools ?? []).find((t) => t.name === name) ?? null;
  }
  return undefined;
}

/** Whether the file has the line's `before` or `after`: a project's tools compared as a set, as undo compares them. */
function holds(line: HistoryLine, side: 'before' | 'after', config: ConfigJson): boolean {
  const s = subject(line, config);
  const v = line[side];
  if (s === undefined) return false;
  return Array.isArray(v) ? sameTools(v, s) : isDeepStrictEqual(s, v);
}

const thingOf = (on: string): Thing => (on.startsWith('project:') ? { kind: 'project', name: on.slice('project:'.length) } : { kind: 'node', name: '' });

/**
 * At start, before the registry is loaded and its load recorded (and so before turns and pollers): the history's
 * last change written to the file if the bot stopped between its lines and the file; a hand edit since, or a reload
 * since, is left alone (see the head of this file). `state` is the loaded-config record as the previous run left
 * it. The sentence it logged; none when there was nothing to do. It never throws on a file it cannot read or
 * write: it logs and the boot goes on, the config file as it is — a stop's change it cannot complete (the file
 * cannot be written, or would fail its checks) is not made, and its lines are taken out of the history. With
 * CONFIG_WRITES not in force it reads and writes nothing: the history stays on disk, unread.
 */
export function completeHistory(path: string, env: Env, state: Pick<Store, 'getConfigLoaded'>): string | undefined {
  if (!configWritesEnv(env, path).on) return undefined;
  const hp = historyPath(path);
  if (!existsSync(hp)) return undefined;
  const warn = (said: string): string => {
    log.warn(said);
    return said;
  };
  let history: HistoryLine[];
  try {
    dropTornTail(hp);
    history = readHistory(hp);
  } catch (e) {
    return warn(`config: ${hp} could not be read (${code(e)}): its last change is not looked at, and ${path} is left as it is`);
  }
  const last = history.at(-1);
  if (!last) return undefined;
  if ('define' in last.edit) {
    // D3: a definition is never a change's last line. The append was cut short after it, so the file was never
    // written and no record line was: the line goes, and the history says what changed.
    try {
      cutLastLines(hp, 1);
    } catch (e) {
      return warn(`config: ${hp} ends with ask ${last.ask}, a new tool without its plug, which could not be taken out (${code(e)}); ${path} is left as it is`);
    }
    return warn(`config: the bot stopped while writing the history of ask ${last.ask}, a new tool and its plug: that change was not made, and its line is taken out of ${hp}`);
  }
  let file: ConfigJson;
  try {
    file = JSON.parse(readFileSync(path, 'utf8')) as ConfigJson;
  } catch {
    return undefined; // the load says what is wrong with the file, in its own words
  }
  if (!Array.isArray(file.projects) || holds(last, 'after', file)) return undefined;
  let first = history.length - 1;
  while (first > 0 && history[first - 1]!.at === last.at) first--;
  const asks = history.slice(first).map((l) => l.ask).join(', ');
  const leave = (why: string): string => {
    const said = `config: the history's last change (ask ${asks}) is not in ${path}, and ${why}: the file is left as it is`;
    log.info(said);
    return said;
  };
  let disk: string;
  try {
    disk = configFingerprint(path);
  } catch (e) {
    return leave(`the files cannot be read (${code(e)})`);
  }
  // Only a change the bot stopped in the middle of: the record still names the load before it. Strictly later: two
  // changes in the same millisecond share their `at`, and the first one's write recorded that time.
  const loaded = state.getConfigLoaded();
  if (!loaded) return leave('no load of the configuration is recorded, so a stop cannot be told from a hand edit');
  if (Date.parse(loaded.at) > Date.parse(last.at)) return leave('the configuration was loaded since that change was made: a hand edit since');
  if (loaded.fingerprint !== disk) return leave('the files were edited since they were last loaded: a hand edit since');
  let config = file;
  let from = history.length; // the first line the file does not have yet: two changes in one millisecond share a time
  for (let i = first; i < history.length; i++) {
    const line = history[i]!;
    if (holds(line, 'after', config)) continue;
    if (!holds(line, 'before', config)) return leave(`the file has neither what it changed nor what it made of \`${line.on}\`, a hand edit since`);
    try {
      config = apply(line.edit, thingOf(line.on), config, history.slice(0, i)).config;
    } catch (e) {
      return leave(message(e));
    }
    from = Math.min(from, i);
  }
  // A stop's change that cannot be completed now is not made: its lines go, so the history says what is in the file
  // (its ask was never answered and has no record line, the stop came first) and no later start, which records its
  // own load, mistakes them for a change taken back by hand. The boot goes on with the file as it is.
  const notMade = (why: string): string => {
    try {
      cutLastLines(hp, history.length - from);
    } catch (e) {
      return leave(`${why}, and its lines could not be taken out of the history (${code(e)})`);
    }
    return warn(`config: the history's last change (ask ${asks}) could not be completed in ${path} (${why}): that change was not made, and its lines are taken out of ${hp}`);
  };
  const text = configText(config);
  try {
    parseRegistry(text, path, env, { mayBeEmpty: true });
  } catch (e) {
    return notMade(`the file it would make fails its checks: ${message(e)}`);
  }
  try {
    if (!writeKeepingMode(path, Buffer.from(text), () => configFingerprint(path) === disk)) return notMade('the files changed while it was being written, a hand edit');
  } catch (e) {
    return notMade(`it could not be written: ${message(e)}`);
  }
  const said = `config: completed ${path} with the history's last change (ask ${asks}): the bot had stopped before writing it`;
  log.info(said);
  return said;
}
