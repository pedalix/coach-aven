// The organisations in the node's own web chat (OpenSpec `organisation-membership`, D14; tasks 9.2, 10.9 to 10.11): what
// "Add organisation", "Nodes" and "Sign in" in its navigation do, step by step, with no HTTP and no HTML in it. The
// server (src/chat/web/server.ts) hands a step in with who takes it and renders the dialog that comes out
// (src/chat/web/webviews.ts). Every act is the command line's own function of `orgs.ts`, so the same is refused in the
// same words in both places.
//
// WHO MAY. Adding, creating, admitting and removing are the node's operators': the web chat's named ones (WEB_OPERATORS;
// under `link` the one local person), asked at every step, whatever the navigation showed. Signing in is anybody's who
// may use the chat, for themselves. Nothing here exists without `RULES=1`: the server is given no such part then.
//
// A step keeps nothing between two requests but the sign-ins that wait: a join is read and checked again when it is
// confirmed, against the files as they are then.
import { log as defaultLog } from '../log.js';
import { codeOf, type NodeCode } from './admission.js';
import { outcomeText, standsAgainst, whoText, type OrgChat } from './chat.js';
import { hasProvider } from './entry.js';
import type { Outcome } from './node.js';
import { ownerOf } from './owner.js';
import { localOwner } from './ownerlogin.js';
import type { WebConfig } from '../config.js';
import { admit, create, entryRows, join, offered, orgKeyPath, orgsPath, orgStatus, remove, type NodeDeps } from './orgs.js';

/** What the person sees next. `why`: what stood against the step just taken, or what came of it, over the same form. */
export type OrgDialog =
  /** Paste an admission beside this node's code, or create an organisation. */
  | { kind: 'add'; node: string; code: string; why?: string }
  /** An admission's entry and the organisation's id, to compare and confirm. */
  | { kind: 'confirm'; node: string; org: string; admission: string; rows: [label: string, value: string][] }
  /** Where the organisation's key is kept: its nodes, to admit and remove. */
  | { kind: 'nodes'; node: string; org: string; id: string; nodes: { name: string; key: string; own: boolean; owner?: string }[]; localOnly?: true; binding?: {person:string;key:string;stamp:string;confirmed:boolean;entry:number}; why?: string }
  /** The admission to copy. */
  | { kind: 'admitted'; org: string; id: string; node: NodeCode; token: string; again: boolean }
  /** The provider's address, for this person alone; the chat looks again when they come back to its page. */
  | { kind: 'signIn'; org: string; node: string; hub: string; url: string; why?: string }
  /** The last word of it, in the chat's markup. `changed`: the page is drawn again once they read it. */
  | { kind: 'said'; title: string; text: string; changed?: true };

export const ORG_STEPS = ['add', 'join', 'confirm', 'create', 'nodes', 'connect-owner', 'disconnect-owner', 'admit', 'remove', 'signin', 'signedin'] as const;
export type OrgStep = (typeof ORG_STEPS)[number];
const OPERATORS: readonly OrgStep[] = ['add', 'join', 'confirm', 'create', 'nodes', 'connect-owner', 'disconnect-owner', 'admit', 'remove'];

/** What the navigation draws of the organisations for one viewer. */
export interface OrgNav {
  /** This node's name: the heading of the projects of its own. */
  node: string;
  /** By name. `signIn`: this viewer can sign in there and has not; `nodes`: the key is kept here and they are an operator. */
  held: { name: string; signIn: boolean; nodes: boolean; own?: true }[];
  /** "Add organisation", for an operator. */
  add: boolean;
}

/** The organisations' part of the web chat, for `createWebServer`. */
export interface OrgWeb {
  nav(user: string): OrgNav;
  /** One step by this person; a sentence where they may not take it. */
  step(step: string, values: Readonly<Record<string, unknown>>, user: string): Promise<OrgDialog | { refused: string }>;
}

export interface OrgWebDeps {
  web?: WebConfig;
  chat: OrgChat;
  /** The installation directory. */
  dir: string;
  /** This node as an admission names it; none before it has a key and a name of its own. */
  me(): NodeCode | undefined;
  isOperator(user: string): boolean;
  /** The person as the node's rules name them (`web:<id>`). */
  person(user: string): string;
  /** The organisations changed: the running bot reads them again, as after the command line's notice. */
  changed(): Promise<void>;
  tz: string;
  cmd: string;
  now?: () => number;
  log?: Pick<typeof defaultLog, 'info' | 'warn'>;
}

/** A sign-in begun here: its address, and its end once it came. In the map only with one of the two. */
interface Begun {
  url?: string;
  outcome?: Outcome;
}

