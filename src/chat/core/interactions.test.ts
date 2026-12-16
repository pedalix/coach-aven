// The interaction core without any chat platform: a fake ChatDriver records what the core
// asked for. (The Slack rendering of the same flows is pinned in
// src/chat/slack/events.record.test.ts.)

import { parseRule } from '../../rules.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAuthority } from '../../authority.js';
import { createChange, type ConfigAsk, type Opens, type RemoteChanges } from '../../changeconfig.js';
import type { ConfigJson } from '../../changes.js';
import { configText, createConfigStore } from '../../confighistory.js';
import { configFingerprint } from '../../inventory.js';
import { historyPath } from '../../paths.js';
import { loadProjects } from '../../projects.js';
import type { RecordLine } from '../../record.js';
import { rulesAtBoot, type NodeSettings } from '../../ruletable.js';
import { Store, type ChangeProposal } from '../../state.js';
import type { Config } from '../../config.js';
import type { PendingQuestion, TurnEngine } from '../../turn.js';
import type { ChatAction, ChatDriver, FarActor } from '../driver.js';
import type { MessageView } from '../views.js';
import { AGENT_PROPOSED, agentProposals, applyProposal, CHANGES_OFF, chatChange, dismissProposal, showDecision, waiting, type ChangesChat } from './changecommands.js';
import { createActorGate } from './gates.js';
import { createInteractions } from './interactions.js';

function fakeDriver() {
  const calls: { op: string; args: unknown[] }[] = [];
  const rec =
    (op: string, ret?: unknown) =>
    async (...args: unknown[]) => {
      calls.push({ op, args });
      return ret;
    };
  const d: ChatDriver = {
    capabilities: { reactions: false, privateReplies: 'fallback', threadRepliesNeedMention: true, outboundFiles: false },
    post: rec('post', { conv: 'c', id: 'm1' }) as ChatDriver['post'],
    update: rec('update') as ChatDriver['update'],
    mark: rec('mark') as ChatDriver['mark'],
    permalink: rec('permalink') as ChatDriver['permalink'],
    postFiles: rec('postFiles') as ChatDriver['postFiles'],
    reply: rec('reply') as ChatDriver['reply'],
    postPrivate: rec('postPrivate') as ChatDriver['postPrivate'],
    openDialog: rec('openDialog', { id: 'dlg1' }) as ChatDriver['openDialog'],
    updateDialog: rec('updateDialog') as ChatDriver['updateDialog'],
    refreshRating: rec('refreshRating') as ChatDriver['refreshRating'],
    publishHome: rec('publishHome') as ChatDriver['publishHome'],
    conversationName: rec('conversationName') as ChatDriver['conversationName'],
    openDirect: rec('openDirect') as ChatDriver['openDirect'],
    findConversation: rec('findConversation') as ChatDriver['findConversation'],
  };
  return { d, calls };
}

type ApprovalAnswer = { ok: true } | { ok: false; why: string } | undefined;
function setup(o: { rules?: true; approval?: (qid: string, person: string, pick: number) => ApprovalAnswer } = {}) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'aven-core-')), 'state.json'));
  const canceled: string[] = [];
  const questions = new Map<string, PendingQuestion>();
  const finalized: string[] = [];
  const engine = {
    cancel: (id: string) => canceled.push(id),
    recordFeedback: () => ({ good: 1, bad: 0 }),
    questions: {
      get: (q: string) => questions.get(q),
      isCompleted: () => false,
      answeredAll: (e: PendingQuestion) => e.questions.every((_, i) => (e.picks.get(i)?.size ?? 0) > 0),
      finalize: (e: PendingQuestion, q: string) => {
        e.done = true;
        finalized.push(q);
      },
      ...(o.approval ? { answerApproval: o.approval } : {}),
    },
  } as unknown as TurnEngine;
  const reg = { current: { projects: [{ slug: 'alpha', repos: ['Org/alpha'] }], workspaces: { H: ['alpha'], C: ['alpha'] } } };
  const core = createInteractions({
    cfg: {} as Config,
    store,
    reg: reg as never,
    engine,
    homeTeamId: 'H',
    servedTenant: (t) => t === 'H' || t === 'C',
    actor: createActorGate(store, 'H'),
    prefixFor: () => 'aven-',
    ...(o.rules ? { rules: { surface: 'slack' as const } } : {}),
  });
  return { store, core, canceled, questions, finalized };
}

const click = (id: string, value: string, tenant = 'H', user = 'u1'): ChatAction => ({
  id,
  value,
  actor: { tenant, user },
  where: { conv: 'c' },
  msg: { conv: 'c', id: 'm1' },
  canDialog: true,
  ctx: undefined,
});

test('core: cancel by a cleared user aborts the turn and says nothing', async () => {
  const { core, canceled } = setup();
  const { d, calls } = fakeDriver();
  await core.actions.cancel_turn(click('cancel_turn', 't1-1'), d);
  assert.deepEqual(canceled, ['t1-1']);
  assert.deepEqual(calls, []);
});

test('core: a non-cleared user gets the denial privately and nothing happens', async () => {
  const { core, store, canceled } = setup();
  store.setTeamAccess('C', { mode: 'allowlist', users: [], admins: ['admin'] });
  const { d, calls } = fakeDriver();
  await core.actions.cancel_turn(click('cancel_turn', 't1-1', 'C'), d);
  assert.deepEqual(canceled, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'reply');
});

test('core: a rating records and refreshes the count; 👎 also opens the reason dialog', async () => {
  const { core } = setup();
  const { d, calls } = fakeDriver();
  const value = JSON.stringify({ t: 'tabc-1', s: 'alpha', k: 'thread:1.0' });
  await core.actions.fb_bad(click('fb_bad', value), d);
  assert.deepEqual(
    calls.map((c) => c.op),
    ['openDialog', 'refreshRating'],
  );
});

