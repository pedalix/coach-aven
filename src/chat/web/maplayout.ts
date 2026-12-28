// Fixed lanes avoid the unstable force layout (and its overlapping labels). Projects stay between their
// entry points and tools. Installations have separate bands, with organisations and links between them.
import type { MapNode, TopologyMap } from '../../topologymap.js';

export function mapPositions(map: TopologyMap, layer: 'all' | 'projects' | 'network' = 'all'): Record<string, { x: number; y: number }> {
  const positions: Record<string, { x: number; y: number }> = {};
  let top = 0;
  const band = (columns: MapNode[][]) => {
    const height = Math.max(...columns.map((c) => c.length));
    if (!height) return;
    columns.forEach((column, i) => {
      column.forEach((n, j) => {
        positions[n.id] = { x: (i - (columns.length - 1) / 2) * 245, y: top + (j + (height - column.length) / 2) * 80 };
      });
    });
    top += height * 80 + 120;
  };
  const installations = map.nodes.filter((n) => n.kind === 'installation');
  if (layer === 'network') {
    band([map.nodes.filter(n => n.kind === 'organisation'), map.nodes.filter(n => n.kind === 'link'), installations]);
    return positions;
  }
  if (layer === 'projects') {
    const local = map.nodes.filter(n => n.parent === 'node:' + map.node);
    band([local.filter(n => n.kind === 'door'), local.filter(n => n.kind === 'project'), local.filter(n => n.kind === 'rule')]);
    return positions;
  }
  const inside = (node: MapNode) => {
    const children = map.nodes.filter((n) => n.parent === node.id);
    // Cytoscape sizes each compound parent around its children. Only leaves need positions.
    if (!children.length) return band([[node]]);
    band([
      children.filter((n) => n.kind === 'door' || n.kind === 'rule'),
      children.filter((n) => n.kind === 'project'),
      children.filter((n) => n.kind === 'tool'),
    ]);
  };
  const local = installations.find((n) => n.id === 'node:' + map.node);
  if (local) inside(local);
  band([map.nodes.filter((n) => n.kind === 'organisation'), map.nodes.filter((n) => n.kind === 'link')]);
  for (const n of installations) if (n !== local) inside(n);
  return positions;
}

// A focus view shows one hop, even when the complete installation has hundreds of tools. Containment
// belongs in the inspector, not as invented edges. Keep two directions between a pair on a single card.
export function mapNeighbours(map: TopologyMap) {
  const index = new Map(map.nodes.map((n) => [n.id, { incoming: new Set<string>(), outgoing: new Set<string>() }]));
  for (const e of map.edges) {
    // On a project's map, put its resources on the right, leaving entry points and callers on the left.
    const target = index.get(e.target)!;
    (e.from === 'tool' || e.from === 'rule' ? target.outgoing : target.incoming).add(e.source);
    index.get(e.source)!.outgoing.add(e.target);
  }
  // Fit each group at a readable scale. Pack both lanes when one side has many more entries
  // than the other. The arrows retain their model direction regardless of card placement.
  const warned = new Set(map.nodes.filter(n => n.warn).map(n => n.id));
  return Object.fromEntries([...index].map(([id, { incoming, outgoing }]) => {
    const keys = [...new Set([...incoming, ...outgoing])].sort((a, b) => Number(warned.has(b)) - Number(warned.has(a)));
    const positions: Record<string, { x: number; y: number; page: number }> = { [id]: { x: 0, y: 0, page: 0 } };
    for (let i = 0; i < keys.length; i += 10) {
      const part = keys.slice(i, i + 10);
      const left = part.filter(k => incoming.has(k));
      const right = part.filter(k => !incoming.has(k));
      if (left.length > 5) right.push(...left.splice(5));
      if (right.length > 5) left.push(...right.splice(5));
      const lane = (ids: string[], x: number) => ids.forEach((key, j) => {
        positions[key] = { x, y: (j - (ids.length - 1) / 2) * 84, page: i / 10 };
      });
      lane(left, -255);
      lane(right, 255);
    }
    return [id, positions];
  }));
}

export function mapLayout(map: TopologyMap) {
  return {
    layers: { projects: mapPositions(map, 'projects'), network: mapPositions(map, 'network'), all: mapPositions(map) },
    neighbours: mapNeighbours(map),
  };
}
