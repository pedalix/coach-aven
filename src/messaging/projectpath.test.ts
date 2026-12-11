// A project's path of the people's endpoint, the pure part (OpenSpec shared-tools D14, D16, D18): what the path
// matches, the names a project's path lists and what each means, and which sign-in counts for its person. The
// scenarios over the real endpoint, authority and tool server are in endpoint.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientSession, commandLineHelps, countsAs, endpointGroups, functionTable, projectSlugOf, withEndpointPerson, type KeptSignIn } from './projectpath.js';

const T0 = Date.parse('2026-12-10T14:00:00Z');
const HOUR = 3_600_000;
const fn = (name: string) => ({ name, inputSchema: { type: 'object' } });

test('the path: `/mcp/<slug>` with the sources daemon\'s slug, nothing beside it; the session names the person and the project', () => {
  assert.equal(projectSlugOf('/mcp/caldora'), 'caldora');
  assert.equal(projectSlugOf('/mcp/harbor-site2'), 'harbor-site2');
  for (const p of ['/mcp', '/mcp/', '/mcp/Caldora', '/mcp/caldora/notes', '/mcp/-caldora', '/mcp/ca_ldora', `/mcp/${'a'.repeat(64)}`, '/other/caldora']) assert.equal(projectSlugOf(p), undefined, p);
  assert.equal(clientSession('nora@bluefin.example', 'caldora'), 'mcp:nora@bluefin.example:caldora');
});

test('functionTable: `<tool>_<function>`, the risky tool\'s names known and never listed, a name two tools produce or no client takes served for neither', () => {
  const { listed, named } = functionTable([
    { entry: 'notes', risky: false, functions: [fn('search'), fn('index_add'), fn('search'), fn('export csv')] },
    { entry: 'notes_index', risky: false, functions: [fn('add'), fn('rebuild')] },
    { entry: 'server/monitoring', risky: false, functions: [{ name: 'error_rate', description: 'errors per minute' }] },
    { entry: 'server/orders', risky: true, functions: [fn('refund'), fn('list')] },
    { entry: 'orders_list', risky: false, functions: [] },
    { entry: 'monitoring', risky: false, functions: [fn(`x${'y'.repeat(60)}`)] },
  ]);
  assert.deepEqual(listed.map((f) => f.name), ['notes_search', 'notes_index_rebuild', 'monitoring_error_rate']);
  assert.deepEqual(listed[2], { name: 'monitoring_error_rate', description: 'errors per minute' }, 'the function as listed, under its new name');
  assert.deepEqual(named.get('notes_search'), { entry: 'notes', fn: 'search', risky: false }, 'one tool listing a function twice is still that tool\'s');
  assert.deepEqual(named.get('monitoring_error_rate'), { entry: 'server/monitoring', fn: 'error_rate', risky: false }, 'another node\'s tool under its own name');
  assert.deepEqual(named.get('orders_refund'), { entry: 'server/orders', fn: 'refund', risky: true });
  const twice = named.get('notes_index_add') as { refused: string };
  assert.match(twice.refused, /^not served: two of this project's tools/);
  assert.ok(!twice.refused.includes('notes'), 'it names neither tool');
  assert.match((named.get('notes_export csv') as { refused: string }).refused, /^not served: this is no name an MCP client takes/);
  assert.match((named.get(`monitoring_x${'y'.repeat(60)}`) as { refused: string }).refused, /no name an MCP client takes/, 'over 64 characters');
  assert.equal(named.get('notes_index_rebuild') !== undefined && 'entry' in named.get('notes_index_rebuild')!, true);
});

test('functionTable: a risky tool\'s name that another tool also produces is refused for both, and listed for neither', () => {
  const { listed, named } = functionTable([
    { entry: 'orders', risky: true, functions: [fn('list')] },
    { entry: 'orders_list', risky: false, functions: [] },
    { entry: 'orders_x', risky: false, functions: [] },
    { entry: 'shop', risky: false, functions: [fn('x')] },
    { entry: 'server/orders', risky: false, functions: [fn('list')] },
  ]);
  assert.deepEqual(listed.map((f) => f.name), ['shop_x']);
  assert.ok('refused' in named.get('orders_list')!);
});

// D18: the machine's own endpoint, and its one command-line signer.
const cli = (person: string, until = T0 + 8 * HOUR): KeptSignIn => ({ for: 'cli', person, until });
const chat = (id: string, person: string, until = T0 + 8 * HOUR): KeptSignIn => ({ for: id, person, until });

test('countsAs: only on loopback, only as the one person signed in at the command line, by the e-mail lower-cased; never by a chat\'s sign-in', () => {
  assert.equal(countsAs('Owen@Bluefin.example', true, [cli('owen@bluefin.example'), chat('slack:U0SAM', 'sam@bluefin.example')], T0), 'owen@bluefin.example');
  assert.equal(countsAs('owen@bluefin.example', false, [cli('owen@bluefin.example')], T0), undefined, 'behind a gateway');
  assert.equal(countsAs('owen@bluefin.example', true, [cli('owen@bluefin.example'), cli('sam@bluefin.example')], T0), undefined, 'two signed the node in');
  assert.equal(countsAs('owen@bluefin.example', true, [cli('owen@bluefin.example', T0 - 1)], T0), undefined, 'ended');
  assert.equal(countsAs('mira@bluefin.example', true, [chat('slack:U0MIRA', 'mira@bluefin.example')], T0), undefined, 'a chat\'s sign-in');
  assert.equal(countsAs('sam@bluefin.example', true, [cli('owen@bluefin.example')], T0), undefined, 'somebody else');
  assert.equal(countsAs('owen@bluefin.example', true, [cli('owen@bluefin.example'), cli('owen@bluefin.example', T0 + HOUR), cli('sam@bluefin.example', T0 - 1)], T0), 'owen@bluefin.example', 'one person, an ended sign-in of another');
});

test('withEndpointPerson: the one command-line signer\'s sign-in also for `mcp:<e-mail>`, on loopback; nothing else added', () => {
  const own = [{ person: 'owen@bluefin.example', groups: ['staff'] }, { person: 'slack:U0SAM', groups: ['staff'] }];
  assert.deepEqual(withEndpointPerson(own, [cli('owen@bluefin.example'), chat('slack:U0SAM', 'sam@bluefin.example')], true, T0), [...own, { person: 'mcp:owen@bluefin.example', groups: ['staff'] }]);
  assert.deepEqual(withEndpointPerson(own, [cli('owen@bluefin.example')], false, T0), own);
  assert.deepEqual(withEndpointPerson(own, [cli('owen@bluefin.example'), cli('sam@bluefin.example')], true, T0), own);
  assert.deepEqual(withEndpointPerson(own, [chat('slack:U0SAM', 'sam@bluefin.example')], true, T0), own, 'no command-line signer: Sam\'s chat sign-in gives no `mcp:` person');
});

test('commandLineHelps: on loopback where no command-line sign-in is in force (a chat\'s does not count); never behind a gateway', () => {
  assert.equal(commandLineHelps(true, [cli('owen@bluefin.example', T0 - 1), chat('slack:U0SAM', 'sam@bluefin.example')], T0), true);
  assert.equal(commandLineHelps(true, [], T0), true);
  assert.equal(commandLineHelps(false, [], T0), false);
  assert.equal(commandLineHelps(true, [cli('sam@bluefin.example')], T0), false, 'a command-line sign-in is in force: signing in would not make Owen count');
});

test('endpointGroups: outside a request\'s decision it names no group for anybody', () => {
  assert.deepEqual([...endpointGroups.groups('mcp:nora@bluefin.example')], []);
});
