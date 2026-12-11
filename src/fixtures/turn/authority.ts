// A node with the rules on, for the tests of the per-call seam and the approval (OpenSpec session-authority 5.1–5.3)
// and of a session's plugged tools (shared-tools 2.3, 2.4, 7.3): a scratch installation directory with its
// state.json, the authority `rulesAtBoot` gives over it (as the composition root builds it with RULES=1), and the
// real turn engine over a scripted session factory and a recording chat driver — no Slack, no sandbox. A session's
// `ask` runs the test's script with the routes the engine opened the session with, and calls them as the CLI does:
// one JSON-RPC message at a time through `handle`.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuthority, type Authority, type Organisations, type RemoteTools } from '../../authority.js';
import type { ChatDriver, ConvTarget, MsgRef } from '../../chat/driver.js';
import type { MessageView } from '../../chat/views.js';
import type { Config } from '../../config.js';
import { DraftStore } from '../../drafts.js';
import { avenSessionValue } from '../../gwtoken.js';
import { FeedbackLog } from '../../feedback.js';
import type { HostRouter } from '../../hostrouter.js';
import type { HostServerRoute, JsonRpc } from '../../hosttools.js';
import { UsageLog } from '../../metering.js';
import type { ProjectConfig, ProjectsRegistry, RegistryRef } from '../../projects.js';
import { QueueJournal } from '../../queuejournal.js';
import type { RecordLine } from '../../record.js';
import { parseRule, type RuleText } from '../../rules.js';
import { rulesAtBoot, type NodeSettings } from '../../ruletable.js';
import { Store } from '../../state.js';
import type { ChatSession, openChat } from '../../tasks.js';
import { createTurnEngine, type TurnEngine, type TurnOpts } from '../../turn.js';

export const TZ = 'UTC';
const cfg = { sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 30 } } as unknown as Config;

/** What a session's script can do: call a route's function, or list a route's tools, as the CLI would. */
export interface Agent {
  routes: readonly HostServerRoute[];
  call(server: string, fn: string, args?: unknown): Promise<JsonRpc | undefined>;
  list(server: string): Promise<JsonRpc | undefined>;
}
export type Script = (agent: Agent) => Promise<string>;

export interface NodeOpts {
  settings: NodeSettings;
  registry: ProjectsRegistry;
  /** state.json as it is at boot. */
  state?: Record<string, unknown>;
  /** The router the engine asks for a session's routes (the bot's composition root passes the real one). */
  router?: (reg: RegistryRef) => HostRouter;
  organisations?: Organisations;
  /** What the kept catalogue says of other nodes' tools (whether one is risky), as the authority reads it. */
  remote?: RemoteTools;
  /** The rules off: no authority, as without RULES=1. */
  noRules?: true;
  /** A restart's reattach: what the session's `adoptInflight` does with its routes. */
  adopt?: (agent: Agent) => Promise<{ ok: boolean; status: string; text: string }>;
}

export interface TestNode {
  dir: string;
  store: Store;
  engine: TurnEngine;
  authority?: Authority;
  reg: RegistryRef;
  posts: { to: ConvTarget; view: MessageView; id: string }[];
  updates: { to: MsgRef; view: MessageView }[];
  /** The routes the last session opened for `key` got. */
  routes(key: string): readonly HostServerRoute[];
  /** What the last session opened for `key` was opened with: the sandbox's MCP entries, and the servers the bot serves it, as the session registers them. */
  opened(key: string): { mcp: unknown; hostServers: { name: string; timeoutMs?: number }[] } | undefined;
  /** One live turn on `key` in `project`; its session's ask runs `script`. */
  turn(key: string, project: ProjectConfig, script: Script, o?: { asker?: string; thread?: string; opts?: TurnOpts }): Promise<void>;
  /** One `/aven <question>` answer on `key` (the engine's runAsk); its session's ask runs `script`. */
  ask(key: string, project: ProjectConfig, script: Script): Promise<string>;
  /** What the next session ask runs, for a turn the engine starts itself (a replay). */
  script(s: Script): void;
  /** The node's record, every line in order. */
  lines(): RecordLine[];
  /** A rule written in the chat by `person` (`allow`), through the authority: it must be kept. */
  allow(person: string, rule: string): void;
  /** A rule taken back in the chat by `person` (`revoke`), through the authority: it must be done. */
  revoke(person: string, rule: string): void;
  /** The first question view still waiting: its qid. */
  question(): Promise<string>;
  /** Once `count` question views wait: their qids, in the order they were posted. */
  questions(count: number): Promise<string[]>;
  /** A driver that delivers to this node's lists, for a recovery. */
  driver: ChatDriver;
}

