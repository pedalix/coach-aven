// The rules' commands (OpenSpec `session-authority`, tasks 4.3–4.6; design D4, D8, D9): `allow`, `revoke` and `rules`,
// one grammar and one set of answers for the chat's router (`/aven allow …` on Slack, `/allow …` on Teams and the
// web, src/chat/core/commands.ts) and the command line's request to the running bot (`aven allow …`,
// src/rulescli.ts) — so the same text gets the same answer everywhere, a refusal included.
//
// THE AUTHORITY DECIDES, NOTHING HERE DOES. A command is parsed into an ask and handed to the node's authority
// (src/authority.ts): `allow` and `revoke` are its `change` of the rule's own thing, which checks, stamps, journals and
// records; `rules` is its `rulesText`, a `see` ask on the thing. So nothing here calls the kernel's check, and every ask
// a command makes leaves its one record line there. A text that is no rule asks nothing and leaves nothing.
//
// A chat person is `<surface>:[<tenant>/]<id>` (ruletable.ts personOf): a mention (`<@U0MIRA>`, the core's form of
// every driver's mention) becomes the person it names in the caller's own workspace, and the answer mentions them back
// where the platform renders it. The rule covers such a person only when they ask on this node — the answer says so.
// A mention carries no workspace (Slack's `<@U0EVE>` in a channel shared with a client workspace is Eve of THAT
// workspace, `slack:T0HARB/U0EVE`), so the answer that renders one also says how somebody of another one is written:
// the rule names exactly the person it shows, and fails closed for anybody else.
//
// A RULE'S TEXT IS SHOWN TO OTHER PEOPLE (`rules` lists a session's rules in its project's channel), so its names may
// carry no markup: no conversation key, platform id, e-mail or name has a backtick, a bracket, a parenthesis, `|`, a
// backslash or a control character, and a text that does is refused before anything is asked. Nor may its end lie
// past what a clock can show: a `for` of twenty digits would be kept, and then break every listing that reaches it.
//
// A REVOKE THAT TAKES AN `open` (task 4.5) ends the open tasks it took: the re-evaluation `/aven reload` runs in agent
// messaging (service.ts `reload`) is run with the rules' word on each open incoming task — a task whose sender the
// revoked rule covered, and whom no rule left in the table lets open a session with the task's agent, ends
// `canceled: not accepted`, its turn canceled and its sender told, exactly as a reload that drops the sender does.
// A task the revoked rule never covered is left to today's acceptance, whatever else the table would say of it. An
// endpoint person's groups are the endpoint's word when she sent the task (`InTask.groups`, which reload reads too):
// the node's authority has no word of its own on them yet (its `people` provider), so here a rule `mcp:group:<g>`
// covers her when `<g>` is one of them, compared case-insensitively — the one she was revoked by, and any left that
// still lets her in.
import { randomUUID } from 'node:crypto';
import type { Authority } from '../../authority.js';
import type { Messaging } from '../../messaging/service.js';
import { parseAddress, parseGroup, senderPerson } from '../../messaging/protocol.js';
import type { InTask } from '../../messaging/records.js';
import type { OrgChat } from '../../org/chat.js';
import type { Via } from '../../record.js';
import { covers, formatRule, formatWho, parseRule, parseThing, within, type Ask, type RuleText, type Thing, type Who } from '../../rules.js';
import { personOf, type JournalLine } from '../../ruletable.js';
import type { Store } from '../../state.js';
import type { ChatDriverName } from '../drivers.js';

export const RULES_VERBS = ['allow', 'revoke', 'rules'] as const;
export type RulesVerb = (typeof RULES_VERBS)[number];
export const isRulesVerb = (v: unknown): v is RulesVerb => (RULES_VERBS as readonly unknown[]).includes(v);

/** What each verb takes, after the command's own word. */
const USAGE: Record<RulesVerb, string> = {
  allow: 'allow <who> <verb> <what> [for <n>m|<n>h | until <time>]',
  revoke: 'revoke <who> <verb> <what>',
  rules: 'rules [<what>]',
};

