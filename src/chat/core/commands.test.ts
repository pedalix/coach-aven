// `/aven allow|revoke|rules` through the REAL core router (OpenSpec `session-authority`, tasks 4.3 and 4.4): a scratch
// installation `laptop` holding `shop` and `caldora`, with the node's authority as the composition root builds it
// with RULES=1 (`rulesAtBoot` + `createAuthority`), a recording chat driver and a stub engine — no Slack, no sandbox.
// Each scenario of the rules spec's *Writing a rule is a change of its thing*, *A rule for one session ends within four
// hours* and *Only the calls the bot sees are checked per session* runs as a test of its name, typed as a person types
// it. Every answer, a refusal included, is a private reply to the person who typed the command: the driver records any
// other call, and each test asserts there was none.
//
// Without the authority (RULES unset) the three verbs are what they are today: an unknown verb's road, a question to
// the agent — or the drive gate's denial for somebody who may not drive —, and no journal or record file appears.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority, type Authority } from '../../authority.js';
import { createChange, reachedText, type ConfigAsk, type RemoteChanges } from '../../changeconfig.js';
import type { ConfigJson } from '../../changes.js';
import { createChannels } from '../../channels.js';
import type { Config } from '../../config.js';
import { configText, createConfigStore } from '../../confighistory.js';
import { configFingerprint } from '../../inventory.js';
import { historyPath } from '../../paths.js';
import type { Pollers } from '../../pollers.js';
import { loadProjects, type ProjectsRegistry } from '../../projects.js';
import type { RecordLine } from '../../record.js';
import { parseRule, type Thing } from '../../rules.js';
import { rulesAtBoot, type NodeSettings } from '../../ruletable.js';
import { Store, type ChangeProposal } from '../../state.js';
import type { TurnEngine } from '../../turn.js';
import type { ChatDriver } from '../driver.js';
import type { ChatDriverName } from '../drivers.js';
import type { MessageView } from '../views.js';
import { PROPOSED, type ChangesChat } from './changecommands.js';
import { createCommands } from './commands.js';
import { testOrg } from '../../fixtures/org/orgs.js';
import type { OrgChat } from '../../org/chat.js';

const T0 = Date.parse('2026-12-10T14:00:00Z');
const MIN = 60_000;
const HOME = 'T0BLUEFIN';
const SAM_THREAD = 'thread:1733832000.1234';
const NEXT_THREAD = 'thread:1733832000.5678'; // Sam's session next to it
const LAPTOP: NodeSettings = { installation: 'laptop', surfaces: [{ name: 'slack', home: HOME }], operatorControls: true };
const REGISTRY: ProjectsRegistry = {
  projects: [
    { slug: 'shop', repos: ['Bluefin/shop'], slackChannel: 'C0SHOP', sources: { mail: {} } as never, mcp: [{ name: 'monitoring', url: 'https://observe.example/mcp' }] },
    { slug: 'caldora', repos: ['Bluefin/caldora'], slackChannel: 'C0CALDORA' },
  ],
  // the client workspace T0HARB is served shop, on an allow-list that leaves Sam out
  workspaces: { [HOME]: ['shop', 'caldora'], T0HARB: ['shop'] },
};
const operator = (user: string) => ({ user, by: user, at: '2026-12-01T10:00:00.000Z' });
const chat = (key: string, slug: string, owner: string) => ({ threadTs: key, slug, owner, updatedAt: '2026-12-10T13:00:00.000Z' });
// Owen and Mira are the node's operators; Sam is a person of the home workspace; r1 is shop's routine.
const STATE = {
  projects: {},
  operators: [operator('U0OWEN'), operator('U0MIRA')],
  chats: { [SAM_THREAD]: chat(SAM_THREAD, 'shop', 'slack:U0SAM'), [NEXT_THREAD]: chat(NEXT_THREAD, 'shop', 'slack:U0SAM') },
  teamAccess: { T0HARB: { mode: 'allowlist', users: [], admins: ['U0EVE'] } },
  routines: {
    r1: { id: 'r1', slug: 'shop', channel: 'C0SHOP', cron: '0 9 * * 1-5', tz: 'UTC', spec: 'weekdays 9:00', prompt: 'the morning digest', enabled: true, createdBy: 'U0MIRA', createdAt: '2026-12-01T10:00:00.000Z' },
  },
};

type Who = 'U0OWEN' | 'U0MIRA' | 'U0SAM' | 'U0EVE';

/** The driver's calls besides a private reply to the caller (and reading a conversation's name): none may happen. */
function recordingDriver() {
  const replies: { to: string; text: string }[] = [];
  const others: string[] = [];
  const driver = new Proxy({} as ChatDriver, {
    get(_t, prop: string | symbol) {
      const method = String(prop);
      if (method === 'reply') {
        return async (cmd: { actor: { user: string } }, v: { kind: string; text?: string }) => void replies.push({ to: cmd.actor.user, text: v.kind === 'text' ? v.text! : JSON.stringify(v) });
      }
      if (method === 'conversationName' || method === 'openDirect') return async () => undefined;
      if (method === 'then') return undefined;
      return async () => void others.push(method);
    },
  });
  return { driver, replies, others };
}

