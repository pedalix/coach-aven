// `aven` (OpenSpec `node-login`, tasks 1.1 to 1.5 and 6.4; design D1 to D4): the command line under a second name,
// and the verbs a fresh machine needs — `start`, `login`, `logout`, `status`. `aven` and `orch` are ONE program
// (`src/cli.ts`, both `bin` names in package.json, `aven` on the image's PATH): every command works under either
// name, and the program is named after the name it was run by (`programName`), which only its help shows.
//
// - `aven start [slack|teams|web]` runs what `orch <driver>` runs, and the web chat when no driver is named (D2): a
//   new machine has no Slack or Teams app. The start itself is cli.ts's own function, handed in.
// - `aven login <organisation>` drives block 2 (`src/org/node.ts`) and needs no running bot (D4): with `RULES` unset it
//   refuses first, claiming no name and writing nothing; an entry file that names another organisation is refused;
//   on an organisation the node does not hold, the entry is shown (from the hub's directory, or the file) and the
//   node's operator confirms it; then, on a machine with no hub settings given `--hub`, the name is claimed and the
//   key and settings written (`src/messaging/join.ts`); then the sign-in, whose code comes back to the loopback
//   listener; then the pin. On an organisation the node holds, no entry is shown: the person's sign-in is added. The
//   result line names the organisation, the person and the end of the sign-in; the exit status is 0 only when
//   something was joined or added.
// - `aven logout <organisation>` leaves it: the sign-ins, then the pin (block 2's `leave`).
// - After either, a running bot is told through `control/` to read the organisations again (`handleContextsRequest`
//   is its side); a bot that does not take the request within five seconds is not running, which is fine: it reads
//   them when it starts.
// - `aven status` reads the installation's files only (`orgs.json`, `signins/`, the hub settings of `.env`, the table of
//   nodes in `state.json`) and exits 0, with or without an organisation, with or without a bot. The nodes it shows are
//   those the bot counted once (the table): the hub's list of an organisation is the bot's, in memory, and not on disk.
//
// None of these needs the running bot. The commands that do (`allow`, `revoke`, `rules`: rulescli.ts; `plug`, `unplug`,
// `undo`: changescli.ts) each send a request with an answer in `control/` (control.ts): not taken within five seconds,
// it is withdrawn and the command exits 2 with `the bot is not running` (task 1.3; src/aven.test.ts drives them).
//
// Every effect is behind `AvenDeps` — the terminal, the browser, the network, the clock of the hub's answer, the bot's
// start — so `src/aven.test.ts` drives the real commands through a commander program.
import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { CHAT_DRIVERS, type ChatDriverName } from './chat/drivers.js';
import { rulesEnv } from './config.js';
import { NOT_RUNNING, request, type Answered } from './control.js';
import { log as defaultLog } from './log.js';
import { messagingEnv } from './messaging/config.js';
import type { SocketFactory } from './messaging/hubclient.js';
import { prepareNode } from './messaging/join.js';
import type { NodeTable } from './messaging/nodes.js';
import { orgNameError, parseOrgEntry } from './org/entry.js';
import { join, leave, loopback, NOTICE_BEFORE_MS, readContexts, signIn, signInsOf, SIGNIN_PORT, type Outcome, type Redirect } from './org/node.js';
import { installDir, statePath } from './paths.js';
import type { Plane } from './plane.js';

type Env = Record<string, string | undefined>;

/** The name the program was run by: `aven` when its file is called that (the `bin` link, the image's command), else `orch`. */
export function programName(argv: readonly string[] = process.argv): 'aven' | 'orch' {
  return basename(argv[1] ?? '') === 'aven' ? 'aven' : 'orch';
}

