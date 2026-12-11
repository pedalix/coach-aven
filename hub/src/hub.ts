// The hub (OpenSpec `messaging-hub`, design D3–D5; `hub-open-network`, design N1–N7): one Durable Object
// that every installation's bot keeps one outbound WebSocket to.
// - An installation claims its name with a signed challenge: first come, first served under the
//   configuration's registration policy, or reserved there for the operator's own keys (N1, N7).
// - It tells the hub whom it hears from: its pinned peers, the allow list (N3). The hub routes sealed
//   envelopes it cannot read only along those lists, and keeps them until the recipient acks.
// - Presence and removals go only along relationships (N4); expiries go to the sender, by envelope id.
// - It sees installations, never agents (N5), and decides nothing about which agent may ask which.
// - A node lists itself under the id of each organisation it holds (OpenSpec `node-login`, D5); the hub
//   sends that list to the nodes listed under the same id and to nobody else, and decides nothing by it.
// - A sign-in's answer that a person confirmed on the hub's page (OpenSpec `organisation-membership`, D5) is
//   passed to the live connection of the installation its state names, and nowhere else; nothing of it is kept.
//
// Stateless in memory on purpose: connections are found through their sockets' attachments
// (WebSocket Hibernation), everything else is in SQLite (store.ts). So an eviction between messages
// loses nothing, and keep-alive pings are answered by the runtime without waking the object.
import { DurableObject } from 'cloudflare:workers';
import { challengeText, parseClientFrame, parseSignInAnswer, parseWireEnvelope, signInNode, type HubFrame, type Removed, type WireEnvelope } from '../../src/messaging/protocol.js';
import { keysValidAt, parseHubConfig, reservation, reservedNameOfKey, type HubConfig } from './config.js';
import { randomNonce, verifyEd25519 } from './crypto.js';
import { claimBucket } from './net.js';
import { HubStore } from './store.js';
import { log, type Level, type SentryEnv } from './report.js';

export interface Env extends SentryEnv {
  HUB: DurableObjectNamespace<Hub>;
  /** Secret: the registration policy — {registration, reserved, limits?} (config.ts). */
  HUB_CONFIG: string;
  /** Envelope expiry in days (default 7). */
  HUB_EXPIRY_DAYS?: string;
}

interface Attachment {
  nonce: string;
  host: string;
  acceptedAt: number;
  /** The name the connection said it claims (`?as=`): an `auth` for another name is refused. */
  hint?: string;
  /** The client's address (`CF-Connecting-IP`), for the claim limit. */
  ip?: string;
  installation?: string;
  /** The key it authenticated with: a later configuration may stop admitting it. */
  key?: string;
  authedAt?: number;
  /** The `allow` throttle: when this connection's current window started, and lists taken in it. */
  allowWindow?: number;
  allowCount?: number;
  /** The same for `listing`, counted apart: a member's bot re-sends its allow list as listed nodes come and go. */
  listingWindow?: number;
  listingCount?: number;
}

/**
 * Why an `auth` is refused — the close reason the bot logs — and how loudly the hub logs it. On an open
 * hub most refusals are other people's business (info); a reserved name claimed with another key is our
 * own bot misconfigured or someone posing as it.
 */
const REFUSALS = {
  'not authenticated': 'info',
  'unsupported version': 'warn',
  'hint mismatch': 'warn',
  'bad signature': 'warn',
  'bad config': 'error',
  reserved: 'error',
  'name taken': 'info',
  'key holds a name': 'info',
  closed: 'info',
  'claim limit': 'info',
} as const satisfies Record<string, Level>;
type Refusal = keyof typeof REFUSALS;

const DAY_MS = 86_400_000;
const AUTH_TIMEOUT_MS = 10_000;
/** A bot sends its allow list after each hello and after a reload that changed it: 10 in 10 minutes is plenty. */
const ALLOW_PER_WINDOW = 10;
const ALLOW_WINDOW_MS = 10 * 60_000;
const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

