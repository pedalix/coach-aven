import { randomUUID } from 'node:crypto';
import type { MemberSession } from './journal.js';
import { log } from '../log.js';
import type { ProjectConfig } from '../projects.js';
import type { RateLimitInfo } from '../ratelimit.js';
import {
  admitCheck,
  checked,
  dispatch,
  dueHandover,
  expire,
  expired,
  finish,
  lost,
  ready,
  recordHandover,
  reserve,
  reserveReview,
} from './lifecycle.js';
import { dueWarning, reviewer, warn } from './decision.js';
import { emit, seatOf, type Member, type Run } from './model.js';
import { fingerprint, requireThat } from './profile.js';
import type { Provider } from './provider.js';
import { Ledger } from './store.js';
import { prompt, route } from './tools.js';

interface Open {
  session: MemberSession;
  run: string;
  version: number;
  who: string;
  last: number;
  turn?: string;
}
const key = (id: string, name: string) => id + '/' + name;

// The holder is the only scheduler. A viewer can disappear between any two requests.
// Synchronous reservations precede awaits, including waits for the installation's shared slots.
export class Ensemble {
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;
  private running = new Map<string, AbortController>();
  private checking = new Set<string>();
  private sessions = new Map<string, Open>();
  constructor(
    readonly db: Ledger,
    private provider: Provider,
    private projects: () => ProjectConfig[],
    private now = Date.now,
  ) {}

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), 1500);
    this.timer.unref();
  }
  stop() {
    this.closed = true;
    clearInterval(this.timer);
    // Detached commands survive. An in-flight result can be adopted by the next holder process.
    for (const [k, o] of this.sessions) if (!this.running.has(key(o.run, o.who))) this.drop(k);
    if (!this.running.size && !this.checking.size) this.db.close();
  }
  private drop(k: string) {
    const o = this.sessions.get(k);
    if (!o) return;
    this.sessions.delete(k);
    void o.session.close().catch(() => {});
  }
  private current(p: ProjectConfig, r: Run) {
    const live = this.projects().find((x) => x.slug === p.slug);
    return !this.closed && !!live && fingerprint(live) === r.config;
  }

  tick() {
    if (this.closed) return;
    try {
      const active = new Map<string, Run>();
      for (const p of this.projects()) {
        let r = this.db.active(p.slug);
        if (!r || !this.current(p, r)) continue;
        if (expired(r, this.now()).length || dueHandover(r, this.now()) || dueWarning(r, this.now()))
          r = this.db.update(r.id, (c) => {
            expire(c);
            warn(c);
            recordHandover(c);
            return c.run;
          });
        active.set(r.id, r);
        for (const t of r.tickets) {
          if (!t.check || this.checking.has(r.id)) continue;
          if (t.state === 'running') {
            // The previous process lost its acknowledgement. Even a read probe may still be running.
            this.db.update(r.id, (c) => checked(c, t.id));
          } else if (t.state === 'approved') this.check(p, r, t.id, t.check);
        }
        for (const m of r.members) {
          if (m.flight && !this.running.has(key(r.id, m.name))) {
            if (m.flight.sent) this.run(p, r, m, true);
            else this.db.update(r.id, (c) => lost(c, seatOf(c.run, m.name)));
          }
        }
        for (const m of ready(r, this.now()).slice(0, Math.max(0, r.limits.turns - r.turns))) {
          if (!this.running.has(key(r.id, m.name))) this.run(p, r, m, false);
        }
        const reader = reviewer(r, this.now());
        if (reader && !this.running.has(key(r.id, reader.name))) this.run(p, r, reader, false, true);
      }
      for (const [k, ac] of this.running) {
        const [id, who] = k.split('/');
        const r = active.get(id);
        const m = r?.members.find((x) => x.name === who);
        if (!r || r.status === 'stopped' || !m || m.stop || r.until <= this.now() || (r.status === 'paused' && !m.flight?.sent)) ac.abort();
      }
      for (const [k, o] of this.sessions) {
        const r = active.get(o.run);
        if (
          !this.running.has(key(o.run, o.who)) &&
          (!r ||
            r.version !== o.version ||
            r.status === 'stopped' ||
            r.members.find((x) => x.name === o.who)?.stop ||
            this.now() - o.last > 300_000)
        )
          this.drop(k);
      }
    } catch {
      log.warn('ensemble: scheduler could not advance. Ledger retained.');
    }
  }

  private check(p: ProjectConfig, r: Run, id: number, name: string) {
    this.checking.add(r.id);
    // Like a turn, a check occupies background capacity. Its authorisation can expire in the queue.
    void this.provider
      .acquire(p.slug, new AbortController().signal, async () => {
        if (!this.current(p, r)) return;
        let issued = false;
        // Recheck after the potentially slow image/container warm-up, right at the exec boundary.
        const admit = () => {
          if (issued || !this.current(p, r)) return false;
          issued = this.db.update(r.id, (c) => c.run.tickets.some((t) => t.id === id && t.state === 'approved') && admitCheck(c, id));
          return issued;
        };
        const code = await this.provider.check(p, name, admit).catch(() => undefined);
        if (issued) this.db.update(r.id, (c) => checked(c, id, code));
        else if (this.db.active(p.slug)?.id === r.id)
          this.db.update(r.id, (c) => {
            const t = c.run.tickets.find((t) => t.id === id && t.state === 'approved');
            if (t) {
              t.state = 'open';
              delete t.until;
              emit(c, 'system', 'withdraw', 'Check could not start. Review the environment before approving again.', t.asker, id);
            }
          });
      })
      .catch(() => log.warn('ensemble: check interrupted. Inspect the board.'))
      .finally(() => {
        this.checking.delete(r.id);
        if (!this.closed) queueMicrotask(() => this.tick());
      });
  }

  private run(p: ProjectConfig, snapshot: Run, m: Member, adopt: boolean, reviewing = !!m.flight?.review) {
    const id = snapshot.id;
    const k = key(id, m.name);
    const processKey = reviewing ? k + '/review' : k;
    const turn = m.flight?.id ?? randomUUID();
    const ac = new AbortController();
    if (!adopt) this.db.update(id, (c) => (reviewing ? reserveReview : reserve)(c, m.name, turn));
    this.running.set(k, ac);
    void this.provider
      .acquire(p.slug, ac.signal, async () => {
        const r = this.db.active(p.slug);
        requireThat(r?.id === id && this.current(p, r), 'Project changed.');
        const original = seatOf(r, m.name);
        const current = reviewing ? { ...original, session: original.flight?.session, attach: original.flight?.attach } : original;
        let o = this.sessions.get(processKey);
        if (o && (o.version !== r.version || o.session.isDead() || adopt)) {
          this.drop(processKey);
          o = undefined;
        }
        if (!o) {
          const binding: { turn?: string } = { turn };
          const tools = route(this.db, p.slug, id, current, () => binding.turn);
          const session = await this.provider.open(p, r, current, tools, adopt);
          o = {
            run: id,
            who: m.name,
            version: r.version,
            session,
            last: this.now(),
            get turn() {
              return binding.turn;
            },
            set turn(t) {
              binding.turn = t;
            },
          };
          this.sessions.set(processKey, o);
        }
        o.turn = turn;
        const s = o.session;
        let quota: RateLimitInfo | undefined;
        s.onRateLimit = (q) => {
          quota = q;
        };
        const remember = (who: Member) => {
          const target = reviewing ? who.flight! : who;
          target.attach = s.attachInfo();
          target.session = s.sessionId() ?? target.session;
        };
        const prepared = !adopt && s.journal ? await s.journal.prepare() : undefined;
        requireThat(this.current(p, r), 'Profile changed during setup.');
        const call = this.db.update(id, (c) => {
          const who = seatOf(c.run, m.name);
          requireThat(who.flight?.id === turn, 'Superseded turn.');
          remember(who);
          if (!adopt && !dispatch(c, who)) return;
          if (prepared?.base) who.flight.memoryBase = prepared.base;
          if (prepared?.failed || prepared?.skipped) emit(c, 'system', 'brain', 'Some shared notes could not be loaded.', who.name);
          if (adopt) emit(c, 'system', 'adopt', 'Reattaching without resending.', who.name);
          return { r: c.run, m: who, f: who.flight };
        });
        if (!call) return;
        if (ac.signal.aborted) {
          // A cancelled recovery still owns the old process. End it before exposing uncertainty.
          this.drop(processKey);
          throw Error('Cancelled');
        }
        const step = () => {
          // Provider step labels include paths, narration and command fragments. Retain the count only.
          if (this.closed) return;
          this.db.update(id, (c) => {
            const who = seatOf(c.run, m.name);
            if (who.flight?.id !== turn) return;
            remember(who);
            const n = ++who.flight.steps;
            if (n === 1 || n % 10 === 0) emit(c, m.name, 'activity', 'Provider activity · ' + n);
          });
        };
        const long = () => {
          if (!this.closed) this.db.update(id, (c) => emit(c, 'system', 'activity', 'Long turn. Still monitoring.', m.name));
        };
        const result = adopt
          ? await s.adoptInflight(step, ac.signal, long, turn)
          : await s.send(
              (prepared?.prefix ?? '') + prompt(call.r, call.m, this.db.mail(id, call.f.delivered), this.db.notes(call.r), this.now()),
              step,
              ac.signal,
              undefined,
              long,
              turn,
            );
        const notices = await s.journal
          ?.finish(s, turn, result.status === 'ok' && !result.isError, call.f.memoryBase)
          .catch(() => ['Project journal unavailable.']);
        this.db.update(id, (c) => {
          const who = seatOf(c.run, m.name);
          requireThat(who.flight?.id === turn, 'Superseded result.');
          remember(who);
          for (const note of notices ?? []) emit(c, 'system', 'brain', note, who.name);
          finish(c, who, result, quota);
        });
        if (result.status !== 'ok' || result.isError || reviewing) this.drop(processKey);
        this.provider.record?.(r, m, turn, call.f.since, result);
      })
      .catch(() => {
        this.drop(processKey);
        try {
          this.db.update(id, (c) => {
            const who = seatOf(c.run, m.name);
            if (who.flight?.id !== turn) return;
            if (!who.flight.sent && ac.signal.aborted) {
              delete who.flight;
              who.turns--;
              c.run.turns--;
              emit(c, 'system', 'withdraw', 'Cancelled while waiting for capacity.', m.name);
            } else lost(c, who);
          });
        } catch {
          log.warn('ensemble: could not record turn interruption. Inspect the board.');
        }
      })
      .finally(() => {
        this.running.delete(k);
        if (reviewing) this.drop(processKey);
        const o = this.sessions.get(processKey);
        if (o) {
          o.turn = undefined;
          o.last = this.now();
        }
        if (!this.closed) queueMicrotask(() => this.tick());
      });
  }
}