export interface AvenDeps {
  /** The environment as config.ts loaded it from the installation's `.env`: AVEN_DIR, RULES, the hub settings. */
  env: Env;
  out: (s: string) => void;
  err: (s: string) => void;
  exit: (status: number) => void;
  /** Run the bot with a chat driver: what `orch <driver>` runs (cli.ts's own function). */
  start: (driver: ChatDriverName) => Promise<void>;
  /** Ask the node's operator to confirm the entry shown: yes or no. */
  confirm: (question: string) => Promise<boolean>;
  /** Hand the sign-in's address to the person. */
  open: (url: URL) => void;
  /** How the sign-in's code comes back: the loopback listener of node.ts on its fixed port. */
  redirect: Redirect;
  /** The hub's directory and the provider. */
  fetch: typeof fetch;
  /** The one connection that claims a fresh machine's name; a WebSocket when absent. */
  socket?: SocketFactory;
  /** A request with an answer to the running bot (control.ts). */
  request: (body: unknown, o?: { env?: Env; deadlineMs?: number }) => Promise<Answered>;
  hostname?: () => string;
  log: Pick<typeof defaultLog, 'info' | 'warn'>;
}

/** At a terminal: the question on standard error, yes only for `y` or `yes`; no answer at all (input closed) is no. */
function askYes(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise<boolean>((resolve) => {
    rl.once('close', () => resolve(false));
    rl.question(`${question} [y/N] `, (a) => resolve(/^y(es)?$/i.test(a.trim())));
  }).finally(() => rl.close());
}