export class Hub extends DurableObject<Env> {
  private readonly store: HubStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new HubStore(ctx.storage.sql);
    // Keep-alives never wake the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    // First request after a deploy: migrate, then align with the configuration (revocations).
    void ctx.blockConcurrencyWhile(async () => {
      const migrated = this.store.migrate();
      if (migrated) log('info', 'hub.schema.migrated', migrated);
      const cfg = this.config();
      if (cfg) this.alignWithConfig(cfg);
    });
  }

  /**
   * Apply a (new) configuration to the names held now. Every binding is stored — claimed names and
   * reserved ones alike, the key that last used each — so this sees offline names too:
   * - a name reserved for nobody now, or for keys that do not list the key it is bound to, is revoked:
   *   tombstoned, its outbox and allow list dropped, its connection closed, and reported to the
   *   installations that allow it — connected or not, with an outbox or without;
   * - a name no longer reserved stays bound to its key, as a claimed name: dropping a reservation ends the
   *   protection, not the binding;
   * - a live connection whose key the configuration still lists but no longer accepts (a rotation past its
   *   `notAfter`) is disconnected (`reserved`), and the name stays.
   */
  alignWithConfig(cfg: HubConfig): void {
    const now = Date.now();
    for (const row of this.store.boundNames()) {
      const keys = reservation(cfg, row.name);
      if (keys === undefined) continue;
      if (keys === null || !keys.some((k) => k.key === row.key)) this.removeName(row.name, 'revoked');
    }
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.att(ws);
      if (!a.installation) continue;
      const keys = reservation(cfg, a.installation);
      if (keys === undefined) continue;
      if (keys === null) this.removeName(a.installation, 'revoked');
      else if (!keysValidAt(keys, now).some((k) => k.key === a.key)) {
        ws.serializeAttachment({ ...a, installation: undefined });
        ws.close(4003, 'reserved');
        for (const peer of this.edges(a.installation)) this.presenceTo(peer);
      }
    }
  }

  /**
   * How a log line names an installation: as `installation` — a Sentry tag, part of the reporter's dedupe
   * key — for the operator's reserved names, a set the operator chose; as `claimed`, a plain field, for
   * anyone else's. Names claimed by the thousand on an open hub then cannot turn repeats into events.
   */
  private who(name: string): { installation: string } | { claimed: string } {
    const cfg = this.config();
    return cfg && reservation(cfg, name) !== undefined ? { installation: name } : { claimed: name };
  }

  /** The configuration, or undefined when it does not parse: logged, and every connection refused. */
  private config(): HubConfig | undefined {
    try {
      return parseHubConfig(this.env.HUB_CONFIG);
    } catch (e) {
      log('error', 'hub.config.invalid', { error: e instanceof Error ? e.message : String(e) });
      return undefined;
    }
  }
  private expiryMs(): number {
    const d = Number(this.env.HUB_EXPIRY_DAYS ?? 7);
    return (Number.isFinite(d) && d > 0 ? d : 7) * DAY_MS;
  }
  private att(ws: WebSocket): Attachment {
    return (ws.deserializeAttachment() ?? {}) as Attachment;
  }
  private send(ws: WebSocket, frame: HubFrame): void {
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      /* closing: its outbox waits for the next connection */
    }
  }
  /** The installation's live connection: the most recently authenticated one. */
  private socketOf(installation: string): WebSocket | undefined {
    let best: WebSocket | undefined;
    let at = -1;
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.att(ws);
      if (a.installation === installation && (a.authedAt ?? 0) > at) {
        best = ws;
        at = a.authedAt ?? 0;
      }
    }
    return best;
  }
  private connected(): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const i = this.att(ws).installation;
      if (i) ids.add(i);
    }
    return ids;
  }
  private mutual(a: string, b: string): boolean {
    return this.store.allows(a, b) && this.store.allows(b, a);
  }
  /** The connected installations `name` has a relationship with: both allow each other (N4). */
  private edges(name: string): string[] {
    return [...this.connected()].filter((x) => x !== name && this.mutual(name, x)).sort();
  }
  /** The removals `name` hears of: of names its allow list holds. */
  private removedFor(name: string): Removed[] {
    const allowed = new Set(this.store.allowOf(name));
    return this.store.tombstones().filter((t) => allowed.has(t.name)).map((t) => ({ installation: t.name, at: t.at }));
  }
  /** A fresh view for one installation, if it is connected: never a list of who is on the hub. */
  private presenceTo(name: string): void {
    const ws = this.socketOf(name);
    if (ws) this.send(ws, { t: 'presence', online: this.edges(name), removed: this.removedFor(name) });
  }
  private async ensureAlarm(at: number): Promise<void> {
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || at < cur) await this.ctx.storage.setAlarm(at);
  }

  /**
   * A sign-in's answer that the person confirmed on the page (index.ts, the only caller: the Worker hands no other
   * request of `/signin` on). To the installation the state names, on its live connection, and to nobody else; a
   * node that is not connected gets nothing, now or later. The answer is the same either way, so the page cannot
   * tell who is connected. Nothing is stored, and the one line names the installation, never the code or the state.
   */
  private async signIn(request: Request): Promise<Response> {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      raw = undefined;
    }
    const answer = parseSignInAnswer(raw);
    const name = answer && signInNode(answer.state);
    const ws = name ? this.socketOf(name) : undefined;
    if (answer && name && ws) {
      this.send(ws, { t: 'signin', ...answer });
      log('info', 'hub.signin.handed', this.who(name));
    }
    return new Response(null, { status: 204 });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/signin' && request.method === 'POST') return this.signIn(request);
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected a WebSocket upgrade', { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const nonce = randomNonce();
    const hint = url.searchParams.get('as') ?? undefined;
    server.serializeAttachment({ nonce, host: url.host, acceptedAt: Date.now(), ...(hint ? { hint } : {}), ip: request.headers.get('CF-Connecting-IP') ?? 'unknown' } satisfies Attachment);
    this.send(server, { t: 'challenge', nonce, now: new Date().toISOString() });
    await this.ensureAlarm(Date.now() + AUTH_TIMEOUT_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  private refuse(ws: WebSocket, reason: Refusal, name?: string): void {
    // Logged without key material (no signature, no key). The name is the client's claim, not an
    // installation the hub admitted: `claimed`, so it is no Sentry tag and the reporter dedupes these on
    // the reason alone — whoever invents names cannot turn them into events.
    log(REFUSALS[reason], 'hub.auth.refused', { reason, ...(name ? { claimed: name } : {}) });
    ws.close(4003, reason);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message));
    } catch {
      raw = undefined;
    }
    const frame = parseClientFrame(raw);
    const a = this.att(ws);
    if (!a.installation) {
      if (frame?.t === 'auth-unsupported') return this.refuse(ws, 'unsupported version', a.hint);
      if (frame?.t !== 'auth') return this.refuse(ws, 'not authenticated', a.hint);
      return this.authenticate(ws, a, frame.name, frame.key, frame.sig);
    }
    if (!frame) return; // a kind this hub does not know: ignored (additive protocol)
    if (frame.t === 'send') return this.route(ws, a.installation, frame.env);
    if (frame.t === 'ack') return this.store.ack(a.installation, frame.seq);
    if (frame.t === 'allow') return this.allow(ws, a, frame.installations);
    if (frame.t === 'listing') return this.listing(ws, a, frame.orgs, frame.box);
    // a second `auth` on an authenticated socket changes nothing
  }

  /**
   * Who may hold `name` (N1, N7) — the one place that reads `registration`: invite codes, domain proofs
   * or organisation signatures would be new values and new branches here. Undefined: admitted, and a
   * free name is claimed for `key` now.
   */
  private admit(cfg: HubConfig, name: string, key: string, ip: string, now: number): Refusal | undefined {
    const reserved = reservation(cfg, name);
    if (reserved !== undefined) {
      if (!reserved || !keysValidAt(reserved, now).some((k) => k.key === key)) return 'reserved';
      // Stored like a claim, so that the binding outlives the reservation and a revocation finds it
      // offline. One key, one name: a name this key held before is released.
      const other = this.store.nameOfKey(key);
      if (other !== undefined && other !== name) this.removeName(other, 'released');
      this.store.bind(name, key, now);
      return undefined;
    }
    const row = this.store.nameRow(name);
    if (row?.key === key) return undefined;
    // The key before the name: a key that holds a name learns nothing about other names, so probing
    // which names exist costs a claim each (and the claim limit).
    const held = reservedNameOfKey(cfg, key) ?? this.store.nameOfKey(key);
    if (held !== undefined && held !== name) return 'key holds a name';
    // Closed registration claims nothing new, and says so before anything about the name: under it a
    // fresh key gets `closed` for a bound name and a free one alike, so it learns nothing — on an open hub
    // the same question costs a claim. Names already bound kept working for their keys (above).
    if (cfg.registration === 'closed') return 'closed';
    if (row) return 'name taken';
    const bucket = claimBucket(ip);
    const day = Math.floor(now / DAY_MS);
    if (this.store.claimCount(bucket, day) >= cfg.limits.claimsPerIpPerDay) return 'claim limit';
    this.store.claim(name, key, now);
    this.store.countClaim(bucket, day);
    log('info', 'hub.name.claimed', { installation: name });
    return undefined;
  }

  private async authenticate(ws: WebSocket, a: Attachment, name: string, key: string, sig: string): Promise<void> {
    if (a.hint !== name) return this.refuse(ws, 'hint mismatch', name);
    if (!(await verifyEd25519(key, challengeText(a.host, name, key, a.nonce), sig))) return this.refuse(ws, 'bad signature', name);
    const cfg = this.config();
    if (!cfg) return this.refuse(ws, 'bad config', name);
    const now = Date.now();
    // A reserved name may come back with another key of its reservation (admit() moves the binding): a new `sign`.
    const before = this.store.nameRow(name)?.key;
    const refusal = this.admit(cfg, name, key, a.ip ?? 'unknown', now);
    if (refusal) return this.refuse(ws, refusal, name);
    for (const other of this.ctx.getWebSockets()) {
      if (other !== ws && this.att(other).installation === name) {
        other.serializeAttachment({ ...this.att(other), installation: undefined });
        other.close(4000, 'replaced');
        log('warn', 'hub.replaced', this.who(name));
      }
    }
    ws.serializeAttachment({ ...a, installation: name, key, authedAt: now } satisfies Attachment);
    this.store.touch(name, now);
    this.send(ws, { t: 'hello', now: new Date(now).toISOString(), online: this.edges(name), removed: this.removedFor(name) });
    for (const row of this.store.pendingFor(name)) this.send(ws, { t: 'deliver', seq: row.seq, env: JSON.parse(row.env) as Record<string, unknown> });
    for (const r of this.store.expiredFor(name)) {
      this.send(ws, { t: 'expired', id: r.env_id });
      this.store.clearExpired(r.env_id);
    }
    for (const peer of this.edges(name)) this.presenceTo(peer);
    // A list changes with a key in it too: the nodes listed beside this one (and this one, after its hello) get it
    // now, not at the next listing that happens to change — this node's own next `listing` names the same set and
    // changes nothing.
    if (before !== undefined && before !== key) for (const l of this.store.listingsOf(name)) this.listedTo(l.org);
  }

  /**
   * The throttle of whole-set lists, `allow` and `listing` each with a budget of its own, per connection; true when
   * this list was one too many and the connection is closed (`allow throttled`). Not dropped silently: the bot
   * believes it sent the list, and the hub would keep the stale one until the next reconnect. Closed instead, so
   * the bot reconnects — after its backoff — and sends its lists once on the new connection, under a fresh budget. A
   * bot sends them once per connection and again on a reload or a join that changed them, so this repeats only as
   * fast as an operator acts, never in a loop. Apart, because a member's bot re-sends its allow list (at most once a
   * minute) as nodes are listed and withdrawn under its organisation — which a stranger can do — and its own listing
   * must not push those over the limit.
   */
  private throttled(ws: WebSocket, a: Attachment, kind: 'allow' | 'listing'): boolean {
    const installation = a.installation!;
    const now = Date.now();
    const [window, taken] = kind === 'allow' ? [a.allowWindow, a.allowCount] : [a.listingWindow, a.listingCount];
    const fresh = window === undefined || now - window >= ALLOW_WINDOW_MS;
    const count = fresh ? 1 : (taken ?? 0) + 1;
    const budget = kind === 'allow' ? { allowWindow: fresh ? now : window, allowCount: count } : { listingWindow: fresh ? now : window, listingCount: count };
    ws.serializeAttachment({ ...a, ...budget } satisfies Attachment);
    if (count <= ALLOW_PER_WINDOW) return false;
    log('warn', `hub.${kind}.throttled`, { ...this.who(installation), max: ALLOW_PER_WINDOW });
    ws.serializeAttachment({ ...this.att(ws), installation: undefined });
    ws.close(4003, 'allow throttled');
    for (const peer of this.edges(installation)) this.presenceTo(peer);
    return true;
  }

  /**
   * A new allow list (N3): it governs envelopes routed from now on. Only views that change are sent: the
   * sender's own when one of its edges or the removals it hears of change, and a peer's only when its
   * edge with the sender changed — an installation that does not allow the sender hears nothing, not
   * even an empty frame, however often the sender lists it. Throttled per connection.
   */
  private allow(ws: WebSocket, a: Attachment, peers: string[]): void {
    if (this.throttled(ws, a, 'allow')) return;
    const installation = a.installation!;
    const max = this.config()?.limits.allowMax ?? peers.length;
    const wanted = peers.filter((p) => p !== installation);
    if (wanted.length > max) log('warn', 'hub.allow.capped', { ...this.who(installation), size: wanted.length, max });
    const list = wanted.slice(0, max);
    const before = this.store.allowOf(installation);
    if (sameSet(before, list)) return;
    const mutual = (l: readonly string[]): Set<string> => new Set(l.filter((p) => this.store.allows(p, installation)));
    const tombstoned = new Set(this.store.tombstones().map((t) => t.name));
    const edgesBefore = mutual(before);
    const heardBefore = before.filter((p) => tombstoned.has(p));
    this.store.setAllow(installation, list);
    const edgesAfter = mutual(list);
    const changed = [...new Set([...edgesBefore, ...edgesAfter])].filter((p) => edgesBefore.has(p) !== edgesAfter.has(p));
    if (changed.length || !sameSet(heardBefore, list.filter((p) => tombstoned.has(p)))) this.presenceTo(installation);
    for (const p of changed) this.presenceTo(p);
  }

  /**
   * A node's listings (OpenSpec `node-login`, D5): the whole set of organisation ids it is listed under, under the
   * `allow` throttle (a budget of its own). Every connected node listed under an id whose list changed gets that
   * list; the sender gets each of its own at once, changed or not, so a node that connects again learns them; nobody
   * else hears anything. So an installation that never lists itself never gets a `listed` frame. Being listed routes
   * nothing: who reaches whom stays with the allow lists, and who is a member node with the nodes' own proofs.
   */
  private listing(ws: WebSocket, a: Attachment, orgs: string[], box: string): void {
    if (this.throttled(ws, a, 'listing')) return;
    const name = a.installation!;
    const { changed, refused } = this.store.setListings(name, orgs, box, Date.now());
    if (refused.length) log('warn', 'hub.listing.capped', { ...this.who(name), refused: refused.length });
    for (const org of changed) this.listedTo(org);
    for (const l of this.store.listingsOf(name)) if (!changed.includes(l.org)) this.send(ws, this.listed(l.org));
  }
  private listed(org: string): Extract<HubFrame, { t: 'listed' }> {
    const nodes = this.store.listedUnder(org).map((r) => ({ name: r.name, sign: r.sign, box: r.box, since: new Date(r.since).toISOString() }));
    return { t: 'listed', org, nodes };
  }
  /**
   * The list of `org`, to every connected node listed under it: each one's live connection (the most recently
   * authenticated, as `socketOf`), found in one pass over the sockets — a list may name a thousand nodes.
   */
  private listedTo(org: string): void {
    const frame = this.listed(org);
    const want = new Set(frame.nodes.map((n) => n.name));
    const live = new Map<string, { ws: WebSocket; at: number }>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.att(ws);
      if (a.installation && want.has(a.installation) && (a.authedAt ?? 0) > (live.get(a.installation)?.at ?? -1)) live.set(a.installation, { ws, at: a.authedAt ?? 0 });
    }
    for (const { ws } of live.values()) this.send(ws, frame);
  }

  /** Whether an installation holds a name here now: reserved for keys, or bound, and not removed. */
  private holds(cfg: HubConfig, name: string): boolean {
    if (this.store.isTombstoned(name)) return false;
    const reserved = reservation(cfg, name);
    return reserved !== undefined ? reserved !== null : this.store.nameRow(name) !== undefined;
  }

  private async route(ws: WebSocket, sender: string, raw: Record<string, unknown>): Promise<void> {
    const id = typeof raw.id === 'string' ? raw.id : '';
    const size = JSON.stringify(raw).length;
    // Logged from the parsed envelope only: a malformed one's fields may hold anything, an agent address
    // or a task included, and the hub logs installations.
    const reject = (reason: string, env?: WireEnvelope): void => {
      log('warn', 'hub.rejected', { from: sender, ...(env ? { to: env.to, env_id: env.id } : {}), size, reason });
      this.send(ws, { t: 'rejected', id, reason });
    };
    const parsed = parseWireEnvelope(raw);
    if (!parsed.ok) return reject(parsed.reason === 'unsupported version' ? 'unsupported version' : 'malformed');
    const env = parsed.env;
    const cfg = this.config();
    if (!cfg) return reject('unavailable', env);
    // A name nobody holds, a removed one, and one that does not allow the sender look the same: the hub
    // does not tell a sender who exists (N3).
    if (!this.holds(cfg, env.to) || !this.store.allows(env.to, sender)) return reject('unknown installation', env);
    if (this.store.wasRouted(env.id)) return this.send(ws, { t: 'routed', id: env.id }); // re-sent after a restart
    // The sender is the authenticated installation, whatever the envelope names; only the known fields travel on.
    const stored: WireEnvelope = { v: env.v, id: env.id, from: sender, to: env.to, eph: env.eph, ct: env.ct, sig: env.sig };
    const text = JSON.stringify(stored);
    const all = this.store.outboxSize(env.to);
    const pair = this.store.pairSize(env.to, sender);
    const l = cfg.limits;
    if (all.count >= l.backlogEnvelopes || all.bytes + text.length > l.backlogBytes || pair.count >= l.pairEnvelopes || pair.bytes + text.length > l.pairBytes) return reject('backlog', env);
    const now = Date.now();
    const row = this.store.append({ installation: env.to, env_id: env.id, sender, size: text.length, routed_at: now, expires_at: now + this.expiryMs(), env: text });
    this.send(ws, { t: 'routed', id: env.id });
    const peer = this.socketOf(env.to);
    if (peer) this.send(peer, { t: 'deliver', seq: row.seq, env: stored as unknown as Record<string, unknown> });
    await this.ensureAlarm(row.expires_at);
  }

  /**
   * A released or revoked name: tombstoned, cut off, and reported to the installations that allow it. Its listings
   * go with it, and the nodes listed beside it get their list without it.
   */
  private removeName(name: string, reason: 'released' | 'revoked'): void {
    const allowers = this.store.allowedBy(name);
    const listedUnder = this.store.listingsOf(name).map((l) => l.org);
    this.store.remove(name, new Date().toISOString(), reason);
    log('warn', 'hub.installation.removed', { ...this.who(name), reason });
    for (const ws of this.ctx.getWebSockets()) {
      if (this.att(ws).installation !== name) continue;
      ws.serializeAttachment({ ...this.att(ws), installation: undefined });
      ws.close(4003, 'removed');
    }
    for (const i of allowers) this.presenceTo(i);
    for (const org of listedUnder) this.listedTo(org);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const name = this.att(ws).installation;
    if (name) {
      ws.serializeAttachment({ ...this.att(ws), installation: undefined });
      for (const peer of this.edges(name)) this.presenceTo(peer);
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    for (const r of this.store.expire(now)) {
      log('info', 'hub.expired', { from: r.sender, to: r.installation, env_id: r.env_id, size: r.size });
      const ws = this.socketOf(r.sender);
      if (ws) {
        this.send(ws, { t: 'expired', id: r.env_id });
        this.store.clearExpired(r.env_id);
      }
    }
    this.store.forgetRouted(now - this.expiryMs() - DAY_MS);
    const cfg = this.config();
    if (cfg) {
      // A connection is a sign of life however long it lasts; then names silent for `idleDays` go.
      for (const name of this.connected()) this.store.touch(name, now);
      for (const name of this.store.idleNames(now - cfg.limits.idleDays * DAY_MS)) if (reservation(cfg, name) === undefined) this.removeName(name, 'released');
    }
    let next = now + DAY_MS;
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.att(ws);
      if (a.installation) continue;
      if (now - a.acceptedAt >= AUTH_TIMEOUT_MS) this.refuse(ws, 'not authenticated');
      else next = Math.min(next, a.acceptedAt + AUTH_TIMEOUT_MS);
    }
    const expiry = this.store.nextExpiry();
    if (expiry !== undefined) next = Math.min(next, expiry);
    await this.ctx.storage.setAlarm(Math.max(next, now + 1000));
  }
}