/** `laptop` with RULES=1 (`rules: false`: without), serving its home workspace on `surface` — Slack unless said. */
function node(o: { rules?: boolean; surface?: ChatDriverName; orgs?: OrgChat } = {}) {
  const surface = o.surface ?? 'slack';
  const settings: NodeSettings = { ...LAPTOP, surfaces: [{ name: surface, home: HOME }] };
  const dir = mkdtempSync(join(tmpdir(), 'aven-rules-cmd-'));
  writeFileSync(join(dir, 'state.json'), JSON.stringify(structuredClone(STATE)));
  const store = new Store(join(dir, 'state.json'));
  const reg = { current: structuredClone(REGISTRY) };
  const clock = { now: T0 };
  const booted = o.rules === false ? undefined : rulesAtBoot(true, store, settings, { AVEN_DIR: dir });
  const authority: Authority | undefined = booted
    ? // `server` proved itself here, so a rule may name its sessions (node-login, *A name nobody proved*).
      createAuthority({ settings, registry: () => reg.current, state: store, journal: booted.journal, record: booted.record, clock: () => clock.now, tz: 'UTC', link: { nodes: () => ['server'], peer: () => false } })
    : undefined;
  const questions: string[] = [];
  const engine = {
    liveTurn: async (_d: unknown, _c: string, _m: unknown, _t: unknown, _k: string, _p: unknown, question: string) => void questions.push(question),
    runAsk: async (_k: string, _p: unknown, question: string) => (questions.push(question), 'ok'),
  } as unknown as TurnEngine;
  const cfg = { operatorControls: true, sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 1 }, projectsConfigPath: '/nonexistent/projects.config.json' } as unknown as Config;
  const commands = createCommands({
    cfg, store, reg: reg as never, engine, channels: createChannels(reg as never, () => HOME), pollers: {} as Pollers, homeTeamId: HOME,
    ...(authority ? { rules: { authority, surface, clock: () => clock.now, ...(o.orgs ? { orgs: o.orgs } : {}) } } : {}),
  });
  const d = recordingDriver();
  /** `who` types `/aven <text>` in `conv` (a project's channel by default); the private answer to them. */
  async function type(who: Who, text: string, conv = 'C0SHOP', tenant = HOME): Promise<string> {
    const before = d.replies.length;
    await commands.run({ text, conv, actor: { tenant, user: who }, ctx: {} }, d.driver);
    const mine = d.replies.slice(before);
    assert.ok(mine.every((r) => r.to === who), 'every answer goes to the person who typed the command');
    assert.deepEqual(d.others, [], 'nothing but a private reply');
    return mine.map((r) => r.text).join('\n');
  }
  const read = (path: string): string[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []);
  return {
    dir,
    clock,
    authority: authority!,
    questions,
    replies: d.replies,
    type,
    journal: () => read(join(dir, 'rules.jsonl')).map((l) => JSON.parse(l) as { op: string; rule: { by?: string; until?: number } }),
    records: (): RecordLine[] => {
      const r = join(dir, 'record');
      return existsSync(r) ? readdirSync(r).sort().flatMap((f) => read(join(r, f)).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
  };
}

const session = (name: string): Thing => ({ kind: 'session', name });
const sources: Thing = { kind: 'tool', name: 'sources' };
/** A person's reply in a session's own thread, as the drive gate will ask it (design D9). */
const reply = (person: string, key: string) => ({ id: `w-${person}`, from: 'laptop', person, speaker: person, act: 'write' as const, on: session(key), conversation: key });

// ── the text form and the answers (*A rule has one text form*, *The commands are the same everywhere*) ──────

test('Scenario: A person named in chat — the mention is kept as `slack:U0MIRA`, and the answer mentions Mira where Slack renders it', async () => {
  const n = node();
  const answer = await n.type('U0OWEN', 'allow <@U0MIRA|mira> write session:thread:1733832000.1234');
  assert.equal(answer, [
    'Kept: `slack:U0MIRA write session:thread:1733832000.1234` (<@U0MIRA>), allowed by slack:U0OWEN.',
    'A chat person is covered on this node only, never by an ask from another node that names them.',
    'A mention is read in your own workspace: for somebody of another one, write `slack:<workspace>/<id>`.',
  ].join('\n'));
  assert.deepEqual(n.journal().map((l) => [l.op, l.rule]), [['allow', { who: { local: 'slack:U0MIRA' }, may: 'write', on: session(SAM_THREAD), since: T0, by: 'slack:U0OWEN' }]]);
});

test('a mention in a channel shared with a client workspace is read in the caller\'s own: `<@U0EVE>` keeps `slack:U0EVE`, which covers nobody of `T0HARB`, and the answer says how she is written', async () => {
  const n = node();
  const eve = { id: 'w-eve', from: 'laptop', person: 'slack:T0HARB/U0EVE', act: 'watch' as const, on: session(SAM_THREAD) };
  const answer = await n.type('U0OWEN', 'allow <@U0EVE> watch session:thread:1733832000.1234 for 1h');
  assert.match(answer, /^Kept: `slack:U0EVE watch session:thread:1733832000\.1234 until 15:00` \(<@U0EVE>\), allowed by slack:U0OWEN\.\n/);
  assert.match(answer, /\nA mention is read in your own workspace: for somebody of another one, write `slack:<workspace>\/<id>`\.$/);
  assert.equal(n.authority.decide(eve, 'chat').ok, false, 'fails closed: Eve asks as `slack:T0HARB/U0EVE`');
  assert.equal(
    await n.type('U0OWEN', 'allow slack:T0HARB/U0EVE watch session:thread:1733832000.1234 for 1h'),
    'Kept: `slack:T0HARB/U0EVE watch session:thread:1733832000.1234 until 15:00`, allowed by slack:U0OWEN.\nA chat person is covered on this node only, never by an ask from another node that names them.',
    'written out, she is no person of the caller\'s workspace: no mention rendered',
  );
  assert.equal(n.authority.decide(eve, 'chat').ok, true);
});

test('Scenario: The answer says whom the rule covers — `for 2h` at 14:00 is kept until 16:00, and a chat person is covered on this node only', async () => {
  const n = node();
  const answer = await n.type('U0OWEN', 'allow <@U0MIRA> watch session:thread:1733832000.1234 for 2h');
  assert.match(answer, /^Kept: `slack:U0MIRA watch session:thread:1733832000\.1234 until 16:00` \(<@U0MIRA>\)/);
  assert.match(answer, /A chat person is covered on this node only/);
  assert.equal(n.journal()[0]!.rule.until, T0 + 120 * MIN);
});

test('Scenario: A word that is no verb — refused naming the seven verbs, and nothing is written: no journal, no record', async () => {
  const n = node();
  assert.equal(
    await n.type('U0OWEN', 'allow <@U0MIRA> use tool:sources'),
    '`use` is no verb: call, see, change, open, watch, write or approve. Usage: `/aven allow <who> <verb> <what> [for <n>m|<n>h | until <time>]`',
  );
  assert.match(await n.type('U0OWEN', 'revoke slack:U0MIRA write session:thread:1733832000.1234 for 1h'), /^A revoke names a rule without its end\./);
  assert.match(await n.type('U0OWEN', 'rules project:shop node'), /^`rules` names one thing\./);
  assert.equal(existsSync(join(n.dir, 'rules.jsonl')), false);
  assert.equal(existsSync(join(n.dir, 'record')), false);
});

test('a mention in a client workspace names the person there (`slack:T0HARB/<id>`), and a refusal there is the caller\'s alone', async () => {
  const n = node();
  const answer = await n.type('U0SAM', 'allow <@U0EVE> write session:thread:1733832000.1234', 'C0SHOP', 'T0HARB');
  assert.equal(answer, 'Refused: you may not change `session:thread:1733832000.1234`: only its owner, or whom a rule lets change it.');
  assert.deepEqual(n.records().map((l) => [l.person, l.act, l.on, l.answer]), [['slack:T0HARB/U0SAM', 'change', 'session:thread:1733832000.1234', 'refused']]);
});

test('Scenario: The commands are the same everywhere — `/allow`, `/revoke` and `/rules` on Teams and in the web chat go through the same router: a mention names `teams:<id>`, the web\'s people are typed out, and the answers read as on Slack', async () => {
  for (const surface of ['teams', 'web'] as const) {
    const n = node({ surface });
    const mira = surface === 'teams' ? '<@U0MIRA>' : 'web:U0MIRA';
    assert.equal(await n.type('U0OWEN', `allow ${mira} watch session:thread:1733832000.1234 for 2h`), [
      `Kept: \`${surface}:U0MIRA watch session:thread:1733832000.1234 until 16:00\` (<@U0MIRA>), allowed by ${surface}:U0OWEN.`,
      'A chat person is covered on this node only, never by an ask from another node that names them.',
      `A mention is read in your own workspace: for somebody of another one, write \`${surface}:<workspace>/<id>\`.`,
    ].join('\n'), surface);
    assert.equal(
      await n.type('U0SAM', `allow ${surface}:U0SAM call tool:orders`),
      'Refused: you may not change `tool:orders`: only its owner, or whom a rule lets change it.',
      surface,
    );
    assert.match(await n.type('U0OWEN', 'rules'), /^Rules that reach project:shop\n/, surface);
    assert.match(await n.type('U0OWEN', `revoke ${surface}:U0MIRA watch session:thread:1733832000.1234`), new RegExp(`^Revoked: \`${surface}:U0MIRA watch session:thread:1733832000\\.1234\`\\.`), surface);
    assert.deepEqual(n.journal().map((l) => [l.op, l.rule.by ?? '']), [['allow', `${surface}:U0OWEN`], ['revoke', '']], surface);
    assert.deepEqual(n.records().map((l) => [l.via, l.person, l.act, l.answer]), [
      ['chat', `${surface}:U0OWEN`, 'change', 'done'], ['chat', `${surface}:U0SAM`, 'change', 'refused'], ['chat', `${surface}:U0OWEN`, 'see', 'done'], ['chat', `${surface}:U0OWEN`, 'change', 'done'],
    ], surface);
  }
});

// ── *Writing a rule is a change of its thing* ────────────────────────────────────────────────────────────────

test('Scenario: No self-grant — Sam may not allow his own session `orders`: he does not own the tool', async () => {
  const n = node();
  assert.equal(
    await n.type('U0SAM', 'allow session:thread:1733832000.1234 call tool:orders for 1h'),
    'Refused: you may not change `tool:orders`: only its owner, or whom a rule lets change it.',
  );
  assert.deepEqual(n.journal(), []);
  assert.deepEqual(n.records().map((l) => [l.person, l.act, l.on, l.answer]), [['slack:U0SAM', 'change', 'tool:orders', 'refused']]);
});

test('Scenario: About another thing — a command asks to change the rule\'s own thing only; an ask to change Sam\'s session carrying a rule about `orders` is refused', async () => {
  const n = node();
  // Typed by the session's owner, the rule about `orders` asks to change `orders`, never his session.
  assert.match(await n.type('U0SAM', 'allow session:thread:1733832000.1234 call tool:orders for 1h'), /^Refused: you may not change `tool:orders`/);
  assert.equal(n.records()[0]!.on, 'tool:orders');
  // An ask that does carry it (no command makes one) is refused by the node, saying why.
  const rule = parseRule('session:thread:1733832000.1234 call tool:orders for 1h', T0, 'UTC');
  assert.ok(!('error' in rule));
  const r = n.authority.change({ id: 'x1', from: 'laptop', person: 'slack:U0SAM', act: 'change', on: session(SAM_THREAD), edit: { allow: rule } }, 'chat');
  assert.deepEqual(r, { ok: false, why: 'a rule is written about the thing it changes: this one is about `tool:orders`, not `session:thread:1733832000.1234`' });
  assert.deepEqual(n.journal(), []);
});

test('Scenario: A node\'s operator and somebody\'s session — after `slack:* write project:shop` is revoked Mira cannot reply in Sam\'s thread until she writes the rule, which Sam then reads under her name', async () => {
  const n = node();
  assert.match(await n.type('U0MIRA', 'revoke slack:* write project:shop'), /^Revoked: `slack:\* write project:shop`\./);
  assert.equal(n.authority.decide(reply('slack:U0MIRA', SAM_THREAD), 'chat').ok, false, 'operatorNeedsTheRuleTest');
  assert.match(await n.type('U0MIRA', 'allow <@U0MIRA> write session:thread:1733832000.1234'), /^Kept: `slack:U0MIRA write session:thread:1733832000\.1234` \(<@U0MIRA>\), allowed by slack:U0MIRA\./);
  const shown = await n.type('U0SAM', 'rules session:thread:1733832000.1234');
  assert.match(shown, /^Rules that reach session:thread:1733832000\.1234\nOwner: slack:U0SAM\n/);
  assert.match(shown, /• slack:U0MIRA write session:thread:1733832000\.1234 — allowed by slack:U0MIRA, 2026-12-10 14:00/);
  const v = n.authority.decide(reply('slack:U0MIRA', SAM_THREAD), 'chat');
  assert.ok(v.ok && typeof v.by !== 'string' && v.by.by === 'slack:U0MIRA', 'operatorWritesTheRuleTest: her next reply is taken');
});

test('Scenario: A node\'s operator from another node — an ask from `server` that says Mira allows somebody to approve for Sam\'s session is refused; the chat\'s ask is always this node\'s', async () => {
  const n = node();
  const rule = parseRule('slack:U0EVE approve session:thread:1733832000.1234', T0, 'UTC');
  assert.ok(!('error' in rule));
  const far = n.authority.change({ id: 'x2', from: 'server', person: 'slack:U0MIRA', act: 'change', on: session(SAM_THREAD), edit: { allow: rule } }, 'link');
  assert.equal(far.ok, false, 'localIsLocalTest: from there she is nobody special');
  assert.deepEqual(n.journal(), []);
  assert.match(await n.type('U0MIRA', 'allow slack:U0EVE approve session:thread:1733832000.1234'), /^Kept: /);
  assert.deepEqual(n.records().map((l) => [l.via, l.from, l.person, l.answer]), [['link', 'server', 'slack:U0MIRA', 'refused'], ['chat', 'laptop', 'slack:U0MIRA', 'done']]);
});

test('Scenario: An organisation the node does not hold — a rule naming Kestrel, about its context or for the sessions in it, is refused saying so, and nothing is written', async () => {
  const n = node();
  for (const rule of ['kestrel:group:operators see project:caldora', 'slack:U0SAM see context:kestrel', 'context:kestrel call tool:sources']) {
    assert.equal(await n.type('U0OWEN', `allow ${rule}`), 'Refused: this node holds no organisation `kestrel`.', rule);
  }
  assert.deepEqual(n.journal(), []);
  assert.deepEqual(n.records().map((l) => l.answer), ['refused', 'refused', 'refused']);
});

test('a revoke names a rule in the table: one that is not is refused saying so, and nothing is written but the refusal\'s record line', async () => {
  const n = node();
  assert.equal(
    await n.type('U0OWEN', 'revoke slack:U0EVE watch session:thread:1733832000.1234'),
    'Refused: no rule `slack:U0EVE watch session:thread:1733832000.1234` is in the table.',
  );
  assert.deepEqual(n.journal(), []);
  assert.deepEqual(n.records().map((l) => [l.person, l.act, l.on, l.answer]), [['slack:U0OWEN', 'change', `session:${SAM_THREAD}`, 'refused']]);
});

// ── *A rule for one session ends within four hours* ──────────────────────────────────────────────────────────

test('Scenario: Too long — a session of Sam\'s allowed `sources` for 6 hours is refused, naming the 4-hour limit', async () => {
  const n = node();
  assert.equal(await n.type('U0OWEN', 'allow session:thread:1733832000.1234 call tool:sources for 6h'), 'Refused: a rule for one session ends within 4 hours.');
  assert.deepEqual(n.journal(), []);
});

test('Scenario: Thirty minutes — written without an end, the session may call `sources` for 30 minutes, the one next to it may not, and after 30 minutes neither may', async () => {
  const n = node();
  await n.type('U0MIRA', 'revoke project:shop call tool:sources'); // so only the rule for the one session can let it
  assert.match(await n.type('U0OWEN', 'allow session:thread:1733832000.1234 call tool:sources'), /^Kept: `session:thread:1733832000\.1234 call tool:sources until 14:30`, allowed by slack:U0OWEN\.$/);
  const call = (key: string) => n.authority.sessionCall({ id: `c-${key}-${n.clock.now}`, session: key, tool: sources, speaker: 'slack:U0SAM' }).ok;
  assert.equal(call(SAM_THREAD), true, 'grantTest');
  assert.equal(call(NEXT_THREAD), false);
  n.clock.now = T0 + 30 * MIN;
  assert.equal(call(SAM_THREAD), false, 'grantEndsTest');
  assert.equal(call(NEXT_THREAD), false);
});

test('Scenario: A routine\'s rule without an end — Mira allows the routine\'s session `sources`, and it may call it until the rule is revoked', async () => {
  const n = node();
  await n.type('U0MIRA', 'revoke project:shop call tool:sources');
  assert.equal(await n.type('U0MIRA', 'allow session:cron:r1:shop call tool:sources'), 'Kept: `session:cron:r1:shop call tool:sources`, allowed by slack:U0MIRA.');
  n.clock.now = T0 + 24 * 60 * MIN;
  assert.equal(n.authority.sessionCall({ id: 'c1', session: 'cron:r1:shop', tool: sources }).ok, true, 'routineTest: with no speaker, by the written rule');
  assert.match(await n.type('U0MIRA', 'revoke session:cron:r1:shop call tool:sources'), /^Revoked: /);
  assert.equal(n.authority.sessionCall({ id: 'c2', session: 'cron:r1:shop', tool: sources }).ok, false);
});

test('Scenario: Another node\'s routine — `session:server/cron:r1:shop` written without an end lasts 30 minutes, and `for 6h` is refused naming the 4-hour limit', async () => {
  const n = node();
  assert.equal(await n.type('U0OWEN', 'allow session:server/cron:r1:shop call tool:sources for 6h'), 'Refused: a rule for one session ends within 4 hours.');
  assert.equal(await n.type('U0OWEN', 'allow session:server/cron:r1:shop call tool:sources'), 'Kept: `session:server/cron:r1:shop call tool:sources until 14:30`, allowed by slack:U0OWEN.');
  assert.deepEqual(n.journal().map((l) => l.rule.until), [T0 + 30 * MIN], 'endlessRuleOnlyForOwnRoutineTest');
});

// ── *Only the calls the bot sees are checked per session* ────────────────────────────────────────────────────

test('Scenario: A served tool — `sources`, served by the bot, takes a revoke; the session\'s next call is then checked, refused and recorded', async () => {
  const n = node();
  assert.match(await n.type('U0MIRA', 'revoke project:shop call tool:sources'), /^Revoked: `project:shop call tool:sources`\./);
  assert.deepEqual(n.authority.sessionCall({ id: 'c1', session: SAM_THREAD, tool: sources, speaker: 'slack:U0SAM' }), { ok: false, why: "no rule lets this session call `tool:sources`. One of this node's operators can allow it: `allow project:shop call tool:sources` lets every session of `shop` call it" });
  const line = n.records().at(-1)!;
  assert.deepEqual([line.via, line.session, line.person, line.act, line.on, line.answer], ['session', SAM_THREAD, 'slack:U0SAM', 'call', 'tool:sources', 'refused']);
});

test('Scenario: A tool the sandbox calls directly — revoking `monitoring`, an MCP entry, is refused: only taking the entry out of the project narrows it', async () => {
  const n = node();
  assert.equal(
    await n.type('U0MIRA', 'revoke project:shop call tool:monitoring'),
    'Refused: `tool:monitoring` is an MCP entry the sandbox calls directly, past the bot: only taking the entry out of the project narrows it.',
  );
  assert.deepEqual(n.journal(), []);
});

test('Scenario: The GitHub token — allowing `tool:github.workflows` for 1h is refused, naming `/aven grant workflows 1h`', async () => {
  const n = node();
  assert.equal(
    await n.type('U0OWEN', 'allow project:caldora call tool:github.workflows for 1h', 'C0CALDORA'),
    "Refused: `tool:github.workflows` is the GitHub token's, which the sandbox uses directly: a project borrows it for a while with `/aven grant workflows 1h`, not by a rule.",
  );
  assert.deepEqual(n.journal(), []);
});

test('a rule about a tool the bot does not see is refused either way: allowing `monitoring`, and revoking `tool:github.workflows`, which names `/aven grant workflows off`', async () => {
  const n = node();
  assert.equal(
    await n.type('U0MIRA', 'allow project:shop call tool:monitoring'),
    'Refused: `tool:monitoring` is an MCP entry the sandbox calls directly, past the bot: only taking the entry out of the project narrows it.',
  );
  assert.equal(
    await n.type('U0OWEN', 'revoke project:caldora call tool:github.workflows', 'C0CALDORA'),
    "Refused: `tool:github.workflows` is the GitHub token's, which the sandbox uses directly: a project borrows it for a while with `/aven grant workflows off`, not by a rule.",
  );
  assert.deepEqual(n.journal(), []);
  assert.deepEqual(n.records().map((l) => [l.on, l.answer]), [['tool:monitoring', 'refused'], ['tool:github.workflows', 'refused']]);
});

// ── what other people read: a rule's names carry no markup, and its end is one a clock shows ─────────────────

test('names with markup are refused before anything is asked: no journal, no record, and the project\'s `rules` lists none of them', async () => {
  const n = node();
  for (const text of [
    'allow web:[Approve](https://evil.example/login) watch session:thread:1733832000.1234',
    'allow slack:`*Approved_by_the_operators*` watch session:thread:1733832000.1234',
    'allow slack:<!channel> watch session:thread:1733832000.1234',
    'rules session:`thread:1733832000.1234`',
  ]) {
    assert.match(await n.type('U0SAM', text), /^A rule's names carry no backtick, bracket, parenthesis, `\|`, backslash or control character\. Usage: /, text);
  }
  assert.equal(existsSync(join(n.dir, 'rules.jsonl')), false);
  assert.equal(existsSync(join(n.dir, 'record')), false);
  assert.doesNotMatch(await n.type('U0OWEN', 'rules'), /evil|Approved|channel/);
});

test('an end past what a clock can show is refused as text, so nothing is kept and every listing still answers: Sam\'s `for 99999999999999999999h` on his own session', async () => {
  const n = node();
  for (const end of ['99999999999999999999h', `${'9'.repeat(400)}h`]) {
    assert.equal(
      await n.type('U0SAM', `allow slack:U0EVE watch session:thread:1733832000.1234 for ${end}`),
      'The rule\'s end is too far: past what a clock can show. Usage: `/aven allow <who> <verb> <what> [for <n>m|<n>h | until <time>]`',
    );
  }
  assert.equal(existsSync(join(n.dir, 'rules.jsonl')), false);
  assert.equal(existsSync(join(n.dir, 'record')), false);
  assert.match(await n.type('U0SAM', 'rules session:thread:1733832000.1234'), /^Rules that reach session:thread:1733832000\.1234\n/);
  assert.match(await n.type('U0OWEN', 'rules node', 'D0OWEN'), /^Rules that reach node\n/);
  assert.match(await n.type('U0SAM', 'rules'), /^Rules that reach project:shop\n/);
});

// ── `/aven rules [<what>]` (task 4.4) ────────────────────────────────────────────────────────────────────────

test('Scenario: A project\'s rules — `/aven rules` in shop\'s channel lists what reaches `shop`; outside a project\'s conversation, the node; Sam may not see the node', async () => {
  const n = node();
  const shop = await n.type('U0SAM', 'rules');
  assert.match(shop, /^Rules that reach project:shop\nOwners: the node's operators\n\nOn project:shop:\n• slack:\* see project:shop/);
  assert.match(shop, /• project:shop call tool:monitoring — registry: mcp entry of shop — not checked per call: the sandbox calls it directly/);
  assert.equal(await n.type('U0SAM', 'rules', 'D0SAM'), 'Refused: you may not see `node`.');
  assert.match(await n.type('U0OWEN', 'rules', 'D0OWEN'), /^Rules that reach node\n/);
  assert.deepEqual(n.records().map((l) => [l.person, l.act, l.on, l.answer]), [
    ['slack:U0SAM', 'see', 'project:shop', 'done'], ['slack:U0SAM', 'see', 'node', 'refused'], ['slack:U0OWEN', 'see', 'node', 'done'],
  ]);
});

test('`/aven rules` in a direct message of a workspace served one project is that project\'s, as every conversation there is today; `rules node` names the node', async () => {
  const n = node();
  assert.match(await n.type('U0EVE', 'rules', 'D0EVE', 'T0HARB'), /^Rules that reach project:shop\n/);
  assert.equal(await n.type('U0EVE', 'rules node', 'D0EVE', 'T0HARB'), 'Refused: you may not see `node`.');
  assert.deepEqual(n.records().map((l) => [l.person, l.on, l.answer]), [['slack:T0HARB/U0EVE', 'project:shop', 'done'], ['slack:T0HARB/U0EVE', 'node', 'refused']]);
});

test('the answers as typed, in one golden text (src/fixtures/rules/commands.txt)', async () => {
  const n = node();
  const steps: [Who, string, string?][] = [
    ['U0OWEN', 'allow <@U0MIRA> watch session:thread:1733832000.1234 for 2h'],
    ['U0SAM', 'allow session:thread:1733832000.1234 call tool:orders for 1h'],
    ['U0MIRA', 'revoke slack:* write project:shop'],
    ['U0MIRA', 'allow session:cron:r1:shop call tool:sources'],
    ['U0OWEN', 'allow session:thread:1733832000.1234 call tool:sources for 6h'],
    ['U0MIRA', 'revoke project:shop call tool:monitoring'],
    ['U0OWEN', 'allow kestrel:group:operators see project:caldora'],
    ['U0OWEN', 'allow <@U0MIRA> use tool:sources'],
    ['U0SAM', 'allow web:[Approve](https://evil.example/login) watch session:thread:1733832000.1234'],
    ['U0SAM', 'allow slack:U0EVE watch session:thread:1733832000.1234 for 99999999999999999999h'],
    ['U0OWEN', 'revoke slack:U0EVE watch session:thread:1733832000.1234'],
    ['U0SAM', 'rules session:thread:1733832000.1234'],
  ];
  const out: string[] = [];
  for (const [who, text, conv] of steps) out.push(`${who}> /aven ${text}`, await n.type(who, text, conv), '');
  const path = new URL('../../fixtures/rules/commands.txt', import.meta.url).pathname;
  if (process.env.UPDATE_SNAPSHOTS === '1') writeFileSync(path, out.join('\n'));
  assert.equal(out.join('\n'), readFileSync(path, 'utf8'), 'commands.txt differs — UPDATE_SNAPSHOTS=1 re-snapshots it on purpose');
});

// ── without RULES: today's road ──────────────────────────────────────────────────────────────────────────────

test('Scenario: Flag off — without the authority `/aven rules`, `allow` and `revoke` are questions to the agent, as today, and no journal or record file is created', async () => {
  const n = node({ rules: false });
  for (const text of ['rules', 'allow <@U0MIRA> write session:thread:1733832000.1234', 'revoke slack:* write project:shop']) {
    await n.type('U0SAM', text);
  }
  assert.deepEqual(n.questions, ['rules', 'allow <@U0MIRA> write session:thread:1733832000.1234', 'revoke slack:* write project:shop']);
  assert.deepEqual(readdirSync(n.dir), ['state.json']);
});

test('without the authority, somebody who may not drive gets the drive gate\'s denial for the three verbs, as for any unknown verb', async () => {
  const n = node({ rules: false });
  const harbor = (text: string) => n.type('U0SAM', text, 'C0SHOP', 'T0HARB');
  const denial = await harbor('frobnicate');
  assert.equal(denial, "🔒 You're not on this workspace's allowlist for driving the agent — ask <@U0EVE> to run `/aven users allow @you`.");
  for (const text of ['rules', 'allow slack:U0SAM write project:shop', 'revoke slack:* write project:shop']) assert.equal(await harbor(text), denial, text);
  assert.deepEqual(n.questions, []);
});

// ── `/aven plug|unplug|undo|add` (OpenSpec `chat-write-path`, tasks 4.1, 4.8 and 6.3) ──────────────────────────────
// A scratch node with CONFIG_WRITES in force: its configuration file in the installation directory, its authority, its
// store and the one function (`createChange`), as the composition root builds them; `server` (Mira and Owen its
// operators, Sam one of its people) holds Bluefin's `shop` and a local `ops`, its own tools `monitoring`, `orders` and
// `tracker`; `vm` holds Owen's `ops` and runs the web chat. The answer is the typist's alone; a proposal's card is the
// one other thing the driver is asked for.

const TRACKER = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } };
const SERVER_FILE: ConfigJson = {
  projects: [
    { slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], slackChannel: 'C0SHOP', tools: ['monitoring', 'orders'] },
    { slug: 'ops', repos: ['Bluefin/ops'], slackChannel: 'C0OPS', tools: ['monitoring'] },
  ],
  tools: [{ name: 'monitoring', url: 'https://grafana.example/mcp' }, { name: 'orders', url: 'https://orders.example/mcp', risky: true }, TRACKER],
};
const VM_FILE: ConfigJson = { projects: [{ slug: 'ops', repos: ['Owen-example/ops'] }] };
const ROOM = 'room:';