/** The process's own terminal, network and bot: what `src/cli.ts` runs with; only `start` is its to give. */
export function avenDeps(start: AvenDeps['start'], over: Partial<AvenDeps> = {}): AvenDeps {
  return {
    env: process.env,
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    exit: (status) => {
      process.exitCode = status;
    },
    start,
    confirm: askYes,
    open: (url) => process.stdout.write(`Open this address in a browser on this machine:\n  ${url.href}\n`),
    redirect: loopback(),
    fetch: (input, init) => fetch(input, init),
    request,
    log: defaultLog,
    ...over,
  };
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const iso = (ms: number): string => new Date(ms).toISOString();

// ── the running bot, told to read the organisations again ───────────────────────────────────────

/** The request that tells a running bot to read the node's organisations again. */
export const CONTEXTS_OP = 'contexts';
export interface ContextsAnswer {
  ok: boolean;
  text: string;
}

/**
 * The bot's side: read `orgs.json` again (the plane's `reload`), and say which organisations it holds now. Without
 * the plane (`RULES` unset on the running bot) it counts none, and says so.
 */
export async function handleContextsRequest(body: unknown, plane: Pick<Plane, 'reload' | 'contexts'> | undefined): Promise<ContextsAnswer> {
  if ((body as { op?: unknown } | null)?.op !== CONTEXTS_OP) return { ok: false, text: `not a request to read the organisations: \`{ "op": "${CONTEXTS_OP}" }\`` };
  if (!plane) return { ok: false, text: 'its RULES are off, so it counts no organisation' };
  await plane.reload();
  const names = plane.contexts().map((c) => c.name);
  return { ok: true, text: names.length ? `it holds ${names.join(', ')}` : 'it holds no organisation' };
}

/** After a join, a sign-in or a leave: a running bot reads the organisations again; none running is fine. */
async function tellBot(d: AvenDeps): Promise<void> {
  let r: Answered;
  try {
    r = await d.request({ op: CONTEXTS_OP }, { env: d.env });
  } catch (e) {
    r = { ok: false, why: message(e) };
  }
  if (r.ok) {
    const a = r.answer as ContextsAnswer | undefined;
    if (a?.ok) d.out(`The running bot read the organisations again: ${a.text}.\n`);
    else d.err(`The running bot did not read the organisations again: ${a?.text ?? 'it gave no answer'}.\n`);
  } else if (r.why === NOT_RUNNING) d.out('No bot runs here: it reads the organisations when it starts.\n');
  else d.err(`The running bot could not be told (${r.why}): it reads the organisations at its next start or /aven reload.\n`);
}

// ── login, logout, status (tasks 1.5, 6.4) ──────────────────────────────────────────────────────

const RULES_OFF = "Joining an organisation needs the node's rules: set RULES=1 in the installation's .env first. Nothing was claimed or written.";

async function held(dir: string, d: AvenDeps): Promise<string[]> {
  return (await readContexts({ dir, rules: true, log: d.log })).map((c) => c.name);
}

/** `aven login`: the exit status. */
async function login(org: string, o: { entry?: string; hub?: string; name?: string }, d: AvenDeps): Promise<number> {
  const fail = (why: string): number => (d.err(`${why}\n`), 1);
  const env = d.env;
  if (!rulesEnv(env.RULES)) return fail(RULES_OFF);
  const bad = orgNameError(org);
  if (bad) return fail(`Nothing joined: ${bad}.`);
  if (o.entry !== undefined) {
    let name: string;
    try {
      name = parseOrgEntry(JSON.parse(readFileSync(o.entry, 'utf8'))).name;
    } catch (e) {
      return fail(`The entry in ${o.entry} is refused: ${message(e)}`);
    }
    if (name !== org) return fail(`${o.entry} is the entry of ${name}, not of ${org}: nothing joined.`);
  }
  const dir = installDir(env);
  let joining: boolean;
  try {
    joining = o.entry !== undefined || !(await held(dir, d)).includes(org);
  } catch (e) {
    return fail(message(e));
  }
  const directory = o.hub ?? env.HUB_URL?.trim();
  if (joining && o.entry === undefined && !directory) return fail(`No hub to ask for the entry of ${org}: give --hub <url>, or the entry itself with --entry <file>. Nothing joined.`);
  const p = prepareNode({ env, ...(o.hub !== undefined ? { hub: o.hub } : {}), ...(o.name !== undefined ? { name: o.name } : {}), ...(d.hostname ? { hostname: d.hostname } : {}), ...(d.socket ? { socket: d.socket } : {}), say: (t) => d.out(`${t}\n`) });
  if (!p.ok) return fail(p.why);
  // node.ts shows the entry and makes the code's way back ready before the browser opens: the way back is where the
  // operator confirms the entry, and where a fresh machine claims its name and writes its key and settings. Refused
  // there, nothing of the sign-in has begun and nothing is pinned.
  const redirect: Redirect = async () => {
    if (joining && !(await d.confirm(`Join ${org} with this entry?`))) throw new Error(`The entry of ${org} was not confirmed: nothing joined.`);
    const put = await p.node.put();
    if (!put.ok) throw new Error(put.why);
    return d.redirect();
  };
  const deps = { dir, signingKey: p.node.keys.signing.public, rules: true, fetch: d.fetch, log: d.log, open: d.open, say: (l: string) => d.out(`${l}\n`) };
  let r: Outcome;
  try {
    r = joining ? await join(o.entry !== undefined ? { file: o.entry } : { hub: directory!, name: org }, redirect, deps) : await signIn(org, redirect, deps);
  } catch (e) {
    r = { ok: false, why: message(e) };
  }
  if (!r.ok) return fail(r.why);
  d.out(`${r.org}: ${r.person} is signed in on this node until ${iso(r.until)}.\n`);
  await tellBot(d);
  return 0;
}

/** `aven logout`: the exit status. */
async function logout(org: string, d: AvenDeps): Promise<number> {
  let r: ReturnType<typeof leave>;
  try {
    r = leave(org, { dir: installDir(d.env), log: d.log });
  } catch (e) {
    r = { ok: false, why: message(e) };
  }
  if (!r.ok) {
    d.err(`${r.why}\n`);
    return 1;
  }
  d.out(`${org}: this node left it; its sign-ins and its pin are deleted.\n`);
  await tellBot(d);
  return 0;
}

/**
 * The table of nodes the bot keeps in `state.json` (`link.nodes`; src/messaging/nodes.ts), read from the file and
 * never through the store, so that the command rewrites nothing under a running bot. None when the bot never met a node.
 */
function nodesOf(env: Env): NodeTable {
  try {
    const nodes = (JSON.parse(readFileSync(statePath(env), 'utf8')) as { link?: { nodes?: unknown } }).link?.nodes;
    return nodes && typeof nodes === 'object' ? (nodes as NodeTable) : {};
  } catch {
    return {};
  }
}

/** `aven status`: the exit status — 0 unless the installation's files cannot be read. */
async function status(d: AvenDeps): Promise<number> {
  const env = d.env;
  const dir = installDir(env);
  let hub: string;
  try {
    const m = messagingEnv(env);
    hub = m.hub ? `hub: ${m.installation} at ${m.hub.url}` : m.hubProblem ? `hub: none in use (${m.hubProblem})` : 'hub: none — this node is listed on no hub';
  } catch (e) {
    hub = `hub: none in use (${message(e)})`;
  }
  d.out(`${hub}\n`);
  let contexts;
  try {
    contexts = await readContexts({ dir, rules: true, log: d.log });
  } catch (e) {
    d.err(`${message(e)}\n`);
    return 1;
  }
  if (!contexts.length) {
    d.out('This node holds no organisation.\n');
    return 0;
  }
  const now = Date.now();
  const nodes = nodesOf(env);
  for (const c of contexts) {
    d.out(`${c.name}  ${c.id}\n  joined ${c.at} by ${c.by}, entry from ${c.from}, provider ${c.entry.issuer}\n`);
    const signIns = signInsOf(c.name, { dir });
    if (!signIns.length) d.out('  nobody is signed in\n');
    for (const s of signIns) {
      const where = s.for === 'cli' ? 'at the command line' : `for ${s.for}`;
      // An hour left means no renewal came (it is due at half the lifetime): ending, whether or not tries go on —
      // what the operators are told then (organisation-membership: A node with no alert channel).
      const state = s.until - now <= NOTICE_BEFORE_MS ? ', ending' : s.renewing ? ', renewing' : '';
      const end = s.until <= now ? `ended ${iso(s.until)}` : `until ${iso(s.until)}${state}`;
      d.out(`  ${s.person}  ${where}  ${end}${s.ended ? ` (renewing ended: ${s.ended})` : ''}\n`);
    }
    for (const [name, row] of Object.entries(nodes).sort(([a], [b]) => a.localeCompare(b))) {
      if (!Object.hasOwn(row.orgs, c.id)) continue;
      const until = row.orgs[c.id]!;
      d.out(`  node ${name}: ${until > now ? `a member node until ${iso(until)}` : `no member node since ${iso(until)}`}\n`);
    }
  }
  if (!rulesEnv(env.RULES)) d.out("RULES is off: the node counts none of these organisations until RULES=1; nothing is deleted.\n");
  return 0;
}

// ── the commands ────────────────────────────────────────────────────────────────────────────────

/** Registers `start`, `login`, `logout` and `status`; every effect is `deps`', defaulting to the process's own. */
export function registerAvenCommands(program: Command, given: Pick<AvenDeps, 'start'> & Partial<AvenDeps>): void {
  const d = avenDeps(given.start, given);
  const done = (s: number): void => {
    if (s !== 0) d.exit(s);
  };
  program
    .command('start [driver]')
    .description(`Run the bot: \`start\` alone is the web chat (\`orch web\`), \`start <driver>\` is \`orch <driver>\` (${CHAT_DRIVERS.join(', ')})`)
    .action(async (driver?: string) => {
      const name = driver ?? 'web';
      if (!(CHAT_DRIVERS as readonly string[]).includes(name)) {
        d.err(`No chat driver ${JSON.stringify(name)}: this build has ${CHAT_DRIVERS.join(', ')}.\n`);
        return d.exit(2);
      }
      await d.start(name as ChatDriverName);
    });
  program
    .command('login <organisation>')
    .description(
      "Join an organisation, or add your sign-in to one this node holds (RULES=1 first): the entry is shown, from the hub's directory or --entry, and confirmed; then you sign in at its provider; no running bot needed",
    )
    .option('--entry <file>', "the organisation's entry from its own file; the hub's directory is not asked")
    .option('--hub <url>', "the hub's wss:// address: its directory, and on a machine with no hub settings the hub this node claims its name at first")
    .option('--name <name>', 'the name this node claims at the --hub (default: the host name); never another than its INSTALLATION_ID when one is set')
    .addHelpText('after', `\nThe sign-in comes back to http://localhost:${SIGNIN_PORT}/signin only, so the browser runs on this machine: the hub's sign-in page, for a browser elsewhere, is not built yet.`)
    .action(async (org: string, o: { entry?: string; hub?: string; name?: string }) => done(await login(org, o, d)));
  program
    .command('logout <organisation>')
    .description("Take this node out of an organisation: its sign-ins there, then its pin, are deleted; no running bot needed")
    .action(async (org: string) => done(await logout(org, d)));
  program
    .command('status')
    .description("This node's hub name and organisations, with who is signed in and until when: read from the installation's files")
    .action(async () => done(await status(d)));
}