export const ONLY_OPERATORS = 'Only an operator of this node does that: one of the people its settings name (`WEB_OPERATORS`).';
export const NO_CODE =
  "This node has no name and key of its own yet. `aven org join` at its command line makes them and prints its code; `--hub <url> --name <name>` beside it puts the node on a hub.";

export function createOrgWeb(d: OrgWebDeps): OrgWeb {
  const now = d.now ?? Date.now;
  const log = d.log ?? defaultLog;
  const files = { dir: d.dir, now, log };
  const o = { tz: d.tz, cmd: d.cmd };
  // The sign-ins begun here that nobody read the end of yet, by whom and where: gone with a restart, as they are.
  const begun = new Map<string, Begun>();

  const said = (title: string, text: string, changed = false): OrgDialog => ({ kind: 'said', title, text, ...(changed ? { changed: true as const } : {}) });
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

  const addDialog = (me: NodeCode, why?: string): OrgDialog => ({ kind: 'add', node: me.name, code: codeOf(me), ...(why ? { why } : {}) });

  function nodesDialog(org: string, why?: string, user?:string): OrgDialog {
    const s = orgStatus(files).find((x) => x.name === org);
    const login = s && d.web && user && d.me()?.key===s.admission.key ? localOwner(d.dir,s,d.web,user,d.isOperator) : undefined;
    const binding = login && s ? {person:login.row.person,key:login.row.key,stamp:login.stamp,confirmed:login.confirmed,entry:s.entry.number} : undefined;
    if (s && !s.nodes && binding) return {kind:'nodes', node:d.chat.node, org, id:s.id, nodes:[], localOnly:true,binding};
    if (!s?.nodes) return said(`Nodes of ${org}`, `This node does not keep the key of \`${org}\`: its nodes are admitted and removed on the node where it was created.`);
    const nodes = s.nodes.filter((n) => !n.removed).map((n) => ({ name: n.name, key: n.key, ...(ownerOf(s,n) && {owner:ownerOf(s,n)!.person}), own: n.key === d.me()?.key }));
    return { kind: 'nodes', node: d.chat.node, org, id: s.id, nodes, ...(binding && {binding}), ...(why ? { why } : {}) };
  }

  const meets = (): string => (d.chat.hub ? '' : ' It is on no hub, so it meets the other nodes once it is on one (`aven org join --hub <url>` at its command line).');

  async function operatorStep(step: OrgStep, v: Readonly<Record<string, unknown>>, me: NodeCode, by: string): Promise<OrgDialog> {
    const deps: NodeDeps = { ...files, me, rules: true };
    const org = str(v.org);
    if (step === 'add') return addDialog(me);
    if (step === 'nodes') return nodesDialog(org);
    if (step === 'create') {
      const r = create(org, deps);
      if (!r.ok) return addDialog(me, r.why);
      log.info(`organisations: ${by} created ${org} in the web chat`);
      await d.changed();
      return said(`${org} exists`, `\`${me.name}\` is the first node of \`${org}\` and keeps its key, in \`${orgKeyPath(d.dir, org)}\` and nowhere else: back that file up, with \`${orgsPath(d.dir)}\`. Without it nobody can admit or remove a node.\n\n*Nodes* beside its name admits the next one. \`aven org provider ${org}\` at this node's command line names where its people sign in.${meets()}`, true);
    }
    if (step === 'join' || step === 'confirm') {
      const admission = str(v.admission);
      const offer = offered(admission, deps);
      if (!offer.ok) return addDialog(me, offer.why);
      const { name } = offer.entry;
      if (offer.does === 'nothing') return said(name, `\`${me.name}\` is in \`${name}\` already, with this admission and an entry as new as this one: nothing to do.`);
      if (step === 'join' && offer.does === 'join') return { kind: 'confirm', node: me.name, org: name, admission, rows: entryRows(offer.entry) };
      const r = join(admission, deps);
      if (!r.ok) return addDialog(me, r.why);
      log.info(`organisations: ${by} joined ${name} in the web chat`);
      await d.changed();
      if (r.did !== 'join') return said(name, `\`${me.name}\` is in \`${name}\` already: it took this admission (entry ${r.context.entry.number}) and kept its rules there.`, true);
      return said(`Joined ${name}`, `\`${me.name}\` is in \`${name}\` now. A project of this node belongs to it once its registry entry says \`"organisation": "${name}"\`.${hasProvider(r.context.entry) ? ' Nobody is signed in there yet: *Sign in* is beside its name.' : ''}${meets()}`, true);
    }
    if (step === 'admit') {
      const r = admit(org, str(v.code), files);
      if (!r.ok) return nodesDialog(org, r.why);
      log.info(`organisations: ${by} admitted ${r.node.name} to ${org} in the web chat`);
      // Only a removed key admitted again changes the entry: otherwise there is nothing new to read.
      if (r.changed) await d.changed();
      return { kind: 'admitted', org, id: orgStatus(files).find((x) => x.name === org)!.id, node: r.node, token: r.token, again: r.again };
    }
    const node = str(v.node);
    const r = remove(org, node, deps);
    if (!r.ok) return nodesDialog(org, r.why);
    log.info(`organisations: ${by} removed ${node} from ${org} in the web chat`);
    await d.changed();
    return nodesDialog(org, `${node} is removed: the nodes of ${org} that are online refuse it from now on, the others from when they next meet this node.`);
  }

  /** "Sign in": the address, kept until its end is read; pressed again, a new one takes its place. */
  async function signInStep(org: string, person: string): Promise<OrgDialog> {
    const forWho = d.chat.keptFor(person);
    const no = standsAgainst(org, forWho, d.chat);
    if (no) return said('Sign in', no);
    const key = `${forWho} ${org}`;
    const mine: Begun = {};
    await new Promise<void>((shown) => {
      void d.chat
        .signIn(org, forWho, (url) => {
          mine.url = url.toString();
          shown();
        })
        .catch((e): Outcome => ({ ok: false, why: `The sign-in to ${org} failed: ${e instanceof Error ? e.message : String(e)}.` }))
        .then((r) => {
          // Pressed twice and ended by the first address: the one that waits now has ended with it.
          if (r.ok) Object.assign(begun.get(key) ?? {}, { outcome: r });
          mine.outcome = r;
          shown();
        });
    });
    begun.set(key, mine);
    return signedInStep(org, person, true);
  }

  /** How that sign-in stands: the last word once it ended, else the same address again. */
  function signedInStep(org: string, person: string, first = false): OrgDialog {
    const forWho = d.chat.keptFor(person);
    const key = `${forWho} ${org}`;
    const mine = begun.get(key);
    const ctx = d.chat.contexts().find((c) => c.name === org);
    const people = ctx ? d.chat.signedIn(ctx, forWho) : [];
    // Nothing waits (the bot started again, or the end was read on another page): who they are now.
    if (!mine) return said('Sign in', people.length ? whoText(org, people, o) : `No sign-in waits any more: *Sign in* beside \`${org}\` starts a new one.`, true);
    if (mine.outcome) {
      begun.delete(key);
      return said(mine.outcome.ok ? 'Signed in' : 'Not signed in', outcomeText(mine.outcome, org, people, o), mine.outcome.ok);
    }
    return { kind: 'signIn', org, node: d.chat.node, hub: d.chat.hub ?? '', url: mine.url!, ...(first ? {} : { why: 'Not signed in yet: the sign-in has not come back from the provider.' }) };
  }

  return {
    nav(user) {
      const op = d.isOperator(user);
      const forWho = d.chat.keptFor(d.person(user));
      return {
        node: d.chat.node,
        held: [...d.chat.contexts()]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((c) => ({ name: c.name, signIn: hasProvider(c.entry) && d.chat.signedIn(c, forWho).length === 0, nodes: op && (c.keeps === true || !!(d.web && ownerOf(c,c.admission))), ...(c.own ? { own: true as const } : {}) })),
        add: op,
      };
    },
    async step(step, values, user) {
      const s = ORG_STEPS.find((x) => x === step);
      if (!s) return { refused: 'This page is older than the chat: reload it.' };
      const person = d.person(user);
      if (s === 'signin') return signInStep(str(values.org), person);
      if (s === 'signedin') return signedInStep(str(values.org), person);
      if (OPERATORS.includes(s) && !d.isOperator(user)) return { refused: ONLY_OPERATORS };
      const me = d.me();
      if (me && s==='nodes') return nodesDialog(str(values.org),undefined,user);
      if (s==='connect-owner' || s==='disconnect-owner') {
        const c=orgStatus(files).find(x => x.name===str(values.org));
        const login=c && me && me.key===c.admission.key && d.web && localOwner(d.dir,c,d.web,user,d.isOperator);
        if (!login || !c || login.stamp!==values.stamp) return {refused:'The assignment or web account changed. Open Nodes again.'};
        const connect=s==='connect-owner';
        login.save(connect);
        log.info(`organisation ${c.name} entry ${c.entry.number} owner ${login.row.person} on ${login.row.name} web account ${connect?'confirmed':'disconnected'}`);
        return said('Personal node',connect?'Confirmed for this web account.':'Disconnected from this web account.',true);
      }
      return me ? operatorStep(s, values, me, person) : said('Add organisation', NO_CODE);
    },
  };
}
