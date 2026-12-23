// `orch inventory [slug] [--json]` (OpenSpec agent-inventory): what each project's agent of THIS installation can
// reach and who can reach it, from the installation directory's files and the environment — whether or not a bot
// runs. The reading is here, the document and its table are pure (inventory.ts).
//
// It writes nothing and opens no connection. That is why it does not call loadConfig(): that one also fails on
// settings the inventory does not need (a model credit, SANDBOX_IMAGE) and, under WEB_AUTH=link, writes a session
// secret into the installation directory. The `.env` is in the environment all the same — config.ts loads it when
// the CLI starts, as for every `orch` command — and only the settings below are read from it, names and switches.
// The environment reaches the document as presence only: `has(name)`, never a value (design D2). So does a node's
// tool's secret (chat-write-path D12): `secretIsSet` reads `secrets/<tool>/<NAME>` as the bot reads it at a call
// (secrets.ts `secretValue`) — into this command's memory, as the environment already is — and keeps only whether
// it has a value, so the picture and the call cannot disagree on an empty file or one the process cannot read.

import { existsSync, readFileSync } from 'node:fs';
import type { Command } from 'commander';
import { parseCatalogue } from './catalogue.js';
import { endpointEnv } from './messaging/config.js';
import { configWritesEnv, operatorControlsEnv, rulesEnv, webConfigFrom, type WebConfig } from './config.js';
import { configFingerprint, inventory, inventoryText, onlyProject, type HasSecret, type InventoryDocument, type InventorySettings, type InventoryState, type KeptAnswer } from './inventory.js';
import { readContexts, type Context } from './org/orgs.js';
import { ownOf } from './org/own.js';
import { cataloguePath, installDir, projectsConfigDefault, settingPath, statePath } from './paths.js';
import { loadProjects, setOwnTenants, type ProjectsRegistry } from './projects.js';
import { secretValue } from './secrets.js';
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
    ...(env.CODEX_MODEL?.trim() ? { codexModel: env.CODEX_MODEL.trim() } : {}),
    ...(env.CODEX_EFFORT?.trim() ? { codexEffort: env.CODEX_EFFORT.trim() } : {}),
    ...(env.CLAUDE_CLI_VERSION ? { cliVersion: env.CLAUDE_CLI_VERSION } : {}),
    homeTenants: [...new Set([env.SLACK_HOME_TEAM_ID, env.TEAMS_TENANT_ID, web?.org, env.WHATSAPP_NUMBER?.replace(/[^0-9]/g, '')].filter((t): t is string => !!t))],
    // As the drivers pass them to the operator rule (chat/teams/app.ts, chat/web/app.ts — `local` is the link mode's one user).
    configuredOperators: [...list('TEAMS_OPERATORS'), ...(web?.operators ?? []), ...(web?.auth === 'link' ? ['local'] : [])],
    slack: !!env.SLACK_APP_TOKEN,
    endpoint: endpointEnv(env).endpoint !== undefined,
  };
}

/**
 * Whether a tool's secret has a value on this machine, by the bot's own rule (secrets.ts `secretValue`, what a call
 * reads): no file, an empty one or one of white space alone has none; a file the process cannot read (its mode,
 * another owner, a directory) fails the call, so it counts as none too. Only the boolean leaves this function.
 */
