// The OIDC round trip over openid-client (web-chat-driver D3): authorization code + PKCE against the
// issuer the installation names, with state and nonce checked on the way back. Discovery runs once,
// lazily, and a failure to reach the issuer is the boot's to report (app.ts warms it up at start).
// The ONLY module that imports openid-client (src/chat/imports.test.ts).
//
// Moved here from src/chat/web/ for its second caller (organisation-membership D8): a node's sign-in to an
// organisation, `publicClient` below. The organisation's public client, without a secret; the redirect, the scopes,
// the nonce and the extra parameters given by the caller (`src/org/node.ts`); the provider's ID token and refresh
// token returned, and a refresh call. What the tokens prove is not this module's to say: the node verifies them as
// any other node does (`src/org/proof.ts`). The web chat's `createOidc` is as it was.

import * as oc from 'openid-client';
import type { Identity, Oidc } from './chat/web/auth.js';

export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  groupsClaim: string; // the claim that lists a person's groups (`cognito:groups`, `groups`, …)
}

export const pkce = {
  verifier: (): string => oc.randomPKCECodeVerifier(),
  challenge: (verifier: string): Promise<string> => oc.calculatePKCECodeChallenge(verifier),
  state: (): string => oc.randomState(),
  nonce: (): string => oc.randomNonce(),
};

/** The surface's identity from an ID token's claims (exported for the test; the callback above uses it). */
export function identityOf(claims: Record<string, unknown>, groupsClaim: string): Identity {
  const sub = typeof claims.sub === 'string' ? claims.sub : '';
  const groups = claims[groupsClaim];
  const id: Identity = { sub, groups: Array.isArray(groups) ? groups.map(String) : typeof groups === 'string' ? groups.split(/[,\s]+/).filter(Boolean) : [] };
  const str = (k: string) => (typeof claims[k] === 'string' && claims[k] ? (claims[k] as string) : undefined);
  // An address the provider says is unverified is not the person's: the allow-list and the operators list match on
  // e-mails, and a pool that lets people sign up or change their address would let anyone claim one (the security
  // review of 2026-10-30). A provider that sends no `email_verified` at all (e.g. Entra) keeps today's behaviour.
  const unverified = claims.email_verified === false || claims.email_verified === 'false';
  const email = unverified ? undefined : str('email');
  if (email) id.email = email;
  const names = [str('given_name'), str('family_name')].filter((x): x is string => !!x).join(' ');
  // The e-mail before Cognito's username: in a pool that signs people in by e-mail (`username_attributes = ["email"]`)
  // `cognito:username` is the subject's UUID — a person's handle only when it is something else (the staging canary
  // showed the UUID as the display name, 2026-10-26).
  const username = str('cognito:username');
  const name = str('name') ?? (names || undefined) ?? str('preferred_username') ?? email ?? (username && username !== sub ? username : undefined);
  if (name) id.name = name;
  return id;
}

export function createOidc(s: OidcSettings): Oidc & { warmup(): Promise<void> } {
  let config: Promise<oc.Configuration> | undefined;
  const configuration = () => (config ??= oc.discovery(new URL(s.issuer), s.clientId, s.clientSecret).catch((e) => {
    config = undefined; // the next request tries discovery again
    throw new Error(`OIDC discovery at ${s.issuer} failed: ${e instanceof Error ? e.message : String(e)}`);
  }));
  return {
    warmup: async () => {
      await configuration();
    },
    async authorizationUrl(p) {
      const c = await configuration();
      return oc.buildAuthorizationUrl(c, {
        redirect_uri: p.redirectUri,
        scope: 'openid email profile',
        state: p.state,
        nonce: p.nonce,
        code_challenge: p.codeChallenge,
        code_challenge_method: 'S256',
      });
    },
    async endSessionUrl({ postLogoutRedirectUri }) {
      const c = await configuration();
      const endpoint = c.serverMetadata().end_session_endpoint;
      if (!endpoint) return undefined;
      const url = new URL(endpoint);
      // Cognito's hosted UI takes `client_id` + `logout_uri` (a registered logout URL); everyone else the
      // RP-initiated-logout names, `post_logout_redirect_uri` with the client id (no id_token_hint: we keep no token).
      if (url.hostname.endsWith('.amazoncognito.com')) {
        url.searchParams.set('client_id', s.clientId);
        url.searchParams.set('logout_uri', postLogoutRedirectUri);
      } else {
        url.searchParams.set('client_id', s.clientId);
        url.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
      }
      return url;
    },
    async callback(currentUrl, checks) {
      const c = await configuration();
      const tokens = await oc.authorizationCodeGrant(c, currentUrl, { pkceCodeVerifier: checks.codeVerifier, expectedState: checks.state, expectedNonce: checks.nonce, idTokenExpected: true });
      const claims = tokens.claims();
      if (!claims?.sub) throw new Error('OIDC: the ID token carries no subject');
      return identityOf(claims as Record<string, unknown>, s.groupsClaim);
    },
  };
}

