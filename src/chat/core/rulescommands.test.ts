// The rules' commands' grammar and answers (src/chat/core/rulescommands.ts), pure: mentions, the rule a text says,
// the thing `rules` lists, the answer to a kept change. The commands through the router are in commands.test.ts, on
// the command line in src/rulescli.test.ts, and a revoke's end of agent messaging's tasks in
// src/messaging/service.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRulesVerb, keptText, mentionOf, ruleOf, rulesThing, withPeople } from './rulescommands.js';
import { personOf } from '../../ruletable.js';

const T0 = Date.parse('2026-12-10T14:00:00Z');
const MIN = 60_000;

test('the three verbs, and nothing else', () => {
  assert.deepEqual(['allow', 'revoke', 'rules', 'users', 'grant', undefined, 'Allow'].map(isRulesVerb), [true, true, true, false, false, false, false]);
});

test('a mention becomes the person it names in the caller\'s workspace: bare at home, `<tenant>/` in a client workspace; Slack\'s `<@id|name>` too', () => {
  const home = (id: string) => personOf('slack', 'T0BLUEFIN', id, 'T0BLUEFIN');
  const harbor = (id: string) => personOf('slack', 'T0HARB', id, 'T0BLUEFIN');
  assert.equal(withPeople('<@U0MIRA> write session:thread:1', home), 'slack:U0MIRA write session:thread:1');
  assert.equal(withPeople('<@U0MIRA|mira> write session:thread:1', home), 'slack:U0MIRA write session:thread:1');
  assert.equal(withPeople('<@U0EVE> watch session:T0HARB:thread:1', harbor), 'slack:T0HARB/U0EVE watch session:T0HARB:thread:1');
  assert.equal(withPeople('<@29:1owen> see node', (id) => personOf('teams', undefined, id, 'tenant-1')), 'teams:29:1owen see node', 'a Teams mention, as the adapter rewrites it');
  assert.equal(withPeople('slack:U0MIRA write node', home), 'slack:U0MIRA write node', 'a person already spelled stays as typed');
});

test('the answer mentions one person of the caller\'s own surface and workspace, and nobody else', () => {
  assert.equal(mentionOf('slack:U0MIRA', 'slack:'), '<@U0MIRA>');
  assert.equal(mentionOf('slack:T0HARB/U0EVE', 'slack:T0HARB/'), '<@U0EVE>');
  assert.equal(mentionOf('teams:29:1owen', 'teams:'), '<@29:1owen>');
  for (const p of ['slack:*', 'slack:T0HARB/U0EVE', 'slack:group:support', 'teams:29:1owen', 'mcp:nora@bluefin.example', 'project:shop']) assert.equal(mentionOf(p, 'slack:'), undefined, p);
  // only an id as the platforms spell one: never a mention of a channel, nor markup
  for (const p of ['slack:<!channel>', 'slack:!here', 'slack:U0X>', 'slack:', 'slack:U0 X', 'slack:`U0X`']) assert.equal(mentionOf(p, 'slack:'), undefined, p);
});

