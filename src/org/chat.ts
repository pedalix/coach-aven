// Signing in to an organisation from a chat (OpenSpec `organisation-membership`, D9, D13; tasks 7.2, 9.3): `/aven login
// <org>` and `/aven logout <org>`, the same two verbs on Slack, on Teams and in the web chat (src/chat/core/commands.ts),
// and the one sentence that `/aven org …` gets there. No platform and no HTTP: a text goes in, sentences come out.
//
// THE SIGN-IN IS WHOEVER STARTED IT'S. It is kept under the chat person who typed the verb (`slack:U0SAM`), whatever
// account completes it: the node compares no addresses. So the first answer says that the address is theirs alone, and
// the second names the account they now hold. In the machine's own chat, which tells nobody apart (the web chat without
// an identity provider), it is the machine's, the same as one made at its command line.
//
// THE CODE COMES BACK THROUGH THE HUB'S PAGE, so a node on no hub has no way back for a chat: it says so. A sign-in
// that waits lives in this process for its ten minutes; after a restart nothing waits and nothing is kept.
//
// Only a node that holds an organisation has the verbs; on any other the text is a question to the agent, as it was. So
// is a longer text that only begins with one ("login page is broken"). `org …` joins, admits and leaves nothing in a
// chat: those are the node's operators', at its command line or with "Add organisation" in its web chat.
import { hasProvider } from './entry.js';
import { MACHINE, type Outcome } from './node.js';
import type { Context } from './orgs.js';
import { noProvider } from './proof.js';

/** The organisations as a chat uses them; the plane builds it (src/plane.ts), with `RULES=1` only. */
export interface OrgChat {
  /** This node's name. */
  node: string;
  /** The organisations the node holds, as last read. */
  contexts(): readonly Context[];
  /** The host of the hub whose page brings a sign-in back; undefined where the node is on no hub. */
  hub?: string;
  /** Whom a sign-in of this chat person is kept for: the machine's user in the machine's own chat (D13), else the person. */
  keptFor(person: string): string;
  /** One sign-in: `open` gets the address for the person, the promise settles when it completed, failed or ran out. */
  signIn(org: string, forWho: string, open: (url: URL) => void): Promise<Outcome>;
  signOut(org: string, forWho: string): { ok: true; people: string[] } | { ok: false; why: string };
  /** The accounts signed in under `forWho` with a sign-in in force: one at most for a chat person, any number for the machine. */
  signedIn(ctx: Context, forWho: string): { person: string; until: number }[];
}

/**
 * Whether a chat names an organisation the node holds (`organisation` "Off unless the node holds an organisation"): one
 * with no other member and no provider — the own organisation of a node nobody else was admitted to — is named neither
 * on a Home tab nor by `login`, which would offer a sign-in nobody can make and a node nobody else reaches.
 */
export const namedInChat = (c: Pick<Context, 'entry' | 'alone'>): boolean => hasProvider(c.entry) || !c.alone;
/** The organisations a chat names. */
const named = (d: Pick<OrgChat, 'contexts'>): Context[] => d.contexts().filter(namedInChat);

/** What only the node's operators do, and where: the verbs of `aven org`, with a web chat's button for the first four. */
const IN_THE_WEB_CHAT = ['create', 'admit', 'join', 'remove'];
const COMMAND_LINE_ONLY = ['leave', 'provider'];

export type OrgVerb = { verb: 'login' | 'logout'; org?: string } | { verb: 'org'; act?: string };

/** The organisations' verb a chat command is, or undefined: then it is a question to the agent, as it always was. */
export function orgVerb(text: string, holds: boolean): OrgVerb | undefined {
  const [first = '', second, ...rest] = text.trim().split(/\s+/);
  const verb = first.toLowerCase();
  if (verb === 'org') {
    const act = second?.toLowerCase();
    if (act === undefined) return { verb };
    return [...IN_THE_WEB_CHAT, ...COMMAND_LINE_ONLY].includes(act) ? { verb, act } : undefined;
  }
  if (!holds || (verb !== 'login' && verb !== 'logout') || rest.length > 0) return undefined;
  return { verb, ...(second === undefined ? {} : { org: second.toLowerCase() }) };
}

// A name somebody typed is shown as code, and nothing in it may close that: an organisation's name has no such character.
const code = (s: string): string => `\`${s.replace(/[`\s]/g, '').slice(0, 64)}\``;

/** A moment as the chat shows one, in the installation's time zone. */
export const whenText = (ms: number, tz: string): string =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);

/** Where an operator does what no chat but the node's own web chat does. */
export function operatorsPlace(node: string, act = 'join'): string {
  const line = `at its command line (\`aven org ${act}\`)`;
  return COMMAND_LINE_ONLY.includes(act)
    ? `One of the operators of \`${node}\` does that, ${line}.`
    : `One of the operators of \`${node}\` does that, ${line} or in its web chat (“Add organisation” in the navigation).`;
}

export const notHeld = (node: string, org: string): string => `${code(node)} does not hold an organisation ${code(org)}, so nobody signs in there. ${operatorsPlace(node)}`;
/** A node on no hub has no way back for a chat. Its command line has one, which counts in the machine's own chat only. */
export const noHub = (node: string, org: string, own: boolean): string =>
  `A sign-in from a chat comes back through a hub's page, and \`${node}\` is on no hub.${own ? ` \`aven login ${org}\` at its command line works without one, and counts in this chat too.` : ' One of its operators puts it on one first.'}`;

/** Why the machine's own chat acts for nobody of an organisation (D13): it tells nobody apart, and several are signed in. */
export const severalText = (org: string, people: readonly string[], cmd: string): string =>
  `${people.length} accounts are signed in to \`${org}\` on this machine (${people.map((p) => `\`${p}\``).join(', ')}), and this chat cannot tell which of them you are: it acts for none of them. \`${cmd} logout ${org}\` signs them all out; then sign in once.`;

