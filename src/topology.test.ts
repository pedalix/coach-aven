// The topology diagram in docs/architecture.md is the model in src/topology.ts, rendered — compared byte for byte, as
// the drivers' capabilities table is. A changed kind or edge fails this test until the document shows it:
// UPDATE_SNAPSHOTS=1 rewrites the diagram in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { EDGES, ENTITIES, diagramIn, replaceDiagram, topologyDiagram } from './topology.js';

const DOC = new URL('../docs/architecture.md', import.meta.url);

test('docs/architecture.md carries the topology diagram the model renders', () => {
  const diagram = topologyDiagram();
  let doc = readFileSync(DOC, 'utf8');
  if (process.env.UPDATE_SNAPSHOTS === '1') {
    doc = replaceDiagram(doc, diagram);
    writeFileSync(DOC, doc);
  }
  assert.equal(diagramIn(doc), diagram, 'docs/architecture.md is stale — UPDATE_SNAPSHOTS=1 npm test -- src/topology.test.ts redraws the diagram');
});

test('every edge joins kinds the model has; every part belongs to a kind it has', () => {
  const ids = new Set(ENTITIES.map((e) => e.id));
  for (const e of EDGES) assert.ok(ids.has(e.from) && ids.has(e.to), `${e.from} → ${e.to}`);
  for (const e of ENTITIES) if (e.partOf) assert.ok(ids.has(e.partOf), e.id);
});

test('the diagram nests the parts of an installation and dashes what is optional', () => {
  const d = topologyDiagram([{ id: 'installation', label: 'I' }, { id: 'door', label: 'D', partOf: 'installation' }, { id: 'link', label: 'L' }], [{ from: 'link', to: 'installation', label: 'joins' }, { from: 'door', to: 'link', label: 'x', optional: true }]);
  assert.equal(d, '```mermaid\nflowchart LR\n  subgraph installation["I"]\n    door["D"]\n  end\n  link["L"]\n  link -->|joins| installation\n  door -.->|x| link\n```');
  assert.equal(diagramIn('a\n<!-- topology:start -->\nX\n<!-- topology:end -->\nb'), 'X');
});
