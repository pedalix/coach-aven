// A project on the host driver (OpenSpec host-driver): its sessions run straight on the machine HOST_SSH names, as
// that machine's user, with that user's git, gh, keys and Claude Code login and settings — no sandbox, nothing
// seeded. Whoever drives such a project has a shell on that machine, so this module holds the two pure rules that
// keep it to the node's operators: what a host project's configuration may not say (a load refuses it, naming the
// fields), and which turns may run on it (the engine refuses the rest before a session opens). Kept free of the
// chat, the store and the sandbox so both are tested as tables (hostproject.test.ts).

import type { ChatDriverName } from './chat/drivers.js';
import type { ProjectConfig } from './projects.js';

export const HOST_DRIVER = 'host';

export const isHostProject = (p: Pick<ProjectConfig, 'driver'>): boolean => p.driver === HOST_DRIVER;

// What a host project's configuration may not hold, each with why, for the load's one error. Everything here either
// reaches the project from outside the node (an organisation's nodes, another agent's tasks, a tracker's tickets) or
// is something the host driver never does (clone, mint tokens, write MCP configuration, pin a CLI, build a container):
// a field that silently changed nothing would read as a setting in force.
const REFUSED: readonly { has: (p: ProjectConfig) => boolean; field: string }[] = [
  { has: (p) => Array.isArray(p.repos) && p.repos.length > 0, field: '"repos" (nothing is cloned: the agent works in the machine\'s own directories)' },
  { has: (p) => p.organisation !== undefined, field: '"organisation" (an organisation\'s nodes could be let in)' },
  { has: (p) => !!p.messaging?.accept?.length, field: '"messaging.accept" (other agents could give it tasks)' },
  { has: (p) => p.messaging?.skills !== undefined, field: '"messaging.skills" (it offers nothing to other agents)' },
  { has: (p) => !!p.youtrackProjects?.length || !!p.asanaProjects?.length, field: '"youtrackProjects"/"asanaProjects" (a ticket would start a turn nobody spoke)' },
  { has: (p) => !!p.hooks?.length, field: '"hooks" (another system\'s request would start a turn nobody spoke)' },
  { has: (p) => !!p.mcp?.length, field: '"mcp" (the machine\'s own Claude Code MCP servers apply)' },
  { has: (p) => p.sandbox !== undefined, field: '"sandbox" (there is no container)' },
  { has: (p) => p.cliVersion !== undefined, field: '"cliVersion" (the machine\'s own claude runs)' },
  { has: (p) => p.agent !== undefined && p.agent !== 'claude', field: '"agent" (the machine\'s own claude runs; OpenSpec codex-agent)' },
  { has: (p) => p.gitFlow !== undefined || p.githubAuth !== undefined || p.githubReadOrg !== undefined || p.composerAuth !== undefined, field: '"gitFlow"/"githubAuth"/"githubReadOrg"/"composerAuth" (the machine\'s own git and gh apply)' },
];

/** The fields a host project may not have, each with its reason; empty for a project on any other driver. */
export function hostProjectProblems(p: ProjectConfig): string[] {
  if (!isHostProject(p)) return p.hostDir !== undefined ? ['"hostDir" (only a project with "driver": "host" has one)'] : [];
  const out = REFUSED.filter((r) => r.has(p)).map((r) => r.field);
  if (p.hostDir !== undefined && !validHostDir(p.hostDir)) {
    out.push(`"hostDir" ${JSON.stringify(p.hostDir)} (an absolute path or one under "~/", of letters, digits and ._/- only)`);
  }
  return out;
}

// An absolute path, `~` or `~/…`: the characters the bot can put in a shell line and a transcript's directory name
// without quoting surprises, and never `..`.
const validHostDir = (d: unknown): d is string => typeof d === 'string' && /^(~|~\/[A-Za-z0-9._/-]*|\/[A-Za-z0-9._/-]*)$/.test(d) && !d.split('/').includes('..');

/** The session's working directory: `hostDir` with `~` as the machine user's home; the home itself when absent. */
export function hostCwd(hostDir: string | undefined, home: string): string {
  const d = hostDir ?? '~';
  const abs = d === '~' ? home : d.startsWith('~/') ? `${home}/${d.slice(2)}` : d;
  return abs.length > 1 ? abs.replace(/\/+$/, '') : abs;
}

/**
 * Where Claude Code keeps a session's transcript and auto memory for `cwd`: `<home>/.claude/projects/<cwd>` with
 * every character but a letter or a digit as `-` — the CLI's own rule (a sandbox's cwd under /root/work only ever
 * needed the `/`).
 */
export const hostClaudeProjectDir = (home: string, cwd: string): string => `${home}/.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}`;

// ── who may run a turn on a host project ─────────────────────────────────────────────────────────────────────────

/** What the gate knows of a turn. */
export interface HostTurn {
  // The conversation's key, as the engine has it ([<surface>:][<tenant>:]<base>).
  key: string;
  surface?: ChatDriverName; // the key's surface; absent = the installation's default
  tenant?: string; // the key's tenant; absent = home
  speaker?: string; // turnSpeaker: the person who spoke it, on a person's conversation only
  routineCreator?: { surface?: ChatDriverName; tenant?: string; user: string }; // a scheduled routine's run: who made the routine
  fromElsewhere?: boolean; // another agent's task (a shadow turn), a poller's or a ticket's — nobody of this node spoke it
}

/**
 * Why this turn may not run on a host project, or undefined when it may. Only one of the node's operators NAMED as one
 * (`namedOperator`: a surface's own list, or `/aven operators` — never "everyone, because nobody is named") speaks a
 * turn there, from the home workspace; a routine runs only when such an operator made it. Every other turn — a
 * poller's, a ticket's, another agent's task, a conversation of another node's person, a client workspace's — is
 * refused before a session opens.
 */
export function hostTurnRefusal(t: HostTurn, namedOperator: (surface: ChatDriverName | undefined, user: string) => boolean): string | undefined {
  const who = t.routineCreator ?? (t.fromElsewhere ? undefined : t.speaker !== undefined ? { surface: t.surface, tenant: t.tenant, user: t.speaker } : undefined);
  if (!who) return HOST_REFUSAL;
  if (who.tenant !== undefined || !namedOperator(who.surface, who.user)) return HOST_REFUSAL;
  return undefined;
}

export const HOST_REFUSAL =
  "This project runs on its node's own machine, as the machine's user: only the node's operators, named as such, may drive it — from the home workspace, or with a routine one of them made.";
