// The web chat's HTTP server (OpenSpec web-chat-driver): pages, the live stream, the actions, the login —
// over Express on a loopback listener behind the installation's reverse proxy. What it does is the
// core's (src/chat/core/): a post becomes a ChatMessage or a ChatCommand, a click a ChatAction, a form a
// DialogSubmit; what it renders is pages.ts / webviews.ts over the history store (history.ts).
//
// Security baseline (design D3/D4): every page and endpoint needs a session (pages redirect to the login,
// endpoints answer 401); every POST needs the session's CSRF token in `x-csrf` (a form also carries it
// in `csrf`) and a same-origin fetch; a strict CSP with no inline script; `no-store` on everything but
// the assets; body limits; a per-person rate limit on posting. The login is OIDC with PKCE through
// auth.ts/oidc.ts, or a fixed local user: on a loopback listener with no check (`none`, config.ts), or for whoever
// opens the per-boot sign-in link from the boot log (`link`, the quickstart). Each route branches on `cfg.auth`
// by name — a missing OIDC client never means "let everyone in".

import express, { type Request, type Response, type NextFunction } from 'express';
import type { Server } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { WebConfig } from '../../config.js';
import type { Store } from '../../state.js';
import { resolveBySlug, type ProjectConfig, type RegistryRef } from '../../projects.js';
import type { Interactions } from '../core/interactions.js';
import type { createMessages } from '../core/messages.js';
import type { createCommands } from '../core/commands.js';
import type { ChatAction, ChatMessage, DialogSubmit } from '../driver.js';
import { CMD, errText } from '../slack/blocks.js';
import { captureError } from '../../sentry.js';
import { log } from '../../log.js';
import { History, visibleFor, type Conversation, type FileMeta, type Message, type Stored } from './history.js';
import { lastNews, roomNews, sideNews, sidebarThreads } from './unread.js';
import { newId, parseConv, privateConv, roomConv, userIdOf } from './keys.js';
import { CHUNK, upload } from '../node/files.js';
import { attachmentDisposition, findUpload, mimeOf, storeUpload, toRef } from './files.js';
import { MAX_FILES, isSupported } from '../../attachments.js';
import { renderHomeView, renderMessageView, renderOrgDialog } from './webviews.js';
import type { MessageView } from '../views.js';
import { Html, h, markdownToHtml } from './webformat.js';
import { ensembleView } from './ensembleview.js';
import { nodePage, nodeRefusedPage } from './nodepage.js';
import type { NodePicture } from '../../picture.js';
import type { ActivityBus } from '../../activity.js';
import { activityMarks, type MarkOn, type TopologyMap } from '../../topologymap.js';
import { mapPage } from './mappage.js';
import { startInput } from '../../agentstart.js';
import type { AgentConsole } from './console.js';
import { consolePage } from './consolepage.js';
import { webAssets } from './assets.js';
import { personalPage, bodyAt, deniedPage, farPlace, homePage, layout as renderLayout, linkLoginPage, loginPage, messageHtml, ownPrivate, ownRoom, privatePage, roomPage, signedOutPage, signingOutPage, feedItemHtml, homeManual, homeProjectsHtml, type HomeRow, type Place, type Shell, type Viewer } from './pages.js';
import { chosen, orgId, orgList, orgOf, personalLink } from './switcher.js';
import { roomDigest, threadState } from './look.js';
import { LOGIN_COOKIE, LOGIN_MAX_AGE_MS, SESSION_COOKIE, SESSION_MAX_AGE_MS, checkCsrf, cookieHeader, csrfToken, isAllowed, open, openSession, parseCookies, seal, sealSession, type Oidc, type Session } from './auth.js';
import { pkce } from '../../oidc.js';
import { signButtons, verifyButton } from './buttons.js';
import type { OrgWeb } from '../../org/webjoin.js';
import type { FarEntry, FarRooms } from '../node/far.js';
import { PRESSES } from '../node/keys.js';
import type { WebChatDriver, WebCtx } from './driver.js';

export interface WebServerDeps {
  ensembles?: (s:Session) => import('./ensemble.js').Workspace[];
  personal?: (s:Session,room?:boolean)=>ReturnType<typeof import('../node/personal.js').viewer>;
  cfg: WebConfig;
  store: Store;
  reg: RegistryRef;
  history: History;
  driver: WebChatDriver;
  core: Interactions;
  messages: ReturnType<typeof createMessages>;
  commands: ReturnType<typeof createCommands>;
  /** The login round trip; absent under WEB_AUTH=none and WEB_AUTH=link. */
  oidc?: Oidc;
  /** WEB_AUTH=link: this boot's sign-in key (app.ts draws it and prints the link); `/login?key=` must carry it. */
  loginKey?: string;
  /** Fresh message ids (tests: sequential). */
  ids?: () => string;
  now?: () => number;
  /** The organisations: their groups in the navigation and their dialogs (organisation-membership D14); with `RULES=1` only. */
  orgs?: OrgWeb;
  /** Other nodes' projects in the organisations (OpenSpec node-chat), and the person of a session as this node's rules name them; with `RULES=1` only. */
  far?: FarRooms & { person(user: string): string };
  /** The node's picture for a session's user (src/picture.ts): the page *Node* and `/api/node`; with `RULES=1` only. */
  node?: {
    console?: AgentConsole;
    picture(user: string): { ok: true; picture: NodePicture } | { ok: false; why: string };
    /** The proposals that wait and that this user could decide (OpenSpec proposal-inbox; changecommands.ts `waiting`); absent where the bot writes no configuration. */
    waiting?(user: string): Extract<MessageView, { kind: 'proposal' }>[];
    /** A press of Apply or Dismiss on the page *Node*: decided as a card's press is, every card of the proposal marked; what the presser is told, if anything. */
    decide?(user: string, id: string, applied: boolean): Promise<{ reply?: string }>;
    /**
     * The page *Map* (OpenSpec topology-map): the node's map for a user, decided by `see` on the node as the picture is
     * (one record line); the node's activity; what runs and waits now, for a stream's first frame (projects' slugs).
     */
    map?: {
      read(user: string): { ok: true; map: TopologyMap } | { ok: false; why: string };
      activity: Pick<ActivityBus, 'subscribe'>;
      busy(): string[];
      held(): string[];
      /** How long one stream lives before the browser's reconnect is decided again (D4): ten minutes; tests shorter. */
      streamMs?: number;
    };
  };
  /** Where uploads live (`<data dir>/web`, the history's root); files.ts lays them out per conversation. */
  filesRoot: string;
}

export interface WebServer {
  app: express.Express;
  listen(): Promise<{ port: number }>;
  close(): Promise<void>;
}

// A local-only user when WEB_AUTH=none (the e2e harness and local development).
export const LOCAL_USER: Session = { user: 'local', name: 'Local user', iat: 0 };
/** A person's display name from the login records (state.json `webUsers`), resolved live so a later login with a better
 *  name reaches every page: the stored name unless it is just the id (a login that found no name once stored the subject
 *  itself), then the e-mail. */
export const webNameOf = (store: Store) => (id: string): string | undefined => {
  const u = store.getWebUser(id);
  if (!u) return undefined;
  return u.name && u.name !== id ? u.name : (u.email ?? u.name);
};
const POSTS_PER_MINUTE = 30;
const STREAMS_PER_PERSON = 10; // open pages (live streams) one person may hold at once
/** The organisation this browser last showed (switcher.ts): a preference among the viewer's own, not a credential. */
const ORG_COOKIE = 'aven_org';
const ORG_MAX_AGE_MS = 365 * 24 * 60 * 60_000;
const MAX_TEXT = 20_000;
// The router's verbs (src/chat/core/commands.ts), for the composer's suggestions; `help` is the web's own: the Home
// cheat-sheet as a dialog (the router has no help verb — Slack has the App Home tab, Teams the Home card).
const VERBS = ['help', 'home', 'status', 'access', 'memory', 'prompt', 'schedule', 'routines', 'review', 'autofix', 'housekeeping', 'users', 'usage', 'asks', 'reload', 'grant'];
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const STATIC = new URL('./static/', import.meta.url);
const IMMUTABLE = 'public, max-age=31536000, immutable';
// The Slack spelling of a command (`/aven status`) is accepted too, so a hint copied from an answer works.
const CMD_WORD = new RegExp(`^${CMD.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`, 'i');
/**
 * What a plain line typed into a command's own thread is answered, to its typist alone. No conversation is bound to
 * such a thread, so the core drops the line as it drops people's talk in a thread it does not own — right in a
 * channel, but here the thread is the typist's alone and the line was meant for the bot: silence read as broken (the
 * first clicks on the canary, 2026-12-11).
 */
export const COMMAND_THREAD_NOTE =
  'The agent does not read this thread: it holds a command and its answer, which only you see. To ask the agent, write in the room: a message there starts a thread. Another command starts with `/`.';

type Req = Request & { session?: Session };

/** WEB_AUTH=link: does the query's key equal this boot's? Hashes first, so the compare is constant-time whatever the lengths. */
export function keyMatches(key: string, given: unknown): boolean {
  if (typeof given !== 'string' || !given) return false;
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(key), digest(given));
}

