// What a conversation from another node asks of this one (OpenSpec node-chat, design D2, D3, D8): three things, each an
// ask to `open` the project, which the link put to this node's rules before it came here and answers for (nodelink.ts).
//
//   say    a message, in a thread or starting one: it is written into the journal and runs a turn;
//   press  a button of a message: Stop, an answer to an agent's question, or a proposed change's Apply and Dismiss,
//          and only where that message shows it. A proposal's press decides a change of this node: it is taken as
//          the asking node's (`FarActor`), and the authority that ask came with says whether a rule lets it;
//   read   what the journal holds after line N: at once, or as soon as there is something, or nothing near the
//          ask's deadline. A status line that only ticks is held back, so a turn costs few asks.
//
// The asking node names the thread, the message and the line; whatever it names is looked up in ITS journal of THAT
// project (keys.ts), so it reaches no conversation but its own people's.

import type { FileAsk, NodeFiles } from './files.js';
import { toRef } from '../web/files.js';
import type { AskHandler } from '../../messaging/nodelink.js';
import { Refused } from '../../messaging/nodelink.js';
import { MAX_CONTENT } from '../../messaging/link.js';
import { resolveBySlug, type ProjectConfig, type RegistryRef } from '../../projects.js';
import type { TurnEngine } from '../../turn.js';
import { log } from '../../log.js';
import { captureError } from '../../sentry.js';
import { errText } from '../slack/blocks.js';
import { keyFor } from '../surfaces.js';
import { NODE_CHAT } from '../drivers.js';
import type { ChatDriver, FarActor } from '../driver.js';
import type { Interactions } from '../core/interactions.js';
import type { Conversation, Journals, Stored, StoredView } from '../journal.js';
import { newId } from '../web/keys.js';
import { PRESSES, farUser, servedConv } from './keys.js';
import type { NodeCtx } from './driver.js';

/** Whose words or click it is, as the asking node knows them: their chat's name for them, and what they are called. */
export interface Speaker {
  as: string;
  name?: string;
}
/** What an ask carries: exactly one of the three. */
export type NodeChatInput =
  | { file: FileAsk }
  | { say: Speaker & { files?:string[]; text: string; thread?: string } }
  | { press: Speaker & { msg: string; action: string; value: string } }
  | { read: { after: number } };
export interface Said {
  id: string;
  thread: string;
}
/** `again`: the copy is longer than the journal, so it is not this journal's: start over. */
export interface ReadAnswer {
  lines: Stored[];
  again?: true;
}

/** The longest message taken: the web composer's own limit. */
export const MAX_TEXT = 20_000;
/** A read answers this long before its ask's deadline, so that the answer arrives in time. */
export const READ_SPARE_MS = 10_000;
/** A read waits no longer than this, whatever deadline its ask names. */
const READ_MOST_MS = 60_000;
/** Messages and clicks one node may send in a minute, all its people together. */
export const PER_MINUTE = 60;
/** The longest value a button has. */
const MAX_VALUE = 2_000;
/** How long a status line that only changed may wait for something better to go with. */
export const STATUS_HOLD_MS = 10_000;
/** What one answer carries at most: the link's limit, less what wraps it. */
const MAX_LINES = MAX_CONTENT - 4096;

export interface ServeDeps {
  files?: NodeFiles;
  fileAccess?:(from:string,slug:string)=>boolean;
  journals: Journals;
  driver: ChatDriver;
  engine: Pick<TurnEngine, 'liveTurn'>;
  reg: RegistryRef;
  /** The signing key a member node is heard by (the link's table of nodes). */
  keyOf(node: string): string | undefined;
  /** What the buttons do: the core's own handlers. */
  actions: Interactions['actions'];
  /** Whether the organisation this node holds under that name names an identity provider: where it does, a node's word changes nothing. */
  provider(org: string): boolean;
  ids?: () => string;
  now?: () => number;
}

const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
/** A name as it is shown: one line, short. */
const shown = (x: unknown): string => str(x).replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 80);
const malformed = (what: string): Refused => new Refused('not allowed', `${what}: the two nodes run releases that do not understand each other`);

