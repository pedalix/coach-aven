// A person named in a command's text. Pure: the form every driver hands a mention over in, what a verb answers
// when its text names nobody, and the one plain handle a Slack slash command can still resolve.

/** The core's mention form: `<@id>`, or Slack's `<@id|name>`; the Teams adapter rewrites `<at>…</at>` to it. */
export const MENTION_RE = /<@([^>|\s]+)(?:\|[^>]*)?>/;

/**
 * What a verb that needs a person answers when its text names none. A plain `@name` gets a sentence of its own:
 * Slack hands a slash command's text over as typed, so a person picked from its list arrives as a word nobody can
 * resolve, and "a real @-mention" reads as "you did it wrong" to somebody who did pick a person. The member ID
 * always works. `usage` is the command up to the person, `person` the placeholder its usage line shows.
 */
export function noMention(usage: string, person: string, typed: string): string {
  const plain = /(?:^|\s)(@[^\s<>@]+)/.exec(typed)?.[1];
  if (!plain) return `Usage: \`${usage} ${person}\` (a real @-mention).`;
  return (
    `\`${plain}\` reached me as plain text, not as a mention, so I cannot tell who that is. ` +
    `Name them by member ID: \`${usage} <@U…>\` (Slack: their profile → ⋮ → *Copy member ID*).`
  );
}

/**
 * The verbs whose text names a person (`operators add @person`, `users allow @user`): the only lines a typed handle
 * is resolved in. Anything else reaches its reader as typed — in a question to the agent or a routine's prompt a
 * handle is a word of the text (a git user, a name in a ticket), and as a mention it would also notify its owner
 * each time the bot quotes the line.
 */
const NAMES_A_PERSON = /^\s*(operators|users)(\s|$)/i;

/**
 * A Slack slash command's text with the typist's own handle as a mention, where the command names a person. The
 * payload carries `user_name` beside `user_id`, so this one handle resolves without a guess: `operators add @owen`,
 * typed by Owen, names Owen. Any other handle stays as typed — display names repeat and change, and matching them
 * would name the wrong person. Only a whole word: `@owen-notes` is not Owen.
 */
export function ownHandleAsMention(text: string, handle: string | undefined, id: string): string {
  if (!handle || !NAMES_A_PERSON.test(text)) return text;
  const word = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`(^|\\s)@${word}(?=\\s|$)`, 'gi'), `$1<@${id}>`);
}
