import type { AttachmentRef } from '../attachments.js';
import type { Config } from '../config.js';
import type { Ticket, TicketComment, Tracker } from './tracker.js';

// The Asana tracker driver: a tag on a task is the trigger, and a project takes the tasks of the boards it names
// (project.asanaProjects). Its readers are the developers of that board, not a support desk.

const API = 'https://app.asana.com/api/1.0';
const TASK_FIELDS =
  'name,notes,completed,completed_at,created_at,permalink_url,created_by.name,assignee.name,tags.name,' +
  'memberships.project.gid,memberships.project.name,memberships.section.name,custom_fields.name,custom_fields.display_value';

export interface RawAsanaTask {
  gid?: string;
  name?: string;
  notes?: string;
  completed?: boolean;
  completed_at?: string | null;
  created_at?: string;
  permalink_url?: string;
  created_by?: { name?: string } | null;
  assignee?: { name?: string } | null;
  tags?: Array<{ name?: string }>;
  memberships?: Array<{ project?: { gid?: string; name?: string }; section?: { name?: string } }>;
  custom_fields?: Array<{ name?: string; display_value?: string | null }>;
}
interface RawStory {
  type?: string;
  text?: string;
  created_at?: string;
  created_by?: { name?: string } | null;
}
// One entry of Asana's event stream of the tag: a task added to it or removed from it.
interface RawTagEvent {
  action?: string;
  created_at?: string;
  resource?: { gid?: string; resource_type?: string } | null;
  parent?: { gid?: string } | null;
}
interface RawAttachment {
  gid?: string;
  name?: string;
  download_url?: string | null;
  size?: number | null;
}

const taskUrl = (gid: string): string => `https://app.asana.com/0/0/${gid}`;

// Exported for tests only — pure REST→domain mapping.
export const mapTask = (r: RawAsanaTask): Ticket => ({
  id: r.gid ?? '',
  label: 'Asana task',
  url: r.permalink_url || taskUrl(r.gid ?? ''),
  summary: r.name ?? '',
  description: r.notes ?? '',
  projects: (r.memberships ?? []).map((m) => m.project?.gid ?? '').filter(Boolean),
  tags: (r.tags ?? []).map((t) => t.name ?? '').filter(Boolean),
  createdAt: r.created_at ?? '',
  reporter: r.created_by?.name ?? '',
  fields: [
    { name: 'Assignee', value: r.assignee?.name ?? '' },
    { name: 'Section', value: (r.memberships ?? []).map((m) => m.section?.name ?? '').filter(Boolean).join(', ') },
    ...(r.custom_fields ?? []).map((f) => ({ name: f.name ?? '', value: f.display_value ?? '' })),
  ].filter((f) => f.name && f.value),
  links: [],
  ...(r.completed && r.completed_at ? { resolvedAt: r.completed_at } : {}),
});