/** The answer: what the asker reads, in the chat or on the terminal. `ok` is false for a refusal and a text that says nothing. */
export interface RulesAnswer {
  ok: boolean;
  text: string;
}

/** Agent messaging as a revoke uses it (task 4.5). `openTasksOf` builds it from the running service and the store. */
export interface OpenTasks {
  /** service.ts `reload`: the re-evaluation `/aven reload` runs, with the rules' word on each open incoming task. */
  reload(refused: (t: InTask) => boolean): string[];
  /** A task an agent of this node sent: the conversation it was asked from. */
  getOutTask(id: string): { key: string } | undefined;
}

/** The one line that wires a running node's agent messaging in. */
export const openTasksOf = (messaging: () => Pick<Messaging, 'reload'> | undefined, store: Pick<Store, 'getOutTask'>): OpenTasks => ({
  reload: (refused) => messaging()?.reload(refused) ?? [],
  getOutTask: (id) => store.getOutTask(id),
});

export interface RulesDeps {
  authority: Authority;
  /** The installation's time zone (AVEN_TZ): how `until HH:MM` is read and an end is shown, as `rules` shows it. */
  tz: string;
  /** How the commands are typed here, for the usage line: `/aven` in the chat, `aven` on the command line. */
  cmd: string;
  /** Agent messaging, where it runs: what a revoke of an `open` ends. */
  tasks?: OpenTasks;
  /** The authority's clock: a `for 2h` counts from the moment the node stamps. Tests pass theirs. */
  clock?: () => number;
  newId?: () => string;
  /** The chat's mention of a rule's person, where the platform renders one. */
  mention?: (person: string) => string | undefined;
}

/** Who asks: a person as the rules name one (`slack:U0OWEN`, the command line's `cli`); in a project's conversation, its project. */
export interface RulesAsker {
  person: string;
  project?: string;
}

// ── the grammar (pure) ───────────────────────────────────────────────────────────────────────────────────────

/** The core's mention form, as access.ts and operators.ts read it: `<@id>` or Slack's `<@id|name>`. */
const MENTION = /<@([^>|\s]+)(?:\|[^>]*)?>/g;

/** Every mention in a command's text becomes the person it names (`person(id)`, as ruletable.ts personOf spells one). */
export const withPeople = (text: string, person: (id: string) => string): string => text.replace(MENTION, (_m, id: string) => person(id));

/**
 * The chat's mention of a rule's person who is one person of the caller's own surface and workspace (`prefix`:
 * `slack:` at home, `slack:T0HARB/` in a client workspace): `<@U0MIRA>`, which every driver renders as the person.
 * None for a set (`slack:*`), a group or anybody else.
 */
export function mentionOf(person: string, prefix: string): string | undefined {
  if (!person.startsWith(prefix)) return undefined;
  const id = person.slice(prefix.length);
  // An id as the platforms spell one (`U0MIRA`, `29:1mira`): nothing a mention's markup could be built from.
  return /^[A-Za-z0-9:._-]+$/.test(id) && !id.startsWith('group:') ? `<@${id}>` : undefined;
}

const usage = (verb: RulesVerb, cmd: string): string => `Usage: \`${cmd} ${USAGE[verb]}\``;
const refused = (why: string): RulesAnswer => ({ ok: false, text: `Refused: ${why}.` });

