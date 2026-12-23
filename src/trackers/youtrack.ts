import type { AttachmentRef } from '../attachments.js';
import type { Config } from '../config.js';
import type { Ticket, TicketComment, Tracker } from './tracker.js';

// The YouTrack tracker driver: a thin REST client (typed `fetch` against the instance with a permanent token) plus the
// pure mapping, tested beside it. It only reads.

// Who put the trigger tag on a ticket. The tag itself carries no author — only the issue's
// ACTIVITY STREAM does — so this comes from a separate read (tagApplier). Used to treat a
// teammate's manual flag differently from a support agent's: see `taggerMatches`.
export interface TagApplier {
  login: string;
  fullName: string;
  email: string;
}

// Shape of a YouTrack issue as returned by the REST API with our `fields` selector.
interface RawIssue {
  idReadable?: string;
  summary?: string;
  description?: string;
  created?: number; // epoch ms
  resolved?: number | null; // epoch ms; null while unresolved
  project?: { shortName?: string };
  tags?: Array<{ name?: string }>;
  reporter?: { login?: string; fullName?: string };
  customFields?: RawCustomField[];
  links?: RawLink[];
}
interface RawCustomField {
  $type?: string; // e.g. "DateIssueCustomField" — how we catch epoch values needing a date render
  name?: string;
  value?: unknown; // polymorphic: see fieldValueText
}
interface RawLink {
  direction?: string; // OUTWARD | INWARD | BOTH
  linkType?: { name?: string; sourceToTarget?: string; targetToSource?: string };
  issues?: Array<{ idReadable?: string; summary?: string; resolved?: number | null }>;
}

// Custom-field values are polymorphic: enum/state/version {name}, user {login,fullName},
// period {presentation}, text {text}, plain string/number, and arrays of any of those for
// multi-value fields. Flatten to display text; '' when unset (the field is then dropped).
export function fieldValueText(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return v.map(fieldValueText).filter(Boolean).join(', ');
  if (typeof v === 'object') {
    for (const k of ['name', 'presentation', 'fullName', 'login', 'text'] as const) {
      const x = (v as Record<string, unknown>)[k];
      if (typeof x === 'string' && x.trim()) return x;
    }
  }
  return '';
}

// The human label for a link, from the reading direction: an INWARD link reads
// target→source ("is duplicated by"), anything else source→target ("duplicates").
export function linkTypeLabel(direction: string | undefined, lt?: RawLink['linkType']): string {
  const label = direction === 'INWARD' ? lt?.targetToSource : lt?.sourceToTarget;
  return label ?? lt?.name ?? 'relates to';
}

export const issueUrl = (baseUrl: string, id: string): string => `${baseUrl.replace(/\/$/, '')}/issue/${id}`;

// Exported for tests only — pure REST→domain mapping.
export const mapIssue = (r: RawIssue, baseUrl: string): Ticket => ({
  id: r.idReadable ?? '',
  url: issueUrl(baseUrl, r.idReadable ?? ''),
  summary: r.summary ?? '',
  description: r.description ?? '',
  projects: r.project?.shortName ? [r.project.shortName] : [],
  tags: (r.tags ?? []).map((t) => t.name ?? '').filter(Boolean),
  createdAt: r.created ? new Date(r.created).toISOString() : '',
  reporter: r.reporter?.login ?? r.reporter?.fullName ?? '',
  fields: (r.customFields ?? [])
    .map((f) => ({
      name: f.name ?? '',
      // Date fields carry an epoch-ms number — render as a date, not a raw millis count.
      value:
        typeof f.value === 'number' && /date/i.test(f.$type ?? '')
          ? new Date(f.value).toISOString().slice(0, 10)
          : fieldValueText(f.value),
    }))
    .filter((f) => f.name && f.value),
  links: (r.links ?? []).flatMap((l) =>
    (l.issues ?? [])
      .filter((i) => i.idReadable)
      .map((i) => ({
        type: linkTypeLabel(l.direction, l.linkType),
        id: i.idReadable!,
        summary: i.summary ?? '',
        resolved: i.resolved != null,
      })),
  ),
  ...(r.resolved != null ? { resolvedAt: new Date(r.resolved).toISOString() } : {}),
});

const ISSUE_FIELDS =
  'idReadable,summary,description,created,resolved,project(shortName),tags(name),reporter(login,fullName),' +
  'customFields(name,value(name,presentation,login,fullName,text)),' +
  'links(direction,linkType(name,sourceToTarget,targetToSource),issues(idReadable,summary,resolved))';