export function asanaTracker(asana: NonNullable<Config['asana']>): Tracker {
  const call = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${asana.token}`, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Asana ${path.split('?')[0]} → ${res.status}`);
    return (await res.json()) as T;
  };
  const get = async <T>(path: string): Promise<T> => (await call<{ data: T }>(path)).data;
  // Every page of a list, up to 500 rows: the stories come oldest first, so a cut would lose the newest comments.
  const list = async <T>(path: string): Promise<T[]> => {
    const rows: T[] = [];
    let offset = '';
    for (let page = 0; page < 5; page++) {
      const body = await call<{ data: T[]; next_page?: { offset?: string } | null }>(`${path}&limit=100${offset ? `&offset=${encodeURIComponent(offset)}` : ''}`);
      rows.push(...body.data);
      offset = body.next_page?.offset ?? '';
      if (!offset) break;
    }
    return rows;
  };
  // The position in the tag's event stream, and what the stream said so far: each event comes only once.
  let tagSync = '';
  const tagSetAt = new Map<string, string>();
  return {
    name: 'asana',
    title: 'Asana',
    audience: 'developers',
    ping: asana.ping,
    serves: (p) => !!p.asanaProjects?.length,
    owns: (p, t) => t.projects.some((gid) => p.asanaProjects?.includes(gid)),
    url: taskUrl,
    async flagged() {
      // `completed_since=now` is Asana's way to ask for the incomplete ones only; `completed` is checked as well.
      const tasks = await list<RawAsanaTask>(
        `/tasks?tag=${encodeURIComponent(asana.tag)}&completed_since=now&opt_fields=${TASK_FIELDS}`,
      );
      return tasks.filter((t) => !t.completed).map(mapTask);
    },
    // From the tag's event stream, not from a task's history: a tag taken off and set again restores the old "added to
    // tag" story with its old time, while the stream reports both steps. The stream starts where the bot first asks
    // (Asana answers 412 with a position), so a tag set again while the bot was down goes unnoticed.
    async taggedSince(_tickets, since) {
      for (let page = 0; page < 10; page++) {
        const res = await fetch(
          `${API}/events?resource=${encodeURIComponent(asana.tag)}${tagSync ? `&sync=${encodeURIComponent(tagSync)}` : ''}` +
            `&opt_fields=action,created_at,resource.gid,resource.resource_type,parent.gid`,
          { headers: { Authorization: `Bearer ${asana.token}`, Accept: 'application/json' } },
        );
        const body = (await res.json().catch(() => ({}))) as { data?: RawTagEvent[]; sync?: string; has_more?: boolean };
        if (res.status === 412) {
          tagSync = body.sync ?? '';
          break;
        }
        if (!res.ok) throw new Error(`Asana /events → ${res.status}`);
        for (const e of body.data ?? []) {
          const gid = e.resource?.gid;
          if (e.action !== 'added' || e.resource?.resource_type !== 'task' || e.parent?.gid !== asana.tag || !gid || !e.created_at) continue;
          if (e.created_at > (tagSetAt.get(gid) ?? '')) tagSetAt.set(gid, e.created_at);
        }
        tagSync = body.sync ?? tagSync;
        if (!body.has_more) break;
      }
      for (const [gid, at] of tagSetAt) if (!(Date.parse(at) > since.getTime())) tagSetAt.delete(gid);
      return new Map(tagSetAt);
    },
    async ticket(id) {
      try {
        const t = await get<RawAsanaTask>(`/tasks/${encodeURIComponent(id)}?opt_fields=${TASK_FIELDS}`);
        return t?.gid ? mapTask(t) : null;
      } catch {
        return null;
      }
    },
    async comments(id): Promise<TicketComment[]> {
      try {
        const stories = await list<RawStory>(
          `/tasks/${encodeURIComponent(id)}/stories?opt_fields=type,text,created_at,created_by.name`,
        );
        return stories
          .filter((s) => s.type === 'comment' && (s.text ?? '').trim())
          .map((s) => ({ author: s.created_by?.name ?? '', createdAt: s.created_at ?? '', text: s.text ?? '' }));
      } catch {
        return [];
      }
    },
    async attachments(id) {
      try {
        const files = await list<RawAttachment>(
          `/attachments?parent=${encodeURIComponent(id)}&opt_fields=name,size,download_url`,
        );
        const refs = files
          .filter((a) => a.gid && a.name && a.download_url)
          .map((a): AttachmentRef => ({
            name: a.name!,
            url: a.download_url!,
            mime: '', // Asana names no type: the extension decides
            size: a.size ?? 0,
            auth: 'none',
            // The address is good for about two minutes, and a sandbox may take longer than that to wake.
            freshUrl: async () => (await get<RawAttachment>(`/attachments/${a.gid}?opt_fields=download_url`)).download_url ?? undefined,
          }));
        return { refs, bearer: '' };
      } catch {
        return { refs: [], bearer: '' };
      }
    },
    // Asana does not say who set a tag without reading the whole story of the task; the card does without it.
    flaggedBy: async () => undefined,
  };
}
