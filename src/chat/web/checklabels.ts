import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ProjectConfig } from '../../projects.js';
import { key, line } from '../../ensemble/profile.js';

// Optional, operator-written display copy beside the holder's ledger. It cannot
// add a script or change a run's consent, prompt, fingerprint or recorded outcome.
export interface CheckLabel {
  title: string;
  action: string;
  success: string;
  scope: string;
}
export function checkLabels(project: ProjectConfig, raw: string, historical: string[] = []): Record<string, CheckLabel> {
  const x = project.ensemble;
  const parsed = JSON.parse(raw);
  if (!x || parsed?.revision !== x.revision) return {};
  const labels: Record<string, CheckLabel> = {};
  for (const name of new Set([...x.checks, ...historical])) {
    if (!key(name)) continue;
    const value = parsed.checks?.[name];
    if (!value) continue;
    const { title, action, success, scope } = value;
    if (line(title, 100) && [action, success, scope].every((v) => line(v, 280))) labels[name] = { title, action, success, scope };
  }
  return labels;
}
export function labelReader(ledger: string) {
  const cache = new WeakMap<ProjectConfig, string>();
  return (project: ProjectConfig, run?: { checks: string[]; revision: string } | null) => {
    if (ledger === ':memory:' || !/^[a-z][a-z0-9-]{0,62}$/.test(project.slug)) return {};
    if (!cache.has(project)) {
      try {
        const path = join(dirname(ledger), project.slug + '.checks.json');
        const raw = readFileSync(path, 'utf8');
        JSON.parse(raw);
        cache.set(project, raw);
      } catch {
        // Missing or malformed copy must never make the operator lose the board.
        cache.set(project, '{}');
      }
    }
    return checkLabels(project, cache.get(project)!, run?.revision === project.ensemble?.revision ? run?.checks : undefined);
  };
}

// A receipt is emitted by the holder, never by a member. In particular a human
// message or a model writing "passed" cannot manufacture a successful result.
export function receipt(e: { actor: string; kind: string; text: string }, allowed: string[]) {
  if (e.actor !== 'system' || e.kind !== 'checked') return;
  const match = /^([a-z][a-z0-9-]{0,39}) · (?:passed|failed, exit (\d+))$/.exec(e.text);
  if (match && allowed.includes(match[1])) return { name: match[1], passed: match[2] === undefined, exit: Number(match[2] ?? 0) };
}
