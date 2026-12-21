// One function for every way in (OpenSpec `chat-write-path`, task 3.2; design D1, D3, D5, D7): a change of this
// node's configuration — a tool plugged in or out, a project's last change undone, a new tool with its plug, a
// project added or its add undone — asked in the chat, applied from a proposal, sent by the command line through
// `control/` or by another node over the link, all go through `changeConfig(asks, via)`. Only with CONFIG_WRITES in
// force: the composition root builds it then, over the node's authority (RULES=1) and the store, and nothing else.
//
// THE SHAPE (D3), before anything: the asks of one change are one person's, from one node, in one organisation, and
// a definition is always followed by the plug of its name into a project — a tool plugged in nowhere is not a
// change anybody asks for. `asksFor` builds them so; another caller that does not is refused here, as the caller's
// error, with nothing read, decided, recorded or written.
//
// THE ORDER (D1, D6). The store's `read` first: while the files on disk are not the ones in force nothing is decided
// on them (D5), and the refusal says nothing of any project and is nobody's ask, so it has no record line. Then the
// authority's `check` on each ask, which writes no line yet: one ask refused refuses the whole change (a new tool
// and its plug must be allowed for the same person, D3). Then `fits` on each, against the state the asks before it
// leave, so the plug is checked with the definition in the file. Then `apply` on each, then the store's `write` —
// one check of the candidate, one write of the file, a history line per ask, one swap. LAST, each ask's one record
// line (`record`): `done` with what allowed it when the change was made; otherwise `refused` for every ask of the
// change, an ask the check refused with no sentence (as `decide` writes it), one it let through with the change's
// sentence — not allowed (another ask's thing), the misfit, the loader's message, the store's failure. So the
// `done` lines are exactly the history's lines, under the same ask ids. By way of the link the ask's one line is the
// link's, written after this answer (D11): none is written here.
// What `fits` knows beyond the file comes from the node (`deps.facts`: its name, a holder's answer, the
// organisations it holds, the slugs with a sandbox) and from the ask itself (where it comes from, the organisation
// it is made in), never from a global; whether this machine still keeps secrets under a tool's name is read here.
//
// THE ANSWER (D7) says what changed, that new sessions have it and that a running conversation keeps the tools it
// started with until it restarts, and for a new tool which of its secrets are not set on this machine yet: names,
// never a value. For an added project it also says where the project is reached, or that nothing reaches it yet
// (D16, `reachedText`): the add wrote the file and built nothing.
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Authority } from './authority.js';
import type { ChatDriverName } from './chat/drivers.js';
import { apply, fits, inAsksOrganisation, undoAsk, type ConfigEdit, type ConfigJson, type FitsContext, type HistoryLine, type ToolDefinition } from './changes.js';
import type { ConfigStore } from './confighistory.js';
import { TOOL_NAME } from './nodetools.js';
import { secretsDir } from './paths.js';
import type { Via } from './record.js';
import { formatThing, type Ask, type Thing, type Verdict } from './rules.js';
import { SECRET_NAME, secretValue } from './secrets.js';

type Env = Record<string, string | undefined>;

/** A `change` ask on this node's configuration: the kernel's ask, with one of changes.ts' edits. */
export type ConfigAsk = Omit<Ask, 'act' | 'edit'> & { edit: ConfigEdit };

/** What `fits` knows beyond the file for an ask, from the node: all of FitsContext but what the ask says itself and what is read here. */
export type FitsFacts = Omit<FitsContext, 'from' | 'org' | 'keepsSecrets'>;

export interface ChangeConfigDeps {
  /** The check without a line, and the line once the change is made or refused (authority.ts `check`, `record`). */
  authority: Pick<Authority, 'check' | 'record'>;
  store: ConfigStore;
  /** This node's name and what else `fits` needs from it for the ask (a holder's answer, the organisations held, the slugs with a sandbox). */
  facts: (ask: ConfigAsk) => FitsFacts;
  /** The environment that names the installation directory: where `secrets/` is. */
  env: Env;
  clock?: () => number;
  /**
   * Where a project an add made is reached on this node's own surfaces (D16: `reachedText` over them), said after
   * the answer of a change that added one. Absent: the answer says what changed, as for every other edit.
   */
  reached?: (slug: string) => string;
  /**
   * Whether every session of a project may call a tool, whoever opened it (authority.ts `projectCalls`). Asked after
   * a plug, since a tool plugged in is not thereby allowed (`callsNeedRule`). Absent: the answer says what changed.
   */
  projectCalls?: (project: string, tool: string) => boolean;
}