/** Who the person is in the organisation now, or why nobody. */
export function whoText(org: string, people: readonly { person: string; until: number }[], o: { tz: string; cmd: string }): string {
  if (people.length > 1) return severalText(org, people.map((p) => p.person), o.cmd);
  const p = people[0];
  return p ? `You are \`${p.person}\` in \`${org}\` on this node, until ${whenText(p.until, o.tz)}.` : `You are not signed in to \`${org}\`.`;
}

/**
 * `login` without a name: the organisations there are, and who the person is in each. Somebody of another workspace than
 * the node's own (`slack:T0HARB/U0EVE`) signs in by the name they know: they are not told whose else the node holds.
 */
function listText(d: OrgChat, person: string, forWho: string, o: { tz: string; cmd: string }): string {
  if (person.includes('/')) return `Name the organisation: \`${o.cmd} login <organisation>\` signs you in, \`${o.cmd} logout <organisation>\` out.`;
  const rows = named(d).map((c) => `• \`${c.name}\`: ${hasProvider(c.entry) ? whoText(c.name, d.signedIn(c, forWho), o) : 'it names no identity provider, so nobody signs in there.'}`);
  return [`\`${d.node}\` holds:`, ...rows, `\`${o.cmd} login <organisation>\` signs you in, \`${o.cmd} logout <organisation>\` out.`].join('\n');
}

/** The address, with what its reader has to know: it works once, and whoever completes it signs in as them. */
export const addressText = (org: string, url: URL, d: Pick<OrgChat, 'node' | 'hub'>): string =>
  `<${url.toString()}|Sign in to ${org} at ${url.host}>: the address works once, for ten minutes. It is yours alone: whoever completes it gives you their account in \`${org}\` on \`${d.node}\`. ` +
  `Your browser comes back to ${d.hub}, which asks before it hands the sign-in to \`${d.node}\`. I tell you here when it is done.`;

/** How a sign-in ended, for whoever waits for it. */
export function outcomeText(r: Outcome, org: string, people: readonly { person: string; until: number }[], o: { tz: string; cmd: string }): string {
  if (!r.ok) return `:x: ${r.why} \`${o.cmd} login ${org}\` starts a new one.`;
  const who = people.length > 1 ? severalText(org, people.map((p) => p.person), o.cmd) : `You are \`${r.person}\` in \`${org}\` on this node, until ${whenText(r.until, o.tz)}${r.note ? '' : '; the node renews it while your account is in order'}.`;
  return [`:white_check_mark: ${who}`, ...(r.note ? [r.note] : []), `\`${o.cmd} logout ${org}\` ends it.`].join(' ');
}

/** Why nobody signs in to `org` from a chat here, in one sentence; undefined where somebody can. */
export function standsAgainst(org: string, forWho: string, d: OrgChat): string | undefined {
  const ctx = named(d).find((c) => c.name === org);
  if (!ctx) return notHeld(d.node, org);
  if (!hasProvider(ctx.entry)) return noProvider(org);
  return d.hub ? undefined : noHub(d.node, org, forWho === MACHINE);
}

/** Signing in, in order: what stands against it, else the address, then how it ended (`replace`: the address is dead by then). */
async function login(org: string, forWho: string, d: OrgChat, say: (text: string, replace?: boolean) => Promise<void>, o: { tz: string; cmd: string }): Promise<void> {
  const no = standsAgainst(org, forWho, d);
  if (no) return say(no);
  let shown: Promise<void> | undefined;
  const r = await d.signIn(org, forWho, (url) => {
    shown = say(addressText(org, url, d));
    shown.catch(() => {}); // its failure is told below, where it is awaited
  });
  await shown;
  // The newest context: ten minutes may have passed, and the node may have left the organisation.
  const ctx = d.contexts().find((c) => c.name === org);
  await say(outcomeText(r, org, ctx ? d.signedIn(ctx, forWho) : [], o), shown !== undefined);
}

function logout(org: string, forWho: string, d: OrgChat): string {
  if (!named(d).some((c) => c.name === org)) return notHeld(d.node, org);
  const r = d.signOut(org, forWho);
  if (!r.ok) return `:x: ${r.why}`;
  if (!r.people.length) return `You were not signed in to \`${org}\`.`;
  return `Signed out of \`${org}\`: ${r.people.map((p) => `\`${p}\``).join(', ')}. The node stays in it.`;
}

/**
 * Answer a chat's `login`, `logout` or `org`, to the person alone. False when the text is none of them here: the
 * router goes on, and it is a question to the agent.
 */
export async function orgCommand(text: string, person: string, d: OrgChat, say: (text: string, replace?: boolean) => Promise<void>, o: { tz: string; cmd: string }): Promise<boolean> {
  const v = orgVerb(text, named(d).length > 0);
  if (!v) return false;
  const forWho = d.keptFor(person);
  if (v.verb === 'org') await say(operatorsPlace(d.node, v.act));
  else if (v.org === undefined) await say(listText(d, person, forWho, o));
  else if (v.verb === 'login') await login(v.org, forWho, d, say, o);
  else await say(logout(v.org, forWho, d));
  return true;
}