test('core: a risky call\'s approval is the authority\'s to decide, not the drive gate\'s — the presser is named as the rules name people, and a refusal is theirs alone', async () => {
  const asked: [string, string, number][] = [];
  const answers: ApprovalAnswer[] = [{ ok: true }, { ok: false, why: 'not allowed: you may not approve calls of this session' }];
  const { core, store, finalized } = setup({ rules: true, approval: (qid, person, pick) => (asked.push([qid, person, pick]), qid === 'q7' ? answers.shift() : undefined) });
  // a client workspace on an allow-list that names nobody: the drive gate would stop every click from it
  store.setTeamAccess('C', { mode: 'allowlist', users: [], admins: ['admin'] });
  const { d, calls } = fakeDriver();
  await core.actions.answer_q(click('answer_q', JSON.stringify({ qid: 'q7', qi: 0, oi: 0 }), 'H', 'U0MIRA'), d);
  await core.actions.answer_q(click('answer_q', JSON.stringify({ qid: 'q7', qi: 0, oi: 0 }), 'C', 'U0SAM'), d);
  assert.deepEqual(asked, [['q7', 'slack:U0MIRA', 0], ['q7', 'slack:C/U0SAM', 0]]);
  assert.deepEqual(calls.map((c) => c.op), ['reply'], 'the approval answers its own card; only the refusal is said, to its presser');
  assert.match(JSON.stringify(calls[0]!.args), /you may not approve calls of this session/);
  assert.deepEqual(finalized, [], 'never finalized as an agent\'s question');
});

test('core: without the rules no approval is ever asked — an agent\'s question goes the old road even when the engine could answer one', async () => {
  const asked: string[] = [];
  const { core, questions, finalized } = setup({ approval: (qid) => (asked.push(qid), { ok: true }) });
  questions.set('q1', { questions: [{ question: 'DB?', options: [{ label: 'A' }, { label: 'B' }] }], picks: new Map(), multi: false, resolve: () => {}, channel: 'c', ts: 'm9', done: false });
  const { d } = fakeDriver();
  await core.actions.answer_q(click('answer_q', JSON.stringify({ qid: 'q1', qi: 0, oi: 1 })), d);
  assert.deepEqual(asked, []);
  assert.deepEqual(finalized, ['q1']);
});

test('core: with the rules, a question that is no approval still passes the drive gate and resolves as before', async () => {
  const { core, store, questions, finalized } = setup({ rules: true, approval: () => undefined });
  store.setTeamAccess('C', { mode: 'allowlist', users: [], admins: ['admin'] });
  const q = (): PendingQuestion => ({ questions: [{ question: 'DB?', options: [{ label: 'A' }, { label: 'B' }] }], picks: new Map(), multi: false, resolve: () => {}, channel: 'c', ts: 'm9', done: false });
  questions.set('q1', q());
  const { d, calls } = fakeDriver();
  await core.actions.answer_q(click('answer_q', JSON.stringify({ qid: 'q1', qi: 0, oi: 1 }), 'C', 'U0SAM'), d);
  assert.deepEqual(finalized, [], 'a non-cleared presser is stopped by the gate');
  assert.equal(calls[0]!.op, 'reply');
  await core.actions.answer_q(click('answer_q', JSON.stringify({ qid: 'q1', qi: 0, oi: 1 })), d);
  assert.deepEqual(finalized, ['q1']);
});

test('core: a single-select answer resolves the question and shows the summary', async () => {
  const { core, questions, finalized } = setup();
  questions.set('q1', {
    questions: [{ question: 'DB?', options: [{ label: 'A' }, { label: 'B' }] }],
    picks: new Map(),
    multi: false,
    resolve: () => {},
    channel: 'c',
    ts: 'm9',
    done: false,
  });
  const { d, calls } = fakeDriver();
  await core.actions.answer_q(click('answer_q', JSON.stringify({ qid: 'q1', qi: 0, oi: 1 })), d);
  assert.deepEqual(finalized, ['q1']);
  assert.equal(calls[0].op, 'update');
  assert.deepEqual(calls[0].args[0], { conv: 'c', id: 'm9' });
  assert.equal((calls[0].args[1] as { done: boolean }).done, true);
});

test('core: the home surface lists only the viewer tenant\'s projects; unserved → onboarding', async () => {
  const { core } = setup();
  const { d, calls } = fakeDriver();
  await core.home({ tenant: 'H', user: 'u1' }, d);
  await core.home({ tenant: 'NOPE', user: 'u2' }, d);
  assert.equal((calls[0].args[1] as { kind: string }).kind, 'home');
  assert.equal((calls[1].args[1] as { kind: string }).kind, 'onboarding');
});

// ── a proposal's Apply and Dismiss (OpenSpec `chat-write-path`, tasks 4.5 and 6.5) ──────────────────────────────────
// On one node, `server` (Mira and Owen its operators, Sam and Nora its people), with its own tool `tracker` in place of
// `laptop/notes` (the versions with another node's tool are task 6.1's): the model's `chat(server, asker, applier, …)`
// is Sam's typed change, kept as a proposal, and an applier's press of Apply on its card. A boot builds everything
// from the files, as the bot does after a restart. Another node's proposals (`vm`'s) are the agent's, and go through a
// stub of the link's seam.

const H = 'T0BLUEFIN';
const TRACKER = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } };
const SERVER_FILE: ConfigJson = {
  projects: [
    { slug: 'shop', organisation: 'bluefin', repos: ['Bluefin/shop'], slackChannel: 'C0SHOP', tools: ['monitoring', 'orders'] },
    { slug: 'ops', repos: ['Bluefin/ops'], tools: ['monitoring'] },
  ],
  tools: [{ name: 'monitoring', url: 'https://grafana.example/mcp' }, { name: 'orders', url: 'https://orders.example/mcp', risky: true }, TRACKER],
};
const T0 = Date.parse('2026-12-10T14:00:00Z');
const DAY = 24 * 60 * 60_000;
const SESSION = 'thread:1733832000.0006';
const MIRA_SESSION = 'thread:1733832000.0007';

