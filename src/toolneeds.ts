// A missing MCP method is information for the operator. It has no ConfigEdit, approval
// button, message copies or implicit permission. The caller supplies its own project.
import type { ProjectConfig } from './projects.js';
import { scrubText } from './scrub.js';

export interface ToolNeed {
  id: string;
  slug: string;
  teamId?: string;
  org?: string;
  entry: string;
  direct: boolean;
  method: string;
  goal?: string;
  count: number;
  last: string;
  planned?: true;
}
export type Need = Pick<ToolNeed, 'slug' | 'org' | 'entry' | 'direct' | 'method' | 'goal'>;

export function goalText(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 240 || !value.trim() ||
    /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(value)) return;
  return scrubText(value.trim()).text;
}

/** Nothing about a project the caller cannot reach is looked up or returned. */
export function requestedMethod(project: ProjectConfig, args: Record<string, unknown>, served: readonly string[] = []): Need | undefined {
  const need = args.need;
  if (!need || typeof need !== 'object' || Array.isArray(need) || Object.keys(args).some(k => k !== 'need' && k !== 'goal')) return;
  if (Object.keys(need).some(k => k !== 'tool' && k !== 'method')) return;
  const { tool, method } = need as Record<string, unknown>;
  if (typeof tool !== 'string' || typeof method !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(method) ||
    scrubText(method).text !== method) return;
  const direct = (project.mcp ?? []).some(m => m.name === tool);
  if (!direct && !served.includes(tool) && !project.tools?.includes(tool)) return;
  const goal = goalText(args.goal);
  if (args.goal !== undefined && !goal) return;
  return { slug: project.slug, entry: tool, direct, method, ...(project.organisation ? { org: project.organisation } : {}), ...(goal ? { goal } : {}) };
}

export const currentNeeds = (all: readonly ToolNeed[], now: number): ToolNeed[] =>
  all.filter(x => now - Date.parse(x.last) < 90 * 86_400_000);

export function mergeNeed(previous: readonly ToolNeed[], need: Need, teamId: string | undefined, now: number, id: string): ToolNeed[] | undefined {
  const all = currentNeeds(previous, now);
  const own = (x: ToolNeed) => x.teamId === teamId && x.slug === need.slug && x.org === need.org;
  const current = all.find(x => own(x) && x.entry === need.entry && x.direct === need.direct && x.method === need.method);
  const last = new Date(now).toISOString();
  if (current) return all.map(x => x === current ? { ...x, last, count: x.count + 1, goal: x.goal ?? need.goal } : x);
  // One noisy agent must not evict another project's requests, or grow state.json without bound.
  if (all.length >= 1000 || all.filter(own).length >= 50) return;
  return [...all, { ...need, id, last, count: 1, ...(teamId ? { teamId } : {}) }];
}
