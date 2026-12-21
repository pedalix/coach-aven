// What other nodes open to this one, as they last answered (OpenSpec `shared-tools` D6, D7): the asking side of
// `node`'s question, kept in `catalogue.json` beside state.json.
//
//   asked     at start and at `/aven reload`, for each holder a project plugs (`<node>/<name>` in its `tools`), in that
//             project's organisation; and afresh before a change plugs one in (`askCatalogue`, read by config-writes)
//   kept      each answer with its time, per holder and organisation id; no answer leaves the kept one as it was
//   read      the functions and the risky mark a session's server shows for another node's tool (toolserve.ts
//             `RemoteTools`, the listing half), from the kept answer and nothing else: no question per session
//
// No timer. The file is a cache: deleting it loses only the functions shown until the next answer, and a tool the
// holder has taken back since stays listed until then — each of its calls is the holder's to refuse. A node whose
// projects plug in no other node's tool asks nobody and writes nothing.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Opens } from './changeconfig.js';
import { log } from './log.js';
import type { McpTool } from './mcpprobe.js';
import { parseOpenedTool, type OpenedTool } from './nodetools.js';
import { ownOf, projectOrganisation } from './org/own.js';
import type { ProjectConfig } from './projects.js';
import { entryOf } from './toolserve.js';

/** One holder's answer in one organisation, as kept. */
export interface Kept {
  /** ISO, when the answer came. */
  at: string;
  tools: OpenedTool[];
}
/** `catalogue.json`: holder → organisation id → its last answer. */
export type CatalogueFile = Record<string, Record<string, Kept>>;

export interface CatalogueDeps {
  /** `catalogue.json` in the installation directory (`cataloguePath`). */
  path: string;
  /** This node's name: an entry naming it is its own tool, asked of nobody. */
  node: string;
  /** The projects in force, read at each use: a reload counts at the next refresh. */
  projects: () => readonly Pick<ProjectConfig, 'slug' | 'organisation' | 'tools' | 'driver'>[];
  /** The organisations this node holds now, by name and id (the plane's contexts): a question goes only in one of them. */
  orgs: () => readonly { name: string; id: string; own?: true }[];
  /** The question to `holder` in the organisation `org` (by name): the tools it opens to this node, or undefined when none came. */
  ask: (holder: string, org: string) => Promise<readonly OpenedTool[] | undefined>;
  clock?: () => number;
}

export interface Catalogue {
  /** Ask each holder a project plugs, in that project's organisation, and keep what answers: at start and after a reload. */
  refresh(): Promise<void>;
  /** Ask `holder` afresh in `org` (by name), keep the answer, and return its tools; undefined when no answer came (config-writes' `Opens`). */
  askCatalogue: Opens;
  /** The functions the kept answer lists for another node's tool, in the project's organisation; none when nothing is kept. */
  functions(node: string, name: string, project: Pick<ProjectConfig, 'organisation'>): Promise<readonly McpTool[]>;
  /** Whether the kept answer marks the tool risky (the holder's word). */
  risky(node: string, name: string, project: Pick<ProjectConfig, 'organisation'>): boolean;
  /** For the authority (`AuthorityDeps.remote`): whether any kept answer of the tool's node marks it risky. */
  riskyTool(tool: { name: string; node?: string }): boolean;
  /** The answer kept for `holder` in `org` (by name), with its time: what an inventory shows. */
  kept(holder: string, org: string): Kept | undefined;
}

// The file's keys are node names and organisation ids, any of which may be `constructor` (a valid node name) or, in a
// hand-edited file, `__proto__`: each level is an object with no prototype, and read for its own keys only, so a key
// is a key like any other and never reaches `Object` or its prototype.
const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const own = <T>(o: Record<string, T> | undefined, key: string): T | undefined => (o && Object.hasOwn(o, key) ? o[key] : undefined);