/** Whether a message shows this button now: the two kinds another node may press, and only their own message's. */
export function shows(view: StoredView | undefined, action: string, value: string): boolean {
  if (!PRESSES.has(action)) return false;
  if (action === 'cancel_turn') return (view?.kind === 'status' || view?.kind === 'background') && view.turnId === value;
  if (action === 'proposal_apply' || action === 'proposal_dismiss') return view?.kind === 'proposal' && view.state === 'pending' && view.proposal.id === value;
  let qid: unknown;
  try {
    qid = (JSON.parse(value) as { qid?: unknown }).qid;
  } catch {
    return false;
  }
  return view?.kind === 'question' && !view.done && qid === view.qid;
}

const onlyTicks = (ev: Stored): boolean => ev.t === 'update' && ev.view?.kind === 'status';

/** The lines after `after`, once there are any worth an answer, or what there is at `until` or when `enough` fires. */
export function linesAfter(c: Conversation, after: number, until: number, now: () => number, enough?: AbortSignal): Promise<Stored[]> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    let off = (): void => {};
    const look = (): void => {
      const lines = c.since(after);
      // Held back from the moment the first of them was written, whoever was asking then.
      const due = lines.length === 0 ? until : lines.every(onlyTicks) ? Math.min(until, (Date.parse(lines[0]!.at) || 0) + STATUS_HOLD_MS) : 0;
      clearTimeout(timer);
      if (due > now() && !enough?.aborted) return void (timer = setTimeout(look, due - now()));
      off();
      enough?.removeEventListener('abort', look);
      resolve(lines);
    };
    off = c.subscribe(look);
    enough?.addEventListener('abort', look);
    look();
  });
}

/** As many of the lines as one answer carries, in order; the reader asks again for the rest. */
export function cut(lines: Stored[], max = MAX_LINES): Stored[] {
  let size = 0;
  const n = lines.findIndex((l) => (size += Buffer.byteLength(JSON.stringify(l)) + 1) > max);
  return n < 0 ? lines : lines.slice(0, Math.max(1, n));
}

