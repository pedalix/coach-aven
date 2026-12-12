// The bot's side of the hub (OpenSpec `agent-messaging`, design D4, D5, D8; `hub-open-network`, design
// N2–N5): a PeerTransport over one outbound WebSocket. Started by the composition root only when HUB_URL
// is set (config.ts).
//
//   connect (`?as=<name>`) → `challenge` (the hub's time and a nonce) → `auth` (the name, the signing
//   key, Ed25519 over host|name|key|nonce) → `hello` (who is online and who was removed, among the
//   installations this one has a relationship with) → `allow` (the pinned peers: the only installations
//   the hub lets write to this one) → the outbox is sent again, the hub replays what it holds
//
// - **Clocks.** The hub's `now` is compared with ours once per connection; past 30 s it is a warning
//   (`hub.clock.skew`), never a correction — keeping the host's clock is the host's job.
// - **Outgoing.** A message is split: the installations stay in clear, the agents, method, task and
//   payload are sealed to the peer's pinned key (N5). It is written to the outbox (state.json) BEFORE it
//   is sent; `rejected` clears it, `routed` slims it to the clear message, kept until the bot's own task
//   expiry so that an `expired` report — by envelope id only — finds its task. A restart sends the
//   unrouted ones again, and the hub de-duplicates by envelope id.
// - **Incoming.** A `deliver` is opened (signature against the sender's pinned keys first, then the own
//   keys), joined back into the message the bot handles, its domain claim checked against the
//   authenticated installation, and handed to the handler. It is acked only after the handler resolved —
//   the handler records the effect durably first. A redelivery of an envelope this process already
//   handled is acked and ignored; across restarts the handler's own record (the task's seen ids) does that.
// - **Allow list.** After every `hello`, and when a reload changes the pinned peers, the client sends
//   them as its allow list (N3): pins decide whose envelopes this installation can verify at all, so
//   the hub drops the rest before they take a place in its outbox.
// - **Organisations** (OpenSpec `node-login`, D5, D6, D9). With the link between nodes (`nodelink.ts`) and
//   while the node holds an organisation, the client also lists the node under the id of each one it holds
//   (`listing`, after authentication and whenever they change), reads the hub's `listed` frames, puts member
//   and listed nodes on the allow list after the pins (`allowList`; a change of those alone at most once a
//   minute, `allowAt`), hands every delivered envelope to the link's receiver order, tells it who is online
//   (introductions), and carries its sealed `do` and `done` (`sendWire`: no outbox, no retry). A node that
//   holds no organisation, or runs without the link, sends exactly the frames it sent before.
// - **Reports.** `expired`, removals (in `hello` and `presence`) and outcomes go to the hooks; `replaced`
//   (two bots with one key) and refusals (the hub's reason: `name taken`, `reserved`, `unsupported
//   version`…) are logged loudly.
// - **Connection.** Exponential backoff with jitter (1 s → 60 s), a `ping` every 30 s (the hub's runtime
//   answers `pong` without waking the hub), and a connection silent for 90 s is dropped and redialled.
import { emit, type EventSink } from './events.js';
import { domainClaimOk, joinEnvelope, parseAddress, parseHubFrame, parseSealed, parseWireEnvelope, PROTOCOL_VERSION, sealedOf, wireHeaderOf, type Envelope, type HubFrame, type Payload, type Removed, type SignInAnswer, type WireEnvelope } from './protocol.js';
import { fingerprint, open, seal, signChallenge, type KeyFile } from './seal.js';
import { TASK_EXPIRY_MS } from './expiry.js';
import type { Delivery, OutboxRecord, PeerTransport, RecordStore, SendOutcome } from './transport.js';
import { allowAt, allowList, endTasksWithPeer, pinnedKeys, validKeys, type AllowSent, type AllowWhy, type Known, type Peers } from './peers.js';
import type { LinkPort } from './nodelink.js';
import { isOpen, type InTask, type OutTask } from './records.js';
import type { Store } from '../state.js';

/** The WebSocket surface the client uses (the WHATWG WebSocket of Node ≥ 22; tests pass a fake). */
export interface HubSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (ev: { data?: unknown; code?: number; reason?: string }) => void): void;
}
export type SocketFactory = (url: string) => HubSocket;

