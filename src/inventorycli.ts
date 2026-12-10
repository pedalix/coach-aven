// `orch inventory [slug] [--json]` (OpenSpec agent-inventory): what each project's agent of THIS installation can
// reach and who can reach it, from the installation directory's files and the environment — whether or not a bot
// runs. The reading is here, the document and its table are pure (inventory.ts).
//
// It writes nothing and opens no connection. That is why it does not call loadConfig(): that one also fails on
// settings the inventory does not need (a model credit, SANDBOX_IMAGE) and, under WEB_AUTH=link, writes a session
// secret into the installation directory. The `.env` is in the environment all the same — config.ts loads it when
// the CLI starts, as for every `orch` command — and only the settings below are read from it, names and switches.
// The environment reaches the document as presence only: `has(name)`, never a value (design D2).

import type { Command } from 'commander';
import { endpointEnv } from './messaging/config.js';
import { operatorControlsEnv, webConfigFrom, type WebConfig } from './config.js';
import { configFingerprint, inventory, inventoryText, onlyProject, type InventorySettings } from './inventory.js';
import { projectsConfigDefault, settingPath, statePath } from './paths.js';
import { loadProjects } from './projects.js';
import { Store } from './state.js';

type Env = Record<string, string | undefined>;

export interface InventoryIo {
  env: Env;
  out: (s: string) => void; // the inventory: nothing else ever goes to standard output
  err: (s: string) => void;
  exit: (status: number) => void; // a non-zero status
  now?: () => Date;
}

const processIo = (): InventoryIo => ({
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  exit: (status) => {
    process.exitCode = status;
  },
});

/** The installation's settings the inventory shows, from the environment (pure). */
export function inventorySettings(env: Env): InventorySettings {
  const list = (k: string) => (env[k] || '').split(',').map((s) => s.trim()).filter(Boolean);
  let web: WebConfig | undefined;
  try {
    web = webConfigFrom(env);
  } catch {
    web = undefined; // a web configuration the bot would refuse names no operator and no organisation here
  }
  const installation = env.INSTALLATION_ID?.trim();
  return {
    ...(installation ? { installation } : {}),
    operatorControls: operatorControlsEnv(env.OPERATOR_CONTROLS),
    ...(env.CLAUDE_MODEL ? { claudeModel: env.CLAUDE_MODEL } : {}),
    ...(env.CLAUDE_CLI_VERSION ? { cliVersion: env.CLAUDE_CLI_VERSION } : {}),
    homeTenants: [...new Set([env.SLACK_HOME_TEAM_ID, env.TEAMS_TENANT_ID, web?.org].filter((t): t is string => !!t))],
    // As the drivers pass them to the operator rule (chat/teams/app.ts, chat/web/app.ts — `local` is the link mode's one user).
    configuredOperators: [...list('TEAMS_OPERATORS'), ...(web?.operators ?? []), ...(web?.auth === 'link' ? ['local'] : [])],
    slack: !!env.SLACK_APP_TOKEN,
    endpoint: endpointEnv(env).endpoint !== undefined,
  };
}

// loadProjects and the Store log through console.log — standard output — (a retired block, legacy records): while
// they read, such a line goes to standard error, so the JSON form stays one document a program can parse.
function quietly<T>(err: (s: string) => void, f: () => T): T {
  const log = console.log;
  console.log = (...a: unknown[]) => err(`${a.map(String).join(' ')}\n`);
  try {
    return f();
  } finally {
    console.log = log;
  }
}

/** One run; the exit status: 0, 2 for a slug the registry does not list, 1 when the registry (or a file beside it) or the state does not load. */
export function runInventory(args: { slug?: string; json?: boolean }, io: InventoryIo): number {
  const message = (e: unknown) => `${e instanceof Error ? e.message : String(e)}\n`;
  let path: string;
  let reg: ReturnType<typeof loadProjects>;
  let fingerprint: string;
  try {
    path = settingPath(io.env.PROJECTS_CONFIG_PATH, io.env) ?? projectsConfigDefault(io.env);
    reg = quietly(io.err, () => loadProjects(path, io.env)); // its own message, the one the bot stops its start with
    // The files the registry was just read from, to compare with the load the bot recorded (configLoaded in
    // state.json); a file the loader skips but cannot be read either (a prompt of an unlisted slug) fails here.
    fingerprint = configFingerprint(path);
  } catch (e) {
    io.err(message(e));
    return 1;
  }
  if (args.slug !== undefined && !reg.projects.some((p) => p.slug === args.slug)) {
    io.err(`no project ${JSON.stringify(args.slug)} in ${path} — its projects: ${reg.projects.map((p) => p.slug).join(', ')}\n`);
    return 2;
  }
  let store: Store;
  try {
    store = quietly(io.err, () => new Store(statePath(io.env)));
  } catch (e) {
    io.err(message(e));
    return 1;
  }
  const has = (name: string) => (io.env[name] ?? '') !== '';
  const doc = inventory(reg, store, has, inventorySettings(io.env), io.now?.() ?? new Date(), fingerprint);
  const shown = args.slug !== undefined ? onlyProject(doc, args.slug)! : doc;
  io.out(args.json ? `${JSON.stringify(shown, null, 2)}\n` : `${inventoryText(shown)}\n`);
  return 0;
}

export function registerInventoryCommand(program: Command, io: InventoryIo = processIo()): void {
  program
    .command('inventory [slug]')
    .description("What each project's agent can reach and who can reach it, from this installation's files — no secret values, nothing written (docs/runtime-config.md → Inventory)")
    .option('--json', 'one JSON document (schema 1) instead of the table')
    .action((slug: string | undefined, opts: { json?: boolean }) => {
      const status = runInventory({ ...(slug !== undefined ? { slug } : {}), json: opts.json === true }, io);
      if (status !== 0) io.exit(status);
    });
}
