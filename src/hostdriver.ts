import type { Config } from './config.js';
import type { ExecOpts, ExecResult, SandboxDriver, SandboxHandle } from './driver.js';
import { PROBED_CLI_VERSIONS } from './cliversion.js';
import { sandboxActivity, type StopOutcome, type StopRequest } from './idlestop.js';
import { log } from './log.js';
import { assertDeletable } from './sandboxopts.js';
import { errTail, lastLine, runningProbeScript, runSsh, safeToken, sq, streamSessionScript, type SshResult, type SshRun, type SshRunOpts } from './sshdocker.js';

// HostDriver (OpenSpec host-driver): a project's sessions straight on a machine — no container, no image, no
// seeding. The machine is the one HOST_SSH names (or `local`, the bot's own when it runs there outside a container),
// reached over the very transport ssh-docker uses (runSsh: scripts on stdin, BatchMode, timeouts), and every session
// runs as that machine's user with that user's login shell, PATH, git, gh, keys and Claude Code login and settings.
// What the bot keeps there is one directory per project, `~/.coach-aven/<sandbox name>/` (mode 700): `sess/` — the
// FIFO sessions of ssh-docker, so claude outlives a bot restart and is reattached the same way — and the turns'
// `inbox/` and `outbox/`. Nothing else on the machine is written by the bot.
//   • warm-up      → a probe: the user's $HOME, the project's directory made, `claude --version` from a login shell
//   • idle stop    → the bot's own, as ssh-docker's (idlestop.ts): the machine is never stopped, the project's
//                    sessions are ended — each conversation resumes with `--resume` at its next turn
//   • the scripts  → POSIX sh, for Linux (WSL) and macOS alike: no /proc on a Mac (the session probe then trusts the
//                    session's pid file, sshdocker.ts sessionAliveCond), no coreutils `timeout` there (exec then
//                    relies on the transport's own kill), no busybox assumptions.

/** The bot's directory for one project on the machine. */
export const hostFilesRoot = (home: string, name: string): string => `${safeToken(home)}/.coach-aven/${safeToken(name)}`;

// A command in the user's login shell, so its PATH is the one a terminal has (Homebrew's, ~/.local/bin, nvm's …): an
// ssh command runs a non-login shell, where `claude` is often not found. The usual install directories are appended
// after the profile's own, in case the profile puts them only in the interactive rc.
export const LOGIN_PATH = 'export PATH="$PATH:$HOME/.local/bin:$HOME/.claude/local:/opt/homebrew/bin:/usr/local/bin"';
export const inLoginShell = (command: string): string => `"\${SHELL:-/bin/sh}" -lc ${sq(`${LOGIN_PATH}; ${command}`)}`;

// The warm-up's probe (and, with `create` false, the peek's): the user's home, the project's directory, the CLI's
// version. Its last line is `ready`, or `missing` for a peek of a project that never ran here.
export function hostProbeScript(name: string, create: boolean): string {
  const n = sq(safeToken(name));
  return [
    // The home with every symlink resolved: the running probe compares the path the kernel reports for a session's
    // stdin with the FIFO's, and /home → /var/home (Fedora's atomic desktops) would never match the unresolved one.
    `h=$(cd "$HOME" 2>/dev/null && pwd -P)`,
    `[ -n "$h" ] || { echo no-home; exit 1; }`,
    `r="$h/.coach-aven/"${n}`,
    create ? `mkdir -p "$r/sess" "$r/inbox" "$r/outbox" && chmod 700 "$h/.coach-aven" "$r" || exit 1` : `[ -d "$r" ] || { echo missing; exit 0; }`,
    `printf 'home=%s\\n' "$h"`,
    `printf 'claude=%s\\n' "$(${inLoginShell('claude --version 2>/dev/null | head -1')} 2>/dev/null)"`,
    `echo ready`,
  ].join('\n');
}

export interface HostProbe {
  home: string;
  claude: string; // `claude --version`'s first line; '' when there is no claude on the login shell's PATH
}
export function parseHostProbe(out: string): HostProbe | undefined {
  if (lastLine(out) !== 'ready') return undefined;
  const home = /^home=(.+)$/m.exec(out)?.[1]?.trim();
  if (!home) return undefined;
  return { home, claude: /^claude=(.*)$/m.exec(out)?.[1]?.trim() ?? '' };
}

