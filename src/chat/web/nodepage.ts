// The web chat's page *Node* (OpenSpec node-page), pure: the node's picture (src/picture.ts) drawn as tables. It
// shows what `/api/node` hands over as JSON and decides nothing: who may have the picture was asked before it was read.

import { githubAuthText, type McpEntry, type NodeToolEntry, type ProjectInventory } from '../../inventory.js';
import { reaching, type NodePicture, type OrgPart, type RuleRow } from '../../picture.js';
import { Html, h } from './webformat.js';

/** `2026-12-14 09:30 UTC`: an ISO instant as a table shows it. */
const when = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
const list = (items: readonly (Html | string)[], none: string): Html | string => (items.length ? h`${items.map((x, i) => h`${i ? ', ' : ''}${x}`)}` : none);
const code = (s: string): Html => h`<code>${s}</code>`;

const keyText: Record<OrgPart['key'], string> = { here: 'kept on this node', elsewhere: 'kept on another node', removed: 'this node was removed' };

function orgRow(o: OrgPart): Html {
  const people = o.provider === undefined
    ? 'no identity provider: nodes and no people'
    : list(o.signIns.map((s) => h`${s.person} <span class="meta">(${s.machine ? 'this machine' : s.for}; ${s.state === 'ended' ? 'ended' : 'until'} ${when(s.until)}${s.state === 'kept' || s.state === 'ended' ? '' : `, ${s.state}`})</span>`), 'nobody is signed in here');
  const nodes = o.nodes ? list(o.nodes.map((n) => (n.removed ? h`<s>${n.name}</s>` : n.name)), 'none admitted') : list(o.met, 'none met yet');
  return h`<tr><td><strong>${o.name}</strong></td><td>${keyText[o.key]}</td><td>${nodes}</td><td>${people}</td></tr>`;
}

/** The references an entry needs and the environment does not set. */
const unset = (e: Pick<McpEntry, 'headers' | 'env' | 'token'>): string[] => [
  ...[...(e.headers ?? []), ...(e.env ?? [])].flatMap((k) => k.refs.filter((r) => !r.set).map((r) => r.name)),
  ...(e.token && !e.token.client.set ? ['its token client'] : []),
];
const entryLine = (e: McpEntry | NodeToolEntry): Html => {
  const missing = unset(e);
  return h`<li>${code(e.name)} <span class="meta">${e.kind}${'url' in e && e.url ? h` · ${e.url}` : ''}${'command' in e && e.command ? h` · ${e.command}` : ''}${'risky' in e && e.risky ? ' · risky: every call waits for an approval' : ''}</span>${missing.length ? h` <span class="warn">not set: ${missing.join(', ')}</span>` : ''}</li>`;
};

const ruleRow = (r: RuleRow): Html =>
  h`<tr><td>${code(r.who)}</td><td>${r.may}</td><td>${code(r.on)}</td><td>${r.until ? when(r.until) : ''}</td><td class="meta">${r.source ?? `allowed by ${r.by || 'nobody'}, ${r.since ? when(r.since) : ''}`}${r.direct ? ' · not checked per call: the sandbox calls it directly' : ''}</td></tr>`;
const rulesTable = (rows: readonly RuleRow[]): Html =>
  h`<table class="node"><thead><tr><th>Who</th><th>May</th><th>On</th><th>Until</th><th>From</th></tr></thead><tbody>${rows.map(ruleRow)}</tbody></table>`;

