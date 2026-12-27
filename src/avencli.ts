// `aven` (OpenSpec `node-login`, design D1 to D4, D15): the command line under a second name, and the verbs of a node —
// `start`, `org …`, `login`, `logout`, `status`. `aven` and `orch` are ONE program (`src/cli.ts`, both `bin` names in
// package.json, `aven` on the image's PATH): every command works under either name, and the program is named after the
// name it was run by (`programName`), which only its help shows.
//
// - `aven start [slack|teams|web]` runs what `orch <driver>` runs, and the web chat when no driver is named (D2): a
//   new machine has no Slack or Teams app. The start itself is cli.ts's own function, handed in.
// - `aven org create|join|admit|remove|provider|leave`: the node's operator's acts on an organisation and its nodes
//   (`src/org/orgs.ts`). Three steps join a node, and none needs a network: the new node prints its code (`join` alone),
//   the node that keeps the organisation's key turns it into an admission (`admit`), the new node takes that (`join`
//   with it), once its operator confirmed what it says. `create` and `join` first put a fresh machine on a hub, where
//   `--hub` is given (`src/messaging/join.ts`), and never before the verb is known to go through.
// - `aven login <organisation>` adds a person's sign-in (`src/org/node.ts`), where the entry names a provider; the code
//   comes back to the loopback listener. `aven logout` deletes the sign-ins made on this machine. Neither moves the node.
// - After any of them a running bot is told through `control/` to read the organisations again (`handleContextsRequest`
//   is its side); a bot that does not take the request within five seconds is not running, which is fine: it reads
//   them when it starts.
// - `aven status` reads the installation's files only (`orgs.json`, `org-keys/`, `signins/`, the key file and the hub
//   settings of `.env`, the table of nodes in `state.json`) and exits 0, with or without an organisation, with or
//   without a bot. The nodes it shows are those the bot counted: the hub's list is the bot's, in memory.
//
// None of these needs the running bot. The commands that do (`allow`, `revoke`, `rules`: rulescli.ts; `plug`, `unplug`,
// `undo`: changescli.ts) each send a request with an answer in `control/` (control.ts): not taken within five seconds,
// it is withdrawn and the command exits 2 with `the bot is not running` (task 1.3; src/aven.test.ts drives them).
//
// Every effect is behind `AvenDeps` — the terminal, the browser, the network, the clock of the hub's answer, the bot's
// start — so `src/aven.test.ts` drives the real commands through a commander program.
import type { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { CHAT_DRIVERS, type ChatDriverName } from './chat/drivers.js';
import { rulesEnv } from './config.js';
import { NOT_RUNNING, request, type Answered } from './control.js';
import { log as defaultLog } from './log.js';
import type { SocketFactory } from './messaging/hubclient.js';
import { prepareNode, type Prepared } from './messaging/join.js';
import type { NodeTable } from './messaging/nodes.js';
import { hubPart, organisationsPart } from './picture.js';
import { blockOwner, ownerBlocked } from './org/ownerlogin.js';
import { ownerName, ownerOf } from './org/owner.js';
import { codeOf, parseCode } from './org/admission.js';
import { hasProvider, providerFields, providerProblems, type OrgProvider } from './org/entry.js';
import { loopback, MACHINE, signIn, signOut, SIGNIN_PORT, type Redirect } from './org/node.js';
import { admit, admittedAsAnother, create, entryRows, join, leave, offered, orgKeyPath, orgsPath, orgStatus, remove, RULES_OFF, setOwner, setProvider, uncreatable, type NodeDeps, type OrgDeps } from './org/orgs.js';
import { installDir, statePath } from './paths.js';
import type { Plane } from './plane.js';

type Env = Record<string, string | undefined>;

/** The name the program was run by: `aven` when its file is called that (the `bin` link, the image's command), else `orch`. */
export function programName(argv: readonly string[] = process.argv): 'aven' | 'orch' {
  return basename(argv[1] ?? '') === 'aven' ? 'aven' : 'orch';
}

export interface AvenDeps {
  /** The environment as config.ts loaded it from the installation's `.env`: AVEN_DIR, RULES, the hub settings. */
  env: Env;
  out: (s: string) => void;
  err: (s: string) => void;
  exit: (status: number) => void;
  /** Run the bot with a chat driver: what `orch <driver>` runs (cli.ts's own function). */
  start: (driver: ChatDriverName) => Promise<void>;
  /** Ask the node's operator: yes or no. */
  confirm: (question: string) => Promise<boolean>;
  /** Hand the sign-in's address to the person. */
  open: (url: URL) => void;
  /** How the sign-in's code comes back: the loopback listener of node.ts on its fixed port. */
  redirect: Redirect;
  /** The provider. */
  fetch: typeof fetch;
  /** The one connection that claims a fresh machine's name; a WebSocket when absent. */
  socket?: SocketFactory;
  /** A request with an answer to the running bot (control.ts). */
  request: (body: unknown, o?: { env?: Env; deadlineMs?: number }) => Promise<Answered>;
  hostname?: () => string;
  log: Pick<typeof defaultLog, 'info' | 'warn'>;
}

/** At a terminal: the question on standard error, yes only for `y` or `yes`; no answer at all (input closed) is no. */
function askYes(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise<boolean>((resolve) => {
    rl.once('close', () => resolve(false));
    rl.question(`${question} [y/N] `, (a) => resolve(/^y(es)?$/i.test(a.trim())));
  }).finally(() => rl.close());
}

/** The process's own terminal, network and bot: what `src/cli.ts` runs with; only `start` is its to give. */
export function avenDeps(start: AvenDeps['start'], over: Partial<AvenDeps> = {}): AvenDeps {
  return {
    env: process.env,
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
    exit: (status) => {
      process.exitCode = status;
    },
    start,
    confirm: askYes,
    open: (url) => process.stdout.write(`Open this address in a browser on this machine:\n  ${url.href}\n`),
    redirect: loopback(),
    fetch: (input, init) => fetch(input, init),
    request,
    log: defaultLog,
    ...over,
  };
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const iso = (ms: number): string => new Date(ms).toISOString();

// ── the running bot, told to read the organisations again ───────────────────────────────────────

/** The request that tells a running bot to read the node's organisations again. */
export const CONTEXTS_OP = 'contexts';
export interface ContextsAnswer {
  ok: boolean;
  text: string;
}

/**
 * The bot's side: read `orgs.json` again (the plane's `reload`), and say which organisations it holds now. Without
 * the plane (`RULES` unset on the running bot) it counts none, and says so.
 */
export async function handleContextsRequest(body: unknown, plane: Pick<Plane, 'reload' | 'contexts'> | undefined): Promise<ContextsAnswer> {
  if ((body as { op?: unknown } | null)?.op !== CONTEXTS_OP) return { ok: false, text: `not a request to read the organisations: \`{ "op": "${CONTEXTS_OP}" }\`` };
  if (!plane) return { ok: false, text: 'its RULES are off, so it counts no organisation' };
  await plane.reload();
  const names = plane.contexts().map((c) => c.name);
  return { ok: true, text: names.length ? `it holds ${names.join(', ')}` : 'it holds no organisation' };
}

/** After anything that changed the organisations or the sign-ins: a running bot reads the organisations again; none running is fine. */
async function tellBot(d: AvenDeps): Promise<void> {
  let r: Answered;
  try {
    r = await d.request({ op: CONTEXTS_OP }, { env: d.env });
  } catch (e) {
    r = { ok: false, why: message(e) };
  }
  if (r.ok) {
    const a = r.answer as ContextsAnswer | undefined;
    if (a?.ok) d.out(`The running bot read the organisations again: ${a.text}.\n`);
    else d.err(`The running bot did not read the organisations again: ${a?.text ?? 'it gave no answer'}.\n`);
  } else if (r.why === NOT_RUNNING) d.out('No running bot answered: one that runs reads the organisations within a minute, one that does not when it starts.\n');
  else d.err(`The running bot could not be told (${r.why}): it reads the organisations at its next start or /aven reload.\n`);
}

// ── the organisations (D15) ─────────────────────────────────────────────────────────────────────

type HubFlags = { hub?: string; name?: string };
const fail = (d: AvenDeps, why: string): number => (d.err(`${why}\n`), 1);
const orgDeps = (d: AvenDeps): OrgDeps => ({ dir: installDir(d.env), log: d.log });
const rows = (r: readonly [string, string][]): string => r.map(([k, v]) => `  ${k.padEnd(18)} ${v}\n`).join('');

/** This machine as a node, and what `create` and `join` are given: nothing claimed or written yet. */
function asNode(o: HubFlags, d: AvenDeps): { ok: true; node: Prepared; deps: NodeDeps } | { ok: false; why: string } {
  const rules = rulesEnv(d.env.RULES);
  if (!rules) return { ok: false, why: `${RULES_OFF} Nothing was claimed or written.` };
  const p = prepareNode({ env: d.env, ...o, ...(d.hostname ? { hostname: d.hostname } : {}), ...(d.socket ? { socket: d.socket } : {}), say: (t) => d.err(`${t}\n`) });
  return p.ok ? { ok: true, node: p.node, deps: { ...orgDeps(d), me: { name: p.node.name, key: p.node.keys.signing.public }, rules } } : p;
}
/** Who this node is now: what `remove`, `leave` and `status` ask, with RULES on or off. Nothing is claimed or written. */
function itself(d: AvenDeps): { ok: true; deps: OrgDeps & { me: NodeDeps['me'] }; fresh: boolean } | { ok: false; why: string } {
  const p = prepareNode({ env: d.env, ...(d.hostname ? { hostname: d.hostname } : {}) });
  return p.ok ? { ok: true, deps: { ...orgDeps(d), me: { name: p.node.name, key: p.node.keys.signing.public } }, fresh: p.node.fresh } : p;
}
/** Where nodes find each other: said where this one cannot. */
const unlisted = (d: AvenDeps, node: Prepared): string =>
  d.env.HUB_URL?.trim() || node.claim ? '' : 'This node is on no hub, so the other nodes do not find it: `aven org join --hub <url>` puts it on one.\n';

async function orgCreate(org: string, o: HubFlags, d: AvenDeps): Promise<number> {
  const n = asNode(o, d);
  if (!n.ok) return fail(d, n.why);
  const no = uncreatable(org, n.deps);
  if (no) return fail(d, no.why);
  const put = await n.node.put();
  if (!put.ok) return fail(d, put.why);
  const r = create(org, n.deps);
  if (!r.ok) return fail(d, r.why);
  d.out(`The organisation ${org} exists. This node, ${n.node.name}, is its first node and keeps its key.\n${rows(entryRows(r.context.entry))}`);
  d.out(`Its key is in ${orgKeyPath(installDir(d.env), org)}, and nowhere else: back that file up, with ${orgsPath(installDir(d.env))}. Without it nobody can admit or remove a node of ${org}.\n`);
  d.out(`To add a node: \`aven org join\` there prints its code, and \`aven org admit ${org} <code>\` here its admission.\nTo let people sign in: \`aven org provider ${org}\` names the identity provider they sign in at.\n${unlisted(d, n.node)}`);
  await tellBot(d);
  return 0;
}

/** Without an admission: this node's code. With one: what it says, and the join once it is confirmed. */
async function orgJoin(token: string | undefined, o: HubFlags, d: AvenDeps): Promise<number> {
  const n = asNode(o, d);
  if (!n.ok) return fail(d, n.why);
  if (token === undefined) {
    const put = await n.node.put();
    if (!put.ok) return fail(d, put.why);
    d.err("This node's code. Give it to the operator of the node that keeps the organisation's key: `aven org admit <organisation> <code>` there answers with this node's admission, and `aven org join <admission>` here joins.\n");
    d.out(`${codeOf(n.deps.me)}\n`);
    return 0;
  }
  const offer = offered(token, n.deps);
  if (!offer.ok) return fail(d, offer.why);
  const { name } = offer.entry;
  if (offer.does === 'nothing') {
    d.out(`This node holds ${name} already, with this admission and an entry as new as this one: nothing to do.\n`);
    return 0;
  }
  if (offer.does === 'join') {
    d.out(`The admission of ${n.node.name} to an organisation:\n${rows(entryRows(offer.entry))}`);
    if (!(await d.confirm(`Is that the id the other node shows for ${name}, and shall this node join?`))) return fail(d, `Not confirmed: this node did not join ${name}.`);
  }
  const put = await n.node.put();
  if (!put.ok) return fail(d, put.why);
  const r = join(token, n.deps);
  if (!r.ok) return fail(d, r.why);
  d.out(r.did === 'join' ? `This node is in ${name} now.${hasProvider(r.context.entry) ? ` A person signs in with \`aven login ${name}\`.` : ''}\n${unlisted(d, n.node)}` : `This node holds ${name} already: it took this admission (entry ${r.context.entry.number}) and kept its rules there.\n`);
  await tellBot(d);
  return 0;
}

async function localDeny(org:string, node:string, block:boolean, d:AvenDeps):Promise<number> {
  const dir=installDir(d.env), c=orgStatus({dir}).find(x=>x.name===org);
  const target=c?.owners?.rows.find(x=>x.name===node);
  if(!c || !target) return fail(d,'No personal assignment on this holder.');
  if(ownerBlocked(dir,c,target.key)===block) return 0;
  if(!await d.confirm(`${block?'Block':'Unblock'} personal requests from ${org}/${node} (${target.key}) on this holder?`)) return fail(d,'Cancelled.');
  blockOwner(dir,c,target.key,block);
  d.out(`${org}/${node} personal requests ${block?'blocked':'unblocked'} on this holder.\n`);
  return 0;
}

async function orgOwner(org: string, node: string, value: string | undefined, clear: boolean, d: AvenDeps): Promise<number> {
  const deps = orgDeps(d);
  const c = orgStatus(deps).find(c => c.name === org);
  if (!c?.nodes) return fail(d, 'Use the node keeping the organisation key.');
  const device = c.nodes.find(a => a.name === node && !a.removed);
  if (!device) return fail(d, 'No current admission for this node.');
  const old = ownerOf(c,device)?.person;
  d.out(`${org}/${node}  ${device.key}  owner ${old ?? 'shared'}  entry ${c.entry.number}\n`);
  if (!clear && value === undefined) return 0;
  if (clear && value !== undefined) return fail(d,'Use either an address or --clear.');
  const person = ownerName(value);
  if (!clear && !person) return fail(d, 'Give a valid owner email.');
  if (old === person) return 0;
  if (c.entry.issuer) return fail(d, 'This organisation uses a provider.');
  if (!await d.confirm(person ?
    `Assign ${person}? Members can see the address. This device can act as that person in web chat under matching rules here and on other holders. Remote grants are unknown.` :
    'Clear the owner and retain membership?')) return fail(d,'Cancelled.');
  const result = setOwner(org, device, person ?? null, c.entry.sig, deps);
  if (!result.ok) return fail(d, result.why);
  d.out(`${org}/${node}  owner ${person ?? 'shared'}  entry ${result.entry.number}\n`);
  await tellBot(d);
  return 0;
}

async function orgAdmit(org: string, code: string, d: AvenDeps, owner?: string): Promise<number> {
  if (owner !== undefined) {
    const n = parseCode(code), person = ownerName(owner);
    if ('why' in n || !person) return fail(d,'Give a valid code and owner email.');
    const c = orgStatus(orgDeps(d)).find(c => c.name === org);
    if (!c?.nodes || c.entry.issuer) return fail(d,'Use the keeper of an organisation without a provider.');
    const old = ownerOf(c,n)?.person;
    if (person !== old && !await d.confirm(`${org}/${n.name} ${n.key}: change ${old ?? 'shared'} to ${person}? Members can see the address. This device can act as that person in web chat under matching rules. Remote grants are unknown.`)) return fail(d,'Cancelled.');
    if (orgStatus(orgDeps(d)).find(x => x.name === org)?.entry.sig !== c.entry.sig) return fail(d,'The entry changed. Inspect it again.');
  }
  const r = admit(org, code, orgDeps(d), owner);
  if (!r.ok) return fail(d, r.why);
  const id = orgStatus(orgDeps(d)).find((x) => x.name === org)!.id;
  d.err(`${r.again ? 'Admitted before' : r.changed ? 'Admitted again, after its removal' : 'Admitted'}: the node ${r.node.name} with the key ${r.node.key}. Compare that key with the code the node itself prints (\`aven org join\` there).\nThe id of ${org}, to compare on that node: ${id}\nIts admission, for \`aven org join <admission>\` there. It is good for that node alone:\n`);
  d.out(`${r.token}\n`);
  // Only a removed key admitted again changes the entry: otherwise the running bot has nothing new to read.
  if (r.changed) await tellBot({ ...d, out: d.err });
  return 0;
}

async function orgRemove(org: string, node: string, d: AvenDeps): Promise<number> {
  const n = itself(d);
  if (!n.ok) return fail(d, n.why);
  const r = remove(org, node, n.deps);
  if (!r.ok) return fail(d, r.why);
  d.out(`${node} is removed from ${org} (its key ${r.key}): the nodes of ${org} that are online refuse it from now on, the others from when they next meet this node.\n`);
  await tellBot(d);
  return 0;
}

type ProviderFlags = { issuer?: string; client?: string; operators?: string; groupsClaim?: string; signInHours?: string; none?: boolean };
async function orgProvider(org: string, o: ProviderFlags, d: AvenDeps): Promise<number> {
  const given: Record<string, unknown> = {
    ...(o.issuer !== undefined ? { issuer: o.issuer } : {}), ...(o.client !== undefined ? { clientId: o.client } : {}), ...(o.operators !== undefined ? { operators: o.operators } : {}),
    ...(o.groupsClaim !== undefined ? { groupsClaim: o.groupsClaim } : {}), ...(o.signInHours !== undefined ? { signInHours: /^\d+$/.test(o.signInHours) ? Number(o.signInHours) : o.signInHours } : {}),
  };
  let provider: OrgProvider | undefined;
  if (o.none) {
    if (Object.keys(given).length) return fail(d, 'Nothing written: `--none` takes the provider away, so it goes with no other flag.');
  } else {
    if (!Object.keys(given).length) return fail(d, 'Nothing written: name the provider with --issuer, --client and --operators, or take it away with --none.');
    const bad = providerProblems(given);
    if (bad.length) return fail(d, `Nothing written: ${bad.join('; ')}.`);
    provider = providerFields(given);
  }
  const r = setProvider(org, provider, orgDeps(d));
  if (!r.ok) return fail(d, r.why);
  if (!r.changed) {
    d.out(`${org} names that already: nothing to do.\n`);
    return 0;
  }
  d.out(`${org} says now (entry ${r.entry.number}):\n${rows(entryRows(r.entry))}`);
  d.out(provider ? `A person signs in with \`aven login ${org}\`, on each node once it holds this entry: the running bot hands it to the nodes that are online, and to the others when they are. Nodes, admissions and rules stay as they are.\n` : `Nobody signs in to ${org} any more: each node that takes this entry deletes its sign-ins there. Nodes, admissions and rules stay as they are.\n`);
  await tellBot(d);
  return 0;
}

async function orgLeave(org: string, d: AvenDeps): Promise<number> {
  // A node leaves whatever state its own key and name are in.
  const n = itself(d);
  const deps = n.ok ? n.deps : orgDeps(d);
  let r = leave(org, deps);
  if (!r.ok && r.asks === 'ends') {
    d.out(`${r.why}\n`);
    if (!(await d.confirm(`End the organisation ${org} for good?`))) return fail(d, `Not confirmed: nothing changed.`);
    r = leave(org, { ...deps, ends: true });
  }
  if (!r.ok) return fail(d, r.why);
  d.out(r.ended ? `${org} ended: this node left it, and its key is deleted.\n` : `This node left ${org}: its sign-ins there are deleted, and its rules that name ${org} count no more. The other nodes still count it until it is removed there.\n`);
  await tellBot(d);
  return 0;
}

// ── a person's sign-in (D4, D15) ────────────────────────────────────────────────────────────────

async function login(org: string, d: AvenDeps): Promise<number> {
  const n = asNode({}, d);
  if (!n.ok) return fail(d, n.why);
  const r = await signIn(org, d.redirect, { ...orgDeps(d), signingKey: n.deps.me.key, rules: true, fetch: d.fetch, open: d.open, say: (l) => d.out(`${l}\n`) });
  if (!r.ok) return fail(d, r.why);
  d.out(`${r.org}: ${r.person} is signed in on this node until ${iso(r.until)}.\n`);
  await tellBot(d);
  return 0;
}

async function logout(org: string, d: AvenDeps): Promise<number> {
  const r = signOut(org, MACHINE, orgDeps(d));
  if (!r.ok) return fail(d, r.why);
  if (!orgStatus(orgDeps(d)).some((x) => x.name === org)) return fail(d, `This node holds no organisation ${org}.`);
  d.out(r.people.length ? `${org}: ${r.people.join(' and ')} signed out on this machine. The node stays in ${org}; \`aven org leave ${org}\` takes it out.\n` : `${org}: nobody was signed in on this machine. The node stays in ${org}; \`aven org leave ${org}\` takes it out.\n`);
  await tellBot(d);
  return 0;
}

// ── status ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The table of nodes the bot keeps in `state.json` (`link.nodes`; src/messaging/nodes.ts), read from the file and
 * never through the store, so that the command rewrites nothing under a running bot. None when the bot never met a node.
 */
function nodesOf(env: Env): NodeTable {
  try {
    const nodes = (JSON.parse(readFileSync(statePath(env), 'utf8')) as { link?: { nodes?: unknown } }).link?.nodes;
    return nodes && typeof nodes === 'object' ? (nodes as NodeTable) : {};
  } catch {
    return {};
  }
}

/** `aven status`: 0 unless the installation's files cannot be read. */
async function status(d: AvenDeps): Promise<number> {
  const env = d.env;
  const dir = installDir(env);
  // The data is picture.ts': what the web chat's page *Node* draws too. Here it is printed.
  const hub = hubPart(env);
  d.out(`${hub.url ? `hub: ${hub.name} at ${hub.url}` : hub.problem ? `hub: none in use (${hub.problem})` : 'hub: none — this node is listed on no hub'}\n`);
  const me = itself(d);
  // Only a key that is written down: a machine without one draws a new key each time, whose code would name nobody.
  if (me.ok && !me.fresh) d.out(`code: ${codeOf(me.deps.me)}\n`);
  const orgs = organisationsPart({ dir, log: d.log, nodes: nodesOf(env), at: Date.now() });
  if (!orgs.length) {
    d.out('This node holds no organisation.\n');
    return 0;
  }
  const contexts = me.ok && !me.fresh ? orgStatus({ dir, log: d.log }) : [];
  for (const c of orgs) {
    const is = c.key === 'here' ? 'this node keeps its key' : c.key === 'removed' ? 'this node was removed' : 'another node keeps its key';
    d.out(`${c.name}  ${c.id}\n  ${is}; admitted ${c.admitted}; entry ${c.entry}\n`);
    const ctx = contexts.find((x) => x.name === c.name);
    const another = ctx && me.ok ? admittedAsAnother(ctx, me.deps.me) : undefined;
    if (another) d.out(`  ${another}\n`);
    if (c.provider !== undefined) {
      d.out(`  people sign in at ${c.provider}${c.signIns.length ? '' : '; nobody is signed in here'}\n`);
      for (const s of c.signIns) {
        const where = s.machine ? 'on this machine' : `for ${s.for}`;
        const end = s.state === 'ended' ? `ended ${s.until}` : `until ${s.until}${s.state === 'kept' ? '' : `, ${s.state}`}`;
        d.out(`  ${s.person}  ${where}  ${end}${s.renewingEnded ? ` (renewing ended: ${s.renewingEnded})` : ''}\n`);
      }
    } else d.out('  names no identity provider: it has nodes and no people\n');
    for (const n of c.nodes ?? []) d.out(`  ${n.removed ? 'removed ' : 'admitted'}  ${n.name}  ${n.key}  ${n.at}\n`);
    d.out(`  member nodes met: ${c.met.length ? c.met.join(', ') : 'none yet'}\n`);
  }
  if (!rulesEnv(env.RULES)) d.out('RULES is off: the node counts none of these organisations until RULES=1; nothing is deleted.\n');
  return 0;
}

// ── the commands ────────────────────────────────────────────────────────────────────────────────

/** Registers `start`, `org`, `login`, `logout` and `status`; every effect is `deps`', defaulting to the process's own. */
export function registerAvenCommands(program: Command, given: Pick<AvenDeps, 'start'> & Partial<AvenDeps>): void {
  const d = avenDeps(given.start, given);
  /** A verb's exit status; what it throws (a file that does not read) is one sentence, and 1. */
  const run = async (verb: Promise<number>): Promise<void> => {
    const s = await verb.catch((e: unknown) => fail(d, message(e)));
    if (s !== 0) d.exit(s);
  };
  program
    .command('start [driver]')
    .description(`Run the bot: \`start\` alone is the web chat (\`orch web\`), \`start <driver>\` is \`orch <driver>\` (${CHAT_DRIVERS.join(', ')})`)
    .action(async (driver?: string) => {
      const name = driver ?? 'web';
      if (!(CHAT_DRIVERS as readonly string[]).includes(name)) {
        d.err(`No chat driver ${JSON.stringify(name)}: this build has ${CHAT_DRIVERS.join(', ')}.\n`);
        return d.exit(2);
      }
      await d.start(name as ChatDriverName);
    });
  const org = program.command('org').description("This node's organisations (RULES=1 first): create one, join one, admit and remove nodes; no running bot needed");
  const hub = (c: Command): Command =>
    c
      .option('--hub <url>', "the hub's wss:// address, on a machine with no hub settings: this node claims its name there first")
      .option('--name <name>', 'the name this node claims at the --hub (default: its INSTALLATION_ID, else the host name)');
  hub(org.command('create <name>'))
    .description('Make an organisation: this node keeps its key and is its first node')
    .action((name: string, o: HubFlags) => run(orgCreate(name, o, d)));
  hub(org.command('join [admission]'))
    .description("Join with the admission another node's operator made for this node; without one, print this node's code, which they make it from")
    .action((admission: string | undefined, o: HubFlags) => run(orgJoin(admission, o, d)));
  org
    .command('admit <organisation> <code>')
    .description("On the node that keeps the organisation's key: admit the node of that code, and print its admission")
    .option('--owner <person>', 'Assign a web owner on admission')
    .action((name: string, code: string, o: {owner?:string}) => run(orgAdmit(name, code, d, o.owner)));
  org.command('owner <organisation> <node> [person]')
    .description('Inspect or assign a personal web node on the keeper')
    .option('--clear', 'Remove the owner and retain membership')
    .option('--block', 'Block this key on this holder immediately')
    .option('--unblock', 'Lift a local block on this key')
    .action((name:string, node:string, person:string|undefined, o:{clear?:boolean;block?:boolean;unblock?:boolean}) => {
      if(o.block||o.unblock) return run(o.clear||person!==undefined||o.block&&o.unblock ?
        Promise.resolve(fail(d,'Use --block or --unblock on its own.')):localDeny(name,node,!!o.block,d));
      return run(orgOwner(name,node,person,!!o.clear,d));
    });
  org
    .command('remove <organisation> <node>')
    .description("On the node that keeps the organisation's key: remove a node, so that the others refuse it")
    .action((name: string, node: string) => run(orgRemove(name, node, d)));
  org
    .command('provider <organisation>')
    .description("On the node that keeps the organisation's key: name the identity provider its people sign in at, or none")
    .option('--issuer <url>', "the provider's https issuer")
    .option('--client <id>', "the organisation's public client for nodes")
    .option('--operators <group>', "the group whose members are the organisation's operators")
    .option('--groups-claim <claim>', "the token's claim with a person's groups (default: groups)")
    .option('--sign-in-hours <hours>', 'how long a sign-in counts after its last token, 1 to 24 (default: 12)')
    .option('--none', 'take the provider away')
    .action((name: string, o: ProviderFlags) => run(orgProvider(name, o, d)));
  org
    .command('leave <organisation>')
    .description('Take this node out of an organisation: its sign-ins there and its pin are deleted')
    .action((name: string) => run(orgLeave(name, d)));
  program
    .command('login <organisation>')
    .description('Sign in as a person of an organisation this node holds, at the identity provider its entry names; no running bot needed')
    .addHelpText('after', `\nThe sign-in comes back to http://localhost:${SIGNIN_PORT}/signin only, so the browser runs on this machine.`)
    .action((name: string) => run(login(name, d)));
  program
    .command('logout <organisation>')
    .description('Delete the sign-ins made on this machine in an organisation; the node stays in it')
    .action((name: string) => run(logout(name, d)));
  program
    .command('status')
    .description("This node's hub name, its code and its organisations, with their nodes and who is signed in: read from the installation's files")
    .action(() => run(status(d)));
}
