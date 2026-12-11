// What a session of each project of the prod- and home-shaped registries (src/fixtures/projects/) registers with
// its `claude` process, and what its sandbox's MCP configuration holds: the servers the bot serves over the control
// channel (the `initialize` frame's `sdkMcpServers` and their timeouts), each server's answer to the handshake and
// to `tools/list`, and the `mcpServers` object `seedMcpConfig` writes into `/root/.mcp-config.json`. For a person's
// thread and for a shadow conversation of each project.
//
// `<shape>.json` beside this file was recorded ONCE, with the router as it was before plugged tools and the
// per-call seam (OpenSpec shared-tools 2.3, session-authority 5.1), and is never re-recorded: hostrouter.test.ts
// holds today's code to it (shared-tools *Without tools nothing changes*, host-tools *Nothing is registered
// without the gate*). The sources table is a stub that names the method it was asked: what is pinned is which
// server answers, not the sources tools' own text.
import { join } from 'node:path';
import { initializeFrame } from '../../claudeSession.js';
import { createHostRouter, type HostRouterDeps } from '../../hostrouter.js';
import type { JsonRpc } from '../../hosttools.js';
import { buildMcpServers } from '../../mcp.js';
import type { Messaging } from '../../messaging/service.js';
import { loadProjects } from '../../projects.js';

export const SHAPES = ['prod-shaped', 'home-shaped'] as const;
export type Shape = (typeof SHAPES)[number];

/** The environment each shape loads in (as src/projects.test.ts loads them). */
export const SHAPED_ENV: Record<Shape, Record<string, string>> = {
  'prod-shaped': { BITBUCKET_TOKEN: 'bb-token', GATEWAY_OAUTH_ID: 'cid-server', GATEWAY_OAUTH_SECRET: 'sec-server', REGISTRY_TOKEN: 'reg-token' },
  'home-shaped': {},
};

export const recordedPath = (shape: Shape): string => new URL(`./${shape}.json`, import.meta.url).pathname;
const registryPath = (shape: Shape): string => join(new URL('../projects/', import.meta.url).pathname, shape, 'registry.json');

/** A thread of a person, and a shadow conversation answering another agent's task. */
const KEYS = (slug: string): string[] => ['thread:1733832000.1234', `a2a:home:${'a'.repeat(24)}:${slug}`];

const fakeMessaging = {} as Messaging; // listing the tools calls nothing of the service
const stubSources: NonNullable<HostRouterDeps['sources']> = async (m) => ({ jsonrpc: '2.0', id: m.id ?? null, result: { sources: m.method } });

/** What every session of the shape registers, in the router built with `extra` (today: nothing). */
export async function sessionsOf(shape: Shape, extra: Partial<HostRouterDeps> = {}): Promise<unknown> {
  const env = SHAPED_ENV[shape];
  const reg = loadProjects(registryPath(shape), env);
  const router = createHostRouter({ replicaPath: () => '/nonexistent/store.sqlite', sources: stubSources, messaging: () => fakeMessaging, laterTurns: () => ({ count: 0 }), ...extra });
  const out: Record<string, unknown> = {};
  for (const p of reg.projects) {
    const sessions: Record<string, unknown> = {};
    for (const key of KEYS(p.slug)) {
      const routes = router.routesFor({ slug: p.slug, conversationKey: key }, p);
      const servers = [];
      for (const r of routes) {
        const ask = async (m: JsonRpc) => r.handle(m, { requestId: 'req-1' });
        servers.push({
          name: r.name,
          timeoutMs: r.timeoutMs ?? null,
          initialize: await ask({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
          list: await ask({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        });
      }
      sessions[key] = { initialize: initializeFrame(routes, 'init-1'), servers };
    }
    out[p.slug] = { sessions, sandboxMcpConfig: p.mcp?.length ? { mcpServers: buildMcpServers(p.mcp, env) } : null };
  }
  return out;
}

export const asRecorded = (x: unknown): string => `${JSON.stringify(x, null, 2)}\n`;
