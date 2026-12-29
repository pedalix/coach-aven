import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { INDEX_FILE } from '../../brain/index.js';
import { projectCopy } from '../../brain/shared.js';
import { readIndex, readUses } from '../../brain/store.js';
import { journalKey } from '../../ensemble/journal.js';
import { operatorKey } from '../../ensemble/model.js';
import { digest, key as validMember, line } from '../../ensemble/profile.js';
import { memoryRepoDir, memorySnapshot } from '../../memjournal.js';
import type { ProjectConfig } from '../../projects.js';
import { scrubText } from '../../scrub.js';

export interface PreparedBrief {
  title: string;
  goal: string;
  starters: string[];
}

// A draft is a convenience for the operator opening the form. It can never set a
// budget, select a check, change a profile, or dispatch a run on its own.
export function preparedBrief(p: ProjectConfig, raw: string): PreparedBrief | undefined {
  const x = p.ensemble;
  if (!x || raw.length > 16_000) return;
  const doc = JSON.parse(raw);
  if (doc?.project !== p.slug || doc.owner !== operatorKey(p) || doc.revision !== x.revision) return;
  const { title, goal, starters } = doc;
  if (!line(title, 120) || !line(goal, 6000) || !Array.isArray(starters) || !starters.length) return;
  if (scrubText(title).findings.length || scrubText(goal).findings.length || new Set(starters).size !== starters.length) return;
  for (const name of starters) {
    const m = x.members.find((member) => member.name === name);
    if (!m || (m.independentOf && !starters.includes(m.independentOf))) return;
  }
  return { title, goal, starters };
}

export function briefReader(ledger: string) {
  const cache = new WeakMap<ProjectConfig, PreparedBrief | undefined>();
  return (project: ProjectConfig) => {
    if (ledger === ':memory:' || !/^[a-z][a-z0-9-]{0,62}$/.test(project.slug)) return;
    if (!cache.has(project)) {
      try {
        const path = join(dirname(ledger), project.slug + '.brief.json');
        cache.set(project, preparedBrief(project, readFileSync(path, 'utf8')));
      } catch {
        cache.set(project, undefined);
      }
    }
    return cache.get(project);
  };
}

// A read on the same operator-only workspace. Never accept a path, owner, slug,
// free-form filename or provider id from the client. The holder applies the same
// selection as the next primary turn, then returns one topic or a compact list.
export async function inspectBrain(p: ProjectConfig, topic: unknown) {
  if (typeof topic !== 'string' || (topic !== 'list' && !/^[a-f0-9]{64}$/.test(topic))) return { error: 'Unknown topic.' };
  const key = journalKey({ slug: p.slug, owner: operatorKey(p) });
  const { files, hashes } = projectCopy(await memorySnapshot(memoryRepoDir(key)));
  const index = await readIndex(key);
  const items = Object.keys(files).map((name) => {
    const r = index?.records.find((record) => record.name === name && record.hash === hashes[name]);
    return {
      id: digest(name + '\0' + hashes[name]),
      name,
      title: name === INDEX_FILE ? 'Memory index' : (r?.title || files[name].match(/^#+\s+(.+)$/m)?.[1] || name).slice(0, 100),
      kind: r?.kind,
      changed: r?.lastChange,
    };
  });
  if (topic === 'list') return { topics: items };
  const item = items.find((entry) => entry.id === topic);
  if (!item) return { error: 'This topic is unavailable.' };
  // The host's use log is authoritative. Never forward the conversation key
  // or infer the provider from today's roster, which may have changed.
  const change = item.changed && (await readUses(key)).findLast((e) => e.at === item.changed && e.changed.includes(item.name));
  const member = change ? /^ensemble:[^:]+:([^:]+)$/.exec(change.key)?.[1] : undefined;
  const text = files[item.name].replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim() || files[item.name];
  return { topic: { ...item, text, member: validMember(member) ? member : undefined } };
}
