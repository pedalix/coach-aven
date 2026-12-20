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
