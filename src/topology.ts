// The model CoachAven's topology is drawn from (docs/architecture.md → *Installation first*): the kinds of things and
// the kinds of edges between them, in one place, pure. The diagram in the document is rendered from it and pinned by
// topology.test.ts, so a change of the concept in code fails the test until the picture shows it (UPDATE_SNAPSHOTS=1
// redraws). The web's topology page (a later change) draws a live instance of the same kinds.

/** A kind of thing, and where it lives. */
export interface EntityKind {
  id: string;
  label: string;
  /** The entity whose part it is; absent for an installation, the one that stands alone. */
  partOf?: string;
}

/** A kind of edge: from one kind to another, and what it means. */
export interface EdgeKind {
  from: string;
  to: string;
  label: string;
  /** Optional in the model: drawn dashed. */
  optional?: true;
}

export const ENTITIES: EntityKind[] = [
  { id: 'installation', label: 'Installation (the unit of trust)' },
  { id: 'door', label: 'Door (Slack, Teams, WhatsApp, web, hooks)', partOf: 'installation' },
  { id: 'project', label: 'Project (agent, sandbox, memory)', partOf: 'installation' },
  { id: 'tool', label: 'Tool (and its secret)', partOf: 'installation' },
  { id: 'person', label: 'Person (as a door knows them)' },
  { id: 'rule', label: 'Rule', partOf: 'installation' },
  { id: 'link', label: 'Link (two installations in one organisation, sealed)' },
  { id: 'organisation', label: 'Organisation (a key; an installation has its own)' },
  { id: 'provider', label: 'Identity provider' },
];

export const EDGES: EdgeKind[] = [
  { from: 'person', to: 'door', label: 'comes in through' },
  { from: 'door', to: 'project', label: 'reaches' },
  { from: 'tool', to: 'project', label: 'plugged into' },
  { from: 'rule', to: 'project', label: 'decides who may what on' },
  { from: 'link', to: 'installation', label: 'joins two' },
  { from: 'project', to: 'project', label: 'asks an agent of, over a link' },
  { from: 'project', to: 'project', label: 'asks an agent of, on the same installation' },
  { from: 'door', to: 'project', label: "reaches another installation's, over a link", optional: true },
  { from: 'project', to: 'tool', label: "calls another installation's, over a link", optional: true },
  { from: 'organisation', to: 'link', label: 'makes, by admitting a second installation' },
  { from: 'provider', to: 'person', label: 'proves on another installation', optional: true },
];

/** The model as a mermaid flowchart: one node per kind, nested where a kind is part of another, one arrow per edge. */
export function topologyDiagram(entities: EntityKind[] = ENTITIES, edges: EdgeKind[] = EDGES): string {
  const node = (e: EntityKind) => `${e.id}["${e.label}"]`;
  const inside = entities.filter((e) => e.partOf === 'installation');
  const outside = entities.filter((e) => e.partOf === undefined && e.id !== 'installation');
  const lines = ['```mermaid', 'flowchart LR', `  subgraph installation["${entities.find((e) => e.id === 'installation')!.label}"]`];
  for (const e of inside) lines.push(`    ${node(e)}`);
  lines.push('  end');
  for (const e of outside) lines.push(`  ${node(e)}`);
  for (const x of edges) lines.push(`  ${x.from} ${x.optional ? '-.->' : '-->'}|${x.label}| ${x.to}`);
  lines.push('```');
  return lines.join('\n');
}

// The document keeps the diagram between these two lines; the test reads and (UPDATE_SNAPSHOTS=1) rewrites it.
export const DIAGRAM_START = '<!-- topology:start -->';
export const DIAGRAM_END = '<!-- topology:end -->';

export function diagramIn(doc: string): string | undefined {
  const a = doc.indexOf(DIAGRAM_START);
  const b = doc.indexOf(DIAGRAM_END);
  return a < 0 || b < a ? undefined : doc.slice(a + DIAGRAM_START.length, b).trim();
}

export function replaceDiagram(doc: string, diagram: string): string {
  const a = doc.indexOf(DIAGRAM_START);
  const b = doc.indexOf(DIAGRAM_END);
  if (a < 0 || b < a) throw new Error('the document has no topology markers');
  return `${doc.slice(0, a + DIAGRAM_START.length)}\n${diagram}\n${doc.slice(b)}`;
}