let seq = 0;
const call = (routes: readonly HostServerRoute[]): Agent => {
  const route = (name: string) => {
    const r = routes.find((x) => x.name === name);
    assert.ok(r, `no route ${name}: ${routes.map((x) => x.name).join(', ')}`);
    return r;
  };
  return {
    routes,
    call: async (server: string, fn: string, args?: unknown) =>
      route(server).handle({ jsonrpc: '2.0', id: ++seq, method: 'tools/call', params: { name: fn, ...(args !== undefined ? { arguments: args } : {}) } }, { requestId: `req-${seq}` }),
    list: async (server: string) => route(server).handle({ jsonrpc: '2.0', id: ++seq, method: 'tools/list' }),
  };
};

export const until = async (cond: () => boolean, what = 'the condition'): Promise<void> => {
  for (let i = 0; i < 500; i++) {
    if (cond()) return;
    await new Promise((r) => setImmediate(r));
  }
  assert.fail(`never: ${what}`);
};

export function testNode(o: NodeOpts): TestNode {
  const dir = mkdtempSync(join(tmpdir(), 'aven-seam-'));
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ projects: {}, ...(o.state ?? {}) }));
  const store = new Store(join(dir, 'state.json'));
  const reg = { current: o.registry } as RegistryRef;
  const booted = o.noRules ? undefined : rulesAtBoot(true, store, o.settings, { AVEN_DIR: dir });
  const authority = booted
    ? createAuthority({ settings: o.settings, registry: () => reg.current, state: store, journal: booted.journal, record: booted.record, clock: () => Date.now(), tz: TZ, ...(o.organisations ? { organisations: o.organisations } : {}), ...(o.remote ? { remote: o.remote } : {}) })
    : undefined;

  const opened = new Map<string, readonly HostServerRoute[]>();
  const openedWith = new Map<string, { mcp: unknown; hostServers: { name: string; timeoutMs?: number }[] }>();
  let script: Script = async () => 'Done.';
  const open = (async (_cfg: unknown, _store: unknown, opts: { slug: string; hostServers?: HostServerRoute[]; avenSession?: string; mcp?: unknown; onOpen?: (info: { sessionKey: string; cmdId: string }) => void }) => {
    const routes = opts.hostServers ?? [];
    opts.onOpen?.({ sessionKey: 'claude-sess-1-1', cmdId: '41' }); // as a session that opened: its record, its owner
    // A session carries its key as `avenSession` (gwtoken.ts): the routes it got are kept under it.
    opened.set(String(opts.avenSession), routes);
    openedWith.set(String(opts.avenSession), { mcp: opts.mcp ?? null, hostServers: routes.map((r) => ({ name: r.name, ...(r.timeoutMs !== undefined ? { timeoutMs: r.timeoutMs } : {}) })) });
    const chat: ChatSession = {
      ask: async () => script(call(routes)),
      sessionId: () => 'sess-1',
      attachInfo: () => ({ sessionKey: 'claude-sess-1-1', cmdId: '41' }),
      adoptInflight: async () => (o.adopt ? o.adopt(call(routes)) : { ok: true, status: 'ok', text: 'Recovered.' }),
      contextLost: () => false,
      lastUsage: () => undefined,
      ingest: async () => ({ preamble: '', skipped: [] }),
      collectOutbox: async () => ({ files: [], skipped: [] }),
      close: async () => {},
      setIdleNotify: () => {},
      hasLedger: () => false,
      injectRefusal: () => 'spawned without the message ledger',
      backgroundTasks: () => [],
      pendingTurnTakenUp: () => false,
      inject: async () => ({ kind: 'refused', reason: 'spawned without the message ledger' }),
      recoverInjected: async () => ({ kind: 'refused', reason: 'spawned without the message ledger' }),
      idleState: () => ({ background: 0, injected: 0, selfTurn: false }),
      processEnded: () => {},
    } as unknown as ChatSession;
    return chat;
  }) as unknown as typeof openChat;

  const engine = createTurnEngine(cfg, store, reg, {
    openChat: open,
    journal: new QueueJournal(join(dir, 'queue.jsonl')),
    usageLog: new UsageLog(join(dir, 'usage')),
    feedbackLog: new FeedbackLog(join(dir, 'feedback')),
    drafts: new DraftStore(join(dir, 'drafts')),
    surface: 'slack',
    ...(o.router ? { hostRoutes: o.router(reg) } : {}),
    ...(authority ? { authority } : {}),
  });

  const posts: TestNode['posts'] = [];
  const updates: TestNode['updates'] = [];
  let n = 0;
  const driver = {
    post: async (to: ConvTarget, view: MessageView) => {
      const id = `1733832000.${String(++n).padStart(6, '0')}`;
      posts.push({ to, view, id });
      return { conv: to.conv, id };
    },
    update: async (to: MsgRef, view: MessageView) => void updates.push({ to, view }),
    mark: async () => {},
    permalink: async () => undefined,
  } as unknown as ChatDriver;

  const read = (path: string): string[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : []);

  return {
    dir,
    store,
    engine,
    ...(authority ? { authority } : {}),
    reg,
    posts,
    updates,
    routes: (key) => opened.get(avenSessionValue(key)) ?? [],
    opened: (key) => openedWith.get(avenSessionValue(key)),
    async turn(key, project, s, t = {}) {
      script = s;
      const opts: TurnOpts = { ...(t.asker ? { asker: t.asker } : {}), ...(t.opts ?? {}) };
      await engine.liveTurn(driver, `C0${project.slug.toUpperCase()}`, undefined, t.thread, key, project, 'what changed in checkout?', undefined, opts);
    },
    async ask(key, project, s) {
      script = s;
      return engine.runAsk(key, project, 'what changed in checkout?');
    },
    script(s) {
      script = s;
    },
    lines() {
      const d = join(dir, 'record');
      return existsSync(d) ? readdirSync(d).sort().flatMap((f) => read(join(d, f)).map((l) => JSON.parse(l) as RecordLine)) : [];
    },
    allow(person, rule) {
      assert.ok(authority, 'the rules are on');
      const r = parseRule(rule, Date.now(), TZ) as RuleText | { error: string };
      assert.ok(!('error' in r), rule);
      const done = authority.change({ id: `allow-${rule}`, from: o.settings.installation, person, speaker: person, act: 'change', on: r.on, edit: { allow: r } }, 'chat');
      assert.ok(done.ok, `${rule}: ${done.ok ? '' : done.why}`);
    },
    revoke(person, rule) {
      assert.ok(authority, 'the rules are on');
      const r = parseRule(rule, Date.now(), TZ) as RuleText | { error: string };
      assert.ok(!('error' in r), rule);
      const done = authority.change({ id: `revoke-${rule}`, from: o.settings.installation, person, speaker: person, act: 'change', on: r.on, edit: { revoke: r } }, 'chat');
      assert.ok(done.ok, `${rule}: ${done.ok ? '' : done.why}`);
    },
    async question() {
      return (await this.questions(1))[0]!;
    },
    async questions(count) {
      // A question still open: its card not closed since, and registered — an agent's question is found by `get`; a
      // risky call's approval is hidden from that path, and reads as answered there until its card closes.
      const waiting = (): string[] => {
        const closed = new Set(updates.map((u) => u.to.id));
        return posts
          .filter((p) => p.view.kind === 'question' && !p.view.done && !closed.has(p.id))
          .map((p) => (p.view as { qid: string }).qid)
          .filter((q) => engine.questions.get(q) !== undefined || engine.questions.isCompleted(q));
      };
      await until(() => waiting().length >= count, `${count} questions wait`);
      return waiting().slice(0, count);
    },
    driver,
  };
}

/** The text of an MCP answer's result, and whether it is a tool error. */
export function resultOf(m: JsonRpc | undefined): { text: string; isError: boolean } {
  const r = (m as { result?: { content?: { text?: string }[]; isError?: boolean } } | undefined)?.result;
  assert.ok(r, `no result: ${JSON.stringify(m)}`);
  return { text: (r.content ?? []).map((c) => c.text ?? '').join('\n'), isError: r.isError === true };
}