/** The version a `claude --version` line names (`2.1.332 (Claude Code)`), or undefined. */
export const cliVersionOf = (line: string): string | undefined => /\b(\d+\.\d+\.\d+)\b/.exec(line)?.[1];

// The bot's exec on the machine: the sandbox's (sshdocker.ts execScript), but a timeout only where the machine has
// coreutils' `timeout` (a Mac does not; the transport's own kill, 30 s later, still ends the call).
export function hostExecScript(command: string, opts: ExecOpts = {}): string {
  const lines = ['exec 2>&1'];
  if (opts.cwd) lines.push(`cd ${sq(opts.cwd)} || exit 1`);
  for (const [k, v] of Object.entries(opts.env ?? {})) lines.push(`export ${safeToken(k)}=${sq(v)}`);
  const t = opts.timeout ?? 0;
  lines.push(t > 0 ? `if command -v timeout >/dev/null 2>&1; then timeout ${Math.ceil(t)} sh -c ${sq(command)}; else sh -c ${sq(command)}; fi` : command);
  return lines.join('\n');
}

// Start a session, detached from the ssh call that starts it: every descriptor of both processes points at a file or
// the FIFO (an ssh session waits for every descriptor its children hold), and nohup keeps them through the hang-up.
// The write-end holder is `sleep` itself (no shell around it: a shell's `sleep` child would keep the write end open
// after the recorded pid is killed, and the session would never see EOF). The command runs in the user's login shell
// (inLoginShell) with `exec`, and claudeLaunch's host command `exec`s claude in turn, so the recorded pid is claude,
// whose standard input is the FIFO — the identity the running probe checks.
export function hostStartSessionScript(base: string, key: string, command: string): string {
  const d = `${safeToken(base)}/${safeToken(key)}`;
  return [
    `d=${sq(d)}`,
    `mkdir -p "$d"`,
    `[ -p "$d/in" ] || mkfifo "$d/in"`,
    `nohup sleep 2147483647 > "$d/in" 2>/dev/null < /dev/null &`,
    `echo $! > "$d/holder"`,
    `nohup sh -c ${sq(`exec ${inLoginShell(command)}`)} < "$d/in" > "$d/out.log" 2>&1 &`,
    `echo $! > "$d/pid"`,
    `cat "$d/pid"`,
  ].join('\n');
}

// End every session of a project (the idle stop): the processes and their directories. `missing` when the project
// never ran on this machine.
export function hostStopScript(name: string): string {
  return [
    `r="$HOME/.coach-aven/"${sq(safeToken(name))}`,
    `[ -d "$r/sess" ] || { echo missing; exit 0; }`,
    `for s in "$r"/sess/*/; do`,
    `  [ -d "$s" ] || continue`,
    `  for f in pid holder; do p=$(cat "$s$f" 2>/dev/null); [ -n "$p" ] && { pkill -P "$p" 2>/dev/null; kill "$p" 2>/dev/null; }; done`,
    `  rm -rf "$s"`,
    `done`,
    `echo stopped`,
  ].join('\n');
}

const WARM_TIMEOUT_MS = 60_000;
const PEEK_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 30_000;

class HostHandle implements SandboxHandle {
  readonly started = true;
  readonly filesRoot: string;
  private readonly sess: string;

  constructor(
    private readonly host: string,
    readonly name: string,
    readonly home: string,
    private readonly run: SshRun,
  ) {
    this.filesRoot = hostFilesRoot(home, name);
    this.sess = `${this.filesRoot}/sess`;
  }

  // Activity for the idle stop, as ssh-docker records it (sshdocker.ts SshDockerHandle.tracked).
  private tracked<T>(op: () => Promise<T>): Promise<T> {
    return sandboxActivity.track(this.name, op);
  }

  private script(script: string, opts: SshRunOpts = {}): Promise<SshResult> {
    return this.run(this.host, 'sh -s', { ...opts, stdin: script });
  }

  private piped(inner: string, data: Buffer | string): Promise<SshResult> {
    return this.run(this.host, `sh -c ${sq(inner)}`, { stdin: data });
  }

