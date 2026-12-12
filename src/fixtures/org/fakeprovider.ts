// A fake identity provider that a node signs in against (OpenSpec `organisation-membership`, tasks 3.2 and 5): an
// in-process HTTPS server on a loopback port, with discovery, keys, an authorization endpoint that signs a
// configured person in at once (no page), and a token endpoint for the code with PKCE and for refreshes. A public
// client only: no secret, the client id in the body. It signs ID tokens with a key it makes at start, and serves TLS
// with a certificate it makes at start (`selfsigned.ts`): an entry's issuer is `https` or nothing (`src/org/entry.ts`).
//
// `src/fixtures/org/provider.ts` is the in-memory provider of the pure tests (tokens and a counting `fetch`); this one
// is the provider of a round trip, for `src/oidc.ts` and `src/org/node.ts`: the node's real HTTP client talks to it,
// the test's "browser" follows its redirect to the node's loopback listener, and its switches stand for what an
// organisation does at its provider: disable a person, refuse a refresh, renew without an ID token, be unreachable,
// sign tokens that a node must refuse, or leave out `auth_time` as Cloudflare Access does (`claims`). Everything it issued is kept in `issued`, so that a test can show that no code, token or
// refresh token reaches a log line.
//
// It is a test fixture, and it refuses to listen on anything but a loopback address. By hand, for a smoke run:
//
//   node --import tsx src/fixtures/org/fakeprovider.ts --port 8443 --issuer-path /bluefin \
//     --person owen@bluefin.example:staff,operators --person mira@bluefin.example:staff --ca-file /tmp/fake-ca.pem
//
// prints what an entry says of a provider (the five fields of `src/org/entry.ts`, the flags of `aven org provider`)
// as one JSON line on start; a node that signs in against it needs `NODE_EXTRA_CA_CERTS` set to the certificate file, and a browser has to accept the
// certificate once. The first `--person` is the one the authorization endpoint signs in, unless the browser's
// address names another with `&login_hint=<e-mail>`.
import { createHash, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PROVIDER_FIELDS, type OrgProvider, type ProvidedEntry } from '../../org/entry.js';
import { providerAt, testOrg, type TestOrg } from './orgs.js';
import { jws, newKey } from './provider.js';
import { selfSigned } from './selfsigned.js';

export interface FakePerson {
  email: string;
  groups?: string[];
}

export interface FakeProviderOptions {
  /** The people it knows; the first is signed in by the authorization endpoint until `signInAs` says otherwise. */
  people: FakePerson[];
  /** 0 (the default) for any free port. */
  port?: number;
  /** A loopback address: 127.0.0.1 (the default), another of 127/8, ::1 or `localhost`. Anything else is refused. */
  host?: string;
  /** The issuer's path on the server, `/bluefin` say; the default is `/` + the entry's name. */
  issuerPath?: string;
  /** The organisation's name and the entry's provider fields; `name` defaults to the issuer path's last segment, else `bluefin`. */
  name?: string;
  clientId?: string;
  operators?: string;
  groupsClaim?: string;
  signInHours?: number;
  /** Whether discovery lists `offline_access` (default yes). Without it, a refresh token is given at every sign-in, as Cognito does. */
  offlineAccess?: boolean;
  /** The provider's clock (ms): the tokens' `iat` and `auth_time`. */
  now?: () => number;
}

