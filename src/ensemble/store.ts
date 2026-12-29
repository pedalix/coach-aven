import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectConfig } from '../projects.js';
import {
  begin,
  clean,
  complete,
  emit,
  limit,
  operatorKey,
  seatOf,
  terminal,
  type Change,
  type Entry,
  type Input,
  type Note,
  type Run,
} from './model.js';
import { human, peer } from './commands.js';
import { closing, controls, decision, handover, pendingReview, updateDecision, warning } from './decision.js';
import { historicalSpend, type Spend } from './spend.js';
import { assignPermission } from './permissions.js';
import { observe } from './watch.js';
import { digest, fingerprint, line, requireThat } from './profile.js';

export interface Request extends Input {
  topic?: string;
  setup?: string;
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

// Bind a new form to the roster, limits and check choices the operator saw.
// The run's private configuration fingerprint never leaves the holder.
function launchProfile(p: ProjectConfig) {
  const { members, checks, localChecks = [], limits, revision } = p.ensemble!;
  const visible = { members, checks, localChecks, limits, revision };
  return { ...visible, setup: digest(JSON.stringify(visible)) };
}

export class Ledger {
  private db: DatabaseSync;
  constructor(
    path: string,
    private now = Date.now,
    private historySpend?: (r: Run) => Spend,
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
      CREATE TABLE IF NOT EXISTS notes(
        id INTEGER PRIMARY KEY, slug TEXT NOT NULL, owner TEXT NOT NULL, run TEXT NOT NULL,
        version INTEGER NOT NULL, revision TEXT NOT NULL, n INTEGER NOT NULL, text TEXT NOT NULL, revoked INTEGER
      );
      CREATE INDEX IF NOT EXISTS retained ON notes(slug,owner,revoked);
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
    assignPermission(c);
    updateDecision(c);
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
  // Fill in older projections on read. No event, dispatch or database migration.
  private unpack(snapshot: unknown): Run {
    const r: Run = JSON.parse(String(snapshot));
    if (!r.proofs) {
      const receipts = this.db
        .prepare(
          `SELECT entry FROM events WHERE run=? AND json_extract(entry,'$.version')=?
        AND json_extract(entry,'$.kind') IN ('checked','reconcile','deny','answer','return')
        ORDER BY n DESC LIMIT 21`,
        )
        .all(r.id, r.version);
      if (receipts.length > 20) r.earlierProofs = true;
      r.proofs = receipts
        .slice(0, 20)
        .reverse()
        .map((x) => {
          const e: Entry = JSON.parse(String(x.entry));
          if (e.kind === 'answer' && e.ref) e.text = this.mail(r.id, [e.ref])[0].text + '\n' + e.text;
          return e;
        });
      if (complete(r) && !r.readyAt) {
        const last = this.db
          .prepare(
            `SELECT entry FROM events WHERE run=? AND json_extract(entry,'$.kind') NOT IN ('accept','close') ORDER BY n DESC LIMIT 1`,
          )
          .get(r.id);
        if (last) r.readyAt = JSON.parse(String(last.entry)).at;
      }
    }
    return r;
  }
  private run(id: string): Run {
    const row = this.db.prepare('SELECT snapshot FROM runs WHERE id=?').get(id);
    requireThat(row, 'Unknown run.');
    return this.unpack(row.snapshot);
  }
  active(slug: string): Run | undefined {
    const row = this.db.prepare('SELECT snapshot FROM runs WHERE slug=? AND active=1').get(slug);
    return row ? this.unpack(row.snapshot) : undefined;
  }
  notes(r: Pick<Run, 'slug' | 'owner'>): Note[] {
    return this.db
      .prepare('SELECT id,run,version,revision,n,text FROM notes WHERE slug=? AND owner=? AND revoked IS NULL ORDER BY id')
      .all(r.slug, r.owner) as unknown as Note[];
  }
  private remember(c: Change, raw: unknown) {
    const r = c.run;
    const text = clean(raw, 800);
    const existing = this.notes(r);
    requireThat(
      existing.length < 12 && !existing.some((x) => x.text === text),
      'Already retained or memory full (12). Remove a note first.',
    );
    const n = emit(c, 'human', 'remember', text, undefined, decision(r)?.n);
    this.db
      .prepare('INSERT INTO notes(slug,owner,run,version,revision,n,text) VALUES(?,?,?,?,?,?,?)')
      .run(r.slug, r.owner, r.id, r.version, r.revision, n, text);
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
      if (a.op === 'start' || a.op === 'start-team' || a.op === 'start-next') {
        // A distinct verb fails closed on a pre-allowance holder even if a cached
        // browser form was loaded before the holder was rolled back.
        if (a.op !== 'start')
          requireThat(
            Array.isArray(a.starters) &&
              a.revision === p.ensemble!.revision &&
              ((a.op === 'start-team' && a.setup === undefined) || a.setup === launchProfile(p).setup),
            'Starting team or revision changed. Reload the project.',
          );
        const previous = this.active(p.slug);
        if (a.op === 'start-next') {
          // Both writes and the command receipt are in the same transaction. The
          // old evidence stays open if admission of the new assignment fails.
          requireThat(
            previous &&
              previous.id === a.run &&
              previous.owner === owner &&
              previous.version === a.version &&
              previous.seq === a.seq &&
              controls(previous, this.now()).accept,
            'The previous review changed. Open it again before starting.',
          );
          this.change(previous.id, (c) =>
            human(c, {
              op: 'close',
              seq: a.seq,
              text: 'Archived without a verdict when the operator started the next assignment.',
            }),
          );
        } else requireThat(!previous, 'This project already has an open run.');
        const c = begin(p, randomUUID(), a.text, this.now(), a.to, a);
        this.commit(c);
        return { run: c.run.id, message: 'Started' };
      }
      requireThat(line(a.run, 50), 'Select a run.');
      if (a.op === 'forget') {
        const r = this.run(a.run);
        requireThat(r.owner === owner && r.slug === p.slug && a.version === r.version && r.seq === a.seq, 'Board changed.');
        const active = this.active(p.slug);
        requireThat(!active || active.id === r.id, 'Use the current run to manage memory.');
        const note = this.notes(r).find((n) => n.id === a.ref);
        requireThat(note, 'Unknown or revoked note.');
        this.db.prepare('UPDATE notes SET revoked=? WHERE id=? AND owner=? AND slug=?').run(this.now(), note.id, owner, p.slug);
        if (active) this.change(r.id, (c) => emit(c, 'human', 'forget', 'Revoked project note ' + note.id));
        return { run: r.id, message: 'Removed from future context.' };
      }
      return this.change(a.run, (c) => {
        const r = c.run;
        requireThat(r.owner === owner && r.slug === p.slug && a.version === r.version, 'Run or goal changed.');
        requireThat(
          r.config === fingerprint(p) ||
            ['stop', 'close', 'reconcile', 'confirm-idle'].includes(a.op) ||
            (a.op === 'accept' && !a.remember && controls(r, c.now).accept),
          'Project configuration changed. Restore it or close this run.',
        );
        if (a.op === 'remember') {
          requireThat(r.seq === a.seq, 'Board changed.');
          this.remember(c, a.text);
          return { run: r.id, message: 'Retained for future turns.' };
        }
        const message = human(c, a);
        if (a.op === 'accept' && a.remember === true) this.remember(c, a.note ?? a.text);
        return { run: r.id, message };
      });
    });
  }
  tool(id: string, who: string, turn: string, request: string, a: Input) {
    return this.once([id, who, turn].join('/'), request, a, () =>
      this.change(id, (c) => {
        const member = seatOf(c.run, who);
        const message = peer(c, member, turn, a);
        return { run: id, message: closing(c.run, c.now) && !member.flight?.settled ? message + ' ' + warning : message };
      }),
    ).message;
  }
  mail(id: string, ns: number[]): Entry[] {
    const stmt = this.db.prepare('SELECT entry FROM events WHERE run=? AND n=?');
    return ns.map((n) => JSON.parse(String(stmt.get(id, n)!.entry)));
  }
  // Never send provider thread ids, reattach coordinates, owner ids or configuration fingerprints to the viewer.
  read(p: ProjectConfig, a: Request) {
    const owner = operatorKey(p);
    const cursor = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0);
    const history = this.db
      .prepare(
        `SELECT id, created, active, json_extract(snapshot,'$.status') AS status,
        substr(json_extract(snapshot,'$.goal'),1,90) AS goal FROM runs WHERE slug=? AND owner=?
        ORDER BY rowid DESC LIMIT 21 OFFSET ?`,
      )
      .all(p.slug, owner, cursor(a.offset));
    const profile = launchProfile(p);
    const base = {
      protocol: 2,
      profile,
      history: history.slice(0, 20),
      older: history.length > 20,
      now: this.now(),
      notes: this.notes({ slug: p.slug, owner }),
    };
    const id = a.run ?? history[0]?.id;
    if (!id) return { ...base, run: null, events: [], more: false };
    requireThat(line(id, 50), 'Invalid run.');
    const r = this.run(id);
    requireThat(r.slug === p.slug && r.owner === owner, 'Unknown run.');
    const { config, owner: _owner, members, recent: _recent, attempt: _attempt, draft: _draft, ...view } = r;
    const draft = decision(r);
    const run = {
      ...view,
      changed: !terminal(r) && config !== fingerprint(p),
      complete: complete(r),
      limit: terminal(r) || (complete(r) && draft) ? undefined : limit(r, base.now),
      spend: r.spend ?? this.historySpend?.(r) ?? historicalSpend(r, []),
      decision: draft,
      pendingReview: pendingReview(r) && !limit(r, base.now) && r.status === 'active',
      controls:
        config === fingerprint(p) || terminal(r)
          ? controls(r, base.now)
          : { ...controls(r, base.now), work: false, pause: false, resume: false, extend: false, return: false, review: false },
      handover: handover(r, base.now),
      watch: observe(r, base.now),
      members: members.map(({ session, attach, flight, observations: _observations, ...m }) => ({
        ...m,
        flight: flight && { since: flight.since, steps: flight.steps, sent: flight.sent, review: !!flight.review },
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
