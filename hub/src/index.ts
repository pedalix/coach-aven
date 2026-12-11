// The Worker in front of the hub (design D3; `hub-open-network`, N2): `wss://<hub>/connect?as=<name>`
// goes to the Durable Object; `/health`, the directory (`GET /orgs/<name>`) and the sign-in page's question
// (`/signin`, signin.ts) are answered here, and only a confirmed sign-in answer is handed to the object; nothing
// else is served. Both are wrapped for Sentry: uncaught errors and the hub's warnings reach it when the
// Worker has a SENTRY_DSN secret (report.ts); without one the wrappers do nothing.
import { instrumentDurableObjectWithSentry, withSentry } from '@sentry/cloudflare';
import { INSTALLATION_RE } from '../../src/messaging/protocol.js';
import { orgEntry, parseHubConfig, type HubConfig } from './config.js';
import { Hub as HubObject, type Env } from './hub.js';
import { log, sentryOptions } from './report.js';
import { answerOf, confirmed, donePage, nothingPage, PAGE_HEADERS, questionPage, SIGNIN_BODY_MAX } from './signin.js';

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

const page = (status: number, html: string): Response => new Response(html, { status, headers: PAGE_HEADERS });

/** A posted form, read no further than `max` bytes; undefined past it, or when the body is no form. */
async function formWithin(request: Request, max: number): Promise<URLSearchParams | undefined> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded')) return undefined;
  if (Number(request.headers.get('content-length') ?? 0) > max) return undefined;
  const reader = request.body?.getReader();
  if (!reader) return new URLSearchParams();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return new URLSearchParams(new TextDecoder().decode(bytes));
}

/**
 * The sign-in page (OpenSpec `organisation-membership`, D5; signin.ts). A provider's answer, redirected or posted,
 * gets the question, from this Worker alone. Only the question's own form is handed to the object, which passes
 * the answer to the live connection of the installation its state names; and every such request gets the same
 * page, whether a node took it, none was connected, or the state named none. Nothing here logs: the address and
 * the form carry the code.
 */
async function signInPage(request: Request, url: URL, env: Env): Promise<Response> {
  if (request.method === 'GET') {
    const answer = answerOf(url.searchParams);
    return answer ? page(200, questionPage(answer)) : page(400, nothingPage());
  }
  const form = await formWithin(request, SIGNIN_BODY_MAX);
  const answer = form && answerOf(form);
  if (!form || !confirmed(form)) return answer ? page(200, questionPage(answer)) : page(400, nothingPage());
  if (answer) {
    try {
      await env.HUB.get(env.HUB.idFromName('hub')).fetch(new Request('https://hub.invalid/signin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(answer) }));
    } catch (e) {
      // Without the answer's words: the error is the object's or the runtime's, and names no code.
      log('warn', 'hub.signin.failed', { error: e instanceof Error ? e.name : 'error' });
    }
  }
  return page(200, donePage());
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
    if (url.pathname === '/signin' && (request.method === 'GET' || request.method === 'POST')) return signInPage(request, url, env);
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
