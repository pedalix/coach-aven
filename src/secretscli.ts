// `orch secret set <tool> <NAME>` and `orch secret unset <tool> <NAME>` (OpenSpec `chat-write-path`, task 5.2; design
// D12): a person puts a tool's credential on the machine that holds the tool, as `secrets/<tool>/<NAME>` in the
// installation directory (secrets.ts), and takes it off again. `aven secret …` once `node-login` gives the program
// that name.
//
// Not an ask, and no running bot needed: it is the machine's own file, as `.env` is, and whoever can run it can
// already edit `.env`. The bot reads the value at each call of that tool, so a value set while the bot is stopped is
// carried by its first call after the start. Not behind CONFIG_WRITES; only with RULES=1, without which no tool
// loads and nothing would ever read the value.
//
// A secret is set only for a tool the configuration defines (its top-level `tools` list, read from the file as it is
// now): so `secrets/<tool>/` of a name the file does not define can only be an earlier tool's leftover, which a new
// definition of that name is refused over until it is unset (changes.ts). `unset` takes any tool's name: it is how
// such a leftover goes.
//
// THE VALUE. Read from standard input: at a terminal, after a prompt on standard error, with no echo (raw mode, Enter
// ends it, Ctrl-C leaves nothing set); piped, the whole input, its final line break stripped (what `echo` and a
// here-string add). It is never printed, logged or passed on: setSecret's messages name the tool and the name only.
import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rulesEnv } from './config.js';
import { projectsConfigDefault, secretsDir, settingPath } from './paths.js';
import { SECRET_NAME, setSecret, unsetSecret } from './secrets.js';

type Env = Record<string, string | undefined>;

/** Standard input: a terminal has `isTTY` and `setRawMode`. */
export type SecretInput = NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (on: boolean) => unknown };

export interface SecretIo {
  env: Env;
  stdin: SecretInput;
  out: (s: string) => void;
  /** Messages and the prompt: never the value. */
  err: (s: string) => void;
  exit: (status: number) => void;
}

const processIo = (): SecretIo => ({
  env: process.env,
  stdin: process.stdin,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  exit: (status) => {
    process.exitCode = status;
  },
});

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** At a terminal: the prompt, then what is typed up to Enter, shown nowhere. Ctrl-C rejects; backspace takes the last character back. */
export function readHidden(input: SecretInput, write: (s: string) => void, prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (e?: Error): void => {
      input.removeListener('data', onData);
      input.setRawMode?.(false);
      input.pause();
      write('\n');
      if (e) reject(e);
      else resolve(value);
    };
    const onData = (chunk: Buffer | string): void => {
      for (const ch of chunk.toString()) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return finish();
        if (ch === '\u0003') return finish(new Error('cancelled: nothing was set'));
        value = ch === '\u007f' || ch === '\b' ? Array.from(value).slice(0, -1).join('') : value + ch;
      }
    };
    write(prompt);
    input.setRawMode?.(true);
    input.on('data', onData);
    input.resume();
  });
}

/** Piped: the whole input, its final line break stripped. */
async function readPiped(input: SecretInput): Promise<string> {
  let text = '';
  for await (const chunk of input) text += chunk.toString();
  return text.replace(/\r?\n$/, '');
}

/** The tools the configuration file defines now, by name. */
function definedTools(path: string): string[] {
  const tools = (JSON.parse(readFileSync(path, 'utf8')) as { tools?: unknown }).tools;
  return Array.isArray(tools) ? tools.flatMap((t) => (t && typeof (t as { name?: unknown }).name === 'string' ? [(t as { name: string }).name] : [])) : [];
}

/** `secret set`: the exit status (0; 2 for a name or a tool it refuses; 1 when the file, the input or the write fails). */
export async function runSecretSet(tool: string, name: string, io: SecretIo): Promise<number> {
  if (!SECRET_NAME.test(name)) {
    io.err(`"${name}" is not a secret's name: capital letters, digits and _, as \${secret:NAME} writes it\n`);
    return 2;
  }
  const path = settingPath(io.env.PROJECTS_CONFIG_PATH, io.env) ?? projectsConfigDefault(io.env);
  let defined: string[];
  try {
    defined = definedTools(path);
  } catch (e) {
    io.err(`${path}: ${message(e)}\n`);
    return 1;
  }
  if (!defined.includes(tool)) {
    io.err(`${path} defines no tool "${tool}": a secret is set for one of the tools its "tools" list defines (${defined.length ? defined.join(', ') : 'none'})\n`);
    return 2;
  }
  try {
    const value = io.stdin.isTTY ? await readHidden(io.stdin, io.err, `${tool}'s ${name} (not shown): `) : await readPiped(io.stdin);
    setSecret(tool, name, value, io.env);
  } catch (e) {
    io.err(`${message(e)}\n`);
    return 1;
  }
  io.out(`${tool}'s ${name} is set on this machine (${join(secretsDir(io.env), tool, name)}): the bot's next call of ${tool} carries it\n`);
  return 0;
}

/** `secret unset`: the exit status (0, also when there was nothing to remove; 2 for a name it refuses). */
export function runSecretUnset(tool: string, name: string, io: SecretIo): number {
  try {
    io.out(unsetSecret(tool, name, io.env)
      ? `${tool}'s ${name} is removed from this machine: the bot's next call of ${tool} goes without it\n`
      : `${tool} has no ${name} on this machine: nothing to remove\n`);
    return 0;
  } catch (e) {
    io.err(`${message(e)}\n`);
    return 2;
  }
}

/** Registers `secret set` and `secret unset`, with RULES=1 only: without it no tool loads, and the command does not exist. */
export function registerSecretCommands(program: Command, io: SecretIo = processIo()): void {
  if (!rulesEnv(io.env.RULES)) return;
  const secret = program
    .command('secret')
    .description("A tool's credentials on this machine, by name: secrets/<tool>/<NAME> in the installation directory, read by the bot at each call of that tool (docs/runtime-config.md → Changes from the chat)");
  secret
    .command('set <tool> <name>')
    .description("Put the value of the tool's ${secret:NAME} on this machine: typed at a prompt that does not echo it, or piped in")
    .action(async (tool: string, name: string) => {
      const status = await runSecretSet(tool, name, io);
      if (status !== 0) io.exit(status);
    });
  secret
    .command('unset <tool> <name>')
    .description("Remove the value of the tool's ${secret:NAME} from this machine")
    .action((tool: string, name: string) => {
      const status = runSecretUnset(tool, name, io);
      if (status !== 0) io.exit(status);
    });
}