export interface FakeIdp {
  issuer: string;
  /** What an entry says of it: the five fields, defaults filled in. */
  provider: OrgProvider;
  /** An organisation whose entry names it, its key with it: to admit nodes, remove them, sign the next entry. */
  org: TestOrg;
  /** That organisation's first entry. */
  entry: ProvidedEntry;
  /** The TLS certificate (PEM), its own authority. */
  ca: string;
  /** A `fetch` that trusts the certificate, for loopback addresses only; plain `http` goes to the global one. */
  fetch: typeof fetch;
  /** A browser: GET the address and follow redirects, the provider's to the node's loopback listener included. */
  browse(url: string | URL): Promise<Response>;
  /** Who the authorization endpoint signs in from now on. */
  signInAs(email: string): void;
  /** The organisation disables a person: no new sign-in, no refresh. */
  disable(email: string): void;
  /** A refresh is refused (`invalid_grant`), whoever asks. */
  refuseRefresh: boolean;
  /** A refresh is answered without an ID token (an access token and a refresh token only). */
  refreshWithoutIdToken: boolean;
  /** Every connection is dropped, as a provider that cannot be reached. */
  unreachable: boolean;
  /** Claims that replace (or, as `undefined`, remove) those of every ID token issued from now on. */
  claims: Record<string, unknown>;
  /** Every code, ID token, access token and refresh token it handed out. */
  issued: string[];
  /** What it was asked: the authorization requests' and the token requests' parameters (the PKCE verifiers among them). */
  requests: { authorize: URLSearchParams[]; token: URLSearchParams[] };
  close(): Promise<void>;
}

const LOOPBACK = (host: string): boolean => host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
const s256 = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');
const draw = (kind: string): string => `${kind}-${randomBytes(18).toString('base64url')}`;