/** `server` with CONFIG_WRITES in force, booted from the files in `dir` (a fresh one: written first). */
function boot(dir = mkdtempSync(join(tmpdir(), 'aven-proposals-')), o: { remote?: RemoteChanges; clock?: { now: number }; opens?: Opens; inbox?: boolean; orgs?: boolean } = {}) {
  const path = join(dir, 'projects.config.json');
  if (!existsSync(path)) {
    writeFileSync(path, configText(SERVER_FILE));
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, operators: ['U0MIRA', 'U0OWEN'].map((user) => ({ user, by: user, at: '2026-12-01T10:00:00.000Z' })) }));
  }
  const env = { AVEN_DIR: dir, RULES: '1', CONFIG_WRITES: '1' };
  // `orgs`: the node holds Bluefin, an organisation that names no identity provider, and shop is its project.
  const settings: NodeSettings = { installation: 'server', surfaces: [{ name: 'slack', home: H }], operatorControls: true, ...(o.orgs ? { contexts: [{ org: 'bluefin', since: T0 - 86_400_000 }] } : {}) };
  const store = new Store(join(dir, 'state.json'));
  const reg = { current: loadProjects(path, env) };
  store.setConfigLoaded({ fingerprint: configFingerprint(path), at: new Date(T0).toISOString() });
  const rules = rulesAtBoot(true, store, settings, env)!;
  const clock = o.clock ?? { now: T0 };
  const authority = createAuthority({ settings, registry: () => reg.current, state: store, journal: rules.journal, record: rules.record, clock: () => clock.now, tz: 'UTC',
    ...(o.orgs ? { organisations: { holds: (org: string) => org === 'bluefin', member: () => false, validSignIns: () => [], projectOrg: () => 'bluefin' } } : {}),
  });
  const config = createConfigStore({ path, env, registry: reg, state: store });
  const change = createChange({ authority, store: config, env, clock: () => clock.now, facts: () => ({ node: 'server', held: ['bluefin'], sandboxes: store.projectSlugs() }), ...(o.opens ? { opens: o.opens } : {}) });
  // `vm` is a member node: one of the organisation's nodes the link knows.
  const members = { check: authority.check, projectMay: authority.projectMay, facts: (t: number) => ({ ...authority.facts(t), nodes: [...authority.facts(t).nodes, 'vm'] }) };
  // The inbox (proposal-inbox): the operators' direct conversations `D<user>`, and every card rewritten through it.
  const direct: { user: string; view: MessageView }[] = [];
  const shown: { key: string; ref: { conv: string; id: string }; state: string }[] = [];
  const inbox: NonNullable<ChangesChat['inbox']> = {
    operators: () => ['U0MIRA', 'U0OWEN'],
    direct: async (_key, user, view) => (user === 'U0OWEN' ? undefined : (direct.push({ user, view }), { conv: `D${user}`, id: `d${direct.length}` })),
    show: async (key, ref, view) => void shown.push({ key, ref: { conv: ref.conv, id: ref.id }, state: (view as { state: string }).state }),
  };
  const changes: ChangesChat = { node: 'server', surface: 'slack', authority: members, change, config, proposals: store, sandboxes: () => store.projectSlugs(), secretSet: () => false, clock: () => clock.now, ...(o.remote ? { remote: o.remote } : {}), ...(o.inbox ? { inbox } : {}) };
  const core = createInteractions({
    cfg: {} as Config, store, reg: reg as never, engine: {} as TurnEngine, homeTeamId: H, servedTenant: (t) => t === H,
    actor: createActorGate(store, H), prefixFor: () => 'aven-', rules: { surface: 'slack' }, changes,
  });
  const { d, calls } = fakeDriver();
  /** `who` types `/aven <text>` in shop's channel: the answer. */
  const type = (who: string, text: string): Promise<string> =>
    chatChange(text, { user: who, home: H, project: 'shop', conversation: `cmd:${who}:shop` }, changes);
  /** `who` presses Apply or Dismiss on the card of proposal `id` (in `msg`: the first card, unless said): what they alone are told. */
  const press = async (which: 'proposal_apply' | 'proposal_dismiss', id: string, who: string, msg = { conv: 'C0SHOP', id: 'm1' }): Promise<string[]> => {
    const before = calls.length;
    await core.actions[which]!({ ...click(which, id, H, who), msg }, d);
    return calls.slice(before).filter((c) => c.op === 'reply').map((c) => (c.args[1] as { text: string }).text);
  };
  /** The agent of shop proposes in Sam's thread (`propose_change`), Sam having spoken the turn. */
  let cards = 0;
  const agent = agentProposals(changes, { speaker: (key) => (key === SESSION ? 'U0SAM' : key === MIRA_SESSION ? 'U0MIRA' : undefined), post: async () => ({ conv: 'C0SHOP', id: `m${++cards}`, thread: '1733832000.0006' }) });
  /** Mira, an operator, writes a rule (`<who> <may> <on>`). */
  const allow = (text: string): void => {
    const r = parseRule(text, clock.now, 'UTC');
    assert.ok(!('error' in r), text);
    const done = authority.change({ id: `rule-${text}`, from: 'server', person: 'slack:U0MIRA', speaker: 'slack:U0MIRA', act: 'change', on: r.on, edit: { allow: r } }, 'chat');
    assert.ok(done.ok, text);
  };
  const read = (p: string): string[] => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []);
  return {
    dir, path, store, reg, clock, calls, type, press, allow, direct, shown, changes, authority,
    propose: (args: Record<string, unknown>, conversationKey = SESSION) => agent({ slug: 'shop', conversationKey }, args),
    tools: (slug: string) => reg.current.projects.find((p) => p.slug === slug)?.tools,
    /** The latest proposal, as state.json keeps it. */
    only: (): ChangeProposal => Object.values((JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as { changeProposals?: Record<string, ChangeProposal> }).changeProposals ?? {}).at(-1)!,
    updates: () => calls.filter((c) => c.op === 'update').map((c) => c.args[1] as MessageView),
    history: () => read(historyPath(path)),
    records: (): RecordLine[] => {
      const r = join(dir, 'record');
      // The lines of the changes: a rule the test wrote with `allow` has its own, left out.
      return existsSync(r) ? readdirSync(r).sort().flatMap((f) => read(join(r, f)).map((l) => JSON.parse(l) as RecordLine)).filter((l) => !l.ask.startsWith('rule-')) : [];
    },
  };
}