// GET against the YouTrack REST API. Returns parsed JSON, or throws on a non-2xx so callers
// can degrade quietly. `baseUrl` is the instance root (no trailing /api).
async function ytGet(yt: NonNullable<Config['youtrack']>, path: string): Promise<unknown> {
  const res = await fetch(`${yt.baseUrl.replace(/\/$/, '')}/api${path}`, {
    headers: { Authorization: `Bearer ${yt.token}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`YouTrack ${path} → ${res.status} ${await res.text().catch(() => '')}`);
  return res.json();
}

// List every OPEN issue carrying the trigger tag, across all projects (the poller routes
// each to a project by id prefix). Returns [] on any failure so the poller degrades quietly,
// exactly like listOpenPRs. The tag query uses YouTrack syntax: `tag: {AI auto review}`.
export async function listTaggedIssues(cfg: Config, label: string): Promise<Ticket[]> {
  const yt = cfg.youtrack;
  if (!yt) return [];
  try {
    const query = `tag: {${label}} #Unresolved`;
    const arr = (await ytGet(
      yt,
      `/issues?query=${encodeURIComponent(query)}&fields=${ISSUE_FIELDS}&$top=200`,
    )) as RawIssue[];
    return arr.map((r) => mapIssue(r, yt.baseUrl));
  } catch {
    return [];
  }
}

// Fetch one ticket by id, fresh — the "🔍 Full ticket" modal re-reads YouTrack at click
// time so it shows the current state (new comments included), not the investigation-time
// snapshot. null on any failure; the modal degrades to a "couldn't load" note + link.
export async function getIssue(cfg: Config, id: string): Promise<Ticket | null> {
  const yt = cfg.youtrack;
  if (!yt) return null;
  try {
    const r = (await ytGet(yt, `/issues/${encodeURIComponent(id)}?fields=${ISSUE_FIELDS}`)) as RawIssue;
    return r?.idReadable ? mapIssue(r, yt.baseUrl) : null;
  } catch {
    return null;
  }
}

// Fetch a ticket's comments (oldest first) to give the agent the full conversation. [] on
// failure — the investigation can still proceed from the summary + description.
export async function listComments(cfg: Config, id: string): Promise<TicketComment[]> {
  const yt = cfg.youtrack;
  if (!yt) return [];
  try {
    const arr = (await ytGet(
      yt,
      `/issues/${encodeURIComponent(id)}/comments?fields=text,created,author(login,fullName)&$top=200`,
    )) as Array<{ text?: string; created?: number; author?: { login?: string; fullName?: string } }>;
    return arr
      .filter((c) => (c.text ?? '').trim())
      .map((c) => ({
        author: c.author?.login ?? c.author?.fullName ?? '',
        createdAt: c.created ? new Date(c.created).toISOString() : '',
        text: c.text ?? '',
      }));
  } catch {
    return [];
  }
}

// One entry of the issue's TagsCategory activity stream (a tag added or removed, by whom).
interface RawTagActivity {
  timestamp?: number; // epoch ms
  author?: { login?: string; fullName?: string; email?: string };
  added?: Array<{ name?: string }>;
  removed?: Array<{ name?: string }>;
  target?: { idReadable?: string };
}

// Who most recently ADDED `label`. Pure so the pick is unit-tested. YouTrack returns the
// stream oldest-first, but we sort by timestamp anyway rather than trust the order: a tag
// that was added, removed and re-added must resolve to the LATEST adder (that's the person
// whose flag we're acting on now). undefined when nothing in the stream added the tag —
// e.g. it predates the activity retention, or the token can't read activities.
export function pickTagApplier(activities: RawTagActivity[], label: string): TagApplier | undefined {
  const want = label.trim().toLowerCase();
  const adds = activities
    .filter((a) => (a.added ?? []).some((t) => (t.name ?? '').trim().toLowerCase() === want))
    .sort((x, y) => (x.timestamp ?? 0) - (y.timestamp ?? 0));
  const last = adds[adds.length - 1];
  if (!last?.author) return undefined;
  return {
    login: last.author.login ?? '',
    fullName: last.author.fullName ?? '',
    email: last.author.email ?? '',
  };
}

// The last time `label` was set, by issue id, out of the tag changes of the whole instance. Pure.
export function lastTagged(activities: RawTagActivity[], label: string): Map<string, string> {
  const want = label.trim().toLowerCase();
  const out = new Map<string, string>();
  for (const a of activities) {
    const id = a.target?.idReadable;
    if (!id || !a.timestamp || !(a.added ?? []).some((t) => (t.name ?? '').trim().toLowerCase() === want)) continue;
    const at = new Date(a.timestamp).toISOString();
    if (at > (out.get(id) ?? '')) out.set(id, at);
  }
  return out;
}

// Does the tagger appear in a configured list of logins/emails? Case- and whitespace-
// insensitive, and matches EITHER identifier so config can use whichever is stable (login
// "Owen" or "owen@home.example"). Empty list → false, i.e. the feature is off by default.
export function taggerMatches(applier: TagApplier | undefined, list: string[]): boolean {
  if (!applier || list.length === 0) return false;
  const ids = new Set([applier.login, applier.email].map((s) => s.trim().toLowerCase()).filter(Boolean));
  return list.some((entry) => {
    const e = entry.trim().toLowerCase();
    return !!e && ids.has(e);
  });
}

// Best human name for a tagger — full name if the instance has one, else the login/email.
export function applierName(applier: TagApplier): string {
  return applier.fullName || applier.login || applier.email;
}

// Read the issue's tag activity to find who applied the trigger tag. One extra REST call per
// ticket we're about to investigate (not per poll tick), so the cost is negligible.
// undefined on any failure — callers must treat "unknown tagger" as the default path.
export async function tagApplier(cfg: Config, id: string, label: string): Promise<TagApplier | undefined> {
  const yt = cfg.youtrack;
  if (!yt) return undefined;
  try {
    const arr = (await ytGet(
      yt,
      `/issues/${encodeURIComponent(id)}/activities?categories=TagsCategory` +
        `&fields=timestamp,author(login,fullName,email),added(name),removed(name)&$top=100`,
    )) as RawTagActivity[];
    return pickTagApplier(Array.isArray(arr) ? arr : [], label);
  } catch {
    return undefined;
  }
}

// Resolve a YouTrack attachment `url` (typically a root-relative `/api/files/...?sign=...`) to
// an absolute, fetchable URL against the instance root. Pass-through if it's already absolute.
// Pure so the join is unit-tested (the download itself needs the bearer token, in ingest()).
export function attachmentUrl(baseUrl: string, url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const base = baseUrl.replace(/\/$/, '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

// Fetch a ticket's file attachments so the investigation can actually see the screenshots/PDFs
// users lean on. Downloaded + written into the sandbox by ChatSession.ingest (same YT bearer).
// [] on failure — the investigation still proceeds from the text, like listComments.
export async function listAttachments(cfg: Config, id: string): Promise<AttachmentRef[]> {
  const yt = cfg.youtrack;
  if (!yt) return [];
  try {
    const arr = (await ytGet(
      yt,
      `/issues/${encodeURIComponent(id)}/attachments?fields=name,url,mimeType,size&$top=100`,
    )) as Array<{ name?: string; url?: string; mimeType?: string; size?: number }>;
    return arr
      .filter((a) => a.url && a.name)
      .map((a) => ({
        name: a.name!,
        url: attachmentUrl(yt.baseUrl, a.url!),
        mime: a.mimeType ?? '',
        size: a.size ?? 0,
      }));
  } catch {
    return [];
  }
}

// Does an issue id belong to one of a project's YouTrack prefixes? Ids look like
// "<PREFIX>-<n>" (idReadable). Case-insensitive so config casing doesn't bite.
export function matchesPrefix(id: string, prefixes: string[]): boolean {
  const lid = id.toLowerCase();
  return prefixes.some((p) => {
    const lp = p.toLowerCase();
    return lid === lp || lid.startsWith(`${lp}-`);
  });
}

export function youtrackTracker(cfg: Config, yt: NonNullable<Config['youtrack']>): Tracker {
  return {
    name: 'youtrack',
    title: 'YouTrack',
    audience: 'support',
    ping: yt.ping,
    serves: (p) => !!p.youtrackProjects?.length,
    owns: (p, t) => matchesPrefix(t.id, p.youtrackProjects ?? []),
    url: (id) => issueUrl(yt.baseUrl, id),
    flagged: () => listTaggedIssues(cfg, yt.label),
    // One question for the whole instance, newest first; a failure is the caller's to report.
    async taggedSince(_tickets, since) {
      const rows = (await ytGet(
        yt,
        `/activities?categories=TagsCategory&start=${since.getTime()}&reverse=true` +
          `&fields=timestamp,target(idReadable),added(name)&$top=500`,
      )) as RawTagActivity[];
      return lastTagged(rows, yt.label);
    },
    ticket: (id) => getIssue(cfg, id),
    comments: (id) => listComments(cfg, id),
    attachments: async (id) => ({ refs: await listAttachments(cfg, id), bearer: yt.token }),
    // A support agent's flag means the write-up gets relayed to the customer, so it stays in the ticket's language; a
    // teammate on YOUTRACK_ENGLISH_TAGGERS is reading it themselves, so it comes back in English.
    async flaggedBy(id) {
      const applier = await tagApplier(cfg, id, yt.label);
      if (!applier) return undefined;
      return { name: applierName(applier), ...(taggerMatches(applier, yt.englishTaggers) ? { replyLanguage: 'English' } : {}) };
    },
  };
}