/** A `fetch` over node:https that trusts `ca`, for loopback hosts only: a test reaches no other network. */
function trustingFetch(ca: string): typeof fetch {
  return async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!LOOPBACK(url.hostname.replace(/^\[|\]$/g, ''))) throw new TypeError(`the fake provider's fetch reaches loopback addresses only, not ${url.host}`);
    if (url.protocol === 'http:') return fetch(url, init);
    const headers: Record<string, string> = Object.fromEntries(new Headers(init.headers));
    const raw = init.body;
    const body = raw == null ? undefined : typeof raw === 'string' ? raw : raw instanceof URLSearchParams ? raw.toString() : Buffer.from(await new Response(raw).arrayBuffer());
    if (raw instanceof URLSearchParams) headers['content-type'] ??= 'application/x-www-form-urlencoded;charset=UTF-8';
    return new Promise<Response>((resolve, reject) => {
      const req = request(url, { method: init.method ?? 'GET', headers, ca }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          const status = res.statusCode ?? 502;
          if (init.redirect === 'error' && status >= 300 && status < 400) return reject(new TypeError(`redirected from ${url.href}`));
          const h = new Headers();
          for (const [k, v] of Object.entries(res.headers)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) h.append(k, x);
          resolve(new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers: h }));
        });
      });
      req.on('error', reject);
      init.signal?.addEventListener('abort', () => req.destroy(init.signal?.reason as Error));
      req.end(body);
    });
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export async function startFakeProvider(opts: FakeProviderOptions): Promise<FakeIdp> {
  const host = opts.host ?? '127.0.0.1';
  if (!LOOPBACK(host)) throw new Error(`The fake provider is a test fixture and listens on a loopback address only, not ${host}.`);
  if (!opts.people.length) throw new Error('The fake provider needs at least one person.');
  const now = opts.now ?? Date.now;
  const path = (opts.issuerPath ?? `/${opts.name ?? 'bluefin'}`).replace(/\/+$/, '');
  const name = opts.name ?? (path.split('/').pop() || 'bluefin');
  const offlineAccess = opts.offlineAccess ?? true;
  const people = new Map(opts.people.map((p) => [p.email.toLowerCase(), { email: p.email, groups: p.groups ?? [], disabled: false }]));
  let current = opts.people[0]!.email.toLowerCase();
  const key = newKey('RS256');
  const tls = selfSigned();
  const codes = new Map<string, { email: string; redirectUri: string; challenge: string; nonce?: string; scope: string; authTime: number }>();
  const refreshes = new Map<string, { email: string; authTime: number }>();

  const server: Server = createServer({ key: tls.key, cert: tls.cert });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, host, () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  const issuer = `https://${host.includes(':') ? `[${host}]` : host}:${port}${path}`;
  const provider = providerAt(issuer, {
    ...(opts.clientId !== undefined ? { clientId: opts.clientId } : {}), ...(opts.operators !== undefined ? { operators: opts.operators } : {}),
    ...(opts.groupsClaim !== undefined ? { groupsClaim: opts.groupsClaim } : {}), ...(opts.signInHours !== undefined ? { signInHours: opts.signInHours } : {}),
  });
  const org = testOrg(name, provider);
  const entry = org.entry as ProvidedEntry;

  const idToken = (email: string, authTime: number, nonce?: string): string => {
    const p = people.get(email)!;
    const t = Math.floor(now() / 1000);
    const claims: Record<string, unknown> = {
      iss: issuer, aud: entry.clientId, sub: `sub-${createHash('sha256').update(email).digest('hex').slice(0, 16)}`,
      email: p.email, email_verified: true, iat: t, exp: t + 3600, auth_time: authTime,
      ...(nonce ? { nonce } : {}), ...(p.groups.length ? { [entry.groupsClaim]: p.groups } : {}),
    };
    for (const [k, v] of Object.entries(idp.claims)) {
      if (v === undefined) delete claims[k];
      else claims[k] = v;
    }
    return jws(claims, key);
  };
  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  };
  const issue = <T extends string>(x: T): T => (idp.issued.push(x), x);

  async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readBody(req));
    idp.requests.token.push(form);
    const refused = (error: string, description: string): void => json(res, 400, { error, error_description: description });
    if (form.get('client_id') !== entry.clientId) return refused('invalid_client', 'unknown client');
    let email: string;
    let authTime: number;
    let nonce: string | undefined;
    let offline: boolean;
    if (form.get('grant_type') === 'authorization_code') {
      const c = codes.get(form.get('code') ?? '');
      codes.delete(form.get('code') ?? '');
      if (!c) return refused('invalid_grant', 'unknown or used code');
      if (form.get('redirect_uri') !== c.redirectUri) return refused('invalid_grant', 'another redirect address');
      if (s256(form.get('code_verifier') ?? '') !== c.challenge) return refused('invalid_grant', 'the PKCE verifier does not match');
      ({ email, authTime, nonce } = c);
      offline = !offlineAccess || c.scope.split(' ').includes('offline_access');
    } else if (form.get('grant_type') === 'refresh_token') {
      const r = refreshes.get(form.get('refresh_token') ?? '');
      refreshes.delete(form.get('refresh_token') ?? '');
      if (!r || idp.refuseRefresh) return refused('invalid_grant', 'the refresh token is not valid');
      ({ email, authTime } = r);
      offline = true;
    } else return refused('unsupported_grant_type', 'unsupported grant type');
    if (people.get(email)!.disabled) return refused('invalid_grant', 'the user is disabled');
    const refresh = offline ? issue(draw('refresh')) : undefined;
    if (refresh) refreshes.set(refresh, { email, authTime });
    const withIdToken = form.get('grant_type') !== 'refresh_token' || !idp.refreshWithoutIdToken;
    json(res, 200, {
      access_token: issue(draw('access')), token_type: 'Bearer', expires_in: 3600,
      ...(withIdToken ? { id_token: issue(idToken(email, authTime, nonce)) } : {}),
      ...(refresh ? { refresh_token: refresh } : {}),
    });
  }

  function authorize(url: URL, res: ServerResponse): void {
    const q = url.searchParams;
    idp.requests.authorize.push(q);
    const redirectUri = q.get('redirect_uri');
    const bad = q.get('client_id') !== entry.clientId || q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !redirectUri || !URL.canParse(redirectUri);
    if (bad) return void res.writeHead(400, { 'content-type': 'text/plain' }).end('a bad authorization request');
    const back = new URL(redirectUri);
    const state = q.get('state');
    if (state !== null) back.searchParams.set('state', state);
    // A browser may say who signs in (`login_hint`, a person it knows), as a provider's page lets a person choose:
    // run by hand there is no `signInAs`, and a smoke run with two people needs both.
    const hint = q.get('login_hint')?.toLowerCase();
    const who = hint !== undefined && people.has(hint) ? hint : current;
    const p = people.get(who)!;
    if (p.disabled) back.searchParams.set('error', 'access_denied');
    else {
      const code = issue(draw('code'));
      codes.set(code, { email: who, redirectUri, challenge: q.get('code_challenge')!, nonce: q.get('nonce') ?? undefined, scope: q.get('scope') ?? '', authTime: Math.floor(now() / 1000) });
      back.searchParams.set('code', code);
    }
    res.writeHead(302, { location: back.href }).end();
  }

  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    if (idp.unreachable) return void req.socket.destroy();
    const url = new URL(req.url ?? '/', issuer);
    const at = url.pathname.startsWith(`${path}/`) ? url.pathname.slice(path.length) : '';
    if (req.method === 'GET' && at === '/.well-known/openid-configuration') {
      return json(res, 200, {
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`,
        response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        scopes_supported: ['openid', 'email', ...(offlineAccess ? ['offline_access'] : [])],
      });
    }
    if (req.method === 'GET' && at === '/keys') {
      return json(res, 200, { keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: key.kid, alg: key.alg, use: 'sig' }] });
    }
    if (req.method === 'GET' && at === '/authorize') return authorize(url, res);
    if (req.method === 'POST' && at === '/token') return void token(req, res).catch(() => res.destroy());
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  });

  const trusted = trustingFetch(tls.cert);
  const idp: FakeIdp = {
    issuer,
    provider,
    org,
    entry,
    ca: tls.cert,
    fetch: trusted,
    async browse(url) {
      let next = new URL(url);
      for (let hop = 0; hop < 5; hop++) {
        const res = await trusted(next, { redirect: 'manual' });
        const to = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
        if (!to) return res;
        next = new URL(to, next);
      }
      throw new Error('the fake browser followed five redirects and stopped');
    },
    signInAs(email) {
      if (!people.has(email.toLowerCase())) throw new Error(`the fake provider does not know ${email}`);
      current = email.toLowerCase();
    },
    disable(email) {
      people.get(email.toLowerCase())!.disabled = true;
    },
    refuseRefresh: false,
    refreshWithoutIdToken: false,
    unreachable: false,
    claims: {},
    issued: [],
    requests: { authorize: [], token: [] },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return idp;
}

// ── by hand ──────────────────────────────────────────────────────────────────────────────────────

/** `owen@bluefin.example:staff,operators` → the person and their groups. */
export function parsePerson(arg: string): FakePerson {
  const [email, groups] = arg.split(':') as [string, string | undefined];
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error(`--person wants <e-mail>[:<group>,<group>…], not ${arg}`);
  return { email, groups: groups ? groups.split(',').filter(Boolean) : [] };
}

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      port: { type: 'string', default: '0' },
      host: { type: 'string' },
      'issuer-path': { type: 'string' },
      name: { type: 'string' },
      'client-id': { type: 'string' },
      operators: { type: 'string' },
      'groups-claim': { type: 'string' },
      'sign-in-hours': { type: 'string' },
      person: { type: 'string', multiple: true, default: [] },
      'ca-file': { type: 'string' },
    },
  });
  const idp = await startFakeProvider({
    people: (values.person ?? []).map(parsePerson),
    port: Number(values.port),
    ...(values.host ? { host: values.host } : {}),
    ...(values['issuer-path'] ? { issuerPath: values['issuer-path'] } : {}),
    ...(values.name ? { name: values.name } : {}),
    ...(values['client-id'] ? { clientId: values['client-id'] } : {}),
    ...(values.operators ? { operators: values.operators } : {}),
    ...(values['groups-claim'] ? { groupsClaim: values['groups-claim'] } : {}),
    ...(values['sign-in-hours'] ? { signInHours: Number(values['sign-in-hours']) } : {}),
  });
  const stop = (): void => void idp.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (values['ca-file']) {
    writeFileSync(values['ca-file'], idp.ca);
    process.stderr.write(`The certificate is in ${values['ca-file']}: start the node with NODE_EXTRA_CA_CERTS=${values['ca-file']}.\n`);
  } else process.stderr.write(`The certificate (give a node NODE_EXTRA_CA_CERTS with it, or start with --ca-file <path>):\n${idp.ca}`);
  // the provider is the last thing said: whoever reads the line finds the certificate written and a stop handled
  process.stdout.write(`${JSON.stringify(idp.provider, [...PROVIDER_FIELDS])}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  });
}
