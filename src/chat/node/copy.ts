// The asking node's half of a conversation with another node's agent (OpenSpec node-chat, design D2 to D4): a copy of
// the journal the project's node keeps (serve.ts), and what goes to that node.
//
// The copy IS the journal: the same lines under the same numbers, so what to ask for next is how many there are, after
// a restart of either node as before it. It is read by one ask at a time per project, which the other node answers as
// soon as it has something; and only while somebody has the room open, for a minute after somebody wrote or pressed a
// button there (its turn may take a moment to show), or while a message here is unfinished (a turn runs, a question is
// open). Otherwise nothing is asked of anybody.

import type { FileAsk } from './files.js';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { log } from '../../log.js';
import type { NodeLink, Sent } from '../../messaging/nodelink.js';
import { formatNodeThing } from '../../messaging/protocol.js';
import { captureError } from '../../sentry.js';
import type { Mark } from '../driver.js';
import { Journals, type Conversation, type Message, type Stored } from '../journal.js';
import { farConv, nodeFolder, parseFar, type FarRoom } from './keys.js';
import { READ_SPARE_MS, type NodeChatInput, type ReadAnswer, type Said, type Speaker } from './serve.js';

/** How long the other node may take over a message or a button, and how long it may keep a read waiting. */
const SAY_MS = 30_000;
const READ_MS = 60_000;
/** The same for the first read after a failure: it waits for no news, so that the page soon says the other node is back. */
const BACK_MS = READ_SPARE_MS + 1_000;
/** How soon a node that is away is asked again, by a read somebody waits for. Offline it costs nothing: nothing is sent. */
export const RETRY_MS = 15_000;
/** How often a waiting read looks whether the other node is still there: one that went away answers nothing, and after a restart it knows of no ask. */
const LOOK_MS = 2_000;
/** How long a room is read after somebody wrote or pressed a button there, whatever it shows. */
const TAIL_MS = 60_000;
/** How long a message that was taken is waited for in the copy before its thread is shown without it. */
const ARRIVES_MS = 5_000;
/** Between two reads, after one that brought something: at least this, and longer the more it brought. What the other node writes is drawn here, so it does not set the pace. */
const BREATH_MS = 250;
const CHARS_PER_MS = 100;
/** A copy grows no further than this; a project in daily use writes a few megabytes a month. */
export const MAX_COPY = 50_000_000;
/** An unfinished message older than this is waited for no more: its turn or question ended with no word of it. */
const UNFINISHED_MS = 24 * 60 * 60_000;

/** Who asks: the person as the node's rules name them, for the ask itself and as the other node shows them. */
export interface FarSpeaker {
  person: string;
  name?: string;
}

export interface CopyDeps {
  dir: string;
  send: NodeLink['send'];
  /** The signing key of a member node, as this node counts it. */
  keyOf(node: string): string | undefined;
  /** The nodes the hub shows online now. */
  online(): readonly string[];
  now?: () => number;
  retryMs?: number;
  tailMs?: number;
  maxCopy?: number;
}

interface Reader {
  room: FarRoom;
  c: Conversation;
  watchers: number;
  /** Whose ask a read is: whoever opened the room or wrote last. */
  person?: string;
  /** Until when it is read after somebody's message or click, whoever looks. */
  until: number;
  running: boolean;
  /** The other node said no: not asked again until somebody opens the room or writes. */
  closed: boolean;
  /** Why nothing comes, in words; none while it does. */
  why?: string;
  wake?: () => void;
}

const foldersIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((f) => f.isDirectory()).map((f) => f.name) : []);
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const PLAIN_ID = /^[A-Za-z0-9._-]{1,128}$/;

/** A message something is still to come for: the bot's that goes on, or a person's that is still being worked on (after a restart there, the status is gone and only the mark says so). */
const unfinished = (m: Message, now: number): boolean =>
  (m.view?.kind === 'status' || m.view?.kind === 'background' || (m.view?.kind === 'question' && !m.view.done) || m.marks.includes('working')) &&
  Math.abs(now - (Date.parse(m.updatedAt) || 0)) < UNFINISHED_MS; // the clock is the other node's: a time far ahead is no reason to read for ever

