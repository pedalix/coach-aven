// `orch plug|unplug|undo …` (OpenSpec `chat-write-path`, task 3.4; design D10): a change of this node's configuration
// from its command line, `aven plug …` once `node-login` gives the program that name. The text is the chat's own
// (changes.ts `parseChange`): `plug tool:<name> into project:<slug>`, `unplug tool:<name> from project:<slug>`,
// `undo project:<slug>`, and a new tool with its plug as `plug --define <file.json> into project:<slug>`.
//
// THE BOT STAYS THE ONLY WRITER. The command writes no file of the configuration: it leaves a request with an answer
// in `control/` (control.ts) and prints the bot's answer, and the bot runs the request through the same
// `changeConfig` as the chat, with `via: cli` and the command line as the person (`cli`, one of the node's
// operators). So the change is checked, recorded, written and swapped in exactly once. A bot that does not take
// the request within five seconds is not running: the command says so and exits 2, and nothing is changed then or
// later. Without the switch — CONFIG_WRITES in force, which needs RULES=1 and the config in the installation
// directory (config.ts configWritesEnv) — the commands do not exist, and the bot answers no change.
import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { asksFor, type ChangeConfig } from './changeconfig.js';
import { parseChange, type HistoryLine } from './changes.js';
import { configWritesEnv } from './config.js';
import { NOT_RUNNING, request } from './control.js';
import { projectsConfigDefault, settingPath } from './paths.js';
import { CLI_PERSON } from './ruletable.js';

type Env = Record<string, string | undefined>;

/** The request's operation in `control/`: the bot's dispatcher hands such a body to `handleChangeRequest`. */
export const CHANGE_OP = 'change';
export interface ChangeRequest {
  op: typeof CHANGE_OP;
  /** The change as the chat types it. */
  text: string;
}
/** The bot's answer: what changed, or why nothing did. */
export interface ChangeAnswer {
  ok: boolean;
  text: string;
}

export interface ChangeRequestDeps {
  changeConfig: ChangeConfig;
  /** The history in force (the store's): which undo a typed `undo project:<slug>` is (changes.ts undoAsk). */
  history: () => readonly HistoryLine[];
  /** This node's name: where the command line's asks come from. */
  node: string;
  newId?: () => string;
}

/**
 * The bot's side: a request's change, made as the command line's own ask (`via: cli`). A request is data written by
 * a process that may write the installation's files: its text is parsed here as the chat's is, and nothing in it is
 * taken for granted. The command line has no conversation, so a change names its project.
 */
export function handleChangeRequest(body: unknown, deps: ChangeRequestDeps): ChangeAnswer {
  const req = body as Partial<ChangeRequest> | null;
  if (!req || req.op !== CHANGE_OP || typeof req.text !== 'string') return { ok: false, text: 'not a change request: `{ "op": "change", "text": "<change>" }`' };
  const c = parseChange(req.text);
  if ('error' in c) return { ok: false, text: c.error };
  if (!c.project) {
    return { ok: false, text: 'on the command line a change names its project: `plug tool:<name> into project:<slug>`, `unplug tool:<name> from project:<slug>`, `undo project:<slug>`' };
  }
  const asks = asksFor({ edit: c.edit, project: c.project }, { from: deps.node, person: CLI_PERSON }, deps.history(), deps.newId);
  const r = deps.changeConfig(asks, 'cli');
  return r.ok ? { ok: true, text: r.text } : { ok: false, text: r.why };
}

export interface ChangeIo {
  env: Env;
  out: (s: string) => void;
  err: (s: string) => void;
  exit: (status: number) => void;
}

const processIo = (): ChangeIo => ({
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  exit: (status) => {
    process.exitCode = status;
  },
});

/**
 * The command's side: the change's text checked here first (a typo is answered at once, bot or no bot), then sent and
 * its answer printed. The exit status: 0 changed, 1 refused, 2 a change the text does not say or a bot not running.
 */
export async function runChange(text: string, io: ChangeIo): Promise<number> {
  const c = parseChange(text);
  if ('error' in c) {
    io.err(`${c.error}\n`);
    return 2;
  }
  const r = await request({ op: CHANGE_OP, text } satisfies ChangeRequest, { env: io.env });
  if (!r.ok) {
    io.err(`${r.why}${r.why === NOT_RUNNING ? ': nothing was changed' : ''}\n`);
    return r.why === NOT_RUNNING ? 2 : 1;
  }
  const a = r.answer as ChangeAnswer;
  (a.ok ? io.out : io.err)(`${a.text}\n`);
  return a.ok ? 0 : 1;
}

/** Registers `plug`, `unplug` and `undo` while CONFIG_WRITES is in force; registers nothing otherwise. */
export function registerChangeCommands(program: Command, io: ChangeIo = processIo()): void {
  const path = settingPath(io.env.PROJECTS_CONFIG_PATH, io.env) ?? projectsConfigDefault(io.env);
  if (!configWritesEnv(io.env, path).on) return;
  const run = async (text: string): Promise<void> => {
    const status = await runChange(text, io);
    if (status !== 0) io.exit(status);
  };
  program
    .command('plug')
    .description("Plug one of this node's tools into a project (`tool:<name> into project:<slug>`), or define a new tool with its plug (`--define <file.json> into project:<slug>`); the running bot makes the change (docs/runtime-config.md → Changes from the chat)")
    .argument('[words...]', '`tool:<name> into project:<slug>`')
    .option('--define <file>', "a new tool's definition, a JSON object: its name, its https url, headers naming ${secret:NAME}")
    .action(async (words: string[], o: { define?: string }) => {
      let def = '';
      if (o.define !== undefined) {
        try {
          def = `${readFileSync(o.define, 'utf8').trim()} `;
        } catch (e) {
          io.err(`${o.define}: ${e instanceof Error ? e.message : String(e)}\n`);
          io.exit(2);
          return;
        }
      }
      await run(`plug ${def}${words.join(' ')}`);
    });
  program
    .command('unplug')
    .description('Take a tool out of a project (`tool:<name> from project:<slug>`); the running bot makes the change')
    .argument('[words...]', '`tool:<name> from project:<slug>`')
    .action((words: string[]) => run(`unplug ${words.join(' ')}`));
  program
    .command('undo')
    .description("Undo a project's last change (`project:<slug>`): its tools as they were before it; the running bot makes the change")
    .argument('[words...]', '`project:<slug>`')
    .action((words: string[]) => run(`undo ${words.join(' ')}`));
}
