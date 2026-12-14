import type { AttachmentRef } from '../attachments.js';
import type { Config } from '../config.js';
import type { Ticket, TicketComment, Tracker } from './tracker.js';

// The Asana tracker driver: a tag on a task is the trigger, and a project takes the tasks of the boards it names
// (project.asanaProjects). Its readers are the developers of that board, not a support desk.

const API = 'https://app.asana.com/api/1.0';
const TASK_FIELDS =
  'name,notes,completed,created_at,modified_at,permalink_url,created_by.name,assignee.name,tags.name,' +
  'memberships.project.gid,memberships.project.name,memberships.section.name,custom_fields.name,custom_fields.display_value';

export interface RawAsanaTask {
  gid?: string;
  name?: string;
  notes?: string;
  completed?: boolean;
  created_at?: string;
  modified_at?: string;
  permalink_url?: string;
  created_by?: { name?: string } | null;
  assignee?: { name?: string } | null;
  tags?: Array<{ name?: string }>;
  memberships?: Array<{ project?: { gid?: string; name?: string }; section?: { name?: string } }>;
  custom_fields?: Array<{ name?: string; display_value?: string | null }>;
}
interface RawStory {
  type?: string;
  resource_subtype?: string;
  tag?: { gid?: string } | null;
  text?: string;
  created_at?: string;
  created_by?: { name?: string } | null;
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
  updatedAt: r.modified_at ?? '',
  reporter: r.created_by?.name ?? '',
  fields: [
    { name: 'Assignee', value: r.assignee?.name ?? '' },
    { name: 'Section', value: (r.memberships ?? []).map((m) => m.section?.name ?? '').filter(Boolean).join(', ') },
    ...(r.custom_fields ?? []).map((f) => ({ name: f.name ?? '', value: f.display_value ?? '' })),
  ].filter((f) => f.name && f.value),
  links: [],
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
    // Only a task's own history says when a tag was set. Setting one counts as a change of the task, so the history of
    // a task that did not change since then is not read.
    async taggedSince(tickets, since) {
      const out = new Map<string, string>();
      for (const t of tickets) {
        if (!(Date.parse(t.updatedAt ?? '') > since.getTime())) continue;
        const stories = await list<RawStory>(
          `/tasks/${encodeURIComponent(t.id)}/stories?opt_fields=resource_subtype,created_at,tag.gid`,
        );
        const last = stories
          .filter((s) => s.resource_subtype === 'added_to_tag' && s.tag?.gid === asana.tag)
          .map((s) => s.created_at ?? '')
          .sort()
          .at(-1);
        if (last && Date.parse(last) > since.getTime()) out.set(t.id, last);
      }
      return out;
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