const MARKS: ReadonlySet<unknown> = new Set<Mark>(['working', 'done', 'failed', 'note']);
const optional = (x: unknown, type: 'string' | 'object'): boolean => x === undefined || (type === 'string' ? typeof x === 'string' : obj(x));

/**
 * A line as it is kept. What this release cannot read, a newer release's or a broken one, keeps its number and nothing
 * else, so the numbers stay the other node's; a view this release does not know is kept and drawn as best it can be
 * (web/pages.ts). Everything outside a view is checked here, because the pages draw it as their own.
 */
function readable(x: unknown, now: number): Stored | undefined {
  if (!obj(x) || !Number.isSafeInteger(x.seq)) return undefined;
  const fine =
    typeof x.t === 'string' && typeof x.id === 'string' && PLAIN_ID.test(x.id) && typeof x.at === 'string' && !Number.isNaN(Date.parse(x.at)) &&
    (x.thread === undefined || (typeof x.thread === 'string' && PLAIN_ID.test(x.thread))) && optional(x.text, 'string') && optional(x.visibleTo, 'string') &&
    (x.files === undefined || (Array.isArray(x.files) && x.files.every(f => obj(f) && typeof f.id === 'string' && typeof f.name === 'string' && Number.isSafeInteger(f.size)))) &&
    (x.by === undefined || (obj(x.by) && typeof x.by.id === 'string' && optional(x.by.name, 'string'))) && optional(x.view, 'object') && optional(x.priv, 'object') &&
    (x.t !== 'mark' || (MARKS.has(x.mark) && (x.op === 'add' || x.op === 'remove'))) && (x.t !== 'tally' || (Number.isSafeInteger(x.good) && Number.isSafeInteger(x.bad)));
  return (fine ? x : { t: 'unknown', id: '', at: new Date(now).toISOString(), seq: x.seq }) as unknown as Stored;
}

/** What an ask that did not go through means to whoever waits for it: the sentence, as plain text, and whether asking again helps. */
export function whyNot(s: Exclude<Sent, { ok: true }>, room: FarRoom, before: boolean): { why: string; closed: boolean } {
  const { node, slug, org } = room;
  const said = (words: string): string => words.replaceAll('`', '').replace(/\.$/, '');
  if ('rejected' in s) return { why: `The hub did not pass it on to ${node}: ${said(s.rejected)}.`, closed: false };
  if ('here' in s) return { why: `${slug} is a project of this node.`, closed: true };
  if ('unsent' in s) return s.unsent === 'no answer' ? { why: `${node} is offline.`, closed: false } : { why: `Nothing can be asked of ${node}: ${said(s.why)}.`, closed: true };
  if (s.ended === 'no answer') return { why: `${node} did not answer.`, closed: false };
  if (s.ended === 'not a member') return { why: `${node} does not count this node as one of ${org}.`, closed: true };
  if ('why' in s && s.why) return { why: `${node} refused: ${said(s.why)}.`, closed: true };
  return { why: `${node} ${before ? 'no longer opens' : 'does not open'} ${slug} to this node.`, closed: true };
}

export interface Copies {
  /** The room's conversation as this node calls it; none for a node whose key is not known here. */
  convOf(room: FarRoom): string | undefined;
  /** The copy; empty before anything was read. */
  conversation(conv: string): Conversation;
  /** The rooms of an organisation that hold a conversation here, of nodes this node counts now. */
  kept(org: string): FarRoom[];
  /** Why nothing comes from there at the moment. */
  why(conv: string): string | undefined;
  onWhy(conv: string, fn: (why: string | undefined) => void): () => void;
  /** Somebody opened the room: it is read until they leave. */
  watch(conv: string, person: string): () => void;
  /** Taken by the other node (and, normally, in the copy by now), or why not. */
  file(conv:string, person:string, file:FileAsk):Promise<unknown>;
  say(conv: string, who: FarSpeaker, text: string, thread?: string, files?:string[]): Promise<Said | { why: string }>;
  press(conv: string, who: FarSpeaker, b: { msg: string; action: string; value: string }): Promise<{ ok: true } | { why: string }>;
  /** At start: go on reading what was unfinished when this node stopped. */
  resume(): void;
  stop(): void;
}

