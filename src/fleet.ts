// The fleet's tools (OpenSpec `fleet-tools`): the checkout that holds an operator's overlays serves its own commands
// as MCP over HTTP — `where`, `ship --plan`, `ship`, `deploy.sh <slug> status|logs` and the names guard — so that a
// node can hold them as its tools (`shared-tools`, docs/runtime-config.md → *Node tools*). An agent then asks what
// runs where, reads a bot's log and ships from a sandbox that holds no overlay, no SSH key and no deploy credential:
// the checkout does the work with the operator's own environment, and only text goes back. Whether a session may
// call is the calling node's rules' question, per call; this server checks its bearer and nothing else.
//
// Two servers on one listener, because a node marks a TOOL risky and not a function (`risky` in its definition):
//
//   /fleet/mcp    everything that reads, and `ship` for canary installations (CANARY=1 in the overlay)
//   /release/mcp  `ship` for any installation, a release stage included: the one a node marks `"risky": true`,
//                 so that each call waits for a person's Approve
//
// The split follows the overlays and keeps no list of its own: an installation is a canary because its overlay says
// so, exactly as `ship` reads it. A release is also a VERSION: `ship <canary> --version v1.2.3` tags and publishes
// v1.2.3 when there is no such tag, so the fleet's `ship` takes a commit's image (`sha-<commit>`) and nothing else.
//
// Every function is a command of this checkout, run in it under a time limit below the calling node's (shared-tools
// D9 ends a tool's call after 115 s). `ship` outlives that limit — a release waits for its workflow — so it is
// started and left: `progress` reads its lines and its exit status from three files beside the ship lock, which
// outlive this server too. `ship` itself still allows one ship at a time (shiplock.ts); the files only keep a second
// start from writing over the lines of a running one.
//
// What goes back is text for a model: colour codes out, token-shaped strings out (scrub.ts, exact forms only — a
// commit hash is not a secret), the end kept when it is too long. The process runner, the starter of a ship, the
// clock and the pause between two looks at a ship come in: fleetcli.ts gives the real ones, the tests fakes.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mcpServer, type HostToolDef, type JsonRpc, type ToolResult } from './hosttools.js';
import { gate, parseRpc, rpcReply, type Headers, type HttpReply } from './mcphttp.js';
import { scrubText } from './scrub.js';
import type { Overlay } from './ship.js';

export const FLEET_PATH = '/fleet/mcp';
export const RELEASE_PATH = '/release/mcp';
/** A waited command's limit: under the 115 s after which the calling node ends a tool's call. */
export const CALL_MS = 100_000;
/** The longest text a function answers with; the end is kept. A model's client refuses a much longer tool result. */
export const MAX_TEXT = 60_000;
const DEFAULT_LINES = 200;
const MAX_LINES = 2000;
/** How far back `logs` reads when it filters: the lines it greps before keeping the last ones. */
const GREP_SCAN = 20_000;
/**
 * The longest `progress` waits for a ship's end within one call. Under the 115 s after which the calling node ends a
 * tool's call (TOOL_CALL_MS, shared-tools D9) with room for the last look and the answer; a longer `wait` is cut to it.
 */
export const MAX_WAIT_S = 90;
/** How often a waiting `progress` looks at the ship's files. */
export const WAIT_POLL_MS = 2_000;
/** The filter's own limit. With CALL_MS it still ends before the calling node gives up. */
export const GREP_MS = 10_000;

/** What a waited command gave. */
export interface Ran {
  status: number;
  stdout: string;
  stderr: string;
  /** Ended by the time limit, not by itself. */
  late?: boolean;
}

export interface FleetDeps {
  /** The node binary that runs `src/shipcli.ts` (with `--import tsx`), in the checkout. */
  node: string;
  /** The checkout's overlays, read at each call: an installation added since the start is there at once. */
  overlays: () => Overlay[];
  /** Run a command in the checkout and wait for it; `input` goes to its stdin, `env` is added to the server's. */
  run: (cmd: string, args: string[], o: { timeoutMs: number; input?: string; env?: Record<string, string> }) => Promise<Ran>;
  /** The one ship this checkout runs at a time. */
  ships: ShipRuns;
  /** The clock: how long a running ship has run so far, and when a waiting `progress` stops waiting. */
  now: () => Date;
  /** A pause that holds this call alone: other calls are answered meanwhile. */
  sleep: (ms: number) => Promise<void>;
  /** The operator's private list of real names (`PUBLIC_GUARD_LIST`), when this machine has one. */
  namesList?: string;
  /** One line per call, for the operator's journal. */
  log?: (line: string) => void;
}

