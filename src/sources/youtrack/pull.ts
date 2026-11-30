// YouTrack puller: per configured project, issues updated since that project's cursor (optionally
// scoped to one person), with comments. Token = permanent token from ~/.config/coach-aven/sources/<slug>/
// youtrack.json `{token}` or, when `tokenEnv` is configured, from that env var — which lets the
// bot reuse the YOUTRACK_TOKEN it already holds for the label poller without a second copy.
//
// Each project is its own TrackerRun scope (cursor + raw file under `youtrack/<host>/<project>/`), as
// Wrike's folders are: a project added to the config later starts at `since` instead of inheriting the
// others' cursor, and one project's failure does not stop the rest. Before the projects, one call asks
// which projects the token can see: a configured project YouTrack no longer shows (deleted, renamed,
// access removed) or an archived one is skipped — not a failure, so the source stays ok and the pass
// keeps its interval — and its cursor stays where it was, so the project catches up if it comes back.
// A query naming a project YouTrack does not know answers 400 for the whole query, which is why the
// list is asked first instead of reading that error's text.
import type { PullContext, PullSummary, YoutrackSourcesConfig } from '../types.js';
import { createHttp, type Http } from '../trackers/http.js';
import { mergeTrackerSummaries, readTokenFile, runTrackerPull } from '../trackers/writer.js';
import type { TaskRecord } from '../trackers/task.js';
import { normaliseYoutrackIssue, YOUTRACK_FIELDS, youtrackQuery } from './normalise.js';

const PAGE = 100;
const PROJECT_PAGE = 500;

export function youtrackToken(cfg: YoutrackSourcesConfig, tokenPath: string): string {
  if (cfg.tokenEnv) {
    const v = process.env[cfg.tokenEnv];
    if (!v) throw new Error(`no token: env var ${cfg.tokenEnv} is empty`);
    return v.trim();
  }
  const t = readTokenFile<{ token?: string }>(tokenPath)?.token;
  if (!t) throw new Error(`no token: ${tokenPath} missing (orch sources auth <slug> youtrack add)`);
  return t;
}

export function youtrackHttp(token: string, log?: (l: string) => void): Http {
  // YouTrack Cloud has no published hard limit; 5 req/s keeps a backfill polite.
  return createHttp({ headers: { Authorization: `Bearer ${token}` }, minIntervalMs: 200, ...(log ? { log } : {}) });
}

/**
 * The projects the token can read, upper-cased short name → archived. YouTrack lists only what the
 * user may see, so a project missing here is one a query would reject.
 */
export async function youtrackProjects(http: Http, url: string): Promise<Map<string, boolean>> {
  const seen = new Map<string, boolean>();
  for (let skip = 0; ; skip += PROJECT_PAGE) {
    const r = await http.get(`${url}/api/admin/projects?fields=shortName,archived&$top=${PROJECT_PAGE}&$skip=${skip}`);
    const page = Array.isArray(r.json) ? (r.json as Record<string, unknown>[]) : [];
    for (const p of page) if (typeof p.shortName === 'string') seen.set(p.shortName.toUpperCase(), p.archived === true);
    if (page.length < PROJECT_PAGE) return seen;
  }
}

export async function* fetchYoutrackProject(http: Http, url: string, project: string, from: Date, assignee: string | undefined, log: (l: string) => void): AsyncIterable<TaskRecord> {
  let skip = 0;
  let n = 0;
  for (;;) {
    const q = encodeURIComponent(youtrackQuery(project, from, assignee));
    const r = await http.get(`${url}/api/issues?query=${q}&fields=${encodeURIComponent(YOUTRACK_FIELDS)}&$top=${PAGE}&$skip=${skip}`);
    const page = Array.isArray(r.json) ? (r.json as Record<string, unknown>[]) : [];
    for (const issue of page) {
      const t = normaliseYoutrackIssue(issue, url);
      // Day-granular query: drop what is older than the precise cursor.
      if (!t.updated || Date.parse(t.updated) >= from.getTime()) {
        n++;
        yield t;
      }
    }
    if (page.length < PAGE) break;
    skip += PAGE;
  }
  log(`  ${project}: ${n} issues`);
}

/**
 * Every configured project in turn, each its own TrackerRun scope. A project the token cannot see,
 * or an archived one, is skipped with a log line. When the project list itself cannot be read, every
 * configured project is tried — a dead token then fails each one as re-auth, as before.
 */
export async function pullYoutrackWith(ctx: PullContext, cfg: YoutrackSourcesConfig, http: Http, o: { full?: boolean; since?: string; now?: () => Date } = {}): Promise<PullSummary> {
  const now = o.now ?? (() => new Date());
  const account = new URL(cfg.url).host;
  const since = o.since ?? cfg.since;
  let visible: Map<string, boolean> | undefined;
  try {
    visible = await youtrackProjects(http, cfg.url);
  } catch (e) {
    ctx.log(`${account}: could not list projects (${e instanceof Error ? e.message : String(e)}) — trying every configured project`);
  }
  const parts: PullSummary[] = [];
  for (const project of cfg.projects) {
    const archived = visible?.get(project.toUpperCase());
    if (visible && archived === undefined) {
      ctx.log(`${account}/${project}: not visible to the token (deleted, renamed or no access) — skipped, its cursor kept`);
      continue;
    }
    if (archived) {
      ctx.log(`${account}/${project}: archived — skipped, its cursor kept`);
      continue;
    }
    parts.push(
      await runTrackerPull(ctx, {
        kind: 'youtrack',
        account,
        scope: project,
        ...(since ? { since } : {}),
        full: o.full ?? false,
        now,
        fetchUpdated: (from, log) => fetchYoutrackProject(http, cfg.url, project, from, cfg.assignee, log),
      }),
    );
  }
  return mergeTrackerSummaries('youtrack', parts, now);
}

export async function pullYoutrack(ctx: PullContext, cfg: YoutrackSourcesConfig, o: { full?: boolean; since?: string } = {}): Promise<PullSummary> {
  let http: Http;
  try {
    http = youtrackHttp(youtrackToken(cfg, ctx.tokenPath), ctx.log);
  } catch (e) {
    const now = new Date().toISOString();
    return { kind: 'youtrack', ok: false, reauth: true, counts: {}, errors: [String(e instanceof Error ? e.message : e)], startedAt: now, finishedAt: now };
  }
  return pullYoutrackWith(ctx, cfg, http, o);
}
