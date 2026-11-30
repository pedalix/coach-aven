import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHttp } from '../trackers/http.js';
import { readCursor, scopeDir } from '../trackers/writer.js';
import { pullYoutrackWith } from './pull.js';

// The puller against a fake YouTrack: the real HTTP client with a fetch that answers by URL, so the
// project list, the per-project cursor and the skip of a project YouTrack no longer shows run through
// the same code the daemon runs. Hosts, projects and people are invented; shapes follow YouTrack's REST
// answers, and a query naming an unknown project answers 400 the way YouTrack Cloud does.

const URL_ = 'https://studio-example.youtrack.cloud';
const HOST = 'studio-example.youtrack.cloud';

const issue = (n: number, project: string, updated: string) => ({
  id: `2-${n}`,
  idReadable: `${project}-${n}`,
  summary: `Ticket ${n}`,
  description: '',
  created: Date.parse('2026-09-01T00:00:00Z'),
  updated: Date.parse(updated),
  resolved: null,
  reporter: { login: 'mira', email: 'mira@studio.example' },
  project: { shortName: project },
  tags: [],
  customFields: [{ name: 'State', value: { name: 'Open' } }],
  comments: [],
});

interface Fake {
  urls: string[];
  /** What /api/admin/projects lists; a query naming anything else is a 400. */
  projects: { shortName: string; archived?: boolean }[];
  issues: Record<string, ReturnType<typeof issue>[]>;
  fetchImpl: typeof fetch;
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

function fakeYoutrack(projects: Fake['projects'], issues: Fake['issues'], script: { match: RegExp; res: () => Response; sticky?: boolean }[] = []): Fake {
  const f: Fake = { urls: [], projects, issues, fetchImpl: undefined as unknown as typeof fetch };
  f.fetchImpl = (async (url: string) => {
    f.urls.push(url);
    const i = script.findIndex((s) => s.match.test(url));
    if (i >= 0) {
      const s = script[i]!;
      if (!s.sticky) script.splice(i, 1);
      return s.res();
    }
    const u = new URL(url);
    const top = Number(u.searchParams.get('$top'));
    const skip = Number(u.searchParams.get('$skip'));
    if (u.pathname === '/api/admin/projects') return json(f.projects.slice(skip, skip + top));
    if (u.pathname === '/api/issues') {
      const project = /project: \{([^}]+)\}/.exec(u.searchParams.get('query') ?? '')?.[1] ?? '';
      if (!f.projects.some((p) => p.shortName.toUpperCase() === project.toUpperCase())) {
        return json({ error: 'invalid_query', error_description: "Can't parse search query", error_children: [{ error: `The value "${project}" isn't used for the project field.` }] }, 400);
      }
      return json((f.issues[project.toUpperCase()] ?? []).slice(skip, skip + top));
    }
    return json({ error: 'Not Found' }, 404);
  }) as unknown as typeof fetch;
  return f;
}

const httpOf = (f: Fake) => createHttp({ headers: {}, fetchImpl: f.fetchImpl, sleep: async () => undefined });

/** project → the `updated:` day each project's query started at, in this fake's request log. */
const queryDays = (f: Fake): Record<string, string> =>
  Object.fromEntries(
    f.urls
      .filter((u) => new URL(u).pathname === '/api/issues')
      .map((u) => /project: \{([^}]+)\} and updated: (\S+)/.exec(new URL(u).searchParams.get('query')!)!)
      .map((m) => [m[1], m[2]]),
  );

const ctxOf = (out: string, lines: string[] = []) => ({ slug: 'studio-ops', outDir: out, tokenPath: '/nope', log: (l: string) => void lines.push(l) });

test('pullYoutrackWith: one cursor per project; a project added later starts at since, the others at their own cursor', async () => {
  const out = mkdtempSync(join(tmpdir(), 'yt-'));
  const f = fakeYoutrack([{ shortName: 'WEB' }, { shortName: 'APP' }], {
    WEB: [issue(1, 'WEB', '2026-10-05T08:00:00Z'), issue(2, 'WEB', '2026-10-12T09:30:00Z')],
    APP: [issue(3, 'APP', '2026-09-15T10:00:00Z')],
  });
  const s1 = await pullYoutrackWith(ctxOf(out), { url: URL_, projects: ['WEB'], since: '2026-09-01' }, httpOf(f));
  assert.deepEqual([s1.ok, s1.errors, s1.counts], [true, [], { [`${HOST}/WEB/tasks`]: 2 }]);
  const web = scopeDir(out, 'youtrack', HOST, 'WEB');
  assert.equal(readFileSync(join(web, 'tasks.jsonl'), 'utf8').trim().split('\n').length, 2);
  assert.equal(readCursor(web).updated, '2026-10-12T09:30:00.000Z');
  assert.equal(existsSync(join(out, 'youtrack', HOST, 'cursor.json')), false, 'no account-level cursor any more');

  f.urls.length = 0;
  const s2 = await pullYoutrackWith(ctxOf(out), { url: URL_, projects: ['WEB', 'APP'], since: '2026-09-01' }, httpOf(f));
  assert.equal(s2.ok, true);
  assert.deepEqual(queryDays(f), { WEB: '2026-10-12', APP: '2026-09-01' }, 'APP gets its own history, WEB resumes');
  assert.deepEqual(s2.counts, { [`${HOST}/WEB/tasks`]: 0, [`${HOST}/APP/tasks`]: 1 }, 'unchanged rows are not re-appended');
});

