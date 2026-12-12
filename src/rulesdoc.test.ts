// The pages' examples stay true (OpenSpec `session-authority` 4.8, `shared-tools` 4.5).
//
// Every rule docs/rules.md, docs/memory.md and docs/runtime-config.md give after `allow` or `revoke` — in a code block
// or a code span, typed as `/aven allow …`, `/allow …`, `aven allow …` or bare — is read by the parser the commands use
// (rulescommands.ts `ruleOf`), a chat mention (`@Mira`) first turned into the person it names, as the chat's router
// does; then each command runs, in the order the pages give them, on the scratch installation the examples assume —
// through the chat's half (`chatRules`) for a chat command, the command line's (`answerRules`, by `cli`) otherwise —
// and must be kept, as must the answer and the `rules` listing rules.md shows. A line that no longer parses, or a
// command the node refuses, fails the test with the line. rules.md's *Who* and *What* tables give forms the parser
// takes, a row for every kind of thing; docs/security.md's table of what a refused call reads names every reason the
// code gives one (remotecall.ts, turn.ts `refusalText`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority, type Authority } from './authority.js';
import { answerRules, chatRules, ruleOf, rulesThing, withPeople, type RulesAnswer } from './chat/core/rulescommands.js';
import type { ProjectsRegistry } from './projects.js';
import { NOT_A_MEMBER, NOT_ALLOWED, NOT_APPROVED, NO_ANSWER, OUTCOME_UNKNOWN, TOO_LARGE, notSignedIn, signInEnded } from './remotecall.js';
import { KINDS } from './rules.js';
import { CLI_PERSON, personOf, rulesAtBoot, type NodeSettings } from './ruletable.js';
import { Store } from './state.js';
import { refusalText } from './turn.js';

const page = (name: string): string => readFileSync(new URL(`../docs/${name}`, import.meta.url), 'utf8');
/** The pages that give a rule to write or revoke. */
const PAGES = ['rules.md', 'memory.md', 'runtime-config.md', 'agent-messaging.md'];
const NOW = Date.UTC(2026, 11, 10, 14, 0);
const MIN = 60_000;
const TZ = 'UTC';

/** The texts of a page's code, in the page's order: each line of a fenced block (indented in a list item too), each inline span outside the blocks. */
export function codeTexts(md: string): string[] {
  const out: string[] = [];
  for (const m of md.matchAll(/```[^\n]*\n([\s\S]*?)```|`([^`\n]+)`/g)) out.push(...(m[1] !== undefined ? m[1].split('\n') : [m[2]!]));
  return out.map((t) => t.trim()).filter(Boolean);
}

/** The fenced blocks of a page, each whole, its lines unindented. */
const fences = (md: string): string[] => [...md.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]!.split('\n').map((l) => l.trim()).join('\n').trim());

/**
 * A command that writes or takes out a rule, with the rule's text and where it is typed (`/aven …` or `/…` in the
 * chat, else the command line); a usage line (`<who> …`, `allow …`) is not an example.
 */
export function ruleCommand(text: string): { verb: 'allow' | 'revoke'; rule: string; chat: boolean } | undefined {
  const m = /^(\/aven\s+|aven\s+|orch\s+|\/)?(allow|revoke)\s+(.+)$/.exec(text);
  if (!m || /[<…]/.test(m[3]!)) return undefined;
  return { verb: m[2] as 'allow' | 'revoke', rule: m[3]!, chat: m[1]?.startsWith('/') === true };
}

/** `@Mira` as Slack sends it: `<@U0MIRA>`. */
const asSent = (rule: string): string => rule.replace(/@([A-Z][a-z]+)\b/g, (_m, name: string) => `<@U0${name.toUpperCase()}>`);
/** Then the person in the caller's own (home) workspace. */
const asTyped = (rule: string): string => withPeople(asSent(rule), (id) => personOf('slack', undefined, id, undefined));

/** Every rule command the pages give, in their order. */
const documented = (): { page: string; line: string; verb: 'allow' | 'revoke'; rule: string; chat: boolean }[] =>
  PAGES.flatMap((name) =>
    codeTexts(page(name)).flatMap((line) => {
      const c = ruleCommand(line);
      return c ? [{ page: name, line, ...c }] : [];
    }),
  );

test('codeTexts and ruleCommand: fenced lines and spans in the page\'s order; usage lines and `/aven users allow` are no rule', () => {
  const md = 'Run `/aven allow @Mira call tool:sources` or\n```\naven revoke slack:* write project:shop\n```\nnot `/aven users allow @Sam`, `allow <who> <verb> <what>`, `/allow …` or `allow`.';
  const found = codeTexts(md).map(ruleCommand).filter((c) => c !== undefined);
  assert.deepEqual(found, [
    { verb: 'allow', rule: '@Mira call tool:sources', chat: true },
    { verb: 'revoke', rule: 'slack:* write project:shop', chat: false },
  ]);
  assert.equal(asTyped('@Mira call tool:sources'), 'slack:U0MIRA call tool:sources');
  assert.deepEqual(fences('a\n   ```\n   one\n   two\n   ```\n'), ['one\ntwo']);
});

test('the pages: every rule after `allow` or `revoke` parses as the commands read it', () => {
  const commands = documented();
  assert.ok(commands.filter((c) => c.page === 'rules.md').length >= 8, `docs/rules.md gives ${commands.length} rules: fewer than its examples`);
  assert.ok(commands.some((c) => c.verb === 'revoke'), 'a revoke among them');
  for (const c of commands) {
    const r = ruleOf(c.verb, asTyped(c.rule), NOW, TZ, '/aven');
    assert.ok(!('error' in r), `docs/${c.page}: \`${c.line}\` does not parse: ${'error' in r ? r.error : ''}`);
  }
});