/**
 * What the answer to a plug adds while only the operators' sessions may call the tool. Plugging a tool in lets
 * nobody call it (docs/rules.md), and a person who plugged one and then watched an agent refused could not tell
 * whether the plug had failed. Said as who may call it, not as a fault: an operator's own sessions do.
 */
export const callsNeedRule = (tool: string, project: string): string =>
  `Who may call \`${tool}\`: a session that one of this node's operators opened. Anybody else's session, and a routine's, needs a rule: \`allow project:${project} call tool:${tool}\` lets every session of \`${project}\` call it.`;

export type ChangeOutcome = { ok: true; lines: HistoryLine[]; text: string } | { ok: false; why: string };

/**
 * How a refusal by the rules starts, before the thing it names: both ways the kernel has (an operator needs no rule;
 * anybody else needs one). Read by the person who asked on this node; another node's asker reads `not allowed` alone.
 */
export const NOT_YOURS = "not allowed: you are not one of this node's operators, and no rule lets you change";
/**
 * What the asker agreed to, judged on the file in force at the write (D8: Apply of the session's own project, whose
 * card showed its tools): why this is no longer the change agreed to, or nothing. Read right after the store's `read`
 * and in the same synchronous step as the write, so a change made meanwhile — while a holder answers — cannot slip
 * between the two; like that read's refusal it is nobody's decision on the ask, and has no record line.
 */
export type Expect = (config: ConfigJson) => string | undefined;
export type ChangeConfig = (asks: readonly ConfigAsk[], via: Via, expect?: Expect) => ChangeOutcome;

/**
 * What a holder opens to an organisation, asked afresh for this change (shared-tools `askCatalogue`, D2): the tools
 * of its answer, or nothing when no answer came by the deadline.
 */
export type Opens = (holder: string, org: string) => Promise<readonly { name: string }[] | undefined>;

/**
 * THE WAY IN every caller uses (the chat's verbs, an Apply, the command line's request, an ask from another node):
 * `changeConfig`, after what the change needs of other nodes was asked. A plug of `<node>/<tool>`, alone or in an
 * add, asks that node what it opens to the project's organisation; the answer, or its absence, is what `fits`
 * reads. `authority`: the one an ask from another node is checked with (the node's authority as that ask's proof
 * shows it, `authority.proving`); absent, the node's own. `expect`: what the asker agreed to, judged with the write
 * (`Expect`), after the holders answered.
 */
export type Change = (asks: readonly ConfigAsk[], via: Via, authority?: Pick<Authority, 'check' | 'record'>, expect?: Expect) => Promise<ChangeOutcome>;

/**
 * A change of ANOTHER node's configuration (D11, D19): the asker's own ask, sent over the link to the node that has
 * the project, or will have it. That node decides it; what comes back is its answer to a change it made, or why
 * none was made: its one sentence, `not allowed`, no answer by the deadline, or that nobody here is signed in to
 * ask in whose name. `ask` is what `changeConfig` takes on the node itself; a `define` never travels (a tool is
 * defined on the machine that holds it).
 */
export interface RemoteChanges {
  change(node: string, ask: ConfigAsk): Promise<{ ok: true; answer: string } | { ok: false; why: string }>;
}

/** The node's thing on `node` (none: this one). */
const nodeThing = (node: string | undefined): Thing => (node === undefined ? { kind: 'node', name: '' } : { kind: 'node', name: '', node });

/**
 * The asks a typed change makes, each with its own id (D3, D15, D17): a definition and its plug, on the node and on
 * the project; an add on the node; an undo on the node while the project's last line is its add (changes.ts
 * `undoAsk`), else on the project; a plug or unplug on the project. `project` is the one the change names, or the
 * conversation's; `who` is the asker as the kernel names them.
 */
export function asksFor(
  change: { edit: ConfigEdit; project: Thing },
  who: Omit<Ask, 'id' | 'act' | 'on' | 'edit'>,
  history: readonly HistoryLine[],
  newId: () => string = randomUUID,
): ConfigAsk[] {
  const e = change.edit;
  const ask = (on: Thing, edit: ConfigEdit): ConfigAsk => ({ ...who, id: newId(), on, edit });
  if ('define' in e) return [ask(nodeThing(change.project.node), e), ask(change.project, { plug: e.define.name })];
  if ('add' in e) return [ask(nodeThing(change.project.node), e)];
  if ('undo' in e) {
    const u = undoAsk(change.project, history);
    return [ask(u.on, u.edit)];
  }
  return [ask(change.project, e)];
}

