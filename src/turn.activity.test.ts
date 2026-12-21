// The node's activity from the turn engine (OpenSpec topology-map D5), over the real engine with a scripted session
// factory: a turn publishes its real start and end, `busyProjects` says which run now, and a call of one of the
// project's own MCP entries is published by its server's name, the bot's own servers not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Config } from './config.js';
import { Store } from './state.js';
import { QueueJournal } from './queuejournal.js';
import { UsageLog } from './metering.js';
import { FeedbackLog } from './feedback.js';
import type { ProjectConfig, RegistryRef } from './projects.js';
import type { openChat } from './tasks.js';
import { createTurnEngine } from './turn.js';
import { createActivity, type Activity } from './activity.js';

const SHOP = { slug: 'shop', repos: ['Acme/shop'], mcp: [{ name: 'tracker', url: 'https://tracker.example/mcp' }, { name: 'grafana.prod', url: 'https://grafana.example/mcp' }] } as ProjectConfig;
const reg = { current: { projects: [SHOP] } } as unknown as RegistryRef;

test('a one-off ask: started, then ended; busy while it runs; a call of its own MCP entry, by name; the bot\'s servers not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aven-activity-'));
  const cfg = { sandbox: { namePrefix: 'proj-', workDir: '/w', autoStopMinutes: 30 } } as unknown as Config;
  const bus = createActivity();
  const seen: Activity[] = [];
  bus.subscribe((a) => seen.push(a));
  let busyInside: string[] = [];
  let engine: ReturnType<typeof createTurnEngine>;
  // The session the engine opens: what the test scripts, and a no-op for whatever else the engine asks of it.
  const open = (async (_c: unknown, _s: unknown, opts: { onTool?: (server: string) => void }) => {
    const scripted: Record<string, unknown> = {
      ask: async () => {
        busyInside = engine.busyProjects();
        opts.onTool?.('tracker');
        opts.onTool?.('host');
        opts.onTool?.('grafana_prod'); // the CLI's form of `grafana.prod`
        return 'answered';
      },
      close: async () => {},
    };
    return new Proxy(scripted, { get: (t, p) => (p in t ? t[p as string] : p === 'then' ? undefined : () => undefined) });
  }) as unknown as typeof openChat;
  engine = createTurnEngine(cfg, new Store(join(dir, 'state.json')), reg, {
    openChat: open,
    journal: new QueueJournal(join(dir, 'queue.jsonl')),
    usageLog: new UsageLog(join(dir, 'usage')),
    feedbackLog: new FeedbackLog(join(dir, 'feedback')),
    activity: bus,
  });
  assert.equal(await engine.runAsk('cmd:U1:shop', SHOP, 'what is open?'), 'answered');
  assert.deepEqual(busyInside, ['shop']);
  assert.deepEqual(engine.busyProjects(), [], 'none after it ended');
  assert.deepEqual(seen, [
    { kind: 'turn', project: 'shop', state: 'started' },
    { kind: 'tool', project: 'shop', server: 'tracker' },
    { kind: 'tool', project: 'shop', server: 'grafana.prod' },
    { kind: 'turn', project: 'shop', state: 'ended' },
  ]);
});
