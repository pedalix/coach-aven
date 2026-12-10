// The Worker in front of the hub (design D3; `hub-open-network`, N2): `wss://<hub>/connect?as=<name>`
// goes to the Durable Object; `/health` and the directory (`GET /orgs/<name>`) are answered here; nothing
// else is served. Both are wrapped for Sentry: uncaught errors and the hub's warnings reach it when the
// Worker has a SENTRY_DSN secret (report.ts); without one the wrappers do nothing.
import { instrumentDurableObjectWithSentry, withSentry } from '@sentry/cloudflare';
import { INSTALLATION_RE } from '../../src/messaging/protocol.js';
import { orgEntry, parseHubConfig, type HubConfig } from './config.js';
import { Hub as HubObject, type Env } from './hub.js';
import { log, sentryOptions } from './report.js';

export const Hub = instrumentDurableObjectWithSentry((env: Env) => sentryOptions(env), HubObject);

/** The configuration, or undefined when it does not parse: logged with what is wrong, as the object logs it. */
function config(env: Env): HubConfig | undefined {
  try {
    return parseHubConfig(env.HUB_CONFIG);
  } catch (e) {
    log('error', 'hub.config.invalid', { error: e instanceof Error ? e.message : String(e) });
    return undefined;
  }
}

export default withSentry((env: Env) => sentryOptions(env), {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/connect') {
      // The name a connection claims. Checked here; a missing one goes on, so that a version-1 bot meets
      // `unsupported version` at its `auth` instead of an HTTP error it cannot explain.
      const as = url.searchParams.get('as');
      if (as !== null && !INSTALLATION_RE.test(as)) return new Response('bad name', { status: 400 });
      // One object for every installation today; `idFromName(as)` gives each its own when the hub needs it.
      return env.HUB.get(env.HUB.idFromName('hub')).fetch(request);
    }
    if (url.pathname === '/health') {
      // Healthy means it can admit anyone: a configuration that does not parse (the version-1 shape, a
      // misspelt key, a bad organisation entry) admits nobody, so the check a deploy waits for fails on it.
      return config(env) ? new Response('ok') : new Response('bad config', { status: 503 });
    }
    if (url.pathname.startsWith('/orgs/') && request.method === 'GET') {
      // The directory (OpenSpec `organisation-membership`, D3): the entry the hub's operator wrote, without
      // authentication and without waking the object. Any other name, and `/orgs/` itself, gets the 404 every
      // unknown path gets, so the directory lists nothing and says nothing of the installations' names.
      const cfg = config(env);
      if (!cfg) return new Response('bad config', { status: 503 });
      const entry = orgEntry(cfg, url.pathname.slice('/orgs/'.length));
      if (entry) return new Response(JSON.stringify(entry), { headers: { 'content-type': 'application/json' } });
    }
    return new Response('not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>);