  exec(command: string, opts: ExecOpts = {}): Promise<ExecResult> {
    return this.tracked(async () => {
      const t = opts.timeout ?? 0;
      const r = await this.script(hostExecScript(command, opts), { timeoutMs: t > 0 ? (t + 30) * 1000 : undefined });
      if (opts.check && r.code !== 0) throw new Error(`command failed (exit ${r.code}): ${command}\n--- output ---\n${r.stdout}${errTail(r)}`);
      return { exitCode: r.code, result: r.stdout };
    });
  }

  uploadFile(data: Buffer, path: string): Promise<void> {
    return this.tracked(async () => {
      const r = await this.piped(`mkdir -p "$(dirname ${sq(path)})" && cat > ${sq(path)}`, data);
      if (r.code !== 0) throw new Error(`upload to ${path} failed (exit ${r.code})${errTail(r)}`);
    });
  }

  createSession(sessionKey: string): Promise<void> {
    return this.tracked(async () => {
      await this.script(`mkdir -p ${sq(`${this.sess}/${safeToken(sessionKey)}`)}`);
    });
  }

  startSessionCommand(sessionKey: string, command: string): Promise<{ cmdId: string }> {
    return this.tracked(async () => {
      const r = await this.script(hostStartSessionScript(this.sess, sessionKey, command));
      const pid = r.stdout.trim();
      if (r.code !== 0 || !/^\d+$/.test(pid)) throw new Error(`session start failed (exit ${r.code}): ${r.stdout.slice(0, 500)}${errTail(r)}`);
      return { cmdId: pid };
    });
  }

  sessionCommandRunning(sessionKey: string, cmdId: string): Promise<boolean> {
    return this.tracked(async () => (await this.script(runningProbeScript(sessionKey, cmdId, this.sess))).stdout.trim() === 'up');
  }

  sessionCommandLogs(sessionKey: string, _cmdId: string): Promise<string> {
    return this.tracked(async () => (await this.script(`cat ${sq(`${this.sess}/${safeToken(sessionKey)}`)}/out.log 2>/dev/null || true`)).stdout);
  }

  // Not tracked as in flight (it lasts as long as the process); its output is activity, as in ssh-docker.
  async streamSessionCommandLogs(sessionKey: string, _cmdId: string, onStdout: (chunk: string) => void): Promise<void> {
    sandboxActivity.touch(this.name);
    await this.script(streamSessionScript(sessionKey, this.sess), {
      onStdout: (chunk) => {
        sandboxActivity.touch(this.name);
        onStdout(chunk);
      },
    });
  }

  sendSessionInput(sessionKey: string, _cmdId: string, data: string): Promise<void> {
    return this.tracked(async () => {
      const r = await this.piped(`cat > ${sq(`${this.sess}/${safeToken(sessionKey)}`)}/in`, data);
      if (r.code !== 0) throw new Error(`session input failed (exit ${r.code})${errTail(r)}`);
    });
  }

  deleteSession(sessionKey: string): Promise<void> {
    return this.tracked(async () => {
      const d = sq(`${this.sess}/${safeToken(sessionKey)}`);
      // The children too (a login shell that did not exec): a process left behind would read the FIFO no more.
      await this.script([`for f in pid holder; do p=$(cat ${d}/$f 2>/dev/null); [ -n "$p" ] && { pkill -P "$p" 2>/dev/null; kill "$p" 2>/dev/null; }; done`, `rm -rf ${d}`].join('\n'));
    });
  }
}

export class HostDriver implements SandboxDriver {
  private readonly host: string;
  // One warning per CLI version the probe has not seen (cliversion.ts PROBED_CLI_VERSIONS): the machine's claude
  // updates itself, and the bot was not measured against a new one.
  private readonly warned = new Set<string>();

  constructor(
    private readonly cfg: Config,
    private readonly run: SshRun = runSsh,
  ) {
    if (!cfg.hostSsh) throw new Error('HOST_SSH is not set — required for a project with "driver": "host" (the machine its sessions run on)');
    this.host = cfg.hostSsh;
  }

  // No image: the machine is what it is.
  async ensureImage(): Promise<void> {}