test('docs/rules.md: each form the *Who* and *What* tables give parses as one, and every kind of thing has a row, another node\'s whole node too', () => {
  const md = page('rules.md');
  /** The code spans of a table's first column, under the heading. */
  const firstColumn = (heading: string): string[] => {
    const at = md.indexOf(`\n${heading}\n`);
    assert.ok(at >= 0, heading);
    const table = /\n(\|[^\n]*\n)+/.exec(md.slice(at))![0];
    return [...table.matchAll(/^\| ([^|]*) \|/gm)].flatMap((m) => [...m[1]!.matchAll(/`([^`]+)`/g)].map((s) => s[1]!));
  };
  const whos = firstColumn('### Who');
  assert.ok(whos.length >= 12, whos.join(' '));
  for (const w of whos) assert.ok(!('error' in ruleOf('allow', `${w} see node`, NOW, TZ, '/aven')), `\`${w}\` is no who`);
  const whats = firstColumn('### What');
  for (const t of whats) assert.ok(!('error' in rulesThing(t, undefined, '/aven')), `\`${t}\` is no thing`);
  for (const kind of KINDS) assert.ok(whats.some((t) => t === kind || t.startsWith(`${kind}:`)), `no row of \`${kind}\``);
  assert.ok(whats.some((t) => /^node:[a-z]/.test(t)), 'no row of another node as a whole');
});

// ── the scratch installation the examples assume ──────────────────────────────────────────────────────────────
// `server`: a Slack home workspace open to everyone, Owen its named operator; `shop` with a `sources` block, an `mcp`
// entry `tracker` and the node's tool `monitoring` plugged in; `ops` plugging in caldora's memory; Sam's conversation
// in shop; shop's routine r1, not run yet; the node holds Bluefin.

const SAM_THREAD = 'thread:1733832000.1234';
const SETTINGS: NodeSettings = {
  installation: 'server',
  surfaces: [{ name: 'slack', home: 'T0BLUEFIN' }],
  operatorControls: true,
  contexts: [{ org: 'bluefin', operators: 'aven-operators', since: 0 }],
};
const REGISTRY: ProjectsRegistry = {
  projects: [
    { slug: 'shop', repos: ['Bluefin/shop'], sources: { mail: {} } as never, mcp: [{ name: 'tracker', url: 'https://tracker.example/mcp' }], tools: ['monitoring'] },
    { slug: 'ops', repos: ['Bluefin/ops'], tools: ['memory-caldora'] },
    { slug: 'caldora', repos: ['Bluefin/caldora'] },
  ],
  tools: [{ name: 'monitoring', url: 'https://grafana.example/mcp', risky: false }],
};
const STATE = {
  projects: {},
  operators: [{ user: 'U0OWEN', by: 'U0OWEN', at: '2026-12-01T10:00:00.000Z' }],
  chats: { [SAM_THREAD]: { threadTs: SAM_THREAD, slug: 'shop', owner: 'slack:U0SAM', updatedAt: '2026-12-10T13:00:00.000Z' } },
  routines: {
    r1: { id: 'r1', slug: 'shop', channel: 'C0SHOP', cron: '0 9 * * 1-5', tz: TZ, spec: 'weekdays 9:00', prompt: 'the morning digest', enabled: true, createdBy: 'U0OWEN', createdAt: '2026-12-01T10:00:00.000Z' },
  },
};

function scratch(clock: { now: number }): Authority {
  const dir = mkdtempSync(join(tmpdir(), 'aven-rulesdoc-'));
  writeFileSync(join(dir, 'state.json'), JSON.stringify(STATE));
  const store = new Store(join(dir, 'state.json'));
  const rules = rulesAtBoot(true, store, SETTINGS, { AVEN_DIR: dir });
  assert.ok(rules);
  return createAuthority({
    settings: SETTINGS, registry: () => REGISTRY, state: store, journal: rules.journal, record: rules.record, clock: () => clock.now, tz: TZ,
    organisations: { holds: (o) => o === 'bluefin', member: () => false, validSignIns: () => [], projectOrg: () => '' },
  });
}

/** A documented command as typed: in the chat by Owen (`/aven …`), on the command line by `cli` (`aven …`). */
function run(authority: Authority, clock: { now: number }, c: { verb: 'allow' | 'revoke' | 'rules'; rule: string; chat: boolean }): RulesAnswer {
  return c.chat
    ? chatRules(c.verb, asSent(c.rule), { user: 'U0OWEN', home: 'T0BLUEFIN' }, { authority, surface: 'slack', clock: () => clock.now }, { tz: TZ, cmd: '/aven' })
    : answerRules(c.verb, c.rule, { person: CLI_PERSON }, 'cli', { authority, tz: TZ, cmd: 'aven', clock: () => clock.now });
}

test('the pages: each documented command runs as written on the installation the examples assume, and is kept', () => {
  const clock = { now: NOW };
  const authority = scratch(clock);
  const commands = documented();
  for (const c of commands) {
    const a = run(authority, clock, c);
    assert.ok(a.ok && /^(Kept|Revoked):/.test(a.text), `docs/${c.page}: \`${c.line}\` is refused: ${a.text}`);
  }
});

test('docs/rules.md: the answer to a mention and the part of `rules` the page shows are what the node answers', () => {
  const md = page('rules.md');
  const blocks = fences(md);
  const clock = { now: NOW - 5 * MIN };
  const authority = scratch(clock);
  // the session's rule of the listing, written at 13:55; the rest at 14:00
  assert.ok(run(authority, clock, { verb: 'allow', rule: `session:${SAM_THREAD} call tool:sources for 30m`, chat: true }).ok);
  clock.now = NOW;
  const kept = blocks.find((b) => b.startsWith('Kept:'));
  assert.ok(kept, 'the answer the page shows');
  const answer = run(authority, clock, { verb: 'allow', rule: `@Mira approve session:${SAM_THREAD} for 2h`, chat: true });
  assert.equal(answer.text.replace(/<@U0([A-Z])([A-Z]+)>/g, (_m, a: string, b: string) => `@${a}${b.toLowerCase()}`), kept);
  const listing = blocks.find((b) => b.startsWith('What the sessions in it may do:'));
  assert.ok(listing, 'the part of `rules` the page shows');
  const rules = run(authority, clock, { verb: 'rules', rule: 'project:shop', chat: true });
  assert.ok(rules.ok, rules.text);
  const shown = rules.text.split('\n');
  for (const line of listing.split('\n')) assert.ok(shown.includes(line), `\`rules project:shop\` shows no line \`${line}\`:\n${rules.text}`);
});

test('docs/security.md: the table of what a refused call reads names every reason the code gives', () => {
  const md = page('security.md');
  const table = md.slice(md.indexOf('**What a refused call reads.**'), md.indexOf('**A project\'s memory**'));
  // the second cell of each row but the head's
  const cells = [...table.matchAll(/^\|[^|]*\| (`.*) \|$/gm)].map((m) => m[1]!);
  const plain = (s: string): string => s.replace(/`/g, '');
  const reasons = [
    refusalText('tool:notes is not plugged into project:shop').split(':')[0]!,
    NOT_APPROVED, NOT_ALLOWED, NOT_A_MEMBER, NO_ANSWER, TOO_LARGE, OUTCOME_UNKNOWN,
    plain(signInEnded('<org>')),
    plain(notSignedIn('<owner>', '<org>', 'chat')).split(':')[0]!,
  ];
  for (const r of reasons) assert.ok(cells.some((c) => c.startsWith(`\`${r}\``)), `docs/security.md names no refusal \`${r}\`: ${cells.join(' / ')}`);
  assert.equal(cells.length, reasons.length, 'one row per reason');
});

test('docs/hub.md: the table of what a call that brings no result reads names every reason the code gives, the sign-in hints in full', () => {
  const md = page('hub.md');
  const table = md.slice(md.indexOf('**What a call that brings no result reads.**'), md.indexOf('## Removing an installation'));
  const plain = (s: string): string => s.replace(/`/g, '').trim();
  const cells = [...table.matchAll(/^\| (`.*?`) \| /gm)].map((m) => plain(m[1]!));
  const reasons = [
    refusalText('tool:notes is not plugged into project:shop').split(':')[0]!,
    NOT_APPROVED, NOT_ALLOWED, NOT_A_MEMBER, NO_ANSWER, TOO_LARGE, OUTCOME_UNKNOWN,
    plain(signInEnded('<org>')),
    plain(notSignedIn('<owner>', '<org>', 'chat')),
    plain(notSignedIn('mcp:<e-mail>', '<org>', 'command line')),
  ];
  assert.deepEqual([...cells].sort(), [...reasons].sort());
});