/** `${secret:NAME}` in a definition's headers: the names the bot attaches to that tool's calls. */
function secretNames(define: ToolDefinition): string[] {
  const values = define.headers && typeof define.headers === 'object' ? Object.values(define.headers) : [];
  return [...new Set(values.flatMap((v) => (typeof v === 'string' ? [...v.matchAll(/\$\{secret:([A-Z0-9_]+)\}/g)].map((m) => m[1]!) : [])))];
}

/** What one line changed, in words; a project's tools as the line left them. */
function said(l: HistoryLine, node: string): string {
  const e = l.edit;
  const tools = Array.isArray(l.after) ? (l.after.length ? l.after.map((t) => `\`${t}\``).join(', ') : 'none') : '';
  const slug = l.on.startsWith('project:') ? l.on.slice('project:'.length) : (l.project ?? '');
  if ('define' in e) return `defined \`${e.define.name}\` on \`${node}\``;
  if ('add' in e) return `added \`${e.add.slug}\` to \`${node}\``;
  if ('undo' in e && l.on === 'node') return `took \`${slug}\` out of \`${node}\``;
  if ('plug' in e) return `plugged \`${e.plug}\` into \`${slug}\` (its tools: ${tools})`;
  if ('unplug' in e) return `took \`${e.unplug}\` out of \`${slug}\` (its tools: ${tools})`;
  return `undid the last change of \`${slug}\` (its tools: ${tools})`;
}

/** Why the asks are not one change as D3 has it (see the head of this file); nothing when they are. */
function shapeProblem(asks: readonly ConfigAsk[]): string | undefined {
  const a = asks[0]!;
  if (asks.some((b) => b.person !== a.person || b.from !== a.from || b.org !== a.org)) {
    return 'the asks of one change are made by one person, from one node and in one organisation: nothing was changed';
  }
  for (const [i, b] of asks.entries()) {
    if (!('define' in b.edit)) continue;
    const name = b.edit.define.name;
    if (!asks.slice(i + 1).some((c) => c.on.kind === 'project' && 'plug' in c.edit && c.edit.plug === name)) {
      return `a new tool is defined only together with its plug into a project, and nothing in this change plugs \`${String(name)}\` in: nothing was changed`;
    }
  }
  return undefined;
}

const NO: Verdict = { ok: false };

/** The answer to a change that was made (D7, and a new tool's secrets by name). */
export function answerText(lines: readonly HistoryLine[], node: string, unset: readonly { tool: string; name: string }[] = []): string {
  const out = [`Done: ${lines.map((l) => said(l, node)).join('; ')}.`];
  // Only a change of a project's tools has a running conversation to speak of: a project just added has none, and one
  // taken out has no conversation to start.
  if (lines.some((l) => l.on !== 'node')) {
    out.push('Conversations started from now on have it; a conversation already running keeps the tools it started with until it restarts (Restart session).');
  }
  for (const s of unset) out.push(`Calls of \`${s.tool}\` will fail until somebody runs \`aven secret set ${s.tool} ${s.name}\` on \`${node}\`.`);
  return out.join('\n');
}