test('pullYoutrackWith: a project YouTrack no longer shows is skipped, not a failure; its cursor stays and it catches up when it is back', async () => {
  const out = mkdtempSync(join(tmpdir(), 'yt-'));
  const cfg = { url: URL_, projects: ['WEB', 'OLD', 'APP'], since: '2026-09-01' };
  const f = fakeYoutrack([{ shortName: 'WEB' }, { shortName: 'OLD' }, { shortName: 'APP' }], {
    WEB: [issue(1, 'WEB', '2026-10-05T08:00:00Z')],
    OLD: [issue(2, 'OLD', '2026-10-02T12:00:00Z')],
    APP: [issue(3, 'APP', '2026-10-03T12:00:00Z')],
  });
  assert.equal((await pullYoutrackWith(ctxOf(out), cfg, httpOf(f))).ok, true);
  const old = scopeDir(out, 'youtrack', HOST, 'OLD');
  const cursorBefore = readFileSync(join(old, 'cursor.json'), 'utf8');

  // OLD is deleted (or the token loses it): the projects after it in the config still come in.
  f.projects = [{ shortName: 'WEB' }, { shortName: 'APP' }];
  f.issues.APP!.push(issue(4, 'APP', '2026-10-20T12:00:00Z'));
  f.urls.length = 0;
  const lines: string[] = [];
  const s = await pullYoutrackWith(ctxOf(out, lines), cfg, httpOf(f));
  assert.deepEqual([s.ok, s.reauth, s.errors], [true, false, []]);
  assert.deepEqual(s.counts, { [`${HOST}/WEB/tasks`]: 0, [`${HOST}/APP/tasks`]: 1 });
  assert.deepEqual(Object.keys(queryDays(f)), ['WEB', 'APP'], 'OLD is not queried');
  assert.ok(lines.some((l) => l === `${HOST}/OLD: not visible to the token (deleted, renamed or no access) — skipped, its cursor kept`));
  assert.equal(readFileSync(join(old, 'cursor.json'), 'utf8'), cursorBefore);

  // OLD is back with a new ticket: it resumes at its own cursor's day.
  f.projects.push({ shortName: 'OLD' });
  f.issues.OLD!.push(issue(5, 'OLD', '2026-10-25T12:00:00Z'));
  f.urls.length = 0;
  const s3 = await pullYoutrackWith(ctxOf(out), cfg, httpOf(f));
  assert.equal(s3.ok, true);
  assert.equal(queryDays(f).OLD, '2026-10-02');
  assert.equal(s3.counts[`${HOST}/OLD/tasks`], 1);
});

test('pullYoutrackWith: an archived project is skipped; a configured name matches the list whatever its case', async () => {
  const out = mkdtempSync(join(tmpdir(), 'yt-'));
  const f = fakeYoutrack([{ shortName: 'WEB' }, { shortName: 'ARC', archived: true }], { WEB: [issue(1, 'WEB', '2026-10-05T08:00:00Z')] });
  const lines: string[] = [];
  const s = await pullYoutrackWith(ctxOf(out, lines), { url: URL_, projects: ['web', 'ARC'], since: '2026-09-01' }, httpOf(f));
  assert.deepEqual([s.ok, s.counts], [true, { [`${HOST}/web/tasks`]: 1 }]);
  assert.ok(lines.includes(`${HOST}/ARC: archived — skipped, its cursor kept`));
});

test('pullYoutrackWith: when the project list cannot be read, every configured project is tried and an unknown one fails alone', async () => {
  const out = mkdtempSync(join(tmpdir(), 'yt-'));
  const f = fakeYoutrack([{ shortName: 'WEB' }], { WEB: [issue(1, 'WEB', '2026-10-05T08:00:00Z')] }, [{ match: /\/api\/admin\/projects/, res: () => json({ error: 'Not Found' }, 404) }]);
  const s = await pullYoutrackWith(ctxOf(out), { url: URL_, projects: ['OLD', 'WEB'], since: '2026-09-01' }, httpOf(f));
  assert.deepEqual([s.ok, s.reauth, s.errors.length, s.counts[`${HOST}/WEB/tasks`]], [false, false, 1, 1]);
  assert.match(s.errors[0]!, new RegExp(`^${HOST}/OLD: HTTP 400`));
  assert.equal(existsSync(join(scopeDir(out, 'youtrack', HOST, 'OLD'), 'cursor.json')), false);
  assert.ok(readCursor(scopeDir(out, 'youtrack', HOST, 'WEB')).updated, 'the project after the failing one moved on');
});

test('pullYoutrackWith: a dead token is re-auth for every project and no cursor moves', async () => {
  const out = mkdtempSync(join(tmpdir(), 'yt-'));
  const f = fakeYoutrack([], {}, [{ match: /./, res: () => json({ error: 'Unauthorized' }, 401), sticky: true }]);
  const s = await pullYoutrackWith(ctxOf(out), { url: URL_, projects: ['WEB', 'APP'] }, httpOf(f));
  assert.deepEqual([s.ok, s.reauth, s.errors.length], [false, true, 2]);
  assert.equal(existsSync(join(scopeDir(out, 'youtrack', HOST, 'WEB'), 'cursor.json')), false);
});