// ---- a ship's run ---------------------------------------------------------------------------------------------------

export interface ShipRun {
  args: string[];
  startedAt: string;
  pid: number;
}
export type ShipState =
  | { state: 'none' }
  | { state: 'running'; run: ShipRun; lines: string }
  /** `exit` absent: the process is gone and wrote no status (the machine or the ship was stopped). */
  | { state: 'ended'; run: ShipRun; exit?: number; lines: string };

export interface ShipRuns {
  start(args: string[]): { ok: true; run: ShipRun } | { ok: false; why: string };
  state(): ShipState;
}

export const shipArgs = (run: ShipRun): string => `ship ${run.args.join(' ')}`;
/** How far the two clocks behind "started before the machine did" may disagree. */
const BOOT_SLACK_MS = 5_000;

/** What was started, as the file holds it; a file that is absent or is not one of ours is no run. */
function readRun(path: string): ShipRun | undefined {
  try {
    const r = JSON.parse(readFileSync(path, 'utf8')) as Partial<ShipRun> | null;
    return r && Array.isArray(r.args) && r.args.every((a) => typeof a === 'string') && typeof r.startedAt === 'string' && typeof r.pid === 'number' ? (r as ShipRun) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The run of a ship in three files under `dir` (the checkout's `infra/`, beside the lock): what was started, its
 * lines, its exit status. `spawn` starts `ship <args>` on its own, its output into `logPath`, its exit status into
 * `exitPath` when it ends, and gives the pid (undefined: it could not be started). A run counts as running while
 * its process is there and no exit status is — the rule of the ship lock beside it (shiplock.ts) — and never when
 * it started before the machine did: after a restart another process soon carries the same number. What is left
 * of that rule's limit: a process that died without a status while the machine stayed up, and whose number was
 * taken since, reads as running until the operator removes the three files.
 */
export function shipRuns(
  dir: string,
  o: {
    spawn: (args: string[], logPath: string, exitPath: string) => number | undefined;
    alive: (pid: number) => boolean;
    now: () => Date;
    /** When this machine started: a run from before it has no process, whatever now carries its number. */
    bootedAt: () => Date;
  },
): ShipRuns {
  const meta = `${dir}/.fleet-ship.json`, log = `${dir}/.fleet-ship.log`, exit = `${dir}/.fleet-ship.exit`;
  const state = (): ShipState => {
    const run = readRun(meta);
    if (!run) return { state: 'none' };
    const lines = existsSync(log) ? readFileSync(log, 'utf8') : '';
    if (existsSync(exit)) {
      const n = Number.parseInt(readFileSync(exit, 'utf8').trim(), 10);
      return { state: 'ended', run, lines, ...(Number.isInteger(n) ? { exit: n } : {}) };
    }
    const beforeBoot = Date.parse(run.startedAt) < o.bootedAt().getTime() - BOOT_SLACK_MS;
    return !beforeBoot && o.alive(run.pid) ? { state: 'running', run, lines } : { state: 'ended', run, lines };
  };
  return {
    state,
    start(args) {
      const s = state();
      if (s.state === 'running') {
        return { ok: false, why: `a ship is running since ${s.run.startedAt} (\`${shipArgs(s.run)}\`, process ${s.run.pid}): ask \`progress\` for its lines, and start the next one when it has ended` };
      }
      rmSync(exit, { force: true });
      writeFileSync(log, '');
      const pid = o.spawn(args, log, exit);
      if (pid === undefined) return { ok: false, why: 'the ship could not be started on this machine' };
      const run: ShipRun = { args, startedAt: o.now().toISOString(), pid };
      writeFileSync(meta, `${JSON.stringify(run)}\n`);
      return { ok: true, run };
    },
  };
}

// ---- what goes back ---------------------------------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** Text for a model: no colour codes, no token-shaped strings, and its end when it is longer than MAX_TEXT. */
export function shown(text: string): string {
  const clean = scrubText(text.replace(ANSI, '').replace(/\r/g, ''), { exactOnly: true }).text.trimEnd();
  if (clean.length <= MAX_TEXT) return clean;
  const cut = clean.slice(clean.length - MAX_TEXT);
  const nl = cut.indexOf('\n');
  if (nl < 0) return `(the answer holds the last ${MAX_TEXT} characters of a longer text)\n${cut}`;
  const kept = cut.slice(nl + 1);
  const left = clean.slice(0, clean.length - kept.length).split('\n').length - 1;
  return `(${left} earlier lines left out: the answer holds the last ${kept.split('\n').length})\n${kept}`;
}

/** A waited command's answer: what it printed, its exit status when not 0, an error only when it never finished. */
function told(r: Ran, what: string): ToolResult {
  const text = shown([r.stdout, r.stderr].filter((s) => s.trim()).join('\n'));
  if (r.late) return { text: `${what} did not finish within ${CALL_MS / 1000} s${text ? `; what it printed until then:\n${text}` : ''}`, isError: true };
  return { text: `${text || '(no output)'}${r.status === 0 ? '' : `\n(exit status ${r.status})`}` };
}

// ---- arguments ----------------------------------------------------------------------------------------------------------

/** A call this server does not make: said to the agent as the tool's error, and nothing is run. */
class Refusal extends Error {}
function refuse(why: string): never {
  throw new Refusal(why);
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const VERSION = /^(v\d+\.\d+\.\d+|sha-[0-9a-f]{40})$/;
const COMMIT_IMAGE = /^sha-[0-9a-f]{40}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
const REF = /^(#?\d+|[0-9a-f]{7,40})$/;
const SINCE = /^\d+[smh]$/;

type Args = Record<string, unknown>;

function optional(a: Args, key: string, shape: RegExp, what: string): string | undefined {
  const v = a[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !shape.test(v)) refuse(`\`${key}\` is ${what}, not ${JSON.stringify(v)}`);
  return v;
}

const there = (overlays: Overlay[]): string => overlays.map((o) => `\`${o.slug}\``).join(', ') || 'none';

function installation(d: FleetDeps, v: unknown): Overlay {
  const overlays = d.overlays();
  const found = typeof v === 'string' && SLUG.test(v) ? overlays.find((o) => o.slug === v) : undefined;
  return found ?? refuse(`no installation ${JSON.stringify(v ?? null)} in this checkout: it holds ${there(overlays)}`);
}

function installations(d: FleetDeps, a: Args): Overlay[] {
  const v = a.slugs;
  if (!Array.isArray(v) || !v.length) refuse('`slugs` is a list of installations, at least one');
  const all = v.map((s: unknown) => installation(d, s));
  const twice = all.find((o, i) => all.indexOf(o) !== i);
  return twice ? refuse(`\`${twice.slug}\` is named twice`) : all;
}

/** `ship`'s arguments after the subcommand: the installations, then what narrows the version. */
function shipWords(d: FleetDeps, a: Args): { overlays: Overlay[]; words: string[] } {
  const overlays = installations(d, a);
  const version = optional(a, 'version', VERSION, 'a release such as v1.2.3, or sha-<40 hex> for a canary');
  const commit = optional(a, 'commit', COMMIT, 'a commit hash');
  return { overlays, words: [...overlays.map((o) => o.slug), ...(version ? ['--version', version] : []), ...(commit ? ['--commit', commit] : [])] };
}

// ---- the functions --------------------------------------------------------------------------------------------------------

const SHIPCLI = ['--import', 'tsx', 'src/shipcli.ts'];
/** The command that runs `ship <words>` in the checkout. */
export const shipCommand = (node: string, words: string[]): string[] => [node, ...SHIPCLI, 'ship', ...words];
const DEPLOY_SH = 'infra/deploy/deploy.sh';
const GUARD_SH = 'scripts/public-guard.sh';

const shipSchema = (version: string) => ({
  type: 'object',
  properties: {
    slugs: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'the installations, by the names `where` lists' },
    version: { type: 'string', description: version },
    commit: { type: 'string', description: 'optional: ship this commit of main instead of the newest green one' },
  },
  required: ['slugs'],
  additionalProperties: false,
});
const SHIP_SCHEMA = shipSchema('optional: a release (v1.2.3) — an existing one to go back to or ship again, a new one to tag on the commit — or sha-<commit> for a canary');
const CANARY_SHIP_SCHEMA = shipSchema("optional: sha-<commit>, to put the canaries on that commit's image; a release version (v1.2.3) is refused here");

function startShip(d: FleetDeps, words: string[]): ToolResult {
  const started = d.ships.start(words);
  if (!started.ok) return { text: started.why, isError: true };
  return {
    text:
      `started at ${started.run.startedAt}: \`${shipArgs(started.run)}\`. It runs on without this call: ask \`progress\` for its lines and its exit status, with \`wait\` and again until it says \`ended\`. ` +
      `A ship of the installation this conversation runs in restarts its bot under the turn; the ship itself goes on.`,
  };
}

/** A duration for a reader: `52 s`, `1 min 14 s`, `1 h 3 min`. Under a second, or a clock behind, is `0 s`. */
export function elapsed(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  if (h) return `${h} h ${m} min`;
  return m ? `${m} min ${sec} s` : `${sec} s`;
}

/**
 * The head of a running ship's answer. It says outright that the ship has not ended, for how long it has run, and
 * what the end looks like: an agent that read a bare "running since …" over a last line `bot-1 Recreated` called a
 * ship stuck after a minute (2026-12-15), while that installation took 74 s to restart and the ship ended with 0.
 * Meanwhile the `status` and `logs` of the installation the ship is on show a bot in the middle of a restart.
 */
export function runningHead(run: ShipRun, now: Date): string {
  const since = Date.parse(run.startedAt);
  const ran = Number.isNaN(since) ? '' : `, for ${elapsed(now.getTime() - since)} so far`;
  return (
    `running since ${run.startedAt}${ran}: \`${shipArgs(run)}\`\n` +
    'The ship has NOT ended. Its end is only `ended` with an exit status: ask `progress` again, however long it takes ' +
    '(one installation can take more than a minute between `Recreated` and `Started`). Until then the `status` and ' +
    '`logs` of the installation it is on (its last line below) prove nothing: do not call it stuck or failed.'
  );
}

/** `progress`' `wait` in whole seconds: absent, null or 0 is none; more than MAX_WAIT_S is MAX_WAIT_S. */
function waitSeconds(v: unknown): number {
  if (v === undefined || v === null) return 0;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) refuse(`\`wait\` is a number of seconds, 0 to ${MAX_WAIT_S}`);
  return Math.min(Math.floor(v), MAX_WAIT_S);
}

/**
 * The ship's state, after waiting up to `waitS` seconds for it to end: it answers as soon as the ship is not running
 * (ended, or none was started), and with the running answer when the time is up. The tool itself thus gives the way
 * to wait: three times in two days (2026-12-14/15) an agent waited for a ship's end by other means — a false alarm
 * over an installation that was only restarting, a turn ended on "I will check in a couple of minutes", ten minutes
 * of a shell loop on a release number it had worked out itself.
 */
async function progress(d: FleetDeps, a: Args): Promise<ToolResult> {
  const waitS = waitSeconds(a.wait);
  const until = d.now().getTime() + waitS * 1000;
  let s = d.ships.state();
  for (let left = until - d.now().getTime(); s.state === 'running' && left > 0; left = until - d.now().getTime()) {
    await d.sleep(Math.min(WAIT_POLL_MS, left));
    s = d.ships.state();
  }
  if (s.state === 'none') return { text: 'no ship was started through these tools in this checkout' };
  const head =
    s.state === 'running'
      ? runningHead(s.run, d.now())
      : `${s.exit === undefined
        ? `ended without an exit status (started ${s.run.startedAt}; its process is gone: the machine or the ship was stopped)`
        : `ended with exit status ${s.exit} (started ${s.run.startedAt})`}: \`${shipArgs(s.run)}\``;
  return { text: `${head}\n${shown(s.lines) || '(no lines yet)'}` };
}

/** `logs`' filter as it was asked for: one pattern on one line; absent or empty: none. */
function pattern(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') refuse('`grep` is a pattern, as text');
  if (v.length > 200) refuse('`grep` is a pattern of at most 200 characters');
  if (/[\n\r\0]/.test(v)) refuse('`grep` is one pattern, on one line');
  return v;
}

async function logs(d: FleetDeps, a: Args): Promise<ToolResult> {
  const o = installation(d, a.slug);
  const since = optional(a, 'since', SINCE, 'a duration such as 30m or 2h');
  const n = a.lines === undefined || a.lines === null ? DEFAULT_LINES : a.lines;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_LINES) refuse(`\`lines\` is a number from 1 to ${MAX_LINES}`);
  const lines = n;
  const match = pattern(a.grep);
  const r = await d.run('bash', [DEPLOY_SH, o.slug, 'logs', '--tail', String(match !== undefined ? GREP_SCAN : lines), ...(since ? ['--since', since] : [])], { timeoutMs: CALL_MS });
  if (r.late || r.status !== 0) return told(r, `reading the log of \`${o.slug}\``);
  const all = r.stdout.replace(ANSI, '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
  let matching = all;
  if (match !== undefined) {
    // The pattern is a caller's: it is matched by a process of its own, under a limit of its own, never in this one.
    const g = await d.run('grep', ['-iE', '-e', match], { timeoutMs: GREP_MS, input: `${all.join('\n')}\n` });
    if (g.late) return { text: `\`grep\` did not get through ${all.length} lines within ${GREP_MS / 1000} s: ask with a simpler pattern`, isError: true };
    if (g.status > 1) return { text: `\`grep\` is not a pattern \`grep -E\` reads: ${shown(g.stderr) || `exit status ${g.status}`}`, isError: true };
    matching = g.stdout.split('\n').filter((l) => l.trim());
  }
  const kept = matching.slice(-lines);
  const head = `\`${o.slug}\`, the bot's log: ${kept.length} line${kept.length === 1 ? '' : 's'}${match !== undefined ? ` matching \`${match}\` among the last ${all.length}` : ''}${since ? `, since ${since} ago` : ''}`;
  return { text: `${head}\n${shown(kept.join('\n'))}`.trimEnd() };
}

async function checkNames(d: FleetDeps, a: Args): Promise<ToolResult> {
  if (typeof a.text !== 'string' || !a.text.trim()) refuse('`text` is the text to check: a diff, a commit message, a pull request\'s title and body');
  const r = await d.run('bash', [GUARD_SH, '--text', 'line'], {
    timeoutMs: CALL_MS,
    input: a.text,
    env: { PUBLIC_GUARD_REQUIRE_PRIVATE: '1', ...(d.namesList ? { PUBLIC_GUARD_LIST: d.namesList } : {}) },
  });
  if (!r.late && r.status === 0) return { text: 'clean: no line matches the list of real names' };
  // The guard names a hit as `<label>:<line>` and never the text: the list must not come back through its answers.
  const hit = r.late || r.status !== 1 ? [] : [...new Set(r.stdout.split('\n').map((l) => /^line:(\d+)$/.exec(l.trim())?.[1]).filter((n): n is string => !!n))];
  if (hit.length) return { text: `${hit.length} line${hit.length === 1 ? '' : 's'} of the text match${hit.length === 1 ? 'es' : ''} the list of real names: ${hit.join(', ')}. Write those lines with invented names and check again; the list itself is never shown.` };
  if (!r.late && r.status === 2) return { text: 'this machine has no private list of real names (PUBLIC_GUARD_LIST), so nothing was checked: do not read this as clean', isError: true };
  // Anything else is the guard failing before it compared (a list it cannot read, for one; that exits 1 with no
  // line). What it printed may quote the list, so it goes to the operator's journal and never to the caller.
  d.log?.(`fleet check_names: the guard ${r.late ? 'did not finish' : `failed (exit status ${r.status})`}: ${r.stderr.trim().slice(0, 500) || '(it printed nothing)'}`);
  return { text: `the names guard ${r.late ? `did not finish within ${CALL_MS / 1000} s` : `failed (exit status ${r.status}) before it compared anything`}, so nothing was checked: do not read this as clean. What it printed is in the server's journal, for the operator`, isError: true };
}

/** One function: its call logged for the operator, a refusal answered as the tool's error. */
function fn(d: FleetDeps, server: string, def: Omit<HostToolDef, 'call'>, call: (a: Args) => Promise<ToolResult> | ToolResult): HostToolDef {
  return {
    ...def,
    call: async (a) => {
      d.log?.(`${server} ${def.name}${Array.isArray(a.slugs) ? ` ${a.slugs.join(' ')}` : typeof a.slug === 'string' ? ` ${a.slug}` : ''}`);
      try {
        return await call(a);
      } catch (e) {
        if (e instanceof Refusal) return { text: e.message, isError: true };
        throw e;
      }
    },
  };
}

/** `/fleet/mcp`: what reads, and `ship` for canary installations. */
export function fleetTools(d: FleetDeps): HostToolDef[] {
  const f = (def: Omit<HostToolDef, 'call'>, call: (a: Args) => Promise<ToolResult> | ToolResult) => fn(d, 'fleet', def, call);
  return [
    f(
      {
        name: 'where',
        description: 'What each installation runs: its version, the commit, how far it is behind main. With `ref`, whether each installation runs that change.',
        inputSchema: { type: 'object', properties: { ref: { type: 'string', description: 'a pull request number (142 or #142) or a commit hash' } }, additionalProperties: false },
      },
      async (a) => {
        const ref = optional(a, 'ref', REF, 'a pull request number or a commit hash');
        return told(await d.run(d.node, [...SHIPCLI, 'where', ...(ref ? [ref] : [])], { timeoutMs: CALL_MS }), 'where');
      },
    ),
    f(
      {
        name: 'plan',
        description: 'What a ship of these installations would do, and change nothing: the version each would get, the range, the merged pull requests. For any installation, a release stage included.',
        inputSchema: SHIP_SCHEMA,
      },
      async (a) => told(await d.run(d.node, [...SHIPCLI, 'ship', '--plan', ...shipWords(d, a).words], { timeoutMs: CALL_MS }), 'the plan'),
    ),
    f(
      {
        name: 'ship',
        description:
          'Start a ship of canary installations, in stage order: the lowest stage gets the newest green main, a later one what the stage below runs. It answers at once; `progress` has its lines. ' +
          `Then call \`progress\` with \`wait\` (${MAX_WAIT_S} s) again and again until it says \`ended\`: do not wait by a version you worked out yourself, and do not end your turn while the ship runs. ` +
          'An installation that is a release stage, and a release version (v1.2.3), are refused here: both go through the release tool.',
        inputSchema: CANARY_SHIP_SCHEMA,
      },
      (a) => {
        const { overlays, words } = shipWords(d, a);
        const release = overlays.filter((o) => !o.canary);
        if (release.length) {
          refuse(
            `${release.map((o) => `\`${o.slug}\``).join(', ')}: a release stage (no CANARY=1 in its overlay), and this tool ships canary installations only. ` +
              `A release goes through this server's ${RELEASE_PATH}, which a node holds as a tool of its own and marks risky, so that a person approves each call. Nothing was started.`,
          );
        }
        // Whatever the installation: `ship --version v1.2.3` creates and pushes that tag when there is none, and the
        // tag is a release (its workflow publishes it). Here a version is a commit's image, which ships nothing new.
        if (typeof a.version === 'string' && a.version && !COMMIT_IMAGE.test(a.version)) {
          refuse(
            `\`version\` ${JSON.stringify(a.version)} names a release, and a ship that names one tags and publishes it when there is no such tag yet, whatever the installation. ` +
              `This tool takes \`sha-<commit>\` only; a release version goes through this server's ${RELEASE_PATH}, where a person approves the call. Nothing was started.`,
          );
        }
        return startShip(d, words);
      },
    ),
    f(
      {
        name: 'progress',
        description:
          'The ship these tools started last: whether it still runs, its exit status when it ended, and its lines. ' +
          'While it runs it has not ended, however long it takes: ask again until `ended` with an exit status, and judge nothing by the status or logs of the installation it is on. ' +
          `To wait, pass \`wait\`: the call answers as soon as the ship ends, or after that many seconds (${MAX_WAIT_S} at most; a larger value is cut to ${MAX_WAIT_S}). ` +
          'After a ship, call `progress` with `wait` again and again until it says `ended`; do not wait by a version you worked out yourself, and do not end your turn while the ship runs.',
        inputSchema: {
          type: 'object',
          properties: { wait: { type: 'number', description: `optional: seconds to wait for the ship's end before answering, ${MAX_WAIT_S} at most; absent or 0 answers at once` } },
          additionalProperties: false,
        },
      },
      (a) => progress(d, a),
    ),
    f(
      {
        name: 'status',
        description: "One installation: the version it is pinned to, its containers, its last deploys.",
        inputSchema: { type: 'object', properties: { slug: { type: 'string', description: 'the installation' } }, required: ['slug'], additionalProperties: false },
      },
      async (a) => told(await d.run('bash', [DEPLOY_SH, installation(d, a.slug).slug, 'status'], { timeoutMs: CALL_MS }), 'the status'),
    ),
    f(
      {
        name: 'logs',
        description: "The end of one installation's bot log. `since` narrows it to the last minutes or hours, `grep` to the lines that match a pattern.",
        inputSchema: {
          type: 'object',
          properties: {
            slug: { type: 'string', description: 'the installation' },
            since: { type: 'string', description: 'optional: how far back, such as 30m or 2h' },
            lines: { type: 'number', description: `optional: how many lines, ${DEFAULT_LINES} when absent, ${MAX_LINES} at most` },
            grep: { type: 'string', description: 'optional: keep only the lines that match this pattern, an extended regular expression as `grep -E` reads it, case ignored (such as `error|refused`)' },
          },
          required: ['slug'],
          additionalProperties: false,
        },
      },
      (a) => logs(d, a),
    ),
    f(
      {
        name: 'check_names',
        description:
          "Check a text against the operator's private list of real names before it becomes public: a diff, a commit message, a pull request's title and body. " +
          'It answers `clean`, or the numbers of the lines that match — never the names. What these tools show names real installations, hosts and people: put a commit and a pull request through this first.',
        inputSchema: { type: 'object', properties: { text: { type: 'string', description: 'the text to check' } }, required: ['text'], additionalProperties: false },
      },
      (a) => checkNames(d, a),
    ),
  ];
}