export function createWebServer(deps: WebServerDeps): WebServer {
  const { cfg, store, reg, history, driver, core, messages, commands, far } = deps;
  const ids = deps.ids ?? (() => newId('m'));
  const now = deps.now ?? Date.now;
  const secure = cfg.baseUrl.startsWith('https://');
  const nameOf = webNameOf(store);
  const rooms = (): ProjectConfig[] => reg.current.projects.filter((p) => p.webRoom !== false);
  const roomOf = (slug: string): ProjectConfig | undefined => {
    const p = resolveBySlug(reg.current, slug);
    return p && p.webRoom !== false ? p : undefined;
  };
  const canOpenConsole = (user: string) => deps.node?.console?.operator(user) === true;
  const assets = webAssets((name) => readFileSync(new URL(name, STATIC)));
  const layout = (shell: Shell, content: Html) => renderLayout(shell, content, assets.urls);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));

  // The local modes (`none`, `link`) answer only to a loopback name or the base URL's host: a page elsewhere that
  // rebinds its own DNS name to 127.0.0.1 would otherwise reach the local session (the security review of
  // 2026-10-30). Behind the reverse proxy (`oidc`) the proxy decides the host.
  if (cfg.auth !== 'oidc') {
    const hosts = new Set(['localhost', '127.0.0.1', '[::1]', new URL(cfg.baseUrl).hostname]);
    app.use((req, res, next) => {
      const host = req.get('host') ?? '';
      let name = '';
      try {
        name = new URL(`http://${host}`).hostname;
      } catch {
        name = '';
      }
      if (!hosts.has(name)) return void res.status(421).type('text/plain').send('unknown host');
      next();
    });
  }

  // ── assets (no session: the login page needs its stylesheet) ──────────────────────────────────
  app.get('/assets/:name', (req, res) => {
    const a = assets.files.get(String(req.params.name));
    if (!a) return void res.status(404).type('text/plain').send('not found');
    if (a.versioned) res.setHeader('Cache-Control', IMMUTABLE);
    res.type(a.type).send(a.body);
  });

  // The page *Map*'s drawing library, from the package the lock file pins, at a path that names its version: it never
  // changes under that path, so it is cached for good instead of the frame's `no-store` (topology-map D6).
  const library = deps.node?.map ? cytoscapeAsset() : undefined;
  if (library) {
    app.get(library.path, (_req, res) => {
      res.setHeader('Cache-Control', IMMUTABLE);
      res.type('text/javascript; charset=utf-8').send(library.body);
    });
  }

  // Browsers ask for it on every page; there is none (the console would log a 404 on each load).
  app.get('/favicon.ico', (_req, res) => void res.status(204).end());

  // ── login ───────────────────────────────────────────────────────────────────────────────────────
  const setSession = (res: Response, s: Session) => res.setHeader('Set-Cookie', cookieHeader(SESSION_COOKIE, sealSession(cfg.sessionSecret, s), { secure, maxAgeMs: SESSION_MAX_AGE_MS }));
  // A same-site path only: no `//host` and no backslash anywhere (browsers read `/\host` as `//host`).
  const safeNext = (raw: unknown): string => (typeof raw === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(raw) ? raw : '/');

  app.get('/login', async (req, res) => {
    const next = safeNext(req.query.next);
    const signInLocal = () => {
      store.putWebUser({ id: LOCAL_USER.user, name: LOCAL_USER.name, seenAt: new Date(now()).toISOString() });
      setSession(res, { ...LOCAL_USER, iat: now() });
      res.redirect(303, next);
    };
    if (cfg.auth === 'none') return signInLocal();
    if (cfg.auth === 'link') {
      // The key alone signs in (constant-time compare); without it, the page says where the link is. The key is never logged
      // (a tracing span would carry the URL with it — the quickstart sets no error tracker; an installation that adds one
      // with tracing on a `link` surface should know the request URL holds the key until the next restart).
      if (deps.loginKey && keyMatches(deps.loginKey, req.query.key)) return signInLocal();
      return void res.status(401).type('html').send(layout({ title: 'Sign in', projects: [] }, linkLoginPage()));
    }
    if (!deps.oidc) return void res.status(500).type('html').send(layout({ title: 'Sign in', projects: [] }, loginPage('No sign-in service is configured.')));
    try {
      const verifier = pkce.verifier();
      const state = pkce.state();
      const nonce = pkce.nonce();
      const url = await deps.oidc.authorizationUrl({ redirectUri: `${cfg.baseUrl}/auth/callback`, state, nonce, codeChallenge: await pkce.challenge(verifier) });
      res.setHeader('Set-Cookie', cookieHeader(LOGIN_COOKIE, seal(cfg.sessionSecret, { verifier, state, nonce, next, iat: now() }), { secure, maxAgeMs: LOGIN_MAX_AGE_MS }));
      res.redirect(303, url.toString());
    } catch (e) {
      log.error(`web login: ${e instanceof Error ? e.message : String(e)}`);
      captureError(e, { subsystem: 'web-login' });
      res.status(502).type('html').send(layout({ title: 'Sign in', projects: [] }, loginPage('The sign-in service did not answer. Try again in a moment.')));
    }
  });

  app.get('/auth/callback', async (req, res) => {
    if (cfg.auth !== 'oidc' || !deps.oidc) return void res.redirect(303, '/');
    const login = open<{ verifier: string; state: string; nonce: string; next: string; iat: number }>(cfg.sessionSecret, parseCookies(req.headers.cookie)[LOGIN_COOKIE]);
    res.setHeader('Set-Cookie', [cookieHeader(LOGIN_COOKIE, '', { secure, clear: true })]);
    if (!login || now() - login.iat > LOGIN_MAX_AGE_MS) return void res.status(400).type('html').send(layout({ title: 'Sign in', projects: [] }, loginPage('The sign-in took too long or started elsewhere — try again.')));
    try {
      const id = await deps.oidc.callback(new URL(req.originalUrl, cfg.baseUrl), { redirectUri: `${cfg.baseUrl}/auth/callback`, state: login.state, nonce: login.nonce, codeVerifier: login.verifier });
      if (!isAllowed(cfg.allow, id)) {
        log.warn(`web login: ${id.email ?? id.sub} is not on the allow-list`);
        return void res.status(403).type('html').send(layout({ title: 'No access', projects: [] }, deniedPage(id.email)));
      }
      const user = userIdOf(id.sub);
      const at = now();
      const loggedOutAt = store.getWebUser(user)?.loggedOutAt; // kept: a session issued before that sign-out stays dead
      store.putWebUser({ id: user, ...(id.name ? { name: id.name } : {}), ...(id.email ? { email: id.email } : {}), seenAt: new Date(at).toISOString(), ...(loggedOutAt ? { loggedOutAt } : {}) });
      const session: Session = { user, iat: at, ...(id.name ? { name: id.name } : {}), ...(id.email ? { email: id.email } : {}), ...(id.groups.length ? { groups: id.groups } : {}) };
      res.setHeader('Set-Cookie', [cookieHeader(LOGIN_COOKIE, '', { secure, clear: true }), cookieHeader(SESSION_COOKIE, sealSession(cfg.sessionSecret, session), { secure, maxAgeMs: SESSION_MAX_AGE_MS })]);
      log.info(`web login: ${id.email ?? user}`);
      res.redirect(303, safeNext(login.next));
    } catch (e) {
      log.error(`web login callback: ${e instanceof Error ? e.message : String(e)}`);
      captureError(e, { subsystem: 'web-login' });
      res.status(400).type('html').send(layout({ title: 'Sign in', projects: [] }, loginPage('The sign-in did not complete — try again.')));
    }
  });

  // Where the identity provider sends the browser after ending its session (a registered logout URL): a page
  // that needs no session and offers the way back in — never `/login` itself, which would start the next
  // sign-in before the person sees anything.
  app.get('/signed-out', (_req, res) => {
    res.type('html').send(layout({ title: 'Signed out', projects: [] }, signedOutPage()));
  });
  // The hand-off to the identity provider's end-session endpoint: a page of ours that refreshes to it. Chrome holds the
  // redirects of a form submission to `form-action 'self'`, so a 303 from POST /logout straight to the provider is
  // blocked ("Sending form data to … violates … form-action", the staging canary); a refresh from a page of ours is a
  // plain navigation. No session needed — the cookie is already gone, and the denied page sends people here to sign in
  // as someone else. Without an end-session endpoint it is the signed-out page.
  app.get('/signing-out', async (_req, res) => {
    let end: URL | undefined;
    if (cfg.auth === 'oidc' && deps.oidc) {
      try {
        end = await deps.oidc.endSessionUrl({ postLogoutRedirectUri: `${cfg.baseUrl}/signed-out` });
      } catch (e) {
        log.warn(`web logout: the end-session URL could not be built, signing out locally only — ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (!end) return void res.redirect(303, '/signed-out');
    res.type('html').send(layout({ title: 'Signing out', projects: [], refresh: end.toString() }, signingOutPage(end.toString())));
  });

  // ── the session gate ────────────────────────────────────────────────────────────────────────────
  const isApi = (req: Request) => req.path.startsWith('/api/') || req.path === '/stream' || req.path === '/map/stream' || req.path.startsWith('/post') || req.path === '/action' || req.path === '/dialog' || req.path === '/logout';
  // A session is revoked by a later sign-out of its person (every copy of the cookie, not only this browser's), and
  // the allow-list is checked on every request, so taking someone off it takes effect without waiting for the
  // cookie to expire (the security review of 2026-10-30).
  const revoked = (s: Session): boolean => {
    const out = store.getWebUser(s.user)?.loggedOutAt;
    return !!out && s.iat < Date.parse(out);
  };
  const expired = (s: Session) => revoked(s) || now() - s.iat > SESSION_MAX_AGE_MS;
  // The HTTP request can outlive its login. Check both sides of each transfer,
  // including metadata, so a response already in flight cannot resume a signed-out session.
  const transfer = async (s: Session, res: Response, next: () => Promise<unknown>) => {
    if (res.destroyed || expired(s)) return;
    const result = await next();
    if (!res.destroyed && !expired(s)) return result;
  };
  app.use((req: Req, res, next) => {
    const s = openSession(cfg.sessionSecret, parseCookies(req.headers.cookie)[SESSION_COOKIE], now());
    if (!s || revoked(s)) {
      if (isApi(req)) return void res.status(401).json({ error: 'not signed in' });
      return void res.redirect(303, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    }
    if (cfg.auth === 'oidc' && !isAllowed(cfg.allow, { ...(s.email ? { email: s.email } : {}), groups: s.groups ?? [] })) {
      if (isApi(req)) return void res.status(403).json({ error: 'no access' });
      return void res.status(403).type('html').send(layout({ title: 'No access', projects: [] }, deniedPage(s.email)));
    }
    req.session = s;
    next();
  });
  // Every POST: the CSRF token (header or form field) bound to the session, and a same-origin fetch.
  app.use((req: Req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const token = (req.get('x-csrf') ?? (req.body as { csrf?: unknown } | undefined)?.csrf) as string | undefined;
    const site = req.get('sec-fetch-site');
    if (!checkCsrf(cfg.sessionSecret, req.session!, token) || (site && site !== 'same-origin' && site !== 'none')) {
      log.warn(`web: rejected a ${req.method} ${req.path} from ${req.session!.user} without a valid CSRF token`);
      return void res.status(403).json({ error: 'bad csrf' });
    }
    next();
  });

  // What other nodes open is asked when a page opens (node-chat D7), and the page waits for it, two seconds at most.
  if (far) app.use(async (req, _res, next) => {
    if (req.method === 'GET' && !/^\/console\/?$/i.test(req.path) && !isApi(req) && !req.path.startsWith('/files/') && !req.path.startsWith('/node-files/')) await far.refresh();
    next();
  });
  /** A person in another node's project: what the conversations call them, and what an ask of theirs says of them. */
  const farViewer = (user: string): string => far!.viewer(far!.person(user));
  const speaker = (s: Session) => {
    const name = nameOf(s.user) ?? s.name;
    return { person: far!.person(s.user), ...(name ? { name } : {}) };
  };

  // The header's name: the login records first (they follow the latest login), the cookie's as the fallback.
  const viewerOf = (s: Session): Viewer => {
    const name = nameOf(s.user) ?? s.name;
    return { user: s.user, ...(name ? { name } : {}), csrf: csrfToken(cfg.sessionSecret, s) };
  };
  // The sidebar's conversations and what the client marks as unseen: a private conversation's newest news, a room's
  // threads with their newest news, for this viewer (unread.ts). A conversation never opened has no file and no news.
  // The page's stream keeps both live (`side` events, below).
  const opened = (conv: string) => !(history.fileOf(conv) && !existsSync(history.fileOf(conv)!));
  const farEntries = (): FarEntry[] => far?.orgs().flatMap((o) => far.in(o).rooms) ?? [];
  const sidebarFor = (user: string): Pick<Shell, 'activity' | 'threadNews'> => {
    const activity: Record<string, string> = {};
    const threadNews: Record<string, string> = {};
    for (const p of rooms()) {
      const room = roomConv(p.slug);
      if (opened(room)) threadNews[room] = sidebarThreads(roomNews(history.conversation(room).all(), user));
      const pc = privateConv(user, p.slug);
      const last = opened(pc) ? lastNews(history.conversation(pc).all(), user) : undefined;
      if (last) activity[pc] = last;
    }
    for (const r of farEntries()) threadNews[r.conv] = sidebarThreads(roomNews(far!.copies.conversation(r.conv).all(), farViewer(user)));
    return { activity, threadNews };
  };
  const farOf = (conv: string | undefined): string | undefined => (conv !== undefined && far?.find(conv) ? conv : undefined);
  // The organisation a page shows (web-chat-driver "One organisation at a time"): a room's own, else the browser's last
  // choice — a cookie that only picks among the viewer's own (switcher.ts `chosen`), written whenever it changes.
  const orgCtx = (req: Req, want: string | undefined) => {
    const orgs = deps.orgs?.nav(req.session!.user);
    const farNav = far ? Object.fromEntries(far.orgs().map((o) => [o, far.in(o)])) : undefined;
    const projects = rooms();
    const kept = parseCookies(req.headers.cookie)[ORG_COOKIE];
    const access = deps.personal?.(req.session!);
    const personal = access && personalLink(access);
    return { orgs, farNav, projects, personal, kept, cur: chosen(orgList(projects, orgs, farNav, personal), want, kept) };
  };
  const page = (req: Req, res: Response, shell: Omit<Shell, 'viewer' | 'projects'>, content: ReturnType<typeof homePage>, status = 200) => {
    const { orgs, farNav, projects, personal, kept, cur } = orgCtx(req, shell.org);
    const consoleLink = !!orgs?.add && canOpenConsole(req.session!.user);
    const org = cur.id;
    if (org !== kept) res.append('Set-Cookie', cookieHeader(ORG_COOKIE, org, { secure, maxAgeMs: ORG_MAX_AGE_MS }));
    // A page of another node's conversation has that conversation's buttons and no other, so it is signed for it (buttons.ts).
    res.status(status).type('html').send(signButtons(cfg.sessionSecret, layout({ consoleLink, ensembles:deps.ensembles?.(req.session!), personal, viewer: viewerOf(req.session!), projects, ...(orgs ? { orgs } : {}), ...(farNav ? { far: farNav } : {}), ...sidebarFor(req.session!.user), now: new Date(now()).toISOString(), verbs: VERBS, maxFileMb: cfg.maxFileMb, ...shell, org }, content), farOf(shell.stream?.conv)));
  };
  /** The organisation of one of this node's projects, for this viewer. */
  const orgOfProject = (req: Req, p: ProjectConfig): string => orgOf(p, deps.orgs?.nav(req.session!.user));
  const notFound = (req: Req, res: Response, what: string) => page(req, res, { title: 'Not found' }, homePage(h404(what)), 404);

  // Sign out: our cookie goes, and so does the identity provider's session when it offers an end-session
  // endpoint — without that, `/login` would sign the person straight back in on the provider's live session
  // (the first staging canary: "logout did not log me out"). The provider is reached through /signing-out (above),
  // never by a redirect from this POST, and returns the browser to /signed-out.
  app.post('/logout', (req: Req, res) => {
    const u = req.session!.user;
    const cur = store.getWebUser(u);
    store.putWebUser({ ...(cur ?? { id: u, seenAt: new Date(now()).toISOString() }), loggedOutAt: new Date(now()).toISOString() });
    res.setHeader('Set-Cookie', cookieHeader(SESSION_COOKIE, '', { secure, clear: true }));
    res.redirect(303, cfg.auth === 'oidc' && deps.oidc ? '/signing-out' : '/signed-out');
  });

  // ── pages ───────────────────────────────────────────────────────────────────────────────────────
  app.get('/', (req: Req, res) => {
    const mine = rooms();
    // What a Home carries is the core's decision (the flags, the operator's section — interactions.ts homeView), the
    // same view `/home` shows; the page lists its own rooms (a project with `webRoom: false` has none).
    const view = deps.core.homeView({ tenant: cfg.org, user: req.session!.user });
    const want = typeof req.query.org === 'string' ? req.query.org : undefined;
    const roomUrl = (slug: string) => `/r/${encodeURIComponent(slug)}`;
    // No room: the core's own onboarding view when it has one to give (a node with no project yet), else the plain one.
    if (!mine.length) return page(req, res, { title: 'Home', home: true, ...(want ? { org: want } : {}) }, homePage(renderHomeView(view.kind === 'onboarding' ? view : { kind: 'onboarding' }, roomUrl)));
    // The organisation shown: its projects, each with what its room holds now (look.ts roomDigest), then the cheat-sheet.
    const user = req.session!.user;
    const { cur } = orgCtx(req, want);
    const digest = (at: Place, conv: Conversation, as: string, priv?: string): HomeRow => {
      const { latest, working, asking } = roomDigest(threadsOf(conv, as));
      return { at, ...(priv ? { private: priv } : {}), ...(latest ? { latest: { summary: latest.summary, ...(latest.state ? { state: latest.state } : {}) } } : {}), working, asking };
    };
    const rows = [
      ...cur.projects.map((p) => digest(ownRoom(p), history.conversation(roomConv(p.slug)), user, `/p/${encodeURIComponent(p.slug)}`)),
      ...(cur.far?.rooms ?? []).map((r) => digest(farPlace(r), far!.copies.conversation(r.conv), farViewer(user))),
    ];
    const manual = renderHomeView(view.kind === 'home' ? { ...view, projects: mine, prefix: '' } : { kind: 'home', projects: mine, prefix: '' }, roomUrl, { list: false, console: canOpenConsole(req.session!.user) });
    page(req, res, { title: 'Home', home: true, org: cur.id }, homePage(h`${homeProjectsHtml(rows, nameOf)}${homeManual(manual)}`));
  });

  // The node's picture (OpenSpec node-page): one operation, drawn as a page and handed over as JSON. Who may have it
  // is the node's check (`see` on the node), asked at each reading; a refusal says why and who changes it.
  if (deps.node) {
    const picture = deps.node.picture;
    const waiting = (user: string) => deps.node?.waiting?.(user) ?? [];
    app.get('/api/node', (req: Req, res) => {
      const r = picture(req.session!.user);
      // `waiting` only where the node writes its configuration: elsewhere nothing can wait.
      res.status(r.ok ? 200 : 403).json(r.ok ? { ...r.picture, ...(deps.node?.waiting ? { waiting: waiting(req.session!.user).map((v) => v.proposal) } : {}) } : { error: r.why });
    });
    app.get('/node', (req: Req, res) => {
      const r = picture(req.session!.user);
      if (!r.ok) return void page(req, res, { title: 'Node' }, nodeRefusedPage(markdownToHtml(r.why)), 403);
      page(req, res, { title: `Node ${r.picture.node}` }, nodePage(r.picture, waiting(req.session!.user).map((v) => renderMessageView(v).html), { map: !!deps.node?.map, console: canOpenConsole(req.session!.user) }));
    });

    const inspect = deps.node.console;
    if (inspect) {
      app.get('/console', (req: Req, res) => {
        const { user } = req.session!;
        const deny = () => page(req, res, { title: 'Access denied' }, nodeRefusedPage(markdownToHtml('A node operator is required to open this page.')), 403);
        if (!canOpenConsole(user)) return deny();
        const r = picture(user);
        if (!r.ok) return deny();
        const cards = waiting(user);
        const data = inspect.read(r.picture, user, cards.map(v => v.proposal), deps.orgs?.nav(user));
        if (!data) return deny();
        page(req, res, { title: `Agent console · ${r.picture.node}`, console: true },
          consolePage(data, cards.map(v => renderMessageView(v).html), !!deps.node?.map));
      });

      // The public picture grants no access to prompts. Re-read both permissions on
      // every call, including after this user has already opened the console.
      app.post('/api/console/:operation', async (req: Req, res) => {
        const { operation } = req.params;
        if (operation !== 'start' && operation !== 'tools' && operation !== 'need' && operation !== 'installation') return void res.status(404).json({ error: 'not found' });
        const { user } = req.session!;
        const r = canOpenConsole(user) && picture(user);
        if (!r || !r.ok) return void res.status(403).json({ error: 'Node operator access required.' });
        if (!req.is('application/json')) return void res.status(400).json({ error: 'Expected JSON.' });
        if (operation === 'start') {
          const input = startInput(req.body);
          if (!input) return void res.status(400).json({ error: 'Invalid start preview.' });
          const preview = inspect.start(r.picture, user, input);
          if (!preview) return void res.status(404).json({ error: 'This project or entry point is unavailable.' });
          return void res.json(preview);
        }
        if (operation === 'installation' || operation === 'tools') {
          // Both paths can wait on another node. A sign-out in another tab revokes
          // this cookie even if the person remains an operator.
          const active = () => !expired(req.session!);
          const result = operation === 'installation'
            ? await inspect.installation(r.picture, user, req.body)
            : await inspect.change(r.picture, user, req.body, active);
          if (!active()) return void res.status(401).json({ error: 'not signed in' });
          if (!canOpenConsole(user) || !picture(user).ok) return void res.status(403).json({ error: 'Node operator access required.' });
          return void (result.ok ? res.json(result) : res.status(409).json({ error: result.why }));
        }
        const { id, action } = req.body ?? {};
        if (typeof id !== 'string' || (action !== 'plan' && action !== 'dismiss') || Object.keys(req.body).length !== 2)
          return void res.status(400).json({ error: 'Invalid request.' });
        if (!inspect.decideNeed(user, id, action === 'plan')) return void res.status(409).json({ error: 'This request is no longer available.' });
        res.json({ ok: true });
      });
    }
  }

  /** A room's threads as this viewer may see them, the newest root first (a page that cannot hold them all keeps those). */
  const threadsOf = (conv: Conversation, viewer: string) => {
    const all = conv.all();
    const news = roomNews(all, viewer);
    const posted = new Map(all.map((m, i) => [m.id, i])); // the order the roots were posted in
    return conv
      .threads()
      .filter((t) => visibleFor(viewer, t.root.visibleTo))
      .sort((a, b) => posted.get(b.root.id)! - posted.get(a.root.id)!)
      .map((summary) => {
        const msgs = conv.thread(summary.root.id);
        const state = threadState(msgs);
        return { summary, last: lastVisible(msgs, viewer), news: news.get(summary.root.id), ...(state ? { state } : {}) };
      });
  };
  app.get('/r/:slug', (req: Req, res) => {
    const project = roomOf(String(req.params.slug));
    if (!project) return notFound(req, res, 'room');
    const conv = history.conversation(roomConv(project.slug));
    page(req, res, { title: `#${project.slug}`, active: { slug: project.slug, kind: 'room' }, stream: { conv: conv.conv }, org: orgOfProject(req, project) }, roomPage(ownRoom(project), threadsOf(conv, req.session!.user).reverse(), nameOf));
  });

  app.get('/r/:slug/t/:tid', (req: Req, res) => {
    const project = roomOf(String(req.params.slug));
    if (!project) return notFound(req, res, 'room');
    const conv = history.conversation(roomConv(project.slug));
    const root = conv.message(String(req.params.tid));
    if (!root || root.thread) return notFound(req, res, 'thread');
    const viewer = req.session!.user;
    const msgs = conv.thread(root.id).filter((m) => visibleFor(viewer, m.visibleTo));
    // The room with the thread in its panel: one page, one stream that keeps both live (`panel`, below).
    page(req, res, { title: `#${project.slug} · thread`, active: { slug: project.slug, kind: 'room' }, stream: { conv: conv.conv, panel: root.id }, org: orgOfProject(req, project) }, roomPage(ownRoom(project), threadsOf(conv, viewer).reverse(), nameOf, { rootId: root.id, messages: msgs }));
  });

  // Another node's project (OpenSpec node-chat): the same two pages over the copy kept here. Its commands are typed on
  // its own node, so the composer suggests none.
  app.get(['/n/:org/:node/:slug', '/n/:org/:node/:slug/t/:tid'], async (req: Req, res) => {
    const { org, node, slug, tid } = req.params as Record<string, string | undefined>;
    const room = far?.in(org!).rooms.find((r) => r.node === node && r.slug === slug);
    if (!room) return notFound(req, res, 'room');
    const conv = far!.copies.conversation(room.conv);
    const viewer = farViewer(req.session!.user);
    const at = farPlace(room, far!.copies.why(room.conv));
    if (at.far) at.far.files = false;
    if (at.far && !room.state) at.far.files = await Promise.race([
      far!.copies.file(room.conv,far!.person(req.session!.user),{op:'info'}).catch(() => undefined),
      new Promise(resolve=>setTimeout(resolve,3000).unref()),
    ]) === 'files-v1';
    const title = `#${room.slug} · ${room.node}`;
    /** The newest that fit on one page; the page says when they are not all. */
    const fit = <T>(newest: T[]): T[] => {
      const some = fitting(newest);
      if (at.far && some.length < newest.length) at.far.cut = true;
      return some;
    };
    const threads = (): ReturnType<typeof threadsOf> => fit(threadsOf(conv, viewer)).reverse();
    if (tid === undefined) return page(req, res, { title, stream: { conv: room.conv }, verbs: [], org: orgId(room.org) }, roomPage(at, threads(), nameOf));
    const root = conv.message(tid);
    if (!root || root.thread) return notFound(req, res, 'thread');
    page(req, res, { title: `${title} · thread`, stream: { conv: room.conv, panel: root.id }, verbs: [], org: orgId(room.org) }, roomPage(at, threads(), nameOf, { rootId: root.id, messages: fit(conv.thread(root.id).filter((m) => visibleFor(viewer, m.visibleTo)).reverse()).reverse() }));
  });

  app.get(['/r/:peer/:slug', '/r/:peer/:slug/t/:tid'], async (req: Req,res)=>{
    const access=deps.personal?.(req.session!,true);
    if (!access?.g.owner || access.g.peer!==req.params.peer || access.g.project!==req.params.slug)
      return notFound(req,res,'room');
    const p=personalLink(access);
    const panel=typeof req.params.tid==='string'?req.params.tid:undefined;
    if (!p.roomPath || await access.call({op:'info',thread:panel}).catch(()=>undefined)!=='personal-v1') return notFound(req,res,'room');
    const at:Place={conv:access.conv,slug:p.project,path:p.roomPath,about:'On '+p.peer,far:{node:p.peer,files:true}};
    return page(req,res,{title:`#${p.project} · ${p.peer}`,stream:{conv:access.conv,panel},org:p.group,verbs:[]},
      roomPage(at,[],nameOf,panel?{rootId:panel,messages:[]}:undefined));
  });

  // Never reinterpret a saved link to a different project after a grant changes.
  app.get(['/personal', '/p/:peer/:slug'], (req: Req, res) => {
    const access = deps.personal?.(req.session!);
    if (!access) return notFound(req, res, 'conversation');
    const p = personalLink(access);
    if (!req.params.peer) return void res.redirect(303, p.path);
    if (p.peer !== req.params.peer || p.project !== req.params.slug) return notFound(req, res, 'conversation');
    page(req, res, { title: `${p.project} · ${p.peer}`, stream: { conv: p.conv }, org: p.group, verbs: [] },
      personalPage({ conv: p.conv, slug: p.project, path: p.path, about: access.g.driver, far: { node: p.peer, files: true } }));
  });

  app.get('/api/personal/activity', async (req: Req, res) => {
    const access = deps.personal?.(req.session!);
    if (!access || access.conv !== req.query.conv) return void res.sendStatus(404);
    const result = await access.call({ op: 'activity' }).catch(() => undefined) as { at?: unknown } | undefined;
    if (typeof result?.at !== 'string') return void res.sendStatus(503);
    res.json({ at: result.at });
  });

  app.get('/p/:slug', (req: Req, res) => {
    const project = roomOf(String(req.params.slug));
    if (!project) return notFound(req, res, 'room');
    const viewer = viewerOf(req.session!);
    const conv = history.conversation(privateConv(viewer.user, project.slug));
    page(req, res, { title: `${project.slug} · private`, active: { slug: project.slug, kind: 'private' }, stream: { conv: conv.conv }, org: orgOfProject(req, project) }, privatePage(project, viewer, conv.all().filter((m) => visibleFor(viewer.user, m.visibleTo)), nameOf));
  });

  // ── the live stream ─────────────────────────────────────────────────────────────────────────────
  // One Server-Sent Events connection per open page: the conversation's events after `Last-Event-ID`
  // (replayed on a reconnect), re-rendered for THIS viewer (a private reply reaches its person only),
  // and the person's own pushes (dialogs). A room page gets its feed's items (`thread`), a private page message
  // elements (`msg`), a room page with a thread in its panel (`panel`) both: the feed's items and the panel thread's
  // messages. Every page also gets the sidebar's news as it lands (`side`).
  const streams = new Map<string, number>(); // person → open streams
  app.get('/stream', (req: Req, res) => {
    const conv = typeof req.query.conv === 'string' ? req.query.conv : '';
    const thread = typeof req.query.thread === 'string' ? req.query.thread : undefined;
    const panel = typeof req.query.panel === 'string' ? req.query.panel : undefined;
    const person = req.session!.user;
    const personal=deps.personal?.(req.session!,conv.endsWith(':room'));
    if (personal && personal.conv===conv) {
      if ((streams.get(person)??0)>=STREAMS_PER_PERSON) return void res.sendStatus(429);
      streams.set(person,(streams.get(person)??0)+1);
      const at: Place = { conv, slug: personal.g.project, path: personal.room ? personalLink(personal).roomPath! : personalLink(personal).path, about: '', far: { node: personal.g.peer, files: true } };
      let after=0, closed=false;
      // The room snapshot is private to this stream. No cross-login copy on disk.
      const roots=new Map<string,Map<string,import('../journal.js').Message>>();
      res.setHeader('Content-Type','text/event-stream');
      res.setHeader('X-Accel-Buffering','no');
      res.flushHeaders();
      res.on('close',()=>{closed=true;streams.set(person,Math.max(0,(streams.get(person)??1)-1));});
      const poll=async()=>{
        if (closed) return;
        try {
          if (expired(req.session!)) throw Error();
          const result=await personal.call({op:'read',after}) as {cursor:number;more:boolean;messages:import('../journal.js').Message[]};
          if (!result || !Array.isArray(result.messages) || !Number.isSafeInteger(result.cursor)) throw Error();
          if (closed) return;
          if (expired(req.session!)) throw Error();
          res.write('event: personal\ndata: ready\n\n');
          for (const m of result.messages) {
            if (personal.room) {
              const rootId=m.thread??m.id;
              const group=roots.get(rootId)??new Map<string,import('../journal.js').Message>();
              group.set(m.id,m);
              roots.set(rootId,group);
              const root=group.get(rootId);
              if(!root) continue;
              const msgs=[...group.values()];
              const summary={root,replies:group.size-1,lastAt:msgs.at(-1)!.updatedAt};
              const card=feedItemHtml(at,summary,msgs.at(-1),nameOf,roomNews(msgs,person).get(rootId),panel,threadState(msgs));
              const html=signButtons(cfg.sessionSecret,card.html,conv);
              res.write('event: thread\ndata: '+JSON.stringify({id:rootId,html})+'\n\n');
              if(panel!==rootId) continue;
            }
            const html=signButtons(cfg.sessionSecret,messageHtml(m,nameOf,at).html,conv);
            res.write('event: msg\ndata: '+JSON.stringify({id:m.id,at:m.updatedAt,html,own:true})+'\n\n');
          }
          after=result.cursor;
          setTimeout(poll,result.more?50:2000).unref();
        } catch { res.end('event: unavailable\ndata: closed\n\n'); }
      };
      void poll();
      return;
    }
    const room = far?.find(conv);
    const parsed = parseConv(conv);
    const project = parsed && roomOf(parsed.slug);
    if (!room && (!parsed || !project || (parsed.kind === 'private' && parsed.user !== person))) return void res.status(404).json({ error: 'no such conversation' });
    if ((streams.get(person) ?? 0) >= STREAMS_PER_PERSON) return void res.status(429).json({ error: 'too many open pages' });
    streams.set(person, (streams.get(person) ?? 0) + 1);
    const at: Place = room ? farPlace(room) : parsed!.kind === 'room' ? ownRoom(project!) : ownPrivate(project!, person);
    if (room && at.far) at.far.files=true;
    const viewer = room ? farViewer(person) : person; // as the conversation names them
    // From here on: whatever fails below, a page that went away gives its place back and nothing goes on for it.
    const offs: (() => void)[] = [];
    req.on('close', () => {
      for (const off of offs) off();
      const n = (streams.get(person) ?? 1) - 1;
      if (n > 0) streams.set(person, n);
      else streams.delete(person);
    });
    const c = room ? far!.copies.conversation(conv) : history.conversation(conv);
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('X-Accel-Buffering', 'no'); // nginx: no proxy buffering on this response
    res.flushHeaders();
    const send = (event: string, id: number | undefined, data: unknown) => {
      const d = data && typeof data === 'object' && typeof (data as { html?: unknown }).html === 'string' ? { ...data, html: signButtons(cfg.sessionSecret, (data as { html: string }).html, room && conv) } : data;
      res.write(`event: ${event}\n${id !== undefined ? `id: ${id}\n` : ''}data: ${JSON.stringify(d)}\n\n`);
    };
    const frame = (ev: Stored) => {
      const m = c.message(ev.id);
      if (!m) return;
      const root = m.thread ?? m.id;
      if (parsed?.kind !== 'private' && !thread) {
        // The feed: the thread this event touched, re-rendered (a private root stays its person's).
        const rootMsg = c.message(root);
        if (!rootMsg || !visibleFor(viewer, rootMsg.visibleTo)) return send('noop', ev.seq, {});
        const summary = c.threads().find((t) => t.root.id === root);
        if (!summary) return send('noop', ev.seq, {});
        const msgs = c.thread(root);
        send('thread', ev.seq, { id: root, html: feedItemHtml(at, summary, lastVisible(msgs, viewer), nameOf, roomNews(msgs, viewer).get(root), panel, threadState(msgs)).html });
        if (root !== panel) return; // the panel's thread goes on below, as a thread page's message
      } else if (thread && root !== thread) return send('noop', ev.seq, {}); // another thread of the room
      if (!visibleFor(viewer, m.visibleTo)) return send('noop', ev.seq, {}); // someone else's private reply (the id still advances)
      // `text` and `own`: for the client's notification while the tab is hidden (a person's own post never notifies).
      // `at`: the message's last change on the server's clock — what the client records as seen while the page is in view.
      send('msg', ev.seq, { id: m.id, thread: m.thread, at: m.updatedAt, html: messageHtml(m, nameOf, at).html, text: bodyAt(at, m, nameOf).text, own: m.by?.id === viewer });
    };
    const last = Number(req.get('last-event-id') ?? req.query.since ?? NaN);
    if (Number.isFinite(last)) for (const ev of c.since(last)) frame(ev);
    else send('ready', c.seq, {});
    offs.push(c.subscribe(frame));
    // The sidebar, live: news in any room or in this person's private conversations (unread.ts sideNews). No event
    // id — these are not the page's conversation, and a reconnect does not replay them: the next page renders the
    // sidebar whole.
    offs.push(...rooms()
      .flatMap((p) => [roomConv(p.slug), privateConv(person, p.slug)])
      .filter((id) => history.fileOf(id))
      .map((id) => ({ other: history.conversation(id), as: person }))
      .concat(farEntries().map((r) => ({ other: far!.copies.conversation(r.conv), as: farViewer(person) })))
      .map(({ other, as }) =>
        other.subscribe((ev) => {
          const d = sideNews(other, ev, as);
          if (d) send('side', undefined, d);
        })));
    // Another node's room is read while a page of it is open, and says when nothing comes from there (node-chat D4).
    if (room) {
      const state = (why: string | undefined): void => send('state', undefined, { text: why ?? '' });
      state(far!.copies.why(conv));
      offs.push(far!.copies.onWhy(conv, state), far!.copies.watch(conv, far!.person(person)));
    }
    offs.push(driver.onUser(person, (p) => send(p.kind, undefined, p)));
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    offs.push(() => clearInterval(ping));
  });

  // ── the page Map (OpenSpec topology-map) ────────────────────────────────────────────────────────
  // The page carries the map; its stream the node's activity as marks: element ids and a mark, never an event's own
  // fields (a session's key names a channel, a thread, a person). Each is decided by `see` on the node, as the page
  // Node is; the stream ends itself after ten minutes, so the browser's reconnect is decided again (D4).
  const map = deps.node?.map;
  if (map && library) {
    app.get('/map', (req: Req, res) => {
      const r = map.read(req.session!.user);
      if (!r.ok) return void page(req, res, { title: 'Map' }, nodeRefusedPage(markdownToHtml(r.why)), 403);
      page(req, res, { title: `Map of ${r.map.node}`, map: { library: library.path } }, mapPage(r.map, canOpenConsole(req.session!.user)));
    });
    app.get('/map/stream', (req: Req, res) => {
      const person = req.session!.user;
      if ((streams.get(person) ?? 0) >= STREAMS_PER_PERSON) return void res.status(429).json({ error: 'too many open pages' });
      const r = map.read(person);
      if (!r.ok) return void res.status(403).json({ error: r.why });
      streams.set(person, (streams.get(person) ?? 0) + 1);
      const offs: (() => void)[] = [];
      let closed = false;
      const close = (): void => {
        if (closed) return;
        closed = true;
        for (const off of offs) off();
        const n = (streams.get(person) ?? 1) - 1;
        if (n > 0) streams.set(person, n);
        else streams.delete(person);
      };
      req.on('close', close);
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      const send = (event: string, marks: MarkOn[]): void => void res.write(`event: ${event}\ndata: ${JSON.stringify({ marks })}\n\n`);
      const marksOf = (slugs: string[], kind: 'working' | 'held'): MarkOn[] =>
        [...new Set(slugs)].flatMap((project) => activityMarks(kind === 'working' ? { kind: 'turn', project, state: 'started' } : { kind: 'held', project }, r.map));
      send('snapshot', [...marksOf(map.busy(), 'working'), ...marksOf(map.held(), 'held')]);
      offs.push(map.activity.subscribe((a) => {
        // A project stays working while another turn of it runs, and held while another message of it waits: the end
        // of one is no `idle`, the release of one no `released`.
        const still = (a.kind === 'turn' && a.state === 'ended' && map.busy().includes(a.project)) || (a.kind === 'held' && a.released && map.held().includes(a.project));
        const m = activityMarks(a, r.map).filter((x) => !still || (x.mark !== 'idle' && x.mark !== 'released'));
        if (m.length) send('marks', m);
      }));
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      const end = setTimeout(() => {
        close();
        res.end();
      }, map.streamMs ?? 10 * 60_000);
      offs.push(() => clearInterval(ping), () => clearTimeout(end));
    });
  }

  // ── posting, actions, dialogs ───────────────────────────────────────────────────────────────────
  const posts = new Map<string, number[]>(); // user → post times in the last minute
  const rateLimited = (user: string): boolean => {
    const t = now();
    const recent = (posts.get(user) ?? []).filter((x) => t - x < 60_000);
    recent.push(t);
    posts.set(user, recent);
    return recent.length > POSTS_PER_MINUTE;
  };
  // Only an exact, currently admitted workspace is routable. A peer/slug in a URL conveys no authority.
  const workspace = (req: Req) => deps.ensembles?.(req.session!)?.find(w => w.path === req.path.replace(/^\/api\//,'/'));
  const paths = ['/ensemble/:slug','/ensemble/:peer/:slug'];
  app.get(paths, (req: Req, res) => {
    const w = workspace(req);
    if (!w) return notFound(req,res,'workspace');
    page(req,res,{ title:'Ensemble · ' + w.slug, ensemble:w.path },
      h`<div id="ensemble" data-node="${w.peer ?? ''}" data-project="${w.slug}"><p role="status">Opening workspace…</p></div>`);
  });
  const api = paths.map(p => '/api' + p);
  app.get(api, async (req: Req, res) => {
    const w = workspace(req);
    if (!w) return void res.status(404).json({error:'Workspace unavailable.'});
    const out = await w.call(typeof req.query.brain === 'string' ? {op:'brain',topic:req.query.brain} :
      {op:'read',run:typeof req.query.run === 'string' ? req.query.run : undefined,
      after:Number(req.query.after) || 0, offset:Number(req.query.offset) || 0}).catch(() => undefined);
    if (!out) return void res.status(503).json({error:'Cannot reach this workspace. Check the owner link and access.'});
    res.json(ensembleView(out));
  });
  app.post(api, async (req: Req, res) => {
    const w = workspace(req);
    if (!w) return void res.status(404).json({error:'Workspace unavailable.'});
    if (rateLimited(req.session!.user)) return void res.status(429).json({error:'Too many actions.'});
    if (!req.is('application/json') || !req.body?.id || typeof req.body.op !== 'string' ||
        ['read','info','brain'].includes(req.body.op)) return void res.status(400).json({error:'Invalid command.'});
    const out = await w.call(req.body).catch(() => undefined);
    if (!out) return void res.status(503).json({error:'Outcome unknown. Refresh before retrying.'});
    res.status(typeof out === 'object' && 'error' in out ? 409 : 200).json(out);
  });
  // A failure on the core's path is journaled (and reaches Sentry), and the conversation hears it.
  const reported = (what: string, conv: string, thread: string | undefined) => (e: unknown) => {
    const text = errText(e instanceof Error ? e : new Error(`${what}: ${String(e)}`));
    void driver.post({ conv, ...(thread ? { thread } : {}) }, { kind: 'text', text }).catch(() => {});
  };

  // A message to another node's agent: that node takes it or says why not, and the page keeps the text then (app.js).
  async function postFar(room: FarEntry, s: Session, text: string, thread: string | undefined, files: unknown, res: Response, next: NextFunction): Promise<void> {
    const no = (status: number, error: string): void => void res.status(status).json({ error });
    if (rateLimited(s.user)) return no(429, 'too many messages — wait a minute');
    const ids = Array.isArray(files) ? files : [];
    if (ids.length > MAX_FILES || ids.some(id => typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) return no(400, 'Files cannot be sent to a project of another node. Nothing was sent.');
    if (!text && !ids.length) return no(400, 'empty message');
    if (text.startsWith('/')) return no(409, `Commands for ${room.slug} are typed on ${room.node}, in a chat of its own. Nothing was sent.`);
    const root = thread === undefined ? undefined : far!.copies.conversation(room.conv).message(thread);
    if (thread !== undefined && (!root || root.thread)) return no(404, 'no such thread');
    try {
      const r = await far!.copies.say(room.conv, speaker(s), text, thread, ids);
      if ('why' in r) return no(409, r.why);
      res.json(r);
    } catch (e) {
      next(e);
    }
  }

  app.post('/post', (req: Req, res, next) => {
    const s = req.session!;
    const body = (req.body ?? {}) as { conv?: unknown; thread?: unknown; text?: unknown; files?: unknown };
    const conv = typeof body.conv === 'string' ? body.conv : '';
    const thread = typeof body.thread === 'string' && body.thread ? body.thread : undefined;
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, MAX_TEXT) : '';
    const room = far?.find(conv);
    const privateNode=deps.personal?.(s,conv.endsWith(':room'));
    if (privateNode && privateNode.conv===conv) {
      if (rateLimited(s.user)) return void res.status(429).json({error:'Too many messages'});
      const id=req.body?.requestId;
      return void privateNode.call({op:'post',text,id,thread,files:body.files as string[]}).then(result=>result?res.json(result):res.status(409).json({error:'Could not confirm delivery. Check the conversation before retrying.'}),next);
    }
    if (room) return postFar(room, s, text, thread, body.files, res, next);
    const parsed = parseConv(conv);
    if (!parsed || !roomOf(parsed.slug)) return void res.status(404).json({ error: 'no such conversation' });
    if (parsed.kind === 'private' && parsed.user !== s.user) return void res.status(403).json({ error: 'not your conversation' });
    if (rateLimited(s.user)) return void res.status(429).json({ error: 'too many messages — wait a minute' });
    const c = history.conversation(conv);
    if (thread) {
      const root = c.message(thread);
      if (!root || root.thread || parsed.kind !== 'room') return void res.status(404).json({ error: 'no such thread' });
    }
    // The files attached: uploaded before the post (PUT /upload), named by id, each found in this conversation's
    // folder for this person — a stranger's id, another conversation's file or a private upload of someone else is
    // simply not there.
    const fileIds = Array.isArray(body.files) ? body.files.filter((x): x is string => typeof x === 'string') : [];
    if (fileIds.length > MAX_FILES) return void res.status(400).json({ error: `at most ${MAX_FILES} files per message` });
    const stored = fileIds.map((fid) => findUpload(deps.filesRoot, parsed.slug, fid, s.user));
    if (stored.some((f) => !f)) return void res.status(400).json({ error: 'an attached file is unknown — attach it again' });
    const files = stored as NonNullable<(typeof stored)[number]>[];
    if (!text && !files.length) return void res.status(400).json({ error: 'empty message' });
    const id = ids();
    const isCmd = text.startsWith('/');
    const line = isCmd ? text.slice(1).replace(CMD_WORD, '') : '';
    // A tool's definition typed in the chat (`/aven plug {…}`) may hold a literal credential: the router refuses it and
    // no file the bot writes may keep it (config-writes, *A token in the chat*), so the history keeps the line without
    // its JSON. The router still reads the line as typed. The verb is taken as the router takes it: the line trimmed,
    // its first word (so `/ plug {…}`, a space after the slash, is cut too).
    const verb = line.trim().split(/\s+/, 1)[0]!.toLowerCase();
    const kept = isCmd && (verb === 'plug' || verb === 'add') && text.includes('{') ? `${text.slice(0, text.indexOf('{'))}{definition not kept}` : text;
    const meta: FileMeta[] = files.map((f) => ({ id: f.id, name: f.name, size: f.size }));
    c.append({ t: 'post', id, ...(thread ? { thread } : {}), by: { id: s.user, ...(s.name ? { name: s.name } : {}) }, text: kept, ...(isCmd ? { cmd: true as const, visibleTo: s.user } : {}), ...(meta.length ? { files: meta } : {}) });
    const actor = { tenant: cfg.org, user: s.user };
    if (isCmd) {
      // A command typed at a room's top level is its own thread: the typed line is the root and the router's private
      // replies go into it — the page the client opens for the post (the first web canary saw the replies land in the
      // room's list as separate cards while the thread page stayed empty). In a thread or a private conversation the
      // replies stay where the command was typed.
      const replyThread = thread ?? (parsed.kind === 'room' ? id : undefined);
      const ctx: WebCtx = { conv, ...(replyThread ? { thread: replyThread } : {}), user: s.user };
      // `/help`: the web's own — the Home cheat-sheet, as a dialog on this page (the router knows no help verb).
      if (/^help\b/i.test(line)) void core.home({ ...actor, user: s.user }, driver).catch(reported('help', conv, replyThread));
      else void commands.run({ text: line, conv, actor, ctx }, driver).catch(reported('command', conv, replyThread));
    } else if (thread && c.message(thread)?.cmd) {
      // A plain line in a command's own thread (its root is the typed command): say where the agent reads.
      void driver.postPrivate({ conv, thread }, s.user, { kind: 'text', text: COMMAND_THREAD_NOTE }).catch(() => {});
    } else {
      const msg: ChatMessage = {
        conv,
        id,
        ...(thread ? { thread } : {}),
        text,
        actor,
        direct: parsed.kind === 'private',
        hasFiles: files.length > 0,
        files: async () => (files.length ? { refs: files.map(toRef), bearer: '' } : undefined),
        claim: () => true,
      };
      // A top-level post in a room starts a thread (the core's mention path); a reply or a private line continues one.
      const run = parsed.kind === 'room' && !thread ? messages.onMention(msg, driver) : messages.onMessage(msg, driver);
      void run.catch(reported('message', conv, thread ?? (parsed.kind === 'room' ? id : undefined)));
    }
    res.json({ id, ...(parsed.kind === 'room' ? { thread: thread ?? id } : {}) });
  });

  // An upload: the bytes of ONE file, named in the query, into this person's conversation. The size cap is the
  // body parser's (413 names the file below); the type allow-list is the sandbox pipeline's (attachments.ts), applied
  // here already so a refused file is named before the message is sent, not skipped after.
  // An upload is the file's bytes as the body (one request per file, app.js), capped at the configured size — read
  // only here, after the session gate and the CSRF check, so a stranger's body is never buffered.
  app.put('/upload', express.raw({ type: () => true, limit: `${cfg.maxFileMb}mb` }), async (req: Req, res) => {
    const s = req.session!;
    const conv = typeof req.query.conv === 'string' ? req.query.conv : '';
    const name = typeof req.query.name === 'string' ? req.query.name.slice(0, 200) : '';
    const parsed = parseConv(conv);
    const remote = far?.find(conv);
    const owner=deps.personal?.(s,conv.endsWith(':room'));
    if (owner?.conv!==conv && !remote && (!parsed || !roomOf(parsed.slug) || (parsed.kind === 'private' && parsed.user !== s.user))) return void res.status(404).json({ error: 'no such conversation' });
    if (!name) return void res.status(400).json({ error: 'the upload needs a file name' });
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!data.byteLength) return void res.status(400).json({ error: `${name} is empty` });
    if (!isSupported(mimeOf(name), name)) return void res.status(415).json({ error: `${name}: not a file type the agent can read (images, PDF, text, office documents)` });
    if (rateLimited(s.user)) return void res.status(429).json({ error: 'too many uploads — wait a minute' });
    if (owner && owner.conv===conv) {
      try { return void res.json(await upload(file=>transfer(s,res,()=>owner.call({op:'file',file})),s.user,name,data)); }
      catch {return void res.status(409).json({error:'Remote upload incomplete.'});}
    }
    if (remote) {
      const person = far!.person(s.user);
      try {
        return void res.json(await upload(v => transfer(s,res,()=>far!.copies.file(conv,person,v)),person,name,data));
      } catch { return void res.status(409).json({error:'Upload incomplete. Retry when the other node is online.'}); }
    }
    const f = storeUpload(deps.filesRoot, conv, name, data);
    log.info(`web: ${s.user} uploaded ${f.name} (${f.size} bytes) to ${conv}`);
    res.json({ id: f.id, name: f.name, size: f.size });
  });

  // A download: the session, then the room's files or the viewer's own private ones (files.ts); served as an
  // attachment with the type its name says and no sniffing, never rendered in the page's origin.
  app.get('/node-files/:conv/:msg/:id', async (req:Req,res) => {
    const {conv,msg,id} = req.params as Record<string,string>;
    const room = far?.find(conv);
    const personal=deps.personal?.(req.session!,conv.endsWith(':room'));
    const own=personal && personal.conv===conv;
    const part=(offset:number)=>transfer(req.session!,res,()=>own ? personal.call({op:'file',file:{op:'get',msg,id,offset}}) :
      far!.copies.file(conv,far!.person(req.session!.user),{op:'get',msg,id,offset})).catch(() => undefined);
    const m = room && far!.copies.conversation(conv).message(msg);
    const f = own ? await part(-1) as {name:string;size:number}|undefined : m?.files?.find(x => x.id === id);
    if (!f || (!own && !visibleFor(farViewer(req.session!.user),m?.visibleTo))) return void res.sendStatus(404);
    res.setHeader('Content-Disposition',attachmentDisposition(f.name));
    res.setHeader('Cache-Control','private, no-store');
    res.type(mimeOf(f.name));
    for (let offset=0;offset<f.size;offset+=CHUNK) {
      const data = await part(offset);
      const b = typeof data === 'string' ? Buffer.from(data,'base64') : undefined;
      if (!b || b.length !== Math.min(f.size-offset,CHUNK)) return void (res.headersSent ? res.destroy() : res.sendStatus(404));
      if (res.destroyed) return;
      res.write(b);
    }
    res.end();
  });
  app.get('/files/:slug/:id', (req: Req, res) => {
    const slug = String(req.params.slug);
    if (!roomOf(slug)) return void res.status(404).json({ error: 'no such room' });
    const f = findUpload(deps.filesRoot, slug, String(req.params.id), req.session!.user);
    if (!f) return void res.status(404).json({ error: 'no such file' });
    res.setHeader('Content-Disposition', attachmentDisposition(f.name));
    res.setHeader('Cache-Control', 'private, no-store');
    res.type(mimeOf(f.name));
    res.sendFile(f.path);
  });

  app.post('/action', (req: Req, res, next) => {
    const s = req.session!;
    const b = (req.body ?? {}) as { action?: unknown; value?: unknown; sig?: unknown; conv?: unknown; thread?: unknown; msg?: unknown };
    const action = typeof b.action === 'string' ? b.action : '';
    // A proposal decided on the page *Node* (proposal-inbox): no conversation of this chat carries the button, and the
    // proposal's own may be another surface's. Only a button this server rendered; the answer says what the presser is
    // told and that the page is stale.
    const decide = deps.node?.decide;
    if (decide && !b.conv && (action === 'proposal_apply' || action === 'proposal_dismiss')) {
      const id = typeof b.value === 'string' ? b.value : '';
      if (!verifyButton(cfg.sessionSecret, action, id, b.sig)) return void res.status(403).json({ error: 'unknown button — reload the page' });
      return void decide(s.user, id, action === 'proposal_apply').then((r) => res.status(200).json({ ok: true, reload: true, ...(r.reply ? { reply: r.reply } : {}) }), next);
    }
    const h = core.actions[action];
    if (!h) return void res.status(400).json({ error: `unknown action ${action}` });
    const value = typeof b.value === 'string' ? b.value : '';
    const conv = typeof b.conv === 'string' ? b.conv : '';
    const room = far?.find(conv);
    const personal=deps.personal?.(s,conv.endsWith(':room'));
    if (personal && personal.conv===conv) {
      if (typeof b.msg!=='string' || !verifyButton(cfg.sessionSecret,action,value,b.sig,conv)) return void res.sendStatus(403);
      return void personal.call({op:'press',id:b.msg,action,value}).then(ok=>ok?res.json({ok:true}):res.status(409).json({error:'Action unavailable'}),next);
    }
    // Only a button this server rendered (buttons.ts): the core's handlers trust the value as Slack's would.
    if (!verifyButton(cfg.sessionSecret, action, value, b.sig, room && conv)) {
      log.warn(`web: rejected an unsigned ${action} from ${s.user}`);
      return void res.status(403).json({ error: 'unknown button — reload the page' });
    }
    if (room) {
      // That node acts on it, and only on a button of a message it wrote there itself (node-chat D8).
      if (!PRESSES.has(action) || typeof b.msg !== 'string') return void res.status(400).json({ error: `this button does not act on ${room.node}` });
      return void far!.copies.press(conv, speaker(s), { msg: b.msg, action, value })
        .then((r) => ('why' in r ? res.status(409).json({ error: r.why }) : res.status(202).json({ ok: true })), next);
    }
    const parsed = parseConv(conv);
    if (!parsed || !roomOf(parsed.slug) || (parsed.kind === 'private' && parsed.user !== s.user)) return void res.status(404).json({ error: 'no such conversation' });
    const thread = typeof b.thread === 'string' && b.thread ? b.thread : undefined;
    const msgId = typeof b.msg === 'string' && b.msg ? b.msg : undefined;
    const msg = msgId ? history.conversation(conv).message(msgId) : undefined;
    const a: ChatAction = {
      id: action,
      value,
      actor: { tenant: cfg.org, user: s.user },
      where: { conv, ...(thread ? { thread } : {}) },
      ...(msgId ? { msg: { conv, id: msgId, ...(thread ? { thread } : {}) } } : {}),
      canDialog: true,
      ctx: { conv, ...(thread ? { thread } : {}), user: s.user } satisfies WebCtx,
    };
    void h(a, driver).catch(reported(`action ${action}`, conv, thread));
    res.status(202).json({ ok: true });
  });

  app.post('/dialog', async (req: Req, res, next) => {
    const s = req.session!;
    // An organisation's step (webjoin.ts): the answer is the next dialog, in the response, so it works on a page without a
    // stream too (the Home of a node that has no room yet). Who may take it is asked there, at every step.
    const step = (req.body as { org?: unknown } | undefined)?.org;
    if (deps.orgs && typeof step === 'string') {
      if (rateLimited(s.user)) return void res.status(429).json({ error: 'too many requests — wait a minute' });
      const raw = (req.body as { values?: unknown }).values;
      try {
        const r = await deps.orgs.step(step, raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}, s.user);
        if ('refused' in r) {
          log.warn(`web: ${s.user} was refused the organisations' step ${JSON.stringify(step.slice(0, 20))}`);
          return void res.status(403).json({ error: r.refused });
        }
        const { title, html } = renderOrgDialog(r, { nameOf });
        return void res.json({ dialog: { title, html: html.html, ...(r.kind === 'said' && r.changed ? { changed: true } : {}) } });
      } catch (e) {
        return next(e);
      }
    }
    const b = (req.body ?? {}) as { dialog?: unknown; values?: unknown; conv?: unknown; thread?: unknown };
    // The dialog this driver opened for THIS person, and the form it holds: the handler and its metadata come from
    // the server, never from the browser (the security review of 2026-10-30).
    const dialogId = typeof b.dialog === 'string' ? b.dialog : '';
    const d = driver.dialogOf(dialogId);
    if (!d || d.user !== s.user || !d.submit) return void res.status(404).json({ error: 'this dialog has expired — open it again' });
    const id = d.submit.id;
    const h = core.submits[id];
    if (!h) return void res.status(400).json({ error: `unknown dialog ${id}` });
    const values: DialogSubmit['values'] = {};
    if (b.values && typeof b.values === 'object') {
      for (const [k, v] of Object.entries(b.values as Record<string, unknown>)) {
        if (typeof v === 'string') values[k] = v.slice(0, MAX_TEXT);
        else if (Array.isArray(v)) values[k] = v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 1000));
      }
    }
    const sub: DialogSubmit = { id, meta: d.submit.meta, values, actor: { tenant: cfg.org, user: s.user } };
    driver.submitted(dialogId);
    // Where a failure is told: a conversation this person may see, or nowhere.
    const pc = typeof b.conv === 'string' ? parseConv(b.conv) : undefined;
    const conv = pc && roomOf(pc.slug) && (pc.kind === 'room' || pc.user === s.user) ? (b.conv as string) : undefined;
    void h(sub, driver).catch((e) => {
      log.error(`web dialog ${id}: ${e instanceof Error ? e.message : String(e)}`);
      captureError(e, { subsystem: 'web-dialog' });
      if (conv) void driver.postPrivate({ conv, ...(typeof b.thread === 'string' && b.thread ? { thread: b.thread } : {}) }, s.user, { kind: 'text', text: errText(e) }).catch(() => {});
    });
    res.status(202).json({ ok: true });
  });

  app.use((req: Req, res) => (isApi(req) ? res.status(404).json({ error: 'not found' }) : notFound(req, res, 'page')));
  app.use((err: unknown, req: Req, res: Response, _next: NextFunction) => {
    const status = (err as { status?: number }).status ?? 500;
    // A JSON parser can include a fragment of a draft in its exception message.
    if (/^\/api\/console\//i.test(req.path)) {
      if (status >= 500) log.error(`web console: request failed (${status})`);
      return void res.status(status).json({ error: status === 413 ? 'Preview too large.' : 'Could not process this console request.' });
    }
    if (status === 413 && req.path === '/upload') {
      const name = typeof req.query.name === 'string' ? req.query.name.slice(0, 200) : 'the file';
      return void res.status(413).json({ error: `${name} is too large (limit ${cfg.maxFileMb} MB)` });
    }
    if (status >= 500) {
      log.error(`web ${req.method} ${req.path}: ${err instanceof Error ? err.message : String(err)}`);
      captureError(err, { subsystem: 'web' });
    }
    res.status(status).json({ error: status >= 500 ? 'server error' : (err instanceof Error ? err.message : 'bad request') });
  });

  let listener: Server | undefined;
  return {
    app,
    listen: () =>
      new Promise((resolve, reject) => {
        const l = app.listen(cfg.port, cfg.bind, () => {
          listener = l;
          const addr = l.address();
          resolve({ port: typeof addr === 'object' && addr ? addr.port : cfg.port });
        });
        l.once('error', reject);
      }),
    close: () => new Promise<void>((resolve) => (listener ? listener.close(() => resolve()) : resolve())),
  };
}

