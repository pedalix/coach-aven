import { createHash } from 'node:crypto';
import type { ProjectConfig } from '../projects.js';
import { resolveSandboxOptions } from '../sandboxopts.js';
import { AGENT_KINDS, type AgentKind } from '../agent.js';

export const INPUT = '/opt/aven/ensemble';
export interface Seat {
  name: string;
  agent: AgentKind;
  role: string;
  task: string;
  independentOf?: string;
}
export interface Limits {
  members: number;
  parallel: number;
  turns: number;
  minutes: number;
  tokens: number;
}
export interface Profile {
  operator: string;
  revision: string;
  members: Seat[];
  limits: Limits;
  checks: string[];
  // Subset the operator may authorise once, in advance, for a specific run.
  localChecks?: string[];
}

export class Refusal extends Error {}
export function requireThat(ok: unknown, why: string): asserts ok {
  if (!ok) throw new Refusal(why);
}
export function line(s: unknown, n: number): s is string {
  return typeof s === 'string' && !!s.trim() && s.length <= n && !s.includes('\0');
}
export function key(s: unknown): s is string {
  return (
    typeof s === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(s) && !['all', 'system', 'human', 'checker', 'constructor', 'prototype'].includes(s)
  );
}
export function checkSeat(s: Seat, others: Seat[]) {
  requireThat(key(s?.name) && !others.some((p) => p.name === s.name), 'Use a new, short lowercase member name.');
  requireThat(
    AGENT_KINDS.includes(s.agent) && line(s.role, 80) && line(s.task, 1000),
    'Each member needs a provider, role and specific commitment.',
  );
  if (s.independentOf !== undefined) {
    const author = others.find((p) => p.name === s.independentOf);
    requireThat(
      author && author.agent !== s.agent && !author.independentOf,
      'A second look needs a new member of the other family and a known author.',
    );
  }
}

// A profile is a separate entry point. Never let a generic room, hook, project secret or auto-review
// inherit the authority of the sandbox's check runner. No image, mount or command comes from chat.
export function checkProfile(p: ProjectConfig) {
  const x = p.ensemble;
  requireThat(
    x &&
      p.driver === 'ssh-docker' &&
      p.webRoom === false &&
      Object.keys(p).every((k) => ['slug', 'repos', 'driver', 'webRoom', 'sandbox', 'organisation', 'systemPrompt', 'ensemble'].includes(k)),
    'An ensemble needs a dedicated ssh-docker project with webRoom false and no ordinary integrations.',
  );
  requireThat(
    /^[a-z][a-z0-9-]{0,62}$/.test(p.slug) && line(x.operator, 300) && /^[a-f0-9]{40}$/.test(x.revision),
    'Invalid ensemble project, operator or full revision.',
  );
  const opts = resolveSandboxOptions(p.sandbox);
  requireThat(
    opts.mounts.some((m) => m.target === INPUT) &&
      opts.mounts.every(
        (m) => m.mode === 'ro' && !m.source.endsWith('.sock') && (m.target === INPUT || m.target.startsWith('/root/aven-private/')),
      ),
    'Use a prepared read-only input at ' + INPUT + ' and only private read-only files under /root/aven-private/.',
  );
  const l = x.limits;
  const within = (value: number, min: number, max: number) => Number.isSafeInteger(value) && value >= min && value <= max;
  requireThat(
    Array.isArray(x.members) &&
      x.members.length &&
      l &&
      within(l.members, x.members.length, 10) &&
      within(l.parallel, 1, l.members) &&
      within(l.minutes, 1, 10080) &&
      within(l.turns, x.members.length, 1000) &&
      within(l.tokens, 1, 100_000_000),
    'Invalid ensemble limits.',
  );
  x.members.forEach((s, i) => {
    checkSeat(s, x.members.slice(0, i));
    requireThat(
      Object.keys(s).every((k) => ['name', 'agent', 'role', 'task', 'independentOf'].includes(k)),
      'Unknown member field.',
    );
  });
  requireThat(
    Array.isArray(x.checks) && x.checks.length <= 20 && x.checks.every(key) && new Set(x.checks).size === x.checks.length,
    'Use distinct check names, never commands.',
  );
  requireThat(
    x.localChecks === undefined ||
      (Array.isArray(x.localChecks) && new Set(x.localChecks).size === x.localChecks.length && x.localChecks.every((n) => x.checks.includes(n))),
    'Advance permissions must be a distinct subset of configured checks.',
  );
}

export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
// Reconfiguration cannot silently change the rules or input of an existing run, including on restart.
export const fingerprint = (p: ProjectConfig) => digest(JSON.stringify(p));