export interface HubClientOptions {
  /** HUB_URL: the hub's base (`wss://hub.example.com`); `/connect` is added when the URL names no path. */
  url: string;
  /** INSTALLATION_ID: the name this installation claims on the hub. */
  installation: string;
  keys: KeyFile;
  /** The pinned peers, read at use time (a reload changes them). */
  peers: () => Peers;
  /** The outbox: state.json's `messaging.outbox.hub`. */
  store: RecordStore;
  socket?: SocketFactory;
  sink?: EventSink;
  random?: () => number;
  /** The link between nodes (`nodelink.ts`), with `RULES=1`: absent, or while the node holds no organisation, the client is exactly today's. */
  link?: LinkPort;
  /**
   * A sign-in's answer that came back through the hub's page (OpenSpec `organisation-membership`, D5): handed to
   * whoever keeps this node's waiting sign-ins (`hubPage` in src/org/node.ts), which takes it only for a state it
   * issued. Absent, the frame is ignored: a bot where no sign-in can wait has nothing to do with one.
   */
  signin?: (answer: SignInAnswer) => void;
}

export const SKEW_WARN_MS = 30_000;
export const PING_MS = 30_000;
export const SILENT_MS = 90_000;
export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 60_000;
export const LONG_OUTAGE_MS = 10 * 60_000;
export const OUTBOX_WARN = 100;
const HOUR = 3_600_000;
const SEEN_MAX = 2_000;
/** The records still waiting for the hub's answer (routed ones only wait for a possible expiry report). */
const unrouted = (records: OutboxRecord[]): OutboxRecord[] => records.filter((r) => !r.routedAt);

/**
 * The URL to dial: `/connect` when the base names no path, and the name this installation claims as
 * `?as=` (N2) — the hub refuses an `auth` for another name, and a later hub can pick the installation's
 * own object from it without a protocol change.
 */
export const connectUrl = (base: string, name: string): string => {
  const u = new URL(base);
  if (u.pathname === '' || u.pathname === '/') u.pathname = '/connect';
  u.searchParams.set('as', name);
  return u.toString();
};

export interface Expiry {
  id: string;
  task: string;
  to: string;
}

export class HubClient implements PeerTransport {
  readonly kind = 'hub' as const;
  private readonly url: string;
  private readonly host: string;
  private ws?: HubSocket;
  private authed = false;
  private stopped = true;
  private attempt = 0;
  private skewChecked = false;
  private lastHeard = 0;
  private downSince?: number;
  private outageReported = false;
  private pingTimer?: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private seq: number;
  private online: string[] = [];
  private removed: Removed[] = [];
  /** The allow list as last sent on this connection, and when, so a reload sends it only when it changed and a change of listed nodes at most once a minute. */
  private sentAllow?: AllowSent;
  /** The one timer of a paced allow list. */
  private allowTimer?: ReturnType<typeof setTimeout>;
  /** The organisation ids as last listed on this connection (JSON). */
  private sentListing?: string;
  /** The link's own envelopes on their way (`sendWire`): their `routed` or `rejected`, by envelope id. */
  private readonly direct = new Map<string, (o: SendOutcome) => void>();
  private handler?: (d: Delivery) => Promise<void>;
  private readonly waiting = new Map<string, (o: SendOutcome) => void>();
  private readonly inFlight = new Set<number>();
  private readonly handled = new Set<string>();
  private readonly outcomeHooks: ((env: Envelope, o: SendOutcome) => void)[] = [];
  private readonly expiryHooks: ((e: Expiry) => void)[] = [];
  private readonly presenceHooks: ((p: { online: string[]; removed: Removed[] }) => void)[] = [];

  constructor(private readonly o: HubClientOptions) {
    this.url = connectUrl(o.url, o.installation);
    this.host = new URL(this.url).host;
    this.seq = o.store.load().reduce((m, r) => Math.max(m, r.seq), 0);
  }

