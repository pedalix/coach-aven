// Text for WhatsApp, pure (OpenSpec whatsapp-chat-driver). The core writes two dialects: the agent's GitHub markdown
// (answers, memory files) and Slack mrkdwn in its own short texts (`*bold*`, `:emoji:` shortcodes, `<url|label>`
// links). WhatsApp renders its own small set: `*bold*`, `_italic_`, `~strike~`, ``` ```mono``` ```, `` `code` ``,
// `> quote` and `- ` / `1. ` lists — no headings, tables or links with a label. This file turns both dialects into it,
// splits what is too long for one message, and cuts the short strings a button or a list row may hold.

import { CMD } from '../slack/blocks.js';
import { mrkdwnToTeams } from '../teams/format.js';

/** A text message's body holds 4096 characters (Cloud API); an interactive message's body 1024. */
export const MAX_TEXT = 4096;
export const MAX_BODY = 1024;

// Code spans and fences are left as written: everything below rewrites only the text between them.
const CODE = /(```[\s\S]*?```|`[^`\n]+`)/g;
const outsideCode = (s: string, f: (t: string) => string): string =>
  s
    .split(CODE)
    .map((part, i) => (i % 2 === 1 ? part : f(part)))
    .join('');

// Fences lose their language tag: WhatsApp shows ```js as part of the code.
const fences = (s: string): string => s.replace(/```[a-zA-Z0-9_+-]+\n/g, '```\n');

/**
 * GitHub markdown → WhatsApp. `**bold**`/`__bold__` → `*bold*`, a lone `*italic*` → `_italic_`, `~~x~~` → `~x~`,
 * a heading → its text in bold, `[label](url)` → `label (url)`, an image → its address, a table row stays as written
 * (pipes read fine in a monospace-less chat; a table is rare in an answer meant for a phone).
 */
export function markdownToWhatsApp(md: string): string {
  return fences(
    outsideCode(md, (t) =>
      t
        .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_m, alt: string, url: string) => (alt ? `${alt} (${url})` : url))
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => (label === url ? url : `${label} (${url})`))
        // A lone *x* (markdown italic) first, while bold is still doubled: it becomes _x_.
        .replace(/(^|[^*\w])\*(?!\*|\s)([^*\n]+?)\*(?!\*)/g, '$1_$2_')
        .replace(/\*\*([^*\n]+?)\*\*/g, '*$1*')
        .replace(/__([^_\n]+?)__/g, '*$1*')
        .replace(/~~([^~\n]+?)~~/g, '~$1~')
        .replace(/^#{1,6}\s+(.+?)\s*#*$/gm, '*$1*')
        .replace(/^(\s*)[*+]\s+/gm, '$1- ')
        .replace(/^\s*([-*_])(\s*\1){2,}\s*$/gm, '———'),
    ),
  );
}

/**
 * Slack mrkdwn → WhatsApp. Bold and italic are the same marks; links lose their angle brackets, shortcodes become the
 * characters (the Teams table, shared), and the router's `/aven verb` hints read `/verb`: on WhatsApp the verb follows
 * the slash, as the Home says.
 */
export function mrkdwnToWhatsApp(s: string): string {
  return (
    mrkdwnToTeams(s)
      // mrkdwnToTeams turned *bold* into **bold** and links into [label](url): back to WhatsApp's forms.
      .replace(/\*\*([^*\n]+?)\*\*/g, '*$1*')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => (label === url ? url : `${label} (${url})`))
      .replace(new RegExp('`' + CMD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+', 'g'), '`/')
  );
}

/** A person's id in text (`<@15550001111>`): the name the bot saw them write under, else the number with a `+`. */
export function mentionsToText(s: string, nameOf: (id: string) => string | undefined = () => undefined): string {
  return s.replace(/<@([^>|\s]+)(?:\|([^>]*))?>/g, (_m, id: string, label?: string) => `@${nameOf(id) ?? label ?? (/^\d+$/.test(id) ? `+${id}` : id)}`);
}

/**
 * Split at paragraph, then line, then hard boundaries; the parts concatenate to the input. A boundary in the first
 * quarter is not taken: it would leave a part of almost nothing (a lone newline the API refuses).
 */
export function splitText(text: string, max = MAX_TEXT): string[] {
  if (text.length <= max) return [text];
  const parts: string[] = [];
  let rest = text;
  const floor = Math.floor(max / 4);
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max);
    if (cut <= floor) cut = rest.lastIndexOf('\n', max);
    if (cut <= floor) cut = max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts;
}

/** At most `n` code points, an ellipsis marking the cut: a button title holds 20, a list row's 24, its description 72. */
export function clip(s: string, n: number): string {
  const cps = [...s.replace(/\s+/g, ' ').trim()];
  return cps.length <= n ? cps.join('') : `${cps.slice(0, n - 1).join('')}…`;
}
