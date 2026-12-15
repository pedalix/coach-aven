// `npm run fleet` — serve this checkout's commands as the fleet's tools (fleet.ts; OpenSpec `fleet-tools`). It runs in
// the checkout that holds the overlays, as the operator who runs `ship` there, and needs nothing `ship` does not
// already have: ssh to the installations, gh, git with push access for a release's tag, docker. A node then holds
// the two addresses as its tools (docs/runtime-config.md → *Node tools*) with the bearer as their credential, which
// stays with that node's bot.
//
// The bearer is FLEET_TOKEN, and without one the server does not start: on a machine that runs sandboxes, a
// loopback port is reachable from every container. This file is the part that touches the machine — the listener,
// the processes, the clock; what a function does and answers is fleet.ts.
import { Command } from 'commander';
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import type { Server } from 'node:http';
import { uptime } from 'node:os';
import { fileURLToPath } from 'node:url';
import { FLEET_PATH, RELEASE_PATH, fleetHttp, handleFleetHttp, shipCommand, shipRuns, type FleetDeps, type Ran } from './fleet.js';
import { isLoopback, listenHttp, parseListen } from './mcphttp.js';
import { readOverlays } from './shipcli.js';

export const TOKEN_ENV = 'FLEET_TOKEN';
export const DEFAULT_LISTEN = '127.0.0.1:3418';
/** What is kept of a command's output: its end, since the newest lines of a log are the ones asked for. */
const MAX_CAPTURE = 8 << 20;

/**
 * Run a command in `root` and wait for it. It gets a process group of its own, so that the time limit ends what it
 * started as well (deploy.sh's ssh would otherwise hold the pipes open, and the call with them).
 */
export function runIn(root: string): FleetDeps['run'] {
  return (cmd, args, o) =>
    new Promise<Ran>((resolve) => {
      const p = spawn(cmd, args, { cwd: root, env: { ...process.env, ...o.env }, detached: true, stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
      let stdout = '', stderr = '', late = false;
      p.stdout!.setEncoding('utf8').on('data', (d: string) => (stdout = (stdout + d).slice(-MAX_CAPTURE)));
      p.stderr!.setEncoding('utf8').on('data', (d: string) => (stderr = (stderr + d).slice(-MAX_CAPTURE)));
      const timer = setTimeout(() => {
        late = true;
        try {
          process.kill(-p.pid!, 'SIGKILL');
        } catch {
          p.kill('SIGKILL');
        }
      }, o.timeoutMs);
      p.on('close', (code) => {
        clearTimeout(timer);
        resolve({ status: code ?? 1, stdout, stderr, ...(late ? { late } : {}) });
      });
      p.on('error', (e) => {
        clearTimeout(timer);
        resolve({ status: 127, stdout, stderr: String(e) });
      });
      if (o.input !== undefined) {
        p.stdin!.on('error', () => {}); // a command that ends before it read everything
        p.stdin!.end(o.input);
      }
    });
}

/** Start `ship <words>` on its own: its lines into `logPath`, its exit status into `exitPath` when it ends. */
function startShipIn(root: string, node: string): (words: string[], logPath: string, exitPath: string) => number | undefined {
  return (words, logPath, exitPath) => {
    const p = spawn('sh', ['-c', '"$@" >"$FLEET_SHIP_LOG" 2>&1; echo $? >"$FLEET_SHIP_EXIT"', 'sh', ...shipCommand(node, words)], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, FLEET_SHIP_LOG: logPath, FLEET_SHIP_EXIT: exitPath },
    });
    p.on('error', () => {});
    p.unref();
    return p.pid;
  };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const readable = (path: string): boolean => {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

export interface ServeOptions {
  listen: string;
  /** The checkout that holds the overlays. */
  root: string;
  token: string;
  namesList?: string;
  log: (line: string) => void;
}

/** The real dependencies of the functions, over one checkout. */
export function fleetDeps(o: Pick<ServeOptions, 'root' | 'namesList' | 'log'>): FleetDeps {
  return {
    node: process.execPath,
    overlays: () => readOverlays(o.root).overlays,
    run: runIn(o.root),
    ships: shipRuns(`${o.root}/infra`, { spawn: startShipIn(o.root, process.execPath), alive, now: () => new Date(), bootedAt: () => new Date(Date.now() - uptime() * 1000) }),
    now: () => new Date(),
    // A timer, not a busy loop: the listener answers other calls while one `progress` waits.
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    ...(o.namesList ? { namesList: o.namesList } : {}),
    log: o.log,
  };
}

/** Why the server does not start in this checkout with this token; undefined when it may. */
export function refusalToStart(root: string, token: string): string | undefined {
  if (!readOverlays(root).overlays.length) return `no overlays under ${root}/infra (infra/<slug>/deploy.env): the fleet tools serve the checkout that ship and where run in`;
  if (!token) return `${TOKEN_ENV} is not set: these tools ship installations, and without a bearer anything that reaches the port could. Set a long random value here, and give the same one to the node that holds the tools`;
  return undefined;
}

/** Start the listener; resolves with the server once bound. */
export async function serve(o: ServeOptions): Promise<Server> {
  const http = fleetHttp(fleetDeps(o), o.token);
  const server = await listenHttp(o.listen, (method, url, headers, body) => handleFleetHttp(method, url, headers, body, http), (e) => o.log(`fleet: ${e instanceof Error ? e.message : String(e)}`));
  const { host, port } = parseListen(o.listen);
  const overlays = readOverlays(o.root).overlays;
  const names = (canary: boolean): string => overlays.filter((x) => x.canary === canary).map((x) => x.slug).join(', ') || 'none';
  o.log(`fleet tools: http://${host}:${port}${FLEET_PATH} (what reads, canary ships) and ${RELEASE_PATH} (any ship) → ${o.root}; canary: ${names(true)}; release: ${names(false)}`);
  if (!isLoopback(host)) o.log(`fleet tools: listening beyond this machine (${host}): the bearer is the only check, and the traffic is not encrypted here`);
  if (!o.namesList) o.log('fleet tools: no PUBLIC_GUARD_LIST on this machine: `check_names` will say that it checked nothing');
  else if (!readable(o.namesList)) o.log(`fleet tools: PUBLIC_GUARD_LIST names a file that cannot be read (${o.namesList}): \`check_names\` will say that it checked nothing`);
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const program = new Command()
    .name('npm run fleet')
    .description("Serve this checkout's where, ship, status and logs, and the names guard, as two MCP servers for a node to hold as its tools (OpenSpec fleet-tools)")
    .option('--listen <host:port>', 'where to listen', DEFAULT_LISTEN)
    .action(async (opts: { listen: string }) => {
      const fail = (why: string): never => {
        console.error(`✗ ${why}`);
        process.exit(1);
      };
      const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
      if (top.status !== 0) fail('run the fleet tools inside the checkout that holds the overlays (infra/<slug>/)');
      const root = top.stdout.trim();
      const token = (process.env[TOKEN_ENV] ?? '').trim();
      const refusal = refusalToStart(root, token);
      if (refusal) fail(refusal);
      const namesList = process.env.PUBLIC_GUARD_LIST?.trim();
      try {
        await serve({ listen: opts.listen, root, token, ...(namesList ? { namesList } : {}), log: (line) => process.stderr.write(`${line}\n`) });
      } catch (e) {
        fail(`cannot listen on ${opts.listen}: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
  await program.parseAsync(process.argv);
}