  // ── PeerTransport ───────────────────────────────────────────────────────────────────────────
  /**
   * Seal and queue an envelope for a pinned peer. Resolves with the hub's `routed`/`rejected` — possibly
   * after reconnects, so a tool never waits on it; `onOutcome` sees every outcome, also after a restart.
   */
  async send(env: Envelope, payload?: Payload): Promise<SendOutcome> {
    const peer = parseAddress(env.to)?.installation;
    const keys = peer ? validKeys(pinnedKeys(this.o.peers(), peer), new Date()) : [];
    let box = keys[0]?.box;
    // A member node that is no pinned peer, or any envelope made in an organisation (a member's question, also to a
    // node that is pinned as well): sealed to the box the link names, with what every envelope to a member carries.
    if (peer && (!box || payload?.org !== undefined) && this.inOrg() && payload && parseAddress(env.from)) {
      const out = this.o.link!.outbound(env, payload);
      if ('rejected' in out) return out;
      ({ box, payload } = out);
    }
    if (!peer || !box) return { rejected: 'unknown installation' };
    if (!payload || !parseAddress(env.from)) return { rejected: 'malformed' };
    const wire = seal(wireHeaderOf(env), sealedOf(env, payload), { signing: this.o.keys.signing, recipientBox: box });
    const rec: OutboxRecord = { seq: ++this.seq, env, wire, at: new Date().toISOString() };
    const records = [...this.o.store.load(), rec];
    this.o.store.save(records); // durable before it can leave
    if (unrouted(records).length > OUTBOX_WARN) this.backlog(unrouted(records));
    const outcome = new Promise<SendOutcome>((resolve) => this.waiting.set(env.id, resolve));
    if (this.authed) this.frame({ t: 'send', env: wire });
    return outcome;
  }

  onDeliver(handler: (d: Delivery) => Promise<void>): void {
    this.handler = handler;
  }

  /** Only on an authenticated connection: anything before `auth` closes it. A lost ack means a redelivery, which the handler de-duplicates. */
  async ack(seq: number): Promise<void> {
    if (this.authed) this.frame({ t: 'ack', seq });
  }

  presence(): { online: string[]; removed: Removed[] } {
    return { online: [...this.online], removed: [...this.removed] };
  }

  // ── hub-specific hooks ──────────────────────────────────────────────────────────────────────
  /** Every `routed`/`rejected` of an outbox envelope, including ones sent again after a restart. */
  onOutcome(h: (env: Envelope, o: SendOutcome) => void): void {
    this.outcomeHooks.push(h);
  }
  /** An envelope that expired undelivered at the hub (the task ends `failed: expired`). */
  onExpired(h: (e: Expiry) => void): void {
    this.expiryHooks.push(h);
  }
  /** Who is connected, and which installations the hub removed (their tasks end `failed: peer removed`). */
  onPresence(h: (p: { online: string[]; removed: Removed[] }) => void): void {
    this.presenceHooks.push(h);
  }
  /**
   * Send the allow list again if the pinned peers changed (a reload, N3). Not connected: the next
   * `hello` sends it anyway.
   */
  refreshAllow(): void {
    if (this.authed) this.sendAllow('reload');
  }
  /**
   * The node's organisations changed (a verb of `aven org` told the bot, a reload read them, or an entry named this
   * node as removed): list it again, or withdraw its listing, and let the allow list follow. Not connected: the next
   * `hello` does.
   */
  refreshListing(): void {
    if (!this.authed) return;
    this.sendListing();
    this.sendAllow('listed');
  }
  /**
   * One sealed envelope of the link between nodes, now, on this connection: no outbox and no retry (D10:
   * an ask is acted on at most once, by its deadline). The hub's `routed` or `rejected`; `not connected`
   * at once (nothing left), and `connection lost` when the connection drops before the hub answered — the
   * hub may have routed it, so the link takes that for no outcome and waits for its answer or its deadline.
   */
  sendWire(wire: WireEnvelope): Promise<SendOutcome> {
    if (!this.authed) return Promise.resolve({ rejected: 'not connected' });
    const outcome = new Promise<SendOutcome>((resolve) => this.direct.set(wire.id, resolve));
    this.frame({ t: 'send', env: wire });
    return outcome;
  }
  get connected(): boolean {
    return this.authed;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.downSince ??= Date.now();
    this.pingTimer = setInterval(() => this.tick(), PING_MS);
    this.pingTimer.unref?.();
    this.dial();
  }