export function createCopies(d: CopyDeps): Copies {
  const now = d.now ?? Date.now;
  const retryMs = d.retryMs ?? RETRY_MS;
  const tailMs = d.tailMs ?? TAIL_MS;
  const maxCopy = d.maxCopy ?? MAX_COPY;
  const journals = new Journals('far', d.dir, (conv) => {
    const r = parseFar(conv);
    return r && [r.org, r.folder, `${r.slug}.jsonl`];
  });
  const readers = new Map<string, Reader>();
  const told = new Map<string, Set<(why: string | undefined) => void>>();
  let stopped = false;

  function reader(conv: string): Reader {
    const cur = readers.get(conv);
    if (cur) return cur;
    const p = parseFar(conv);
    if (!p) throw new Error(`no conversation with another node: ${conv}`);
    const r: Reader = { room: { org: p.org, node: p.node, slug: p.slug }, c: journals.conversation(conv), watchers: 0, until: 0, running: false, closed: false };
    readers.set(conv, r);
    return r;
  }
  function say(r: Reader, why: string | undefined): void {
    if (r.why === why) return;
    r.why = why;
    for (const fn of told.get(r.c.conv) ?? []) fn(why);
  }
  const ask = (r: Reader, person: string | undefined, input: NodeChatInput, ms: number): Promise<Sent> =>
    d.send(r.room.node, { act: 'open', on: formatNodeThing({ kind: 'project', node: r.room.node, name: r.room.slug }), input, deadline: now() + ms }, { org: r.room.org, ...(person ? { person } : {}) });
  /** A read: its answer, or that the other node went away meanwhile. Nothing is lost by not waiting: the next one asks for the same lines. */
  async function read(r: Reader): Promise<Sent> {
    let look: NodeJS.Timeout | undefined;
    const gone = new Promise<Sent>((resolve) => {
      look = setInterval(() => void (!d.online().includes(r.room.node) && resolve({ unsent: 'no answer', why: 'offline' })), Math.min(LOOK_MS, retryMs));
      look.unref?.();
    });
    return Promise.race([ask(r, r.person, { read: { after: r.c.seq } }, r.why ? BACK_MS : READ_MS), gone]).finally(() => clearInterval(look));
  }
  const pause = (r: Reader, ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(() => r.wake!(), ms);
      t.unref?.();
      r.wake = () => {
        clearTimeout(t);
        delete r.wake;
        resolve();
      };
    });
  const wanted = (r: Reader): boolean =>
    !stopped && !r.closed && (r.watchers > 0 || now() < r.until || r.c.all().some((m) => unfinished(m, now())));

  /** Keep what a read brought; whether it moved the copy. */
  function keep(r: Reader, result: unknown): boolean {
    const a = (obj(result) ? result : {}) as Partial<ReadAnswer>;
    const before = r.c.seq;
    if (a.again === true) {
      if (before) r.c.clear();
      return before > 0;
    }
    for (const x of Array.isArray(a.lines) ? a.lines : []) {
      const ev = readable(x, now());
      if (ev) r.c.take(ev);
    }
    return r.c.seq > before;
  }

  async function run(r: Reader): Promise<void> {
    if (r.running) return void r.wake?.();
    r.running = true;
    try {
      while (wanted(r)) {
        if (r.c.size > maxCopy) {
          r.closed = true;
          say(r, `The conversation with ${r.room.slug} has outgrown what this node keeps of it: nothing more is read.`);
          return;
        }
        const at = now();
        const before = r.c.size;
        const s = await read(r);
        if (stopped) return;
        if ('ok' in s) {
          say(r, undefined);
          // An answer that brought nothing comes when its wait is over; one that comes at once would be asked for in a loop.
          if (keep(r, s.result)) await pause(r, Math.max(BREATH_MS, (r.c.size - before) / CHARS_PER_MS));
          else if (now() - at < 1000) await pause(r, 1000);
          continue;
        }
        const f = whyNot(s, r.room, r.c.seq > 0);
        r.closed = f.closed;
        say(r, f.why);
        if (!f.closed) await pause(r, retryMs);
      }
    } catch (e) {
      // Not the other node's word: this one could not keep or show what came (a full disk, a defect here). Asked again when somebody opens the room.
      log.error(`node-chat: the copy of ${r.c.conv}: ${e instanceof Error ? e.message : String(e)}`);
      captureError(e, { subsystem: 'node-chat' });
      r.closed = true;
      say(r, `What ${r.room.node} answered could not be kept here.`);
    } finally {
      r.running = false;
    }
  }
  /** Somebody wants something of the other node now: a refusal of before is no answer to them. */
  function again(r: Reader, person: string): void {
    r.person = person;
    r.closed = false;
    void run(r);
  }
  const arrived = (r: Reader, id: string): Promise<void> =>
    new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(t);
        off();
        resolve();
      };
      const t = setTimeout(done, ARRIVES_MS);
      const off = r.c.subscribe(() => void (r.c.message(id) && done()));
      if (r.c.message(id)) done();
    });
  const speaker = (w: FarSpeaker): Speaker => ({ as: w.person, ...(w.name ? { name: w.name } : {}) });

  return {
    convOf(room) {
      const key = d.keyOf(room.node);
      const conv = key === undefined ? undefined : farConv(room, key);
      return conv && parseFar(conv) ? conv : undefined;
    },
    conversation: (conv) => reader(conv).c,
    kept(org) {
      const dir = join(d.dir, org);
      return foldersIn(dir).flatMap((folder) => {
        const node = folder.replace(/\.[0-9a-f]{16}$/, '');
        const key = d.keyOf(node);
        if (key === undefined || nodeFolder(node, key) !== folder) return [];
        return readdirSync(join(dir, folder)).filter((f) => f.endsWith('.jsonl')).map((f) => ({ org, node, slug: f.slice(0, -'.jsonl'.length) }));
      });
    },
    why: (conv) => readers.get(conv)?.why,
    onWhy(conv, fn) {
      const set = told.get(conv) ?? new Set();
      set.add(fn);
      told.set(conv, set);
      return () => void set.delete(fn);
    },
    watch(conv, person) {
      const r = reader(conv);
      r.watchers++;
      again(r, person);
      return () => void r.watchers--;
    },
    async file(conv,person,file) {
      const s = await ask(reader(conv),person,{file},SAY_MS);
      return 'ok' in s ? s.result : undefined;
    },
    async say(conv, who, text, thread, files) {
      const r = reader(conv);
      const s = await ask(r, who.person, { say: { ...speaker(who), text, ...(files?.length ? {files} : {}), ...(thread ? { thread } : {}) } }, SAY_MS);
      if (!('ok' in s)) {
        if ('ended' in s && s.ended === 'no answer') return { why: `${r.room.node} did not answer in time. Your message may have arrived: look into the room before you send it again.` };
        const { why } = whyNot(s, r.room, r.c.seq > 0);
        return { why: `${why} Nothing was sent.` };
      }
      const said = s.result as Said;
      if (!obj(s.result) || typeof said.id !== 'string' || typeof said.thread !== 'string') return { why: `${r.room.node} answered in words this release does not know. Look into the room before you send it again.` };
      r.until = now() + tailMs;
      again(r, who.person);
      await arrived(r, said.id);
      return said;
    },
    async press(conv, who, b) {
      const r = reader(conv);
      const s = await ask(r, who.person, { press: { ...speaker(who), ...b } }, SAY_MS);
      if (!('ok' in s)) return { why: whyNot(s, r.room, true).why };
      r.until = now() + tailMs;
      again(r, who.person);
      return { ok: true };
    },
    resume() {
      for (const org of foldersIn(d.dir)) for (const room of this.kept(org)) void run(reader(this.convOf(room)!));
    },
    stop() {
      stopped = true;
      for (const r of readers.values()) r.wake?.();
    },
  };
}