// ── a public client (organisation-membership D8) ────────────────────────────────────────────────────

export interface PublicClientSettings {
  issuer: string;
  clientId: string;
  /** Every request goes through it (a test's trusts its fake provider's certificate); the global one by default. */
  fetch?: typeof fetch;
  /** The clock (ms) of openid-client's own checks of a token's `iat` and `exp`; the machine's by default. */
  now?: () => number;
}

/** What the provider handed out: the ID token in compact form, and a refresh token where it gave one. */
export interface ProviderTokens {
  idToken: string;
  refreshToken?: string;
}

/** A refresh: the new tokens, or why not, `refused` when the provider answered no (an OAuth error under HTTP 500). */
export type Refreshed = { ok: true; tokens: ProviderTokens } | { ok: false; refused: boolean; why: string };

export interface PublicClient {
  /** The scopes the discovery document lists (`scopes_supported`); none when it lists none. */
  scopesSupported(): Promise<readonly string[]>;
  /** Where to send the browser: the authorization request with the caller's redirect, scopes, state, nonce and S256 challenge, and `params` besides. */
  authorizationUrl(p: { redirectUri: string; scope: string; state: string; nonce: string; codeChallenge: string; params?: Record<string, string> }): Promise<URL>;
  /** The callback (the redirect address with the response's query): state and nonce checked, the code exchanged with the verifier. Throws one sentence. */
  exchange(callbackUrl: URL, checks: { state: string; nonce: string; codeVerifier: string }): Promise<ProviderTokens>;
  /** Renew with a refresh token. Never throws. */
  refresh(refreshToken: string): Promise<Refreshed>;
}

/**
 * What went wrong, in words that carry no code, token or verifier: an OAuth error answer by its `error` and
 * `error_description` (the provider's), anything else by its message and the messages of the errors it wraps
 * (openid-client says "unexpected JWT claim value encountered" and puts which claim in the error it wraps). A
 * `cause` that is not an error (the response's body, the token's claims) is never read.
 */
function oidcWhy(e: unknown): string {
  if (e instanceof oc.ResponseBodyError) return `the provider answered ${e.error}${e.error_description ? ` (${e.error_description})` : ''}`;
  const said: string[] = [];
  for (let x: unknown = e; x instanceof Error && said.length < 3; x = x.cause) said.push(x.message);
  return said.length ? said.join(': ') : String(e);
}

export function publicClient(s: PublicClientSettings): PublicClient {
  const fetchFn = s.fetch ?? fetch;
  const now = s.now ?? Date.now;
  let discovered: Promise<oc.ServerMetadata> | undefined;
  const server = () => (discovered ??= oc.discovery(new URL(s.issuer), s.clientId, undefined, oc.None(), { [oc.customFetch]: fetchFn })
    .then((c) => ({ ...c.serverMetadata() }))
    .catch((e: unknown) => {
      discovered = undefined; // the next call tries discovery again
      throw new Error(`OIDC discovery at ${s.issuer} failed: ${oidcWhy(e)}`);
    }));
  // A configuration per call, so that openid-client's clock is the given one at that moment: its checks read the
  // machine's clock, and `clockSkew` is the offset to add (0 when `now` is the machine's).
  const configuration = async (): Promise<oc.Configuration> => {
    const c = new oc.Configuration(await server(), s.clientId, { [oc.clockSkew]: Math.round((now() - Date.now()) / 1000) }, oc.None());
    c[oc.customFetch] = fetchFn;
    return c;
  };
  return {
    async scopesSupported() {
      return (await server()).scopes_supported ?? [];
    },
    async authorizationUrl(p) {
      return oc.buildAuthorizationUrl(await configuration(), {
        ...p.params,
        redirect_uri: p.redirectUri,
        scope: p.scope,
        state: p.state,
        nonce: p.nonce,
        code_challenge: p.codeChallenge,
        code_challenge_method: 'S256',
      });
    },
    async exchange(callbackUrl, checks) {
      const c = await configuration();
      try {
        const tokens = await oc.authorizationCodeGrant(c, callbackUrl, { pkceCodeVerifier: checks.codeVerifier, expectedState: checks.state, expectedNonce: checks.nonce, idTokenExpected: true });
        if (!tokens.id_token) throw new Error('the provider returned no ID token');
        return { idToken: tokens.id_token, ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}) };
      } catch (e) {
        throw new Error(oidcWhy(e));
      }
    },
    async refresh(refreshToken) {
      try {
        const tokens = await oc.refreshTokenGrant(await configuration(), refreshToken);
        if (!tokens.id_token) return { ok: false, refused: true, why: 'the provider renewed without an ID token' };
        return { ok: true, tokens: { idToken: tokens.id_token, refreshToken: tokens.refresh_token ?? refreshToken } };
      } catch (e) {
        return { ok: false, refused: e instanceof oc.ResponseBodyError && e.status < 500, why: oidcWhy(e) };
      }
    },
  };
}