/** What another node's page may hold, in characters: its messages are that node's to make long and many, and drawing them holds up everybody here. */
const FAR_PAGE = 2_000_000;
/** The first of the items, newest first, that fit on one page. */
function fitting<T>(items: T[]): T[] {
  let size = 0;
  const n = items.findIndex((x) => (size += JSON.stringify(x).length) > FAR_PAGE);
  return n < 0 ? items : items.slice(0, Math.max(1, n));
}

function lastVisible(msgs: Message[], viewer: string): Message | undefined {
  for (let i = msgs.length - 1; i >= 0; i--) if (visibleFor(viewer, msgs[i].visibleTo)) return msgs[i];
  return undefined;
}

const h404 = (what: string): Html => h`<h1>Not found</h1><p>No such ${what}.</p>`;

/** The drawing library of the page *Map* (Cytoscape.js), from the installed package: its bytes, and a path with its version. */
function cytoscapeAsset(): { path: string; body: Buffer } {
  const file = createRequire(import.meta.url).resolve('cytoscape/dist/cytoscape.min.js');
  const version = (JSON.parse(readFileSync(join(dirname(file), '..', 'package.json'), 'utf8')) as { version: string }).version;
  return { path: `/assets/vendor/cytoscape-${version}.min.js`, body: readFileSync(file) };
}