test('writeAndUndoTest (its chat half) — Sam asks for `tracker` in shop and Mira applies after a restart; Sam asks to undo it and Mira applies: shop is as it was, each change one history line, each record line naming Mira and Sam', async () => {
  const n = boot();
  assert.deepEqual(await n.propose({ plug: 'tracker' }), { text: AGENT_PROPOSED });
  const first = n.only().id;
  const m = boot(n.dir); // the bot restarts while the proposal waits
  assert.deepEqual(await m.press('proposal_apply', first, 'U0MIRA'), [], 'nothing said: the card says it');
  assert.deepEqual(m.tools('shop'), ['monitoring', 'orders', 'tracker']);
  const applied = m.updates()[0]!;
  assert.ok(applied.kind === 'proposal');
  assert.deepEqual([applied.state, applied.by, applied.proposal.asker], ['applied', 'U0MIRA', 'U0SAM']);
  assert.match(applied.at!, /^2026-12-10T14:\d\d:\d\d\.\d{3}Z$/, 'a decided card says when: nothing rewrites it when the project changes later');
  assert.match(applied.note!, /^Done: plugged `tracker` into `shop`/);
  assert.equal(m.store.getProposal(first)?.state, 'applied');
  assert.deepEqual(await m.propose({ undo: true }), { text: AGENT_PROPOSED });
  assert.deepEqual(await m.press('proposal_apply', m.only().id, 'U0MIRA'), []);
  assert.deepEqual(m.tools('shop'), ['monitoring', 'orders']);
  assert.equal(m.history().length, 2);
  assert.deepEqual(m.records().map((l) => [l.via, l.person, l.speaker, l.on, l.answer]), [
    ['chat', 'slack:U0MIRA', 'slack:U0SAM', 'project:shop', 'done'],
    ['chat', 'slack:U0MIRA', 'slack:U0SAM', 'project:shop', 'done'],
  ]);
});