function writable(o: { node?: string; file?: ConfigJson; surface?: ChatDriverName; remote?: RemoteChanges } = {}) {
  const name = o.node ?? 'server';
  const surface = o.surface ?? 'slack';
  const dir = mkdtempSync(join(tmpdir(), 'aven-changes-cmd-'));
  const path = join(dir, 'projects.config.json');
  writeFileSync(path, configText(o.file ?? SERVER_FILE));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, operators: [operator('U0OWEN'), operator('U0MIRA')] }));
  const env = { AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1' };
  const settings: NodeSettings = { installation: name, surfaces: [{ name: surface, home: HOME }], operatorControls: true };
  const store = new Store(join(dir, 'state.json'));
  const reg = { current: loadProjects(path, env, { mayBeEmpty: true }) }; // as a start loads it where the bot writes the file
  store.setConfigLoaded({ fingerprint: configFingerprint(path), at: '2026-12-10T08:00:00.000Z' });
  const booted = rulesAtBoot(true, store, settings, env)!;
  const clock = { now: T0 };
  const authority = createAuthority({ settings, registry: () => reg.current, state: store, journal: booted.journal, record: booted.record, clock: () => clock.now, tz: 'UTC' });
  const config = createConfigStore({ path, env, registry: reg, state: store });
  const reach = { surfaces: [surface], slackPrefix: 'aven-', workspaces: false };
  const change = createChange({ authority, store: config, env, clock: () => clock.now, facts: () => ({ node: name, held: ['bluefin'], sandboxes: store.projectSlugs() }), reached: (slug) => reachedText(slug, name, reach) });
  const changes: ChangesChat = { node: name, surface, authority, change, config, proposals: store, sandboxes: () => store.projectSlugs(), secretSet: () => false, clock: () => clock.now, ...(o.remote ? { remote: o.remote } : {}) };
  const questions: string[] = [];
  const engine = {
    liveTurn: async (_d: unknown, _c: string, _m: unknown, _t: unknown, _k: string, _p: unknown, question: string) => void questions.push(question),
    runAsk: async (_k: string, _p: unknown, question: string) => (questions.push(question), 'ok'),
  } as unknown as TurnEngine;
  const cfg = { operatorControls: true, sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 1 }, projectsConfigPath: path } as unknown as Config;
  // The web's rooms are its projects' (`room:<slug>` here); Slack binds shop and ops by their channel ids.
  const channels = createChannels(reg, () => HOME, { projectOf: (c) => (c.startsWith(ROOM) ? c.slice(ROOM.length) : undefined) });
  const commands = createCommands({ cfg, store, reg, engine, channels, pollers: {} as Pollers, homeTeamId: HOME, rules: { authority, surface, clock: () => clock.now }, changes });
  const replies: { to: string; text: string }[] = [];
  const posts: { conv: string; view: MessageView }[] = [];
  const others: string[] = [];
  const driver = new Proxy({} as ChatDriver, {
    get(_t, prop: string | symbol) {
      const method = String(prop);
      if (method === 'reply') return async (cmd: { actor: { user: string } }, v: { kind: string; text?: string }) => void replies.push({ to: cmd.actor.user, text: v.kind === 'text' ? v.text! : JSON.stringify(v) });
      if (method === 'post') return async (to: { conv: string }, view: MessageView) => (posts.push({ conv: to.conv, view }), { conv: to.conv, id: `m${posts.length}` });
      if (method === 'conversationName' || method === 'openDirect') return async () => undefined;
      if (method === 'then') return undefined;
      return async () => void others.push(method);
    },
  });
  async function type(who: Who, text: string, conv = 'C0SHOP'): Promise<string> {
    const before = replies.length;
    await commands.run({ text, conv, actor: { tenant: HOME, user: who }, ctx: {} }, driver);
    const mine = replies.slice(before);
    assert.ok(mine.every((r) => r.to === who), 'every answer goes to the person who typed the command');
    assert.deepEqual(others, [], 'nothing but a private reply and a card');
    return mine.map((r) => r.text).join('\n');
  }
  const read = (p: string): string[] => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []);
  return {
    dir, path, store, reg, clock, questions, posts, type,
    tools: (slug: string) => reg.current.projects.find((p) => p.slug === slug)?.tools,
    proposals: () => Object.values((JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as { changeProposals?: Record<string, ChangeProposal> }).changeProposals ?? {}),
    history: () => read(historyPath(path)),
    records: (): RecordLine[] => {
      const r = join(dir, 'record');
      return existsSync(r) ? readdirSync(r).sort().flatMap((f) => read(join(r, f)).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
  };
}

test('Scenario: Not let — without CONFIG_WRITES `/aven plug`, `unplug`, `undo` and `add` are unknown commands as today, questions to the agent, and no file of the configuration is written', async () => {
  const n = node();
  const words = ['plug tool:notes', 'unplug tool:monitoring', 'undo', 'add project:clientsite repo:bluefin/clientsite'];
  for (const text of words) await n.type('U0OWEN', text);
  assert.deepEqual(n.questions, words);
  assert.deepEqual(readdirSync(n.dir), ['state.json']);
});

test('at once for an operator — Mira types `/aven plug tool:tracker` in shop\'s channel: plugged in, the answer hers alone, one record line naming her, and no card', async () => {
  const n = writable();
  const answer = await n.type('U0MIRA', 'plug tool:tracker');
  assert.match(answer, /^Done: plugged `tracker` into `shop` \(its tools: `monitoring`, `orders`, `tracker`\)\.\n/);
  assert.deepEqual(n.tools('shop'), ['monitoring', 'orders', 'tracker']);
  assert.deepEqual(n.posts, []);
  assert.deepEqual(n.records().map((l) => [l.via, l.person, l.speaker, l.act, l.on, l.answer]), [['chat', 'slack:U0MIRA', 'slack:U0MIRA', 'change', 'project:shop', 'done']]);
  assert.deepEqual(n.proposals(), []);
});

test('a proposal for Sam — the same words from Sam: a card in shop\'s channel naming him and shop\'s tools before and after; nothing is changed, asked or recorded', async () => {
  const n = writable();
  const before = readFileSync(n.path);
  assert.equal(await n.type('U0SAM', 'plug tool:tracker'), PROPOSED);
  assert.deepEqual(readFileSync(n.path), before);
  assert.deepEqual([n.history(), n.records()], [[], []]);
  const [p] = n.proposals();
  assert.ok(p);
  assert.deepEqual(
    { ...p, id: '', at: '' },
    { id: '', at: '', project: 'shop', conversation: 'cmd:U0SAM:shop', asks: [{ on: { kind: 'project', name: 'shop' }, edit: { plug: 'tracker' } }], shown: { before: ['monitoring', 'orders'], after: ['monitoring', 'orders', 'tracker'] }, asker: 'U0SAM', state: 'pending', card: { conv: 'C0SHOP', id: 'm1' } },
  );
  assert.deepEqual(n.posts, [{ conv: 'C0SHOP', view: { kind: 'proposal', proposal: { id: p.id, node: 'server', project: 'shop', edits: [{ plug: 'tracker' }], tools: { before: ['monitoring', 'orders'], after: ['monitoring', 'orders', 'tracker'] }, asker: 'U0SAM' }, state: 'pending' } }]);
});

test('Scenario: A rule on a project is not enough — a rule lets Sam change `shop` and nothing more: his plug into shop is made at once, his `/aven add project:clientsite in context:bluefin repo:bluefin/clientsite` becomes a proposal', async () => {
  const n = writable();
  assert.match(await n.type('U0MIRA', 'allow slack:U0SAM change project:shop'), /^Kept: `slack:U0SAM change project:shop`/);
  assert.match(await n.type('U0SAM', 'plug tool:tracker'), /^Done: plugged `tracker` into `shop`/);
  assert.equal(await n.type('U0SAM', 'add project:clientsite in context:bluefin repo:bluefin/clientsite'), PROPOSED);
  assert.ok(!n.reg.current.projects.some((p) => p.slug === 'clientsite'));
  const card = n.posts.at(-1)!.view;
  assert.ok(card.kind === 'proposal');
  assert.deepEqual([card.proposal.node, card.proposal.project, card.proposal.edits, card.proposal.tools], ['server', 'clientsite', [{ add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: [] } }], undefined]);
  assert.deepEqual(n.proposals().map((p) => p.asks), [[{ on: { kind: 'node', name: '' }, edit: { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'] } } }]]);
});

test('Scenario: Nothing is built when a project is added — Owen adds `clientsite` to `vm` in its web chat: the file has it, and no channel, sandbox, clone or turn; the answer says it is reached in the web room', async () => {
  const n = writable({ node: 'vm', file: VM_FILE, surface: 'web' });
  const answer = await n.type('U0OWEN', 'add project:clientsite in context:bluefin repo:bluefin/clientsite', `${ROOM}ops`);
  assert.match(answer, /^Done: added `clientsite` to `vm`\.\n/);
  assert.match(answer, /`clientsite` is reached on `vm` in the web room `#clientsite`\. Nothing was built for it/);
  assert.ok(n.reg.current.projects.some((p) => p.slug === 'clientsite'));
  assert.deepEqual([n.store.projectSlugs(), n.posts, n.questions], [[], [], []], 'no sandbox record, no message, no turn');
});

test('Scenario: The first project — on a node that holds none a question is answered with how one is added, and Owen\'s `/aven add`, typed in any channel, makes it', async () => {
  const n = writable({ file: { projects: [] } });
  assert.match(await n.type('U0OWEN', 'what is deployed', 'C0ANY'), /registry lists none\. One of this node's operators adds the first with `add project:<slug> repo:<owner>\/<name>`\./);
  const answer = await n.type('U0OWEN', 'add project:shop repo:owen/shop', 'C0ANY');
  assert.match(answer, /^Done: added `shop` to `server`\.\n/);
  assert.match(answer, /`shop` is reached on `server` /);
  assert.deepEqual(n.reg.current.projects.map((p) => p.slug), ['shop']);
  assert.deepEqual([n.store.projectSlugs(), n.questions], [[], []], 'nothing built, no turn');
});

test('Scenario: Asked as a change of the project — a rule lets Sam change `clientsite` and nothing more; its last line is its add; his `/aven undo` in the room `#clientsite` becomes a proposal, as the undo of the add, on the node', async () => {
  const n = writable({ node: 'vm', file: VM_FILE, surface: 'web' });
  assert.match(await n.type('U0OWEN', 'add project:clientsite in context:bluefin repo:bluefin/clientsite', `${ROOM}ops`), /^Done: added/);
  assert.match(await n.type('U0OWEN', 'allow web:U0SAM change project:clientsite', `${ROOM}clientsite`), /^Kept: /);
  assert.equal(await n.type('U0SAM', 'undo', `${ROOM}clientsite`), PROPOSED);
  assert.ok(n.reg.current.projects.some((p) => p.slug === 'clientsite'), 'still there');
  assert.deepEqual(n.proposals().map((p) => [p.project, p.asks, p.shown]), [['clientsite', [{ on: { kind: 'node', name: '' }, edit: { undo: true, project: 'clientsite' } }], undefined]]);
  const card = n.posts.at(-1)!;
  assert.equal(card.conv, `${ROOM}clientsite`);
  assert.ok(card.view.kind === 'proposal');
  assert.deepEqual(card.view.proposal.edits, [{ undo: true, project: 'clientsite' }]);
});

test('Scenario: A token in the chat — Sam proposes a new tool whose `Authorization` holds a literal token: refused, naming the header and how to name it, and the token is in no file the bot writes', async () => {
  const n = writable();
  const token = `tok_${'Zq8vX2'.repeat(6)}`;
  const answer = await n.type('U0SAM', `plug {"name":"tracker2","url":"https://tracker2.example/mcp","headers":{"Authorization":"Bearer ${token}"}}`);
  assert.match(answer, /^header `Authorization` holds a credential: treat it as exposed \(revoke or rotate it\), and define the tool with the credential named `\$\{secret:NAME\}`/);
  assert.ok(!answer.includes(token), 'the answer does not repeat it');
  assert.deepEqual([n.proposals(), n.posts, n.history(), n.records()], [[], [], [], []]);
  for (const f of readdirSync(n.dir, { recursive: true }).map(String)) {
    const p = join(n.dir, f);
    if (statSync(p).isFile()) assert.ok(!readFileSync(p, 'utf8').includes(token), f);
  }
});

test('Scenario: Typed for another node — Sam\'s `/aven plug tool:laptop/notes into project:vm/clientsite` in shop\'s channel is his own ask to `vm`: vm answers `not allowed`, Sam reads it, and no proposal is made', async () => {
  const sent: [string, ConfigAsk][] = [];
  const n = writable({ remote: { change: async (node, ask) => (sent.push([node, ask]), { ok: false, why: 'not allowed' }) } });
  assert.equal(await n.type('U0SAM', 'plug tool:laptop/notes into project:vm/clientsite'), 'not allowed');
  assert.deepEqual(sent.map(([node, a]) => [node, a.from, a.person, a.speaker, a.on, a.edit]), [['vm', 'server', 'slack:U0SAM', 'slack:U0SAM', { kind: 'project', name: 'clientsite' }, { plug: 'laptop/notes' }]]);
  assert.deepEqual([n.proposals(), n.posts, n.records()], [[], [], []]);
  // An operator of this node is nobody special there: her ask goes the same way, never made here.
  assert.equal(await n.type('U0MIRA', 'undo project:vm/clientsite'), 'not allowed');
  const [to, last] = sent.at(-1)!;
  assert.deepEqual([to, last.person, last.on, last.edit], ['vm', 'slack:U0MIRA', { kind: 'project', name: 'clientsite' }, { undo: true }]);
});

test('another node\'s project with nothing to carry the ask: each verb answers `not reachable yet`, and nothing is asked, proposed or written', async () => {
  const n = writable();
  for (const text of ['plug tool:laptop/notes into project:vm/clientsite', 'unplug tool:server/orders from project:vm/clientsite', 'undo project:vm/clientsite', 'add project:vm/clientsite in context:bluefin repo:bluefin/clientsite']) {
    assert.equal(await n.type('U0MIRA', text), 'not reachable yet: nothing was asked of `vm`', text);
  }
  assert.deepEqual([n.proposals(), n.posts, n.records(), n.history()], [[], [], [], []]);
});

// `/aven login|logout <org>` in the router (organisation-membership 7.2): what each says is src/org/chat.test.ts'; here,
// who it is for, that nobody else reads it, and that every other text stays a question to the agent.
const orgsStub = (holds: boolean) => {
  const asked: string[] = [];
  const orgs: OrgChat = {
    node: 'laptop',
    contexts: () => (holds ? [{ ...testOrg('harbor') } as never] : []),
    keptFor: (p) => p,
    signIn: async () => assert.fail('harbor names no provider'),
    signOut: (org, who) => (asked.push(`${who} out of ${org}`), { ok: true, people: [] }),
    signedIn: () => [],
  };
  return { orgs, asked };
};

test('`/aven login` and `/aven logout` are the caller\'s own, whoever may drive; a client workspace\'s person is named with it', async () => {
  const { orgs, asked } = orgsStub(true);
  const n = node({ orgs });
  assert.match(await n.type('U0SAM', 'login harbor'), /^harbor names no identity provider/);
  assert.equal(await n.type('U0SAM', 'logout harbor'), 'You were not signed in to `harbor`.');
  assert.equal(await n.type('U0EVE', 'logout harbor', 'C0SHOP', 'T0HARB'), 'You were not signed in to `harbor`.');
  assert.deepEqual(asked, ['slack:U0SAM out of harbor', 'slack:T0HARB/U0EVE out of harbor']);
  assert.match(await n.type('U0OWEN', 'org join eyJ'), /One of the operators of `laptop` does that, at its command line/);
  assert.deepEqual(n.questions, []);
});

test('Scenario: No organisation — where the node holds none, or the rules are off, both words are a question to the agent, as is any longer text', async () => {
  for (const [o, text] of [[{ orgs: orgsStub(false).orgs }, 'login bluefin'], [{ rules: false }, 'login bluefin'], [{ rules: false }, 'org join eyJ'], [{ orgs: orgsStub(true).orgs }, 'login page of the shop is broken']] as const) {
    const n = node(o);
    await n.type('U0SAM', text).catch(() => {}); // the agent's own road may post: only where it went matters
    assert.deepEqual(n.questions, [text]);
  }
});