/** What no name in a rule carries (see the header); whitespace only separates the words. */
const MARKUP = /[`<>[\]()|\\\u0000-\u0008\u000e-\u001f\u007f]/;
const markup = (text: string, verb: RulesVerb, cmd: string): { error: string } | undefined =>
  MARKUP.test(text) ? { error: `A rule's names carry no backtick, bracket, parenthesis, \`|\`, backslash or control character. ${usage(verb, cmd)}` } : undefined;
/** The latest end a clock shows in any time zone: ECMAScript's last moment, less a day for the zone's offset. */
const LAST_END = 8.64e15 - 86_400_000;

/** `allow` / `revoke`'s text as a rule, or the sentence that says why it is none. A revoke names a rule without its end. */
export function ruleOf(verb: 'allow' | 'revoke', text: string, now: number, tz: string, cmd: string): RuleText | { error: string } {
  const bad = markup(text, verb, cmd);
  if (bad) return bad;
  const r = parseRule(text, now, tz);
  if ('error' in r) return { error: `${r.error} ${usage(verb, cmd)}` };
  if (verb === 'revoke' && r.until !== undefined) return { error: `A revoke names a rule without its end. ${usage(verb, cmd)}` };
  if (r.until !== undefined && !(r.until <= LAST_END)) return { error: `The rule's end is too far: past what a clock can show. ${usage(verb, cmd)}` };
  return r;
}

/** `rules`' thing: the one named, else the project of the conversation it is typed in, else the node. */
export function rulesThing(text: string, project: string | undefined, cmd: string): Thing | { error: string } {
  const bad = markup(text, 'rules', cmd);
  if (bad) return bad;
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length > 1) return { error: `\`rules\` names one thing. ${usage('rules', cmd)}` };
  if (!words.length) return project ? { kind: 'project', name: project } : { kind: 'node', name: '' };
  const t = parseThing(words[0]!);
  return 'error' in t ? { error: `${t.error} ${usage('rules', cmd)}` } : t;
}

/** The answer to a change the node kept: the rule as kept, whom it covers, and the tasks a revoke ended. */
export function keptText(line: JournalLine, now: number, tz: string, o: { mention?: string; ended?: readonly string[] } = {}): string {
  if (line.op === 'revoke') {
    return (
      `Revoked: \`${formatRule(line.rule, now, tz)}\`. It stays out of the table — a rule derived from the configuration too, ` +
      'whatever its source says later — until an `allow` writes it back.' +
      (o.ended?.length ? `\nAgent messaging: ${o.ended.join('; ')}.` : '')
    );
  }
  const who = line.rule.who;
  const local = 'local' in who;
  return (
    `Kept: \`${formatRule(line.rule, now, tz)}\`${o.mention ? ` (${o.mention})` : ''}, allowed by ${line.rule.by || 'nobody'}.` +
    (local ? '\nA chat person is covered on this node only, never by an ask from another node that names them.' : '') +
    (local && o.mention ? `\nA mention is read in your own workspace: for somebody of another one, write \`${who.local.slice(0, who.local.indexOf(':'))}:<workspace>/<id>\`.` : '')
  );
}

// ── answering a command ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The ask a task's sender made to open a session with the task's agent, as it would reach this node now: an
 * endpoint person (`user:<e-mail>`) is `mcp:<e-mail>`; an agent of this node asks from the conversation its task
 * was sent from; another node's agent from its node, its conversation that node's to know (the task's id stands for
 * it: its project is what a rule for its sessions reads). None for an agent of this node whose asking conversation
 * is no longer known. Heard as over the link, which keeps the ask's node as given; `check` writes no record line.
 */
function senderAsk(t: InTask, node: string, tasks: OpenTasks): Ask | undefined {
  const on: Thing = { kind: 'project', name: t.slug };
  const email = senderPerson(t.from);
  if (email) return { id: t.id, from: node, person: `mcp:${email}`, act: 'open', on };
  const a = parseAddress(t.from);
  if (!a) return undefined;
  const key = a.installation === node ? tasks.getOutTask(t.id)?.key : t.id;
  return key === undefined ? undefined : { id: t.id, from: a.installation, session: { id: key, project: a.agent }, act: 'open', on };
}

const MCP_GROUP = 'mcp:group:';
/** The group of an `mcp:group:<g>` who, lower-cased; none for any other who. */
const mcpGroup = (w: Who): string | undefined => ('local' in w && w.local.startsWith(MCP_GROUP) ? w.local.slice(MCP_GROUP.length).toLowerCase() : undefined);