test('Scenario: Applied from the other node (node-word-changes) — the agent proposes in a conversation laptop holds with shop; Owen presses Apply there: refused with the rule to write until server lets Bluefin\'s nodes, then made as laptop\'s word, and the record says so', async () => {
  const n = boot(undefined, { orgs: true });
  assert.deepEqual(await n.propose({ plug: 'tracker' }, 'node-chat:thread:m1'), { text: AGENT_PROPOSED });
  const p = n.only();
  assert.deepEqual([p.conversation, p.state], ['node-chat:thread:m1', 'pending']);
  // The surface `node-chat`'s composition, and Owen's press as serve.ts hands it over: laptop's, in Bluefin.
  const served: ChangesChat = { ...n.changes, surface: 'node-chat', defaultSurface: 'slack' };
  const owen = (over: Partial<FarActor> = {}) => ({ user: 'web.owen@laptop', far: { node: 'laptop', org: 'bluefin', person: 'web:owen', authority: n.authority.proving({ org: 'bluefin' }, 'laptop'), ...over } });
  const refused = await applyProposal(p.id, owen(), served);
  assert.equal(refused.reply, "not allowed: no rule of `server` lets `laptop` change `project:shop`. One of `server`'s operators can apply it there, or write the rule: `allow nodes:bluefin change project:shop`. The card stays.");
  assert.deepEqual([refused.card, n.only().state, n.tools('shop')], [undefined, 'pending', ['monitoring', 'orders']]);
  // Owen may not dismiss what he could not apply, and did not ask for.
  assert.match(dismissProposal(p.id, owen(), served).reply ?? '', /^Only the asker, or somebody who could apply it/);
  // A name laptop gives is nobody of server's: a rule for server's own `web:owen`, or an operator of that name, lets nothing through.
  n.allow('web:owen change project:shop');
  assert.match((await applyProposal(p.id, owen(), served)).reply ?? '', /^not allowed: no rule of `server` lets `laptop`/);
  assert.match((await applyProposal(p.id, owen({ person: 'slack:U0MIRA' }), served)).reply ?? '', /^not allowed: no rule of `server` lets `laptop`/, "an operator's id, named from afar");
  n.allow('nodes:bluefin change project:shop');
  // Where the organisation names a provider and the press proved nobody, the node's word is not enough.
  assert.match(dismissProposal(p.id, owen({ signIn: true }), served).reply ?? '', /^not allowed: `bluefin` names an identity provider/, 'nor dismissed');
  assert.match((await applyProposal(p.id, owen({ signIn: true }), served)).reply ?? '', /^not allowed: `bluefin` names an identity provider, so a change is a signed-in person's\. Sign in on `laptop` \(`aven login bluefin`\)/);
  const done = await applyProposal(p.id, owen(), served);
  assert.ok(done.card?.kind === 'proposal', done.reply);
  assert.deepEqual([done.reply, done.card.state, done.card.by], [undefined, 'applied', 'web.owen@laptop']);
  assert.deepEqual(n.tools('shop'), ['monitoring', 'orders', 'tracker']);
  assert.deepEqual(n.records().map((l) => [l.via, l.from, l.org, l.person, l.on, l.answer]), [
    ['link', 'laptop', 'bluefin', 'web:owen', 'project:shop', 'refused'],
    ['link', 'laptop', 'bluefin', 'web:owen', 'project:shop', 'refused'],
    ['link', 'laptop', 'bluefin', 'slack:U0MIRA', 'project:shop', 'refused'],
    ['link', 'laptop', 'bluefin', 'web:owen', 'project:shop', 'done'],
  ]);
  assert.match(JSON.stringify(n.records().at(-1)!.by), /nodes:bluefin/);
});

test('Scenario: Decided on the project\'s node (node-word-changes) — Mira applies on server what the agent proposed in laptop\'s conversation: made as hers, and the card in that conversation is rewritten on its own surface', async () => {
  const n = boot(undefined, { inbox: true });
  assert.deepEqual(await n.propose({ plug: 'tracker' }, 'node-chat:thread:m1'), { text: AGENT_PROPOSED });
  const p = n.only();
  const r = await applyProposal(p.id, { user: 'U0MIRA', home: H }, n.changes);
  await showDecision(r, n.changes, undefined, async () => assert.fail('rewritten through the inbox, on the conversation\'s surface'));
  assert.deepEqual(n.shown.filter((x) => x.ref.id === p.card!.id).map((x) => [x.key, x.state]), [['node-chat:thread:m1', 'applied']]);
  assert.deepEqual(n.records().map((l) => [l.via, l.from, l.person, l.on, l.answer]), [['chat', 'server', 'slack:U0MIRA', 'project:shop', 'done']]);
});

test('a proposal another node decides is not sent there on a third node\'s word (node-word-changes): pressed from laptop, vm\'s proposal stays for one of server\'s people', async () => {
  const sent: ConfigAsk[] = [];
  const n = boot(undefined, { orgs: true, remote: { change: async (_node, ask) => (sent.push(ask), { ok: true, answer: 'Done on `vm`.' }) } });
  n.allow('project:shop change node');
  assert.deepEqual(await n.propose({ project: 'vm/clientsite', plug: 'orders' }, 'node-chat:thread:m1'), { text: AGENT_PROPOSED });
  const far = { user: 'web.owen@laptop', far: { node: 'laptop', org: 'bluefin', person: 'web:owen', authority: n.authority.proving({ org: 'bluefin' }, 'laptop') } };
  const r = await applyProposal(n.only().id, far, { ...n.changes, surface: 'node-chat', defaultSurface: 'slack' });
  assert.match(r.reply ?? '', /^This proposal is decided by `vm`, and `server` sends it there in the name of one of its own people/);
  assert.deepEqual([sent, n.only().state], [[], 'pending']);
});

test('addNeedsAnApplierTest (Scenario: Applying one\'s own proposal) — Sam presses Apply on his own proposal: he alone is told it is not his to make, nothing is written, and the proposal keeps waiting', async () => {
  const n = boot();
  await n.propose({ plug: 'tracker' });
  const before = readFileSync(n.path);
  assert.deepEqual(await n.press('proposal_apply', n.only().id, 'U0SAM'), ["not allowed: you are not one of this node's operators, and no rule lets you change `project:shop`. The card stays: one of them can press Apply."]);
  assert.deepEqual(n.calls.map((c) => c.op), ['reply'], 'told to the presser alone: nothing posted or updated in the conversation');
  assert.deepEqual(readFileSync(n.path), before);
  assert.deepEqual(n.history(), []);
  assert.deepEqual([n.only().state, n.updates()], ['pending', []]);
  assert.deepEqual(n.records().map((l) => [l.person, l.speaker, l.answer]), [['slack:U0SAM', 'slack:U0SAM', 'refused']]);
});

test('Scenario: Stale — Mira presses Apply eight days after the proposal: she is told it has expired, the card says so, and it never applies', async () => {
  const n = boot();
  await n.propose({ plug: 'tracker' });
  const id = n.only().id;
  n.clock.now = T0 + 8 * DAY;
  const before = readFileSync(n.path);
  assert.match((await n.press('proposal_apply', id, 'U0MIRA'))[0]!, /^This proposal has expired: a proposal waits seven days\. Nothing was changed/);
  const card = n.updates()[0]!;
  assert.ok(card.kind === 'proposal');
  assert.equal(card.state, 'expired');
  assert.equal(n.store.getProposal(id)?.state, 'expired');
  assert.deepEqual(await n.press('proposal_apply', id, 'U0MIRA'), ['This proposal was expired: nothing was changed.']);
  assert.deepEqual(readFileSync(n.path), before);
});

test('Scenario: Changed in between — Sam\'s proposal showed shop going from `monitoring`, `orders` to those and `tracker`; Mira takes `orders` out; Owen\'s Apply writes nothing and he is told shop changed since and to ask again', async () => {
  const n = boot();
  await n.propose({ plug: 'tracker' });
  const id = n.only().id;
  assert.deepEqual(n.only().shown, { before: ['monitoring', 'orders'], after: ['monitoring', 'orders', 'tracker'] });
  assert.match(await n.type('U0MIRA', 'unplug tool:orders'), /^Done: took `orders` out of `shop`/);
  assert.deepEqual(await n.press('proposal_apply', id, 'U0OWEN'), ['`shop` changed since this proposal: its tools are not what the card shows, so nothing was written. Ask again.']);
  assert.deepEqual(n.tools('shop'), ['monitoring']);
  assert.equal(n.history().length, 1, 'Mira\'s line alone');
  assert.equal(n.store.getProposal(id)?.state, 'pending');
});

test('an applied proposal never applies again: Owen\'s Apply after Mira\'s is told so, and the history and the record keep one line', async () => {
  const n = boot();
  await n.propose({ plug: 'tracker' });
  const id = n.only().id;
  assert.deepEqual(await n.press('proposal_apply', id, 'U0MIRA'), []);
  const before = readFileSync(n.path);
  assert.deepEqual(await n.press('proposal_apply', id, 'U0OWEN'), ['This proposal was already applied: nothing was changed.']);
  assert.deepEqual(readFileSync(n.path), before);
  assert.equal(n.history().length, 1);
  assert.deepEqual(n.records().map((l) => [l.person, l.answer]), [['slack:U0MIRA', 'done']]);
  assert.equal(n.updates().length, 1, 'the card was marked once');
});

/** An `opens` whose answer waits until `release`: `laptop` opens `notes` to Bluefin. */
function holdingAnswer() {
  let release!: () => void;
  const answered = new Promise<void>((r) => (release = r));
  const opens: Opens = async (holder) => (await answered, holder === 'laptop' ? [{ name: 'notes' }] : undefined);
  return { opens, release };
}

test('two presses of Apply at once make one change: one write, one history line, one record line; the second presser is told it is being applied', async () => {
  const held = holdingAnswer();
  const n = boot(undefined, { opens: held.opens });
  assert.deepEqual(await n.propose({ plug: 'laptop/notes' }), { text: AGENT_PROPOSED });
  const id = n.only().id;
  const both = Promise.all([n.press('proposal_apply', id, 'U0MIRA'), n.press('proposal_apply', id, 'U0OWEN')]);
  held.release();
  await both;
  // Both presses' calls are in the one fake driver: Owen's reply alone, and the card marked once, as Mira's.
  assert.deepEqual(n.calls.map((c) => [c.op, c.op === 'reply' ? (c.args[1] as { text: string }).text : (c.args[1] as { by: string }).by]), [
    ['reply', 'This proposal is being applied just now.'],
    ['update', 'U0MIRA'],
  ]);
  assert.deepEqual(n.tools('shop'), ['monitoring', 'orders', 'laptop/notes']);
  assert.equal(n.history().length, 1);
  assert.deepEqual(n.records().map((l) => [l.person, l.answer]), [['slack:U0MIRA', 'done']]);
  assert.equal(n.store.getProposal(id)?.state, 'applied');
});

test('Changed in between, while the holder answers — Owen presses Apply on Sam\'s `laptop/notes` for shop; before laptop answers, Mira takes `orders` out: nothing of Owen\'s is written, he is told shop changed since, and the proposal waits', async () => {
  const held = holdingAnswer();
  const n = boot(undefined, { opens: held.opens });
  await n.propose({ plug: 'laptop/notes' });
  const id = n.only().id;
  assert.deepEqual(n.only().shown, { before: ['monitoring', 'orders'], after: ['monitoring', 'orders', 'laptop/notes'] });
  const owen = n.press('proposal_apply', id, 'U0OWEN');
  assert.match(await n.type('U0MIRA', 'unplug tool:orders'), /^Done: took `orders` out of `shop`/);
  held.release();
  assert.deepEqual(await owen, ['`shop` changed since this proposal: its tools are not what the card shows, so nothing was written. Ask again.']);
  assert.deepEqual(n.tools('shop'), ['monitoring']);
  assert.equal(n.history().length, 1, 'Mira\'s line alone');
  assert.deepEqual(n.records().map((l) => [l.person, l.answer]), [['slack:U0MIRA', 'done']]);
  assert.deepEqual([n.store.getProposal(id)?.state, n.updates()], ['pending', []]);
});

test('a press marks the proposal\'s own card, wherever the button pressed was: Apply and an expired press alike', async () => {
  const n = boot();
  await n.propose({ plug: 'tracker' });
  const first = n.only();
  n.allow('project:shop change project:ops');
  await n.propose({ project: 'ops', plug: 'orders' });
  const second = n.only();
  const T = '1733832000.0006';
  assert.deepEqual([first.card, second.card], [{ conv: 'C0SHOP', id: 'm1', thread: T }, { conv: 'C0SHOP', id: 'm2', thread: T }]);
  const elsewhere = { conv: 'C0ELSEWHERE', id: 'x9' };
  assert.deepEqual(await n.press('proposal_apply', first.id, 'U0MIRA', elsewhere), []);
  n.clock.now = T0 + 8 * DAY;
  assert.match((await n.press('proposal_apply', second.id, 'U0SAM', elsewhere))[0]!, /^This proposal has expired/);
  assert.deepEqual(n.calls.filter((c) => c.op === 'update').map((c) => [c.args[0], (c.args[1] as { state: string }).state]), [
    [{ conv: 'C0SHOP', id: 'm1', thread: T }, 'applied'],
    [{ conv: 'C0SHOP', id: 'm2', thread: T }, 'expired'],
  ]);
});

test('Dismiss — by the asker, by somebody who could apply it, and refused for anyone else; a dismissed proposal never applies', async () => {
  const n = boot();
  await n.propose({ plug: 'tracker' });
  const own = n.only().id;
  assert.deepEqual(await n.press('proposal_dismiss', own, 'U0NORA'), ['Only the asker, or somebody who could apply it, may dismiss this proposal: it is still waiting.']);
  assert.equal(n.store.getProposal(own)?.state, 'pending');
  assert.deepEqual(await n.press('proposal_dismiss', own, 'U0SAM'), []);
  const dismissed = n.updates()[0]!;
  assert.ok(dismissed.kind === 'proposal');
  assert.deepEqual([dismissed.state, dismissed.by], ['dismissed', 'U0SAM']);
  await n.propose({ plug: 'tracker' });
  const other = n.only().id;
  assert.deepEqual(await n.press('proposal_dismiss', other, 'U0MIRA'), [], 'Mira could apply it');
  assert.equal(n.store.getProposal(other)?.state, 'dismissed');
  assert.deepEqual(await n.press('proposal_apply', own, 'U0MIRA'), ['This proposal was dismissed: nothing was changed.']);
  assert.deepEqual([n.tools('shop'), n.history()], [['monitoring', 'orders'], []]);
});

test('an expired proposal is dismissed by nobody either: the press says it expired and marks the card', async () => {
  const n = boot();
  await n.propose({ plug: 'tracker' });
  n.clock.now = T0 + 7 * DAY + 1;
  assert.match((await n.press('proposal_dismiss', n.only().id, 'U0SAM'))[0]!, /^This proposal has expired/);
  assert.equal(n.only().state, 'expired');
});

test('without CONFIG_WRITES the card\'s buttons answer that changes are off, and nothing is read or written', async () => {
  const { core, store } = setup();
  const { d, calls } = fakeDriver();
  await core.actions.proposal_apply!(click('proposal_apply', 'a1'.repeat(12), 'H', 'U0MIRA'), d);
  await core.actions.proposal_dismiss!(click('proposal_dismiss', 'a1'.repeat(12), 'H', 'U0MIRA'), d);
  assert.deepEqual(calls.map((c) => [c.op, (c.args[1] as { text: string }).text]), [['reply', CHANGES_OFF], ['reply', CHANGES_OFF]]);
  assert.equal(store.getProposal('a1'.repeat(12)), undefined);
});

// ── another node's proposal (task 6.5): Apply is the presser's own ask to `vm`, relayed ───────────────────────────────

test('Scenario: Another node\'s project changed in between — a proposal to plug `server/orders` into `vm/clientsite` waits; vm refuses it as already plugged in: Owen alone reads that, nothing is written, the card waits', async () => {
  const sent: [string, ConfigAsk][] = [];
  const n = boot(undefined, { remote: { change: async (node, ask) => (sent.push([node, ask]), { ok: false, why: '`server/orders` is already plugged into `clientsite`' }) } });
  n.allow('project:shop change node');
  assert.deepEqual(await n.propose({ project: 'vm/clientsite', plug: 'server/orders' }), { text: AGENT_PROPOSED });
  assert.equal(sent.length, 0, 'nothing reaches vm until a person presses Apply');
  const p = n.only();
  assert.deepEqual([p.node, p.project, p.asks, p.shown, p.asker], ['vm', 'clientsite', [{ on: { kind: 'project', name: 'clientsite', node: 'vm' }, edit: { plug: 'server/orders' } }], undefined, 'U0SAM']);
  const before = readFileSync(n.path);
  assert.deepEqual(await n.press('proposal_apply', p.id, 'U0OWEN'), ['`server/orders` is already plugged into `clientsite`']);
  assert.deepEqual(sent.map(([node, a]) => [node, a.from, a.person, a.speaker, a.on, a.edit]), [['vm', 'server', 'slack:U0OWEN', 'slack:U0SAM', { kind: 'project', name: 'clientsite' }, { plug: 'server/orders' }]], 'the presser\'s own ask, with no `before`');
  assert.deepEqual([readFileSync(n.path), n.history(), n.records(), n.updates(), n.only().state], [before, [], [], [], 'pending']);
});

test('Scenario: The slug taken in between — a proposal to add `clientsite` to `vm` waits; vm\'s operators add one in the files; Apply is refused saying the slug is not available on vm', async () => {
  const n = boot(undefined, { remote: { change: async () => ({ ok: false, why: 'the slug `clientsite` is not available on `vm`' }) } });
  n.allow('project:shop change node');
  assert.deepEqual(await n.propose({ add: { node: 'vm', slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: ['server/monitoring'] } }), { text: AGENT_PROPOSED });
  assert.deepEqual(n.only().asks, [{ on: { kind: 'node', name: '', node: 'vm' }, edit: { add: { slug: 'clientsite', organisation: 'bluefin', repos: ['bluefin/clientsite'], plug: ['server/monitoring'] } } }]);
  assert.deepEqual(await n.press('proposal_apply', n.only().id, 'U0OWEN'), ['the slug `clientsite` is not available on `vm`']);
  assert.equal(n.only().state, 'pending');
});

test('another node\'s proposal: no answer by the deadline is the presser\'s to read and the card waits; an answer marks the card; with nothing to carry it, `not reachable yet`', async () => {
  const answers: ({ ok: true; answer: string } | { ok: false; why: string })[] = [{ ok: false, why: 'no answer from `vm` by the deadline' }, { ok: true, answer: 'Done: plugged `server/orders` into `clientsite`.' }];
  const n = boot(undefined, { remote: { change: async () => answers.shift()! } });
  n.allow('project:shop change node');
  await n.propose({ project: 'vm/clientsite', plug: 'server/orders' });
  const id = n.only().id;
  assert.deepEqual(await n.press('proposal_apply', id, 'U0OWEN'), ['no answer from `vm` by the deadline']);
  assert.equal(n.only().state, 'pending');
  assert.deepEqual(await n.press('proposal_apply', id, 'U0OWEN'), []);
  const card = n.updates()[0]!;
  assert.ok(card.kind === 'proposal');
  assert.deepEqual([card.state, card.by, card.note, card.proposal.node], ['applied', 'U0OWEN', 'Done: plugged `server/orders` into `clientsite`.', 'vm']);
  const alone = boot();
  alone.allow('project:shop change node');
  await alone.propose({ project: 'vm/clientsite', plug: 'server/orders' });
  assert.deepEqual(await alone.press('proposal_apply', alone.only().id, 'U0OWEN'), ['not reachable yet: nothing was asked of `vm`']);
  assert.equal(alone.only().state, 'pending');
});

test('another node\'s seam failing is no answer: the presser alone is told and the card waits; a typist is told the same', async () => {
  const n = boot(undefined, { remote: { change: async () => { throw new Error('the link broke'); } } });
  n.allow('project:shop change node');
  await n.propose({ project: 'vm/clientsite', plug: 'server/orders' });
  const no = 'no answer from `vm`: nothing was changed there that this node knows of';
  assert.deepEqual(await n.press('proposal_apply', n.only().id, 'U0OWEN'), [no]);
  assert.deepEqual([n.only().state, n.updates()], ['pending', []]);
  assert.equal(await n.type('U0MIRA', 'plug tool:notes into project:vm/clientsite'), no);
});

test('another node\'s proposal is dismissed by its asker or one of this node\'s operators, which this node can judge; nobody else', async () => {
  const n = boot();
  n.allow('project:shop change node');
  await n.propose({ project: 'vm/clientsite', plug: 'server/orders' });
  const id = n.only().id;
  assert.deepEqual(await n.press('proposal_dismiss', id, 'U0NORA'), ["Only the asker, or one of this node's operators, may dismiss a proposal another node decides: it is still waiting."]);
  assert.deepEqual(await n.press('proposal_dismiss', id, 'U0OWEN'), []);
  assert.equal(n.only().state, 'dismissed');
});

test('Scenario: Asked by a colleague (proposal-inbox) — the agent\'s card is in Sam\'s thread and in the direct conversation of each operator who has one; Mira\'s Apply there marks both cards as applied by her; an operator who cannot be reached stops nothing', async () => {
  const n = boot(undefined, { inbox: true });
  assert.deepEqual(await n.propose({ plug: 'tracker' }), { text: AGENT_PROPOSED });
  const p = n.only();
  assert.deepEqual(n.direct.map((d) => [d.user, d.view.kind, (d.view as { state: string }).state]), [['U0MIRA', 'proposal', 'pending']], 'Owen has no direct conversation: skipped');
  assert.deepEqual(p.copies, [{ conv: 'DU0MIRA', id: 'd1' }]);
  // Mira presses the copy in her direct conversation.
  assert.deepEqual(await n.press('proposal_apply', p.id, 'U0MIRA', { conv: 'DU0MIRA', id: 'd1' }), []);
  assert.deepEqual(n.tools('shop'), ['monitoring', 'orders', 'tracker']);
  assert.deepEqual(n.shown, [
    { key: SESSION, ref: { conv: 'C0SHOP', id: 'm1' }, state: 'applied' },
    { key: SESSION, ref: { conv: 'DU0MIRA', id: 'd1' }, state: 'applied' },
  ]);
});

test('Scenario: Asked by the operator (proposal-inbox) — in a thread where Mira herself spoke the turn she gets no second card', async () => {
  const n = boot(undefined, { inbox: true });
  assert.deepEqual(await n.propose({ plug: 'tracker' }, MIRA_SESSION), { text: AGENT_PROPOSED });
  assert.deepEqual([n.direct, n.only().copies], [[], undefined]);
});

test('Scenario: An operator and a colleague (proposal-inbox) — what waits is one list: Mira\'s has every proposal she could decide, the older first, Sam\'s has none; a decided or expired one is in nobody\'s; reading it records nothing', async () => {
  const n = boot();
  await n.propose({ plug: 'tracker' });
  n.clock.now = T0 + 60_000;
  n.allow('project:shop change project:ops');
  await n.propose({ project: 'ops', plug: 'orders' });
  const list = (user: string) => waiting({ user, home: H }, n.changes).map((v) => [v.proposal.project, v.proposal.edits, v.state]);
  assert.deepEqual(list('U0MIRA'), [['shop', [{ plug: 'tracker' }], 'pending'], ['ops', [{ plug: 'orders' }], 'pending']]);
  assert.deepEqual(list('U0SAM'), []);
  assert.deepEqual(n.records(), []);
  await n.press('proposal_dismiss', n.only().id, 'U0MIRA');
  assert.deepEqual(list('U0MIRA').map((r) => r[0]), ['shop']);
  n.clock.now = T0 + 8 * DAY;
  assert.deepEqual(list('U0MIRA'), []);
});

test('Scenario: A proposal made in Slack, decided on the page (proposal-inbox) — decided from the web chat, the record names the asker as the Slack person they are, the Slack card says who applied it in words, and a card that cannot be rewritten loses nothing', async () => {
  const n = boot(undefined, { inbox: true });
  await n.propose({ plug: 'tracker' });
  const p = n.only();
  n.allow('web:owen change project:shop');
  // The web chat's composition over the same node, as the page Node presses: Slack is the installation's default surface.
  const web: ChangesChat = { ...n.changes, surface: 'web', defaultSurface: 'slack' };
  const r = await applyProposal(p.id, { user: 'owen' }, web);
  assert.ok(r.card?.kind === 'proposal');
  assert.deepEqual([r.card.state, r.card.by, r.card.note?.slice(0, 60)], ['applied', undefined, 'by owen in the web chat. Done: plugged `tracker` into `shop`']);
  assert.deepEqual(n.records().map((l) => [l.person, l.speaker, l.on, l.answer]), [['web:owen', 'slack:U0SAM', 'project:shop', 'done']]);
  // The surface of the proposal's cards is gone: the driver throws at once. The decision stands, and nothing is thrown.
  const gone: ChangesChat = { ...web, inbox: { ...web.inbox!, show: () => { throw new Error('surface slack is not available on this installation'); } } };
  await showDecision(r, gone, undefined, async () => {});
  assert.equal(n.store.getProposal(p.id)?.state, 'applied');
});

test('an undo proposed for another project needs the node (proposal-inbox): a rule on that project lets its tools be proposed, not its last change undone, which may be its add', async () => {
  const n = boot();
  n.allow('project:shop change project:ops');
  assert.deepEqual(await n.propose({ project: 'ops', plug: 'orders' }), { text: AGENT_PROPOSED });
  const r = await n.propose({ project: 'ops', undo: true });
  assert.equal(r.isError, true);
  assert.match(r.text, /this one is a change of the node .*another project's last change undone/);
  n.allow('project:shop change node');
  assert.deepEqual(await n.propose({ project: 'ops', undo: true }), { text: AGENT_PROPOSED });
});
