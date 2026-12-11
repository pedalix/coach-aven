// `aven allow|revoke|rules` (OpenSpec `session-authority`, task 4.6; design D4): the rules' commands on the node's own
// machine — `orch allow …` until `node-login` gives the program the name `aven`. The text and the answers are the
// chat's (src/chat/core/rulescommands.ts): `allow <who> <verb> <what> [for <n>m|<n>h | until <time>]`,
// `revoke <who> <verb> <what>`, `rules [<what>]`, a person written as the rules name one (`slack:U0MIRA`).
//
// THE BOT STAYS THE ONLY WRITER. The command writes no rule: it leaves a request with an answer in `control/`
// (control.ts `request`) and prints the bot's answer, and the bot answers it with the node's authority as the command
// line's own ask (`via: cli`, the person `cli`, one of the node's operators): checked, journalled and recorded there,
// exactly once. `rules` asks the bot too — the table is the bot's. A bot that does not take the request within five
// seconds is not running: the command says so and exits 2, and nothing is written then or later. Without RULES=1 the
// commands do not exist, and the bot answers no such request (it has no authority to answer with).
import type { Command } from 'commander';
import type { Authority } from './authority.js';
import { answerRules, isRulesVerb, type OpenTasks, type RulesAnswer, type RulesVerb } from './chat/core/rulescommands.js';
import { rulesEnv } from './config.js';
import { NOT_RUNNING, request } from './control.js';
import { CLI_PERSON } from './ruletable.js';

type Env = Record<string, string | undefined>;

/** The request's operation in `control/`: the bot's dispatcher (plane.ts `onRequest`) hands such a body to `handleRulesRequest`. */
export const RULES_OP = 'rules';
export interface RulesRequest {
  op: typeof RULES_OP;
  verb: RulesVerb;
  /** What follows the verb, as typed. */
  text: string;
}

/** How the commands are typed on this machine, for the usage line of an answer. */
const CLI_CMD = 'aven';

/**
 * The bot's side: a request's command, answered as the command line's own ask. A request is data written by a process
 * that may write the installation's files: its text is parsed here as the chat's is, and nothing in it is taken for
 * granted. The command line has no conversation, so `rules` without a thing is the node's.
 */
export function handleRulesRequest(body: unknown, authority: Authority, o: { tz?: string; tasks?: OpenTasks; clock?: () => number } = {}): RulesAnswer {
  const req = body as Partial<RulesRequest> | null;
  if (!req || req.op !== RULES_OP || !isRulesVerb(req.verb) || typeof req.text !== 'string') {
    return { ok: false, text: 'not a rules request: `{ "op": "rules", "verb": "allow|revoke|rules", "text": "<what follows the verb>" }`' };
  }
  return answerRules(req.verb, req.text, { person: CLI_PERSON }, 'cli', {
    authority,
    tz: o.tz ?? (process.env.AVEN_TZ || 'UTC'), // the bot's own zone, as pollers.ts ROUTINE_TZ reads it
    cmd: CLI_CMD,
    ...(o.tasks ? { tasks: o.tasks } : {}),
    ...(o.clock ? { clock: o.clock } : {}),
  });
}

export interface RulesIo {
  env: Env;
  out: (s: string) => void;
  err: (s: string) => void;
  exit: (status: number) => void;
}

const processIo = (): RulesIo => ({
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  exit: (status) => {
    process.exitCode = status;
  },
});

/** The command's side: the request sent, its answer printed. Exit status: 0 done, 1 refused (or no rule in the text), 2 the bot not running. */
export async function runRules(verb: RulesVerb, text: string, io: RulesIo): Promise<number> {
  const r = await request({ op: RULES_OP, verb, text } satisfies RulesRequest, { env: io.env });
  if (!r.ok) {
    io.err(`${r.why}${r.why === NOT_RUNNING ? ': nothing was written' : ''}\n`);
    return r.why === NOT_RUNNING ? 2 : 1;
  }
  const a = r.answer as RulesAnswer;
  (a.ok ? io.out : io.err)(`${a.text}\n`);
  return a.ok ? 0 : 1;
}

/** Registers `allow`, `revoke` and `rules` with RULES=1; registers nothing otherwise. */
export function registerRulesCommands(program: Command, io: RulesIo = processIo()): void {
  if (!rulesEnv(io.env.RULES)) return;
  const run = async (verb: RulesVerb, words: readonly string[]): Promise<void> => {
    const status = await runRules(verb, words.join(' '), io);
    if (status !== 0) io.exit(status);
  };
  program
    .command('allow')
    .description('Write a rule (`<who> <verb> <what> [for <n>m|<n>h | until <time>]`) as one of the node\'s operators; the running bot keeps it (docs/rules.md)')
    .argument('[words...]', '`<who> <verb> <what> [for <n>m|<n>h | until <time>]`')
    .action((words: string[]) => run('allow', words));
  program
    .command('revoke')
    .description('Take a rule out of the table (`<who> <verb> <what>`), a derived one included; the running bot keeps it')
    .argument('[words...]', '`<who> <verb> <what>`')
    .action((words: string[]) => run('revoke', words));
  program
    .command('rules')
    .description('The rules that reach a thing (`tool:<name>`, `session:<id>`, `project:<slug>`, `context:<org>`; the node when none), as the running bot holds them')
    .argument('[words...]', '`<what>`: the thing; the node when none')
    .action((words: string[]) => run('rules', words));
}
