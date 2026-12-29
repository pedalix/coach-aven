// A project with isolated workspaces can use the same Brain. Each participant gets a
// bounded copy. Compare with what we dispatched, never take absences as deletions.
import { INDEX_FILE, linkedFiles, personalData, sha256 } from './index.js';
import { scrubText } from '../scrub.js';

export const TOPIC = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,95}\.md$/;
export const MAX_TOPICS = 128;
export const TOPIC_BYTES = 32 * 1024;
export const TOTAL_BYTES = 512 * 1024;
export type Notes = Record<string, string>;

export function projectCopy(input: Notes) {
  const files: Notes = {};
  const hashes: Notes = {};
  let skipped = 0;
  let bytes = 0;
  const order = new Set([INDEX_FILE, ...linkedFiles(input[INDEX_FILE] ?? ''), ...Object.keys(input).sort()]);
  for (const name of order) {
    if (!Object.hasOwn(input, name)) continue;
    const value = input[name];
    const size = typeof value === 'string' ? Buffer.byteLength(value) : Infinity;
    if (
      !TOPIC.test(name) ||
      size > TOPIC_BYTES ||
      bytes + size > TOTAL_BYTES ||
      Object.keys(files).length >= MAX_TOPICS ||
      !value.trim() ||
      value.includes('\0') ||
      personalData(value) ||
      scrubText(value).findings.length
    ) {
      skipped++;
      continue;
    }
    files[name] = value;
    hashes[name] = sha256(value);
    bytes += size;
  }
  return { files, hashes, skipped };
}

// Deltas are based on the hashes persisted with the in-flight turn. A crash and
// reattach cannot turn a stale member copy into an authoritative replacement.
// Topic conflicts are separate linked revisions, deterministically named on replay.
// Index changes are merged by link if either side has advanced.
export function mergeTopics(current: Notes, base: Notes, uploaded: Notes) {
  const { files, hashes, skipped } = projectCopy(uploaded);
  const edits: Notes = {};
  const conflicts: string[] = [];
  const created: string[] = [];
  const changed = (name: string) => hashes[name] !== base[name] && files[name] !== current[name];
  const advanced = (name: string) => (current[name] === undefined ? undefined : sha256(current[name])) !== base[name];
  for (const [name, text] of Object.entries(files)) {
    if (name === INDEX_FILE || !changed(name)) continue;
    const stale = advanced(name);
    const target = stale ? 'conflict-' + sha256(name + '\0' + text).slice(0, 20) + '.md' : name;
    if (stale) {
      if (current[target] === text) continue;
      if (current[target] || edits[target]) throw Error('Memory conflict destination occupied');
      conflicts.push(name);
    }
    edits[target] = text;
    if (!current[target]) created.push(target);
  }
  let index = current[INDEX_FILE] ?? '';
  if (files[INDEX_FILE] && changed(INDEX_FILE)) {
    if (!advanced(INDEX_FILE)) index = files[INDEX_FILE];
    else {
      const have = new Set(linkedFiles(index));
      for (const line of files[INDEX_FILE].split('\n')) {
        const links = linkedFiles(line);
        if (!links.some((n) => (edits[n] || current[n]) && !have.has(n))) continue;
        index = index.trimEnd() + (index ? '\n' : '') + line + '\n';
        links.forEach((n) => have.add(n));
      }
    }
  }
  const linked = new Set(linkedFiles(index));
  for (const name of created) {
    if (linked.has(name)) continue;
    const title = name.startsWith('conflict-') ? 'Concurrent edit, compare before use' : name.slice(0, -3);
    index = index.trimEnd() + (index ? '\n' : '') + '- [' + title + '](' + name + ')\n';
  }
  if (index && index !== current[INDEX_FILE]) {
    if (Buffer.byteLength(index) > TOPIC_BYTES) throw Error('Project memory index is full');
    edits[INDEX_FILE] = index;
  }
  return { edits, conflicts, skipped };
}