  ensureSandbox(name: string, projectSlug: string): Promise<SandboxHandle> {
    return sandboxActivity.exclusive(name, () => {
      sandboxActivity.unpark(name);
      return sandboxActivity.track(name, async () => {
        const r = await this.run(this.host, 'sh -s', { stdin: hostProbeScript(name, true), timeoutMs: WARM_TIMEOUT_MS });
        const probe = r.code === 0 ? parseHostProbe(r.stdout) : undefined;
        if (!probe) throw new Error(`host '${this.host}' for project ${projectSlug} did not answer (exit ${r.code}): ${r.stdout.slice(0, 300)}${errTail(r)}`);
        if (!probe.claude) throw new Error(`host '${this.host}' has no \`claude\` on its user's login-shell PATH — install Claude Code there and log in (project ${projectSlug})`);
        const v = cliVersionOf(probe.claude);
        if (v && !PROBED_CLI_VERSIONS.includes(v) && !this.warned.has(v)) {
          this.warned.add(v);
          log.warn(`host '${this.host}' runs Claude Code ${v}, a version the CLI probe has not measured (${PROBED_CLI_VERSIONS.join(', ')}) — project ${projectSlug} runs on it anyway`);
        }
        return new HostHandle(this.host, name, probe.home, this.run);
      });
    });
  }

  // A peek: never makes the directory. No answer reads as no sandbox, as ssh-docker's (logged).
  getSandbox(name: string): Promise<SandboxHandle | undefined> {
    return sandboxActivity.exclusive(name, async () => {
      const r = await this.run(this.host, 'sh -s', { stdin: hostProbeScript(name, false), timeoutMs: PEEK_TIMEOUT_MS });
      const probe = r.code === 0 ? parseHostProbe(r.stdout) : undefined;
      if (probe) return new HostHandle(this.host, name, probe.home, this.run);
      if (lastLine(r.stdout) !== 'missing') log.warn(`host '${this.host}': no answer to a peek of '${name}' (exit ${r.code}) — read as no sandbox${errTail(r)}`);
      return undefined;
    });
  }

  // Every project directory on the machine reads as started: the machine has no sleep the bot controls. A machine
  // that does not answer throws, as a Docker host that does not (the ⚠️ of /aven status).
  async listStates(): Promise<Map<string, string>> {
    const r = await this.run(this.host, 'sh -s', { stdin: `for d in "$HOME"/.coach-aven/*/; do [ -d "$d" ] && basename "$d"; done; true`, timeoutMs: PEEK_TIMEOUT_MS });
    if (r.code !== 0) throw new Error(`host listing failed (exit ${r.code})${errTail(r)}`);
    return new Map(r.stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((n) => [n, 'started'] as [string, string]));
  }

  // The idle stop (idlestop.ts): under the project's lock, re-decided first; the sessions end, the machine runs on.
  stopSandbox(req: StopRequest): Promise<StopOutcome> {
    return sandboxActivity.exclusive(req.name, async (): Promise<StopOutcome> => {
      if (!req.recheck()) return { kind: 'skipped' };
      const t0 = Date.now();
      const r = await this.run(this.host, 'sh -s', { stdin: hostStopScript(req.name), timeoutMs: STOP_TIMEOUT_MS });
      const out = lastLine(r.stdout);
      if (out === 'stopped') {
        try {
          req.onStopped();
        } catch (e) {
          log.warn(`idle stop of '${req.name}': ending its sessions failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        sandboxActivity.park(req.name);
        return { kind: 'stopped', ms: Date.now() - t0 };
      }
      if (out === 'missing') {
        sandboxActivity.park(req.name);
        return { kind: 'missing' };
      }
      throw new Error(`stopSandbox ${req.name} on host '${this.host}' failed (exit ${r.code}): ${r.stdout.slice(0, 300)}${errTail(r)}`);
    });
  }

  // A throwaway project's directory only (the CLI probe's); never a project's.
  async deleteSandbox(name: string): Promise<void> {
    assertDeletable(name, this.cfg.sandbox.namePrefix);
    const r = await this.run(this.host, 'sh -s', { stdin: `rm -rf "$HOME/.coach-aven/"${sq(safeToken(name))} && echo gone`, timeoutMs: PEEK_TIMEOUT_MS });
    if (lastLine(r.stdout) !== 'gone') throw new Error(`deleteSandbox ${name} on host failed (exit ${r.code})${errTail(r)}`);
  }
}
