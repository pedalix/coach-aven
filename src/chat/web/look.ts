// How the web chat draws who wrote a message (OpenSpec web-chat-driver, design D8 of web-messenger-layout): an avatar
// of the author's initials on one of a few tones, and whether a message continues the one above it — the same author
// within five minutes is drawn under one header, as a team messenger does. Pure: the page uses it at render, and
// app.js repeats the five-minute rule for a message the stream appends.

import type { Message } from './history.js';

/** The avatar tones app.css defines (`.avatar.t0` … `.t11`); the CSP allows no inline style, so a colour is a class. */
export const TONES = 12;
/** Two messages further apart than this start a new header. */
export const RUN_MS = 5 * 60_000;

export interface Avatar {
  initials: string;
  tone: number;
}

/** Up to two letters from a name ("Ann Lee" → "AL", "nine@corp.example" → "N"); the tone is stable per id. */
export function avatar(name: string, id: string): Avatar {
  const words = (name.includes('@') ? name.slice(0, name.indexOf('@')) : name).split(/[\s._-]+/).filter((w) => /\p{L}|\p{N}/u.test(w));
  const letter = (w: string) => [...w].find((c) => /\p{L}|\p{N}/u.test(c)) ?? '';
  const initials = (words.length > 1 ? letter(words[0]!) + letter(words[words.length - 1]!) : letter(words[0] ?? '')).toUpperCase() || '?';
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.codePointAt(0)!) >>> 0;
  return { initials, tone: hash % TONES };
}

/** Who a message is by, for grouping: a person's id, or the bot; a reply only one person sees is its own run. */
export const authorKey = (m: Pick<Message, 'by' | 'visibleTo'>): string => `${m.by?.id ?? ''}${m.visibleTo ? `/${m.visibleTo}` : ''}`;

/** Whether `next` is drawn without its own header, under `prev`: the same author, less than five minutes later. */
export function continues(prev: Pick<Message, 'by' | 'visibleTo' | 'at'> | undefined, next: Pick<Message, 'by' | 'visibleTo' | 'at'>): boolean {
  if (!prev || authorKey(prev) !== authorKey(next)) return false;
  const gap = Date.parse(next.at) - Date.parse(prev.at);
  return gap >= 0 && gap < RUN_MS;
}

/** What a thread is waiting for, for its line in the feed: the agent at work, a person's answer, or nothing after a failure. */
export type ThreadState = 'working' | 'asking' | 'failed';

/**
 * A thread's state from its messages (web-chat-driver "A thread's line says where it stands"): a status entry still
 * standing (or the background card) is a turn at work, an agent question not answered asks a person, the root's ❌
 * mark a turn that failed. Nothing when it is simply answered.
 */
export function threadState(messages: readonly Pick<Message, 'view' | 'marks' | 'thread'>[]): ThreadState | undefined {
  if (messages.some((m) => m.view?.kind === 'status' || m.view?.kind === 'background')) return 'working';
  if (messages.some((m) => m.view?.kind === 'question' && !m.view.done)) return 'asking';
  if (messages.some((m) => !m.thread && m.marks.includes('failed'))) return 'failed';
  return undefined;
}

/**
 * A room on Home (web-chat-driver "Home lists the organisation's projects"): its most recently active thread, and how
 * many of its threads are at work and wait for a person. `threads` as the room's page has them (the viewer's own view).
 */
export function roomDigest<T extends { summary: { lastAt: string }; state?: ThreadState }>(threads: readonly T[]): { latest?: T; working: number; asking: number } {
  let latest: T | undefined;
  for (const t of threads) if (!latest || t.summary.lastAt > latest.summary.lastAt) latest = t;
  return { ...(latest ? { latest } : {}), working: threads.filter((t) => t.state === 'working').length, asking: threads.filter((t) => t.state === 'asking').length };
}