export function createChangeConfig(deps: ChangeConfigDeps): ChangeConfig {
  const { authority, store, env } = deps;
  const clock = deps.clock ?? Date.now;

  /** Whether `secrets/<tool>/` holds a value: an earlier tool's, which a new definition of that name must not inherit (D12). */
  const keepsSecrets = (tool: string): boolean => {
    if (!TOOL_NAME.test(tool)) return false; // no directory of that name: the loader refuses such a tool
    const dir = join(secretsDir(env), tool);
    return existsSync(dir) && readdirSync(dir).some((n) => SECRET_NAME.test(n));
  };
  /** Set or not, read now; a value that cannot be read counts as not set. Never the value itself. */
  const isSet = (tool: string, name: string): boolean => {
    try {
      return secretValue(tool, name, env) !== undefined;
    } catch {
      return false;
    }
  };

  return (asks, via, expect) => {
    if (asks.length === 0) return { ok: false, why: 'a change needs at least one ask' };
    const shape = shapeProblem(asks);
    if (shape) return { ok: false, why: shape };
    const now = store.read();
    if (!now.ok) return now;
    const changed = expect?.(now.config);
    if (changed !== undefined) return { ok: false, why: changed };
    // An undo is routed by the DECIDING node's own history (D17, D19): an asker on another node, or a proposal made
    // before the project's last change, cannot know that the project's last line is its add, which is undone as a
    // change of the node. Decided before the check, since the thing an ask is on says whose rule counts.
    const here = deps.facts(asks[0]!).node;
    asks = asks.map((a): ConfigAsk => ({ ...a, edit: inAsksOrganisation(a.edit, a.from !== here, a.org) })).map((a): ConfigAsk => {
      if (!('undo' in a.edit) || 'project' in a.edit || a.on.kind !== 'project' || (a.on.node !== undefined && a.on.node !== here)) return a;
      const u = undoAsk({ kind: 'project', name: a.on.name }, now.history);
      return u.on.kind === 'node' ? { ...a, on: u.on, edit: u.edit } : a;
    });
    const checked = asks.map((a) => {
      const { edit: _, ...rest } = a;
      const ask: Ask = { ...rest, act: 'change' };
      return { a, ask, v: authority.check(ask, via) };
    });
    /** The outcome, once each ask's one record line is written (see the head of this file). */
    const recorded = (out: ChangeOutcome): ChangeOutcome => {
      if (via !== 'link') {
        for (const c of checked) authority.record(c.ask, out.ok ? c.v : NO, via, out.ok || !c.v.ok ? undefined : out.why);
      }
      return out;
    };
    const refused = checked.find((c) => !c.v.ok);
    if (refused) {
      // The two ways the kernel has, said to whoever asked: a bare "you may not" left a person guessing whether the
      // bot failed or refused, and who could make the change instead.
      return recorded({ ok: false, why: `${NOT_YOURS} \`${formatThing(refused.a.on)}\`${asks.length > 1 ? ', so nothing of this change was made' : ''}` });
    }
    const at = new Date(clock()).toISOString();
    let { config, history } = now;
    const lines: HistoryLine[] = [];
    for (const a of asks) {
      const ctx: FitsContext = { ...deps.facts(a), from: a.from, ...(a.org ? { org: a.org } : {}), keepsSecrets };
      const f = fits(a.edit, a.on, config, history, ctx);
      if (!f.ok) return recorded({ ok: false, why: f.why });
      const done = apply(a.edit, a.on, config, history);
      const line: HistoryLine = { at, ask: a.id, ...done.line };
      config = done.config;
      history = [...history, line];
      lines.push(line);
    }
    const stored = store.write(config, lines, asks[0]!.person);
    if (!stored.ok) return recorded(stored);
    const unset: { tool: string; name: string }[] = [];
    for (const l of lines) {
      if (!('define' in l.edit)) continue;
      const tool = l.edit.define.name;
      for (const name of secretNames(l.edit.define)) if (!isSet(tool, name)) unset.push({ tool, name });
    }
    // D16: an add built nothing, and its answer says where the project is reached, as this node's surfaces reach it.
    const reach = deps.reached ? lines.flatMap((l) => ('add' in l.edit ? [deps.reached!(l.edit.add.slug)] : [])) : [];
    // This node's own tools, for whoever asked on this node: whether a session may call another node's tool is its
    // holder's to say, and an asker on another node reads what changed and no more of this node's rules.
    const plugs = lines.flatMap((l): { project: string; tool: string }[] => {
      const e = l.edit;
      if ('plug' in e && l.on !== 'node') return [{ project: l.on.slice('project:'.length), tool: e.plug }];
      if ('add' in e && Array.isArray(e.add.plug)) return e.add.plug.flatMap((tool) => (typeof tool === 'string' ? [{ project: String(e.add.slug), tool }] : []));
      return [];
    });
    const calls = via === 'link' || !deps.projectCalls ? [] : plugs.flatMap(({ project, tool }) => {
      if (holderOf(tool, here) !== undefined) return [];
      const name = tool.slice(tool.lastIndexOf('/') + 1);
      return deps.projectCalls!(project, name) ? [] : [callsNeedRule(name, project)];
    });
    return recorded({ ok: true, lines, text: [answerText(lines, deps.facts(asks[0]!).node, unset), ...reach, ...calls].join('\n') });
  };
}

/** What `reachedText` knows of the node: the chat surfaces it runs, Slack's channel prefix, and whether a `workspaces` block lists each workspace's projects. */
export interface Reach {
  surfaces: readonly ChatDriverName[];
  /** `SLACK_CHANNEL_PREFIX` (channels.ts: `aven-` unless set). */
  slackPrefix: string;
  workspaces: boolean;
}