/** Task 4.5: a revoke that took an `open` ends the open tasks whose sender it covered and whom no rule left lets open. */
function endTasks(revoked: Pick<RuleText, 'who' | 'may' | 'on'>, now: number, deps: RulesDeps): string[] {
  const tasks = deps.tasks;
  if (revoked.may !== 'open' || !tasks) return [];
  const f = deps.authority.facts(now);
  const groupRules = deps.authority.table(now).filter((r) => r.may === 'open' && mcpGroup(r.who) !== undefined);
  return tasks.reload((t) => {
    const ask = senderAsk(t, f.node, tasks);
    if (!ask || !within(ask.on, revoked.on, f)) return false;
    // An endpoint person's groups as the endpoint named them on the task (see the header); an agent's task has none.
    const groups = new Set((ask.person ? (t.groups ?? []) : []).map(parseGroup).filter((g): g is string => g !== undefined));
    const inGroup = (w: Who): boolean => groups.has(mcpGroup(w) ?? '');
    if (!covers(revoked.who, ask, f) && !inGroup(revoked.who)) return false;
    return !deps.authority.check(ask, 'link').ok && !groupRules.some((r) => within(ask.on, r.on, f) && inGroup(r.who));
  });
}

/** `allow`, `revoke` or `rules` with the text after the verb, asked by `asker` (`via`: the chat or the command line). */
export function answerRules(verb: RulesVerb, text: string, asker: RulesAsker, via: Via, deps: RulesDeps): RulesAnswer {
  const { authority, tz, cmd } = deps;
  const now = (deps.clock ?? Date.now)();
  const id = (deps.newId ?? randomUUID)();
  // From this node: the authority hears a chat's or the command line's ask as this node's, whatever it says.
  const who = { id, from: authority.facts(now).node, person: asker.person, speaker: asker.person };
  if (verb === 'rules') {
    const on = rulesThing(text, asker.project, cmd);
    if ('error' in on) return { ok: false, text: on.error };
    const r = authority.rulesText(on, who, via);
    return r.ok ? { ok: true, text: r.text } : refused(r.why);
  }
  const rule = ruleOf(verb, text, now, tz, cmd);
  if ('error' in rule) return { ok: false, text: rule.error };
  // A change of the rule's own thing: whatever the command is typed in, it asks about nothing else.
  const done = authority.change({ ...who, act: 'change', on: rule.on, edit: verb === 'allow' ? { allow: rule } : { revoke: rule } }, via);
  if (!done.ok) return refused(done.why);
  const ended = done.line.op === 'revoke' ? endTasks(done.line.rule, now, deps) : [];
  const mention = done.line.op === 'allow' ? deps.mention?.(formatWho(done.line.rule.who)) : undefined;
  return { ok: true, text: keptText(done.line, now, tz, { ...(mention ? { mention } : {}), ended }) };
}

/** What the chat's router hands over when the rules are on (`RULES=1`): the node's authority and this router's surface. */
export interface RulesChat {
  authority: Authority;
  /** The surface this router serves, as the rules name its people (`slack:U0MIRA`). */
  surface: ChatDriverName;
  tasks?: OpenTasks;
  clock?: () => number;
  /** The organisations the node holds, for `/aven login` and `/aven logout` (src/org/chat.ts). */
  orgs?: OrgChat;
}

/** The chat's half: the caller and the mentions are people of this surface, in the caller's workspace (`tenant`, `home`). */
export function chatRules(
  verb: RulesVerb,
  text: string,
  caller: { user: string; tenant?: string; home?: string; project?: string },
  rules: RulesChat,
  o: { tz: string; cmd: string },
): RulesAnswer {
  const person = (id: string): string => personOf(rules.surface, caller.tenant, id, caller.home);
  const prefix = person('');
  return answerRules(verb, withPeople(text, person), { person: person(caller.user), ...(caller.project ? { project: caller.project } : {}) }, 'chat', {
    authority: rules.authority,
    tz: o.tz,
    cmd: o.cmd,
    ...(rules.tasks ? { tasks: rules.tasks } : {}),
    ...(rules.clock ? { clock: rules.clock } : {}),
    mention: (p) => mentionOf(p, prefix),
  });
}
