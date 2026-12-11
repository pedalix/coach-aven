// The in-process transport (design D1): agents of one installation message each other without a hub.
// The envelope travels with its payload in clear and is never serialized outside the process (D5). It
// keeps the same records as the hub client: written before delivery, removed on ack, handed over again
// by start() after a restart. It is also the transport every bot-side test runs on.
//
// Nodes in one process (OpenSpec `node-login`, task 5.3): given a shared `LocalNodes`, the local transports
// of several nodes carry the link's sealed envelopes to each other (`sendWire`, `onWire`) as the hub would,
// so two nodes exchange a `do` and its `done` without a hub. Without one, nothing of this exists.
import { parseAddress, type Envelope, type Payload, type WireEnvelope } from './protocol.js';
import type { Delivery, OutboxRecord, PeerTransport, RecordStore, SendOutcome } from './transport.js';

/** The local transports of the nodes in one process, by node name: what a sealed envelope between them goes through. */
export type LocalNodes = Map<string, LocalTransport>;

export class LocalTransport implements PeerTransport {
  readonly kind = 'local' as const;
  private handler?: (d: Delivery) => Promise<void>;
  private wireHandler?: (wire: WireEnvelope) => Promise<void>;
  private seq: number;

  constructor(
    private readonly store: RecordStore,
    private readonly o: { installation: string; now?: () => Date; onHandlerError?: (seq: number, err: unknown) => void; nodes?: LocalNodes },
  ) {
    this.seq = store.load().reduce((m, r) => Math.max(m, r.seq), 0);
    o.nodes?.set(o.installation, this);
  }

  async send(env: Envelope, payload?: Payload): Promise<SendOutcome> {
    if (parseAddress(env.to)?.installation !== this.o.installation) return { rejected: 'not an agent of this installation' };
    const rec: OutboxRecord = { seq: ++this.seq, env, ...(payload ? { payload } : {}), at: (this.o.now?.() ?? new Date()).toISOString() };
    this.store.save([...this.store.load(), rec]); // durable before anyone can act on it
    setImmediate(() => void this.hand(rec));
    return { routed: true };
  }

  onDeliver(handler: (d: Delivery) => Promise<void>): void {
    this.handler = handler;
  }

  /** After a restart: hand every record that was never acked to the handler again, in order. */
  async start(): Promise<void> {
    for (const rec of this.store.load().sort((a, b) => a.seq - b.seq)) await this.hand(rec);
  }

  async ack(seq: number): Promise<void> {
    this.store.save(this.store.load().filter((r) => r.seq !== seq));
  }

  presence(): { online: string[]; removed: [] } {
    return { online: this.o.nodes ? [...this.o.nodes.keys()] : [this.o.installation], removed: [] };
  }

  /**
   * A sealed envelope to another node of this process, handed to its wire handler as the hub would deliver it:
   * as JSON on the way, never the sender's object. Nothing durable: as on the hub, a `do` is sent once.
   */
  async sendWire(wire: WireEnvelope): Promise<SendOutcome> {
    const to = wire.to === this.o.installation ? undefined : this.o.nodes?.get(wire.to);
    if (!to) return { rejected: 'unknown installation' };
    const copy = JSON.parse(JSON.stringify(wire)) as WireEnvelope;
    setImmediate(() => void to.wireHandler?.(copy).catch((e) => to.o.onHandlerError?.(0, e)));
    return { routed: true };
  }

  /** What takes the sealed envelopes other nodes of this process send this one. */
  onWire(handler: (wire: WireEnvelope) => Promise<void>): void {
    this.wireHandler = handler;
  }

  private async hand(rec: OutboxRecord): Promise<void> {
    if (!this.handler) return;
    try {
      await this.handler({ seq: rec.seq, env: rec.env, ...(rec.payload ? { payload: rec.payload } : {}) });
    } catch (e) {
      this.o.onHandlerError?.(rec.seq, e); // the record stays: start() hands it over again
    }
  }
}