/**
 * Where an added project is reached (D16), as the deciding node's own surfaces bind a conversation to a project (the
 * answer names that node: the asker may read it on another):
 * Slack by the channel's name `<prefix><slug>`, which a person creates and invites the bot to; the web by its room
 * `#<slug>`; Teams only by a channel's id in the files, so never by an add. A `workspaces` block lists each
 * workspace's projects, and an add writes only the project, so then no surface reaches it until it is listed. And
 * that nothing was built: the first message in its conversation builds the sandbox and clones the repositories.
 */
export function reachedText(slug: string, node: string, r: Reach): string {
  const operators = `\`${node}\`'s operators`;
  const built = 'Nothing was built for it: the first message in its conversation builds its sandbox and clones its repositories.';
  if (r.workspaces) return `No channel reaches \`${slug}\` until ${operators} list it in the \`workspaces\` block of the files. ${built}`;
  const where = [
    ...(r.surfaces.includes('slack') ? [`the Slack channel \`#${r.slackPrefix}${slug}\` once somebody creates it and invites the bot`] : []),
    ...(r.surfaces.includes('web') ? [`the web room \`#${slug}\``] : []),
  ];
  const teams = r.surfaces.includes('teams');
  if (!where.length) return `No channel reaches \`${slug}\` until ${operators} bind one in the files. ${built}`;
  return `\`${slug}\` is reached on \`${node}\` in ${where.join(' and in ')}${teams ? `; on Teams no channel reaches it until ${operators} bind one in the files` : ''}. ${built}`;
}

/** `<node>/<name>`: the holder a plug names, when it is another node's tool. */
const holderOf = (entry: string, node: string): string | undefined => {
  const holder = /^([^/]+)\/[^/]+$/.exec(entry)?.[1];
  return holder === undefined || holder === node ? undefined : holder;
};

/**
 * `changeConfig` with the holders' answers (see `Change`). Each holder a plug of the change names is asked once,
 * for the organisation of the project plugged into (an add's own, a project's as the file has it), before anything
 * is decided: `fits` then refuses a tool the holder does not open, or one whose holder did not answer. Without
 * `opens` (a node that asks no other node) such a plug reads as not answered.
 */
export function createChange(deps: ChangeConfigDeps & { opens?: Opens }): Change {
  return async (asks, via, authority, expect) => {
    /** `<holder> <org>` → the tools it opens; absent: not asked, or no answer. */
    const answers = new Map<string, readonly { name: string }[]>();
    /** What an ask's plugs need: the holders and the organisation they are asked for. */
    const needs = (a: ConfigAsk, projects: readonly { slug: string; organisation?: unknown }[]): { org: string; holders: string[] } => {
      const node = deps.facts(a).node;
      const e = inAsksOrganisation(a.edit, a.from !== node, a.org);
      const entries = 'plug' in e ? [e.plug] : 'add' in e && Array.isArray(e.add.plug) ? e.add.plug.filter((x): x is string => typeof x === 'string') : [];
      const of = 'add' in e ? e.add.organisation : projects.find((p) => p.slug === a.on.name)?.organisation;
      return { org: typeof of === 'string' ? of : '', holders: [...new Set(entries.flatMap((x) => holderOf(x, node) ?? []))] };
    };
    const now = deps.opens ? deps.store.read() : undefined;
    if (deps.opens && now?.ok) {
      for (const a of asks) {
        const { org, holders } = needs(a, now.config.projects);
        if (!org) continue; // a project of no organisation plugs in no other node's tool: `fits` says so
        for (const holder of holders) {
          const key = `${holder} ${org}`;
          if (answers.has(key)) continue;
          const tools = await deps.opens(holder, org);
          if (tools) answers.set(key, tools);
        }
      }
    }
    const facts = (a: ConfigAsk): FitsFacts => {
      const base = deps.facts(a);
      if (!now?.ok) return base;
      const { org, holders } = needs(a, now.config.projects);
      if (!holders.length) return base;
      if ('add' in a.edit) {
        const catalogues = Object.fromEntries(holders.flatMap((h) => (answers.has(`${h} ${org}`) ? [[h, answers.get(`${h} ${org}`)!]] : [])));
        return { ...base, catalogues };
      }
      const catalogue = answers.get(`${holders[0]!} ${org}`);
      const { catalogue: _, ...rest } = base;
      return catalogue ? { ...rest, catalogue } : rest;
    };
    return createChangeConfig({ ...deps, facts, ...(authority ? { authority } : {}) })(asks, via, expect);
  };
}
