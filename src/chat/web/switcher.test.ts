import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectConfig } from '../../projects.js';
import type { OrgNav } from '../../org/webjoin.js';
import { NODE, PLAIN_TITLE, chosen, orgList, orgOf } from './switcher.js';

const P = (slug: string, organisation?: string): ProjectConfig => ({ slug, repos: [`acme/${slug}`], ...(organisation ? { organisation } : {}) }) as ProjectConfig;
const shop = P('shop', 'bluefin');
const clientsite = P('clientsite', 'harbor');
const ops = P('ops');
const nav = (held: string[]): OrgNav => ({ node: 'server', held: held.map((name) => ({ name, signIn: false, nodes: false })), add: false });
const ids = (l: { id: string; title: string; projects: ProjectConfig[] }[]) => l.map((o) => [o.id, o.title, o.projects.map((p) => p.slug)]);

test('Scenario: Two organisations and a project of the node\'s own — one entry each, then the node under its name', () => {
  assert.deepEqual(ids(orgList([shop, clientsite, ops], nav(['bluefin', 'harbor']))), [
    ['org:bluefin', 'bluefin', ['shop']],
    ['org:harbor', 'harbor', ['clientsite']],
    [NODE, 'server', ['ops']],
  ]);
});

test('Scenario: A node that holds no organisation — one list of every project, under the product\'s name', () => {
  assert.deepEqual(ids(orgList([shop, ops], undefined)), [[NODE, PLAIN_TITLE, ['shop', 'ops']]]);
  assert.deepEqual(ids(orgList([shop, ops], nav([]))), [[NODE, PLAIN_TITLE, ['shop', 'ops']]], 'rules on, nothing held yet: the same page');
});

test('Scenario: An organisation with no project yet — listed, with what other nodes open; a project naming an organisation not held is the node\'s', () => {
  const far = { bluefin: { rooms: [], missing: [{ why: 'alone' as const }] } };
  const l = orgList([clientsite, ops], nav(['bluefin']), far);
  assert.deepEqual(ids(l), [['org:bluefin', 'bluefin', []], [NODE, 'server', ['clientsite', 'ops']]]);
  assert.deepEqual(l[0]!.far, far.bluefin);
  assert.equal(orgOf(clientsite, nav(['bluefin'])), NODE);
  assert.equal(orgOf(shop, nav(['bluefin'])), 'org:bluefin');
});

test('chosen — the page\'s own, else the cookie when it names one of the viewer\'s, else the first', () => {
  const l = orgList([shop, clientsite, ops], nav(['bluefin', 'harbor']));
  assert.equal(chosen(l, 'org:harbor', 'org:bluefin').id, 'org:harbor', 'a link into another organisation');
  assert.equal(chosen(l, undefined, 'org:harbor').id, 'org:harbor', 'the choice is kept');
  assert.equal(chosen(l, undefined, 'org:nowhere').id, 'org:bluefin', 'a cookie naming one the viewer lacks');
  assert.equal(chosen(l, undefined, undefined).id, 'org:bluefin');
});

test('local host projects appear under the own organisation alongside local sandbox projects', () => {
  const owned = (held: string[], own: string): OrgNav => ({ ...nav(held), held: held.map((name) => ({ name, signIn: false, nodes: name === own, ...(name === own ? { own: true as const } : {}) })) });
  // `server`'s only organisation is its own: one list, so no rail (pages.ts draws one only for more than one)
  assert.deepEqual(ids(orgList([ops], owned(['server'], 'server'))), [['org:server', 'server', ['ops']]]);
  const desk = { ...P('desk'), driver: 'host' } as ProjectConfig;
  assert.deepEqual(ids(orgList([ops, desk], owned(['server'], 'server'))), [['org:server', 'server', ['ops', 'desk']]]);
  assert.equal(orgOf(desk, owned(['bluefin', 'server'], 'server')), 'org:server');
  assert.equal(orgOf(desk, nav(['bluefin'])), NODE, 'no own organisation to group the host under');
  // beside another organisation held: Bluefin's project in Bluefin, the rest in the own one
  assert.deepEqual(ids(orgList([shop, ops], owned(['bluefin', 'server'], 'server'))), [['org:bluefin', 'bluefin', ['shop']], ['org:server', 'server', ['ops']]]);
  assert.equal(orgOf(ops, owned(['bluefin'], 'none-marked')), NODE, 'no own organisation: local, as before');
});
