// A tool's secrets on the machine that holds it (OpenSpec `chat-write-path` D12, capability `config-writes`):
// `secrets/<tool>/<NAME>` in the installation directory, one file per value, put there by a person with
// `aven secret set <tool> <NAME>` — never by a chat or another node, which only ever name it as
// `${secret:NAME}` in the tool's headers (nodetools.ts resolves that through `secretValue` for that tool alone).
//
// Why a directory per tool: a definition reaches its own values and no other — a tool written from the chat
// cannot name `GITHUB_APP_KEY` or another tool's token, with no deny-list to keep up to date (D4). Why a file
// read at each call, no cache: a set or an unset is in force at the next call, with or without a running bot,
// and nothing else has to be told. Not an ask and no record: it is the machine's own file, as `.env` is, and
// whoever can write it can already edit `.env`.
//
// The directories are 0700 and the files 0600 whatever the umask, and a value is written beside its file and
// renamed over it, so a call never reads half a value; the file beside is created afresh (never opened through a
// link planted at its name). A value is one non-empty line with no white space at its ends: it goes into an
// HTTP header, where `fetch` would strip that white space and the value sent would no longer be the value the
// bot redacts. A hand-written file's white space at its ends is not part of its value. Errors name the tool and
// the name, never the value.
import { chmodSync, closeSync, fchmodSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { secretsDir } from './paths.js';
import { TOOL_NAME } from './nodetools.js';

type Env = Record<string, string | undefined>;

/** A secret's name, as `${secret:NAME}` writes it. */
export const SECRET_NAME = /^[A-Z0-9_]+$/;

function fileOf(tool: string, name: string, env: Env): { dir: string; file: string } {
  if (!TOOL_NAME.test(tool)) throw new Error(`"${tool}" is not a tool's name: letters, digits, - and _`);
  if (!SECRET_NAME.test(name)) throw new Error(`"${name}" is not a secret's name: capital letters, digits and _`);
  const dir = join(secretsDir(env), tool);
  return { dir, file: join(dir, name) };
}

const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

/** The value of `tool`'s secret `name`, read now; undefined when nobody set it. White space at its ends (an editor's final line breaks) is not part of it. */
export function secretValue(tool: string, name: string, env: Env = process.env): string | undefined {
  const { file } = fileOf(tool, name, env);
  try {
    return readFileSync(file, 'utf8').trim() || undefined;
  } catch (e) {
    if (missing(e)) return undefined;
    throw e;
  }
}

/** Puts `tool`'s secret `name` on this machine, replacing an earlier value. */
export function setSecret(tool: string, name: string, value: string, env: Env = process.env): void {
  const { dir, file } = fileOf(tool, name, env);
  if (!value) throw new Error(`the value of ${tool}'s ${name} is empty`);
  if (/[\r\n]/.test(value)) throw new Error(`the value of ${tool}'s ${name} is more than one line: a secret goes into a header`);
  if (value !== value.trim()) throw new Error(`the value of ${tool}'s ${name} begins or ends with white space, which a header does not carry`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(secretsDir(env), 0o700);
  chmodSync(dir, 0o700);
  const tmp = join(dir, `.${name}.${process.pid}.tmp`); // a leading dot: never a secret's name
  rmSync(tmp, { force: true }); // a killed run's leftover, or a planted link: the exclusive create below refuses any
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    fchmodSync(fd, 0o600); // the umask may have taken bits off at the create
    writeFileSync(fd, value);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

/** Removes `tool`'s secret `name`; false when there was none. */
export function unsetSecret(tool: string, name: string, env: Env = process.env): boolean {
  const { file } = fileOf(tool, name, env);
  try {
    rmSync(file);
    return true;
  } catch (e) {
    if (missing(e)) return false;
    throw e;
  }
}