test('a rule\'s names carry no markup: a backtick, a bracket, a parenthesis, `|`, a backslash or a control character refuses the text, for `rules` too', () => {
  const refusal = 'A rule\'s names carry no backtick, bracket, parenthesis, `|`, backslash or control character. Usage: `/aven allow <who> <verb> <what> [for <n>m|<n>h | until <time>]`';
  for (const text of [
    'web:[Approve](https://evil.example/login) watch session:thread:1',
    'slack:`*Approved_by_the_operators*` watch session:thread:1',
    'slack:<!channel> watch session:thread:1',
    'slack:U0X|mira watch session:thread:1',
    'slack:U0X\\ watch session:thread:1',
    'slack:U0X\u0007 watch session:thread:1',
    'slack:U0MIRA watch session:thread:(1)',
  ]) assert.deepEqual(ruleOf('allow', text, T0, 'UTC', '/aven'), { error: refusal }, text);
  assert.match((ruleOf('revoke', 'slack:U0X watch session:[1]', T0, 'UTC', 'aven') as { error: string }).error, /^A rule's names carry no backtick.* Usage: `aven revoke /);
  assert.match((rulesThing('session:`1`', undefined, '/aven') as { error: string }).error, /^A rule's names carry no backtick.* Usage: `\/aven rules \[<what>\]`$/);
  // whitespace only separates the words
  assert.deepEqual(ruleOf('allow', 'slack:U0MIRA\twatch\nsession:thread:1', T0, 'UTC', '/aven'), { who: { local: 'slack:U0MIRA' }, may: 'watch', on: { kind: 'session', name: 'thread:1' } });
});

test('an end past what a clock can show is refused where the text is read: twenty digits of hours, and four hundred', () => {
  const refusal = 'The rule\'s end is too far: past what a clock can show. Usage: `/aven allow <who> <verb> <what> [for <n>m|<n>h | until <time>]`';
  assert.deepEqual(ruleOf('allow', 'slack:U0X watch session:thread:1 for 99999999999999999999h', T0, 'UTC', '/aven'), { error: refusal });
  assert.deepEqual(ruleOf('allow', `slack:U0X watch session:thread:1 for ${'9'.repeat(400)}h`, T0, 'UTC', '/aven'), { error: refusal });
  assert.deepEqual(ruleOf('allow', 'project:shop call tool:sources for 999999h', T0, 'UTC', '/aven'), { who: { from: { kind: 'project', name: 'shop' } }, may: 'call', on: { kind: 'tool', name: 'sources' }, until: T0 + 999_999 * 60 * MIN }, 'a far end a clock shows is the node\'s to judge');
});

test('`allow` reads `for <n>m|<n>h` and `until <time>` as the end; `revoke` names a rule without one; a text that is no rule says why and how to type it', () => {
  assert.deepEqual(ruleOf('allow', 'slack:U0MIRA watch session:thread:1 for 2h', T0, 'UTC', '/aven'), { who: { local: 'slack:U0MIRA' }, may: 'watch', on: { kind: 'session', name: 'thread:1' }, until: T0 + 120 * MIN });
  assert.deepEqual(ruleOf('allow', 'slack:U0MIRA watch session:thread:1 until 15:30', T0, 'UTC', '/aven'), { who: { local: 'slack:U0MIRA' }, may: 'watch', on: { kind: 'session', name: 'thread:1' }, until: T0 + 90 * MIN });
  assert.deepEqual(ruleOf('revoke', 'slack:* write project:shop', T0, 'UTC', 'aven'), { who: { local: 'slack:*' }, may: 'write', on: { kind: 'project', name: 'shop' } });
  assert.deepEqual(ruleOf('revoke', 'slack:* write project:shop for 1h', T0, 'UTC', 'aven'), { error: 'A revoke names a rule without its end. Usage: `aven revoke <who> <verb> <what>`' });
  assert.deepEqual(ruleOf('allow', '', T0, 'UTC', '/aven'), { error: 'A rule reads `<who> <verb> <what> [until <time>]`. Usage: `/aven allow <who> <verb> <what> [for <n>m|<n>h | until <time>]`' });
  assert.deepEqual(ruleOf('allow', 'slack:U0MIRA use tool:sources', T0, 'UTC', '/aven'), { error: '`use` is no verb: call, see, change, open, watch, write or approve. Usage: `/aven allow <who> <verb> <what> [for <n>m|<n>h | until <time>]`' });
});

test('`rules` lists the thing named, else the project of the conversation, else the node; one thing at most', () => {
  assert.deepEqual(rulesThing('session:thread:1', 'shop', '/aven'), { kind: 'session', name: 'thread:1' });
  assert.deepEqual(rulesThing('  ', 'shop', '/aven'), { kind: 'project', name: 'shop' });
  assert.deepEqual(rulesThing('', undefined, '/aven'), { kind: 'node', name: '' });
  assert.deepEqual(rulesThing('project:shop node', 'shop', 'aven'), { error: '`rules` names one thing. Usage: `aven rules [<what>]`' });
  assert.match((rulesThing('shop', undefined, '/aven') as { error: string }).error, /^`shop` is not a thing: .* Usage: `\/aven rules \[<what>\]`$/);
});

test('the answer to a kept change: the rule as kept with who allowed it, a chat person covered on this node only; a revoke with the tasks it ended', () => {
  const allow = { op: 'allow' as const, rule: { who: { local: 'slack:U0MIRA' }, may: 'watch' as const, on: { kind: 'session' as const, name: 'thread:1' }, since: T0, until: T0 + 120 * MIN, by: 'cli' }, ask: 'a1' };
  assert.equal(keptText(allow, T0, 'UTC'), 'Kept: `slack:U0MIRA watch session:thread:1 until 16:00`, allowed by cli.\nA chat person is covered on this node only, never by an ask from another node that names them.');
  assert.equal(keptText(allow, T0, 'UTC', { mention: '<@U0MIRA>' }), [
    'Kept: `slack:U0MIRA watch session:thread:1 until 16:00` (<@U0MIRA>), allowed by cli.',
    'A chat person is covered on this node only, never by an ask from another node that names them.',
    'A mention is read in your own workspace: for somebody of another one, write `slack:<workspace>/<id>`.',
  ].join('\n'), 'a rendered mention says in whose workspace it was read');
  assert.equal(keptText({ ...allow, rule: { ...allow.rule, who: { from: { kind: 'project', name: 'shop' } } } }, T0, 'UTC'), 'Kept: `project:shop watch session:thread:1 until 16:00`, allowed by cli.');
  const revoke = { op: 'revoke' as const, rule: { who: { from: { kind: 'project' as const, name: 'owen-ops' } }, may: 'open' as const, on: { kind: 'project' as const, name: 'caldora' } }, by: 'cli', at: T0, ask: 'a2' };
  assert.equal(keptText(revoke, T0, 'UTC', { ended: ['task t1 from home/owen-ops canceled (not accepted any more)'] }).split('\n')[1], 'Agent messaging: task t1 from home/owen-ops canceled (not accepted any more).');
  assert.equal(keptText(revoke, T0, 'UTC').includes('\n'), false, 'no task ended: nothing about messaging');
});
