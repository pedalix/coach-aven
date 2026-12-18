#!/usr/bin/env -S npx tsx
import { Command } from 'commander';
import { installDirLine, loadConfig, retiredEnvWarnings } from './config.js';
import { runChat } from './chat/root.js';
import { log } from './log.js';
import { creditBootLine } from './credit.js';
import { initSentry, captureError, flushSentry } from './sentry.js';
import { registerSourcesCommands } from './sources/cli.js';
import { registerRoutinesCommands } from './routinescli.js';
import { registerHubCommands } from './messaging/cli.js';
import { registerInventoryCommand } from './inventorycli.js';
import { programName, registerAvenCommands } from './avencli.js';
import { registerRulesCommands } from './rulescli.js';
import { registerChangeCommands } from './changescli.js';
import { registerSecretCommands } from './secretscli.js';
import type { ChatDriverName } from './chat/drivers.js';
import { UsageError } from './sources/errors.js';
import { unknownCommandText } from './chat/drivers.js';
import { runMirror } from './mirrorjob.js';

const program = new Command();
// One program under two names (OpenSpec node-login D1): `aven` is the name a person types on a machine, `orch` the
// one every existing script and unit keeps. The same commands answer to both.
program.name(programName(process.argv)).description('CoachAven — per-project coding-agent sandboxes driven from Slack');
// Positional option parsing lets `orch sources auth <slug> <kind> login --client x` hand the
// trailing flags to the connector untouched instead of commander rejecting them.
program.enablePositionalOptions();

// What `orch <driver>` and `aven start [<driver>]` both run.
const runDriver = async (driver: ChatDriverName): Promise<void> => {
  log.info(installDirLine()); // once, before the chat driver starts (installation-directory)
  const cfg = loadConfig();
  initSentry(cfg); // no-op unless SENTRY_DSN is set
  for (const w of retiredEnvWarnings(process.env)) log.warn(w);
  log.info(creditBootLine(cfg.credit));
  await runChat(cfg, driver);
};

program
  .command('slack')
  .description('Run the Slack bot (Socket Mode): channel→project, thread→Claude session')
  .action(() => runDriver('slack'));

program
  .command('teams')
  .description('Run the Microsoft Teams bot (HTTPS endpoint behind your reverse proxy): channel→project, reply chain→Claude session')
  .action(() => runDriver('teams'));

program
  .command('web')
  .description('Run the web chat (an HTTP listener behind your reverse proxy, OIDC login): room→project, thread→Claude session')
  .action(() => runDriver('web'));

program
  .command('whatsapp')
  .description('Run the WhatsApp surface (Cloud API webhook behind your reverse proxy): a 1:1 chat with the business number, project by picker or slug')
  .action(() => runDriver('whatsapp'));

program
  .command('mirror')
  .description('Mirror the repos listed in mirrors.json (installation directory) into the App’s organization — the crontab job (docs/runtime-config.md → Repo mirrors)')
  .action(async () => {
    process.exit(await runMirror());
  });

registerSourcesCommands(program);
registerRoutinesCommands(program);
registerHubCommands(program);
registerInventoryCommand(program);
// The control plane's commands (docs/architecture.md): `start`, `org`, `login`, `logout`, `status` (a machine and its
// organisations; they need no running bot, and name RULES=1 where the rules are off). The others ask the running bot
// through `control/`: `allow`, `revoke`, `rules` exist only with RULES=1, and `plug`, `unplug`, `undo`, `add`, `secret`
// only with CONFIG_WRITES=1 and RULES=1: without them each is an unknown command, as on a release before them.
registerAvenCommands(program, { start: runDriver });
registerRulesCommands(program);
registerChangeCommands(program);
registerSecretCommands(program);

// An unknown command (e.g. a chat driver this build doesn't have) lists the run modes.
program.on('command:*', (operands: string[]) => {
  process.stderr.write(`${unknownCommandText(operands[0] ?? '')}\n`);
  process.exit(1);
});

program.parseAsync(process.argv).catch(async (err) => {
  // A wrong invocation is not an incident: plain message, exit 2, nothing to Sentry.
  if (err instanceof UsageError) {
    process.stderr.write(`${err.message}\n`);
    process.exit(2);
  }
  log.error(err instanceof Error ? err.stack || err.message : String(err));
  captureError(err);
  await flushSentry();
  process.exit(1);
});