/** The file as written, read for its shape only: anything else in it is dropped, a file that does not parse is none. */
export function parseCatalogue(text: string): CatalogueFile {
  let x: unknown;
  try {
    x = JSON.parse(text);
  } catch {
    return dict();
  }
  const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const out = dict<Record<string, Kept>>();
  if (!plain(x)) return out;
  for (const [holder, byOrg] of Object.entries(x)) {
    if (!plain(byOrg)) continue;
    for (const [org, k] of Object.entries(byOrg)) {
      if (!plain(k) || typeof k.at !== 'string' || !Array.isArray(k.tools)) continue;
      (out[holder] = own(out, holder) ?? dict())[org] = { at: k.at, tools: k.tools.map(parseOpenedTool).filter((t): t is OpenedTool => !!t) };
    }
  }
  return out;
}

/**
 * The holders a project plugs from (`<node>/<name>` entries naming another node), with the project's organisation at
 * run time (`projectOrganisation`). Another node's tool loads only in a project that names its organisation, so for
 * every project that plugs one the two are the same.
 */
function plugged(projects: CatalogueDeps['projects'], node: string, own: string | undefined): { holder: string; org: string }[] {
  const pairs = new Map<string, { holder: string; org: string }>();
  for (const p of projects()) {
    const org = projectOrganisation(p, own);
    if (!org) continue;
    for (const e of p.tools ?? []) {
      const holder = entryOf(e).node;
      if (holder !== undefined && holder !== node) pairs.set(`${holder} ${org}`, { holder, org });
    }
  }
  return [...pairs.values()];
}

export function createCatalogue(deps: CatalogueDeps): Catalogue {
  const clock = deps.clock ?? Date.now;
  let file: CatalogueFile = existsSync(deps.path) ? parseCatalogue(readFileSync(deps.path, 'utf8')) : dict();
  const idOf = (org: string | undefined): string | undefined => (org ? deps.orgs().find((o) => o.name === org)?.id : undefined);
  const write = (): void => {
    const tmp = `${deps.path}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n');
      renameSync(tmp, deps.path);
    } catch (e) {
      log.warn(`catalogue: ${deps.path} not written (${e instanceof Error ? e.message : String(e)}); the answer is kept until the bot stops`);
    }
  };
  const keep = (holder: string, id: string, tools: readonly OpenedTool[]): void => {
    const byOrg = Object.assign(dict<Kept>(), own(file, holder));
    byOrg[id] = { at: new Date(clock()).toISOString(), tools: [...tools] };
    file = Object.assign(dict<Record<string, Kept>>(), file);
    file[holder] = byOrg;
    write();
  };
  /** One question: kept when answered; the kept answer is left as it was when not. */
  const ask = async (holder: string, org: string): Promise<readonly OpenedTool[] | undefined> => {
    const id = idOf(org);
    if (!id || holder === deps.node) return undefined;
    const tools = await deps.ask(holder, org);
    if (tools) keep(holder, id, tools);
    return tools;
  };
  const toolOf = (node: string, name: string, org: string | undefined): OpenedTool | undefined => {
    const id = idOf(org);
    return id ? own(own(file, node), id)?.tools.find((t) => t.name === name) : undefined;
  };
  return {
    async refresh() {
      await Promise.all(plugged(deps.projects, deps.node, ownOf(deps.orgs())).map(({ holder, org }) => ask(holder, org)));
    },
    askCatalogue: ask,
    functions: async (node, name, project) => toolOf(node, name, projectOrganisation(project, ownOf(deps.orgs())))?.functions ?? [],
    risky: (node, name, project) => toolOf(node, name, projectOrganisation(project, ownOf(deps.orgs())))?.risky ?? false,
    riskyTool: (t) => t.node !== undefined && Object.values(own(file, t.node) ?? {}).some((k) => k.tools.some((x) => x.name === t.name && x.risky)),
    kept: (holder, org) => {
      const id = idOf(org);
      return id ? own(own(file, holder), id) : undefined;
    },
  };
}
