// WhatsApp chats and the projects they are bound to, pure (OpenSpec whatsapp-chat-driver). A project lists the chats
// it serves in `whatsapp`: a person's number (digits, country code first) is that person's 1:1 chat with the bot, a
// group's id (`<digits>-<digits>@g.us` or `<digits>@g.us`) is that group. A chat is bound to one project at most.
// Who may write is read from the same lists: the numbers they name, and the operators — nobody else reaches the core.
//
// Conversation ids on this surface are WhatsApp jids: `<number>@s.whatsapp.net` for a person (the phone-number form,
// even when WhatsApp delivered the chat under its hidden `@lid` id), the group's own id for a group.

import type { ProjectConfig } from '../../projects.js';

const GROUP = /^\d+(-\d+)?@g\.us$/;
const NUMBER = /^\d{6,15}$/;

export const isGroupJid = (jid: string): boolean => GROUP.test(jid);
/** A person's chat id for a number. */
export const directJid = (number: string): string => `${number}@s.whatsapp.net`;
/** The number of a phone-number jid (`15550001111:12@s.whatsapp.net` → `15550001111`); undefined for any other jid. */
export function numberOf(jid: string | undefined | null): string | undefined {
  const m = /^(\d+)(?::\d+)?@s\.whatsapp\.net$/.exec(jid ?? '');
  return m?.[1];
}

/** What is wrong with one entry of a project's `whatsapp` list, or undefined. */
export function chatEntryError(entry: unknown): string | undefined {
  if (typeof entry !== 'string') return `${JSON.stringify(entry)} is not a string`;
  if (NUMBER.test(entry) || GROUP.test(entry)) return undefined;
  return `${JSON.stringify(entry)} is neither a number (digits only, country code first) nor a group id (…@g.us)`;
}

/** The chat id an entry stands for: a group's id as written, a number as its person's chat. */
export const chatOfEntry = (entry: string): string => (GROUP.test(entry) ? entry : directJid(entry));

/** Every bound chat → its project; the registry's load refuses a chat bound twice (`bindingErrors`). */
export function chatBindings(projects: readonly Pick<ProjectConfig, 'slug' | 'whatsapp'>[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of projects) for (const e of p.whatsapp ?? []) if (!m.has(chatOfEntry(e))) m.set(chatOfEntry(e), p.slug);
  return m;
}

/** The registry-wide check: one project per chat. */
export function bindingErrors(projects: readonly Pick<ProjectConfig, 'slug' | 'whatsapp'>[]): string[] {
  const seen = new Map<string, string>();
  const errors: string[] = [];
  for (const p of projects) {
    for (const e of p.whatsapp ?? []) {
      const chat = chatOfEntry(e);
      const other = seen.get(chat);
      if (other && other !== p.slug) errors.push(`WhatsApp chat ${e} is bound to both "${other}" and "${p.slug}"`);
      else seen.set(chat, p.slug);
    }
  }
  return errors;
}

/** The people the surface knows: every number a project names, and the operators. */
export function knownNumbers(projects: readonly Pick<ProjectConfig, 'whatsapp'>[], operators: readonly string[]): Set<string> {
  return new Set([...projects.flatMap((p) => (p.whatsapp ?? []).filter((e) => NUMBER.test(e))), ...operators]);
}