  stop(): void {
    this.stopped = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.allowTimer) clearTimeout(this.allowTimer);
    this.pingTimer = this.retryTimer = this.allowTimer = undefined;
    this.lost();
    const ws = this.ws;
    this.ws = undefined;
    this.authed = false;
    try {
      ws?.close(1000, 'stopping');
    } catch {
      /* already closed */
    }
  }

  // ── the connection ──────────────────────────────────────────────────────────────────────────
  private dial(): void {
    if (this.stopped) return;
    this.skewChecked = false;
    this.lastHeard = Date.now();
    let ws: HubSocket;
    try {
      ws = (this.o.socket ?? ((u) => new WebSocket(u) as unknown as HubSocket))(this.url);
    } catch (e) {
      this.failed('unreachable', e);
      return this.retry();
    }
    this.ws = ws;
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      this.lastHeard = Date.now();
      const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
      if (text === 'pong') return;
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return;
      }
      const frame = parseHubFrame(raw);
      if (frame) this.onFrame(frame);
    });
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      this.onClose(ev.code ?? 1006, ev.reason ?? '');
    });
    ws.addEventListener('error', () => {
      /* a close follows */
    });
  }

  private onClose(code: number, reason: string): void {
    const wasAuthed = this.authed;
    this.ws = undefined;
    this.authed = false;
    this.lost();
    this.downSince ??= Date.now();
    if (code === 4000) {
      emit('hub.replaced', { installation: this.o.installation }, { onceEvery: { key: 'replaced', ms: HOUR }, sink: this.o.sink });
      this.attempt = Math.max(this.attempt, 6); // another bot holds this key: do not fight it every second
    } else if (code === 4003) {
      this.failed(reason || 'refused');
    } else if (!wasAuthed) {
      this.failed('unreachable');
    }
    this.retry();
  }

  private failed(reason: string, err?: unknown): void {
    void err;
    emit('hub.connect.failed', { installation: this.o.installation, reason }, { onceEvery: { key: reason, ms: HOUR }, sink: this.o.sink });
  }

  private retry(): void {
    if (this.stopped) return;
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** this.attempt);
    this.attempt++;
    const delay = Math.round(base * (0.5 + (this.o.random ?? Math.random)() * 0.5));
    this.retryTimer = setTimeout(() => this.dial(), delay);
    this.retryTimer.unref?.();
  }

  /** Every PING_MS: keep the connection alive, drop a silent one, report a long outage once. */
  private tick(): void {
    const now = Date.now();
    if (this.ws && now - this.lastHeard > SILENT_MS) {
      const ws = this.ws;
      this.onClose(1006, 'silent');
      try {
        ws.close(4001, 'silent');
      } catch {
        /* gone */
      }
      return;
    }
    if (this.ws) {
      try {
        this.ws.send('ping');
      } catch {
        /* the close event follows */
      }
    }
    if (!this.authed && this.downSince !== undefined && !this.outageReported && now - this.downSince > LONG_OUTAGE_MS) {
      this.outageReported = true;
      emit('hub.disconnected.long', { minutes: Math.round((now - this.downSince) / 60_000), outbox: unrouted(this.o.store.load()).length }, { sink: this.o.sink });
    }
  }

  private frame(f: Record<string, unknown>): void {
    if (!this.ws) return;
    try {
      this.ws.send(JSON.stringify(f));
    } catch {
      /* the close event follows; the outbox and the hub keep what matters */
    }
  }

  // ── frames ──────────────────────────────────────────────────────────────────────────────────
  private onFrame(f: HubFrame): void {
    switch (f.t) {
      case 'challenge': {
        if (!this.skewChecked) {
          this.skewChecked = true;
          const skew = Date.parse(f.now) - Date.now();
          if (Number.isFinite(skew) && Math.abs(skew) > SKEW_WARN_MS) emit('hub.clock.skew', { skew_ms: skew }, { sink: this.o.sink });
        }
        const { installation: name, keys } = this.o;
        this.frame({ t: 'auth', v: PROTOCOL_VERSION, name, key: keys.signing.public, sig: signChallenge(this.host, name, f.nonce, keys.signing) });
        return;
      }
      case 'hello': {
        this.authed = true;
        this.attempt = 0;
        this.downSince = undefined;
        this.outageReported = false;
        this.sentAllow = this.sentListing = undefined;
        if (this.allowTimer) clearTimeout(this.allowTimer);
        this.allowTimer = undefined;
        this.setPresence(f.online, f.removed);
        this.sendAllow('hello');
        this.sendListing();
        const records = unrouted(this.o.store.load()).sort((a, b) => a.seq - b.seq);
        for (const r of records) {
          if (r.wire) this.frame({ t: 'send', env: r.wire });
          // Queued by a version-1 release before the upgrade: there is nothing to send, its task ends loudly.
          else this.settle(r.env.id, { rejected: 'unsupported version' });
        }
        if (records.length > OUTBOX_WARN) this.backlog(records);
        return;
      }
      case 'presence':
        this.setPresence(f.online, f.removed ?? this.removed);
        return;
      case 'routed':
        return this.direct.has(f.id) ? this.settleDirect(f.id, { routed: true }) : this.settle(f.id, { routed: true });
      case 'rejected':
        return this.direct.has(f.id) ? this.settleDirect(f.id, { rejected: f.reason }) : this.settle(f.id, { rejected: f.reason });
      case 'signin': {
        // Nothing is sent back, whatever becomes of it: the hub's page told the person all it tells anybody.
        const { t: _t, ...answer } = f;
        this.o.signin?.(answer);
        return;
      }
      case 'listed':
        // The hub sends a list only to a node listed under its id; one in no organisation hears nothing of it.
        if (!this.inOrg()) return;
        this.o.link!.listed(f);
        this.sendAllow('listed');
        return;
      case 'expired': {
        // By envelope id only (N5): the record kept since `routed` names the task. None: the bot's own
        // task expiry (expiry.ts) ends it anyway.
        const records = this.o.store.load();
        const rec = records.find((r) => r.env.id === f.id);
        if (!rec) return;
        this.o.store.save(records.filter((r) => r !== rec));
        for (const h of this.expiryHooks) h({ id: f.id, task: rec.env.task, to: rec.env.to });
        return;
      }
      case 'deliver':
        void this.deliver(f.seq, f.env);
        return;
    }
  }

  /** Whether the node holds an organisation now: only then does the link take part (and only with the link). */
  private inOrg(): boolean {
    return !!this.o.link && this.o.link.known().held.length > 0;
  }
  private known(): Known {
    // The pins are always the client's own (`peers`), as today; the link adds only the organisations' nodes.
    const k = this.o.link?.known();
    return { listings: {}, nodes: {}, held: [], ...k, peers: this.o.peers() };
  }

  /**
   * The allow list (`allowList`: the pinned peers, as today; then member and listed nodes), when `allowAt`
   * says: after `hello` at once; a reload's at once in no organisation, as today; any other change at most
   * once a minute, on ONE timer that asks again when it fires; nothing when nothing changed.
   */
  private sendAllow(why: AllowWhy): void {
    const k = this.known();
    const installations = allowList(this.o.installation, k);
    const now = Date.now();
    const at = allowAt(installations, why, this.sentAllow, now, k.held.length > 0);
    if (at === undefined) return;
    if (at > now) {
      this.allowTimer ??= setTimeout(() => {
        this.allowTimer = undefined;
        if (this.authed) this.sendAllow('listed');
      }, at - now);
      this.allowTimer.unref?.();
      return;
    }
    this.sentAllow = { json: JSON.stringify(installations), at: now };
    this.frame({ t: 'allow', installations });
  }

  /**
   * The ids of the organisations the node holds and was not removed from, with its box key (D5): the whole set, sent
   * when it differs from the last on this connection. A node that never listed itself and holds none sends nothing (today's
   * frames); one that left its last organisation withdraws its listing, also after a restart.
   */
  private sendListing(): void {
    const link = this.o.link;
    if (!link) return;
    const orgs = [...link.listing()].sort();
    const json = JSON.stringify(orgs);
    if (json === this.sentListing || (this.sentListing === undefined && !orgs.length && !link.lastListing().length)) return;
    this.sentListing = json;
    this.frame({ t: 'listing', orgs, box: this.o.keys.encryption.public });
    link.listedAs(orgs);
  }

  private setPresence(online: string[], removed: Removed[]): void {
    this.online = [...online];
    this.removed = [...removed];
    for (const h of this.presenceHooks) h({ online: [...online], removed: [...removed] });
    if (this.inOrg()) this.o.link!.presence();
  }

  private settleDirect(id: string, outcome: SendOutcome): void {
    const resolve = this.direct.get(id);
    this.direct.delete(id);
    resolve?.(outcome);
  }
  /** The connection is gone: what the link sent on it and the hub has not answered will not be answered on it. */
  private lost(): void {
    for (const id of [...this.direct.keys()]) this.settleDirect(id, { rejected: 'connection lost' });
  }

  private settle(id: string, outcome: SendOutcome): void {
    const records = this.o.store.load();
    const rec = records.find((r) => r.env.id === id && !r.routedAt);
    if (!rec) return; // not ours, or settled already
    const now = Date.now();
    const rest = records.filter((r) => r !== rec && !(r.routedAt && now - Date.parse(r.routedAt) > TASK_EXPIRY_MS));
    // Routed: the clear message stays (no ciphertext, no payload) for the `expired` report; rejected: gone.
    this.o.store.save('routed' in outcome ? [...rest, { seq: rec.seq, env: rec.env, at: rec.at, routedAt: new Date(now).toISOString() }] : rest);
    if ('rejected' in outcome) emit('hub.rejected', { from: rec.env.from, to: rec.env.to, method: rec.env.method, reason: outcome.rejected }, { sink: this.o.sink });
    this.waiting.get(id)?.(outcome);
    this.waiting.delete(id);
    for (const h of this.outcomeHooks) h(rec.env, outcome);
  }

  private backlog(records: OutboxRecord[]): void {
    const oldest = Math.min(...records.map((r) => Date.parse(r.at)));
    emit('hub.outbox.backlog', { installation: this.o.installation, size: records.length, oldest_age: `${Math.round((Date.now() - oldest) / 60_000)}m` }, { onceEvery: { key: 'backlog', ms: HOUR }, sink: this.o.sink });
  }

  /** Open, check and hand over one delivery; ack after the handler, or at once when it is dropped. */
  private async deliver(seq: number, raw: Record<string, unknown>): Promise<void> {
    if (this.inFlight.has(seq)) return;
    const drop = (): void => void this.ack(seq);
    const s = (k: string): string | undefined => (typeof raw[k] === 'string' ? (raw[k] as string) : undefined);
    const parsed = parseWireEnvelope(raw);
    if (!parsed.ok) {
      // Another version's task id is sealed in a form this release cannot read, so its sender cannot be
      // told here: the hub refuses such envelopes when they are sent (N8). This one is only logged.
      if (parsed.reason === 'unsupported version') emit('ask.rejected', { from: s('from'), to: s('to'), reason: 'unsupported version', versions: `theirs ${String(parsed.theirs)}, ours ${PROTOCOL_VERSION}` }, { sink: this.o.sink });
      else emit('ask.unexpected', { from: s('from'), expected: 'a well-formed envelope' }, { sink: this.o.sink });
      return drop();
    }
    const wire = parsed.env;
    if (wire.to !== this.o.installation) {
      emit('ask.unexpected', { from: wire.from, expected: `an envelope for ${this.o.installation}, not for ${wire.to}` }, { sink: this.o.sink });
      return drop();
    }
    if (this.handled.has(wire.id)) {
      emit('hub.envelope.duplicate', { from: wire.from, env_id: wire.id }, { sink: this.o.sink });
      return drop();
    }
    if (this.inOrg()) return this.deliverInOrg(seq, wire);
    const sender = wire.from;
    const pinned = pinnedKeys(this.o.peers(), sender);
    const bad = (name: 'hub.envelope.bad_signature' | 'hub.envelope.decrypt_failed', key: string): void => emit(name, { from: sender, env_id: wire.id, key }, { sink: this.o.sink });
    if (!pinned?.length) {
      bad('hub.envelope.bad_signature', 'unpinned');
      return drop();
    }
    const opened = open(wire, { senderKeys: validKeys(pinned, new Date()), own: this.o.keys });
    if (!opened.ok) {
      if (opened.reason === 'decrypt_failed') bad('hub.envelope.decrypt_failed', fingerprint(this.o.keys.encryption.public));
      else bad('hub.envelope.bad_signature', pinned.map((k) => fingerprint(k.sign)).join(','));
      return drop();
    }
    const sealed = parseSealed(opened.content);
    if (!sealed) {
      emit('ask.unexpected', { from: sender, expected: 'a valid sealed message' }, { sink: this.o.sink });
      return drop();
    }
    const env = joinEnvelope(wire, sealed);
    const payload = sealed.payload;
    if (!domainClaimOk(payload.domain, sender)) {
      emit('ask.unexpected', { task: env.task, from: env.from, expected: `a domain of ${sender}, not ${payload.domain}` }, { sink: this.o.sink });
      return drop();
    }
    if (!this.handler) return; // nobody to take it yet: the hub keeps it until we ack
    this.inFlight.add(seq);
    try {
      await this.handler({ seq, env, payload });
      this.handled.add(env.id);
      if (this.handled.size > SEEN_MAX) this.handled.delete(this.handled.values().next().value!);
      await this.ack(seq);
    } catch {
      // Not acked: the hub delivers it again on the next connection. The handler logs its own failure.
    } finally {
      this.inFlight.delete(seq);
    }
  }

  /**
   * In an organisation, the link's receiver order opens every envelope (D9): it acts on a `do` and answers
   * it, takes a `done`, drops what it does not hear, and hands an agent message on to the handler. Acked
   * as today: a drop at once, a message after its handler; the table of nodes may have changed the allow list.
   */
  private async deliverInOrg(seq: number, wire: WireEnvelope): Promise<void> {
    if (!this.handler) return; // nobody to take it yet: the hub keeps it until we ack
    this.inFlight.add(seq);
    try {
      const r = await this.o.link!.inbound(wire);
      if ('delivery' in r) await this.handler({ seq, ...r.delivery });
      this.handled.add(wire.id);
      if (this.handled.size > SEEN_MAX) this.handled.delete(this.handled.values().next().value!);
      await this.ack(seq);
    } catch {
      // Not acked: the hub delivers it again on the next connection; the link's seen ids drop a `do` acted on.
    } finally {
      this.inFlight.delete(seq);
    }
    if (this.authed) this.sendAllow('listed');
  }
}