export function serveNodeChat(d: ServeDeps): AskHandler<'open project'> {
  const ids = d.ids ?? (() => newId('m'));
  const now = d.now ?? Date.now;

  function say(c: Conversation, project: ProjectConfig, from: string, s: Record<string, unknown>): Said {
    const text = str(s.text).trim();
    const thread = str(s.thread) || undefined;
    if (s.files !== undefined && (!d.files || !d.fileAccess?.(from,project.slug))) throw new Refused('not allowed');
    if (!str(s.as) || (!text && !(Array.isArray(s.files) && s.files.length))) throw malformed('a message came without its text or its author');
    if (text.length > MAX_TEXT) throw new Refused('too large', `a message has at most ${MAX_TEXT} characters`);
    const root = thread === undefined ? undefined : c.message(thread);
    if (thread !== undefined && (!root || root.thread)) throw new Refused('not allowed', 'there is no such thread');
    const id = ids();
    const user = farUser(str(s.as), from);
    const name = shown(s.name) || user;
    const files = d.files?.take(c.conv,str(s.as),s.files ?? []) ?? [];
    const meta = files.map(({id,name,size}) => ({id,name,size}));
    c.append({ t: 'post', id, ...(meta.length ? {files:meta} : {}), ...(thread ? { thread } : {}), by: { id: user, name }, text });
    const where = { conv: c.conv, thread: thread ?? id };
    // The agent reads who writes and from where, as that node says it: below the text, which the engine reads first.
    void d.engine
      .liveTurn(d.driver, c.conv, id, where.thread, keyFor(NODE_CHAT, undefined, undefined, `thread:${where.thread}`), project, `${text}\n\n(Written by ${name}, on the node ${from}.)`, files.length ? {refs:files.map(toRef),bearer:''} : undefined, { asker: user })
      .catch((e: unknown) => void d.driver.post(where, { kind: 'text', text: errText(e instanceof Error ? e : new Error(String(e))) }).catch(() => {}));
    return { id, thread: where.thread };
  }

  function press(c: Conversation, from: string, p: Record<string, unknown>, far: FarActor): void {
    const m = c.message(str(p.msg));
    const action = str(p.action);
    const value = str(p.value);
    if (!str(p.as) || !m || value.length > MAX_VALUE || !shows(m.view, action, value)) throw new Refused('not allowed', 'that button is not there any more');
    const user = farUser(str(p.as), from);
    const where = { conv: c.conv, ...(m.thread ? { thread: m.thread } : {}) };
    const ctx: NodeCtx = { ...where, user };
    void d.actions[action]!({ id: action, value, actor: { user, far }, where, msg: { conv: c.conv, id: m.id, ...(m.thread ? { thread: m.thread } : {}) }, canDialog: false, ctx }, d.driver).catch((e: unknown) => {
      log.error(`node-chat ${action}: ${e instanceof Error ? e.message : String(e)}`);
      captureError(e, { subsystem: 'node-chat' });
    });
  }

  /** A node's messages and clicks of the last minute: its people are its own word, so they share one count. */
  const recent = new Map<string, number[]>();
  function count(from: string): void {
    const t = now();
    const of = (recent.get(from) ?? []).filter((x) => t - x < 60_000);
    if (of.length >= PER_MINUTE) throw new Refused('not allowed', 'too many messages from this node: wait a minute');
    recent.set(from, [...of, t]);
  }
  /** The read that waits in a conversation: one, as its node asks one at a time; a newer one ends it. */
  const waiting = new Map<string, AbortController>();

  return async (ask, authority, proven, input, deadline) => {
    const key = d.keyOf(ask.from);
    const project = resolveBySlug(d.reg.current, ask.on.name);
    // A rule on the whole node opens every name, a project's or not: nothing is said of which exist.
    if (!key || !project || project.ensemble) throw new Refused('not allowed');
    const i = obj(input) ? input : {};
    const c = d.journals.conversation(servedConv(ask.from, key, project.slug));
    if (obj(i.file) && d.files && d.fileAccess?.(ask.from,project.slug)) {
      const v = i.file as unknown as FileAsk;
      if (v.op === 'info') return 'files-v1';
      if (v.op === 'put') return d.files.put(c.conv,v);
      if (v.op === 'get') {
        const m = c.message(str(v.msg));
        if (!m?.files?.some(f => f.id === v.id) || m.visibleTo) throw new Refused('not allowed');
        return d.files.read(c.conv,v.id,v.offset);
      }
    }
    if (obj(i.say) || obj(i.press)) count(ask.from);
    if (obj(i.say)) return say(c, project, ask.from, i.say);
    if (obj(i.press)) {
      // Whose the click is for a change: the person the ask's proof proves; with no provider, whom the node names.
      const org = ask.org ?? '';
      const provided = d.provider(org);
      const person = proven.signIn?.person ?? (provided ? undefined : str(i.press.as) || undefined);
      return press(c, ask.from, i.press, { node: ask.from, org, authority, ...(person ? { person } : {}), ...(provided && !proven.signIn ? { signIn: true as const } : {}) });
    }
    if (!obj(i.read) || !Number.isSafeInteger(i.read.after) || (i.read.after as number) < 0) throw malformed('the ask says nothing this node knows');
    const after = i.read.after as number;
    if (after > c.seq) return { lines: [], again: true } satisfies ReadAnswer;
    waiting.get(c.conv)?.abort();
    const mine = new AbortController();
    waiting.set(c.conv, mine);
    const lines = await linesAfter(c, after, Math.min(deadline ?? now(), now() + READ_MOST_MS) - READ_SPARE_MS, now, mine.signal);
    if (waiting.get(c.conv) === mine) waiting.delete(c.conv);
    // The rule may have been taken back while this one waited: nothing written since is given.
    if (!authority.check(ask, 'link').ok) throw new Refused('not allowed');
    // Keep sequence numbers intact without sending attachment names after access is removed.
    const permitted = !!d.files && d.fileAccess?.(ask.from, project.slug);
    return { lines: cut(lines).map(line => {
      if (permitted || line.t !== 'post' || !line.files) return line;
      const { files: _, ...rest } = line;
      return rest;
    }) } satisfies ReadAnswer;
  };
}
