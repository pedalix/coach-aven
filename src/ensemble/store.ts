import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectConfig } from '../projects.js';
import { begin, complete, limit, operatorKey, seatOf, terminal, type Change, type Entry, type Input, type Run } from './model.js';
import { human, peer } from './commands.js';
import { observe } from './watch.js';
import { digest, fingerprint, line, requireThat } from './profile.js';

export interface Request extends Input {
  id?: string;
  run?: string;
  version?: number;
  after?: number;
  offset?: number;
}
interface Receipt {
  run: string;
  message: string;
}

export class Ledger {
  private db: DatabaseSync;
  constructor(
    path: string,
    private now = Date.now,
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS runs(
        id TEXT PRIMARY KEY, slug TEXT NOT NULL, owner TEXT NOT NULL, created INTEGER NOT NULL,
        active INTEGER NOT NULL, snapshot TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS live ON runs(slug) WHERE active=1;
      CREATE INDEX IF NOT EXISTS history ON runs(slug,owner,created DESC);
      CREATE TABLE IF NOT EXISTS events(run TEXT NOT NULL, n INTEGER NOT NULL, entry TEXT NOT NULL, PRIMARY KEY(run,n));
      CREATE TABLE IF NOT EXISTS receipts(scope TEXT, id TEXT, input TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(scope,id));
    `);
  }
  close() {
    this.db.close();
  }

  private tx<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  private commit(c: Change) {
    const r = c.run;
    this.db
      .prepare('INSERT INTO runs VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot,active=excluded.active')
      .run(r.id, r.slug, r.owner, r.created, +!terminal(r), JSON.stringify(r));
    const stmt = this.db.prepare('INSERT INTO events VALUES(?,?,?)');
    for (const e of c.events) stmt.run(r.id, e.n, JSON.stringify(e));
  }
  private once(scope: string, id: unknown, body: unknown, apply: () => Receipt): Receipt {
    requireThat(line(id, 256), 'Missing request identity.');
    const input = digest(JSON.stringify(body));
    return this.tx(() => {
      const row = this.db.prepare('SELECT input,result FROM receipts WHERE scope=? AND id=?').get(scope, id);
      if (row) {
        requireThat(input === row.input, 'Request identity already used with different content.');
        return JSON.parse(String(row.result));
      }
      const result = apply();
      this.db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run(scope, id, input, JSON.stringify(result));
      return result;
    });
  }
  private run(id: string): Run {
    const row = this.db.prepare('SELECT snapshot FROM runs WHERE id=?').get(id);
    requireThat(row, 'Unknown run.');
    return JSON.parse(String(row.snapshot));
  }
  active(slug: string): Run | undefined {
    const row = this.db.prepare('SELECT snapshot FROM runs WHERE slug=? AND active=1').get(slug);
    return row ? JSON.parse(String(row.snapshot)) : undefined;
  }
  // Internal transitions always start from the latest state. Never write back a snapshot held across an await.
  private change<T>(id: string, fn: (c: Change) => T) {
    const run = this.run(id);
    requireThat(!terminal(run), 'Run ended.');
    const c = { run, now: this.now(), events: [] };
    const out = fn(c);
    this.commit(c);
    return out;
  }
  update<T>(id: string, fn: (c: Change) => T) {
    return this.tx(() => this.change(id, fn));
  }
  command(p: ProjectConfig, a: Request) {
    const owner = operatorKey(p);
    return this.once(p.slug + '/' + owner, a.id, a, () => {
      if (a.op === 'start') {
        requireThat(!this.active(p.slug), 'This project already has an open run.');
        const c = begin(p, randomUUID(), a.text, this.now(), a.to);
        this.commit(c);
        return { run: c.run.id, message: 'Started' };
      }
      requireThat(line(a.run, 50), 'Select a run.');
      return this.change(a.run, (c) => {
        const r = c.run;
        requireThat(r.owner === owner && r.slug === p.slug && a.version === r.version, 'Run or goal changed.');
        requireThat(
          r.config === fingerprint(p) || ['stop', 'close', 'reconcile', 'confirm-idle'].includes(a.op),
          'Project configuration changed. Restore it or close this run.',
        );
        return { run: r.id, message: human(c, a) };
      });
    });
  }
  tool(id: string, who: string, turn: string, request: string, a: Input) {
    return this.once([id, who, turn].join('/'), request, a, () =>
      this.change(id, (c) => ({ run: id, message: peer(c, seatOf(c.run, who), turn, a) })),
    ).message;
  }
  mail(id: string, ns: number[]): Entry[] {
    const stmt = this.db.prepare('SELECT entry FROM events WHERE run=? AND n=?');
    return ns.map((n) => JSON.parse(String(stmt.get(id, n)!.entry)));
  }
  // Never send provider thread ids, reattach coordinates, owner ids or configuration fingerprints to the viewer.
  read(p: ProjectConfig, a: Request) {
    const x = p.ensemble!;
    const owner = operatorKey(p);
    const cursor = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0);
    const history = this.db
      .prepare(
        `SELECT id, created, active, json_extract(snapshot,'$.status') AS status,
        substr(json_extract(snapshot,'$.goal'),1,90) AS goal FROM runs WHERE slug=? AND owner=?
        ORDER BY rowid DESC LIMIT 21 OFFSET ?`,
      )
      .all(p.slug, owner, cursor(a.offset));
    const profile = { members: x.members, checks: x.checks, limits: x.limits, revision: x.revision };
    const base = { profile, history: history.slice(0, 20), older: history.length > 20, now: this.now() };
    const id = a.run ?? history[0]?.id;
    if (!id) return { ...base, run: null, events: [], more: false };
    requireThat(line(id, 50), 'Invalid run.');
    const r = this.run(id);
    requireThat(r.slug === p.slug && r.owner === owner, 'Unknown run.');
    const { config, owner: _owner, members, recent: _recent, ...view } = r;
    const run = {
      ...view,
      changed: config !== fingerprint(p),
      complete: complete(r),
      limit: terminal(r) ? undefined : limit(r, base.now),
      watch: observe(r, base.now),
      members: members.map(({ session, attach, flight, ...m }) => ({
        ...m,
        flight: flight && { since: flight.since, steps: flight.steps, sent: flight.sent },
      })),
    };
    const after = a.run ? cursor(a.after) : 0;
    const events: Entry[] = [];
    let bytes = 0;
    for (const row of this.db.prepare('SELECT entry FROM events WHERE run=? AND n>? ORDER BY n LIMIT 100').iterate(id, after)) {
      const raw = String(row.entry);
      events.push(JSON.parse(raw));
      bytes += Buffer.byteLength(raw);
      if (bytes >= 48_000) break;
    }
    return { ...base, run, events, more: (events.at(-1)?.n ?? after) < r.seq };
  }
}