export function secretIsSet(env: Env): HasSecret {
  return (tool, name) => {
    try {
      return secretValue(tool, name, env) !== undefined;
    } catch {
      return false;
    }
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
export async function runInventory(args: { slug?: string; json?: boolean }, io: InventoryIo): Promise<number> {
  const message = (e: unknown) => `${e instanceof Error ? e.message : String(e)}\n`;
  let path: string;
  let reg: ReturnType<typeof loadProjects>;
  let fingerprint: string;
  try {
    path = settingPath(io.env.PROJECTS_CONFIG_PATH, io.env) ?? projectsConfigDefault(io.env);
    // Its own message, the one the bot stops its start with; and the bot's own judgment of an empty list (it loads where the bot writes the file).
    // The installation's own surfaces are one party for the shared-project check, as in the bot (root.ts): here they are
    // what the settings name, since no surface resolves a home without the bot.
    setOwnTenants(() => inventorySettings(io.env).homeTenants);
    reg = quietly(io.err, () => loadProjects(path, io.env, { mayBeEmpty: configWritesEnv(io.env, path).on }));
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
  let doc: InventoryDocument;
  try {
    const say = (text: string): void => io.err(`${text}\n`);
    // The organisations: to name the kept answers by, and the own one, which a project without the field is in.
    const orgs = existsSync(cataloguePath(io.env)) || rulesEnv(io.env.RULES) ? readContexts({ dir: installDir(io.env), rules: rulesEnv(io.env.RULES), log: { info: say, warn: say } }) : [];
    doc = inventoryOf({ reg, state: store, path, fingerprint, orgs }, io.env, io.now?.() ?? new Date());
  } catch (e) {
    io.err(message(e));
    return 1;
  }
  const shown = args.slug !== undefined ? onlyProject(doc, args.slug)! : doc;
  io.out(args.json ? `${JSON.stringify(shown, null, 2)}\n` : `${inventoryText(shown)}\n`);
  return 0;
}

/**
 * The inventory of a registry and a state somebody already read: `orch inventory` reads both from the files, the
 * running bot gives the ones it runs on (picture.ts). `fingerprint`: configFingerprint of the files at `path` (none: no config part);
 * `orgs`: the organisations the node holds, to name the kept answers by.
 */
export function inventoryOf(
  src: { reg: ProjectsRegistry; state: InventoryState; path: string; fingerprint?: string; orgs: readonly Pick<Context, 'id' | 'name' | 'own'>[] },
  env: Env,
  now: Date,
): InventoryDocument {
  const has = (name: string) => (env[name] ?? '') !== '';
  // Whether the bot may write its configuration here, judged as the bot judges it (config.ts): then a session's `host` has `propose_change`.
  const writes = configWritesEnv(env, src.path).on;
  const own = ownOf(src.orgs);
  return inventory(src.reg, src.state, has, { ...inventorySettings(env), ...(writes ? { writes } : {}), ...(own ? { own } : {}) }, now, src.fingerprint, { hasSecret: secretIsSet(env), kept: keptAnswers(env, src.orgs) });
}

/**
 * What other nodes open to this one, as the bot last kept it (`catalogue.json`, catalogue.ts): read, never asked
 * afresh. The file keys an answer by the organisation's id, a KeptAnswer by its name (a project's `organisation`):
 * each id is mapped through the organisations the node holds, and an answer of an organisation the node is no longer
 * in is left out.
 */
function keptAnswers(env: Env, orgs: readonly Pick<Context, 'id' | 'name'>[]): KeptAnswer[] {
  const path = cataloguePath(env);
  if (!existsSync(path)) return [];
  const names = new Map(orgs.map((o) => [o.id, o.name]));
  return Object.entries(parseCatalogue(readFileSync(path, 'utf8'))).flatMap(([holder, byId]) =>
    Object.entries(byId).flatMap(([id, k]) => (names.has(id) ? [{ holder, organisation: names.get(id)!, at: k.at, tools: k.tools }] : [])),
  );
}

export function registerInventoryCommand(program: Command, io: InventoryIo = processIo()): void {
  program
    .command('inventory [slug]')
    .description("What each project's agent can reach and who can reach it, from this installation's files — no secret values, nothing written (docs/runtime-config.md → Inventory)")
    .option('--json', 'one JSON document (schema 1) instead of the table')
    .action(async (slug: string | undefined, opts: { json?: boolean }) => {
      const status = await runInventory({ ...(slug !== undefined ? { slug } : {}), json: opts.json === true }, io);
      if (status !== 0) io.exit(status);
    });
}