/** `/release/mcp`: `ship` for any installation. The node that holds it marks it risky. */
export function releaseTools(d: FleetDeps): HostToolDef[] {
  return [
    fn(
      d,
      'release',
      {
        name: 'ship',
        description:
          'Start a ship of any installations, a release stage included, in stage order: a release stage gets a tag this ship creates, once its workflow has built the release. ' +
          'It answers at once; the fleet tool\'s `progress` has its lines. ' +
          `Then call \`progress\` with \`wait\` (${MAX_WAIT_S} s) again and again until it says \`ended\`: do not wait by a version you worked out yourself (a release's version is in the lines of \`plan\` and \`progress\`), and do not end your turn while the ship runs.`,
        inputSchema: SHIP_SCHEMA,
      },
      (a) => startShip(d, shipWords(d, a).words),
    ),
  ];
}

// ---- over HTTP --------------------------------------------------------------------------------------------------------------

export interface FleetHttp {
  /** The bearer every request carries; empty refuses them all. */
  token: string;
  fleet: (m: JsonRpc) => Promise<JsonRpc | undefined>;
  release: (m: JsonRpc) => Promise<JsonRpc | undefined>;
}

/** The two servers over `d`, ready for `handleFleetHttp`. */
export const fleetHttp = (d: FleetDeps, token: string): FleetHttp => ({
  token,
  fleet: mcpServer('fleet', fleetTools(d)),
  release: mcpServer('release', releaseTools(d)),
});

/** One HTTP request: the path picks the server, the bearer is checked before the body is read as JSON-RPC. */
export async function handleFleetHttp(method: string, url: string, headers: Headers, body: string, o: FleetHttp): Promise<HttpReply> {
  const path = url.split('?')[0] ?? url;
  const server = path === FLEET_PATH ? o.fleet : path === RELEASE_PATH ? o.release : undefined;
  if (!server) return { status: 404, body: '', headers: {} };
  const refused = gate(method, headers, o.token);
  if (refused) return refused;
  const rpc = parseRpc(body);
  if ('status' in rpc) return rpc;
  const answers: JsonRpc[] = [];
  for (const m of rpc.batch) {
    const r = await server(m as JsonRpc);
    if (r) answers.push(r);
  }
  return rpcReply(answers, rpc.isBatch, headers);
}