function projectCard(p: ProjectInventory, rules: readonly RuleRow[]): Html {
  const served = p.served.filter((s) => !s.declared).map((s) => s.server);
  const reach = reaching(rules, p.slug);
  return h`<details class="node-project"><summary><strong>${p.slug}</strong> <span class="meta">${p.organisation ? `${p.organisation} · ` : ''}${p.repos.length} repo(s) · ${p.mcp.length + (p.tools?.length ?? 0) + served.length} tool(s)</span></summary>
<p class="meta">Repositories: ${list(p.repos, 'none')}${p.githubReadOrg ? ` · reads every repository of ${p.githubReadOrg}` : ''}${p.githubAuth ? ` · ${githubAuthText(p.githubAuth)}` : ''} · git flow ${p.gitFlow}${p.settings.model.value ? ` · model ${p.settings.model.value}` : ''}${p.cli ? ` · CLI ${p.cli.version}` : ''}</p>
<h4>What its agent reaches</h4>
<ul>${p.mcp.map(entryLine)}${(p.tools ?? []).map((t) => h`<li>${code(t.name)} <span class="meta">${t.holder ? `a tool of ${t.holder}` : "this node's tool"}</span>${t.kept && !t.kept.lists ? h` <span class="warn">its holder no longer opens it</span>` : ''}</li>`)}${served.map((s) => h`<li>${code(s)} <span class="meta">the bot's own server</span></li>`)}</ul>
${p.routines.length ? h`<p class="meta">Routines: ${p.routines.map((r) => `${r.id} (${r.schedule}${r.on ? '' : ', off'})`).join(', ')}</p>` : ''}
<h4>Who reaches it</h4>
${reach.length ? rulesTable(reach) : h`<p class="meta">No rule in force is on it: its node's operators alone.</p>`}
</details>`;
}

/**
 * What waits for this reader's decision (OpenSpec proposal-inbox): each proposal as its card, with Apply and Dismiss.
 * Only what the reader could decide is given, so a reader with nothing to decide has no such section.
 */
const waitingSection = (cards: readonly Html[]): Html | '' =>
  cards.length ? h`<h2>Waiting for your decision</h2><p class="meta">Changes a project's agent proposed. Nothing changes until somebody who may make a change presses Apply.</p>${cards.map((c) => h`<div class="node-waiting">${c}</div>`)}` : '';

/** `map`: the page *Map* is served (OpenSpec topology-map), and the top of this page links it. */
export function nodePage(pic: NodePicture, waiting: readonly Html[] = [], o: { map?: boolean; console?: boolean } = {}): Html {
  const inv = pic.inventory;
  const config = inv.config?.status === 'pending' ? h` <span class="warn">The configuration on disk changed after the bot loaded it: a reload applies it.</span>` : '';
  const hub = pic.hub.url ? h`on the hub ${code(pic.hub.url)}` : pic.hub.problem ? h`on no hub (${pic.hub.problem})` : 'on no hub';
  return h`<section class="node-page">
<h1>Node ${pic.node}</h1>
<p class="meta">${hub} · as of ${when(pic.at)} · the same as JSON: <a href="/api/node">/api/node</a>${o.map ? h` · drawn, live: <a href="/map">Map</a>` : ''}${o.console ? h` · <a href="/console">Agent console</a>` : ''}.${config}</p>
${waitingSection(waiting)}
<h2>Organisations</h2>
${pic.organisations.length ? h`<table class="node"><thead><tr><th>Organisation</th><th>Its key</th><th>Nodes</th><th>People signed in here</th></tr></thead><tbody>${pic.organisations.map(orgRow)}</tbody></table>` : h`<p class="meta">This node holds no organisation.</p>`}
<h2>Projects</h2>
${inv.projects.length ? inv.projects.map((p) => projectCard(p, pic.rules)) : h`<p class="meta">No project yet.</p>`}
<h2>The node's tools</h2>
${inv.tools?.length ? h`<ul>${inv.tools.map(entryLine)}</ul>` : h`<p class="meta">It defines none.</p>`}
${inv.kept?.length ? h`<h3>What other nodes open to it</h3><ul>${inv.kept.map((k) => h`<li>${k.holder} in ${k.organisation}: ${list(k.tools.map((t) => code(t.name)), 'nothing')} <span class="meta">as of ${when(k.at)}</span></li>`)}</ul>` : ''}
<h2>Rules in force</h2>
${pic.rules.length ? rulesTable(pic.rules) : h`<p class="meta">None.</p>`}
${pic.revoked.length ? h`<h3>Revoked derived rules</h3><ul>${pic.revoked.map((r) => h`<li>${code(`${r.who} ${r.may} ${r.on}`)} <span class="meta">${r.source}; revoked by ${r.by || 'nobody'}, ${when(r.at)}</span></li>`)}</ul>` : ''}
<p class="meta">Apart from a proposal's Apply and Dismiss this page only shows. A rule is written and taken out with <code>/allow</code> and <code>/revoke</code>, typed in a room.</p>
</section>`;
}

/** The page of somebody the node's check refused: why, and who changes it. */
export const nodeRefusedPage = (why: Html): Html => h`<section class="node-page"><h1>Node</h1>${why}</section>`;