/**
 * The hub's reports applied to the task records (D8, "Terminal states are reported"):
 * - `expired`: the task the envelope belonged to ends `failed: expired`;
 * - a peer reported removed (in `hello` or `presence`): every open task with it ends `failed: peer removed`;
 * - `rejected`: an asker's first message ends its task `rejected: <reason>`; any later message (a reply,
 *   an answer) ends it `failed: <reason>`.
 * `onEnded` hears each task that ended here, so its conversation can be told (the deliverer's job).
 */
export function applyHubReports(client: HubClient, store: Store, o: { installation: string; onEnded?: (t: OutTask | InTask) => void; sink?: EventSink }): void {
  const ended = (t: OutTask | InTask | undefined): void => {
    if (t) o.onEnded?.(t);
  };
  const endOut = (id: string, state: 'failed' | 'rejected', reason: string): void => {
    const t = store.getOutTask(id);
    if (t && isOpen(t)) ended(store.patchOutTask(id, { state, reason, updatedAt: new Date().toISOString() }));
  };
  const endIn = (origin: string, id: string, reason: string): void => {
    const t = store.getInTask(origin, id);
    if (t && isOpen(t)) ended(store.patchInTask(origin, id, { state: 'failed', reason, updatedAt: new Date().toISOString() }));
  };
  client.onExpired((e) => {
    const to = parseAddress(e.to);
    if (!to) return;
    const out = store.getOutTask(e.task);
    if (out && out.target === e.to) endOut(e.task, 'failed', 'expired');
    else endIn(to.installation, e.task, 'expired'); // an answer of ours that never reached its asker
  });
  client.onOutcome((env, outcome) => {
    if (!('rejected' in outcome)) return;
    // The hub answers `unknown installation` alike for a name nobody holds and for one that has not
    // pinned this installation (it does not say who exists, N3): the reason names the likelier cause.
    const reason = outcome.rejected === 'unknown installation' ? `unknown installation, or it has not pinned ${o.installation}` : outcome.rejected;
    if (env.method === 'ask') {
      const t = store.getOutTask(env.task);
      const first = t !== undefined && t.state === 'submitted' && !t.replies.length;
      endOut(env.task, first ? 'rejected' : 'failed', reason);
    } else if (env.method === 'answer') {
      const to = parseAddress(env.to);
      if (to) endIn(to.installation, env.task, reason);
    }
  });
  const applied = new Set<string>();
  client.onPresence(({ removed }) => {
    for (const r of removed) {
      if (applied.has(r.installation) || r.installation === o.installation) continue;
      applied.add(r.installation);
      const gone = endTasksWithPeer(store, r.installation, 'peer removed');
      if (gone.out.length || gone.in.length) emit('hub.peer.removed', { peer: r.installation, ended: gone.out.length + gone.in.length }, { sink: o.sink });
      for (const t of [...gone.out, ...gone.in]) ended(t);
    }
  });
}
