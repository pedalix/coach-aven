import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapLayout } from './maplayout.js';
import { mapPage } from './mappage.js';
import { edgeId, type TopologyMap } from '../../topologymap.js';

function example(): TopologyMap {
  const local = 'node:main';
  const map: TopologyMap = { node: 'main', at: '2026-12-27T15:00:00Z', nodes: [], edges: [], details: {} };
  const add = (kind: string, id: string, parent?: string) => {
    map.nodes.push({ kind, id, label: id, parent });
    map.details[id] = { kind, title: id, sections: [] };
  };
  const edge = (source: string, target: string) => map.edges.push({
    source, target, from: source.split(':')[0]!, to: target.split(':')[0]!, id: edgeId(source, target), label: 'relation',
  });
  add('installation', local);
  add('installation', 'node:pinned');
  add('organisation', 'org:main');
  add('project', 'project:shop', local);
  add('door', 'door:web', local);
  edge('door:web', 'project:shop');
  for (let i = 0; i < 80; i++) {
    add('tool', 'tool:' + i, local);
    edge('tool:' + i, 'project:shop');
  }
  add('project', 'project:ops', local);
  edge('project:ops', 'project:shop');
  edge('project:shop', 'project:ops');
  return map;
}

test('layers have stable positions, no stacked labels, and the isolated pin stays visible', () => {
  const map = example();
  const { layers, neighbours } = mapLayout(map);
  assert.deepEqual(mapLayout(map).layers, layers);
  for (const layer of [...Object.values(layers), ...Object.values(neighbours)]) {
    const points = Object.values(layer) as { x: number; y: number; page?: number }[];
    for (const [i, a] of points.entries()) for (const b of points.slice(i + 1))
      assert.ok(a.page !== b.page || Math.abs(a.x - b.x) > 176 || Math.abs(a.y - b.y) > 54);
  }
  assert.deepEqual(Object.keys(layers.network).sort(), ['node:main', 'node:pinned', 'org:main']);
  assert.deepEqual(Object.keys(layers.projects).sort(), ['door:web', 'project:ops', 'project:shop']);
  assert.equal(Object.keys(layers.all).length, map.nodes.length - 1, 'only the compound installation sizes itself');
  const cards = Object.values(neighbours['project:shop']!);
  assert.equal(cards.length, 83);
  assert.equal(Math.max(...cards.map(c => c.page)), 8);
  assert.ok(cards.every(c => Math.abs(c.y) <= 168));
  assert.deepEqual(Object.keys(neighbours['project:ops']!), ['project:ops', 'project:shop']);
  assert.ok(neighbours['project:shop']!['door:web']!.x < 0 && neighbours['project:shop']!['tool:0']!.x > 0);
});

test('markup in a name stays inside JSON, including keys in graph positions', () => {
  const map = example();
  const id = 'tool:</script><img src=x>';
  map.nodes.push({ kind: 'tool', id, label: id, parent: 'node:main' });
  const html = mapPage(map).html;
  assert.ok(!html.includes('<img'));
  const data = JSON.parse(/id="map-data">(.*?)<\/script>/s.exec(html)![1]!);
  assert.ok(data.layers.all[id] && data.neighbours[id][id]);
  assert.match(html, /id="map-query"/);
  assert.match(html, /id="map-issues"/);
});
